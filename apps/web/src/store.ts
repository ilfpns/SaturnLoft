import { create } from 'zustand';
import type { AgentEvent, AgentState, ServerMessage, Task } from '@oma/shared';

export type View = 'office' | 'dashboard' | 'graph' | 'connections';

export const EVENT_LIMIT = 200;
export const MAIN_STORAGE_KEY = 'oma.mainAgent';

function readPinned(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(MAIN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export interface Data {
  agents: Record<string, AgentState>;
  tasks: Task[];
  /** 최근 이벤트 (오래된 것 → 최신) */
  events: AgentEvent[];
  /** 에이전트를 처음 본 순서 (오피스 자리 배치용) */
  firstSeen: string[];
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
      return { agents, tasks: msg.tasks, firstSeen: [...kept, ...fresh] };
    }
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
      return { tasks: msg.tasks };
    case 'agent-removed': {
      if (!(msg.id in d.agents)) return {};
      const { [msg.id]: _gone, ...agents } = d.agents;
      return { agents, firstSeen: d.firstSeen.filter((id) => id !== msg.id) };
    }
  }
}

export interface Store extends Data {
  connected: boolean;
  view: View;
  selectedAgentId: string | null;
  /** 사용자가 "메인으로 지정"한 에이전트 (localStorage에 보관) */
  mainPinned: string | null;
  setMainPinned: (id: string | null) => void;
  apply: (msg: ServerMessage) => void;
  setConnected: (on: boolean) => void;
  setView: (view: View) => void;
  select: (id: string | null) => void;
}

export const useStore = create<Store>((set) => ({
  agents: {},
  tasks: [],
  events: [],
  firstSeen: [],
  connected: false,
  view: 'office',
  selectedAgentId: null,
  mainPinned: readPinned(),
  setMainPinned: (id) => {
    try {
      if (id) localStorage.setItem(MAIN_STORAGE_KEY, id);
      else localStorage.removeItem(MAIN_STORAGE_KEY);
    } catch {
      // 저장소를 못 쓰면 이번 세션에서만
    }
    set({ mainPinned: id });
  },
  apply: (msg) =>
    set((s) => {
      const next: Partial<Store> = reduceMessage(s, msg);
      // 열어 둔 에이전트가 지워지면 패널도 닫는다
      if (msg.type === 'agent-removed' && s.selectedAgentId === msg.id) next.selectedAgentId = null;
      return next;
    }),
  setConnected: (connected) => set({ connected }),
  setView: (view) => set({ view }),
  select: (selectedAgentId) => set({ selectedAgentId }),
}));
