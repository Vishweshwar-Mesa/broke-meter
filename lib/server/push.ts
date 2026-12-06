/** Web Push sender (VAPID). 404/410 from the push service = the subscription is gone and must be dropped. */
import { sendNotification } from "web-push";
import type { ServerEnv } from "./env";
import type { StoredSubscription } from "./store";

export type PushPayload = { title: string; body: string; url: string; tag: string };
export type SendResult = { ok: true } | { ok: false; gone: boolean; status?: number };

export interface PushSender {
  send(sub: StoredSubscription, payload: PushPayload): Promise<SendResult>;
}

export class WebPushSender implements PushSender {
  constructor(private env: Pick<ServerEnv, "vapidPublicKey" | "vapidPrivateKey" | "vapidSubject">) {}
  async send(sub: StoredSubscription, payload: PushPayload): Promise<SendResult> {
    try {
      await sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), {
        TTL: 12 * 3600,
        urgency: "normal",
        vapidDetails: { subject: this.env.vapidSubject, publicKey: this.env.vapidPublicKey, privateKey: this.env.vapidPrivateKey },
      });
      return { ok: true };
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      return { ok: false, gone: status === 404 || status === 410, status };
    }
  }
}

export function vapidConfigured(env: ServerEnv): boolean {
  return !!(env.vapidPublicKey && env.vapidPrivateKey && env.vapidSubject);
}

/** Send one payload to every subscription; drop gone ones. Returns counts only (no data logged). */
export async function broadcast(
  sender: PushSender,
  subs: StoredSubscription[],
  payload: PushPayload,
  onGone: (endpoint: string) => Promise<void>,
): Promise<{ sent: number; failed: number; dropped: number }> {
  let sent = 0, failed = 0, dropped = 0;
  for (const s of subs) {
    const r = await sender.send(s, payload);
    if (r.ok) sent++;
    else if (r.gone) {
      dropped++;
      await onGone(s.endpoint);
    } else failed++;
  }
  return { sent, failed, dropped };
}
