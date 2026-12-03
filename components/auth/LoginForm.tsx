'use client';

import { useState } from 'react';
import { Loader2, Eye, EyeOff } from 'lucide-react';
import Image from 'next/image';
import { doc, getDoc } from 'firebase/firestore';
import { signIn, signOut, db } from '@/lib/firebase';
import { STAFF_ACCESS_COLLECTION } from '@/lib/access';
import { setCurrentStaffId } from '@/lib/hooks/useStore';
import { getStore } from '@/lib/store/store';
import type { Staff } from '@/lib/types';

/** Find the staff record for a login, waiting up to ~4s for the staff slice to sync from Firestore. */
async function findStaff(uid: string, email: string): Promise<Staff | undefined> {
  for (let i = 0; i < 20; i++) {
    const m = getStore().staff.get().find(
      s => !s.archived && (s.firebaseUid === uid || s.contact?.email?.toLowerCase() === email),
    );
    if (m) return m;
    await new Promise(r => setTimeout(r, 200));
  }
  return undefined;
}

export function LoginForm({ onLogin }: { onLogin: () => void }) {

  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw]     = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [busy, setBusy]         = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const cred = await signIn(email.trim().toLowerCase(), password);
      const uid = cred.user.uid;
      const mail = email.trim().toLowerCase();

      // Server-side allow-list check. Under the locked-down rules a user can read
      // their own staff-access doc; missing/inactive → not staff. (Under the old
      // rules the read is denied → null, and we fall back to the staff slice.)
      let access: { active?: boolean; staffId?: string } | null | undefined;
      try {
        const snap = await getDoc(doc(db, STAFF_ACCESS_COLLECTION, uid));
        access = snap.exists() ? snap.data() as { active?: boolean; staffId?: string } : null;
      } catch { access = undefined; }

      const allowListed = access === undefined ? null : access?.active === true;

      if (allowListed === true && access?.staffId) {
        // The server allow-list says which staff record this login is — trust
        // that over any uid/email match in the (client-writable) staff slice.
        setCurrentStaffId(access.staffId);
        onLogin();
        return;
      }
      // On a fresh device the staff slice may still be syncing — wait briefly.
      const member = allowListed === false ? undefined : await findStaff(uid, mail);

      if (allowListed === true || (allowListed === null && member)) {
        setCurrentStaffId(member?.id ?? null);
        onLogin();
      } else {
        // Not a staff login (e.g. a website customer account). There is no
        // self-service setup any more — a manager adds staff in Settings.
        await signOut();
        setError("This account isn't a Denz staff login. Ask a manager to add you in Settings → Staff.");
      }
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('invalid-credential') || raw.includes('wrong-password') || raw.includes('user-not-found')) {
        setError('Incorrect email or password.');
      } else if (raw.includes('too-many-requests')) {
        setError('Too many attempts. Try again later or reset your password.');
      } else {
        setError(raw.replace('Firebase: ', '').split(' (auth/')[0]);
      }
    } finally {
      setBusy(false);
    }
  }

  const wrapperCls = "fixed inset-0 z-[100] flex items-center justify-center bg-background overflow-y-auto";
  const wrapperStyle = {
    paddingTop: 'env(safe-area-inset-top)',
    paddingBottom: 'env(safe-area-inset-bottom)',
    paddingLeft: 'env(safe-area-inset-left)',
    paddingRight: 'env(safe-area-inset-right)',
  };

  // ── Normal sign-in screen ────────────────────────────────
  return (
    <div className={wrapperCls} style={wrapperStyle}>
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm px-5 py-8 sm:px-6 sm:py-10 flex flex-col items-center gap-5"
      >
        <div className="flex flex-col items-center gap-2">
          <Image src="/logo.png" alt="Denz" width={48} height={48} priority className="w-10 h-10 sm:w-12 sm:h-12" />
          <h1 className="text-lg sm:text-xl font-semibold">Denz POS</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">Sign in to continue</p>
        </div>

        <div className="w-full space-y-3">
          <input
            type="email"
            value={email}
            onChange={e => { setEmail(e.target.value); setError(null); }}
            placeholder="Email address"
            autoComplete="email"
            required
            className="w-full h-12 px-4 rounded-2xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring placeholder:text-muted-foreground"
          />
          <div className="relative">
            <input
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={e => { setPassword(e.target.value); setError(null); }}
              placeholder="Password"
              autoComplete="current-password"
              required
              className="w-full h-12 px-4 pr-11 rounded-2xl text-sm bg-black/5 dark:bg-white/5 border border-border focus:outline-none focus:ring-2 focus:ring-ring placeholder:text-muted-foreground"
            />
            <button
              type="button"
              onClick={() => setShowPw(p => !p)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              aria-label={showPw ? 'Hide password' : 'Show password'}
            >
              {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        {error && (
          <p className="w-full text-sm text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 rounded-xl px-4 py-2.5">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || !email.trim() || !password}
          className="w-full h-12 rounded-2xl text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 active:scale-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-2"
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : null}
          Sign in
        </button>
      </form>
    </div>
  );
}
