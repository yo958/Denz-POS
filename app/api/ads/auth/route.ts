import { NextResponse } from 'next/server';
import { makeAdsOAuth2Client, ADS_SCOPES } from '@/lib/google-ads';
import { requireAccess } from '@/lib/server-auth';
import { issueOAuthState } from '@/lib/oauth-state';

/**
 * Start the Google Ads connect flow. Manager-only, called with the Firebase
 * ID token; returns the Google consent URL (with a one-time `state`).
 */
export async function POST(request: Request) {
  const gate = await requireAccess(request, 'oauth');
  if (!gate.ok) return gate.response;

  if (!process.env.GMAIL_CLIENT_ID || !process.env.GOOGLE_ADS_DEVELOPER_TOKEN) {
    return NextResponse.json({ error: 'not_configured' }, { status: 500 });
  }

  const state = await issueOAuthState('ads', gate.caller.uid);
  const oauth2Client = makeAdsOAuth2Client();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope:       ADS_SCOPES,
    prompt:      'consent',  // ensures refresh_token is always returned
    state,
  });
  return NextResponse.json({ url });
}
