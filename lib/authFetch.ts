// ─────────────────────────────────────────────────────────────────
// fetch() for POS API routes: attaches the signed-in user's Firebase ID
// token as `Authorization: Bearer …` (routes check it with
// lib/server-auth.ts). Same signature and return value as fetch().
// ─────────────────────────────────────────────────────────────────

'use client';

import { auth } from '@/lib/firebase';

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const user = auth.currentUser;
  if (!user) {
    return new Response(JSON.stringify({ error: 'unauthenticated' }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    });
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return fetch(input, { ...init, headers });
}

/**
 * Start a Google OAuth connect flow (Gmail / Ads). The route is manager-only
 * and returns a consent URL carrying a one-time `state`; we then navigate.
 */
export async function startOAuth(path: '/api/gmail/auth' | '/api/ads/auth'): Promise<void> {
  const res = await authFetch(path, { method: 'POST' });
  const data = await res.json().catch(() => ({})) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    window.alert(data.error === 'forbidden' ? 'Only managers can connect Google accounts.' : 'Could not start Google sign-in. Please try again.');
    return;
  }
  window.location.href = data.url;
}
