import { createContext, useContext, useEffect, useState } from 'react';
import type { FailureAction, FailureInfo, Msg, TaskStatus, TeamRoleSummary } from '@oma/shared';
import { focusAgentPane } from '../api.ts';
import { QuestionCard } from './QuestionCard.tsx';
import { DeniedCard, isDenied } from './DeniedCard.tsx';
import { TeamApprovalCard } from './TeamApproval.tsx';
import { useStore } from '../store.ts';
import { msgText, t } from '../i18n/index.ts';
import { relTime } from '../time.ts';
import { ResultSummary } from '../views/ResultSummary.tsx';
import { GateDiffModal, MergeConfirm } from '../views/GateDiff.tsx';
import { acceptProposal, approveMergeCard, dismissProposal, fetchMergeCard, runFailureAction, type MergeCard, type MergeDoneData, type PermissionWait, type ProgressEvent, type NewRoleCard, type ProgressKind, type ProposalCard } from './masterFlow.ts';

/**
 * NS1a cards and progress lines in the Master chat (brief-34 §3-2–§3-4, dev2-38 API notes). Lines are server events
 * (not agent text); card values that come from agents (goal text, criteria, summaries) are shown as plain text.
 */

export type ChatDot = 'done' | 'now' | 'wait' | 'next' | 'fail';

/** what the chat input can be asked to do from a card */
export interface ChatActions {
  /** merge card "ask for changes": prefill the input with "Changes:" and send it as a rework for one of these Tasks */
  rework(taskIds: string[]): void;
}
export const ChatActionsContext = createContext<ChatActions>({ rework: () => undefined });

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const isMsg = (v: unknown): v is Msg => typeof v === 'object' && v !== null && typeof (v as { code?: unknown }).code === 'string';
const reasonOf = (v: unknown): string => (isMsg(v) ? msgText(v, '') : str(v));

const DOT: Partial<Record<ProgressKind, ChatDot>> = {
  'chat.proposal.invalid': 'fail',
  'role.rejected': 'next',
  'goal.stopped': 'next',
  'team.approval': 'wait',
  'task.working': 'now',
  'task.dispatched': 'now',
  'test.failed': 'fail',
  'review.failed': 'fail',
  'task.failed': 'fail',
  'goal.escalated': 'fail',
  'protected.waiting': 'wait',
  held: 'wait',
  'merge.waiting': 'wait',
  'pane.waitingPermission': 'wait',
  'question.asked': 'wait',
  'role.proposed': 'wait',
};
export const dotOf = (e: ProgressEvent): ChatDot => DOT[e.kind] ?? 'done';

/** one line of text for an event (brief-34 M2 table; no 이(가)-style particles) */
export function eventText(e: ProgressEvent): string {
  const d = e.data ?? {};
  // a goal text may carry the confirmed criteria on later lines (dev3-48) — the line shows its first line
  const first = (v: unknown) => str(v).split('\n')[0]!.trim();
  const title = first(d.title);
  const who = e.agent ?? e.role ?? '';
  switch (e.kind) {
    case 'chat.proposal.invalid':
      return t('ev.proposalInvalid', { reason: reasonOf(d.reason) });
    case 'role.proposed':
      return t('ev.roleProposed', { role: e.role ?? str(d.role) });
    case 'role.accepted':
      return t('ev.roleAccepted', { role: e.role ?? str(d.role) });
    case 'role.rejected':
      return t('ev.roleRejected', { role: e.role ?? str(d.role) });
    case 'agent.created':
      return t('ev.agentCreated', { agent: who });
    case 'pane.started':
      return t('ev.paneStarted', { agent: who });
    case 'pane.waitingPermission':
      // dev-88 C11: a numbered question (choice) was answered, not a permission
      return t(str(d.state) === 'waiting' ? 'ev.permWaiting' : d.kind === 'choice' ? 'ev.choiceDone' : 'ev.permDone', { agent: who });
    case 'goal.created':
      return t('ev.goalCreated', { goal: first(d.goal) || title });
    case 'plan.ready':
      return t('ev.planReady', { n: num(d.tasks) });
    case 'task.dispatched':
      return t('ev.taskDispatched', { title });
    case 'task.working':
      return who ? t('ev.taskWorking', { agent: who, title }) : t('ev.taskWorkingNoAgent', { title });
    case 'test.passed':
      return t('ev.testPassed', { title });
    case 'test.failed':
      return t('ev.testFailed', { title, n: num(d.tried) });
    case 'review.passed':
      return t('ev.reviewPassed', { title });
    case 'review.failed':
      return t('ev.reviewFailed', { title, n: num(d.blocking) });
    case 'protected.waiting':
      return t('ev.protected', { title });
    case 'replan.done':
      return t('ev.replan');
    case 'goal.escalated':
      return t('ev.escalated');
    case 'task.failed':
      // qa-30 A2: a planner task that failed (data.plan) — the goal couldn't be planned
      return t(d.plan ? 'ev.planFailed' : 'ev.taskFailed', { title });
    case 'task.done':
      return t('ev.taskDone', { title });
    case 'held':
      return t('ev.held', { reason: reasonOf(d.reason) || title });
    case 'merge.waiting':
      return t('ev.mergeWaiting');
    case 'merge.done':
      return t('ev.mergeDone');
    case 'goal.done':
      // qa-29 N7: not "finished" until the merge into the project is approved
      return t(d.mergeWaiting ? 'ev.goalDoneWaiting' : 'ev.goalDone', { done: num(d.criteriaPassed), total: num(d.criteria) });
    case 'goal.stopped':
      return t('ev.goalStopped', { done: num(d.done), total: num(d.total) });
    case 'team.approval':
      return t(str(d.state) === 'waiting' ? 'ev.teamWaiting' : 'ev.teamApproved');
    case 'question.asked':
      return t('ev.question', { text: str(d.text) });
    case 'question.answered':
      return t('ev.answered', { text: str(d.answer) || str(d.text) });
    case 'chat.proposal':
      return t('ev.proposal');
  }
}

/** the S5 failure data on a task.failed line (dev2-42), when the server sent it */
export function failureOf(e: ProgressEvent): FailureInfo | undefined {
  const f = e.kind === 'task.failed' ? (e.data?.failure as FailureInfo | undefined) : undefined;
  return f && typeof f === 'object' && isMsg(f.reason) && Array.isArray(f.actions) ? f : undefined;
}

/** which events become a card instead of a line */
export function cardKind(e: ProgressEvent): 'proposal' | 'merge' | 'merge-done' | 'permission' | 'failure' | 'team' | undefined {
  if (e.kind === 'chat.proposal') return 'proposal';
  if (e.kind === 'team.approval' && str(e.data?.state) === 'waiting') return 'team';
  if (failureOf(e)) return 'failure';
  if (e.kind === 'merge.waiting') return 'merge';
  if (e.kind === 'merge.done') return 'merge-done';
  if (e.kind === 'pane.waitingPermission' && str(e.data?.state) === 'waiting') return 'permission';
  return undefined;
}

/** a progress line's link → the screen it opens */
export function openLink(officeId: string, e: ProgressEvent): (() => void) | undefined {
  const l = e.link;
  if (!l) return undefined;
  const s = () => useStore.getState();
  if (l.kind === 'task') return () => s().openTask(officeId, l.id);
  if (l.kind === 'goal' || l.kind === 'plan') return () => s().openTask(officeId, undefined, 'goal');
  if (l.kind === 'gate') return () => s().openTask(officeId, undefined, 'gates');
  return undefined;
}

function useBusy(): [boolean, string | undefined, (fn: () => Promise<unknown>) => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return [busy, error, run];
}

const setLine = (officeId: string, e: unknown) => {
  if (e && typeof e === 'object' && typeof (e as ProgressEvent).id === 'string') {
    const s = useStore.getState();
    s.setProgress(officeId, [...(s.progress[officeId] ?? []).filter((x) => x.id !== (e as ProgressEvent).id), e as ProgressEvent]);
  }
};

/** a role's write paths in plain words: `docs/guide/**` → "the docs/guide folder", `**` → "the whole project" */
export function pathWords(paths: readonly string[]): string {
  const words = paths
    .filter((p) => p && !p.startsWith('!'))
    .slice(0, 6)
    .map((p) => {
      if (p === '**' || p === '**/*') return t('mc.pathAll');
      const dir = /^(.+?)\/\*\*(\/\*)?$/.exec(p)?.[1];
      return dir && !dir.includes('*') ? t('mc.pathFolder', { dir }) : p;
    });
  return words.join(', ');
}

const RUNNER: Record<NewRoleCard['kind'], string> = { claude: 'Claude Code', codex: 'Codex' };

/** brief-34 M1: one new agent the goal needs — who, what it may change, what it's based on, what runs it */
function NewRoleBlock({ r }: { r: NewRoleCard }) {
  return (
    <li className="mc-role">
      <p className="mc-role-name">
        <b>{r.name}</b> <span className="mc-tag">{t('mc.roleNewTag')}</span>
      </p>
      {r.description && <p className="mc-card-note">{r.description}</p>}
      <ul className="mc-card-list plain">
        <li>{r.write && r.paths.some((p) => !p.startsWith('!')) ? t('mc.roleWrites', { paths: pathWords(r.paths) }) : t('mc.roleReadOnly')}</li>
        <li>{t('mc.roleBase', { base: r.base })}</li>
        <li>{t('mc.roleRun', { runner: RUNNER[r.kind] ?? r.kind })}</li>
        {r.write && <li>{t('mc.roleMerge')}</li>}
      </ul>
    </li>
  );
}

/** "이걸 목표로 만들까요?" (D117) with the new agents it would add (NS1b, brief-34 M1). Decided → one folded line */
function ProposalView({ officeId, e, now }: { officeId: string; e: ProgressEvent; now: number }) {
  const card = e.data as unknown as ProposalCard;
  const [busy, error, run] = useBusy();
  if (!card || typeof card.goal !== 'string') return null;
  // partial: some new roles were made before an error — accepting again carries on (sec-31 S31-3)
  const roles = (card.newRoles ?? []).filter((r) => !card.createdRoles?.includes(r.name));
  if (card.state !== 'open' && card.state !== 'partial')
    return (
      <li className="mc-card folded">
        <span className="mc-card-ok" aria-hidden>
          ✓
        </span>
        <span className="ez-ell">{card.state === 'accepted' ? t('mc.propAccepted', { goal: card.goal }) : t('mc.propDismissed')}</span>
        <span className="mc-time">{relTime(e.at, now)}</span>
      </li>
    );
  return (
    <li className="mc-card" aria-label={t('mc.propTitle')}>
      <p className="mc-card-title">{t('mc.propTitle')}</p>
      <p className="mc-card-goal">{card.goal}</p>
      {card.criteria.length > 0 && (
        <ul className="mc-card-list">
          {card.criteria.slice(0, 8).map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
      {card.deferredRoles && card.deferredRoles.length > 0 && <p className="mc-card-note">{t('mc.propRolesLater', { roles: card.deferredRoles.join(', ') })}</p>}
      {roles.length > 0 && (
        <div className="mc-roles">
          <p className="mc-card-sub">{t('mc.propNewRoles', { n: roles.length })}</p>
          <ul className="mc-role-list">
            {roles.map((r) => (
              <NewRoleBlock key={r.name} r={r} />
            ))}
          </ul>
        </div>
      )}
      {error && (
        <p className="mc-err err-text" role="alert">
          {error}
        </p>
      )}
      <div className="mc-btns">
        <button type="button" className="btn sm quiet" disabled={busy} onClick={() => void run(async () => setLine(officeId, await dismissProposal(officeId, card.proposalId)))}>
          {t('mc.propDismiss')}
        </button>
        {roles.length > 0 && card.state === 'open' && (
          <button type="button" className="btn sm" disabled={busy} onClick={() => void run(async () => setLine(officeId, await acceptProposal(officeId, card.proposalId, { newRoles: [] })))}>
            {t('mc.propTeamOnly')}
          </button>
        )}
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void run(async () => setLine(officeId, await acceptProposal(officeId, card.proposalId)))}>
          {roles.length ? t('mc.propAcceptAdd', { n: roles.length }) : t('mc.propAccept')}
        </button>
      </div>
    </li>
  );
}

/** "바뀐 내용을 프로젝트에 합칠까요?" (brief-34 M3) — main merges always ask (D108) */
function MergeView({ officeId, e }: { officeId: string; e: ProgressEvent }) {
  return <MergeAskCard officeId={officeId} gateId={str(e.data?.gateId) || e.link?.id || ''} at={e.at} />;
}

/**
 * dev-88 B3: the merge card for one waiting main merge, wherever the user is (the chat line's card, the 대화 tab for a
 * goal the chat never followed, the 목표 tab). [합치기] asks once with the same question as the Tasks page;
 * [바뀐 내용 보기] opens the changed lines (B5)
 */
export function MergeAskCard({ officeId, gateId, at = 0 }: { officeId: string; gateId: string; at?: number }) {
  const [card, setCard] = useState<MergeCard>();
  const [confirm, setConfirm] = useState(false);
  const [diff, setDiff] = useState(false);
  const [busy, error, run] = useBusy();
  const { rework } = useContext(ChatActionsContext);
  // qa-30 A1: the card follows the gate — the line updates (e.at) and the gate itself (tasks · commits) from ws `gates`
  const gateKey = useStore((s) => {
    const g = s.gates[officeId]?.find((x) => x.id === gateId);
    return g ? JSON.stringify([g.status, g.taskIds, g.detail?.commits.map((c) => c.short), g.detail?.files.length]) : '';
  });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    if (gateId) fetchMergeCard(officeId, gateId).then((c) => alive && setCard(c), () => undefined);
    return () => {
      alive = false;
    };
  }, [officeId, gateId, at, gateKey, again]);
  if (!card) return <li className="mc-card">{t('ev.mergeWaiting')}</li>;
  const tests = card.tests.filter((x) => x.ok).length;
  const reviewed = card.reviews.length > 0 && card.reviews.every((r) => r.blocking === 0);
  return (
    <li className="mc-card" aria-label={t('mc.mergeTitle')} data-tip={card.status === 'pending' ? 'merge' : undefined}>
      <p className="mc-card-title">{t('mc.mergeTitle')}</p>
      <p className="mc-card-note">{card.reviewedBy.length ? t('mc.mergeByReviewed', { by: card.by.join(', '), rev: card.reviewedBy.join(', ') }) : t('mc.mergeBy', { by: card.by.join(', ') })}</p>
      <ul className="mc-card-list plain">
        <li>{t('mc.mergeFiles', { n: card.files.total, a: card.files.added, m: card.files.changed, d: card.files.deleted })}</li>
        <li>{[card.tests.length ? t('mc.mergeTests', { n: tests, total: card.tests.length }) : '', reviewed ? t('mc.mergeReviewed') : ''].filter(Boolean).join(' · ') || t('mc.mergeNoChecks')}</li>
        {/* dev-88 B6: no undo button exists, so the card says how undo works (the confirm says the same) */}
        <li className="mc-card-note">{t('mc.mergeRevert')}</li>
      </ul>
      <details className="mc-card-dev">
        <summary>{t('mc.mergeDev')}</summary>
        <p className="mono-sm">
          {card.from} → {card.to}
        </p>
        <ul className="mc-card-list plain mono-sm">
          {card.commits.slice(0, 10).map((c) => (
            <li key={c.short}>
              {c.short} {c.subject}
            </li>
          ))}
        </ul>
      </details>
      {error && (
        <p className="mc-err err-text" role="alert">
          {error}
        </p>
      )}
      {card.status === 'pending' ? (
        <div className="mc-btns">
          <button type="button" className="btn sm quiet" onClick={() => rework(card.taskIds)}>
            {t('mc.mergeRework')}
          </button>
          <button type="button" className="btn sm" onClick={() => setDiff(true)}>
            {t('mc.mergeView')}
          </button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => setConfirm(true)}>
            {t('mc.mergeGo')}
          </button>
          {/* bound to what this card shows: changed since → refused, the card reloads (qa-30 A1) */}
          {confirm && (
            <MergeConfirm
              to={card.to}
              onClose={() => setConfirm(false)}
              onConfirm={() =>
                void run(() =>
                  approveMergeCard(officeId, card.gateId, card.rev).catch((err: unknown) => {
                    setAgain((n) => n + 1);
                    throw err;
                  }),
                )
              }
            />
          )}
          {diff && <GateDiffModal officeId={officeId} gateId={card.gateId} onClose={() => setDiff(false)} />}
        </div>
      ) : (
        <p className="mc-card-note">{card.status === 'approved' ? t('ev.mergeDone') : t('mc.mergeRejected')}</p>
      )}
    </li>
  );
}

/** after the main merge: the summaries (agent output) and the files */
function MergeDoneView({ e, now }: { e: ProgressEvent; now: number }) {
  const d = e.data as unknown as MergeDoneData | undefined;
  const sym = { A: '+', M: '~', D: '−' } as const;
  return (
    <li className="mc-card done">
      <p className="mc-card-title">
        {t('ev.mergeDone')} <span className="mc-time">{relTime(e.at, now)}</span>
      </p>
      {d?.summaries?.map((s) => (
        <div key={s.taskId} className="mc-card-sum">
          <div className="mc-meta">
            <span className="mc-who ez-ell" title={s.title}>
              {s.title.split('\n')[0]}
            </span>
            <span className="mc-tag">{t('mc.agentOutput')}</span>
          </div>
          {/* the two-layer summary as labelled rows (plain text; free-form text stays as written) */}
          <ResultSummary text={s.text} />
        </div>
      ))}
      {d?.files && d.files.length > 0 && (
        <ul className="mc-files mono-sm">
          {d.files.slice(0, 40).map((f) => (
            <li key={f.path} className={`f-${f.status}`}>
              <span aria-hidden>{sym[f.status]}</span> {f.path}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** "이 명령을 실행해도 될까요?" — one-time allow only (M9); "always" lives in team settings. dev2-48: also numbered choices */
function PermissionView({ officeId, e }: { officeId: string; e: ProgressEvent }) {
  const w = e.data as unknown as PermissionWait;
  if (!w || typeof w.command !== 'string') return null;
  const agent = w.agent ?? e.agent ?? '';
  return (
    <li className="mc-card perm" aria-label={w.kind === 'choice' ? t('qc.choiceTitle') : t('mc.permTitle')}>
      <QuestionCard officeId={officeId} wait={{ ...w, agent }} />
    </li>
  );
}

/** "tried once and re-planned once" — what Master already did before asking */
export function triedText(f: FailureInfo): string {
  const n = Math.max(1, f.tried.attempts);
  return f.tried.replans ? t('mc.failTriedReplan', { n, r: f.tried.replans }) : t('mc.failTried', { n });
}

/** the failure card folds once its task moved on (skipped → "Stopped", queued / running again → "Back in the queue") */
export const failSettled = (status: TaskStatus | undefined): 'mc.failStopped' | 'mc.failRetrying' | undefined =>
  !status || status === 'failed' ? undefined : status === 'skipped' ? 'mc.failStopped' : 'mc.failRetrying';

/**
 * S5 failure card (plan-16 §5.2 D113, brief-34 §3-5; qa-29 B1): plain reason, the "nothing merged" guarantee when true,
 * what Master already tried, then the server's actions in order — the first is Master's pick with its why. Budget /
 * terminal actions open a screen; the rest call their API. The original reason (developer text) sits under Details.
 */
function FailureView({ officeId, e, now }: { officeId: string; e: ProgressEvent; now: number }) {
  const f = failureOf(e)!;
  const [busy, error, run] = useBusy();
  const title = str(e.data?.title).split('\n')[0]!.trim();
  const head = t(e.data?.plan ? 'ev.planFailed' : 'ev.taskFailed', { title });
  // the server writes no new line for a skipped task, so the card settles on the task's own status (store / ws)
  const task = useStore((s) => (e.taskId ? s.tasks.find((x) => x.id === e.taskId && x.office === officeId) : undefined));
  const status = task?.status;
  const settled = failSettled(status);
  // dev2-52: the user said no to its command → not a worker failure: "try another way" / "drop the task"
  if (task && isDenied(task))
    return (
      <li className="mc-card denied" aria-label={t('dn.title')}>
        <DeniedCard officeId={officeId} taskId={task.id} command={task.deniedCommand ?? ''} />
      </li>
    );
  if (settled)
    return (
      <li className="mc-card folded">
        <span className="mc-card-ok" aria-hidden>
          ✓
        </span>
        <span className="ez-ell">{t(settled, { title })}</span>
        <span className="mc-time">{relTime(e.at, now)}</span>
      </li>
    );
  const press = (a: FailureAction) => {
    if (a.open?.kind === 'budget') return useStore.getState().openTask(officeId, undefined, 'goal');
    if (a.open?.kind === 'terminal') return void run(() => focusAgentPane(officeId, a.open?.id ?? e.agent ?? ''));
    void run(() => runFailureAction(officeId, a));
  };
  const [pick, ...rest] = f.actions;
  const detail = f.detail === undefined ? '' : reasonOf(f.detail);
  return (
    <li className="mc-card fail" aria-label={head}>
      <p className="mc-card-title">
        <span className="ez-ell" title={title}>
          {head}
        </span>
        <span className="mc-time">{relTime(e.at, now)}</span>
      </p>
      <p className="mc-card-goal">{msgText(f.reason, '')}</p>
      {f.guarantee && <p className="mc-card-note warn mc-guarantee">{msgText(f.guarantee, '')}</p>}
      <p className="mc-card-note">{triedText(f)}</p>
      {error && (
        <p className="mc-err err-text" role="alert">
          {error}
        </p>
      )}
      {pick && (
        <div className="mc-btns">
          <button type="button" className={`btn sm primary${pick.open?.kind === 'terminal' ? ' term-act' : ''}`} disabled={busy} onClick={() => press(pick)}>
            {msgText(pick.label, '')}
          </button>
          {rest.map((a) => (
            <button key={a.id} type="button" className={`btn sm${a.id === 'stop' ? ' quiet' : ''}${a.open?.kind === 'terminal' ? ' term-act' : ''}`} disabled={busy} onClick={() => press(a)}>
              {msgText(a.label, '')}
            </button>
          ))}
        </div>
      )}
      {pick?.why && <p className="mc-card-small">{t('mc.failPick', { why: msgText(pick.why, '') })}</p>}
      {detail && (
        <details className="mc-card-dev">
          <summary>{t('mc.mergeDev')}</summary>
          <p className="mono-sm mc-fail-detail">{detail}</p>
        </details>
      )}
    </li>
  );
}

export function EventCard({ kind, officeId, e, now }: { kind: NonNullable<ReturnType<typeof cardKind>>; officeId: string; e: ProgressEvent; now: number }) {
  if (kind === 'proposal') return <ProposalView officeId={officeId} e={e} now={now} />;
  if (kind === 'merge') return <MergeView officeId={officeId} e={e} />;
  if (kind === 'merge-done') return <MergeDoneView e={e} now={now} />;
  if (kind === 'failure') return <FailureView officeId={officeId} e={e} now={now} />;
  if (kind === 'team') return <TeamApprovalCard officeId={officeId} prefix={str(e.data?.prefix) || undefined} roles={(e.data?.roles as TeamRoleSummary[] | undefined) ?? []} />;
  return <PermissionView officeId={officeId} e={e} />;
}
