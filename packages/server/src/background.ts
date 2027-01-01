/**
 * dev-93: work the server starts on its own and doesn't wait for (after a request already answered: a pane handshake,
 * Master's "agent added" note, a conflict scan, a runtime tick). Tracked so closing the server waits for it instead of
 * tearing down while it still writes into a project's `.oma` folder (seen as ENOTEMPTY when a test removed its temp repo).
 * A failure is reported through `onError` (it used to be an unhandled rejection), never thrown at the caller.
 */
export class Background {
  private readonly live = new Set<Promise<void>>();

  constructor(private readonly onError: (err: unknown) => void = () => undefined) {}

  /** track a started promise (undefined = nothing was started) */
  run(p: Promise<unknown> | undefined | void): void {
    if (!p) return;
    const q: Promise<void> = p.then(
      () => undefined,
      (err: unknown) => this.onError(err),
    );
    this.live.add(q);
    void q.finally(() => this.live.delete(q));
  }

  /** something is still running */
  get busy(): boolean {
    return this.live.size > 0;
  }

  /** wait until nothing runs (including work the running work starts), at most until `deadline` (ms since epoch) */
  async settle(deadline: number): Promise<void> {
    while (this.live.size && Date.now() < deadline) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
        timer.unref?.();
      });
      await Promise.race([Promise.allSettled([...this.live]), late]);
      clearTimeout(timer);
    }
  }
}

/** settle several trackers together until all are idle (one's work can start another's), at most `ms` */
export async function settleAll(trackers: readonly { busy: boolean; settle: (deadline: number) => Promise<void> }[], ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (trackers.some((t) => t.busy) && Date.now() < deadline) for (const t of trackers) await t.settle(deadline);
}
