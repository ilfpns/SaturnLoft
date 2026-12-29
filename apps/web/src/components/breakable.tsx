import { Fragment, type ReactNode } from 'react';

/** 끊어도 되는 자리: 공백, `/`, `_`, `-`, `.`, `→` 뒤 (brief-28 §3-6) */
const BREAK_AFTER = /([\s/_\-.→])/;

/**
 * 명령 · 경로 · branch · 해시를 글자 중간에서 끊지 않고, 정해진 자리에서만 끊기게 <wbr>을 넣는다.
 * `overflow-wrap: anywhere` 대신 쓴다. 그래도 한 토큰이 칸보다 길면 `.brk-block`이 그 블록만 가로로 스크롤한다.
 */
export function breakable(text: string): ReactNode {
  const parts = text.split(BREAK_AFTER);
  const out: ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (!p) continue;
    out.push(<Fragment key={i}>{p}</Fragment>);
    if (BREAK_AFTER.test(p) && i < parts.length - 1) out.push(<wbr key={`w${i}`} />);
  }
  return out;
}

/** mono 한 줄(명령·경로·branch)을 breakable()로 그린다 */
export function Breakable({ text, block = false, className = '' }: { text: string; block?: boolean; className?: string }) {
  return <span className={`brk${block ? ' brk-block' : ''}${className ? ` ${className}` : ''}`}>{breakable(text)}</span>;
}
