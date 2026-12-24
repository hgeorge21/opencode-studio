import { useState } from 'react';
import {
  FolderTree as FolderTreeIcon,
  GitPullRequest,
  MessageSquare,
  Puzzle,
  Server,
  Settings,
  Zap,
} from 'lucide-react';
import type { SessionLink } from '@opencode-studio/shared';
import { AutomationsView } from '../features/automations/AutomationsView.tsx';
import { FolderTree } from '../features/folders/FolderTree.tsx';
import { PrInspectorPane } from '../features/github/PrInspectorPane.tsx';
import { HostsView } from '../features/hosts/HostsView.tsx';
import { PluginsView } from '../features/plugins/PluginsView.tsx';
import { SessionPane } from '../features/session/SessionPane.tsx';
import { SettingsView } from '../features/settings/SettingsView.tsx';
import { useMobileViewport, usePwaEnvironment } from '../lib/device.ts';
import { useStudio } from '../store/studio.tsx';

type MobileTab = 'folders' | 'chat' | 'prs' | 'hosts' | 'more';
type MoreSubTab = 'automations' | 'plugins' | 'settings';

export function MobilePwaShell() {
  const { selectedSessionId, setSelectedSessionId, sessions } = useStudio();
  const { height: visualHeight, offsetTop, keyboardOpen } = useMobileViewport();
  const { isStandalone } = usePwaEnvironment();
  const [tab, setTab] = useState<MobileTab>(selectedSessionId ? 'chat' : 'folders');
  const [moreTab, setMoreTab] = useState<MoreSubTab>('automations');
  const [selectedLink, setSelectedLink] = useState<SessionLink | undefined>(undefined);

  const activeSession =
    sessions.find((s) => s.id === selectedSessionId && !s.archived) ||
    sessions.find((s) => !s.archived) ||
    null;
  const approvalCount = sessions.reduce((acc, s) => acc + (s.archived ? 0 : s.pendingApprovalCount), 0);

  return (
    <div
      className={`flex flex-col overflow-hidden bg-[#0b0e14] text-slate-100 ${
        keyboardOpen ? 'fixed inset-x-0' : 'relative h-full w-full'
      }`}
      style={{
        top: keyboardOpen ? `${offsetTop}px` : undefined,
        height:
          keyboardOpen && visualHeight
            ? `${visualHeight}px`
            : isStandalone
              ? '100lvh'
              : undefined,
        minHeight: !keyboardOpen && isStandalone ? '100lvh' : undefined,
        paddingTop: 'var(--safe-top)',
      }}
    >
      {/* Main Mobile Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'folders' && (
          <FolderTree
            isDesktop={false}
            onOpenSession={(session) => {
              setSelectedSessionId(session.id);
              setTab('chat');
            }}
          />
        )}

        {tab === 'chat' &&
          (activeSession ? (
            <SessionPane
              sessionId={activeSession.id}
              isMobile
              keyboardOpen={keyboardOpen}
              onBack={() => setTab('folders')}
              onOpenPrInspector={(_sid, lnk) => {
                setSelectedLink(lnk);
                setTab('prs');
              }}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-slate-400">
              <p>No active session yet.</p>
              <button
                type="button"
                onClick={() => setTab('folders')}
                className="rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white"
              >
                Open Folders
              </button>
            </div>
          ))}

        {tab === 'prs' &&
          (activeSession ? (
            <PrInspectorPane sessionId={activeSession.id} link={selectedLink} />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-xs text-slate-500">
              Select a session to view its linked GitHub PRs and Issues.
            </div>
          ))}

        {tab === 'hosts' && <HostsView />}

        {tab === 'more' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-1 border-b border-slate-800 bg-[#101521] p-1.5 text-xs">
              {(
                [
                  ['automations', Zap, 'Automations'],
                  ['plugins', Puzzle, 'Plugins'],
                  ['settings', Settings, 'Settings'],
                ] as const
              ).map(([id, Icon, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMoreTab(id)}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${
                    moreTab === id
                      ? 'bg-blue-600/20 text-blue-300'
                      : 'text-slate-400 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              {moreTab === 'automations' && (
                <AutomationsView
                  onOpenSession={(sid) => {
                    setSelectedSessionId(sid);
                    setTab('chat');
                  }}
                />
              )}
              {moreTab === 'plugins' && <PluginsView />}
              {moreTab === 'settings' && <SettingsView />}
            </div>
          </div>
        )}
      </div>

      {/* Slim Native-Style Bottom Tab Bar (auto-hides while iOS keyboard is open to eliminate bottom gap) */}
      {!keyboardOpen && (
        <nav
          className="grid shrink-0 grid-cols-5 border-t border-slate-800/80 bg-[#0d121c]/95 backdrop-blur-md"
          style={{
            paddingBottom: 'max(4px, calc(var(--safe-bottom) * 0.55))',
          }}
        >
          {(
            [
              ['folders', FolderTreeIcon, 'Folders', approvalCount],
              ['chat', MessageSquare, 'Chat', 0],
              ['prs', GitPullRequest, 'PRs', activeSession?.links.length || 0],
              ['hosts', Server, 'SSH', 0],
              ['more', Zap, 'More', 0],
            ] as const
          ).map(([id, Icon, label, badge]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 pb-0.5 pt-1.5 text-[10px] font-medium transition ${
                  active ? 'text-blue-400' : 'text-slate-400'
                }`}
              >
                <div className="relative">
                  <Icon className="h-[19px] w-[19px]" />
                  {badge > 0 && (
                    <span className="absolute -right-2 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-slate-950">
                      {badge}
                    </span>
                  )}
                </div>
                <span>{label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
