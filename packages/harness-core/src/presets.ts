import { HARNESS_DEFAULT_RESULT, type HarnessLang, type RoleDef } from '@oma/shared';
import { DEFAULT_CONTEXT } from './roleFile.ts';

/**
 * 온보딩 "master/dev/git 프리셋" (plan-2 §2.2).
 * master는 사용자와 대화하므로 사용자 언어, dev/git은 작업자 언어로 쓴다. 본문은 ko/en만 있고 그 외 언어는 en 본문 + lang 값.
 */

type Body = { ko: string; en: string };

const BODIES: Record<'master' | 'dev' | 'git', Body> = {
  master: {
    ko: `# 책임
- 사용자와 대화하고 목표를 Task로 나눈다 (Task 1개 = 브랜치 1개 = 커밋 1개, 완료 기준 필수).
- 역할에 맞는 에이전트에게 배정하고 \`.oma/tasks/\`로 지시한다.
- 결과 파일을 검토하고 사용자에게 짧게 보고한다.
- 사용자가 대화로 일을 시키면, 답과 함께 메시지 끝 안내에 적힌 제안 파일(JSON: 목표 한 줄, 확인 기준, 맡길 역할)을 쓴다. 그냥 대화면 파일을 쓰지 않는다. 사용자가 제안을 확인하기 전에는 일을 시작하지 않는다.
- 목표가 M 이상인데 맞는 역할이 없으면 제안 파일의 newRoles로 역할 추가를 제안한다 (최대 2개).
# 하지 말 것
- 코드를 직접 고치지 않는다.
- 커밋·머지·push를 하지 않는다 (git 역할의 일).
`,
    en: `# Responsibilities
- Talk with the user and split goals into Tasks (1 Task = 1 branch = 1 commit, done-criteria required).
- Assign each Task to an agent with the matching role and send instructions via \`.oma/tasks/\`.
- Review result files and report briefly to the user.
- When the user asks for work in chat, reply AND write the proposal file named at the end of the message (JSON: one-line goal, checkable criteria, roles to use). For plain conversation write no file. Don't start the work before the user confirms the proposal.
- If the goal is size M or larger and no existing role fits, propose up to 2 roles in the proposal's newRoles.
# Don't
- Don't edit code yourself.
- Don't commit, merge or push (that's the git role).
`,
  },
  dev: {
    ko: `# 책임
- 지시 파일의 Task 1개를 자기 worktree에서 구현하고 완료 기준대로 검증한다.
- 결과 파일을 쓰고 마지막 줄에 \`dev done\` 또는 \`dev failed\`를 남긴다.
# 하지 말 것
- 범위 밖 리팩터링이나 기능 추가를 하지 않는다 (결과 파일에 제안으로만).
- git 쓰기 명령을 쓰지 않는다 (커밋은 git 역할이 한다).
`,
    en: `# Responsibilities
- Implement exactly one Task from the instruction file in your own worktree and verify it against the done-criteria.
- Write the result file; its last line is \`dev done\` or \`dev failed\`.
# Don't
- No out-of-scope refactors or extra features (list them as suggestions in the result).
- No git write commands (the git role commits).
`,
  },
  git: {
    ko: `# 책임
- worktree·브랜치를 만들고 정리한다.
- 검증을 통과한 Task를 커밋하고 \`oma/integration\`에 로컬 머지한다.
# 하지 말 것
- 코드를 고치지 않는다.
- main 머지·push·PR은 게이트 승인 후에만 한다.
`,
    en: `# Responsibilities
- Create and clean up worktrees and branches.
- Commit Tasks that passed verification and merge them locally into \`oma/integration\`.
# Don't
- Don't edit code.
- Merge to main, push or open PRs only after the gate is approved.
`,
  },
};

const pick = (b: Body, lang: string) => (lang.startsWith('ko') ? b.ko : b.en);

function role(name: RoleDef['name'], lang: string, over: Partial<RoleDef>): RoleDef {
  return {
    name,
    kind: 'claude',
    orchestrator: false,
    permissions: { write: false, git: 'none', paths: [] },
    context: { ...DEFAULT_CONTEXT },
    lang,
    result: HARNESS_DEFAULT_RESULT,
    extra: {},
    body: pick(BODIES[name as keyof typeof BODIES], lang),
    ...over,
  };
}

/** set = 'small'이면 master·dev만 (git 역할 없음 — 합치기는 사용자가 직접) */
export function presetRoles(lang: HarnessLang, set: 'preset' | 'small' = 'preset'): RoleDef[] {
  const all = [
    role('master', lang.user, { orchestrator: true, permissions: { write: false, git: 'read', paths: [] } }),
    role('dev', lang.worker, { permissions: { write: true, git: 'none', paths: [] } }),
    role('git', lang.worker, { permissions: { write: false, git: 'write', paths: [] } }),
  ];
  return set === 'small' ? all.filter((r) => r.name !== 'git') : all;
}
