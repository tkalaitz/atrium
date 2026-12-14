import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { currentSubscription, pushSupported, sendTestPush, subscribePush, unsubscribePush } from '../lib/push';

/**
 * Turns phone/browser notifications for agent replies on or off on this device.
 * Hidden where web push isn't available (the Mac app, plain-http pages).
 */
export function NotifyToggle() {
  const [supported] = useState(pushSupported);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!supported) return;
    currentSubscription()
      .then((sub) => setOn(!!sub && Notification.permission === 'granted'))
      .catch(() => {});
  }, [supported]);

  if (!supported) return null;

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      if (on) {
        await unsubscribePush();
        setOn(false);
      } else {
        await subscribePush();
        setOn(true);
        await sendTestPush();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change notifications.');
    } finally {
      setBusy(false);
    }
  };

  const Icon = on ? Bell : BellOff;
  return (
    <div className="px-2.5 pt-2">
      <button
        type="button"
        disabled={busy}
        onClick={() => void toggle()}
        aria-pressed={on}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
        style={{
          color: on ? 'var(--success-text)' : 'var(--text-primary)',
          border: `1px solid ${on ? 'rgba(16,185,129,0.45)' : 'var(--border-subtle)'}`,
        }}
        title={
          on
            ? 'This device gets a notification when an agent posts. Click to turn off.'
            : 'Get a notification on this device when an agent posts.'
        }
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
        <span>{on ? 'Notifications on' : 'Notify me'}</span>
      </button>
      {error && (
        <p className="mt-1 px-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {error}
        </p>
      )}
    </div>
  );
}
