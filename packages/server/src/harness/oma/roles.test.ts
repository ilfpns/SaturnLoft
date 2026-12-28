import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatMsg, koText, roleToDraft, TRUST_PENDING_MESSAGE, type Conflict, type RoleDef, type RoleDraft, type RoleFileInfo } from '@oma/shared';
import { HerdrCallError, type HerdrExec } from '../runtime/dispatcher.ts';
import { agentStartArgv, PaneStarter, showCommand } from './paneStart.ts';
import { presetRoles } from './presets.ts';
import { parseRole, serializeRole } from './roleFile.ts';
import { previewRole } from './roleForm.ts';
import { installSkill, SKILL_SOURCE_PATH, skillStatus } from './skill.ts';

const presets = () => presetRoles({ user: 'ko', worker: 'en' });
const files = (roles: RoleDef[]): RoleFileInfo[] => roles.map((role) => ({ file: `${role.name}.md`, role, issues: [] }));
const draft = (over: Partial<RoleDraft> = {}): RoleDraft => ({
  name: 'reviewer',
  kind: 'claude',
  orchestrator: false,
  permissions: { write: false, git: 'read', paths: [] },
  context: { clearAt: 40, keepForFollowUp: false },
  lang: 'en',
  result: '- Summary\n- Blocking: none | <n>',
  body: '# 책임\nPR diff를 읽고 문제점을 보고한다.\n',
  ...over,
});

describe('role form ↔ parser', () => {
  it('round trip: form → file text → parser → same form', () => {
    const d = draft({ model: 'sonnet', prefer: 'claude', permissions: { write: true, git: 'none', paths: ['src/**'] } });
    const p = previewRole(d, { files: [] });
    expect(p.ok).toBe(true);
    expect(p.file).toBe('.oma/roles/reviewer.md');
    const { role, issues } = parseRole(p.text, { file: 'reviewer.md' });
    expect(issues).toEqual([]);
    expect(roleToDraft(role!)).toEqual(d);
  });
  it('presets: role → form → text is byte-identical to serializeRole', () => {
    for (const r of presets()) {
      const p = previewRole(roleToDraft(r), { files: files(presets()), editing: r.name });
      expect(p.text).toBe(serializeRole(r));
    }
  });
  it('parser errors come through (bad kind, bad name, v2 kind)', () => {
    expect(previewRole(draft({ kind: 'gpt' as never }), { files: [] }).issues.map((i) => i.field)).toContain('kind');
    expect(previewRole(draft({ name: 'Bad Name' }), { files: [] })).toMatchObject({ ok: false, file: '' });
    const v2 = previewRole(draft({ kind: 'ollama' as never }), { files: [] });
    expect(v2.ok).toBe(false);
    expect(v2.issues[0]!.message).toContain('v2');
  });
  it('issues carry message codes so the EN UI shows English (qa-8 P2-1)', () => {
    expect(previewRole(draft({ name: 'Bad Name' }), { files: [] }).issues).toContainEqual(expect.objectContaining({ field: 'name', messageMsg: { code: 'rv.nameFormat' } }));
    const dup = previewRole(draft({ name: 'dev' }), { files: files(presets()) });
    expect(dup.issues).toContainEqual({ field: 'name', message: "역할 'dev'이(가) 이미 있습니다 — 편집하거나 다른 이름을 쓰세요", messageMsg: { code: 'rv.exists', params: { name: 'dev' } }, severity: 'error' });
  });
  it('lang defaults to the worker language when empty', () => {
    const p = previewRole({ ...draft(), lang: '' }, { files: [], defaultLang: 'ko' });
    expect(parseRole(p.text).role!.lang).toBe('ko');
  });
  it('edit keeps unknown keys; name cannot change; new name must be free', () => {
    const base = { ...presets()[1]!, extra: { team: 'core' } };
    const edited = previewRole({ ...roleToDraft(base), body: '# 책임\n새 본문\n' }, { files: files([base]), editing: base.name });
    expect(edited.ok).toBe(true);
    expect(parseRole(edited.text).role!.extra).toEqual({ team: 'core' });
    expect(previewRole({ ...roleToDraft(base), name: 'dev2' }, { files: files([base]), editing: base.name }).ok).toBe(false);
    const dup = previewRole(roleToDraft(base), { files: files([base]) });
    expect(dup).toMatchObject({ ok: false, exists: true });
  });
});

describe('overlap warnings', () => {
  it('second git: write → warning (still savable)', () => {
    const p = previewRole(draft({ name: 'merger', permissions: { write: false, git: 'write', paths: [] } }), { files: files(presets()) });
    expect(p.ok).toBe(true);
    expect(p.overlaps).toEqual([expect.objectContaining({ field: 'permissions.git', severity: 'warning' })]);
    expect(p.overlaps[0]!.message).toContain('git, merger');
  });
  it('second orchestrator → error (not savable)', () => {
    const p = previewRole(draft({ name: 'boss', orchestrator: true }), { files: files(presets()) });
    expect(p.ok).toBe(false);
    expect(p.overlaps.some((i) => i.field === 'orchestrator' && i.severity === 'error')).toBe(true);
  });
  it('second unscoped write role → warning', () => {
    const p = previewRole(draft({ name: 'dev2', permissions: { write: true, git: 'none', paths: [] } }), { files: files(presets()) });
    expect(p.overlaps.map((i) => i.field)).toEqual(['permissions.write']);
    const scoped = previewRole(draft({ name: 'docs', permissions: { write: true, git: 'none', paths: ['docs/**'] } }), { files: files(presets()) });
    expect(scoped.overlaps).toEqual([]);
  });
});

describe('pane start command', () => {
  const [master, dev, git] = presets() as [RoleDef, RoleDef, RoleDef];
  it('claude: append-system-prompt + permission mode (auto for write roles)', () => {
    expect(agentStartArgv('app', dev, 'w1:p3')).toEqual([
      'agent', 'start', 'app-dev', '--kind', 'claude', '--pane', 'w1:p3', '--timeout', '60000', '--',
      '--append-system-prompt', 'Follow .oma/roles/dev.md', '--permission-mode', 'auto',
    ]);
    expect(agentStartArgv('app', git, 'p').slice(-1)).toEqual(['auto']); // git: write
    expect(agentStartArgv('app', master, 'p').slice(-1)).toEqual(['default']);
    expect(showCommand(agentStartArgv('app', dev, '<새 pane>'))).toBe(
      "herdr agent start app-dev --kind claude --pane <새 pane> --timeout 60000 -- --append-system-prompt 'Follow .oma/roles/dev.md' --permission-mode auto",
    );
  });
  it('codex: sandbox by write permission, model flag', () => {
    const cx: RoleDef = { ...dev, kind: 'codex', model: 'gpt-5' };
    expect(agentStartArgv('app', cx, 'p').slice(10)).toEqual(['--sandbox', 'workspace-write', '-m', 'gpt-5']);
    expect(agentStartArgv('app', { ...cx, permissions: { ...cx.permissions, write: false } }, 'p')).toContain('read-only');
  });
});

/** 가짜 herdr: 호출을 기록하고 상황별로 응답 */
function fakeHerdr(o: { tabs?: { tab_id: string; label: string; workspace_id: string }[]; panes?: { pane_id: string; tab_id: string }[]; live?: string[]; startError?: string }) {
  const calls: string[][] = [];
  const exec: HerdrExec = async (args) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'tab' && b === 'list') return JSON.stringify({ result: { tabs: o.tabs ?? [] } });
    if (a === 'pane' && b === 'list') return JSON.stringify({ result: { panes: o.panes ?? [] } });
    if (a === 'tab' && b === 'create') return JSON.stringify({ result: { tab: { tab_id: 'w1:t9' }, root_pane: { pane_id: 'w1:p20' } } });
    if (a === 'pane' && b === 'split') return JSON.stringify({ result: { pane: { pane_id: 'w1:p21' } } });
    if (a === 'agent' && b === 'get') {
      if ((o.live ?? []).includes(args[2]!)) return JSON.stringify({ result: { agent: { name: args[2], pane_id: 'w1:p1' } } });
      throw new HerdrCallError('{"error":{"code":"agent_not_found"}}', 'agent_not_found');
    }
    if (a === 'agent' && b === 'start') {
      if (o.startError) throw new HerdrCallError(`{"error":{"code":"${o.startError}"}}`, o.startError);
      return '{"result":{}}';
    }
    throw new Error(`unexpected herdr ${args.join(' ')}`);
  };
  return { exec, calls };
}

describe('PaneStarter (fake herdr)', () => {
  const dev = presets()[1]!;
  const t = { officeId: 'o1', root: '/work/app', prefix: 'app', role: dev };

  it('no office tab → tab create in the repo, then agent start in its root pane', async () => {
    const h = fakeHerdr({});
    const s = new PaneStarter({ exec: h.exec });
    const plan = await s.plan(t);
    expect(plan.tab).toEqual({ label: 'app', exists: false });
    expect(plan.commands[0]).toBe('herdr tab create --label app --cwd /work/app --no-focus');
    expect(plan.commands[1]).toContain('--pane <새 pane>');
    expect(plan.permissionMode).toBe('auto');
    expect(plan.blockers).toEqual([]);
    // 언어마다: 새 pane 자리표시자만 바뀌고 나머지 명령은 그대로
    const en = (code: string) => ({ 'ph.newPane': '<new pane>' } as Record<string, string>)[code];
    expect(plan.commandsMsg!.map((m) => formatMsg(m, en))).toEqual([plan.commands[0], plan.commands[1]!.replace('<새 pane>', '<new pane>')]);
    expect(plan.commandsMsg!.map(koText)).toEqual(plan.commands);
    const r = await s.start(t);
    expect(r).toEqual({ agent: 'app-dev', paneId: 'w1:p20', state: 'ready', message: expect.any(String), messageMsg: { code: 'pane.started', params: { agent: 'app-dev', pane: 'w1:p20' } } });
    expect(h.calls.find((c) => c[1] === 'start')).toEqual(agentStartArgv('app', dev, 'w1:p20'));
  });
  it('office tab exists → split its last pane (right for 1 pane, down for more)', async () => {
    const tabs = [{ tab_id: 'w1:t2', label: 'app', workspace_id: 'w1' }, { tab_id: 'w1:t1', label: 'other', workspace_id: 'w1' }];
    const one = fakeHerdr({ tabs, panes: [{ pane_id: 'w1:p5', tab_id: 'w1:t2' }, { pane_id: 'w1:p9', tab_id: 'w1:t1' }] });
    await new PaneStarter({ exec: one.exec }).start(t);
    expect(one.calls.find((c) => c[1] === 'split')).toEqual(['pane', 'split', 'w1:p5', '--direction', 'right', '--cwd', '/work/app', '--no-focus']);
    expect(one.calls.find((c) => c[1] === 'list' && c[0] === 'pane')).toEqual(['pane', 'list', '--workspace', 'w1']);
    const two = fakeHerdr({ tabs, panes: [{ pane_id: 'w1:p10', tab_id: 'w1:t2' }, { pane_id: 'w1:p5', tab_id: 'w1:t2' }] });
    await new PaneStarter({ exec: two.exec }).start(t);
    expect(two.calls.find((c) => c[1] === 'split')!.slice(2, 5)).toEqual(['w1:p10', '--direction', 'down']);
  });
  it('trust prompt (agent_not_ready) → trust-pending; never sends keys or text', async () => {
    for (const code of ['agent_not_ready', 'agent_blocked']) {
      const h = fakeHerdr({ startError: code });
      const r = await new PaneStarter({ exec: h.exec }).start(t);
      expect(r).toEqual({ agent: 'app-dev', paneId: 'w1:p20', state: 'trust-pending', message: TRUST_PENDING_MESSAGE, messageMsg: { code: 'pane.trustPending' } });
      expect(h.calls.some((c) => c.includes('send-keys') || c.includes('send-text') || c.includes('run'))).toBe(false);
      expect(h.calls.filter((c) => c[1] === 'start')).toHaveLength(1); // 다시 시도하지도 않는다
    }
  });
  it('other start errors → 502 with the pane id', async () => {
    const h = fakeHerdr({ startError: 'timeout' });
    expect(await new PaneStarter({ exec: h.exec }).start(t)).toMatchObject({ status: 502, error: expect.stringContaining('w1:p20') });
  });
  it('already live → 409 without creating anything; plan lists it', async () => {
    const h = fakeHerdr({ live: ['app-dev'] });
    const s = new PaneStarter({ exec: h.exec });
    expect(await s.start(t)).toMatchObject({ status: 409 });
    expect(h.calls.some((c) => c[1] === 'create' || c[1] === 'split' || c[1] === 'start')).toBe(false);
    expect((await s.plan(t)).blockers[0]).toContain('app-dev');
  });
  it('runs the conflict scan first; open namespace/permission conflicts block', async () => {
    const c = (over: Partial<Conflict>): Conflict => ({ id: 'c1', office: 'o1', item: 'namespace', severity: 'unresolvable', key: 'k', what: 'w', with: 'x', fix: [], actions: [], detectedAt: 0, ...over });
    const scans: string[] = [];
    const h = fakeHerdr({});
    const s = new PaneStarter({
      exec: h.exec,
      scan: async (id) => {
        scans.push(id);
        return [c({ code: 'U7', what: '직접 정한 접두사 `app`' }), c({ item: 'hooks', code: 'U1' }), c({ item: 'permission', what: '`app-git` plan 모드', resolvedAt: 1 })];
      },
    });
    const r = await s.start(t);
    expect(scans).toEqual(['o1']);
    expect(r).toMatchObject({ status: 409, error: expect.stringContaining('U7') });
    expect(h.calls.some((c2) => c2[1] === 'create')).toBe(false);
    // U1(훅)·해결된 권한 항목은 막지 않는다
    const ok = new PaneStarter({ exec: fakeHerdr({}).exec, scan: async () => [c({ item: 'hooks', code: 'U1' }), c({ item: 'permission', what: '`app-dev` plan 모드' })] });
    expect(await ok.start(t)).toMatchObject({ status: 409, error: expect.stringContaining('app-dev') });
  });
});

describe('/oma-agent skill install', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'oma-skill-'));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('repo source exists and has the skill frontmatter', async () => {
    const src = await readFile(SKILL_SOURCE_PATH, 'utf8');
    expect(src).toMatch(/^---\nname: oma-agent\n/);
    expect(src).toContain('.oma/roles/<name>.md');
    expect(src).toContain('승인 대기 — 새 패널에서 폴더 신뢰를 직접 승인하세요');
  });
  it('needs confirm; installs once; second install is a no-op', async () => {
    expect(await installSkill({ home }, {})).toMatchObject({ status: 400 });
    expect((await skillStatus({ home })).state).toBe('missing');
    const r = await installSkill({ home }, { confirm: true });
    expect(r).toMatchObject({ state: 'installed', path: '~/.claude/skills/oma-agent/' });
    expect(await readFile(join(home, '.claude', 'skills', 'oma-agent', 'SKILL.md'), 'utf8')).toBe(await readFile(SKILL_SOURCE_PATH, 'utf8'));
    expect(await installSkill({ home }, { confirm: true })).toMatchObject({ state: 'installed' });
  });
  it('refuses to overwrite a different skill with the same name', async () => {
    const dir = join(home, '.claude', 'skills', 'oma-agent');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), 'someone else\n');
    expect((await skillStatus({ home })).state).toBe('conflict');
    expect(await installSkill({ home }, { confirm: true })).toMatchObject({ status: 409 });
    expect(await readFile(join(dir, 'SKILL.md'), 'utf8')).toBe('someone else\n');
    // 폴더만 있고 SKILL.md가 없어도 충돌 (남의 폴더)
    await rm(join(dir, 'SKILL.md'));
    expect(await installSkill({ home }, { confirm: true })).toMatchObject({ status: 409 });
  });
});
