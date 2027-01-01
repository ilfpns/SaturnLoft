import { useEffect, useMemo, useState } from 'react';
import { noTestCommand, ranTests, type Gate, type GateDetail, type GateKind, type IntegrationPreview, type RepoState } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { approveGate, createGate, discardIntegration, fetchGates, fetchIntegration, rejectGate } from '../api.ts';
import { ActionDialogs, ActionToasts, Modal, useActionCtl } from '../components/RepoActions.tsx';
import { More, Notice, StatusDot, StatusPill } from '../components/ui.tsx';
import { labels, msgText, t } from '../i18n/index.ts';
import { GateDiffModal, MergeConfirm } from './GateDiff.tsx';

export const GATE_KIND_LABEL: Record<GateKind, string> = labels({ 'merge-main': 'gate.mergeMain', push: 'gate.push', pr: 'act.pr' });
/** 승인 질문 (brief-10 §3-15) — 보드·대시보드·승인 화면이 같은 한 벌을 쓴다 */
export const GATE_QUESTION: Record<GateKind, string> = labels({ 'merge-main': 'tb.qMerge', push: 'tb.qPush', pr: 'tb.qPr' });
const STATUS_TEXT: Record<Gate['status'], string> = labels({ pending: 'tb.approval', approved: 'rp.approved', rejected: 'gate.rejected' });

/** 대기 중 먼저, 그 안에서는 최신 먼저 */
export function sortGates(gates: readonly Gate[]): Gate[] {
  return [...gates].sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt - a.createdAt);
}

/** push·PR 게이트 승인 = 저장소 안전 조작(미리보기 → 확인 창 → 실행)이 성공한 뒤 기록 */
type Running = { gateId: string; kind: 'push' | 'pr'; since: number };

/** push·PR 게이트 요약 (쉬운 말) — 서버 문구 대신. where = "GitHub(origin)" / "원격(origin)" */
export function gateWhere(repo: RepoState | undefined): string {
  const remote = repo?.upstream?.split('/')[0] || 'origin';
  return repo?.remote.provider === 'github' ? `GitHub(${remote})` : t('ez.gateRemote', { remote });
}
function gateSummary(gate: Gate, repo: RepoState | undefined): string {
  const to = (gate.summaryMsg?.params?.to as string | undefined) ?? repo?.defaultBranch ?? 'main';
  if (gate.kind === 'push') return t('ez.gateSumPush', { to, where: gateWhere(repo) });
  if (gate.kind === 'pr') return t('ez.gateSumPr', { to, where: gateWhere(repo) });
  return msgText(gate.summaryMsg, gate.summary);
}

/** 이후 단계 More에 남길 요청 종류 — 이미 대기 중인 카드와 겹치지 않게 */
export function gateAskKinds(pending: readonly Gate[]): ('push' | 'pr')[] {
  return (['push', 'pr'] as const).filter((k) => !pending.some((g) => g.kind === k));
}

/** 검사 알약: 테스트(전부 통과 / 실패 있음) · 리뷰(막는 것 없음 / 있음 / 판정 없음) */
function GateChecks({ d }: { d: GateDetail }) {
  // qa-29 N6: a pass without a test command is "no test command", not "tests passed"
  const ran = ranTests(d.tests);
  const testsOk = ran.every((x) => x.ok);
  const blocking = d.reviews.reduce((n, r) => n + (r.blocking ?? 0), 0);
  const noVerdict = d.reviews.some((r) => r.blocking === null);
  const add = d.files.reduce((n, f) => n + f.added, 0);
  const del = d.files.reduce((n, f) => n + f.deleted, 0);
  return (
    <div className="ez-row ez-wrap">
      {ran.length > 0 && (testsOk ? <StatusPill tone="done">{t('ez.testsPassed', { n: ran.length })}</StatusPill> : <StatusPill tone="err">{t('ez.testsFailed', { n: ran.filter((x) => !x.ok).length })}</StatusPill>)}
      {noTestCommand(d.tests) && <StatusPill tone="rest">{t('tb.noTestCmd')}</StatusPill>}
      {d.reviews.length > 0 &&
        (blocking > 0 ? (
          <StatusPill tone="err">{t('ez.reviewBlocking', { n: blocking })}</StatusPill>
        ) : noVerdict ? (
          <StatusPill tone="rest">{t('ez.reviewNoVerdict')}</StatusPill>
        ) : (
          <StatusPill tone="done">{t('ez.reviewPassed')}</StatusPill>
        ))}
      {d.files.length > 0 && (
        <span className="ez-chip">
          {t('ez.filesChip', { n: d.files.length })} <span className="gate-plus">+{add}</span> <span className="gate-minus">−{del}</span>
        </span>
      )}
    </div>
  );
}

/** 바뀐 내용 (커밋 · 파일 · 테스트 출력 · 리뷰) — "바뀐 내용 보기"로 펼친다 */
function GateChanges({ d }: { d: GateDetail }) {
  return (
    <div className="gate-detail">
      {d.commits.length > 0 && (
        <details open>
          <summary>{t('gate.commits', { n: d.commits.length })}</summary>
          <ul className="modal-list">
            {d.commits.map((c) => (
              <li key={c.short}>
                <span className="mono-sm muted">{c.short}</span>
                <span className="trunc">{c.subject}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {d.files.length > 0 && (
        <details open>
          <summary>{t('gate.files', { n: d.files.length })}</summary>
          <ul className="modal-list">
            {d.files.map((f) => (
              <li key={f.path}>
                <span className="mono-sm trunc">{f.path}</span>
                <span className="gate-plus">+{f.added}</span>
                <span className="gate-minus">−{f.deleted}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {d.tests.map((tr) => (
        <details key={`t-${tr.taskId}`}>
          <summary>
            {t('hx.test')}{' '}
            {tr.command.trim() ? <span className={tr.ok ? 'gate-ok' : 'gate-bad'}>{tr.ok ? t('gate.pass') : t('ra.fail')}</span> : <span className="muted">{t('tb.noTestCmd')}</span>} · {tr.taskId}
          </summary>
          <pre className="modal-pre test-tail">
            {tr.command ? `$ ${tr.command}\n` : ''}
            {tr.tail}
          </pre>
        </details>
      ))}
      {d.reviews.length > 0 && (
        <p className="gate-line">
          {t('gate.reviews')}{' '}
          {d.reviews.map((r) => (
            <span key={r.taskId} className={r.blocking === 0 ? 'gate-ok' : 'gate-bad'}>
              {r.taskId} {r.blocking === null ? t('gate.noVerdict') : r.blocking === 0 ? t('gate.noBlocking') : `Blocking ${r.blocking}`}{' '}
            </span>
          ))}
        </p>
      )}
      {d.tests.length === 0 && d.reviews.length === 0 && <p className="gate-line muted">{t('gate.noTests')}</p>}
    </div>
  );
}

/**
 * 승인 카드 (brief-10 §3-8): 질문 제목 + 언제 → 쉬운 요약 → 검사 알약 + 파일 칩 → 승인 · 바뀐 내용 보기 · 거절 → 브랜치(작게).
 * lead = 화면의 첫 대기 카드만 초록 주 버튼 (화면당 하나)
 */
function GateCard({
  officeId,
  gate,
  repo,
  now,
  busy,
  lead,
  onApprove,
  onReject,
}: {
  officeId: string;
  gate: Gate;
  repo: RepoState | undefined;
  now: number;
  busy: boolean;
  lead: boolean;
  onApprove: (g: Gate) => void;
  onReject: (g: Gate, reason: string) => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [changes, setChanges] = useState(false);
  // dev-88 B5: a main merge's "바뀐 내용 보기" opens the changed lines; commits · tests · reviews stay under 자세히
  const [diff, setDiff] = useState(false);
  const d = gate.detail;
  const lines = gate.kind === 'merge-main' && !!d;
  const pending = gate.status === 'pending';
  const hasChanges = !!d && (d.commits.length + d.files.length + d.tests.length + d.reviews.length > 0 || gate.kind === 'merge-main');
  // push·PR (detail 없음): 올릴 커밋이 있으면 저장소 패널의 커밋 탭으로
  const repoChanges = !d && pending && gate.kind !== 'merge-main' && (repo?.ahead ?? 0) > 0;
  const openRepo = () => {
    const s = useStore.getState();
    s.setView('office');
    s.setRepoOpen(true, { tab: 'commits' });
  };
  return (
    <li className={`gate-card ez-gate ${gate.status}`} data-tip={pending && gate.kind === 'merge-main' ? 'merge' : undefined}>
      <div className="ez-row">
        <StatusDot tone={pending ? 'wait' : gate.status === 'approved' ? 'done' : 'err'} glyph={pending ? 'wait' : gate.status === 'approved' ? 'done' : 'x'} />
        <b className="ez-grow ez-gate-q">{GATE_QUESTION[gate.kind]}</b>
        <span className="ez-dim">
          {pending ? '' : `${STATUS_TEXT[gate.status]} · `}
          {relTime(gate.decidedAt ?? gate.createdAt, now)}
        </span>
      </div>
      <p className="ez-gate-sum muted">{gateSummary(gate, repo)}</p>
      {pending && gate.kind !== 'merge-main' && <p className="ez-dim">{t('ez.gateConfirmNext')}</p>}
      {gate.reason && <p className={`gate-reason${pending ? ' warn' : ''}`}>{pending ? t('gate.couldntApprove', { reason: msgText(gate.reasonMsg, gate.reason) }) : t('gate.reason', { reason: msgText(gate.reasonMsg, gate.reason) })}</p>}
      {d && <GateChecks d={d} />}
      {pending && !rejecting && (
        <div className="ez-row ez-wrap">
          <button className={`btn ${lead ? 'primary' : ''}`} type="button" disabled={busy} onClick={() => onApprove(gate)}>
            {gate.kind === 'merge-main' ? t('ez.approveMerge') : gate.kind === 'push' ? t('ez.approvePush') : t('ez.approvePr')}
          </button>
          {lines && (
            <button className="btn" type="button" onClick={() => setDiff(true)}>
              {t('ez.seeChanges')}
            </button>
          )}
          {d && hasChanges && (
            <button className={lines ? 'btn quiet' : 'btn'} type="button" aria-expanded={changes} onClick={() => setChanges((v) => !v)}>
              {lines ? t('mc.mergeDev') : changes ? t('ez.hideChanges') : t('ez.seeChanges')}
            </button>
          )}
          {repoChanges && (
            <button className="btn" type="button" onClick={openRepo}>
              {t('ez.seeChanges')}
            </button>
          )}
          <span className="ez-grow" />
          <button className="btn btn-danger" type="button" disabled={busy} onClick={() => setRejecting(true)}>
            {t('gate.reject')}
          </button>
        </div>
      )}
      {!pending && d && hasChanges && (
        <div className="ez-row">
          <button className="btn sm" type="button" aria-expanded={changes} onClick={() => setChanges((v) => !v)}>
            {changes ? t('ez.hideChanges') : t('ez.seeChanges')}
          </button>
        </div>
      )}
      {pending && rejecting && (
        <form
          className="gate-actions"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) onReject(gate, reason.trim());
          }}
        >
          <input className="input" autoFocus placeholder={t('gate.rejectPh')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} aria-label={t('gate.rejectReason')} />
          <button className="btn sm btn-danger" type="submit" disabled={busy || !reason.trim()}>
            {t('gate.doReject')}
          </button>
          <button className="btn ghost sm" type="button" onClick={() => setRejecting(false)}>
            {t('common.cancel')}
          </button>
        </form>
      )}
      {changes && d && <GateChanges d={d} />}
      {diff && <GateDiffModal officeId={officeId} gateId={gate.id} onClose={() => setDiff(false)} />}
      {d && (
        <div className="ez-dim mono-sm">
          {d.from} → {d.to}
        </div>
      )}
    </li>
  );
}

/**
 * qa-23 M5: `oma/integration` holds work nobody approved (left from an earlier harness, or a rejected merge).
 * Inline (no second dialog): what it is, the commits that would be parked, and "Discard integration" after a confirm.
 * Nothing is deleted — the content stays in the `oma/parked-…` branch; user branches are untouched.
 */
export function IntegrationCarry({ officeId, pv, onDone, onToast }: { officeId: string; pv: IntegrationPreview; onDone: () => void; onToast: (text: string, kind: 'ok' | 'warn' | 'err', sticky?: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = pv.carried;
  const why = c ? [c.leftover ? t('integ.leftover') : '', c.gates.length ? t('integ.rejected', { gates: c.gates.join(', ') }) : ''].filter(Boolean).join(' ') : t('integ.unapproved');
  const discard = async () => {
    setBusy(true);
    try {
      const r = await discardIntegration(officeId);
      onToast(t('integ.discarded', { branch: r.parkAs, to: r.to }), 'ok', true);
      setOpen(false);
      onDone();
    } catch (e) {
      onToast(t('integ.discardFailed', { error: (e as Error).message }), 'warn', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="integ-carry" role="status">
      <Notice
        tone="wait"
        title={t('integ.title', { n: pv.commits.length, from: pv.from })}
        sub={why}
        action={
          <button className="btn sm" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? t('common.cancel') : t('integ.discardBtn')}
          </button>
        }
      />
      {open && (
        <div className="integ-preview">
          <p className="small">{t('integ.previewBody', { from: pv.from, to: pv.to, branch: pv.parkAs })}</p>
          <ul className="integ-commits mono-sm">
            {pv.commits.slice(0, 20).map((x) => (
              <li key={x.short}>
                <span className="muted">{x.short}</span> {x.subject}
              </li>
            ))}
            {pv.commits.length > 20 && <li className="muted">{t('integ.more', { n: pv.commits.length - 20 })}</li>}
          </ul>
          <p className="small muted">{t('integ.files', { n: pv.files.length })}</p>
          {pv.busy > 0 && <p className="small warn-text">{t('integ.busyNote', { n: pv.busy })}</p>}
          <div className="ez-row ez-wrap">
            <button className="btn btn-danger" type="button" disabled={busy || pv.busy > 0} onClick={() => void discard()}>
              {busy ? t('common.reading') : t('integ.confirm', { branch: pv.parkAs })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 작업 그래프 → "게이트": main 머지·push·PR 승인 대기 목록 */
export function GatesPanel({ officeId, onClose, onToast }: { officeId: string; onClose: () => void; onToast: (text: string, kind: 'ok' | 'warn' | 'err', sticky?: boolean) => void }) {
  const gates = useStore((s) => s.gates[officeId]);
  const repo = useStore((s) => s.repos[officeId]);
  const apply = useStore((s) => s.apply);
  const ctl = useActionCtl(officeId);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
  // dev-88 B3: the same one confirm as the board and the Master chat card
  const [confirm, setConfirm] = useState<Gate | null>(null);
  const now = Date.now();

  useEffect(() => {
    let alive = true;
    fetchGates(officeId)
      .then((r) => alive && apply({ type: 'gates', officeId, gates: r.gates }))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [officeId, apply]);

  const list = useMemo(() => sortGates(gates ?? []), [gates]);
  const pending = list.filter((g) => g.status === 'pending');
  // M5: unapproved work in integration (carried into the next merge, or left after a reject)
  const [integ, setInteg] = useState<IntegrationPreview | null>(null);
  const [integSeq, setIntegSeq] = useState(0);
  const mergeIds = list.filter((g) => g.kind === 'merge-main').map((g) => `${g.id}:${g.status}`).join(',');
  useEffect(() => {
    let alive = true;
    fetchIntegration(officeId)
      .then((p) => alive && setInteg(p))
      .catch(() => alive && setInteg(null));
    return () => {
      alive = false;
    };
  }, [officeId, integSeq, mergeIds]);
  const pendingMerge = pending.some((g) => g.kind === 'merge-main');
  const showCarry = !!integ && integ.commits.length > 0 && (!!integ.carried || !pendingMerge);
  const decided = list.filter((g) => g.status !== 'pending').slice(0, 12);
  const pendingN = pending.length;
  const askKinds = gateAskKinds(pending);

  // push·PR: 저장소 조작 기록에 성공이 남으면 게이트를 승인으로 기록
  useEffect(() => {
    if (!running) return;
    const hit = ctl.info?.log.find((e) => e.action === running.kind && e.ok && e.ts >= running.since - 5000);
    if (!hit) return;
    setRunning(null);
    approveGate(officeId, running.gateId, hit.url ?? hit.summary).then(
      () => onToast(t('gate.recorded', { kind: GATE_KIND_LABEL[running.kind] }), 'ok'),
      (e: Error) => onToast(t('gate.recordFailed', { error: e.message }), 'err'),
    );
  }, [ctl.info, running, officeId, onToast]);

  const approve = (g: Gate) => {
    if (g.kind === 'merge-main') setConfirm(g);
    else void approveNow(g);
  };
  const approveNow = async (g: Gate) => {
    if (g.kind !== 'merge-main') {
      if (!repo) {
        onToast(t('gate.noRepo'), 'warn');
        return;
      }
      setRunning({ gateId: g.id, kind: g.kind, since: Date.now() });
      if (g.kind === 'push') void ctl.start({ kind: 'push' });
      else ctl.setDialog({ type: 'pr' });
      return;
    }
    setBusy(true);
    try {
      await approveGate(officeId, g.id);
      onToast(t('gate.merged', { to: g.detail?.to ?? 'main' }), 'ok');
    } catch (e) {
      onToast(t('gate.notMerged', { error: (e as Error).message }), 'warn', true);
    } finally {
      setBusy(false);
    }
  };

  const reject = async (g: Gate, reason: string) => {
    setBusy(true);
    try {
      await rejectGate(officeId, g.id, reason);
      onToast(t('gate.rejectedToast'), 'ok');
    } catch (e) {
      onToast(t('gate.rejectFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };

  const create = async (kind: 'push' | 'pr') => {
    try {
      await createGate(officeId, kind);
    } catch (e) {
      onToast(t('gate.createFailed', { error: (e as Error).message }), 'err');
    }
  };

  return (
    <>
      <Modal title={pendingN > 0 ? t('ez.gatesTitle', { n: pendingN }) : t('gate.title')} onClose={onClose}>
        <p className="modal-summary muted">{t('ez.gatesIntro')}</p>
        {running && (
          <Notice
            tone="work"
            title={t('gate.runningHint', { kind: GATE_KIND_LABEL[running.kind] })}
            action={
              <button className="btn sm" type="button" onClick={() => setRunning(null)}>
                {t('gate.stop')}
              </button>
            }
          />
        )}
        {error && <p className="note err-text">{t('gate.loadFailed', { error })}</p>}
        {showCarry && integ && <IntegrationCarry officeId={officeId} pv={integ} onDone={() => setIntegSeq((n) => n + 1)} onToast={onToast} />}
        {!error && !gates && <p className="modal-summary">{t('common.reading')}</p>}
        {gates && pendingN === 0 && (
          <div className="ez-empty">
            <StatusPill tone="done">{t('ez.gatesNone')}</StatusPill>
            <p className="ez-sub">{t('ez.gatesNoneSub')}</p>
          </div>
        )}
        {pending.length > 0 && (
          <ul className="gate-list">
            {pending.map((g, i) => (
              <GateCard key={g.id} officeId={officeId} gate={g} repo={repo} now={now} lead={i === 0} busy={busy || !!running} onApprove={approve} onReject={(x, r) => void reject(x, r)} />
            ))}
          </ul>
        )}
        {decided.length > 0 && (
          <More screen="gates-history" title={t('ez.gatesHistory', { n: decided.length })}>
            <ul className="gate-list">
              {decided.map((g) => (
                <GateCard key={g.id} officeId={officeId} gate={g} repo={repo} now={now} lead={false} busy={busy || !!running} onApprove={approve} onReject={(x, r) => void reject(x, r)} />
              ))}
            </ul>
          </More>
        )}
        {askKinds.length > 0 && (
          <More screen="gates-ask" title={t('ez.gatesAsk', { kinds: askKinds.map((k) => GATE_KIND_LABEL[k]).join(', ') })}>
            <p className="ez-sub">{t('gate.intro')}</p>
            <div className="ez-row ez-wrap">
              {askKinds.map((k) => (
                <button key={k} className="btn sm" type="button" onClick={() => void create(k)}>
                  {GATE_KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </More>
        )}
      </Modal>
      {confirm && <MergeConfirm to={confirm.detail?.to ?? 'main'} onClose={() => setConfirm(null)} onConfirm={() => void approveNow(confirm)} />}
      {repo && <ActionDialogs repo={repo} ctl={ctl} />}
      <ActionToasts ctl={ctl} />
    </>
  );
}
