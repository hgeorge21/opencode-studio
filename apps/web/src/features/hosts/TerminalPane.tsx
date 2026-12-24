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
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      convertEol: false,
      scrollback: 5000,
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
    setDims({ cols: term.cols, rows: term.rows });

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({
      hostId,
      cols: String(term.cols),
      rows: String(term.rows),
    });
    if (cwd) qs.set('cwd', cwd);
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?${qs.toString()}`);

    const sendResize = () => {
      if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };

    const fitAndSync = () => {
      try {
        fitAddon.fit();
        setDims({ cols: term.cols, rows: term.rows });
        sendResize();
      } catch {
        // Ignore transient resize errors while Dockview animates
      }
    };

    ws.onopen = () => {
      setStatus('connected');
      fitAndSync();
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

    const disposeResize = term.onResize(({ cols, rows }) => {
      setDims({ cols, rows });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        fitAndSync();
      });
    });
    observer.observe(el);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      disposeData.dispose();
      disposeResize.dispose();
      ws.close();
      term.dispose();
    };
  }, [hostId, cwd]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#090d14]">
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-[#101521] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="truncate font-mono">
          ssh://{hostId} {cwd ? `(${cwd})` : ''}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {dims && (
            <span className="font-mono text-[10px] text-slate-500">
              {dims.cols}×{dims.rows}
            </span>
          )}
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
      </div>
      <div ref={containerRef} className="min-h-0 min-w-0 flex-1 overflow-hidden p-1.5" />
    </div>
  );
}
