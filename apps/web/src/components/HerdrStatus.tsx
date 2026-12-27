import { useCallback, useEffect, useState } from 'react';
import type { HerdrCheck } from '@oma/shared';
import { fetchHerdr } from '../api.ts';
import { t } from '../i18n/index.ts';

export const HERDR_URL = 'https://herdr.dev';

/** Live herdr check: undefined while loading. A failed request counts as "not found" (nothing to dispatch with either way) */
export function useHerdrCheck(auto = true): { check: HerdrCheck | undefined; busy: boolean; recheck: () => Promise<HerdrCheck> } {
  const [check, setCheck] = useState<HerdrCheck>();
  const [busy, setBusy] = useState(false);
  const recheck = useCallback(async () => {
    setBusy(true);
    try {
      const c = await fetchHerdr().catch((): HerdrCheck => ({ installed: false, connected: false }));
      setCheck(c);
      return c;
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (auto) void recheck();
  }, [auto, recheck]);
  return { check, busy, recheck };
}

function HerdrButtons({ busy, onRecheck }: { busy: boolean; onRecheck: () => void }) {
  return (
    <span className="herdr-actions">
      <a className="btn sm" href={HERDR_URL} target="_blank" rel="noopener noreferrer">
        {t('hd.install')} ↗
      </a>
      <button type="button" className="btn sm" onClick={onRecheck} disabled={busy}>
        {busy ? t('hd.checking') : t('hd.recheck')}
      </button>
    </span>
  );
}

/** Wizard step 0 requirement row: ✓ found / ! missing (icon + text change, not color alone) */
export function HerdrRequirement({ check, busy, onRecheck }: { check: HerdrCheck | undefined; busy: boolean; onRecheck: () => void }) {
  if (!check)
    return (
      <div className="herdr-req" role="status">
        <span className="herdr-req-text muted">{t('hd.checking')}</span>
      </div>
    );
  return (
    <>
      <div className={`herdr-req ${check.installed ? 'ok' : 'missing'}`} role="status">
        <span className="herdr-req-text">
          <span className="herdr-icon" aria-hidden>
            {check.installed ? '✓' : '!'}
          </span>
          {check.installed ? t('hx.herdrFound') : t('hx.herdrMissing')}
        </span>
        {!check.installed && <HerdrButtons busy={busy} onRecheck={onRecheck} />}
      </div>
      {check.installed && !check.connected && <p className="note small">{t('hd.restart')}</p>}
    </>
  );
}

/** Task graph banner when the office harness has no herdr: amber waiting style + install / check again */
export function HerdrBanner() {
  const { busy, recheck } = useHerdrCheck(false);
  const [result, setResult] = useState<HerdrCheck>();
  return (
    <div className="herdr-banner" role="status">
      <span className="herdr-banner-icon" aria-hidden>
        ⏸
      </span>
      <span className="herdr-banner-text">
        {t('tg.herdrMissing')}
        {result && <span className="herdr-banner-sub">{result.installed ? t('hd.restart') : t('hd.stillMissing')}</span>}
      </span>
      <HerdrButtons busy={busy} onRecheck={() => void recheck().then(setResult)} />
    </div>
  );
}
