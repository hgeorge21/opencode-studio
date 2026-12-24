import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';

interface TerminalPaneProps {
  hostId: string;
  cwd?: string | null;
}

export function TerminalPane({ hostId, cwd }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed'>('connecting');

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'JetBrains Mono, Cascadia Code, Menlo, monospace',
      theme: {
        background: '#090d14',
        foreground: '#e2e8f0',
        cursor: '#38bdf8',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({ hostId });
    if (cwd) qs.set('cwd', cwd);
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?${qs.toString()}`);

    ws.onopen = () => {
      setStatus('connected');
      term.writeln(`\x1b[36m[opencode-studio] Connected terminal to host: ${hostId}\x1b[0m`);
    };
    ws.onmessage = (ev) => {
      term.write(typeof ev.data === 'string' ? ev.data : '');
    };
    ws.onclose = () => {
      setStatus('closed');
      term.writeln('\r\n\x1b[33m[connection closed]\x1b[0m');
    };

    const disposeData = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const observer = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch {
        // Ignore transient resize errors
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      disposeData.dispose();
      ws.close();
      term.dispose();
    };
  }, [hostId, cwd]);

  return (
    <div className="flex h-full flex-col bg-[#090d14]">
      <div className="flex items-center justify-between border-b border-slate-800 bg-[#101521] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono">
          ssh://{hostId} {cwd ? `(${cwd})` : ''}
        </span>
        <span
          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
            status === 'connected'
              ? 'bg-emerald-500/20 text-emerald-300'
              : status === 'connecting'
                ? 'bg-amber-500/20 text-amber-300'
                : 'bg-slate-800 text-slate-400'
          }`}
        >
          {status}
        </span>
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 p-1" />
    </div>
  );
}
