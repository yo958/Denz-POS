// ─────────────────────────────────────────────────────────────────
// Typed localStorage with Date round-tripping + versioning + pub/sub
// + optional Firestore real-time sync (write-through, offline-first)
// ─────────────────────────────────────────────────────────────────

import type { DocumentReference, DocumentSnapshot, Firestore } from 'firebase/firestore';
import { clearSyncProblem, problemFromError, reportSyncProblem } from './syncStatus';

/** Firestore's hard limit is 1,048,576 bytes per document (incl. field names).
 *  Refuse to send anything near it — the write would be rejected anyway. */
const MAX_DOC_BYTES = 1_000_000;
const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** On wake / reconnect, a listener that hasn't delivered a server snapshot for
 *  this long (or that errored) is torn down and resubscribed. iOS Safari kills
 *  the connection of a suspended tab and the SDK doesn't always recover. */
const LISTENER_STALE_MS = 60_000;

/**
 * Reset the Firestore client's connection (disable → enable network). After a
 * connection has failed repeatedly in the background, the SDK sits in its own
 * reconnect backoff (up to ~1 min) — resubscribing alone doesn't cut that
 * short, and staff would stare at stale tabs. One shared, debounced kick for
 * all slices (they share one Firestore instance).
 */
let lastKickAt = 0;
let kickPromise: Promise<void> | null = null;
function kickNetwork(fs: Firestore): Promise<void> {
  if (kickPromise && Date.now() - lastKickAt < 5_000) return kickPromise;
  lastKickAt = Date.now();
  kickPromise = (async () => {
    try {
      const { disableNetwork, enableNetwork } = await import('firebase/firestore');
      await disableNetwork(fs);
      await enableNetwork(fs);
    } catch (e) {
      console.warn('[firestore] network reset failed', e);
    }
  })();
  return kickPromise;
}

const utf8Bytes = (s: string) =>
  typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length * 3;

class TooLargeError extends Error {
  constructor(readonly bytes: number) { super(`document would be ${bytes} bytes (> ${MAX_DOC_BYTES})`); }
}

const DATE_TAG = '__d';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function replacer(_: string, v: unknown) {
  if (v instanceof Date) return { [DATE_TAG]: v.toISOString() };
  return v;
}
function reviver(_: string, v: unknown) {
  if (typeof v === 'string' && ISO_DATE_RE.test(v)) return new Date(v);
  if (v && typeof v === 'object' && DATE_TAG in (v as Record<string, unknown>)) {
    const iso = (v as Record<string, unknown>)[DATE_TAG];
    if (typeof iso === 'string') return new Date(iso);
  }
  return v;
}

/**
 * Deterministic, key-sorted serialization used only to compare a merged value
 * against the remote snapshot. Both sides canonicalize identically, so this
 * can't produce false "differs" results from object key-order differences
 * (which would otherwise cause an infinite write-back ping-pong between
 * devices). Dates are normalized to the same tagged form as `replacer`.
 */
function canonical(v: unknown): unknown {
  if (v instanceof Date) return { [DATE_TAG]: v.toISOString() };
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = canonical((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}
const stableStringify = (v: unknown) => JSON.stringify(canonical(v));

/**
 * Does `ours` hold anything `remote` is missing (an entity it lacks, or a
 * different version of one)? Only then is a write-back worth it. Entities the
 * remote has but we'd drop (e.g. yesterday's tabs that another device — maybe
 * still on an older app version with a wider window — keeps in the live set)
 * do NOT trigger a write; otherwise two devices with different working-set
 * rules would rewrite the document back and forth forever. Extras get pruned
 * on the next real change instead. Non-array values fall back to equality.
 */
function hasDataRemoteLacks(ours: unknown, remote: unknown): boolean {
  if (!Array.isArray(ours) || !Array.isArray(remote)) return stableStringify(ours) !== stableStringify(remote);
  const remoteById = new Map<string, string>();
  for (const r of remote) {
    const id = (r as { id?: string } | null)?.id;
    if (typeof id !== 'string') return stableStringify(ours) !== stableStringify(remote);
    remoteById.set(id, stableStringify(r));
  }
  for (const o of ours) {
    const id = (o as { id?: string } | null)?.id;
    if (typeof id !== 'string') return stableStringify(ours) !== stableStringify(remote);
    if (remoteById.get(id) !== stableStringify(o)) return true;
  }
  return false;
}

interface Envelope<T> {
  v: number;
  data: T;
}

export class StorageSlice<T> {
  private cache: T;
  private listeners = new Set<() => void>();
  private firestoreUnsub?: () => void;
  private firestoreDoc?: DocumentReference;
  private _suppressFirestoreWrite = false;
  // Timestamp of our last write to Firestore. Used to reject stale remote
  // snapshots that arrive after a local write (race condition guard).
  private _lastLocalWriteAt = 0;
  // Merged (transactional) write state — entityMerge slices only.
  private _txInFlight = false;
  private _txDirty = false;
  private _retryTimer?: ReturnType<typeof setTimeout>;
  private _retryDelay = 0;
  // Listener health (self-heal).
  private _lastServerSnapshotAt = 0;
  private _listenerErrored = false;
  private _resubTimer?: ReturnType<typeof setTimeout>;
  private _resubDelay = 0;
  private _healHooked = false;

  constructor(
    private readonly key: string,
    private readonly version: number,
    private readonly initial: () => T,
    private readonly migrate?: (oldVersion: number, oldData: unknown) => T,
    /**
     * Called before serializing to Firestore. Strip or transform fields that
     * are too large for a single Firestore document (e.g. base64 images).
     */
    private readonly firestoreTransform?: (value: T) => T,
    /**
     * Called when a Firestore snapshot arrives. Lets you merge fields that
     * were stripped by `firestoreTransform` back from the local cache so they
     * aren't lost when the remote snapshot is applied.
     */
    private readonly firestoreRecvMerge?: (remote: T, local: T) => T,
    /**
     * Per-entity merge strategy. When provided, this slice abandons the
     * whole-document last-write-wins model (which is unreliable across devices
     * with clock skew and lets a stale session overwrite newer data). Instead,
     * every incoming snapshot is merged with the local cache entity-by-entity,
     * and if the merged result holds data the remote lacks it is written back
     * so all devices converge (anti-entropy). Used for the `tabs` slice.
     */
    private readonly entityMerge?: (remote: T, local: T) => T,
    /**
     * Called before writing to localStorage. Lets a slice keep only its
     * working set on the device (mobile Safari allows ~5 MB per site) while
     * the full value stays in memory.
     */
    private readonly localTransform?: (value: T) => T,
  ) {
    this.cache = this.load();
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', e => {
        if (e.key === this.key) {
          this.cache = this.load();
          this.listeners.forEach(l => l());
        }
      });
      if (this.entityMerge) {
        // A phone that was asleep / offline flushes its unsynced changes as
        // soon as it's back, instead of waiting for the next backoff tick.
        const kick = () => {
          if (document.visibilityState === 'hidden') return;
          if (this._txDirty || this._retryTimer) this.retryMergedWriteNow();
        };
        window.addEventListener('online', kick);
        document.addEventListener('visibilitychange', kick);
      }
    }
  }

  private load(): T {
    if (typeof window === 'undefined') return this.initial();
    try {
      const raw = window.localStorage.getItem(this.key);
      if (!raw) {
        const seeded = this.initial();
        this.localPersist(seeded);
        return seeded;
      }
      const parsed = JSON.parse(raw, reviver) as Envelope<unknown>;
      if (!parsed || typeof parsed !== 'object' || !('v' in parsed)) {
        const seeded = this.initial();
        this.localPersist(seeded);
        return seeded;
      }
      if (parsed.v !== this.version) {
        const migrated = this.migrate
          ? this.migrate(parsed.v, parsed.data)
          : this.initial();
        this.localPersist(migrated);
        return migrated;
      }
      return parsed.data as T;
    } catch {
      const seeded = this.initial();
      this.localPersist(seeded);
      return seeded;
    }
  }

  private localPersist(value: T) {
    if (typeof window === 'undefined') return;
    const data = this.localTransform ? this.localTransform(value) : value;
    const env: Envelope<T> = { v: this.version, data };
    const localKey = `${this.key}:local`;
    try {
      window.localStorage.setItem(this.key, JSON.stringify(env, replacer));
      clearSyncProblem(localKey);
    } catch (e) {
      // Previously only logged: the device then silently kept an old copy and
      // lost anything added since if the browser killed the page.
      console.error(`[storage] failed to persist ${this.key}`, e);
      reportSyncProblem(localKey, 'storage-full');
    }
  }

  private firestorePersist(value: T) {
    if (!this.firestoreDoc) return;
    if (this.entityMerge) { this.scheduleMergedWrite(); return; }
    const toWrite = this.firestoreTransform ? this.firestoreTransform(value) : value;
    // Serialize with our custom replacer so Dates survive the round-trip
    const serialized = JSON.stringify(toWrite, replacer);
    const bytes = utf8Bytes(serialized);
    if (bytes > MAX_DOC_BYTES) {
      console.warn(`[firestore] ${this.key} too large to sync (${bytes} bytes)`);
      reportSyncProblem(this.key, 'too-large');
      return;
    }
    // Record write time BEFORE the async import so the guard is set
    // even if the import takes a moment to resolve.
    this._lastLocalWriteAt = Date.now();
    const writtenAt = this._lastLocalWriteAt;
    import('firebase/firestore').then(({ setDoc }) => {
      setDoc(this.firestoreDoc!, { v: this.version, serialized, writtenAt })
        .then(() => clearSyncProblem(this.key))
        .catch(e => {
          console.warn(`[firestore] write error for ${this.key}`, e);
          reportSyncProblem(this.key, problemFromError(e));
        });
    });
  }

  /* ── Merged writes (entityMerge slices, i.e. tabs) ───────────────
   * A plain setDoc of the whole array is last-writer-wins on the server: if
   * the computer wrote right after the phone, the phone's new line was gone
   * from the server and only came back if the phone stayed awake to see the
   * computer's snapshot and write the union back. A pocketed iPhone doesn't.
   *
   * Instead, read-merge-write in a transaction so the server copy is always
   * the union of what it had and what we have. Single-flight (one transaction
   * at a time per slice; changes made meanwhile coalesce into one follow-up)
   * plus exponential backoff, so bursts of taps or a failing network can't
   * turn into a retry storm. No blind setDoc fallback while offline — a queued
   * whole-doc overwrite is exactly the lost-update bug; we retry on reconnect.
   */
  private scheduleMergedWrite() {
    this._txDirty = true;
    reportSyncProblem(this.key, 'unsynced'); // banner only shows if it lingers
    if (this._txInFlight || this._retryTimer) return;
    void this.runMergedWrite();
  }

  private retryMergedWriteNow() {
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = undefined; }
    if (!this._txInFlight) { this._txDirty = true; void this.runMergedWrite(); }
  }

  private async runMergedWrite() {
    const docRef = this.firestoreDoc;
    if (!docRef || !this.entityMerge) return;
    this._txInFlight = true;
    this._txDirty = false;
    try {
      const { runTransaction } = await import('firebase/firestore');
      const merged = await runTransaction(docRef.firestore, async tx => {
        const snap = await tx.get(docRef);
        const raw = snap.exists() ? (snap.data() as { serialized?: string } | undefined) : undefined;
        let remote: T | undefined;
        if (raw?.serialized) {
          try { remote = JSON.parse(raw.serialized, reviver) as T; } catch { remote = undefined; }
        }
        const view = remote !== undefined ? this.entityMerge!(remote, this.cache) : this.cache;
        const toWrite = this.firestoreTransform ? this.firestoreTransform(view) : view;
        // Nothing the server doesn't already have → read-only transaction, no write.
        if (remote !== undefined && !hasDataRemoteLacks(toWrite, remote)) return view;
        const serialized = JSON.stringify(toWrite, replacer);
        const bytes = utf8Bytes(serialized);
        if (bytes > MAX_DOC_BYTES) throw new TooLargeError(bytes);
        this._lastLocalWriteAt = Date.now();
        tx.set(docRef, { v: this.version, serialized, writtenAt: this._lastLocalWriteAt });
        return view;
      }, { maxAttempts: 3 });

      // Fold the server's view in. Re-merge against the CURRENT cache so taps
      // made while the transaction was in flight are kept.
      if (this.firestoreDoc === docRef) {
        this.cache = this.entityMerge(merged, this.cache);
        this.localPersist(this.cache);
        this.listeners.forEach(l => l());
      }
      this._retryDelay = 0;
      if (!this._txDirty) clearSyncProblem(this.key);
    } catch (e) {
      const problem = e instanceof TooLargeError ? 'too-large' : problemFromError(e);
      console.warn(`[firestore] merged write failed for ${this.key} (${problem})`, e);
      reportSyncProblem(this.key, problem);
      this._txDirty = true;
      this._retryDelay = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, this._retryDelay * 2));
      this._retryTimer = setTimeout(() => {
        this._retryTimer = undefined;
        if (this._txDirty && !this._txInFlight) void this.runMergedWrite();
      }, this._retryDelay);
    } finally {
      this._txInFlight = false;
    }
    if (this._txDirty && !this._retryTimer) void this.runMergedWrite();
  }

  get(): T {
    return this.cache;
  }

  set(updater: T | ((prev: T) => T)) {
    const next = typeof updater === 'function'
      ? (updater as (p: T) => T)(this.cache)
      : updater;
    this.cache = next;
    this.localPersist(next);
    this.firestorePersist(next);
    this.listeners.forEach(l => l());
  }

  /** Force re-read from localStorage (used by BroadcastChannel sync). */
  refresh() {
    this.cache = this.load();
    this.listeners.forEach(l => l());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** For backup/import — raw read/write of the whole envelope. */
  rawWrite(data: T) {
    this.cache = data;
    this.localPersist(data);
    this.firestorePersist(data); // sets _lastLocalWriteAt internally
    this.listeners.forEach(l => l());
  }

  get storageKey(): string {
    return this.key;
  }

  /**
   * Connect this slice to a Firestore document for real-time multi-device sync.
   * Firestore is the source of truth when online; localStorage is the offline cache.
   */
  connectFirestore(docRef: DocumentReference) {
    this.firestoreDoc = docRef;
    this.attachListener();
    this.hookSelfHeal();
  }

  /** (Re)subscribe the real-time listener for the current document. */
  private attachListener() {
    const docRef = this.firestoreDoc;
    if (!docRef) return;
    this.firestoreUnsub?.();
    this.firestoreUnsub = undefined;
    this._listenerErrored = false;
    import('firebase/firestore').then(({ onSnapshot }) => {
      if (this.firestoreDoc !== docRef) return;
      this.firestoreUnsub = onSnapshot(
        docRef,
        { includeMetadataChanges: true },
        (snap) => {
          if (!snap.metadata.fromCache) {
            this._lastServerSnapshotAt = Date.now();
            this._resubDelay = 0;
          }
          this.applySnapshot(snap);
        },
        (err) => {
          // An errored listener is dead for good — show it and resubscribe
          // with backoff instead of silently showing stale data.
          console.warn(`[firestore] listener error for ${this.key}`, err);
          this._listenerErrored = true;
          reportSyncProblem(`${this.key}:listen`, problemFromError(err));
          this.scheduleResubscribe('error');
        },
      );
    });
  }

  private scheduleResubscribe(reason: string) {
    if (this._resubTimer) return;
    this._resubDelay = Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, this._resubDelay * 2));
    this._resubTimer = setTimeout(() => {
      this._resubTimer = undefined;
      void this.heal(reason);
    }, this._resubDelay);
  }

  /** Tear down + resubscribe the listener and do a one-off server read, so a
   *  phone that was asleep catches up without a manual reload. */
  private async heal(reason: string) {
    const docRef = this.firestoreDoc;
    if (!docRef) return;
    console.info(`[firestore] resubscribing ${this.key} (${reason})`);
    await kickNetwork(docRef.firestore);
    if (this.firestoreDoc !== docRef) return;
    this.attachListener();
    try {
      const { getDocFromServer } = await import('firebase/firestore');
      const snap = await getDocFromServer(docRef);
      if (this.firestoreDoc !== docRef) return;
      this._lastServerSnapshotAt = Date.now();
      clearSyncProblem(`${this.key}:listen`);
      this.applySnapshot(snap);
    } catch (e) {
      reportSyncProblem(`${this.key}:listen`, problemFromError(e));
      this.scheduleResubscribe('read failed');
    }
    // Also flush anything this device still has unsynced.
    if (this.entityMerge && (this._txDirty || this._retryTimer)) this.retryMergedWriteNow();
  }

  private hookSelfHeal() {
    if (this._healHooked || typeof window === 'undefined') return;
    this._healHooked = true;
    // Only treat a quiet listener as suspect after the page was actually
    // backgrounded for a while (a quiet document is normal while in use) —
    // keeps this to a couple of reads per slice per wake-up.
    let hiddenAt = 0;
    const check = (why: string) => {
      if (!this.firestoreDoc) return;
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      const wasAway = why !== 'visible' || (hiddenAt > 0 && Date.now() - hiddenAt > 30_000);
      const stale = wasAway && Date.now() - this._lastServerSnapshotAt > LISTENER_STALE_MS;
      if (this._listenerErrored || stale || why === 'online') {
        if (this._resubTimer) { clearTimeout(this._resubTimer); this._resubTimer = undefined; }
        void this.heal(this._listenerErrored ? `${why}, listener errored` : stale ? `${why}, stale` : why);
      }
    };
    document.addEventListener('visibilitychange', () => check('visible'));
    window.addEventListener('online', () => check('online'));
    window.addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) check('pageshow'); });
  }

  /** Apply a remote document snapshot (from the listener or a one-off read). */
  private applySnapshot(snap: DocumentSnapshot) {
    if (snap.metadata.fromCache) reportSyncProblem(`${this.key}:listen`, 'offline');
    else clearSyncProblem(`${this.key}:listen`);
    // Skip snapshots caused by our own pending writes to avoid loops
    if (snap.metadata.hasPendingWrites) return;
    if (!snap.exists()) {
      // No remote data yet — push our local data up
      this.firestorePersist(this.cache);
      return;
    }
    const remote = snap.data() as { v: number; serialized: string; writtenAt?: number } | null;
    if (!remote?.serialized) return;

    let parsed: T;
    try {
      parsed = JSON.parse(remote.serialized, reviver) as T;
    } catch (e) {
      console.warn(`[firestore] parse error for ${this.key}`, e);
      return;
    }

    // ── Per-entity merge path (clock-skew-proof) ──────────────
    // Merge remote with local by each entity's own timestamp rather than
    // trusting a device-clock document timestamp. A stale session can no
    // longer resurrect completed/deleted entities, and concurrent edits
    // on different devices are preserved instead of clobbered.
    if (this.entityMerge) {
      const merged = this.entityMerge(parsed, this.cache);
      this._suppressFirestoreWrite = true;
      this.cache = merged;
      this.localPersist(merged);
      this.listeners.forEach(l => l());
      this._suppressFirestoreWrite = false;
      // If we hold data the remote is missing, push the merged view back
      // so other devices converge. Compare what we would ACTUALLY write
      // (the post-transform working set) against the remote snapshot —
      // comparing the full merged view would always differ once archived
      // history is folded into the cache, causing an endless write-back
      // loop. Canonical compare also avoids key-order false positives.
      const wouldWrite = this.firestoreTransform ? this.firestoreTransform(merged) : merged;
      if (hasDataRemoteLacks(wouldWrite, parsed)) {
        this.firestorePersist(merged);
      }
      return;
    }

    // ── Legacy whole-document path (writtenAt guard) ──────────
    // Reject snapshots that are older than our last local write. This
    // prevents a slow Firestore delivery from overwriting a more-recent
    // local change on slices that don't use per-entity merge.
    const remoteWrittenAt = remote.writtenAt ?? 0;
    if (this._lastLocalWriteAt > 0 && remoteWrittenAt < this._lastLocalWriteAt) {
      return;
    }
    try {
      const merged = this.firestoreRecvMerge ? this.firestoreRecvMerge(parsed, this.cache) : parsed;
      this._suppressFirestoreWrite = true;
      this.cache = merged;
      this.localPersist(merged);
      this.listeners.forEach(l => l());
    } catch (e) {
      console.warn(`[firestore] merge error for ${this.key}`, e);
    } finally {
      this._suppressFirestoreWrite = false;
    }
  }

  disconnectFirestore() {
    if (this._resubTimer) { clearTimeout(this._resubTimer); this._resubTimer = undefined; }
    this.firestoreUnsub?.();
    this.firestoreUnsub = undefined;
    this.firestoreDoc = undefined;
  }
}

/** Serialize/deserialize a Date-aware value (used by backup). */
export const json = {
  stringify: <T>(v: T) => JSON.stringify(v, replacer),
  parse: <T>(s: string): T => JSON.parse(s, reviver) as T,
};
