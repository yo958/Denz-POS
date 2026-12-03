import { NextResponse } from 'next/server';
import { ADS_TOKEN_DOC_PATH } from '@/lib/google-ads';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAccess } from '@/lib/server-auth';

export async function DELETE(request: Request) {
  const gate = await requireAccess(request, 'oauth');
  if (!gate.ok) return gate.response;

  await getAdminDb().doc(ADS_TOKEN_DOC_PATH).delete();
  return NextResponse.json({ ok: true });
}
