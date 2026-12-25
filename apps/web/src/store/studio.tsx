import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type {
  Automation,
  AutomationRun,
  Folder,
  Host,
  ProviderInfo,
  SessionMeta,
  StudioEvent,
  StudioPreferences,
  WorkspaceLayout,
} from '@opencode-studio/shared';
import { api, connectStudioEvents } from '../lib/api.ts';

interface StudioContextValue {
  loading: boolean;
  folders: Folder[];
  sessions: SessionMeta[];
  hosts: Host[];
  automations: Automation[];
  automationRuns: AutomationRun[];
  layouts: WorkspaceLayout[];
  providersByHost: Record<string, ProviderInfo[]>;
  githubStatus: { configured: boolean; user?: string; source?: string };
  userIdentity: { userLogin: string; userName: string; viaTailscale: boolean };
  preferences: StudioPreferences;
  updatePreferences: (patch: Partial<StudioPreferences>) => Promise<void>;
  selectedSessionId: string | null;
  setSelectedSessionId: (id: string | null) => void;
  lastEvent: StudioEvent | null;
  refreshAll: () => Promise<void>;
  refreshFoldersAndSessions: () => Promise<void>;
  refreshHosts: () => Promise<void>;
  refreshAutomations: () => Promise<void>;
  refreshProviders: (hostId: string) => Promise<void>;
}

const StudioContext = createContext<StudioContextValue | null>(null);

export function StudioProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [automationRuns, setAutomationRuns] = useState<AutomationRun[]>([]);
  const [layouts, setLayouts] = useState<WorkspaceLayout[]>([]);
  const [providersByHost, setProvidersByHost] = useState<Record<string, ProviderInfo[]>>({});
  const [githubStatus, setGithubStatus] = useState<{ configured: boolean; user?: string; source?: string }>({
    configured: false,
  });
  const [userIdentity, setUserIdentity] = useState({
    userLogin: 'local',
    userName: 'Local',
    viaTailscale: false,
  });
  const [preferences, setPreferences] = useState<StudioPreferences>({
    promptDeliveryMode: 'queue',
  });
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [lastEvent, setLastEvent] = useState<StudioEvent | null>(null);

  const refreshFoldersAndSessions = useCallback(async () => {
    const [fRes, sRes] = await Promise.all([api.listFolders(), api.listSessions(true)]);
    setFolders(fRes.folders);
    setSessions(sRes.sessions);
  }, []);

  const refreshHosts = useCallback(async () => {
    const hRes = await api.listHosts();
    setHosts(hRes.hosts);
  }, []);

  const refreshAutomations = useCallback(async () => {
    const aRes = await api.listAutomations();
    setAutomations(aRes.automations);
    setAutomationRuns(aRes.runs);
  }, []);

  const refreshProviders = useCallback(async (hostId: string) => {
    const pRes = await api.listHostProviders(hostId);
    setProvidersByHost((prev) => ({ ...prev, [hostId]: pRes.providers }));
  }, []);

  const updatePreferences = useCallback(async (patch: Partial<StudioPreferences>) => {
    setPreferences((prev) => ({ ...prev, ...patch }));
    const res = await api.updateSettings(patch);
    setPreferences(res.preferences);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [fRes, sRes, hRes, aRes, lRes, ghRes, meRes, pRes, prefRes] = await Promise.all([
        api.listFolders(),
        api.listSessions(true),
        api.listHosts(),
        api.listAutomations(),
        api.listLayouts(),
        api.getGitHubStatus(),
        api.getMe(),
        api.listHostProviders('local'),
        api.getSettings().catch(() => ({ preferences: { promptDeliveryMode: 'queue' as const } })),
      ]);
      setFolders(fRes.folders);
      setSessions(sRes.sessions);
      setHosts(hRes.hosts);
      setAutomations(aRes.automations);
      setAutomationRuns(aRes.runs);
      setLayouts(lRes.layouts);
      setGithubStatus(ghRes);
      setUserIdentity(meRes.auth);
      setProvidersByHost((prev) => ({ ...prev, local: pRes.providers }));
      setPreferences(prefRes.preferences);

      // Support deep-link from iPhone Push notification: /session/<id>
      const deepMatch = window.location.pathname.match(/^\/session\/([^/]+)/);
      if (deepMatch && deepMatch[1]) {
        setSelectedSessionId(deepMatch[1]);
      } else if (sRes.sessions.length > 0) {
        setSelectedSessionId((prev) => prev ?? sRes.sessions[0]!.id);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    return connectStudioEvents((event) => {
      setLastEvent(event);
      if (event.type === 'folder.changed' || event.type === 'session.changed' || event.type === 'link.updated') {
        void refreshFoldersAndSessions();
      } else if (event.type === 'host.status') {
        void refreshHosts();
      } else if (event.type === 'automation.run') {
        void refreshAutomations();
      } else if (event.type === 'settings.changed' && event.payload && typeof event.payload === 'object') {
        const next = event.payload as Partial<StudioPreferences>;
        if (next.promptDeliveryMode === 'queue' || next.promptDeliveryMode === 'steer') {
          setPreferences((prev) => ({ ...prev, promptDeliveryMode: next.promptDeliveryMode! }));
        }
      }
    });
  }, [refreshFoldersAndSessions, refreshHosts, refreshAutomations]);

  const value = useMemo<StudioContextValue>(
    () => ({
      loading,
      folders,
      sessions,
      hosts,
      automations,
      automationRuns,
      layouts,
      providersByHost,
      githubStatus,
      userIdentity,
      preferences,
      updatePreferences,
      selectedSessionId,
      setSelectedSessionId,
      lastEvent,
      refreshAll,
      refreshFoldersAndSessions,
      refreshHosts,
      refreshAutomations,
      refreshProviders,
    }),
    [
      loading,
      folders,
      sessions,
      hosts,
      automations,
      automationRuns,
      layouts,
      providersByHost,
      githubStatus,
      userIdentity,
      preferences,
      updatePreferences,
      selectedSessionId,
      lastEvent,
      refreshAll,
      refreshFoldersAndSessions,
      refreshHosts,
      refreshAutomations,
      refreshProviders,
    ]
  );

  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}

export function useStudio(): StudioContextValue {
  const ctx = useContext(StudioContext);
  if (!ctx) throw new Error('useStudio must be used within StudioProvider');
  return ctx;
}
