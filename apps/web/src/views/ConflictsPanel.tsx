import { useEffect, useMemo, useState } from 'react';
import { isOpenConflict, type Conflict, type ConflictItem } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { conflictAction, fetchConflicts, scanConflicts } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';

export const CONFLICT_ITEM_LABEL: Record<ConflictItem, string> = {
  namespace: '이름 공간',
  hooks: '훅',
  instructions: '지시문',
  shared: '공유 자원',
  trigger: '트리거',
  permission: '권한·승인 모드',
  cost: '비용·레이트리밋',
};

/** 해결 필요(오래된 것부터) / 자동 처리 기록(최신부터) */
export function splitConflicts(list: readonly Conflict[]): { open: Conflict[]; auto: Conflict[] } {
  const open = list.filter(isOpenConflict).sort((a, b) => a.detectedAt - b.detectedAt);
  const auto = list.filter((c) => !isOpenConflict(c)).sort((a, b) => (b.resolvedAt ?? b.detectedAt) - (a.resolvedAt ?? a.detectedAt));
  return { open, auto };
}

/** `백틱` → <code> */
function Ticks({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return <>{parts.map((p, i) => (p.startsWith('`') && p.endsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : p))}</>;
}

function ConflictCard({ c, now, busy, onAction }: { c: Conflict; now: number; busy: boolean; onAction: (c: Conflict, action: string) => void }) {
  const open = isOpenConflict(c);
  return (
    <li className={`conflict-card ${open ? 'open' : c.severity === 'auto-resolved' ? 'auto' : 'closed'}${c.level === 'warning' ? ' warn' : ''}`}>
      <div className="gate-head">
        {c.code && <span className="conflict-code">{c.code}</span>}
        <span className="gate-kind">{CONFLICT_ITEM_LABEL[c.item]}</span>
        {!open && c.severity === 'unresolvable' && <span className="gate-status approved">해결됨{c.resolution ? ` · ${c.resolution}` : ''}</span>}
        {c.level === 'warning' && <span className="gate-status conflict-warn">주의 · 막을 수도 있음</span>}
        {c.level === 'info' && <span className="gate-status">정보</span>}
        {c.ongoing && <span className="gate-status">적용 중</span>}
        <span className="muted small">{relTime(open ? c.detectedAt : (c.resolvedAt ?? c.detectedAt), now)}</span>
      </div>
      <dl className="conflict-parts">
        <dt>무엇이</dt>
        <dd>
          <Ticks text={c.what} />
        </dd>
        <dt>무엇과</dt>
        <dd>
          <Ticks text={c.with} />
        </dd>
        <dt>{c.level ? '판단' : c.severity === 'auto-resolved' ? '앱이 한 일' : '이걸 빼거나 바꾸면 해결'}</dt>
        <dd>
          <ul className="conflict-fix">
            {c.fix.map((f, i) => (
              <li key={i}>
                <Ticks text={f} />
              </li>
            ))}
          </ul>
        </dd>
      </dl>
      <div className="gate-actions">
        {/* 조치는 열린 충돌, 또는 지금도 적용 중인 자동 처리(예: 다시 하네스에 넣기)에만 */}
        {(open || c.ongoing) &&
          c.actions.map((a) => (
            <button key={a.id} className={`btn sm${a.id === 'accept' || !open ? ' ghost' : ' primary'}`} type="button" disabled={busy} onClick={() => onAction(c, a.id)}>
              {a.label}
            </button>
          ))}
        <button className="btn ghost sm" type="button" disabled={busy} onClick={() => onAction(c, 'rescan')}>
          다시 검사
        </button>
      </div>
    </li>
  );
}

/** 작업 그래프 → "충돌": 다른 하네스와의 충돌 (해결 필요 + 자동 처리 기록) */
export function ConflictsPanel({ officeId, onClose, onToast }: { officeId: string; onClose: () => void; onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void }) {
  const list = useStore((s) => s.conflicts[officeId]);
  const apply = useStore((s) => s.apply);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannedAt, setScannedAt] = useState<number | undefined>();
  const now = Date.now();

  useEffect(() => {
    let alive = true;
    fetchConflicts(officeId)
      .then((r) => {
        if (!alive) return;
        apply({ type: 'conflicts', officeId, conflicts: r.conflicts });
        setScannedAt(r.scannedAt);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [officeId, apply]);

  const { open, auto } = useMemo(() => splitConflicts(list ?? []), [list]);

  const rescan = async () => {
    setBusy(true);
    try {
      const r = await scanConflicts(officeId);
      apply({ type: 'conflicts', officeId, conflicts: r.conflicts });
      setScannedAt(r.scannedAt);
      onToast('다시 검사했습니다', 'ok');
    } catch (e) {
      onToast(`검사하지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const act = async (c: Conflict, action: string) => {
    if (action === 'rescan') return rescan();
    setBusy(true);
    try {
      const r = await conflictAction(c.id, action);
      apply({ type: 'conflicts', officeId, conflicts: r.conflicts });
      onToast(isOpenConflict(r.conflict) ? '조치했지만 아직 충돌이 남아 있습니다' : '해결했습니다', isOpenConflict(r.conflict) ? 'warn' : 'ok');
    } catch (e) {
      onToast(`조치하지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="충돌 — 다른 하네스와의 공존" onClose={onClose}>
      <p className="modal-summary small">
        피할 수 있는 충돌은 앱이 자동으로 처리하고 아래에 기록합니다. 피할 수 없는 것은 무엇이 무엇과 충돌하는지, 무엇을 빼거나 바꾸면 해결되는지 보여 줍니다. 앱은 다른 하네스의 파일·전역 설정·훅을 바꾸지 않습니다.
      </p>
      <div className="gate-actions">
        <button className="btn sm" type="button" disabled={busy} onClick={() => void rescan()}>
          다시 검사
        </button>
        {scannedAt && <span className="muted small">마지막 검사 {relTime(scannedAt, now)}</span>}
      </div>
      {error && <p className="note err-text">충돌 목록을 읽지 못했습니다: {error}</p>}
      {!error && !list && <p className="modal-summary">읽는 중…</p>}
      {list && (
        <>
          <h4 className="conflict-section">해결 필요 {open.length}</h4>
          {open.length === 0 ? (
            <p className="modal-summary">해결이 필요한 충돌이 없습니다.</p>
          ) : (
            <ul className="gate-list">
              {open.map((c) => (
                <ConflictCard key={c.id} c={c} now={now} busy={busy} onAction={(x, a) => void act(x, a)} />
              ))}
            </ul>
          )}
          <h4 className="conflict-section">자동 처리 기록 {auto.length}</h4>
          {auto.length === 0 ? (
            <p className="modal-summary">아직 기록이 없습니다.</p>
          ) : (
            <ul className="gate-list">
              {auto.slice(0, 30).map((c) => (
                <ConflictCard key={c.id} c={c} now={now} busy={busy} onAction={(x, a) => void act(x, a)} />
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}
