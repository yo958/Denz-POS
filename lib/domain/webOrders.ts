// ─────────────────────────────────────────────────────────────────
// Turn a website café order into POS tab lines using CATALOGUE prices.
// Website orders are written by anonymous customers, so the item `price`
// and `name` they carry are untrusted and never used for charging.
// ─────────────────────────────────────────────────────────────────

import type { LineItem, Product } from '../types';

export interface WebOrderItem {
  productId: string;
  name?: string;
  price?: number;
  qty?: number;
  note?: string | null;
}

export interface WebOrderLines {
  lines: LineItem[];
  /** Human-readable problems for staff (unknown product, bad qty, price differs …). */
  problems: string[];
}

const MAX_QTY = 50;

// Same format as lib/domain/id.ts newId('li'); inlined so this file has no
// runtime imports and tests/unit can load it directly with Node.
const lineId = () => `li-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function webOrderLines(items: WebOrderItem[] | undefined, catalogue: Product[]): WebOrderLines {
  const lines: LineItem[] = [];
  const problems: string[] = [];
  for (const i of items ?? []) {
    const label = String(i?.name ?? i?.productId ?? '?').slice(0, 60);
    const product = catalogue.find(p => p.id === i?.productId);
    if (!product || product.archived) {
      problems.push(`"${label}" is not on the menu — not added`);
      continue;
    }
    const qty = typeof i.qty === 'number' ? i.qty : NaN;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      problems.push(`${product.name}: invalid quantity (${String(i.qty).slice(0, 10)}) — not added`);
      continue;
    }
    if (typeof i.price === 'number' && i.price !== product.price) {
      problems.push(`${product.name}: website said ${i.price}, charged menu price ${product.price}`);
    }
    lines.push({
      id: lineId(),
      productId: product.id,
      product,
      qty,
      note: typeof i.note === 'string' ? i.note.slice(0, 200) : '',
      modifiers: [],
    });
  }
  return { lines, problems };
}
