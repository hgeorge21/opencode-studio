import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, Mic, MicOff, Plus, Shield, Square } from 'lucide-react';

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
  models: ComposerModelOption[];
  selectedModel: string;
  onSelectModel: (modelId: string | null) => void;
  running: boolean;
  sending: boolean;
  queuedMessages?: Array<{ id: string; text: string }>;
  onCancelQueued?: (id: string) => void;
  isMobile?: boolean;
  error?: string | null;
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
  models,
  selectedModel,
  onSelectModel,
  running,
  sending,
  queuedMessages = [],
  onCancelQueued,
  isMobile = false,
  error,
}: PromptComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [autoMode, setAutoMode] = useState<'Auto' | 'Ask'>('Auto');
  const [listening, setListening] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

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
      <div className="mx-auto max-w-4xl">
        {error && <p className="mb-1.5 px-2 text-xs text-rose-400">{error}</p>}

        {queuedMessages.length > 0 && (
          <div className="mb-2 space-y-1 px-1">
            {queuedMessages.map((q) => (
              <div
                key={q.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-200"
              >
                <span className="truncate">
                  <strong className="font-medium text-blue-300">Queued:</strong> {q.text}
                </span>
                {onCancelQueued && (
                  <button
                    type="button"
                    onClick={() => onCancelQueued(q.id)}
                    className="shrink-0 text-[11px] text-slate-400 hover:text-white"
                  >
                    Remove
                  </button>
                )}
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
          className="relative rounded-[22px] border border-slate-700/70 bg-[#151821] shadow-[0_8px_30px_rgba(0,0,0,0.45)] transition-colors focus-within:border-slate-500/80"
        >
          {/* Subtle top frost/glow highlight */}
          <div className="pointer-events-none absolute inset-x-4 top-0 h-[1px] bg-gradient-to-r from-transparent via-slate-300/35 to-transparent" />

          {/* Textarea */}
          <div className="px-4 pb-1 pt-3">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
              }}
              onKeyDown={(e) => {
                if (!isMobile && e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onSend();
                  if (textareaRef.current) textareaRef.current.style.height = 'auto';
                }
              }}
              placeholder={running ? 'Queue a follow-up message...' : 'Ask OpenCode anything...'}
              className="max-h-40 min-h-[26px] w-full resize-none bg-transparent text-[16px] leading-6 text-slate-100 placeholder-slate-500 outline-none sm:text-[14px]"
            />
          </div>

          {/* Integrated Bottom Controls Row */}
          <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
            {/* Left: + attach & upward custom model selector popover */}
            <div className="flex min-w-0 items-center gap-1.5">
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

              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((o) => !o)}
                  className="inline-flex max-w-[220px] items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800/90"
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
                  <div className="absolute bottom-full left-0 z-50 mb-2 max-h-72 w-64 overflow-y-auto rounded-2xl border border-slate-700/80 bg-[#141925] p-1.5 shadow-2xl">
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

            {/* Right: Mode toggle, Mic, Circular Blue Send */}
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                title="Approval mode"
                onClick={() => setAutoMode((m) => (m === 'Auto' ? 'Ask' : 'Auto'))}
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:bg-slate-800/80 hover:text-slate-200"
              >
                <Shield className="h-3.5 w-3.5" />
                <span>{autoMode}</span>
              </button>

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
                disabled={!value.trim() || sending}
                title={running ? 'Queue message to send next' : 'Send prompt'}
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
