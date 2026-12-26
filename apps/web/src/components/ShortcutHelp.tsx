import { useStore } from '../store.ts';

export const SHORTCUTS: [string, string][] = [
  ['/', '대시보드 검색'],
  ['g 다음 o', '오피스'],
  ['g 다음 l', '로비'],
  ['g 다음 d', '대시보드'],
  ['g 다음 t', '작업 그래프'],
  ['g 다음 c', '연결'],
  ['[  ]', '이전 / 다음 오피스'],
  ['Esc', '패널 닫기, 오피스로'],
  ['?', '이 도움말'],
];

export function ShortcutHelp() {
  const open = useStore((s) => s.helpOpen);
  const setOpen = useStore((s) => s.setHelpOpen);
  if (!open) return null;
  return (
    <div className="help-backdrop" onClick={() => setOpen(false)}>
      <div className="help" role="dialog" aria-modal="true" aria-label="단축키" onClick={(e) => e.stopPropagation()}>
        <h2>단축키</h2>
        <dl>
          {SHORTCUTS.map(([k, d]) => (
            <div key={k} style={{ display: 'contents' }}>
              <dt>
                {k.split(' 다음 ').map((part, i) => (
                  <span key={part}>
                    {i > 0 && ' 다음 '}
                    <kbd>{part}</kbd>
                  </span>
                ))}
              </dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
