/** 저장소 조작 버튼의 사용 가능 여부·문구 (순수 함수) */
import { CLAUDE_TRAILER, type GitActionKind, type GitActionsInfo, type RepoState } from '@oma/shared';

export type BarAction = 'fetch' | 'switch' | 'commit' | 'push' | 'pr' | 'delegate';

export interface Availability {
  ok: boolean;
  /** 못 누르는 이유 (툴팁) */
  reason?: string;
}

export const ACTION_LABEL: Record<GitActionKind, string> = {
  fetch: '가져오기',
  switch: '브랜치 전환',
  branch: '새 브랜치',
  stage: '스테이징',
  unstage: '스테이징 해제',
  commit: '커밋',
  push: '푸시',
  pr: 'PR 만들기',
  delegate: '에이전트에게 부탁',
};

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
    const r = no(`실행 중: ${ACTION_LABEL[running]}`);
    return { fetch: r, switch: r, commit: r, push: r, pr: r, delegate: r };
  }
  const out: Record<BarAction, Availability> = { fetch: yes, switch: yes, commit: yes, push: yes, pr: yes, delegate: yes };
  if (!hasRemote(repo)) out.fetch = no('원격(remote)이 없습니다');

  if (!repo.changes.length) out.commit = no('변경된 파일이 없습니다');
  else if (!stagedCount(repo)) out.commit = no('스테이징된 파일이 없습니다 — 변경 탭에서 파일을 고르세요');
  else if (repo.changes.some((c) => c.group === 'conflict')) out.commit = no('충돌을 먼저 해결하세요');

  if (repo.detached || !repo.branch) out.push = no('분리된 HEAD — 브랜치로 전환하세요');
  else if (!hasRemote(repo)) out.push = no('원격(remote)이 없습니다');
  else if (repo.upstream && !repo.ahead) out.push = no('보낼 커밋이 없습니다 (앞섬 0)');

  const r = repo.remote;
  if (r.provider !== 'github') out.pr = no('GitHub 원격이 없습니다');
  else if (!r.available) out.pr = no(`GitHub 연결 안 됨: ${r.reason}`);
  else if (repo.detached || !repo.branch) out.pr = no('분리된 HEAD');
  else if (repo.branch === (repo.defaultBranch ?? r.defaultBranch)) out.pr = no('기본 브랜치에서는 PR을 만들 수 없습니다 — 새 브랜치를 만드세요');
  else if (!repo.upstream || repo.ahead) out.pr = no('먼저 push 하세요');
  else if (r.currentPr?.state === 'OPEN') out.pr = no(`이미 열린 PR이 있습니다: #${r.currentPr.number}`);

  if (!info?.gitAgent) out.delegate = no('이 오피스에 git 에이전트(herdr 이름 …-git)가 없습니다');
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

export type DelegatePreset = 'commit' | 'push' | 'pr' | 'free';

export const DELEGATE_PRESETS: { id: DelegatePreset; label: string }[] = [
  { id: 'commit', label: '커밋' },
  { id: 'push', label: '푸시' },
  { id: 'pr', label: 'PR' },
  { id: 'free', label: '직접 쓰기' },
];

/** git 에이전트에게 보낼 부탁 문구 (사용자가 고친다) */
export function delegateText(preset: DelegatePreset, repo: RepoState): string {
  const where = `${repo.path} (브랜치 ${repo.branch ?? '분리된 HEAD'})`;
  switch (preset) {
    case 'commit':
      return `${where}의 스테이징된 변경을 확인하고 알맞은 메시지로 커밋해 주세요.`;
    case 'push':
      return `${where}의 커밋을 원격에 push 해 주세요. force push는 하지 마세요.`;
    case 'pr':
      return `${where} 브랜치로 ${repo.defaultBranch ?? 'main'} 대상 PR을 만들어 주세요.`;
    case 'free':
      return `${where}: `;
  }
}
