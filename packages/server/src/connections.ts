import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LicenseProviderConfig } from '@oma/ee/license';
import { isSummaryLang, keyOptional, msg, parsePricing, PROVIDERS, REMOTE_DEFAULT_PORT, type ConnectionInfo, type ConnectionInput, type HarnessOrchestration, type HarnessUserSettings, type Msg, type PricingTable, type Provider, type RemoteSettings, type SummaryLang, type TeamRecord } from '@oma/shared';
import { orchestrationError } from '@oma/harness-core';

/** config.json에 저장되는 연결 (apiKey 원문 포함 — 이 파일 밖으로 내보내지 않는다) */
export interface Connection extends ConnectionInput {
  id: string;
}

interface ConfigFile {
  connections: Connection[];
  /** 단가 덮어쓰기 (USD / 1M 토큰, 기본 단가표와 같은 형식) */
  pricing?: unknown;
  /** Team features (ee/): off unless `enabled: true` (or OMA_EE=1) */
  ee?: unknown;
  /**
   * "Start missing agents automatically" per office (key = repo root, D49). Lives here, not in `.oma/`,
   * so a repository can never turn it on for itself.
   */
  autoStart?: unknown;
  /**
   * Offices (key = repo root) where a takeover once didn't complete (sec-29 S29-2 c): from then on this server never hands the
   * office over by itself — only on [Hand over] from an open screen. Here, not in `.oma/`, so the repository can't clear it
   */
  takeoverConfirm?: unknown;
  /**
   * dev3-57 "한 명 더": roles the user OK'd for one more pane (key = repo root, same shape as a team record but only those
   * roles). Not the team approval: it never turns auto-start on and never answers a team change (D78)
   */
  scaleApproved?: unknown;
  /** Phone access (B40): { enabled, bind, port }. Off unless the user turns it on in the local UI */
  remote?: unknown;
  /** The web app's language (dev-70): result summaries are written in it. Only the local UI sets it */
  uiLang?: unknown;
  /** Harness settings per office (key = repo root, sec-25 S25-4): orchestration, daily caps, consent. Never in `.oma/` */
  harness?: unknown;
}

/** `harness[root]` (lenient: bad values dropped → defaults) */
/** a stored team approval (D78); anything malformed = no approval */
export function parseTeamRecord(v: unknown): TeamRecord | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const r = v as Partial<TeamRecord>;
  const str = (x: unknown) => typeof x === 'string';
  if (r.v !== 1 || !str(r.prefix) || !str(r.fingerprint) || !str(r.approvedAt) || !Array.isArray(r.roles) || typeof r.repo !== 'object' || r.repo === null) return undefined;
  const repo = r.repo as Partial<TeamRecord['repo']>;
  if (!str(repo.rootCommit) || !str(repo.commonDir) || !str(repo.origin)) return undefined;
  const roles = r.roles.filter((x): x is TeamRecord['roles'][number] => typeof x === 'object' && x !== null && str((x as { name?: unknown }).name) && Array.isArray((x as { paths?: unknown }).paths));
  return { v: 1, approvedAt: r.approvedAt!, prefix: r.prefix!, fingerprint: r.fingerprint!, repo: { rootCommit: repo.rootCommit!, commonDir: repo.commonDir!, origin: repo.origin! }, roles };
}

export function parseHarnessUserSettings(raw: unknown): HarnessUserSettings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const orchestration = typeof r.orchestration === 'object' && r.orchestration !== null && !orchestrationError(r.orchestration) ? { ...(r.orchestration as Partial<HarnessOrchestration>) } : {};
  const caps = typeof r.dailyCaps === 'object' && r.dailyCaps !== null ? (r.dailyCaps as Record<string, unknown>) : {};
  const cap = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100 ? v : undefined);
  const dailyCaps: HarnessUserSettings['dailyCaps'] = {};
  if (cap(caps.specialists)) dailyCaps.specialists = cap(caps.specialists)!;
  if (cap(caps.replans)) dailyCaps.replans = cap(caps.replans)!;
  const c = typeof r.consent === 'object' && r.consent !== null ? (r.consent as Record<string, unknown>) : {};
  const declined = typeof r.declinedLocal === 'object' && r.declinedLocal !== null && !orchestrationError(r.declinedLocal) ? { declinedLocal: { ...(r.declinedLocal as Partial<HarnessOrchestration>) } } : {};
  return { orchestration, dailyCaps, consent: { alwaysAllowSpecialists: c.alwaysAllowSpecialists === true, crossModelReview: c.crossModelReview === true, mcpRoles: c.mcpRoles === true }, ...declined };
}

/** `ee` in config.json */
export interface EeConfig {
  enabled: boolean;
  license: LicenseProviderConfig;
}

/** Lenient parse: unknown fields/types are ignored */
export function parseEeConfig(raw: unknown): EeConfig {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const l = typeof r.license === 'object' && r.license !== null ? (r.license as Record<string, unknown>) : {};
  const license: LicenseProviderConfig = {};
  if (l.provider === 'polar' || l.provider === 'mock') license.provider = l.provider;
  if (typeof l.organizationId === 'string' && l.organizationId.trim()) license.organizationId = l.organizationId.trim();
  if (l.sandbox === true) license.sandbox = true;
  return { enabled: r.enabled === true, license };
}

/** `remote` in config.json (lenient: anything odd → off / default port) */
export function parseRemoteSettings(raw: unknown): RemoteSettings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const port = typeof r.port === 'number' && Number.isInteger(r.port) && r.port >= 1024 && r.port <= 65535 ? r.port : REMOTE_DEFAULT_PORT;
  return { enabled: r.enabled === true, bind: typeof r.bind === 'string' ? r.bind.trim() : '', port };
}

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.OMA_CONFIG ?? join(homedir(), '.oh-my-agents', 'config.json');
}

/** sk-ant-abc...wxyz → sk-...wxyz. 짧은 키는 전부 가린다. */
export function maskKey(key: string): string {
  if (key.length < 12) return '••••';
  return `${key.slice(0, 3)}...${key.slice(-4)}`;
}

export function toInfo(c: Connection): ConnectionInfo {
  const info: ConnectionInfo = { id: c.id, provider: c.provider, name: c.name, model: c.model, apiKeyMasked: maskKey(c.apiKey) };
  if (c.baseUrl) info.baseUrl = c.baseUrl;
  return info;
}

/** 외부 입력 검증. 잘못되면 이유 (메시지 코드, 키 값은 넣지 않음). */
export function parseConnectionInput(raw: unknown): ConnectionInput | Msg {
  if (typeof raw !== 'object' || raw === null) return msg('val.bodyObject');
  const r = raw as Record<string, unknown>;
  const provider = r.provider;
  if (typeof provider !== 'string' || !PROVIDERS.includes(provider as Provider)) return msg('conn.provider', { list: PROVIDERS.join(' | ') });
  const name = typeof r.name === 'string' ? r.name.trim() : '';
  const apiKey = typeof r.apiKey === 'string' ? r.apiKey.trim() : '';
  const model = typeof r.model === 'string' ? r.model.trim() : '';
  const baseUrl = typeof r.baseUrl === 'string' ? r.baseUrl.trim().replace(/\/+$/, '') : '';
  if (!name) return msg('val.required', { field: 'name' });
  if (!model) return msg('val.required', { field: 'model' });
  if (provider === 'openai-compatible' && !baseUrl) return msg('conn.baseUrlRequired');
  if (baseUrl && !/^https?:\/\//.test(baseUrl)) return msg('conn.baseUrlScheme');
  // 로컬 OpenAI 호환 서버(LM Studio · llama.cpp 등)는 키 없이 쓴다
  if (!apiKey && !keyOptional({ provider: provider as Provider, baseUrl })) return msg('val.required', { field: 'apiKey' });
  const out: ConnectionInput = { provider: provider as Provider, name, apiKey, model };
  if (baseUrl) out.baseUrl = baseUrl;
  return out;
}

/** ~/.oh-my-agents/config.json 읽기/쓰기. 디렉터리 0700, 파일 0600. */
export class ConnectionStore {
  private cache: ConfigFile | undefined;

  constructor(readonly path: string = defaultConfigPath()) {}

  private async load(): Promise<ConfigFile> {
    if (this.cache) return this.cache;
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as Partial<ConfigFile>;
      this.cache = { ...parsed, connections: Array.isArray(parsed.connections) ? parsed.connections : [] };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`설정 파일을 읽지 못했습니다: ${this.path}`);
      this.cache = { connections: [] };
    }
    return this.cache;
  }

  private async save(cfg: ConfigFile): Promise<void> {
    const dir = dirname(this.path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    // 임시 파일에 0600으로 쓰고 바꿔치기 (중간에 죽어도 기존 파일이 깨지지 않게).
    // Unique name + 'wx': created fresh with 0600 at open (never follows/reuses an existing file or symlink)
    const tmp = `${this.path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.path);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    this.cache = cfg;
  }

  /** config.json의 pricing (잘못된 항목은 버림). 없으면 {} */
  async pricing(): Promise<PricingTable> {
    try {
      return parsePricing((await this.load()).pricing);
    } catch {
      return {};
    }
  }

  /** config.json의 ee (팀 기능). 읽지 못하면 꺼짐 */
  async ee(): Promise<EeConfig> {
    try {
      return parseEeConfig((await this.load()).ee);
    } catch {
      return parseEeConfig(undefined);
    }
  }

  /** 자동 시작 동의 (저장소 최상위 경로마다). 읽지 못하면 꺼짐 */
  /** auto-start consent (D49) = an approved team exists for this repo (D78: the value is now a team record; legacy `true` still counts) */
  async autoStart(root: string): Promise<boolean> {
    return !!(await this.teamRecord(root));
  }

  /** on: keep the approval if there is one (else the legacy `true`); off: forget it */
  async setAutoStart(root: string, on: boolean): Promise<void> {
    const have = await this.teamRecord(root);
    await this.setTeamRecord(root, on ? (have ?? true) : undefined);
  }

  /** D78 (dev-79): the team approved for this repo root — a record, the pre-dev-79 `true`, or none */
  async teamRecord(root: string): Promise<TeamRecord | true | undefined> {
    try {
      const m = (await this.load()).autoStart;
      const v = typeof m === 'object' && m !== null ? (m as Record<string, unknown>)[root] : undefined;
      return v === true ? true : parseTeamRecord(v);
    } catch {
      return undefined;
    }
  }

  async setTeamRecord(root: string, rec: TeamRecord | true | undefined): Promise<void> {
    const cfg = await this.load();
    const prev = typeof cfg.autoStart === 'object' && cfg.autoStart !== null ? (cfg.autoStart as Record<string, unknown>) : {};
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prev)) if (k !== root && (v === true || parseTeamRecord(v))) next[k] = v;
    if (rec) next[root] = rec;
    await this.save({ ...cfg, autoStart: next });
  }

  /** dev3-57: the roles OK'd for "한 명 더" in this repo (see `scaleApproved`) */
  async scaleRecord(root: string): Promise<TeamRecord | undefined> {
    try {
      const m = (await this.load()).scaleApproved;
      return parseTeamRecord(typeof m === 'object' && m !== null ? (m as Record<string, unknown>)[root] : undefined);
    } catch {
      return undefined;
    }
  }

  async setScaleRecord(root: string, rec: TeamRecord | undefined): Promise<void> {
    const cfg = await this.load();
    const prev = typeof cfg.scaleApproved === 'object' && cfg.scaleApproved !== null ? (cfg.scaleApproved as Record<string, unknown>) : {};
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(prev)) if (k !== root && parseTeamRecord(v)) next[k] = v;
    if (rec) next[root] = rec;
    await this.save({ ...cfg, scaleApproved: next });
  }

  /** 이 오피스는 이어받기를 넘겨줄 때 사람의 [넘겨주기]가 필요한가 (S29-2 c). 읽지 못하면 true (안전한 쪽) */
  async takeoverConfirm(root: string): Promise<boolean> {
    try {
      const m = (await this.load()).takeoverConfirm;
      return typeof m === 'object' && m !== null && (m as Record<string, unknown>)[root] === true;
    } catch {
      return true;
    }
  }

  async setTakeoverConfirm(root: string, on: boolean): Promise<void> {
    const cfg = await this.load();
    const prev = typeof cfg.takeoverConfirm === 'object' && cfg.takeoverConfirm !== null ? (cfg.takeoverConfirm as Record<string, unknown>) : {};
    const next: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(prev)) if (v === true && k !== root) next[k] = true;
    if (on) next[root] = true;
    await this.save({ ...cfg, takeoverConfirm: next });
  }

  /** 하네스 사용자 설정 (저장소 최상위마다). 읽지 못하면 기본값 */
  async harnessSettings(root: string): Promise<HarnessUserSettings> {
    try {
      const m = (await this.load()).harness;
      return parseHarnessUserSettings(typeof m === 'object' && m !== null ? (m as Record<string, unknown>)[root] : undefined);
    } catch {
      return parseHarnessUserSettings(undefined);
    }
  }

  async setHarnessSettings(root: string, next: HarnessUserSettings): Promise<HarnessUserSettings> {
    const cfg = await this.load();
    const prev = typeof cfg.harness === 'object' && cfg.harness !== null ? (cfg.harness as Record<string, unknown>) : {};
    const clean = parseHarnessUserSettings(next);
    await this.save({ ...cfg, harness: { ...prev, [root]: clean } });
    return clean;
  }

  /** The web app's language (summary language for harness agents). Unset/unreadable → en */
  async uiLang(): Promise<SummaryLang> {
    try {
      const v = (await this.load()).uiLang;
      return isSummaryLang(v) ? v : 'en';
    } catch {
      return 'en';
    }
  }

  /** Writes only when it changes (the web sends it on every load) */
  async setUiLang(lang: SummaryLang): Promise<void> {
    const cfg = await this.load();
    if (cfg.uiLang === lang) return;
    await this.save({ ...cfg, uiLang: lang });
  }

  /** Phone access settings. Unreadable → off */
  async remote(): Promise<RemoteSettings> {
    try {
      return parseRemoteSettings((await this.load()).remote);
    } catch {
      return parseRemoteSettings(undefined);
    }
  }

  async setRemote(settings: RemoteSettings): Promise<void> {
    const cfg = await this.load();
    await this.save({ ...cfg, remote: { enabled: settings.enabled, bind: settings.bind, port: settings.port } });
  }

  async list(): Promise<Connection[]> {
    return [...(await this.load()).connections];
  }

  async get(id: string): Promise<Connection | undefined> {
    return (await this.load()).connections.find((c) => c.id === id);
  }

  async add(input: ConnectionInput): Promise<Connection> {
    const cfg = await this.load();
    const conn: Connection = { id: randomBytes(4).toString('hex'), ...input };
    await this.save({ ...cfg, connections: [...cfg.connections, conn] });
    return conn;
  }

  async remove(id: string): Promise<boolean> {
    const cfg = await this.load();
    const rest = cfg.connections.filter((c) => c.id !== id);
    if (rest.length === cfg.connections.length) return false;
    await this.save({ ...cfg, connections: rest });
    return true;
  }
}
