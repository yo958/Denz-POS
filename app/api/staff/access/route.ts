import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { requireAccess } from '@/lib/server-auth';
import { STAFF_ACCESS_COLLECTION, type AccessRole, type StaffAccessDoc } from '@/lib/access';

/**
 * Manager-only staff login management. The `staff-access/{uid}` allow-list is
 * what Firestore rules and every API route trust, and only this route (Admin
 * SDK) writes it.
 *
 *   { action: 'create', staffId, name, email, password, role } → { uid }
 *   { action: 'update', staffId, name, email, uid?, role, active } → { uid }
 */
type Body =
  | { action: 'create'; staffId: string; name: string; email: string; password: string; role: AccessRole }
  | { action: 'update'; staffId: string; name: string; email?: string; uid?: string; role: AccessRole; active: boolean };

const isRole = (r: unknown): r is AccessRole => r === 'manager' || r === 'staff';

export async function POST(request: Request) {
  const gate = await requireAccess(request, 'staffAdmin');
  if (!gate.ok) return gate.response;

  let body: Body;
  try { body = await request.json() as Body; } catch { return NextResponse.json({ error: 'bad_json' }, { status: 400 }); }
  if (!body?.staffId || !body.name || !isRole(body.role)) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }

  const auth = getAdminAuth();
  const col = getAdminDb().collection(STAFF_ACCESS_COLLECTION);
  const now = new Date().toISOString();

  if (body.action === 'create') {
    const email = (body.email ?? '').trim().toLowerCase();
    if (!email || !body.password || body.password.length < 6) {
      return NextResponse.json({ error: 'bad_request', message: 'Email and a password of 6+ characters are required.' }, { status: 400 });
    }
    let uid: string;
    try {
      uid = (await auth.createUser({ email, password: body.password, displayName: body.name })).uid;
    } catch (e: unknown) {
      const code = (e as { code?: string }).code ?? '';
      if (code === 'auth/email-already-exists') {
        return NextResponse.json({ error: 'email_exists', message: 'A login with this email already exists.' }, { status: 409 });
      }
      console.error('[staff/access] createUser failed', code);
      return NextResponse.json({ error: 'create_failed' }, { status: 500 });
    }
    const doc: StaffAccessDoc = { role: body.role, staffId: body.staffId, name: body.name, email, active: true, updatedAt: now };
    await col.doc(uid).set(doc);
    return NextResponse.json({ uid });
  }

  if (body.action === 'update') {
    let uid = body.uid;
    const email = body.email?.trim().toLowerCase();
    if (!uid && email) {
      try { uid = (await auth.getUserByEmail(email)).uid; } catch { /* no login for this staff member */ }
    }
    if (!uid) return NextResponse.json({ ok: true, uid: null }); // staff record without a login — nothing to update
    if (uid === gate.caller.uid && (!body.active || body.role !== 'manager')) {
      return NextResponse.json({ error: 'self_lockout', message: "You can't remove your own manager access." }, { status: 400 });
    }
    const existing = await col.doc(uid).get();
    const doc: StaffAccessDoc = {
      role: body.role,
      staffId: body.staffId,
      name: body.name,
      email: email ?? (existing.data()?.email as string | undefined) ?? '',
      active: body.active === true,
      updatedAt: now,
    };
    await col.doc(uid).set(doc);
    return NextResponse.json({ ok: true, uid });
  }

  return NextResponse.json({ error: 'bad_action' }, { status: 400 });
}
