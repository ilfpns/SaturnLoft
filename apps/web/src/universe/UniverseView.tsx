import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { partOf, registerTourTarget } from '../tour/targets.ts';
import { useTour } from '../tour/store.ts';
import { useStore } from '../store.ts';
import { agentsInOffice, buildOffices, isMasterSel, waitingFor } from '../offices.ts';
import { resolveRole, roleSuffix } from '../agentRole.ts';
import { roleDefs, useOfficeRoles } from '../officeRoles.ts';
import { pickMainAgent } from '../control.ts';
import { useMedia, useNow } from '../hooks.ts';
import { msgText, t, useLang } from '../i18n/index.ts';
import { relTime } from '../time.ts';
import { resumeCommand } from '../easy.ts';
import { attentionItems } from '../views/dashModel.ts';
import { Dial } from './Dial.tsx';
import { Icon } from '../components/shell/icons.tsx';
import { CopyButton } from '../components/CopyButton.tsx';
import { REMOTE } from '../remote/mode.ts';
import { focusModel, galaxyModel, systemModel, type GalaxyStar, type Level, type SystemModel } from './model.ts';
import { setAgoFormatter, UniverseRenderer, type Hit } from './renderer.ts';
import { toneOf } from '../components/ui.tsx';
import { escLayerCount } from '../escape.ts';
import './universe.css';
import { StatusTile } from './icons.tsx';
import { GettingStarted, UniverseEmpty } from './GettingStarted.tsx';
import { ProjectHeldBanner } from '../views/Takeover.tsx';
import { useStationEmpty } from '../hooks.ts';
import { openMerge } from './WaitingPop.tsx';
import { breakable } from '../components/breakable.tsx';
import { useInboxItems } from '../inbox.ts';
import { inboxEntries, openInboxItem } from '../views/InboxRow.tsx';
import type { InboxItem } from '@oma/shared';
import { pendingMergeTaskIds } from '../views/blockModel.ts';
import { fetchFeed, newAgents } from './masterFlow.ts';

/**
 * Universe view (brief-25): replaces Lobby + Office + Block with one zoomable picture.
 * Level comes from the store: lobby → galaxy, office → system, a selected (non-lead) agent → close-up + side panel.
 * The canvas is decoration for pointer users; the hidden list beside it carries the same targets for keyboard / screen readers.
 */

const DRAG_PX = 5;
/** window event: fit the universe (head "···" menu) */
export const UNIVERSE_FIT_EVENT = 'oma:universe-fit';

const isTyping = (el: EventTarget | null) => {
  const e = el as HTMLElement | null;
  return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable);
};

/** the selected Master (lead agent, or the synthetic Master of a project without one) stays at the Project level */
export function levelOf(view: string, selected: string | null, mainId: string | undefined): Level {
  if (view === 'lobby') return 0;
  return selected && selected !== mainId && !isMasterSel(selected) ? 2 : 1;
}

export function UniverseView({ active }: { active: boolean }) {
  useLang();
  const host = useRef<HTMLDivElement>(null);
  const fit = useRef<HTMLDivElement>(null);
  const rRef = useRef<UniverseRenderer | null>(null);
  const view = useStore((s) => s.view);
  const officeId = useStore((s) => s.officeId);
  const agents = useStore((s) => s.agents);
  const allTasks = useStore((s) => s.tasks);
  const pinned = useStore((s) => s.mainPinned);
  const firstSeen = useStore((s) => s.firstSeen);
  const runtimes = useStore((s) => s.runtimes);
  const selected = useStore((s) => s.selectedAgentId);
  const panelInset = useStore((s) => s.panelInset);
  const denseView = useStore((s) => s.denseView);
  const statusFilter = useStore((s) => s.universeFilter);
  const now = useNow(5000);
  const narrow = useMedia('(max-width: 599px)');
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [anchor, setAnchor] = useState<{ x: number; y: number; r: number } | null>(null);
  const [kbd, setKbd] = useState<string | null>(null);
  /** brief-30 §39-4: a planet that hopped orbits is announced once, when it lands */
  const [arrived, setArrived] = useState('');
  const [, setTick] = useState(0);
  const empty = useStationEmpty();

  const kept = useStore((s) => s.projects);
  const offices = useMemo(() => buildOffices(agents, now, pinned, kept), [agents, now, pinned, kept]);
  const galaxy = useMemo(() => galaxyModel(offices), [offices]);
  const here = useMemo(() => (officeId ? agentsInOffice(agents, officeId) : {}), [agents, officeId]);
  const mainId = pickMainAgent(here, pinned);
  const tasks = useMemo(() => allTasks.filter((x) => x.office === officeId), [allTasks, officeId]);
  const harness = !!(officeId && runtimes[officeId]);
  const officeRoles = useOfficeRoles(harness ? officeId : null);
  const gatesPending = officeId ? (runtimes[officeId]?.gatesPending ?? 0) : 0;
  const officeGates = useStore((s) => (officeId ? s.gates[officeId] : undefined));
  const mergeTaskIds = useMemo(() => pendingMergeTaskIds(officeGates), [officeGates]);
  // qa-28 M1: agents added from a Master proposal keep a green border until their first task ends. The feed is read once
  // per project with a team (the Master panel may never have been opened); ws `progress` keeps it current after that
  const feed = useStore((s) => (officeId ? s.progress[officeId] : undefined));
  useEffect(() => {
    if (!harness || !officeId || REMOTE || useStore.getState().progress[officeId]) return;
    let alive = true;
    fetchFeed(officeId).then(
      (ev) => alive && !useStore.getState().progress[officeId] && useStore.getState().setProgress(officeId, ev),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [harness, officeId]);
  const fresh = useMemo(() => newAgents(feed), [feed]);
  const sys: SystemModel | null = useMemo(
    () =>
      officeId
        ? systemModel({
            officeId,
            agents: here,
            tasks,
            mainId,
            gatesPending,
            mergeTaskIds,
            harness,
            firstSeen,
            now,
            dense: denseView,
            roleOf: (a) => roleSuffix(a.name, resolveRole(a, { ...(officeRoles?.prefix ? { prefix: officeRoles.prefix } : {}), roles: roleDefs(officeRoles), tasks })),
            ...(fresh.size ? { isNew: (a) => fresh.has(a.name) } : {}),
          })
        : null,
    [officeId, here, tasks, mainId, gatesPending, mergeTaskIds, harness, firstSeen, now, denseView, officeRoles, fresh],
  );
  // dev3-48: the selected agent left the picture (its pane closed → offline). If it was Master, keep the Master panel on the
  // center planet (the lead may be gone, the chat / cards stay); any other agent's close-up closes
  const prevSun = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (sys && selected && view === 'office' && !isMasterSel(selected) && !sys.order.includes(selected) && agents[selected]?.status === 'offline') {
      useStore.getState().select(selected === prevSun.current ? (sys.sun?.id ?? null) : null);
    }
    if (sys?.sun) prevSun.current = sys.sun.id;
  }, [sys, selected, view, agents]);
  const level = levelOf(view, selected, mainId);
  const focusAgent = level === 2 && selected ? agents[selected] : undefined;
  const focus = useMemo(() => (focusAgent ? focusModel(focusAgent, tasks, now) : null), [focusAgent, tasks, now]);

  // ── renderer lifecycle ──
  useEffect(() => {
    const el = host.current!;
    setAgoFormatter((ms) => relTime(Date.now() - ms, Date.now()));
    const r = new UniverseRenderer(el, { onAnchor: setAnchor, onArrive: setArrived });
    r.setFitElement(fit.current);
    rRef.current = r;
    if (import.meta.env.DEV) (window as unknown as { __omaUniverse: unknown }).__omaUniverse = r;
    return () => {
      r.destroy();
      rRef.current = null;
    };
  }, []);
  // onb-4/onb-5 tour: the sun (a circle hugging the disc) and the first planet (its circle + its own tag), viewport px
  useEffect(() => {
    if (!active) return;
    const toView = (b: { cx: number; cy: number; r: number } | null) => {
      const box = host.current?.getBoundingClientRect();
      return b && box ? { cx: b.cx + box.left, cy: b.cy + box.top, r: b.r } : null;
    };
    const disc = (v: { cx: number; cy: number; r: number }, min: number) => {
      const r = Math.max(v.r, min);
      return { rect: { x: v.cx - r, y: v.cy - r, w: r * 2, h: r * 2 }, circle: true };
    };
    const offPlanet = registerTourTarget('@planet', () => {
      const p = rRef.current?.tourBox('planet');
      const v = toView(p ?? null);
      if (!p || !v) return null;
      const sun = toView(rRef.current?.tourBox('sun') ?? null);
      const tagEl = p.id ? host.current?.parentElement?.querySelector(`[data-tag="p:${CSS.escape(p.id)}"]`) : null;
      const tag = tagEl ? partOf(tagEl, true) : null;
      return { parts: [disc(v, 8), ...(tag ? [tag] : [])], ...(sun ? { avoid: { x: sun.cx, y: sun.cy } } : {}) };
    });
    const offSun = registerTourTarget('@sun', () => {
      const v = toView(rRef.current?.tourBox('sun') ?? null);
      return v ? { parts: [disc(v, 18)] } : null;
    });
    return () => {
      offPlanet();
      offSun();
    };
  }, [active]);
  // the orbit holds still while the tour runs, so the spotlight stays on its planet (prototype `hold`)
  const touring = useTour((t) => t.active);
  useEffect(() => rRef.current?.setOptions({ reduced: reduced || touring, narrow, active }), [reduced, touring, narrow, active]);
  useEffect(() => rRef.current?.setGalaxy(galaxy), [galaxy]);
  useEffect(() => rRef.current?.setSystem(sys), [sys]);
  useEffect(() => rRef.current?.setFocus(focus), [focus]);
  useEffect(() => rRef.current?.setTarget(level), [level]);
  useEffect(() => rRef.current?.setPanelWidth(narrow ? 0 : panelInset), [panelInset, narrow]);
  useEffect(() => rRef.current?.setKeyboardFocus(kbd), [kbd]);
  useEffect(() => rRef.current?.setStatusFilter(statusFilter), [statusFilter]);

  // ── navigation ──
  const zoomOut = () => {
    const s = useStore.getState();
    if (s.view === 'lobby') return;
    if (level === 2 || s.selectedAgentId) s.select(null);
    else s.setView('lobby');
  };
  // dial / + − keys: one level at a time. Close-up from the system = the first planet in Tab order (needs you first)
  const firstPlanet = sys?.order.find((id) => id !== sys.sun?.id);
  const goLevel = (l: Level) => {
    const s = useStore.getState();
    if (l === 0) return s.setView('lobby');
    if (l === 1) {
      if (s.view === 'lobby') return officeId ? s.enterOffice(officeId) : undefined;
      return s.select(null);
    }
    if (level === 2) return;
    const id = kbd && sys?.planets.some((p) => p.id === kbd) ? kbd : firstPlanet;
    if (!id) return;
    if (s.view === 'lobby' && officeId) s.enterOffice(officeId);
    s.select(id);
  };
  const pick = (hit: Hit | null) => {
    const s = useStore.getState();
    if (!hit) return zoomOut();
    if (hit.kind === 'office') s.enterOffice(hit.id);
    else if (hit.kind === 'planet' || hit.kind === 'sun') s.select(hit.id);
    else if (hit.kind === 'gate') openMerge(officeId);
  };

  // brief-30 §33: the waiting count clicked at Space zoomed us here — open the popover once the zoom has landed
  const afterZoom = useStore((s) => s.waitingAfterZoom);
  useEffect(() => {
    if (!afterZoom || level !== 1) return;
    let raf = 0;
    const wait = () => {
      const r = rRef.current;
      if (!r || r.depth >= 0.999) return useStore.getState().setWaitingOpen(true);
      raf = requestAnimationFrame(wait);
    };
    raf = requestAnimationFrame(wait);
    return () => cancelAnimationFrame(raf);
  }, [afterZoom, level]);

  // "···" menu › Fit (F)
  useEffect(() => {
    const fit = () => rRef.current?.resetView();
    window.addEventListener(UNIVERSE_FIT_EVENT, fit);
    return () => window.removeEventListener(UNIVERSE_FIT_EVENT, fit);
  }, []);

  // Esc / Backspace zoom out one level (dialogs and popovers take Esc first through the Esc layers), F = fit
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = useStore.getState();
      if (s.helpOpen || escLayerCount() > 0) return;
      if (e.key === 'Escape' || e.key === 'Backspace') {
        // brief-30 §30-1, the only Esc handler for the universe: panel open → close it (level stays);
        // Agent → Project; Project → Space; Space → nothing
        if (e.key === 'Backspace') e.preventDefault();
        zoomOut();
      } else if (e.key === 'f' || e.key === 'F') rRef.current?.resetView();
      else if (e.key === '+' || e.key === '=') {
        if (level < 2) goLevel((level + 1) as Level);
      } else if (e.key === '-') {
        if (level > 0) goLevel((level - 1) as Level);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // ── pointer: drag = pan, click = pick, wheel / pinch = zoom (levels snap) ──
  const ptr = useRef(new Map<number, { x: number; y: number }>());
  // dismiss: a popover / menu was open when the press began — that click only closes it (brief-30 one step per click, qa-19 B3)
  const drag = useRef<{ x: number; y: number; moved: boolean; pinch?: number; dismiss?: boolean } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const b = host.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const zoomStep = (f: number, at?: { x: number; y: number }) => {
    const r = rRef.current;
    if (!r) return;
    const edge = r.zoomBy(f, at);
    if (edge < 0) zoomOut();
    else if (edge > 0 && level === 0) {
      const id = at ? r.nearestOffice(at.x, at.y) : useStore.getState().officeId;
      if (id) useStore.getState().enterOffice(id);
    }
    setTick((n) => n + 1);
  };
  const wheelAcc = useRef(0);
  const handlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input, .u-bubble, .u-sheet')) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      ptr.current.set(e.pointerId, local(e));
      if (ptr.current.size === 2) {
        const [a, b] = [...ptr.current.values()];
        drag.current = { x: 0, y: 0, moved: true, pinch: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
      } else drag.current = { ...local(e), moved: false, dismiss: escLayerCount() > 0 || useStore.getState().waitingOpen };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      const r = rRef.current;
      if (!r) return;
      const p = local(e);
      // brief-30 §23: the galaxy dust follows the pointer (mouse hover, or a touch while it drags)
      r.pointer(p);
      const d = drag.current;
      if (!d || !ptr.current.has(e.pointerId)) {
        const hit = r.hitTest(p.x, p.y);
        r.setHover(hit ? (hit.kind === 'office' ? `o:${hit.id}` : hit.kind === 'planet' ? `p:${hit.id}` : hit.kind === 'sun' ? `s:${hit.id}` : 'gate') : null);
        e.currentTarget.style.cursor = hit ? 'pointer' : '';
        // the merge gate explains itself on hover (technical term kept, brief-27/28 override)
        const tip = hit?.kind === 'gate' ? t('tip.gate') : '';
        if (e.currentTarget.title !== tip) e.currentTarget.title = tip;
        return;
      }
      const last = ptr.current.get(e.pointerId)!;
      ptr.current.set(e.pointerId, p);
      if (d.pinch !== undefined && ptr.current.size === 2) {
        const [a, b] = [...ptr.current.values()];
        const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
        if (dist > 0 && d.pinch > 0 && Math.abs(dist / d.pinch - 1) > 0.04) {
          zoomStep(dist / d.pinch, { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 });
          d.pinch = dist;
        }
        return;
      }
      if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) > DRAG_PX) {
        d.moved = true;
        e.currentTarget.classList.add('panning');
      }
      if (d.moved) r.panBy(p.x - last.x, p.y - last.y);
    },
    onPointerLeave: () => rRef.current?.pointer(null),
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'mouse') rRef.current?.pointer(null);
      if (!ptr.current.has(e.pointerId)) return;
      ptr.current.delete(e.pointerId);
      const d = drag.current;
      e.currentTarget.classList.remove('panning');
      if (ptr.current.size > 0) return;
      drag.current = null;
      if (d && !d.moved && d.pinch === undefined && !d.dismiss) {
        const p = local(e);
        pick(rRef.current?.hitTest(p.x, p.y) ?? null);
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => {
      ptr.current.delete(e.pointerId);
      drag.current = null;
    },
    onWheel: (e: React.WheelEvent<HTMLDivElement>) => {
      // trackpad two-finger move pans, wheel / pinch (ctrl) zooms
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) / 2) return rRef.current?.panBy(-e.deltaX, -e.deltaY);
      wheelAcc.current += e.deltaY * (e.ctrlKey ? 0.01 : 0.0015);
      if (Math.abs(wheelAcc.current) < 0.04) return;
      const f = Math.exp(-wheelAcc.current);
      wheelAcc.current = 0;
      zoomStep(f, local(e));
    },
  };

  // ── hidden list (keyboard + screen readers): needs you first ──
  const officeName = offices.find((o) => o.id === officeId)?.name ?? '';
  const items: { key: string; label: string; open: () => void }[] =
    level === 0
      ? galaxy.map((o: GalaxyStar) => ({ key: `o:${o.id}`, label: o.label, open: () => useStore.getState().enterOffice(o.id) }))
      : (sys?.order ?? []).map((id) => {
          const p = sys!.planets.find((x) => x.id === id);
          const label = p ? p.label : (sys!.sun?.label ?? id);
          return { key: id, label, open: () => useStore.getState().select(id) };
        });
  // the same action as a click on the gate in the canvas (qa-19 B4)
  if (level > 0 && sys?.gate) items.push({ key: 'gate', label: `${sys.gate.label}, ${sys.gate.pending > 0 ? t('u.gateWaitingN', { n: sys.gate.pending }) : sys.gate.sub}. ${t('tip.gate')}`, open: () => openMerge(officeId) });
  const onListKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      zoomOut();
    }
  };

  // ── close-up: question bubble next to the planet (answer = the side panel's action: copy the resume command) ──
  const question = level === 2 && focus?.question && focusAgent ? { text: focus.question, cmd: resumeCommand(focusAgent) } : undefined;

  return (
    <div className={`universe ${narrow ? 'u-narrow' : ''} ${reduced ? 'u-reduced' : ''} ${active ? '' : 'u-off'}`} aria-hidden={active ? undefined : true}>
      <div ref={fit} className="u-fit" aria-hidden />
      {/* qa-22 N8: one h1 per level — Space · the project · the agent */}
      {active && <h1 className="sr-only">{level === 0 ? t('u.lvGalaxy') : level === 2 && focusAgent ? focusAgent.name : officeName || t('u.lvSystem')}</h1>}
      <div ref={host} className="u-host" role="img" aria-label={t('u.canvas')} {...handlers} />
      <ul className="sr-only u-list" role="list" aria-label={level === 0 ? t('u.listOffices') : t('u.listAgents', { office: officeName })} onKeyDown={onListKey}>
        {items.map((it) => (
          <li key={it.key}>
            <button type="button" onFocus={() => setKbd(it.key)} onBlur={() => setKbd((k) => (k === it.key ? null : k))} onClick={it.open}>
              {it.label}
            </button>
          </li>
        ))}
        {/* brief-31 §3-7: the connections in words ("checkout-api가 test-runner에게 작업을 넘기는 중") */}
        {level === 1 && sys?.links.map((l) => <li key={`l:${l.id}`}>{l.label}</li>)}
      </ul>
      <p className="sr-only" aria-live="polite">
        {level === 1 ? arrived : ''}
      </p>
      {level === 0 && active && !empty && <p className="u-hint muted">{t('u.hint')}</p>}
      {active && !empty && <GettingStarted />}
      {/* qa-27 U4: another SaturnLoft runs this project — say so here, not only on Tasks */}
      {active && !empty && !REMOTE && level > 0 && officeId && <ProjectHeldBanner officeId={officeId} className="u-held" />}
      {active && empty && !REMOTE && <UniverseEmpty />}
      {question && anchor && (
        <div className="u-bubble" style={bubbleAt(anchor, narrow ? 0 : panelInset)} role="status">
          <span className="u-bubble-h">
            <StatusTile tone="wait" className="" />
            {t('u.asking')}
          </span>
          <span className="mono u-bubble-q breakable">{breakable(question.text)}</span>
          {question.cmd && !REMOTE && <CopyButton text={question.cmd} className="btn sm primary" label={t('ez.answerCopy')} />}
        </div>
      )}
      {narrow && active && level < 2 && <NeedsSheet officeId={level === 1 ? officeId : null} />}
      {active && <Dial level={level} canIn={level > 0 ? firstPlanet !== undefined : !!officeId} vertical={false} onLevel={goLevel} />}
      {active && level === 1 && harness && !REMOTE && officeId && (
        <button type="button" className="btn add-agent glass-rim u-add" onClick={() => useStore.getState().openTask(officeId, undefined, 'roles')}>
          <Icon name="plus" size={15} />
          {t('blk.addAgent')}
        </button>
      )}
    </div>
  );
}

const BUBBLE_W = 300;
/** right of the planet; left of it when the side panel (overlay) would cover it */
function bubbleAt(a: { x: number; y: number; r: number }, panel: number): { left: number; top: number } {
  const right = a.x + a.r + 14;
  const limit = window.innerWidth - panel - 24;
  return { left: right + BUBBLE_W <= limit ? right : Math.max(8, a.x - a.r - 14 - BUBBLE_W), top: a.y - a.r * 0.6 };
}

type SheetH = 'min' | 'half' | 'full';

/** Phone (≤599): "Needs you" sheet at the bottom — folded / half / full (brief-25 §3-6 + addendum) */
function NeedsSheet({ officeId }: { officeId: string | null }) {
  const agents = useStore((s) => s.agents);
  const runtimes = useStore((s) => s.runtimes);
  const [h, setH] = useState<SheetH>('min');
  // qa-24 N5: the same "waiting" as the rail count — questions + merge approvals; failing agents are not waiting
  const tasksAll = useStore((s) => s.tasks);
  const inbox = useStore((s) => s.inbox);
  const inboxItems = useInboxItems();
  // qa-28 M2: + each project's server inbox (failed work, escalated goals…); its permission questions aren't counted twice
  const { approvals, humans, n, questions, inbox: inboxN } = useMemo(() => waitingFor(agents, runtimes, officeId, tasksAll, inbox), [agents, runtimes, officeId, tasksAll, inbox]);
  const list = useMemo(() => {
    const asked = new Set(questions.map((a) => a.id));
    return attentionItems(Object.values(agents)).filter((i) => i.kind === 'waiting' && asked.has(i.agent.id));
  }, [agents, questions]);
  const entries = inboxEntries(inboxN, inboxItems);
  const projectName = (id: string) => Object.values(agents).find((a) => a.office?.id === id)?.office?.name ?? id;
  const openEntry = (officeId: string, item?: InboxItem) => {
    if (REMOTE || !item) useStore.getState().enterOffice(officeId);
    else openInboxItem(officeId, item);
    setH('min');
  };
  const now = useNow(15_000);
  const next: Record<SheetH, SheetH> = { min: 'half', half: 'full', full: 'min' };
  return (
    <section className={`u-sheet h-${h}`} aria-label={t('u.needsYou', { n })}>
      <button type="button" className="u-sheet-head" aria-expanded={h !== 'min'} onClick={() => setH(next[h])} data-tour="waiting">
        <span className="u-sheet-grip" aria-hidden />
        <StatusTile tone="wait" className="" />
        <b>{t('u.needsYou', { n })}</b>
      </button>
      {h !== 'min' && (
        <div className="u-sheet-body">
          {n === 0 && <p className="muted">{t('u.nothing')}</p>}
          {list.map((it) => {
            const tone = toneOf(it.agent.status);
            return (
              <button
                key={it.agent.id}
                type="button"
                className={`u-card ${tone}`}
                onClick={() => {
                  const s = useStore.getState();
                  if (it.agent.office) s.enterOffice(it.agent.office.id);
                  s.select(it.agent.id);
                  setH('min');
                }}
              >
                <span className="u-card-h">
                  <StatusTile tone={tone} className="" />
                  <b>{it.agent.name}</b>
                  <span className="muted">{it.since !== undefined ? relTime(it.since, now) : ''}</span>
                </span>
                <span className="mono u-card-q breakable">{breakable(it.text)}</span>
              </button>
            );
          })}
          {approvals.map((r) => (
            <button
              key={`gate-${r.officeId}`}
              type="button"
              className="u-card wait"
              disabled={REMOTE}
              onClick={() => {
                openMerge(r.officeId);
                setH('min');
              }}
            >
              <span className="u-card-h">
                <StatusTile tone="wait" className="" />
                <b className="ez-ell">{t('dh.mergeAsk')}</b>
                <span className="muted">{r.n > 1 ? t('dh.approvalN', { n: r.n }) : ''}</span>
              </span>
              <span className="u-card-q">{t('dh.kMerge')}</span>
            </button>
          ))}
          {humans.map((x) => (
            <button key={`human-${x.office}:${x.id}`} type="button" className="u-card err" onClick={() => x.office && openEntry(x.office)}>
              <span className="u-card-h">
                <StatusTile tone="err" className="" />
                <b className="ez-ell">{x.title}</b>
              </span>
              <span className="u-card-q">{t('ta.needsHuman')}</span>
            </button>
          ))}
          {entries.map((e) => (
            <button key={e.key} type="button" className={`u-card ${'item' in e && (e.item.kind === 'task-failed' || e.item.kind === 'goal-escalated') ? 'err' : 'wait'}`} onClick={() => openEntry(e.officeId, 'item' in e ? e.item : undefined)}>
              <span className="u-card-h">
                <StatusTile tone={'item' in e && (e.item.kind === 'task-failed' || e.item.kind === 'goal-escalated') ? 'err' : 'wait'} className="" />
                <b className="ez-ell">{'item' in e ? msgText(e.item.what) : t('rm.inboxName', { n: e.n })}</b>
                {'item' in e && <span className="muted">{relTime(e.item.since, now)}</span>}
              </span>
              <span className="u-card-q">{projectName(e.officeId)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
