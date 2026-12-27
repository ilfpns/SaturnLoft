import { useEffect, useState } from 'react';
import type { HarnessInitResult, HarnessLang, HarnessRoleSet, HarnessStatus, PrefixCheck, RoleIssue } from '@oma/shared';
import { checkHarnessPrefix, fetchHarness, initHarness } from '../api.ts';
import { LANG_OPTIONS, ONBOARD_STEPS, parseBudget, permSummary, presetPreview } from '../harness.ts';
import { Modal } from './RepoActions.tsx';
import { getLang, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { HerdrRequirement, useHerdrCheck } from './HerdrStatus.tsx';

/**
 * 오피스 하네스 (H1): 아직 `.oma/`가 없으면 온보딩 7단계 (0 소개·herdr 확인 + 6단계) → 만든 파일 목록, 있으면 읽기 전용 역할 목록.
 * 역할 편집·pane 띄우기는 이후 단계(H6)에서.
 */
export function HarnessDialog({ officeId, onClose }: { officeId: string; onClose: () => void }) {
  const [status, setStatus] = useState<HarnessStatus>();
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<HarnessInitResult>();

  useEffect(() => {
    let live = true;
    fetchHarness(officeId).then(
      (s) => live && setStatus(s),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [officeId]);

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
  if (result) return <InitDone result={result} onRoles={() => (setStatus(result.status), setResult(undefined))} onClose={onClose} />;
  if (!status.initialized) return <Onboarding officeId={officeId} status={status} onDone={setResult} onClose={onClose} />;
  return <RoleList status={status} onClose={onClose} />;
}

// ─── 온보딩 ─────────────────────────────────────────────────

function Onboarding({ officeId, status, onDone, onClose }: { officeId: string; status: HarnessStatus; onDone: (r: HarnessInitResult) => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [lang, setLang] = useState<HarnessLang>({ user: getLang(), worker: 'en' });
  const [prefix, setPrefix] = useState(status.suggestedPrefix);
  const [check, setCheck] = useState<PrefixCheck & { for: string }>();
  const [testCommand, setTestCommand] = useState(status.suggestedTestCommand);
  const [budget, setBudget] = useState('');
  const [roleSet, setRoleSet] = useState<HarnessRoleSet>('preset');
  const [addExclude, setAddExclude] = useState(true);
  const [hooksConsent, setHooksConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const herdr = useHerdrCheck();
  const herdrMissing = herdr.check?.installed === false;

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

  const budgetValue = parseBudget(budget);
  const prefixReady = check?.for === prefix && check.ok;
  const canNext = step === 2 ? prefixReady : step === 4 ? budgetValue !== undefined : true;
  const last = step === ONBOARD_STEPS.length - 1;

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
      <ol className="hx-steps" aria-label={t('hx.steps')}>
        {ONBOARD_STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
            <span className="hx-step-n">{i}</span> {s}
          </li>
        ))}
      </ol>
      <div className="hx-intro">
        <p className="modal-summary small muted">{tRich('hx.intro')}</p>
        {/* one muted line; the start of a long path is cut (the repo name at the end stays), full path on hover */}
        <span className="hx-path mono-sm" title={status.root}>
          <bdi dir="ltr">{status.root}</bdi>
        </span>
      </div>

      <div className="modal-form hx-body" key={step}>
        {step === 0 && (
          <>
            <h3 className="hx-about-title">{t('hx.aboutTitle')}</h3>
            <p className="hx-about-body">{tRich('hx.aboutBody')}</p>
            <HerdrRequirement check={herdr.check} busy={herdr.busy} onRecheck={() => void herdr.recheck()} />
          </>
        )}

        {step === 1 && (
          <>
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
          </>
        )}

        {step === 2 && (
          <>
            <label>
              {t('hx.prefixLabel')}
              <input className="input mono-sm" value={prefix} onChange={(e) => setPrefix(e.target.value.trim())} maxLength={12} spellCheck={false} autoComplete="off" />
            </label>
            <p className="note">{t('hx.prefixHelp')}</p>
            <p className="note mono-sm">{t('hx.eg')} {prefix || '…'}-master · {prefix || '…'}-dev · {prefix || '…'}-git</p>
            {check?.for !== prefix ? (
              <p className="note">{t('common.checking')}</p>
            ) : check.ok ? (
              <p className="note ok-text">✓ {t('hx.prefixOk')}</p>
            ) : (
              <div className="note err-text">
                {check.error ?? t('hx.prefixTaken', { by: check.takenBy ?? '' })}{' '}
                {check.suggestion !== prefix && (
                  <button type="button" className="btn sm" onClick={() => setPrefix(check.suggestion)}>
                    {t('hx.useSuggestion', { s: check.suggestion })}
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {step === 3 && (
          <>
            <label>
              {t('hx.testLabel')}
              <input className="input mono-sm" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder={t('hx.testPh')} spellCheck={false} autoComplete="off" />
            </label>
            <p className="note">{status.suggestedTestCommand ? t('hx.testFound', { cmd: status.suggestedTestCommand }) : t('hx.testNotFound')} {t('hx.testEmpty')}</p>
          </>
        )}

        {step === 4 && (
          <>
            <label>
              {t('hx.budgetLabel')}
              <input className="input mono-sm" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder={t('hx.budgetPh')} inputMode="decimal" autoComplete="off" />
            </label>
            {budgetValue === undefined ? (
              <p className="note err-text">{t('hx.budgetInvalid')}</p>
            ) : (
              <p className="note">{budgetValue === null ? t('hx.budgetNone') : t('hx.budgetStop', { usd: budgetValue })}</p>
            )}
          </>
        )}

        {step === 5 && (
          <>
            <div className="hx-choice" role="radiogroup" aria-label={t('hx.roleSet')}>
              <label className={roleSet === 'preset' ? 'on' : ''}>
                <input type="radio" name="roleSet" checked={roleSet === 'preset'} onChange={() => setRoleSet('preset')} /> {t('hx.preset')}
              </label>
              <label className={roleSet === 'empty' ? 'on' : ''}>
                <input type="radio" name="roleSet" checked={roleSet === 'empty'} onChange={() => setRoleSet('empty')} /> {t('hx.emptySet')}
              </label>
            </div>
            {roleSet === 'preset' && (
              <table className="hx-table">
                <thead>
                  <tr>
                    <th>{t('hx.role')}</th>
                    <th>{t('hx.kind')}</th>
                    <th>{t('hx.perms')}</th>
                    <th>{t('hx.stepLang')}</th>
                    <th>{t('hx.duty')}</th>
                  </tr>
                </thead>
                <tbody>
                  {presetPreview(lang).map((r) => (
                    <tr key={r.name}>
                      <td className="mono-sm">
                        {r.name}
                        {r.orchestrator && <span className="pill ok hx-pill">{t('hx.orchestrator')}</span>}
                      </td>
                      <td>{r.kind}</td>
                      <td>{permSummary(r)}</td>
                      <td>{r.lang}</td>
                      <td className="small">{r.duty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}

        {step === 6 && (
          <>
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
            <h4 className="modal-sub">{t('hx.summary')}</h4>
            <dl className="modal-kv">
              <dt>{t('hx.stepLang')}</dt>
              <dd>
                {t('hx.langSummary', { user: lang.user, worker: lang.worker })}
              </dd>
              <dt>{t('hx.stepPrefix')}</dt>
              <dd className="mono-sm">{prefix}</dd>
              <dt>{t('hx.test')}</dt>
              <dd className="mono-sm">{testCommand || t('hx.gitNone')}</dd>
              <dt>{t('hx.budget')}</dt>
              <dd>{budgetValue == null ? t('hx.noLimit') : t('hx.perDay', { usd: budgetValue })}</dd>
              <dt>{t('hx.role')}</dt>
              <dd>{roleSet === 'preset' ? 'master / dev / git' : t('hx.empty')}</dd>
            </dl>
          </>
        )}
      </div>

      {error && <p className="note err-text">{t('hx.createFailed', { error })}</p>}
      <footer className="modal-foot">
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
          <span className="hx-anyway">
            <button type="button" className="btn" onClick={() => setStep(1)}>
              {t('hx.setupAnyway')}
            </button>
            <span className="hx-anyway-note">{t('hx.setupAnywayNote')}</span>
          </span>
        ) : (
          <button type="button" className="btn primary" onClick={() => setStep(step + 1)} disabled={!canNext}>
            {t('hx.next')}
          </button>
        )}
      </footer>
    </Modal>
  );
}

function InitDone({ result, onRoles, onClose }: { result: HarnessInitResult; onRoles: () => void; onClose: () => void }) {
  return (
    <Modal title={t('hx.ready')} onClose={onClose}>
      <p className="modal-summary">{t('hx.created')}</p>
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
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t('common.close')}
        </button>
        <button type="button" className="btn primary" onClick={onRoles}>
          {t('hx.viewRoles')}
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
          {i.message}
        </li>
      ))}
    </ul>
  );
}

function RoleList({ status, onClose }: { status: HarnessStatus; onClose: () => void }) {
  const c = status.config;
  return (
    <Modal title={t('hx.rolesTitle')} onClose={onClose}>
      {status.configError && <p className="note err-text">{t('hx.configError', { error: status.configError })}</p>}
      {c && (
        <div className="repo-chips">
          <span className="chip mono-sm">{t('hx.chipPrefix', { p: c.prefix })}</span>
          <span className="chip mono-sm">{t('hx.chipTest', { cmd: c.testCommand || t('hx.gitNone') })}</span>
          <span className="chip">{c.dailyBudgetUsd == null ? t('hx.noBudgetLimit') : t('hx.perDay', { usd: c.dailyBudgetUsd })}</span>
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
              <th>{t('hx.stepLang')}</th>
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
                <td>{f.role?.lang ?? '—'}</td>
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
