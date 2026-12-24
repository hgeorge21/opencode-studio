import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import type { MessagePart } from '@opencode-studio/shared';

function summarizeToolTarget(part: MessagePart): string | null {
  const input = part.toolInput;
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  const val =
    obj.command ??
    obj.filePath ??
    obj.path ??
    obj.file ??
    obj.pattern ??
    obj.query ??
    obj.url;
  if (typeof val !== 'string' || !val.trim()) return null;
  const single = val.replace(/\s+/g, ' ').trim();
  return single.length > 68 ? `${single.slice(0, 65)}...` : single;
}

function buildSummaryLabel(tools: MessagePart[]): string {
  const running = tools.find((t) => t.toolState === 'running');
  if (running) {
    const target = summarizeToolTarget(running);
    return target
      ? `Running ${running.toolName}: ${target}`
      : `Running ${running.toolName}... (${tools.length} step${tools.length === 1 ? '' : 's'})`;
  }

  const counts = new Map<string, number>();
  for (const t of tools) {
    const name = t.toolName || 'tool';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const breakdown = Array.from(counts.entries())
    .slice(0, 4)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(', ');

  return `Used ${tools.length} tool${tools.length === 1 ? '' : 's'}${breakdown ? ` · ${breakdown}` : ''}`;
}

export function ToolActivityGroup({ tools }: { tools: MessagePart[] }) {
  const [expanded, setExpanded] = useState(false);
  const hasRunning = tools.some((t) => t.toolState === 'running');
  const hasError = tools.some((t) => t.toolState === 'error');
  const label = buildSummaryLabel(tools);

  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="group inline-flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs text-slate-400 transition hover:bg-slate-800/60 hover:text-slate-200"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
        )}
        {hasRunning ? (
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-cyan-400" />
        ) : (
          <Wrench
            className={`h-3 w-3 shrink-0 ${hasError ? 'text-rose-400' : 'text-slate-500'}`}
          />
        )}
        <span className="truncate font-mono text-[11.5px]">{label}</span>
      </button>

      {expanded && (
        <div className="mt-1 ml-2.5 space-y-1 border-l border-slate-800 pl-3">
          {tools.map((part) => {
            const target = summarizeToolTarget(part);
            return (
              <details key={part.id} className="group/item text-xs">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-slate-800/50">
                  <div className="flex min-w-0 items-center gap-2 font-mono text-[11.5px]">
                    <span className="shrink-0 text-cyan-300/90">{part.toolName}</span>
                    {target && <span className="truncate text-slate-500">{target}</span>}
                  </div>
                  <span
                    className={`shrink-0 text-[10px] uppercase ${
                      part.toolState === 'error'
                        ? 'text-rose-400'
                        : part.toolState === 'running'
                          ? 'text-cyan-400'
                          : 'text-slate-500'
                    }`}
                  >
                    {part.toolState === 'completed' ? 'done' : part.toolState}
                  </span>
                </summary>
                {(part.toolInput !== undefined || part.toolOutput) && (
                  <div className="mt-1 mb-1.5 space-y-1.5 pl-2">
                    {part.toolInput !== undefined && (
                      <pre className="max-h-36 overflow-auto rounded-lg bg-[#090d14] p-2 font-mono text-[11px] text-slate-300">
                        {typeof part.toolInput === 'string'
                          ? part.toolInput
                          : JSON.stringify(part.toolInput, null, 2)}
                      </pre>
                    )}
                    {part.toolOutput && (
                      <pre className="max-h-44 overflow-auto rounded-lg bg-[#090d14] p-2 font-mono text-[11px] text-slate-400">
                        {part.toolOutput}
                      </pre>
                    )}
                  </div>
                )}
              </details>
            );
          })}
        </div>
      )}
    </div>
  );
}
