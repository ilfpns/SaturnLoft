import { useCallback, useEffect, useState } from 'react';
import { TRUST_PENDING_MESSAGE, type OfficeRoles, type PaneStartPlan, type RoleDraft, type RoleIssue, type RolePreview, type RoleRow, type SkillStatus } from '@oma/shared';
import { deleteRole, fetchRoles, fetchSkill, installSkill, planPaneStart, previewRoleDraft, saveRole, startPane } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { GIT_LABEL, LANG_OPTIONS, permSummary } from '../harness.ts';
import { canStart, emptyDraft, paneLine, parsePaths, rowDraft, sameDraft, sortIssues } from './rolesModel.ts';

type Toast = (text: string, kind: 'ok' | 'warn' | 'err') => void;

function Issues({ list }: { list: readonly RoleIssue[] }) {
  if (!list.length) return null;
  return (
    <ul className="role-issues">
      {sortIssues(list).map((i, n) => (
        <li key={n} className={i.severity === 'error' ? 'err-text' : 'warn-text'}>
          {i.severity === 'error' ? '오류' : '경고'}
          {i.field ? ` · ${i.field}` : ''}: {i.message}
        </li>
      ))}
    </ul>
  );
}

/** 역할 추가·편집 폼: 미리보기(서버 파서가 읽은 결과 + 겹침)를 본 뒤에만 저장 */
function RoleForm({ officeId, initial, editing, onDone, onCancel, onToast }: { officeId: string; initial: RoleDraft; editing?: string; onDone: () => void; onCancel: () => void; onToast: Toast }) {
  const [d, setD] = useState<RoleDraft>(initial);
  const [paths, setPaths] = useState(initial.permissions.paths.join(', '));
  const [preview, setPreview] = useState<{ draft: RoleDraft; p: RolePreview } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft: RoleDraft = { ...d, permissions: { ...d.permissions, paths: parsePaths(paths) } };
  const fresh = preview && sameDraft(preview.draft, draft);
  const set = (patch: Partial<RoleDraft>) => setD({ ...d, ...patch });
  const perm = (patch: Partial<RoleDraft['permissions']>) => setD({ ...d, permissions: { ...d.permissions, ...patch } });

  const doPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview({ draft, p: await previewRoleDraft(officeId, draft, editing) });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await saveRole(officeId, draft, editing);
      onToast(`${r.file}을(를) ${editing ? '고쳤습니다' : '만들었습니다'}`, 'ok');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="modal-form role-form">
        <div className="role-grid">
          <label>
            이름 (herdr 이름 = 접두사-이름)
            <input className="input mono-sm" value={d.name} disabled={!!editing} onChange={(e) => set({ name: e.target.value.trim().toLowerCase() })} placeholder="예: reviewer" spellCheck={false} autoComplete="off" />
          </label>
          <label>
            종류
            <select className="input" value={d.kind} onChange={(e) => set({ kind: e.target.value as RoleDraft['kind'] })}>
              <option value="claude">claude (Claude Code)</option>
              <option value="codex">codex</option>
            </select>
          </label>
          <label>
            모델 (선택)
            <input className="input mono-sm" value={d.model ?? ''} onChange={(e) => set({ model: e.target.value || undefined } as Partial<RoleDraft>)} placeholder="비우면 도구 기본값" spellCheck={false} />
          </label>
          <label>
            언어
            <select className="input" value={d.lang} onChange={(e) => set({ lang: e.target.value })}>
              {LANG_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
              {!LANG_OPTIONS.some((o) => o.value === d.lang) && <option value={d.lang}>{d.lang}</option>}
            </select>
          </label>
        </div>
        <fieldset className="role-perms">
          <legend>권한</legend>
          <label className="hx-check">
            <input type="checkbox" checked={d.permissions.write} onChange={(e) => perm({ write: e.target.checked })} />
            <span>파일 쓰기 (자기 worktree)</span>
          </label>
          <label>
            git
            <select className="input" value={d.permissions.git} onChange={(e) => perm({ git: e.target.value as RoleDraft['permissions']['git'] })}>
              {(['none', 'read', 'write'] as const).map((g) => (
                <option key={g} value={g}>
                  {g} — {GIT_LABEL[g]}
                  {g === 'write' ? ' (브랜치·커밋·머지)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            쓰기 경로 (선택, glob 쉼표로)
            <input className="input mono-sm" value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="비우면 worktree 전체" disabled={!d.permissions.write} spellCheck={false} />
          </label>
          <label className="hx-check">
            <input type="checkbox" checked={d.orchestrator} onChange={(e) => set({ orchestrator: e.target.checked })} />
            <span>지휘 (분해·배정 담당, 오피스당 1개)</span>
          </label>
        </fieldset>
        <div className="role-grid">
          <label>
            정리 기준 (컨텍스트 %)
            <input className="input mono-sm" type="number" min={0} max={100} value={d.context.clearAt} onChange={(e) => set({ context: { ...d.context, clearAt: Number(e.target.value) } })} />
          </label>
          <label className="hx-check">
            <input type="checkbox" checked={d.context.keepForFollowUp} onChange={(e) => set({ context: { ...d.context, keepForFollowUp: e.target.checked } })} />
            <span>같은 기능 후속 작업이면 컨텍스트 유지</span>
          </label>
        </div>
        <label>
          결과 파일 필수 항목
          <textarea className="input mono-sm" rows={2} value={d.result ?? ''} onChange={(e) => set({ result: e.target.value || undefined } as Partial<RoleDraft>)} spellCheck={false} />
        </label>
        <label>
          본문 (책임 · 하지 말 것)
          <textarea className="input mono-sm" rows={6} value={d.body} onChange={(e) => set({ body: e.target.value })} spellCheck={false} />
        </label>
      </div>
      {preview && (
        <div className={`role-preview${fresh ? '' : ' stale'}`}>
          <h4 className="modal-sub">
            미리보기 <span className="mono-sm">{preview.p.file || '(이름 오류)'}</span>
            {!fresh && <span className="muted small"> — 폼이 바뀌었습니다. 다시 미리 보세요</span>}
          </h4>
          <Issues list={[...preview.p.issues, ...preview.p.overlaps]} />
          <pre className="modal-pre role-file">{preview.p.text}</pre>
        </div>
      )}
      {error && <p className="note err-text">{error}</p>}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
          취소
        </button>
        <button type="button" className="btn" onClick={() => void doPreview()} disabled={busy || !d.name}>
          미리보기
        </button>
        <button type="button" className="btn primary" onClick={() => void doSave()} disabled={busy || !fresh || !preview?.p.ok} title={!fresh ? '먼저 미리보기로 파일 내용을 확인하세요' : undefined}>
          {editing ? '저장' : '역할 만들기'}
        </button>
      </footer>
    </>
  );
}

function RoleCard({ row, herdr, prefix, busy, onEdit, onStart, onDelete }: { row: RoleRow; herdr: boolean; prefix: string; busy: boolean; onEdit: () => void; onStart: () => void; onDelete: () => void }) {
  const r = row.role;
  return (
    <li className={`role-card${row.issues.some((i) => i.severity === 'error') ? ' bad' : ''}`}>
      <div className="gate-head">
        <span className="gate-kind mono-sm">{r ? `${prefix}-${r.name}` : row.file}</span>
        {r?.orchestrator && <span className="pill ok hx-pill">지휘</span>}
        {r && <span className="gate-status">{r.kind}</span>}
        {r?.model && <span className="muted small mono-sm">{r.model}</span>}
      </div>
      {r && (
        <dl className="conflict-parts">
          <dt>권한</dt>
          <dd>{permSummary(r.permissions)}</dd>
          <dt>pane</dt>
          <dd className={row.panes.length ? '' : 'muted'}>
            {row.panes.some((p) => p.status === 'blocked') && <span className="warn-text">● </span>}
            {paneLine(row)}
          </dd>
          <dt>언어</dt>
          <dd>{r.lang}</dd>
        </dl>
      )}
      <Issues list={row.issues} />
      <div className="gate-actions">
        <button className="btn sm primary" type="button" disabled={busy || !canStart(row, herdr)} onClick={onStart} title={!herdr ? 'herdr를 찾을 수 없습니다' : row.panes.length ? '이미 떠 있습니다' : undefined}>
          pane 띄우기
        </button>
        <button className="btn sm ghost" type="button" disabled={busy || !r} onClick={onEdit}>
          편집
        </button>
        <button className="btn sm ghost" type="button" disabled={busy} onClick={onDelete}>
          삭제
        </button>
      </div>
    </li>
  );
}

/** pane 띄우기 확인: 실행할 명령을 그대로 보여 준다 */
function StartConfirm({ plan, busy, onClose, onConfirm }: { plan: PaneStartPlan; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal title={`pane 띄우기 — ${plan.agent}`} onClose={onClose}>
      <p className="modal-summary small">
        herdr 탭 <b className="mono-sm">{plan.tab.label}</b>
        {plan.tab.exists ? '에 pane을 하나 나눠' : '을(를) 새로 만들어'} 아래 명령을 그대로 실행합니다. 작업 폴더: <span className="mono-sm">{plan.cwd}</span>
      </p>
      <pre className="modal-pre role-cmd">{plan.commands.join('\n')}</pre>
      {plan.permissionMode && (
        <p className="note small">
          권한 모드 <code>{plan.permissionMode}</code> — {plan.permissionMode === 'auto' ? '쓰기 역할이라 파일 수정마다 묻지 않습니다' : '읽기 역할이라 기본 승인 모드입니다'}
        </p>
      )}
      <p className="note small muted">새 pane에 폴더 신뢰 확인이 뜨면 직접 승인해야 합니다. 앱은 승인 화면에 키를 보내지 않습니다.</p>
      {plan.blockers.length > 0 && (
        <div className="note err-text">
          먼저 해결해야 합니다:
          <ul className="role-issues">
            {plan.blockers.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          취소
        </button>
        <button type="button" className="btn primary" onClick={onConfirm} disabled={busy || plan.blockers.length > 0}>
          {busy ? '띄우는 중…' : '실행'}
        </button>
      </footer>
    </Modal>
  );
}

/** 작업 그래프 → "역할": 역할 목록·추가·편집·삭제, pane 띄우기, /oma-agent 스킬 설치 */
export function RolesPanel({ officeId, onClose, onToast }: { officeId: string; onClose: () => void; onToast: Toast }) {
  const [data, setData] = useState<OfficeRoles | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ draft: RoleDraft; editing?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<(PaneStartPlan & { role: string }) | null>(null);
  const [delName, setDelName] = useState<string | null>(null);
  const [skill, setSkill] = useState<SkillStatus | null>(null);
  const [skillConfirm, setSkillConfirm] = useState(false);
  const [pending, setPending] = useState<{ agent: string; paneId?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchRoles(officeId));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [officeId]);

  useEffect(() => {
    void load();
    fetchSkill()
      .then(setSkill)
      .catch(() => setSkill(null));
    // pane 상태(대기·작업 중·승인 대기)를 따라가게 열려 있는 동안 가끔 다시 읽는다
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const askStart = async (name: string) => {
    setBusy(true);
    try {
      setPlan({ ...(await planPaneStart(officeId, name)), role: name });
    } catch (e) {
      onToast(`명령을 만들지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const doStart = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const r = await startPane(officeId, plan.role);
      if (r.state === 'trust-pending') {
        setPending({ agent: r.agent, ...(r.paneId ? { paneId: r.paneId } : {}) });
        onToast(TRUST_PENDING_MESSAGE, 'warn');
      } else {
        setPending(null);
        onToast(r.message, 'ok');
      }
      setPlan(null);
      await load();
    } catch (e) {
      onToast(`띄우지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const doDelete = async (name: string) => {
    setBusy(true);
    try {
      const r = await deleteRole(officeId, name);
      onToast(`${r.removed}을(를) 지웠습니다`, 'ok');
      await load();
    } catch (e) {
      onToast(`지우지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const doInstall = async () => {
    setBusy(true);
    try {
      setSkill(await installSkill());
      onToast('/oma-agent 스킬을 설치했습니다', 'ok');
    } catch (e) {
      onToast(`설치하지 못했습니다: ${(e as Error).message}`, 'err');
      fetchSkill()
        .then(setSkill)
        .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const workerLang = data?.roles.find((r) => r.role && !r.role.orchestrator)?.role?.lang ?? 'en';
  const pendingRow = pending && data?.roles.find((r) => r.panes.some((p) => p.name === pending.agent));
  const pendingLive = pendingRow?.panes.find((p) => p.name === pending?.agent);
  const stillPending = pending && (!pendingLive || pendingLive.status === 'blocked' || pendingLive.status === 'unknown');

  return (
    <>
      <Modal title={form ? (form.editing ? `역할 편집 — ${form.editing}` : '역할 추가') : '역할 — 하네스 담당'} onClose={onClose}>
        {form ? (
          <RoleForm
            officeId={officeId}
            initial={form.draft}
            {...(form.editing ? { editing: form.editing } : {})}
            onCancel={() => setForm(null)}
            onDone={() => {
              setForm(null);
              void load();
            }}
            onToast={onToast}
          />
        ) : (
          <>
            <p className="modal-summary small">
              역할은 저장소의 <code>.oma/roles/&lt;이름&gt;.md</code> 파일 하나입니다. 이 폼과 <code>/oma-agent</code> 스킬은 같은 형식의 파일을 만듭니다.
            </p>
            <div className="gate-actions">
              <button className="btn sm primary" type="button" disabled={!data} onClick={() => setForm({ draft: emptyDraft(workerLang) })}>
                역할 추가
              </button>
              <button className="btn sm" type="button" disabled={busy || !skill || skill.state !== 'missing'} onClick={() => setSkillConfirm(true)}>
                /oma-agent 스킬 설치
              </button>
              {skill && (
                <span className={`small ${skill.state === 'conflict' ? 'err-text' : 'muted'}`}>
                  {skill.state === 'installed'
                    ? `설치됨 (${skill.path})`
                    : skill.state === 'conflict'
                      ? `충돌: ${skill.path}에 같은 이름의 다른 스킬이 있어 설치하지 않습니다`
                      : `미설치 (${skill.path})`}
                </span>
              )}
            </div>
            {pending && stillPending && (
              <div className="rt-warn" role="status">
                {pending.agent}: {TRUST_PENDING_MESSAGE}
                {pending.paneId ? ` (pane ${pending.paneId})` : ''}
              </div>
            )}
            {error && <p className="note err-text">역할을 읽지 못했습니다: {error}</p>}
            {!error && !data && <p className="modal-summary">읽는 중…</p>}
            {data && (
              <>
                {!data.herdr && <p className="note warn-text">herdr를 찾을 수 없어 pane을 띄울 수 없습니다.</p>}
                <Issues list={data.officeIssues} />
                {data.roles.length === 0 ? (
                  <p className="modal-summary">아직 역할이 없습니다. "역할 추가"로 만들거나 Claude Code에서 /oma-agent &lt;이름&gt; &lt;작업 내용&gt;을 쓰세요.</p>
                ) : (
                  <ul className="gate-list">
                    {data.roles.map((row) => (
                      <RoleCard
                        key={row.file}
                        row={row}
                        herdr={data.herdr}
                        prefix={data.prefix}
                        busy={busy}
                        onEdit={() => {
                          const d = rowDraft(row);
                          if (d && row.role) setForm({ draft: d, editing: row.role.name });
                        }}
                        onStart={() => row.role && void askStart(row.role.name)}
                        onDelete={() => setDelName(row.role?.name ?? row.file.replace(/\.md$/, ''))}
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        )}
      </Modal>
      {plan && <StartConfirm plan={plan} busy={busy} onClose={() => setPlan(null)} onConfirm={() => void doStart()} />}
      {delName && (
        <ConfirmModal title="역할 삭제" confirmLabel="삭제" onClose={() => setDelName(null)} onConfirm={() => void doDelete(delName)}>
          <code>.oma/roles/{delName}.md</code>를 지웁니다. 떠 있는 pane은 그대로 둡니다(배정만 받지 않게 됩니다).
        </ConfirmModal>
      )}
      {skillConfirm && skill && (
        <ConfirmModal title="/oma-agent 스킬 설치" confirmLabel="설치" onClose={() => setSkillConfirm(false)} onConfirm={() => void doInstall()}>
          <b className="mono-sm">{skill.path}SKILL.md</b>에 스킬 파일 하나를 씁니다. 사용자 홈에 쓰는 유일한 작업이며, 같은 이름의 스킬이 이미 있으면 덮어쓰지 않습니다. 설치하면 모든 프로젝트의 Claude Code에서 <code>/oma-agent &lt;이름&gt; &lt;작업 내용&gt;</code>으로 역할을 만들 수 있습니다.
        </ConfirmModal>
      )}
    </>
  );
}
