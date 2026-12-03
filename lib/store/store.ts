// ─────────────────────────────────────────────────────────────────
// Central store — slices of versioned localStorage + cross-tab sync
// via BroadcastChannel. Use the React hook `useSlice()` to subscribe.
// ─────────────────────────────────────────────────────────────────

import type {
  AuditAction, AuditEntry, Bill, BillTag, CoworkSpace, Customer, Equipment, KitchenTicket, LineItem, ModifierGroup, Product,
  Settings, Shift, Staff, Stay, Tab,
} from '../types';
import { StorageSlice } from './storage';
import {
  SEED_AUDIT, SEED_CUSTOMERS, SEED_EQUIPMENT, SEED_MODIFIER_GROUPS, SEED_PRODUCTS, SEED_SETTINGS, SEED_SHIFT,
  SEED_SPACES, SEED_STAFF, SEED_STAYS, SEED_TABS, SEED_TICKETS,
} from './seed';
import { newId } from '../domain/id';
import { db, ensureAuth } from '../firebase';
import { doc } from 'firebase/firestore';
import { isArchived, upsertSettledTabs } from './tabArchive';
import { businessDayStartMs } from '../domain/businessDay';
import { slimTab, slimTabs } from './tabSlim';

const FS = (name: string) => doc(db, 'stores', 'default', 'slices', name);

const CHANNEL = 'denz-pos';
const CURRENT_SCHEMA = 1;

/** Tombstones older than this are purged during merge (safe: by then every
 *  device has seen the deletion). */
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Effective "last touched" time for a tab. Falls back to paidAt then openedAt
 *  so legacy tabs without an `updatedAt` still order sensibly — a paid version
 *  (has paidAt) beats a stale open version of the same tab. */
function tabStamp(t: Tab): number {
  const d = t.updatedAt ?? t.paidAt ?? t.openedAt;
  const ms = d ? new Date(d).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}

/** Stable key for a line item (id, or productId for legacy id-less lines). */
function lineKey(li: LineItem): string {
  return li.id ?? `p:${li.productId}`;
}

/**
 * Reconcile two versions of the SAME tab seen on two devices.
 *
 * While BOTH versions are still open, union their line items by id so that a
 * concurrent add on another device is never dropped — the common case when two
 * staff build up one table's order at the same time (counter + phone). The
 * newer version wins for shared lines and for all scalar fields (status,
 * discount, customer, etc.).
 *
 * If either side is already settled (paid/refunded) or deleted, we do NOT
 * merge items — the newest whole-tab state wins, so we never inject items into
 * a closed tab or un-close a settled one.
 */
function reconcileTab(a: Tab, b: Tab): Tab {
  const newer = tabStamp(a) >= tabStamp(b) ? a : b;
  const older = newer === a ? b : a;
  if (newer.status !== 'open' || older.status !== 'open' || newer.deleted || older.deleted) {
    return newer;
  }
  const byKey = new Map<string, LineItem>();
  for (const li of newer.items) byKey.set(lineKey(li), li);
  for (const li of older.items) {
    const k = lineKey(li);
    if (!byKey.has(k)) byKey.set(k, li); // line only on the other device — keep it
  }
  return { ...newer, items: [...byKey.values()] };
}

/**
 * Merge two tab lists entity-by-entity: for each id, reconcile the two versions
 * (see reconcileTab). Old tombstones are dropped. This replaces the old
 * whole-array last-write-wins that let a stale device overwrite completed tabs
 * and let concurrent edits clobber each other.
 */
export function mergeTabs(remote: Tab[], local: Tab[]): Tab[] {
  const byId = new Map<string, Tab>();
  for (const t of local) byId.set(t.id, t);
  for (const t of remote) {
    const cur = byId.get(t.id);
    byId.set(t.id, cur ? reconcileTab(cur, t) : t);
  }
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  // Slim on read/merge too, so legacy copies that still embed product images
  // (or full-body tombstones) shrink everywhere as soon as they're seen.
  return [...byId.values()]
    .filter(t => !(t.deleted && tabStamp(t) < cutoff))
    .map(slimTab);
}

/**
 * Does this tab belong in the small, real-time-synced `tabs` document — i.e. is
 * it part of what every device loads on open? JD's rule: open tabs plus tabs
 * closed today. Concretely:
 *   - every open tab;
 *   - tabs settled since the start of the business day (local midnight in the
 *     venue's timezone, default Asia/Bangkok) — or since the current shift
 *     opened, if a shift is still open from before midnight, so the Z report
 *     stays complete;
 *   - settled desk/room bookings that are still running (`bookingEndsAt` in
 *     the future): a monthly desk paid last week still occupies the desk, and
 *     the coworking board and website availability read it from here;
 *   - older settled tabs edited/refunded today (Z report counts refunds by time);
 *   - recent tombstones, so deletions propagate.
 * Everything else lives only in the per-document archive and is fetched on
 * demand by the screens that need it (Reports, History, Customers, …).
 *
 * Must be deterministic across devices (no per-device state), otherwise two
 * devices would keep rewriting the document with different working sets.
 */
function liveWindowStartMs(now: number): number {
  const tz = _store?.settings.get()?.venue?.timezone || 'Asia/Bangkok';
  const dayStart = businessDayStartMs(tz, now);
  const shift = _store?.shift.get();
  const shiftOpen = shift && !shift.closedAt ? new Date(shift.openedAt as unknown as string).getTime() : NaN;
  return Number.isFinite(shiftOpen) ? Math.min(dayStart, shiftOpen) : dayStart;
}

function keepInLiveSync(t: Tab, now: number, windowStart: number): boolean {
  if (t.deleted) return tabStamp(t) >= now - TOMBSTONE_TTL_MS; // keep tombstone until it can propagate
  if (t.status === 'open') return true;
  if (t.status === 'paid' || t.status === 'refunded') {
    if (t.bookingEndsAt && new Date(t.bookingEndsAt as unknown as string).getTime() > now) return true;
    const paidMs = t.paidAt ? new Date(t.paidAt as unknown as string).getTime() : tabStamp(t);
    // Settled today, OR touched today (e.g. an older tab refunded/edited
    // during this shift — the Z report counts refunds by refund time).
    return paidMs >= windowStart || tabStamp(t) >= windowStart;
  }
  return true; // unknown status — keep, to be safe
}

/** The live working set (slimmed) — what's synced in the `tabs` document. */
function tabsLiveSet(tabs: Tab[]): Tab[] {
  const now = Date.now();
  const windowStart = liveWindowStartMs(now);
  return slimTabs(tabs.filter(t => keepInLiveSync(t, now, windowStart)));
}

/** What THIS device keeps in localStorage: the live set, plus any settled tab
 *  whose archive copy this device hasn't confirmed yet (so a failed archive
 *  write can never lose a paid tab). The archive itself is never stored. */
function tabsLocalSet(tabs: Tab[]): Tab[] {
  const now = Date.now();
  const windowStart = liveWindowStartMs(now);
  return slimTabs(tabs.filter(t =>
    keepInLiveSync(t, now, windowStart) ||
    (!t.deleted && (t.status === 'paid' || t.status === 'refunded') && !isArchived(t))));
}

class Store {
  readonly settings = new StorageSlice<Settings>('denz.settings', CURRENT_SCHEMA, () => SEED_SETTINGS);
  readonly staff    = new StorageSlice<Staff[]>('denz.staff',    CURRENT_SCHEMA, () => SEED_STAFF);
  readonly products = new StorageSlice<Product[]>(
    'denz.products', CURRENT_SCHEMA, () => SEED_PRODUCTS,
    undefined,
    // Strip base64 images before writing to Firestore — keeps the slice under 1 MB.
    // Images are written separately to `product-images/{id}`.
    (products) => products.map(({ image: _img, ...p }) => p as Product),
    // When a Firestore snapshot arrives (without images), restore local images.
    (remote, local) => {
      const localById = new Map(local.map(p => [p.id, p.image]));
      return remote.map(p => ({ ...p, image: localById.get(p.id) ?? p.image }));
    },
  );
  readonly modifierGroups = new StorageSlice<ModifierGroup[]>('denz.modifierGroups', CURRENT_SCHEMA, () => SEED_MODIFIER_GROUPS);
  readonly tabs     = new StorageSlice<Tab[]>(
    'denz.tabs', CURRENT_SCHEMA, () => SEED_TABS,
    undefined,                // migrate
    tabsLiveSet,              // firestoreTransform — sync only the live working set
    undefined,                // firestoreRecvMerge
    mergeTabs,                // entityMerge — per-tab conflict resolution across devices
    tabsLocalSet,             // localTransform — keep phones well under their storage quota
  );
  readonly stays    = new StorageSlice<Stay[]>('denz.stays',     CURRENT_SCHEMA, () => SEED_STAYS);
  readonly shift    = new StorageSlice<Shift | null>('denz.shift', CURRENT_SCHEMA, () => SEED_SHIFT);
  readonly tickets   = new StorageSlice<KitchenTicket[]>('denz.tickets',   CURRENT_SCHEMA, () => SEED_TICKETS);
  readonly audit     = new StorageSlice<AuditEntry[]>('denz.audit',       CURRENT_SCHEMA, () => SEED_AUDIT);
  readonly customers  = new StorageSlice<Customer[]>('denz.customers',    CURRENT_SCHEMA, () => SEED_CUSTOMERS);
  readonly spaces     = new StorageSlice<CoworkSpace[]>('denz.spaces',    CURRENT_SCHEMA, () => SEED_SPACES);
  readonly equipment  = new StorageSlice<Equipment[]>('denz.equipment',   CURRENT_SCHEMA, () => SEED_EQUIPMENT);
  readonly bills      = new StorageSlice<Bill[]>('denz.bills',            CURRENT_SCHEMA, () => []);
  readonly billTags   = new StorageSlice<BillTag[]>('denz.billTags',      CURRENT_SCHEMA, () => []);

  /** Map of storage key -> slice for cross-tab sync. */
  private readonly slicesByKey: Map<string, { refresh(): void }>;
  private readonly channel?: BroadcastChannel;

  constructor() {
    const entries: [string, { refresh(): void }][] = [
      [this.settings.storageKey, this.settings],
      [this.staff.storageKey,    this.staff],
      [this.products.storageKey, this.products],
      [this.modifierGroups.storageKey, this.modifierGroups],
      [this.tabs.storageKey,     this.tabs],
      [this.stays.storageKey,    this.stays],
      [this.shift.storageKey,    this.shift],
      [this.tickets.storageKey,   this.tickets],
      [this.audit.storageKey,     this.audit],
      [this.customers.storageKey,  this.customers],
      [this.spaces.storageKey,     this.spaces],
      [this.equipment.storageKey,  this.equipment],
      [this.bills.storageKey,      this.bills],
      [this.billTags.storageKey,   this.billTags],
    ];
    this.slicesByKey = new Map(entries);

    // Auto-stamp tab mutations (must run before the BroadcastChannel wrap so
    // that wrap composes on top of the stamping set).
    this.applyTabStamping();
    // Archive every settled tab this device sees — its own payments AND ones
    // merged in from other devices (also backfills deleted stubs from
    // tombstones). Idempotent + deduped, so it's cheap on every change.
    this.tabs.subscribe(() => {
      try { upsertSettledTabs(this.tabs.get()); } catch { /* never block */ }
    });

    // Connect all slices to Firestore after anonymous auth is ready
    if (typeof window !== 'undefined') {
      ensureAuth().then(() => {
        this.settings.connectFirestore(FS('settings'));
        this.staff.connectFirestore(FS('staff'));
        this.products.connectFirestore(FS('products'));
        this.modifierGroups.connectFirestore(FS('modifierGroups'));
        this.tabs.connectFirestore(FS('tabs'));
        this.stays.connectFirestore(FS('stays'));
        this.shift.connectFirestore(FS('shift'));
        this.tickets.connectFirestore(FS('tickets'));
        this.audit.connectFirestore(FS('audit'));
        this.customers.connectFirestore(FS('customers'));
        this.spaces.connectFirestore(FS('spaces'));
        this.equipment.connectFirestore(FS('equipment'));
        this.bills.connectFirestore(FS('bills'));
        this.billTags.connectFirestore(FS('billTags'));

        // The archive is NOT loaded here (v1.12.37) — screens that need older
        // tabs query it on demand (see useTabsSince / tabArchive.ts).
        // Self-heal: make sure anything already settled in the cache is archived
        // (idempotent + deduped). New settlements are archived on mutation below.
        upsertSettledTabs(this.tabs.get());
      });
    }

    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      this.channel = new BroadcastChannel(CHANNEL);

      // Re-broadcast our own writes so other tabs refresh their slice from storage.
      const wrap = (slice: StorageSlice<unknown>) => {
        const original = slice.set.bind(slice);
        slice.set = (updater) => {
          original(updater as never);
          this.channel?.postMessage({ key: slice.storageKey });
        };
      };
      for (const slice of [
        this.settings, this.staff, this.products, this.modifierGroups, this.tabs,
        this.stays, this.shift, this.tickets, this.audit, this.customers, this.spaces, this.equipment,
        this.bills, this.billTags,
      ]) {
        wrap(slice as unknown as StorageSlice<unknown>);
      }

      this.channel.addEventListener('message', e => {
        const key = (e.data as { key?: string } | null)?.key;
        if (key) this.slicesByKey.get(key)?.refresh();
      });
    }
  }

  /**
   * Wrap `tabs.set` so every mutation stamps changed/created tabs with a fresh
   * `updatedAt`, and converts any removed tab into a soft-delete tombstone.
   * This centralizes the per-tab timestamping the Firestore merge relies on, so
   * individual call sites don't have to remember to set it. Unchanged tabs keep
   * their object identity (updaters return the same reference for untouched
   * rows) and are left alone.
   */
  private applyTabStamping() {
    const slice = this.tabs;
    const original = slice.set.bind(slice);
    slice.set = (updater: Tab[] | ((prev: Tab[]) => Tab[])) => {
      original((prev: Tab[]) => {
        const next = typeof updater === 'function'
          ? (updater as (p: Tab[]) => Tab[])(prev)
          : updater;
        const now = new Date();
        const prevById = new Map(prev.map(t => [t.id, t]));
        // Stamp new or modified tabs (identity change signals a mutation).
        const stamped = next.map(t => {
          const old = prevById.get(t.id);
          if (old === t) return t;
          if (!old && adopting.has(t.id)) return slimTab(t); // see adoptTab
          // Slim at source: new lines must not carry product photos.
          return slimTab({ ...t, updatedAt: now });
        });
        // Any tab present before but gone now becomes a tombstone so the
        // deletion propagates instead of being silently resurrected elsewhere.
        const nextIds = new Set(next.map(t => t.id));
        const tombstones = prev
          .filter(t => !nextIds.has(t.id) && !t.deleted)
          .map(t => slimTab({ ...t, deleted: true, updatedAt: now }));
        const result = tombstones.length ? [...stamped, ...tombstones] : stamped;
        // Mirror any newly-settled tab to the per-document archive so paid
        // history is durable and cross-device even after it ages out of the
        // live sync window. Deduped by updatedAt inside; safe to call always.
        try { upsertSettledTabs(result); } catch { /* never block a tab write */ }
        return result;
      });
    };
  }

  /* ── Audit helper ───────────────────────────────────────────── */
  log(action: AuditAction, detail: string, staffId?: string) {
    this.audit.set(prev => [
      { id: newId('aud'), at: new Date(), action, staffId, detail },
      ...prev,
    ].slice(0, 1000)); // keep last 1000 entries
  }

  /* ── Wipe + reseed (factory reset) ──────────────────────────── */
  wipe() {
    if (typeof window === 'undefined') return;
    for (const slice of this.slicesByKey.values()) {
      window.localStorage.removeItem((slice as unknown as { storageKey: string }).storageKey);
      slice.refresh();
    }
  }
}

let _store: Store | null = null;
/** Tab ids being adopted from the archive — inserted WITHOUT a new stamp. */
const adopting = new Set<string>();

/**
 * Bring a tab that came from the archive (History, Customers, receipts…) into
 * the live store before mutating it, so the usual `tabs.set(prev => prev.map…)`
 * edit applies. The edited version is then re-archived automatically; an old
 * settled tab won't be re-added to the live sync document.
 */
export function adoptTab(tab: Tab) {
  const s = getStore();
  if (s.tabs.get().some(t => t.id === tab.id)) return;
  // Keep the archived version's own `updatedAt`: adopting is not an edit, and
  // an edit made in the same millisecond must still count as newer.
  adopting.add(tab.id);
  try {
    s.tabs.set(prev => prev.some(t => t.id === tab.id) ? prev : [tab, ...prev]);
  } finally {
    adopting.delete(tab.id);
  }
}
export function getStore(): Store {
  if (!_store) _store = new Store();
  return _store;
}

export type { Store };
