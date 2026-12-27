import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';

/** [키 (공백으로 나눈 연속 키), 설명] */
export const shortcuts = (): [string[], string][] => [
  [['/'], t('keys.search')],
  [['g', 'o'], t('tab.office')],
  [['g', 'l'], t('tab.lobby')],
  [['g', 'd'], t('tab.dashboard')],
  [['g', 't'], t('tab.graph')],
  [['g', 'c'], t('tab.connections')],
  [['[  ]'], t('keys.prevNext')],
  [['Esc'], t('keys.esc')],
  [['?'], t('keys.help')],
];

export function ShortcutHelp() {
  const open = useStore((s) => s.helpOpen);
  const setOpen = useStore((s) => s.setHelpOpen);
  useEscLayer(() => setOpen(false), { active: open });
  if (!open) return null;
  return (
    <div className="help-backdrop" onClick={() => setOpen(false)}>
      <div className="help" role="dialog" aria-modal="true" aria-label={t('keys.title')} onClick={(e) => e.stopPropagation()}>
        <h2>{t('keys.title')}</h2>
        <dl>
          {shortcuts().map(([k, d]) => (
            <div key={k.join(' ')} style={{ display: 'contents' }}>
              <dt>
                {k.map((part, i) => (
                  <span key={part}>
                    {i > 0 && ` ${t('keys.then')} `}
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
