import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { HarnessBudget } from '@oma/shared';
import { useStore } from '../store.ts';
import { officeHasApi } from '../control.ts';
import { ApiError, postOfficeGoal } from '../api.ts';
import { t } from '../i18n/index.ts';
import { Modal } from './RepoActions.tsx';
import { HarnessDialog } from './HarnessDialog.tsx';
import { NotRepoText, useNotRepo } from './NotRepo.tsx';

/** 입력칸 예시 문장이 바뀌는 간격 (brief-27 §3-1) */
export const EXAMPLE_ROTATE_MS = 3000;

const EXAMPLES = ['as.ex1', 'as.ex2', 'as.ex3'] as const;
const CHIPS = [
  { label: 'as.chipFeature', text: 'as.chipFeatureText' },
  { label: 'as.chipBug', text: 'as.chipBugText' },
  { label: 'as.chipDocs', text: 'as.chipDocsText' },
] as const;

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** 설정 줄의 비용: 오늘 남은 하루 예산 (서버가 실제로 막는 한도). 예산이 없으면 null (= 정하지 않음). 작업별 한도는 아직 없다 */
export function costCap(budget: HarnessBudget | undefined): number | null {
  if (!budget || budget.limitUsd === null) return null;
  return Math.max(0, budget.limitUsd - budget.todayUsd);
}

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/**
 * 일 맡기기 창 v3 (brief-27 §3-1): 입력만 하고 맡기기. 결정할 것이 없고, 설정은 펼쳐야 보인다.
 * 하네스가 없는 프로젝트면 창 대신 "아직 하네스가 없어요" 안내(하네스 켜기 / 나중에).
 * ⌘↵ / Ctrl+↵ = 맡기기. 비어 있으면 맡기기를 눌러도 입력칸에 포커스만 간다.
 */
export function AssignDialog() {
  const officeId = useStore((s) => s.assignFor);
  const close = useStore((s) => s.closeAssign);
  const [setupFor, setSetupFor] = useState<string | null>(null);
  if (setupFor) return <HarnessDialog officeId={setupFor} onClose={() => setSetupFor(null)} />;
  if (!officeId) return null;
  return (
    <AssignBox
      key={officeId}
      officeId={officeId}
      onClose={close}
      onSetup={() => {
        close();
        setSetupFor(officeId);
      }}
    />
  );
}

function AssignBox({ officeId, onClose, onSetup }: { officeId: string; onClose: () => void; onSetup: () => void }) {
  const runtime = useStore((s) => s.runtimes[officeId]);
  const connected = useStore((s) => s.connected);
  // the daily budget counts API-key spend only — no API-key agent here = no cost line (dev3-39)
  const api = useStore((s) => officeHasApi(s.agents, officeId));
  const [goal, setGoal] = useState('');
  const [ex, setEx] = useState(0);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  // no harness yet: a folder that can't hold one gets the reason, not a "Set up" button that dead-ends (dev3-45)
  const notRepo = useNotRepo(officeId, !runtime);

  // 예시 문장은 3초마다 바뀐다. 쓰기 시작하면 멈춘다
  useEffect(() => {
    if (goal) return;
    const id = setInterval(() => setEx((i) => (i + 1) % EXAMPLES.length), EXAMPLE_ROTATE_MS);
    return () => clearInterval(id);
  }, [goal]);

  if (!runtime && notRepo.info)
    return (
      <Modal title={t('tg.notRepoTitle')} onClose={onClose} className="assign-dlg">
        <div className="not-repo">
          <NotRepoText info={notRepo.info} />
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('common.close')}
          </button>
          <button type="button" className="btn primary" disabled={notRepo.checking} onClick={notRepo.recheck}>
            {notRepo.checking ? t('hd.checking') : t('hd.recheck')}
          </button>
        </footer>
      </Modal>
    );
  if (!runtime)
    return (
      <Modal title={t('as.noneTitle')} onClose={onClose} className="assign-dlg">
        <p className="modal-summary">{t('as.noneBody')}</p>
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('as.later')}
          </button>
          <button type="button" className="btn primary" disabled={notRepo.loading} onClick={onSetup}>
            {t('as.setup')}
          </button>
        </footer>
      </Modal>
    );

  const off = !connected ? t('keys.noServer') : runtime.state === 'locked' ? t('tg.lockedBanner', { pid: runtime.lockedBy?.pid ?? '?', host: runtime.lockedBy?.host ?? '?' }) : undefined;
  const cap = costCap(runtime.budget);
  const capText = cap === null ? t('as.costNone') : t('as.costMax', { usd: money(cap) });

  const submit = async () => {
    const text = goal.trim();
    if (!text) {
      input.current?.focus();
      return;
    }
    if (sending || off) return;
    setSending(true);
    setError(undefined);
    try {
      const r = await postOfficeGoal(officeId, text);
      // the default planner doesn't split anything: don't say the Master did (qa-23 N4)
      // qa-27 B2: only say the Master splits it when a plan task went to the Master; otherwise it went as it is
      const planning = r.tasks.some((x) => x.kind === 'plan');
      const split = !planning && r.planner !== 'noop' && r.tasks.length > 1;
      useStore.getState().notify(planning ? t('as.sent', { n: 0 }) : split ? t('as.sent', { n: r.tasks.length }) : t('as.sentDirect', { n: r.tasks.length }));
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? t('tg.sendFailed', { error: e.message }) : t('keys.noServer'));
      setSending(false);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <Modal title={t('as.title')} onClose={onClose} className="assign-dlg">
      <div onKeyDown={onKey} className="assign-body">
        <p className="assign-sub">{t('as.sub')}</p>
        <textarea
          ref={input}
          className="input assign-input"
          value={goal}
          placeholder={t(EXAMPLES[ex]!)}
          aria-label={t('as.title')}
          onChange={(e) => setGoal(e.target.value)}
        />
        <div className="assign-ex" role="group" aria-label={t('as.examples')}>
          <span className="assign-ex-label" aria-hidden>
            {t('as.examples')}
          </span>
          {CHIPS.map((c) => (
            <button
              key={c.label}
              type="button"
              className="assign-chip"
              onClick={() => {
                setGoal(t(c.text));
                input.current?.focus();
              }}
            >
              {t(c.label)}
            </button>
          ))}
        </div>
        <p className="assign-next">
          <span className="assign-next-tile" aria-hidden>
            …
          </span>
          {runtime.planner === 'noop' ? (
            <span>
              {t('as.nextDirect')}
              <b>{t('as.nextAsk')}</b>
            </span>
          ) : (
            <span>
              {t('as.nextA')}
              <b>{t('as.nextLead')}</b>
              {t('as.nextB')}
              <b>{t('as.nextAsk')}</b>
            </span>
          )}
        </p>
        <button type="button" className="assign-sum" aria-expanded={open} aria-controls="assign-adv" onClick={() => setOpen((o) => !o)}>
          <span className="assign-sum-label">{t('as.settings')}</span>
          <span className="assign-sum-value">{api ? t('as.summary', { cost: capText }) : t('as.summaryNoCost')}</span>
          <span className="assign-sum-chev" aria-hidden>
            ›
          </span>
        </button>
        {open && (
          <dl id="assign-adv" className="assign-adv">
            <div>
              <dt>{t('as.who')}</dt>
              <dd>
                <span className="assign-val">{t('as.whoTeam')}</span>
              </dd>
            </div>
            {api && (
              <div>
                <dt>{t('as.cost')}</dt>
                <dd>
                  <span className="assign-val">{cap === null ? t('as.costNoneShort') : money(cap)}</span>
                  <span className="assign-help">{cap === null ? t('as.costNoneHelp') : t('as.costHelp', { usd: money(cap) })}</span>
                </dd>
              </div>
            )}
            <div>
              <dt>{t('as.approve')}</dt>
              <dd>
                <span className="assign-val ro">
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" shapeRendering="crispEdges" aria-hidden>
                    <path d="M5 2h6v1h1v4h1v7H3V7h1V3h1zm1 2v3h4V4zM7 9h2v3H7z" />
                  </svg>
                  merge · push
                </span>
                <span className="assign-help">{t('as.approveHelp')}</span>
              </dd>
            </div>
          </dl>
        )}
        {(error || off) && (
          <p className="note err-text" role="alert">
            {error ?? off}
          </p>
        )}
        <footer className="modal-foot">
          <button type="button" className="btn quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary assign-go" disabled={sending || !!off} onClick={() => void submit()}>
            {sending ? t('tg.sending') : t('as.go')}
            <kbd aria-hidden>{isMac() ? '⌘↵' : 'Ctrl ↵'}</kbd>
          </button>
        </footer>
      </div>
    </Modal>
  );
}
