import { useEffect } from 'react';
import { create } from 'zustand';
import type { InboxItem, Task } from '@oma/shared';
import { fetchInbox, fetchInboxCount } from './api.ts';
import { REMOTE } from './remote/mode.ts';
import { useStore, type InboxCount } from './store.ts';

/**
 * qa-28 M2: every "waiting for you" count follows the server inbox (plan-16 S2). The snapshot doesn't carry it, so each
 * (re)connect reads `/api/inbox/count`; after that ws `inbox` keeps each project's count current (store `reduceMessage`).
 */
export async function loadInboxCounts(): Promise<void> {
  try {
    const r = await fetchInboxCount();
    const inbox: Record<string, InboxCount> = {};
    for (const [id, n] of Object.entries(r.offices)) {
      const asking = r.asking?.[id];
      inbox[id] = { n, ...(asking?.length ? { asking } : {}) };
    }
    useStore.setState({ inbox });
  } catch {
    // older server / offline: the client tally stays (waitingFor falls back per project)
  }
}

/** the items behind the counts (laptop only — the phone gets the count, never the list) */
const useInboxList = create<{ items: Record<string, InboxItem[]> }>(() => ({ items: {} }));
const loadedKey = new Map<string, string>();

/** a cheap signal that a project's inbox content may have changed while its count stayed the same */
function officeSignal(officeId: string, c: InboxCount, tasks: readonly Task[]): string {
  const sig = tasks
    .filter((x) => x.office === officeId && (x.status === 'failed' || x.attention))
    .map((x) => `${x.id}:${x.status}:${x.attention ?? ''}:${x.rev ?? ''}`)
    .join(',');
  return `${c.n}|${(c.asking ?? []).join(',')}|${sig}`;
}

/** office id → inbox items, for projects whose count is above 0 (fetched once per change, shared by every caller) */
export function useInboxItems(): Record<string, InboxItem[]> {
  const inbox = useStore((s) => s.inbox);
  const tasks = useStore((s) => s.tasks);
  const items = useInboxList((s) => s.items);
  const key = REMOTE
    ? ''
    : Object.entries(inbox)
        .map(([id, c]) => `${id}\t${c.n > 0 ? officeSignal(id, c, tasks) : '0'}`)
        .join('\n');
  useEffect(() => {
    if (REMOTE) return;
    for (const line of key.split('\n').filter(Boolean)) {
      const [id, sig] = line.split('\t') as [string, string];
      if (loadedKey.get(id) === sig) continue;
      loadedKey.set(id, sig);
      if (sig === '0') {
        useInboxList.setState((s) => ({ items: { ...s.items, [id]: [] } }));
        continue;
      }
      fetchInbox(id).then(
        (r) => useInboxList.setState((s) => ({ items: { ...s.items, [id]: r.items } })),
        () => loadedKey.delete(id),
      );
    }
  }, [key]);
  return items;
}
