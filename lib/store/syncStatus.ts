// ─────────────────────────────────────────────────────────────────
// Cloud-sync health, per slice. Before this, every Firestore write or
// listener failure was only console.warn'd, so a device could silently stop
// syncing for hours (e.g. the tabs document going over 1 MB). Slices report
// here; <SyncStatusBanner/> shows staff a plain-English warning.
// ─────────────────────────────────────────────────────────────────

export type SyncProblem =
  | 'unsynced'     // local changes not yet confirmed by the server (retrying)
  | 'too-large'    // the document would exceed Firestore's 1 MB limit
  | 'offline'      // listener lost / no connection
  | 'denied'       // permission denied (rules / signed out)
  | 'storage-full'; // this device's local storage is full

interface Entry { problem: SyncProblem; since: number }

const problems = new Map<string, Entry>();
const listeners = new Set<() => void>();
let snapshot: ReadonlyArray<[string, Entry]> = [];

function emit() {
  snapshot = [...problems.entries()];
  listeners.forEach(l => l());
}

export function reportSyncProblem(key: string, problem: SyncProblem) {
  const cur = problems.get(key);
  if (cur?.problem === problem) return;
  problems.set(key, { problem, since: cur?.since ?? Date.now() });
  emit();
}

export function clearSyncProblem(key: string) {
  if (!problems.delete(key)) return;
  emit();
}

export function getSyncProblems(): ReadonlyArray<[string, Entry]> {
  return snapshot;
}

export function subscribeSyncProblems(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** Map a Firestore error to a problem kind. */
export function problemFromError(e: unknown): SyncProblem {
  const code = (e as { code?: string } | null)?.code ?? '';
  if (code === 'permission-denied' || code === 'unauthenticated') return 'denied';
  if (code === 'unavailable' || code === 'deadline-exceeded') return 'offline';
  if (code === 'invalid-argument' && /bytes|size|too large|exceeds/i.test(String((e as Error)?.message))) return 'too-large';
  return 'unsynced';
}
