import { useEffect, useMemo, useState } from 'react';
import { isOpenConflict, type Conflict, type ConflictCode, type ConflictItem } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { conflictAction, fetchConflicts, scanConflicts } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { More, StatusDot, StatusPill } from '../components/ui.tsx';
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

/** 충돌 종류 → 쉬운 제목 · 왜 문제인지 (코드가 있으면 코드, 없으면 항목) */
export function conflictKey(c: Pick<Conflict, 'code' | 'item'>): ConflictCode | ConflictItem {
  return c.code ?? c.item;
}
const CFX_TITLE: Record<ConflictCode | ConflictItem, string> = labels({
  U1: 'ez.cfxT.U1',
  U2: 'ez.cfxT.U2',
  U3: 'ez.cfxT.U3',
  U4: 'ez.cfxT.U4',
  U5: 'ez.cfxT.U5',
  U6: 'ez.cfxT.U6',
  U7: 'ez.cfxT.U7',
  U8: 'ez.cfxT.U8',
  namespace: 'ez.cfxT.namespace',
  hooks: 'ez.cfxT.hooks',
  instructions: 'ez.cfxT.instructions',
  shared: 'ez.cfxT.shared',
  trigger: 'ez.cfxT.trigger',
  permission: 'ez.cfxT.permission',
  cost: 'ez.cfxT.cost',
});
const CFX_WHY: Record<ConflictCode | ConflictItem, string> = labels({
  U1: 'ez.cfxW.U1',
  U2: 'ez.cfxW.U2',
  U3: 'ez.cfxW.U3',
  U4: 'ez.cfxW.U4',
  U5: 'ez.cfxW.U5',
  U6: 'ez.cfxW.U6',
  U7: 'ez.cfxW.U7',
  U8: 'ez.cfxW.U8',
  namespace: 'ez.cfxW.namespace',
  hooks: 'ez.cfxW.hooks',
  instructions: 'ez.cfxW.instructions',
  shared: 'ez.cfxW.shared',
  trigger: 'ez.cfxW.trigger',
  permission: 'ez.cfxW.permission',
  cost: 'ez.cfxW.cost',
});

/** 해결이 필요한 충돌 (brief-10 §3-9): 쉬운 제목 + 무슨 일 · 왜 문제 · 이렇게 하세요 + 해결 행동 (lead만 초록) */
function OpenConflictCard({ c, busy, lead, onAction }: { c: Conflict; busy: boolean; lead: boolean; onAction: (c: Conflict, action: string) => void }) {
  const ct = conflictText(c);
  const key = conflictKey(c);
  const main = c.actions.filter((a) => a.id !== 'accept');
  const accept = c.actions.find((a) => a.id === 'accept');
  return (
    <li className="gate-card ez-conflict">
      <div className="ez-row">
        <StatusDot tone="err" />
        <b className="ez-grow ez-gate-q">{CFX_TITLE[key]}</b>
        <span className="ez-dim" title={CONFLICT_ITEM_LABEL[c.item]}>
          {c.code ?? ''}
        </span>
      </div>
      <dl className="ez-kv">
        <dt>{t('ez.cfxWhat')}</dt>
        <dd>
          <Ticks text={ct.what} />
          {ct.with && (
            <div className="ez-sub">
              ↔ <Ticks text={ct.with} />
            </div>
          )}
        </dd>
        <dt>{t('ez.cfxWhy')}</dt>
        <dd>{CFX_WHY[key]}</dd>
        <dt>{t('ez.cfxDo')}</dt>
        <dd>
          {ct.fix.length === 1 ? (
            <Ticks text={ct.fix[0]!} />
          ) : (
            <ul className="conflict-fix">
              {ct.fix.map((f, i) => (
                <li key={i}>
                  <Ticks text={f} />
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
      {c.actions.length > 0 && (
        <div className="ez-row ez-wrap">
          {main.map((a, i) => (
            <button key={a.id} className={`btn${lead && i === 0 ? ' primary' : ''}`} type="button" disabled={busy} onClick={() => onAction(c, a.id)}>
              {actionLabel(a)}
            </button>
          ))}
          {accept && (
            <button className="btn" type="button" disabled={busy} onClick={() => onAction(c, accept.id)}>
              {actionLabel(accept)}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** 자동으로 처리한 것 (자세히 안): 항목 · 앱이 한 일 · 시각 (적용 중이면 조치 버튼) */
function AutoConflictRow({ c, now, busy, onAction }: { c: Conflict; now: number; busy: boolean; onAction: (c: Conflict, action: string) => void }) {
  const ct = conflictText(c);
  const done = c.severity === 'unresolvable';
  return (
    <li className="ez-auto">
      <div className="ez-row">
        <StatusDot tone={c.level === 'warning' ? 'wait' : 'done'} glyph={c.level === 'warning' ? '!' : '✓'} />
        <b className="ez-grow">{CFX_TITLE[conflictKey(c)]}</b>
        {c.level === 'warning' && <span className="ez-dim">{t('cfx.warning')}</span>}
        {c.ongoing && <span className="ez-dim">{t('cfx.ongoing')}</span>}
        <span className="ez-dim">{relTime(c.resolvedAt ?? c.detectedAt, now)}</span>
      </div>
      <div className="ez-sub">
        {done ? `${t('cfx.resolved')}${ct.resolution ? ` · ${ct.resolution}` : ''}` : <Ticks text={ct.fix.join(' ')} />}
      </div>
      {c.ongoing && c.actions.length > 0 && (
        <div className="ez-row ez-wrap">
          {c.actions.map((a) => (
            <button key={a.id} className="btn sm" type="button" disabled={busy} onClick={() => onAction(c, a.id)}>
              {actionLabel(a)}
            </button>
          ))}
        </div>
      )}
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
    <Modal title={list && open.length > 0 ? t('ez.cfxTitle', { n: open.length }) : t('ez.cfxTitle0')} onClose={onClose}>
      <div className="ez-row ez-intro">
        <p className="modal-summary muted ez-grow">{t('ez.cfxIntro')}</p>
        <button className="btn sm quiet" type="button" disabled={busy} onClick={() => void rescan()} title={scannedAt ? t('cfx.lastScan', { t: relTime(scannedAt, now) }) : undefined}>
          {t('cfx.rescan')}
        </button>
      </div>
      {error && <p className="note err-text">{t('cfx.loadFailed', { error })}</p>}
      {!error && !list && <p className="modal-summary">{t('common.reading')}</p>}
      {list && open.length === 0 && (
        <div className="ez-empty">
          <StatusPill tone="done">{t('ez.cfxNone')}</StatusPill>
          <p className="ez-sub">{t('ez.cfxNoneSub')}</p>
        </div>
      )}
      {open.length > 0 && (
        <ul className="gate-list">
          {open.map((c, i) => (
            <OpenConflictCard key={c.id} c={c} lead={i === 0} busy={busy} onAction={(x, a) => void act(x, a)} />
          ))}
        </ul>
      )}
      {list && (
        <More screen="conflicts-auto" title={t('ez.cfxAuto', { n: auto.length })}>
          {auto.length === 0 ? (
            <p className="ez-sub">{t('cfx.noneAuto')}</p>
          ) : (
            <ul className="ez-auto-list">
              {auto.slice(0, 30).map((c) => (
                <AutoConflictRow key={c.id} c={c} now={now} busy={busy} onAction={(x, a) => void act(x, a)} />
              ))}
            </ul>
          )}
          {scannedAt && <p className="ez-dim">{t('cfx.lastScan', { t: relTime(scannedAt, now) })}</p>}
        </More>
      )}
    </Modal>
  );
}
