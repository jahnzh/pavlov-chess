import { BoardExtras } from './BoardExtras';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Chess, type Square } from 'chess.js';
import type { BoardOverlay, BoardTheme, OverlayMarker, OverlaySquare, PieceShapEntry, SensoryArm } from '../types/chess';
import { computeBoardMoveAnim, type BoardMoveAnimation } from '../utils/boardAnim';
import type { BoardHoverFocus } from '../utils/chessRefs';
import {
  MOVE_BADGE_VISUALS,
  computeCapturedMaterial,
  type BoardMoveBadge,
  type MoveClassification,
} from '../utils/moveClassify';
import { PieceGlyph } from './PieceGlyph';

export interface BoardPlayerStrip {
  name: string;
  rating?: number | string;
  badge?: string;
  clock?: string;
  isTurn?: boolean;
  color: 'white' | 'black';
  subtitle?: string;
  isFocus?: boolean;
}

export const MoveBadgeCircle: React.FC<{
  kind: MoveClassification;
  size?: 'xs' | 'sm' | 'board';
  className?: string;
}> = ({ kind, size = 'sm', className = '' }) => {
  const vis = MOVE_BADGE_VISUALS[kind];
  const isBoard = size === 'board';
  const sizeCls =
    size === 'xs'
      ? 'w-[18px] h-[18px] rounded-[5px] text-[9.5px]'
      : size === 'sm'
        ? 'w-[22px] h-[22px] rounded-[6px] text-[10.5px]'
        : 'w-full h-full rounded-[30%] text-[10px] sm:text-[11.5px]';
  const singleCharBoost =
    isBoard && vis.symbol.length === 1 ? 'text-[11.5px] sm:text-[13.5px]' : '';
  const iconSize = size === 'xs' ? 'w-3 h-3' : size === 'sm' ? 'w-3.5 h-3.5' : 'w-[68%] h-[68%]';

  return (
    <span
      className={`inline-flex items-center justify-center font-mono font-extrabold leading-none tracking-[-0.08em] select-none shrink-0 ${
        isBoard ? 'pavlov-board-emblem' : 'pavlov-inline-emblem'
      } ${sizeCls} ${singleCharBoost} ${className}`}
      style={
        isBoard
          ? {
              background: `linear-gradient(155deg, ${vis.surface} 0%, #0a0e16 100%)`,
              color: vis.bg,
              border: `1.6px solid ${vis.bg}`,
              boxShadow:
                kind === 'brilliant' || kind === 'great' || kind === 'best'
                  ? `0 2px 8px rgba(0, 0, 0, 0.62), 0 0 10px ${vis.bg}55`
                  : '0 2px 6px rgba(0, 0, 0, 0.56)',
            }
          : {
              backgroundColor: vis.tint,
              color: vis.bg,
              border: `1px solid ${vis.border}`,
            }
      }
    >
      {kind === 'best' ? (
        /* Pavlov 4-point precision compass star */
        <svg viewBox="0 0 24 24" className={iconSize} aria-hidden="true">
          <path
            d="M12 2.4L14.5 9.5L21.6 12L14.5 14.5L12 21.6L9.5 14.5L2.4 12L9.5 9.5Z"
            fill="currentColor"
          />
        </svg>
      ) : kind === 'excellent' || kind === 'good' ? (
        /* Crisp geometric precision check */
        <svg viewBox="0 0 24 24" className={iconSize} aria-hidden="true">
          <path
            d="M5.2 12.6L9.8 17.2L18.8 7.4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : kind === 'book' ? (
        /* Minimalist vector open-book outline */
        <svg viewBox="0 0 24 24" className={iconSize} aria-hidden="true">
          <path
            d="M12 6.8C9.8 5.4 6.8 5.2 4.2 5.9V17.4C6.8 16.7 9.8 17 12 18.3M12 6.8C14.2 5.4 17.2 5.2 19.8 5.9V17.4C17.2 16.7 14.2 17 12 18.3M12 6.8V18.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : kind === 'miss' ? (
        /* Sharp geometric cross */
        <svg viewBox="0 0 24 24" className={iconSize} aria-hidden="true">
          <path
            d="M6.8 6.8L17.2 17.2M17.2 6.8L6.8 17.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.9"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        vis.symbol
      )}
    </span>
  );
};

const BoardPlayerBar: React.FC<{
  player: BoardPlayerStrip;
  capturedPieces: string[];
  materialAdv: number;
}> = ({ player, capturedPieces, materialAdv }) => {
  const isWhite = player.color === 'white';
  return (
    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg surface-1">
      <div className="flex items-center gap-2 min-w-0">
        <div
          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 p-0.5 transition-shadow ${
            isWhite
              ? 'bg-[#efece4] border border-slate-400/35'
              : 'bg-[#2b2927] border border-white/15'
          } ${player.isTurn ? 'ring-2 ring-emerald-400/80' : ''}`}
        >
          <PieceGlyph piece={isWhite ? 'wK' : 'bK'} />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 leading-tight">
            <span className="text-[12.5px] font-semibold truncate">{player.name}</span>
            {player.rating !== undefined && player.rating !== '' && (
              <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                ({player.rating})
              </span>
            )}
            {player.badge && (
              <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 shrink-0 leading-none">
                {player.badge}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 min-h-[16px] mt-0.5">
            {capturedPieces.length > 0 ? (
              <div className="flex items-center">
                {capturedPieces.map((pc, idx) => (
                  <span
                    key={`${pc}-${idx}`}
                    className={`w-4 h-4 inline-block shrink-0 ${
                      idx > 0 && capturedPieces[idx - 1] === pc ? '-ml-1.5' : idx > 0 ? '-ml-0.5' : ''
                    }`}
                  >
                    <PieceGlyph piece={pc} compact />
                  </span>
                ))}
                {materialAdv > 0 && (
                  <span className="ml-1 text-[10.5px] font-mono font-semibold text-slate-400 tabular-nums leading-none">
                    +{materialAdv}
                  </span>
                )}
              </div>
            ) : player.subtitle ? (
              <span className="text-[10.5px] text-slate-400 truncate leading-none">{player.subtitle}</span>
            ) : (
              <span className="text-[10px] text-slate-500 leading-none">
                {isWhite ? 'White' : 'Black'}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {player.clock && (
          <span
            className={`px-2 py-1 rounded-md font-mono font-bold text-xs tabular-nums leading-none transition-colors ${
              player.isTurn
                ? isWhite
                  ? 'bg-[#f8fafc] text-[#111827] border border-slate-300 shadow-xs'
                  : 'bg-[#262421] text-[#f8fafc] border border-emerald-400/60 shadow-xs'
                : 'surface-2 text-slate-400'
            }`}
          >
            {player.clock}
          </span>
        )}
      </div>
    </div>
  );
};

export interface BoardArrow {
  from: string;
  to: string;
  color: string;
  colors?: string[];
  opacity?: number;
  width?: 'thin' | 'normal' | 'thick';
  dashed?: boolean;
  label?: string;
  legendEntries?: Array<{ color: string; label: string; opacity?: number; dashed?: boolean }>;
}

export interface RewardBurst {
  id: number;
  square: string;
  kind: 'success' | 'breakthrough' | 'calm_miss' | 'miss';
  arm: SensoryArm;
  intensity: number;
  particleBudget: number;
  badge?: string;
}

interface ChessBoardProps {
  fen: string;
  orientation?: 'white' | 'black';
  theme?: BoardTheme;
  interactive?: boolean;
  onMove?: (from: string, to: string, promotion?: string) => boolean | void;
  lastMove?: [string, string] | null;
  arrows?: BoardArrow[];
  highlights?: Record<string, string>;
  agentOverlay?: BoardOverlay | null;
  onClearAgentOverlay?: () => void;
  hoverFocus?: BoardHoverFocus | null;
  shapPieces?: PieceShapEntry[] | null;
  showShap?: boolean;
  evalWinPctWhite?: number | null; // 0..100 from White POV
  evalLabel?: string;
  evalEngine?: 'sf' | 'maia';
  onToggleEvalEngine?: () => void;
  showEvalBar?: boolean;
  shakeKey?: number;
  originHintSquare?: string | null;
  rewardBurst?: RewardBurst | null;
  anticipationGlow?: boolean;
  moveBadge?: BoardMoveBadge | null;
  topPlayer?: BoardPlayerStrip | null;
  bottomPlayer?: BoardPlayerStrip | null;
}

const THEMES: Record<BoardTheme, { light: string; dark: string; lightCoord: string; darkCoord: string }> = {
  walnut: { light: '#f0d9b5', dark: '#b58863', lightCoord: '#b58863', darkCoord: '#f0d9b5' },
  sage: { light: '#ebecd0', dark: '#739552', lightCoord: '#739552', darkCoord: '#ebecd0' },
  slate: { light: '#dee3e6', dark: '#788a9b', lightCoord: '#5d7082', darkCoord: '#eef2f6' },
};

const OVERLAY_PALETTE: Record<string, string> = {
  emerald: '#10b981',
  green: '#22c55e',
  amber: '#f59e0b',
  yellow: '#eab308',
  rose: '#f43f5e',
  red: '#ef4444',
  indigo: '#818cf8',
  blue: '#3b82f6',
  sky: '#38bdf8',
  cyan: '#06b6d4',
  violet: '#a78bfa',
  purple: '#a855f7',
  orange: '#fb923c',
  teal: '#14b8a6',
  lime: '#84cc16',
  pink: '#ec4899',
  white: '#f8fafc',
  slate: '#94a3b8',
};

export function resolveOverlayHex(color: string): string {
  const c = (color || '').trim().toLowerCase();
  if (OVERLAY_PALETTE[c]) return OVERLAY_PALETTE[c];
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  return '#10b981';
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0.05, Math.min(1, alpha))})`;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

function squareToRC(sq: string, flipped: boolean): [number, number] {
  const f = FILES.indexOf(sq[0]);
  const r = parseInt(sq[1], 10) - 1;
  return flipped ? [r, 7 - f] : [7 - r, f];
}

function rcToSquare(row: number, col: number, flipped: boolean): Square {
  const f = flipped ? 7 - col : col;
  const r = flipped ? row + 1 : 8 - row;
  return `${FILES[f]}${r}` as Square;
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): { dist: number; t: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return { dist: Math.hypot(px - x1, py - y1), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

function sameColorFamily(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const norm = (c: string) => {
    const s = c.trim().toLowerCase();
    if (s === 'red' || s === 'rose' || s === 'pink') return 'red';
    if (s === 'green' || s === 'emerald' || s === 'teal' || s === 'lime') return 'green';
    if (s === 'amber' || s === 'yellow' || s === 'orange') return 'amber';
    if (s === 'blue' || s === 'sky' || s === 'cyan' || s === 'indigo') return 'blue';
    if (s === 'purple' || s === 'violet') return 'violet';
    return s;
  };
  return norm(a) === norm(b);
}

interface HoveredAnnotation {
  kind: 'arrow' | 'square';
  index?: number;
  square?: string;
  color: string;
  title: string;
  note: string;
  anchorRow: number;
}

interface UserArrow {
  from: Square;
  to: Square;
  color: string;
}

function getRightDrawColor(e: React.PointerEvent): string {
  if (e.shiftKey && (e.altKey || e.ctrlKey || e.metaKey)) return 'amber';
  if (e.altKey) return 'sky';
  if (e.shiftKey || e.ctrlKey || e.metaKey) return 'rose';
  return 'green';
}

function buildUnifiedArrowPolygon(
  from: string,
  to: string,
  flipped: boolean,
  sw: number,
  lateralShift = 0
): string {
  const [r1, c1] = squareToRC(from, flipped);
  const [r2, c2] = squareToRC(to, flipped);
  const x1 = c1 * 100 + 50;
  const y1 = r1 * 100 + 50;
  const x2 = c2 * 100 + 50;
  const y2 = r2 * 100 + 50;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const sx = x1 + ux * 18 + px * lateralShift;
  const sy = y1 + uy * 18 + py * lateralShift;
  const tipX = x2 - ux * 12 + px * lateralShift;
  const tipY = y2 - uy * 12 + py * lateralShift;
  const headLen = Math.min(len * 0.42, sw * 2.55);
  const headHalfW = sw * 1.38;
  const shaftHalfW = sw * 0.5;
  const baseX = tipX - ux * headLen;
  const baseY = tipY - uy * headLen;
  return [
    `${(sx + px * shaftHalfW).toFixed(1)},${(sy + py * shaftHalfW).toFixed(1)}`,
    `${(baseX + px * shaftHalfW).toFixed(1)},${(baseY + py * shaftHalfW).toFixed(1)}`,
    `${(baseX + px * headHalfW).toFixed(1)},${(baseY + py * headHalfW).toFixed(1)}`,
    `${tipX.toFixed(1)},${tipY.toFixed(1)}`,
    `${(baseX - px * headHalfW).toFixed(1)},${(baseY - py * headHalfW).toFixed(1)}`,
    `${(baseX - px * shaftHalfW).toFixed(1)},${(baseY - py * shaftHalfW).toFixed(1)}`,
    `${(sx - px * shaftHalfW).toFixed(1)},${(sy - py * shaftHalfW).toFixed(1)}`,
  ].join(' ');
}

export const ChessBoard: React.FC<ChessBoardProps> = ({
  fen,
  orientation = 'white',
  theme = 'walnut',
  interactive = true,
  onMove,
  lastMove = null,
  arrows = [],
  highlights = {},
  agentOverlay = null,
  onClearAgentOverlay,
  hoverFocus = null,
  shapPieces = null,
  showShap = false,
  evalWinPctWhite = null,
  evalLabel = '',
  evalEngine = 'sf',
  onToggleEvalEngine,
  showEvalBar = false,
  shakeKey = 0,
  originHintSquare = null,
  rewardBurst = null,
  anticipationGlow = false,
  moveBadge = null,
  topPlayer = null,
  bottomPlayer = null,
}) => {
  const flipped = orientation === 'black';
  const palette = THEMES[theme] || THEMES.walnut;
  const boardRef = useRef<HTMLDivElement | null>(null);
  const svgGradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [selected, setSelected] = useState<Square | null>(null);
  const [dragState, setDragState] = useState<{
    from: Square;
    piece: string;
    x: number;
    y: number;
    isTouch: boolean;
    hoverSq: Square | null;
  } | null>(null);
  const [promoPending, setPromoPending] = useState<{ from: Square; to: Square; color: 'w' | 'b' } | null>(null);
  const [animState, setAnimState] = useState<(BoardMoveAnimation & { id: number }) | null>(null);
  const [showCoachLayer, setShowCoachLayer] = useState(true);
  const [hoveredAnno, setHoveredAnno] = useState<HoveredAnnotation | null>(null);
  const [hoveredLegendColor, setHoveredLegendColor] = useState<string | null>(null);
  const [hoveredMoveBadge, setHoveredMoveBadge] = useState(false);
  // Lichess-style right-click & drag user annotations (plain=green, Shift=red, Alt=blue, Shift+Alt=amber)
  const [userCircles, setUserCircles] = useState<Record<string, string>>({});
  const [userArrows, setUserArrows] = useState<UserArrow[]>([]);
  const [rightDraw, setRightDraw] = useState<{ from: Square; to: Square; color: string } | null>(null);
  const prevSnapshotRef = useRef<{ pieceMap: Record<string, string>; flipped: boolean } | null>(null);
  const animIdRef = useRef(0);
  const animTimerRef = useRef<number | null>(null);
  const lastDragDropRef = useRef<{ from: string; to: string; at: number } | null>(null);

  useEffect(() => {
    setUserCircles({});
    setUserArrows([]);
    setRightDraw(null);
    setHoveredMoveBadge(false);
  }, [fen]);

  useEffect(() => {
    setShowCoachLayer(true);
    setHoveredAnno(null);
    setHoveredLegendColor(null);
  }, [agentOverlay]);

  const chess = useMemo(() => {
    try {
      return new Chess(fen);
    } catch {
      return new Chess();
    }
  }, [fen]);

  // Build 8x8 piece map
  const pieceMap = useMemo(() => {
    const map: Record<string, string> = {};
    const rows = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = rows[r][c];
        if (cell) {
          map[cell.square] = `${cell.color}${cell.type.toUpperCase()}`;
        }
      }
    }
    return map;
  }, [chess]);

  const checkedKingSq = useMemo(() => {
    try {
      if (!chess.inCheck()) return null;
      const key = `${chess.turn()}K`;
      for (const [sq, p] of Object.entries(pieceMap)) {
        if (p === key) return sq;
      }
    } catch {}
    return null;
  }, [chess, pieceMap]);

  const capturedMat = useMemo(() => {
    if (!topPlayer && !bottomPlayer) return null;
    return computeCapturedMaterial(fen);
  }, [fen, topPlayer, bottomPlayer]);

  // Synchronously compute GPU piece-glide animations before browser paint (zero 1-frame flash!)
  useLayoutEffect(() => {
    const prev = prevSnapshotRef.current;
    prevSnapshotRef.current = { pieceMap, flipped };

    if (!prev) return;

    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }

    if (prev.pieceMap !== pieceMap) {
      setSelected(null);
    }

    if (prev.flipped !== flipped) {
      setAnimState(null);
      return;
    }

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let skipDrag: { from: string; to: string } | null = null;
    if (lastDragDropRef.current && Date.now() - lastDragDropRef.current.at < 350) {
      skipDrag = { from: lastDragDropRef.current.from, to: lastDragDropRef.current.to };
    }
    lastDragDropRef.current = null;

    if (prefersReduced) {
      setAnimState(null);
      return;
    }

    const anim = computeBoardMoveAnim(prev.pieceMap, pieceMap, skipDrag);
    if (!anim) {
      setAnimState(null);
      return;
    }

    const id = ++animIdRef.current;
    setAnimState({ ...anim, id });
    animTimerRef.current = window.setTimeout(() => {
      animTimerRef.current = null;
      setAnimState((curr) => (curr?.id === id ? null : curr));
    }, anim.maxDurationMs + 24);
  }, [pieceMap, flipped]);

  useEffect(() => {
    return () => {
      if (animTimerRef.current !== null) {
        window.clearTimeout(animTimerRef.current);
      }
    };
  }, []);

  const hiddenSlideDestSet = useMemo(() => {
    return new Set(animState?.slides.map((s) => s.to) || []);
  }, [animState]);

  const restoringSquareSet = useMemo(() => {
    return new Set(animState?.fadingIn.map((f) => f.square) || []);
  }, [animState]);

  const hoverSquareSet = useMemo(() => {
    return new Set(hoverFocus?.squares || []);
  }, [hoverFocus]);

  const activeOrigin = dragState?.from || selected;
  const legalTargets = useMemo(() => {
    if (!interactive || !activeOrigin) return new Set<string>();
    try {
      const mvs = chess.moves({ square: activeOrigin, verbose: true });
      return new Set(mvs.map((m) => m.to));
    } catch {
      return new Set<string>();
    }
  }, [chess, activeOrigin, interactive]);

  const hasAgentVisuals = Boolean(
    agentOverlay &&
      (agentOverlay.arrows.length > 0 ||
        agentOverlay.squares.length > 0 ||
        agentOverlay.markers.length > 0 ||
        agentOverlay.legend.length > 0)
  );
  const coachLayerActive = hasAgentVisuals && showCoachLayer;

  const shapBySq = useMemo(() => {
    const m: Record<string, PieceShapEntry> = {};
    // Keep Piece-SHAP tints/badges separate from active AI Coach overlays so they never collide
    if (showShap && shapPieces && !coachLayerActive) {
      for (const p of shapPieces) m[p.square] = p;
    }
    return m;
  }, [shapPieces, showShap, coachLayerActive]);

  const overlaySquaresBySq = useMemo(() => {
    const m: Record<string, OverlaySquare[]> = {};
    if (!coachLayerActive) return m;
    for (const s of agentOverlay?.squares || []) {
      if (!m[s.square]) m[s.square] = [];
      m[s.square].push(s);
    }
    return m;
  }, [agentOverlay, coachLayerActive]);

  const overlayMarkersBySq = useMemo(() => {
    const m: Record<string, OverlayMarker[]> = {};
    if (!coachLayerActive) return m;
    for (const mk of agentOverlay?.markers || []) {
      if (!m[mk.square]) m[mk.square] = [];
      m[mk.square].push(mk);
    }
    return m;
  }, [agentOverlay, coachLayerActive]);

  // Never overlap default game arrows with AI Coach annotations; users can flip via the overlay toggle
  const combinedArrows = useMemo(() => {
    if (coachLayerActive) {
      return (agentOverlay?.arrows || []).slice(0, 16);
    }
    return arrows.slice(0, 3);
  }, [arrows, agentOverlay, coachLayerActive]);

  const arrowLegendItems = useMemo(() => {
    if (coachLayerActive) return [];
    const seen = new Set<string>();
    const items: Array<{ color: string; label: string; opacity?: number; dashed?: boolean }> = [];
    for (const ar of arrows.slice(0, 3)) {
      const entries =
        ar.legendEntries && ar.legendEntries.length > 0
          ? ar.legendEntries
          : ar.label
            ? [{ color: ar.color, label: ar.label, opacity: ar.opacity, dashed: ar.dashed }]
            : [];
      for (const ent of entries) {
        const key = `${ent.color}|${ent.label}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          color: ent.color,
          label: ent.label,
          opacity: ent.opacity ?? ar.opacity,
          dashed: ent.dashed ?? ar.dashed,
        });
      }
    }
    return items;
  }, [arrows, coachLayerActive]);

  const resolveLegendFallback = useCallback(
    (color: string): string => {
      const legs = agentOverlay?.legend || [];
      const exact = legs.find((lg) => lg.color.toLowerCase() === color.toLowerCase());
      if (exact?.label) return exact.label;
      const fam = legs.find((lg) => sameColorFamily(lg.color, color));
      return fam?.label || '';
    },
    [agentOverlay]
  );

  const pieceLabelAt = useCallback(
    (sq: string): string => {
      const pc = pieceMap[sq];
      if (!pc) return sq;
      const letter = pc[1];
      return letter === 'P' ? sq : `${letter}${sq}`;
    },
    [pieceMap]
  );

  const buildSquareHoverAnno = useCallback(
    (sq: string, row: number): HoveredAnnotation | null => {
      if (!coachLayerActive) return null;
      const mks = overlayMarkersBySq[sq] || [];
      const sqs = overlaySquaresBySq[sq] || [];
      if (mks.length === 0 && sqs.length === 0) return null;
      const primaryMk = mks[0];
      const primarySq = sqs[0];
      const color = primaryMk?.color || primarySq?.color || 'emerald';
      const notes: string[] = [];
      for (const mk of mks) {
        if (mk.note && !notes.includes(mk.note)) notes.push(mk.note);
      }
      for (const osq of sqs) {
        if (osq.note && !notes.includes(osq.note)) notes.push(osq.note);
      }
      const note = notes.join(' · ') || resolveLegendFallback(color);
      const tag = primaryMk?.label || primarySq?.label || '';
      const pName = pieceLabelAt(sq);
      const title = tag && tag.toLowerCase() !== pName.toLowerCase() ? `${pName} (${tag})` : pName;
      return {
        kind: 'square',
        square: sq,
        color,
        title,
        note,
        anchorRow: row,
      };
    },
    [coachLayerActive, overlayMarkersBySq, overlaySquaresBySq, resolveLegendFallback, pieceLabelAt]
  );

  const arrowHitGeoms = useMemo(() => {
    if (!coachLayerActive) return [];
    return (agentOverlay?.arrows || []).slice(0, 16).map((ar, index) => {
      const [r1, c1] = squareToRC(ar.from, flipped);
      const [r2, c2] = squareToRC(ar.to, flipped);
      const x1 = c1 * 100 + 50;
      const y1 = r1 * 100 + 50;
      const x2 = c2 * 100 + 50;
      const y2 = r2 * 100 + 50;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      return {
        ar,
        index,
        sx: x1 + (dx / len) * 16,
        sy: y1 + (dy / len) * 16,
        ex: x2 - (dx / len) * 20,
        ey: y2 - (dy / len) * 20,
        midRow: (r1 + r2) / 2,
      };
    });
  }, [agentOverlay, coachLayerActive, flipped]);

  const activeCallout: HoveredAnnotation | null = useMemo(() => {
    if (hoveredAnno && hoveredAnno.note) return hoveredAnno;
    // Also surface linked annotation note when hovering a square/move reference in the Coach chat text
    if (!coachLayerActive || !hoverFocus) return null;
    if (hoverFocus.arrow) {
      const hitIdx = arrowHitGeoms.findIndex(
        (g) => g.ar.from === hoverFocus.arrow!.from && g.ar.to === hoverFocus.arrow!.to
      );
      if (hitIdx >= 0) {
        const g = arrowHitGeoms[hitIdx];
        const note = g.ar.note || resolveLegendFallback(g.ar.color);
        if (note) {
          return {
            kind: 'arrow',
            index: hitIdx,
            color: g.ar.color,
            title: `${pieceLabelAt(g.ar.from)} → ${g.ar.to}`,
            note,
            anchorRow: g.midRow,
          };
        }
      }
    }
    for (const sq of hoverFocus.squares || []) {
      const [r] = squareToRC(sq, flipped);
      const sqAnno = buildSquareHoverAnno(sq, r);
      if (sqAnno && sqAnno.note) return sqAnno;
    }
    return null;
  }, [hoveredAnno, coachLayerActive, hoverFocus, arrowHitGeoms, resolveLegendFallback, pieceLabelAt, flipped, buildSquareHoverAnno]);

  const tryCommitMove = useCallback(
    (from: Square, to: Square) => {
      if (!onMove) return;
      const mvs = chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
      if (mvs.length === 0) return;
      if (mvs.some((m) => m.promotion)) {
        const pc = pieceMap[from];
        lastDragDropRef.current = null;
        setPromoPending({ from, to, color: (pc?.[0] as 'w' | 'b') || 'w' });
        setSelected(null);
        return;
      }
      onMove(from, to);
      setSelected(null);
    },
    [chess, onMove, pieceMap]
  );

  const clientToSquare = useCallback(
    (clientX: number, clientY: number): Square | null => {
      const rect = boardRef.current?.getBoundingClientRect();
      if (!rect) return null;
      const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
      const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
      if (col < 0 || col > 7 || row < 0 || row > 7) return null;
      return rcToSquare(row, col, flipped);
    },
    [flipped]
  );

  const handlePointerDown = (sq: Square, e: React.PointerEvent) => {
    // Right-click & drag: Lichess-style circle / arrow drawing (works even on read-only boards!)
    if (e.button === 2 && !promoPending) {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      setSelected(null);
      setHoveredAnno(null);
      setRightDraw({ from: sq, to: sq, color: getRightDrawColor(e) });
      return;
    }

    // Any left-click clears user-drawn circles & arrows (exact Lichess behavior)
    if (e.button === 0) {
      if (userArrows.length > 0) setUserArrows([]);
      if (Object.keys(userCircles).length > 0) setUserCircles({});
    }

    if (!interactive || promoPending) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    // Tap-to-move completion if destination is legal
    if (selected && selected !== sq && legalTargets.has(sq)) {
      e.preventDefault();
      tryCommitMove(selected, sq);
      return;
    }

    const piece = pieceMap[sq];
    if (!piece || piece[0] !== chess.turn()) {
      setSelected(null);
      return;
    }

    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setSelected(sq);
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    setDragState({
      from: sq,
      piece,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      isTouch: e.pointerType === 'touch',
      hoverSq: sq,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    if (rightDraw) {
      e.preventDefault();
      const targetSq = clientToSquare(e.clientX, e.clientY);
      const nextTo = targetSq || rightDraw.from;
      if (nextTo !== rightDraw.to) {
        setRightDraw((prev) => (prev ? { ...prev, to: nextTo } : null));
      }
      return;
    }

    if (!dragState) {
      if (e.pointerType === 'touch') {
        if (hoveredAnno) setHoveredAnno(null);
        if (hoveredMoveBadge) setHoveredMoveBadge(false);
        return;
      }
      if (!coachLayerActive) {
        if (hoveredAnno) setHoveredAnno(null);
        if (moveBadge && !showShap) {
          const sq = clientToSquare(e.clientX, e.clientY);
          const overBadge = sq === moveBadge.square;
          if (overBadge !== hoveredMoveBadge) setHoveredMoveBadge(overBadge);
        } else if (hoveredMoveBadge) {
          setHoveredMoveBadge(false);
        }
        return;
      }
      if (hoveredMoveBadge) setHoveredMoveBadge(false);
      const px = ((e.clientX - rect.left) / rect.width) * 800;
      const py = ((e.clientY - rect.top) / rect.height) * 800;
      const col = Math.floor(px / 100);
      const row = Math.floor(py / 100);
      if (col < 0 || col > 7 || row < 0 || row > 7) {
        if (hoveredAnno) setHoveredAnno(null);
        return;
      }
      const sq = rcToSquare(row, col, flipped);
      const sqAnno = buildSquareHoverAnno(sq, row);
      const sqCenterDist = Math.hypot(px - (col * 100 + 50), py - (row * 100 + 50));

      // Hit-test AI Coach arrow shafts cleanly without interfering with piece dragging
      let bestArrow: { idx: number; dist: number; t: number } | null = null;
      for (const g of arrowHitGeoms) {
        const hit = pointToSegmentDist(px, py, g.sx, g.sy, g.ex, g.ey);
        if (hit.dist <= 22 && (!bestArrow || hit.dist < bestArrow.dist)) {
          bestArrow = { idx: g.index, dist: hit.dist, t: hit.t };
        }
      }

      // Prefer square/marker annotation when pointer is centered on an annotated piece,
      // and prefer arrow when pointer is along an arrow shaft or on a non-annotated square
      const preferArrow =
        bestArrow !== null &&
        (!sqAnno || (bestArrow.t >= 0.14 && bestArrow.t <= 0.86 && sqCenterDist > 26));

      if (preferArrow && bestArrow) {
        const g = arrowHitGeoms[bestArrow.idx];
        const note = g.ar.note || resolveLegendFallback(g.ar.color);
        setHoveredAnno((prev) =>
          prev?.kind === 'arrow' && prev.index === g.index
            ? prev
            : {
                kind: 'arrow',
                index: g.index,
                color: g.ar.color,
                title: `${pieceLabelAt(g.ar.from)} → ${g.ar.to}`,
                note,
                anchorRow: g.midRow,
              }
        );
      } else if (sqAnno) {
        setHoveredAnno((prev) => (prev?.kind === 'square' && prev.square === sq ? prev : sqAnno));
      } else if (hoveredAnno) {
        setHoveredAnno(null);
      }
      return;
    }

    e.preventDefault();
    // Slight upward offset on touch so landing square matches finger-lifted visual
    const liftY = dragState.isTouch ? 24 : 0;
    const hoverSq = clientToSquare(e.clientX, e.clientY - liftY * 0.45);
    setDragState((prev) =>
      prev
        ? {
            ...prev,
            x: e.clientX - rect.left,
            y: e.clientY - rect.top,
            hoverSq,
          }
        : null
    );
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (rightDraw) {
      e.preventDefault();
      const targetSq = clientToSquare(e.clientX, e.clientY);
      const { from, color } = rightDraw;
      setRightDraw(null);
      if (!targetSq) return;
      if (targetSq === from) {
        setUserCircles((prev) => {
          const next = { ...prev };
          if (next[from] === color) delete next[from];
          else next[from] = color;
          return next;
        });
      } else {
        setUserArrows((prev) => {
          const idx = prev.findIndex((a) => a.from === from && a.to === targetSq);
          if (idx >= 0) {
            if (prev[idx].color === color) {
              return [...prev.slice(0, idx), ...prev.slice(idx + 1)];
            }
            const next = [...prev];
            next[idx] = { from, to: targetSq, color };
            return next;
          }
          return [...prev, { from, to: targetSq, color }];
        });
      }
      return;
    }

    if (!dragState) return;
    e.preventDefault();
    const liftY = dragState.isTouch ? 24 : 0;
    const targetSq = clientToSquare(e.clientX, e.clientY - liftY * 0.45);
    const fromSq = dragState.from;
    setDragState(null);
    if (targetSq && targetSq !== fromSq && legalTargets.has(targetSq)) {
      lastDragDropRef.current = { from: fromSq, to: targetSq, at: Date.now() };
      tryCommitMove(fromSq, targetSq);
    }
  };

  const whitePct = evalWinPctWhite !== null && evalWinPctWhite !== undefined ? Math.max(2, Math.min(98, evalWinPctWhite)) : 50;
  const barTopPct = flipped ? whitePct : 100 - whitePct;
  const badgeVisible = Boolean(moveBadge && !showShap);
  const badgeVisual = moveBadge ? MOVE_BADGE_VISUALS[moveBadge.kind] : null;
  const badgeAnchorRow = moveBadge ? squareToRC(moveBadge.square, flipped)[0] : 0;

  return (
    <div className="w-full space-y-1.5">
      {/* Mobile Slim Horizontal Eval Strip (zero horizontal square width stolen!) */}
      {showEvalBar && (
        <div className="sm:hidden flex items-center gap-2 px-2">
          {onToggleEvalEngine ? (
            <button
              type="button"
              onClick={onToggleEvalEngine}
              title={`Eval engine: ${evalEngine === 'maia' ? 'Maia-3 Human' : 'Stockfish 19'} (tap to switch)`}
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border transition cursor-pointer shrink-0 ${
                evalEngine === 'maia'
                  ? 'bg-violet-500/20 text-violet-300 border-violet-400/40'
                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              }`}
            >
              {evalEngine === 'maia' ? 'Maia' : 'SF19'}
            </button>
          ) : (
            <span
              title={`Eval engine: ${evalEngine === 'maia' ? 'Maia-3 Human' : 'Stockfish 19'}`}
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border shrink-0 ${
                evalEngine === 'maia'
                  ? 'bg-violet-500/20 text-violet-300 border-violet-400/40'
                  : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              }`}
            >
              {evalEngine === 'maia' ? 'Maia' : 'SF19'}
            </span>
          )}
          <div
            onClick={onToggleEvalEngine}
            className={`flex-1 h-2.5 rounded-full overflow-hidden bg-[#403d39] relative border ${
              evalEngine === 'maia' ? 'border-violet-400/50' : 'border-white/15'
            } ${onToggleEvalEngine ? 'cursor-pointer' : ''}`}
          >
            <div
              className="h-full transition-all duration-300 ease-out"
              style={{
                width: `${whitePct}%`,
                background: evalEngine === 'maia' ? '#ede9fe' : '#ffffff',
              }}
            />
          </div>
          {evalLabel && (
            <span className="text-[11px] font-mono font-semibold tabular-nums text-slate-300 w-12 text-right">{evalLabel}</span>
          )}
        </div>
      )}

      {/* Chess.com-Style Top Player Strip (flush with board edges) */}
      <BoardExtras>
      {topPlayer && capturedMat && (
        <div className={`px-2 sm:px-0 ${showEvalBar ? 'sm:pl-10' : ''}`}>
          <BoardPlayerBar
            player={topPlayer}
            capturedPieces={topPlayer.color === 'white' ? capturedMat.capturedByWhite : capturedMat.capturedByBlack}
            materialAdv={topPlayer.color === 'white' ? capturedMat.whiteAdv : capturedMat.blackAdv}
          />
        </div>
      )}

      </BoardExtras>
      <div className="w-full flex flex-col sm:flex-row items-stretch gap-1.5 sm:gap-2">
        {/* Desktop Vertical Chess.com-Style Eval Bar (click to toggle Stockfish 19 / Maia-3!) */}
        {showEvalBar && (
          <div className="hidden sm:flex flex-col items-stretch gap-1 w-8 shrink-0 select-none">
            {onToggleEvalEngine ? (
              <button
                type="button"
                onClick={onToggleEvalEngine}
                title={`Eval bar model: ${evalEngine === 'maia' ? 'Maia-3 Human Win%' : 'Stockfish 19'} — click to switch to ${
                  evalEngine === 'maia' ? 'Stockfish 19' : 'Maia-3 Human'
                }`}
                className={`w-full py-0.5 rounded text-[8.5px] font-mono font-bold tracking-tight text-center border transition cursor-pointer leading-tight ${
                  evalEngine === 'maia'
                    ? 'bg-violet-500/25 text-violet-200 border-violet-400/50 hover:bg-violet-500/35'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                }`}
              >
                {evalEngine === 'maia' ? 'Maia' : 'SF19'}
              </button>
            ) : (
              <span
                title={`Eval bar model: ${evalEngine === 'maia' ? 'Maia-3 Human Win%' : 'Stockfish 19'}`}
                className={`w-full py-0.5 rounded text-[8.5px] font-mono font-bold tracking-tight text-center border leading-tight ${
                  evalEngine === 'maia'
                    ? 'bg-violet-500/25 text-violet-200 border-violet-400/50'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                }`}
              >
                {evalEngine === 'maia' ? 'Maia' : 'SF19'}
              </span>
            )}
            <div
              onClick={onToggleEvalEngine}
              role={onToggleEvalEngine ? 'button' : undefined}
              tabIndex={onToggleEvalEngine ? 0 : undefined}
              onKeyDown={
                onToggleEvalEngine
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onToggleEvalEngine();
                      }
                    }
                  : undefined
              }
              title={
                onToggleEvalEngine
                  ? `Board eval: ${evalEngine === 'maia' ? 'Maia-3 Human Win%' : 'Stockfish 19'} — click to switch to ${
                      evalEngine === 'maia' ? 'Stockfish 19' : 'Maia-3 Human'
                    }`
                  : `Board eval: ${evalEngine === 'maia' ? 'Maia-3 Human Win%' : 'Stockfish 19'}`
              }
              className={`eval-bar-surface flex-1 flex flex-col w-full rounded-[4px] overflow-hidden bg-[#403d39] border relative transition-colors ${
                evalEngine === 'maia' ? 'border-violet-400/55' : 'border-white/15'
              } ${onToggleEvalEngine ? 'cursor-pointer hover:ring-1 hover:ring-emerald-400/50' : ''}`}
            >
              <div
                className="w-full transition-all duration-300 ease-out"
                style={{
                  height: `${barTopPct}%`,
                  background: flipped ? (evalEngine === 'maia' ? '#ede9fe' : '#ffffff') : evalEngine === 'maia' ? '#2e2640' : '#403d39',
                }}
              />
              <div
                className="w-full flex-1 transition-all duration-300 ease-out"
                style={{
                  background: flipped ? (evalEngine === 'maia' ? '#2e2640' : '#403d39') : evalEngine === 'maia' ? '#ede9fe' : '#ffffff',
                }}
              />
              {evalLabel && (
                <span
                  className={`absolute left-0 right-0 text-center text-[9px] font-mono font-extrabold tabular-nums leading-none ${
                    whitePct >= 50
                      ? flipped
                        ? 'top-1 text-[#262421]'
                        : 'bottom-1 text-[#262421]'
                      : flipped
                        ? 'bottom-1 text-white'
                        : 'top-1 text-white'
                  }`}
                >
                  {evalLabel}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Main Square Chessboard */}
        <div
          key={shakeKey > 0 ? `shake-${shakeKey}` : 'steady'}
          ref={boardRef}
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            setHoveredAnno(null);
            setHoveredMoveBadge(false);
          }}
          onPointerCancel={() => {
            setDragState(null);
            setRightDraw(null);
            setHoveredAnno(null);
            setHoveredMoveBadge(false);
          }}
          className={`chess-board-surface relative w-full sm:w-auto sm:flex-1 sm:min-w-0 aspect-square sm:rounded-[6px] overflow-hidden shadow-2xl ring-1 ring-black/25 ${
            shakeKey > 0 ? 'animate-caissa-shake' : ''
          }`}
        >
        <div className="grid grid-cols-8 grid-rows-8 w-full h-full">
          {Array.from({ length: 64 }).map((_, idx) => {
            const row = Math.floor(idx / 8);
            const col = idx % 8;
            const sq = rcToSquare(row, col, flipped);
            const isLight = (row + col) % 2 === 0;
            const piece = pieceMap[sq];
            const isLast = lastMove && (lastMove[0] === sq || lastMove[1] === sq);
            const isSelected = selected === sq;
            const isLegal = legalTargets.has(sq);
            const isOriginHint = originHintSquare === sq;
            const isDragHover = dragState?.hoverSq === sq && isLegal;
            const isHoverFocus = hoverSquareSet.has(sq);
            const customTint = highlights[sq];
            const shap = shapBySq[sq];
            const isGhost = dragState?.from === sq;
            const isHiddenForSlide = hiddenSlideDestSet.has(sq);
            const isRestoringPiece = restoringSquareSet.has(sq);

            let shapTint = '';
            if (shap) {
              const s = shap.dynamic_surplus_cp;
              if (s >= 120) shapTint = `rgba(16, 185, 129, ${Math.min(0.62, 0.22 + s / 900)})`;
              else if (s <= -100) shapTint = `rgba(244, 63, 94, ${Math.min(0.66, 0.24 + Math.abs(s) / 800)})`;
            }

            return (
              <div
                key={sq}
                onPointerDown={(e) => handlePointerDown(sq, e)}
                className="relative w-full h-full flex items-center justify-center cursor-pointer"
                style={{ backgroundColor: isLight ? palette.light : palette.dark }}
              >
                {/* Last move highlight (Chess.com move-quality tinted when badge active, classic yellow otherwise) */}
                {isLast && (
                  <div
                    className="absolute inset-0 pointer-events-none transition-colors duration-150"
                    style={{
                      background:
                        badgeVisible && badgeVisual && !coachLayerActive && lastMove && lastMove[1] === moveBadge?.square
                          ? badgeVisual.squareTint
                          : 'rgba(245, 246, 130, 0.54)',
                      opacity: lastMove && lastMove[0] === sq && badgeVisible && !coachLayerActive ? 0.72 : 1,
                    }}
                  />
                )}

                {/* King in Check crimson radial halo (Chess.com style) */}
                {checkedKingSq === sq && (
                  <div
                    className="absolute inset-0 pointer-events-none z-[4]"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(239, 68, 68, 0.94) 0%, rgba(220, 38, 38, 0.62) 44%, rgba(185, 28, 28, 0) 76%)',
                    }}
                  />
                )}

                {/* Guided Scaffolding Origin Pulse */}
                {isOriginHint && !isSelected && (
                  <div
                    className="absolute inset-0 pointer-events-none ring-2 ring-inset ring-emerald-400 animate-pulse"
                    style={{ background: 'rgba(16, 185, 129, 0.28)' }}
                  />
                )}

                {/* Selected highlight */}
                {isSelected && (
                  <div className="absolute inset-0 pointer-events-none" style={{ background: 'rgba(16, 185, 129, 0.40)' }} />
                )}

                {/* Custom / Piece-SHAP tint */}
                {(customTint || shapTint) && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{ background: customTint || shapTint }}
                  />
                )}

                {/* AI Coach Square Data Overlays (multi-color + continuous opacity, auto-softened under markers) */}
                {(overlaySquaresBySq[sq] || []).map((osq, oi) => {
                  const hex = resolveOverlayHex(osq.color);
                  const sqMarkers = overlayMarkersBySq[sq] || [];
                  const hasSameColorMarker = sqMarkers.some((m) => sameColorFamily(m.color, osq.color));
                  const hasAnyMarkerLabel = sqMarkers.some(
                    (m) =>
                      Boolean(m.label) ||
                      m.kind === 'star' ||
                      m.kind === 'warning' ||
                      m.kind === 'shield' ||
                      m.kind === 'x'
                  );
                  const rawOp = osq.opacity ?? 0.35;
                  // Prevent dense solid fills from drowning out ring/target markers on the same square
                  const baseOp =
                    (!osq.style || osq.style === 'fill') && sqMarkers.length > 0
                      ? Math.min(rawOp, hasSameColorMarker ? 0.22 : 0.28)
                      : rawOp;
                  const isSpotlit =
                    (hoveredAnno?.kind === 'square' && hoveredAnno.square === sq) ||
                    (hoveredLegendColor !== null && sameColorFamily(osq.color, hoveredLegendColor));
                  const isDimmed =
                    (hoveredAnno !== null && !(hoveredAnno.kind === 'square' && hoveredAnno.square === sq)) ||
                    (hoveredLegendColor !== null && !sameColorFamily(osq.color, hoveredLegendColor));
                  const op = isDimmed ? baseOp * 0.3 : isSpotlit ? Math.min(0.85, baseOp + 0.14) : baseOp;
                  const styleObj: React.CSSProperties =
                    osq.style === 'ring'
                      ? {
                          boxShadow: `inset 0 0 0 3.5px ${hexToRgba(hex, Math.min(1, op + 0.25))}`,
                          borderRadius: '9999px',
                          margin: '7%',
                        }
                      : osq.style === 'outline'
                        ? {
                            boxShadow: `inset 0 0 0 3px ${hexToRgba(hex, Math.min(1, op + 0.2))}`,
                            background: hexToRgba(hex, op * 0.22),
                          }
                        : osq.style === 'hatch'
                          ? {
                              backgroundImage: `repeating-linear-gradient(135deg, ${hexToRgba(hex, op)} 0px, ${hexToRgba(hex, op)} 5px, transparent 5px, transparent 10px)`,
                            }
                          : {
                              background: hexToRgba(hex, op),
                            };
                  return (
                    <React.Fragment key={`osq-${oi}`}>
                      <div
                        className="absolute inset-0 pointer-events-none z-[5] transition-opacity duration-150"
                        style={{
                          ...styleObj,
                          boxShadow: isSpotlit
                            ? `${styleObj.boxShadow ? `${styleObj.boxShadow}, ` : ''}inset 0 0 0 2.5px rgba(248, 250, 252, 0.9)`
                            : styleObj.boxShadow,
                        }}
                      />
                      {osq.label && !hasAnyMarkerLabel && (
                        <span
                          className="absolute bottom-1 left-1 z-20 max-w-[90%] truncate px-1.5 py-0.5 rounded text-[10.5px] sm:text-[11px] font-mono font-semibold tabular-nums leading-none antialiased pointer-events-none shadow-sm transition-opacity duration-150"
                          style={{
                            backgroundColor: '#0b0f19',
                            border: `1px solid ${hexToRgba(hex, Math.max(0.85, rawOp))}`,
                            color: '#f8fafc',
                            opacity: isDimmed ? 0.35 : 1,
                          }}
                        >
                          {osq.label}
                        </span>
                      )}
                    </React.Fragment>
                  );
                })}

                {/* Drag target halo (Chess.com crisp inner white frame) */}
                {isDragHover && (
                  <div
                    className="absolute inset-0 pointer-events-none z-[12]"
                    style={{ boxShadow: 'inset 0 0 0 4px rgba(255, 255, 255, 0.82)' }}
                  />
                )}

                {/* Legal move dot or capture ring (Chess.com translucent geometry) */}
                {isLegal && !piece && (
                  <div
                    className="w-[31%] h-[31%] rounded-full pointer-events-none z-10"
                    style={{ background: 'rgba(0, 0, 0, 0.16)' }}
                  />
                )}
                {isLegal && piece && (
                  <div
                    className="absolute inset-0 pointer-events-none z-10 rounded-full"
                    style={{
                      background: 'radial-gradient(transparent 0%, transparent 72%, rgba(0, 0, 0, 0.18) 74%)',
                    }}
                  />
                )}

                {/* Chess Piece */}
                {piece && (
                  <div
                    key={
                      isRestoringPiece && animState
                        ? `restore-${animState.id}-${sq}`
                        : rewardBurst &&
                            rewardBurst.square === sq &&
                            (rewardBurst.kind === 'success' || rewardBurst.kind === 'breakthrough')
                          ? `pop-${rewardBurst.id}`
                          : 'steady'
                    }
                    className={`w-[88%] h-[88%] pointer-events-none ${
                      isHiddenForSlide
                        ? 'opacity-0'
                        : isGhost
                          ? 'opacity-25 scale-95 transition-transform duration-150'
                          : isHoverFocus
                            ? 'opacity-100 scale-[1.07] transition-transform duration-150'
                            : 'opacity-100 transition-transform duration-150'
                    } ${
                      isRestoringPiece
                        ? 'animate-caissa-piece-restore-in'
                        : !isHiddenForSlide &&
                            rewardBurst &&
                            rewardBurst.square === sq &&
                            (rewardBurst.kind === 'success' || rewardBurst.kind === 'breakthrough') &&
                            (rewardBurst.arm !== 'tactile_zen' || rewardBurst.kind === 'breakthrough')
                          ? 'animate-caissa-piece-pop'
                          : ''
                    }`}
                  >
                    <PieceGlyph piece={piece} />
                  </div>
                )}

                {/* Lichess-Style Right-Click Square Circle (committed + live preview) */}
                {(() => {
                  const isPreviewCircle = rightDraw && rightDraw.from === sq && rightDraw.to === sq;
                  const circleColor = isPreviewCircle ? rightDraw.color : userCircles[sq];
                  if (!circleColor) return null;
                  const hex = resolveOverlayHex(circleColor);
                  return (
                    <svg
                      viewBox="0 0 100 100"
                      className="absolute inset-0 w-full h-full pointer-events-none z-[24]"
                      style={{ opacity: isPreviewCircle ? 0.68 : 0.92 }}
                    >
                      <circle cx="50" cy="50" r="43" fill="none" stroke="#0b0f19" strokeWidth="10.5" strokeOpacity="0.52" />
                      <circle cx="50" cy="50" r="43" fill="none" stroke={hex} strokeWidth="6.5" />
                    </svg>
                  );
                })()}

                {/* Hover Focus Highlight from Coach Text References */}
                {isHoverFocus && (
                  <div
                    className="absolute inset-0 pointer-events-none z-30 transition-opacity duration-100"
                    style={{
                      backgroundColor: 'rgba(56, 189, 248, 0.24)',
                      boxShadow:
                        'inset 0 0 0 3px rgba(125, 211, 252, 0.98), inset 0 0 0 4.5px rgba(11, 15, 25, 0.65), inset 0 0 18px rgba(56, 189, 248, 0.5)',
                    }}
                  />
                )}

                {/* Minimal Landing Highlight */}
                {rewardBurst && rewardBurst.square === sq && (
                  <div key={`burst-${rewardBurst.id}`} className="absolute inset-0 pointer-events-none z-30">
                    {rewardBurst.kind === 'calm_miss' ? (
                      <div className="absolute inset-0 bg-amber-400/20" />
                    ) : rewardBurst.kind === 'success' || rewardBurst.kind === 'breakthrough' ? (
                      <div
                        className="absolute inset-1 rounded-full border-2"
                        style={{
                          borderColor: rewardBurst.kind === 'breakthrough' ? '#fbbf24' : '#10b981',
                          opacity: 0.75,
                        }}
                      />
                    ) : null}
                  </div>
                )}

                {/* AI Coach Piece Markers & Badges (dark-cased high-contrast SVGs so rings/targets pop on any square!) */}
                {(overlayMarkersBySq[sq] || []).map((mk, mi) => {
                  const hex = resolveOverlayHex(mk.color);
                  const baseOp = Math.max(0.92, mk.opacity ?? 0.95);
                  const isSpotlit =
                    (hoveredAnno?.kind === 'square' && hoveredAnno.square === sq) ||
                    (hoveredLegendColor !== null && sameColorFamily(mk.color, hoveredLegendColor));
                  const isDimmed =
                    (hoveredAnno !== null && !(hoveredAnno.kind === 'square' && hoveredAnno.square === sq)) ||
                    (hoveredLegendColor !== null && !sameColorFamily(mk.color, hoveredLegendColor));
                  const op = isDimmed ? 0.28 : isSpotlit ? 1 : baseOp;
                  const badgeText =
                    mk.label ||
                    (mk.kind === 'star'
                      ? '★'
                      : mk.kind === 'warning'
                        ? '!'
                        : mk.kind === 'shield'
                          ? '◆'
                          : mk.kind === 'x'
                            ? '✕'
                            : '');
                  return (
                    <div
                      key={`mk-${mi}`}
                      className="absolute inset-0 pointer-events-none z-[26] transition-opacity duration-150"
                      style={{ opacity: op }}
                    >
                      {(mk.kind === 'ring' || mk.kind === 'pulse') && (
                        <svg
                          viewBox="0 0 100 100"
                          className={`absolute inset-0 w-full h-full ${mk.kind === 'pulse' ? 'animate-pulse' : ''}`}
                        >
                          <circle cx="50" cy="50" r="42" fill="none" stroke="#0b0f19" strokeWidth="11" strokeOpacity="0.78" />
                          <circle cx="50" cy="50" r="42" fill="none" stroke={hex} strokeWidth="6.5" />
                          <circle cx="50" cy="50" r="42" fill="none" stroke="#ffffff" strokeWidth="1.5" strokeOpacity={isSpotlit ? 0.85 : 0.42} />
                        </svg>
                      )}
                      {mk.kind === 'target' && (
                        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full">
                          {/* High-contrast dark outer halo so target stays unmistakable on red/dark/piece squares */}
                          <circle cx="50" cy="50" r="40" fill="none" stroke="#0b0f19" strokeWidth="11.5" strokeDasharray="18 9" strokeOpacity="0.82" />
                          <line x1="50" y1="3" x2="50" y2="21" stroke="#0b0f19" strokeWidth="11" strokeLinecap="round" strokeOpacity="0.82" />
                          <line x1="50" y1="79" x2="50" y2="97" stroke="#0b0f19" strokeWidth="11" strokeLinecap="round" strokeOpacity="0.82" />
                          <line x1="3" y1="50" x2="21" y2="50" stroke="#0b0f19" strokeWidth="11" strokeLinecap="round" strokeOpacity="0.82" />
                          <line x1="79" y1="50" x2="97" y2="50" stroke="#0b0f19" strokeWidth="11" strokeLinecap="round" strokeOpacity="0.82" />
                          {/* Vivid colored crosshair & ring */}
                          <circle cx="50" cy="50" r="40" fill="none" stroke={hex} strokeWidth="6.5" strokeDasharray="18 9" />
                          <line x1="50" y1="3" x2="50" y2="21" stroke={hex} strokeWidth="6" strokeLinecap="round" />
                          <line x1="50" y1="79" x2="50" y2="97" stroke={hex} strokeWidth="6" strokeLinecap="round" />
                          <line x1="3" y1="50" x2="21" y2="50" stroke={hex} strokeWidth="6" strokeLinecap="round" />
                          <line x1="79" y1="50" x2="97" y2="50" stroke={hex} strokeWidth="6" strokeLinecap="round" />
                          {/* Subtle white core sheen for peak legibility */}
                          <circle cx="50" cy="50" r="40" fill="none" stroke="#ffffff" strokeWidth="1.4" strokeDasharray="18 9" strokeOpacity={isSpotlit ? 0.9 : 0.45} />
                        </svg>
                      )}
                      {mk.kind === 'x' && !mk.label && (
                        <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full">
                          <line x1="22" y1="22" x2="78" y2="78" stroke="#0b0f19" strokeWidth="14" strokeLinecap="round" strokeOpacity="0.78" />
                          <line x1="78" y1="22" x2="22" y2="78" stroke="#0b0f19" strokeWidth="14" strokeLinecap="round" strokeOpacity="0.78" />
                          <line x1="22" y1="22" x2="78" y2="78" stroke={hex} strokeWidth="8.5" strokeLinecap="round" />
                          <line x1="78" y1="22" x2="22" y2="78" stroke={hex} strokeWidth="8.5" strokeLinecap="round" />
                        </svg>
                      )}
                      {badgeText && (
                        <span
                          className="absolute top-1 right-1 max-w-[92%] truncate px-1.5 py-0.5 rounded-full text-[10.5px] sm:text-[11px] font-mono font-semibold leading-none antialiased shadow-sm"
                          style={{
                            backgroundColor: '#0b0f19',
                            border: `1px solid ${hexToRgba(hex, 0.95)}`,
                            color: '#f8fafc',
                            boxShadow: isSpotlit ? `0 0 0 1px rgba(248, 250, 252, 0.9)` : undefined,
                          }}
                        >
                          {badgeText}
                        </span>
                      )}
                    </div>
                  );
                })}

                {/* Chess.com-Style Circular Move Classification Badge (Brilliant / Great / Best / Good / Book / Mistake / Blunder) */}
                {badgeVisible &&
                  moveBadge &&
                  badgeVisual &&
                  moveBadge.square === sq &&
                  !(coachLayerActive && (overlayMarkersBySq[sq]?.length || 0) > 0) && (
                    <div
                      key={`move-badge-${fen}-${moveBadge.square}-${moveBadge.kind}`}
                      className="absolute top-[3%] right-[3%] w-[34%] h-[34%] min-w-[19px] min-h-[19px] max-w-[28px] max-h-[28px] pointer-events-none z-[27] flex items-center justify-center"
                    >
                      {(moveBadge.kind === 'brilliant' ||
                        moveBadge.kind === 'great' ||
                        moveBadge.kind === 'best') && (
                        <span
                          className="absolute inset-[-16%] rounded-[32%] animate-chesscom-reward-ring"
                          style={{
                            border: `2px solid ${badgeVisual.ring}`,
                            backgroundColor: `${badgeVisual.bg}22`,
                          }}
                        />
                      )}
                      <MoveBadgeCircle
                        kind={moveBadge.kind}
                        size="board"
                        className="animate-chesscom-badge-pop relative"
                      />
                    </div>
                  )}

                {/* Piece-SHAP dynamic surplus badge */}
                {shap && Math.abs(shap.dynamic_surplus_cp) >= 80 && (
                  <span
                    className={`absolute top-1 right-1 z-20 px-1.5 py-0.5 rounded text-[10.5px] sm:text-[11px] font-mono font-semibold tabular-nums leading-none antialiased pointer-events-none shadow-sm ${
                      shap.dynamic_surplus_cp >= 0
                        ? 'bg-emerald-600 text-white'
                        : 'bg-rose-600 text-white'
                    }`}
                  >
                    {shap.dynamic_surplus_cp > 0 ? '+' : ''}
                    {(shap.dynamic_surplus_cp / 100).toFixed(1)}
                  </span>
                )}

                {/* Crisp Chess.com-Style Corner Coordinates */}
                {col === 0 && (
                  <span
                    className="absolute top-0.5 left-1 text-[10px] sm:text-[11px] font-bold leading-none pointer-events-none select-none opacity-90"
                    style={{ color: isLight ? palette.lightCoord : palette.darkCoord }}
                  >
                    {sq[1]}
                  </span>
                )}
                {row === 7 && (
                  <span
                    className="absolute bottom-0.5 right-1 text-[10px] sm:text-[11px] font-bold leading-none pointer-events-none select-none opacity-90"
                    style={{ color: isLight ? palette.lightCoord : palette.darkCoord }}
                  >
                    {sq[0]}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* SVG Move Arrows Layer (unified single-path arrows — zero shaft/head overlap!) */}
        {combinedArrows.length > 0 && (() => {
          // Group arrows by undirected corridor so parallel/opposite arrows don't stack on top of each other
          const corridorCounts = new Map<string, number>();
          const corridorIndex = new Map<number, { idx: number; total: number }>();
          combinedArrows.forEach((ar, i) => {
            const key = ar.from < ar.to ? `${ar.from}-${ar.to}` : `${ar.to}-${ar.from}`;
            corridorCounts.set(key, (corridorCounts.get(key) || 0) + 1);
            corridorIndex.set(i, { idx: (corridorCounts.get(key) || 1) - 1, total: 1 });
          });
          combinedArrows.forEach((ar, i) => {
            const key = ar.from < ar.to ? `${ar.from}-${ar.to}` : `${ar.to}-${ar.from}`;
            const cur = corridorIndex.get(i)!;
            cur.total = corridorCounts.get(key) || 1;
          });

          const arrowGeoms = combinedArrows.map((ar, i) => {
            const [r1, c1] = squareToRC(ar.from, flipped);
            const [r2, c2] = squareToRC(ar.to, flipped);
            const x1 = c1 * 100 + 50;
            const y1 = r1 * 100 + 50;
            const x2 = c2 * 100 + 50;
            const y2 = r2 * 100 + 50;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            // Perpendicular unit vector for separating overlapping corridor arrows
            const px = -uy;
            const py = ux;
            const corr = corridorIndex.get(i) || { idx: 0, total: 1 };
            const lateralShift = corr.total > 1 ? (corr.idx - (corr.total - 1) / 2) * 16 : 0;

            const sx = x1 + ux * 18 + px * lateralShift;
            const sy = y1 + uy * 18 + py * lateralShift;
            const tipX = x2 - ux * 12 + px * lateralShift;
            const tipY = y2 - uy * 12 + py * lateralShift;

            const hex = resolveOverlayHex(ar.color);
            const rawMultiColors =
              'colors' in ar && Array.isArray(ar.colors) && ar.colors.length >= 2 ? ar.colors : null;
            const multiColors = rawMultiColors ? rawMultiColors.map((c) => resolveOverlayHex(c)) : null;
            const isSpotlit =
              coachLayerActive &&
              ((hoveredAnno?.kind === 'arrow' && hoveredAnno.index === i) ||
                (hoveredLegendColor !== null && sameColorFamily(ar.color, hoveredLegendColor)));
            const isDimmed =
              coachLayerActive &&
              ((hoveredAnno !== null && !(hoveredAnno.kind === 'arrow' && hoveredAnno.index === i)) ||
                (hoveredLegendColor !== null && !sameColorFamily(ar.color, hoveredLegendColor)));
            const baseSw = multiColors
              ? multiColors.length >= 3
                ? 16.5
                : 14.5
              : ar.width === 'thick'
                ? 15
                : ar.width === 'thin'
                  ? 9
                  : 12;
            const sw = isSpotlit ? baseSw + 2.5 : baseSw;
            const headLen = Math.min(len * 0.42, sw * 2.55);
            const headHalfW = sw * 1.38;
            const shaftHalfW = sw * 0.5;
            const baseX = tipX - ux * headLen;
            const baseY = tipY - uy * headLen;
            const mx = (sx + tipX) * 0.5;
            const my = (sy + tipY) * 0.5;
            const gradId = multiColors ? `${svgGradPrefix}-arr-${i}` : null;

            // Single unified closed polygon for solid arrows (zero overlap/double-blend!)
            const unifiedPoints = [
              `${(sx + px * shaftHalfW).toFixed(1)},${(sy + py * shaftHalfW).toFixed(1)}`,
              `${(baseX + px * shaftHalfW).toFixed(1)},${(baseY + py * shaftHalfW).toFixed(1)}`,
              `${(baseX + px * headHalfW).toFixed(1)},${(baseY + py * headHalfW).toFixed(1)}`,
              `${tipX.toFixed(1)},${tipY.toFixed(1)}`,
              `${(baseX - px * headHalfW).toFixed(1)},${(baseY - py * headHalfW).toFixed(1)}`,
              `${(baseX - px * shaftHalfW).toFixed(1)},${(baseY - py * shaftHalfW).toFixed(1)}`,
              `${(sx - px * shaftHalfW).toFixed(1)},${(sy - py * shaftHalfW).toFixed(1)}`,
            ].join(' ');

            const headPoints = [
              `${(baseX + px * headHalfW).toFixed(1)},${(baseY + py * headHalfW).toFixed(1)}`,
              `${tipX.toFixed(1)},${tipY.toFixed(1)}`,
              `${(baseX - px * headHalfW).toFixed(1)},${(baseY - py * headHalfW).toFixed(1)}`,
            ].join(' ');

            const baseOp = ar.opacity ?? 0.86;
            const op = isDimmed ? baseOp * 0.24 : isSpotlit ? 0.98 : baseOp;
            return {
              ar,
              i,
              sx,
              sy,
              baseX,
              baseY,
              mx,
              my,
              px,
              py,
              shaftHalfW,
              unifiedPoints,
              headPoints,
              hex,
              multiColors,
              gradId,
              sw,
              op,
              isSpotlit,
            };
          });

          const hasGradients = arrowGeoms.some((g) => Boolean(g.gradId && g.multiColors));

          return (
            <svg
              viewBox="0 0 800 800"
              className="absolute inset-0 w-full h-full pointer-events-none z-20"
            >
              {hasGradients && (
                <defs>
                  {arrowGeoms.map(({ gradId, multiColors, mx, my, px, py, shaftHalfW }) => {
                    if (!gradId || !multiColors) return null;
                    const n = multiColors.length;
                    return (
                      <linearGradient
                        key={gradId}
                        id={gradId}
                        gradientUnits="userSpaceOnUse"
                        x1={mx - px * shaftHalfW}
                        y1={my - py * shaftHalfW}
                        x2={mx + px * shaftHalfW}
                        y2={my + py * shaftHalfW}
                      >
                        {multiColors.map((hexCol, ci) => {
                          const s0 = `${((ci / n) * 100).toFixed(2)}%`;
                          const s1 = `${(((ci + 1) / n) * 100).toFixed(2)}%`;
                          return (
                            <React.Fragment key={ci}>
                              <stop offset={s0} stopColor={hexCol} />
                              <stop offset={s1} stopColor={hexCol} />
                            </React.Fragment>
                          );
                        })}
                      </linearGradient>
                    );
                  })}
                </defs>
              )}
              {arrowGeoms.map(({ ar, i, sx, sy, baseX, baseY, unifiedPoints, headPoints, hex, gradId, sw, op, isSpotlit }) => (
                <g key={`arrow-${ar.from}-${ar.to}-${i}`} opacity={op}>
                  {ar.dashed ? (
                    <>
                      <line
                        x1={sx}
                        y1={sy}
                        x2={baseX}
                        y2={baseY}
                        stroke={gradId ? `url(#${gradId})` : hex}
                        strokeWidth={sw}
                        strokeLinecap="butt"
                        strokeDasharray="20 14"
                      />
                      <polygon
                        points={headPoints}
                        fill={gradId ? `url(#${gradId})` : hex}
                        stroke={isSpotlit ? '#f8fafc' : '#0b0f19'}
                        strokeWidth={isSpotlit ? 2.5 : 1.6}
                        strokeLinejoin="round"
                      />
                    </>
                  ) : (
                    <polygon
                      points={unifiedPoints}
                      fill={gradId ? `url(#${gradId})` : hex}
                      stroke={isSpotlit ? '#f8fafc' : '#0b0f19'}
                      strokeWidth={isSpotlit ? 3 : 2}
                      strokeLinejoin="round"
                    />
                  )}
                </g>
              ))}
            </svg>
          );
        })()}

        {/* Lichess-Style Right-Click Dragged User Arrows Layer (committed + live drag preview) */}
        {(userArrows.length > 0 || (rightDraw && rightDraw.from !== rightDraw.to)) && (
          <svg
            viewBox="0 0 800 800"
            className="absolute inset-0 w-full h-full pointer-events-none z-[23]"
          >
            {userArrows.map((ua, idx) => {
              const hex = resolveOverlayHex(ua.color);
              const pts = buildUnifiedArrowPolygon(ua.from, ua.to, flipped, 14);
              return (
                <polygon
                  key={`ua-${ua.from}-${ua.to}-${idx}`}
                  points={pts}
                  fill={hex}
                  fillOpacity={0.86}
                  stroke="#0b0f19"
                  strokeWidth={2}
                  strokeOpacity={0.62}
                  strokeLinejoin="round"
                />
              );
            })}
            {rightDraw && rightDraw.from !== rightDraw.to && (
              <polygon
                points={buildUnifiedArrowPolygon(rightDraw.from, rightDraw.to, flipped, 14)}
                fill={resolveOverlayHex(rightDraw.color)}
                fillOpacity={0.58}
                stroke="#0b0f19"
                strokeWidth={2}
                strokeOpacity={0.45}
                strokeLinejoin="round"
              />
            )}
          </svg>
        )}

        {/* Move Classification Badge Hover Callout (Chess.com style — shows why a move earned its badge) */}
        {!coachLayerActive && badgeVisible && hoveredMoveBadge && moveBadge && badgeVisual && moveBadge.detail && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-[35] pointer-events-none max-w-[92%] px-3 py-1.5 rounded-lg border shadow-2xl backdrop-blur-md transition-all duration-150 ${
              badgeAnchorRow < 4 ? 'bottom-2.5' : 'top-2.5'
            }`}
            style={{
              backgroundColor: 'rgba(11, 15, 25, 0.94)',
              borderColor: hexToRgba(badgeVisual.bg, 0.72),
            }}
          >
            <div className="flex items-center gap-2 text-[11.5px] leading-snug">
              <MoveBadgeCircle kind={moveBadge.kind} size="xs" />
              <span className="font-bold text-white shrink-0">{badgeVisual.title}</span>
              <span className="text-slate-400 shrink-0">·</span>
              <span className="text-slate-100">{moveBadge.detail}</span>
            </div>
          </div>
        )}

        {/* Hover-Linked Annotation Explanation Callout (docks opposite hovered half, zero pointer capture) */}
        {coachLayerActive && activeCallout && activeCallout.note && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-[35] pointer-events-none max-w-[92%] px-3 py-1.5 rounded-lg border shadow-2xl backdrop-blur-md transition-all duration-150 ${
              activeCallout.anchorRow < 4 ? 'bottom-2.5' : 'top-2.5'
            }`}
            style={{
              backgroundColor: 'rgba(11, 15, 25, 0.93)',
              borderColor: hexToRgba(resolveOverlayHex(activeCallout.color), 0.65),
            }}
          >
            <div className="flex items-center gap-2 text-[11.5px] leading-snug">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/30"
                style={{ backgroundColor: resolveOverlayHex(activeCallout.color) }}
              />
              <span className="font-mono font-bold text-white shrink-0">{activeCallout.title}</span>
              <span className="text-slate-400 shrink-0">—</span>
              <span className="text-slate-100">{activeCallout.note}</span>
            </div>
          </div>
        )}

        {/* Hover Focus Preview Arrow Layer (Single Move or Multi-Arrow Tactic Ray) */}
        {(() => {
          const hoverArrows = (
            hoverFocus?.arrows && hoverFocus.arrows.length > 0
              ? hoverFocus.arrows
              : hoverFocus?.arrow
                ? [hoverFocus.arrow]
                : []
          ).filter((a) => a.from !== a.to);
          if (hoverArrows.length === 0) return null;
          return (
            <svg
              viewBox="0 0 800 800"
              className="absolute inset-0 w-full h-full pointer-events-none z-30"
            >
              <defs>
                {hoverArrows.map((ar, idx) => {
                  const hex = ar.color ? resolveOverlayHex(ar.color) : '#38bdf8';
                  return (
                    <marker
                      key={`hf-m-${idx}`}
                      id={`hover-focus-arrow-head-${idx}`}
                      markerWidth="4.4"
                      markerHeight="4.4"
                      refX="2.7"
                      refY="2.2"
                      orient="auto"
                    >
                      <polygon points="0 0, 4.4 2.2, 0 4.4" fill={hex} fillOpacity={0.96} />
                    </marker>
                  );
                })}
              </defs>
              {hoverArrows.map((ar, idx) => {
                const [r1, c1] = squareToRC(ar.from, flipped);
                const [r2, c2] = squareToRC(ar.to, flipped);
                const x1 = c1 * 100 + 50;
                const y1 = r1 * 100 + 50;
                const x2 = c2 * 100 + 50;
                const y2 = r2 * 100 + 50;
                const dx = x2 - x1;
                const dy = y2 - y1;
                const len = Math.hypot(dx, dy) || 1;
                const sx = x1 + (dx / len) * 16;
                const sy = y1 + (dy / len) * 16;
                const ex = x2 - (dx / len) * 20;
                const ey = y2 - (dy / len) * 20;
                const hex = ar.color ? resolveOverlayHex(ar.color) : '#38bdf8';
                return (
                  <g key={`hf-a-${idx}`}>
                    <line
                      x1={sx}
                      y1={sy}
                      x2={ex}
                      y2={ey}
                      stroke="#0b0f19"
                      strokeWidth={20}
                      strokeLinecap="round"
                      strokeDasharray={ar.dashed ? '22 16' : undefined}
                      strokeOpacity={0.5}
                    />
                    <line
                      x1={sx}
                      y1={sy}
                      x2={ex}
                      y2={ey}
                      stroke={hex}
                      strokeWidth={14}
                      strokeLinecap="round"
                      strokeDasharray={ar.dashed ? '22 16' : undefined}
                      strokeOpacity={0.95}
                      markerEnd={`url(#hover-focus-arrow-head-${idx})`}
                    />
                  </g>
                );
              })}
            </svg>
          );
        })()}

        {/* Animated Moving & Captured Pieces Layer (GPU-composited slide on move stepping) */}
        {animState && (
          <div className="absolute inset-0 pointer-events-none z-[25]">
            {animState.fadingOut.map((fade) => {
              const [r, c] = squareToRC(fade.square, flipped);
              return (
                <div
                  key={`cap-${animState.id}-${fade.square}`}
                  className="absolute flex items-center justify-center animate-caissa-piece-capture-out"
                  style={{
                    width: '12.5%',
                    height: '12.5%',
                    left: `${c * 12.5}%`,
                    top: `${r * 12.5}%`,
                  }}
                >
                  <div className="w-[88%] h-[88%]">
                    <PieceGlyph piece={fade.piece} />
                  </div>
                </div>
              );
            })}
            {animState.slides.map((slide) => {
              const [r1, c1] = squareToRC(slide.from, flipped);
              const [r2, c2] = squareToRC(slide.to, flipped);
              return (
                <div
                  key={`slide-${animState.id}-${slide.from}-${slide.to}`}
                  className="absolute flex items-center justify-center animate-caissa-piece-slide"
                  style={
                    {
                      width: '12.5%',
                      height: '12.5%',
                      left: `${c2 * 12.5}%`,
                      top: `${r2 * 12.5}%`,
                      '--slide-dx': `${(c1 - c2) * 100}%`,
                      '--slide-dy': `${(r1 - r2) * 100}%`,
                      '--slide-dur': `${slide.durationMs}ms`,
                    } as React.CSSProperties
                  }
                >
                  <div className="w-[88%] h-[88%]">
                    <PieceGlyph piece={slide.piece} />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Dragged Floating Piece (lifted 34px above finger on touch!) */}
        {dragState && (
          <div
            className="absolute pointer-events-none z-30"
            style={{
              width: '14.5%',
              height: '14.5%',
              left: dragState.x,
              top: dragState.y - (dragState.isTouch ? 34 : 0),
              transform: 'translate(-50%, -50%) scale(1.14)',
            }}
          >
            <PieceGlyph piece={dragState.piece} />
          </div>
        )}

        {/* Promotion Picker Popover */}
        {promoPending && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose promotion piece"
            onClick={() => setPromoPending(null)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setPromoPending(null);
            }}
            className="absolute inset-0 bg-black/55 backdrop-blur-[1px] z-40 flex items-center justify-center"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="surface-3 rounded-xl p-2.5 flex gap-2 shadow-2xl"
            >
              {([
                ['q', 'Queen'],
                ['r', 'Rook'],
                ['b', 'Bishop'],
                ['n', 'Knight'],
              ] as const).map(([pr, name]) => (
                <button
                  key={pr}
                  type="button"
                  aria-label={`Promote to ${name}`}
                  title={`Promote to ${name}`}
                  onClick={() => {
                    onMove?.(promoPending.from, promoPending.to, pr);
                    setPromoPending(null);
                  }}
                  className="w-14 h-14 rounded-lg bg-[#2a3142] hover:bg-emerald-600/30 border border-white/10 p-1.5 transition cursor-pointer"
                >
                  <PieceGlyph piece={`${promoPending.color}${pr.toUpperCase()}`} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>

    <BoardExtras>
    {/* Chess.com-Style Bottom Player Strip (flush with board edges) */}
    {bottomPlayer && capturedMat && (
      <div className={`px-2 sm:px-0 ${showEvalBar ? 'sm:pl-10' : ''}`}>
        <BoardPlayerBar
          player={bottomPlayer}
          capturedPieces={bottomPlayer.color === 'white' ? capturedMat.capturedByWhite : capturedMat.capturedByBlack}
          materialAdv={bottomPlayer.color === 'white' ? capturedMat.whiteAdv : capturedMat.blackAdv}
        />
      </div>
    )}

    {arrowLegendItems.length > 0 && (
      <div className="mx-2 sm:mx-0 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] surface-1 border border-white/[0.07] rounded-lg py-1.5 px-2.5">
        <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold shrink-0">Arrows</span>
        {arrowLegendItems.map((item, idx) => {
          const hex = resolveOverlayHex(item.color);
          return (
            <span key={idx} className="inline-flex items-center gap-1.5 text-slate-200">
              <svg viewBox="0 0 22 12" className="w-4 h-2.5 shrink-0" aria-hidden="true">
                <line
                  x1="1"
                  y1="6"
                  x2="15"
                  y2="6"
                  stroke={hex}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeDasharray={item.dashed ? '4 3' : undefined}
                  strokeOpacity={item.opacity ?? 0.9}
                />
                <polygon points="13,2 21,6 13,10" fill={hex} fillOpacity={item.opacity ?? 0.9} />
              </svg>
              <span>{item.label}</span>
            </span>
          );
        })}
      </div>
    )}
    {hasAgentVisuals && (
      <div className="mx-2 sm:mx-0 flex flex-wrap items-center justify-between gap-2 text-[11px] surface-1 border border-violet-500/25 rounded-lg py-1.5 px-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
          {coachLayerActive ? (
            (agentOverlay?.legend || []).length > 0 ? (
              agentOverlay!.legend.map((lg, idx) => {
                const isLit =
                  (hoveredAnno !== null && sameColorFamily(lg.color, hoveredAnno.color)) ||
                  (hoveredLegendColor !== null && sameColorFamily(lg.color, hoveredLegendColor));
                return (
                  <span
                    key={idx}
                    onMouseEnter={() => setHoveredLegendColor(lg.color)}
                    onMouseLeave={() => setHoveredLegendColor(null)}
                    className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded transition cursor-default ${
                      isLit ? 'bg-white/10 text-white ring-1 ring-white/25' : 'text-slate-200 hover:bg-white/[0.06]'
                    }`}
                    title="Hover to spotlight matching board annotations"
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-white/30 shrink-0"
                      style={{
                        backgroundColor: hexToRgba(resolveOverlayHex(lg.color), lg.opacity ?? 0.9),
                      }}
                    />
                    <span>{lg.label}</span>
                  </span>
                );
              })
            ) : (
              <span className="text-violet-300 font-medium">AI Coach overlay active — hover annotations for notes</span>
            )
          ) : (
            <span className="text-slate-400">AI Coach overlay hidden (showing game arrows)</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {arrows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setHoveredAnno(null);
                setHoveredLegendColor(null);
                setShowCoachLayer((v) => !v);
              }}
              className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-slate-200 transition cursor-pointer"
              title={coachLayerActive ? 'Temporarily show default game arrows instead of AI overlay' : 'Show AI Coach overlay'}
            >
              {coachLayerActive ? 'Game arrows' : 'AI overlay'}
            </button>
          )}
          {onClearAgentOverlay && (
            <button
              type="button"
              onClick={onClearAgentOverlay}
              className="text-[10.5px] font-medium text-slate-400 hover:text-white underline shrink-0 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    )}
    </BoardExtras>
    </div>
  );
};
