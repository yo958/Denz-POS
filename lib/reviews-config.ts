// ─────────────────────────────────────────────────────────────────
// Google Reviews config lives in TWO docs:
//   venue-settings/google-reviews         PUBLIC read (website shows reviews)
//   venue-settings/google-reviews-config  Admin SDK only: Outscraper apiKey
// The apiKey used to sit in the public doc; readConfig() still falls back to
// it and moveLegacyKey() deletes it from the public doc on the next save/fetch.
// ─────────────────────────────────────────────────────────────────

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';

export const REVIEWS_PUBLIC_DOC  = 'venue-settings/google-reviews';
export const REVIEWS_PRIVATE_DOC = 'venue-settings/google-reviews-config';

export async function readReviewsApiKey(): Promise<string | undefined> {
  const db = getAdminDb();
  const priv = await db.doc(REVIEWS_PRIVATE_DOC).get();
  const key = priv.exists ? (priv.data()!.apiKey as string | undefined) : undefined;
  if (key) return key;
  const pub = await db.doc(REVIEWS_PUBLIC_DOC).get();
  return pub.exists ? (pub.data()!.apiKey as string | undefined) : undefined;
}

export async function writeReviewsApiKey(apiKey: string): Promise<void> {
  const db = getAdminDb();
  await db.doc(REVIEWS_PRIVATE_DOC).set({ apiKey, updatedAt: new Date().toISOString() }, { merge: true });
  await db.doc(REVIEWS_PUBLIC_DOC).set({ apiKey: FieldValue.delete() }, { merge: true });
}

/** If the key is still in the public doc, move it to the private doc. */
export async function moveLegacyKey(): Promise<void> {
  const db = getAdminDb();
  const pub = await db.doc(REVIEWS_PUBLIC_DOC).get();
  const legacy = pub.exists ? (pub.data()!.apiKey as string | undefined) : undefined;
  if (!legacy) return;
  const priv = await db.doc(REVIEWS_PRIVATE_DOC).get();
  if (!priv.exists || !priv.data()!.apiKey) {
    await db.doc(REVIEWS_PRIVATE_DOC).set({ apiKey: legacy, updatedAt: new Date().toISOString() }, { merge: true });
  }
  await db.doc(REVIEWS_PUBLIC_DOC).update({ apiKey: FieldValue.delete() });
}
