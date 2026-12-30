import { useCallback, useEffect, useState } from 'react';
import { type AutoStartAgent, type AutoStartStatus, type OfficeRoles, type PaneStartPlan, type RoleDraft, type RoleIssue, type RolePreview, type RoleRow, type RunnerPref, type SkillStatus, RUNNER_PREFS } from '@oma/shared';
import { deleteRole, fetchAutoStart, fetchRoles, fetchSkill, installSkill, planPaneStart, previewRoleDraft, saveRole, setAutoStart, startPane } from '../api.ts';
import { Modal } from '../components/RepoActions.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { GIT_LABEL, LANG_OPTIONS } from '../harness.ts';
import { canStart, emptyDraft, paneLine, parsePaths, roleParts, roleTitle, rowDraft, sameDraft, sortIssues } from './rolesModel.ts';
import { MenuButton, More, Notice } from '../components/ui.tsx';
import { KV } from '../components/panel/parts.tsx';
import { labels, msgText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { HERDR_URL } from '../components/HerdrStatus.tsx';

/** 삭제 확인 본문에 쓸 쉬운 역할 이름 (읽지 못한 역할은 파일 이름 그대로) */
/** 역할 러너 선택 (D51) */
const RUNNER_LABEL: Record<RunnerPref, string> = labels({ auto: 'roles.runnerAuto', herdr: 'roles.runnerHerdr', headless: 'roles.runnerHeadless', mcp: 'roles.runnerMcp' });

const roleTitleOf = (data: OfficeRoles | null, name: string): string => {
  const r = data?.roles.find((x) => x.role?.name === name)?.role;
  return r ? roleTitle(r) : name;
};

type Toast = (text: string, kind: 'ok' | 'warn' | 'err') => void;

function Issues({ list }: { list: readonly RoleIssue[] }) {
  if (!list.length) return null;
  return (
    <ul className="role-issues">
      {sortIssues(list).map((i, n) => (
        <li key={n} className={i.severity === 'error' ? 'err-text' : 'warn-text'}>
          {i.severity === 'error' ? t('ez.error') : t('roles.warning')}
          {i.field ? ` · ${i.field}` : ''}: {msgText(i.messageMsg, i.message)}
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
            {t('roles.runner')}
            <select className="input" value={d.runner ?? 'auto'} onChange={(e) => set({ runner: e.target.value === 'auto' ? undefined : (e.target.value as RunnerPref) } as Partial<RoleDraft>)}>
              {RUNNER_PREFS.map((r) => (
                <option key={r} value={r}>
                  {RUNNER_LABEL[r]}
                </option>
              ))}
            </select>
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
                  {/* EN은 값과 이름이 같다 — "none — none"이 되지 않게 (qa-10 N7) */}
                  {GIT_LABEL[g] === g ? g : `${g} — ${GIT_LABEL[g]}`}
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

/**
 * 역할 카드 (brief-10 §3-10, fix-1 P1-4): 1줄 아이콘 · 쉬운 이름 · 실제 이름 · 종류 칩 / 2줄 하는 일 / 3줄 권한 칩 2개 (+ 시작).
 * 오른쪽에는 ···만 — 설명이 칩에 눌려 끊기지 않게
 */
function RoleCard({ row, herdr, prefix, busy, auto, onEdit, onStart, onDelete }: { row: RoleRow; herdr: boolean; prefix: string; busy: boolean; auto?: AutoStartAgent | undefined; onEdit: () => void; onStart: () => void; onDelete: () => void }) {
  const r = row.role;
  const startable = canStart(row, herdr);
  const parts = r ? roleParts(r) : null;
  return (
    <li className={`ez-card ez-role${row.issues.some((i) => i.severity === 'error') ? ' bad' : ''}`}>
      <span className={`ez-role-icon${r?.orchestrator ? ' lead' : ''}`} aria-hidden>
        {r?.orchestrator ? '♛' : '✦'}
      </span>
      <div className="ez-grow">
        <div className="ez-row ez-wrap ez-role-name">
          <b>{r ? roleTitle(r) : row.file}</b>
          {r && <span className="ez-dim mono-sm">{`${prefix}-${r.name}`}</span>}
          {r && <span className="ez-chip ez-role-kind">{r.kind === 'codex' ? 'Codex' : 'Claude'}</span>}
          {/* plan-15 §9: Codex 샌드박스는 결과 파일을 못 쓸 수 있어서 화면의 결과 블록을 서버가 받아 적는다 */}
          {r?.kind === 'codex' && (
            <span className="ez-chip ez-role-screen" title={t('roles.screenResultTip')}>
              {t('roles.screenResult')}
            </span>
          )}
          {auto && auto.state !== 'failed' && row.panes.length > 0 && (
            <span className={`ez-chip ez-role-link ${auto.state}`} title={msgText(auto.messageMsg, auto.message ?? '')}>
              {auto.state === 'connected' ? `● ${t('auto.st.connected')}` : t(auto.state === 'trust-pending' ? 'auto.st.trust' : auto.state === 'handshake' ? 'auto.st.handshake' : 'auto.st.starting')}
            </span>
          )}
        </div>
        {parts && <div className="ez-sub ez-role-duty">{parts.duty}</div>}
        {parts && (
          <div className="ez-row ez-wrap ez-role-perms">
            {parts.perms.map((p) => (
              <span key={p} className="ez-perm">
                {p}
              </span>
            ))}
            {startable && (
              <button className="btn sm ez-role-start" type="button" disabled={busy} onClick={onStart}>
                {t('roles.start')}
              </button>
            )}
          </div>
        )}
        {row.panes.length > 0 && (
          <div className="ez-dim">
            {row.panes.some((p) => p.status === 'blocked') && <span className="warn-text">● </span>}
            {paneLine(row)}
          </div>
        )}
        <Issues list={row.issues} />
      </div>
      <MenuButton
        label={t('ez.moreActions', { name: r?.name ?? row.file })}
        items={[
          ...(startable ? [] : [{ label: t('roles.start'), onClick: onStart, disabled: busy || !canStart(row, herdr), title: !herdr ? t('roles.noHerdr') : row.panes.length ? t('roles.alreadyUp') : undefined }]),
          { label: t('roles.edit'), onClick: onEdit, disabled: busy || !r },
          { label: t('common.delete'), onClick: onDelete, disabled: busy, danger: true },
        ]}
      />
    </li>
  );
}

/**
 * pane 띄우기 확인 (onb-3 U8): 먼저 쉬운 말 한 줄("에이전트 창 1개를 열어요 · 처음엔 '믿기'"),
 * 실행할 명령·폴더·권한 모드는 "자세히 (개발자용)" 안에 그대로 보여 준다
 */
function StartConfirm({ plan, busy, onClose, onConfirm }: { plan: PaneStartPlan; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal title={`${t('roles.start')} — ${plan.agent}`} onClose={onClose}>
      <p className="modal-summary">{t('roles.startLead')}</p>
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
      <More screen="pane-start-details" title={t('gi.details')}>
        <p className="note small">
          {tRich(plan.tab.exists ? 'roles.startSplit' : 'roles.startNew', { tab: plan.tab.label })} {t('roles.cwd')} <span className="mono-sm">{plan.cwd}</span>
        </p>
        <pre className="modal-pre role-cmd">{(plan.commandsMsg?.map((m) => msgText(m)) ?? plan.commands).join('\n')}</pre>
        {plan.permissionMode && (
          <p className="note small">
            {t('roles.permMode')} <code>{plan.permissionMode}</code> — {plan.permissionMode === 'auto' ? t('roles.permAuto') : t('auto.permNormal')}
          </p>
        )}
        <p className="note small muted">{t('roles.trustNote')}</p>
      </More>
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn primary" onClick={onConfirm} disabled={busy || plan.blockers.length > 0}>
          {busy ? t('roles.starting') : t('roles.startGo')}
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
  const [auto, setAuto] = useState<AutoStartStatus | null>(null);

  const load = useCallback(async () => {
    fetchAutoStart(officeId)
      .then(setAuto)
      .catch(() => setAuto(null));
    try {
      setData(await fetchRoles(officeId));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [officeId]);
  const toggleAuto = async (enabled: boolean) => {
    try {
      setAuto(await setAutoStart(officeId, enabled));
    } catch (e) {
      onToast(t('auto.settingFailed', { error: (e as Error).message }), 'err');
    }
  };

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
      <Modal title={form ? (form.editing ? t('roles.editTitle', { name: form.editing }) : t('roles.add')) : data ? t('ez.rolesTitle', { n: data.roles.length }) : t('roles.title')} onClose={onClose}>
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
            <p className="modal-summary muted">{t('ez.rolesIntro')}</p>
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
                {!data.herdr && (
                  <Notice
                    tone="wait"
                    title={t('roles.noHerdrPane')}
                    action={
                      <a className="btn sm" href={HERDR_URL} target="_blank" rel="noopener noreferrer">
                        {t('roles.installHerdr')}
                      </a>
                    }
                  />
                )}
                {data.herdr && auto && (
                  <label className="hx-check autostart-setting" title={t('auto.settingHint')}>
                    <input type="checkbox" checked={auto.enabled} onChange={(e) => void toggleAuto(e.target.checked)} />
                    <span>
                      {t('auto.setting')}
                      <span className="ez-dim small autostart-hint">{t('auto.settingHint')}</span>
                    </span>
                  </label>
                )}
                {data.roles.length === 0 ? (
                  <p className="modal-summary">{t('roles.none')}</p>
                ) : (
                  <ul className="ez-stack ez-list">
                    {[...data.roles].sort((a, b) => Number(!!b.role?.orchestrator) - Number(!!a.role?.orchestrator)).map((row) => (
                      <RoleCard
                        key={row.file}
                        row={row}
                        herdr={data.herdr}
                        prefix={data.prefix}
                        busy={busy}
                        auto={auto?.agents.find((a) => a.role === row.role?.name)}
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
            <More screen="roles" title={t('ez.rolesMore')}>
              <p className="ez-sub">{tRich('roles.intro')}</p>
              {data && (
                <KV
                  items={[
                    [t('ez.prefix'), <code key="p">{data.prefix}</code>],
                    ...data.roles.map((row) => [row.role ? `${data.prefix}-${row.role.name}` : row.file, <span key={row.file} className="mono-sm">{`.oma/roles/${row.file}`}{row.role?.model ? ` · ${row.role.model}` : ''}{row.role ? ` · ${row.role.lang}` : ''}</span>] as [string, React.ReactNode]),
                  ]}
                />
              )}
              {data && <Issues list={data.officeIssues} />}
              <div className="ez-row ez-wrap">
                <button className="btn sm" type="button" disabled={!data} onClick={() => setForm({ draft: emptyDraft(workerLang) })}>
                  {t('roles.add')}
                </button>
                <button className="btn sm" type="button" disabled={busy || !skill || skill.state !== 'missing'} onClick={() => setSkillConfirm(true)}>
                  {t('roles.installSkill')}
                </button>
              </div>
              {skill && (
                <p className={`small ${skill.state === 'conflict' ? 'err-text' : 'muted'}`}>
                  {skill.state === 'installed'
                    ? t('roles.skillOk', { path: skill.path })
                    : skill.state === 'conflict'
                      ? t('roles.skillConflict', { path: skill.path })
                      : t('roles.skillMissing', { path: skill.path })}
                </p>
              )}
            </More>
            <footer className="modal-foot">
              <button type="button" className="btn primary" onClick={onClose}>
                {t('common.close')}
              </button>
            </footer>
          </>
        )}
      </Modal>
      {plan && <StartConfirm plan={plan} busy={busy} onClose={() => setPlan(null)} onConfirm={() => void doStart()} />}
      {delName && (
        <ConfirmModal title={t('roles.deleteTitle')} confirmLabel={t('common.delete')} note={t('ez.undoRoleDelete')} onClose={() => setDelName(null)} onConfirm={() => void doDelete(delName)}>
          {t('roles.deleteBody', { label: roleTitleOf(data, delName) })}
          <span className="ez-dim ez-path-line">{tRich('roles.deletePath', { name: delName })}</span>
        </ConfirmModal>
      )}
      {skillConfirm && skill && (
        <ConfirmModal title={t('roles.installSkill')} confirmLabel={t('roles.install')} danger={false} onClose={() => setSkillConfirm(false)} onConfirm={() => void doInstall()}>
          {tRich('roles.installBody', { path: `${skill.path}SKILL.md` })}
        </ConfirmModal>
      )}
    </>
  );
}
