// Firestore rules tests — run inside the emulator (see tests/rules/README.md).
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where,
} from 'firebase/firestore';

let env;
const RULES = readFileSync(process.env.RULES_FILE ?? new URL('../../firestore.rules', import.meta.url), 'utf8');

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-denz-rules',
    firestore: { rules: RULES, host: '127.0.0.1', port: 8080 },
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'staff-access/staff1'),   { role: 'staff',   active: true,  staffId: 's1', name: 'S', email: 's@x', updatedAt: '' });
    await setDoc(doc(db, 'staff-access/manager1'), { role: 'manager', active: true,  staffId: 'm1', name: 'M', email: 'm@x', updatedAt: '' });
    await setDoc(doc(db, 'staff-access/gone1'),    { role: 'manager', active: false, staffId: 'g1', name: 'G', email: 'g@x', updatedAt: '' });
    for (const s of ['tabs', 'stays', 'staff', 'customers', 'products', 'spaces', 'equipment', 'settings', 'audit', 'tickets']) {
      await setDoc(doc(db, `stores/default/slices/${s}`), { v: 1, serialized: '[]' });
    }
    await setDoc(doc(db, 'stores/default/tab-archive/t1'), { x: 1 });
    await setDoc(doc(db, 'venue-settings/gmail-prod'), { refreshToken: 'secret' });
    await setDoc(doc(db, 'venue-settings/openai'), { apiKey: 'secret' });
    await setDoc(doc(db, 'venue-settings/google-reviews'), { reviews: [] });
    await setDoc(doc(db, 'venue-settings/google-reviews-config'), { apiKey: 'secret' });
    await setDoc(doc(db, 'website-orders/wo_1_aaaaaa'), { id: 'wo_1_aaaaaa', status: 'pending', userId: 'cust1', customerName: 'A', customerEmail: 'a@x' });
    await setDoc(doc(db, 'website-orders/wo_2_bbbbbb'), { id: 'wo_2_bbbbbb', status: 'pending', userId: 'cust2', customerName: 'B', customerEmail: 'b@x' });
    await setDoc(doc(db, 'blog-posts/draft'), { status: 'draft' });
    await setDoc(doc(db, 'blog-posts/pub'), { status: 'published' });
  });
});

// Identities: website customer (email/password), anonymous (Kitchen View / REST sign-up),
// unauthenticated, active staff, manager, deactivated staff.
const customer = () => env.authenticatedContext('cust1', { email: 'a@x', firebase: { sign_in_provider: 'password' } }).firestore();
const anon     = () => env.authenticatedContext('anon1', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const nobody   = () => env.unauthenticatedContext().firestore();
const staff    = () => env.authenticatedContext('staff1').firestore();
const manager  = () => env.authenticatedContext('manager1').firestore();
const gone     = () => env.authenticatedContext('gone1').firestore();

const outsiders = { customer, anon, nobody, deactivated: gone };

for (const [who, db] of Object.entries(outsiders)) {
  test(`${who}: cannot read or write private POS slices`, async () => {
    for (const s of ['tabs', 'stays', 'staff', 'customers', 'audit', 'tickets']) {
      await assertFails(getDoc(doc(db(), `stores/default/slices/${s}`)));
      await assertFails(setDoc(doc(db(), `stores/default/slices/${s}`), { v: 1, serialized: '[]' }));
    }
    await assertFails(getDoc(doc(db(), 'stores/default/tab-archive/t1')));
    await assertFails(getDocs(collection(db(), 'stores/default/tab-archive')));
  });
  test(`${who}: cannot write even public slices`, async () => {
    await assertFails(setDoc(doc(db(), 'stores/default/slices/products'), { v: 1, serialized: '[]' }));
  });
  test(`${who}: can read public slices`, async () => {
    for (const s of ['products', 'spaces', 'equipment', 'settings']) {
      await assertSucceeds(getDoc(doc(db(), `stores/default/slices/${s}`)));
    }
  });
  test(`${who}: cannot read/write venue-settings secrets`, async () => {
    for (const d of ['gmail-prod', 'openai', 'google-reviews-config']) {
      await assertFails(getDoc(doc(db(), `venue-settings/${d}`)));
      await assertFails(setDoc(doc(db(), `venue-settings/${d}`), { x: 1 }));
    }
    await assertSucceeds(getDoc(doc(db(), 'venue-settings/google-reviews')));
    await assertFails(setDoc(doc(db(), 'venue-settings/google-reviews'), { reviews: [] }));
  });
  test(`${who}: cannot grant itself staff access`, async () => {
    await assertFails(setDoc(doc(db(), `staff-access/${who}`), { role: 'manager', active: true }));
    await assertFails(setDoc(doc(db(), 'staff-access/cust1'), { role: 'manager', active: true }));
    await assertFails(getDoc(doc(db(), 'staff-access/manager1')));
  });
  test(`${who}: cannot write CMS collections`, async () => {
    await assertFails(setDoc(doc(db(), 'blog-posts/x'), { status: 'published' }));
    await assertFails(setDoc(doc(db(), 'page-content/home'), { a: 1 }));
    await assertFails(setDoc(doc(db(), 'product-images/p1'), { image: 'x' }));
    await assertFails(getDoc(doc(db(), 'blog-posts/draft')));
    await assertSucceeds(getDoc(doc(db(), 'blog-posts/pub')));
  });
  test(`${who}: cannot list all website orders or edit them`, async () => {
    await assertFails(getDocs(collection(db(), 'website-orders')));
    await assertFails(updateDoc(doc(db(), 'website-orders/wo_1_aaaaaa'), { status: 'accepted' }));
    await assertFails(deleteDoc(doc(db(), 'website-orders/wo_1_aaaaaa')));
    // single order by id (status page) is still readable
    await assertSucceeds(getDoc(doc(db(), 'website-orders/wo_2_bbbbbb')));
  });
}

for (const [who, db] of Object.entries({ staff, manager })) {
  test(`${who}: full POS access`, async () => {
    for (const s of ['tabs', 'stays', 'staff', 'customers', 'products']) {
      await assertSucceeds(getDoc(doc(db(), `stores/default/slices/${s}`)));
      await assertSucceeds(setDoc(doc(db(), `stores/default/slices/${s}`), { v: 1, serialized: '[]' }));
    }
    await assertSucceeds(getDocs(collection(db(), 'stores/default/tab-archive')));
    await assertSucceeds(getDocs(collection(db(), 'website-orders')));
    await assertSucceeds(updateDoc(doc(db(), 'website-orders/wo_1_aaaaaa'), { status: 'accepted' }));
    await assertSucceeds(setDoc(doc(db(), 'blog-posts/x'), { status: 'draft' }));
    await assertSucceeds(getDoc(doc(db(), 'blog-posts/draft')));
    await assertSucceeds(getDocs(collection(db(), 'staff-access')));
  });
  test(`${who}: cannot read or write venue-settings secrets (Admin SDK only)`, async () => {
    for (const d of ['gmail-prod', 'google-ads-prod', 'openai', 'google-reviews-config', 'oauth-state']) {
      await assertFails(getDoc(doc(db(), `venue-settings/${d}`)));
      await assertFails(setDoc(doc(db(), `venue-settings/${d}`), { refreshToken: 'attacker' }));
    }
    await assertFails(getDocs(collection(db(), 'venue-settings')));
    await assertSucceeds(getDoc(doc(db(), 'venue-settings/google-reviews')));
    await assertFails(setDoc(doc(db(), 'venue-settings/google-reviews'), { reviews: [] }));
  });
  test(`${who}: cannot write page-content directly (llms.txt included)`, async () => {
    await assertFails(setDoc(doc(db(), 'page-content/llms'), { content: 'x' }));
    await assertFails(setDoc(doc(db(), 'page-content/home'), { a: 1 }));
    await assertSucceeds(getDoc(doc(db(), 'page-content/llms')));
  });
  test(`${who}: still cannot write staff-access from a client`, async () => {
    await assertFails(setDoc(doc(db(), 'staff-access/cust1'), { role: 'manager', active: true }));
    await assertFails(updateDoc(doc(db(), 'staff-access/staff1'), { role: 'manager' }));
  });
}

test('login check: a user can read their own staff-access doc (present or missing)', async () => {
  await assertSucceeds(getDoc(doc(staff(), 'staff-access/staff1')));
  await assertSucceeds(getDoc(doc(customer(), 'staff-access/cust1'))); // missing → readable, returns !exists
  await assertSucceeds(getDoc(doc(gone(), 'staff-access/gone1')));
});

const order = (id, extra = {}) => ({
  id, type: 'cafe', items: [], customerName: 'Alice', customerEmail: 'a@x', customerPhone: null,
  userId: null, tableOrSpace: null, duration: null, notes: null, status: 'pending', period: null,
  bookingDate: null, bookingTime: null, nights: null, checkOut: null, createdAt: '2026-12-03T00:00:00.000Z', ...extra,
});

test('orders: guest can create a pending order', async () => {
  await assertSucceeds(setDoc(doc(nobody(), 'website-orders/wo_3_cccccc'), order('wo_3_cccccc')));
});
test('orders: signed-in customer can tag own uid, not someone else\'s', async () => {
  await assertSucceeds(setDoc(doc(customer(), 'website-orders/wo_4_dddddd'), order('wo_4_dddddd', { userId: 'cust1' })));
  await assertFails(setDoc(doc(customer(), 'website-orders/wo_5_eeeeee'), order('wo_5_eeeeee', { userId: 'cust2' })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_6_ffffff'), order('wo_6_ffffff', { userId: 'cust1' })));
});
test('orders: cannot create pre-accepted orders or add extra fields', async () => {
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_7_gggggg'), order('wo_7_gggggg', { status: 'accepted' })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_8_hhhhhh'), order('wo_8_hhhhhh', { paid: true })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_9_iiiiii'), order('wo_X_mismatch')));
});
test('orders: customer can list only their own orders (by userId)', async () => {
  const mine = await assertSucceeds(getDocs(query(collection(customer(), 'website-orders'), where('userId', '==', 'cust1'))));
  if (mine.size !== 1) throw new Error(`expected 1 own order, got ${mine.size}`);
  await assertFails(getDocs(query(collection(customer(), 'website-orders'), where('userId', '==', 'cust2'))));
  await assertFails(getDocs(query(collection(customer(), 'website-orders'), where('customerEmail', '==', 'b@x'))));
});

test('orders: public field size caps', async () => {
  const big = n => 'x'.repeat(n);
  await assertSucceeds(setDoc(doc(nobody(), 'website-orders/wo_c1'), order('wo_c1', { notes: big(2000), customerEmail: big(200), customerPhone: big(200) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c2'), order('wo_c2', { notes: big(2001) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c3'), order('wo_c3', { customerEmail: big(201) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c4'), order('wo_c4', { customerPhone: big(201) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c5'), order('wo_c5', { customerName: big(201) })));
  const item = { productId: 'p', name: 'Latte', price: 90, qty: 1, note: null };
  await assertSucceeds(setDoc(doc(nobody(), 'website-orders/wo_c6'), order('wo_c6', { items: Array(50).fill(item) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c7'), order('wo_c7', { items: Array(51).fill(item) })));
  await assertFails(setDoc(doc(nobody(), 'website-orders/wo_c8'), order('wo_c8', { notes: { $gt: 1 } })));
});
