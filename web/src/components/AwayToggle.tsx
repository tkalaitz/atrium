import { useCallback, useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { api } from '../lib/api';
import type { AwayState } from '../types';

function formatLeft(untilIso: string, now: number): string {
  const mins = Math.max(0, Math.round((Date.parse(untilIso) - now) / 60000));
  if (mins < 60) return `${mins}m left`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m left` : `${h}h left`;
}

/**
 * Keep Mac awake: while on (up to the end time), caffeinate stops the Mac
 * from sleeping, so room agents and handoff sessions can run while the person is on their phone.
 */
export function AwayToggle() {
  const [away, setAway] = useState<AwayState>({ enabled: false, until: null });
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    api
      .getAway()
      .then(setAway)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    // Live changes arrive over the WebSocket (App re-sends them as atrium:away);
    // check again when the page comes back, in case it missed some while asleep
    const onAway = (e: Event) => {
      const next = (e as CustomEvent<AwayState>).detail;
      if (next) setAway(next);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('atrium:away', onAway);
    document.addEventListener('visibilitychange', onVisible);
    const tick = window.setInterval(() => setNow(Date.now()), 30000);
    return () => {
      window.removeEventListener('atrium:away', onAway);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(tick);
    };
  }, [refresh]);

  const update = async (enabled: boolean, hours?: number) => {
    setBusy(true);
    try {
      setAway(await api.setAway(enabled, hours));
      setNow(Date.now());
    } finally {
      setBusy(false);
    }
  };

  const extend = () => {
    if (!away.until) return;
    const leftH = (Date.parse(away.until) - Date.now()) / 3_600_000;
    void update(true, leftH + 1);
  };

  return (
    <div className="flex items-center gap-1.5 px-2.5 pt-2">
      <button
        type="button"
        disabled={busy}
        onClick={() => void update(!away.enabled)}
        aria-pressed={away.enabled}
        className="flex flex-1 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
        style={{
          color: away.enabled ? 'var(--success-text)' : 'var(--text-primary)',
          border: `1px solid ${away.enabled ? 'rgba(16,185,129,0.45)' : 'var(--border-subtle)'}`,
        }}
        title={
          away.enabled
            ? 'The Mac stays awake (caffeinate) so room agents and handoff sessions can run while you are on your phone. Click to turn off.'
            : 'Keep the Mac awake for 2 hours (caffeinate), so room agents and handoff sessions can run while you are on your phone.'
        }
      >
        <Smartphone className="h-3.5 w-3.5" strokeWidth={1.75} />
        <span>{away.enabled ? 'Mac awake' : 'Keep Mac awake'}</span>
        {away.enabled && away.until && (
          <span className="ml-auto font-normal tabular-nums opacity-80">
            {formatLeft(away.until, now)}
          </span>
        )}
      </button>
      {away.enabled && (
        <button
          type="button"
          disabled={busy}
          onClick={extend}
          className="cursor-pointer rounded-md px-2 py-1.5 text-xs transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
          style={{ border: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' }}
          title="Add an hour"
        >
          +1h
        </button>
      )}
    </div>
  );
}
