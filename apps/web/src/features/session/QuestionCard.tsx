import { useState } from 'react';
import { Check, HelpCircle, Send, X } from 'lucide-react';
import type { PendingQuestion } from '@opencode-studio/shared';

interface QuestionCardProps {
  question: PendingQuestion;
  onReply: (
    requestId: string,
    payload: {
      source?: 'form' | 'question';
      answers: string[][];
      answerMap?: Record<string, unknown>;
    }
  ) => Promise<void>;
  onReject: (requestId: string, source?: 'form' | 'question') => Promise<void>;
}

export function QuestionCard({ question, onReply, onReject }: QuestionCardProps) {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [customText, setCustomText] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleOption = (qIdx: number, label: string, multiple?: boolean) => {
    setSelected((prev) => {
      const current = prev[qIdx] ?? [];
      if (multiple) {
        return {
          ...prev,
          [qIdx]: current.includes(label)
            ? current.filter((x) => x !== label)
            : [...current, label],
        };
      }
      return { ...prev, [qIdx]: [label] };
    });
  };

  const canSubmit = question.questions.every((_, idx) => {
    const picked = selected[idx] ?? [];
    const custom = (customText[idx] ?? '').trim();
    return picked.length > 0 || custom.length > 0;
  });

  const handleSubmit = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const answers = question.questions.map((_, idx) => {
        const picked = selected[idx] ?? [];
        const custom = (customText[idx] ?? '').trim();
        return custom ? [...picked, custom] : picked;
      });
      const answerMap: Record<string, unknown> = {};
      question.questions.forEach((q, idx) => {
        const key = q.key || `q_${idx}`;
        const picked = selected[idx] ?? [];
        const custom = (customText[idx] ?? '').trim();
        const resolved = picked.map((label) => {
          const opt = q.options.find((o) => o.label === label);
          return opt?.value ?? label;
        });
        const combined = custom ? [...resolved, custom] : resolved;
        answerMap[key] = q.multiple ? combined : combined[0] ?? '';
      });
      await onReply(question.id, {
        source: question.source,
        answers,
        answerMap,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="my-2 rounded-2xl border border-blue-500/40 bg-[#121828] p-4 shadow-lg">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-blue-300">
          <HelpCircle className="h-4 w-4" />
          <span>OpenCode needs your input</span>
        </div>
        <button
          type="button"
          disabled={submitting}
          onClick={async () => {
            setSubmitting(true);
            setError(null);
            try {
              await onReject(question.id, question.source);
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setSubmitting(false);
            }
          }}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
          Dismiss
        </button>
      </div>

      <div className="space-y-4">
        {question.questions.map((q, qIdx) => {
          const picked = selected[qIdx] ?? [];
          return (
            <div key={qIdx} className="space-y-2">
              {q.header && (
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {q.header}
                </div>
              )}
              <div className="text-sm font-medium text-slate-100">{q.question}</div>

              <div className="space-y-1.5">
                {q.options.map((opt) => {
                  const active = picked.includes(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => toggleOption(qIdx, opt.label, q.multiple)}
                      className={`flex w-full items-start justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                        active
                          ? 'border-blue-500 bg-blue-500/20 text-slate-50'
                          : 'border-slate-800 bg-slate-900/70 text-slate-200 hover:border-slate-700 hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold">{opt.label}</div>
                        {opt.description && (
                          <div className="mt-0.5 text-[11px] leading-relaxed text-slate-400">
                            {opt.description}
                          </div>
                        )}
                      </div>
                      <span
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          active
                            ? 'border-blue-400 bg-blue-500 text-white'
                            : 'border-slate-600'
                        }`}
                      >
                        {active && <Check className="h-2.5 w-2.5" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                value={customText[qIdx] ?? ''}
                onChange={(e) =>
                  setCustomText((prev) => ({ ...prev, [qIdx]: e.target.value }))
                }
                placeholder="Or type a custom answer..."
                className="w-full rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-[16px] text-slate-100 placeholder-slate-500 outline-none focus:border-blue-500 sm:text-xs"
              />
            </div>
          );
        })}
      </div>

      {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          disabled={!canSubmit || submitting}
          onClick={() => void handleSubmit()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" />
          {submitting ? 'Sending...' : 'Submit Answer'}
        </button>
      </div>
    </div>
  );
}
