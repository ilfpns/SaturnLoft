import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeTypedCode, type RemoteInterface, type RemoteStatus, REMOTE_WS_PENDING, REMOTE_WS_REVOKED, REMOTE_WS_UNAUTHORIZED, type AgentState } from '@oma/shared';
import { byteCapacity, dataCapacity, encodeQr, qrArt, qrEcl, qrPath } from './qr.ts';
import { allowedView, cleanName, defaultPhoneName, isApiRequest, isPairPath, isRemoteHost, isTailscaleIp, NAME_MAX, phaseForClose, REASON_KEYS, REMOTE_WS_OFF, useRemoteSession } from './mode.ts';
import { codeFromHash, sasDisplay, stateForError, typedDisplay } from './PairPage.tsx';
import { RemoteApiError } from './api.ts';
import { markPauseSeen, mmss, pauseEventKey, pauseNeedsHint, pauseSeen, phonePause } from './status.ts';
import { homeModel } from './RemoteHome.tsx';
import { ko } from '../i18n/ko.ts';
import { en } from '../i18n/en.ts';
import { t } from '../i18n/index.ts';
import { defaultPick, optionTitle } from './PhoneAccess.tsx';

const fingerprint = (m: boolean[][]) =>
  createHash('sha256')
    .update(m.map((r) => r.map((c) => (c ? '1' : '0')).join('')).join('\n'))
    .digest('hex');

describe('QR encoder (level M, byte mode)', () => {
  // reference matrices from an independent encoder (python-qrcode 8.3, ERROR_CORRECT_M, fixed mask), compared bit for bit
  it('matches reference matrices', () => {
    const url = encodeQr('http://192.168.0.12:4318/pair#c=AbCdEfGhIjKlMnOpQrStUv', 'M', 2);
    expect(url.length).toBe(33);
    expect(fingerprint(url)).toBe('f884e43e2e9d5b80089b0fe3f750e91c4a2def898df7c8be9a85402132a2bca4');
    const v10 = encodeQr('z'.repeat(200), 'M', 5);
    expect(v10.length).toBe(57);
    expect(fingerprint(v10)).toBe('0ed821ba2a62f3bdfc80aa02b10f52eefde6a4cfe50f71ec4999aeaef4a9edd3');
    expect(fingerprint(encodeQr('hi', 'M', 0))).toBe('043e4c6b95be73010f0355a174ee67fb19b6c12b3996de0af1b42a405b437733');
  });

  it('picks the smallest version and refuses too-long text', () => {
    expect(dataCapacity(1)).toBe(16);
    expect(byteCapacity(1)).toBe(14);
    expect(encodeQr('x'.repeat(14)).length).toBe(21);
    expect(encodeQr('x'.repeat(15)).length).toBe(25);
    // a Tailscale pairing URL (22-char code) fits version 4
    expect(encodeQr(`http://100.101.102.103:4318/pair#c=${'A'.repeat(22)}`).length).toBe(33);
    expect(() => encodeQr('x'.repeat(214))).toThrow();
  });

  it('draws finder patterns and a quiet zone in the path', () => {
    const m = encodeQr('hi');
    expect(m[0]!.slice(0, 7).every(Boolean)).toBe(true);
    expect(m[1]![1]).toBe(false);
    expect(m[8]![m.length - 8 - 0]).toBeDefined();
    const { size, path } = qrPath(m);
    expect(size).toBe(21 + 8);
    expect(path.startsWith('M4 4h7v1h-7z')).toBe(true);
    expect(qrPath(m, 0).size).toBe(21);
  });
});

describe('QR encoder level H + option C art (brief-23)', () => {
  // worst-case pairing URL: longest IPv4 + 5-digit port + 22-char code = 58 bytes
  const LONGEST = 'http://100.101.102.103:65535/pair#c=AbCdEfGhIjKlMnOpQrStUv';

  // reference matrices from python-qrcode 8.3 (ERROR_CORRECT_H, fixed mask), compared bit for bit
  it('matches reference matrices', () => {
    const url = encodeQr(LONGEST, 'H', 3);
    expect(url.length).toBe(41);
    expect(fingerprint(url)).toBe('d102ce610b513d156857f580ef279229cc6bd241e441d6c719a7bfc5d9463d35');
    const v10 = encodeQr('z'.repeat(119), 'H', 6);
    expect(v10.length).toBe(57);
    expect(fingerprint(v10)).toBe('b21532187fbb9f5110301d332094e0d7c10343fbd072eb86df7ace744ad492fb');
    expect(fingerprint(encodeQr('hi', 'H', 1))).toBe('f4ed55d9f82244739c0e5ca6969463924bc1e1ebd8adcbd804828324bf5405e6');
  });

  it('H capacities (ISO table) and the pairing URL always lands on version 6', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => byteCapacity(v, 'H'))).toEqual([7, 14, 24, 34, 44, 58, 64, 84, 98, 119]);
    expect(LONGEST.length).toBe(58);
    expect(encodeQr(LONGEST, 'H').length).toBe(41);
    expect(encodeQr(`http://10.0.0.2:4318/pair#c=${'A'.repeat(22)}`, 'H').length).toBe(41);
    expect(() => encodeQr('x'.repeat(120), 'H')).toThrow();
  });

  it('reads the level back from the format bits', () => {
    expect(qrEcl(encodeQr(LONGEST, 'H'))).toBe('H');
    expect(qrEcl(encodeQr(LONGEST))).toBe('M');
  });

  it('centre logo: 9×9 at version 6 (4.8 %), clear of every function pattern, only at level H', () => {
    const m = encodeQr(LONGEST, 'H');
    const art = qrArt(m, { logo: true });
    expect(art.logo).toEqual({ x: 16, y: 16, side: 9 });
    expect((9 * 9) / (41 * 41)).toBeLessThan(0.07);
    // no dot is drawn inside the pad; finders are drawn as rings + cores only
    const centres = [...art.dots.matchAll(/M([\d.]+) ([\d.]+)a/g)].map((x) => [Number(x[1]) + 0.46 - 0.5, Number(x[2]) - 0.5]);
    expect(centres.length).toBeGreaterThan(0);
    for (const [x, y] of centres) expect(x! >= 16 && x! < 25 && y! >= 16 && y! < 25).toBe(false);
    expect(art.finderRings.match(/h7v7h-7z/g)).toHaveLength(3);
    expect(qrArt(encodeQr(LONGEST), { logo: true }).logo).toBeNull();
    // version 7+ has an alignment pattern in the middle: no room, no logo
    expect(qrArt(encodeQr('x'.repeat(60), 'H'), { logo: true }).logo).toBeNull();
  });
});

describe('remote mode detection', () => {
  it('loopback = laptop, anything else = phone', () => {
    for (const h of ['127.0.0.1', 'localhost', 'LOCALHOST', '::1', '[::1]', '']) expect(isRemoteHost(h)).toBe(false);
    for (const h of ['192.168.1.30', '100.101.102.103', 'phone.test']) expect(isRemoteHost(h)).toBe(true);
  });

  it('100.64.0.0/10 only', () => {
    expect(isTailscaleIp('100.64.0.1')).toBe(true);
    expect(isTailscaleIp('100.127.255.254')).toBe(true);
    expect(isTailscaleIp('100.63.0.1')).toBe(false);
    expect(isTailscaleIp('100.128.0.1')).toBe(false);
    expect(isTailscaleIp('192.168.0.2')).toBe(false);
  });

  it('pair path', () => {
    expect(isPairPath('/pair')).toBe(true);
    expect(isPairPath('/pair/')).toBe(true);
    expect(isPairPath('/')).toBe(false);
    expect(isPairPath('/pairing')).toBe(false);
  });

  it('only same-origin /api requests get the bearer token', () => {
    const o = 'http://192.168.1.30:4318';
    expect(isApiRequest('/api/agents', o)).toBe(true);
    expect(isApiRequest(`${o}/api/info`, o)).toBe(true);
    expect(isApiRequest('/assets/app.js', o)).toBe(false);
    expect(isApiRequest('https://evil.example/api/agents', o)).toBe(false);
    expect(isApiRequest('http://192.168.1.30:9999/api/agents', o)).toBe(false);
  });

  it('WS close codes: 4401/4410 wipe the token, 4403 waits, others retry', () => {
    expect(phaseForClose(REMOTE_WS_UNAUTHORIZED)).toBe('revoked');
    expect(phaseForClose(REMOTE_WS_REVOKED)).toBe('revoked');
    expect(phaseForClose(REMOTE_WS_PENDING)).toBe('pending');
    expect(phaseForClose(1006)).toBeUndefined();
    expect(phaseForClose(1000)).toBeUndefined();
  });

  it('4503 = phone access off on the laptop: keep the token, retry, say "off" until data arrives (sec-16 S16-4)', () => {
    expect(REMOTE_WS_OFF).toBe(4503);
    expect(phaseForClose(REMOTE_WS_OFF)).toBeUndefined();
    const s = useRemoteSession.getState();
    s.setOff(true);
    expect(useRemoteSession.getState().off).toBe(true);
    s.markSynced();
    expect(useRemoteSession.getState().off).toBe(false);
    expect(useRemoteSession.getState().syncedAt).not.toBeNull();
  });

  it('views: the phone never opens settings, connections or the task graph; the laptop has no phone home', () => {
    expect(allowedView('phone', true)).toBe('home');
    expect(allowedView('connections', true)).toBe('home');
    expect(allowedView('graph', true)).toBe('home');
    expect(allowedView('office', true)).toBe('office');
    expect(allowedView('dashboard', true)).toBe('dashboard');
    expect(allowedView('home', false)).toBe('office');
    expect(allowedView('phone', false)).toBe('phone');
  });
});

describe('pairing', () => {
  it('reads the code from the fragment only', () => {
    expect(codeFromHash('#c=AbC-_dEf123456')).toBe('AbC-_dEf123456');
    expect(codeFromHash('#x=1&c=AbCdEfGh12')).toBe('AbCdEfGh12');
    expect(codeFromHash('#c=short')).toBeNull();
    expect(codeFromHash('#c=bad<script>')).toBeNull();
    expect(codeFromHash('')).toBeNull();
  });

  it('server errors → page states (a presented code is always burned)', () => {
    expect(stateForError(new RemoteApiError(400, 'bad-code'))).toBe('expired');
    expect(stateForError(new RemoteApiError(410, 'code-used'))).toBe('expired');
    expect(stateForError(new RemoteApiError(429, 'rate-limited'))).toBe('rate');
    expect(stateForError(new RemoteApiError(400, 'bad-name'))).toBe('badname');
    expect(stateForError(new RemoteApiError(500))).toBe('failed');
    expect(stateForError(new TypeError('Failed to fetch'))).toBe('failed');
  });

  it('phone name: no control/bidi characters, ≤ 32', () => {
    expect(cleanName('  iPhone‮ 15\u0007 ')).toBe('iPhone 15');
    expect(cleanName('x'.repeat(50))).toHaveLength(NAME_MAX);
    expect(cleanName('\u0000‏')).toBe('');
    expect(defaultPhoneName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('iPhone');
    expect(defaultPhoneName('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile')).toBe('Android phone');
  });

  it('formats the check code and the countdown', () => {
    expect(sasDisplay('482915')).toBe('482 915');
    expect(sasDisplay('12')).toBe('12');
    // typed code: shown with a dash, typed back in any case / with the dash
    expect(typedDisplay('ABCD2345')).toBe('ABCD-2345');
    expect(normalizeTypedCode(typedDisplay('ABCD2345').toLowerCase())).toBe('ABCD2345');
    expect(normalizeTypedCode('ABCD-23')).toBeNull();
    expect(mmss(102_000)).toBe('1:42');
    expect(mmss(120_000)).toBe('2:00');
    expect(mmss(400)).toBe('0:01');
    expect(mmss(-5)).toBe('0:00');
  });

  it('every server reason has EN and KO words', () => {
    for (const key of Object.values(REASON_KEYS)) {
      expect(en[key as keyof typeof en]).toBeTruthy();
      expect(ko[key as keyof typeof ko]).toBeTruthy();
    }
  });
});

describe('phone home model', () => {
  const office = { id: 'o1', name: 'acme', path: 'acme' };
  const A = (id: string, extra: Partial<AgentState>): AgentState => ({ id, name: id, source: 'claude-code', status: 'idle', lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office, ...extra });

  it('needs you first: waiting, approvals, stuck; then working and cost', () => {
    const agents = {
      w: A('w', { status: 'waiting-user', detail: 'Bash: pnpm migrate', statusSince: 5 }),
      e: A('e', { status: 'error', detail: 'tests failed' }),
      b: A('b', { source: 'api', status: 'tool', usage: { costUsd: 1.5 } as AgentState['usage'] }),
      a: A('a', { source: 'api', status: 'thinking', usage: { costUsd: 0.25 } as AgentState['usage'] }),
      // subscription CLI: tokens, not dollars (qa-19 B8)
      s: A('s', { status: 'idle', usage: { costUsd: 9 } as AgentState['usage'] }),
      z: A('z', { status: 'idle' }),
    };
    const m = homeModel(agents, { o1: { gatesPending: 2, budget: { todayUsd: 4.2, limitUsd: 10, state: 'ok' } } });
    expect(m.waiting.map((i) => i.agent.id)).toEqual(['w']);
    expect(m.waiting[0]!.text).toBe('Bash: pnpm migrate');
    expect(m.errors.map((i) => i.agent.id)).toEqual(['e']);
    expect(m.approvals).toEqual([{ officeId: 'o1', name: 'acme', n: 2 }]);
    // title count = laptop count: 1 waiting + 2 approvals, the stuck agent is not "waiting" (qa-20 N2)
    expect(m.waitingN).toBe(3);
    expect(m.working.map((a) => a.id)).toEqual(['a', 'b']);
    expect(m.costUsd).toBeCloseTo(1.75);
    expect(m.budget).toEqual({ todayUsd: 4.2, limitUsd: 10 });
  });

  it('dollars and budget from API-key agents only — no API-key agent, no Cost card (dev3-39)', () => {
    const run = { o1: { gatesPending: 0, budget: { todayUsd: 4.2, limitUsd: 10, state: 'ok' as const } } };
    const cli = homeModel({ c: A('c', { status: 'tool', usage: { costUsd: 3 } as AgentState['usage'] }) }, run);
    expect(cli).toMatchObject({ api: false, costUsd: 0 });
    expect(cli.budget).toBeUndefined();
    expect(homeModel({ k: A('k', { source: 'api', status: 'tool' }) }, run)).toMatchObject({ api: true, budget: { todayUsd: 4.2, limitUsd: 10 } });
  });

  it('no budget set → no bar', () => {
    expect(homeModel({}, { o1: { budget: { todayUsd: 1, limitUsd: null, state: 'none' } } }).budget).toBeUndefined();
  });
});

describe('network picker (bridge100 bug)', () => {
  const bridge: RemoteInterface = { name: 'bridge100', address: '192.168.64.1', kind: 'lan', group: 'other' };
  const wifi: RemoteInterface = { name: 'en0', address: '192.168.1.79', kind: 'lan', group: 'primary' };
  const wired: RemoteInterface = { name: 'enp3s0', address: '10.0.1.7', kind: 'lan', group: 'primary' };
  const ts: RemoteInterface = { name: 'utun7', address: '100.90.1.1', kind: 'tailscale', group: 'primary' };

  it('defaults to Tailscale, else the first Wi-Fi/Ethernet — never a bridge, even if it was saved', () => {
    expect(defaultPick([bridge, wifi, ts], '')).toBe(ts.address);
    expect(defaultPick([bridge, wifi], '')).toBe(wifi.address);
    expect(defaultPick([bridge, wifi], bridge.address)).toBe(wifi.address);
    expect(defaultPick([bridge, wifi, ts], wifi.address)).toBe(wifi.address);
    expect(defaultPick([bridge], '')).toBe('');
  });

  it('names the options in plain words — no interface name or address up front (brief-22 §3-8)', () => {
    expect(optionTitle(wifi, true)).toBe(t('ph.thisWifi'));
    expect(optionTitle({ ...wifi, ssid: 'Home_5G' } as RemoteInterface, true)).toBe(`${t('ph.thisWifi')} · Home_5G`);
    expect(optionTitle(wifi, false)).toBe(t('ph.thisWifiPc'));
    expect(optionTitle(wired, true)).toBe(t('ph.thisWired'));
    expect(optionTitle(ts, true)).toBe(t('ph.tailscale'));
    // the two primary options never read the same
    expect(optionTitle(ts, true)).not.toBe(optionTitle(wifi, true));
    for (const i of [wifi, wired, ts]) expect(optionTitle(i, true)).not.toMatch(/en0|enp|utun|bridge|\d+\.\d+/);
    // "other" networks only show under the folded group, by name
    expect(optionTitle(bridge, true)).toBe('bridge100');
  });
});

describe('phone access paused (qa-16 N3)', () => {
  const st = (running: boolean, enabled: boolean, error?: RemoteStatus['error']): RemoteStatus => ({ settings: { enabled, bind: '100.100.7.7', port: 4318 }, running, ...(error ? { error } : {}) });
  it('only the server-side stops count, and only while not running', () => {
    expect(phonePause(null)).toBeNull();
    expect(phonePause(st(true, true))).toBeNull();
    expect(phonePause(st(false, false))).toBeNull();
    expect(phonePause(st(false, true, 'bad-bind'))).toBeNull();
    expect(phonePause(st(false, true, 'paused-after-restart'))).toBe('paused-after-restart');
    expect(phonePause(st(false, true, 'network-changed'))).toBe('network-changed');
    expect(phonePause(st(false, false, 'idle-off'))).toBe('idle-off');
  });
  it('header hint while still saved as on; idle-off is a toast only', () => {
    expect(pauseNeedsHint(st(false, true, 'paused-after-restart'))).toBe(true);
    expect(pauseNeedsHint(st(false, true, 'network-changed'))).toBe(true);
    expect(pauseNeedsHint(st(false, false, 'idle-off'))).toBe(false);
    expect(pauseNeedsHint(st(false, false, 'network-changed'))).toBe(false);
  });  describe('toast once per pause event (qa-17 B3)', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('keys on reason + pausedAt and remembers it across loads', () => {
      const mem = new Map<string, string>();
      vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
      const a = { ...st(false, true, 'paused-after-restart'), pausedAt: 100 };
      expect(pauseEventKey(st(true, true))).toBeNull();
      expect(pauseEventKey(a)).toBe('paused-after-restart@100');
      expect(pauseSeen('paused-after-restart@100')).toBe(false);
      markPauseSeen('paused-after-restart@100');
      expect(pauseSeen('paused-after-restart@100')).toBe(true);
      // a new restart (new time) or another reason shows again
      expect(pauseSeen('paused-after-restart@200')).toBe(false);
      expect(pauseSeen('network-changed@100')).toBe(false);
      // an older server without pausedAt: never persisted
      markPauseSeen(pauseEventKey(st(false, true, 'network-changed'))!);
      expect(mem.get('oma.phonePauseSeen')).toBe('paused-after-restart@100');
    });
    it('blocked storage never throws', () => {
      vi.stubGlobal('localStorage', {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('blocked');
        },
      });
      expect(pauseSeen('idle-off@1')).toBe(false);
      expect(() => markPauseSeen('idle-off@1')).not.toThrow();
    });
  });
});

describe('dialog pick never keeps a vanished address (qa-16 B6)', () => {
  it('falls back to Wi-Fi when the saved Tailscale address is gone', () => {
    const wifi: RemoteInterface = { name: 'en0', address: '192.168.77.7', kind: 'lan', group: 'primary' };
    expect(defaultPick([wifi], '100.100.7.7')).toBe('192.168.77.7');
    expect(defaultPick([], '100.100.7.7')).toBe('');
  });
});
