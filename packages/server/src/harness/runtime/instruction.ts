import { readdir } from 'node:fs/promises';
import type { RoleDef, Task } from '@oma/shared';
import { OMA_DIR } from '../oma/config.ts';

export const TASKS_DIR = `${OMA_DIR}/tasks`;

export const instructionRel = (agent: string, n: number) => `${TASKS_DIR}/${agent}-${n}.md`;
export const resultRel = (agent: string, n: number) => `${TASKS_DIR}/${agent}-${n}-result.md`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `.oma/tasks/`에 이미 있는 `<agent>-<N>.md` 중 가장 큰 N (없으면 0) */
export async function maxInstructionN(tasksDir: string, agent: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(tasksDir);
  } catch {
    return 0;
  }
  const re = new RegExp(`^${escape(agent)}-(\\d+)(?:-result)?\\.md$`);
  let max = 0;
  for (const n of names) {
    const m = re.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

export interface InstructionInput {
  task: Task;
  role: RoleDef;
  agentName: string;
  /** 작업 경로 (지금은 저장소 최상위, H4부터 worktree) */
  workdir: string;
  resultPath: string;
  /** 재시도: 지난 실패 설명 */
  previousFailure?: string | undefined;
}

/** 지시 파일 본문. 언어는 역할 lang (en이 아니면 그 언어로 쓰라고 덧붙인다) */
export function renderInstruction({ task, role, agentName, workdir, resultPath, previousFailure }: InstructionInput): string {
  const lines = [
    `# Task ${task.id} → ${agentName}`,
    '',
    `Follow \`${OMA_DIR}/roles/${role.name}.md\` (your role: **${role.name}**).`,
    '',
    '## Goal',
    task.goal?.trim() || task.title,
    '',
    '## Scope',
    task.scope?.trim() || '(not specified — keep changes minimal and on-goal)',
    '',
    '## Done criteria',
    task.doneCriteria?.trim() || '(not specified — state how you verified the goal)',
    '',
    '## Working directory',
    `\`${workdir}\``,
  ];
  if (task.branch) lines.push('', '## Branch', `\`${task.branch}\``);
  if (previousFailure?.trim()) lines.push('', '## Retry', 'This is a retry. Fix what made the previous attempt fail.', '', previousFailure.trim());
  lines.push(
    '',
    '## Result',
    `Write the result to \`${resultPath}\` (relative to the repository root).`,
    'Include:',
    role.result?.trim() || '- Summary / Files changed / Verification / Risks',
    '',
    `The **last line** must be exactly \`${role.name} done\` or \`${role.name} failed\`.`,
  );
  if (role.lang && role.lang !== 'en') lines.push('', `Write the result file in language: ${role.lang}.`);
  lines.push('');
  return lines.join('\n');
}

/** pane에 보내는 한 줄 */
export const promptText = (instructionPath: string) => `Read and do ${instructionPath}`;
