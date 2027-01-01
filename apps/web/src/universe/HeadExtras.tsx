import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { AgentState } from '@oma/shared';
import { useStore, type StatusGroup } from '../store.ts';
import { agentsInOffice, buildOffices, officeOf, waitingFor, type OfficeSummary } from '../offices.ts';
import { openWaiting } from './WaitingPop.tsx';
import { pickMainAgent } from '../control.ts';
import { useNow } from '../hooks.ts';
import { useEscLayer } from '../escape.ts';
import { detailText, t } from '../i18n/index.ts';
import { toneOf, type Tone } from '../components/ui.tsx';
import { REMOTE } from '../remote/mode.ts';
import { groupOf, TONE_HEX } from './model.ts';
import { LucideIcon, StatusTile } from './icons.tsx';
import { SaturnIcon } from '../components/shell/icons.tsx';
import { chipOf, chipSrCount, chipWord, GROUP_CHIP } from './chips.ts';

/** ⌘ on Apple platforms, Ctrl elsewhere (key caps only — both shortcuts work everywhere) */
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Universe top bar extras (brief-27 §3-5):
 * - breadcrumb segments are buttons with ▾ — click = go to that level; the current segment or ▾ = a list popover
 *   (Space → projects with a status ratio bar and agent count; project / agent → that project's agents)
 * - four status chips (project and agent level): hover lists those agents, click = highlight only that status in the universe
 * - Find (⌘/Ctrl K): a palette grouped agents / projects / actions
 * Popovers close on outside click, Esc or a view change.
 */

/** brief-30 §7: chip = icon + English word + count ("waiting 2"), same on KO and EN screens */
const GROUPS: { key: StatusGroup; tone: Tone; word: () => string }[] = [
  { key: 'work', tone: 'work', word: () => chipWord(GROUP_CHIP.work) },
  { key: 'wait', tone: 'wait', word: () => chipWord(GROUP_CHIP.wait) },
  { key: 'err', tone: 'err', word: () => chipWord(GROUP_CHIP.err) },
  { key: 'rest', tone: 'rest', word: () => chipWord(GROUP_CHIP.rest) },
];

function useOfficesNow() {
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const now = useNow(5000);
  const kept = useStore((s) => s.projects);
  return useMemo(() => buildOffices(agents, now, pinned, kept), [agents, now, pinned, kept]);
}

/** live agents of a project, lead first, then by status (needs you first) */
function projectAgents(agents: Record<string, AgentState>, officeId: string | null, pinned: string | null): AgentState[] {
  if (!officeId) return [];
  const here = agentsInOffice(agents, officeId);
  const lead = pickMainAgent(here, pinned);
  const rank: Record<StatusGroup, number> = { wait: 0, err: 1, work: 2, rest: 3 };
  return Object.values(here)
    .filter((a) => a.status !== 'offline')
    .sort((a, b) => Number(b.id === lead) - Number(a.id === lead) || rank[groupOf(toneOf(a.status))] - rank[groupOf(toneOf(b.status))] || a.name.localeCompare(b.name));
}

const Tile = ({ tone }: { tone: Tone }) => <StatusTile tone={tone} />;

/** a popover under the top bar; closes on outside click, Esc, or when the view changes */
function Pop({ onClose, children, className = '', label, anchor }: { onClose: () => void; children: ReactNode; className?: string; label: string; anchor: HTMLElement | null }) {
  const box = useRef<HTMLDivElement>(null);
  const view = useStore((s) => s.view);
  const first = useRef(view);
  useEscLayer(onClose);
  useEffect(() => {
    if (view !== first.current) onClose();
  }, [view, onClose]);
  useEffect(() => {
    const out = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', out);
    return () => window.removeEventListener('mousedown', out);
  }, [onClose, anchor]);
  const r = anchor?.getBoundingClientRect();
  return (
    <div ref={box} className={`hx-pop ${className}`} role="dialog" aria-label={label} style={r ? { left: Math.max(8, r.left - 6), top: r.bottom + 8 } : undefined}>
      {children}
    </div>
  );
}

function AgentRows({ list, onPick }: { list: AgentState[]; onPick: (a: AgentState) => void }) {
  return (
    <ul className="hx-list">
      {list.map((a) => {
        const tone = toneOf(a.status);
        return (
          <li key={a.id}>
            <button type="button" className="hx-row" onClick={() => onPick(a)}>
              <Tile tone={tone} />
              <b className="ez-ell">{a.name}</b>
              <span className="hx-dim ez-ell">{detailText(a.detail) ?? ''}</span>
              <span className="hx-word">{chipWord(chipOf(a.status))}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function RatioBar({ o }: { o: OfficeSummary }) {
  const rest = Math.max(0, o.total - o.working - o.waiting - o.errors);
  const parts: [Tone, number][] = [
    ['work', o.working],
    ['wait', o.waiting],
    ['err', o.errors],
    ['rest', rest],
  ];
  return (
    <span className="hx-ratio" aria-hidden>
      {parts.filter(([, n]) => n > 0).map(([tone, n]) => (
        <i key={tone} style={{ flex: n, background: TONE_HEX[tone] }} />
      ))}
    </span>
  );
}

const pickAgent = (a: AgentState) => {
  const s = useStore.getState();
  s.enterOffice(officeOf(a).id);
  s.select(a.id);
};

/** Space ▾ › project ▾ › agent ▾ */
export function UniverseCrumb() {
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const selected = useStore((s) => s.selectedAgentId);
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const offices = useOfficesNow();
  const [open, setOpen] = useState<null | 'space' | 'project' | 'agent'>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const current = offices.find((o) => o.id === officeId);
  const lead = officeId ? pickMainAgent(agentsInOffice(agents, officeId), pinned) : undefined;
  const agentName = selected && selected !== lead ? agents[selected]?.name : undefined;
  const s = useStore.getState;
  const level = view === 'lobby' ? 0 : agentName ? 2 : 1;
  const close = () => setOpen(null);
  const seg = (key: 'space' | 'project' | 'agent', at: number, label: string, go: () => void, shown?: string) => {
    const here = at === level;
    return (
      <span className={`hx-seg ${here ? 'here' : ''}`}>
        <button
          type="button"
          className="hx-seg-btn"
          aria-current={here ? 'location' : undefined}
          {...(shown ? { 'aria-label': label } : {})}
          onClick={(e) => {
            if (here) {
              setAnchor(e.currentTarget.parentElement);
              setOpen(open === key ? null : key);
            } else go();
          }}
        >
          {shown ? (
            <>
              <span className="wm-inline" aria-hidden>
                {shown}
              </span>
              {/* last head fit step (hf-root): the wordmark becomes the Saturn mark so the project name stays readable (qa-20 N4) */}
              <span className="hx-root-ico" aria-hidden>
                <SaturnIcon size={16} />
              </span>
            </>
          ) : (
            label
          )}
        </button>
        <button
          type="button"
          className="hx-caret"
          aria-label={t('hx.list', { name: label })}
          aria-expanded={open === key}
          onClick={(e) => {
            setAnchor(e.currentTarget.parentElement);
            setOpen(open === key ? null : key);
          }}
        >
          ▾
        </button>
      </span>
    );
  };
  const name = current?.name ?? (officeId ? t('topbar.emptyOffice') : t('topbar.pickOffice'));
  return (
    <>
      {/* brief-30 §12: SPACE in the logo style (screen readers: "Space") */}
      {seg('space', 0, t('u.space'), () => s().setView('lobby'), t('wm.space'))}
      {level > 0 && (
        // entrance motion when entering a project from Space (CSS runs once on mount; leaving to Space unmounts at once)
        <span className="hx-enter">
          <span className="crumb-sep" aria-hidden>
            ›
          </span>
          {seg('project', 1, name, () => s().select(null))}
        </span>
      )}
      {level === 2 && agentName && (
        <>
          <span className="crumb-sep" aria-hidden>
            ›
          </span>
          {seg('agent', 2, agentName, () => undefined)}
        </>
      )}
      {level > 0 && <StatusChips />}
      {open === 'space' && (
        <Pop onClose={close} label={t('u.listOffices')} anchor={anchor}>
          <div className="hx-pop-h">
            <span>{t('hx.projects', { n: offices.length })}</span>
            <span>{t('hx.clickToGo')}</span>
          </div>
          <ul className="hx-list">
            {offices.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  className={`hx-row ${o.id === officeId ? 'on' : ''}`}
                  onClick={() => {
                    close();
                    s().enterOffice(o.id);
                  }}
                >
                  <b className="ez-ell">{o.name}</b>
                  <RatioBar o={o} />
                  <span className="hx-word">{t('u.gAgents', { n: o.total })}</span>
                </button>
              </li>
            ))}
          </ul>
        </Pop>
      )}
      {(open === 'project' || open === 'agent') && (
        <Pop onClose={close} label={t('u.listAgents', { office: name })} anchor={anchor}>
          <div className="hx-pop-h">
            <span>{t('u.listAgents', { office: name })}</span>
            <span>{t('hx.clickToGo')}</span>
          </div>
          <AgentRows
            list={projectAgents(agents, officeId, pinned)}
            onPick={(a) => {
              close();
              pickAgent(a);
            }}
          />
        </Pop>
      )}
    </>
  );
}

/** ▶ 3  ? 1  ! 1  z 1 — hover lists, click highlights that status in the universe */
export function StatusChips() {
  const officeId = useStore((s) => s.officeId);
  const agents = useStore((s) => s.agents);
  const pinned = useStore((s) => s.mainPinned);
  const filter = useStore((s) => s.universeFilter);
  const [hover, setHover] = useState<{ key: StatusGroup; el: HTMLElement } | null>(null);
  const list = projectAgents(agents, officeId, pinned);
  // qa-27 U14: a finished agent counts as done (its own chip), not as sleeping
  const by = (k: StatusGroup) => list.filter((a) => groupOf(toneOf(a.status)) === k && !(k === 'rest' && a.status === 'done'));
  const doneN = list.filter((a) => a.status === 'done').length;
  // qa-28 M2: what the project's inbox holds beyond waiting agents (failed work, escalated goals, approvals…) — its own chip,
  // since the chips above count agents (and filter the universe by them). Opens the Waiting popover
  const forYou = useStore((s) => {
    if (!officeId) return 0;
    const w = waitingFor(s.agents, s.runtimes, officeId, s.tasks, s.inbox);
    return w.n - w.questions.length;
  });
  return (
    <div className="hx-chips" role="group" aria-label={t('hx.chips')} data-tour="status-chips">
      {GROUPS.map((g) => {
        const n = by(g.key).length;
        const on = filter === g.key;
        const label = chipSrCount(GROUP_CHIP[g.key], n);
        return (
          <button
            key={g.key}
            type="button"
            className={`hx-chip ${on ? 'on' : ''}${n === 0 ? ' zero' : ''}`}
            aria-pressed={on}
            aria-label={`${label}${on ? `, ${t('hx.clearHint')}` : ''}`}
            title={label}
            onMouseEnter={(e) => n > 0 && setHover({ key: g.key, el: e.currentTarget })}
            onMouseLeave={() => setHover(null)}
            onClick={() => useStore.getState().setUniverseFilter(on ? null : g.key)}
          >
            <Tile tone={g.tone} />
            <span className="hx-chip-w">{g.word()}</span>
            {n}
          </button>
        );
      })}
      {doneN > 0 && (
        <span className="hx-chip hx-chip-done" role="img" aria-label={chipSrCount('done', doneN)} title={chipSrCount('done', doneN)}>
          <Tile tone="done" />
          <span className="hx-chip-w">{chipWord('done')}</span>
          {doneN}
        </span>
      )}
      {forYou > 0 && (
        <button type="button" className="hx-chip hx-chip-you" aria-label={t('ez.attn', { n: forYou })} title={t('ez.attn', { n: forYou })} onClick={openWaiting}>
          <Tile tone="wait" />
          <span className="hx-chip-w">{t('chip.forYou')}</span>
          {forYou}
        </button>
      )}
      {hover && (
        <Pop onClose={() => setHover(null)} label={hover.key} anchor={hover.el} className="hx-hover">
          <div className="hx-pop-h">
            <span>
              {GROUPS.find((g) => g.key === hover.key)!.word()} {by(hover.key).length}
              {filter === hover.key ? `\u00a0· ${t('hx.highlighted')}` : ''}
            </span>
          </div>
          <AgentRows list={by(hover.key)} onPick={pickAgent} />
        </Pop>
      )}
    </div>
  );
}

type Item = { key: string; group: 'agents' | 'projects' | 'actions'; label: string; sub?: string; tone?: Tone; run: () => void };

/** Find (⌘K): agents · projects · actions. ↑↓ select, Enter runs, Esc closes */
export function FindButton({ onAssign }: { onAssign: (() => void) | null }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      {/* brief-27 §3-12: looks like a search field; opens the palette */}
      <button type="button" className="hx-findbox" onClick={() => setOpen(true)} aria-label={t('hx.find')} title={t('hx.find')} aria-keyshortcuts="Meta+K Control+K">
        <LucideIcon name="search" size={15} />
        <span className="hx-findbox-label">{t('hx.findLabel')}</span>
        <span className="hx-keys" aria-hidden>
          {MAC ? <kbd>⌘</kbd> : <kbd className="wide">Ctrl</kbd>}
          <kbd>K</kbd>
        </span>
      </button>
      {open && <FindPalette onClose={() => setOpen(false)} onAssign={onAssign} />}
    </>
  );
}

function FindPalette({ onClose, onAssign }: { onClose: () => void; onAssign: (() => void) | null }) {
  const agents = useStore((s) => s.agents);
  const offices = useOfficesNow();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEscLayer(onClose);
  useEffect(() => input.current?.focus(), []);
  const items = useMemo((): Item[] => {
    const s = useStore.getState;
    const m = (x: string | undefined) => !q.trim() || (x ?? '').toLowerCase().includes(q.trim().toLowerCase());
    const ag = Object.values(agents)
      .filter((a) => a.status !== 'offline' && (m(a.name) || m(detailText(a.detail))))
      .slice(0, 8)
      .map((a): Item => ({ key: `a:${a.id}`, group: 'agents', label: a.name, sub: [chipWord(chipOf(a.status)), detailText(a.detail)].filter(Boolean).join('\u00a0· '), tone: toneOf(a.status), run: () => pickAgent(a) }));
    const pr = offices.filter((o) => m(o.name)).map((o): Item => ({ key: `o:${o.id}`, group: 'projects', label: o.name, sub: t('u.gAgents', { n: o.total }), run: () => s().enterOffice(o.id) }));
    const acts: Item[] = [
      ...(onAssign ? [{ key: 'x:assign', group: 'actions' as const, label: t('shell.assign'), run: onAssign }] : []),
      {
        key: 'x:log',
        group: 'actions',
        label: t('hx.viewLog'),
        run: () => {
          s().setOfficeMode('log');
          if (s().officeId) s().enterOffice(s().officeId!);
        },
      },
      ...(!REMOTE ? [{ key: 'x:phone', group: 'actions' as const, label: t('ph.menu'), run: () => s().setView('phone') }] : []),
      { key: 'x:space', group: 'actions', label: t('u.toSpace'), run: () => s().setView('lobby') },
    ];
    return [...ag, ...pr, ...acts.filter((a) => m(a.label))];
  }, [agents, offices, q, onAssign]);
  const pick = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    it.run();
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      if (n) setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(items[at]);
    }
  };
  useEffect(() => setAt(0), [q]);
  const groupName = { agents: t('hx.gAgents'), projects: t('u.listOffices'), actions: t('hx.gActions') };
  let last = '';
  return (
    <div className="hx-find-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="hx-palette" role="dialog" aria-modal="true" aria-label={t('hx.find')}>
        <div className="hx-search">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" shapeRendering="crispEdges" aria-hidden>
            <path d="M6 2h4v1h1v1h1v4h-1v1h-1v1H6V9H5V8H4V4h1V3h1zm0 2v4h4V4zM11 10h1v1h1v1h1v1h1v1h-1v1h-1v-1h-1v-1h-1v-1h-1z" />
          </svg>
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder={t('hx.findPh')}
            aria-label={t('hx.find')}
            role="combobox"
            aria-expanded="true"
            aria-controls="hx-results"
            aria-activedescendant={items[at] ? `hx-${items[at]!.key}` : undefined}
          />
          <kbd>esc</kbd>
        </div>
        <ul id="hx-results" className="hx-results" role="listbox">
          {items.length === 0 && <li className="hx-none">{t('hx.none')}</li>}
          {items.map((it, i) => {
            const head = it.group !== last ? groupName[it.group] : null;
            last = it.group;
            return (
              <li key={it.key} role="presentation">
                {head && <div className="hx-group">{head}</div>}
                <div id={`hx-${it.key}`} role="option" aria-selected={i === at} className={`hx-row ${i === at ? 'on' : ''}`} onMouseEnter={() => setAt(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it)}>
                  {it.tone && <Tile tone={it.tone} />}
                  <b className="ez-ell">{it.label}</b>
                  {it.sub && <span className="hx-dim ez-ell hx-right">{it.sub}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
