import { Fragment, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useEscLayer } from '../escape.ts';
import { usePresence } from '../presence.ts';

/**
 * 유리 팝오버·메뉴 (brief-10): 대시보드 "보기 설정", 작업 "하네스 ▾", Git 보드 "···".
 * 바깥을 누르거나 Esc면 닫히고 포커스는 여는 버튼으로 돌아간다.
 */

function usePopover() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEscLayer(() => close(), { active: open });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);
  // 닫을 때 짧게 사라진다 (brief-12 §3-4)
  const presence = usePresence(open);
  return { open, setOpen, wrap, button, close, presence };
}

/** 버튼 + 아래 유리 패널 (안에 무엇이든). 보기 설정처럼 체크 목록용 */
export function Popover({
  label,
  title,
  className = 'btn',
  align = 'right',
  panelLabel,
  children,
}: {
  label: ReactNode;
  title?: string;
  className?: string;
  align?: 'left' | 'right';
  panelLabel: string;
  children: ReactNode;
}) {
  const p = usePopover();
  useEffect(() => {
    if (p.open) p.wrap.current?.querySelector<HTMLElement>('.pop-panel input, .pop-panel select, .pop-panel button')?.focus();
  }, [p.open, p.wrap]);
  return (
    <div className="pop" ref={p.wrap}>
      <button ref={p.button} type="button" className={className} aria-haspopup="dialog" aria-expanded={p.open} title={title} onClick={() => p.setOpen(!p.open)}>
        {label}
      </button>
      {p.presence.mounted && (
        <div className={`pop-panel align-${align}`} role="dialog" aria-label={panelLabel} data-state={p.presence.state} onAnimationEnd={p.presence.onAnimationEnd} inert={!p.open}>
          {children}
        </div>
      )}
    </div>
  );
}

export interface MenuItem {
  id: string;
  label: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** 못 누르는 이유 또는 설명 (툴팁) */
  title?: string;
  /** 앞에 선을 긋는다 (묶음 구분) */
  separated?: boolean;
}

/** 버튼 + 메뉴 (role=menu, 위아래 화살표·Home·End로 이동, Enter로 실행) */
export function MenuButton({
  label,
  ariaLabel,
  title,
  className = 'btn',
  align = 'right',
  items,
}: {
  label: ReactNode;
  ariaLabel: string;
  title?: string;
  className?: string;
  align?: 'left' | 'right';
  items: MenuItem[];
}) {
  const p = usePopover();
  const uid = useId();
  const list = useRef<HTMLDivElement>(null);
  const focusable = () => [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
  useEffect(() => {
    if (p.open) focusable()[0]?.focus();
  }, [p.open]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKey = (e: KeyboardEvent) => {
    const els = focusable();
    if (!els.length) return;
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => {
      e.preventDefault();
      els[(n + els.length) % els.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(els.length - 1);
    else if (e.key === 'Tab') p.close(false);
  };
  return (
    <div className="pop" ref={p.wrap}>
      <button
        ref={p.button}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={p.open}
        aria-label={ariaLabel}
        title={title ?? ariaLabel}
        onClick={() => p.setOpen(!p.open)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !p.open) {
            e.preventDefault();
            p.setOpen(true);
          }
        }}
      >
        {label}
      </button>
      {p.presence.mounted && (
        <div
          className={`pop-panel pop-menu align-${align}`}
          role="menu"
          aria-label={ariaLabel}
          ref={list}
          onKeyDown={onKey}
          data-state={p.presence.state}
          onAnimationEnd={p.presence.onAnimationEnd}
          inert={!p.open}
        >
          {items.map((it) => (
            // 이름 = 보이는 글자, 설명(툴팁)·못 누르는 이유는 aria-describedby로 (qa-7 P2-3). 설명은 버튼 밖에 둬야 이름에 섞이지 않는다
            <Fragment key={it.id}>
              <button
                type="button"
                role="menuitem"
                className={`pop-item${it.separated ? ' sep' : ''}`}
                disabled={it.disabled}
                title={it.title}
                aria-describedby={it.title ? `${uid}-${it.id}` : undefined}
                onClick={() => {
                  p.close();
                  it.onSelect();
                }}
              >
                {it.label}
              </button>
              {it.title && (
                <span id={`${uid}-${it.id}`} hidden>
                  {it.title}
                </span>
              )}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
