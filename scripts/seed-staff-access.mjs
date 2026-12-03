// Seed the `staff-access/{uid}` allow-list from the POS `staff` slice.
//
// The locked-down Firestore rules and every POS API route trust ONLY this
// allow-list, so it must be filled BEFORE the new rules are deployed.
//
//   node --env-file .env.local scripts/seed-staff-access.mjs               # dry run (default)
//   node --env-file .env.local scripts/seed-staff-access.mjs --dry-run     # same, explicit
//   node --env-file .env.local scripts/seed-staff-access.mjs --write       # apply
//   add --list-users to also list Firebase Auth email logins that are NOT staff
//
// Safety:
//   • Binds a staff record to a login ONLY by its explicit `firebaseUid`, or by
//     email when that Auth account's email is VERIFIED. Anything else is left
//     unbound and listed for JD to fix by hand (anyone can register an
//     unverified account with a staff member's email).
//   • Never grants `manager` unless the staff slice already says manager.
//   • Flags suspicious entries: login created recently, login created long
//     before or after the staff record (e.g. a customer account that promoted
//     itself), no `staff.create` audit entry, non-password sign-in.
//     Under the OLD rules any signed-in user could edit the staff slice, so
//     re-run this dry run right before deploying the new rules.
//   • Prints the full list it would write, so rogue managers can be spotted
//     (e.g. accounts created by the old self-service "Set up your account" screen).
//   • Archived staff → active:false. Existing entries for uids not in the slice are reported, never deleted.
//   • Also moves the Outscraper API key out of the PUBLIC venue-settings/google-reviews doc.
//   • Idempotent; prints no secrets.

import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const WRITE = process.argv.includes('--write');
const LIST_USERS = process.argv.includes('--list-users');
if (WRITE && process.argv.includes('--dry-run')) {
  console.error('Pass either --write or --dry-run, not both.');
  process.exit(1);
}

const app = getApps().find(a => a.name === 'seed')
  ?? initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) }, 'seed');
const db = getFirestore(app);
const auth = getAuth(app);
const projectId = app.options.credential?.projectId ?? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON).project_id;

console.log(`\nProject: ${projectId}   Mode: ${WRITE ? 'WRITE' : 'DRY RUN (nothing is written)'}\n`);

// ── Load the staff slice ─────────────────────────────────────────────────────
const sliceSnap = await db.doc('stores/default/slices/staff').get();
if (!sliceSnap.exists) {
  console.error('stores/default/slices/staff does not exist — aborting.');
  process.exit(1);
}
/** @type {Array<{id:string,name:string,role:string,archived?:boolean,firebaseUid?:string,contact?:{email?:string}}>} */
const staff = JSON.parse(sliceSnap.data().serialized);

// ── Resolve each staff record to a login ─────────────────────────────────────
const plan = [];
const warnings = [];
const uidSeen = new Map();
const unbound = [];

for (const s of staff) {
  const email = (s.contact?.email ?? '').trim().toLowerCase();
  let uid = s.firebaseUid;
  let user = null;
  if (uid) {
    try { user = await auth.getUser(uid); } catch { warnings.push(`${s.name}: firebaseUid ${uid} has no Auth user`); uid = undefined; }
  }
  if (!uid && email) {
    let byEmail = null;
    try { byEmail = await auth.getUserByEmail(email); } catch { /* no login */ }
    if (byEmail && byEmail.emailVerified) { user = byEmail; uid = byEmail.uid; }
    else if (byEmail) {
      plan.push({ s, uid: null, user: byEmail, note: 'UNBOUND — login email not verified; bind by firebaseUid by hand' });
      unbound.push(s);
      continue;
    }
  }
  if (!uid) {
    if (!s.archived) unbound.push(s);
    plan.push({ s, uid: null, note: 'UNBOUND — no login found' });
    continue;
  }
  if (uidSeen.has(uid)) {
    warnings.push(`uid ${uid} is linked to BOTH "${uidSeen.get(uid)}" and "${s.name}" — the second is skipped, fix the staff slice`);
    plan.push({ s, uid, note: 'DUPLICATE uid — skipped' });
    continue;
  }
  uidSeen.set(uid, s.name);
  if (user && user.email && email && user.email.toLowerCase() !== email) {
    warnings.push(`${s.name}: staff email ${email} ≠ login email ${user.email}`);
  }
  const role = s.role === 'manager' ? 'manager' : 'staff'; // never escalate
  plan.push({
    s, uid, user,
    doc: {
      role,
      staffId: s.id,
      name: s.name,
      email: (user?.email ?? email).toLowerCase(),
      active: !s.archived,
      updatedAt: new Date().toISOString(),
    },
  });
}

// ── Suspicion flags ─────────────────────────────────────────────────────────
const RECENT_DAYS = 30;
const DAY = 86_400_000;
let auditCreates = [];
try {
  const a = await db.doc('stores/default/slices/audit').get();
  if (a.exists) auditCreates = JSON.parse(a.data().serialized).filter(e => e.action === 'staff.create').map(e => String(e.detail ?? ''));
} catch { /* audit unreadable — skip that flag */ }
/** Staff ids are `staff-<base36 ms>-<rand>` (lib/domain/id.ts) → record creation time. */
const recordTime = id => { const m = /^staff-([0-9a-z]+)-/.exec(id ?? ''); const t = m ? parseInt(m[1], 36) : NaN; return Number.isFinite(t) && t > 1.5e12 && t < 4e12 ? t : null; };
for (const p of plan) {
  if (!p.doc) continue;
  const flags = [];
  const created = p.user?.metadata?.creationTime ? new Date(p.user.metadata.creationTime).getTime() : null;
  const rec = recordTime(p.s.id);
  if (created && Date.now() - created < RECENT_DAYS * DAY) flags.push(`RECENT(<${RECENT_DAYS}d)`);
  if (created && rec && created > rec + DAY) flags.push('LOGIN_AFTER_RECORD');
  if (created && rec && rec > created + DAY) flags.push('LOGIN_BEFORE_RECORD');
  if (!auditCreates.some(d => d.startsWith(p.s.name))) flags.push('NO_AUDIT_CREATE');
  const prov = p.user?.providerData?.map(x => x.providerId) ?? [];
  if (prov.length && !prov.every(x => x === 'password')) flags.push('NON_PASSWORD_LOGIN');
  if (p.user?.disabled) flags.push('AUTH_DISABLED');
  p.flags = flags;
}

// ── Compare with what's already there ────────────────────────────────────────
const existing = new Map((await db.collection('staff-access').get()).docs.map(d => [d.id, d.data()]));
for (const p of plan) {
  if (!p.doc) continue;
  const cur = existing.get(p.uid);
  p.change = !cur ? 'NEW'
    : (cur.role !== p.doc.role || cur.active !== p.doc.active || cur.staffId !== p.doc.staffId) ? 'UPDATE' : 'same';
  if (cur?.role === 'manager' && p.doc.role !== 'manager') p.change += ' (manager → staff)';
}
const planned = new Set(plan.filter(p => p.doc).map(p => p.uid));
for (const [uid, d] of existing) {
  if (!planned.has(uid)) warnings.push(`staff-access/${uid} (${d.name ?? '?'}, ${d.role}) is not linked to any staff record — left as is; review it`);
}

// ── Print the full list ──────────────────────────────────────────────────────
const fmtDate = t => (t ? new Date(t).toISOString().slice(0, 10) : '—');
const rows = plan.map(p => ({
  name: p.s.name,
  sliceRole: p.s.role + (p.s.archived ? ' (archived)' : ''),
  grant: p.doc ? `${p.doc.role}${p.doc.active ? '' : ' INACTIVE'}` : '—',
  login: p.doc?.email || (p.s.contact?.email ?? '') || '—',
  provider: p.user?.providerData?.map(x => x.providerId).join(',') || '—',
  created: fmtDate(p.user?.metadata?.creationTime),
  lastSignIn: fmtDate(p.user?.metadata?.lastSignInTime),
  recordCreated: fmtDate(recordTime(p.s.id)),
  uid: p.uid ?? '—',
  change: p.change ?? p.note,
  flags: (p.flags ?? []).join(' ') || '',
}));
console.log('Every entry (one line each, so nothing is truncated):');
for (const r of rows) {
  console.log(`  ${r.name} | slice:${r.sliceRole} | grant:${r.grant} | ${r.login} | provider:${r.provider} | login created ${r.created} | last sign-in ${r.lastSignIn} | record created ${r.recordCreated} | ${r.change}${r.flags ? ' | FLAGS: ' + r.flags : ''}`);
}

const managers = plan.filter(p => p.doc?.role === 'manager' && p.doc.active);
console.log(`\n${managers.length} active manager(s) would be granted. CHECK EACH ONE IS A REAL DENZ MANAGER:`);
for (const m of managers) console.log(`  • ${m.s.name} <${m.doc.email}>  login created ${fmtDate(m.user?.metadata?.creationTime)}`);
console.log('  (The old POS login screen let ANY signed-in account create itself as a manager — a manager you');
console.log("   don't recognise, or one created recently, may be one of those. Archive it in the staff slice and re-run.)");

const flagged = plan.filter(p => p.flags?.length);
if (flagged.length) {
  console.log(`\n${flagged.length} entr${flagged.length === 1 ? 'y is' : 'ies are'} FLAGGED — confirm each is a real Denz staff member before --write:`);
  for (const p of flagged) console.log(`  ? ${p.s.name} <${p.doc.email}> (${p.doc.role}): ${p.flags.join(', ')}`);
}
if (unbound.length) {
  console.log(`\n${unbound.length} active staff record(s) left UNBOUND (no explicit firebaseUid and no verified-email login).`);
  console.log('  They will NOT be able to sign in after the rules deploy. Fix by hand: set their firebaseUid in the staff slice');
  console.log('  (Firebase console → Authentication → copy the UID) or re-create their login in Settings → Staff, then re-run.');
  for (const s of unbound) console.log(`  - ${s.name} <${s.contact?.email ?? 'no email'}> (${s.role})`);
}

if (warnings.length) {
  console.log('\nWarnings:');
  for (const w of warnings) console.log('  ! ' + w);
}

// ── Firebase Auth overview (who else can sign in to this project) ────────────
let total = 0; const byProvider = {}; const outsiders = [];
let pageToken;
do {
  const page = await auth.listUsers(1000, pageToken);
  for (const u of page.users) {
    total++;
    const prov = u.providerData.map(x => x.providerId).join(',') || 'anonymous';
    byProvider[prov] = (byProvider[prov] ?? 0) + 1;
    if (!uidSeen.has(u.uid) && u.email) outsiders.push({ email: u.email, created: fmtDate(u.metadata.creationTime), lastSignIn: fmtDate(u.metadata.lastSignInTime) });
  }
  pageToken = page.pageToken;
} while (pageToken);
console.log(`\nFirebase Auth users: ${total}  ${JSON.stringify(byProvider)}`);
console.log(`Email logins NOT linked to staff (website customers or rogue sign-ups): ${outsiders.length}` +
  (LIST_USERS ? '' : '  — re-run with --list-users to see them'));
if (LIST_USERS && outsiders.length) console.table(outsiders);

// ── Outscraper key: move out of the public reviews doc ───────────────────────
const pubRef = db.doc('venue-settings/google-reviews');
const privRef = db.doc('venue-settings/google-reviews-config');
const pub = await pubRef.get();
const legacyKey = pub.exists ? pub.data().apiKey : undefined;
console.log(`\nOutscraper key in PUBLIC venue-settings/google-reviews: ${legacyKey ? 'YES — will move to google-reviews-config (rotate it too)' : 'no'}`);

// ── Apply ────────────────────────────────────────────────────────────────────
if (!WRITE) {
  console.log('\nDry run — nothing written. Re-run with --write to apply.\n');
  process.exit(0);
}
const batch = db.batch();
let n = 0;
for (const p of plan) {
  if (!p.doc || p.change === 'same') continue;
  batch.set(db.collection('staff-access').doc(p.uid), p.doc);
  n++;
}
if (legacyKey) {
  const priv = await privRef.get();
  if (!priv.exists || !priv.data().apiKey) batch.set(privRef, { apiKey: legacyKey, updatedAt: new Date().toISOString() }, { merge: true });
  batch.update(pubRef, { apiKey: FieldValue.delete() });
}
await batch.commit();
console.log(`\nWrote ${n} staff-access doc(s)${legacyKey ? ' and moved the Outscraper key' : ''}.\n`);
