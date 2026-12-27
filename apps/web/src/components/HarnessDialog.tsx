import { useEffect, useState } from 'react';
import type { HarnessInitResult, HarnessLang, HarnessRoleSet, HarnessStatus, PrefixCheck, RoleIssue } from '@oma/shared';
import { checkHarnessPrefix, fetchHarness, initHarness } from '../api.ts';
import { LANG_OPTIONS, ONBOARD_STEPS, parseBudget, permSummary, presetPreview } from '../harness.ts';
import { Modal } from './RepoActions.tsx';

/**
 * 오피스 하네스 (H1): 아직 `.oma/`가 없으면 온보딩 6단계 → 만든 파일 목록, 있으면 읽기 전용 역할 목록.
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
      <Modal title="하네스" onClose={onClose}>
        <p className="note err-text">하네스 정보를 불러오지 못했습니다: {error}</p>
      </Modal>
    );
  if (!status)
    return (
      <Modal title="하네스" onClose={onClose}>
        <p className="note">불러오는 중…</p>
      </Modal>
    );
  if (result) return <InitDone result={result} onRoles={() => (setStatus(result.status), setResult(undefined))} onClose={onClose} />;
  if (!status.initialized) return <Onboarding officeId={officeId} status={status} onDone={setResult} onClose={onClose} />;
  return <RoleList status={status} onClose={onClose} />;
}

// ─── 온보딩 ─────────────────────────────────────────────────

function Onboarding({ officeId, status, onDone, onClose }: { officeId: string; status: HarnessStatus; onDone: (r: HarnessInitResult) => void; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [lang, setLang] = useState<HarnessLang>({ user: 'ko', worker: 'en' });
  const [prefix, setPrefix] = useState(status.suggestedPrefix);
  const [check, setCheck] = useState<PrefixCheck & { for: string }>();
  const [testCommand, setTestCommand] = useState(status.suggestedTestCommand);
  const [budget, setBudget] = useState('');
  const [roleSet, setRoleSet] = useState<HarnessRoleSet>('preset');
  const [addExclude, setAddExclude] = useState(true);
  const [hooksConsent, setHooksConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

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
  const canNext = step === 1 ? prefixReady : step === 3 ? budgetValue !== undefined : true;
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
    <Modal title="하네스 시작하기" onClose={onClose}>
      <ol className="hx-steps" aria-label="온보딩 단계">
        {ONBOARD_STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
            <span className="hx-step-n">{i + 1}</span> {s}
          </li>
        ))}
      </ol>
      <p className="modal-summary small muted">
        이 저장소에 <code>.oma/</code> 폴더를 만들어 역할·설정·작업 파일을 둡니다. <span className="mono-sm">{status.root}</span>
      </p>

      <div className="modal-form hx-body" key={step}>
        {step === 0 && (
          <>
            <label>
              대화 언어 (사용자와 이야기하는 역할)
              <select className="input" value={lang.user} onChange={(e) => setLang({ ...lang, user: e.target.value })}>
                {LANG_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              작업자 언어 (지시·결과 파일)
              <select className="input" value={lang.worker} onChange={(e) => setLang({ ...lang, worker: e.target.value })}>
                {LANG_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="note">작업자 언어를 영어로 두면 토큰이 덜 듭니다.</p>
          </>
        )}

        {step === 1 && (
          <>
            <label>
              접두사 (herdr 에이전트 이름 = 접두사-역할)
              <input className="input mono-sm" value={prefix} onChange={(e) => setPrefix(e.target.value.trim())} maxLength={12} spellCheck={false} autoComplete="off" />
            </label>
            <p className="note mono-sm">예: {prefix || '…'}-master · {prefix || '…'}-dev · {prefix || '…'}-git</p>
            {check?.for !== prefix ? (
              <p className="note">확인 중…</p>
            ) : check.ok ? (
              <p className="note ok-text">✓ 쓸 수 있는 접두사입니다</p>
            ) : (
              <div className="note err-text">
                {check.error ?? `이미 ${check.takenBy}이(가) 쓰고 있습니다.`}{' '}
                {check.suggestion !== prefix && (
                  <button type="button" className="btn sm" onClick={() => setPrefix(check.suggestion)}>
                    {check.suggestion} 쓰기
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <label>
              테스트 명령 (작업 검증 게이트에서 실행)
              <input className="input mono-sm" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} placeholder="예: pnpm test" spellCheck={false} autoComplete="off" />
            </label>
            <p className="note">{status.suggestedTestCommand ? `저장소 파일에서 찾은 값: ${status.suggestedTestCommand}` : '저장소에서 테스트 명령을 찾지 못했습니다.'} 비우면 테스트 게이트를 건너뜁니다.</p>
          </>
        )}

        {step === 3 && (
          <>
            <label>
              일일 예산 (USD)
              <input className="input mono-sm" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="비우면 상한 없음" inputMode="decimal" autoComplete="off" />
            </label>
            {budgetValue === undefined ? (
              <p className="note err-text">0보다 큰 숫자를 넣거나 비워 두세요.</p>
            ) : (
              <p className="note">{budgetValue === null ? '상한 없음 — 사용량은 경고로만 알려 줍니다.' : `하루 $${budgetValue}에 가까워지면 새 작업 배정을 멈춥니다.`}</p>
            )}
          </>
        )}

        {step === 4 && (
          <>
            <div className="hx-choice" role="radiogroup" aria-label="시작 역할 세트">
              <label className={roleSet === 'preset' ? 'on' : ''}>
                <input type="radio" name="roleSet" checked={roleSet === 'preset'} onChange={() => setRoleSet('preset')} /> master / dev / git 프리셋
              </label>
              <label className={roleSet === 'empty' ? 'on' : ''}>
                <input type="radio" name="roleSet" checked={roleSet === 'empty'} onChange={() => setRoleSet('empty')} /> 빈 상태 (역할을 나중에 직접 추가)
              </label>
            </div>
            {roleSet === 'preset' && (
              <table className="hx-table">
                <thead>
                  <tr>
                    <th>역할</th>
                    <th>종류</th>
                    <th>권한</th>
                    <th>언어</th>
                    <th>책임</th>
                  </tr>
                </thead>
                <tbody>
                  {presetPreview(lang).map((r) => (
                    <tr key={r.name}>
                      <td className="mono-sm">
                        {r.name}
                        {r.orchestrator && <span className="pill ok hx-pill">지휘</span>}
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

        {step === 5 && (
          <>
            <label className="hx-check">
              <input type="checkbox" checked={addExclude} onChange={(e) => setAddExclude(e.target.checked)} />
              <span>
                <b>.git/info/exclude</b>에 <code>.oma/</code> 추가 (추천)
                <br />
                <span className="muted small">git이 .oma/를 추적하지 않게 합니다. 공유되는 .gitignore는 바꾸지 않습니다.</span>
              </span>
            </label>
            <label className="hx-check">
              <input type="checkbox" checked={hooksConsent} onChange={(e) => setHooksConsent(e.target.checked)} />
              <span>
                <b>역할 경계 훅</b> 등록 동의
                <br />
                <span className="muted small">지금은 선택만 저장합니다. 훅은 이후 단계에서 이 저장소의 .claude/settings.local.json에만 등록됩니다.</span>
              </span>
            </label>
            <h4 className="modal-sub">요약</h4>
            <dl className="modal-kv">
              <dt>언어</dt>
              <dd>
                대화 {lang.user} · 작업자 {lang.worker}
              </dd>
              <dt>접두사</dt>
              <dd className="mono-sm">{prefix}</dd>
              <dt>테스트</dt>
              <dd className="mono-sm">{testCommand || '없음'}</dd>
              <dt>예산</dt>
              <dd>{budgetValue == null ? '상한 없음' : `$${budgetValue}/일`}</dd>
              <dt>역할</dt>
              <dd>{roleSet === 'preset' ? 'master / dev / git' : '빈 상태'}</dd>
            </dl>
          </>
        )}
      </div>

      {error && <p className="note err-text">만들지 못했습니다: {error}</p>}
      <footer className="modal-foot">
        {step > 0 ? (
          <button type="button" className="btn ghost" onClick={() => setStep(step - 1)} disabled={busy}>
            이전
          </button>
        ) : (
          <button type="button" className="btn ghost" onClick={onClose}>
            취소
          </button>
        )}
        {last ? (
          <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy || !prefixReady || budgetValue === undefined}>
            {busy ? '만드는 중…' : '만들기'}
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={() => setStep(step + 1)} disabled={!canNext}>
            다음
          </button>
        )}
      </footer>
    </Modal>
  );
}

function InitDone({ result, onRoles, onClose }: { result: HarnessInitResult; onRoles: () => void; onClose: () => void }) {
  return (
    <Modal title="하네스 준비 완료" onClose={onClose}>
      <p className="modal-summary">아래 파일을 만들었습니다.</p>
      <ul className="modal-list mono-sm">
        {result.created.map((f) => (
          <li key={f}>+ {f}</li>
        ))}
      </ul>
      {result.skipped.length > 0 && (
        <>
          <h4 className="modal-sub">이미 있어서 그대로 둔 것</h4>
          <ul className="modal-list mono-sm">
            {result.skipped.map((f) => (
              <li key={f}>= {f}</li>
            ))}
          </ul>
        </>
      )}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          닫기
        </button>
        <button type="button" className="btn primary" onClick={onRoles}>
          역할 보기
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
    <Modal title="하네스 · 역할" onClose={onClose}>
      {status.configError && <p className="note err-text">config.json을 읽지 못했습니다: {status.configError}</p>}
      {c && (
        <div className="repo-chips">
          <span className="chip mono-sm">접두사 {c.prefix}</span>
          <span className="chip mono-sm">테스트 {c.testCommand || '없음'}</span>
          <span className="chip">{c.dailyBudgetUsd == null ? '예산 상한 없음' : `$${c.dailyBudgetUsd}/일`}</span>
          <span className="chip">
            언어 {c.lang.user}/{c.lang.worker}
          </span>
          <span className={`chip ${status.excludeRegistered ? '' : 'chip-warn'}`}>{status.excludeRegistered ? 'exclude 등록됨' : 'exclude 없음'}</span>
        </div>
      )}
      <Issues issues={status.officeIssues} />
      {status.roles.length === 0 ? (
        <p className="note">역할이 없습니다. 역할 추가는 다음 단계에서 지원합니다 (.oma/roles/&lt;이름&gt;.md).</p>
      ) : (
        <table className="hx-table">
          <thead>
            <tr>
              <th>역할</th>
              <th>종류</th>
              <th>권한</th>
              <th>언어</th>
            </tr>
          </thead>
          <tbody>
            {status.roles.map((f) => (
              <tr key={f.file} className={f.issues.some((i) => i.severity === 'error') ? 'hx-bad' : ''}>
                <td>
                  <div className="mono-sm">
                    {f.role ? `${c?.prefix ?? '?'}-${f.role.name}` : f.file}
                    {f.role?.orchestrator && <span className="pill ok hx-pill">지휘</span>}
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
        읽기 전용입니다. 역할 파일 위치: <span className="mono-sm">{status.root}/.oma/roles/</span>
        {status.lock && (
          <>
            {' '}
            · 잠금 pid {status.lock.pid}
            {status.lock.stale ? ' (끝난 프로세스)' : ''}
          </>
        )}
      </p>
      <footer className="modal-foot">
        <button type="button" className="btn primary" onClick={onClose}>
          닫기
        </button>
      </footer>
    </Modal>
  );
}
