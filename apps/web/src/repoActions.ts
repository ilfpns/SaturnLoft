/** 저장소 조작 버튼의 사용 가능 여부·문구 (순수 함수) */
import { CLAUDE_TRAILER, type GitActionKind, type GitActionsInfo, type RepoState } from '@oma/shared';
import { labels, t } from './i18n/index.ts';
import { ghReasonText } from './repo.ts';

export type BarAction = 'fetch' | 'switch' | 'commit' | 'push' | 'pr' | 'delegate';

export interface Availability {
  ok: boolean;
  /** 못 누르는 이유 (툴팁) */
  reason?: string;
}

export const ACTION_LABEL: Record<GitActionKind, string> = labels({
  fetch: 'act.fetch',
  switch: 'act.switch',
  branch: 'act.branch',
  stage: 'act.stage',
  unstage: 'act.unstage',
  commit: 'act.commit',
  push: 'act.push',
  pr: 'act.pr',
  delegate: 'act.delegate',
});

/** 확인 창 제목 = 질문 (brief-10 §3-17) */
export const CONFIRM_QUESTION: Record<GitActionKind, string> = labels({
  fetch: 'ra.q.fetch',
  switch: 'ra.q.switch',
  branch: 'ra.q.branch',
  stage: 'ra.q.stage',
  unstage: 'ra.q.unstage',
  commit: 'ra.q.commit',
  push: 'ra.q.push',
  pr: 'ra.q.pr',
  delegate: 'ra.q.delegate',
});

/** 확인 창 아래 작은 글씨: 되돌릴 수 있는지·어떻게 (brief-10 §3-17) */
export const CONFIRM_UNDO: Record<GitActionKind, string> = labels({
  fetch: 'ra.undo.fetch',
  switch: 'ra.undo.switch',
  branch: 'ra.undo.branch',
  stage: 'ra.undo.stage',
  unstage: 'ra.undo.unstage',
  commit: 'ra.undo.commit',
  push: 'ra.undo.push',
  pr: 'ra.undo.pr',
  delegate: 'ra.undo.delegate',
});

const no = (reason: string): Availability => ({ ok: false, reason });
const yes: Availability = { ok: true };

export function stagedCount(repo: RepoState): number {
  return repo.changes.filter((c) => c.group === 'staged').length;
}

/** 추적 중인 파일에 변경이 있음 (전환 불가) */
export function isDirty(repo: RepoState): boolean {
  return repo.changes.some((c) => c.group !== 'untracked');
}

export function hasRemote(repo: RepoState): boolean {
  return repo.remote.provider === 'github' || !!repo.remote.url;
}

/** 버튼별 사용 가능 여부. 서버가 다시 검사하므로 여기서는 안내용 */
export function availability(repo: RepoState, info: GitActionsInfo | null, busy: GitActionKind | null): Record<BarAction, Availability> {
  const running = busy ?? info?.busy;
  if (running) {
    const r = no(t('act.running', { action: ACTION_LABEL[running] }));
    return { fetch: r, switch: r, commit: r, push: r, pr: r, delegate: r };
  }
  const out: Record<BarAction, Availability> = { fetch: yes, switch: yes, commit: yes, push: yes, pr: yes, delegate: yes };
  if (!hasRemote(repo)) out.fetch = no(t('act.noRemote'));

  if (!repo.changes.length) out.commit = no(t('act.noChanges'));
  else if (!stagedCount(repo)) out.commit = no(t('act.noStaged'));
  else if (repo.changes.some((c) => c.group === 'conflict')) out.commit = no(t('act.resolveConflicts'));

  if (repo.detached || !repo.branch) out.push = no(t('act.detachedSwitch'));
  else if (!hasRemote(repo)) out.push = no(t('act.noRemote'));
  else if (repo.upstream && !repo.ahead) out.push = no(t('act.nothingToPush'));
  // 갈라짐: 원격이 앞서 있으면 push는 거절된다 — 먼저 받아 합치기
  else if (repo.upstream && repo.behind) out.push = no(t('act.pullFirst'));

  const r = repo.remote;
  if (r.provider !== 'github') out.pr = no(t('act.noGithub'));
  else if (!r.available) out.pr = no(t('act.githubUnavailable', { reason: ghReasonText(r.reason ?? '', r.reasonMsg) }));
  else if (repo.detached || !repo.branch) out.pr = no(t('act.detached'));
  else if (repo.branch === (repo.defaultBranch ?? r.defaultBranch)) out.pr = no(t('act.prOnDefault'));
  else if (!repo.upstream || repo.ahead) out.pr = no(t('act.pushFirst'));
  else if (r.currentPr?.state === 'OPEN') out.pr = no(t('act.prOpen', { n: r.currentPr.number }));

  if (!info?.gitAgent) out.delegate = no(t('act.noGitAgent'));
  return out;
}

/** Co-Authored-By 트레일러를 붙이거나 뺀다 */
export function withTrailer(message: string, on: boolean): string {
  const body = message.replace(/\s+$/, '');
  const has = body.split('\n').some((l) => l.trim().toLowerCase() === CLAUDE_TRAILER.toLowerCase());
  if (on && !has && body) return `${body}\n\n${CLAUDE_TRAILER}\n`;
  if (!on && has) return `${body.split('\n').filter((l) => l.trim().toLowerCase() !== CLAUDE_TRAILER.toLowerCase()).join('\n').replace(/\s+$/, '')}\n`;
  return body ? `${body}\n` : '';
}

/** PR 기본값: 제목 = 브랜치의 마지막 커밋 제목, 본문 = 기본 브랜치 이후 커밋 목록 */
export function prDefaults(repo: RepoState): { title: string; body: string; base: string } {
  const base = repo.defaultBranch ?? 'main';
  const ahead = repo.branches.find((b) => b.current)?.aheadMain ?? 1;
  const commits = repo.commits.slice(0, Math.max(1, Math.min(ahead, 20)));
  return {
    title: commits[0]?.subject ?? repo.branch ?? '',
    body: commits.length > 1 ? commits.map((c) => `- ${c.subject}`).join('\n') : '',
    base,
  };
}

export type DelegatePreset = 'commit' | 'push' | 'pull' | 'pr' | 'free';

export const DELEGATE_PRESETS: { id: DelegatePreset; label: string }[] = (['commit', 'push', 'pull', 'pr', 'free'] as const).map((id) => ({
  id,
  get label() {
    return id === 'pr' ? 'PR' : t(id === 'free' ? 'act.free' : id === 'commit' ? 'act.commit' : id === 'pull' ? 'act.pull' : 'act.push');
  },
}));

/** git 에이전트에게 보낼 부탁 문구 (사용자가 고친다) */
export function delegateText(preset: DelegatePreset, repo: RepoState): string {
  const where = t('del.where', { path: repo.path, branch: repo.branch ?? t('act.detached') });
  switch (preset) {
    case 'commit':
      return t('del.commit', { where });
    case 'push':
      return t('del.push', { where });
    case 'pull':
      return t('del.pull', { where });
    case 'pr':
      return t('del.pr', { where, base: repo.defaultBranch ?? 'main' });
    case 'free':
      return `${where}: `;
  }
}

/**
 * Git 보드 추천 행동 (brief-10 §3-14): 바뀐 파일 → 커밋, 뒤처짐(갈라짐 포함) → 받아 합치기(pull, 앱에는 없어 git 에이전트에게 부탁),
 * 앞서 있음 → 올리기, 깨끗 → 없음. 뒤처진 수는 이미 가져온 원격 기준이라 "가져오기"는 추천하지 않는다 (qa-8 P2-3)
 */
export type RecommendedAction = 'commit' | 'push' | 'pull';

export function recommendedAction(repo: RepoState): RecommendedAction | null {
  if (repo.changes.length > 0) return 'commit';
  if (!repo.detached && repo.branch && hasRemote(repo) && (repo.behind ?? 0) > 0) return 'pull';
  if (!repo.detached && repo.branch && hasRemote(repo) && (repo.ahead ?? 0) > 0) return 'push';
  return null;
}
