import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { RepoIdentity, RoleDef, TeamChange, TeamCheckView, TeamRecord, TeamRoleSummary } from '@oma/shared';
import type { GitRunner } from '../../git/exec.ts';
import { parseRemotes, redactUrl } from '../../git/parse.ts';

/**
 * D78 "reconnect without asking again" (plan-11 §5.5, plan-13 §5.3, plan-16 S4 — dev-79).
 * The approval lives where the auto-start consent (D49) always lived: `~/.oh-my-agents/config.json` autoStart[<repo root>],
 * now a record instead of `true` — one store, so "approved this team" and "start missing agents" can't disagree.
 * - repo identity: root commit · real git common dir · origin URL (redacted). Any difference = no approval (full ask)
 * - rolesFingerprint: per role {name, kind, runner, model, orchestrator, write, git, paths, permissionMode} — the role
 *   body is not in it (D78 A): a body-only change reconnects; the role-trust hold (D92) still shows it as a notice
 * - same → reconnect; changed → only the changes; weaker ones (more power for an agent) ask once, narrowing updates quietly
 */

export function roleSummary(r: RoleDef): TeamRoleSummary {
  const pm = r.extra?.permissionMode;
  return {
    name: r.name,
    kind: r.kind,
    runner: r.runner ?? 'auto',
    model: r.model ?? '',
    orchestrator: !!r.orchestrator,
    write: !!r.permissions.write,
    git: r.permissions.git,
    paths: [...r.permissions.paths].sort(),
    permissionMode: typeof pm === 'string' ? pm : 'default',
  };
}

export function rolesFingerprint(roles: readonly TeamRoleSummary[]): string {
  const canonical = [...roles].sort((a, b) => a.name.localeCompare(b.name)).map((r) => [r.name, r.kind, r.runner, r.model, r.orchestrator, r.write, r.git, r.paths, r.permissionMode]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export async function repoIdentity(runner: GitRunner, root: string, commonDir?: string): Promise<RepoIdentity> {
  const git = (args: string[]) => runner.git(args, { cwd: root }).catch(() => '');
  const roots = (await git(['rev-list', '--max-parents=0', 'HEAD'])).split('\n').map((s) => s.trim()).filter(Boolean).sort();
  const common = commonDir ?? (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  const remotes = parseRemotes(await git(['remote', '-v']));
  const origin = remotes.get('origin') ?? '';
  return { rootCommit: roots[0] ?? '', commonDir: common ? await realpath(common).catch(() => common) : '', origin: origin ? redactUrl(origin) : '' };
}

const GIT_RANK: Record<string, number> = { none: 0, read: 1, write: 2 };
/** permission modes that let an agent act without asking (anything else counts as the default) */
const LOOSE_MODES = new Set(['acceptEdits', 'bypassPermissions', 'auto', 'dontAsk']);

/** differences between the approved team and now, each marked weaker (an agent gets more) or not */
export function teamChanges(rec: Pick<TeamRecord, 'prefix' | 'roles'>, prefix: string, roles: readonly TeamRoleSummary[]): TeamChange[] {
  const out: TeamChange[] = [];
  if (rec.prefix !== prefix) out.push({ role: '', kind: 'prefix', from: rec.prefix, to: prefix, weaker: true });
  const before = new Map(rec.roles.map((r) => [r.name, r]));
  const now = new Map(roles.map((r) => [r.name, r]));
  for (const r of roles) if (!before.has(r.name)) out.push({ role: r.name, kind: 'added', weaker: true });
  for (const r of rec.roles) if (!now.has(r.name)) out.push({ role: r.name, kind: 'removed', weaker: false });
  for (const [name, a] of before) {
    const b = now.get(name);
    if (!b) continue;
    const add = (field: NonNullable<TeamChange['field']>, from: string, to: string, weaker: boolean) => from !== to && out.push({ role: name, kind: 'changed', field, from, to, weaker });
    add('kind', a.kind, b.kind, true);
    add('runner', a.runner, b.runner, true);
    add('model', a.model, b.model, true);
    add('orchestrator', String(a.orchestrator), String(b.orchestrator), !a.orchestrator && b.orchestrator);
    add('write', String(a.write), String(b.write), !a.write && b.write);
    add('git', a.git, b.git, (GIT_RANK[b.git] ?? 2) > (GIT_RANK[a.git] ?? 2));
    // paths: any path not approved before widens it; [] means "anywhere" for a write role
    // sec-33 S33-2: dropping an exclusion (`!…`) widens too
    const wider = (b.paths.length === 0 && a.paths.length > 0) || b.paths.some((p) => !p.trim().startsWith('!') && !a.paths.includes(p)) || a.paths.some((p) => p.trim().startsWith('!') && !b.paths.includes(p));
    add('paths', a.paths.join(', ') || '*', b.paths.join(', ') || '*', a.paths.length > 0 && wider);
    add('permissionMode', a.permissionMode, b.permissionMode, LOOSE_MODES.has(b.permissionMode) && !LOOSE_MODES.has(a.permissionMode));
  }
  return out;
}

/**
 * dev3-54 (qa-33 B1): which of these roles may not start until the user approves the team change — the roles that got more
 * power (or were added outside the app). Another repo, or a widened prefix, holds every role
 */
export function pendingRoles(view: TeamCheckView, names: readonly string[]): string[] {
  if (view.state === 'repo-changed') return [...names];
  if (view.state !== 'changed') return [];
  const weaker = view.changes.filter((c) => c.weaker);
  if (weaker.some((c) => c.kind === 'prefix')) return [...names];
  const roles = new Set(weaker.map((c) => c.role));
  return names.filter((n) => roles.has(n));
}

const sameRepo = (a: RepoIdentity, b: RepoIdentity) =>
  // a field that was unknown when approving (no commit yet, no origin) doesn't block; a known one must match
  (!a.rootCommit || a.rootCommit === b.rootCommit) && (!a.commonDir || a.commonDir === b.commonDir) && (!a.origin || a.origin === b.origin);

export interface TeamStore {
  get(root: string): Promise<TeamRecord | true | undefined>;
  set(root: string, rec: TeamRecord | undefined): Promise<void>;
  /** dev3-57: roles OK'd for "한 명 더" only (kept apart from the team record: no auto-start, no D78 answer) */
  getScale?(root: string): Promise<TeamRecord | undefined>;
  setScale?(root: string, rec: TeamRecord | undefined): Promise<void>;
}

export interface TeamInfo {
  root: string;
  prefix: string;
  roles: readonly RoleDef[];
}

export class TeamTrust {
  constructor(private readonly opts: { store: TeamStore; runner: GitRunner; now?: () => Date }) {}

  private async current(info: TeamInfo): Promise<{ repo: RepoIdentity; roles: TeamRoleSummary[]; fingerprint: string }> {
    const roles = info.roles.map(roleSummary);
    return { repo: await repoIdentity(this.opts.runner, info.root), roles, fingerprint: rolesFingerprint(roles) };
  }

  private record(info: TeamInfo, cur: { repo: RepoIdentity; roles: TeamRoleSummary[]; fingerprint: string }): TeamRecord {
    return { v: 1, approvedAt: (this.opts.now?.() ?? new Date()).toISOString(), repo: cur.repo, prefix: info.prefix, fingerprint: cur.fingerprint, roles: cur.roles };
  }

  /**
   * Compare with the approval. A legacy `true` (consent before dev-79) becomes a record of what is there now (trust on first use —
   * the same thing the old flag allowed). Only narrowing changes → the record follows quietly (plan-11 §5.5)
   */
  async check(info: TeamInfo): Promise<TeamCheckView> {
    const have = await this.opts.store.get(info.root).catch(() => undefined);
    if (!have) return { state: 'none' };
    const cur = await this.current(info);
    if (have === true) {
      await this.opts.store.set(info.root, this.record(info, cur));
      return { state: 'ok' };
    }
    if (!sameRepo(have.repo, cur.repo)) return { state: 'repo-changed' };
    if (have.fingerprint === cur.fingerprint && have.prefix === info.prefix) return { state: 'ok' };
    const changes = teamChanges(have, info.prefix, cur.roles);
    if (!changes.some((c) => c.weaker)) {
      await this.opts.store.set(info.root, this.record(info, cur));
      return { state: 'ok' };
    }
    return { state: 'changed', changes };
  }

  /**
   * the user approved this team (wizard done · start with "don't ask again" · [Reconnect as it is] · role change accepted).
   * keep (dev3-55): roles whose file waits on its own role-trust card — their approved entry stays as it was (a new one stays
   * out), so this approval can't decide that card's change
   */
  async approve(info: TeamInfo, keep: readonly string[] = []): Promise<TeamRecord> {
    const cur = await this.current(info);
    const have = keep.length ? await this.opts.store.get(info.root).catch(() => undefined) : undefined;
    const old = have && have !== true ? have.roles : [];
    const roles = keep.length ? [...cur.roles.filter((r) => !keep.includes(r.name)), ...old.filter((r) => keep.includes(r.name))] : cur.roles;
    const rec = this.record(info, { ...cur, roles, fingerprint: rolesFingerprint(roles) });
    await this.opts.store.set(info.root, rec);
    return rec;
  }

  /** only when there already is an approval (role change accepted while auto-start is on) */
  async refresh(info: TeamInfo): Promise<void> {
    if (await this.opts.store.get(info.root).catch(() => undefined)) await this.approve(info);
  }

  /**
   * dev2-44 (qa-29 B4): the user accepted new roles from a chat proposal (NS1b) — that accept is the approval of those roles only.
   * Adds them to an existing record of the same repo; anything else that changed since stays a pending change (nothing else widens).
   * No record (or legacy `true`, or another repo) → nothing (the next check / wizard decides as before)
   */
  async addRoles(info: TeamInfo, names: readonly string[]): Promise<boolean> {
    const have = await this.opts.store.get(info.root).catch(() => undefined);
    if (!have || have === true) return false;
    const cur = await this.current(info);
    if (!sameRepo(have.repo, cur.repo)) return false;
    const known = new Set(have.roles.map((r) => r.name));
    const add = cur.roles.filter((r) => names.includes(r.name) && !known.has(r.name));
    if (!add.length) return false;
    const roles = [...have.roles, ...add];
    await this.opts.store.set(info.root, { ...have, approvedAt: (this.opts.now?.() ?? new Date()).toISOString(), roles, fingerprint: rolesFingerprint(roles) });
    return true;
  }

  /**
   * dev2-46 "한 명 더": is this role in the approved team exactly as it is now (same repo, same prefix, same summary)?
   * Another pane of an approved role doesn't change the team, so it needs no new approval — but a role that isn't in the
   * record (or got more power since) can't be multiplied around the D78 question. Runs check() first (legacy / narrowing upgrade)
   */
  async roleApproved(info: TeamInfo, name: string): Promise<boolean> {
    await this.check(info);
    const role = info.roles.find((r) => r.name === name);
    if (!role) return false;
    const want = rolesFingerprint([roleSummary(role)]);
    let cur: Awaited<ReturnType<TeamTrust['current']>> | undefined;
    const same = async (have: TeamRecord) => {
      if (have.prefix !== info.prefix) return false;
      const rec = have.roles.find((r) => r.name === name);
      if (!rec || rolesFingerprint([rec]) !== want) return false;
      cur ??= await this.current(info);
      return sameRepo(have.repo, cur.repo);
    };
    const have = await this.opts.store.get(info.root).catch(() => undefined);
    if (have && have !== true && (await same(have))) return true;
    // dev3-57: or the user OK'd exactly this role (as it is now) for one more pane
    const scale = await this.opts.store.getScale?.(info.root).catch(() => undefined);
    return !!scale && (await same(scale));
  }

  /**
   * dev3-57 "한 명 더 띄울까요? [띄우기]": the user OK'd this role as it is now for one more pane. Kept in its own record, so it
   * never turns auto-start on, never approves the team and never answers a pending team change; a later change to the role
   * (more power) makes roleApproved false again. false = no such role, or no place to keep it
   */
  async approveRole(info: TeamInfo, name: string): Promise<boolean> {
    const role = info.roles.find((r) => r.name === name);
    if (!role || !this.opts.store.setScale) return false;
    const cur = await this.current(info);
    const have = await this.opts.store.getScale?.(info.root).catch(() => undefined);
    const keep = have && have.prefix === info.prefix && sameRepo(have.repo, cur.repo) ? have.roles.filter((r) => r.name !== name && info.roles.some((x) => x.name === r.name)) : [];
    const roles = [...keep, roleSummary(role)];
    await this.opts.store.setScale(info.root, this.record(info, { ...cur, roles, fingerprint: rolesFingerprint(roles) }));
    return true;
  }

  /**
   * dev3-55: the user accepted a role file that changed (or appeared) outside the app on its role-trust card, which listed
   * this role's team change too — record exactly these roles as they are now (added, changed or gone); nothing else moves.
   * No record (or another repo) → nothing (as addRoles)
   */
  async acceptRoles(info: TeamInfo, names: readonly string[]): Promise<boolean> {
    const have = await this.opts.store.get(info.root).catch(() => undefined);
    if (!have || have === true) return false;
    const cur = await this.current(info);
    if (!sameRepo(have.repo, cur.repo)) return false;
    const pick = new Set(names);
    const now = new Map(cur.roles.filter((r) => pick.has(r.name)).map((r) => [r.name, r]));
    const roles = [...have.roles.filter((r) => !pick.has(r.name)), ...have.roles.filter((r) => pick.has(r.name) && now.has(r.name)).map((r) => now.get(r.name)!), ...[...now.values()].filter((r) => !have.roles.some((x) => x.name === r.name))];
    if (rolesFingerprint(roles) === have.fingerprint) return false;
    await this.opts.store.set(info.root, { ...have, approvedAt: (this.opts.now?.() ?? new Date()).toISOString(), roles, fingerprint: rolesFingerprint(roles) });
    return true;
  }

  /**
   * dev3-52 (qa-31 #8): the user removed roles in the Team roles editor — drop them from the record too, so a removal never
   * lingers as a "changed" item next to other pending changes. Removing is never weaker; nothing else in the record moves
   */
  async removeRoles(info: TeamInfo, names: readonly string[]): Promise<boolean> {
    const have = await this.opts.store.get(info.root).catch(() => undefined);
    if (!have || have === true) return false;
    if (!sameRepo(have.repo, await repoIdentity(this.opts.runner, info.root))) return false;
    const gone = new Set(names.filter((n) => !info.roles.some((r) => r.name === n)));
    const roles = have.roles.filter((r) => !gone.has(r.name));
    if (roles.length === have.roles.length) return false;
    await this.opts.store.set(info.root, { ...have, approvedAt: (this.opts.now?.() ?? new Date()).toISOString(), roles, fingerprint: rolesFingerprint(roles) });
    return true;
  }

  forget(root: string): Promise<void> {
    return this.opts.store.set(root, undefined);
  }
}
