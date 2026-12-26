import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { checkState, type AgentState, type GithubPr, type GithubRun, type RepoCommitDetail, type RepoDiff, type RepoFileChange, type RepoState } from '@oma/shared';
import { useStore, type RepoTab } from '../store.ts';
import { useNow, useServerInfo } from '../hooks.ts';
import { relTime } from '../time.ts';
import { agentsInOffice } from '../offices.ts';
import { fetchCommit, fetchDiff } from '../api.ts';
import { CI_LABEL, commitAuthors, commitGraph, foldDiff, GROUP_LABEL, groupChanges, parseDiff, repoSummary, touchedBy, type CiState, type DiffLine, type GraphRow } from '../repo.ts';
import { ResizablePanel } from './ResizablePanel.tsx';
import { AgentAvatar } from './AgentAvatar.tsx';
import { CopyText, KV, Section } from './panel/parts.tsx';
import { HarnessDialog } from './HarnessDialog.tsx';
import { ActionBar, ActionDialogs, ActionLog, ActionToasts, AutoFetchToggle, CommitComposer, StageAll, StageBox, useActionCtl, type ActionCtl } from './RepoActions.tsx';

const TABS: { id: RepoTab; label: string }[] = [
  { id: 'overview', label: '개요' },
  { id: 'changes', label: '변경' },
  { id: 'commits', label: '커밋' },
  { id: 'branches', label: '브랜치' },
  { id: 'github', label: 'GitHub' },
];

const STATUS_NAME: Record<string, string> = { M: '수정', A: '추가', D: '삭제', R: '이름 바뀜', C: '복사', T: '형식 바뀜', U: '충돌', '?': '새 파일' };

export function CiBadge({ state, label }: { state: CiState; label?: string }) {
  if (state === 'none' && !label) return null;
  const glyph = state === 'failed' ? '✕' : state === 'pending' ? '…' : state === 'passed' ? '✓' : '–';
  return (
    <span className={`ci-badge ci-${state}`}>
      <span aria-hidden>{glyph}</span> {label ?? CI_LABEL[state]}
    </span>
  );
}

function Avatars({ ids, agents, max = 3 }: { ids: string[] | undefined; agents: Record<string, AgentState>; max?: number }) {
  if (!ids?.length) return null;
  const shown = ids.map((id) => agents[id]).filter((a): a is AgentState => !!a);
  if (!shown.length) return null;
  return (
    <span className="avatars" aria-label={`건드린 에이전트: ${shown.map((a) => a.name).join(', ')}`}>
      {shown.slice(0, max).map((a) => (
        <AgentAvatar key={a.id} agent={a} size={16} />
      ))}
      {shown.length > max && <span className="muted small">+{shown.length - max}</span>}
    </span>
  );
}

function PlusMinus({ added, deleted, binary }: { added?: number | undefined; deleted?: number | undefined; binary?: boolean | undefined }) {
  if (binary) return <span className="pm muted">바이너리</span>;
  if (added === undefined && deleted === undefined) return null;
  return (
    <span className="pm">
      {added !== undefined && <span className="pm-add">+{added}</span>}
      {deleted !== undefined && <span className="pm-del">−{deleted}</span>}
    </span>
  );
}

/** diff 본문: 줄 번호, +/− 색, 변경 없는 긴 구간은 접기 */
export function DiffView({ text, truncated, binary }: { text: string; truncated?: boolean; binary?: boolean }) {
  const blocks = useMemo(() => foldDiff(parseDiff(text)), [text]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  if (binary) return <p className="note">바이너리 파일이라 내용을 보여 주지 않습니다.</p>;
  if (!text.trim()) return <p className="note">보여 줄 변경 내용이 없습니다.</p>;
  const row = (l: DiffLine, k: string) =>
    l.kind === 'hunk' || l.kind === 'meta' ? (
      <tr key={k} className={`dl dl-${l.kind}`}>
        <td colSpan={4}>{l.text}</td>
      </tr>
    ) : (
      <tr key={k} className={`dl dl-${l.kind}`}>
        <td className="dl-no">{l.oldNo ?? ''}</td>
        <td className="dl-no">{l.newNo ?? ''}</td>
        <td className="dl-sign" aria-hidden>
          {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}
        </td>
        <td className="dl-text">{l.text || ' '}</td>
      </tr>
    );
  return (
    <div className="diff-wrap">
      <table className="diff">
        <tbody>
          {blocks.map((b, i) =>
            b.kind === 'lines' || open.has(i) ? (
              <Fragment key={i}>{b.lines.map((l, j) => row(l, `${i}-${j}`))}</Fragment>
            ) : (
              <tr key={i} className="dl dl-fold">
                <td colSpan={4}>
                  <button type="button" className="link-btn" onClick={() => setOpen((s) => new Set(s).add(i))}>
                    ⋯ 변경 없는 {b.lines.length}줄 펼치기
                  </button>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {truncated && <p className="note">200KB를 넘어 뒷부분은 잘렸습니다.</p>}
    </div>
  );
}

function FileDiff({ officeId, change }: { officeId: string; change: RepoFileChange }) {
  const [state, setState] = useState<{ diff?: RepoDiff; error?: string }>({});
  // 줄 수가 바뀌면(파일이 또 바뀌면) 다시 불러온다
  const key = `${change.path}|${change.group}|${change.added ?? ''}|${change.deleted ?? ''}`;
  useEffect(() => {
    let live = true;
    setState({});
    fetchDiff(officeId, change.path, change.group).then(
      (diff) => live && setState({ diff }),
      (e: Error) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [officeId, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (state.error) return <p className="note err-text">diff를 불러오지 못했습니다: {state.error}</p>;
  if (!state.diff) return <p className="note">불러오는 중…</p>;
  return <DiffView text={state.diff.diff} truncated={state.diff.truncated} binary={state.diff.binary} />;
}

function Overview({ repo, now, ctl }: { repo: RepoState; now: number; ctl: ActionCtl }) {
  const sum = repoSummary(repo);
  const r = repo.remote;
  const pr = r.provider === 'github' && r.available ? r.currentPr : undefined;
  const count = (g: string) => repo.changes.filter((c) => c.group === g).length;
  // 실제 기록 파일 (OMA_GIT_ACTIONS_LOG로 바꿀 수 있다)
  const logPath = useServerInfo()?.actionsLogPath ?? '~/.oh-my-agents/git-actions.log';
  return (
    <>
      <Section title="지금 상태">
        <KV
          items={[
            ['브랜치', repo.detached ? <span>분리된 HEAD {repo.head?.slice(0, 7)}</span> : <b className="mono-sm">{repo.branch ?? '—'}</b>],
            [
              'upstream',
              repo.upstream ? (
                <span>
                  <span className="mono-sm">{repo.upstream}</span> · 앞섬 {repo.ahead ?? 0} · 뒤처짐 {repo.behind ?? 0}
                </span>
              ) : (
                <span className="muted">연결된 upstream 없음</span>
              ),
            ],
            [
              '마지막 fetch',
              <span className="kv-stack">
                {repo.lastFetchTs ? <span title={new Date(repo.lastFetchTs).toLocaleString()}>{relTime(repo.lastFetchTs, now)} (앞섬/뒤처짐은 이 시점 기준)</span> : <span className="muted">fetch 기록 없음</span>}
                <AutoFetchToggle ctl={ctl} />
              </span>,
            ],
            [
              '변경',
              <span>
                <b>{sum?.changes ?? 0}</b>개 파일 · 스테이징 {count('staged')} · 수정 {count('unstaged')} · 새 파일 {count('untracked')}
                {count('conflict') > 0 && <b className="err-text"> · 충돌 {count('conflict')}</b>}
              </span>,
            ],
            ['스태시', String(repo.stashCount)],
            ['기본 브랜치', <span className="mono-sm">{repo.defaultBranch ?? '—'}</span>],
          ]}
        />
      </Section>
      <Section title="현재 브랜치 PR · CI">
        {r.provider !== 'github' ? (
          <p className="note">GitHub 원격이 없는 로컬 저장소입니다.</p>
        ) : !r.available ? (
          <p className="note">{r.reason}</p>
        ) : pr ? (
          <PrRow pr={pr} />
        ) : (
          <div className="row-gap">
            <span className="muted">이 브랜치의 PR이 없습니다.</span>
            <CiBadge state={sum?.ci ?? 'none'} />
          </div>
        )}
      </Section>
      <Section title="최근 작업" aside={<span className="muted small mono-sm">{logPath}</span>}>
        <ActionLog ctl={ctl} now={now} />
      </Section>
    </>
  );
}

function Changes({
  repo,
  agents,
  focusPath,
  ctl,
  composerRef,
}: {
  repo: RepoState;
  agents: Record<string, AgentState>;
  focusPath: string | undefined;
  ctl: ActionCtl;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const groups = useMemo(() => groupChanges(repo.changes), [repo.changes]);
  const who = useMemo(() => touchedBy(Object.values(agents)), [agents]);
  const [sel, setSel] = useState<string | null>(() => {
    const hit = focusPath ? repo.changes.find((c) => c.path === focusPath) : undefined;
    return hit ? `${hit.group}:${hit.path}` : null;
  });
  if (!groups.length) return <p className="note">작업 트리가 깨끗합니다 — 변경된 파일이 없습니다.</p>;
  return (
    <div className="changes">
      <CommitComposer repo={repo} ctl={ctl} agents={agents} inputRef={composerRef} />
      {groups.map((g) => (
        <section key={g.group} className={`chg-group chg-${g.group}`}>
          <h4 className="chg-title chg-title-row">
            <span>
              {GROUP_LABEL[g.group]} <span className="muted">{g.items.length}</span>
            </span>
            <StageAll items={g.items} ctl={ctl} />
          </h4>
          <ul className="chg-list">
            {g.items.map((c) => {
              const id = `${c.group}:${c.path}`;
              const open = sel === id;
              return (
                <li key={id} className={`${open ? 'open' : ''} has-stage`}>
                  <StageBox change={c} ctl={ctl} />
                  <button type="button" className="chg-row" aria-expanded={open} onClick={() => setSel(open ? null : id)} title={c.origPath ? `${c.origPath} → ${c.path}` : c.path}>
                    <span className={`chg-st st-${c.status === '?' ? 'new' : c.status}`} title={STATUS_NAME[c.status] ?? c.status}>
                      {c.status}
                    </span>
                    <span className="chg-path mono-sm">{c.path}</span>
                    <Avatars ids={who.get(c.path)} agents={agents} />
                    <PlusMinus added={c.added} deleted={c.deleted} binary={c.binary} />
                  </button>
                  {open && <FileDiff officeId={repo.officeId} change={c} />}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

const LANE_W = 10;

function GraphCell({ row, prev }: { row: GraphRow; prev: GraphRow | undefined }) {
  const width = LANE_W * (Math.max(row.lane, ...row.lanes, row.mergeFrom ?? 0) + 1);
  const x = (l: number) => l * LANE_W + LANE_W / 2;
  return (
    <svg className="graph" width={width} height="100%" viewBox={`0 0 ${width} 32`} preserveAspectRatio="none" aria-hidden>
      {(prev?.lanes ?? []).map((l) => (
        <line key={`u${l}`} x1={x(l)} y1={0} x2={x(l === row.lane || !row.lanes.includes(l) ? row.lane : l)} y2={16} className="g-line" />
      ))}
      {row.lanes.map((l) => (
        <line key={`d${l}`} x1={x(l === row.mergeFrom ? row.lane : l)} y1={16} x2={x(l)} y2={32} className="g-line" />
      ))}
      <rect x={x(row.lane) - 3} y={13} width={6} height={6} className="g-dot" />
    </svg>
  );
}

function CommitDetail({ officeId, sha }: { officeId: string; sha: string }) {
  const [state, setState] = useState<{ d?: RepoCommitDetail; error?: string }>({});
  useEffect(() => {
    let live = true;
    fetchCommit(officeId, sha).then(
      (d) => live && setState({ d }),
      (e: Error) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [officeId, sha]);
  if (state.error) return <p className="note err-text">커밋을 불러오지 못했습니다: {state.error}</p>;
  const d = state.d;
  if (!d) return <p className="note">불러오는 중…</p>;
  return (
    <div className="commit-detail">
      <div className="row-gap">
        <CopyText text={d.sha} label="커밋 해시" />
        {d.url && (
          <a href={d.url} target="_blank" rel="noreferrer">
            GitHub에서 보기 ↗
          </a>
        )}
      </div>
      <div className="muted small">
        {d.author} &lt;{d.email}&gt; · {new Date(d.ts).toLocaleString()}
        {d.parents.length > 1 && ` · 병합 (부모 ${d.parents.length})`}
      </div>
      {d.body && d.body !== d.subject && <pre className="commit-body">{d.body}</pre>}
      <ul className="commit-files">
        {d.files.map((f) => (
          <li key={f.path}>
            <span className="mono-sm trunc">{f.path}</span>
            <PlusMinus added={f.added} deleted={f.deleted} binary={f.binary} />
          </li>
        ))}
      </ul>
      {d.patch && <DiffView text={d.patch} truncated={d.truncated} />}
    </div>
  );
}

function Commits({ repo, agents, now, focusSha }: { repo: RepoState; agents: Record<string, AgentState>; now: number; focusSha: string | undefined }) {
  const graph = useMemo(() => commitGraph(repo.commits), [repo.commits]);
  const authors = useMemo(() => commitAuthors(Object.values(agents)), [agents]);
  const [sel, setSel] = useState<string | null>(focusSha ?? null);
  if (!repo.commits.length) return <p className="note">아직 커밋이 없습니다.</p>;
  return (
    <ol className="commits">
      {repo.commits.map((c, i) => {
        const open = sel === c.sha;
        return (
          <li key={c.sha} className={open ? 'open' : ''}>
            <button type="button" className="cm-row" aria-expanded={open} onClick={() => setSel(open ? null : c.sha)}>
              <GraphCell row={graph[i]!} prev={graph[i - 1]} />
              <span className="cm-main">
                <span className="cm-subject">
                  {c.refs?.map((r) => (
                    <span key={r} className={`ref ${r.startsWith('HEAD') ? 'ref-head' : r.startsWith('tag:') ? 'ref-tag' : ''}`}>
                      {r}
                    </span>
                  ))}
                  {c.subject}
                </span>
                <span className="cm-meta">
                  <span className="mono-sm">{c.short}</span>
                  <span>{c.author}</span>
                  <span title={new Date(c.ts).toLocaleString()}>{relTime(c.ts, now)}</span>
                  {c.claude && <span className="claude-badge" title="Co-Authored-By: Claude">✦ Claude</span>}
                  {c.stats && <PlusMinus added={c.stats.added} deleted={c.stats.deleted} />}
                </span>
              </span>
              <Avatars ids={authors.get(c.sha)} agents={agents} />
            </button>
            {open && <CommitDetail officeId={repo.officeId} sha={c.sha} />}
          </li>
        );
      })}
    </ol>
  );
}

function Branches({ repo, now }: { repo: RepoState; now: number }) {
  return (
    <>
      <Section title={`브랜치 ${repo.branches.length}개`} aside={repo.defaultBranch && <span className="muted small">기준: {repo.defaultBranch}</span>}>
        <table className="branches">
          <thead>
            <tr>
              <th scope="col">이름</th>
              <th scope="col" className="num">
                기준 대비
              </th>
              <th scope="col" className="num">
                마지막 커밋
              </th>
            </tr>
          </thead>
          <tbody>
            {repo.branches.map((b) => (
              <tr key={b.name} className={b.current ? 'is-current' : ''}>
                <td>
                  <span className="mono-sm">
                    {b.current && <span aria-label="현재 브랜치">● </span>}
                    {b.name}
                  </span>
                  {b.upstream && <div className="muted small">↔ {b.upstream}</div>}
                </td>
                <td className="num">
                  {b.aheadMain === undefined ? (
                    <span className="muted">{b.name === repo.defaultBranch ? '기준' : '—'}</span>
                  ) : (
                    <span title="기본 브랜치보다 앞선 커밋 / 뒤처진 커밋">
                      ↑{b.aheadMain} ↓{b.behindMain}
                    </span>
                  )}
                </td>
                <td className="num muted" title={new Date(b.ts).toLocaleString()}>
                  {relTime(b.ts, now)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title={`worktree ${repo.worktrees.length}개`}>
        <ul className="worktrees">
          {repo.worktrees.map((w) => (
            <li key={w.path}>
              <span className="mono-sm trunc" title={w.path}>
                {w.current && '● '}
                {w.path}
              </span>
              <span className="muted small">{w.bare ? 'bare' : w.detached ? `분리됨 ${w.head?.slice(0, 7) ?? ''}` : w.branch}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

const REVIEW_LABEL: Record<string, string> = { APPROVED: '승인됨', CHANGES_REQUESTED: '수정 요청', REVIEW_REQUIRED: '리뷰 필요' };

function PrRow({ pr }: { pr: GithubPr }) {
  const st = checkState(pr.checks);
  return (
    <a className="pr-row" href={pr.url} target="_blank" rel="noreferrer">
      <span className="pr-num">#{pr.number}</span>
      <span className="pr-main">
        <span className="pr-title">
          {pr.draft && <span className="pill">초안</span>} {pr.title}
        </span>
        <span className="muted small mono-sm">
          {pr.branch} → {pr.base}
          {pr.author && ` · ${pr.author}`}
          {pr.state !== 'OPEN' && ` · ${pr.state === 'MERGED' ? '병합됨' : '닫힘'}`}
        </span>
      </span>
      <span className="pr-side">
        <CiBadge state={st} label={st === 'none' ? '체크 없음' : `${CI_LABEL[st]} ${pr.checks.passed}/${pr.checks.total}`} />
        {pr.review && <span className={`review r-${pr.review}`}>{REVIEW_LABEL[pr.review] ?? pr.review}</span>}
      </span>
    </a>
  );
}

function runState(r: GithubRun): CiState {
  if (r.status !== 'completed') return 'pending';
  return r.conclusion === 'success' || r.conclusion === 'skipped' || r.conclusion === 'neutral' ? 'passed' : 'failed';
}

function Github({ repo, now }: { repo: RepoState; now: number }) {
  const r = repo.remote;
  if (r.provider === 'local')
    return (
      <Section title="GitHub">
        <p className="note">이 저장소는 GitHub 원격이 없습니다{r.url ? ` (원격: ${r.url})` : ' (원격 없음)'}. 로컬 정보만 보여 줍니다.</p>
      </Section>
    );
  if (!r.available)
    return (
      <Section title="GitHub 연결 안 됨">
        <p className="note">{r.reason}</p>
        <p className="note">
          터미널에서 <code>gh auth login</code>으로 로그인하면 1분 안에 PR과 CI 정보가 나타납니다. 서버는 gh로 읽기만 합니다.
        </p>
      </Section>
    );
  return (
    <>
      <Section
        title={`열린 PR ${r.prs.length}개`}
        aside={
          <a href={r.url} target="_blank" rel="noreferrer" className="small">
            {r.repo} ↗
          </a>
        }
      >
        {r.prs.length ? (
          <ul className="prs">
            {r.prs.map((p) => (
              <li key={p.number}>
                <PrRow pr={p} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="note">열린 PR이 없습니다.</p>
        )}
      </Section>
      <Section title="최근 워크플로 실행" aside={<span className="muted small">갱신 {relTime(r.fetchedAt, now)}</span>}>
        {r.runs.length ? (
          <ul className="runs">
            {r.runs.map((run) => (
              <li key={run.id}>
                <a className="run-row" href={run.url} target="_blank" rel="noreferrer">
                  <CiBadge state={runState(run)} label={run.status === 'completed' ? run.conclusion || '완료' : run.status} />
                  <span className="run-main">
                    <span className="trunc">
                      {run.name} · {run.title}
                    </span>
                    <span className="muted small mono-sm">
                      {run.branch} · {run.event}
                    </span>
                  </span>
                  <span className="muted small" title={new Date(run.createdAt).toLocaleString()}>
                    {relTime(run.createdAt, now)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="note">워크플로 실행 기록이 없습니다.</p>
        )}
      </Section>
    </>
  );
}

/** 오피스의 git 게시판을 누르면 열리는 저장소 패널 (모니터링 + 안전 조작) */
export function RepoPanel({ officeId }: { officeId: string }) {
  const repo = useStore((s) => s.repos[officeId]);
  const allAgents = useStore((s) => s.agents);
  const focus = useStore((s) => s.repoFocus);
  const setRepoOpen = useStore((s) => s.setRepoOpen);
  const agents = useMemo(() => agentsInOffice(allAgents, officeId), [allAgents, officeId]);
  const [tab, setTab] = useState<RepoTab>(focus?.tab ?? 'overview');
  const now = useNow();
  const ctl = useActionCtl(officeId);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const openComposer = () => {
    setTab('changes');
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  useEffect(() => {
    if (focus) setTab(focus.tab);
  }, [focus]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useStore.getState().view === 'office' && !document.querySelector('.modal-back')) setRepoOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setRepoOpen]);

  const sum = repoSummary(repo);
  const r = repo?.remote;
  return (
    <ResizablePanel kind="repo" className="side repo-panel" label="저장소 패널">
      {harnessOpen && <HarnessDialog officeId={officeId} onClose={() => setHarnessOpen(false)} />}
      <header className="ph">
        <div className="ph-top">
          <div className="ph-title">
            <div className="ph-kicker">GIT 게시판</div>
            <h2 className="ph-name">{repo?.name ?? '저장소'}</h2>
          </div>
          <div className="ph-btns">
            {repo?.ok && (
              <button type="button" className="btn sm" onClick={() => setHarnessOpen(true)} title="이 저장소의 하네스 (.oma/) 설정·역할">
                하네스
              </button>
            )}
            <button className="close" onClick={() => setRepoOpen(false)} aria-label="패널 닫기 (Esc)" title="닫기 (Esc)">
              ×
            </button>
          </div>
        </div>
        {repo && sum && (
          <div className="repo-chips">
            <span className="chip mono-sm">⎇ {sum.branch}</span>
            {repo.upstream && (
              <span className="chip" title={`${repo.upstream} 대비 (마지막 fetch 기준)`}>
                ↑{sum.ahead} ↓{sum.behind}
              </span>
            )}
            <span className={`chip ${sum.changes ? 'chip-warn' : ''}`}>변경 {sum.changes}</span>
            <CiBadge state={sum.ci} />
            <span className="chip">{r?.provider === 'github' ? 'GitHub' : '로컬'}</span>
          </div>
        )}
        {repo && (
          <div className="ph-meta">
            <CopyText text={repo.path} label="저장소 경로" />
          </div>
        )}
      </header>

      {!repo ? (
        <p className="note">이 오피스는 git 저장소가 아니거나 아직 읽는 중입니다.</p>
      ) : !repo.ok ? (
        <p className="note err-text">저장소를 읽지 못했습니다: {repo.error}</p>
      ) : (
        <>
          <ActionBar repo={repo} ctl={ctl} onCommit={openComposer} />
          <div className="ptabs" role="tablist" aria-label="저장소 보기">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`ptab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
                {t.label}
                {t.id === 'changes' && sum && sum.changes > 0 && <span className="ptab-n">{sum.changes}</span>}
                {t.id === 'github' && sum?.ci === 'failed' && <span className="ptab-n err">!</span>}
              </button>
            ))}
          </div>
          <div className="ptab-body" role="tabpanel">
            {tab === 'overview' && <Overview repo={repo} now={now} ctl={ctl} />}
            {tab === 'changes' && <Changes key={focus?.path ?? ''} repo={repo} agents={agents} focusPath={focus?.path} ctl={ctl} composerRef={composerRef} />}
            {tab === 'commits' && <Commits key={focus?.sha ?? ''} repo={repo} agents={agents} now={now} focusSha={focus?.sha} />}
            {tab === 'branches' && <Branches repo={repo} now={now} />}
            {tab === 'github' && <Github repo={repo} now={now} />}
          </div>
          <ActionDialogs repo={repo} ctl={ctl} />
        </>
      )}
      <ActionToasts ctl={ctl} />
    </ResizablePanel>
  );
}
