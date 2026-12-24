import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownRendererProps {
  content: string;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (coalesce contiguous plain lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        nextTrim.startsWith('```') ||
        /^#{1,4}\s+/.test(nextTrim) ||
        /^[-*+]\s+/.test(nextTrim) ||
        /^\d+\.\s+/.test(nextTrim) ||
        nextTrim.startsWith('>') ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrim) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex =
    /(`[^`\n]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\))|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(~~[^~]+~~)|(https?:\/\/[^\s<]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[1]) {
      // Inline code
      nodes.push(
        <code
          key={key++}
          className="break-words [overflow-wrap:anywhere] rounded-md border border-slate-700/70 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[0.85em] text-cyan-300"
        >
          {match[1].slice(1, -1)}
        </code>
      );
    } else if (match[2] && match[3] && match[4]) {
      // Markdown link
      nodes.push(
        <a
          key={key++}
          href={match[4]}
          target="_blank"
          rel="noreferrer"
          className="break-words [overflow-wrap:anywhere] text-blue-400 underline decoration-blue-400/40 underline-offset-2 hover:text-blue-300"
        >
          {match[3]}
        </a>
      );
    } else if (match[5]) {
      // Bold
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-50">
          {renderInline(match[5].slice(2, -2))}
        </strong>
      );
    } else if (match[6]) {
      // Italic
      nodes.push(
        <em key={key++} className="italic text-slate-200">
          {renderInline(match[6].slice(1, -1))}
        </em>
      );
    } else if (match[7]) {
      // Strikethrough
      nodes.push(
        <del key={key++} className="text-slate-400 line-through">
          {match[7].slice(2, -2)}
        </del>
      );
    } else if (match[8]) {
      // Bare URL
      nodes.push(
        <a
          key={key++}
          href={match[8]}
          target="_blank"
          rel="noreferrer"
          className="break-all text-blue-400 underline decoration-blue-400/40 underline-offset-2 hover:text-blue-300"
        >
          {match[8]}
        </a>
      );
    }

    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="my-2.5 min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-800 bg-[#090d14] shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-800/90 bg-[#101624] px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider text-slate-400">
          {lang || 'code'}
        </span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="max-w-full overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  const blocks = parseBlocks(content);

  return (
    <div className="w-full min-w-0 max-w-full space-y-2.5 break-words [overflow-wrap:anywhere] text-[13.5px] leading-6 text-slate-200">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
        }

        if (block.type === 'hr') {
          return <hr key={idx} className="my-3 border-slate-800" />;
        }

        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'mt-3 text-base font-bold text-slate-50 border-b border-slate-800 pb-1'
              : block.level === 2
                ? 'mt-3 text-[15px] font-semibold text-slate-50'
                : 'mt-2 text-sm font-semibold text-slate-100';
          return (
            <div key={idx} className={cls}>
              {renderInline(block.text)}
            </div>
          );
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-blue-500/60 bg-slate-900/40 py-1 pl-3 pr-2 text-slate-300"
            >
              {block.lines.map((l, j) => (
                <p key={j}>{renderInline(l)}</p>
              ))}
            </blockquote>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={idx} className="list-disc space-y-1 pl-5 marker:text-slate-500">
              {block.items.map((item, j) => (
                <li key={j} className="pl-0.5">
                  {renderInline(item)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={idx} className="list-decimal space-y-1 pl-5 marker:text-slate-400">
              {block.items.map((item, j) => (
                <li key={j} className="pl-0.5">
                  {renderInline(item)}
                </li>
              ))}
            </ol>
          );
        }

        if (block.type === 'table') {
          return (
            <div key={idx} className="my-2 min-w-0 max-w-full overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-slate-900/90 text-slate-300">
                  <tr>
                    {block.headers.map((h, j) => (
                      <th key={j} className="border-b border-slate-800 px-3 py-2 font-semibold">
                        {renderInline(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 bg-[#0b101b]">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-slate-900/40">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3 py-2 text-slate-300">
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <p key={idx} className="whitespace-pre-wrap break-words">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
