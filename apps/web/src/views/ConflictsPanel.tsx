import { useEffect, useMemo, useState } from 'react';
import { isOpenConflict, type Conflict, type ConflictItem } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { conflictAction, fetchConflicts, scanConflicts } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { actionLabel, conflictText, labels, t } from '../i18n/index.ts';

export const CONFLICT_ITEM_LABEL: Record<ConflictItem, string> = labels({
  namespace: 'cfx.namespace',
  hooks: 'cfx.hooks',
  instructions: 'cfx.instructions',
  shared: 'cfx.shared',
  trigger: 'cfx.trigger',
  permission: 'cfx.permission',
  cost: 'cfx.cost',
});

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
  const ct = conflictText(c);
  return (
    <li className={`conflict-card ${open ? 'open' : c.severity === 'auto-resolved' ? 'auto' : 'closed'}${c.level === 'warning' ? ' warn' : ''}`}>
      <div className="gate-head">
        {c.code && <span className="conflict-code">{c.code}</span>}
        <span className="gate-kind">{CONFLICT_ITEM_LABEL[c.item]}</span>
        {!open && c.severity === 'unresolvable' && <span className="gate-status approved">{t('cfx.resolved')}{ct.resolution ? ` · ${ct.resolution}` : ''}</span>}
        {c.level === 'warning' && <span className="gate-status conflict-warn">{t('cfx.warning')}</span>}
        {c.level === 'info' && <span className="gate-status">{t('cfx.info')}</span>}
        {c.ongoing && <span className="gate-status">{t('cfx.ongoing')}</span>}
        <span className="muted small">{relTime(open ? c.detectedAt : (c.resolvedAt ?? c.detectedAt), now)}</span>
      </div>
      <dl className="conflict-parts">
        <dt>{t('cfx.what')}</dt>
        <dd>
          <Ticks text={ct.what} />
        </dd>
        <dt>{t('cfx.with')}</dt>
        <dd>
          <Ticks text={ct.with} />
        </dd>
        <dt>{c.level ? t('cfx.verdict') : c.severity === 'auto-resolved' ? t('cfx.appDid') : t('cfx.fix')}</dt>
        <dd>
          <ul className="conflict-fix">
            {ct.fix.map((f, i) => (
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
              {actionLabel(a)}
            </button>
          ))}
        <button className="btn ghost sm" type="button" disabled={busy} onClick={() => onAction(c, 'rescan')}>
          {t('cfx.rescan')}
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
      onToast(t('cfx.rescanned'), 'ok');
    } catch (e) {
      onToast(t('cfx.rescanFailed', { error: (e as Error).message }), 'err');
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
      onToast(isOpenConflict(r.conflict) ? t('cfx.stillOpen') : t('cfx.solved'), isOpenConflict(r.conflict) ? 'warn' : 'ok');
    } catch (e) {
      onToast(t('cfx.actFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('cfx.title')} onClose={onClose}>
      <p className="modal-summary small">
        {t('cfx.intro')}
      </p>
      <div className="gate-actions">
        <button className="btn sm" type="button" disabled={busy} onClick={() => void rescan()}>
          {t('cfx.rescan')}
        </button>
        {scannedAt && <span className="muted small">{t('cfx.lastScan', { t: relTime(scannedAt, now) })}</span>}
      </div>
      {error && <p className="note err-text">{t('cfx.loadFailed', { error })}</p>}
      {!error && !list && <p className="modal-summary">{t('common.reading')}</p>}
      {list && (
        <>
          <h4 className="conflict-section">{t('cfx.needsFix', { n: open.length })}</h4>
          {open.length === 0 ? (
            <p className="modal-summary">{t('cfx.noneOpen')}</p>
          ) : (
            <ul className="gate-list">
              {open.map((c) => (
                <ConflictCard key={c.id} c={c} now={now} busy={busy} onAction={(x, a) => void act(x, a)} />
              ))}
            </ul>
          )}
          <h4 className="conflict-section">{t('cfx.autoLog', { n: auto.length })}</h4>
          {auto.length === 0 ? (
            <p className="modal-summary">{t('cfx.noneAuto')}</p>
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
