import { NextResponse } from 'next/server';
import { GMAIL_SCOPES, makeOAuth2Client } from '@/lib/gmail-oauth';
import { requireAccess } from '@/lib/server-auth';
import { issueOAuthState } from '@/lib/oauth-state';

/**
 * Start the Gmail connect flow. Manager-only, called with the Firebase ID
 * token; returns the Google consent URL (with a one-time `state`) for the
 * client to navigate to.
 */
export async function POST(request: Request) {
  const gate = await requireAccess(request, 'oauth');
  if (!gate.ok) return gate.response;

  const state = await issueOAuthState('gmail', gate.caller.uid);
  const oauth2Client = makeOAuth2Client();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: GMAIL_SCOPES,
    prompt: 'consent',
    state,
  });
  return NextResponse.json({ url });
}
