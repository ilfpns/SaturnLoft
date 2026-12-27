import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OMA_AGENT_SKILL, type SkillStatus } from '@oma/shared';
import type { OmaError } from './service.ts';

/**
 * `/oma-agent` 스킬 (D8~D10, D27). 원본은 저장소 `skill/oma-agent/SKILL.md`.
 * 설치 = `~/.claude/skills/oma-agent/SKILL.md` — 사용자 홈에 쓰는 유일한 곳. 앱 확인 창 뒤에만, 같은 이름이 있으면 덮어쓰지 않는다.
 */

// CLI 번들(packages/cli/scripts/build.mjs)은 SKILL.md를 dist/server.js 옆 skill/에 복사하고 그 상대 경로를 define으로 박는다
declare const __OMA_SKILL_REL__: string | undefined;
const skillRel = typeof __OMA_SKILL_REL__ === 'string' ? __OMA_SKILL_REL__ : `../../../../../skill/${OMA_AGENT_SKILL}/SKILL.md`;
export const SKILL_SOURCE_PATH = fileURLToPath(new URL(skillRel, import.meta.url));

export const skillDir = (home: string) => join(home, '.claude', 'skills', OMA_AGENT_SKILL);
const tilde = (p: string, home: string) => (home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

export interface SkillOptions {
  home: string;
  /** 원본 SKILL.md 경로 (테스트용) */
  source?: string;
}

export async function skillStatus(opts: SkillOptions): Promise<SkillStatus> {
  const source = await readFile(opts.source ?? SKILL_SOURCE_PATH, 'utf8');
  const dir = skillDir(opts.home);
  let state: SkillStatus['state'] = 'missing';
  if (await exists(dir)) {
    const cur = await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => undefined);
    state = cur === source ? 'installed' : 'conflict';
  }
  return { name: OMA_AGENT_SKILL, path: `${tilde(dir, opts.home)}/`, state, source };
}

/** 설치. 같은 이름 스킬(폴더)이 이미 있으면 내용이 같을 때만 성공, 아니면 409 — 절대 덮어쓰지 않는다 */
export async function installSkill(opts: SkillOptions, body: unknown): Promise<SkillStatus | OmaError> {
  if (typeof body !== 'object' || body === null || (body as { confirm?: unknown }).confirm !== true) return { error: '확인 창에서 동의한 뒤에만 설치합니다 (confirm: true)', status: 400 };
  const before = await skillStatus(opts);
  if (before.state === 'installed') return before;
  if (before.state === 'conflict') return { error: `같은 이름의 스킬이 이미 있습니다 (${before.path}) — 덮어쓰지 않습니다. 그 폴더를 옮기거나 지운 뒤 다시 설치하세요`, status: 409 };
  const dir = skillDir(opts.home);
  await mkdir(join(opts.home, '.claude', 'skills'), { recursive: true });
  try {
    await mkdir(dir); // 이미 있으면 EEXIST (그 사이 누가 만들었으면 건드리지 않는다)
    await writeFile(join(dir, 'SKILL.md'), before.source, { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { error: `같은 이름의 스킬이 이미 있습니다 (${before.path}) — 덮어쓰지 않습니다`, status: 409 };
    throw e;
  }
  return skillStatus(opts);
}
