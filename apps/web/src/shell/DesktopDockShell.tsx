import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import {
  LayoutGrid,
  Pencil,
  Puzzle,
  Save,
  Server,
  Settings,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import type { SessionLink, SessionMeta } from '@opencode-studio/shared';
import { api } from '../lib/api.ts';
import { useStudio } from '../store/studio.tsx';
import { AutomationsView } from '../features/automations/AutomationsView.tsx';
import { FolderTree } from '../features/folders/FolderTree.tsx';
import { PrInspectorPane } from '../features/github/PrInspectorPane.tsx';
import { HostsView } from '../features/hosts/HostsView.tsx';
import { TerminalPane } from '../features/hosts/TerminalPane.tsx';
import { PluginsView } from '../features/plugins/PluginsView.tsx';
import { DiffViewerPane } from '../features/session/DiffViewerPane.tsx';
import { SessionPane } from '../features/session/SessionPane.tsx';
import { SettingsView } from '../features/settings/SettingsView.tsx';

type NavTab = 'workspace' | 'hosts' | 'automations' | 'plugins' | 'settings';

function smartSplitDirection(dock: DockviewApi): 'right' | 'below' {
  const ref = dock.activePanel;
  if (ref && (ref.api.width > 0 || ref.api.height > 0)) {
    return ref.api.width >= ref.api.height ? 'right' : 'below';
  }
  if (dock.width > 0 || dock.height > 0) {
    return dock.width >= dock.height ? 'right' : 'below';
  }
  return 'right';
}

function StudioDockTab(props: IDockviewPanelHeaderProps<{ sessionId?: string }>) {
  const { refreshFoldersAndSessions } = useStudio();
  const [title, setTitle] = useState(props.api.title || '');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const isSessionTab = props.api.id.startsWith('session_');
  const sessionId = isSessionTab ? props.api.id.slice('session_'.length) : null;

  const commitInFlightRef = useRef(false);

  useEffect(() => {
    const disposable = props.api.onDidTitleChange((e) => setTitle(e.title));
    return () => disposable.dispose();
  }, [props.api]);

  const commitRename = async () => {
    if (commitInFlightRef.current) return;
    const trimmed = draft.trim();
    setEditing(false);
    if (!sessionId || !trimmed || trimmed === title) return;
    const prevTitle = title;
    commitInFlightRef.current = true;
    props.api.setTitle(trimmed);
    setTitle(trimmed);
    try {
      await api.updateSession(sessionId, { title: trimmed });
      await refreshFoldersAndSessions();
    } catch {
      // Revert tab title if server update failed so UI stays consistent with persisted state
      props.api.setTitle(prevTitle);
      setTitle(prevTitle);
    } finally {
      commitInFlightRef.current = false;
    }
  };

  return (
    <div className="group flex h-full items-center gap-1.5 px-2 text-xs select-none">
      {editing ? (
        <input
          type="text"
          autoFocus
          value={draft}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commitRename()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              void commitRename();
            } else if (e.key === 'Escape') {
              setEditing(false);
            }
          }}
          className="w-36 rounded border border-blue-500 bg-slate-900 px-1.5 py-0.5 text-xs font-medium text-slate-100 outline-none"
        />
      ) : (
        <>
          <span
            onDoubleClick={(e) => {
              if (!isSessionTab) return;
              e.stopPropagation();
              setDraft(title);
              setEditing(true);
            }}
            className="max-w-[180px] truncate font-medium"
          >
            {title}
          </span>
          {isSessionTab && (
            <button
              type="button"
              title="Rename session"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setDraft(title);
                setEditing(true);
              }}
              className="rounded p-0.5 text-slate-500 opacity-60 transition hover:bg-slate-700/70 hover:text-slate-100 group-hover:opacity-100"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
        </>
      )}
      <button
        type="button"
        title="Close tab"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          props.api.close();
        }}
        className="ml-0.5 rounded p-0.5 text-slate-500 transition hover:bg-slate-700/70 hover:text-slate-100"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

export function DesktopDockShell() {
  const { sessions, layouts, userIdentity, setSelectedSessionId, refreshAll } = useStudio();
  const [navTab, setNavTab] = useState<NavTab>('workspace');
  const [layoutStatus, setLayoutStatus] = useState<string | null>(null);
  const dockApiRef = useRef<DockviewApi | null>(null);

  // Automatically close Dockview tabs whose session has been deleted & sync renamed titles
  useEffect(() => {
    const dock = dockApiRef.current;
    if (!dock) return;
    const byId = new Map(sessions.map((s) => [s.id, s]));
    for (const panel of [...dock.panels]) {
      if (panel.id.startsWith('session_')) {
        const sid = panel.id.slice('session_'.length);
        const match = byId.get(sid);
        if (!match) {
          panel.api.close();
        } else if (panel.title !== match.title) {
          panel.api.setTitle(match.title);
        }
      }
    }
  }, [sessions]);

  const openSessionInDock = useCallback(
    (session: SessionMeta, splitRight = false) => {
      setNavTab('workspace');
      setSelectedSessionId(session.id);
      const dock = dockApiRef.current;
      if (!dock) return;

      const panelId = `session_${session.id}`;
      const existing = dock.getPanel(panelId);
      if (existing) {
        existing.api.setActive();
        return;
      }

      dock.addPanel({
        id: panelId,
        component: 'session',
        title: session.title,
        params: { sessionId: session.id },
        position:
          splitRight && dock.activePanel
            ? { referencePanel: dock.activePanel, direction: 'right' }
            : undefined,
      });
    },
    [setSelectedSessionId]
  );

  const openDiffPanel = useCallback((sessionId: string) => {
    const dock = dockApiRef.current;
    if (!dock) return;
    const id = `diff_${sessionId}`;
    const existing = dock.getPanel(id);
    if (existing) {
      existing.api.setActive();
      return;
    }
    dock.addPanel({
      id,
      component: 'diff',
      title: 'Diff Viewer',
      params: { sessionId },
      position: dock.activePanel
        ? { referencePanel: dock.activePanel, direction: 'right' }
        : undefined,
    });
  }, []);

  const openTerminalPanel = useCallback((hostId: string, cwd?: string | null) => {
    setNavTab('workspace');
    const dock = dockApiRef.current;
    if (!dock) return;
    dock.addPanel({
      id: `term_${hostId}_${Date.now()}`,
      component: 'terminal',
      title: `Terminal (${hostId})`,
      params: { hostId, cwd },
      position: dock.activePanel
        ? { referencePanel: dock.activePanel, direction: smartSplitDirection(dock) }
        : undefined,
    });
  }, []);

  const openPrInspectorPanel = useCallback((sessionId: string, link: SessionLink) => {
    const dock = dockApiRef.current;
    if (!dock) return;
    const id = `pr_${link.id}`;
    const existing = dock.getPanel(id);
    if (existing) {
      existing.api.setActive();
      return;
    }
    dock.addPanel({
      id,
      component: 'pr_inspector',
      title: `${link.kind === 'pr' ? 'PR' : 'Issue'} #${link.number}`,
      params: { sessionId, link },
      position: dock.activePanel
        ? { referencePanel: dock.activePanel, direction: smartSplitDirection(dock) }
        : undefined,
    });
  }, []);

  const components = useRef({
    session: (props: IDockviewPanelProps<{ sessionId: string }>) => (
      <SessionPane
        sessionId={props.params.sessionId}
        inDockTab
        onOpenDiff={openDiffPanel}
        onOpenTerminal={openTerminalPanel}
        onOpenPrInspector={openPrInspectorPanel}
      />
    ),
    diff: (props: IDockviewPanelProps<{ sessionId: string }>) => (
      <DiffViewerPane sessionId={props.params.sessionId} />
    ),
    terminal: (props: IDockviewPanelProps<{ hostId: string; cwd?: string | null }>) => (
      <TerminalPane hostId={props.params.hostId} cwd={props.params.cwd} />
    ),
    pr_inspector: (props: IDockviewPanelProps<{ sessionId: string; link?: SessionLink }>) => (
      <PrInspectorPane sessionId={props.params.sessionId} link={props.params.link} />
    ),
  }).current;

  const onReady = (event: DockviewReadyEvent) => {
    dockApiRef.current = event.api;
    const saved = layouts[0];
    if (saved && saved.dockviewJson && Object.keys(saved.dockviewJson).length > 0) {
      try {
        event.api.fromJSON(saved.dockviewJson as never);
        return;
      } catch {
        // Fallback to first session
      }
    }
    if (sessions[0]) {
      openSessionInDock(sessions[0], false);
    }
  };

  const handleSaveLayout = async () => {
    const dock = dockApiRef.current;
    if (!dock) return;
    const name = prompt('Layout preset name:', 'Default Split Layout');
    if (!name) return;
    await api.saveLayout({
      name,
      scope: 'global',
      dockviewJson: dock.toJSON() as unknown as Record<string, unknown>,
    });
    await refreshAll();
    setLayoutStatus(`Saved layout "${name}"`);
    setTimeout(() => setLayoutStatus(null), 2500);
  };

  // Allow dropping a session dragged from FolderTree directly onto the Dockview canvas
  const handleDropOnDock = (e: React.DragEvent) => {
    const sessionId = e.dataTransfer.getData('application/x-opencode-session');
    if (!sessionId) return;
    e.preventDefault();
    const session = sessions.find((s) => s.id === sessionId);
    if (session) {
      openSessionInDock(session, true);
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0b0e14] text-slate-100">
      {/* Left Icon Rail */}
      <nav className="flex w-13 shrink-0 flex-col items-center justify-between border-r border-slate-800/90 bg-[#090c12] py-3">
        <div className="flex flex-col items-center gap-2">
          <div
            title="OpenCode Studio"
            className="mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 via-purple-600 to-cyan-500 text-xs font-bold text-white shadow-lg"
          >
            OC
          </div>
          {(
            [
              ['workspace', LayoutGrid, 'Split Workspace'],
              ['hosts', Server, 'SSH Hosts'],
              ['automations', Zap, 'Automations'],
              ['plugins', Puzzle, 'Plugins'],
              ['settings', Settings, 'Settings & Ultra'],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              title={label}
              onClick={() => setNavTab(id)}
              className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                navTab === id
                  ? 'bg-blue-600/25 text-blue-300 ring-1 ring-blue-500/40'
                  : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
              }`}
            >
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </div>

        <button
          type="button"
          title="Open Local Terminal"
          onClick={() => openTerminalPanel('local')}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
        >
          <Terminal className="h-4 w-4" />
        </button>
      </nav>

      {/* Folder & Session Sidebar */}
      <aside className="w-72 shrink-0 border-r border-slate-800/80">
        <FolderTree
          isDesktop
          onOpenSession={(s) => openSessionInDock(s, false)}
          onSplitSession={(s) => openSessionInDock(s, true)}
        />
      </aside>

      {/* Main Content Area */}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* Top Desktop Bar */}
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-slate-800/80 bg-[#0f1420] px-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-200">OpenCode Studio</span>
            <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-purple-300">
              Google AI Ultra
            </span>
            <span className="text-[11px] text-slate-500">
              Drag any session from the sidebar into the workspace to split panels
            </span>
          </div>

          <div className="flex items-center gap-2">
            {layoutStatus && <span className="text-[11px] text-emerald-400">{layoutStatus}</span>}
            {navTab === 'workspace' && (
              <>
                {layouts.length > 0 && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const found = layouts.find((l) => l.id === e.target.value);
                      if (found && dockApiRef.current) {
                        dockApiRef.current.fromJSON(found.dockviewJson as never);
                      }
                    }}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300"
                  >
                    <option value="" disabled>
                      Load Layout...
                    </option>
                    {layouts.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => void handleSaveLayout()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  <Save className="h-3 w-3" />
                  Save Layout
                </button>
              </>
            )}
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
              {userIdentity.viaTailscale ? `Tailscale: ${userIdentity.userLogin}` : 'Local Dev'}
            </span>
          </div>
        </header>

        {/* Active View */}
        <div
          className="relative min-h-0 flex-1"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('application/x-opencode-session')) {
              e.preventDefault();
            }
          }}
          onDrop={handleDropOnDock}
        >
          <div className={navTab === 'workspace' ? 'h-full w-full' : 'hidden'}>
            <DockviewReact
              className="dockview-theme-studio h-full w-full"
              components={components}
              defaultTabComponent={StudioDockTab}
              onReady={onReady}
            />
          </div>
          {navTab === 'hosts' && (
            <HostsView onOpenTerminal={(hostId, cwd) => openTerminalPanel(hostId, cwd)} />
          )}
          {navTab === 'automations' && (
            <AutomationsView
              onOpenSession={(sessionId) => {
                const found = sessions.find((s) => s.id === sessionId);
                if (found) openSessionInDock(found, false);
              }}
            />
          )}
          {navTab === 'plugins' && <PluginsView />}
          {navTab === 'settings' && <SettingsView />}
        </div>
      </main>
    </div>
  );
}
