// ─────────────────────────────────────────────────────────────────
// Server-side guard for POS API routes.
//
//   const gate = await requireAccess(request, 'gmail');
//   if (!gate.ok) return gate.response;
//
// Verifies the Firebase ID token from `Authorization: Bearer <token>`
// and checks the caller is on the Admin-only `staff-access` allow-list
// with a role allowed for that area (lib/access.ts).
// ─────────────────────────────────────────────────────────────────

import { NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import {
  API_ACCESS, STAFF_ACCESS_COLLECTION,
  type AccessRole, type ApiArea, type StaffAccessDoc,
} from '@/lib/access';

export interface StaffCaller {
  uid: string;
  email: string;
  role: AccessRole;
  staffId: string;
}

export type GateResult =
  | { ok: true; caller: StaffCaller }
  | { ok: false; response: NextResponse };

function deny(status: 401 | 403 | 500, error: string): GateResult {
  return { ok: false, response: NextResponse.json({ error }, { status }) };
}

export function roleSatisfies(have: AccessRole, need: AccessRole): boolean {
  return need === 'staff' ? true : have === 'manager';
}

export async function requireAccess(request: Request, area: ApiArea): Promise<GateResult> {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return deny(500, 'not_configured');

  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return deny(401, 'unauthenticated');

  let uid: string;
  let email: string;
  try {
    const decoded = await getAdminAuth().verifyIdToken(match[1]);
    uid = decoded.uid;
    email = decoded.email ?? '';
  } catch {
    return deny(401, 'invalid_token');
  }

  const snap = await getAdminDb().collection(STAFF_ACCESS_COLLECTION).doc(uid).get();
  const access = snap.exists ? (snap.data() as Partial<StaffAccessDoc>) : null;
  if (!access || access.active !== true || (access.role !== 'manager' && access.role !== 'staff')) {
    return deny(403, 'not_staff');
  }
  if (!roleSatisfies(access.role, API_ACCESS[area])) return deny(403, 'forbidden');

  return { ok: true, caller: { uid, email, role: access.role, staffId: access.staffId ?? '' } };
}
