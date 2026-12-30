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

export interface PermissionPrompt {
  tool: string;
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

/** 화면 → 권한 질문 (마지막으로 보이는 것이 Claude 권한 질문일 때만) */
export function parsePermissionPrompt(screen: string): PermissionPrompt | undefined {
  const verdict = judgeScreen(screen);
  if (verdict.state !== 'needs-user' || verdict.need !== 'permission') return undefined;
  const lines = screen.replace(/\r\n?/g, '\n').split('\n').map(clean);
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
    const m = /^\s*[❯>›]?\s*(\d)\.\s+(.+?)\s*$/.exec(lines[i]!);
    if (m) options.set(Number(m[1]), m[2]!);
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
  const min = indent(lines[h]!) + 2;
  // anything at the header's level, or a second header / question inside the body → not a plain dialog: terminal only
  if (inner.some((l) => l.trim() && (indent(l) < min || HEADERS.some(([re]) => re.test(l)) || /Do you want to (proceed|make this edit|create|run|allow)/i.test(l)))) return undefined;
  const body = inner.map((l) => l.trim());
  while (body.length && !body[0]) body.shift();
  while (body.length && !body[body.length - 1]) body.pop();
  let full = body.join('\n');
  if (full.length > COMMAND_MAX) full = `${full.slice(0, COMMAND_MAX)}…`;
  if (!full) return undefined;
  // Bash 대화상자: 명령 줄(들) 다음에 설명 한 줄. 마지막 줄이 평문 설명처럼 보일 때만 나눈다 (아니면 전부 명령)
  let command = full;
  let description: string | undefined;
  if (tool === 'Bash' && body.length >= 2 && isDescriptionLine(body[body.length - 1]!, body.slice(0, -1))) {
    description = body[body.length - 1]!;
    command = body.slice(0, -1).join('\n').trimEnd();
  }
  const writes = FILE_TOOLS.has(tool) || (tool === 'Bash' && bashWrites(full));
  const onceOption = options.get(1)?.trim().toLowerCase() === 'yes';
  // 지문은 화면 전체(명령 + 설명 + 선택지)에 묶인다 (sec-30)
  const fingerprint = createHash('sha256').update(`${tool}\u0000${full}\u0000${[...options].join('\u0000')}`).digest('hex').slice(0, 24);
  return { tool, command, ...(description ? { description } : {}), full, writes, onceOption, fingerprint };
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
