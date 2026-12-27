import { describe, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { DEFAULT_PORT, findFreePort, openCommand, parseArgs, portFree } from './options.ts';

describe('parseArgs', () => {
  it('defaults: port 4317, opens the browser', () => {
    expect(parseArgs([], {})).toEqual({ port: DEFAULT_PORT, explicitPort: false, open: true, help: false, version: false });
  });

  it('reads --port / -p / --port=, --no-open, --help, --version and OMA_PORT', () => {
    expect(parseArgs(['--port', '4917', '--no-open'], {})).toMatchObject({ port: 4917, explicitPort: true, open: false });
    expect(parseArgs(['-p', '5000'], {}).port).toBe(5000);
    expect(parseArgs(['--port=5001'], {}).port).toBe(5001);
    expect(parseArgs([], { OMA_PORT: '4999' })).toMatchObject({ port: 4999, explicitPort: true });
    expect(parseArgs(['--port', '4001'], { OMA_PORT: '4999' }).port).toBe(4001);
    expect(parseArgs(['-h'], {}).help).toBe(true);
    expect(parseArgs(['--version'], {}).version).toBe(true);
  });

  it('rejects bad ports and unknown options', () => {
    expect(() => parseArgs(['--port'], {})).toThrow(/port number/);
    expect(() => parseArgs(['--port', 'abc'], {})).toThrow(/port number/);
    expect(() => parseArgs(['--port', '70000'], {})).toThrow(/port number/);
    expect(() => parseArgs([], { OMA_PORT: 'x' })).toThrow(/OMA_PORT/);
    expect(() => parseArgs(['--nope'], {})).toThrow(/unknown option/);
  });
});

describe('ports', () => {
  it('skips a taken port', async () => {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const taken = (s.address() as { port: number }).port;
    try {
      expect(await portFree(taken)).toBe(false);
      const next = await findFreePort(taken, 20);
      expect(next).toBeGreaterThan(taken);
    } finally {
      await new Promise((r) => s.close(r));
    }
  });
});

describe('openCommand', () => {
  it('per platform', () => {
    expect(openCommand('http://x', 'darwin')).toEqual(['open', ['http://x']]);
    expect(openCommand('http://x', 'linux')).toEqual(['xdg-open', ['http://x']]);
    expect(openCommand('http://x', 'win32')[0]).toBe('cmd');
  });
});
