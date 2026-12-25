import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Bell,
  CheckCircle2,
  Clock,
  Github,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { UsageSummary, UsageTokenBreakdown } from '@opencode-studio/shared';
import { api } from '../../lib/api.ts';
import { usePwaEnvironment } from '../../lib/device.ts';
import { enableWebPush } from '../../lib/push.ts';
import { useStudio } from '../../store/studio.tsx';

type UsageRange = '1d' | '7d' | '30d' | 'all';

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function sumTokens(t: UsageTokenBreakdown): number {
  return t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
}

export function SettingsView() {
  const {
    hosts,
    providersByHost,
    githubStatus,
    userIdentity,
    preferences,
    updatePreferences,
    refreshAll,
  } = useStudio();
  const { isIos, isStandalone } = usePwaEnvironment();
  const [ghToken, setGhToken] = useState('');
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [ghMsg, setGhMsg] = useState<string | null>(null);

  const [usageHostId, setUsageHostId] = useState('local');
  const [usageRange, setUsageRange] = useState<UsageRange>('7d');
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);

  const localProviders = providersByHost.local || [];

  const modelNameMap = useMemo(() => {
    const map = new Map<string, string>();
    const providers = providersByHost[usageHostId] || providersByHost.local || [];
    for (const p of providers) {
      for (const m of p.models) {
        map.set(m.id, m.name);
      }
    }
    return map;
  }, [providersByHost, usageHostId]);

  const loadUsage = useCallback(async () => {
    setUsageLoading(true);
    try {
      const now = Date.now();
      const from =
        usageRange === '1d'
          ? now - 24 * 60 * 60 * 1000
          : usageRange === '7d'
            ? now - 7 * 24 * 60 * 60 * 1000
            : usageRange === '30d'
              ? now - 30 * 24 * 60 * 60 * 1000
              : undefined;
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const res = await api.getHostUsage(usageHostId, { from, timezone });
      setUsage(res.usage);
    } catch (err) {
      setUsage({
        hostId: usageHostId,
        sessions: 0,
        subagents: 0,
        prompts: 0,
        steps: 0,
        activeDays: 0,
        streak: 0,
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
        tools: { calls: 0, succeeded: 0, failed: 0, unfinished: 0 },
        models: [],
        activity: [],
        limits: null,
        error: (err as Error).message,
      });
    } finally {
      setUsageLoading(false);
    }
  }, [usageHostId, usageRange]);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  const totalTokens = usage ? sumTokens(usage.tokens) : 0;
  const cacheBase = usage ? usage.tokens.input + usage.tokens.cacheRead : 0;
  const cacheHitPct = cacheBase > 0 && usage ? Math.round((usage.tokens.cacheRead / cacheBase) * 100) : 0;
  const sortedModels = useMemo(() => {
    if (!usage) return [];
    return [...usage.models].sort((a, b) => sumTokens(b.tokens) - sumTokens(a.tokens));
  }, [usage]);

  const handleSaveGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.setGitHubToken(ghToken);
    setGhToken('');
    await refreshAll();
    setGhMsg(
      res.user ? `Connected as @${res.user}` : 'Token saved (could not verify GitHub user).'
    );
  };

  return (
    <div className="h-full overflow-x-hidden overflow-y-auto bg-[#0d111a] p-4 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-5 text-xs">
        <h1 className="text-lg font-semibold text-slate-100">Settings, Usage & iPhone PWA</h1>

        {/* Usage & Token Statistics */}
        <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#121722] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-blue-300">
              <BarChart3 className="h-4 w-4" />
              <span>Usage &amp; Token Stats</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {hosts.length > 1 && (
                <select
                  value={usageHostId}
                  onChange={(e) => setUsageHostId(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 outline-none"
                >
                  {hosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
              )}

              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900/90 p-0.5">
                {(
                  [
                    ['1d', '24h'],
                    ['7d', '7d'],
                    ['30d', '30d'],
                    ['all', 'All'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setUsageRange(id)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                      usageRange === id
                        ? 'bg-blue-600/30 text-blue-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                title="Refresh usage"
                onClick={() => void loadUsage()}
                disabled={usageLoading}
                className="rounded-lg border border-slate-800 bg-slate-900/90 p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${usageLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {usage?.error ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
              {usage.error}
            </div>
          ) : usage ? (
            <>
              {/* Top KPI Grid */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Total Tokens
                  </div>
                  <div className="mt-1 text-base font-semibold text-slate-100">
                    {formatCompactTokens(totalTokens)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {formatCompactTokens(usage.tokens.input + usage.tokens.output + usage.tokens.reasoning)} uncached
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Activity
                  </div>
                  <div className="mt-1 text-base font-semibold text-slate-100">
                    {usage.prompts}{' '}
                    <span className="text-xs font-normal text-slate-400">prompts</span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {usage.sessions} session{usage.sessions === 1 ? '' : 's'} · {usage.steps} steps
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Cache Hit Rate
                  </div>
                  <div className="mt-1 text-base font-semibold text-emerald-300">
                    {cacheHitPct}%
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {formatCompactTokens(usage.tokens.cacheRead)} cached
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    {usage.cost > 0 ? 'API Cost' : 'Tool Calls'}
                  </div>
                  <div className="mt-1 text-base font-semibold text-slate-100">
                    {usage.cost > 0 ? `$${usage.cost.toFixed(2)}` : usage.tools.calls}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">
                    {usage.cost > 0
                      ? `${usage.tools.calls} tool calls`
                      : `${usage.tools.succeeded} ok · ${usage.tools.failed} failed`}
                  </div>
                </div>
              </div>

              {/* Token Breakdown Strip */}
              <div className="flex flex-wrap gap-2 rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-2 text-[11px] text-slate-300">
                <span>
                  <span className="text-slate-500">Input:</span>{' '}
                  <strong className="font-medium text-slate-100">
                    {formatCompactTokens(usage.tokens.input)}
                  </strong>
                </span>
                <span className="text-slate-700">·</span>
                <span>
                  <span className="text-slate-500">Output:</span>{' '}
                  <strong className="font-medium text-slate-100">
                    {formatCompactTokens(usage.tokens.output)}
                  </strong>
                </span>
                <span className="text-slate-700">·</span>
                <span>
                  <span className="text-slate-500">Reasoning:</span>{' '}
                  <strong className="font-medium text-purple-300">
                    {formatCompactTokens(usage.tokens.reasoning)}
                  </strong>
                </span>
                <span className="text-slate-700">·</span>
                <span>
                  <span className="text-slate-500">Cache Read:</span>{' '}
                  <strong className="font-medium text-emerald-300">
                    {formatCompactTokens(usage.tokens.cacheRead)}
                  </strong>
                </span>
                {usage.tokens.cacheWrite > 0 && (
                  <>
                    <span className="text-slate-700">·</span>
                    <span>
                      <span className="text-slate-500">Cache Write:</span>{' '}
                      <strong className="font-medium text-cyan-300">
                        {formatCompactTokens(usage.tokens.cacheWrite)}
                      </strong>
                    </span>
                  </>
                )}
              </div>

              {/* Per-Model Breakdown */}
              {sortedModels.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    By Model
                  </div>
                  <div className="space-y-2">
                    {sortedModels.map((m) => {
                      const fullId = `${m.providerId}/${m.modelId}`;
                      const label = modelNameMap.get(fullId) || m.modelId;
                      const mTotal = sumTokens(m.tokens);
                      const pct = totalTokens > 0 ? Math.max(2, Math.round((mTotal / totalTokens) * 100)) : 0;
                      return (
                        <div
                          key={`${fullId}:${m.variant || ''}`}
                          className="rounded-xl border border-slate-800 bg-slate-900/60 p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-semibold text-slate-100">{label}</span>
                              <span className="ml-1.5 font-mono text-[10px] text-slate-500">
                                {fullId}
                              </span>
                            </div>
                            <div className="shrink-0 text-[11px] text-slate-300">
                              <strong>{formatCompactTokens(mTotal)}</strong> tokens · {m.steps}{' '}
                              step{m.steps === 1 ? '' : 's'}
                              {m.cost > 0 ? ` · $${m.cost.toFixed(2)}` : ''}
                            </div>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-blue-500 to-purple-500"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
                            <span>In: {formatCompactTokens(m.tokens.input)}</span>
                            <span>Out: {formatCompactTokens(m.tokens.output)}</span>
                            {m.tokens.reasoning > 0 && (
                              <span>Reasoning: {formatCompactTokens(m.tokens.reasoning)}</span>
                            )}
                            {m.tokens.cacheRead > 0 && (
                              <span>Cached: {formatCompactTokens(m.tokens.cacheRead)}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* OpenCode Go / Console Plan Limits (when available) */}
              {usage.limits?.go ? (
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Plan Allowance{usage.limits.workspaceName ? ` · ${usage.limits.workspaceName}` : ''}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(
                      [
                        ['Rolling', usage.limits.go.rolling],
                        ['Weekly', usage.limits.go.weekly],
                        ['Monthly', usage.limits.go.monthly],
                      ] as const
                    ).map(([name, meter]) => (
                      <div
                        key={name}
                        className="rounded-xl border border-slate-800 bg-slate-900/60 p-2.5"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-slate-300">{name}</span>
                          <span
                            className={
                              meter.limited ? 'font-semibold text-rose-400' : 'text-slate-200'
                            }
                          >
                            {Math.round(meter.percent)}%
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full ${
                              meter.limited ? 'bg-rose-500' : 'bg-cyan-400'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, meter.percent))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  Live token usage is read from OpenCode on this host. Google AI Ultra does not
                  expose a remaining-quota percentage API, so plan allowance bars are only shown for
                  OpenCode Console workspaces.
                </p>
              )}
            </>
          ) : (
            <div className="py-4 text-center text-slate-500">Loading usage statistics...</div>
          )}
        </section>

        {/* Google AI Ultra / OpenCode Provider Status */}
        <section className="rounded-2xl border border-slate-800 bg-[#121722] p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-purple-300">
            <Sparkles className="h-4 w-4" />
            <span>Google AI Ultra & Gemini Providers</span>
          </div>
          <p className="text-slate-400 leading-relaxed">
            OpenCode officially supports your <strong>Google AI Ultra</strong> subscription through
            its built-in provider flow. Run <code className="rounded bg-black/40 px-1.5 py-0.5 text-cyan-300">opencode</code> on
            your host and select <code>/connect</code> →{' '}
            <strong>Google AI Ultra plan</strong>. This uses Google&apos;s dedicated 3P tool
            allowance without depleting your Antigravity or Gemini app quota.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {localProviders.map((p) => (
              <div
                key={p.id}
                className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-100">{p.name}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      p.connected
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {p.connected ? 'Connected' : 'Not Connected'}
                  </span>
                </div>
                {p.privacyNote && (
                  <p className="mt-1.5 text-[11px] text-slate-400">{p.privacyNote}</p>
                )}
                <p className="mt-1 text-[10px] text-slate-500">{p.models.length} models available</p>
              </div>
            ))}
          </div>
        </section>

        {/* Chat & Message Delivery */}
        <section className="rounded-2xl border border-slate-800 bg-[#121722] p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-blue-300">
            <Zap className="h-4 w-4" />
            <span>Message Delivery While Agent Is Running</span>
          </div>
          <p className="text-slate-400">
            Choose what happens when you send a follow-up message while OpenCode is still working.
            You can also switch modes anytime from the chat composer toolbar.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(
              [
                {
                  id: 'queue' as const,
                  title: 'Queue until done',
                  desc: 'Wait for the current turn to finish, then send queued follow-ups in order.',
                  icon: Clock,
                },
                {
                  id: 'steer' as const,
                  title: 'Send right away (Steer)',
                  desc: "Deliver immediately before the agent's next model call, even mid-work.",
                  icon: Zap,
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = preferences.promptDeliveryMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void updatePreferences({ promptDeliveryMode: opt.id })}
                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                    active
                      ? 'border-blue-500/60 bg-blue-500/15 text-slate-100'
                      : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <Icon
                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                      active ? 'text-blue-400' : 'text-slate-500'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 font-medium">
                      <span>{opt.title}</span>
                      {active && (
                        <span className="rounded-full bg-blue-500/25 px-2 py-0.5 text-[10px] font-semibold text-blue-300">
                          Active
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{opt.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* iPhone PWA & Push Notifications */}
        <section className="rounded-2xl border border-slate-800 bg-[#121722] p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-cyan-300">
            <Smartphone className="h-4 w-4" />
            <span>iPhone PWA & Web Push Notifications</span>
          </div>
          {isIos && !isStandalone && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-200">
              On iPhone Safari, tap <strong>Share → Add to Home Screen</strong> and open OpenCode
              Studio from your Home Screen icon to unlock full-screen standalone mode and iOS Web
              Push notifications.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const res = await enableWebPush();
                setPushMsg(res.message);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 font-medium text-white hover:bg-blue-500"
            >
              <Bell className="h-3.5 w-3.5" />
              Enable Push on This Device
            </button>
            <button
              type="button"
              onClick={async () => {
                const res = await api.sendTestPush();
                setPushMsg(`Sent test push to ${res.sent} device(s) (${res.failed} failed).`);
              }}
              className="rounded-lg border border-slate-700 px-3 py-2 text-slate-200 hover:bg-slate-800"
            >
              Send Test Notification
            </button>
          </div>
          {pushMsg && <p className="text-cyan-300">{pushMsg}</p>}
        </section>

        {/* GitHub Integration */}
        <section className="rounded-2xl border border-slate-800 bg-[#121722] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Github className="h-4 w-4" />
              <span>GitHub PR & Issue Linking</span>
            </div>
            {githubStatus.configured && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                {githubStatus.user ? `@${githubStatus.user}` : githubStatus.source}
              </span>
            )}
          </div>
          <p className="text-slate-400">
            Automatically inherits <code>gh auth token</code> on your host, or
            paste a fine-grained Personal Access Token (encrypted at rest with AES-256-GCM).
          </p>
          <form onSubmit={handleSaveGitHub} className="flex gap-2">
            <input
              type="password"
              value={ghToken}
              onChange={(e) => setGhToken(e.target.value)}
              placeholder="github_pat_..."
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-700 px-4 py-2 font-medium text-white hover:bg-slate-600"
            >
              Save Token
            </button>
          </form>
          {ghMsg && <p className="text-emerald-400">{ghMsg}</p>}
        </section>

        {/* Tailscale Identity Status */}
        <section className="rounded-2xl border border-slate-800 bg-[#121722] p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            <span>Tailscale Serve Identity</span>
          </div>
          <p className="mt-1 text-slate-400">
            Current identity: <strong>{userIdentity.userLogin}</strong> (
            {userIdentity.viaTailscale ? 'Authenticated via Tailscale Serve HTTPS' : 'Local Dev Mode'})
          </p>
        </section>
      </div>
    </div>
  );
}
