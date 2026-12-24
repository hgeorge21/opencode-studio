import React, { useEffect, useState } from 'react';
import { DEFAULT_FOLDER_COLOR, type Folder } from '@opencode-studio/shared';
import { ColorPicker } from '../../components/ColorPicker.tsx';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface FolderModalProps {
  open: boolean;
  editingFolder?: Folder | null;
  defaultParentId?: string | null;
  onClose: () => void;
}

export function FolderModal({
  open,
  editingFolder,
  defaultParentId = null,
  onClose,
}: FolderModalProps) {
  const { folders, hosts, providersByHost, refreshFoldersAndSessions } = useStudio();
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<string>('');
  const [color, setColor] = useState(DEFAULT_FOLDER_COLOR);
  const [inheritColor, setInheritColor] = useState(true);
  const [defaultHostId, setDefaultHostId] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingFolder) {
      setName(editingFolder.name);
      setParentId(editingFolder.parentId || '');
      setColor(editingFolder.color);
      setInheritColor(editingFolder.inheritColor);
      setDefaultHostId(editingFolder.defaultHostId || '');
      setDefaultModel(editingFolder.defaultModel || '');
    } else {
      setName('');
      setParentId(defaultParentId || '');
      const parent = folders.find((f) => f.id === defaultParentId);
      setColor(parent?.inheritColor ? parent.color : DEFAULT_FOLDER_COLOR);
      setInheritColor(true);
      setDefaultHostId(parent?.defaultHostId || '');
      setDefaultModel(parent?.defaultModel || '');
    }
  }, [open, editingFolder, defaultParentId, folders]);

  const allModels = (providersByHost[defaultHostId || 'local'] || providersByHost.local || []).flatMap(
    (p) => p.models
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      if (editingFolder) {
        await api.updateFolder(editingFolder.id, {
          name: name.trim(),
          parentId: parentId || null,
          color,
          inheritColor,
          defaultHostId: defaultHostId || null,
          defaultModel: defaultModel || null,
        });
      } else {
        await api.createFolder({
          name: name.trim(),
          parentId: parentId || null,
          color,
          icon: 'folder',
          inheritColor,
          defaultHostId: defaultHostId || null,
          defaultModel: defaultModel || null,
        });
      }
      await refreshFoldersAndSessions();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title={editingFolder ? 'Edit Folder' : 'New Folder'} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-300">Folder Name</label>
          <input
            type="text"
            required
            autoFocus
            placeholder="e.g., Backend / API Refactor"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-300">Parent Folder</label>
          <select
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
          >
            <option value="">None (Top-level)</option>
            {folders
              .filter((f) => f.id !== editingFolder?.id)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-300">Folder Color</label>
          <ColorPicker value={color} onChange={setColor} />
          <label className="mt-2 flex items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={inheritColor}
              onChange={(e) => setInheritColor(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900"
            />
            Inherit color accent for new subfolders & session tabs
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Default Host</label>
            <select
              value={defaultHostId}
              onChange={(e) => setDefaultHostId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
            >
              <option value="">Any / Local</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">Default Model</label>
            <select
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500"
            >
              <option value="">Inherit OpenCode Default</option>
              {allModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {saving ? 'Saving...' : editingFolder ? 'Save Folder' : 'Create Folder'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
