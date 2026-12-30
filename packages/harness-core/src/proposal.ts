import { EFFORT_TIERS, type EffortTier } from '@oma/shared';
import { ROLE_NAME_RE } from './roleFile.ts';

/**
 * Master 대화 → 목표 제안 파일 (plan-16 §5.5 D117). lead가 대화 한 턴마다 `<root>/.oma/tasks/<lead>--chat-<n>-proposal.json`을 쓴다.
 * 이 파일은 **신뢰하지 않는 입력** — 엄격하게 검사하고, 카드에는 여기서 다시 쓴 값만 보인다.
 * NS1a: 새 역할은 만들지 않는다 (`newRoles`는 이름만 검사해 deferredRoles로, 역할 생성은 NS1b)
 */

export const PROPOSAL_GOAL_MAX = 200;
export const PROPOSAL_CRITERIA_MAX = 8;
export const PROPOSAL_CRITERION_MAX = 200;
export const PROPOSAL_NEW_ROLES_MAX = 2;
/** 제안 파일 크기 상한 */
export const PROPOSAL_FILE_MAX = 16 * 1024;

export interface ChatProposal {
  goal: string;
  criteria: string[];
  /** 오피스에 있는 역할만 */
  roles: string[];
  tierHint?: EffortTier;
  /** 원했던 새 역할 이름 (NS1a에서는 만들지 않음) */
  deferredRoles: string[];
}

export type ProposalCheck = { ok: true; value: ChatProposal } | { ok: false; reason: string };

/** 대화 턴 n의 제안 파일 (저장소 기준) */
export const proposalRel = (lead: string, n: number) => `.oma/tasks/${lead}--chat-${n}-proposal.json`;

// 제어·bidi·폭 없는 문자 (줄바꿈도 — 한 줄 값)
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;
const oneLine = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  return s && s.length <= max ? s : undefined;
};
const KNOWN = new Set(['goal', 'criteria', 'roles', 'newRoles', 'tierHint']);

/** 제안 JSON 글 → 검사된 값 (officeRoles = 오피스에 있는 역할 이름) */
export function validateChatProposal(text: string, officeRoles: readonly string[]): ProposalCheck {
  if (text.length > PROPOSAL_FILE_MAX) return { ok: false, reason: 'proposal file is too large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'proposal is not valid JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'proposal must be an object' };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !KNOWN.has(k));
  if (extra.length) return { ok: false, reason: `unknown field: ${extra[0]!.slice(0, 40)}` };
  const goal = oneLine(o.goal, PROPOSAL_GOAL_MAX);
  if (!goal) return { ok: false, reason: `goal must be one line of 1–${PROPOSAL_GOAL_MAX} characters` };
  const criteria: string[] = [];
  if (o.criteria !== undefined) {
    if (!Array.isArray(o.criteria) || o.criteria.length > PROPOSAL_CRITERIA_MAX) return { ok: false, reason: `criteria must be a list of at most ${PROPOSAL_CRITERIA_MAX}` };
    for (const c of o.criteria) {
      const v = oneLine(c, PROPOSAL_CRITERION_MAX);
      if (!v) return { ok: false, reason: `each criterion must be one line of 1–${PROPOSAL_CRITERION_MAX} characters` };
      criteria.push(v);
    }
  }
  const roles: string[] = [];
  if (o.roles !== undefined) {
    if (!Array.isArray(o.roles) || o.roles.length > 8) return { ok: false, reason: 'roles must be a list of at most 8' };
    for (const r of o.roles) {
      if (typeof r !== 'string' || !ROLE_NAME_RE.test(r)) return { ok: false, reason: 'roles must be role names' };
      if (!officeRoles.includes(r)) return { ok: false, reason: `role ${r} is not in this project` };
      if (!roles.includes(r)) roles.push(r);
    }
  }
  const deferredRoles: string[] = [];
  if (o.newRoles !== undefined) {
    if (!Array.isArray(o.newRoles) || o.newRoles.length > PROPOSAL_NEW_ROLES_MAX) return { ok: false, reason: `newRoles must be a list of at most ${PROPOSAL_NEW_ROLES_MAX}` };
    for (const n of o.newRoles) {
      const name = typeof n === 'object' && n !== null ? (n as Record<string, unknown>).name : undefined;
      if (typeof name !== 'string' || !ROLE_NAME_RE.test(name)) return { ok: false, reason: 'each new role needs a valid name' };
      if (officeRoles.includes(name)) return { ok: false, reason: `role ${name} already exists` };
      deferredRoles.push(name);
    }
  }
  let tierHint: EffortTier | undefined;
  if (o.tierHint !== undefined) {
    if (!EFFORT_TIERS.includes(o.tierHint as EffortTier)) return { ok: false, reason: 'tierHint must be XS, S, M or L' };
    tierHint = o.tierHint as EffortTier;
  }
  return { ok: true, value: { goal, criteria, roles, ...(tierHint ? { tierHint } : {}), deferredRoles } };
}

/**
 * 대화 턴 안내 (lead에게 보내는 글 끝에 붙인다, dev3-46 대화 서비스가 사용): 일을 시키는 말이면 답과 함께 제안 파일을 쓴다.
 * 경로는 이 턴 하나 — 서버가 D104 outputs에 같은 경로만 넣는다
 */
export function chatTurnNote(lead: string, n: number, root: string): string {
  return [
    `(SaturnLoft: if this message asks for work in this repository, reply briefly AND write ${root}/${proposalRel(lead, n)} as JSON:`,
    `{"goal": "<one line, ≤${PROPOSAL_GOAL_MAX} chars>", "criteria": ["<checkable outcome>", … up to ${PROPOSAL_CRITERIA_MAX}], "roles": ["<existing role names that fit>"], "tierHint": "XS|S|M|L"}.`,
    'If the goal is size M or larger and no existing role fits, add "newRoles": [{"name": "<new-role>", "base": "<catalogue role>", "description": "<one line>"}] (at most 2).',
    'Do not start the work yourself; the user confirms the proposal first. For plain conversation write no file.)',
  ].join('\n');
}

/** 수락한 제안 → 계획에 넘길 목표 글 (기준은 사용자가 확인한 제안으로 덧붙인다) */
export function proposalGoalText(p: Pick<ChatProposal, 'goal' | 'criteria'>): string {
  if (!p.criteria.length) return p.goal;
  return [p.goal, '', 'Acceptance criteria the user confirmed in chat:', ...p.criteria.map((c) => `- ${c}`)].join('\n');
}
