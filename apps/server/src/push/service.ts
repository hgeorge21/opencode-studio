import webpush from 'web-push';
import type { StudioConfig } from '../config.ts';
import type { StudioRepository } from '../db/repo.ts';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export class PushNotificationService {
  private readonly publicKey: string;
  private readonly privateKey: string;
  private readonly config: StudioConfig;
  private readonly repo: StudioRepository;

  constructor(config: StudioConfig, repo: StudioRepository) {
    this.config = config;
    this.repo = repo;
    let pub = this.repo.getSetting('vapid_public_key');
    let priv = this.repo.getSetting('vapid_private_key');

    if (!pub || !priv) {
      const generated = webpush.generateVAPIDKeys();
      pub = generated.publicKey;
      priv = generated.privateKey;
      this.repo.setSetting('vapid_public_key', pub);
      this.repo.setSetting('vapid_private_key', priv);
    }

    this.publicKey = pub;
    this.privateKey = priv;
    webpush.setVapidDetails(this.config.vapidSubject, this.publicKey, this.privateKey);
  }

  getPublicKey(): string {
    return this.publicKey;
  }

  async notifyAll(payload: PushPayload): Promise<{ sent: number; failed: number }> {
    const subs = this.repo.listPushSubscriptions();
    if (subs.length === 0) return { sent: 0, failed: 0 };

    let sent = 0;
    let failed = 0;
    const body = JSON.stringify(payload);

    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            body
          );
          sent += 1;
        } catch (err) {
          failed += 1;
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) {
            this.repo.deletePushSubscriptionByEndpoint(sub.endpoint);
          }
        }
      })
    );

    return { sent, failed };
  }
}
