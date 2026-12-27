import { useState } from 'react';
import { t } from '../i18n/index.ts';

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

/** className을 주면 그 버튼 모양으로 (기본: 코드 블록 위 작은 복사 버튼) */
export function CopyButton({ text, label = t('copy.copy'), className = 'copy' }: { text: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className={`${className} ${state}`}
      onClick={async () => {
        setState((await copyText(text)) ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 1500);
      }}
    >
      {state === 'ok' ? t('copy.copied') : state === 'fail' ? t('copy.failed') : label}
    </button>
  );
}
