import { useEffect, useMemo, useState } from 'react';
import type { Gate, GateKind } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { approveGate, createGate, fetchGates, rejectGate } from '../api.ts';
import { ActionDialogs, ActionToasts, Modal, useActionCtl } from '../components/RepoActions.tsx';

export const GATE_KIND_LABEL: Record<GateKind, string> = { 'merge-main': 'main 머지', push: '원격에 올리기', pr: 'PR 만들기' };
const STATUS_TEXT: Record<Gate['status'], string> = { pending: '승인 대기', approved: '승인됨', rejected: '거절됨' };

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
        <span className="gate-kind">{GATE_KIND_LABEL[gate.kind]}</span>
        <span className={`gate-status ${gate.status}`}>{STATUS_TEXT[gate.status]}</span>
        <span className="muted small">{relTime(gate.decidedAt ?? gate.createdAt, now)}</span>
        <span className="muted small mono-sm">{gate.id}</span>
      </div>
      <p className="gate-summary">{gate.summary}</p>
      {gate.reason && <p className={`gate-reason${pending ? ' warn' : ''}`}>{pending ? `승인하지 못함: ${gate.reason}` : `사유: ${gate.reason}`}</p>}
      {d && (
        <div className="gate-detail">
          {d.commits.length > 0 && (
            <details open={pending}>
              <summary>
                커밋 {d.commits.length}개 <span className="mono-sm">{d.from} → {d.to}</span>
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
                파일 {d.files.length}개{' '}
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
          {d.tests.map((t) => (
            <details key={`t-${t.taskId}`}>
              <summary>
                테스트 <span className={t.ok ? 'gate-ok' : 'gate-bad'}>{t.ok ? '통과' : '실패'}</span> · {t.taskId}
              </summary>
              <pre className="modal-pre test-tail">
                {t.command ? `$ ${t.command}\n` : ''}
                {t.tail}
              </pre>
            </details>
          ))}
          {d.reviews.length > 0 && (
            <p className="gate-line">
              리뷰:{' '}
              {d.reviews.map((r) => (
                <span key={r.taskId} className={r.blocking === 0 ? 'gate-ok' : 'gate-bad'}>
                  {r.taskId} {r.blocking === null ? '판정 없음' : r.blocking === 0 ? 'Blocking 없음' : `Blocking ${r.blocking}`}{' '}
                </span>
              ))}
            </p>
          )}
          {d.tests.length === 0 && d.reviews.length === 0 && gate.kind === 'merge-main' && <p className="gate-line muted">테스트·리뷰 기록 없음</p>}
        </div>
      )}
      {pending && !rejecting && (
        <div className="gate-actions">
          <button className="btn primary sm" type="button" disabled={busy} onClick={() => onApprove(gate)}>
            {gate.kind === 'merge-main' ? `승인 — ${d?.to ?? 'main'}에 머지` : gate.kind === 'push' ? '승인 — 올리기 확인 창 열기' : '승인 — PR 확인 창 열기'}
          </button>
          <button className="btn ghost sm" type="button" disabled={busy} onClick={() => setRejecting(true)}>
            거절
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
          <input className="input" autoFocus placeholder="거절 사유 (필수)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} aria-label="거절 사유" />
          <button className="btn sm" type="submit" disabled={busy || !reason.trim()}>
            거절하기
          </button>
          <button className="btn ghost sm" type="button" onClick={() => setRejecting(false)}>
            취소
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
      () => onToast(`${GATE_KIND_LABEL[running.kind]} 완료 — 게이트를 승인으로 기록했습니다`, 'ok'),
      (e: Error) => onToast(`게이트를 기록하지 못했습니다: ${e.message}`, 'err'),
    );
  }, [ctl.info, running, officeId, onToast]);

  const approve = async (g: Gate) => {
    if (g.kind !== 'merge-main') {
      if (!repo) {
        onToast('저장소 상태를 아직 받지 못했습니다', 'warn');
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
      onToast(`승인했습니다 — oma/integration을 ${g.detail?.to ?? 'main'}에 머지했습니다`, 'ok');
    } catch (e) {
      onToast(`머지하지 않았습니다: ${(e as Error).message}`, 'warn');
    } finally {
      setBusy(false);
    }
  };

  const reject = async (g: Gate, reason: string) => {
    setBusy(true);
    try {
      await rejectGate(officeId, g.id, reason);
      onToast('거절했습니다', 'ok');
    } catch (e) {
      onToast(`거절하지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const create = async (kind: 'push' | 'pr') => {
    try {
      await createGate(officeId, kind);
    } catch (e) {
      onToast(`게이트를 만들지 못했습니다: ${(e as Error).message}`, 'err');
    }
  };

  return (
    <>
      <Modal title="게이트 — 사람 승인" onClose={onClose}>
        <p className="modal-summary small">테스트·리뷰를 통과한 Task는 oma/integration에 자동으로 머지됩니다. main 머지, push, PR은 여기서 승인해야 진행됩니다.</p>
        <div className="gate-actions">
          <button className="btn sm" type="button" onClick={() => void create('push')}>
            원격에 올리기
          </button>
          <button className="btn sm" type="button" onClick={() => void create('pr')}>
            PR 만들기
          </button>
          {running && (
            <span className="muted small">
              {GATE_KIND_LABEL[running.kind]} 확인 창에서 실행하면 게이트가 승인됩니다{' '}
              <button className="btn ghost sm" type="button" onClick={() => setRunning(null)}>
                그만두기
              </button>
            </span>
          )}
        </div>
        {error && <p className="note err-text">게이트를 읽지 못했습니다: {error}</p>}
        {!error && !gates && <p className="modal-summary">읽는 중…</p>}
        {gates && list.length === 0 && <p className="modal-summary">아직 게이트가 없습니다. Task가 테스트·리뷰를 통과해 oma/integration에 머지되면 main 머지 게이트가 생깁니다.</p>}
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
