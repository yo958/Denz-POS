// ─────────────────────────────────────────────────────────────────
// One-time OAuth `state` nonces for the Gmail / Google Ads connect flow.
// The connect route (manager-only, Bearer token) issues a random nonce;
// the Google callback must present it back exactly once within 10 min.
// Stops anyone from binding their own Google account to the venue.
// ─────────────────────────────────────────────────────────────────

import { randomBytes } from 'node:crypto';
import { getAdminDb } from '@/lib/firebase-admin';

export type OAuthFlow = 'gmail' | 'ads';

const TTL_MS = 10 * 60 * 1000;
const col = () => getAdminDb().collection('venue-settings').doc('oauth-state').collection('nonces');

export async function issueOAuthState(flow: OAuthFlow, uid: string): Promise<string> {
  const nonce = randomBytes(24).toString('base64url');
  await col().doc(nonce).set({ flow, uid, expiresAt: Date.now() + TTL_MS });
  return nonce;
}

/** Returns true only if `state` was issued for `flow`, is unexpired, and unused. Deletes it either way. */
export async function consumeOAuthState(flow: OAuthFlow, state: string | null): Promise<boolean> {
  if (!state || !/^[A-Za-z0-9_-]{20,64}$/.test(state)) return false;
  const ref = col().doc(state);
  return getAdminDb().runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    tx.delete(ref);
    const d = snap.data() as { flow?: string; expiresAt?: number };
    return d.flow === flow && typeof d.expiresAt === 'number' && d.expiresAt > Date.now();
  });
}
