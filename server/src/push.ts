import webpush from 'web-push';
import { db } from './db.js';
import { atriumEvents } from './events.js';
import type { Message } from './types.js';

/*
 * Web push: when an agent posts in a room, Atrium sends a notification to
 * every browser that subscribed (the person's phone Home Screen app, a desktop browser).
 * The payload is end-to-end encrypted to the subscribing browser; the push
 * service (Apple, Google, Mozilla) only relays it.
 *
 * The VAPID key pair is made once and stored in the local DB. It never leaves
 * this Mac; only the public key is handed to browsers.
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    subscription TEXT NOT NULL,
    user_agent TEXT,
    created_at TEXT NOT NULL
  );
`);

// Push services want a contact URL or mailto in the VAPID subject. Apple
// rejects localhost ones (403 BadJwtToken), so the default is a neutral mailto.
const VAPID_SUBJECT = process.env.ATRIUM_PUSH_SUBJECT || 'mailto:atrium@example.com';

function loadVapidKeys(): { publicKey: string; privateKey: string } {
  const row = db.prepare("SELECT value FROM app_state WHERE key = 'vapid_keys'").get() as
    | { value: string }
    | undefined;
  if (row) return JSON.parse(row.value);
  const keys = webpush.generateVAPIDKeys();
  db.prepare("INSERT INTO app_state (key, value) VALUES ('vapid_keys', ?)").run(JSON.stringify(keys));
  return keys;
}

const vapid = loadVapidKeys();
webpush.setVapidDetails(VAPID_SUBJECT, vapid.publicKey, vapid.privateKey);

export function getPushPublicKey(): string {
  return vapid.publicKey;
}

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function isValidSubscription(value: unknown): value is PushSubscriptionJson {
  const v = value as PushSubscriptionJson | null;
  return (
    !!v &&
    typeof v.endpoint === 'string' &&
    /^https:\/\//.test(v.endpoint) &&
    typeof v.keys?.p256dh === 'string' &&
    typeof v.keys?.auth === 'string'
  );
}

export function addSubscription(sub: PushSubscriptionJson, userAgent: string | undefined): void {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, subscription, user_agent, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET subscription = excluded.subscription,
       user_agent = excluded.user_agent`,
  ).run(sub.endpoint, JSON.stringify(sub), userAgent?.slice(0, 300) ?? null, new Date().toISOString());
}

export function removeSubscription(endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

export function countSubscriptions(): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get() as { n: number }).n;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export async function sendToAll(payload: PushPayload): Promise<{ sent: number; failed: number }> {
  const rows = db.prepare('SELECT endpoint, subscription FROM push_subscriptions').all() as Array<{
    endpoint: string;
    subscription: string;
  }>;
  let sent = 0;
  let failed = 0;
  const body = JSON.stringify(payload);
  await Promise.all(
    rows.map(async (row) => {
      try {
        await webpush.sendNotification(JSON.parse(row.subscription), body, { TTL: 60 * 60 * 12 });
        sent++;
      } catch (err) {
        failed++;
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          removeSubscription(row.endpoint); // the browser unsubscribed or expired
        } else {
          console.error('[Atrium push] Send failed:', status ?? (err as Error).message);
        }
      }
    }),
  );
  return { sent, failed };
}

function summarize(text: string, max = 160): string {
  const flat = text.replace(/```[\s\S]*?```/g, '[code]').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Notifies subscribed devices whenever an agent (not the person, not a system note) posts. */
export function registerPushNotifications(): void {
  atriumEvents.on('message:created', ({ roomSlug, message }: { roomSlug: string; message: Message }) => {
    const role = message.sender_role.trim().toLowerCase();
    if (role === 'human' || role === 'system') return;
    if (countSubscriptions() === 0) return;
    void sendToAll({
      title: `${message.sender_name} in #${roomSlug}`,
      body: summarize(message.content),
      url: `/#${encodeURIComponent(roomSlug)}`,
      tag: `room-${roomSlug}`,
    });
  });
}
