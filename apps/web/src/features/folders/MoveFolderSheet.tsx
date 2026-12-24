import React, { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Folder as FolderIcon, Inbox, Trash2 } from 'lucide-react';
import type { SessionMeta } from '@opencode-studio/shared';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface MoveFolderSheetProps {
  session: SessionMeta | null;
  onClose: () => void;
}

export function MoveFolderSheet({ session, onClose }: MoveFolderSheetProps) {
  const {
    folders,
    providersByHost,
    selectedSessionId,
    setSelectedSessionId,
    refreshFoldersAndSessions,
  } = useStudio();
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (session) setTitle(session.title);
  }, [session]);

  if (!session) return null;

  const allModels = (providersByHost[session.hostId] || providersByHost.local || []).flatMap(
    (p) => p.models
  );

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || trimmed === session.title) return;
    await api.updateSession(session.id, { title: trimmed });
    await refreshFoldersAndSessions();
    onClose();
  };

  const move = async (folderId: string | null) => {
    await api.updateSession(session.id, { folderId });
    await refreshFoldersAndSessions();
    onClose();
  };

  const toggleArchive = async () => {
    await api.updateSession(session.id, { archived: !session.archived });
    await refreshFoldersAndSessions();
    onClose();
  };

  const handleDelete = async () => {
    if (!confirm(`Permanently delete session "${session.title}"?`)) return;
    await api.deleteSession(session.id);
    if (selectedSessionId === session.id) setSelectedSessionId(null);
    await refreshFoldersAndSessions();
    onClose();
  };

  return (
    <Modal open={Boolean(session)} title={`Manage "${session.title}"`} onClose={onClose}>
      <div className="space-y-4">
        <form onSubmit={handleRename} className="space-y-1.5">
          <label className="block px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Session Name
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter session name..."
              className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-sm"
            />
            <button
              type="submit"
              disabled={!title.trim() || title.trim() === session.title}
              className="rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40"
            >
              Rename
            </button>
          </div>
        </form>

        {allModels.length > 0 && (
          <div className="space-y-1.5 border-t border-slate-800 pt-3">
            <label className="block px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Model
            </label>
            <select
              value={session.model || ''}
              onChange={async (e) => {
                await api.updateSession(session.id, { model: e.target.value || null });
                await refreshFoldersAndSessions();
              }}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-sm"
            >
              <option value="">OpenCode Default (Gemini Ultra)</option>
              {allModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1.5 border-t border-slate-800 pt-3">
          <div className="px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Move to Folder
          </div>
          <button
            type="button"
            onClick={() => void move(null)}
            className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition ${
              session.folderId === null
                ? 'bg-blue-500/20 text-blue-300'
                : 'text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Inbox className="h-4 w-4 text-slate-400" />
            <span>Inbox (Uncategorized)</span>
          </button>

          {folders.map((folder) => {
            const active = session.folderId === folder.id;
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => void move(folder.id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm transition ${
                  active ? 'bg-blue-500/20 text-blue-200' : 'text-slate-200 hover:bg-slate-800'
                }`}
              >
                <span
                  className="h-3 w-3 shrink-0 rounded-full"
                  style={{ backgroundColor: folder.color }}
                />
                <FolderIcon className="h-4 w-4 shrink-0" style={{ color: folder.color }} />
                <span className="truncate">{folder.name}</span>
              </button>
            );
          })}
        </div>

        <div className="space-y-1.5 border-t border-slate-800 pt-3">
          <button
            type="button"
            onClick={() => void toggleArchive()}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm text-amber-300 hover:bg-amber-500/15"
          >
            {session.archived ? (
              <ArchiveRestore className="h-4 w-4" />
            ) : (
              <Archive className="h-4 w-4" />
            )}
            <span>{session.archived ? 'Restore from Archive' : 'Archive Session'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleDelete()}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm text-rose-400 hover:bg-rose-500/15"
          >
            <Trash2 className="h-4 w-4" />
            <span>Delete Session Permanently</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
