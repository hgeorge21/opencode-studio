import { Cron } from 'croner';
import type { Automation, AutomationRun } from '@opencode-studio/shared';
import type { StudioRepository } from '../db/repo.ts';
import type { StudioEventBus } from '../events.ts';
import type { OpenCodeManager } from '../opencode/manager.ts';
import type { PushNotificationService } from '../push/service.ts';
import type { SshHostManager } from '../ssh/manager.ts';

export function renderPromptTemplate(
  template: string,
  vars: Record<string, string | number | undefined>
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key: string) => {
    const val = vars[key];
    return val !== undefined ? String(val) : '';
  });
}

export class AutomationEngine {
  private readonly jobs = new Map<string, Cron>();
  private readonly repo: StudioRepository;
  private readonly events: StudioEventBus;
  private readonly opencodeManager: OpenCodeManager;
  private readonly sshManager: SshHostManager;
  private readonly push: PushNotificationService;

  constructor(
    repo: StudioRepository,
    events: StudioEventBus,
    opencodeManager: OpenCodeManager,
    sshManager: SshHostManager,
    push: PushNotificationService
  ) {
    this.repo = repo;
    this.events = events;
    this.opencodeManager = opencodeManager;
    this.sshManager = sshManager;
    this.push = push;
  }

  start(): void {
    const list = this.repo.listAutomations();
    for (const automation of list) {
      this.syncSchedule(automation);
    }
  }

  syncSchedule(automation: Automation): void {
    this.unschedule(automation.id);

    if (!automation.enabled) {
      this.repo.setAutomationRunTimestamps(automation.id, null, null);
      return;
    }

    if (automation.triggerType === 'cron' && automation.triggerConfig.cron) {
      try {
        const job = new Cron(
          automation.triggerConfig.cron,
          { timezone: automation.triggerConfig.timezone || 'America/New_York' },
          () => {
            void this.execute(automation.id, { trigger: 'cron', at: new Date().toISOString() });
          }
        );
        this.jobs.set(automation.id, job);
        const next = job.nextRun();
        this.repo.setAutomationRunTimestamps(
          automation.id,
          null,
          next ? next.toISOString() : null
        );
      } catch {
        this.repo.setAutomationRunTimestamps(automation.id, null, null);
      }
    }
  }

  unschedule(automationId: string): void {
    const job = this.jobs.get(automationId);
    if (job) {
      job.stop();
      this.jobs.delete(automationId);
    }
  }

  async execute(
    automationId: string,
    payload?: Record<string, unknown>
  ): Promise<AutomationRun> {
    const automation = this.repo.getAutomation(automationId);
    if (!automation) throw new Error(`Automation ${automationId} not found`);

    const run = this.repo.createAutomationRun({
      automationId,
      status: 'running',
      triggerPayload: payload ?? null,
    });
    this.events.publish('automation.run', run);

    try {
      // Auto-connect remote SSH host if needed
      let client = this.opencodeManager.getClient(automation.hostId);
      if (!client && automation.hostId !== 'local') {
        await this.sshManager.connectHost(automation.hostId);
        client = this.opencodeManager.getClient(automation.hostId);
      }
      if (!client) {
        throw new Error(`OpenCode client for host '${automation.hostId}' is not connected.`);
      }

      const timestamp = new Date().toISOString();
      const title = `[Auto] ${automation.name} (${timestamp.slice(0, 16).replace('T', ' ')})`;
      const remoteSession = await client.createSession(
        title,
        automation.workspacePath ?? undefined
      );

      const sessionMeta = this.repo.upsertSession({
        hostId: automation.hostId,
        opencodeSessionId: remoteSession.id,
        title,
        folderId: automation.folderId ?? null,
        workspacePath: automation.workspacePath ?? null,
        model: automation.model ?? null,
        status: 'running',
      });
      this.events.publish('session.changed', sessionMeta);

      const policyPrefix =
        automation.approvalPolicy === 'read_only'
          ? '[Automation Policy: READ-ONLY. Do not modify files or run mutating commands.]\n\n'
          : '';

      const renderedPrompt =
        policyPrefix +
        renderPromptTemplate(automation.promptTemplate, {
          date: timestamp.slice(0, 10),
          timestamp,
          automation: automation.name,
          ...Object.fromEntries(
            Object.entries(payload ?? {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
          ),
        });

      await client.sendPrompt(remoteSession.id, renderedPrompt, {
        model: automation.model,
        directory: automation.workspacePath ?? undefined,
        async: true,
      });

      const finished = this.repo.updateAutomationRun(run.id, {
        sessionMetaId: sessionMeta.id,
        status: 'succeeded',
        finishedAt: new Date().toISOString(),
        summary: `Dispatched to session ${sessionMeta.title}`,
      })!;

      const nextRun = this.jobs.get(automationId)?.nextRun();
      this.repo.setAutomationRunTimestamps(
        automationId,
        new Date().toISOString(),
        nextRun ? nextRun.toISOString() : null
      );

      this.events.publish('automation.run', finished);

      if (automation.notifyPush) {
        void this.push.notifyAll({
          title: `Automation started: ${automation.name}`,
          body: `Running on ${automation.hostId} — tap to watch progress.`,
          url: `/session/${sessionMeta.id}`,
          tag: `auto-${run.id}`,
        });
      }

      return finished;
    } catch (err) {
      const failed = this.repo.updateAutomationRun(run.id, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: (err as Error).message,
      })!;
      this.events.publish('automation.run', failed);
      if (automation.notifyPush) {
        void this.push.notifyAll({
          title: `Automation failed: ${automation.name}`,
          body: (err as Error).message.slice(0, 140),
          url: '/automations',
          tag: `auto-err-${run.id}`,
        });
      }
      return failed;
    }
  }

  shutdown(): void {
    for (const job of this.jobs.values()) {
      job.stop();
    }
    this.jobs.clear();
  }
}
