import { useEffect, useMemo, useState } from 'react';
import type { Gate, GateKind } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { approveGate, createGate, fetchGates, rejectGate } from '../api.ts';
import { ActionDialogs, ActionToasts, Modal, useActionCtl } from '../components/RepoActions.tsx';
import { labels, msgText, t } from '../i18n/index.ts';

export const GATE_KIND_LABEL: Record<GateKind, string> = labels({ 'merge-main': 'gate.mergeMain', push: 'gate.push', pr: 'act.pr' });
/** 승인 질문 (brief-10 §3-15) — 보드·대시보드·승인 화면이 같은 한 벌을 쓴다 */
export const GATE_QUESTION: Record<GateKind, string> = labels({ 'merge-main': 'tb.qMerge', push: 'tb.qPush', pr: 'tb.qPr' });
const STATUS_TEXT: Record<Gate['status'], string> = labels({ pending: 'pane.blocked', approved: 'rp.approved', rejected: 'gate.rejected' });

/** 대기 중 먼저, 그 안에서는 최신 먼저 */
export function sortGates(gates: readonly Gate[]): Gate[] {
  return [...gates].sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.createdAt - a.createdAt);
}

/** push·PR 게이트 승인 = 저장소 안전 조작(미리보기 → 확인 창 → 실행)이 성공한 뒤 기록 */
type Running = { gateId: string; kind: 'push' | 'pr'; since: number };

function GateCard({
  gate,
  now,
  busy,
  onApprove,
  onReject,
}: {
  gate: Gate;
  now: number;
  busy: boolean;
  onApprove: (g: Gate) => void;
  onReject: (g: Gate, reason: string) => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const d = gate.detail;
  const add = d?.files.reduce((n, f) => n + f.added, 0) ?? 0;
  const del = d?.files.reduce((n, f) => n + f.deleted, 0) ?? 0;
  const pending = gate.status === 'pending';
  return (
    <li className={`gate-card ${gate.status}`}>
      <div className="gate-head">
        <span className="gate-kind">{pending ? GATE_QUESTION[gate.kind] : GATE_KIND_LABEL[gate.kind]}</span>
        <span className={`gate-status ${gate.status}`}>{STATUS_TEXT[gate.status]}</span>
        <span className="muted small">{relTime(gate.decidedAt ?? gate.createdAt, now)}</span>
        <span className="muted small mono-sm">{gate.id}</span>
      </div>
      <p className="gate-summary">{msgText(gate.summaryMsg, gate.summary)}</p>
      {gate.reason && <p className={`gate-reason${pending ? ' warn' : ''}`}>{pending ? t('gate.couldntApprove', { reason: msgText(gate.reasonMsg, gate.reason) }) : t('gate.reason', { reason: msgText(gate.reasonMsg, gate.reason) })}</p>}
      {d && (
        <div className="gate-detail">
          {d.commits.length > 0 && (
            <details open={pending}>
              <summary>
                {t('gate.commits', { n: d.commits.length })} <span className="mono-sm">{d.from} → {d.to}</span>
              </summary>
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
            <details open={pending}>
              <summary>
                {t('gate.files', { n: d.files.length })}{' '}
                <span className="gate-plus">+{add}</span> <span className="gate-minus">−{del}</span>
              </summary>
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
                {t('hx.test')} <span className={tr.ok ? 'gate-ok' : 'gate-bad'}>{tr.ok ? t('gate.pass') : t('ra.fail')}</span> · {tr.taskId}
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
          {d.tests.length === 0 && d.reviews.length === 0 && gate.kind === 'merge-main' && <p className="gate-line muted">{t('gate.noTests')}</p>}
        </div>
      )}
      {pending && !rejecting && (
        <div className="gate-actions">
          <button className="btn primary sm" type="button" disabled={busy} onClick={() => onApprove(gate)}>
            {gate.kind === 'merge-main' ? t('gate.approveMerge', { to: d?.to ?? 'main' }) : gate.kind === 'push' ? t('gate.approvePush') : t('gate.approvePr')}
          </button>
          <button className="btn ghost sm" type="button" disabled={busy} onClick={() => setRejecting(true)}>
            {t('gate.reject')}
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
          <button className="btn sm" type="submit" disabled={busy || !reason.trim()}>
            {t('gate.doReject')}
          </button>
          <button className="btn ghost sm" type="button" onClick={() => setRejecting(false)}>
            {t('common.cancel')}
          </button>
        </form>
      )}
    </li>
  );
}

/** 작업 그래프 → "게이트": main 머지·push·PR 승인 대기 목록 */
export function GatesPanel({ officeId, onClose, onToast }: { officeId: string; onClose: () => void; onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void }) {
  const gates = useStore((s) => s.gates[officeId]);
  const repo = useStore((s) => s.repos[officeId]);
  const apply = useStore((s) => s.apply);
  const ctl = useActionCtl(officeId);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  const visible = list.filter((g, i) => g.status === 'pending' || i < 12);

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

  const approve = async (g: Gate) => {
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
      onToast(t('gate.notMerged', { error: (e as Error).message }), 'warn');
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
      <Modal title={t('gate.title')} onClose={onClose}>
        <p className="modal-summary small">{t('gate.intro')}</p>
        <div className="gate-actions">
          <button className="btn sm" type="button" onClick={() => void create('push')}>
            {t('gate.push')}
          </button>
          <button className="btn sm" type="button" onClick={() => void create('pr')}>
            {t('act.pr')}
          </button>
          {running && (
            <span className="muted small">
              {t('gate.runningHint', { kind: GATE_KIND_LABEL[running.kind] })}{' '}
              <button className="btn ghost sm" type="button" onClick={() => setRunning(null)}>
                {t('gate.stop')}
              </button>
            </span>
          )}
        </div>
        {error && <p className="note err-text">{t('gate.loadFailed', { error })}</p>}
        {!error && !gates && <p className="modal-summary">{t('common.reading')}</p>}
        {gates && list.length === 0 && <p className="modal-summary">{t('gate.none')}</p>}
        <ul className="gate-list">
          {visible.map((g) => (
            <GateCard key={g.id} gate={g} now={now} busy={busy || !!running} onApprove={(x) => void approve(x)} onReject={(x, r) => void reject(x, r)} />
          ))}
        </ul>
      </Modal>
      {repo && <ActionDialogs repo={repo} ctl={ctl} />}
      <ActionToasts ctl={ctl} />
    </>
  );
}
