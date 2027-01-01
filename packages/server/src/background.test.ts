import { describe, expect, it } from 'vitest';
import { Background, settleAll } from './background.ts';

/** a promise the test resolves itself (no timers) */
const gate = () => {
  let open!: () => void;
  const p = new Promise<void>((resolve) => (open = resolve));
  return { p, open };
};

describe('dev-93: background work the server waits for on close', () => {
  it('settle waits for running work and for the work it starts; failures are reported, not thrown', async () => {
    const errors: unknown[] = [];
    const bg = new Background((e) => errors.push(e));
    const a = gate();
    const b = gate();
    let chained = false;
    bg.run(a.p.then(() => bg.run(b.p.then(() => void (chained = true)))));
    bg.run(Promise.reject(new Error('boom')));
    bg.run(undefined);
    expect(bg.busy).toBe(true);
    const done = bg.settle(Date.now() + 60_000);
    a.open();
    await Promise.resolve();
    b.open();
    await done;
    expect(chained).toBe(true);
    expect(bg.busy).toBe(false);
    expect(errors).toEqual([new Error('boom')]);
  });

  it('settleAll keeps going while one tracker starts work on another', async () => {
    const x = new Background();
    const y = new Background();
    const g = gate();
    let last = false;
    x.run(g.p.then(() => y.run(Promise.resolve().then(() => void (last = true)))));
    const done = settleAll([x, y], 60_000);
    g.open();
    await done;
    expect(last).toBe(true);
    expect(x.busy || y.busy).toBe(false);
  });

  it('never hangs a close: past the deadline it returns with the work still running', async () => {
    const bg = new Background();
    bg.run(new Promise(() => undefined));
    await bg.settle(Date.now());
    await settleAll([bg], 0);
    expect(bg.busy).toBe(true);
  });
});
