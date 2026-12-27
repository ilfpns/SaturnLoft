import { Fragment, type ReactNode } from 'react';
import { t, type Key, type Params } from './index.ts';

/** t()와 같지만 문구 안의 <b>…</b>, <code>…</code>를 태그로 그린다 (어순이 언어마다 달라도 강조가 따라가게) */
export function tRich(key: Key, params?: Params): ReactNode {
  const parts = t(key, params).split(/(<b>.*?<\/b>|<code>.*?<\/code>)/g);
  return parts.map((p, i) => {
    const m = /^<(b|code)>(.*)<\/\1>$/.exec(p);
    if (!m) return <Fragment key={i}>{p}</Fragment>;
    return m[1] === 'b' ? <b key={i}>{m[2]}</b> : <code key={i}>{m[2]}</code>;
  });
}
