import { type NextRequest, NextResponse } from 'next/server';
import { requireAccess } from '@/lib/server-auth';

export async function POST(request: NextRequest) {
  const gate = await requireAccess(request, 'blog');
  if (!gate.ok) return gate.response;

  try {
    const { url } = await request.json() as { url: string };
    if (!url || !url.startsWith('http')) {
      return NextResponse.json({ error: 'Invalid URL' }, { status: 400 });
    }
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DenzPOS/1.0)' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return NextResponse.json({ error: `Fetch failed: ${res.status}` }, { status: 502 });
    }
    const contentType = res.headers.get('content-type') ?? 'image/jpeg';
    const buffer = await res.arrayBuffer();
    const base64 = Buffer.from(buffer).toString('base64');
    return NextResponse.json({ dataUrl: `data:${contentType};base64,${base64}` });
  } catch (e) {
    console.error('blog/fetch-image', e);
    return NextResponse.json({ error: 'Failed to fetch image' }, { status: 500 });
  }
}
