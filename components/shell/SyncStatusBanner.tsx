'use client';

// Plain-English sync warning for staff. Before v1.12.36 every sync failure was
// console-only, so a phone could stop syncing for a whole shift unnoticed.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { CloudOff } from 'lucide-react';
import { getSyncProblems, subscribeSyncProblems, type SyncProblem } from '@/lib/store/syncStatus';

/** Transient states (a write in flight, a brief reconnect) only show if they
 *  last longer than this — normal taps must never flash the banner. */
const GRACE_MS = 10_000;
const TRANSIENT: SyncProblem[] = ['unsynced', 'offline'];

const MESSAGE: Record<SyncProblem, string> = {
  'too-large':    'Not synced — tell the manager (sync data too large). Keep this screen open.',
  'denied':       'Not synced — please sign out and sign in again. Keep this screen open.',
  'storage-full': 'This phone is out of storage for the POS — tell the manager. Do NOT clear website data.',
  'offline':      'No connection — changes will sync when you are back online. Keep this screen open.',
  'unsynced':     'Not synced — keep this screen open.',
};
const EMPTY: ReturnType<typeof getSyncProblems> = [];
const PRIORITY: SyncProblem[] = ['too-large', 'denied', 'storage-full', 'offline', 'unsynced'];

export function SyncStatusBanner() {
  const problems = useSyncExternalStore(subscribeSyncProblems, getSyncProblems, () => EMPTY);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (problems.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 2_000);
    return () => clearInterval(id);
  }, [problems.length]);

  const visible = problems
    .map(([, e]) => e)
    .filter(e => !TRANSIENT.includes(e.problem) || now - e.since >= GRACE_MS);
  if (visible.length === 0) return null;
  const worst = PRIORITY.find(p => visible.some(e => e.problem === p))!;

  return (
    <div
      role="alert"
      data-testid="sync-status-banner"
      data-problem={worst}
      className="fixed left-1/2 -translate-x-1/2 z-[90] max-w-[calc(100vw-2rem)] flex items-center gap-2 rounded-xl bg-amber-500 text-white text-sm font-medium px-3 py-2 shadow-lg"
      style={{ top: 'calc(env(safe-area-inset-top) + 8px)' }}
    >
      <CloudOff size={16} className="shrink-0" />
      <span>{MESSAGE[worst]}</span>
    </div>
  );
}
