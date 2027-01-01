import { create } from 'zustand';
import { allowedView, REMOTE } from './remote/mode.ts';
import { agentsInOffice, masterSelection } from './offices.ts';
import { pickMainAgent } from './control.ts';
import { byOrder, isProgressMessage, upsertEvent, type ProgressEvent } from './universe/masterFlow.ts';
import { localizeTask } from './views/taskTitle.ts';
import { subscribeLang } from './i18n/index.ts';
import type { AgentEvent, AgentOffice, AgentState, Conflict, Gate, HarnessRuntimeState, RepoState, ServerMessage, Task } from '@oma/shared';

/** home = phone home (remote mode only, "needs you" first) · phone = Settings > Phone access (laptop only) */
export type View = 'lobby' | 'office' | 'dashboard' | 'graph' | 'connections' | 'home' | 'phone' | 'help';
/**
 * 오피스 화면 안의 보기 (머리 줄 탭): 우주 · 기록 (brief-25). 예전 보기를 켜면 정거장 · 블록 · 기록 (brief-13 §3-1)
 */
export type OfficeMode = 'universe' | 'office' | 'block' | 'log';
export const OFFICE_VIEW_KEY = 'oma.officeView';
const OFFICE_MODES: readonly OfficeMode[] = ['universe', 'office', 'block', 'log'];
/** Settings › Display › Classic view (brief-25 §3-7, kept for one release) */
export const CLASSIC_VIEW_KEY = 'oma.classicView';
/** "···" menu › Dense mode (forced; otherwise automatic above 30 agents) */
export const DENSE_VIEW_KEY = 'oma.denseView';
/** universe "Getting started" card closed (brief-27 §3-3), reopen from "···" › Getting started */
export const GETTING_STARTED_KEY = 'oma.gettingStartedHidden';
/** universe status chip groups: working (working + thinking) · waiting · stuck · resting (resting + done) */
export type StatusGroup = 'work' | 'wait' | 'err' | 'rest';

/**
 * The mode actually shown: without the classic view, the station / block modes become the universe;
 * with it, the universe falls back to the station office
 */
export function shownMode(mode: OfficeMode, classic: boolean): OfficeMode {
  if (mode === 'log') return 'log';
  if (classic) return mode === 'universe' ? 'office' : mode;
  return 'universe';
}

export const EVENT_LIMIT = 200;
export const MAIN_STORAGE_KEY = 'oma.mainAgent';
export const LAST_OFFICE_KEY = 'oma.lastOffice';
export const FIRST_RUN_KEY = 'oma.firstRunHidden';

function storageGet(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 저장소를 못 쓰면 이번 세션에서만
  }
}

function readPinned(): string | null {
  return storageGet(MAIN_STORAGE_KEY);
}

/** 마지막 오피스 보기 (JSON 문자열, prefs.ts와 같은 형식). 틀리면 정거장 */
function readOfficeMode(): OfficeMode {
  try {
    const v: unknown = JSON.parse(storageGet(OFFICE_VIEW_KEY) ?? 'null');
    return OFFICE_MODES.includes(v as OfficeMode) ? (v as OfficeMode) : 'universe';
  } catch {
    return 'universe';
  }
}

function readFlag(key: string): boolean {
  return storageGet(key) === '1';
}

export type RepoTab = 'overview' | 'changes' | 'commits' | 'branches' | 'github';

/** 저장소 패널을 열 때 바로 보여 줄 것 (다른 패널에서 파일·커밋을 눌렀을 때) */
export interface RepoFocus {
  tab: RepoTab;
  path?: string;
  sha?: string;
  /** open the harness setup dialog (Connections → herdr "Set up the harness →") */
  harness?: boolean;
}

export interface Data {
  agents: Record<string, AgentState>;
  tasks: Task[];
  /** 최근 이벤트 (오래된 것 → 최신) */
  events: AgentEvent[];
  /** 에이전트를 처음 본 순서 (오피스 자리 배치용) */
  firstSeen: string[];
  /** 오피스 id → 저장소 상태 (git 저장소인 오피스만) */
  repos: Record<string, RepoState>;
  /** 오피스 id → 하네스 런타임 상태 (`.oma/`가 있는 오피스만) */
  runtimes: Record<string, HarnessRuntimeState>;
  /** 오피스 id → 하네스 게이트 (게이트 화면을 열었거나 WS로 받은 것) */
  gates: Record<string, Gate[]>;
  /** 오피스 id → 충돌 목록 (해결 필요 + 자동 처리 기록, 검사할 때마다 WS로) */
  conflicts: Record<string, Conflict[]>;
  /** dev2-56 (qa-38 A1): projects the server keeps listed (team or goal history) even with no live agent */
  projects: AgentOffice[];
  /**
   * office id → the server inbox ("waiting for you", plan-16 S2): its count and the herdr agents whose permission question is
   * one of its items. The one source for every waiting count (qa-28 M2) — `/api/inbox/count` on connect, then ws `inbox`
   */
  inbox: Record<string, InboxCount>;
}

export interface InboxCount {
  n: number;
  asking?: string[];
}

/**
 * 오피스 하네스 Task 하나 반영 (같은 오피스·id면 교체).
 * 이미 가진 것보다 판 번호(rev)가 낮으면 버린다 — PATCH 응답이 그 뒤에 온 WS 갱신을 덮지 않게
 */
export function upsertTask(tasks: readonly Task[], officeId: string, task: Task): Task[] {
  const i = tasks.findIndex((t) => t.id === task.id && t.office === officeId);
  if (i < 0) return [...tasks, task];
  const have = tasks[i]!.rev;
  if (have !== undefined && task.rev !== undefined && task.rev < have) return tasks as Task[];
  const next = tasks.slice();
  next[i] = task;
  return next;
}

/** 서버 메시지를 데이터에 반영한다 (순수 함수). */
export function reduceMessage(d: Data, msg: ServerMessage): Partial<Data> {
  switch (msg.type) {
    case 'snapshot': {
      const agents = Object.fromEntries(msg.agents.map((a) => [a.id, a]));
      // 재연결 때도 이미 본 순서를 유지하고, 새로 온 것만 뒤에 붙인다.
      const kept = d.firstSeen.filter((id) => id in agents);
      const known = new Set(kept);
      const fresh = msg.agents.map((a) => a.id).filter((id) => !known.has(id));
      const next: Partial<Data> = { agents, tasks: msg.tasks.map(localizeTask), firstSeen: [...kept, ...fresh] };
      if (msg.repos) next.repos = Object.fromEntries(msg.repos.map((r) => [r.officeId, r]));
      next.runtimes = Object.fromEntries((msg.runtimes ?? []).map((r) => [r.officeId, r]));
      if (msg.conflicts) next.conflicts = msg.conflicts;
      next.projects = msg.projects ?? [];
      return next;
    }
    case 'projects':
      return { projects: msg.projects };
    case 'agent': {
      const a = msg.agent;
      const firstSeen = a.id in d.agents || d.firstSeen.includes(a.id) ? d.firstSeen : [...d.firstSeen, a.id];
      return { agents: { ...d.agents, [a.id]: a }, firstSeen };
    }
    case 'event': {
      const events = d.events.length >= EVENT_LIMIT ? d.events.slice(d.events.length - EVENT_LIMIT + 1) : d.events.slice();
      events.push(msg.event);
      return { events };
    }
    case 'tasks':
      // 외부 하네스 목록만 바뀐다 (오피스 하네스 Task는 'task'로 따로 온다)
      return { tasks: [...msg.tasks, ...d.tasks.filter((t) => t.office)] };
    case 'task':
      return { tasks: upsertTask(d.tasks, msg.officeId, localizeTask(msg.task)) };
    case 'harness-runtime': {
      // the server stopped this office's runtime (e.g. `.oma/` got committed, qa-23 M8): forget it
      if (msg.runtime.state === 'stopped') {
        const { [msg.officeId]: _gone, ...rest } = d.runtimes;
        const { [msg.officeId]: _none, ...inbox } = d.inbox ?? {};
        return { runtimes: rest, inbox };
      }
      return { runtimes: { ...d.runtimes, [msg.officeId]: msg.runtime } };
    }
    case 'gates':
      return { gates: { ...d.gates, [msg.officeId]: msg.gates } };
    case 'conflicts':
      return { conflicts: { ...d.conflicts, [msg.officeId]: msg.conflicts } };
    case 'inbox':
      return { inbox: { ...d.inbox, [msg.officeId]: { n: msg.count, ...(msg.asking?.length ? { asking: msg.asking } : {}) } } };
    case 'remote':
      // phone access status (local /ws only) lives in remote/status.ts — ws.ts hands it over
      return {};
    case 'repo':
      return { repos: { ...d.repos, [msg.officeId]: msg.repo } };
    case 'agent-removed': {
      if (!(msg.id in d.agents)) return {};
      const { [msg.id]: _gone, ...agents } = d.agents;
      return { agents, firstSeen: d.firstSeen.filter((id) => id !== msg.id) };
    }
    default:
      // 이 페이지보다 새 서버가 보낸 모르는 메시지 → 무시 (스토어를 지우지 않게)
      logUnknown((msg as { type?: unknown }).type);
      return {};
  }
}

const unknownSeen = new Set<string>();
/** 모르는 메시지 타입은 타입마다 한 번만 남긴다 */
function logUnknown(type: unknown): void {
  const key = String(type);
  if (unknownSeen.has(key)) return;
  unknownSeen.add(key);
  console.debug(`[oma] ignoring unknown server message: ${key}`);
}

export interface Store extends Data {
  connected: boolean;
  /** 이 페이지가 처음 받은 서버 빌드 버전 (snapshot.version) */
  serverVersion: string | null;
  /** 재연결한 서버 버전이 serverVersion과 다르다 → "새 버전이 있습니다" 배너 */
  newVersion: boolean;
  /** 서버에서 첫 스냅샷을 받았는지 (로딩 상태 구분) */
  loaded: boolean;
  /** 받은 스냅샷 수 (WS에 다시 붙을 때마다 +1 — 화면이 재연결 뒤 한 번 다시 받는 신호) */
  snapshotSeq: number;
  /** 연결돼 있고 이번 연결의 스냅샷까지 받았다 (끊기면 false) — REST로 다시 받아도 되는 때 */
  synced: boolean;
  /** 화면 아래 짧은 알림 (몇 초 뒤 사라짐) */
  notice: string | null;
  notify: (text: string | null) => void;
  /** 단축키 도움말 */
  helpOpen: boolean;
  /** 일 맡기기 창 (brief-27 §3-1): 열려 있는 프로젝트 id, 닫힘 = null */
  assignFor: string | null;
  openAssign: (officeId: string) => void;
  closeAssign: () => void;
  /** 처음 쓸 때 "시작하기" 카드 (brief-27 §3-3): 닫으면 localStorage에 남고, 더보기 › 시작하기로 다시 연다 */
  firstRunHidden: boolean;
  setFirstRunHidden: (hidden: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  view: View;
  selectedAgentId: string | null;
  /** 사용자가 "메인으로 지정"한 에이전트 (localStorage에 보관) */
  mainPinned: string | null;
  setMainPinned: (id: string | null) => void;
  /** 지금 보고 있는 오피스 (null이면 아직 고르지 않음) */
  officeId: string | null;
  /** 마지막으로 본 오피스 (시작 오피스 고르기용) */
  lastOfficeId: string | null;
  /** 오피스로 들어간다 (view = office, 마지막 오피스로 기억) */
  enterOffice: (id: string) => void;
  /** 열려 있는 오른쪽 패널 폭 — 오피스 캔버스가 그만큼 비켜 선다 (0 = 닫힘) */
  panelInset: number;
  setPanelInset: (px: number) => void;
  apply: (msg: ServerMessage) => void;
  setConnected: (on: boolean) => void;
  setView: (view: View) => void;
  select: (id: string | null) => void;
  /** NS1a Master progress lines per office (feed + ws `progress`, same id = same line) */
  progress: Record<string, ProgressEvent[]>;
  setProgress: (officeId: string, events: ProgressEvent[]) => void;
  /** "Talk to Master" (dev3-46): bumps when the Master panel's chat input should take focus */
  chatFocus: number;
  /** select this project's Master (lead agent or the synthetic one) with the chat input focused */
  talkToMaster: (masterId: string) => void;
  /** 저장소 패널 (지금 오피스) — 에이전트 패널과 번갈아 연다 */
  repoOpen: boolean;
  repoFocus: RepoFocus | null;
  setRepoOpen: (open: boolean, focus?: RepoFocus) => void;
  /** 작업 그래프에서 열 Task (대시보드 "주의 필요" → 작업 그래프에서 보기). gates = 게이트 화면, conflicts = 충돌 화면을 연다 */
  taskFocus: { officeId: string; taskId?: string; gates?: boolean; conflicts?: boolean; roles?: boolean; goal?: boolean; mergeToast?: boolean } | null;
  /**
   * 오피스의 작업 화면으로 가서 (있으면) Task 또는 게이트·충돌·역할 화면을 연다.
   * goal = 목표 입력 칸에 포커스 (머리 줄 "일 맡기기"), roles = 역할 화면 (블록 보기 "+ 에이전트 추가")
   */
  openTask: (officeId: string, taskId?: string, panel?: boolean | 'gates' | 'conflicts' | 'roles' | 'goal' | 'merge') => void;
  clearTaskFocus: () => void;
  /** 대시보드 상태 필터 (brief-10 §3-5 Seg). 상단 바 "확인 필요" 알약이 'attention'으로 연다 */
  dashFilter: DashFilter;
  setDashFilter: (f: DashFilter) => void;
  /** 대시보드 "확인 필요" 필터로 간다 (상단 바 알약) */
  openAttention: () => void;
  /** brief-30 §32–33: the Waiting Agents popover (never at Space); `waitingAfterZoom` = open it once the zoom lands */
  waitingOpen: boolean;
  waitingAfterZoom: boolean;
  setWaitingOpen: (open: boolean, afterZoom?: boolean) => void;
  /** 오피스 화면의 보기 (정거장 · 블록 · 기록), localStorage `oma.officeView` */
  officeMode: OfficeMode;
  setOfficeMode: (m: OfficeMode) => void;
  /** Settings › Display › Classic view: station office + block view instead of the universe (localStorage) */
  classicView: boolean;
  setClassicView: (on: boolean) => void;
  /** universe dense mode forced on (localStorage). Off = automatic above 30 agents */
  denseView: boolean;
  setDenseView: (on: boolean) => void;
  /** universe status highlight (brief-27 §3-5 chips): only these planets stay bright. Cleared when the project changes */
  universeFilter: StatusGroup | null;
  setUniverseFilter: (f: StatusGroup | null) => void;
  /** Activity view starts on this filter once (dashboard "See all"), then it's cleared */
  logGroup: 'attention' | 'working' | 'resting' | 'done' | null;
  setLogGroup: (g: 'attention' | 'working' | 'resting' | 'done' | null) => void;
  /** universe "Getting started" card hidden (localStorage) */
  gettingStartedHidden: boolean;
  setGettingStartedHidden: (hidden: boolean) => void;
  /** 좁은 화면(≤700) 서랍 메뉴 */
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
}

/** 대시보드 상태 필터: 전체 / 확인 필요(대기·막힘) / 일하는 중 / 쉬는 중 */
/**
 * 지금 오피스에 하네스가 있나 (런타임 상태가 왔다). 머리 줄 "일 맡기기"와 블록 보기 하네스 그림이
 * 같은 기준을 쓴다 — 오피스 보기·블록 보기 어디서든 같이 보이고 숨는다 (brief-13 리뷰 P1-5)
 */
export const selectHasHarness = (s: Pick<Store, 'officeId' | 'runtimes'>): boolean => !!(s.officeId && s.runtimes[s.officeId]);

export type DashFilter = 'all' | 'attention' | 'working' | 'resting';

export const useStore = create<Store>((set) => ({
  agents: {},
  tasks: [],
  events: [],
  firstSeen: [],
  repos: {},
  runtimes: {},
  gates: {},
  conflicts: {},
  projects: [],
  inbox: {},
  connected: false,
  serverVersion: null,
  newVersion: false,
  loaded: false,
  snapshotSeq: 0,
  synced: false,
  notice: null,
  notify: (notice) => set({ notice }),
  helpOpen: false,
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  assignFor: null,
  // brief-34 §3-1: in the universe, "Hand off work" (head button, Getting started, Tasks) opens the Master panel's chat with
  // the input focused — one place to hand off work. Classic keeps the Assign dialog
  openAssign: (assignFor) =>
    set((s) => {
      if (s.classicView || REMOTE) return { assignFor };
      if (s.officeId !== assignFor) storageSet(LAST_OFFICE_KEY, assignFor);
      const master = masterSelection(pickMainAgent(agentsInOffice(s.agents, assignFor), s.mainPinned), assignFor);
      return { assignFor: null, view: 'office', officeId: assignFor, selectedAgentId: master, repoOpen: false, waitingOpen: false, chatFocus: Date.now() };
    }),
  closeAssign: () => set({ assignFor: null }),
  firstRunHidden: storageGet(FIRST_RUN_KEY) === '1',
  setFirstRunHidden: (hidden) => {
    storageSet(FIRST_RUN_KEY, hidden ? '1' : null);
    set({ firstRunHidden: hidden });
  },
  view: REMOTE ? 'home' : 'office',
  selectedAgentId: null,
  mainPinned: readPinned(),
  setMainPinned: (id) => {
    storageSet(MAIN_STORAGE_KEY, id);
    set({ mainPinned: id });
  },
  officeId: null,
  lastOfficeId: storageGet(LAST_OFFICE_KEY),
  enterOffice: (id) => {
    storageSet(LAST_OFFICE_KEY, id);
    // 다른 오피스로 가면 열려 있던 패널은 닫는다
    set((s) => ({
      officeId: id,
      lastOfficeId: id,
      view: 'office',
      selectedAgentId: s.officeId === id ? s.selectedAgentId : null,
      repoOpen: s.officeId === id ? s.repoOpen : false,
      universeFilter: s.officeId === id ? s.universeFilter : null,
      waitingOpen: false,
    }));
  },
  panelInset: 0,
  setPanelInset: (panelInset) => set({ panelInset }),
  apply: (msg) =>
    set((s) => {
      if (!msg || typeof msg !== 'object') return {};
      const r: unknown = reduceMessage(s, msg);
      // zustand는 객체가 아닌 결과로 상태를 통째로 바꾼다 → 절대 넘기지 않는다
      const next: Partial<Store> = r && typeof r === 'object' ? { ...(r as Partial<Store>) } : {};
      if (msg.type === 'snapshot' && msg.version) {
        // 이 페이지가 처음 붙은 서버 버전이 기준 — 재연결한 서버가 다르면 새로고침 안내
        if (!s.serverVersion) next.serverVersion = msg.version;
        else if (s.serverVersion !== msg.version) next.newVersion = true;
      }
      if (msg.type === 'snapshot') {
        next.loaded = true;
        next.snapshotSeq = s.snapshotSeq + 1;
        next.synced = s.connected;
      }
      // NS1a: a Master progress line (wt/ns1 server) — update that office's list in place
      const pm: unknown = msg;
      if (isProgressMessage(pm)) next.progress = { ...s.progress, [pm.officeId]: upsertEvent(s.progress[pm.officeId] ?? [], pm.event) };
      // 열어 둔 에이전트가 지워지면 패널도 닫는다
      if (msg.type === 'agent-removed' && s.selectedAgentId === msg.id) next.selectedAgentId = null;
      return next;
    }),
  setConnected: (connected) => set(connected ? { connected } : { connected, synced: false }),
  // brief-30 §28-1: the universe's level lives here — Space (lobby) never keeps a side panel, on every path that gets there
  // any level / page change closes the Waiting popover (§33); a pending "open after the zoom" survives the zoom itself
  setView: (view) =>
    set((s) => ({ view: allowedView(view, REMOTE), waitingOpen: false, ...(view === 'lobby' && !s.classicView ? { selectedAgentId: null, repoOpen: false, waitingAfterZoom: false } : {}) })),
  select: (selectedAgentId) =>
    set((s) => (selectedAgentId && s.view === 'lobby' && !s.classicView ? {} : { selectedAgentId, repoOpen: selectedAgentId ? false : s.repoOpen, ...(s.selectedAgentId !== selectedAgentId ? { waitingOpen: false } : {}) })),
  progress: {},
  setProgress: (officeId, events) => set((s) => ({ progress: { ...s.progress, [officeId]: [...events].sort(byOrder) } })),
  chatFocus: 0,
  talkToMaster: (masterId) => set({ selectedAgentId: masterId, repoOpen: false, waitingOpen: false, chatFocus: Date.now() }),
  repoOpen: false,
  repoFocus: null,
  setRepoOpen: (repoOpen, focus) => set((s) => ({ repoOpen, repoFocus: focus ?? null, selectedAgentId: repoOpen ? null : s.selectedAgentId })),
  taskFocus: null,
  openTask: (officeId, taskId, panel) => {
    storageSet(LAST_OFFICE_KEY, officeId);
    // phone (view only): no task graph — its goal box, gates and roles are controls. Open the office instead
    if (REMOTE) return set({ officeId, lastOfficeId: officeId, view: 'office' });
    const gates = panel === true || panel === 'gates' || panel === 'merge';
    set({
      officeId,
      lastOfficeId: officeId,
      view: 'graph',
      taskFocus: { officeId, ...(taskId ? { taskId } : {}), ...(gates ? { gates: true } : {}), ...(panel === 'conflicts' ? { conflicts: true } : {}), ...(panel === 'roles' ? { roles: true } : {}), ...(panel === 'goal' ? { goal: true } : {}), ...(panel === 'merge' ? { mergeToast: true } : {}) },
    });
  },
  clearTaskFocus: () => set({ taskFocus: null }),
  dashFilter: 'all',
  setDashFilter: (dashFilter) => set({ dashFilter }),
  waitingOpen: false,
  waitingAfterZoom: false,
  setWaitingOpen: (waitingOpen, afterZoom = false) => set({ waitingOpen, waitingAfterZoom: afterZoom }),
  openAttention: () => set(REMOTE ? { view: 'home' } : { dashFilter: 'attention', view: 'dashboard' }),
  officeMode: readOfficeMode(),
  setOfficeMode: (officeMode) => {
    storageSet(OFFICE_VIEW_KEY, JSON.stringify(officeMode));
    set({ officeMode });
  },
  classicView: readFlag(CLASSIC_VIEW_KEY),
  setClassicView: (classicView) => {
    storageSet(CLASSIC_VIEW_KEY, classicView ? '1' : null);
    set({ classicView });
  },
  denseView: readFlag(DENSE_VIEW_KEY),
  setDenseView: (denseView) => {
    storageSet(DENSE_VIEW_KEY, denseView ? '1' : null);
    set({ denseView });
  },
  logGroup: null,
  setLogGroup: (logGroup) => set({ logGroup }),
  universeFilter: null,
  setUniverseFilter: (universeFilter) => set({ universeFilter }),
  gettingStartedHidden: readFlag(GETTING_STARTED_KEY),
  setGettingStartedHidden: (gettingStartedHidden) => {
    storageSet(GETTING_STARTED_KEY, gettingStartedHidden ? '1' : null);
    set({ gettingStartedHidden });
  },
  drawerOpen: false,
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
}));

// qa-26 N4: system title prefixes (plan · replan · review) follow the app language — re-map the tasks we have when it changes
subscribeLang(() => {
  const { tasks } = useStore.getState();
  const next = tasks.map(localizeTask);
  if (next.some((x, i) => x !== tasks[i])) useStore.setState({ tasks: next });
});
