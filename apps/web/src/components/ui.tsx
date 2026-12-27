import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentKind } from '@oma/shared';
import { STATUS_LABELS } from '../office/palette.ts';
import { useEscLayer } from '../escape.ts';

/**
 * 쉬운 화면 공통 컴포넌트 (brief-10 §3-1): 상태 알약·점, 안내 줄(Notice), "자세히" 접기(More), 세그먼트(Seg), 작은 제목(Label).
 * 상태는 항상 색 + 글리프 + 단어. 색은 CSS 변수(--st-*)로만 정한다 (오피스 캔버스 색과 따로).
 */

/** 화면 상태 6가지: 작업 · 생각 · 대기 · 막힘 · 쉬는 중 · 끝남/연결됨 */
export type Tone = 'work' | 'think' | 'wait' | 'err' | 'rest' | 'done';

export const TONE_GLYPH: Record<Tone, string> = {
  work: '▸',
  think: '…',
  wait: '?',
  err: '!',
  rest: 'z',
  done: '✓',
};

const KIND_TONE: Record<AgentKind, Tone> = {
  online: 'rest',
  offline: 'rest',
  idle: 'rest',
  thinking: 'think',
  tool: 'work',
  writing: 'work',
  'waiting-user': 'wait',
  error: 'err',
  done: 'done',
};

/** 에이전트 상태 → 화면 상태 */
export function toneOf(kind: AgentKind): Tone {
  return KIND_TONE[kind];
}

const toneStyle = (tone: Tone): CSSProperties => ({ '--c': `var(--st-${tone})` }) as CSSProperties;

/** 상태 알약: 높이 28, 앞 16px 글리프 타일 + 단어 */
export function StatusPill({ tone, children, glyph = TONE_GLYPH[tone], title, className = '' }: { tone: Tone; children: ReactNode; glyph?: string; title?: string; className?: string }) {
  return (
    <span className={`st st-${tone} ${className}`.trim()} style={toneStyle(tone)} title={title}>
      <i aria-hidden>{glyph}</i>
      {children}
    </span>
  );
}

/** 에이전트 상태 알약 (쉬운 말 단어) */
export function AgentPill({ status, className }: { status: AgentKind; className?: string }) {
  return (
    <StatusPill tone={toneOf(status)} className={className}>
      {STATUS_LABELS[status]}
    </StatusPill>
  );
}

/** 상태 점: 18×18 글리프 타일 (목록·타임라인). 옆에 단어가 없으면 label을 준다 */
export function StatusDot({ tone, glyph = TONE_GLYPH[tone], label }: { tone: Tone; glyph?: string; label?: string }) {
  return (
    <span className={`sdot st-${tone}`} style={toneStyle(tone)} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} title={label}>
      {glyph}
    </span>
  );
}

/** 안내 줄: 점 + 굵은 제목 + 보조 한 줄 + 오른쪽 작은 버튼 하나 */
export function Notice({ tone, title, sub, action, glyph, className = '' }: { tone: Tone; title: ReactNode; sub?: ReactNode; action?: ReactNode; glyph?: string; className?: string }) {
  return (
    <div className={`notice ${className}`.trim()} style={toneStyle(tone)}>
      <StatusDot tone={tone} glyph={glyph} />
      <div className="notice-t">
        <div className="notice-title">{title}</div>
        {sub !== undefined && sub !== null && sub !== '' && <div className="notice-sub">{sub}</div>}
      </div>
      {action}
    </div>
  );
}

const MORE_PREFIX = 'oma.more.';

export function readMore(screen: string): boolean {
  try {
    return globalThis.localStorage?.getItem(MORE_PREFIX + screen) === '1';
  } catch {
    return false;
  }
}

export function writeMore(screen: string, open: boolean): void {
  try {
    if (open) globalThis.localStorage?.setItem(MORE_PREFIX + screen, '1');
    else globalThis.localStorage?.removeItem(MORE_PREFIX + screen);
  } catch {
    // 저장소를 못 쓰는 환경: 이번만 열림
  }
}

/**
 * "자세히" 접기 (<details>). 열림 상태는 화면별로 기억한다 (localStorage `oma.more.<screen>`).
 * 숫자·경로·로그·JSON처럼 전문가용 정보를 여기에 넣는다. end = 패널 맨 아래로 밀기
 */
export function More({ screen, title, children, end = false, className = '' }: { screen: string; title: ReactNode; children: ReactNode; end?: boolean; className?: string }) {
  const [open, setOpen] = useState(() => readMore(screen));
  return (
    <details
      className={`more ${end ? 'more-end' : ''} ${className}`.replace(/\s+/g, ' ').trim()}
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        writeMore(screen, next);
      }}
    >
      <summary>
        <span className="more-title">{title}</span>
        <span className="more-caret" aria-hidden>
          ⌄
        </span>
      </summary>
      {open && <div className="more-body">{children}</div>}
    </details>
  );
}

export interface SegItem<V extends string> {
  value: V;
  label: string;
  count?: number;
}

/**
 * 세그먼트(필터 칩): 하나만 고른다. 라디오 그룹 — Tab으로 들어와 ←/→ (또는 ↑/↓)로 옮긴다.
 * full = 가로 전체 폭을 나눠 쓴다 (API 키 서비스 고르기)
 */
export function Seg<V extends string>({ items, value, onChange, label, full = false, className = '' }: { items: readonly SegItem<V>[]; value: V; onChange: (v: V) => void; label: string; full?: boolean; className?: string }) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = items.findIndex((it) => it.value === value);
    const j = (i + step + items.length) % items.length;
    const next = items[j];
    if (!next) return;
    onChange(next.value);
    (e.currentTarget.children[j] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className={`segc ${full ? 'full' : ''} ${className}`.replace(/\s+/g, ' ').trim()} role="radiogroup" aria-label={label} onKeyDown={onKey}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button key={it.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={on ? 'on' : ''} onClick={() => onChange(it.value)}>
            {it.label}
            {it.count !== undefined && <span className="segc-n"> {it.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 작은 제목: 11.5px 600, EN 대문자 */
export function Label({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <p className={`lbl ${className}`.trim()} id={id}>
      {children}
    </p>
  );
}

export interface MenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
}

/**
 * `···` 메뉴: 보조 동작을 묶는다 (brief-10 §3-0 "주 버튼 하나"). 화살표·Home·End로 옮기고 Esc는 메뉴만 닫는다.
 * 바깥을 누르면 닫힌다
 */
export function MenuButton({ label, items, className = '' }: { label: string; items: readonly MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  useEscLayer(() => close(true), { active: open });
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const all = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (e.key === 'Tab') return setOpen(false);
    if (to === null || !all.length) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  return (
    <div className={`ez-menu-wrap ${className}`.trim()} ref={box}>
      <button ref={btn} type="button" className="icon-btn ez-menu-btn" aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((v) => !v)}>
        ···
      </button>
      {open && (
        <ul className="ez-menu" role="menu" aria-label={label} ref={list} onKeyDown={onKey}>
          {items.map((it) => (
            <li key={it.label} role="none">
              <button
                type="button"
                role="menuitem"
                className={it.danger ? 'danger' : ''}
                disabled={it.disabled}
                title={it.title}
                onClick={() => {
                  close(true);
                  it.onClick();
                }}
              >
                {it.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
