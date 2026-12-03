import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAccess } from '@/lib/server-auth';

const DOC = 'venue-settings/website';

export async function GET(request: Request) {
  const gate = await requireAccess(request, 'settings');
  if (!gate.ok) return gate.response;

  try {
    const db = getAdminDb();
    const snap = await db.doc(DOC).get();
    return NextResponse.json(snap.exists ? snap.data() : { noindex: false });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const gate = await requireAccess(req, 'settings');
  if (!gate.ok) return gate.response;

  try {
    const body = await req.json();
    const db = getAdminDb();
    await db.doc(DOC).set(body, { merge: true });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
