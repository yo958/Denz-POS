// ─────────────────────────────────────────────────────────────────
// Tab archive — settled-tab history stored as INDIVIDUAL Firestore documents
// (one per tab, `stores/default/tab-archive/{id}`).
//
// The live `tabs` slice only carries the working set (open tabs, tabs closed
// this business day, active desk/room bookings, recent tombstones — see
// `keepInLiveSync` in store.ts). Everything older lives only here.
//
// v1.12.37: the archive is NEVER bulk-loaded on start and never written to
// localStorage. (Before, every device pulled every archived tab into memory
// AND localStorage on each open — on an iPhone that's a slow start and a big
// slice of Safari's ~5 MB quota.) Screens that need older tabs (Reports,
// History, Customers, Calendar, receipts, backups) query it on demand by date
// range via `fetchArchivedTabsSince` / `useTabsSince`, in memory only.
// ─────────────────────────────────────────────────────────────────

'use client';

import {
  collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc, startAfter, where,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import { json } from './storage';
import type { Tab } from '../types';
import { slimTab } from './tabSlim';
import { clearSyncProblem, reportSyncProblem } from './syncStatus';

const ARCHIVE_SCHEMA = 1;
const PAGE_SIZE = 200;
const archiveCol = () => collection(db, 'stores', 'default', 'tab-archive');
const archiveDoc = (id: string) => doc(db, 'stores', 'default', 'tab-archive', id);

/** id -> updatedAt(ms) of versions CONFIRMED written by this device, so
 *  repeated sweeps skip unchanged tabs. Small: pruned to recent entries. */
const KNOWN_KEY = 'denz.tabArchive.known';
const KNOWN_TTL_MS = 45 * 24 * 60 * 60 * 1000;

function loadKnown(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(window.localStorage.getItem(KNOWN_KEY) || '{}'); } catch { return {}; }
}
function saveKnown(m: Record<string, number>) {
  if (typeof window === 'undefined') return;
  const cutoff = Date.now() - KNOWN_TTL_MS;
  for (const [id, vk] of Object.entries(m)) if (vk / 2 < cutoff) delete m[id];
  try { window.localStorage.setItem(KNOWN_KEY, JSON.stringify(m)); } catch { /* quota — ignore */ }
}
const known = loadKnown();
/** Writes currently in flight (so repeated sweeps don't duplicate them). */
const inflight = new Set<string>();

function stampMs(t: Tab): number {
  const d = (t.updatedAt ?? t.paidAt ?? t.openedAt) as unknown as string | Date | undefined;
  const ms = d ? new Date(d).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}
/** Version key for dedupe: stamp + deleted flag, so a deletion stamped in the
 *  same millisecond as the previous version is still written. */
const versionKey = (t: Tab) => stampMs(t) * 2 + (t.deleted ? 1 : 0);
const toMs = (d: unknown) => {
  const ms = d ? new Date(d as string).getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Settled (paid or refunded) — including a settled tab that was later deleted. */
function wasSettled(t: Tab): boolean {
  return t.status === 'paid' || t.status === 'refunded';
}

/**
 * Has this device CONFIRMED that this exact version is in the archive? Used
 * only to decide what this device may drop from its own localStorage — a
 * failed archive write must never lose a paid tab.
 */
export function isArchived(t: Tab): boolean {
  return known[t.id] === versionKey(t);
}

/**
 * Mirror settled tabs to the archive. Idempotent, deduped by `updatedAt`, so
 * it's cheap to call on every tab mutation and every merged snapshot.
 *
 * A settled tab that is DELETED is written as a deleted stub: otherwise, once
 * the live tombstone expires (30 days) the archive's paid copy would bring the
 * deleted tab back into History / Reports.
 */
export function upsertSettledTabs(tabs: Tab[]): void {
  if (typeof window === 'undefined') return;
  const pending = tabs.filter(t =>
    wasSettled(t) && known[t.id] !== versionKey(t) && !inflight.has(`${t.id}@${versionKey(t)}`));
  if (pending.length === 0) return;
  for (const t of pending) {
    const ms = stampMs(t);
    const vk = versionKey(t);
    const flightKey = `${t.id}@${vk}`;
    inflight.add(flightKey);
    const slim = slimTab(t);
    setDoc(archiveDoc(t.id), {
      v: ARCHIVE_SCHEMA,
      serialized: json.stringify(slim),
      paidAtMs: toMs(t.paidAt) ?? ms,
      updatedAtMs: ms,
      deleted: !!t.deleted,
      type: t.type,
      ...(t.customerId ? { customerId: t.customerId } : {}),
    }).then(() => {
      known[t.id] = vk; // only once the server has it (see isArchived)
      saveKnown(known);
      clearSyncProblem('tab-archive');
    }).catch(e => {
      console.warn('[tabArchive] write failed', t.id, e); // a later sweep retries
      reportSyncProblem('tab-archive', 'unsynced');
    }).finally(() => {
      inflight.delete(flightKey);
    });
  }
}

function parseDoc(d: { data(): unknown }): Tab | null {
  const data = d.data() as { serialized?: string } | undefined;
  if (!data?.serialized) return null;
  try { return slimTab(json.parse<Tab>(data.serialized)); } catch { return null; }
}

/** Session memory cache: sinceMs -> { at, promise }. Never persisted. */
const cache = new Map<number, { at: number; promise: Promise<Tab[]> }>();
const CACHE_TTL_MS = 60_000;

/**
 * All archived tabs paid at or after `sinceMs` (use 0 for all time), fetched
 * in pages by `paidAtMs` (single-field range + orderBy on the same field — no
 * composite index needed). Includes deleted stubs so callers can suppress
 * deleted tabs; `useTabsSince` filters them out. Memory-only, cached briefly.
 */
export function fetchArchivedTabsSince(sinceMs: number): Promise<Tab[]> {
  const hit = cache.get(sinceMs);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  const promise = (async () => {
    const out: Tab[] = [];
    let cursor: QueryDocumentSnapshot | undefined;
    for (;;) {
      const q = cursor
        ? query(archiveCol(), where('paidAtMs', '>=', sinceMs), orderBy('paidAtMs'), startAfter(cursor), limit(PAGE_SIZE))
        : query(archiveCol(), where('paidAtMs', '>=', sinceMs), orderBy('paidAtMs'), limit(PAGE_SIZE));
      const snap = await getDocs(q);
      snap.forEach(d => { const t = parseDoc(d); if (t) out.push(t); });
      if (snap.size < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
    return out;
  })();
  cache.set(sinceMs, { at: Date.now(), promise });
  promise.catch(() => cache.delete(sinceMs));
  return promise;
}

/** One archived tab by id (receipts, old room folios). Null if missing/deleted. */
export async function fetchArchivedTab(id: string): Promise<Tab | null> {
  try {
    const snap = await getDoc(archiveDoc(id));
    if (!snap.exists()) return null;
    const t = parseDoc(snap);
    return t && !t.deleted ? t : null;
  } catch (e) {
    console.warn('[tabArchive] fetch failed', id, e);
    return null;
  }
}

/** Drop cached range results (e.g. after a local settle/delete). */
export function invalidateArchiveCache() {
  cache.clear();
}
