import { type NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { readReviewsApiKey, writeReviewsApiKey, moveLegacyKey, REVIEWS_PUBLIC_DOC } from '@/lib/reviews-config';
import { requireAccess } from '@/lib/server-auth';

const DOC = REVIEWS_PUBLIC_DOC;

export async function GET(request: Request) {
  const gate = await requireAccess(request, 'settings');
  if (!gate.ok) return gate.response;

  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return NextResponse.json({ error: 'not_configured' }, { status: 401 });
  }
  const snap = await getAdminDb().doc(DOC).get();
  if (!snap.exists) {
    return NextResponse.json({
      hasKey: false,
      placeId: '',
      maxReviews: 50,
      mediaOnly: true,
      minRating: 4,
      cacheTtlHours: 720,
      checkIntervalHours: 24,
    });
  }
  const data = snap.data()!;
  const key = await readReviewsApiKey();
  const masked = key && key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : key ? '****' : '';
  return NextResponse.json({
    hasKey: !!key,
    maskedKey: masked,
    placeId: data.placeId ?? '',
    maxReviews: data.maxReviews ?? 50,
    mediaOnly: data.mediaOnly ?? true,
    minRating: data.minRating ?? 4,
    cacheTtlHours: data.cacheTtlHours ?? 720,
    checkIntervalHours: data.checkIntervalHours ?? 24,
    fetchedAt: data.fetchedAt ?? null,
    nextCheckAt: data.nextCheckAt ?? null,
    totalFetched: data.totalFetched ?? 0,
    reviews: data.reviews ?? [],
  });
}

export async function POST(request: NextRequest) {
  const gate = await requireAccess(request, 'settings');
  if (!gate.ok) return gate.response;

  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return NextResponse.json({ error: 'not_configured' }, { status: 401 });
  }
  const body = await request.json() as {
    apiKey?: string;
    placeId?: string;
    maxReviews?: number;
    mediaOnly?: boolean;
    minRating?: number;
    cacheTtlHours?: number;
    checkIntervalHours?: number;
  };

  const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (body.placeId !== undefined) patch.placeId = body.placeId.trim();
  if (body.maxReviews !== undefined) patch.maxReviews = Number(body.maxReviews);
  if (body.mediaOnly !== undefined) patch.mediaOnly = body.mediaOnly;
  if (body.minRating !== undefined) patch.minRating = Number(body.minRating);
  if (body.cacheTtlHours !== undefined) patch.cacheTtlHours = Number(body.cacheTtlHours);
  if (body.checkIntervalHours !== undefined) patch.checkIntervalHours = Number(body.checkIntervalHours);

  // The Outscraper key goes to the staff-only doc, never the public one.
  if (body.apiKey !== undefined && body.apiKey !== '') await writeReviewsApiKey(body.apiKey.trim());
  else await moveLegacyKey();
  await getAdminDb().doc(DOC).set(patch, { merge: true });
  return NextResponse.json({ ok: true });
}
