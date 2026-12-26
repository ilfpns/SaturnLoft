import type { ChangeGroup, RepoCommitDetail, RepoDiff } from '@oma/shared';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** 변경 파일 하나의 diff (서버가 현재 변경 목록에 있는 경로만 받는다) */
export function fetchDiff(officeId: string, path: string, group: ChangeGroup): Promise<RepoDiff> {
  return getJson(`/api/repos/${encodeURIComponent(officeId)}/diff?path=${encodeURIComponent(path)}&group=${group}`);
}

export function fetchCommit(officeId: string, sha: string): Promise<RepoCommitDetail> {
  return getJson(`/api/repos/${encodeURIComponent(officeId)}/commits/${encodeURIComponent(sha)}`);
}
