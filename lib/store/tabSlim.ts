// ─────────────────────────────────────────────────────────────────
// Keep tab payloads small.
//
// Every LineItem embeds a full copy of its Product. On the device where a
// product photo was uploaded, that copy carried the base64 `image`; room folios
// copied the whole room including up to 6 base64 `gallery` photos and the
// website `longDescription`. Those copies pushed the live `tabs` document back
// over Firestore's 1 MB limit (Dec 2026), freezing sync again. Nothing reads
// those fields from a line item — the menu grid renders from the products slice.
//
// Deleted tabs only need to exist long enough to propagate the deletion, so
// tombstones are reduced to a small stub.
// ─────────────────────────────────────────────────────────────────

import type { LineItem, Product, Tab } from '../types';

const HEAVY_PRODUCT_FIELDS = ['image', 'gallery', 'longDescription'] as const;

/** Product without the heavy website/display fields. Same object if nothing to strip. */
export function slimProduct(p: Product): Product {
  if (!p || !HEAVY_PRODUCT_FIELDS.some(k => (p as unknown as Record<string, unknown>)[k] !== undefined)) return p;
  const { image: _i, gallery: _g, longDescription: _l, ...rest } = p;
  return rest as Product;
}

function slimLine(li: LineItem): LineItem {
  const product = slimProduct(li.product);
  return product === li.product ? li : { ...li, product };
}

/**
 * Slim one tab. Returns the SAME object when there's nothing to strip, so
 * identity-based change detection (tab stamping) and cheap compares still work.
 */
export function slimTab(t: Tab): Tab {
  if (t.deleted) {
    if (t.items.length === 0) return t;
    // Tombstone stub: enough for merge (id, deleted, stamps) and nothing else.
    return {
      id: t.id,
      customerName: '',
      type: t.type,
      label: '',
      items: [],
      openedAt: t.openedAt,
      status: t.status,
      ...(t.paidAt ? { paidAt: t.paidAt } : {}),
      ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}),
      deleted: true,
    };
  }
  let changed = false;
  const items = t.items.map(li => {
    const s = slimLine(li);
    if (s !== li) changed = true;
    return s;
  });
  return changed ? { ...t, items } : t;
}

export function slimTabs(tabs: Tab[]): Tab[] {
  let changed = false;
  const out = tabs.map(t => {
    const s = slimTab(t);
    if (s !== t) changed = true;
    return s;
  });
  return changed ? out : tabs;
}
