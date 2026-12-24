import React, { useState } from 'react';
import { Clock, Copy, Play, Plus, Trash2, Webhook, Zap } from 'lucide-react';
import type { ApprovalPolicy, AutomationTriggerType } from '@opencode-studio/shared';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

export function AutomationsView({ onOpenSession }: { onOpenSession?: (sessionId: string) => void }) {
  const { automations, automationRuns, hosts, folders, refreshAutomations } = useStudio();
  const [modalOpen, setModalOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Create form state
  const [name, setName] = useState('');
  const [triggerType, setTriggerType] = useState<AutomationTriggerType>('cron');
  const [cron, setCron] = useState('0 8 * * 1-5');
  const [timezone, setTimezone] = useState('America/New_York');
  const [hostId, setHostId] = useState('local');
  const [folderId, setFolderId] = useState('');
  const [workspacePath, setWorkspacePath] = useState('');
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>('ask_push');
  const [promptTemplate, setPromptTemplate] = useState(
    'Check open PRs and overnight test results for {{date}}, summarize any failures, and propose next steps.'
  );
  const [notifyPush, setNotifyPush] = useState(true);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.createAutomation({
      name: name.trim(),
      enabled: true,
      triggerType,
      triggerConfig: {
        cron: triggerType === 'cron' ? cron : undefined,
        timezone,
      },
      hostId,
      folderId: folderId || null,
      workspacePath: workspacePath.trim() || null,
      promptTemplate,
      approvalPolicy,
      allowedTools: [],
      notifyPush,
    });
    await refreshAutomations();
    setModalOpen(false);
    setName('');
  };

  return (
    <div className="h-full overflow-y-auto bg-[#0d111a] p-4 sm:p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Automations</h1>
            <p className="text-xs text-slate-400">
              Always-on scheduled, webhook (iOS Shortcuts / Siri), and manual OpenCode workflows
              running 24/7 on your host.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Automation
          </button>
        </div>

        {/* Automation Cards */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {automations.length === 0 ? (
            <div className="col-span-full rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
              No automations yet. Create a cron job or an iPhone Shortcut webhook to run OpenCode
              automatically and drop results into a color-coded folder.
            </div>
          ) : (
            automations.map((auto) => {
              const folder = folders.find((f) => f.id === auto.folderId);
              const webhookUrl =
                auto.triggerType === 'webhook' && auto.triggerConfig.webhookToken
                  ? `${window.location.origin}/api/automations/webhook/${auto.id}?token=${auto.triggerConfig.webhookToken}`
                  : null;

              return (
                <div
                  key={auto.id}
                  className="rounded-2xl border border-slate-800 bg-[#121722] p-4 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Zap className={`h-4 w-4 ${auto.enabled ? 'text-amber-400' : 'text-slate-600'}`} />
                      <div>
                        <h3 className="text-sm font-semibold text-slate-100">{auto.name}</h3>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                          <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5">
                            {auto.triggerType === 'webhook' ? (
                              <Webhook className="h-2.5 w-2.5" />
                            ) : (
                              <Clock className="h-2.5 w-2.5" />
                            )}
                            {auto.triggerType === 'cron'
                              ? auto.triggerConfig.cron
                              : auto.triggerType}
                          </span>
                          <span>host: {auto.hostId}</span>
                          {folder && (
                            <span
                              className="rounded px-1.5 py-0.5 font-medium"
                              style={{ backgroundColor: `${folder.color}25`, color: folder.color }}
                            >
                              {folder.name}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={auto.enabled}
                        onChange={async (e) => {
                          await api.updateAutomation(auto.id, { enabled: e.target.checked });
                          await refreshAutomations();
                        }}
                      />
                      <span className="text-[11px] text-slate-400">
                        {auto.enabled ? 'On' : 'Off'}
                      </span>
                    </label>
                  </div>

                  <p className="mt-2.5 line-clamp-2 rounded-lg bg-slate-900/70 p-2 text-[11px] text-slate-300">
                    {auto.promptTemplate}
                  </p>

                  {webhookUrl && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 font-mono text-[10px] text-cyan-300">
                      <span className="truncate">iOS Shortcut URL ready</span>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(webhookUrl);
                          setCopiedId(auto.id);
                          setTimeout(() => setCopiedId(null), 2000);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 text-slate-300 hover:text-white"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedId === auto.id ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-between border-t border-slate-800/80 pt-3">
                    <span className="text-[10px] text-slate-500">
                      {auto.nextRunAt
                        ? `Next: ${new Date(auto.nextRunAt).toLocaleString()}`
                        : `Policy: ${auto.approvalPolicy}`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={runningId === auto.id}
                        onClick={async () => {
                          setRunningId(auto.id);
                          try {
                            await api.runAutomation(auto.id);
                            await refreshAutomations();
                          } finally {
                            setRunningId(null);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-600/35"
                      >
                        <Play className="h-3 w-3" />
                        Run Now
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (confirm(`Delete automation "${auto.name}"?`)) {
                            await api.deleteAutomation(auto.id);
                            await refreshAutomations();
                          }
                        }}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Run History */}
        <div className="rounded-2xl border border-slate-800 bg-[#121722] p-4">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Recent Automation Runs
          </h2>
          {automationRuns.length === 0 ? (
            <p className="text-xs text-slate-500">No runs recorded yet.</p>
          ) : (
            <div className="space-y-1.5">
              {automationRuns.map((run) => {
                const auto = automations.find((a) => a.id === run.automationId);
                return (
                  <div
                    key={run.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-200">{auto?.name || run.automationId}</span>
                      <span className="ml-2 text-[11px] text-slate-500">
                        {new Date(run.startedAt).toLocaleString()}
                      </span>
                      {run.error && <p className="mt-0.5 text-[11px] text-rose-400">{run.error}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium uppercase ${
                          run.status === 'succeeded'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : run.status === 'failed'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {run.status}
                      </span>
                      {run.sessionMetaId && onOpenSession && (
                        <button
                          type="button"
                          onClick={() => onOpenSession(run.sessionMetaId!)}
                          className="rounded-md bg-blue-600/20 px-2 py-1 text-[11px] text-blue-300 hover:bg-blue-600/35"
                        >
                          Open Session
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Create Automation Modal */}
      <Modal open={modalOpen} title="New OpenCode Automation" onClose={() => setModalOpen(false)}>
        <form onSubmit={handleCreate} className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-slate-300">Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Morning PR & Test Digest"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-slate-300">Trigger Type</label>
              <select
                value={triggerType}
                onChange={(e) => setTriggerType(e.target.value as AutomationTriggerType)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              >
                <option value="cron">Cron Schedule</option>
                <option value="webhook">Webhook / iOS Shortcut</option>
                <option value="manual">Manual Only</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-slate-300">Approval Policy</label>
              <select
                value={approvalPolicy}
                onChange={(e) => setApprovalPolicy(e.target.value as ApprovalPolicy)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              >
                <option value="ask_push">Pause & Push-Notify iPhone</option>
                <option value="read_only">Read-Only / Plan Only</option>
                <option value="allowlist">Scoped Tool Allowlist</option>
              </select>
            </div>
          </div>

          {triggerType === 'cron' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-slate-300">Cron Expression</label>
                <input
                  value={cron}
                  onChange={(e) => setCron(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-300">Timezone</label>
                <input
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-slate-300">Target Host</label>
              <select
                value={hostId}
                onChange={(e) => setHostId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              >
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-slate-300">Destination Folder</label>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              >
                <option value="">Uncategorized</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-slate-300">Workspace Path (optional)</label>
            <input
              value={workspacePath}
              onChange={(e) => setWorkspacePath(e.target.value)}
              placeholder="/home/user/my-project"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-slate-300">
              Prompt Template (supports <code>{'{{date}}'}</code>, <code>{'{{automation}}'}</code>)
            </label>
            <textarea
              rows={4}
              required
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
          </div>

          <label className="flex items-center gap-2 text-slate-400">
            <input
              type="checkbox"
              checked={notifyPush}
              onChange={(e) => setNotifyPush(e.target.checked)}
            />
            Send iPhone Web Push notification when automation starts/fails
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-700 px-3 py-2 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
            >
              Create Automation
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
