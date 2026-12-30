import type { FastifyInstance } from 'fastify';
import type { HarnessOrchestration, HarnessUserSettings, TeamChange } from '@oma/shared';
import { orchestrationError } from '@oma/harness-core';
import type { ConnectionStore } from '../connections.ts';
import { isOmaError, type OmaError } from '../harness/oma/service.ts';
import type { RoleChange, RoleTrust } from '../harness/oma/roleTrust.ts';
import type { CsrfGuard } from './actions.ts';

/** 오피스 → 저장소 최상위·`.oma/config.json`의 orchestration·지금 대기 중인 차이 */
export interface SecuritySource {
  office(officeId: string): Promise<{ root: string; localOrchestration?: Partial<HarnessOrchestration> | undefined } | OmaError>;
  /** 이 서버가 role-guard 훅을 붙여 띄운 담당 (그 밖의 pane = 권한 강제 안 됨) */
  guardedAgents?(root: string): string[];
  /** 설정이 바뀌면 런타임 tick */
  changed?(officeId: string): void;
  /** a role-file change was accepted on its card — dev3-55: that role's team change (D78) is approved with it, nothing else */
  roleAccepted?(officeId: string, role: string): Promise<void>;
  /** dev3-55: the pending team change (D78), so each role-trust card lists its own part of it */
  teamChanges?(officeId: string): Promise<TeamChange[]>;
}

/**
 * sec-25 S25-2/S25-4 — 사용자만 바꾸는 하네스 설정 (로컬 화면, CSRF):
 * GET  /api/offices/:id/harness/settings                → { settings, local, guardedAgents } (local = `.oma/config.json`의 orchestration, 승인 전에는 쓰지 않음;
 *                                                          guardedAgents = 권한이 강제되는 담당 — 목록에 없는 pane은 "권한 강제 안 됨")
 * PUT  /api/offices/:id/harness/settings { orchestration?, dailyCaps?, consent? } → 저장 (`~/.oh-my-agents/config.json`)
 * POST /api/offices/:id/harness/settings/accept-local    → `.oma/config.json`의 orchestration을 승인 (홈으로 복사)
 * POST /api/offices/:id/harness/settings/keep-local      → [이전 설정 유지]: 그 변경을 쓰지 않고 다시 묻지 않는다 (파일이 또 바뀌면 다시, qa-26 M2)
 * GET  /api/offices/:id/role-changes                     → 앱 밖에서 바뀐 역할 파일 [{ role, file, approved?, current? }]
 * POST /api/offices/:id/role-changes/:role/accept|restore → 지금 내용을 받아들이기 / 승인한 내용으로 되돌리기
 */
export function registerHarnessSecurityRoutes(app: FastifyInstance, src: SecuritySource, store: ConnectionStore, trust: RoleTrust | undefined, guard: CsrfGuard): void {
  type P = { Params: { id: string } };
  type PR = { Params: { id: string; role: string } };
  const office = async (id: string) => {
    const o = await src.office(id);
    return o;
  };

  app.get<P>('/api/offices/:id/harness/settings', async (req, reply) => {
    const o = await office(req.params.id);
    if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
    return { settings: await store.harnessSettings(o.root), local: o.localOrchestration ?? null, guardedAgents: src.guardedAgents?.(o.root) ?? [] };
  });

  app.put<P>('/api/offices/:id/harness/settings', { preHandler: guard }, async (req, reply) => {
    const o = await office(req.params.id);
    if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Partial<HarnessUserSettings>;
    if (b.orchestration !== undefined && orchestrationError(b.orchestration)) return reply.code(400).send({ error: 'bad orchestration' });
    const prev = await store.harnessSettings(o.root);
    const next: HarnessUserSettings = {
      orchestration: b.orchestration !== undefined ? { ...b.orchestration } : prev.orchestration,
      dailyCaps: b.dailyCaps !== undefined && typeof b.dailyCaps === 'object' && b.dailyCaps !== null ? { ...prev.dailyCaps, ...b.dailyCaps } : prev.dailyCaps,
      consent: b.consent !== undefined && typeof b.consent === 'object' && b.consent !== null ? { ...prev.consent, ...b.consent } : prev.consent,
    };
    const saved = await store.setHarnessSettings(o.root, next);
    src.changed?.(req.params.id);
    return { settings: saved };
  });

  app.post<P>('/api/offices/:id/harness/settings/accept-local', { preHandler: guard }, async (req, reply) => {
    const o = await office(req.params.id);
    if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
    const prev = await store.harnessSettings(o.root);
    const saved = await store.setHarnessSettings(o.root, { ...prev, orchestration: { ...prev.orchestration, ...(o.localOrchestration ?? {}) } });
    src.changed?.(req.params.id);
    return { settings: saved };
  });

  app.post<P>('/api/offices/:id/harness/settings/keep-local', { preHandler: guard }, async (req, reply) => {
    const o = await office(req.params.id);
    if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
    const prev = await store.harnessSettings(o.root);
    const saved = await store.setHarnessSettings(o.root, { ...prev, declinedLocal: { ...(o.localOrchestration ?? {}) } });
    src.changed?.(req.params.id);
    return { settings: saved };
  });

  app.get<P>('/api/offices/:id/role-changes', async (req, reply): Promise<RoleChange[] | undefined> => {
    const o = await office(req.params.id);
    if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
    if (!trust) return [];
    const list = await trust.changes(o.root);
    // dev3-55: one card per change — each role-trust card also carries that role's team change (new role / newly allowed)
    const team = list.length ? await src.teamChanges?.(req.params.id).catch(() => []) : [];
    return list.map((c) => {
      const mine = (team ?? []).filter((x) => x.role === c.role);
      return mine.length ? { ...c, team: mine } : c;
    });
  });

  for (const action of ['accept', 'restore'] as const)
    app.post<PR>(`/api/offices/:id/role-changes/:role/${action}`, { preHandler: guard }, async (req, reply) => {
      if (!trust) return reply.code(404).send({ error: 'role trust is off' });
      const o = await office(req.params.id);
      if (isOmaError(o)) return reply.code(o.status).send({ error: o.error });
      const ok = action === 'accept' ? await trust.accept(o.root, req.params.role) : await trust.restore(o.root, req.params.role);
      if (!ok) return reply.code(404).send({ error: 'unknown role' });
      if (action === 'accept') await src.roleAccepted?.(req.params.id, req.params.role).catch(() => undefined);
      src.changed?.(req.params.id);
      return { role: req.params.role, action };
    });
}
