/**
 * 에이전트 화면 판정 (qa-23 M1): herdr는 Claude의 로그인·첫 실행 화면도 idle로 보고한다 (`default_known_agent_idle_fallback`).
 * 그 화면에 핸드셰이크·지시를 치면 Enter가 메뉴를 고른다 → 키를 보내기 전에 pane 화면(`agent read`)을 고정 패턴으로 본다.
 * - needs-user: 로그인·첫 실행·폴더 신뢰·권한 질문 화면이 마지막으로 보인다 → 아무것도 보내지 않는다 (사용자가 터미널에서)
 * - ready: 입력 대기 표시(예: "? for shortcuts")가 그 뒤에 보인다 → 보내도 된다
 * - unknown: 둘 다 없다 (그리는 중·모르는 화면) → 자동으로는 보내지 않는다
 * 화면 기록(scrollback)에 지난 로그인 화면이 남아 있을 수 있어서, 마지막으로 나온 쪽을 믿는다.
 */

export type ScreenNeed = 'login' | 'first-run' | 'trust' | 'permission';
export type ScreenVerdict = { state: 'ready' } | { state: 'needs-user'; need: ScreenNeed; match: string } | { state: 'unknown' };

/** 화면 줄 수 (`agent read --lines`) */
export const SCREEN_LINES = 80;

const NEEDS: readonly (readonly [ScreenNeed, RegExp])[] = [
  // 로그인 (Claude·Codex)
  ['login', /Select login method/i],
  ['login', /Paste code here/i],
  ['login', /oauth\/authorize/i],
  ['login', /Browser didn['’]t open/i],
  ['login', /Please run \/login/i],
  ['login', /Invalid API key/i],
  ['login', /Login successful/i],
  ['login', /Do you want to use this API key/i],
  ['login', /Sign in with ChatGPT/i],
  ['login', /Provide your own API key/i],
  ['login', /Not logged in/i],
  // 첫 실행 (테마·안내·터미널 설정)
  ['first-run', /Choose the text style/i],
  ['first-run', /Let['’]s get started/i],
  ['first-run', /Security notes:/i],
  ['first-run', /Use Claude Code['’]s terminal setup/i],
  ['first-run', /Press Enter to continue/i],
  ['first-run', /Welcome to Codex/i],
  // 폴더 신뢰
  ['trust', /Do you trust the (files|contents)/i],
  ['trust', /project you created or one you trust/i],
  ['trust', /trust this (folder|directory|workspace)/i],
  ['trust', /allow Codex to work in this folder/i],
  // 권한 질문
  ['permission', /Do you want to (proceed|make this edit|create|run|allow)/i],
  ['permission', /Allow command\?/i],
  ['permission', /Would you like to run the following command/i],
  ['permission', /Yes, and don['’]t ask again/i],
  ['permission', /\((y\/n|Y\/n|y\/N)\)|\[(y\/n|Y\/n|y\/N)\]/],
];

/** 입력을 기다리는 화면에만 나오는 표시 (Claude·Codex 하단 안내) */
const READY: readonly RegExp[] = [
  // Claude Code의 빈 입력 상자 (─── / ❯ / ───). 메뉴의 "❯ 1. …"은 글자가 있어서 맞지 않는다
  /─{3,}[^\S\n]*\n[^\S\n]*[❯>][^\S\n]*\n[^\S\n]*─{3,}/,
  /\? for shortcuts/i,
  /\/help for help/i,
  /shift\+tab to cycle/i,
  /\b(accept edits|plan mode|bypass permissions|auto mode) on\b/i,
  /⏎ send/i,
  /ctrl\s*\+\s*j newline/i,
  /\bcontext left\b/i,
  /To get started, describe a task/i,
];

/** 정규식의 마지막 일치 위치 (없으면 -1) */
function lastIndex(text: string, re: RegExp): { at: number; match: string } {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let at = -1;
  let match = '';
  for (let m = g.exec(text); m; m = g.exec(text)) {
    at = m.index;
    match = m[0];
    if (m[0] === '') g.lastIndex++;
  }
  return { at, match };
}

export function judgeScreen(text: string): ScreenVerdict {
  let need: { at: number; need: ScreenNeed; match: string } | undefined;
  for (const [kind, re] of NEEDS) {
    const r = lastIndex(text, re);
    if (r.at >= 0 && (!need || r.at > need.at)) need = { at: r.at, need: kind, match: r.match };
  }
  let ready = -1;
  for (const re of READY) ready = Math.max(ready, lastIndex(text, re).at);
  if (need && need.at >= ready) return { state: 'needs-user', need: need.need, match: need.match };
  return ready >= 0 ? { state: 'ready' } : { state: 'unknown' };
}
