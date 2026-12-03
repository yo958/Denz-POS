'use client';

// Live tabs + archived tabs paid since a given time, fetched ON DEMAND from
// the per-document archive (memory only — never localStorage). This replaces
// the old "load the whole archive into the store on every open" approach.
//
//   const { tabs, loading } = useTabsSince(sinceMs);
//   sinceMs === null → live tabs only (no archive read)
//   sinceMs === 0    → all time (Customers lifetime totals, backup)

import { useEffect, useMemo, useState } from 'react';
import { getStore, mergeTabs } from '../store/store';
import { fetchArchivedTabsSince } from '../store/tabArchive';
import { useSlice } from './useStore';
import type { Tab } from '../types';

export function useTabsSince(sinceMs: number | null): { tabs: Tab[]; loading: boolean; error: boolean } {
  const liveRaw = useSlice(getStore().tabs); // includes tombstones — needed to hide deleted archive copies
  const [archived, setArchived] = useState<{ since: number; tabs: Tab[] } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (sinceMs === null) return;
    let cancelled = false;
    setError(false);
    fetchArchivedTabsSince(sinceMs)
      .then(tabs => { if (!cancelled) setArchived({ since: sinceMs, tabs }); })
      .catch(e => {
        console.warn('[useTabsSince] archive fetch failed', e);
        if (!cancelled) setError(true);
      });
    return () => { cancelled = true; };
  }, [sinceMs]);

  const loading = sinceMs !== null && !error && archived?.since !== sinceMs;

  const tabs = useMemo(() => {
    const arch = sinceMs !== null && archived?.since === sinceMs ? archived.tabs : [];
    // Per-tab reconcile (newest wins; a live tombstone or an archived deleted
    // stub hides the tab), then drop deletions.
    const merged = arch.length ? mergeTabs(arch, liveRaw) : liveRaw;
    return merged.filter(t => !t.deleted);
  }, [liveRaw, archived, sinceMs]);

  return { tabs, loading, error };
}

/** Local midnight `days` days ago, as ms — matches the Reports page ranges. */
export function daysAgoMidnightMs(days: number): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d.getTime();
}
