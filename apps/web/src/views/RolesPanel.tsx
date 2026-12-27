import { useCallback, useEffect, useState } from 'react';
import { type OfficeRoles, type PaneStartPlan, type RoleDraft, type RoleIssue, type RolePreview, type RoleRow, type SkillStatus } from '@oma/shared';
import { deleteRole, fetchRoles, fetchSkill, installSkill, planPaneStart, previewRoleDraft, saveRole, startPane } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { GIT_LABEL, LANG_OPTIONS, permSummary } from '../harness.ts';
import { canStart, emptyDraft, paneLine, parsePaths, rowDraft, sameDraft, sortIssues } from './rolesModel.ts';
import { msgText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

type Toast = (text: string, kind: 'ok' | 'warn' | 'err') => void;

function Issues({ list }: { list: readonly RoleIssue[] }) {
  if (!list.length) return null;
  return (
    <ul className="role-issues">
      {sortIssues(list).map((i, n) => (
        <li key={n} className={i.severity === 'error' ? 'err-text' : 'warn-text'}>
          {i.severity === 'error' ? t('status.errorShort') : t('roles.warning')}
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
      onToast(editing ? t('roles.updated', { file: r.file }) : t('roles.created', { file: r.file }), 'ok');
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
            {t('roles.nameLabel')}
            <input className="input mono-sm" value={d.name} disabled={!!editing} onChange={(e) => set({ name: e.target.value.trim().toLowerCase() })} placeholder={t('roles.namePh')} spellCheck={false} autoComplete="off" />
          </label>
          <label>
            {t('hx.kind')}
            <select className="input" value={d.kind} onChange={(e) => set({ kind: e.target.value as RoleDraft['kind'] })}>
              <option value="claude">claude (Claude Code)</option>
              <option value="codex">codex</option>
            </select>
          </label>
          <label>
            {t('roles.model')}
            <input className="input mono-sm" value={d.model ?? ''} onChange={(e) => set({ model: e.target.value || undefined } as Partial<RoleDraft>)} placeholder={t('roles.modelPh')} spellCheck={false} />
          </label>
          <label>
            {t('hx.stepLang')}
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
          <legend>{t('hx.perms')}</legend>
          <label className="hx-check">
            <input type="checkbox" checked={d.permissions.write} onChange={(e) => perm({ write: e.target.checked })} />
            <span>{t('roles.write')}</span>
          </label>
          <label>
            git
            <select className="input" value={d.permissions.git} onChange={(e) => perm({ git: e.target.value as RoleDraft['permissions']['git'] })}>
              {(['none', 'read', 'write'] as const).map((g) => (
                <option key={g} value={g}>
                  {g} — {GIT_LABEL[g]}
                  {g === 'write' ? ` (${t('roles.gitWriteNote')})` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('roles.paths')}
            <input className="input mono-sm" value={paths} onChange={(e) => setPaths(e.target.value)} placeholder={t('roles.pathsPh')} disabled={!d.permissions.write} spellCheck={false} />
          </label>
          <label className="hx-check">
            <input type="checkbox" checked={d.orchestrator} onChange={(e) => set({ orchestrator: e.target.checked })} />
            <span>{t('roles.orchestrator')}</span>
          </label>
        </fieldset>
        <div className="role-grid">
          <label>
            {t('roles.clearAt')}
            <input className="input mono-sm" type="number" min={0} max={100} value={d.context.clearAt} onChange={(e) => set({ context: { ...d.context, clearAt: Number(e.target.value) } })} />
          </label>
          <label className="hx-check">
            <input type="checkbox" checked={d.context.keepForFollowUp} onChange={(e) => set({ context: { ...d.context, keepForFollowUp: e.target.checked } })} />
            <span>{t('roles.keep')}</span>
          </label>
        </div>
        <label>
          {t('roles.result')}
          <textarea className="input mono-sm" rows={2} value={d.result ?? ''} onChange={(e) => set({ result: e.target.value || undefined } as Partial<RoleDraft>)} spellCheck={false} />
        </label>
        <label>
          {t('roles.body')}
          <textarea className="input mono-sm" rows={6} value={d.body} onChange={(e) => set({ body: e.target.value })} spellCheck={false} />
        </label>
      </div>
      {preview && (
        <div className={`role-preview${fresh ? '' : ' stale'}`}>
          <h4 className="modal-sub">
            {t('roles.preview')} <span className="mono-sm">{preview.p.file || `(${t('roles.nameError')})`}</span>
            {!fresh && <span className="muted small"> — {t('roles.stale')}</span>}
          </h4>
          <Issues list={[...preview.p.issues, ...preview.p.overlaps]} />
          <pre className="modal-pre role-file">{preview.p.text}</pre>
        </div>
      )}
      {error && <p className="note err-text">{error}</p>}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onCancel} disabled={busy}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn" onClick={() => void doPreview()} disabled={busy || !d.name}>
          {t('roles.preview')}
        </button>
        <button type="button" className="btn primary" onClick={() => void doSave()} disabled={busy || !fresh || !preview?.p.ok} title={!fresh ? t('roles.previewFirst') : undefined}>
          {editing ? t('ts.save') : t('roles.create')}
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
        {r?.orchestrator && <span className="pill ok hx-pill">{t('hx.orchestrator')}</span>}
        {r && <span className="gate-status">{r.kind}</span>}
        {r?.model && <span className="muted small mono-sm">{r.model}</span>}
      </div>
      {r && (
        <dl className="conflict-parts">
          <dt>{t('hx.perms')}</dt>
          <dd>{permSummary(r.permissions)}</dd>
          <dt>pane</dt>
          <dd className={row.panes.length ? '' : 'muted'}>
            {row.panes.some((p) => p.status === 'blocked') && <span className="warn-text">● </span>}
            {paneLine(row)}
          </dd>
          <dt>{t('hx.stepLang')}</dt>
          <dd>{r.lang}</dd>
        </dl>
      )}
      <Issues list={row.issues} />
      <div className="gate-actions">
        <button className="btn sm primary" type="button" disabled={busy || !canStart(row, herdr)} onClick={onStart} title={!herdr ? t('roles.noHerdr') : row.panes.length ? t('roles.alreadyUp') : undefined}>
          {t('roles.start')}
        </button>
        <button className="btn sm ghost" type="button" disabled={busy || !r} onClick={onEdit}>
          {t('roles.edit')}
        </button>
        <button className="btn sm ghost" type="button" disabled={busy} onClick={onDelete}>
          {t('common.delete')}
        </button>
      </div>
    </li>
  );
}

/** pane 띄우기 확인: 실행할 명령을 그대로 보여 준다 */
function StartConfirm({ plan, busy, onClose, onConfirm }: { plan: PaneStartPlan; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal title={`${t('roles.start')} — ${plan.agent}`} onClose={onClose}>
      <p className="modal-summary small">
        {tRich(plan.tab.exists ? 'roles.startSplit' : 'roles.startNew', { tab: plan.tab.label })} {t('roles.cwd')} <span className="mono-sm">{plan.cwd}</span>
      </p>
      <pre className="modal-pre role-cmd">{(plan.commandsMsg?.map((m) => msgText(m)) ?? plan.commands).join('\n')}</pre>
      {plan.permissionMode && (
        <p className="note small">
          {t('roles.permMode')} <code>{plan.permissionMode}</code> — {plan.permissionMode === 'auto' ? t('roles.permAuto') : t('roles.permDefault')}
        </p>
      )}
      <p className="note small muted">{t('roles.trustNote')}</p>
      {plan.blockers.length > 0 && (
        <div className="note err-text">
          {t('roles.blockers')}
          <ul className="role-issues">
            {plan.blockers.map((b, i) => (
              <li key={i}>{msgText(plan.blockersMsg?.[i], b)}</li>
            ))}
          </ul>
        </div>
      )}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn primary" onClick={onConfirm} disabled={busy || plan.blockers.length > 0}>
          {busy ? t('roles.starting') : t('ra.run')}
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
      onToast(t('roles.planFailed', { error: (e as Error).message }), 'err');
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
        onToast(t('roles.trustPending'), 'warn');
      } else {
        setPending(null);
        onToast(msgText(r.messageMsg, r.message), 'ok');
      }
      setPlan(null);
      await load();
    } catch (e) {
      onToast(t('roles.startFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };
  const doDelete = async (name: string) => {
    setBusy(true);
    try {
      const r = await deleteRole(officeId, name);
      onToast(t('roles.removed', { file: r.removed }), 'ok');
      await load();
    } catch (e) {
      onToast(t('roles.removeFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
    }
  };
  const doInstall = async () => {
    setBusy(true);
    try {
      setSkill(await installSkill());
      onToast(t('roles.skillInstalled'), 'ok');
    } catch (e) {
      onToast(t('roles.installFailed', { error: (e as Error).message }), 'err');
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
      <Modal title={form ? (form.editing ? t('roles.editTitle', { name: form.editing }) : t('roles.add')) : t('roles.title')} onClose={onClose}>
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
              {tRich('roles.intro')}
            </p>
            <div className="gate-actions">
              <button className="btn sm primary" type="button" disabled={!data} onClick={() => setForm({ draft: emptyDraft(workerLang) })}>
                {t('roles.add')}
              </button>
              <button className="btn sm" type="button" disabled={busy || !skill || skill.state !== 'missing'} onClick={() => setSkillConfirm(true)}>
                {t('roles.installSkill')}
              </button>
              {skill && (
                <span className={`small ${skill.state === 'conflict' ? 'err-text' : 'muted'}`}>
                  {skill.state === 'installed'
                    ? t('roles.skillOk', { path: skill.path })
                    : skill.state === 'conflict'
                      ? t('roles.skillConflict', { path: skill.path })
                      : t('roles.skillMissing', { path: skill.path })}
                </span>
              )}
            </div>
            {pending && stillPending && (
              <div className="rt-warn" role="status">
                {pending.agent}: {t('roles.trustPending')}
                {pending.paneId ? ` (pane ${pending.paneId})` : ''}
              </div>
            )}
            {error && <p className="note err-text">{t('roles.loadFailed', { error })}</p>}
            {!error && !data && <p className="modal-summary">{t('common.reading')}</p>}
            {data && (
              <>
                {!data.herdr && <p className="note warn-text">{t('roles.noHerdrPane')}</p>}
                <Issues list={data.officeIssues} />
                {data.roles.length === 0 ? (
                  <p className="modal-summary">{t('roles.none')}</p>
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
        <ConfirmModal title={t('roles.deleteTitle')} confirmLabel={t('common.delete')} onClose={() => setDelName(null)} onConfirm={() => void doDelete(delName)}>
          {tRich('roles.deleteBody', { name: delName })}
        </ConfirmModal>
      )}
      {skillConfirm && skill && (
        <ConfirmModal title={t('roles.installSkill')} confirmLabel={t('roles.install')} onClose={() => setSkillConfirm(false)} onConfirm={() => void doInstall()}>
          {tRich('roles.installBody', { path: `${skill.path}SKILL.md` })}
        </ConfirmModal>
      )}
    </>
  );
}
