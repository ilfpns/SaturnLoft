import { useState } from 'react';
import { t } from '../i18n/index.ts';
import { LineIcon } from './AboutIcons.tsx';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // clipboard API를 못 쓰는 환경: 임시 textarea로
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/**
 * className을 주면 그 버튼 모양으로 (기본: 코드 블록 위 작은 복사 버튼).
 * `icons` (brief-33 §3-4, 진단 창): copy / check / circle-x 아이콘 + 글자, 결과는 aria-live로 읽어 준다 (색만으로 구분하지 않음)
 */
export function CopyButton({ text, label = t('copy.copy'), className = 'copy', icons = false }: { text: string; label?: string; className?: string; icons?: boolean }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  const words = state === 'ok' ? t('copy.copied') : state === 'fail' ? t('copy.failed') : label;
  return (
    <button
      type="button"
      className={`${className} ${state}`}
      onClick={async () => {
        setState((await copyText(text)) ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 1500);
      }}
    >
      {icons ? (
        <>
          <LineIcon name={state === 'ok' ? 'check' : state === 'fail' ? 'circleX' : 'copy'} className="copy-ic" />
          <span aria-live="polite">{words}</span>
        </>
      ) : (
        words
      )}
    </button>
  );
}
