import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { freemem, loadavg, platform, totalmem } from 'node:os';
import { basename } from 'node:path';
import type { AgentResources, SystemStatus } from '@oma/shared';
import type { HerdrPane } from './adapters/herdr.ts';
import { isRecord } from './adapters/summary.ts';

export interface ProcRow {
  pid: number;
  ppid: number;
  pgid: number;
  /** CPU % (100 = 코어 하나) */
  cpu: number;
  rssKb: number;
  comm: string;
}

/** `ps -axo pid=,ppid=,pgid=,pcpu=,rss=,comm=` 출력 → 행 목록. comm은 공백을 포함할 수 있어 마지막 열 전체. */
export function parsePs(stdout: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, cpu: +m[4]!, rssKb: +m[5]!, comm: m[6]! });
  }
  return rows;
}

/**
 * CLI 에이전트 실행 파일 이름 (대소문자 구분: 데스크톱 앱 `Claude`, `Claude Helper` 등은 제외).
 * 같은 이름이라도 .app 번들 안의 것은 제외.
 */
const AI_COMM = /^(claude|codex|ollama)(\.exe)?$/;

export function isAiProcess(comm: string): boolean {
  return AI_COMM.test(basename(comm)) && !comm.includes('.app/');
}

/** AI 프로세스(claude/codex/ollama)와 그 자손(MCP 서버, 도구 명령 등)의 합. count는 AI 프로세스 자체의 수. */
export function aiProcSummary(rows: readonly ProcRow[]): SystemStatus['aiProcs'] {
  const children = new Map<number, ProcRow[]>();
  for (const r of rows) {
    const list = children.get(r.ppid);
    if (list) list.push(r);
    else children.set(r.ppid, [r]);
  }
  const roots = rows.filter((r) => isAiProcess(r.comm));
  const seen = new Set<number>();
  let cpu = 0;
  let rssKb = 0;
  const stack = [...roots];
  while (stack.length) {
    const r = stack.pop()!;
    if (seen.has(r.pid)) continue;
    seen.add(r.pid);
    cpu += r.cpu;
    rssKb += r.rssKb;
    stack.push(...(children.get(r.pid) ?? []));
  }
  return { count: roots.length, cpu: round1(cpu), rssMb: Math.round(rssKb / 1024) };
}

/** 프로세스 그룹 하나의 합 (herdr pane의 포그라운드 그룹 = 에이전트 + 그 MCP 서버·도구 명령) */
export function groupUsage(rows: readonly ProcRow[], pgid: number): { cpu: number; rssMb: number; count: number } {
  let cpu = 0;
  let rssKb = 0;
  let count = 0;
  for (const r of rows) {
    if (r.pgid !== pgid) continue;
    cpu += r.cpu;
    rssKb += r.rssKb;
    count++;
  }
  return { cpu: round1(cpu), rssMb: Math.round(rssKb / 1024), count };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** `herdr pane process-info --pane <id>` 결과 → 포그라운드 그룹과 에이전트 pid */
export function parseProcessInfo(json: unknown): { pgid: number; pid?: number } | undefined {
  if (!isRecord(json) || !isRecord(json.result) || !isRecord(json.result.process_info)) return undefined;
  const pi = json.result.process_info;
  if (typeof pi.foreground_process_group_id !== 'number') return undefined;
  const procs = Array.isArray(pi.foreground_processes) ? pi.foreground_processes : [];
  const agent = procs.find((p) => isRecord(p) && typeof p.name === 'string' && isAiProcess(p.name));
  const out: { pgid: number; pid?: number } = { pgid: pi.foreground_process_group_id };
  if (isRecord(agent) && typeof agent.pid === 'number') out.pid = agent.pid;
  return out;
}

/**
 * macOS `vm_stat` → 실제 사용 중 메모리(MB) = (active + wired + compressor가 차지한 페이지) × 페이지 크기.
 * inactive·speculative·purgeable은 바로 내줄 수 있는 캐시라 뺀다 (os.freemem()이 과장되는 이유).
 */
export function parseVmStat(text: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (label: string): number | undefined => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.?`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const active = pages('Pages active');
  const wired = pages('Pages wired down');
  const compressed = pages('Pages occupied by compressor') ?? 0;
  if (!pageSize || active === undefined || wired === undefined) return undefined;
  return Math.round(((active + wired + compressed) * pageSize) / 1048576);
}

/** Linux `/proc/meminfo` → 사용 중 메모리(MB) = MemTotal - MemAvailable */
export function parseMeminfo(text: string): number | undefined {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const total = kb('MemTotal');
  const avail = kb('MemAvailable');
  if (total === undefined || avail === undefined) return undefined;
  return Math.round((total - avail) / 1024);
}

export type Exec = (cmd: string, args: string[]) => Promise<string>;

const defaultExec: Exec = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

interface PaneProc {
  agentId: string;
  pgid: number;
  pid?: number;
  checkedAt: number;
}

export interface ResourceMonitorOptions {
  /** 자원 값을 에이전트에 붙인다 */
  setResources: (agentId: string, r: AgentResources | undefined) => void;
  /** herdr pane 목록과 바이너리 (없으면 머신 합계만) */
  panes?: () => HerdrPane[];
  herdrBin?: string;
  exec?: Exec;
  intervalMs?: number;
  /** pane의 프로세스 그룹을 다시 확인하는 주기 */
  paneRefreshMs?: number;
  now?: () => number;
}

/**
 * 10초마다 에이전트별 CPU·메모리와 머신 전체 AI 프로세스 합계를 잰다. 실패는 조용히 넘어간다.
 * 매칭: herdr pane → `herdr pane process-info`의 포그라운드 프로세스 그룹 → `ps`에서 그 그룹의 합.
 */
export class ResourceMonitor {
  private readonly exec: Exec;
  private readonly intervalMs: number;
  private readonly paneRefreshMs: number;
  private readonly now: () => number;
  private readonly paneProcs = new Map<string, PaneProc>();
  private last: SystemStatus | undefined;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(private readonly opts: ResourceMonitorOptions) {
    this.exec = opts.exec ?? defaultExec;
    this.intervalMs = opts.intervalMs ?? 10_000;
    this.paneRefreshMs = opts.paneRefreshMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    void this.sample();
    this.timer = setInterval(() => void this.sample(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 마지막 측정 (아직 없으면 OS 값만) */
  system(): SystemStatus {
    return this.last ?? { aiProcs: { count: 0, cpu: 0, rssMb: 0 }, ...osStatus(this.now()) };
  }

  async sample(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.refreshPanes();
      const rows = parsePs(await this.exec('ps', ['-axo', 'pid=,ppid=,pgid=,pcpu=,rss=,comm=']));
      const ts = this.now();
      const used = await this.usedMem();
      this.last = { aiProcs: aiProcSummary(rows), ...osStatus(ts), ...(used !== undefined ? { usedMemMb: used } : {}) };
      for (const p of this.paneProcs.values()) {
        const g = groupUsage(rows, p.pgid);
        if (g.count === 0) {
          this.opts.setResources(p.agentId, undefined);
          continue;
        }
        const r: AgentResources = { cpu: g.cpu, rssMb: g.rssMb, ts };
        if (p.pid !== undefined) r.pid = p.pid;
        this.opts.setResources(p.agentId, r);
      }
    } catch {
      // ps가 실패해도 다음 주기에 다시
    } finally {
      this.busy = false;
    }
  }

  /** 플랫폼별 실제 사용 메모리. 실패하면 undefined (웹은 total - free로 대신) */
  private async usedMem(): Promise<number | undefined> {
    try {
      if (platform() === 'darwin') return parseVmStat(await this.exec('vm_stat', []));
      if (platform() === 'linux') return parseMeminfo(await readFile('/proc/meminfo', 'utf8'));
    } catch {
      // 다음 주기에
    }
    return undefined;
  }

  /** 새 pane, 오래된 확인, 바뀐 agentId만 process-info를 다시 묻는다 */
  private async refreshPanes(): Promise<void> {
    const panes = this.opts.panes?.() ?? [];
    const bin = this.opts.herdrBin;
    const live = new Set(panes.map((p) => p.paneId));
    for (const id of this.paneProcs.keys()) if (!live.has(id)) this.paneProcs.delete(id);
    if (!bin) return;
    const now = this.now();
    await Promise.all(
      panes.map(async (p) => {
        const known = this.paneProcs.get(p.paneId);
        if (known && known.agentId === p.agentId && now - known.checkedAt < this.paneRefreshMs) return;
        try {
          const info = parseProcessInfo(JSON.parse(await this.exec(bin, ['pane', 'process-info', '--pane', p.paneId])));
          if (!info) return;
          const proc: PaneProc = { agentId: p.agentId, pgid: info.pgid, checkedAt: now };
          if (info.pid !== undefined) proc.pid = info.pid;
          this.paneProcs.set(p.paneId, proc);
        } catch {
          // 이 pane은 이번엔 건너뛴다
        }
      }),
    );
  }
}

function osStatus(ts: number): Omit<SystemStatus, 'aiProcs'> {
  return {
    loadavg: loadavg().map(round1),
    totalMemMb: Math.round(totalmem() / 1024 / 1024),
    freeMemMb: Math.round(freemem() / 1024 / 1024),
    ts,
  };
}
