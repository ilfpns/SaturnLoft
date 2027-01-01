import { useCallback, useEffect, useState } from 'react';
import type { AutoStartAgent, AutoStartPlace, AutoStartPlan, AutoStartStatus } from '@oma/shared';
import { cancelAutoStart, confirmAgentReady, conflictAction, fetchAutoStart, focusAgentPane, planAutoStart, runAutoStart } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { More, Notice } from '../components/ui.tsx';
import { labels, msgText, t } from '../i18n/index.ts';
import { barAgents, inProgress, shouldOffer } from './autoStartModel.ts';
import { teamChangeText, teamWeakerList } from './TeamReconnect.tsx';

/**
 * 빠진 역할 자동 시작 (dev2-20, D49): 상태 읽기, 팀 에이전트 띠, 확인 창.
 * 확인 창은 만들 탭·pane, 이름, 종류, 명령, 승인 모드를 그대로 보여 준다. 폴더 신뢰 화면은 사용자가 직접 승인한다.
 */

type Toast = (text: string, kind: 'ok' | 'warn' | 'err') => void;

/** 자동 시작 상태. active인 동안 몇 초마다 다시 읽는다 (띄우는 중이면 더 자주) */
export function useAutoStart(officeId: string | undefined, active: boolean): [AutoStartStatus | null, () => void] {
  const [status, setStatus] = useState<AutoStartStatus | null>(null);
  const load = useCallback(() => {
    if (!officeId) return;
    fetchAutoStart(officeId)
      .then(setStatus)
      .catch(() => setStatus(null));
  }, [officeId]);
  const busy = inProgress(status).length > 0 || !!status?.starting;
  useEffect(() => {
    setStatus(null);
  }, [officeId]);
  useEffect(() => {
    if (!active && !busy) return;
    load();
    const id = setInterval(load, busy ? 2000 : 5000);
    return () => clearInterval(id);
  }, [load, active, busy]);
  return [status, load];
}

const STATE_LABEL: Record<AutoStartAgent['state'], string> = labels({
  starting: 'auto.st.starting',
  'trust-pending': 'auto.st.trust',
  handshake: 'auto.st.handshake',
  connected: 'auto.st.connected',
  failed: 'auto.st.failed',
});

const PLACE_LABEL: Record<AutoStartPlace, string> = labels({ tab: 'auto.place.tab', right: 'auto.place.right', below: 'auto.place.below' });

/** herdr에서 그 pane으로 (실패하면 어디로 가면 되는지 알려 준다) */
export async function openPane(officeId: string, agent: string, onToast: Toast): Promise<void> {
  try {
    await focusAgentPane(officeId, agent);
  } catch (e) {
    onToast(t('auto.focusFailed', { error: (e as Error).message }), 'warn');
  }
}

/** "에이전트 준비됨": 그 pane이 신뢰 화면을 지났다고 사용자가 확인 → 서버가 핸드셰이크를 보낸다 */
async function markReady(officeId: string, agent: string, onToast: Toast, onChanged: () => void): Promise<void> {
  try {
    await confirmAgentReady(officeId, agent);
  } catch (e) {
    onToast(t('auto.readyFailed', { error: (e as Error).message }), 'warn');
  }
  onChanged();
}

/** 실패한 줄의 "다시 시도": 그 역할만 다시 띄운다 (N2) */
async function retry(officeId: string, role: string, onToast: Toast, onChanged: () => void): Promise<void> {
  try {
    await runAutoStart(officeId, false, [role]);
  } catch (e) {
    onToast(t('auto.startFailed', { error: (e as Error).message }), 'warn');
  }
  onChanged();
}

/** trust-pending 줄의 글: 화면이 사람 할 일을 보여 주면 그 이유 (M1), Codex 클릭 대기, 그 밖엔 신뢰 대기 */
function pendingLabel(a: AutoStartAgent): string {
  if (a.need) return msgText(a.messageMsg, a.message ?? STATE_LABEL['trust-pending']);
  if (a.messageMsg?.code === 'auto.checkingScreen') return msgText(a.messageMsg, STATE_LABEL['trust-pending']);
  return a.confirm ? t('auto.st.confirm') : STATE_LABEL['trust-pending'];
}

/** 작업 화면 위 "팀 에이전트" 띠: 띄우는 중·신뢰 대기·연결 확인·연결됨, 그리고 (동의 전이면) 띄우기 권유 */
export function AutoStartBar({ officeId, status, now, onOffer, onToast, onChanged }: { officeId: string; status: AutoStartStatus | null; now: number; onOffer: () => void; onToast: Toast; onChanged?: () => void }) {
  const list = barAgents(status, now);
  const [readying, setReadying] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const offer = shouldOffer(status);
  if (!list.length && !offer) return null;
  const changed = () => onChanged?.();
  // dev3-54 (qa-33 B1): with a team change pending, say what is newly allowed before offering to start
  const offerSub = offer ? [status!.needed.join(', '), status!.team?.state === 'changed' ? t('rc.changedWeaker', { list: teamWeakerList(status!.team.changes) }) : ''].filter(Boolean).join(' · ') : '';
  return (
    <div className="autostart-bar" role="status" aria-label={t('auto.barTitle')}>
      {status?.starting && (
        <div className="autostart-starting">
          <span className="muted small">{t('auto.startingNow')}</span>
          <button
            className="btn sm"
            type="button"
            disabled={cancelling}
            onClick={() => {
              setCancelling(true);
              void cancelAutoStart(officeId)
                .catch((e: Error) => onToast(t('auto.cancelFailed', { error: e.message }), 'warn'))
                .finally(() => {
                  setCancelling(false);
                  changed();
                });
            }}
          >
            {t('common.cancel')}
          </button>
        </div>
      )}
      {offer && (
        <Notice
          tone="wait"
          title={t('auto.offer', { n: status!.needed.length })}
          sub={offerSub}
          action={
            <button className="btn sm primary" type="button" onClick={onOffer}>
              {status!.needed.length === 1 ? t('auto.startRole', { role: status!.needed[0]! }) : t('auto.startTeam')}
            </button>
          }
        />
      )}
      {list.length > 0 && (
        <ul className="autostart-list">
          {list.map((a) => (
            <li key={a.agent} className={`autostart-row ${a.state}`}>
              <span className="mono-sm">{a.agent}</span>
              <span className={a.state === 'trust-pending' ? 'warn-text' : a.state === 'failed' ? 'err-text' : a.state === 'connected' ? 'ok-text' : 'muted'}>
                {a.state === 'failed' ? msgText(a.messageMsg, a.message ?? STATE_LABEL.failed) : a.state === 'trust-pending' ? pendingLabel(a) : STATE_LABEL[a.state]}
              </span>
              {a.state === 'failed' && (
                <button
                  className="btn sm"
                  type="button"
                  disabled={retrying === a.role || !!status?.starting}
                  onClick={() => {
                    setRetrying(a.role);
                    void retry(officeId, a.role, onToast, changed).finally(() => setRetrying(null));
                  }}
                >
                  {t('auto.retry')}
                </button>
              )}
              {(a.state === 'trust-pending' || (a.state === 'failed' && a.paneId)) && (
                <button className="btn sm term-act" type="button" onClick={() => void openPane(officeId, a.agent, onToast)}>
                  {t('auto.openPane')}
                </button>
              )}
              {a.state === 'trust-pending' && a.confirm && (
                <button
                  className="btn sm primary"
                  type="button"
                  disabled={readying === a.agent}
                  onClick={() => {
                    setReadying(a.agent);
                    void markReady(officeId, a.agent, onToast, () => onChanged?.()).finally(() => setReadying(null));
                  }}
                >
                  {t('auto.ready')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Where the terminals go (D26: the first pane on the left, the rest stacked on the right). Says "the Master on the left"
 * only when the Master is really the first one started (qa-24 C2)
 */
export function layoutText(plan: Pick<AutoStartPlan, 'tab' | 'cwd' | 'items'>): string {
  const args = { tab: plan.tab.label, cwd: plan.cwd };
  if (plan.tab.exists) return t('auto.dlgSplit', args);
  const [first] = plan.items;
  if (!first || plan.items.length === 1) return t('auto.dlgNewTabOne', args);
  return first.orchestrator ? t('auto.dlgNewTab', args) : t('auto.dlgNewTabFirst', { ...args, agent: first.agent });
}

/** 확인 창: 무엇을 만들고 무엇을 실행하는지 그대로 보여 준 뒤에만 띄운다 */
export function AutoStartDialog({ officeId, onClose, onStarted, onToast }: { officeId: string; onClose: () => void; onStarted: (s: AutoStartStatus) => void; onToast: Toast }) {
  const [plan, setPlan] = useState<AutoStartPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    planAutoStart(officeId)
      .then((p) => alive && setPlan(p))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [officeId]);
  const start = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      // dev3-54 (qa-33 B1): a role with new permissions starts only together with approving that change (shown above)
      const s = await runAutoStart(officeId, always, undefined, !!plan.teamPending);
      onToast(t('auto.started', { n: plan.items.length }), 'ok');
      onStarted(s);
      onClose();
    } catch (e) {
      setError(t('auto.startFailed', { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const blocked = !plan || plan.blockers.length > 0 || plan.items.length === 0;
  return (
    <Modal title={t('auto.dlgTitle')} onClose={onClose}>
      {!plan && !error && <p className="modal-summary">{t('common.reading')}</p>}
      {error && <p className="note err-text">{plan ? error : t('auto.planFailed', { error })}</p>}
      {plan && (
        <>
          {plan.items.length === 0 ? (
            <p className="modal-summary">{t('auto.none')}</p>
          ) : (
            <>
              {/* onb-3 U8: plain words first — how many windows, and the one thing to press there */}
              <p className="modal-summary">{t('auto.startLead', { n: plan.items.length })}</p>
              {/* dev3-54 (qa-33 B1): what the approved team didn't allow yet — opening these approves that change (D78) */}
              {plan.teamPending?.team.state === 'changed' && (
                <div className="rt-warn cr-card autostart-team">
                  <p className="cr-line">
                    <b>{t('auto.teamPendingTitle')}</b>: <span className="cr-weaker">{t('rc.changedWeaker', { list: teamWeakerList(plan.teamPending.team.changes) })}</span>
                  </p>
                  <ul className="cr-list">
                    {plan.teamPending.team.changes
                      .filter((c) => c.weaker)
                      .map((c, i) => (
                        <li key={i} className="weaker">
                          {teamChangeText(c)}
                        </li>
                      ))}
                  </ul>
                </div>
              )}
              <ul className="ez-stack autostart-plan">
                {plan.items.map((i) => (
                  <li key={i.agent} className="ez-card">
                    <div className="ez-row ez-wrap">
                      <b className="mono-sm">{i.agent}</b>
                      <span className="ez-chip">{i.kind === 'codex' ? 'Codex' : 'Claude'}</span>
                      {i.orchestrator && <span className="ez-chip">{t('auto.lead')}</span>}
                    </div>
                    {i.kind === 'codex' && <div className="small warn-text">{t('auto.codexReady')}</div>}
                  </li>
                ))}
              </ul>
              <More screen="autostart-details" title={t('gi.details')}>
                <p className="note small">{layoutText(plan)}</p>
                {plan.items.map((i) => (
                  <div key={i.agent} className="autostart-detail">
                    <div className="ez-dim small">
                      <b className="mono-sm">{i.agent}</b> · {PLACE_LABEL[i.place]}
                      {i.permissionMode && (
                        <>
                          {' '}
                          · {t('roles.permMode')} <code>{i.permissionMode}</code>: {t('auto.permNormal')}
                        </>
                      )}
                    </div>
                    <pre className="modal-pre role-cmd">{msgText(i.commandMsg, i.command)}</pre>
                  </div>
                ))}
                <p className="note small muted">{t('auto.trustNote')}</p>
              </More>
            </>
          )}
          {plan.deferred.length > 0 && <p className="note small muted">{t('auto.deferred', { max: plan.maxPanes, list: plan.deferred.join(', ') })}</p>}
          {plan.blockers.length > 0 && (
            <div className="note err-text">
              {t('roles.blockers')}
              <ul className="role-issues">
                {plan.blockers.map((b, i) => (
                  <li key={i}>{msgText(plan.blockersMsg?.[i], b)}</li>
                ))}
              </ul>
              {/* qa-23 M7: what you can do right here (accept the risk / switch the role to Claude), not only the reason */}
              {plan.blockerActions?.map((c) => (
                <div key={c.conflictId} className="autostart-fix">
                  {c.code && <span className="ez-chip">{c.code}</span>}
                  {c.actions.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="btn sm"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        void conflictAction(c.conflictId, a.id)
                          .then(() => planAutoStart(officeId).then(setPlan))
                          .catch((e: Error) => setError(t('auto.fixFailed', { error: e.message })))
                          .finally(() => setBusy(false));
                      }}
                    >
                      {msgText(a.labelMsg, a.label)}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          <label className="hx-check">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} disabled={blocked} />
            <span>{t('auto.always')}</span>
          </label>
        </>
      )}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          {t('auto.later')}
        </button>
        <button type="button" className="btn primary" onClick={() => void start()} disabled={busy || blocked}>
          {busy ? t('roles.starting') : plan?.teamPending ? t('auto.approveStart') : t('auto.start')}
        </button>
      </footer>
    </Modal>
  );
}
