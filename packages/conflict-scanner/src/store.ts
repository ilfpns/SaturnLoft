import { randomBytes } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { OMA_STATE_MAX, readRegularText } from '@oma/harness-runtime';
import { dirname, join } from 'node:path';
import { CONFLICT_ITEMS, type Conflict } from '@oma/shared';
import { OMA_DIR } from '@oma/harness-core';
import type { Finding } from './types.ts';
import { koText, msg } from '@oma/shared';

export const CONFLICTS_FILE = `${OMA_DIR}/conflicts.json`;
/** 끝난 기록은 최근 이만큼만 남긴다 */
export const HISTORY_MAX = 100;

/** `.oma/conflicts.json` */
export interface ConflictFile {
  version: 1;
  conflicts: Conflict[];
  /** 사용자가 하네스에서 뺀 pane (herdr 이름) */
  excluded: string[];
  /** "위험 수용"한 충돌 key (다시 올리지 않는다) */
  dismissed: string[];
  scannedAt?: number;
}

export const emptyFile = (): ConflictFile => ({ version: 1, conflicts: [], excluded: [], dismissed: [] });

const isConflict = (v: unknown): v is Conflict => {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.id === 'string' &&
    typeof c.key === 'string' &&
    CONFLICT_ITEMS.includes(c.item as Conflict['item']) &&
    (c.severity === 'auto-resolved' || c.severity === 'unresolvable') &&
    typeof c.what === 'string' &&
    typeof c.detectedAt === 'number' &&
    (c.level === undefined || c.level === 'info' || c.level === 'warning')
  );
};
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function loadConflicts(root: string): Promise<ConflictFile> {
  try {
    const j = JSON.parse(await readRegularText(join(root, CONFLICTS_FILE), OMA_STATE_MAX)) as Partial<ConflictFile>;
    if (j.version !== 1) return emptyFile();
    const f: ConflictFile = {
      version: 1,
      conflicts: Array.isArray(j.conflicts) ? j.conflicts.filter(isConflict).map((c) => ({ ...c, fix: strings(c.fix), actions: Array.isArray(c.actions) ? c.actions : [] })) : [],
      excluded: strings(j.excluded),
      dismissed: strings(j.dismissed),
    };
    if (typeof j.scannedAt === 'number') f.scannedAt = j.scannedAt;
    return f;
  } catch {
    return emptyFile();
  }
}

export async function saveConflicts(root: string, file: ConflictFile): Promise<void> {
  const path = join(root, CONFLICTS_FILE);
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`);
  await rename(tmp, path);
}

export const newConflictId = () => `c-${randomBytes(5).toString('hex')}`;

/**
 * 이번 검사 결과를 기록에 합친다:
 * - unresolvable: 같은 key가 열려 있으면 내용만 갱신, 없으면 새로. 이번에 안 보인 열린 것은 해결(조건이 사라짐)
 * - auto-resolved: 같은 key가 지금도 계속(ongoing)이면 그대로, 아니면 새 기록. 이번에 안 보인 것은 ongoing을 뗀다
 * 끝난 기록은 최근 HISTORY_MAX개만.
 */
export function mergeFindings(prev: readonly Conflict[], findings: readonly Finding[], ctx: { office: string; now: number; newId?: () => string }): Conflict[] {
  const now = ctx.now;
  const id = ctx.newId ?? newConflictId;
  const out = prev.map((c) => ({ ...c }));
  const seen = new Set<string>();
  for (const f of findings) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    const body = {
      item: f.item,
      severity: f.severity,
      what: f.what,
      with: f.with,
      fix: [...f.fix],
      ...(f.whatMsg ? { whatMsg: f.whatMsg } : {}),
      ...(f.withMsg ? { withMsg: f.withMsg } : {}),
      ...(f.fixMsg ? { fixMsg: [...f.fixMsg] } : {}),
      actions: f.actions.map((a) => ({ ...a })),
      ...(f.level ? { level: f.level } : {}),
    };
    if (f.severity === 'unresolvable') {
      const open = out.find((c) => c.key === f.key && c.severity === 'unresolvable' && c.resolvedAt === undefined);
      if (open) {
        Object.assign(open, body);
        if (f.code) open.code = f.code;
        else delete open.code;
      } else out.push({ id: id(), office: ctx.office, key: f.key, ...body, ...(f.code ? { code: f.code } : {}), detectedAt: now });
    } else {
      const live = out.find((c) => c.key === f.key && c.severity === 'auto-resolved' && c.ongoing);
      if (live) {
        Object.assign(live, body);
        if (!f.level) delete live.level;
      }
      else out.push({ id: id(), office: ctx.office, key: f.key, ...body, ...(f.code ? { code: f.code } : {}), detectedAt: now, resolvedAt: now, ongoing: true });
    }
  }
  for (const c of out) {
    if (seen.has(c.key)) continue;
    if (c.severity === 'unresolvable' && c.resolvedAt === undefined) {
      c.resolvedAt = now;
      c.resolutionMsg = msg('cf.res.gone');
      c.resolution = koText(c.resolutionMsg);
    } else if (c.ongoing) delete c.ongoing;
  }
  const open = out.filter((c) => (c.severity === 'unresolvable' && c.resolvedAt === undefined) || c.ongoing);
  const done = out
    .filter((c) => !open.includes(c))
    .sort((a, b) => (b.resolvedAt ?? b.detectedAt) - (a.resolvedAt ?? a.detectedAt))
    .slice(0, HISTORY_MAX);
  return [...open, ...done].sort((a, b) => a.detectedAt - b.detectedAt);
}

/** 지금도 계속되는 것의 처음 감지 시각 (감지기가 "오래 계속"을 판단) */
export function firstSeen(conflicts: readonly Conflict[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of conflicts) if ((c.severity === 'unresolvable' && c.resolvedAt === undefined) || c.ongoing) out[c.key] = Math.min(out[c.key] ?? Infinity, c.detectedAt);
  return out;
}
