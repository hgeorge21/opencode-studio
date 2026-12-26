import React, { useMemo, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  Archive,
  ArchiveRestore,
  BellRing,
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
  FolderPlus,
  GitPullRequest,
  Layers,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  Server,
  Trash2,
} from 'lucide-react';
import { resolveColorHex, type Folder, type SessionMeta } from '@opencode-studio/shared';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';
import { PrIssueBadges } from '../github/PrIssueBadges.tsx';
import { FolderModal } from './FolderModal.tsx';
import { MoveFolderSheet } from './MoveFolderSheet.tsx';
import { NewSessionModal } from './NewSessionModal.tsx';

type SmartFilter = 'all' | 'running' | 'approval' | 'pinned' | 'prs' | 'archived';

function compareIsoDesc(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    return tb - ta;
  }
  return b.localeCompare(a);
}

function compareSessionsByActivity(a: SessionMeta, b: SessionMeta): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return (
    compareIsoDesc(a.lastActivityAt, b.lastActivityAt) ||
    compareIsoDesc(a.createdAt, b.createdAt)
  );
}

interface FolderTreeProps {
  onOpenSession: (session: SessionMeta) => void;
  onSplitSession?: (session: SessionMeta) => void;
  isDesktop?: boolean;
}

export function FolderTree({ onOpenSession, onSplitSession, isDesktop = false }: FolderTreeProps) {
  const {
    folders,
    sessions,
    hosts,
    selectedSessionId,
    setSelectedSessionId,
    refreshFoldersAndSessions,
  } = useStudio();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<SmartFilter>('all');
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [defaultParentId, setDefaultParentId] = useState<string | null>(null);
  const [movingSession, setMovingSession] = useState<SessionMeta | null>(null);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionFolderId, setNewSessionFolderId] = useState<string | null>(null);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const hostMap = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const activeSessions = useMemo(() => sessions.filter((s) => !s.archived), [sessions]);
  const archivedCount = sessions.length - activeSessions.length;

  const attentionSessions = useMemo(
    () =>
      activeSessions
        .filter((s) => s.pendingApprovalCount > 0 || s.status === 'waiting_approval')
        .sort(
          (a, b) =>
            compareIsoDesc(a.lastActivityAt, b.lastActivityAt) ||
            compareIsoDesc(a.createdAt, b.createdAt)
        ),
    [activeSessions]
  );

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sessions
      .filter((s) => {
        if (filter === 'archived') {
          if (!s.archived) return false;
        } else {
          if (s.archived) return false;
          if (filter === 'running' && s.status !== 'running') return false;
          if (filter === 'approval' && s.pendingApprovalCount === 0 && s.status !== 'waiting_approval')
            return false;
          if (filter === 'pinned' && !s.pinned) return false;
          if (filter === 'prs' && s.links.length === 0) return false;
        }
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          (s.gitBranch || '').toLowerCase().includes(q) ||
          s.links.some((l) => l.title.toLowerCase().includes(q) || `#${l.number}` === q)
        );
      })
      .sort(compareSessionsByActivity);
  }, [sessions, search, filter]);

  const handleArchiveSession = async (s: SessionMeta) => {
    await api.updateSession(s.id, { archived: !s.archived });
    await refreshFoldersAndSessions();
  };

  const handleDeleteSession = async (s: SessionMeta) => {
    if (!confirm(`Permanently delete session "${s.title}"?`)) return;
    await api.deleteSession(s.id);
    if (selectedSessionId === s.id) setSelectedSessionId(null);
    await refreshFoldersAndSessions();
  };

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, Folder[]>();
    for (const f of folders) {
      const list = map.get(f.parentId) ?? [];
      list.push(f);
      map.set(f.parentId, list);
    }
    return map;
  }, [folders]);

  const sessionsByFolder = useMemo(() => {
    const map = new Map<string | null, SessionMeta[]>();
    for (const s of filteredSessions) {
      const list = map.get(s.folderId) ?? [];
      list.push(s);
      map.set(s.folderId, list);
    }
    // Sort each folder & Uncategorized by most recent interaction (pinned sessions stay on top)
    for (const list of map.values()) {
      list.sort(compareSessionsByActivity);
    }
    return map;
  }, [filteredSessions]);

  const handleCreateSession = (folderId: string | null = null) => {
    setNewSessionFolderId(folderId);
    setNewSessionOpen(true);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeData = active.data.current as { kind: 'session' | 'folder'; id: string } | undefined;
    const overData = over.data.current as { targetFolderId: string | null } | undefined;
    if (!activeData || !overData) return;

    if (activeData.kind === 'session') {
      await api.updateSession(activeData.id, { folderId: overData.targetFolderId });
      await refreshFoldersAndSessions();
    } else if (activeData.kind === 'folder' && activeData.id !== overData.targetFolderId) {
      try {
        await api.updateFolder(activeData.id, { parentId: overData.targetFolderId });
        await refreshFoldersAndSessions();
      } catch {
        // Ignore cycle attempts
      }
    }
  };

  const approvalCount = activeSessions.filter(
    (s) => s.status === 'waiting_approval' || s.pendingApprovalCount > 0
  ).length;

  return (
    <div className="flex h-full flex-col bg-[#0e131d] text-slate-200">
      {/* Top Action Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Sessions
          </span>
          <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
            {activeSessions.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="New Folder"
            onClick={() => {
              setEditingFolder(null);
              setDefaultParentId(null);
              setFolderModalOpen(true);
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <FolderPlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="New OpenCode Session"
            onClick={() => void handleCreateSession(null)}
            className="flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New
          </button>
        </div>
      </div>

      {/* Search & Smart Filters */}
      <div className="space-y-2 border-b border-slate-800/80 px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sessions, branches, #PR..."
            className="w-full rounded-lg border border-slate-800 bg-slate-900/90 py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-blue-500"
          />
        </div>
        <div className="flex flex-wrap gap-1">
          {(
            [
              ['all', 'All'],
              ['running', 'Running'],
              ['approval', `Approvals${approvalCount > 0 ? ` (${approvalCount})` : ''}`],
              ['pinned', 'Pinned'],
              ['prs', 'PRs'],
              ['archived', `Archived${archivedCount > 0 ? ` (${archivedCount})` : ''}`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                filter === id
                  ? 'bg-blue-500/20 text-blue-300 ring-1 ring-blue-500/40'
                  : 'bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Nested Color-Coded Folder Tree (or flat Archived list) */}
      <div className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-2 py-2">
        {filter === 'archived' ? (
          <div className="space-y-1">
            {filteredSessions.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-slate-500">
                No archived sessions.
              </p>
            ) : (
              filteredSessions.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  accentColor="#64748b"
                  hostName={hostMap.get(session.hostId)?.name || session.hostId}
                  selected={selectedSessionId === session.id}
                  isDesktop={isDesktop}
                  onOpen={() => onOpenSession(session)}
                  onSplit={onSplitSession ? () => onSplitSession(session) : undefined}
                  onMove={() => setMovingSession(session)}
                  onPin={async () => {
                    await api.updateSession(session.id, { pinned: !session.pinned });
                    await refreshFoldersAndSessions();
                  }}
                  onArchive={() => void handleArchiveSession(session)}
                  onDelete={() => void handleDeleteSession(session)}
                />
              ))
            )}
          </div>
        ) : (
        <DndContext sensors={sensors} onDragEnd={(e) => void handleDragEnd(e)}>
          {/* Pinned Needs Attention Section (Pending Questions & Approvals across all folders) */}
          {attentionSessions.length > 0 && (
            <div className="mb-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-1.5">
              <div className="mb-1 flex items-center gap-1.5 px-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                <BellRing className="h-3.5 w-3.5 animate-pulse" />
                <span>Needs Attention</span>
                <span className="rounded-full bg-amber-500/25 px-1.5 py-0.2 text-[10px] font-semibold text-amber-200">
                  {attentionSessions.length}
                </span>
              </div>
              <div className="space-y-1">
                {attentionSessions.map((session) => {
                  const folder = session.folderId ? folderMap.get(session.folderId) : null;
                  const folderColor = folder ? resolveColorHex(folder.color) : '#64748b';
                  const isSelected = selectedSessionId === session.id;
                  return (
                    <button
                      key={`attn-${session.id}`}
                      type="button"
                      onClick={() => onOpenSession(session)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                        isSelected
                          ? 'bg-amber-500/25 text-amber-100 ring-1 ring-amber-400/50'
                          : 'bg-slate-900/75 text-slate-100 hover:bg-slate-900'
                      }`}
                    >
                      <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{session.title}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                          <span className="inline-flex items-center gap-1 truncate">
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ backgroundColor: folderColor }}
                            />
                            <span className="truncate">{folder ? folder.name : 'Uncategorized'}</span>
                          </span>
                          <span>·</span>
                          <span className="truncate">
                            {hostMap.get(session.hostId)?.name || session.hostId}
                          </span>
                        </div>
                      </div>
                      {session.pendingApprovalCount > 0 && (
                        <span className="shrink-0 rounded-full bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                          {session.pendingApprovalCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top-level Folders */}
          <div className="space-y-1">
            {(childrenByParent.get(null) ?? []).map((folder) => (
              <FolderNode
                key={folder.id}
                folder={folder}
                depth={0}
                childrenByParent={childrenByParent}
                sessionsByFolder={sessionsByFolder}
                hostMap={hostMap}
                selectedSessionId={selectedSessionId}
                isDesktop={isDesktop}
                onOpenSession={onOpenSession}
                onSplitSession={onSplitSession}
                onCreateSubfolder={(parentId) => {
                  setEditingFolder(null);
                  setDefaultParentId(parentId);
                  setFolderModalOpen(true);
                }}
                onCreateSession={(folderId) => void handleCreateSession(folderId)}
                onEditFolder={(f) => {
                  setEditingFolder(f);
                  setFolderModalOpen(true);
                }}
                onDeleteFolder={async (f) => {
                  if (confirm(`Delete folder "${f.name}"? Sessions inside will move to Uncategorized.`)) {
                    await api.deleteFolder(f.id);
                    await refreshFoldersAndSessions();
                  }
                }}
                onToggleCollapse={async (f) => {
                  await api.updateFolder(f.id, { isCollapsed: !f.isCollapsed });
                  await refreshFoldersAndSessions();
                }}
                onMoveSession={(s) => setMovingSession(s)}
                onPinSession={async (s) => {
                  await api.updateSession(s.id, { pinned: !s.pinned });
                  await refreshFoldersAndSessions();
                }}
                onArchiveSession={handleArchiveSession}
                onDeleteSession={handleDeleteSession}
              />
            ))}
          </div>

          {/* Uncategorized Drop Zone */}
          <UncategorizedSection
            sessions={sessionsByFolder.get(null) ?? []}
            hostMap={hostMap}
            selectedSessionId={selectedSessionId}
            isDesktop={isDesktop}
            onOpenSession={onOpenSession}
            onSplitSession={onSplitSession}
            onMoveSession={(s) => setMovingSession(s)}
            onPinSession={async (s) => {
              await api.updateSession(s.id, { pinned: !s.pinned });
              await refreshFoldersAndSessions();
            }}
            onArchiveSession={handleArchiveSession}
            onDeleteSession={handleDeleteSession}
          />
        </DndContext>
        )}
      </div>

      <FolderModal
        open={folderModalOpen}
        editingFolder={editingFolder}
        defaultParentId={defaultParentId}
        onClose={() => setFolderModalOpen(false)}
      />

      <MoveFolderSheet session={movingSession} onClose={() => setMovingSession(null)} />

      <NewSessionModal
        open={newSessionOpen}
        defaultFolderId={newSessionFolderId}
        onClose={() => setNewSessionOpen(false)}
        onCreated={onOpenSession}
      />
    </div>
  );
}

interface FolderNodeProps {
  folder: Folder;
  depth: number;
  childrenByParent: Map<string | null, Folder[]>;
  sessionsByFolder: Map<string | null, SessionMeta[]>;
  hostMap: Map<string, { name: string; kind: string }>;
  selectedSessionId: string | null;
  isDesktop: boolean;
  onOpenSession: (s: SessionMeta) => void;
  onSplitSession?: (s: SessionMeta) => void;
  onCreateSubfolder: (parentId: string) => void;
  onCreateSession: (folderId: string) => void;
  onEditFolder: (f: Folder) => void;
  onDeleteFolder: (f: Folder) => Promise<void>;
  onToggleCollapse: (f: Folder) => Promise<void>;
  onMoveSession: (s: SessionMeta) => void;
  onPinSession: (s: SessionMeta) => Promise<void>;
  onArchiveSession: (s: SessionMeta) => Promise<void>;
  onDeleteSession: (s: SessionMeta) => Promise<void>;
}

function FolderNode(props: FolderNodeProps) {
  const { folder, depth, childrenByParent, sessionsByFolder } = props;
  const color = resolveColorHex(folder.color);
  const childFolders = childrenByParent.get(folder.id) ?? [];
  const childSessions = sessionsByFolder.get(folder.id) ?? [];

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop-folder-${folder.id}`,
    data: { targetFolderId: folder.id },
  });
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: `drag-folder-${folder.id}`,
    data: { kind: 'folder', id: folder.id },
  });

  return (
    <div ref={setDropRef} className={isDragging ? 'opacity-40' : ''}>
      <div
        ref={setDragRef}
        className={`group flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
          isOver ? 'bg-blue-500/20 ring-1 ring-blue-400' : 'hover:bg-slate-800/70'
        }`}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
      >
        <button
          type="button"
          onClick={() => void props.onToggleCollapse(folder)}
          className="text-slate-500 hover:text-slate-200"
        >
          {folder.isCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        <div
          {...attributes}
          {...listeners}
          className="flex min-w-0 flex-1 cursor-grab items-center gap-2 active:cursor-grabbing"
        >
          <FolderIcon className="h-3.5 w-3.5 shrink-0" style={{ color }} />
          <span className="truncate font-medium text-slate-200">{folder.name}</span>
          <span className="text-[10px] text-slate-500">{childSessions.length}</span>
        </div>

        <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
          <button
            type="button"
            title="New Session in Folder"
            onClick={() => props.onCreateSession(folder.id)}
            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="New Subfolder"
            onClick={() => props.onCreateSubfolder(folder.id)}
            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
          >
            <FolderPlus className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Edit Folder & Color"
            onClick={() => props.onEditFolder(folder)}
            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
          >
            <Pencil className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Delete Folder"
            onClick={() => void props.onDeleteFolder(folder)}
            className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {!folder.isCollapsed && (
        <div
          className="ml-3 border-l pl-1"
          style={{ borderColor: `${color}55` }}
        >
          {childFolders.map((sub) => (
            <FolderNode key={sub.id} {...props} folder={sub} depth={depth + 1} />
          ))}
          {childSessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              accentColor={color}
              hostName={props.hostMap.get(session.hostId)?.name || session.hostId}
              selected={props.selectedSessionId === session.id}
              isDesktop={props.isDesktop}
              onOpen={() => props.onOpenSession(session)}
              onSplit={props.onSplitSession ? () => props.onSplitSession!(session) : undefined}
              onMove={() => props.onMoveSession(session)}
              onPin={() => void props.onPinSession(session)}
              onArchive={() => void props.onArchiveSession(session)}
              onDelete={() => void props.onDeleteSession(session)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function UncategorizedSection({
  sessions,
  hostMap,
  selectedSessionId,
  isDesktop,
  onOpenSession,
  onSplitSession,
  onMoveSession,
  onPinSession,
  onArchiveSession,
  onDeleteSession,
}: {
  sessions: SessionMeta[];
  hostMap: Map<string, { name: string; kind: string }>;
  selectedSessionId: string | null;
  isDesktop: boolean;
  onOpenSession: (s: SessionMeta) => void;
  onSplitSession?: (s: SessionMeta) => void;
  onMoveSession: (s: SessionMeta) => void;
  onPinSession: (s: SessionMeta) => Promise<void>;
  onArchiveSession: (s: SessionMeta) => Promise<void>;
  onDeleteSession: (s: SessionMeta) => Promise<void>;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: 'drop-folder-uncategorized',
    data: { targetFolderId: null },
  });

  return (
    <div
      ref={setNodeRef}
      className={`mt-3 rounded-lg p-1.5 transition ${
        isOver ? 'bg-blue-500/15 ring-1 ring-blue-400' : ''
      }`}
    >
      <div className="mb-1 flex items-center gap-2 px-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        <Layers className="h-3.5 w-3.5" />
        <span>Uncategorized</span>
        <span className="text-[10px] font-normal">({sessions.length})</span>
      </div>
      {sessions.length === 0 ? (
        <p className="px-2 py-2 text-[11px] text-slate-500">
          Drop sessions here to remove from a folder, or click + New.
        </p>
      ) : (
        <div className="space-y-0.5">
          {sessions.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              accentColor="#64748b"
              hostName={hostMap.get(session.hostId)?.name || session.hostId}
              selected={selectedSessionId === session.id}
              isDesktop={isDesktop}
              onOpen={() => onOpenSession(session)}
              onSplit={onSplitSession ? () => onSplitSession(session) : undefined}
              onMove={() => onMoveSession(session)}
              onPin={() => void onPinSession(session)}
              onArchive={() => void onArchiveSession(session)}
              onDelete={() => void onDeleteSession(session)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SessionRow({
  session,
  accentColor,
  hostName,
  selected,
  isDesktop,
  onOpen,
  onSplit,
  onMove,
  onPin,
  onArchive,
  onDelete,
}: {
  session: SessionMeta;
  accentColor: string;
  hostName: string;
  selected: boolean;
  isDesktop: boolean;
  onOpen: () => void;
  onSplit?: () => void;
  onMove: () => void;
  onPin: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `drag-session-${session.id}`,
    data: { kind: 'session', id: session.id },
  });

  // Allow native HTML5 drag into Dockview split panes on PC web
  const handleNativeDragStart = (e: React.DragEvent) => {
    if (!isDesktop) return;
    e.dataTransfer.setData('application/x-opencode-session', session.id);
    e.dataTransfer.effectAllowed = 'copyMove';
  };

  return (
    <div
      ref={setNodeRef}
      draggable={isDesktop}
      onDragStart={handleNativeDragStart}
      onClick={onOpen}
      className={`group relative flex cursor-pointer flex-col gap-1 rounded-lg px-2.5 py-2 text-xs transition ${
        selected
          ? 'bg-slate-800/95 text-slate-100 ring-1 ring-slate-700'
          : 'text-slate-300 hover:bg-slate-800/50'
      } ${isDragging ? 'opacity-40' : ''}`}
      style={{ borderLeft: `3px solid ${session.colorOverride || accentColor}` }}
    >
      <div
        {...attributes}
        {...listeners}
        className="flex min-w-0 items-center gap-1.5"
      >
        {session.status === 'running' && (
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400" />
        )}
        {session.status === 'waiting_approval' && (
          <BellRing className="h-3.5 w-3.5 shrink-0 animate-bounce text-amber-400" />
        )}
        {session.pinned && (
          <Pin className="h-3 w-3 shrink-0 text-amber-400" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium" title={session.title}>
          {session.title}
        </span>
      </div>

      <div className="relative flex items-center justify-between gap-2 text-[10px] text-slate-500">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded bg-slate-900/90 px-1.5 py-0.5 text-slate-400">
            <Server className="h-2.5 w-2.5" />
            {hostName.replace(' (local)', '')}
          </span>
          {session.gitBranch && (
            <span className="truncate rounded bg-slate-900/80 px-1.5 py-0.5 font-mono text-slate-400">
              {session.gitBranch}
            </span>
          )}
        </div>

        <div
          className="flex shrink-0 items-center gap-0.5 opacity-80 sm:pointer-events-none sm:absolute sm:right-0 sm:top-1/2 sm:-translate-y-1/2 sm:rounded-md sm:bg-slate-800/95 sm:px-0.5 sm:opacity-0 sm:shadow-sm sm:ring-1 sm:ring-slate-700/80 sm:transition-opacity sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title={session.pinned ? 'Unpin' : 'Pin'}
            onClick={onPin}
            className={`rounded p-1 hover:bg-slate-700 ${
              session.pinned ? 'text-amber-400' : 'text-slate-400'
            }`}
          >
            <Pin className="h-3 w-3" />
          </button>
          {isDesktop && onSplit && (
            <button
              type="button"
              title="Open in Split Panel"
              onClick={onSplit}
              className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-blue-300"
            >
              <GitPullRequest className="h-3 w-3 rotate-90" />
            </button>
          )}
          <button
            type="button"
            title={session.archived ? 'Restore from Archive' : 'Archive Session'}
            onClick={onArchive}
            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-amber-300"
          >
            {session.archived ? (
              <ArchiveRestore className="h-3 w-3" />
            ) : (
              <Archive className="h-3 w-3" />
            )}
          </button>
          <button
            type="button"
            title="Delete Session"
            onClick={onDelete}
            className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
          >
            <Trash2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            title="Move to Folder / More"
            onClick={onMove}
            className="rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {session.links.length > 0 && <PrIssueBadges links={session.links} compact />}
    </div>
  );
}
