import React, { useMemo, useRef } from 'react';
import {
  buildBoardIndex,
  tokenizeChessRefs,
  VariationTracker,
  type BoardHoverFocus,
} from '../utils/chessRefs';

interface MarkdownTextProps {
  content: string;
  fen?: string | null;
  perspective?: 'w' | 'b';
  onHoverChessRef?: (focus: BoardHoverFocus | null) => void;
}

interface ChessRefTextProps {
  text: string;
  fen?: string | null;
  perspective?: 'w' | 'b';
  onHoverChessRef?: (focus: BoardHoverFocus | null) => void;
}

type HoverCallbackRef = React.MutableRefObject<((focus: BoardHoverFocus | null) => void) | undefined>;

function renderPlainWithChessRefs(
  text: string,
  tracker: VariationTracker | null,
  hoverCbRef: HoverCallbackRef,
  keyPrefix: string,
  insideCode = false
): React.ReactNode {
  if (!tracker) return text;
  const tokens = tokenizeChessRefs(text, tracker);
  if (tokens.length === 1 && !tokens[0].focus) return text;

  return tokens.map((tok, idx) => {
    if (!tok.focus) {
      return <React.Fragment key={`${keyPrefix}-${idx}`}>{tok.text}</React.Fragment>;
    }
    const focus = tok.focus;
    if (focus.tactic) {
      const tCol = focus.tactic.color;
      const pillCls =
        tCol === 'rose'
          ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
          : tCol === 'violet'
            ? 'bg-violet-500/15 text-violet-300 border-violet-500/35'
            : 'bg-amber-500/15 text-amber-300 border-amber-500/35';
      const ulCls =
        tCol === 'rose'
          ? 'decoration-rose-400/65 hover:bg-rose-500/15 hover:text-rose-100'
          : tCol === 'violet'
            ? 'decoration-violet-400/65 hover:bg-violet-500/15 hover:text-violet-100'
            : 'decoration-amber-400/65 hover:bg-amber-500/15 hover:text-amber-100';
      return (
        <span
          key={`${keyPrefix}-${idx}`}
          onMouseEnter={() => hoverCbRef.current?.(focus)}
          onMouseLeave={() => hoverCbRef.current?.(null)}
          className={`cursor-pointer rounded px-0.5 -mx-0.5 underline decoration-dotted underline-offset-[3px] transition-colors inline-flex items-baseline gap-1.5 flex-wrap ${ulCls}`}
        >
          <span className={`no-underline px-1.5 py-[1px] rounded text-[10px] font-mono font-semibold uppercase tracking-wide border ${pillCls}`}>
            {focus.tactic.label}
          </span>
          <span>{tok.text}</span>
        </span>
      );
    }
    return (
      <span
        key={`${keyPrefix}-${idx}`}
        onMouseEnter={() => hoverCbRef.current?.(focus)}
        onMouseLeave={() => hoverCbRef.current?.(null)}
        className={
          insideCode
            ? 'cursor-pointer rounded px-0.5 -mx-0.5 underline decoration-dotted decoration-sky-400/55 underline-offset-[3px] hover:bg-sky-400/25 hover:text-sky-100 hover:decoration-sky-300 transition-colors'
            : 'cursor-pointer rounded px-0.5 -mx-0.5 underline decoration-dotted decoration-sky-400/50 underline-offset-[3px] hover:bg-sky-400/20 hover:text-sky-100 hover:decoration-sky-300 transition-colors'
        }
      >
        {tok.text}
      </span>
    );
  });
}

function renderInline(
  text: string,
  tracker: VariationTracker | null,
  hoverCbRef: HoverCallbackRef,
  keyPrefix = 'in'
): React.ReactNode[] {
  // Tokenize inline code, bold, italic, and strikethrough
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts = text.split(pattern);
  return parts.map((part, idx) => {
    if (!part) return null;
    const subKey = `${keyPrefix}-${idx}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      const inner = part.slice(1, -1);
      return (
        <code
          key={subKey}
          className="px-1.5 py-0.5 rounded bg-slate-800/90 border border-white/10 text-emerald-300 font-mono text-[11.5px]"
        >
          {renderPlainWithChessRefs(inner, tracker, hoverCbRef, `${subKey}-c`, true)}
        </code>
      );
    }
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return (
        <strong key={subKey} className="font-semibold text-white">
          {renderInline(part.slice(2, -2), tracker, hoverCbRef, `${subKey}-b`)}
        </strong>
      );
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return (
        <del key={subKey} className="text-slate-400">
          {renderInline(part.slice(2, -2), tracker, hoverCbRef, `${subKey}-d`)}
        </del>
      );
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return (
        <em key={subKey} className="italic text-slate-100">
          {renderInline(part.slice(1, -1), tracker, hoverCbRef, `${subKey}-i`)}
        </em>
      );
    }
    return (
      <React.Fragment key={subKey}>
        {renderPlainWithChessRefs(part, tracker, hoverCbRef, `${subKey}-t`, false)}
      </React.Fragment>
    );
  });
}

function isTableDivider(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  return /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(trimmed);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

export const ChessRefText: React.FC<ChessRefTextProps> = ({
  text,
  fen,
  perspective,
  onHoverChessRef,
}) => {
  const hoverCbRef = useRef(onHoverChessRef);
  hoverCbRef.current = onHoverChessRef;

  const rendered = useMemo(() => {
    if (!fen) return text;
    const board = buildBoardIndex(fen, perspective);
    if (!board.valid) return text;
    const tracker = new VariationTracker(board);
    return renderPlainWithChessRefs(text, tracker, hoverCbRef, 'cr', false);
  }, [text, fen, perspective]);

  return (
    <span onMouseLeave={() => hoverCbRef.current?.(null)}>
      {rendered}
    </span>
  );
};

export const MarkdownText: React.FC<MarkdownTextProps> = ({
  content,
  fen,
  perspective,
  onHoverChessRef,
}) => {
  const hoverCbRef = useRef(onHoverChessRef);
  hoverCbRef.current = onHoverChessRef;

  const blocks = useMemo(() => {
    const tracker = (() => {
      if (!fen) return null;
      const board = buildBoardIndex(fen, perspective);
      return board.valid ? new VariationTracker(board) : null;
    })();

    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push(
          <pre
            key={`code-${out.length}`}
            className="rounded-lg bg-slate-950/90 border border-white/10 p-2.5 overflow-x-auto text-[11.5px] font-mono text-slate-200 leading-relaxed"
          >
            <code>{codeLines.join('\n')}</code>
          </pre>
        );
        continue;
      }

      // Horizontal rule
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        out.push(<hr key={`hr-${out.length}`} className="border-white/10 my-2" />);
        i++;
        continue;
      }

      // Headings
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const text = hMatch[2];
        const cls =
          level === 1
            ? 'text-sm font-bold text-white mt-2.5 mb-1'
            : level === 2
              ? 'text-[13.5px] font-bold text-white mt-2.5 mb-1'
              : level === 3
                ? 'text-[13px] font-semibold text-violet-200 mt-2 mb-1'
                : 'text-xs font-semibold text-emerald-300 uppercase tracking-wide mt-2 mb-0.5';
        tracker?.startBlock('heading');
        const nodes = renderInline(text, tracker, hoverCbRef, `h-${out.length}`);
        tracker?.endBlock('heading', text);
        out.push(
          <div key={`h-${out.length}`} className={cls}>
            {nodes}
          </div>
        );
        i++;
        continue;
      }

      // GFM Table
      if (trimmed.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        const headers = splitTableRow(lines[i]);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const tblIdx = out.length;
        out.push(
          <div key={`tbl-${tblIdx}`} className="overflow-x-auto my-2 rounded-lg border border-white/10 bg-slate-950/50">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="bg-white/[0.05] border-b border-white/10">
                  {headers.map((h, hi) => (
                    <th key={hi} className="px-2.5 py-1.5 font-semibold text-slate-200 whitespace-nowrap">
                      {renderInline(h, null, hoverCbRef, `th-${tblIdx}-${hi}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {rows.map((row, ri) => (
                  <tr key={ri} className="hover:bg-white/[0.03]">
                    {headers.map((_, ci) => {
                      const cellText = row[ci] ?? '';
                      tracker?.startBlock('table-cell');
                      const cellNodes = renderInline(cellText, tracker, hoverCbRef, `td-${tblIdx}-${ri}-${ci}`);
                      tracker?.endBlock('table-cell', cellText);
                      return (
                        <td key={ci} className="px-2.5 py-1.5 text-slate-300 align-top tabular-nums">
                          {cellNodes}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i++;
        }
        const qText = qLines.join(' ');
        tracker?.startBlock('blockquote');
        const qNodes = renderInline(qText, tracker, hoverCbRef, `bq-${out.length}`);
        tracker?.endBlock('blockquote', qText);
        out.push(
          <blockquote
            key={`bq-${out.length}`}
            className="border-l-2 border-violet-400/60 pl-3 py-0.5 text-slate-300 italic my-1.5"
          >
            {qNodes}
          </blockquote>
        );
        continue;
      }

      // Unordered list
      if (/^[-*•]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
          i++;
        }
        const ulIdx = out.length;
        out.push(
          <ul key={`ul-${ulIdx}`} className="list-disc pl-4 space-y-1 text-slate-200 my-1">
            {items.map((it, idx) => {
              tracker?.startBlock('list-item');
              const liNodes = renderInline(it, tracker, hoverCbRef, `ul-${ulIdx}-${idx}`);
              tracker?.endBlock('list-item', it);
              return (
                <li key={idx} className="leading-relaxed">
                  {liNodes}
                </li>
              );
            })}
          </ul>
        );
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
          i++;
        }
        const olIdx = out.length;
        out.push(
          <ol key={`ol-${olIdx}`} className="list-decimal pl-4 space-y-1 text-slate-200 my-1">
            {items.map((it, idx) => {
              tracker?.startBlock('list-item');
              const liNodes = renderInline(it, tracker, hoverCbRef, `ol-${olIdx}-${idx}`);
              tracker?.endBlock('list-item', it);
              return (
                <li key={idx} className="leading-relaxed">
                  {liNodes}
                </li>
              );
            })}
          </ol>
        );
        continue;
      }

      // Regular paragraph (merge consecutive non-special lines)
      const pLines: string[] = [trimmed];
      i++;
      while (i < lines.length) {
        const nxt = lines[i].trim();
        if (
          !nxt ||
          nxt.startsWith('#') ||
          nxt.startsWith('```') ||
          nxt.startsWith('>') ||
          /^[-*•]\s+/.test(nxt) ||
          /^\d+\.\s+/.test(nxt) ||
          /^(-{3,}|\*{3,}|_{3,})$/.test(nxt) ||
          (nxt.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]))
        ) {
          break;
        }
        pLines.push(nxt);
        i++;
      }
      const pText = pLines.join(' ');
      tracker?.startBlock('paragraph');
      const pNodes = renderInline(pText, tracker, hoverCbRef, `p-${out.length}`);
      tracker?.endBlock('paragraph', pText);
      out.push(
        <p key={`p-${out.length}`} className="leading-relaxed text-slate-200">
          {pNodes}
        </p>
      );
    }

    return out;
  }, [content, fen, perspective]);

  return (
    <div
      className="space-y-2 text-[13px]"
      onMouseLeave={() => hoverCbRef.current?.(null)}
    >
      {blocks}
    </div>
  );
};
