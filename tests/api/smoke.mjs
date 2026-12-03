// End-to-end smoke test for the POS API gate + seed script, against the Firebase
// emulators (never the real project). See tests/api/README.md for how to run.
//
// Env (set by the runner): BASE_URL, FIRESTORE_EMULATOR_HOST, FIREBASE_AUTH_EMULATOR_HOST,
// FIREBASE_SERVICE_ACCOUNT_JSON (throwaway key, project demo-denz).

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const BASE = process.env.BASE_URL ?? 'http://localhost:3011';
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
assert.ok(process.env.FIRESTORE_EMULATOR_HOST && AUTH_HOST, 'emulator env vars must be set');
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
assert.match(SA.project_id, /^demo-/, 'refusing to run against a non-demo project');

const app = initializeApp({ credential: cert(SA), projectId: SA.project_id }, 'smoke');
const auth = getAuth(app);
const db = getFirestore(app);

const PW = 'test-password-123';
const tokens = {};

async function signInToken(email) {
  const r = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PW, returnSecureToken: true }),
  });
  return (await r.json()).idToken;
}
async function anonToken() {
  const r = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
  });
  return (await r.json()).idToken;
}
async function call(method, path, who, body) {
  const headers = {};
  if (who) headers.Authorization = `Bearer ${tokens[who] ?? who}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  let json = null; try { json = await res.clone().json(); } catch { /* not json */ }
  return { status: res.status, json, location: res.headers.get('location') };
}
const GATE_ERRORS = ['unauthenticated', 'invalid_token', 'not_staff', 'forbidden'];
const passedGate = r => !GATE_ERRORS.includes(r.json?.error);

let uids = {};

before(async () => {
  for (const [k, email] of Object.entries({ manager: 'manager@denz.test', staff: 'staff@denz.test', customer: 'customer@denz.test', archived: 'old@denz.test', unverified: 'una@denz.test', verified: 'vera@denz.test' })) {
    uids[k] = (await auth.createUser({ email, password: PW, emailVerified: k === 'verified' })).uid;
  }
  const staffSlice = [
    { id: 'st_m', name: 'Mia Manager', role: 'manager', initials: 'MM', pinHash: 'x', pinSalt: 'x', contact: { email: 'manager@denz.test' }, firebaseUid: uids.manager },
    { id: 'st_s', name: 'Sam Staff', role: 'staff', initials: 'SS', pinHash: 'x', pinSalt: 'x', contact: { email: 'staff@denz.test' }, firebaseUid: uids.staff },
    // Legacy email-only records: bound ONLY if that login's email is verified.
    // (Una's login could just as well be a customer who registered with her email.)
    { id: 'st_u', name: 'Una Unverified', role: 'manager', initials: 'UU', pinHash: 'x', pinSalt: 'x', contact: { email: 'una@denz.test' } },
    { id: 'st_v', name: 'Vera Verified', role: 'staff', initials: 'VV', pinHash: 'x', pinSalt: 'x', contact: { email: 'vera@denz.test' } },
    { id: 'st_a', name: 'Old Manager', role: 'manager', initials: 'OM', pinHash: 'x', pinSalt: 'x', contact: { email: 'old@denz.test' }, firebaseUid: uids.archived, archived: true },
    { id: 'st_n', name: 'No Login', role: 'staff', initials: 'NL', pinHash: 'x', pinSalt: 'x' },
  ];
  await db.doc('stores/default/slices/staff').set({ v: 1, serialized: JSON.stringify(staffSlice) });
  // Pre-existing escalated entry for Sam: the seed must DOWNGRADE it, never keep manager.
  await db.doc(`staff-access/${uids.staff}`).set({ role: 'manager', active: true, staffId: 'st_s', name: 'Sam Staff', email: 'staff@denz.test', updatedAt: '' });
  // Legacy: Outscraper key sitting in the PUBLIC reviews doc.
  await db.doc('venue-settings/google-reviews').set({ apiKey: 'outscraper-test-key', placeId: 'p1', reviews: [] });
});

test('seed script: dry run writes nothing', () => {
  const out = execFileSync('node', ['scripts/seed-staff-access.mjs', '--dry-run'], { env: process.env, encoding: 'utf8' });
  assert.match(out, /DRY RUN/);
  assert.match(out, /Mia Manager/);
  assert.match(out, /manager → staff/);
  assert.match(out, /Una Unverified.*UNBOUND — login email not verified/);
  assert.match(out, /left UNBOUND[\s\S]*Una Unverified/);
  assert.match(out, /FLAGGED[\s\S]*RECENT/, 'freshly created logins are flagged');
  assert.match(out, /NO_AUDIT_CREATE/);
  for (const field of ['login created', 'last sign-in', 'record created', 'grant:']) assert.ok(out.includes(field), `prints ${field}`);
  assert.ok(!out.includes('outscraper-test-key'), 'script must not print secrets');
});

test('seed script: --write grants only slice roles, deactivates archived, moves reviews key', async () => {
  const before = await db.doc(`staff-access/${uids.manager}`).get();
  assert.equal(before.exists, false);
  execFileSync('node', ['scripts/seed-staff-access.mjs', '--write'], { env: process.env, encoding: 'utf8' });
  const get = async k => (await db.doc(`staff-access/${uids[k]}`).get()).data();
  assert.equal((await get('manager')).role, 'manager');
  assert.equal((await get('manager')).active, true);
  assert.equal((await get('staff')).role, 'staff', 'escalated entry must be downgraded to the slice role');
  assert.equal((await get('archived')).active, false);
  assert.equal(await get('customer'), undefined, 'website customer must not be allow-listed');
  assert.equal(await get('unverified'), undefined, 'unverified email must not be bound (would have been a manager)');
  assert.equal((await get('verified')).role, 'staff', 'verified email login is bound');
  const pub = (await db.doc('venue-settings/google-reviews').get()).data();
  const priv = (await db.doc('venue-settings/google-reviews-config').get()).data();
  assert.equal(pub.apiKey, undefined);
  assert.equal(priv.apiKey, 'outscraper-test-key');

  tokens.manager = await signInToken('manager@denz.test');
  tokens.staff = await signInToken('staff@denz.test');
  tokens.customer = await signInToken('customer@denz.test');
  tokens.archived = await signInToken('old@denz.test');
  tokens.anon = await anonToken();
});

const ROUTES = [
  ['GET', '/api/ads/customers'], ['DELETE', '/api/ads/disconnect'], ['GET', '/api/ads/insights'], ['POST', '/api/ads/insights'],
  ['POST', '/api/ads/select-customer'], ['GET', '/api/ads/stats'], ['POST', '/api/ads/auth'], ['GET', '/api/analytics/stats'],
  ['GET', '/api/blog/categories'], ['POST', '/api/blog/categories'], ['DELETE', '/api/blog/categories/x'],
  ['POST', '/api/blog/fetch-image'], ['GET', '/api/blog/posts'], ['POST', '/api/blog/posts'],
  ['GET', '/api/blog/posts/x'], ['PUT', '/api/blog/posts/x'], ['DELETE', '/api/blog/posts/x'],
  ['GET', '/api/blog/tags'], ['POST', '/api/blog/tags'], ['DELETE', '/api/blog/tags/x'],
  ['POST', '/api/gmail/auth'], ['GET', '/api/gmail/labels'], ['GET', '/api/gmail/messages'], ['GET', '/api/gmail/messages/x'],
  ['POST', '/api/gmail/reply'], ['GET', '/api/gsc/insights'], ['POST', '/api/gsc/insights'], ['GET', '/api/gsc/stats'],
  ['PUT', '/api/pages/home'], ['PUT', '/api/pages/llms'],
  ['POST', '/api/reviews/fetch'], ['GET', '/api/reviews/settings'], ['POST', '/api/reviews/settings'], ['POST', '/api/reviews/update'],
  ['GET', '/api/settings/openai'], ['POST', '/api/settings/openai'], ['DELETE', '/api/settings/openai'],
  ['GET', '/api/settings/website'], ['POST', '/api/settings/website'], ['POST', '/api/staff/access'],
];
const MANAGER_ONLY = /\/api\/(ads|analytics|gmail|gsc|reviews|settings|staff)\/|\/api\/pages\/llms/;

test('every gated route: 401 without a token, 401 with a junk token', async () => {
  for (const [m, p] of ROUTES) {
    assert.equal((await call(m, p)).status, 401, `${m} ${p} without token`);
    assert.equal((await call(m, p, 'not-a-real-token')).status, 401, `${m} ${p} junk token`);
  }
});

test('every gated route: 403 for website customer, anonymous user and archived manager', async () => {
  for (const who of ['customer', 'anon', 'archived']) {
    for (const [m, p] of ROUTES) {
      const r = await call(m, p, who);
      assert.equal(r.status, 403, `${who} ${m} ${p} → ${r.status}`);
      assert.equal(r.json?.error, 'not_staff');
    }
  }
});

test('staff: manager-only routes 403 forbidden, staff routes pass the gate', async () => {
  for (const [m, p] of ROUTES) {
    const r = await call(m, p, 'staff');
    if (MANAGER_ONLY.test(p)) {
      assert.equal(r.status, 403, `staff ${m} ${p}`);
      assert.equal(r.json?.error, 'forbidden');
    } else {
      assert.ok(passedGate(r), `staff should pass gate on ${m} ${p} (got ${r.status} ${r.json?.error})`);
    }
  }
});

test('manager: passes the gate on every route', async () => {
  for (const [m, p] of ROUTES) {
    if (p === '/api/staff/access') continue; // exercised below
    const r = await call(m, p, 'manager');
    assert.ok(passedGate(r), `manager ${m} ${p} (got ${r.status} ${r.json?.error})`);
  }
});

test('public routes stay public', async () => {
  assert.equal((await call('GET', '/api/pages/home')).status, 200);
  assert.notEqual((await call('GET', '/api/proxy-image?url=https://evil.example/x.png')).status, 401);
});

test('OAuth: callback rejects missing / forged state; issued state is single-use', async () => {
  for (const flow of ['gmail', 'ads']) {
    const r1 = await call('GET', `/api/${flow}/callback?code=abc`);
    assert.match(r1.location ?? '', /error=invalid_state/, `${flow} no state`);
    const r2 = await call('GET', `/api/${flow}/callback?code=abc&state=forgedforgedforgedforged`);
    assert.match(r2.location ?? '', /error=invalid_state/, `${flow} forged state`);
  }
  const start = await call('POST', '/api/gmail/auth', 'manager');
  assert.equal(start.status, 200);
  const state = new URL(start.json.url).searchParams.get('state');
  assert.ok(state && state.length >= 20);
  // ads-issued state can't be replayed into the gmail callback, and vice versa
  const wrongFlow = await call('GET', `/api/ads/callback?code=abc&state=${state}`);
  assert.match(wrongFlow.location ?? '', /error=invalid_state/);
  const start2 = await call('POST', '/api/gmail/auth', 'manager');
  const state2 = new URL(start2.json.url).searchParams.get('state');
  const ok = await call('GET', `/api/gmail/callback?code=abc&state=${state2}`);
  assert.doesNotMatch(ok.location ?? '', /invalid_state/, 'valid state passes the check (then fails at Google, fine)');
  const replay = await call('GET', `/api/gmail/callback?code=abc&state=${state2}`);
  assert.match(replay.location ?? '', /error=invalid_state/, 'state is single-use');
});

test('staff admin: staff cannot create logins; manager can; archive revokes access', async () => {
  const body = { action: 'create', staffId: 'st_new', name: 'New Person', email: 'new@denz.test', password: PW, role: 'manager' };
  assert.equal((await call('POST', '/api/staff/access', 'staff', body)).status, 403);
  const created = await call('POST', '/api/staff/access', 'manager', { ...body, role: 'staff' });
  assert.equal(created.status, 200);
  tokens.newbie = await signInToken('new@denz.test');
  assert.equal((await call('GET', '/api/blog/posts', 'newbie')).status, 200);
  assert.equal((await call('GET', '/api/gmail/labels', 'newbie')).status, 403);
  const archived = await call('POST', '/api/staff/access', 'manager',
    { action: 'update', staffId: 'st_new', name: 'New Person', uid: created.json.uid, role: 'staff', active: false });
  assert.equal(archived.status, 200);
  assert.equal((await call('GET', '/api/blog/posts', 'newbie')).json?.error, 'not_staff', 'revocation is immediate');
  const self = await call('POST', '/api/staff/access', 'manager',
    { action: 'update', staffId: 'st_m', name: 'Mia Manager', uid: uids.manager, role: 'manager', active: false });
  assert.equal(self.status, 400, 'manager cannot lock themselves out');
});

test('reviews settings never return the key and keep it out of the public doc', async () => {
  const r = await call('POST', '/api/reviews/settings', 'manager', { apiKey: 'new-outscraper-key', placeId: 'p2' });
  assert.equal(r.status, 200);
  const pub = (await db.doc('venue-settings/google-reviews').get()).data();
  assert.equal(pub.apiKey, undefined);
  assert.equal(pub.placeId, 'p2');
  const g = await call('GET', '/api/reviews/settings', 'manager');
  assert.equal(g.json.hasKey, true);
  assert.ok(!JSON.stringify(g.json).includes('new-outscraper-key'));
});

test('staff admin: email-only binding requires a verified email; omitted role keeps the allow-list role', async () => {
  // Unverified login with a staff member's email → not bound
  const r1 = await call('POST', '/api/staff/access', 'manager',
    { action: 'update', staffId: 'st_u', name: 'Una Unverified', email: 'una@denz.test', role: 'manager', active: true });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.uid, null);
  assert.equal((await db.doc(`staff-access/${uids.unverified}`).get()).exists, false);
  tokens.unverified = await signInToken('una@denz.test');
  assert.equal((await call('GET', '/api/blog/posts', 'unverified')).json?.error, 'not_staff');

  // Edit without `role` (e.g. a name change, or a role the staff member self-edited in the slice)
  // must not change the server-side role.
  const r2 = await call('POST', '/api/staff/access', 'manager',
    { action: 'update', staffId: 'st_s', name: 'Sam S.', uid: uids.staff, active: true });
  assert.equal(r2.status, 200);
  assert.equal((await db.doc(`staff-access/${uids.staff}`).get()).data().role, 'staff');
  assert.equal((await call('GET', '/api/gmail/labels', 'staff')).json?.error, 'forbidden');
  // Explicit manager change from the dialog does apply
  await call('POST', '/api/staff/access', 'manager', { action: 'update', staffId: 'st_s', name: 'Sam S.', uid: uids.staff, role: 'manager', active: true });
  assert.equal((await db.doc(`staff-access/${uids.staff}`).get()).data().role, 'manager');
  await call('POST', '/api/staff/access', 'manager', { action: 'update', staffId: 'st_s', name: 'Sam S.', uid: uids.staff, role: 'staff', active: true });
});

test('venue-settings secrets still work through the API (Admin SDK) after the rules lock-down', async () => {
  const r = await call('GET', '/api/settings/openai', 'manager');
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.hasKey, 'boolean');
});
