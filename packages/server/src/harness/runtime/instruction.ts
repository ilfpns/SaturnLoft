import { readdir } from 'node:fs/promises';
import type { RoleDef, Task } from '@oma/shared';
import { OMA_DIR } from '../oma/config.ts';

const INTEGRATION = 'oma/integration';

export const TASKS_DIR = `${OMA_DIR}/tasks`;

/**
 * `<agent>--<N>.md` / `<agent>--<N>-result.md`. 구분자 `--`로 담당 이름 끝의 `-<n>`과 지시 번호를 가른다
 * (`qa-dev--2.md` = qa-dev의 2번, `qa-dev-2--1.md` = qa-dev-2의 1번). 예전 이름(`<agent>-<N>.md`)도 번호 셀 때는 읽는다
 */
export const instructionRel = (agent: string, n: number) => `${TASKS_DIR}/${agent}--${n}.md`;
export const resultRel = (agent: string, n: number) => `${TASKS_DIR}/${agent}--${n}-result.md`;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `.oma/tasks/`에 이미 있는 `<agent>--<N>.md`(예전 `<agent>-<N>.md`) 중 가장 큰 N (없으면 0) */
export async function maxInstructionN(tasksDir: string, agent: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(tasksDir);
  } catch {
    return 0;
  }
  const re = new RegExp(`^${escape(agent)}--?(\\d+)(?:-result)?\\.md$`);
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
  /** 작업 경로 (저장소 최상위 또는 담당 worktree) */
  workdir: string;
  resultPath: string;
  /** 저장소 최상위 — workdir가 worktree면 역할·결과 파일은 여기 기준 절대 경로로 쓴다 */
  root?: string;
  /** 리뷰 Task: 읽을 diff 범위 (`oma/integration...oma/<id>`) */
  reviewRange?: string;
  /** 재시도: 지난 실패 설명 */
  previousFailure?: string | undefined;
}

/** 지시 파일 본문. 언어는 역할 lang (en이 아니면 그 언어로 쓰라고 덧붙인다) */
export function renderInstruction({ task, role, agentName, workdir, resultPath, previousFailure, root, reviewRange }: InstructionInput): string {
  const inWorktree = !!root && root !== workdir;
  const roleFile = inWorktree || reviewRange ? `${root ?? ''}/${OMA_DIR}/roles/${role.name}.md` : `${OMA_DIR}/roles/${role.name}.md`;
  const lines = [
    `# Task ${task.id} → ${agentName}`,
    '',
    `Follow \`${roleFile}\` (your role: **${role.name}**).`,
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
  if (inWorktree && task.branch && !reviewRange)
    lines.push(
      '',
      '## Git',
      `Work only inside the working directory above (a git worktree already on \`${task.branch}\`). Do not switch branches, merge, rebase, or push.`,
      'Commit your work on this branch if your role allows git; otherwise leave it uncommitted — the harness commits leftover changes, runs the office tests, and merges into `oma/integration`.',
    );
  if (reviewRange)
    lines.push(
      '',
      '## Review',
      `Read the diff with \`git diff ${reviewRange}\` (run it in \`${root ?? workdir}\`). Do not modify files.`,
      'Your result must contain exactly one verdict line: `Blocking: none` if nothing blocks the merge, otherwise `Blocking: <n>` with the n blocking issues listed.',
      `Judge the change itself. A merge conflict with \`${INTEGRATION}\` is not a blocking issue for you — the harness detects conflicts and hands them to a human.`,
    );
  if (previousFailure?.trim()) lines.push('', '## Retry', 'This is a retry. Fix what made the previous attempt fail.', '', previousFailure.trim());
  lines.push(
    '',
    '## Result',
    inWorktree || reviewRange ? `Write the result to \`${root ?? ''}/${resultPath}\`.` : `Write the result to \`${resultPath}\` (relative to the repository root).`,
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
