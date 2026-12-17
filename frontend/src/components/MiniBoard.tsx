import React, { useId, useMemo } from 'react';
import { Chess } from 'chess.js';
import type { BoardTheme } from '../types/chess';
import { PieceGlyph } from './PieceGlyph';

interface MiniBoardArrow {
  from: string;
  to: string;
  color: string;
  opacity?: number;
}

interface MiniBoardProps {
  fen: string;
  orientation?: 'white' | 'black';
  theme?: BoardTheme;
  arrows?: MiniBoardArrow[];
  highlightSquares?: Record<string, string>;
  className?: string;
}

const THEMES: Record<BoardTheme, { light: string; dark: string }> = {
  walnut: { light: '#f0d9b5', dark: '#b58863' },
  sage: { light: '#eeeed2', dark: '#769656' },
  slate: { light: '#d8e0ea', dark: '#6d7f96' },
};

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

function squareToRC(sq: string, flipped: boolean): [number, number] {
  const f = FILES.indexOf(sq[0]);
  const r = parseInt(sq[1], 10) - 1;
  return flipped ? [r, 7 - f] : [7 - r, f];
}

function rcToSquare(row: number, col: number, flipped: boolean): string {
  const f = flipped ? 7 - col : col;
  const r = flipped ? row + 1 : 8 - row;
  return `${FILES[f]}${r}`;
}

export const MiniBoard: React.FC<MiniBoardProps> = ({
  fen,
  orientation = 'white',
  theme = 'walnut',
  arrows = [],
  highlightSquares = {},
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const flipped = orientation === 'black';
  const palette = THEMES[theme] || THEMES.walnut;

  const pieceMap = useMemo(() => {
    const map: Record<string, string> = {};
    try {
      const chess = new Chess(fen);
      const rows = chess.board();
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          const cell = rows[r][c];
          if (cell) map[cell.square] = `${cell.color}${cell.type.toUpperCase()}`;
        }
      }
    } catch {
      // fallback to empty board on invalid FEN
    }
    return map;
  }, [fen]);

  return (
    <div
      className={`relative aspect-square rounded-xl overflow-hidden ring-1 ring-white/15 shadow-lg select-none shrink-0 ${className}`}
    >
      <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
        {Array.from({ length: 64 }).map((_, idx) => {
          const row = Math.floor(idx / 8);
          const col = idx % 8;
          const sq = rcToSquare(row, col, flipped);
          const isLight = (row + col) % 2 === 0;
          const piece = pieceMap[sq];
          const tint = highlightSquares[sq];
          return (
            <div
              key={sq}
              className="relative flex items-center justify-center"
              style={{ backgroundColor: isLight ? palette.light : palette.dark }}
            >
              {tint && <div className="absolute inset-0" style={{ backgroundColor: tint }} />}
              {piece && (
                <div className="relative z-10 w-[90%] h-[90%]">
                  <PieceGlyph piece={piece} />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {arrows.length > 0 && (
        <svg viewBox="0 0 800 800" className="absolute inset-0 w-full h-full pointer-events-none z-20">
          <defs>
            {arrows.map((ar, i) => (
              <marker
                key={i}
                id={`mini-ah-${uid}-${i}`}
                markerWidth="4.2"
                markerHeight="4.2"
                refX="2.5"
                refY="2.1"
                orient="auto"
              >
                <polygon points="0 0, 4.2 2.1, 0 4.2" fill={ar.color} fillOpacity={ar.opacity ?? 0.9} />
              </marker>
            ))}
          </defs>
          {arrows.map((ar, i) => {
            if (!ar.from || !ar.to || ar.from === ar.to) return null;
            const [r1, c1] = squareToRC(ar.from, flipped);
            const [r2, c2] = squareToRC(ar.to, flipped);
            const x1 = c1 * 100 + 50;
            const y1 = r1 * 100 + 50;
            const x2 = c2 * 100 + 50;
            const y2 = r2 * 100 + 50;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy) || 1;
            const sx = x1 + (dx / len) * 18;
            const sy = y1 + (dy / len) * 18;
            const ex = x2 - (dx / len) * 24;
            const ey = y2 - (dy / len) * 24;
            return (
              <line
                key={i}
                x1={sx}
                y1={sy}
                x2={ex}
                y2={ey}
                stroke={ar.color}
                strokeWidth={18}
                strokeLinecap="round"
                strokeOpacity={ar.opacity ?? 0.9}
                markerEnd={`url(#mini-ah-${uid}-${i})`}
              />
            );
          })}
        </svg>
      )}
    </div>
  );
};
