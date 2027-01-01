import { useEffect, useRef, useState } from 'react';
import type { HarnessInitResult, HarnessLang, HarnessRoleSet, HarnessStatus, PrefixCheck, RoleIssue } from '@oma/shared';
import { checkHarnessPrefix, fetchHarness, initHarness } from '../api.ts';
import { advancedSummary, DEFAULT_ROLE_SET, LANG_OPTIONS, parseBudget, permSummary, presetPreview, teamLabels, TEAM_PRESETS, WIZARD_STEPS } from '../harness.ts';
import { More } from './ui.tsx';
import { Modal } from './RepoActions.tsx';
import { getLang, msgText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { HerdrRequirement, herdrState, useHerdrCheck } from './HerdrStatus.tsx';
import { useStore } from '../store.ts';
import { noteHarnessStatus, NotRepoText } from './NotRepo.tsx';
import { GitInitOffer } from './GitInit.tsx';
import { useOfficeRoles } from '../officeRoles.ts';
import { startLead } from '../universe/leadRole.ts';

/**
 * 오피스 하네스 (H1): 아직 `.oma/`가 없으면 3단계 설정 (소개·herdr 확인 → 팀 고르기 → 확인, brief-10 §3-11) → 만든 파일 목록, 있으면 읽기 전용 역할 목록.
 * 역할 편집·pane 띄우기는 이후 단계(H6)에서.
 */
export function HarnessDialog({ officeId, onClose, onFirstTask }: { officeId: string; onClose: () => void; onFirstTask?: () => void }) {
  const [status, setStatus] = useState<HarnessStatus>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<HarnessInitResult>();
  // "Check again" on the not-repo view re-reads the status (the hint says "then check again")
  const [seq, setSeq] = useState(0);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let live = true;
    fetchHarness(officeId)
      .then(
        (s) => {
          // keep the Assign dialog / Getting started answer in step (no extra request)
          noteHarnessStatus(officeId, s);
          if (live) setStatus(s);
        },
        (e: Error) => live && setError(e.message),
      )
      .finally(() => live && setChecking(false));
    return () => {
      live = false;
    };
  }, [officeId, seq]);

  if (error)
    return (
      <Modal title={t('rp.harness')} onClose={onClose}>
        <p className="note err-text">{t('hx.loadFailed', { error })}</p>
      </Modal>
    );
  if (!status)
    return (
      <Modal title={t('rp.harness')} onClose={onClose}>
        <p className="note">{t('common.loading')}</p>
      </Modal>
    );
  // qa-25 N2: not a git repository root → the reason and the next step, not a wizard that can't finish
  if (status.notRepo)
    return (
      <Modal title={t('rp.harness')} onClose={onClose}>
        <div className="not-repo">
          <h3>{t('tg.notRepoTitle')}</h3>
          <GitInitOffer officeId={officeId} info={status} onNext={() => setSeq((n) => n + 1)} />
        </div>
        <footer className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={checking}
            onClick={() => {
              setChecking(true);
              setSeq((n) => n + 1);
            }}
          >
            {checking ? t('hd.checking') : t('hd.recheck')}
          </button>
        </footer>
      </Modal>
    );
  // onb-3 U9/U11: the last screen ends with "Hand off the first job" — back to the hand-off the user started from (or open it)
  const firstTask =
    onFirstTask ??
    (() => {
      onClose();
      useStore.getState().openAssign(officeId);
    });
  if (result) return <InitDone officeId={officeId} result={result} onRoles={() => (setStatus(result.status), setResult(undefined))} onClose={onClose} onFirstTask={firstTask} />;
  if (!status.initialized) return <Onboarding officeId={officeId} status={status} onDone={setResult} onClose={onClose} />;
  return <RoleList officeId={officeId} status={status} onClose={onClose} />;
}

// ─── 온보딩 ─────────────────────────────────────────────────

function Onboarding({ officeId, status, onDone, onClose }: { officeId: string; status: HarnessStatus; onDone: (r: HarnessInitResult) => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  // 자동 기본값: 언어 = 앱 언어, 이름 = 폴더 이름(서버 제안), 테스트 = package.json 감지, 예산 = 없음
  const [lang, setLang] = useState<HarnessLang>({ user: getLang(), worker: 'en' });
  const [prefix, setPrefix] = useState(status.suggestedPrefix);
  const [prefixEdited, setPrefixEdited] = useState(false);
  const [check, setCheck] = useState<PrefixCheck & { for: string }>();
  const [testCommand, setTestCommand] = useState(status.suggestedTestCommand);
  const [budget, setBudget] = useState('');
  const [roleSet, setRoleSet] = useState<HarnessRoleSet>(DEFAULT_ROLE_SET);
  const [addExclude, setAddExclude] = useState(true);
  const [hooksConsent, setHooksConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const herdr = useHerdrCheck();
  // not installed, or installed but its server isn't running (qa-23 M2): the check fails honestly → "Set up anyway" / "Check again"
  const herdrMissing = herdr.check?.installed === false || herdrState(herdr.check) === 'stopped';
  // onb-3 U3: someone setting up their very first team doesn't get "continue without herdr" (it can't run anything yet)
  const firstTeam = useStore((s) => Object.keys(s.runtimes).length === 0);
  // qa-22 N1: focus goes into the wizard on open (the step heading) and onto the new step's first control after each
  // step change — the button that was pressed unmounts, so focus would fall to <body>. Runs after Modal's own focus
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const first = step === 0 ? el.querySelector<HTMLElement>('h3') : el.querySelector<HTMLElement>(':is(input, select, textarea, button):not(:disabled)');
    (first ?? el).focus();
  }, [step]);

  // 접두사 중복 검사 (입력이 멈추면)
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      checkHarnessPrefix(officeId, prefix).then(
        (c) => live && setCheck({ ...c, for: prefix }),
        (e: Error) => live && setCheck({ ok: false, error: e.message, suggestion: prefix, for: prefix }),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [officeId, prefix]);
  // 직접 고치지 않은 기본 이름이 이미 쓰이고 있으면 서버 추천으로 바꾼다 (고급 설정을 열지 않아도 진행되게)
  useEffect(() => {
    if (!prefixEdited && check?.for === prefix && !check.ok && check.suggestion && check.suggestion !== prefix) setPrefix(check.suggestion);
  }, [check, prefix, prefixEdited]);

  const budgetValue = parseBudget(budget);
  const prefixReady = check?.for === prefix && check.ok;
  const canNext = step === 1 ? prefixReady && budgetValue !== undefined : true;
  const last = step === WIZARD_STEPS.length - 1;
  const team = presetPreview(lang, roleSet);

  const submit = async () => {
    if (budgetValue === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      onDone(await initHarness(officeId, { prefix, prefixPinned: prefix !== status.suggestedPrefix, testCommand, dailyBudgetUsd: budgetValue, lang, roleSet, addExclude, hooksConsent }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('hx.startTitle')} onClose={onClose}>
      <div className="hx-progress" aria-label={t('hx.steps')} data-tip="team-setup">
        <div className="hx-bars" aria-hidden>
          {WIZARD_STEPS.map((s, i) => (
            <span key={s} className={i <= step ? 'on' : ''} />
          ))}
        </div>
        <ol className="hx-bar-labels">
          {WIZARD_STEPS.map((s, i) => (
            <li key={s} className={i === step ? 'on' : ''} aria-current={i === step ? 'step' : undefined}>
              {['①', '②', '③'][i]} {s}
            </li>
          ))}
        </ol>
      </div>

      <div ref={body} className="modal-form hx-body" key={step} tabIndex={-1}>
        {step === 0 && (
          <>
            <h3 className="hx-about-title" tabIndex={-1}>
              {t('hx.aboutTitle')}
            </h3>
            <p className="hx-about-body">{tRich('hx.aboutBody')}</p>
            <HerdrRequirement check={herdr.check} busy={herdr.busy} onRecheck={() => void herdr.recheck()} inlineRecheck={false} />
            {/* onb-3 U9: file names and folders only for developers */}
            <More screen="harness-about-details" title={t('gi.details')}>
              <p className="note small">{tRich('hx.intro')}</p>
            </More>
            <button
              type="button"
              className="link-btn hx-see-conn"
              onClick={() => {
                onClose();
                useStore.getState().setView('connections');
              }}
            >
              {t('cx.seeInConnections')}
            </button>
          </>
        )}

        {step === 1 && (
          <>
            <div className="hx-team" role="radiogroup" aria-label={t('hx.roleSet')}>
              {TEAM_PRESETS.map((p) => (
                <label key={p.id} className={`hx-team-card${roleSet === p.id ? ' on' : ''}`}>
                  <input type="radio" name="roleSet" className="sr-only" checked={roleSet === p.id} onChange={() => setRoleSet(p.id)} />
                  <span className="hx-team-check" aria-hidden>
                    {roleSet === p.id ? '✓' : ''}
                  </span>
                  <span className="ez-grow">
                    <b>{p.title}</b>
                    <span className="ez-sub">{p.body}</span>
                  </span>
                  {p.size > 0 && <span className="chip">{t('hx.people', { n: p.size })}</span>}
                </label>
              ))}
            </div>
            {!prefixReady && check?.for === prefix && (
              <p className="note err-text" role="alert">
                {check.error !== undefined ? msgText(check.errorMsg, check.error) : t('hx.prefixTaken', { by: check.takenBy ?? '' })} — {t('hx.fixInAdvanced')}
              </p>
            )}
            {budgetValue === undefined && (
              <p className="note err-text" role="alert">
                {t('hx.budgetInvalid')} — {t('hx.fixInAdvanced')}
              </p>
            )}
            <More screen="harness-advanced" title={`${t('hx.advanced')} — ${advancedSummary({ lang, prefix, testCommand, budget: budgetValue })}`}>
              <div className="modal-form hx-adv">
                <label>
                  {t('hx.userLang')}
                  <select className="input" value={lang.user} onChange={(e) => setLang({ ...lang, user: e.target.value })}>
                    {LANG_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('hx.workerLang')}
                  <select className="input" value={lang.worker} onChange={(e) => setLang({ ...lang, worker: e.target.value })}>
                    {LANG_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="note">{t('hx.workerLangNote')}</p>
                <label>
                  {t('hx.prefixLabel')}
                  <input
                    className="input mono-sm"
                    value={prefix}
                    onChange={(e) => {
                      setPrefixEdited(true);
                      setPrefix(e.target.value.trim());
                    }}
                    maxLength={12}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <p className="note">{t('hx.prefixHelp')}</p>
                <p className="note mono-sm">
                  {t('hx.eg')} {prefix || '…'}-master · {prefix || '…'}-dev · {prefix || '…'}-git
                </p>
                {check?.for !== prefix ? (
                  <p className="note">{t('common.checking')}</p>
                ) : check.ok ? (
                  <p className="note ok-text">✓ {t('hx.prefixOk')}</p>
                ) : (
                  <div className="note err-text">
                    {check.error !== undefined ? msgText(check.errorMsg, check.error) : t('hx.prefixTaken', { by: check.takenBy ?? '' })}{' '}
                    {check.suggestion !== prefix && (
                      <button type="button" className="btn sm" onClick={() => setPrefix(check.suggestion)}>
                        {t('hx.useSuggestion', { s: check.suggestion })}
                      </button>
                    )}
                  </div>
                )}
                <label>
                  {t('hx.testLabel')}
                  <input className="input mono-sm" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder={t('hx.testPh')} spellCheck={false} autoComplete="off" />
                </label>
                <p className="note">
                  {status.suggestedTestCommand ? t('hx.testFound', { cmd: status.suggestedTestCommand }) : t('hx.testNotFound')} {t('hx.testEmpty')}
                </p>
                <label title={t('hx.budgetApiOnly')}>
                  {t('hx.budgetLabel')}
                  <input className="input mono-sm" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={t('hx.budgetPh')} inputMode="decimal" autoComplete="off" aria-describedby="hx-budget-api" />
                </label>
                {budgetValue !== undefined && <p className="note">{budgetValue === null ? t('hx.budgetNone') : t('hx.budgetStop', { usd: budgetValue })}</p>}
                {/* dev3-39: the daily budget counts API-key spend only */}
                <p id="hx-budget-api" className="note small">
                  {t('hx.budgetApiOnly')}
                </p>
                <p className="note small">
                  {t('hx.folder')}{' '}
                  <span className="hx-path mono-sm" title={status.root}>
                    <bdi dir="ltr">{status.root}</bdi>
                  </span>
                </p>
              </div>
            </More>
          </>
        )}

        {step === 2 && (
          <>
            <h4 className="modal-sub">{t('hx.willCreate')}</h4>
            <ul className="hx-create">
              <li>{t('hx.createPlain')}</li>
              <li>{team.length ? t('hx.createRoles', { list: teamLabels(team.map((r) => r.name)) }) : t('hx.createNoRoles')}</li>
              <li>{advancedSummary({ lang, prefix, testCommand, budget: budgetValue })}</li>
            </ul>
            <label className="hx-check">
              <input type="checkbox" checked={addExclude} onChange={(e) => setAddExclude(e.target.checked)} />
              <span>
                {tRich('hx.exclude')}
                <br />
                <span className="muted small">{t('hx.excludeNote')}</span>
              </span>
            </label>
            <label className="hx-check">
              <input type="checkbox" checked={hooksConsent} onChange={(e) => setHooksConsent(e.target.checked)} />
              <span>
                {tRich('hx.hooks')}
                <br />
                <span className="muted small">{t('hx.hooksNote')}</span>
              </span>
            </label>
            <More screen="harness-create-details" title={t('gi.details')}>
              <ul className="hx-create small">
                <li>{tRich('hx.createFolder')}</li>
                {team.length > 0 && <li className="mono-sm">{team.map((r) => `${prefix}-${r.name}`).join(', ')}</li>}
                <li>
                  {t('hx.excludeDetail')} <span className="mono-sm">.git/info/exclude</span>
                </li>
                <li>
                  {t('hx.hooksDetail')} <span className="mono-sm">.claude/settings.local.json</span>
                </li>
              </ul>
            </More>
          </>
        )}
      </div>

      {error && <p className="note err-text">{t('hx.createFailed', { error })}</p>}
      {/* 버튼 줄은 오른쪽 정렬, 모달이 길어지면 아래에 붙어 있다 (fix-2 P1-4) */}
      <footer className="modal-foot hx-foot">
        {step === 0 && herdrMissing && !firstTeam && <p className="hx-foot-note">{t('hx.setupAnywayNote')}</p>}
        <div className="hx-foot-btns">
          {step > 0 ? (
            <button type="button" className="btn ghost" onClick={() => setStep(step - 1)} disabled={busy}>
              {t('hx.prev')}
            </button>
          ) : (
            <button type="button" className="btn ghost" onClick={onClose}>
              {t('common.cancel')}
            </button>
          )}
          {last ? (
            <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy || !prefixReady || budgetValue === undefined}>
              {busy ? t('common.creating') : t('common.create')}
            </button>
          ) : step === 0 && herdrMissing ? (
            <>
              {!firstTeam && (
                <button type="button" className="btn" onClick={() => setStep(1)}>
                  {t('hx.setupAnyway')}
                </button>
              )}
              <button type="button" className="btn primary" onClick={() => void herdr.recheck()} disabled={herdr.busy}>
                {herdr.busy ? t('hd.checking') : t('hd.recheck')}
              </button>
            </>
          ) : (
            <button type="button" className="btn primary" onClick={() => setStep(step + 1)} disabled={!canNext}>
              {t('hx.next')}
            </button>
          )}
        </div>
      </footer>
    </Modal>
  );
}

/** qa-38 B2 (dev2-56): the wizard's last step starts Master, so the first goal can talk to it right away */
export type LeadStart = 'starting' | 'started' | 'trust' | { failed: string } | undefined;

export function leadStartText(s: LeadStart): { text: string; warn: boolean } | undefined {
  if (!s) return undefined;
  if (s === 'starting') return { text: t('mc.starting'), warn: false };
  if (s === 'started') return { text: t('hx.leadStarted'), warn: false };
  if (s === 'trust') return { text: t('roles.trustPending'), warn: true };
  return { text: t('hx.leadFailed', { error: s.failed }), warn: true };
}

function InitDone({ officeId, result, onRoles, onClose, onFirstTask }: { officeId: string; result: HarnessInitResult; onRoles: () => void; onClose: () => void; onFirstTask: () => void }) {
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => go.current?.focus(), []);
  const [lead, setLead] = useState<LeadStart>();
  const asked = useRef(false);
  // without a running herdr there's nothing to start (the wizard's "set up anyway" path)
  const herdr = useHerdrCheck();
  const herdrOk = !!herdr.check && herdr.check.installed !== false && herdrState(herdr.check) !== 'stopped';
  useEffect(() => {
    if (asked.current || !herdrOk) return;
    asked.current = true;
    setLead('starting');
    startLead(officeId).then(
      (r) => setLead(!r ? undefined : r.state === 'trust-pending' ? 'trust' : 'started'),
      (e: Error) => setLead({ failed: e.message }),
    );
  }, [officeId, herdrOk]);
  const note = leadStartText(lead);
  return (
    <Modal title={t('hx.ready')} onClose={onClose}>
      <p className="modal-summary">{t('hx.readyNext')}</p>
      {note && <p className={`note small${note.warn ? ' warn' : ''}`} role="status">{note.text}</p>}
      {/* onb-3 U9: the file list is for developers */}
      <More screen="harness-done-details" title={t('gi.details')}>
        <p className="note small">{t('hx.created')}</p>
        <ul className="modal-list mono-sm">
          {result.created.map((f) => (
            <li key={f}>+ {f}</li>
          ))}
        </ul>
        {result.skipped.length > 0 && (
          <>
            <h4 className="modal-sub">{t('hx.skipped')}</h4>
            <ul className="modal-list mono-sm">
              {result.skipped.map((f) => (
                <li key={f}>= {f}</li>
              ))}
            </ul>
          </>
        )}
      </More>
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t('common.close')}
        </button>
        <button type="button" className="btn" onClick={onRoles}>
          {t('hx.viewRoles')}
        </button>
        <button ref={go} type="button" className="btn primary" onClick={onFirstTask}>
          {t('hx.firstTask')}
        </button>
      </footer>
    </Modal>
  );
}

// ─── 역할 목록 (읽기 전용) ─────────────────────────────────────

function Issues({ issues }: { issues: RoleIssue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="hx-issues">
      {issues.map((i, n) => (
        <li key={n} className={i.severity === 'error' ? 'err-text' : 'warn-text'}>
          {i.severity === 'error' ? '✕' : '!'} {i.field && <span className="mono-sm">{i.field}: </span>}
          {msgText(i.messageMsg, i.message)}
        </li>
      ))}
    </ul>
  );
}

function RoleList({ officeId, status, onClose }: { officeId: string; status: HarnessStatus; onClose: () => void }) {
  const c = status.config;
  // dev3-47: which pane runs each role now, its state, and today's finished / failed Tasks
  const live = useOfficeRoles(officeId);
  const tasks = useStore((s) => s.tasks);
  const today = new Date().toDateString();
  const todayOf = (role: string) => {
    const mine = tasks.filter((x) => x.office === officeId && x.role === role && x.endedAt && new Date(x.endedAt).toDateString() === today);
    return { done: mine.filter((x) => x.status === 'done').length, failed: mine.filter((x) => x.status === 'failed').length };
  };
  return (
    <Modal title={t('tb.harnessSettings')} onClose={onClose}>
      {status.configError && <p className="note err-text">{t('hx.configError', { error: msgText(status.configErrorMsg, status.configError) })}</p>}
      {c && (
        <div className="repo-chips">
          <span className="chip mono-sm">{t('hx.chipPrefix', { p: c.prefix })}</span>
          <span className="chip mono-sm">{t('hx.chipTest', { cmd: c.testCommand || t('hx.gitNone') })}</span>
          <span className="chip" title={t('hx.budgetApiOnly')}>
            {c.dailyBudgetUsd == null ? t('hx.noBudgetLimit') : t('hx.perDay', { usd: c.dailyBudgetUsd })}
          </span>
          <span className="chip">
            {t('hx.chipLang', { user: c.lang.user, worker: c.lang.worker })}
          </span>
          <span className={`chip ${status.excludeRegistered ? '' : 'chip-warn'}`}>{status.excludeRegistered ? t('hx.excludeOn') : t('hx.excludeOff')}</span>
        </div>
      )}
      <Issues issues={status.officeIssues} />
      {status.roles.length === 0 ? (
        <p className="note">{t('hx.noRoles')}</p>
      ) : (
        <table className="hx-table">
          <thead>
            <tr>
              <th>{t('hx.role')}</th>
              <th>{t('hx.kind')}</th>
              <th>{t('hx.perms')}</th>
              <th>{t('roles.runner')}</th>
              <th>{t('hx.stepLang')}</th>
              <th>{t('hx.runningNow')}</th>
            </tr>
          </thead>
          <tbody>
            {status.roles.map((f) => (
              <tr key={f.file} className={f.issues.some((i) => i.severity === 'error') ? 'hx-bad' : ''}>
                <td>
                  <div className="mono-sm">
                    {f.role ? `${c?.prefix ?? '?'}-${f.role.name}` : f.file}
                    {f.role?.orchestrator && <span className="pill ok hx-pill">{t('hx.orchestrator')}</span>}
                  </div>
                  <Issues issues={f.issues} />
                </td>
                <td>
                  {f.role?.kind ?? '—'}
                  {f.role?.model && <span className="muted small"> · {f.role.model}</span>}
                </td>
                <td>{f.role ? permSummary(f.role.permissions) : '—'}</td>
                <td className="mono-sm">{f.role ? (f.role.runner ?? 'auto') : '—'}</td>
                <td>{f.role?.lang ?? '—'}</td>
                <td className="hx-now">
                  {(() => {
                    if (!f.role) return '—';
                    const panes = live?.roles.find((r) => r.role?.name === f.role!.name)?.panes ?? [];
                    const d = todayOf(f.role.name);
                    return (
                      <>
                        {panes.length ? (
                          panes.map((p) => (
                            <div key={p.name} className="mono-sm">
                              {p.name} <span className="muted">· {p.status}</span>
                            </div>
                          ))
                        ) : (
                          <div className="muted small">{t('hx.notRunning')}</div>
                        )}
                        {(d.done > 0 || d.failed > 0) && <div className="muted small">{t('hx.today', { done: d.done, failed: d.failed })}</div>}
                      </>
                    );
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="note small">
        {t('hx.readOnlyAt')} <span className="mono-sm">{status.root}/.oma/roles/</span>
        {status.lock && (
          <>
            {' '}
            · {t('hx.lockPid', { pid: status.lock.pid })}
            {status.lock.stale ? ` (${t('hx.staleProc')})` : ''}
          </>
        )}
      </p>
      <footer className="modal-foot">
        <button type="button" className="btn primary" onClick={onClose}>
          {t('common.close')}
        </button>
      </footer>
    </Modal>
  );
}
