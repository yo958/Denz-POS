// node --test tests/unit/   (Node ≥ 23.6 loads the .ts directly)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webOrderLines } from '../../lib/domain/webOrders.ts';

const catalogue = [
  { id: 'latte', name: 'Latte', price: 90, category: 'coffee', description: '', stock: null, lowStockAt: null },
  { id: 'cake', name: 'Cake', price: 120, category: 'food', description: '', stock: null, lowStockAt: null },
  { id: 'old', name: 'Old Item', price: 50, category: 'food', description: '', stock: null, lowStockAt: null, archived: true },
];

test('charges catalogue price, never the price the customer sent', () => {
  const { lines, problems } = webOrderLines([{ productId: 'latte', name: 'Latte', price: 1, qty: 2 }], catalogue);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].product.price, 90);
  assert.equal(lines[0].product.name, 'Latte');
  assert.equal(lines[0].qty, 2);
  assert.match(problems[0], /website said 1, charged menu price 90/);
});

test('unknown, archived and spoofed-name products are not added and are flagged', () => {
  const { lines, problems } = webOrderLines([
    { productId: 'nope', name: 'Free Champagne', price: 0, qty: 1 },
    { productId: 'old', name: 'Old Item', price: 50, qty: 1 },
    { productId: 'cake', name: 'Gold Bar', price: 120, qty: 1 },
  ], catalogue);
  assert.deepEqual(lines.map(l => l.product.name), ['Cake']); // name comes from the catalogue
  assert.equal(problems.length, 2);
  assert.ok(problems.every(p => /not on the menu/.test(p)));
});

test('bad quantities are rejected', () => {
  const { lines, problems } = webOrderLines([
    { productId: 'latte', qty: -3 }, { productId: 'latte', qty: 0 }, { productId: 'latte', qty: 1.5 },
    { productId: 'latte', qty: 1000 }, { productId: 'latte', qty: '2' },
  ], catalogue);
  assert.equal(lines.length, 0);
  assert.equal(problems.length, 5);
});

test('matching price → no problems; missing items → empty', () => {
  assert.deepEqual(webOrderLines([{ productId: 'cake', price: 120, qty: 1 }], catalogue).problems, []);
  assert.deepEqual(webOrderLines(undefined, catalogue), { lines: [], problems: [] });
});
