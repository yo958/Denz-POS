import { type NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAccess } from '@/lib/server-auth';

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireAccess(req, 'blog');
  if (!gate.ok) return gate.response;

  try {
    const { id } = await params;
    await getAdminDb().collection('blog-tags').doc(id).delete();
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('blog/tags/[id] DELETE', e);
    return NextResponse.json({ error: 'Failed to delete tag' }, { status: 500 });
  }
}
