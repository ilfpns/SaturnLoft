import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentOffice } from '@oma/shared';

/**
 * dev2-56 (qa-38 A1): projects the user set a team up in (or ran goals / tasks in) stay listed until the user removes them.
 * Offices otherwise come from live agents only, and bare transcript sessions age out after 30 min (`DEFAULT_MAX_AGE_MS`) —
 * that rule still applies to a plain Claude session without a project team.
 *
 * Kept in the user-owned `~/.oh-my-agents/projects.json` (dir 0700, file 0600, like config.json). Only the office id, name and
 * repo root — nothing from the repo. An entry whose folder is gone isn't listed (the user removes it, or it comes back)
 */
export interface KeptProject extends AgentOffice {
  keptAt: number;
}

export interface ProjectListOptions {
  /** JSON file; none = memory only (tests) */
  file?: string;
  exists?: (path: string) => boolean;
  now?: () => number;
  onChange?: (list: AgentOffice[]) => void;
}

/** does this repo root have a project team (`.oma/roles`) or goal / task history (`.oma/tasks/state.json`)? */
export function hasTeamOrHistory(root: string, exists: (p: string) => boolean = existsSync): boolean {
  return exists(join(root, '.oma', 'roles')) || exists(join(root, '.oma', 'tasks', 'state.json'));
}

export class ProjectList {
  private readonly items = new Map<string, KeptProject>();
  private readonly exists: (path: string) => boolean;
  private readonly now: () => number;
  onChange: ((list: AgentOffice[]) => void) | undefined;

  constructor(private readonly opts: ProjectListOptions = {}) {
    this.exists = opts.exists ?? existsSync;
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange;
    this.load();
  }

  private load(): void {
    if (!this.opts.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.opts.file, 'utf8')) as { projects?: unknown };
      for (const p of Array.isArray(raw.projects) ? raw.projects : []) {
        const x = p as Partial<KeptProject>;
        if (typeof x.id === 'string' && typeof x.path === 'string' && x.path && typeof x.name === 'string') this.items.set(x.id, { id: x.id, name: x.name, path: x.path, keptAt: typeof x.keptAt === 'number' ? x.keptAt : 0 });
      }
    } catch {
      // no file yet (or unreadable): start empty
    }
  }

  private save(): void {
    if (!this.opts.file) return;
    mkdirSync(dirname(this.opts.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.opts.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, projects: [...this.items.values()] }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.opts.file);
  }

  /** kept projects whose folder still exists */
  list(): AgentOffice[] {
    return [...this.items.values()].filter((p) => this.exists(p.path)).map(({ id, name, path }) => ({ id, name, path }));
  }

  has(id: string): boolean {
    return this.items.has(id);
  }

  /** keep an office (a repo root). Same id + name + path → no change */
  keep(o: AgentOffice): boolean {
    if (!o.path) return false;
    const had = this.items.get(o.id);
    if (had && had.name === o.name && had.path === o.path) return false;
    this.items.set(o.id, { id: o.id, name: o.name, path: o.path, keptAt: had?.keptAt ?? this.now() });
    this.changed();
    return true;
  }

  /** the user removed it from the list */
  forget(id: string): boolean {
    if (!this.items.delete(id)) return false;
    this.changed();
    return true;
  }

  private changed(): void {
    try {
      this.save();
    } catch {
      // the list still works in memory; the next change tries again
    }
    this.onChange?.(this.list());
  }
}
