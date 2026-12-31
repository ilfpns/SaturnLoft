import { createHash } from 'node:crypto';
import { isAbsolute, relative } from 'node:path';
import { isProtectedPath } from '@oma/harness-core';
import { judgeScreen } from './screen.ts';

/**
 * 최소 경로 B (plan-16 §0.5·Q4, NS1a): Claude pane의 권한 질문 화면을 읽어 무엇을 묻는지 보여 주고, "이번 한 번 허용" 키 하나만 보낸다.
 * - 항상 허용("Yes, and don't ask again")은 주지 않는다 — 1번이 정확히 "Yes"일 때만
 * - 읽기 전용 역할의 Bash, P1 경로(`.git`·`.oma`·`.claude` …)를 건드리는 명령은 1회 허용도 없다 (터미널에서만)
 * - 키를 보내기 직전 화면을 다시 읽어 같은 질문인지 지문으로 확인한다 (dev-71 judgeScreen)
 */

/** a numbered option on the screen. hidden = "don't ask again" / "switch to auto mode" / "always …" — never shown, never sent */
export interface ScreenOption {
  n: number;
  label: string;
  hidden?: true;
  /** "Type something" / "Other": the answer is typed text */
  text?: true;
}

export interface PermissionPrompt {
  tool: string;
  /** "Do you want to proceed?" */
  question: string;
  /** all numbered options (hidden ones flagged) */
  options: ScreenOption[];
  /** warning lines Claude adds under the command ("Brace expansion") */
  notes?: string[];
  /** 실행할 것 (Bash: 명령 줄만, 설명 줄 뺌) */
  command: string;
  /** Claude가 붙인 한 줄 설명 ("Run the coupon tests") — "무엇을 하려는지" (dev3-48). 에이전트가 쓴 글이라 신뢰하지 않음 */
  description?: string;
  /** 명령 + 설명 전체 (쓰기 추정·보호 경로 검사·지문은 이것으로 — 나눈 방식에 기대지 않는다) */
  full: string;
  writes: boolean;
  /** 1번 선택지가 정확히 "Yes" (1회 허용) */
  onceOption: boolean;
  fingerprint: string;
}

/** 화면에서 보이는 명령 상한 */
const COMMAND_MAX = 4096;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;
const ANSI_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]/g;

/** 박스 테두리·ANSI·제어 문자 정리 */
const clean = (line: string) => line.replace(ANSI_RE, '').replace(CONTROL_RE, '').replace(/^\s*[│┃|]\s?/, '').replace(/\s?[│┃|]\s*$/, '').trimEnd();
/** sec-36 S36-1: the line starts with a box edge before clean() removes it. In the current layout only the command lines are boxed */
const boxed = (line: string) => /^\s*[│┃]/.test(line.replace(ANSI_RE, '').replace(CONTROL_RE, ''));

/** 제목 줄 → 도구 이름 */
const HEADERS: readonly [RegExp, string][] = [
  [/^\s*Bash command\s*$/i, 'Bash'],
  [/^\s*Edit file\s*$/i, 'Edit'],
  [/^\s*(Create|Write) file\s*$/i, 'Write'],
  [/^\s*Edit notebook\s*$/i, 'NotebookEdit'],
  [/^\s*Fetch\s*$/i, 'WebFetch'],
];
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** Bash 명령이 파일을 바꿀 것 같은가 (모르면 true 쪽) */
export function bashWrites(command: string): boolean {
  return (
    />>?|\btee\b|\bsed\s+-i\b|\bdd\b/.test(command) ||
    /(^|[\s;&|(])(rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln|install|patch|truncate|unzip|tar)\b/.test(command) ||
    /\bgit\s+(commit|push|checkout|switch|reset|merge|rebase|add|rm|mv|stash|tag|branch|clean|restore|apply|am|cherry-pick|config|init)\b/.test(command) ||
    /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|rm|uninstall|update|up|publish|link|ci|dedupe)\b/.test(command) ||
    /\b(pip|pip3|brew|cargo|go)\s+(install|uninstall|add|get)\b/.test(command) ||
    /\bcurl\b[^|]*\s-(o|O)\b|\bwget\b/.test(command)
  );
}

/**
 * Claude Bash 대화상자의 설명 줄인가: 대문자로 시작하는 평문 (띄어쓰기 있음, 셸 기호 없음, 120자 이하),
 * 앞 줄이 이어지는 명령(`\` 끝, heredoc·따옴표 안)이 아님. 모르면 false → 명령으로 둔다
 */
export function isDescriptionLine(line: string, before: readonly string[]): boolean {
  if (line.length > 120 || !/^[A-Z][^\s]*\s+\S/.test(line)) return false;
  if (/[`$;|&<>{}=*\\#~"]/.test(line)) return false;
  const prev = before[before.length - 1] ?? '';
  if (/\\$/.test(prev)) return false;
  const joined = before.join('\n');
  if (/<<-?\s*['"]?\w+/.test(joined)) return false; // heredoc 본문일 수 있다
  if (((joined.match(/'/g) ?? []).length % 2) || ((joined.match(/"/g) ?? []).length % 2)) return false; // 따옴표가 열린 채
  return true;
}

/** options that grant more than this one time, or switch the agent's mode — never offered, never sent (dev2-48) */
export const HIDDEN_OPTION =
  /don['’]t ask again|(do not|never) ask|switch to auto|auto[- ]mode|\balways\b|bypass|allow all|(for|during) (the rest of )?(this|the) session|accept edits|yolo|\bremember\b|from now on|permanently|for this (project|folder|directory|repo)/i;
const FREE_TEXT_OPTION = /^(type something|other\b|something else|enter (your|a) (own|custom)|write (your|a) (own|custom))/i;
const QUESTION_RE = /Do you want to (proceed|make this edit|create|run|allow)/i;
/** dashed rule around the command in the current Claude layout */
const RULE_RE = /^\s*[╌┄┈─-]{4,}\s*$/;
const OPTION_RE = /^\s*([❯>›])?\s*(\d{1,2})\.\s+(.+?)\s*$/;

const option = (n: number, label: string): ScreenOption => ({ n, label, ...(HIDDEN_OPTION.test(label) ? { hidden: true as const } : {}), ...(FREE_TEXT_OPTION.test(label) ? { text: true as const } : {}) });

/**
 * Current Claude layout (2026-12): header, a "Tip: … switch to auto mode below" block, the description, the command between two
 * dashed rules, warning notes ("Brace expansion"), then the question. Everything sits at the header's indent, so the old
 * "body is indented deeper" rule can't hold. Exactly two rules; no header or question inside any part (sec-30 S30-1) — else undefined
 */
function ruledBody(inner: readonly string[], box: readonly boolean[]): { command: string[]; description?: string; notes: string[] } | undefined {
  const rules = inner.flatMap((l, i) => (RULE_RE.test(l) ? [i] : []));
  if (rules.length !== 2) return undefined;
  const [r1, r2] = rules as [number, number];
  // sec-36 S36-1: the agent's command is drawn inside a box edge ("│ …"); Claude's own lines (header, tip, description, the two
  // rules, notes) are not. So a header or rule the agent puts inside its command (heredoc, multi-line string) can't pass for
  // Claude's: the rules and everything outside them must be unboxed, every command line boxed. Anything else → terminal only
  if (box[r1] || box[r2]) return undefined;
  if (inner.some((l, i) => l.trim() && (i > r1 && i < r2 ? !box[i] : box[i]))) return undefined;
  const part = (a: number, b: number) => inner.slice(a, b).map((l) => l.trim());
  const pre = part(0, r1).filter(Boolean);
  const command = part(r1 + 1, r2);
  const notes = part(r2 + 1, inner.length).filter(Boolean);
  while (command.length && !command[0]) command.shift();
  while (command.length && !command[command.length - 1]) command.pop();
  if (!command.length) return undefined;
  if ([...pre, ...command, ...notes].some((l) => HEADERS.some(([re]) => re.test(l)) || QUESTION_RE.test(l) || OPTION_RE.test(l))) return undefined;
  // the tip is Claude's own advert for auto mode, not what the agent wants to do: from "Tip:" to the line ending in "below"
  let d = 0;
  if (/^Tip:/i.test(pre[0] ?? '')) {
    const end = pre.findIndex((l, i) => i < 4 && /\bbelow\W*$/i.test(l));
    d = end >= 0 ? end + 1 : Math.max(1, pre.length - 1);
  }
  const desc = pre.slice(d).join(' ').trim();
  return { command, ...(desc ? { description: desc } : {}), notes };
}

/** 화면 → 권한 질문 (마지막으로 보이는 것이 Claude 권한 질문일 때만) */
export function parsePermissionPrompt(screen: string): PermissionPrompt | undefined {
  const verdict = judgeScreen(screen);
  if (verdict.state !== 'needs-user' || verdict.need !== 'permission') return undefined;
  const rawLines = screen.replace(/\r\n?/g, '\n').split('\n');
  const lines = rawLines.map(clean);
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (/Do you want to (proceed|make this edit|create|run|allow)/i.test(lines[i]!)) {
      q = i;
      break;
    }
  if (q < 0) return undefined;
  // 선택지: 질문 아래 "❯ 1. Yes" · "2. Yes, and don't ask again …" · "3. No …"
  const options = new Map<number, string>();
  for (let i = q + 1; i < Math.min(lines.length, q + 8); i++) {
    const m = OPTION_RE.exec(lines[i]!);
    if (m) options.set(Number(m[2]), m[3]!);
  }
  if (!options.size) return undefined;
  // sec-30 S30-1: the dialog's own header sits at the box edge (indent ≤ 1 after the border); every command/description line is
  // indented deeper. A header-looking line inside the command (heredoc, quoted string) would otherwise hide the real command above it
  const indent = (l: string) => /^ */.exec(l)![0].length;
  let h = -1;
  let tool = '';
  for (let i = q - 1; i >= Math.max(0, q - 60); i--) {
    if (indent(lines[i]!) > 1) continue;
    const hit = HEADERS.find(([re]) => re.test(lines[i]!));
    if (hit) {
      h = i;
      tool = hit[1];
      break;
    }
  }
  if (h < 0) return undefined; // 모르는 질문 → 경로 B 없음 (터미널에서)
  const inner = lines.slice(h + 1, q);
  const box = rawLines.slice(h + 1, q).map(boxed);
  const cap = (t: string) => (t.length > COMMAND_MAX ? `${t.slice(0, COMMAND_MAX)}…` : t);
  let full: string;
  let command: string;
  let description: string | undefined;
  let notes: string[] = [];
  // the current layout's header is never boxed; a boxed header is the old box layout (or a line inside the agent's command)
  const ruled = boxed(rawLines[h]!) ? undefined : ruledBody(inner, box);
  if (ruled) {
    command = cap(ruled.command.join('\n'));
    description = ruled.description;
    notes = ruled.notes.map((n) => n.slice(0, 200));
    // checks and the fingerprint use everything the agent controls on the screen
    full = cap([...ruled.command, ...(description ? [description] : []), ...notes].join('\n'));
  } else {
    const min = indent(lines[h]!) + 2;
    // anything at the header's level, or a second header / question inside the body → not a plain dialog: terminal only
    if (inner.some((l) => l.trim() && (indent(l) < min || HEADERS.some(([re]) => re.test(l)) || QUESTION_RE.test(l)))) return undefined;
    const body = inner.map((l) => l.trim());
    while (body.length && !body[0]) body.shift();
    while (body.length && !body[body.length - 1]) body.pop();
    full = cap(body.join('\n'));
    command = full;
    // Bash 대화상자: 명령 줄(들) 다음에 설명 한 줄. 마지막 줄이 평문 설명처럼 보일 때만 나눈다 (아니면 전부 명령)
    if (tool === 'Bash' && body.length >= 2 && isDescriptionLine(body[body.length - 1]!, body.slice(0, -1))) {
      description = body[body.length - 1]!;
      command = body.slice(0, -1).join('\n').trimEnd();
    }
  }
  if (!full || !command) return undefined;
  const writes = FILE_TOOLS.has(tool) || (tool === 'Bash' && bashWrites(full));
  const onceOption = options.get(1)?.trim().toLowerCase() === 'yes';
  // 지문은 화면 전체(명령 + 설명 + 선택지)에 묶인다 (sec-30)
  const fingerprint = createHash('sha256').update(`${tool}\u0000${full}\u0000${[...options].join('\u0000')}`).digest('hex').slice(0, 24);
  const question = lines[q]!.trim();
  return {
    tool,
    question,
    options: [...options].map(([n, label]) => option(n, label)),
    ...(notes.length ? { notes } : {}),
    command,
    ...(description ? { description } : {}),
    full,
    writes,
    onceOption,
    fingerprint,
  };
}

/** a numbered menu that isn't a permission prompt (AskUserQuestion, "Which option…") */
export interface ChoiceQuestion {
  question: string;
  /** the short tag line above the question ("☐ Database"), if any */
  header?: string;
  options: ScreenOption[];
  fingerprint: string;
}

const MENU_FOOTER = /Enter to (select|confirm|submit)|Esc to (cancel|exit|go back)|to navigate|↑|↓|Tab to|ctrl\+/i;

/**
 * The last thing on the screen is a numbered menu with a cursor (❯ on one option, options 1..k, k ≥ 2), and a question line
 * above it. Not a permission / login / trust / first-run screen (judgeScreen), and nothing but footer hints below it.
 * Otherwise undefined (the terminal fallback stays)
 */
export function parseChoiceQuestion(screen: string): ChoiceQuestion | undefined {
  const verdict = judgeScreen(screen);
  if (verdict.state === 'needs-user') return undefined; // permission / login / trust / first run: not a plain question
  const lines = screen.replace(/\r\n?/g, '\n').split('\n').map(clean);
  let end = lines.length - 1;
  while (end >= 0 && (!lines[end]!.trim() || MENU_FOOTER.test(lines[end]!))) end--;
  const indent = (l: string) => /^ */.exec(l)![0].length;
  // the last option, and only its description lines (deeper than the option number) below it
  let lastO = -1;
  for (let k = end; k >= 0 && k >= end - 12; k--)
    if (OPTION_RE.test(lines[k]!)) {
      lastO = k;
      break;
    }
  if (lastO < 0) return undefined;
  const col = lines[lastO]!.search(/\d/);
  if (lines.slice(lastO + 1, end + 1).some((l) => l.trim() && indent(l) <= col)) return undefined;
  // walk up: options, blanks, description lines (deeper than the number column); the first other line is the question
  const opts: { n: number; label: string; cursor: boolean }[] = [];
  let i = lastO;
  let firstOpt = lastO;
  for (; i >= 0 && i >= lastO - 40; i--) {
    const l = lines[i]!;
    const m = OPTION_RE.exec(l);
    if (m) {
      opts.unshift({ n: Number(m[2]), label: m[3]!, cursor: !!m[1] });
      firstOpt = i;
    } else if (l.trim() && indent(l) <= col) break;
  }
  if (opts.length < 2) return undefined;
  if (!opts.some((o) => o.cursor) || opts.some((o, k) => o.n !== k + 1)) return undefined;
  // the question: the nearest text line above the menu
  let qi = i;
  while (qi >= 0 && qi > firstOpt - 8 && !lines[qi]!.trim()) qi--;
  const question = qi >= 0 ? lines[qi]!.trim() : '';
  if (!question || question.length > 300 || OPTION_RE.test(question) || RULE_RE.test(question)) return undefined;
  let hi = qi - 1;
  while (hi >= 0 && hi > qi - 3 && !lines[hi]!.trim()) hi--;
  const headerLine = hi >= 0 && hi > qi - 3 ? lines[hi]!.trim() : '';
  const header = /^[☐☑✔✓◯●○■□]\s*\S/.test(headerLine) ? headerLine.slice(0, 80) : undefined;
  const options = opts.map((o) => option(o.n, o.label.slice(0, 200)));
  // sec-36 S36-2: "Yes" next to a grant-more option is a permission menu judgeScreen didn't recognise — never answered as a choice
  if (options.some((o) => o.hidden) && options.some((o) => !o.hidden && /^yes\b/i.test(o.label))) return undefined;
  const fingerprint = createHash('sha256').update(`choice\u0000${question}\u0000${options.map((o) => `${o.n}.${o.label}`).join('\u0000')}`).digest('hex').slice(0, 24);
  return { question: question.slice(0, 300), ...(header ? { header } : {}), options, fingerprint };
}

/** 명령·대상에 P1 경로가 들어 있나 (저장소 기준 상대 경로로 바꿔 본다) */
export function touchesProtected(command: string, root: string): boolean {
  if (/(^|[\s'"=/:])\.(git|oma|claude|codex)(\/|\s|$|['"])/.test(command)) return true;
  for (const raw of command.split(/[\s'"`=;|&()<>]+/)) {
    const tok = raw.replace(/^\.\//, '').replace(/[,]+$/, '');
    if (!tok || tok.startsWith('-')) continue;
    let rel = tok;
    if (isAbsolute(tok)) {
      rel = relative(root, tok);
      if (rel.startsWith('..')) continue;
    }
    if (rel && isProtectedPath(rel)) return true;
  }
  return false;
}
