import React, { useState } from 'react';
import { Bell, CheckCircle2, Github, ShieldCheck, Smartphone, Sparkles } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { usePwaEnvironment } from '../../lib/device.ts';
import { enableWebPush } from '../../lib/push.ts';
import { useStudio } from '../../store/studio.tsx';

export function SettingsView() {
  const { providersByHost, githubStatus, userIdentity, refreshAll } = useStudio();
  const { isIos, isStandalone } = usePwaEnvironment();
  const [ghToken, setGhToken] = useState('');
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [ghMsg, setGhMsg] = useState<string | null>(null);

  const localProviders = providersByHost.local || [];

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
    <div className="h-full overflow-y-auto bg-[#0d111a] p-4 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-5 text-xs">
        <h1 className="text-lg font-semibold text-slate-100">Settings, Gemini Ultra & iPhone PWA</h1>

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
