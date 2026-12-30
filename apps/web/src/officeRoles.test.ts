import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficeRoles } from '@oma/shared';

// qa-30 A4: no GET /roles for a folder without an agent team (plain folder / repository with no harness)
const fetchRoles = vi.fn<(id: string) => Promise<OfficeRoles>>();
vi.mock('./api.ts', async (orig) => ({ ...(await orig<typeof import('./api.ts')>()), fetchRoles: (id: string) => fetchRoles(id) }));

const { hasTeam, useOfficeRoles, loadRoles } = await import('./officeRoles.ts');

let seen: unknown = 'unset';
function Probe({ officeId }: { officeId: string | null }) {
  seen = useOfficeRoles(officeId);
  return null;
}

beforeEach(() => {
  fetchRoles.mockReset();
  fetchRoles.mockResolvedValue({ prefix: 'shop', roles: [] } as unknown as OfficeRoles);
  seen = 'unset';
});

describe('qa-30 A4: roles are asked for only when the project has an agent team', () => {
  it('hasTeam: a harness runtime (any state) for this office', () => {
    expect(hasTeam({}, 'o1')).toBe(false);
    expect(hasTeam({ o2: { state: 'running' } }, 'o1')).toBe(false);
    expect(hasTeam({ o1: { state: 'paused' } }, 'o1')).toBe(true);
    expect(hasTeam({ o1: { state: 'running' } }, null)).toBe(false);
  });
  it('no team → null, and the hook never calls GET /roles', () => {
    renderToStaticMarkup(createElement(Probe, { officeId: 'plain' }));
    expect(seen).toBeNull();
    expect(fetchRoles).not.toHaveBeenCalled();
  });
  it('a team → roles are loaded once per office (the hook passes the runtime check above, then calls this)', async () => {
    loadRoles('shop');
    loadRoles('shop'); // in flight → no second request
    await new Promise((r) => setTimeout(r, 0));
    loadRoles('shop'); // cached for 30 s
    expect(fetchRoles).toHaveBeenCalledTimes(1);
    expect(fetchRoles).toHaveBeenCalledWith('shop');
  });
});
