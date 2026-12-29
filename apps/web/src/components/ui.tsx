import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentKind } from '@oma/shared';
import { STATUS_ARIA, STATUS_LABELS } from '../office/palette.ts';
import { useEscLayer } from '../escape.ts';
import { usePresenceProps } from './Presence.tsx';

/**
 * 쉬운 화면 공통 컴포넌트 (brief-10 §3-1): 상태 알약·점, 안내 줄(Notice), "자세히" 접기(More), 세그먼트(Seg), 작은 제목(Label).
 * 상태는 항상 색 + 글리프 + 단어. 색은 CSS 변수(--st-*)로만 정한다 (오피스 캔버스 색과 따로).
 */

/** 화면 상태 6가지: 작업 · 생각 · 대기 · 막힘 · 쉬는 중 · 끝남/연결됨 */
export type Tone = 'work' | 'think' | 'wait' | 'err' | 'rest' | 'done';

/** 픽셀 기호 이름: 상태 6가지 + 닫힘(✕) + 아직(·) */
export type GlyphName = Tone | 'x' | 'dot';

/** 상태 → 기본 기호 */
export const TONE_GLYPH: Record<Tone, GlyphName> = {
  work: 'work',
  think: 'think',
  wait: 'wait',
  err: 'err',
  rest: 'rest',
  done: 'done',
};

type Px = readonly [x: number, y: number, w: number, h: number];
/**
 * 16×16 픽셀 기호 (brief-12 §3-9, 시안 motion/glyphs.html의 G 좌표). 글꼴과 상관없이 같은 모양.
 * 생각 중 = 가운데 높이의 3×3 네모 점 3개 (바닥에 붙은 "…"이 대시처럼 보이던 문제)
 */
export const GLYPH_PIXELS: Record<GlyphName, readonly Px[]> = {
  work: [[5, 4, 2, 8], [7, 5, 2, 6], [9, 6, 2, 4], [11, 7, 1, 2]],
  think: [[2, 7, 3, 3], [6.5, 7, 3, 3], [11, 7, 3, 3]],
  wait: [[5, 3, 6, 2], [10, 5, 2, 2], [8, 7, 2, 2], [7, 8, 2, 2], [7, 12, 2, 2], [4, 5, 2, 1]],
  err: [[7, 3, 2, 7], [7, 12, 2, 2]],
  rest: [[4, 4, 8, 2], [9, 6, 2, 1], [8, 7, 2, 1], [7, 8, 2, 1], [6, 9, 2, 1], [5, 10, 2, 1], [4, 10, 8, 2]],
  // 2px 두께 체크 (2×2 계단): 짧은 획 (3,7)→(6,10), 긴 획 → (11,5)
  done: [[3, 7, 2, 2], [4, 8, 2, 2], [5, 9, 2, 2], [6, 10, 2, 2], [7, 9, 2, 2], [8, 8, 2, 2], [9, 7, 2, 2], [10, 6, 2, 2], [11, 5, 2, 2]],
  x: [[3, 3, 2, 2], [5, 5, 2, 2], [7, 7, 2, 2], [9, 9, 2, 2], [11, 11, 2, 2], [11, 3, 2, 2], [9, 5, 2, 2], [5, 9, 2, 2], [3, 11, 2, 2]],
  dot: [[6.5, 6.5, 3, 3]],
};

/** 픽셀 기호 SVG. 옆에 단어가 있으므로 늘 aria-hidden. live = 생각 중 점이 차례로 밝아진다 (패널 머리에서만) */
export function Glyph({ name, live = false }: { name: GlyphName; live?: boolean }) {
  return (
    <svg className={`glyph g-${name}${live ? ' g-live' : ''}`} viewBox="0 0 16 16" fill="#07080d" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
      {GLYPH_PIXELS[name].map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} />
      ))}
    </svg>
  );
}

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

/** 상태 알약: 높이 28, 앞 16px 글리프 타일 + 단어. aria = 화면 언어로 읽을 말 (칩 단어는 영어, brief-30 §7) */
export function StatusPill({ tone, children, glyph = TONE_GLYPH[tone], title, className = '', live = false, aria }: { tone: Tone; children: ReactNode; glyph?: GlyphName; title?: string; className?: string; live?: boolean; aria?: string }) {
  return (
    <span className={`st st-${tone} ${className}`.trim()} style={toneStyle(tone)} title={title} role={aria ? 'img' : undefined} aria-label={aria}>
      <Glyph name={glyph} live={live} />
      {children}
    </span>
  );
}

/** 에이전트 상태 알약 (쉬운 말 단어). live = 패널 머리 (생각 중 점이 움직인다) */
export function AgentPill({ status, className, live }: { status: AgentKind; className?: string; live?: boolean }) {
  return (
    <StatusPill tone={toneOf(status)} className={className} live={live} aria={STATUS_ARIA[status]}>
      {STATUS_LABELS[status]}
    </StatusPill>
  );
}

/** 상태 점: 18×18 글리프 타일 (목록·타임라인). 옆에 단어가 없으면 label을 준다 */
export function StatusDot({ tone, glyph = TONE_GLYPH[tone], label }: { tone: Tone; glyph?: GlyphName; label?: string }) {
  return (
    <span className={`sdot st-${tone}`} style={toneStyle(tone)} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} title={label}>
      <Glyph name={glyph} />
    </span>
  );
}

/** 토스트: 유리 + 앞 상태 점(CSS). Presence 안이면 닫을 때 내려가며 사라진다 (brief-12 §3-5) */
export function Toast({ kind, children, className = '', role }: { kind: 'ok' | 'warn' | 'err'; children: ReactNode; className?: string; role?: 'status' | 'alert' }) {
  const motion = usePresenceProps();
  return (
    <div className={`toast ${kind} ${className}`.trim()} role={role} {...motion}>
      {children}
    </div>
  );
}

/** 안내 줄: 점 + 굵은 제목 + 보조 한 줄 + 오른쪽 작은 버튼 하나 */
export function Notice({ tone, title, sub, action, glyph, className = '' }: { tone: Tone; title: ReactNode; sub?: ReactNode; action?: ReactNode; glyph?: GlyphName; className?: string }) {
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
  /** small decorative icon before the label (e.g. kind glyph) */
  icon?: ReactNode;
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
            {it.icon}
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
/** icon = 버튼 안 모양 (기본 "···" 글자) */
export function MenuButton({ label, items, className = '', icon }: { label: string; items: readonly MenuItem[]; className?: string; icon?: ReactNode }) {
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
        {icon ?? '···'}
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
