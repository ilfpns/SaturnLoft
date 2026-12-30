import { readdir, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isOpenConflict, type AgentOffice, type AgentState, type Conflict, type HarnessConfig, type HarnessLimit, type OfficeConflicts, type RoleDef, type Task } from '@oma/shared';
import { checkPrefix, isOmaError, OMA_DIR, omaError, parseRole, serializeRole, type OmaError } from '@oma/harness-core';
import { parseWorktreeList, readConfig, readRegularText, writeConfig, type ConflictHolds } from '@oma/harness-runtime';
import { detectAll } from './detectors.ts';
import { firstSeen, loadConflicts, mergeFindings, saveConflicts, type ConflictFile } from './store.ts';
import type { Effect, Finding, OtherOffice, ScanPane, ScanWorld } from './types.ts';
import { mainScript, readDocs, readRemoteSlugs, readScripts, readSettings } from './world.ts';
import { listHooks } from './detectors.ts';
import { joinDot, koText, msg, type Msg, type MsgParam } from '@oma/shared';

/** 5분마다 다시 검사 */
export const SCAN_INTERVAL_MS = 5 * 60_000;

/** ConflictScanner가 쓰는 런타임 (HarnessRuntimes) */
export interface ScannerRuntimes {
  running(officeId: string): { tasks(): Task[]; runtimeState(): { worktrees?: boolean }; patch(id: string, body: unknown): Promise<unknown> } | undefined;
  reclaimedLock(officeId: string): { at: number } | undefined;
  restart(officeId: string): Promise<unknown>;
}

export interface ConflictScannerOptions {
  /** 하네스가 초기화된 오피스의 저장소·설정·역할 (OmaService.runtimeInfo) */
  info: (officeId: string) => Promise<{ root: string; config: HarnessConfig; roles: () => Promise<RoleDef[]> } | OmaError>;
  /** 지금 있는 오피스들 (path가 있는 것) */
  offices: () => AgentOffice[];
  /** herdr pane (herdr가 없으면 undefined) */
  panes?: () => readonly ScanPane[] | undefined;
  agents: () => AgentState[];
  runtimes?: ScannerRuntimes;
  limits?: () => HarnessLimit[];
  /** 읽기 전용 git (`worktree list`) */
  git?: (args: string[], cwd: string) => Promise<string>;
  /** 사용자 홈 (테스트는 임시 폴더) */
  home?: string;
  onConflicts?: (officeId: string, conflicts: Conflict[]) => void;
  /** 0 = 주기 검사 없음 */
  intervalMs?: number;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

interface OfficeState {
  root: string;
  file: ConflictFile;
  holds: ConflictHolds;
}

export type ActionResult = { conflict: Conflict; conflicts: Conflict[] } | OmaError;

const DEFAULT_HOLDS: ConflictHolds = { agents: {} };

/**
 * 다른 하네스와의 충돌 점검 (plan-2 §7·§8). 오피스마다 `.oma/conflicts.json`에 기록한다.
 * - 점검: 앱 시작, 오피스 첫 활성화(런타임 시작), 요청(다시 검사·역할 변경·pane 띄우기 전), 5분마다
 * - 다른 하네스의 파일·전역 설정·훅은 읽기만 한다. 쓰는 곳: `.oma/conflicts.json`, 그리고 사용자가 누른 조치의 `.oma/config.json`·`.oma/roles/`
 * - 자동 회피: 접두사 변경(고정 안 했을 때), 담당 배정 보류(외부 사용 중·승인 모드), 쓰기 Task 보류(메인 트리 점유, worktree 없음)
 */
export class ConflictScanner {
  private readonly states = new Map<string, OfficeState>();
  private readonly running = new Map<string, Promise<Conflict[] | OmaError>>();
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly now: () => number;
  private readonly home: string;

  constructor(private readonly opts: ConflictScannerOptions) {
    this.now = opts.now ?? Date.now;
    this.home = opts.home ?? homedir();
  }

  start(): void {
    const ms = this.opts.intervalMs ?? SCAN_INTERVAL_MS;
    void this.scanAll();
    if (ms <= 0 || this.timer) return;
    this.timer = setInterval(() => void this.scanAll(), ms);
    this.timer.unref();
  }

  /** 주기 검사를 멈추고 도는 검사가 끝나길 기다린다 (그 뒤로는 검사하지 않는다) */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.running.values()]);
  }

  /** 하네스가 초기화된 모든 오피스 */
  async scanAll(): Promise<void> {
    for (const o of this.opts.offices()) {
      if (!o.path) continue;
      const r = await this.scan(o.id);
      if (isOmaError(r) && r.status !== 409) this.opts.log?.('conflict scan failed', { office: o.id, err: r.error });
    }
  }

  /** 런타임이 배정 때 부른다 (동기, 마지막 검사 기준) */
  holds(officeId: string): ConflictHolds {
    return this.states.get(officeId)?.holds ?? DEFAULT_HOLDS;
  }

  /** WS 스냅샷용 (불러온 오피스만) */
  snapshot(): Record<string, Conflict[]> {
    const out: Record<string, Conflict[]> = {};
    for (const [id, s] of this.states) out[id] = s.file.conflicts;
    return out;
  }

  async list(officeId: string): Promise<OfficeConflicts | OmaError> {
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    return { conflicts: s.file.conflicts, ...(s.file.scannedAt !== undefined ? { scannedAt: s.file.scannedAt } : {}) };
  }

  private async state(officeId: string): Promise<OfficeState | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const have = this.states.get(officeId);
    if (have && have.root === info.root) return have;
    const s: OfficeState = { root: info.root, file: await loadConflicts(info.root), holds: DEFAULT_HOLDS };
    this.states.set(officeId, s);
    return s;
  }

  /** 오피스 하나 검사 (같은 오피스는 한 번에 하나: 도는 중이면 그 결과를 같이 기다린다) */
  scan(officeId: string): Promise<Conflict[] | OmaError> {
    if (this.stopped) return Promise.resolve({ error: 'conflict scanner stopped', status: 503 });
    const have = this.running.get(officeId);
    if (have) return have;
    const p = this.doScan(officeId).finally(() => this.running.delete(officeId));
    this.running.set(officeId, p);
    return p;
  }

  private async doScan(officeId: string): Promise<Conflict[] | OmaError> {
    const info = await this.opts.info(officeId);
    if (isOmaError(info)) return info;
    const s = await this.state(officeId);
    if (isOmaError(s)) return s;
    const world = await this.world(officeId, info.root, info.config, await info.roles(), s.file);
    const dismissed = new Set(s.file.dismissed);
    let findings = detectAll(world, (e) => this.opts.log?.('conflict detector failed', { office: officeId, err: String(e) })).filter((f) => !dismissed.has(f.key));
    findings = await this.applyEffects(officeId, findings, world);
    s.holds = holdsOf(findings);
    s.file.conflicts = mergeFindings(s.file.conflicts, findings, { office: officeId, now: world.now });
    s.file.scannedAt = world.now;
    await this.save(s);
    this.opts.onConflicts?.(officeId, s.file.conflicts);
    return s.file.conflicts;
  }

  private async world(officeId: string, root: string, config: HarnessConfig, roles: RoleDef[], file: ConflictFile): Promise<ScanWorld> {
    const settings = await readSettings(root, this.home);
    const commands = listHooks(settings).map((h) => h.command);
    const scripts = await readScripts(commands, root, this.home);
    const unreadable = commands.filter((c) => scripts[c] === undefined && mainScript(c, root, this.home) !== undefined);
    const rt = this.opts.runtimes?.running(officeId);
    let worktrees: ScanWorld['worktrees'];
    if (this.opts.git) {
      try {
        worktrees = parseWorktreeList(await this.opts.git(['worktree', 'list', '--porcelain'], root));
      } catch {
        worktrees = undefined;
      }
    }
    return {
      officeId,
      root,
      prefix: config.prefix,
      prefixPinned: config.prefixPinned === true,
      roles,
      panes: this.opts.panes ? this.opts.panes()?.map((p) => ({ ...p })) : undefined,
      others: await this.others(root),
      agents: this.opts.agents(),
      settings,
      scripts,
      unreadable,
      home: this.home,
      slugs: await readRemoteSlugs(root),
      docs: await readDocs(root, this.home),
      worktrees,
      runtime: rt ? { tasks: rt.tasks(), worktrees: rt.runtimeState().worktrees === true } : undefined,
      reclaimedLock: this.opts.runtimes?.reclaimedLock(officeId),
      limits: this.opts.limits?.() ?? [],
      excluded: file.excluded,
      firstSeen: firstSeen(file.conflicts),
      now: this.now(),
    };
  }

  /** 다른 오피스(저장소)의 `.oma/config.json` 접두사 */
  private async others(root: string): Promise<OtherOffice[]> {
    const paths = new Set(this.opts.offices().flatMap((o) => (o.path && o.path !== root ? [o.path] : [])));
    const out: OtherOffice[] = [];
    for (const p of paths) {
      const c = await readConfig(p);
      if (c && !('error' in c)) out.push({ prefix: c.prefix, root: p });
    }
    return out;
  }

  /** 자동 회피 중 앱이 직접 하는 것 (접두사 변경). 실행 중인 Task가 있으면 끝날 때까지 미룬다 */
  private async applyEffects(officeId: string, findings: Finding[], w: ScanWorld): Promise<Finding[]> {
    const out: Finding[] = [];
    for (const f of findings) {
      if (f.effect?.kind !== 'change-prefix') {
        out.push(f);
        continue;
      }
      const busy = (w.runtime?.tasks ?? []).filter((t) => t.status === 'running').length;
      if (busy) {
        {
          const m = msg('cf.prefix.waiting', { n: busy, to: f.effect.to });
          out.push({ ...f, key: `${f.key}:waiting`, fix: [koText(m)], fixMsg: [m] });
        }
        continue;
      }
      const r = await this.changePrefix(officeId, w.root, f.effect.to, false);
      if (isOmaError(r)) {
        const fix = [msg('cf.prefix.failed', { error: r.errorMsg ?? r.error }), msg('cf.prefix.failedFix')];
        out.push({ ...f, key: `${f.key}:failed`, severity: 'unresolvable', fix: fix.map(koText), fixMsg: fix, actions: [] });
      }
      else out.push(f);
    }
    return out;
  }

  /** `.oma/config.json`의 prefix만 바꾸고 런타임을 다시 띄운다 */
  private async changePrefix(officeId: string, root: string, to: string, pinned: boolean): Promise<HarnessConfig | OmaError> {
    const cfg = await readConfig(root);
    if (!cfg || 'error' in cfg) return cfg ? { error: cfg.error, status: 409 } : omaError(409, msg('cf.err.noConfig'));
    const next: HarnessConfig = { ...cfg, prefix: to };
    if (pinned) next.prefixPinned = true;
    await writeConfig(root, next);
    this.opts.log?.('harness prefix changed', { office: officeId, from: cfg.prefix, to });
    await this.opts.runtimes?.restart(officeId);
    return next;
  }

  private async save(s: OfficeState): Promise<void> {
    try {
      await saveConflicts(s.root, s.file);
    } catch (e) {
      this.opts.log?.('conflicts save failed', { err: String(e) });
    }
  }

  /** id로 충돌 찾기 (불러온 오피스에서) */
  private find(id: string): { officeId: string; s: OfficeState; c: Conflict } | undefined {
    for (const [officeId, s] of this.states) {
      const c = s.file.conflicts.find((x) => x.id === id);
      if (c) return { officeId, s, c };
    }
    return undefined;
  }

  /** The office a conflict belongs to (sec-26: the server's lock guard needs it for /api/conflicts/:id/actions) */
  officeOf(conflictId: string): string | undefined {
    return this.find(conflictId)?.officeId;
  }

  /**
   * 해결 조치 (앱 권한 안의 것만):
   * accept · change-prefix · grant-git:<역할> · revoke-git:<역할> · revoke-write:<역할> · role-to-claude:<역할>
   * · exclude-pane:<이름> · include-pane:<이름> · skip-held · rescan
   */
  async action(conflictId: string, actionId: string): Promise<ActionResult> {
    const hit = this.find(conflictId);
    if (!hit) return { error: 'unknown conflict', status: 404 };
    const { officeId, s, c } = hit;
    if (actionId !== 'rescan' && !c.actions.some((a) => a.id === actionId)) return omaError(400, msg('cf.err.notAction', { action: actionId }));
    const [verb, arg = ''] = splitAction(actionId);
    const resolve = (why: Msg) => {
      if (c.severity === 'unresolvable' && c.resolvedAt === undefined) {
        c.resolvedAt = this.now();
        c.resolution = koText(why);
        c.resolutionMsg = why;
      }
    };
    switch (verb) {
      case 'rescan':
        break;
      case 'accept':
        if (!s.file.dismissed.includes(c.key)) s.file.dismissed.push(c.key);
        resolve(msg('cf.res.accepted'));
        break;
      case 'change-prefix': {
        const info = await this.opts.info(officeId);
        if (isOmaError(info)) return info;
        const world = { root: info.root, panes: this.opts.panes?.() ?? [], others: await this.others(info.root) };
        const to = checkPrefix(info.config.prefix, world).suggestion;
        const r = await this.changePrefix(officeId, info.root, to, true);
        if (isOmaError(r)) return r;
        resolve(msg('cf.res.prefix', { to }));
        break;
      }
      case 'grant-git':
      case 'revoke-git':
      case 'revoke-write':
      case 'role-to-claude': {
        const r = await editRole(s.root, arg, (role) => {
          if (verb === 'grant-git') role.permissions.git = 'write';
          else if (verb === 'revoke-git') role.permissions.git = 'read';
          else if (verb === 'revoke-write') role.permissions.write = false;
          else {
            role.kind = 'claude';
            if (role.prefer === 'codex') delete role.prefer;
          }
        });
        if (isOmaError(r)) return r;
        resolve(msg('cf.res.role', { role: arg }));
        break;
      }
      case 'exclude-pane':
        if (arg && !s.file.excluded.includes(arg)) s.file.excluded.push(arg);
        resolve(msg('cf.res.excluded', { name: arg }));
        break;
      case 'include-pane':
        s.file.excluded = s.file.excluded.filter((n) => n !== arg);
        break;
      case 'skip-held': {
        const rt = this.opts.runtimes?.running(officeId);
        for (const t of rt?.tasks() ?? []) if (t.status === 'queued' && t.attention === 'conflict-hold') await rt!.patch(t.id, { status: 'skipped' });
        resolve(msg('cf.res.skipped'));
        break;
      }
      default:
        return omaError(400, msg('cf.err.unknownAction', { action: actionId }));
    }
    await this.save(s);
    const r = await this.scan(officeId);
    if (isOmaError(r)) return r;
    return { conflict: r.find((x) => x.id === c.id) ?? c, conflicts: r };
  }

  /** 열린(해결 필요) 충돌 수 */
  openCount(officeId: string): number {
    return this.states.get(officeId)?.file.conflicts.filter(isOpenConflict).length ?? 0;
  }
}

const splitAction = (id: string): [string, string?] => {
  const i = id.indexOf(':');
  return i < 0 ? [id] : [id.slice(0, i), id.slice(i + 1)];
};

/** 이번 결과의 보류 (외부 사용 중·승인 모드 담당, 쓰기 Task) */
export function holdsOf(findings: readonly Finding[]): ConflictHolds {
  const agentParts: Record<string, MsgParam[]> = {};
  const writeParts: MsgParam[] = [];
  for (const f of findings) {
    const e: Effect | undefined = f.effect;
    if (e?.kind === 'hold-agent') (agentParts[e.name] ??= []).push(e.reasonMsg ?? e.reason);
    else if (e?.kind === 'hold-writes') writeParts.push(e.reasonMsg ?? e.reason);
  }
  // 사유가 모두 문자열이면 예전처럼 " · "로 잇고, 코드가 있으면 언어마다 그려지게 Msg로
  const join = (parts: MsgParam[]): string | Msg => (parts.every((p) => typeof p === 'string') ? parts.join(' · ') : (joinDot(parts) as Msg));
  const agents: Record<string, string | Msg> = {};
  for (const [name, parts] of Object.entries(agentParts)) agents[name] = join(parts);
  return writeParts.length ? { agents, writeTasks: join(writeParts) } : { agents };
}

/** `.oma/roles/` 안에서 이름이 name인 역할 파일을 고친다 (이 앱의 파일만) */
async function editRole(root: string, name: string, change: (role: RoleDef) => void): Promise<RoleDef | OmaError> {
  const dir = join(root, OMA_DIR, 'roles');
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
  } catch {
    return omaError(404, msg('cf.err.noRoles'));
  }
  for (const file of files) {
    const path = join(dir, file);
    const { role } = parseRole(await readRegularText(path), { file });
    if (!role || role.name !== name) continue;
    change(role);
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, serializeRole(role));
    await rename(tmp, path);
    return role;
  }
  return omaError(404, msg('cf.err.noRole', { role: name }));
}
