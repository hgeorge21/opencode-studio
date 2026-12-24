import { useEffect, useState } from 'react';
import { FileCode2, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api.ts';

export function DiffViewerPane({ sessionId }: { sessionId: string }) {
  const [diffs, setDiffs] = useState<Array<{ file: string; diff: string }>>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getSessionDiff(sessionId);
      setDiffs(res.diffs);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [sessionId]);

  return (
    <div className="flex h-full flex-col bg-[#0d111a] text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          <FileCode2 className="h-4 w-4 text-cyan-400" />
          <span>Session Diff ({diffs.length} files)</span>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {diffs.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500">
            No modified file diffs reported for this session yet.
          </p>
        ) : (
          diffs.map((entry) => (
            <div key={entry.file} className="overflow-hidden rounded-xl border border-slate-800">
              <div className="border-b border-slate-800 bg-slate-900/90 px-3 py-1.5 font-mono text-xs text-cyan-300">
                {entry.file}
              </div>
              <pre className="overflow-x-auto bg-[#090d14] p-3 font-mono text-[11px] leading-5">
                {entry.diff.split('\n').map((line, i) => {
                  const cls = line.startsWith('+')
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : line.startsWith('-')
                      ? 'bg-rose-500/15 text-rose-300'
                      : line.startsWith('@@')
                        ? 'text-blue-400'
                        : 'text-slate-300';
                  return (
                    <div key={i} className={`px-1 ${cls}`}>
                      {line}
                    </div>
                  );
                })}
              </pre>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
