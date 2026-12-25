import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronLeft,
  Copy,
  FileDiff,
  FolderInput,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  MessagePart,
  PendingQuestion,
  PromptSkillAttachment,
  SessionLink,
  SessionMessage,
  SkillInfo,
} from '@opencode-studio/shared';
import { MarkdownRenderer } from '../../components/MarkdownRenderer.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';
import { MoveFolderSheet } from '../folders/MoveFolderSheet.tsx';
import { LinkPickerModal } from '../github/LinkPickerModal.tsx';
import { PrIssueBadges } from '../github/PrIssueBadges.tsx';
import { PromptComposer, type ComposerAttachment } from './PromptComposer.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { ToolActivityGroup } from './ToolActivityGroup.tsx';

interface SessionPaneProps {
  sessionId: string;
  isMobile?: boolean;
  keyboardOpen?: boolean;
  inDockTab?: boolean;
  onBack?: () => void;
  onOpenDiff?: (sessionId: string) => void;
  onOpenTerminal?: (hostId: string, cwd?: string | null) => void;
  onOpenPrInspector?: (sessionId: string, link: SessionLink) => void;
}

export function SessionPane({
  sessionId,
  isMobile = false,
  keyboardOpen = false,
  inDockTab = false,
  onBack,
  onOpenDiff,
  onOpenTerminal,
  onOpenPrInspector,
}: SessionPaneProps) {
  const {
    sessions,
    hosts,
    providersByHost,
    preferences,
    updatePreferences,
    lastEvent,
    selectedSessionId,
    setSelectedSessionId,
    refreshFoldersAndSessions,
    refreshProviders,
  } = useStudio();

  const session = sessions.find((s) => s.id === sessionId);
  const host = hosts.find((h) => h.id === session?.hostId);

  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingQuestions, setPendingQuestions] = useState<PendingQuestion[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [offline, setOffline] = useState(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<
    Array<{ id: string; text: string; attachments: ComposerAttachment[] }>
  >([]);
  const pendingOptimisticRef = useRef<Array<{ msg: SessionMessage; text: string; sentAt: number }>>([]);
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const needsInitialScrollRef = useRef(true);
  const forceScrollNextRef = useRef(false);
  const nearBottomRef = useRef(true);
  const hasLoadedOlderRef = useRef(false);
  const loadingOlderRef = useRef(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } else {
      endRef.current?.scrollIntoView({ behavior });
    }
  }, []);

  // Reset timeline state and arm initial auto-scroll whenever switching sessions
  useEffect(() => {
    needsInitialScrollRef.current = true;
    nearBottomRef.current = true;
    hasLoadedOlderRef.current = false;
    loadingOlderRef.current = false;
    pendingOptimisticRef.current = [];
    setMessages([]);
    setNextCursor(null);
    setHasMore(false);
    setLoadingOlder(false);
    setPendingQuestions([]);
    setQueuedMessages([]);
    setAttachments([]);
  }, [sessionId]);

  const loadMessages = useCallback(async () => {
    try {
      const res = await api.getMessages(sessionId);
      const now = Date.now();
      // Preserve optimistic user messages briefly until OpenCode persists them in /message
      const serverUserTexts = new Set(
        res.messages
          .filter((m) => m.role === 'user')
          .map((m) => m.parts.map((p) => p.text || '').join('').trim())
      );
      pendingOptimisticRef.current = pendingOptimisticRef.current.filter(
        (item) => now - item.sentAt < 20_000 && !serverUserTexts.has(item.text)
      );
      setMessages((prev) => {
        const latestIds = new Set(res.messages.map((m) => m.id));
        // Preserve any older history pages the user already scrolled back to load
        const preservedOlder = hasLoadedOlderRef.current
          ? prev.filter((m) => !m.id.startsWith('local_') && !latestIds.has(m.id))
          : [];
        const combined = [...preservedOlder, ...res.messages];
        combined.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return [...combined, ...pendingOptimisticRef.current.map((item) => item.msg)];
      });
      if (!hasLoadedOlderRef.current) {
        setNextCursor(res.nextCursor ?? null);
        setHasMore(Boolean(res.hasMore && res.nextCursor));
      }
      setPendingQuestions(res.questions ?? []);
      setOffline(res.offline);
      setOfflineError(res.error || null);
    } catch (err) {
      setOffline(true);
      setOfflineError((err as Error).message);
    }
  }, [sessionId]);

  const loadOlderMessages = useCallback(async () => {
    if (!nextCursor || !hasMore || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    const el = scrollContainerRef.current;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;
    try {
      const res = await api.getMessages(sessionId, { cursor: nextCursor, limit: 200 });
      hasLoadedOlderRef.current = true;
      let addedCount = 0;
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const olderNew = res.messages.filter((m) => !existingIds.has(m.id));
        addedCount = olderNew.length;
        if (olderNew.length === 0) return prev;
        const optimistic = prev.filter((m) => m.id.startsWith('local_'));
        const persisted = [...olderNew, ...prev.filter((m) => !m.id.startsWith('local_'))];
        persisted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return [...persisted, ...optimistic];
      });
      const next = res.nextCursor ?? null;
      const more = Boolean(res.hasMore && next && addedCount > 0);
      setNextCursor(more ? next : null);
      setHasMore(more);

      if (el && addedCount > 0) {
        requestAnimationFrame(() => {
          const delta = el.scrollHeight - prevScrollHeight;
          if (delta > 0) {
            el.scrollTop = prevScrollTop + delta;
          }
        });
      }
    } catch {
      // Keep current state; user can retry clicking Load older messages
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [sessionId, nextCursor, hasMore]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages, host?.status]);

  useEffect(() => {
    if (session?.hostId && !providersByHost[session.hostId]) {
      void refreshProviders(session.hostId);
    }
  }, [session?.hostId, providersByHost, refreshProviders]);

  useEffect(() => {
    let cancelled = false;
    api
      .listSessionSkills(sessionId)
      .then((res) => {
        if (!cancelled) setSkills(res.skills);
      })
      .catch(() => {
        if (!cancelled) setSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, session?.hostId, session?.workspacePath, host?.status]);

  // Refresh messages whenever SSE signals updates for this session
  useEffect(() => {
    if (!lastEvent) return;
    if (lastEvent.type === 'session.message' || lastEvent.type === 'session.approval') {
      const payload = lastEvent.payload as { sessionMetaId?: string } | undefined;
      if (payload?.sessionMetaId === sessionId) {
        void loadMessages();
      }
    }
  }, [lastEvent, sessionId, loadMessages]);

  // Safety-net polling while session is running so replies always appear promptly
  useEffect(() => {
    if (session?.status !== 'running') return;
    const timer = setInterval(() => {
      void loadMessages();
    }, 1500);
    return () => clearInterval(timer);
  }, [session?.status, loadMessages]);

  const lastMessageSignature = useMemo(() => {
    const last = messages[messages.length - 1];
    if (!last) return '';
    return `${last.id}:${last.parts.length}:${last.parts.reduce((sum, p) => sum + (p.text?.length ?? 0), 0)}`;
  }, [messages]);

  useEffect(() => {
    if (messages.length === 0 && pendingQuestions.length === 0) return;

    if (needsInitialScrollRef.current) {
      needsInitialScrollRef.current = false;
      nearBottomRef.current = true;
      let raf2: number | null = null;
      const raf1 = requestAnimationFrame(() => {
        scrollToBottom('auto');
        raf2 = requestAnimationFrame(() => scrollToBottom('auto'));
      });
      const timer = window.setTimeout(() => scrollToBottom('auto'), 120);
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2 !== null) cancelAnimationFrame(raf2);
        window.clearTimeout(timer);
      };
    }

    if (forceScrollNextRef.current || nearBottomRef.current) {
      forceScrollNextRef.current = false;
      const raf = requestAnimationFrame(() => scrollToBottom('smooth'));
      return () => cancelAnimationFrame(raf);
    }
  }, [messages.length, pendingQuestions.length, lastMessageSignature, scrollToBottom]);

  useEffect(() => {
    if (!isMobile || !keyboardOpen) return;
    const raf = requestAnimationFrame(() => {
      scrollToBottom('auto');
    });
    return () => cancelAnimationFrame(raf);
  }, [isMobile, keyboardOpen, scrollToBottom]);

  const mergedMessages = useMemo(() => {
    const result: Array<SessionMessage & { visibleParts: MessagePart[] }> = [];
    for (const msg of messages) {
      const visibleParts = msg.parts.filter((p) => p.type !== 'reasoning');
      if (visibleParts.length === 0) continue;

      const prev = result[result.length - 1];
      // Merge consecutive assistant tool-calling turns into one cohesive turn
      if (msg.role === 'assistant' && prev && prev.role === 'assistant') {
        prev.visibleParts = [...prev.visibleParts, ...visibleParts];
        prev.createdAt = msg.createdAt;
        if (msg.model) prev.model = msg.model;
      } else {
        result.push({ ...msg, visibleParts: [...visibleParts] });
      }
    }
    return result;
  }, [messages]);

  const allModels = useMemo(() => {
    const providers = providersByHost[session?.hostId || 'local'] || providersByHost.local || [];
    return providers.flatMap((p) =>
      p.models.map((m) => ({
        ...m,
        authMethod: p.authMethod,
        providerName: p.name,
      }))
    );
  }, [providersByHost, session?.hostId]);

  const dispatchPromptNow = useCallback(
    async (
      text: string,
      files: ComposerAttachment[] = [],
      delivery?: 'queue' | 'steer'
    ) => {
      if (!session) return;
      setSending(true);
      setError(null);

      const safeText = text.trim();
      const parts: MessagePart[] = [];
      if (safeText) {
        parts.push({ id: 'p0', type: 'text', text: safeText });
      }
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i]!;
        parts.push({
          id: `img_${i}`,
          type: 'image',
          imageUrl: f.dataUrl,
          mime: f.mime,
          fileName: f.name,
        });
      }

      const optimistic: SessionMessage = {
        id: `local_${Date.now()}`,
        sessionId: session.id,
        role: 'user',
        createdAt: new Date().toISOString(),
        parts,
      };
      pendingOptimisticRef.current = [
        ...pendingOptimisticRef.current,
        { msg: optimistic, text: safeText || 'See attached image.', sentAt: Date.now() },
      ];
      forceScrollNextRef.current = true;
      setMessages((prev) => [...prev, optimistic]);

      try {
        const skillAttachments: PromptSkillAttachment[] = [];
        if (safeText && skills.length > 0) {
          const byId = new Map(skills.map((s) => [s.id.toLowerCase(), s]));
          const seenIds = new Set<string>();
          const re = /(^|\s)(\/([A-Za-z0-9_.:-]+))(?=\s|$)/g;
          for (const match of safeText.matchAll(re)) {
            const lead = match[1] || '';
            const token = match[2] || '';
            const idLower = (match[3] || '').toLowerCase();
            const matchedSkill = byId.get(idLower);
            if (matchedSkill && !seenIds.has(matchedSkill.id)) {
              seenIds.add(matchedSkill.id);
              const start = (match.index ?? 0) + lead.length;
              skillAttachments.push({
                id: matchedSkill.id,
                name: matchedSkill.name,
                mention: {
                  start,
                  end: start + token.length,
                  text: token,
                },
              });
            }
          }
        }

        await api.sendPrompt(
          session.id,
          safeText,
          session.model || undefined,
          files.map(({ name, mime, dataUrl }) => ({ name, mime, dataUrl })),
          delivery,
          skillAttachments
        );
        setTimeout(() => void loadMessages(), 700);
      } catch (err) {
        // Remove failed optimistic bubble and restore prompt/attachments so user never loses content
        pendingOptimisticRef.current = pendingOptimisticRef.current.filter(
          (item) => item.msg.id !== optimistic.id
        );
        setMessages((prev) => prev.filter((m) => m.id !== optimistic.id));
        if (safeText) setPrompt((curr) => curr || safeText);
        if (files.length > 0) setAttachments((curr) => (curr.length > 0 ? curr : files));
        setError((err as Error).message);
      } finally {
        setSending(false);
      }
    },
    [session, loadMessages, skills]
  );

  // Automatically send the next queued message as soon as OpenCode finishes the current run
  useEffect(() => {
    if (!session || session.status === 'running' || sending || queuedMessages.length === 0) {
      return;
    }
    const [next, ...rest] = queuedMessages;
    if (!next) return;
    setQueuedMessages(rest);
    void dispatchPromptNow(next.text, next.attachments, 'queue');
  }, [session, sending, queuedMessages, dispatchPromptNow]);

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-500">
        Select or create an OpenCode session to get started.
      </div>
    );
  }

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = prompt.trim();
    if ((!text && attachments.length === 0) || sending) return;
    const filesToSend = attachments;
    setPrompt('');
    setAttachments([]);

    if (session.status === 'running') {
      if (preferences.promptDeliveryMode === 'steer') {
        await dispatchPromptNow(text, filesToSend, 'steer');
        return;
      }
      setQueuedMessages((prev) => [
        ...prev,
        { id: `q_${Date.now()}`, text, attachments: filesToSend },
      ]);
      return;
    }

    await dispatchPromptNow(text, filesToSend, preferences.promptDeliveryMode);
  };

  const handleSendQueuedNow = (id: string) => {
    const target = queuedMessages.find((item) => item.id === id);
    if (!target || sending) return;
    setQueuedMessages((prev) => prev.filter((item) => item.id !== id));
    void dispatchPromptNow(target.text, target.attachments, 'steer');
  };

  const handlePermission = async (permissionId: string, response: 'once' | 'always' | 'reject') => {
    try {
      await api.respondPermission(session.id, permissionId, response);
      await Promise.all([loadMessages(), refreshFoldersAndSessions()]);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRename = async () => {
    const trimmed = draftTitle.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === session.title) return;
    await api.updateSession(session.id, { title: trimmed });
    await refreshFoldersAndSessions();
  };

  const isUltra = !session.model || session.model.includes('ultra') || session.model.includes('google-ai-plan') || session.providerTier === 'google_ai_ultra';

  return (
    <div className="flex h-full w-full min-w-0 max-w-full flex-col overflow-x-hidden bg-[#0d111a] text-slate-100">
      {/* Session Header — sleek single-bar on iPhone PWA, full toolbar on PC */}
      {isMobile ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#101521] px-2 py-2">
          <button
            type="button"
            onClick={onBack}
            className="flex shrink-0 items-center gap-0.5 rounded-lg px-1.5 py-1 text-xs font-medium text-blue-400 active:bg-slate-800"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Folders</span>
          </button>

          <button
            type="button"
            onClick={() => setMoveOpen(true)}
            className="flex min-w-0 flex-1 flex-col items-center text-center"
          >
            <span className="max-w-full truncate text-[13px] font-semibold text-slate-100">
              {session.title}
            </span>
            <span className="flex items-center gap-1 text-[10px] text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-purple-400" />
              {session.model ? session.model.split('/').pop() : 'Gemini Ultra'} ·{' '}
              {(host?.name || session.hostId).replace(' (local)', '')}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              title="Link PR / Issue"
              onClick={() => setLinkModalOpen(true)}
              className="rounded-lg p-1.5 text-slate-300 active:bg-slate-800"
            >
              <Link2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Session Actions"
              onClick={() => setMoveOpen(true)}
              className="rounded-lg p-1.5 text-slate-300 active:bg-slate-800"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-[#101521] px-3 py-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {!inDockTab &&
            (editingTitle ? (
              <input
                type="text"
                autoFocus
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={() => void handleRename()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleRename();
                  } else if (e.key === 'Escape') {
                    setEditingTitle(false);
                  }
                }}
                className="min-w-[140px] max-w-xs rounded-md border border-blue-500 bg-slate-900 px-2 py-0.5 text-xs font-semibold text-slate-100 outline-none"
              />
            ) : (
              <button
                type="button"
                title="Click to rename session"
                onClick={() => {
                  setDraftTitle(session.title);
                  setEditingTitle(true);
                }}
                className="group inline-flex min-w-0 items-center gap-1.5 text-left"
              >
                <h2 className="truncate text-sm font-semibold text-slate-100 group-hover:text-blue-300">
                  {session.title}
                </h2>
                <Pencil className="h-3 w-3 shrink-0 text-slate-500 opacity-60 transition group-hover:opacity-100" />
              </button>
            ))}
          <span
            title={
              isUltra
                ? 'Google AI Ultra pooled 3P allowance (Unpaid Services Terms)'
                : 'Gemini API Key / Custom Provider'
            }
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              isUltra
                ? 'bg-purple-500/20 text-purple-300 ring-1 ring-purple-500/40'
                : 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/35'
            }`}
          >
            <Sparkles className="h-2.5 w-2.5" />
            {isUltra ? 'Gemini Ultra' : 'API'}
          </span>
          <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {host?.name || session.hostId}
          </span>
          {session.workspacePath && (
            <span className="max-w-[200px] truncate font-mono text-[10px] text-slate-500">
              {session.workspacePath}
            </span>
          )}
          {session.links.length > 0 && (
            <PrIssueBadges
              links={session.links}
              onSelectLink={(lnk) => onOpenPrInspector?.(session.id, lnk)}
            />
          )}
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            title="Link GitHub PR / Issue"
            onClick={() => setLinkModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">PR/Issue</span>
          </button>

          <button
            type="button"
            title="Move to Folder"
            onClick={() => setMoveOpen(true)}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
          >
            <FolderInput className="h-3.5 w-3.5" />
          </button>

          {onOpenDiff && (
            <button
              type="button"
              title="Open Diff Viewer"
              onClick={() => onOpenDiff(session.id)}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            >
              <FileDiff className="h-3.5 w-3.5" />
            </button>
          )}

          {onOpenTerminal && (
            <button
              type="button"
              title="Open Host Terminal"
              onClick={() => onOpenTerminal(session.hostId, session.workspacePath)}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            >
              <Terminal className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            title={session.archived ? 'Restore from Archive' : 'Archive Session'}
            onClick={async () => {
              await api.updateSession(session.id, { archived: !session.archived });
              await refreshFoldersAndSessions();
            }}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-amber-500/20 hover:text-amber-300"
          >
            {session.archived ? (
              <ArchiveRestore className="h-3.5 w-3.5" />
            ) : (
              <Archive className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            title="Delete Session"
            onClick={async () => {
              if (!confirm(`Permanently delete session "${session.title}"?`)) return;
              await api.deleteSession(session.id);
              if (selectedSessionId === session.id) setSelectedSessionId(null);
              await refreshFoldersAndSessions();
            }}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      )}

      {/* Offline Banner */}
      {offline && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <div className="min-w-0 flex-1">
            OpenCode server on <strong>{host?.name || session.hostId}</strong> is not connected yet.
            {offlineError && (
              <div className="mt-0.5 font-mono text-[11px] text-amber-300/90">{offlineError}</div>
            )}
          </div>
          <button
            type="button"
            onClick={async () => {
              await api.connectHost(session.hostId).catch(() => {});
              await loadMessages();
            }}
            className="shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30"
          >
            Reconnect
          </button>
        </div>
      )}

      {/* Messages Timeline */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
          if (!needsInitialScrollRef.current && hasMore && !loadingOlder && el.scrollTop < 120) {
            void loadOlderMessages();
          }
        }}
        className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-4 sm:px-6"
      >
        <div className="mx-auto w-full min-w-0 max-w-3xl space-y-5">
        {hasMore && (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={loadingOlder}
              onClick={() => void loadOlderMessages()}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-900/80 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white disabled:opacity-60"
            >
              {loadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{loadingOlder ? 'Loading older messages...' : 'Load older messages'}</span>
            </button>
          </div>
        )}
        {messages.length === 0 ? (
          <div className="mx-auto mt-12 max-w-md rounded-2xl border border-slate-800/90 bg-slate-900/50 p-5 text-center">
            <Sparkles className="mx-auto mb-2 h-6 w-6 text-purple-400" />
            <h3 className="text-sm font-semibold text-slate-200">Ready on {host?.name || session.hostId}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Ask OpenCode to inspect your repo, link a GitHub PR/Issue above, or drag another session
              onto this pane edge on PC to split your workspace.
            </p>
          </div>
        ) : (
          mergedMessages.map((msg) => {
            // Group contiguous non-approval tool calls into a single collapsed ToolActivityGroup
            const segments: Array<
              | { kind: 'tools'; key: string; tools: MessagePart[] }
              | { kind: 'part'; part: MessagePart }
            > = [];

            for (const part of msg.visibleParts) {
              const needsApproval = Boolean(
                part.type === 'tool' && part.toolState === 'approval_required' && part.permissionId
              );
              if (part.type === 'tool' && !needsApproval) {
                const lastSeg = segments[segments.length - 1];
                if (lastSeg && lastSeg.kind === 'tools') {
                  lastSeg.tools.push(part);
                } else {
                  segments.push({ kind: 'tools', key: `grp_${part.id}`, tools: [part] });
                }
              } else {
                segments.push({ kind: 'part', part });
              }
            }

            const userFullText =
              msg.role === 'user'
                ? msg.visibleParts
                    .map((p) => p.text || '')
                    .filter(Boolean)
                    .join('\n')
                : '';

            return (
            <div
              key={msg.id}
              className={`group/msg flex min-w-0 max-w-full flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={
                  msg.role === 'user'
                    ? 'min-w-0 max-w-[85%] space-y-2 break-words [overflow-wrap:anywhere] rounded-2xl bg-blue-600/20 px-3.5 py-2 text-[13.5px] leading-6 text-slate-100 sm:max-w-[75%]'
                    : 'w-full min-w-0 max-w-full space-y-2.5 py-1 text-slate-200'
                }
              >
                {segments.map((seg) => {
                  if (seg.kind === 'tools') {
                    return <ToolActivityGroup key={seg.key} tools={seg.tools} />;
                  }

                  const part = seg.part;
                  if (part.type === 'tool') {
                    const needsApproval = Boolean(part.toolState === 'approval_required' && part.permissionId);
                    return (
                      <div
                        key={part.id}
                        className="rounded-xl border border-amber-500/60 bg-amber-500/10 px-3 py-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-mono text-amber-300">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            <span>{part.toolName}</span>
                          </div>
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] uppercase text-amber-200">
                            Approval Needed
                          </span>
                        </div>
                        {part.toolInput !== undefined && (
                          <pre className="mt-2 max-h-40 overflow-auto rounded-lg bg-black/40 p-2 font-mono text-[11px] text-slate-300">
                            {typeof part.toolInput === 'string'
                              ? part.toolInput
                              : JSON.stringify(part.toolInput, null, 2)}
                          </pre>
                        )}
                        {needsApproval && part.permissionId && (
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handlePermission(part.permissionId!, 'once')}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Approve Once
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePermission(part.permissionId!, 'always')}
                              className="rounded-lg bg-blue-600/30 px-3 py-1.5 text-xs font-medium text-blue-200 ring-1 ring-blue-500/40 hover:bg-blue-600/40"
                            >
                              Always Allow
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePermission(part.permissionId!, 'reject')}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600/25 px-3 py-1.5 text-xs font-medium text-rose-200 ring-1 ring-rose-500/40 hover:bg-rose-600/40"
                            >
                              <X className="h-3.5 w-3.5" />
                              Deny
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (part.type === 'image' && part.imageUrl) {
                    return (
                      <a
                        key={part.id}
                        href={part.imageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="block"
                      >
                        <img
                          src={part.imageUrl}
                          alt={part.fileName || 'Attached image'}
                          className="max-h-64 max-w-full rounded-xl border border-slate-700/70 bg-black/30 object-contain"
                        />
                      </a>
                    );
                  }

                  return msg.role === 'user' ? (
                    <div
                      key={part.id}
                      className="whitespace-pre-wrap break-words"
                    >
                      {part.text}
                    </div>
                  ) : (
                    <MarkdownRenderer key={part.id} content={part.text || ''} />
                  );
                })}
              </div>
              <div className="mt-1 flex items-center gap-1.5 px-1 text-[10px] text-slate-500">
                <span>
                  {msg.role === 'user' ? 'You' : msg.model || 'OpenCode'} ·{' '}
                  {new Date(msg.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                {msg.role === 'user' && userFullText && (
                  <button
                    type="button"
                    title={copiedMsgId === msg.id ? 'Copied' : 'Copy message'}
                    onClick={() => {
                      void navigator.clipboard.writeText(userFullText);
                      setCopiedMsgId(msg.id);
                      setTimeout(
                        () => setCopiedMsgId((prev) => (prev === msg.id ? null : prev)),
                        1600
                      );
                    }}
                    className="rounded p-0.5 text-slate-500 opacity-0 transition hover:bg-slate-800 hover:text-slate-200 group-hover/msg:opacity-100 focus:opacity-100"
                  >
                    {copiedMsgId === msg.id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                )}
              </div>
            </div>
            );
          })
        )}
        {pendingQuestions.map((q) => (
          <QuestionCard
            key={q.id}
            question={q}
            onReply={async (requestId, payload) => {
              await api.replyQuestion(session.id, requestId, payload);
              setPendingQuestions((prev) => prev.filter((item) => item.id !== requestId));
              setTimeout(() => void loadMessages(), 500);
            }}
            onReject={async (requestId, source) => {
              await api.rejectQuestion(session.id, requestId, source);
              setPendingQuestions((prev) => prev.filter((item) => item.id !== requestId));
              setTimeout(() => void loadMessages(), 500);
            }}
          />
        ))}
        <div ref={endRef} />
        </div>
      </div>

      {/* Floating Rounded Composer Pill */}
      <PromptComposer
        value={prompt}
        onChange={setPrompt}
        onSend={() => void handleSend()}
        onAbort={() => void api.abortSession(session.id)}
        onQuickAttach={() => setLinkModalOpen(true)}
        attachments={attachments}
        onAddAttachments={(items) => setAttachments((prev) => [...prev, ...items])}
        onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
        models={allModels}
        skills={skills}
        selectedModel={session.model || ''}
        onSelectModel={async (modelId) => {
          await api.updateSession(session.id, { model: modelId });
          await refreshFoldersAndSessions();
        }}
        running={session.status === 'running'}
        sending={sending}
        deliveryMode={preferences.promptDeliveryMode}
        onChangeDeliveryMode={(mode) => void updatePreferences({ promptDeliveryMode: mode })}
        queuedMessages={queuedMessages.map((q) => ({
          id: q.id,
          text: q.text,
          attachmentCount: q.attachments.length,
        }))}
        onCancelQueued={(id) =>
          setQueuedMessages((prev) => prev.filter((item) => item.id !== id))
        }
        onSendQueuedNow={handleSendQueuedNow}
        isMobile={isMobile}
        error={error}
      />

      <LinkPickerModal
        open={linkModalOpen}
        sessionId={session.id}
        onClose={() => setLinkModalOpen(false)}
      />
      <MoveFolderSheet
        session={moveOpen ? session : null}
        onClose={() => setMoveOpen(false)}
      />
    </div>
  );
}
