import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { HarnessStatus } from '@oma/shared';
import { fetchHarness } from '../api.ts';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

/** 하네스를 켤 수 없는 폴더 (qa-25 N2): GET /harness가 200 + `notRepo`로 알려 준다 */
export type NotRepoInfo = Pick<HarnessStatus, 'root' | 'notRepo' | 'repoTop'>;

/** status → not-repo info (undefined = this folder can hold a harness) */
export function notRepoOf(s: Pick<HarnessStatus, 'root' | 'notRepo' | 'repoTop'>): NotRepoInfo | undefined {
  return s.notRepo ? { root: s.root, notRepo: s.notRepo, ...(s.repoTop ? { repoTop: s.repoTop } : {}) } : undefined;
}

/**
 * One cached answer per office for the entry points that offer "Set up the harness" (Assign dialog, Getting started):
 * fetched once when one of them needs it, refreshed by "Check again" and whenever the wizard / Tasks read the status.
 * null = can hold a harness; missing = not known yet.
 */
const cache = new Map<string, NotRepoInfo | null>();
const pending = new Set<string>();
const subs = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const l of subs) l();
};
export function noteHarnessStatus(officeId: string, s: Pick<HarnessStatus, 'root' | 'notRepo' | 'repoTop'>): void {
  cache.set(officeId, notRepoOf(s) ?? null);
  changed();
}
export function loadNotRepo(officeId: string, force = false): void {
  if (pending.has(officeId) || (!force && cache.has(officeId))) return;
  pending.add(officeId);
  changed();
  fetchHarness(officeId)
    .then((s) => noteHarnessStatus(officeId, s))
    .catch(() => undefined)
    .finally(() => {
      pending.delete(officeId);
      changed();
    });
}
const subscribe = (l: () => void) => {
  subs.add(l);
  return () => void subs.delete(l);
};

/** `info` = why this office can't hold a harness (undefined: it can, or not known yet — `loading`). `checking`: a request is out */
export function useNotRepo(officeId: string | null | undefined, enabled = true): { info?: NotRepoInfo; loading: boolean; checking: boolean; recheck: () => void } {
  useSyncExternalStore(subscribe, () => version, () => version);
  useEffect(() => {
    if (enabled && officeId) loadNotRepo(officeId);
  }, [enabled, officeId]);
  const recheck = useCallback(() => {
    if (officeId) loadNotRepo(officeId, true);
  }, [officeId]);
  const known = officeId ? cache.get(officeId) : null;
  return { ...(known ? { info: known } : {}), loading: !!officeId && enabled && known === undefined, checking: !!officeId && pending.has(officeId), recheck };
}

/** cached answer: undefined = not known yet, null = can hold a harness */
export const cachedNotRepo = (officeId: string): NotRepoInfo | null | undefined => cache.get(officeId);

/** tests only */
export function resetNotRepoCache(): void {
  cache.clear();
  pending.clear();
  changed();
}

/** 이유 · 폴더 · 다음에 할 일 (Tasks 빈 화면과 하네스 창이 같은 문구) */
export function NotRepoText({ info }: { info: NotRepoInfo }) {
  const sub = info.notRepo === 'subfolder' && info.repoTop;
  return (
    <>
      <p className="empty-card-body">{t(sub ? 'tg.subfolderBody' : 'tg.notRepoBody')}</p>
      {info.root && (
        <div className="committed-cmd not-repo-path">
          <code>{info.root}</code>
        </div>
      )}
      <p className="empty-card-note not-repo-note">{sub ? tRich('tg.subfolderHint', { top: info.repoTop ?? '' }) : tRich('tg.notRepoHint')}</p>
    </>
  );
}

/** Tasks 빈 화면: "하네스 설정" 버튼 대신 이유와 다시 확인 */
export function NotRepoCard({ info, onRecheck }: { info: NotRepoInfo; onRecheck: () => void }) {
  return (
    <div className="empty-overlay">
      <div className="empty-card" role="region" aria-labelledby="not-repo-title">
        <h2 id="not-repo-title" className="empty-card-title">
          {t('tg.notRepoTitle')}
        </h2>
        <NotRepoText info={info} />
        <div className="empty-card-actions">
          <button type="button" className="empty-card-primary" onClick={onRecheck}>
            {t('hd.recheck')}
          </button>
        </div>
      </div>
    </div>
  );
}
