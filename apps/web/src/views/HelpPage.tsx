import { useMemo, useState } from 'react';
import { useStore } from '../store.ts';
import { t, useLang, type Key } from '../i18n/index.ts';
import { BackBar } from '../components/BackBar.tsx';
import { shortcuts } from '../components/ShortcutHelp.tsx';
import { REMOTE } from '../remote/mode.ts';
import { useTour } from '../tour/store.ts';

/**
 * dev-89 (qa-38 B9): plain-language help for non-developers (#/help). Short sections that say what the screen shows, how
 * to give work, what the states mean, how to answer, what 합치기 changes, one more agent, mobile access and common
 * problems. A search box keeps only the sections whose words match. Shortcuts are one section (the "?" dialog stays).
 */

/** section id → how many list lines it has (keys hp.<id>.t / .p / .l1…lN); `desk` = only on the laptop (dev-92: a phone has no keys) */
export const HELP_SECTIONS: readonly { id: string; lines: number; intro: boolean; desk?: true }[] = [
  { id: 'what', lines: 4, intro: true },
  { id: 'give', lines: 4, intro: true },
  { id: 'states', lines: 5, intro: true },
  { id: 'answer', lines: 5, intro: true },
  { id: 'merge', lines: 4, intro: true },
  { id: 'more', lines: 2, intro: true },
  { id: 'mobile', lines: 4, intro: true },
  { id: 'trouble', lines: 6, intro: false },
  { id: 'keys', lines: 0, intro: true, desk: true },
];

const key = (s: string) => s as Key;

/** the words of a section in the UI language (title · intro · lines · shortcut names) */
export function sectionText(id: string, lines: number, intro: boolean, classic = false): string[] {
  const out = [t(key(`hp.${id}.t`))];
  if (intro) out.push(t(key(`hp.${id}.p`)));
  for (let i = 1; i <= lines; i++) out.push(t(key(`hp.${id}.l${i}`)));
  if (id === 'keys') for (const [k, d] of shortcuts(classic)) out.push(`${k.join(' ')} ${d}`);
  return out;
}

/** the sections this device shows (dev-92: the phone remote leaves out the laptop-only ones) */
export const helpSections = (remote = REMOTE) => HELP_SECTIONS.filter((s) => !(remote && s.desk));

/** sections that match the search (every word of the query in the section's text; case and spacing don't matter) */
export function matchSections(query: string, classic = false, remote = REMOTE): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return helpSections(remote).filter((s) => {
    if (!words.length) return true;
    const text = sectionText(s.id, s.lines, s.intro, classic).join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  }).map((s) => s.id);
}

export function HelpPage() {
  useLang();
  const classic = useStore((s) => s.classicView);
  const [q, setQ] = useState('');
  const shown = useMemo(() => new Set(matchSections(q, classic)), [q, classic]);
  return (
    <section className="view view-scroll ez-page hp-page" aria-label={t('hp.title')}>
      <BackBar title={t('wm.help')} label={t('hp.title')} wordmark />
      <p className="hp-intro">
        {t('hp.intro')}
      </p>
      {/* dev-92: on the phone, say first what it can't do (answering, 합치기 and 작업 빼기 happen on the laptop) */}
      {REMOTE && <p className="hp-note">{t('hp.phoneNote')}</p>}
      <div className="hp-tools">
        <input className="input hp-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('hp.search')} aria-label={t('hp.search')} />
        {!REMOTE && (
          <button type="button" className="btn sm" onClick={() => useTour.getState().start(0)}>
            {t('hp.tour')}
          </button>
        )}
      </div>
      {!q && (
        <nav className="hp-toc" aria-label={t('hp.toc')}>
          {helpSections().map((s) => (
            <a key={s.id} href={`#/help`} onClick={(e) => (e.preventDefault(), document.getElementById(`hp-${s.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))}>
              {t(key(`hp.${s.id}.t`))}
            </a>
          ))}
        </nav>
      )}
      {shown.size === 0 && <p className="ez-dim">{t('hp.none', { q })}</p>}
      {helpSections().filter((s) => shown.has(s.id)).map((s) => (
        <section key={s.id} id={`hp-${s.id}`} className="hp-sec" aria-labelledby={`hp-${s.id}-h`}>
          <h2 id={`hp-${s.id}-h`}>{t(key(`hp.${s.id}.t`))}</h2>
          {s.intro && <p>{t(key(`hp.${s.id}.p`))}</p>}
          {s.lines > 0 && (
            <ul>
              {Array.from({ length: s.lines }, (_, i) => (
                <li key={i}>{t(key(`hp.${s.id}.l${i + 1}`))}</li>
              ))}
            </ul>
          )}
          {s.id === 'keys' && (
            <dl className="hp-keys">
              {shortcuts(classic).map(([k, d]) => (
                <div key={k.join(' ')} className="hp-key">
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
          )}
        </section>
      ))}
    </section>
  );
}
