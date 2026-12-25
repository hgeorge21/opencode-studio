import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  ImagePlus,
  Mic,
  MicOff,
  Plus,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type { PromptAttachment, PromptDeliveryMode, SkillInfo } from '@opencode-studio/shared';

export interface ComposerAttachment extends PromptAttachment {
  id: string;
}

export interface ComposerModelOption {
  id: string;
  name: string;
  providerName?: string;
}

interface PromptComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onAbort: () => void;
  onQuickAttach?: () => void;
  attachments?: ComposerAttachment[];
  onAddAttachments?: (items: ComposerAttachment[]) => void;
  onRemoveAttachment?: (id: string) => void;
  models: ComposerModelOption[];
  skills?: SkillInfo[];
  selectedModel: string;
  onSelectModel: (modelId: string | null) => void;
  running: boolean;
  sending: boolean;
  deliveryMode?: PromptDeliveryMode;
  onChangeDeliveryMode?: (mode: PromptDeliveryMode) => void;
  queuedMessages?: Array<{ id: string; text: string; attachmentCount?: number }>;
  onCancelQueued?: (id: string) => void;
  onSendQueuedNow?: (id: string) => void;
  isMobile?: boolean;
  error?: string | null;
}

function readImageFile(file: File, index: number): Promise<ComposerAttachment | null> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/')) {
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl.startsWith('data:')) {
        resolve(null);
        return;
      }
      const ext = file.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
      resolve({
        id: `img_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
        name: file.name || `pasted-image.${ext}`,
        mime: file.type,
        dataUrl,
      });
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function GeminiStarIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="gemini-spark" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="50%" stopColor="#c084fc" />
          <stop offset="100%" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <path
        fill="url(#gemini-spark)"
        d="M12 2C12.7 7.1 16.9 11.3 22 12C16.9 12.7 12.7 16.9 12 22C11.3 16.9 7.1 12.7 2 12C7.1 11.3 11.3 7.1 12 2Z"
      />
    </svg>
  );
}

export function PromptComposer({
  value,
  onChange,
  onSend,
  onAbort,
  onQuickAttach,
  attachments = [],
  onAddAttachments,
  onRemoveAttachment,
  models,
  skills = [],
  selectedModel,
  onSelectModel,
  running,
  sending,
  deliveryMode = 'queue',
  onChangeDeliveryMode,
  queuedMessages = [],
  onCancelQueued,
  onSendQueuedNow,
  isMobile = false,
  error,
}: PromptComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [listening, setListening] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [draggingImages, setDraggingImages] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [activeSkillIndex, setActiveSkillIndex] = useState(0);
  const [dismissedSlashKey, setDismissedSlashKey] = useState<string | null>(null);

  // Detect `/skill-query` token right before the cursor (at start of input or after whitespace)
  const slashMatch = useMemo(() => {
    if (skills.length === 0) return null;
    const clampedPos = Math.min(cursorPos, value.length);
    const before = value.slice(0, clampedPos);
    const m = before.match(/(^|\s)\/([A-Za-z0-9_.:-]*)$/);
    if (!m) return null;
    const prefixWs = m[1] || '';
    const query = m[2] || '';
    const start = clampedPos - query.length - 1;
    const key = `${start}:${query}`;
    if (dismissedSlashKey === key) return null;
    return { start, end: clampedPos, query, key, hasLeadingWs: prefixWs.length > 0 };
  }, [value, cursorPos, skills.length, dismissedSlashKey]);

  const matchingSkills = useMemo(() => {
    if (!slashMatch) return [];
    const q = slashMatch.query.toLowerCase();
    const list = !q
      ? skills
      : skills.filter(
          (s) =>
            s.id.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            (s.description || '').toLowerCase().includes(q)
        );
    if (!q) return list.slice(0, 12);
    return [...list]
      .sort((a, b) => {
        const aPrefix = a.id.toLowerCase().startsWith(q) || a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bPrefix = b.id.toLowerCase().startsWith(q) || b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        return a.id.localeCompare(b.id);
      })
      .slice(0, 12);
  }, [slashMatch, skills]);

  const skillMenuOpen = Boolean(slashMatch && matchingSkills.length > 0);

  useEffect(() => {
    setActiveSkillIndex(0);
  }, [slashMatch?.query, matchingSkills.length]);

  // Active skill mentions currently present in draft text (rendered as removable chips)
  const referencedSkills = useMemo(() => {
    if (skills.length === 0 || !value.includes('/')) return [];
    const byId = new Map(skills.map((s) => [s.id.toLowerCase(), s]));
    const found: SkillInfo[] = [];
    const seen = new Set<string>();
    const re = /(?:^|\s)\/([A-Za-z0-9_.:-]+)(?=\s|$)/g;
    for (const match of value.matchAll(re)) {
      const token = (match[1] || '').toLowerCase();
      const skill = byId.get(token);
      if (skill && !seen.has(skill.id)) {
        seen.add(skill.id);
        found.push(skill);
      }
    }
    return found;
  }, [value, skills]);

  const insertSkillCompletion = (skill: SkillInfo) => {
    if (!slashMatch) return;
    const before = value.slice(0, slashMatch.start);
    const after = value.slice(slashMatch.end);
    const needsTrailingSpace = !after.startsWith(' ');
    const inserted = `/${skill.id}${needsTrailingSpace ? ' ' : ''}`;
    const nextValue = `${before}${inserted}${after}`;
    const nextCursor = before.length + inserted.length;
    setDismissedSlashKey(null);
    onChange(nextValue);
    setCursorPos(nextCursor);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const removeSkillMention = (skillId: string) => {
    const escaped = skillId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = value
      .replace(new RegExp(`(^|\\s)\\/${escaped}(?=\\s|$)`, 'gi'), '$1')
      .replace(/^\s+/, '')
      .replace(/\s{2,}/g, ' ');
    onChange(next);
  };

  // Keep textarea height synced to value (resets back to compact 1-line height after submit on mobile & desktop)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (value) {
      el.style.height = `${Math.min(el.scrollHeight, isMobile ? 112 : 160)}px`;
    }
  }, [value, isMobile]);

  const ingestImageFiles = async (files: File[]) => {
    if (!onAddAttachments || files.length === 0) return;
    const results = await Promise.all(files.map((f, idx) => readImageFile(f, idx)));
    const valid = results.filter((x): x is ComposerAttachment => x !== null);
    if (valid.length > 0) {
      onAddAttachments(valid);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onAddAttachments) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(dt.items || [])) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length === 0 && dt.files?.length) {
      for (const f of Array.from(dt.files)) {
        if (f.type.startsWith('image/')) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      const hasPlainText = Boolean(dt.getData('text/plain'));
      if (!hasPlainText) {
        e.preventDefault();
      }
      void ingestImageFiles(imageFiles);
    }
  };

  // Deduplicate models and group by provider
  const groupedModels = useMemo(() => {
    const seen = new Set<string>();
    const groups = new Map<string, ComposerModelOption[]>();
    for (const m of models) {
      if (!m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      const group = m.providerName || 'Models';
      const arr = groups.get(group) ?? [];
      arr.push(m);
      groups.set(group, arr);
    }
    return Array.from(groups.entries());
  }, [models]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const selectedLabel =
    models.find((m) => m.id === selectedModel)?.name ||
    (selectedModel ? selectedModel.split('/').pop() : 'Gemini Ultra (Default)');

  const handleVoice = () => {
    const SpeechRec =
      (
        window as unknown as {
          SpeechRecognition?: new () => unknown;
          webkitSpeechRecognition?: new () => unknown;
        }
      ).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown })
        .webkitSpeechRecognition;

    if (!SpeechRec) return;

    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onend: (() => void) | null;
      onerror: (() => void) | null;
      start: () => void;
    };
    rec.lang = 'en-US';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        onChange(value ? `${value} ${transcript}` : transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.start();
  };

  return (
    <div className="shrink-0 bg-gradient-to-t from-[#0b0e14] via-[#0b0e14]/95 to-transparent px-3 pb-2.5 pt-2 sm:px-6 sm:pb-4">
      <div className="mx-auto max-w-[800px]">
        {error && <p className="mb-1.5 px-2 text-xs text-rose-400">{error}</p>}

        {queuedMessages.length > 0 && (
          <div className="mb-2 space-y-1 px-1">
            {queuedMessages.map((q) => (
              <div
                key={q.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-200"
              >
                <span className="truncate">
                  <strong className="font-medium text-blue-300">Queued:</strong>{' '}
                  {q.text || (q.attachmentCount ? `[${q.attachmentCount} image${q.attachmentCount > 1 ? 's' : ''}]` : '')}
                  {q.text && q.attachmentCount ? ` (+${q.attachmentCount} img)` : ''}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {onSendQueuedNow && (
                    <button
                      type="button"
                      onClick={() => onSendQueuedNow(q.id)}
                      className="inline-flex items-center gap-1 rounded-md bg-blue-500/20 px-1.5 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-blue-500/35 hover:text-white"
                      title="Send right away (steer)"
                    >
                      <Zap className="h-2.5 w-2.5" />
                      Send now
                    </button>
                  )}
                  {onCancelQueued && (
                    <button
                      type="button"
                      onClick={() => onCancelQueued(q.id)}
                      className="text-[11px] text-slate-400 hover:text-white"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Floating Rounded Composer Pill (overflow-visible so upward model popover renders cleanly) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSend();
          }}
          onDragOver={(e) => {
            if (!onAddAttachments) return;
            if (Array.from(e.dataTransfer.types || []).includes('Files')) {
              e.preventDefault();
              setDraggingImages(true);
            }
          }}
          onDragLeave={() => setDraggingImages(false)}
          onDrop={(e) => {
            setDraggingImages(false);
            if (!onAddAttachments) return;
            const dropped = Array.from(e.dataTransfer.files || []).filter((f) =>
              f.type.startsWith('image/')
            );
            if (dropped.length > 0) {
              e.preventDefault();
              void ingestImageFiles(dropped);
            }
          }}
          className={`relative rounded-[22px] border bg-[#151821] shadow-[0_8px_30px_rgba(0,0,0,0.45)] transition-colors focus-within:border-slate-500/80 ${
            draggingImages ? 'border-blue-400 ring-2 ring-blue-500/30' : 'border-slate-700/70'
          }`}
        >
          {/* Subtle top frost/glow highlight */}
          <div className="pointer-events-none absolute inset-x-4 top-0 h-[1px] bg-gradient-to-r from-transparent via-slate-300/35 to-transparent" />

          {/* Slash Skill Autocomplete Popover */}
          {skillMenuOpen && (
            <div className="absolute inset-x-0 bottom-full z-50 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#141925] p-1.5 shadow-2xl">
              <div className="flex items-center justify-between px-2.5 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="h-3 w-3 text-purple-400" />
                  Skills
                </span>
                {!isMobile && <span className="font-normal normal-case">↑↓ · Tab/Enter · Esc</span>}
              </div>
              {matchingSkills.map((skill, idx) => {
                const active = idx === activeSkillIndex;
                const isBuiltin = Boolean(skill.path?.startsWith('skill://'));
                return (
                  <button
                    key={skill.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertSkillCompletion(skill);
                    }}
                    onMouseEnter={() => setActiveSkillIndex(idx)}
                    className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                      active
                        ? 'bg-purple-500/20 text-purple-100 ring-1 ring-purple-500/40'
                        : 'text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-400" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-medium text-purple-200">/{skill.id}</span>
                        {skill.name && skill.name.toLowerCase() !== skill.id.toLowerCase() && (
                          <span className="truncate text-[11px] text-slate-400">{skill.name}</span>
                        )}
                        {!isBuiltin && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.2 text-[9px] font-medium uppercase text-emerald-300">
                            project
                          </span>
                        )}
                      </div>
                      {skill.description && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">
                          {skill.description}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Skill Chips */}
          {referencedSkills.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-3.5 pt-2.5 sm:px-4">
              {referencedSkills.map((skill) => (
                <span
                  key={skill.id}
                  className="inline-flex items-center gap-1 rounded-full border border-purple-500/40 bg-purple-500/15 px-2 py-0.5 text-[11px] font-medium text-purple-200"
                >
                  <Sparkles className="h-2.5 w-2.5 text-purple-300" />
                  <span className="font-mono">/{skill.id}</span>
                  <button
                    type="button"
                    title={`Remove /${skill.id}`}
                    onClick={() => removeSkillMention(skill.id)}
                    className="ml-0.5 text-purple-300/70 hover:text-white"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Pasted / Attached Image Thumbnails */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-4 pt-3">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="group relative h-16 w-16 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900"
                  title={att.name || 'Image attachment'}
                >
                  <img
                    src={att.dataUrl}
                    alt={att.name || 'Attachment'}
                    className="h-full w-full object-cover"
                  />
                  {onRemoveAttachment && (
                    <button
                      type="button"
                      title="Remove image"
                      onClick={() => onRemoveAttachment(att.id)}
                      className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-slate-200 transition hover:bg-rose-600 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Textarea */}
          <div className="px-3.5 pb-0.5 pt-2.5 sm:px-4 sm:pb-1 sm:pt-3">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onPaste={handlePaste}
              onChange={(e) => {
                setDismissedSlashKey(null);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
                onChange(e.target.value);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? value.length);
              }}
              onKeyUp={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? value.length);
              }}
              onKeyDown={(e) => {
                if (skillMenuOpen) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveSkillIndex((i) => (i + 1) % matchingSkills.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveSkillIndex(
                      (i) => (i - 1 + matchingSkills.length) % matchingSkills.length
                    );
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                    const chosen = matchingSkills[activeSkillIndex];
                    if (chosen) {
                      e.preventDefault();
                      insertSkillCompletion(chosen);
                      return;
                    }
                  }
                  if (e.key === 'Escape' && slashMatch) {
                    e.preventDefault();
                    setDismissedSlashKey(slashMatch.key);
                    return;
                  }
                }
                if (!isMobile && e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onSend();
                }
              }}
              placeholder={
                isMobile
                  ? running
                    ? deliveryMode === 'steer'
                      ? 'Steer agent right away...'
                      : 'Queue follow-up...'
                    : 'Ask OpenCode...'
                  : running
                    ? deliveryMode === 'steer'
                      ? 'Send right away to steer the agent...'
                      : 'Queue a follow-up message or paste an image...'
                    : 'Ask OpenCode anything or paste an image...'
              }
              className="max-h-28 min-h-[24px] w-full resize-none bg-transparent text-[16px] leading-6 text-slate-100 placeholder-slate-500 outline-none sm:max-h-40 sm:min-h-[26px] sm:text-[14px]"
            />
          </div>

          {/* Hidden image file picker (useful on iPhone PWA & desktop) */}
          {onAddAttachments && (
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                if (picked.length > 0) void ingestImageFiles(picked);
                e.target.value = '';
              }}
            />
          )}

          {/* Integrated Bottom Controls Row */}
          <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
            {/* Left: + attach, image picker & upward custom model selector popover */}
            <div className="flex min-w-0 items-center gap-1">
              {onQuickAttach && (
                <button
                  type="button"
                  title="Link GitHub PR / Issue"
                  onClick={onQuickAttach}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  <Plus className="h-4 w-4" />
                </button>
              )}

              {onAddAttachments && (
                <button
                  type="button"
                  title="Attach image (or paste with Ctrl+V)"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>
              )}

              <div ref={menuRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setMenuOpen((o) => !o)}
                  className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800/90 sm:max-w-[220px]"
                >
                  <GeminiStarIcon />
                  <span className="truncate">{selectedLabel}</span>
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 text-slate-500 transition-transform ${
                      menuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {menuOpen && (
                  <div className="absolute bottom-full left-0 z-50 mb-2 max-h-[min(18rem,calc(100dvh-13rem))] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#141925] p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectModel(null);
                        setMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs transition ${
                        !selectedModel
                          ? 'bg-blue-500/20 text-blue-200'
                          : 'text-slate-200 hover:bg-slate-800/80'
                      }`}
                    >
                      <span>Gemini Ultra (Default)</span>
                      {!selectedModel && <Check className="h-3.5 w-3.5 text-blue-400" />}
                    </button>

                    {groupedModels.map(([providerName, items]) => (
                      <div key={providerName} className="mt-1.5 border-t border-slate-800 pt-1.5">
                        <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          {providerName}
                        </div>
                        {items.map((m) => {
                          const active = selectedModel === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                onSelectModel(m.id);
                                setMenuOpen(false);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition ${
                                active
                                  ? 'bg-blue-500/20 text-blue-200'
                                  : 'text-slate-200 hover:bg-slate-800/80'
                              }`}
                            >
                              <span className="truncate">{m.name}</span>
                              {active && <Check className="h-3.5 w-3.5 shrink-0 text-blue-400" />}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Delivery mode toggle (Queue vs Steer), Mic, Abort, Send */}
            <div className="flex shrink-0 items-center gap-1.5">
              {onChangeDeliveryMode && (
                <button
                  type="button"
                  title={
                    deliveryMode === 'steer'
                      ? 'Send right away while running (click to switch to Queue)'
                      : 'Queue messages while running (click to switch to Send right away)'
                  }
                  onClick={() =>
                    onChangeDeliveryMode(deliveryMode === 'steer' ? 'queue' : 'steer')
                  }
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium transition ${
                    deliveryMode === 'steer'
                      ? 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/35 hover:bg-cyan-500/25'
                      : 'text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
                  }`}
                >
                  {deliveryMode === 'steer' ? (
                    <>
                      <Zap className="h-3 w-3" />
                      <span>Now</span>
                    </>
                  ) : (
                    <>
                      <Clock className="h-3 w-3" />
                      <span>Queue</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                title={listening ? 'Listening...' : 'Voice input'}
                onClick={handleVoice}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                  listening
                    ? 'animate-pulse bg-rose-500/20 text-rose-400'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
                }`}
              >
                {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              </button>

              {running && (
                <button
                  type="button"
                  onClick={onAbort}
                  title="Stop current generation"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500/90 text-white shadow-md transition hover:bg-rose-400"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              )}
              <button
                type="submit"
                disabled={(!value.trim() && attachments.length === 0) || sending}
                title={
                  running
                    ? deliveryMode === 'steer'
                      ? 'Send right away (steer)'
                      : 'Queue message to send next'
                    : 'Send prompt'
                }
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#3b82f6] text-white shadow-md transition hover:bg-blue-400 disabled:bg-slate-700 disabled:text-slate-400"
              >
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
