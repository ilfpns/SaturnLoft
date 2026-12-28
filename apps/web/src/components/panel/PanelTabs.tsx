import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { t } from '../../i18n/index.ts';

/**
 * 에이전트·관제 패널 탭 (brief-13 §3-1): 개요 · 활동 · 설정.
 * 개요 = brief-10 내용, 활동 = 최근 활동 전체, 설정 = 예전 "자세히" 안의 숫자·모델·세션.
 * 탭 줄은 ←/→/Home/End로 옮긴다 (선택 = 포커스). 다른 에이전트를 열면 개요로 돌아간다.
 */

export const PANEL_TABS = ['overview', 'activity', 'settings'] as const;
export type PanelTab = (typeof PANEL_TABS)[number];

const LABEL: Record<PanelTab, () => string> = {
  overview: () => t('panel.tabOverview'),
  activity: () => t('panel.tabActivity'),
  settings: () => t('panel.tabSettings'),
};

/** 키로 옮긴 다음 탭 (없으면 undefined) */
export function nextPanelTab(current: PanelTab, key: string): PanelTab | undefined {
  const i = PANEL_TABS.indexOf(current);
  const n = PANEL_TABS.length;
  if (key === 'ArrowRight') return PANEL_TABS[(i + 1) % n];
  if (key === 'ArrowLeft') return PANEL_TABS[(i - 1 + n) % n];
  if (key === 'Home') return PANEL_TABS[0];
  if (key === 'End') return PANEL_TABS[n - 1];
  return undefined;
}

/** 탭 줄 + 고른 탭 내용. resetKey(에이전트 id)가 바뀌면 개요로 */
export function PanelTabs({ resetKey, children }: { resetKey: string; children: Record<PanelTab, ReactNode> }) {
  const [tab, setTab] = useState<PanelTab>('overview');
  const base = useId();
  useEffect(() => setTab('overview'), [resetKey]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = nextPanelTab(tab, e.key);
    if (!next) return;
    e.preventDefault();
    setTab(next);
    document.getElementById(`${base}-tab-${next}`)?.focus();
  };
  return (
    <>
      <div className="ez-tabs" role="tablist" aria-label={t('panel.tabs')} onKeyDown={onKey}>
        {PANEL_TABS.map((k) => {
          const on = k === tab;
          return (
            <button key={k} id={`${base}-tab-${k}`} type="button" role="tab" aria-selected={on} aria-controls={`${base}-panel`} tabIndex={on ? 0 : -1} className={on ? 'on' : ''} onClick={() => setTab(k)}>
              {LABEL[k]()}
            </button>
          );
        })}
      </div>
      <div id={`${base}-panel`} className={`ez-tab-body ez-tab-${tab}`} role="tabpanel" aria-labelledby={`${base}-tab-${tab}`}>
        {children[tab]}
      </div>
    </>
  );
}
