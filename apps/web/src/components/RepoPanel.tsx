import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { checkState, type AgentState, type GithubPr, type GithubRun, type RepoCommitDetail, type RepoDiff, type RepoFileChange, type RepoState } from '@oma/shared';
import { REMOTE } from '../remote/mode.ts';
import { useStore, type RepoTab } from '../store.ts';
import { useNow, useServerInfo } from '../hooks.ts';
import { relTime } from '../time.ts';
import { agentsInOffice } from '../offices.ts';
import { fetchCommit, fetchDiff } from '../api.ts';
import { CI_LABEL, commitAuthors, GH_INSTALL_URL, ghMissing, ghReasonText, commitGraph, foldDiff, GROUP_LABEL, groupChanges, parseDiff, repoSummary, touchedBy, type CiState, type DiffLine, type GraphRow } from '../repo.ts';
import { GHOST_CLASS } from '../presence.ts';
import { ResizablePanel } from './ResizablePanel.tsx';
import { StarIcon } from './StarIcon.tsx';
import { CopyText, KV, Section } from './panel/parts.tsx';
import { HarnessDialog } from './HarnessDialog.tsx';
import { ActionDialogs, ActionLog, ActionToasts, AutoFetchToggle, CommitComposer, StageAll, StageBox, useActionCtl, type ActionCtl } from './RepoActions.tsx';
import { availability, hasRemote, recommendedAction, type RecommendedAction } from '../repoActions.ts';
import { More, Seg } from './ui.tsx';
import { MenuButton, type MenuItem } from './Menu.tsx';
import { labels, locale, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { breakable } from './breakable.tsx';

/** 탭 3개 (brief-10 §3-14): 요약 · 바뀐 파일 · 기록. 브랜치·GitHub 목록은 "자세히" 안으로 */
type Tab = 'overview' | 'changes' | 'commits';
const tabOf = (t: RepoTab): Tab => (t === 'changes' || t === 'commits' ? t : 'overview');

const STATUS_NAME: Record<string, string> = labels({ M: 'rp.stM', A: 'rp.stA', D: 'rp.stD', R: 'rp.stR', C: 'rp.stC', T: 'rp.stT', U: 'rp.stU', '?': 'rp.stNew' });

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
    <span className="avatars" aria-label={t('rp.touchedBy', { names: shown.map((a) => a.name).join(', ') })}>
      {shown.slice(0, max).map((a) => (
        <StarIcon key={a.id} agent={a} size={16} />
      ))}
      {shown.length > max && <span className="muted small">+{shown.length - max}</span>}
    </span>
  );
}

function PlusMinus({ added, deleted, binary }: { added?: number | undefined; deleted?: number | undefined; binary?: boolean | undefined }) {
  if (binary) return <span className="pm muted">{t('rp.binary')}</span>;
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
  if (binary) return <p className="note">{t('rp.binaryNote')}</p>;
  if (!text.trim()) return <p className="note">{t('rp.noDiff')}</p>;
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
                    ⋯ {t('rp.expand', { n: b.lines.length })}
                  </button>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {truncated && <p className="note">{t('rp.truncated')}</p>}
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
  if (state.error) return <p className="note err-text">{t('rp.diffFailed', { error: state.error })}</p>;
  if (!state.diff) return <p className="note">{t('common.loading')}</p>;
  return <DiffView text={state.diff.diff} truncated={state.diff.truncated} binary={state.diff.binary} />;
}

/** 요약 탭: 바뀐 파일 위 3줄 + PR · CI 한 줄 */
function Overview({ repo, agents, onChanges }: { repo: RepoState; agents: Record<string, AgentState>; onChanges: () => void }) {
  const sum = repoSummary(repo);
  const r = repo.remote;
  const pr = r.provider === 'github' && r.available ? r.currentPr : undefined;
  const who = useMemo(() => touchedBy(Object.values(agents)), [agents]);
  const top = useMemo(() => groupChanges(repo.changes).flatMap((g) => g.items).slice(0, 3), [repo.changes]);
  const ghUrl = r.provider === 'github' ? (pr?.url ?? r.url) : undefined;
  return (
    <>
      <div className="ez-card rp-top">
        {top.length === 0 ? (
          <p className="ez-dim">{t('rp2.clean')}</p>
        ) : (
          <>
            {top.map((c) => (
              <div key={`${c.group}:${c.path}`} className="ez-row rp-file">
                <span className="chip rp-kind">{STATUS_NAME[c.status] ?? c.status}</span>
                <span className="ez-grow ez-ell mono-sm" title={c.path}>
                  {c.path}
                </span>
                <span className="ez-dim small ez-ell">{(who.get(c.path) ?? []).map((id) => agents[id]?.name).filter(Boolean).join(', ')}</span>
              </div>
            ))}
            {(sum?.changes ?? 0) > top.length && (
              <button type="button" className="link-btn" onClick={onChanges}>
                {t('rp2.allChanges', { n: sum?.changes ?? 0 })}
              </button>
            )}
          </>
        )}
      </div>
      <div className="ez-card ez-row">
        <div className="ez-grow">
          <div className="ez-dim small">{t('rp2.prCheck')}</div>
          {r.provider !== 'github' ? (
            <div>{t('rp2.notGithub')}</div>
          ) : !r.available ? (
            <div>{ghReasonText(r.reason, r.reasonMsg)}</div>
          ) : pr ? (
            <PrRow pr={pr} />
          ) : (
            <div className="row-gap">
              {t('rp.noPr')}
              <CiBadge state={sum?.ci ?? 'none'} />
            </div>
          )}
        </div>
        {r.provider === 'github' && !r.available && ghMissing(r.reason, r.reasonMsg) ? (
          <a className="btn sm ghost" href={GH_INSTALL_URL} target="_blank" rel="noopener noreferrer">
            {t('rp2.ghInstall')} ↗
          </a>
        ) : ghUrl && !pr && (
          <a className="btn sm ghost" href={ghUrl} target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        )}
      </div>
    </>
  );
}

/** "자세히": 경로 · 스태시 · 워크트리 · 최근 행동 기록 (+ 브랜치 · GitHub 목록) */
function RepoMore({ repo, now, ctl }: { repo: RepoState; now: number; ctl: ActionCtl }) {
  const sum = repoSummary(repo);
  const count = (g: string) => repo.changes.filter((c) => c.group === g).length;
  // 실제 기록 파일 (OMA_GIT_ACTIONS_LOG로 바꿀 수 있다)
  const logPath = useServerInfo()?.actionsLogPath ?? '~/.oh-my-agents/git-actions.log';
  return (
    <More screen="repo" title={t('rp2.more')} end>
      <Section title={t('rp.now')}>
        <KV
          items={[
            [t('rp.repoPath'), <CopyText text={repo.path} label={t('rp.repoPath')} />],
            [t('ra.branch'), repo.detached ? <span>{t('act.detached')} {repo.head?.slice(0, 7)}</span> : <b className="mono-sm">{repo.branch ?? '—'}</b>],
            [
              'upstream',
              repo.upstream ? (
                <span>
                  <span className="mono-sm">{repo.upstream}</span> · {t('rp.aheadBehind', { ahead: repo.ahead ?? 0, behind: repo.behind ?? 0 })}
                </span>
              ) : (
                <span className="muted">{t('rp.noUpstream')}</span>
              ),
            ],
            [
              t('rp.lastFetch'),
              <span className="kv-stack">
                {repo.lastFetchTs ? <span title={new Date(repo.lastFetchTs).toLocaleString(locale())}>{relTime(repo.lastFetchTs, now)} ({t('rp.fetchBasis')})</span> : <span className="muted">{t('rp.noFetch')}</span>}
                <AutoFetchToggle ctl={ctl} />
              </span>,
            ],
            [
              t('rp.changes'),
              <span>
                {tRich('rp.changeCounts', { changes: sum?.changes ?? 0, staged: count('staged'), unstaged: count('unstaged'), untracked: count('untracked') })}
                {count('conflict') > 0 && <b className="err-text"> · {t('rp.conflictsN', { n: count('conflict') })}</b>}
              </span>,
            ],
            [t('rp.stash'), String(repo.stashCount)],
            [t('rp.defaultBranch'), <span className="mono-sm">{repo.defaultBranch ?? '—'}</span>],
          ]}
        />
      </Section>
      <Branches repo={repo} now={now} />
      <Github repo={repo} now={now} />
      <Section title={t('rp.recentActions')} aside={<span className="muted small mono-sm">{logPath}</span>}>
        <ActionLog ctl={ctl} now={now} />
      </Section>
    </More>
  );
}

/** 한 문장 요약: "main 브랜치 · 바뀐 파일 3개" + "마지막 커밋 12분 전 · 원격보다 커밋 2개 앞서 있어요" */
export function repoHeadline(repo: RepoState, now: number): { title: string; sub: string } {
  const sum = repoSummary(repo)!;
  const title = repo.detached
    ? t('rp2.headDetached', { sha: repo.head?.slice(0, 7) ?? '' }) + (sum.changes ? ` · ${t('rp2.changed', { n: sum.changes })}` : '')
    : `${t('rp2.headBranch', { branch: sum.branch })} · ${sum.changes ? t('rp2.changed', { n: sum.changes }) : t('rp2.noChanges')}`;
  const parts: string[] = [];
  const last = repo.commits[0];
  if (last) parts.push(t('rp2.lastCommit', { t: relTime(last.ts, now) }));
  if (!hasRemote(repo)) parts.push(t('rp2.noRemote'));
  else if (!repo.upstream) parts.push(t('rp2.notPushed'));
  else if (sum.ahead && sum.behind) parts.push(t('rp2.both', { ahead: sum.ahead, behind: sum.behind }));
  else if (sum.ahead) parts.push(t('rp2.ahead', { n: sum.ahead }));
  else if (sum.behind) parts.push(t('rp2.behind', { n: sum.behind }));
  else parts.push(t('rp2.synced'));
  return { title, sub: parts.join(' · ') };
}

const REC_LABEL: Record<RecommendedAction, string> = labels({ commit: 'rp2.recCommit', push: 'rp2.recPush', pull: 'rp2.recPull' });

/** 추천 행동 1개 (primary) + ··· 메뉴 (나머지). 실행은 모두 기존 미리보기 → 확인 창을 거친다 */
function RepoActionsRow({ repo, ctl, onCommit }: { repo: RepoState; ctl: ActionCtl; onCommit: () => void }) {
  const av = availability(repo, ctl.info, ctl.busy);
  const want = recommendedAction(repo);
  // 받아 합치기(pull)는 앱에 없다 — git 에이전트가 있으면 부탁하기가 추천, 없으면 추천 없이 안내만
  const rec = want === 'pull' && !av.delegate.ok ? null : want;
  const run = (a: RecommendedAction | 'fetch' | 'switch' | 'pr' | 'delegate') => {
    if (a === 'commit') onCommit();
    else if (a === 'push' || a === 'fetch') void ctl.start({ kind: a });
    else if (a === 'pull') ctl.setDialog({ type: 'delegate', preset: 'pull' });
    else ctl.setDialog({ type: a });
  };
  const item = (id: 'fetch' | 'switch' | 'commit' | 'push' | 'pr' | 'delegate', label: string, tip: string): MenuItem => {
    // 커밋은 바뀐 파일 탭(작성기)을 연다 — 스테이징은 거기서
    const a = id === 'commit' ? (ctl.busy || ctl.info?.busy ? av.commit : { ok: true }) : av[id];
    return { id, label, onSelect: () => run(id), disabled: !a.ok, title: a.ok ? tip : a.reason };
  };
  const recAv = rec === 'commit' ? { ok: !(ctl.busy || ctl.info?.busy) } : rec === 'pull' ? av.delegate : rec ? av[rec] : undefined;
  return (
    <>
    <div className="rp-actions">
      {rec && (
        <button type="button" className="btn primary ez-grow" disabled={!recAv?.ok} title={recAv?.ok ? undefined : recAv?.reason} onClick={() => run(rec)}>
          {REC_LABEL[rec]}
        </button>
      )}
      <MenuButton
        ariaLabel={t('rp2.menu')}
        label={rec ? '···' : <>{t('rp2.actions')} ···</>}
        className={rec ? 'btn rp-more-btn' : 'btn ez-grow'}
        items={[
          item('fetch', t('act.fetch'), t('ra.fetchTip')),
          item('switch', t('rp2.switch'), t('ra.switchTip')),
          item('commit', t('act.commit'), t('ra.commitTip')),
          item('push', t('rp2.push'), t('ra.pushTip')),
          item('pr', t('act.pr'), t('ra.prTip')),
          item('delegate', t('rp2.askAi'), t('ra.delegateTip', { name: ctl.info?.gitAgent?.name ?? t('ra.gitAgent') })),
        ]}
      />
    </div>
    {want === 'pull' && <p className="ez-sub rp-pull-hint">{t(av.delegate.ok ? 'rp2.pullHintAgent' : 'rp2.pullHint')}</p>}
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
  if (!groups.length) return <p className="note">{t('rp.clean')}</p>;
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
                    <span className="chg-path mono-sm">{breakable(c.path)}</span>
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
  if (state.error) return <p className="note err-text">{t('rp.commitFailed', { error: state.error })}</p>;
  const d = state.d;
  if (!d) return <p className="note">{t('common.loading')}</p>;
  return (
    <div className="commit-detail">
      <div className="row-gap">
        <CopyText text={d.sha} label={t('rp.commitHash')} />
        {d.url && (
          <a href={d.url} target="_blank" rel="noreferrer">
            {t('rp.viewOnGithub')} ↗
          </a>
        )}
      </div>
      <div className="muted small">
        {d.author} &lt;{d.email}&gt; · {new Date(d.ts).toLocaleString(locale())}
        {d.parents.length > 1 && ` · ${t('rp.merge', { n: d.parents.length })}`}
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
  if (!repo.commits.length) return <p className="note">{t('rp.noCommits')}</p>;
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
      <Section title={t('rp.branchesN', { n: repo.branches.length })} aside={repo.defaultBranch && <span className="muted small">{t('rp.base', { branch: repo.defaultBranch })}</span>}>
        <table className="branches">
          <thead>
            <tr>
              <th scope="col">{t('team.name')}</th>
              <th scope="col" className="num">
                {t('rp.vsBase')}
              </th>
              <th scope="col" className="num">
                {t('rp.lastCommit')}
              </th>
            </tr>
          </thead>
          <tbody>
            {repo.branches.map((b) => (
              <tr key={b.name} className={b.current ? 'is-current' : ''}>
                <td>
                  <span className="mono-sm">
                    {b.current && <span aria-label={t('lobby.branch')}>● </span>}
                    {b.name}
                  </span>
                  {b.upstream && <div className="muted small">↔ {b.upstream}</div>}
                </td>
                <td className="num">
                  {b.aheadMain === undefined ? (
                    <span className="muted">{b.name === repo.defaultBranch ? t('rp.baseShort') : '—'}</span>
                  ) : (
                    <span title={t('rp.aheadBehindTip')}>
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
      <Section title={t('rp.worktrees', { n: repo.worktrees.length })}>
        <ul className="worktrees">
          {repo.worktrees.map((w) => (
            <li key={w.path}>
              <span className="mono-sm trunc" title={w.path}>
                {w.current && '● '}
                {w.path}
              </span>
              <span className="muted small">{w.bare ? 'bare' : w.detached ? t('rp.detachedAt', { sha: w.head?.slice(0, 7) ?? '' }) : w.branch}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

const REVIEW_LABEL: Record<string, string> = labels({ APPROVED: 'rp.approved', CHANGES_REQUESTED: 'rp.changesRequested', REVIEW_REQUIRED: 'rp.reviewRequired' });

function PrRow({ pr }: { pr: GithubPr }) {
  const st = checkState(pr.checks);
  return (
    <a className="pr-row" href={pr.url} target="_blank" rel="noreferrer">
      <span className="pr-num">#{pr.number}</span>
      <span className="pr-main">
        <span className="pr-title">
          {pr.draft && <span className="pill">{t('rp.draftPr')}</span>} {pr.title}
        </span>
        <span className="muted small mono-sm">
          {pr.branch} → {pr.base}
          {pr.author && ` · ${pr.author}`}
          {pr.state !== 'OPEN' && ` · ${pr.state === 'MERGED' ? t('rp.merged') : t('rp.closed')}`}
        </span>
      </span>
      <span className="pr-side">
        <CiBadge state={st} label={st === 'none' ? t('rp.noChecks') : `${CI_LABEL[st]} ${pr.checks.passed}/${pr.checks.total}`} />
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
        <p className="note">{r.url ? t('rp.noGithubRemote', { url: r.url }) : t('rp.noRemoteAtAll')}</p>
      </Section>
    );
  if (!r.available)
    return (
      <Section title={t('rp.ghNotConnected')}>
        <p className="note">{ghReasonText(r.reason, r.reasonMsg)}</p>
        {ghMissing(r.reason, r.reasonMsg) ? (
          <p className="note">
            {t('rp2.ghInstallNote')}{' '}
            <a href={GH_INSTALL_URL} target="_blank" rel="noopener noreferrer">
              {t('rp2.ghInstall')} ↗
            </a>
          </p>
        ) : (
          <p className="note">{tRich('rp.ghLogin')}</p>
        )}
      </Section>
    );
  return (
    <>
      <Section
        title={t('rp.openPrs', { n: r.prs.length })}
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
          <p className="note">{t('rp.noOpenPrs')}</p>
        )}
      </Section>
      <Section title={t('rp.runs')} aside={<span className="muted small">{t('rp.updated', { t: relTime(r.fetchedAt, now) })}</span>}>
        {r.runs.length ? (
          <ul className="runs">
            {r.runs.map((run) => (
              <li key={run.id}>
                <a className="run-row" href={run.url} target="_blank" rel="noreferrer">
                  <CiBadge state={runState(run)} label={run.status === 'completed' ? run.conclusion || t('pane.done') : run.status} />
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
          <p className="note">{t('rp.noRuns')}</p>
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
  const [tab, setTab] = useState<Tab>(tabOf(focus?.tab ?? 'overview'));
  const now = useNow();
  const ctl = useActionCtl(officeId);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const openComposer = () => {
    setTab('changes');
    requestAnimationFrame(() => composerRef.current?.focus());
  };

  useEffect(() => {
    if (focus) setTab(tabOf(focus.tab));
    if (focus?.harness) setHarnessOpen(true);
  }, [focus]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && useStore.getState().view === 'office' && !document.querySelector(`.modal-back:not(.${GHOST_CLASS})`)) setRepoOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setRepoOpen]);

  const sum = repoSummary(repo);
  const head = repo?.ok ? repoHeadline(repo, now) : undefined;
  return (
    <ResizablePanel kind="repo" className="side repo-panel" label={t('rp.label')}>
      {harnessOpen && <HarnessDialog officeId={officeId} onClose={() => setHarnessOpen(false)} />}
      <header className="ph">
        <div className="ph-top">
          <div className="ph-title">
            <div className="ez-kicker">{t('rp.kicker')}</div>
            <h2 className="ph-name">{repo?.name ?? t('table.repo')}</h2>
          </div>
          <div className="ph-btns">
            {repo?.ok && !REMOTE && (
              <button type="button" className="btn sm" onClick={() => setHarnessOpen(true)} title={t('rp.harnessTip')}>
                {t('rp.harness')}
              </button>
            )}
            <button className="close" onClick={() => setRepoOpen(false)} aria-label={t('rp.closePanel')} title={t('rp.closeEsc')}>
              ×
            </button>
          </div>
        </div>
      </header>

      {!repo ? (
        <p className="note">{t('rp.notRepo')}</p>
      ) : !repo.ok ? (
        <p className="note err-text">{t('rp.readFailed', { error: repo.error ?? '' })}</p>
      ) : (
        <>
          {head && (
            <div className="ez-card rp-sum">
              <div className="rp-sum-title">{head.title}</div>
              <div className="ez-sub">{head.sub}</div>
            </div>
          )}
          {REMOTE ? (
            // phone, view only (slice 1): the summary only — no git actions, and diffs/commit details aren't served remotely (sec-15 M6)
            <div className="ptab-body rp-body">
              <Overview repo={repo} agents={agents} onChanges={() => undefined} />
            </div>
          ) : (
          <>
          <RepoActionsRow repo={repo} ctl={ctl} onCommit={openComposer} />
          <Seg<Tab>
            label={t('rp.views')}
            value={tab}
            onChange={setTab}
            className="rp-tabs"
            items={[
              { value: 'overview', label: t('rp2.tabSummary') },
              { value: 'changes', label: t('rp2.tabChanges'), ...(sum && sum.changes > 0 ? { count: sum.changes } : {}) },
              { value: 'commits', label: t('rp2.tabHistory') },
            ]}
          />
          <div className="ptab-body rp-body">
            {tab === 'overview' && <Overview repo={repo} agents={agents} onChanges={() => setTab('changes')} />}
            {tab === 'changes' && <Changes key={focus?.path ?? ''} repo={repo} agents={agents} focusPath={focus?.path} ctl={ctl} composerRef={composerRef} />}
            {tab === 'commits' && <Commits key={focus?.sha ?? ''} repo={repo} agents={agents} now={now} focusSha={focus?.sha} />}
            <RepoMore repo={repo} now={now} ctl={ctl} />
          </div>
          <ActionDialogs repo={repo} ctl={ctl} />
          </>
          )}
        </>
      )}
      <ActionToasts ctl={ctl} />
    </ResizablePanel>
  );
}
