import { MobileSession, MoveStrip, useMobileSession } from '../components/MobileSession';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  BookmarkPlus,
  Bot,
  CheckCircle2,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Compass,
  Cpu,
  ExternalLink,
  Flame,
  Layers,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Star,
  Swords,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api } from '../api/client';
import { ChessBoard, MoveBadgeCircle, type BoardArrow, type BoardPlayerStrip } from '../components/ChessBoard';
import { MistakeReview, reviewPositions } from '../components/MistakeReview';
import { CoachBrief } from '../components/CoachBrief';
import { EvalCharts } from '../components/EvalCharts';
import { InfoTooltip, MOTIF_EXPLANATIONS } from '../components/InfoTooltip';
import { PositionAgentPanel } from '../components/PositionAgentPanel';
import type { SparringSeed } from './SparringPage';
import type { BoardOverlay, BoardTheme, GameDetail, PieceShapEntry } from '../types/chess';
import type { BoardHoverFocus } from '../utils/chessRefs';
import { MOVE_BADGE_VISUALS, classifyPlyRecord } from '../utils/moveClassify';
import { soundEngine } from '../utils/sound';

function formatClock(sec: number | null | undefined): string | undefined {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return undefined;
  const clamped = Math.max(0, Math.round(sec));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface GameAnalyzerPageProps {
  gameId: string;
  initialPly?: number | null;
  boardTheme: BoardTheme;
  onBack: () => void;
  onOpenGame: (gameId: string, ply?: number) => void;
  onSparPosition?: (seed: Omit<SparringSeed, 'tick'>) => void;
}

export const GameAnalyzerPage: React.FC<GameAnalyzerPageProps> = ({
  gameId,
  initialPly = null,
  boardTheme,
  onBack,
  onOpenGame,
  onSparPosition,
}) => {
  const [game, setGame] = useState<GameDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [analyzingPoll, setAnalyzingPoll] = useState(false);
  const mobile = useMobileSession();
  const [reviewing, setReviewing] = useState(false);
  const mistakes = useMemo(() => game ? reviewPositions(game) : [], [game]);
  const [plyIdx, setPlyIdx] = useState(0); // 0..plies.length (where plies.length is final board!)
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [showArrows, setShowArrows] = useState(true);
  const [evalEngine, setEvalEngine] = useState<'sf' | 'maia'>(() => {
    try {
      return localStorage.getItem('pavlov_eval_engine') === 'maia' ? 'maia' : 'sf';
    } catch {
      return 'sf';
    }
  });
  const [sandboxEval, setSandboxEval] = useState<{
    fen: string;
    stockfish: { cp_stm: number; win_stm: number; best_uci?: string };
    maia: { human_win_pct: number; top_moves?: Array<{ uci: string; san: string; prob: number }> };
  } | null>(null);
  const toggleEvalEngine = () => {
    setEvalEngine((prev) => {
      const next = prev === 'sf' ? 'maia' : 'sf';
      try {
        localStorage.setItem('pavlov_eval_engine', next);
      } catch {}
      return next;
    });
  };
  const [showShap, setShowShap] = useState(false);
  const [revealBoardTick, setRevealBoardTick] = useState(0);
  const [shapLoading, setShapLoading] = useState(false);
  const shapCacheRef = useRef<Map<string, PieceShapEntry[]>>(new Map());
  const [studioTab, setStudioTab] = useState<'brief' | 'coach' | 'similar'>('brief');
  const [coachAutoPrompt, setCoachAutoPrompt] = useState<{ id: number; text: string } | null>(null);
  const movesListRef = useRef<HTMLDivElement | null>(null);
  const [agentOverlay, setAgentOverlay] = useState<BoardOverlay | null>(null);
  const [hoverFocus, setHoverFocus] = useState<BoardHoverFocus | null>(null);
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('pavlov_analyzer_split_pct'));
      if (Number.isFinite(saved) && saved >= 28 && saved <= 66) return saved;
    } catch {}
    return 44;
  });
  const [draggingSplit, setDraggingSplit] = useState(false);
  const studioContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const rect = studioContainerRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(28, Math.min(66, pct));
      setSplitPct(clamped);
    };
    const onUp = () => {
      setDraggingSplit(false);
      try {
        localStorage.setItem('pavlov_analyzer_split_pct', String(Math.round(splitPct)));
      } catch {}
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit, splitPct]);
  const [similarMode, setSimilarMode] = useState<'hybrid' | 'neural' | 'structural' | 'bm25'>('hybrid');
  const [similarMatches, setSimilarMatches] = useState<Array<Record<string, any>>>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [sandboxLine, setSandboxLine] = useState<Array<{ fen: string; san: string; uci: string; from: string; to: string; moveLabel: string }>>([]);
  const [sandboxIdx, setSandboxIdx] = useState(-1);
  const evalCacheRef = useRef<Map<string, {
    stockfish: { cp_stm: number; win_stm: number; best_uci?: string };
    maia: { human_win_pct: number; top_moves?: Array<{ uci: string; san: string; prob: number }> };
  }>>(new Map());
  const [actionToast, setActionToast] = useState('');

  const fen4Key = (f: string) => f.trim().split(/\s+/).slice(0, 4).join(' ');
  const activeSandboxStep = sandboxIdx >= 0 && sandboxIdx < sandboxLine.length ? sandboxLine[sandboxIdx] : null;
  const sandboxFen = activeSandboxStep ? activeSandboxStep.fen : null;
  const clearSandbox = () => {
    setSandboxLine([]);
    setSandboxIdx(-1);
  };

  const loadGame = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const g = await api.getGame(gameId);
      setGame(g);
      setLoadError('');
      if (g.analysis_status === 'done') {
        setAnalyzingPoll(false);
      } else if (g.analysis_status === 'pending' || g.analysis_status === 'running') {
        setAnalyzingPoll(true);
      }
      setOrientation(g.focus_color || 'white');
      // Seed client-side transposition eval cache with all already-analyzed game plies (0ms variation reuse!)
      for (const p of g.plies || []) {
        if (p.ply >= 4 && p.sf_best_uci) {
          evalCacheRef.current.set(fen4Key(p.fen), {
            stockfish: {
              cp_stm: p.sf_best_cp,
              win_stm: p.sf_best_win,
              best_uci: p.sf_best_uci,
            },
            maia: {
              human_win_pct: p.human_win_pct,
              top_moves: p.maia_top || [],
            },
          });
        }
      }
      if (!silent) {
        // Jump to requested ply if provided, else top personal blindspot, else start
        if (typeof initialPly === 'number' && initialPly >= 0 && initialPly <= (g.plies?.length || 0)) {
          setPlyIdx(initialPly);
        } else {
          const topBs = g.summary?.personal_blindspots?.[0];
          if (topBs && typeof topBs.ply === 'number') {
            setPlyIdx(topBs.ply);
          } else {
            setPlyIdx(0);
          }
        }
        clearSandbox();
        setShowShap(false);
      }
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || 'Could not load game analysis.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    setReviewing(false);
    loadGame();
  }, [gameId, initialPly]);

  useEffect(() => {
    if (!analyzingPoll) return;
    const id = window.setInterval(() => {
      loadGame(true);
    }, 3000);
    return () => window.clearInterval(id);
  }, [analyzingPoll, gameId]);

  const stepBack = () => {
    if (!game) return;
    setAgentOverlay(null);
    setShowShap(false);
    if (sandboxIdx > 0) {
      setSandboxIdx((i) => i - 1);
      return;
    }
    if (sandboxIdx === 0) {
      clearSandbox();
      return;
    }
    setPlyIdx((p) => Math.max(0, p - 1));
  };

  const stepForward = () => {
    if (!game) return;
    setAgentOverlay(null);
    setShowShap(false);
    if (sandboxIdx >= 0) {
      if (sandboxIdx < sandboxLine.length - 1) {
        setSandboxIdx((i) => i + 1);
      }
      return;
    }
    setPlyIdx((p) => Math.min(game.plies.length, p + 1));
  };

  // Keyboard arrow stepping on desktop (supports stepping smoothly inside explored variations too!)
  useEffect(() => {
    if (reviewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (!game) return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight') {
        stepForward();
      } else if (e.key === 'ArrowLeft') {
        stepBack();
      } else if (e.key === 'f') {
        setOrientation((o) => (o === 'white' ? 'black' : 'white'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game, sandboxIdx, sandboxLine.length, reviewing]);

  const finalFen = useMemo(() => {
    if (!game || !game.plies.length) return new Chess().fen();
    const last = game.plies[game.plies.length - 1];
    try {
      const c = new Chess(last.fen);
      c.move({ from: last.uci.slice(0, 2), to: last.uci.slice(2, 4), promotion: last.uci[4] });
      return c.fen();
    } catch {
      return last.fen;
    }
  }, [game]);

  const currentPly = game && plyIdx < game.plies.length ? game.plies[plyIdx] : null;
  const activeFen = sandboxFen || (currentPly ? currentPly.fen : finalFen);
  useEffect(() => { setCoachAutoPrompt(null); }, [activeFen, gameId]);

  useEffect(() => {
    setHoverFocus(null);

  }, [activeFen, studioTab]);

  useEffect(() => {
    if (studioTab !== 'brief' || sandboxFen || !movesListRef.current) return;
    const box = movesListRef.current;
    const activeEl = box.querySelector<HTMLElement>('[data-active-move="true"]');
    if (!activeEl) return;
    const top = activeEl.offsetTop;
    const bottom = top + activeEl.offsetHeight;
    if (top < box.scrollTop) {
      box.scrollTop = Math.max(0, top - 8);
    } else if (bottom > box.scrollTop + box.clientHeight) {
      box.scrollTop = bottom - box.clientHeight + 8;
    }
  }, [plyIdx, studioTab, sandboxFen]);

  // Debounced background warm-up when pausing on a position outside the Coach tab
  // (when Coach tab is open, PositionAgentPanel already hydrates immediately on FEN change)
  useEffect(() => {
    if (!game || !activeFen || studioTab === 'coach') return;
    const t = window.setTimeout(() => {
      api.precomputeAgent(activeFen).catch(() => {});
    }, 600);
    return () => window.clearTimeout(t);
  }, [game?.id, activeFen, studioTab]);

  const prevPly = game && plyIdx > 0 && plyIdx <= game.plies.length ? game.plies[plyIdx - 1] : null;
  const lastMove: [string, string] | null = activeSandboxStep
    ? [activeSandboxStep.from, activeSandboxStep.to]
    : prevPly
      ? [prevPly.uci.slice(0, 2), prevPly.uci.slice(2, 4)]
      : null;

  const activeMoveBadge = useMemo(() => {
    if (sandboxFen || !prevPly || !game || game.analysis_status !== 'done') return null;
    return classifyPlyRecord(prevPly);
  }, [sandboxFen, prevPly, game]);

  const prevStepAudioRef = useRef<{ gameId: string; plyIdx: number } | null>(null);
  useEffect(() => {
    if (!game || sandboxFen) return;
    const prev = prevStepAudioRef.current;
    prevStepAudioRef.current = { gameId: game.id, plyIdx };
    if (!prev || prev.gameId !== game.id) return;
    if (plyIdx === prev.plyIdx + 1 && prevPly) {
      if (prevPly.san.includes('+') || prevPly.san.includes('#')) {
        soundEngine.playCheck();
      } else if (prevPly.san.includes('x')) {
        soundEngine.playCapture();
      } else {
        soundEngine.playMove();
      }
      if (activeMoveBadge) {
        if (activeMoveBadge.kind === 'brilliant' || activeMoveBadge.kind === 'great') {
          window.setTimeout(() => soundEngine.playBrilliantMove(), 70);
        } else if (activeMoveBadge.kind === 'best' && prevPly.is_focus) {
          window.setTimeout(() => soundEngine.playGoodMove(), 70);
        }
      }
    }
  }, [game?.id, plyIdx, sandboxFen, prevPly, activeMoveBadge]);

  const playerClocks = useMemo(() => {
    if (!game || sandboxFen || game.plies.length === 0) return { white: undefined, black: undefined };
    const findClock = (color: 'white' | 'black'): number | null => {
      for (let i = plyIdx; i < game.plies.length; i++) {
        if (game.plies[i].color === color && game.plies[i].clk_before !== null) {
          return game.plies[i].clk_before;
        }
      }
      for (let i = Math.min(plyIdx - 1, game.plies.length - 1); i >= 0; i--) {
        const p = game.plies[i];
        if (p.color === color && p.clk_before !== null) {
          return Math.max(0, p.clk_before - (p.think_time || 0));
        }
      }
      return null;
    };
    return {
      white: formatClock(findClock('white')),
      black: formatClock(findClock('black')),
    };
  }, [game, plyIdx, sandboxFen]);

  // Live cached Stockfish 19 + Maia-3 eval whenever exploring sandbox variations (reuses client cache, game plies, & backend PV/transposition cache!)
  useEffect(() => {
    if (!sandboxFen) {
      setSandboxEval(null);
      return;
    }
    const fkey = fen4Key(sandboxFen);
    const localHit = evalCacheRef.current.get(fkey);
    if (localHit) {
      setSandboxEval({ fen: sandboxFen, stockfish: localHit.stockfish, maia: localHit.maia });
      return;
    }
    let cancelled = false;
    api
      .evalFen(sandboxFen)
      .then((res) => {
        evalCacheRef.current.set(fkey, { stockfish: res.stockfish, maia: res.maia });
        if (!cancelled) setSandboxEval({ fen: sandboxFen, stockfish: res.stockfish, maia: res.maia });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sandboxFen]);

  const arrows: BoardArrow[] = useMemo(() => {
    if (!showArrows) return [];

    type RoleSpec = { from: string; to: string; color: string; opacity: number; label: string };
    const mergeRoles = (roles: RoleSpec[]): BoardArrow[] => {
      const order: string[] = [];
      const groups = new Map<string, RoleSpec[]>();
      for (const r of roles) {
        if (!r.from || !r.to || r.from === r.to) continue;
        const key = `${r.from}-${r.to}`;
        if (!groups.has(key)) {
          order.push(key);
          groups.set(key, []);
        }
        groups.get(key)!.push(r);
      }
      return order.map((key) => {
        const members = groups.get(key)!;
        const primary = members[0];
        return {
          from: primary.from,
          to: primary.to,
          color: primary.color,
          colors: members.length > 1 ? members.map((m) => m.color) : undefined,
          opacity: members.length > 1 ? 0.92 : primary.opacity,
          label: members.map((m) => m.label).join(' · '),
          legendEntries: members.map((m) => ({ color: m.color, label: m.label, opacity: 0.92 })),
        };
      });
    };

    if (sandboxFen) {
      if (!sandboxEval || sandboxEval.fen !== sandboxFen) return [];
      const roles: RoleSpec[] = [];
      const sfUci = sandboxEval.stockfish?.best_uci;
      const m0 = sandboxEval.maia?.top_moves?.[0];
      const nextVar = sandboxIdx + 1 < sandboxLine.length ? sandboxLine[sandboxIdx + 1] : null;
      if (sfUci && sfUci.length >= 4) {
        roles.push({
          from: sfUci.slice(0, 2),
          to: sfUci.slice(2, 4),
          color: 'emerald',
          opacity: 0.86,
          label: 'SF 19',
        });
      }
      if (m0?.uci && m0.uci.length >= 4) {
        roles.push({
          from: m0.uci.slice(0, 2),
          to: m0.uci.slice(2, 4),
          color: 'violet',
          opacity: 0.82,
          label: m0.san ? `Maia-3 · ${m0.san}` : 'Maia-3',
        });
      }
      if (nextVar?.uci && nextVar.uci.length >= 4) {
        roles.push({
          from: nextVar.from,
          to: nextVar.to,
          color: 'sky',
          opacity: 0.82,
          label: `Line · ${nextVar.san}`,
        });
      }
      return mergeRoles(roles);
    }

    if (!currentPly) return [];
    const roles: RoleSpec[] = [];
    const sfUci = currentPly.sf_best_uci;
    const m0 = currentPly.maia_top?.[0];
    const playedUci = currentPly.uci;
    const playedIsMistake = currentPly.delta_win >= 8.0;

    if (sfUci && sfUci.length >= 4) {
      roles.push({
        from: sfUci.slice(0, 2),
        to: sfUci.slice(2, 4),
        color: 'emerald',
        opacity: 0.88,
        label: currentPly.sf_best_san ? `SF 19 · ${currentPly.sf_best_san}` : 'SF 19',
      });
    }
    if (m0?.uci && m0.uci.length >= 4) {
      roles.push({
        from: m0.uci.slice(0, 2),
        to: m0.uci.slice(2, 4),
        color: 'violet',
        opacity: 0.84,
        label: m0.san ? `Maia-3 · ${m0.san}` : 'Maia-3',
      });
    }
    if (playedUci && playedUci.length >= 4) {
      roles.push({
        from: playedUci.slice(0, 2),
        to: playedUci.slice(2, 4),
        color: playedIsMistake ? 'rose' : 'sky',
        opacity: 0.84,
        label: currentPly.san ? `Played · ${currentPly.san}` : 'Played',
      });
    }

    return mergeRoles(roles);
  }, [showArrows, sandboxFen, sandboxEval, sandboxLine, sandboxIdx, currentPly]);

  const evalWhiteWin = useMemo(() => {
    if (sandboxFen && sandboxEval && sandboxEval.fen === sandboxFen) {
      let isWhiteTurn = true;
      try {
        const c = new Chess(sandboxFen);
        if (c.isCheckmate()) return c.turn() === 'b' ? 100 : 0;
        if (c.isStalemate() || c.isInsufficientMaterial()) return 50;
        isWhiteTurn = c.turn() === 'w';
      } catch {}
      const raw = evalEngine === 'maia' ? sandboxEval.maia.human_win_pct : sandboxEval.stockfish.win_stm;
      return isWhiteTurn ? raw : 100 - raw;
    }
    if (currentPly) {
      const raw = evalEngine === 'maia' ? currentPly.human_win_pct : currentPly.sf_best_win;
      return currentPly.color === 'white' ? raw : 100 - raw;
    }
    // Final board position (plyIdx === game.plies.length): evaluate post-last-move outcome!
    const lastPly = game && game.plies.length > 0 ? game.plies[game.plies.length - 1] : null;
    if (!lastPly) return 50;
    try {
      const c = new Chess(finalFen);
      if (c.isCheckmate()) return c.turn() === 'b' ? 100 : 0;
      if (c.isStalemate() || c.isInsufficientMaterial()) return 50;
    } catch {}
    const raw = evalEngine === 'maia' ? lastPly.human_win_pct : lastPly.played_win;
    return lastPly.color === 'white' ? raw : 100 - raw;
  }, [currentPly, game, finalFen, evalEngine, sandboxFen, sandboxEval]);

  const evalLabel = useMemo(() => {
    if (evalEngine === 'maia') {
      const sidePct = Math.round(evalWhiteWin >= 50 ? evalWhiteWin : 100 - evalWhiteWin);
      return `${sidePct}%`;
    }
    if (sandboxFen && sandboxEval && sandboxEval.fen === sandboxFen) {
      let isWhiteTurn = true;
      try {
        const c = new Chess(sandboxFen);
        if (c.isCheckmate()) return c.turn() === 'b' ? '+M' : '-M';
        if (c.isStalemate() || c.isInsufficientMaterial()) return '0.0';
        isWhiteTurn = c.turn() === 'w';
      } catch {}
      const cpWhite = isWhiteTurn ? sandboxEval.stockfish.cp_stm : -sandboxEval.stockfish.cp_stm;
      if (Math.abs(cpWhite) >= 990) return cpWhite > 0 ? '+M' : '-M';
      return `${cpWhite >= 0 ? '+' : ''}${(cpWhite / 100).toFixed(1)}`;
    }
    if (currentPly) {
      const cpWhite = currentPly.color === 'white' ? currentPly.sf_best_cp : -currentPly.sf_best_cp;
      if (Math.abs(cpWhite) >= 990) return cpWhite > 0 ? '+M' : '-M';
      return `${cpWhite >= 0 ? '+' : ''}${(cpWhite / 100).toFixed(1)}`;
    }
    const lastPly = game && game.plies.length > 0 ? game.plies[game.plies.length - 1] : null;
    if (!lastPly) return '';
    try {
      const c = new Chess(finalFen);
      if (c.isCheckmate()) return c.turn() === 'b' ? '+M' : '-M';
      if (c.isStalemate() || c.isInsufficientMaterial()) return '0.0';
    } catch {}
    const w = Math.max(0.5, Math.min(99.5, evalWhiteWin));
    if (w >= 98.5) return '+M';
    if (w <= 1.5) return '-M';
    const cpWhite = -Math.log((100 - w) / w) / 0.00368208;
    return `${cpWhite >= 0 ? '+' : ''}${(cpWhite / 100).toFixed(1)}`;
  }, [currentPly, game, finalFen, evalWhiteWin, evalEngine, sandboxFen, sandboxEval]);

  const savedImpact = game?.summary?.piece_shap;
  const shapPieces = savedImpact?.fen === activeFen && savedImpact.pieces.length
    ? savedImpact.pieces : shapCacheRef.current.get(activeFen) ?? null;

  useEffect(() => {
    if (!showShap || shapPieces) return;
    let cancelled = false;
    setShapLoading(true);
    api.computePieceShap(activeFen).then(res => {
      shapCacheRef.current.set(activeFen, res.pieces);
    }).catch(() => {
      if (!cancelled) {
        setShowShap(false);
        setActionToast('Piece Impact could not load. Please try again.');
      }
    }).finally(() => { if (!cancelled) setShapLoading(false); });
    return () => { cancelled = true; setShapLoading(false); };
  }, [showShap, activeFen, shapPieces]);

  const handleToggleShap = () => {
    setAgentOverlay(null);
    setShowShap(value => !value);
  };

  const handleFindSimilar = async (mode = similarMode) => {
    setStudioTab('similar');
    setSimilarMode(mode);
    setSimilarLoading(true);
    try {
      const res = await api.findSimilar(activeFen, mode, game?.id || '', 8);
      setSimilarMatches(res.matches);
    } finally {
      setSimilarLoading(false);
    }
  };

  const handleSandboxMove = (from: string, to: string, promotion?: string) => {
    try {
      const c = new Chess(activeFen);
      const turnBefore = c.turn();
      const moveNum = Number(activeFen.split(' ')[5]) || Math.floor(plyIdx / 2) + 1;
      const mv = c.move({ from, to, promotion: promotion || 'q' });
      if (!mv) return false;
      if (mv.captured) soundEngine.playCapture();
      else if (c.inCheck()) soundEngine.playCheck();
      else soundEngine.playMove();
      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      const moveLabel = turnBefore === 'w' ? `${moveNum}.${mv.san}` : `${moveNum}…${mv.san}`;
      const nextStep = { fen: c.fen(), san: mv.san, uci, from: mv.from, to: mv.to, moveLabel };
      setSandboxLine((prev) => {
        const nextIdx = sandboxIdx + 1;
        if (nextIdx >= 0 && nextIdx < prev.length && prev[nextIdx].uci === uci) {
          return prev;
        }
        return [...prev.slice(0, Math.max(0, sandboxIdx + 1)), nextStep];
      });
      setSandboxIdx((i) => i + 1);
      setShowShap(false);
      return true;
    } catch {
      return false;
    }
  };

  const handlePromoteToDrill = async (mode: 'puzzle' | 'bait' = 'puzzle') => {
    if (!game || !currentPly) return;
    try {
      const res = await api.createPuzzleFromGame(game.id, currentPly.ply, mode);
      setActionToast(
        mode === 'bait'
          ? res.created === false
            ? 'Already in Resist the Bait. Your review schedule is unchanged.'
            : `Added move ${currentPly.move_number} to Resist the Bait.`
          : `Added move ${currentPly.move_number} (best ${res.solution_san}) to your Personal Puzzles!`
      );
      setTimeout(() => setActionToast(''), 3500);
    } catch (e: any) {
      setActionToast(e.message || 'Could not add puzzle');
    }
  };

  if (loadError && !game) {
    return (
      <div className="p-6 max-w-lg mx-auto space-y-4">
        <div className="surface-1 rounded-2xl p-6 border border-rose-500/30 space-y-3">
          <div className="text-sm font-semibold text-rose-300">Could not open game</div>
          <div className="text-xs text-slate-400">{loadError}</div>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onBack}
              className="px-3.5 py-2 rounded-lg surface-2 hover:bg-white/10 text-xs font-medium text-slate-200 cursor-pointer"
            >
              ← Back to Games
            </button>
            <button
              type="button"
              onClick={() => loadGame()}
              className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading || !game) {
    return <div className="p-6 text-sm text-slate-400">Loading game studio…</div>;
  }

  if (reviewing && mistakes.length) {
    return <MistakeReview positions={mistakes} theme={boardTheme} mobile={mobile}
      onExit={() => setReviewing(false)} />;
  }

  const reviewButton = game.analysis_status === 'done' && (
    mistakes.length ? (
      <button type="button" onClick={() => setReviewing(true)}
        className="inline-flex items-center justify-center gap-2 bg-emerald-400 text-slate-950 hover:bg-emerald-300 font-semibold rounded-xl px-3.5 py-2.5 text-sm">
        <RotateCw size={15} />Learn from your mistakes
        <span className="rounded-md bg-black/10 px-1.5 text-xs tabular-nums">{mistakes.length}</span>
      </button>
    ) : <span className="text-xs text-slate-400">No mistakes to replay</span>
  );

  const jumpToPosition = (index: number, impact = false) => {
    clearSandbox();
    setAgentOverlay(null);
    setHoverFocus(null);
    setPlyIdx(index);
    setShowShap(impact);
  };
  const resign = game.summary?.resignation_audit;
  const drifts = game.summary?.drift_windows || [];

  const activeTurn: 'white' | 'black' = activeFen.split(' ')[1] === 'b' ? 'black' : 'white';
  const whiteStrip: BoardPlayerStrip = {
    name: game.white,
    rating: game.white_elo || undefined,
    badge: game.focus_color === 'white' ? 'You' : undefined,
    clock: playerClocks.white,
    isTurn: activeTurn === 'white',
    color: 'white',
    isFocus: game.focus_color === 'white',
  };
  const blackStrip: BoardPlayerStrip = {
    name: game.black,
    rating: game.black_elo || undefined,
    badge: game.focus_color === 'black' ? 'You' : undefined,
    clock: playerClocks.black,
    isTurn: activeTurn === 'black',
    color: 'black',
    isFocus: game.focus_color === 'black',
  };
  const topPlayer = orientation === 'white' ? blackStrip : whiteStrip;
  const bottomPlayer = orientation === 'white' ? whiteStrip : blackStrip;

  const renderMovesTable = (maxHeightCls: string) => (
    <div
      ref={movesListRef}
      className={`relative grid grid-cols-2 gap-1 font-mono text-xs tabular-nums ${maxHeightCls} overflow-y-auto`}
    >
      {game.plies.map((p) => {
        const active = p.ply === plyIdx - 1 && !sandboxFen;
        const badge = game.analysis_status === 'done' ? classifyPlyRecord(p) : null;
        const showChip =
          badge &&
          (badge.kind === 'brilliant' ||
            badge.kind === 'great' ||
            badge.kind === 'blunder' ||
            badge.kind === 'mistake' ||
            badge.kind === 'miss' ||
            badge.kind === 'inaccuracy' ||
            badge.kind === 'book' ||
            (badge.kind === 'best' && Boolean(p.is_focus)));
        const badgeCol =
          badge?.kind === 'blunder' || badge?.kind === 'miss'
            ? 'text-rose-400 font-semibold'
            : badge?.kind === 'mistake'
              ? 'text-orange-300'
              : badge?.kind === 'inaccuracy'
                ? 'text-amber-300'
                  : badge?.kind === 'brilliant'
                    ? 'text-cyan-300 font-semibold'
                    : badge?.kind === 'great'
                      ? 'text-sky-300 font-semibold'
                      : badge?.kind === 'best' && p.is_focus
                        ? 'text-emerald-300'
                        : 'text-slate-200';
        return (
          <button
            key={p.ply}
            type="button"
            data-active-move={active ? 'true' : undefined}
            title={badge?.detail}
            onClick={() => {
              clearSandbox();
              setAgentOverlay(null);
              setPlyIdx(Math.min(game.plies.length, p.ply + 1));
              setShowShap(false);
            }}
            className={`px-2 py-1.5 rounded-md flex items-center justify-between gap-1 text-left transition cursor-pointer ${
              active ? 'bg-emerald-500/20 ring-1 ring-emerald-500/50' : 'hover:bg-white/[0.05]'
            }`}
          >
            <span className={`inline-flex items-center gap-1.5 min-w-0 ${badgeCol}`}>
              <span className="text-slate-500 shrink-0">
                {p.color === 'white' ? `${p.move_number}.` : `${p.move_number}…`}
              </span>
              <span className="truncate">{p.san}</span>
              {showChip && badge && <MoveBadgeCircle kind={badge.kind} size="xs" />}
            </span>
            <span className="text-[10px] text-slate-500 shrink-0">
              {p.think_time !== null ? `${p.think_time.toFixed(0)}s` : ''}
            </span>
          </button>
        );
      })}
    </div>
  );


  const board = (
    <ChessBoard
      fen={activeFen}
      orientation={orientation}
      theme={boardTheme}
      onMove={handleSandboxMove}
      lastMove={lastMove}
      arrows={showShap ? [] : arrows}
      agentOverlay={agentOverlay}
      onClearAgentOverlay={() => setAgentOverlay(null)}
      hoverFocus={hoverFocus}
      shapPieces={shapPieces}
      showShap={showShap}
      evalWinPctWhite={evalWhiteWin}
      evalLabel={evalLabel}
      evalEngine={evalEngine}
      onToggleEvalEngine={toggleEvalEngine}
      showEvalBar={true}
      moveBadge={activeMoveBadge}
      topPlayer={topPlayer}
      bottomPlayer={bottomPlayer}
    />
  );
  const header = (
    <>
      {/* Compact Header */}
      <div className="px-3 sm:px-0 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center shrink-0"
            aria-label="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate">
              {game.white} ({game.white_elo}) vs {game.black} ({game.black_elo})
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {game.opening_name} · {game.result} · {game.time_control}
              {game.summary?.mean_acc ? ` · ${game.summary.mean_acc}% acc` : ''}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {!mobile && reviewButton}
          {game.analysis_status !== 'done' && (
            <button
              type="button"
              disabled={analyzingPoll}
              onClick={async () => {
                try {
                  await api.queueAnalyze(game.id);
                  setAnalyzingPoll(true);
                  setActionToast('Queued for deep Stockfish 19 + Maia-3 analysis (~7s)…');
                } catch (err: any) {
                  setActionToast(err?.message || 'Could not queue analysis.');
                }
              }}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60"
            >
              <Cpu className="w-3.5 h-3.5" /> {analyzingPoll ? 'Analyzing…' : 'Analyze'}
            </button>
          )}
          {game.url && (
            <a
              href={`${game.url}#${plyIdx + 1}`}
              target="_blank"
              rel="noreferrer"
              className="w-9 h-9 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center text-slate-300"
              title="Open on Lichess / Chess.com"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
        </div>
      </div>

      {actionToast && (
        <div className="mx-3 sm:mx-0 surface-2 border-emerald-500/30 rounded-lg px-3 py-2 text-xs text-emerald-300">
          {actionToast}
        </div>
      )}
    </>
  );
  const tools = (
    <>
      <div className="px-2 sm:px-0 flex flex-wrap lg:flex-nowrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap lg:flex-nowrap items-center gap-1">
          <button
            type="button"
            onClick={() => { clearSandbox(); setAgentOverlay(null); setPlyIdx(0); setShowShap(false); }}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center"
            aria-label="Start"
          >
            <ChevronFirst className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={stepBack}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center"
            aria-label="Previous move"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={stepForward}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center"
            aria-label="Next move"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => { clearSandbox(); setAgentOverlay(null); setPlyIdx(game.plies.length); setShowShap(false); }}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center"
            aria-label="End"
          >
            <ChevronLast className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-1">
          <InfoTooltip
            hoverOnly
            title="Piece Impact Overlay"
            body="Measures how much each piece helps or hurts your position by testing what happens if it were removed, highlighting your strongest and weakest pieces."
          >
            <button
              type="button"
              onClick={handleToggleShap}
              className={`h-11 px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
                showShap
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'surface-1 text-slate-300 hover:bg-white/10'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span className="hidden xs:inline max-lg:inline">{shapLoading ? 'Impact…' : 'Piece Impact'}</span>
            </button>
          </InfoTooltip>
          {!mobile && (
            <InfoTooltip
              hoverOnly
              title="Find Similar Positions"
              body="Searches your games and master games to find matching pawn structures, piece setups, and tactical themes."
            >
              <button
                type="button"
                onClick={() => handleFindSimilar(similarMode)}
                className="h-11 px-2.5 rounded-lg surface-1 hover:bg-white/10 text-xs font-medium text-slate-300 flex items-center gap-1.5 cursor-pointer"
              >
                <Compass className="w-4 h-4 text-violet-400" />
                <span className="hidden sm:inline">Similar</span>
              </button>
            </InfoTooltip>
          )}
          <button
            type="button"
            onClick={() => handlePromoteToDrill('puzzle')}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center text-amber-300 cursor-pointer"
            title="Save position to Personal Puzzles"
            aria-label="Save position to Personal Puzzles"
          >
            <BookmarkPlus className="w-4 h-4" />
          </button>
          {onSparPosition && (
            <button
              type="button"
              onClick={() => {
                const oppElo = game.focus_color === 'white' ? game.black_elo : game.white_elo;
                onSparPosition({
                  fen: activeFen,
                  orientation: game.focus_color === 'black' ? 'black' : 'white',
                  botElo: Math.max(800, Math.min(2500, oppElo || 1500)),
                  label: `Retry vs. Maia (${game.opening_family || 'Game'})`,
                  mistakeSan: currentPly?.san,
                  bestSan: currentPly?.sf_best_san,
                });
              }}
              className="h-11 px-2.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/35 text-xs font-medium text-indigo-200 flex items-center gap-1.5"
              title="Play out this position against Maia-3"
            >
              <Swords className="w-4 h-4" />
              <span className="hidden sm:inline max-lg:inline">Spar</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
            className="w-11 h-11 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center text-slate-300"
            aria-label="Flip board"
            title="Flip board (F)"
          >
            <RotateCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {sandboxLine.length > 0 && (
        <div className="mx-2 sm:mx-0 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-violet-500/12 border border-violet-500/25 text-xs text-violet-200">
          <div className="flex items-center gap-1 overflow-x-auto min-w-0">
            <span className="text-[11px] text-violet-300/80 shrink-0 mr-1">Variation:</span>
            {sandboxLine.map((st, idx) => (
              <button
                key={`${st.uci}-${idx}`}
                type="button"
                onClick={() => setSandboxIdx(idx)}
                className={`px-1.5 py-0.5 rounded font-mono text-[11px] transition shrink-0 cursor-pointer ${
                  idx === sandboxIdx
                    ? 'bg-violet-500/35 text-white font-semibold'
                    : 'text-violet-200/80 hover:bg-violet-500/20'
                }`}
              >
                {st.moveLabel}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={clearSandbox}
            className="underline font-semibold shrink-0 text-[11px] hover:text-white cursor-pointer"
          >
            Return to move {Math.floor(plyIdx / 2) + 1}
          </button>
        </div>
      )}

      {/* Multi-layer Timeline Chart */}
      {game.plies.length > 0 && (
        <div className="px-2 sm:px-0">
          <EvalCharts
            plies={game.plies}
            activePly={plyIdx}
            onSelectPly={(p) => { clearSandbox(); setAgentOverlay(null); setPlyIdx(p); setShowShap(false); }}
            focusColor={game.focus_color}
          />
        </div>
      )}
    </>
  );
  const studio = (
    <div className="flex-1 min-w-0 px-3 sm:px-0 lg:pl-1.5 flex flex-col gap-3 lg:h-[calc(100dvh-5.5rem)] lg:overflow-y-auto">
      {mobile && reviewButton}
      {/* Chess.com-Style Landed Move Review Banner */}
      {activeMoveBadge && (() => {
        const vis = MOVE_BADGE_VISUALS[activeMoveBadge.kind];
        return (
          <div
            className="surface-1 rounded-xl px-3.5 py-2.5 flex items-center gap-2.5 transition-colors"
            style={{
              borderLeft: `3.5px solid ${vis.bg}`,
              backgroundColor: vis.isReward ? `${vis.bg}14` : undefined,
            }}
          >
            <MoveBadgeCircle kind={activeMoveBadge.kind} size="sm" />
            <div className="min-w-0 flex-1 leading-snug">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-bold" style={{ color: vis.bg === '#f0c15c' ? '#fbbf24' : vis.bg }}>
                  {vis.title}
                </span>
                <span className="text-xs text-slate-200 truncate">
                  {activeMoveBadge.detail}
                </span>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Active Ply Beyond-Stockfish Micro-HUD */}
      {currentPly && (
        <div className="surface-1 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              {activeMoveBadge && (
                <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                  Next
                </span>
              )}
              <span
                onMouseEnter={() => {
                  if (!sandboxFen && currentPly.uci && currentPly.uci.length >= 4) {
                    const from = currentPly.uci.slice(0, 2);
                    const to = currentPly.uci.slice(2, 4);
                    setHoverFocus({ squares: [from, to], arrow: { from, to } });
                  }
                }}
                onMouseLeave={() => setHoverFocus(null)}
                className="font-mono text-sm font-bold text-white tabular-nums cursor-pointer hover:text-sky-200 transition-colors"
              >
                {currentPly.move_number}.{currentPly.color === 'black' ? '..' : ''} {currentPly.san}
              </span>
              {currentPly.sf_best_san && currentPly.sf_best_san !== currentPly.san && (
                <span
                  onMouseEnter={() => {
                    if (!sandboxFen && currentPly.sf_best_uci && currentPly.sf_best_uci.length >= 4) {
                      const from = currentPly.sf_best_uci.slice(0, 2);
                      const to = currentPly.sf_best_uci.slice(2, 4);
                      setHoverFocus({ squares: [from, to], arrow: { from, to } });
                    }
                  }}
                  onMouseLeave={() => setHoverFocus(null)}
                  className="text-xs font-mono text-emerald-300 cursor-pointer hover:text-sky-200 transition-colors"
                >
                  best {currentPly.sf_best_san}
                </span>
              )}
              {currentPly.mistake_type === 'personal_blindspot' && (
                <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10.5px] font-semibold">
                  Personal Blindspot
                </span>
              )}
              {currentPly.mistake_type === 'shared_human_trap' && (
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10.5px] font-semibold">
                  Shared Human Trap
                </span>
              )}
              {currentPly.motifs.includes('beginner_magnet') && (
                <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-200 text-[10.5px] font-semibold">
                  Beginner Magnet
                </span>
              )}
              {currentPly.motifs.includes('impulsive_high_voc') && (
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10.5px] font-semibold">
                  Impulsive VOC
                </span>
              )}
              {(
                [
                  ['peer_outperformer', 'Peer Outperformer', 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'],
                  ['deep_think_payoff', 'Deep-Think Payoff', 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'],
                  ['clutch_only_move', 'Clutch Only-Move', 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'],
                  ['master_instinct', 'Master Instinct', 'bg-violet-500/20 text-violet-200 border border-violet-500/35'],
                  ['pressure_setter', 'Pressure Setter', 'bg-amber-500/20 text-amber-200 border border-amber-500/35'],
                  ['quiet_gem', 'Quiet Gem', 'bg-sky-500/20 text-sky-200 border border-sky-500/35'],
                  ['fortress_defense', 'Nerves of Steel', 'bg-teal-500/20 text-teal-200 border border-teal-500/35'],
                ] as const
              )
                .filter(([k]) => currentPly.motifs.includes(k))
                .slice(0, 2)
                .map(([k, lbl, cls]) => (
                  <InfoTooltip
                    key={k}
                    title={MOTIF_EXPLANATIONS[k]?.title || lbl}
                    body={MOTIF_EXPLANATIONS[k]?.body || 'Strong move detected across Beyond-Stockfish metrics.'}
                  >
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-semibold ${cls}`}>
                      <Star className="w-3 h-3" /> {lbl}
                    </span>
                  </InfoTooltip>
                ))}
            </div>
            <div className="flex items-center gap-2.5">
              <div
                className="inline-flex items-center rounded-lg p-0.5 surface-2 border border-white/[0.08] text-[10.5px] font-mono"
                title="Switch board evaluation bar & primary move arrow engine"
              >
                <button
                  type="button"
                  onClick={() => {
                    setEvalEngine('sf');
                    try {
                      localStorage.setItem('pavlov_eval_engine', 'sf');
                    } catch {}
                  }}
                  className={`px-2 py-0.5 rounded-md font-semibold transition cursor-pointer ${
                    evalEngine === 'sf' ? 'bg-emerald-500/20 text-emerald-300' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  SF 19
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEvalEngine('maia');
                    try {
                      localStorage.setItem('pavlov_eval_engine', 'maia');
                    } catch {}
                  }}
                  className={`px-2 py-0.5 rounded-md font-semibold transition cursor-pointer ${
                    evalEngine === 'maia' ? 'bg-violet-500/25 text-violet-200' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Maia-3
                </button>
              </div>
              <label className="text-[11px] text-slate-400 flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showArrows}
                  onChange={(e) => setShowArrows(e.target.checked)}
                  className="accent-emerald-500"
                />
                Arrows
              </label>
            </div>
          </div>

          {/* 5 Crisp Tabular Signals */}
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 text-center">
            <div className="surface-2 rounded-lg p-2">
              <div className="text-[10px] text-slate-400 inline-flex items-center justify-center gap-0.5">
                Peer Miss
                <InfoTooltip
                  title="Miss vs. Players at Your Rating"
                  body="How much more win-chance your move lost compared to a typical player at your rating. Values above +5.5% flag a personal blindspot worth drilling."
                  iconClassName="w-3 h-3"
                />
              </div>
              <div className={`text-sm font-mono font-bold tabular-nums ${currentPly.residual_err >= 5.5 ? 'text-rose-400' : 'text-slate-100'}`}>
                {currentPly.residual_err > 0 ? '+' : ''}{currentPly.residual_err.toFixed(1)}%
              </div>
            </div>
            <div className="surface-2 rounded-lg p-2">
              <div className="text-[10px] text-slate-400 inline-flex items-center justify-center gap-0.5">
                Think Value
                <InfoTooltip
                  title="Value of Thinking Here"
                  body="How much win-rate you gain by pausing to calculate instead of playing your first instinct. Values ≥8% mark critical moments worth extra clock time."
                  iconClassName="w-3 h-3"
                />
              </div>
              <div className={`text-sm font-mono font-bold tabular-nums ${currentPly.voc >= 8 ? 'text-amber-300' : 'text-slate-100'}`}>
                {currentPly.voc.toFixed(1)}%
              </div>
            </div>
            <div className="surface-2 rounded-lg p-2">
              <div className="text-[10px] text-slate-400 inline-flex items-center justify-center gap-0.5">
                Sharp / Tens.
                <InfoTooltip
                  title="Position Sharpness & Piece Tension"
                  body="Sharpness measures how easily one slip can collapse the position; Tension counts active piece attacks and mutual captures on the board."
                  iconClassName="w-3 h-3"
                />
              </div>
              <div className={`text-sm font-mono font-bold tabular-nums text-slate-100`}>
                {currentPly.fragility.toFixed(2)} / {currentPly.tension.toFixed(0)}
              </div>
            </div>
            <div className="surface-2 rounded-lg p-2">
              <div className="text-[10px] text-slate-400 inline-flex items-center justify-center gap-0.5">
                Human Gap
                <InfoTooltip
                  title="Human vs. Engine Gap"
                  body="Difference between practical human win chances (Maia) and objective engine eval (Stockfish). Large gaps mark tricky positions that look 'equal' to engines."
                  iconClassName="w-3 h-3"
                />
              </div>
              <div className={`text-sm font-mono font-bold tabular-nums ${Math.abs(currentPly.human_engine_skew) >= 12 ? 'text-violet-300' : 'text-slate-100'}`}>
                {currentPly.human_engine_skew > 0 ? '+' : ''}{currentPly.human_engine_skew.toFixed(0)}%
              </div>
            </div>
            <div className="surface-2 rounded-lg p-2">
              <div className="text-[10px] text-slate-400">Think Time</div>
              <div className="text-sm font-mono font-bold tabular-nums text-slate-100">
                {currentPly.think_time !== null ? `${currentPly.think_time.toFixed(1)}s` : '—'}
              </div>
            </div>
          </div>

          {/* Engine vs Human Crossroads Callout (SF != Maia by >= 8 percentage points) */}
          {!sandboxFen &&
            currentPly.sf_best_uci &&
            currentPly.maia_top?.[0]?.uci &&
            currentPly.maia_top[0].uci !== currentPly.sf_best_uci &&
            (currentPly.voc || 0) >= 8 && (() => {
              const m0 = currentPly.maia_top[0];
              const lurePct = Math.round((m0.prob || 0) * 100);
              const vocRounded = Math.round(currentPly.voc || 0);
              const overrode = currentPly.uci === currentPly.sf_best_uci;
              return (
                <div className="rounded-lg px-3 py-2 bg-amber-500/10 border border-amber-400/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rotate-45 shrink-0 ${overrode ? 'bg-cyan-400' : 'bg-amber-400'}`} />
                    <span className="text-amber-100 leading-snug">
                      <strong className="text-amber-300">Crossroads:</strong>{' '}
                      Maia predicts ({lurePct}%){' '}
                      <span className="font-mono font-bold text-violet-200">{m0.san}</span>{' '}
                      (−{vocRounded} pp vs{' '}
                      <span className="font-mono font-bold text-emerald-300">{currentPly.sf_best_san}</span>)
                      {overrode && (
                        <span className="ml-1.5 text-cyan-300 font-semibold">· Overrode!</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setStudioTab('coach');
                        setCoachAutoPrompt({
                          id: Date.now(),
                          text: `Maia favors ${m0.san} (${lurePct}% probability), which loses ~${vocRounded} percentage points of estimated win probability compared to Stockfish's ${currentPly.sf_best_san}. Explain concisely why ${m0.san} fails (show the concrete refutation on the board) and what makes ${currentPly.sf_best_san} work.`,
                        });
                      }}
                      className="px-2 py-1 rounded-md bg-violet-500/25 hover:bg-violet-500/35 border border-violet-400/40 text-violet-100 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Bot className="w-3 h-3" /> Why does {m0.san} fail?
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePromoteToDrill('bait')}
                      className="px-2 py-1 rounded-md bg-amber-500/18 hover:bg-amber-500/28 border border-amber-400/35 text-amber-200 text-[11px] font-semibold cursor-pointer"
                      title="Add to Resist-the-Bait inhibitory-control drills"
                    >
                      + Bait Drill
                    </button>
                  </div>
                </div>
              );
            })()}

          {/* Maia-3 Elo-Peer Move Distribution Bar */}
          {currentPly.maia_top && currentPly.maia_top.length > 0 && (
            <div className="pt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-400 mr-1">Likely peer moves:</span>
              {currentPly.maia_top.slice(0, 4).map((m) => (
                <span
                  key={m.uci}
                  onMouseEnter={() => {
                    if (!sandboxFen && m.uci && m.uci.length >= 4) {
                      const from = m.uci.slice(0, 2);
                      const to = m.uci.slice(2, 4);
                      setHoverFocus({ squares: [from, to], arrow: { from, to } });
                    }
                  }}
                  onMouseLeave={() => setHoverFocus(null)}
                  className={`px-2 py-0.5 rounded font-mono tabular-nums cursor-pointer transition hover:ring-1 hover:ring-sky-400/60 ${
                    m.uci === currentPly.sf_best_uci
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : m.uci === currentPly.uci
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'bg-white/[0.05] text-slate-300'
                  }`}
                >
                  {m.san} {Math.round(m.prob * 100)}%
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tier 2 Tabs: Coach Brief & Moves / AI Coach / Similar Positions */}
      <div className="flex flex-wrap gap-1.5 max-lg:order-first">
        {([
          ['brief', mobile ? 'Overview' : 'Coach Brief & Moves'],
          ['coach', 'AI Coach'],
          ['similar', mobile ? 'Similar' : 'Similar Positions'],
        ] as const).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setCoachAutoPrompt(null);
              setStudioTab(id);
              if (id === 'similar' && similarMatches.length === 0) handleFindSimilar(similarMode);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition inline-flex items-center gap-1.5 cursor-pointer ${
              studioTab === id
                ? id === 'coach'
                  ? 'bg-violet-500/25 text-violet-100 border border-violet-400/40'
                  : 'bg-white/12 text-white'
                : 'surface-1 text-slate-400 hover:text-slate-200'
            }`}
          >
            {id === 'coach' && <Bot className="w-3.5 h-3.5 text-violet-300" />}
            {lbl}
          </button>
        ))}
      </div>

      {studioTab === 'coach' && (
        <div className="flex-1 min-h-0 flex flex-col max-lg:order-first">
          <PositionAgentPanel
            fen={activeFen}
            activeOverlay={agentOverlay}
            onOverlayChange={setAgentOverlay}
            onHoverFocus={setHoverFocus}
            autoPrompt={coachAutoPrompt}
            fillHeight
            context={{
              orientation,
              last_move: lastMove ? `${lastMove[0]}${lastMove[1]}` : null,
              game_title: `${game.white} (${game.white_elo}) vs ${game.black} (${game.black_elo})`,
              opening: game.opening_name,
              result: game.result,
              played_san: !sandboxFen ? currentPly?.san : undefined,
              sf_best_uci: !sandboxFen ? currentPly?.sf_best_uci : undefined,
              sf_best_san: !sandboxFen ? currentPly?.sf_best_san : undefined,
              sf_best_cp: !sandboxFen ? currentPly?.sf_best_cp : undefined,
              delta_win: !sandboxFen ? currentPly?.delta_win : undefined,
              residual_err: !sandboxFen ? currentPly?.residual_err : undefined,
              voc: !sandboxFen ? currentPly?.voc : undefined,
              fragility: !sandboxFen ? currentPly?.fragility : undefined,
              tension: !sandboxFen ? currentPly?.tension : undefined,
              mistake_type: !sandboxFen ? currentPly?.mistake_type : undefined,
              motifs: !sandboxFen ? currentPly?.motifs : undefined,
              maia_top: !sandboxFen ? currentPly?.maia_top : undefined,
            }}
          />
        </div>
      )}

      {studioTab === 'brief' && (
        <div className="space-y-3">
          {/* Game-Level Praises & Achievements Strip */}
          {(game.summary?.game_praises || []).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {game.summary.game_praises!.map((pr, idx) => (
                <InfoTooltip key={idx} title={pr.badge} body={pr.text}>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/12 border border-emerald-500/30 text-emerald-200 text-xs font-semibold">
                    <Award className="w-3.5 h-3.5 text-amber-300" />
                    {pr.badge}
                  </span>
                </InfoTooltip>
              ))}
            </div>
          )}

          <CoachBrief game={game} mobile={mobile} active={sandboxFen ? -1 : plyIdx} impact={showShap}
            jump={(index, impact) => {
              jumpToPosition(index, impact);
              if (mobile) setRevealBoardTick(tick => tick + 1);
            }} />

          {/* Personal Blindspots — high-priority jump list right below Coach Brief */}
          {(game.summary?.personal_blindspots || []).length > 0 && (
            <div className="surface-1 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-rose-400">
                  Personal Blindspots
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {game.summary.personal_blindspots!.length}
                </span>
              </div>
              <div className="divide-y divide-white/[0.05]">
                {game.summary.personal_blindspots!.map((bs: any, i: number) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => { clearSandbox(); setAgentOverlay(null); setPlyIdx(bs.ply); setShowShap(false); }}
                    className="w-full hover:bg-white/[0.04] px-4 py-2.5 flex items-center justify-between gap-3 text-[13.5px] transition cursor-pointer"
                  >
                    <span className="font-mono">
                      <span className="font-bold text-rose-300">{bs.move}</span>
                      <span className="text-slate-500 mx-1.5">→</span>
                      <span className="font-bold text-emerald-400">{bs.best}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px]">
                      <span className="font-semibold text-rose-300">+{bs.residual}%</span>
                      <span className="text-slate-500 ml-2">{Math.round((bs.best_p || 0) * 100)}% peers</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Moves Table — immediately visible right under Personal Blindspots */}
          {game.plies.length > 0 && (() => {
            const mc = {
              brilliant: 0,
              great: 0,
              best: 0,
              goodTotal: 0,
              book: 0,
              inaccuracy: 0,
              mistake: 0,
              miss: 0,
              blunder: 0,
            };
            if (game.analysis_status === 'done') {
              for (const p of game.plies) {
                if (!p.is_focus) continue;
                const b = classifyPlyRecord(p);
                if (!b) continue;
                if (b.kind === 'excellent' || b.kind === 'good') mc.goodTotal += 1;
                else mc[b.kind] += 1;
              }
            }
            const tallyItems = ([
              ['brilliant', mc.brilliant, 'Brilliant'],
              ['great', mc.great, 'Great'],
              ['best', mc.best, 'Best'],
              ['excellent', mc.goodTotal, 'Good / Excellent'],
              ['book', mc.book, 'Book'],
              ['inaccuracy', mc.inaccuracy, 'Inaccuracies'],
              ['mistake', mc.mistake, 'Mistakes'],
              ['miss', mc.miss, 'Missed Wins'],
              ['blunder', mc.blunder, 'Blunders'],
            ] as const).filter(([, cnt]) => cnt > 0);
            return (
              <div className="surface-1 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    Moves
                  </span>
                  {tallyItems.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {tallyItems.map(([kind, cnt, title]) => (
                        <span
                          key={kind}
                          title={`${cnt} ${title} (your moves)`}
                          className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-slate-300"
                        >
                          <MoveBadgeCircle kind={kind} size="xs" />
                          <span>{cnt}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {game.plies.length} plies
                    </span>
                  )}
                </div>
                <div className="p-2.5">
                  {renderMovesTable('max-h-[340px]')}
                </div>
              </div>
            );
          })()}

          {/* Premature Resignation Alert */}
          {resign?.is_premature && (
            <div className="surface-1 rounded-xl px-3.5 py-2.5 border border-rose-500/30 flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <span className="font-semibold text-rose-300">Premature resignation</span>
                <span className="text-slate-400"> · Move {resign.move_number} at </span>
                <span className="font-mono font-semibold text-white">{(resign.sf_cp / 100).toFixed(2)}</span>
                <span className="text-slate-400"> ({resign.human_win}% human)</span>
                {resign.best_san && (
                  <span className="text-emerald-300 font-mono font-semibold"> · {resign.best_san}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => jumpToPosition(game.plies.length)}
                className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs font-semibold shrink-0 cursor-pointer"
              >
                Jump
              </button>
            </div>
          )}

          {/* Standout Moves — compact color-coded jump list */}
          {(game.summary?.standout_moves || []).length > 0 && (
            <div className="surface-1 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 border-b border-white/[0.06] flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                  <Star className="w-3.5 h-3.5" /> Standout Moves
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {game.summary.standout_count ?? game.summary.standout_moves!.length}
                </span>
              </div>
              <div className="divide-y divide-white/[0.05]">
                {game.summary.standout_moves!.map((st, i) => {
                  const toneText =
                    st.tone === 'cyan'
                      ? 'text-cyan-300'
                      : st.tone === 'violet'
                        ? 'text-violet-300'
                        : st.tone === 'amber'
                          ? 'text-amber-300'
                          : st.tone === 'sky'
                            ? 'text-sky-300'
                            : st.tone === 'teal'
                              ? 'text-teal-300'
                              : 'text-emerald-300';
                  return (
                    <button
                      key={i}
                      type="button"
                      title={st.reason}
                      onClick={() => { clearSandbox(); setAgentOverlay(null); setPlyIdx(Math.min(game.plies.length, st.ply + 1)); setShowShap(false); }}
                      className="w-full hover:bg-white/[0.04] px-4 py-2.5 flex items-center justify-between gap-3 text-left text-[13.5px] transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className={`font-mono font-bold tabular-nums shrink-0 ${toneText}`}>
                          {st.move}{st.symbol}
                        </span>
                        <span className="font-medium text-slate-200 truncate">{st.label}</span>
                        {(st.extra_labels || []).slice(0, 1).map((ex) => (
                          <span key={ex} className="text-[11px] text-slate-500 truncate hidden sm:inline">
                            +{ex}
                          </span>
                        ))}
                      </div>
                      <span className="font-mono text-[11px] font-medium text-slate-300 tabular-nums shrink-0">
                        {st.metric}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Strategic Drift Windows */}
          {drifts.length > 0 && (
            <div className="surface-1 rounded-xl overflow-hidden">
              <div className="px-3.5 py-2 border-b border-white/[0.06] text-[11px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5" /> Strategic Drift
              </div>
              <div className="divide-y divide-white/[0.05]">
                {drifts.map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => jumpToPosition(d.start_ply)}
                    className="w-full text-left hover:bg-white/[0.04] px-3.5 py-2 flex items-center justify-between gap-3 text-xs transition cursor-pointer"
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-semibold text-slate-200">
                        Moves {d.start_move}–{d.end_move}
                      </span>
                      <span className="text-slate-400 ml-2">
                        {d.top_concept_decays.map((c) => c.concept).join(', ') || 'initiative decay'}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-amber-300 tabular-nums shrink-0">
                      {d.start_win}% → {d.end_win}%
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

        </div>
      )}

      {studioTab === 'similar' && (
        <div className="surface-1 rounded-xl p-3.5 space-y-3 max-lg:order-first">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-violet-300">
              Similar Positions
            </span>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: 'hybrid', label: 'Balanced' },
                  { id: 'neural', label: 'Pattern' },
                  { id: 'structural', label: 'Structure' },
                  { id: 'bm25', label: 'Keyword' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleFindSimilar(m.id)}
                  className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer ${
                    similarMode === m.id ? 'bg-violet-500/25 text-violet-200 border border-violet-500/40' : 'surface-2 text-slate-400'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {similarLoading ? (
            <div className="text-xs text-slate-400 py-4 text-center">Searching similar games…</div>
          ) : similarMatches.length === 0 ? (
            <div className="text-xs text-slate-400 py-4 text-center">
              No matching positions found yet. Analyze a few more games to expand search coverage.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.05] rounded-lg overflow-hidden border border-white/[0.06]">
              {similarMatches.map((m, i) => {
                const isResearch = m.source === 'research';
                const targetUrl = isResearch && m.url ? `${m.url}#${(m.ply || 0) + 1}` : null;
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (targetUrl) {
                        window.open(targetUrl, '_blank', 'noopener,noreferrer');
                      } else {
                        onOpenGame(m.game_id);
                      }
                    }}
                    className="w-full hover:bg-white/[0.04] px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-white truncate flex items-center gap-1.5">
                        <span className="truncate">{m.white} vs {m.black}</span>
                        <span className="font-mono text-slate-300 shrink-0">
                          {m.move_number}.{m.san}
                        </span>
                        {isResearch && <ExternalLink className="w-3 h-3 text-slate-500 shrink-0" />}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {m.opening}
                        {m.sf_best_san ? (
                          <>
                            {' · '}
                            <span className="font-mono text-emerald-300">{m.sf_best_san}</span>
                          </>
                        ) : null}
                        {' · '}
                        <span className={isResearch ? 'text-cyan-300 font-medium' : 'text-slate-500'}>
                          {isResearch ? '2000+ Research' : m.source}
                        </span>
                      </div>
                    </div>
                    <span className="font-mono font-semibold tabular-nums text-violet-300 shrink-0">
                      {(m.similarity * 100).toFixed(0)}%
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (mobile) {
    const jump = (index: number) => jumpToPosition(index);
    const nextKey = game.analysis_status === 'done' ? game.plies.findIndex((ply, index) => {
      if (index < plyIdx) return false;
      const badge = classifyPlyRecord(ply);
      return badge && ['blunder', 'miss', 'mistake', 'inaccuracy', 'great', 'brilliant'].includes(badge.kind);
    }) : -1;
    const atEnd = plyIdx === game.plies.length;
    const offerReview = atEnd && mistakes.length > 0 && !showShap && !sandboxFen;
    const visual = activeMoveBadge && MOVE_BADGE_VISUALS[activeMoveBadge.kind];
    return (
      <MobileSession
        title="Game review" evaluation revealBoardTick={revealBoardTick}
        progress={plyIdx} total={game.plies.length}
        onExit={onBack} board={board}
        strip={sandboxFen ? (
          <MoveStrip numbered={false} moves={['Return', ...sandboxLine.map(step => step.moveLabel)]}
            active={sandboxIdx + 1} select={i => i ? setSandboxIdx(i - 1) : clearSandbox()} />
        ) : (
          <MoveStrip moves={['Start', ...game.plies.map(p => p.san)]} active={plyIdx} select={jump} />
        )}
        headline={showShap ? 'Piece Impact' : activeSandboxStep ? 'Variation · ' + activeSandboxStep.moveLabel :
          visual && activeMoveBadge ? (
            <span className="flex items-center gap-2">
              <MoveBadgeCircle kind={activeMoveBadge.kind} size="sm" />
              {activeMoveBadge.san} · {visual.title}
            </span>
          ) : prevPly?.san || game.white + ' vs ' + game.black}
        message={showShap ? 'Green shows extra strength. Red shows less influence than usual.' : (game.analysis_status !== 'done' && actionToast) || (sandboxFen ? 'Explore the line or return to the game.' :
          activeMoveBadge?.detail || game.opening_name || (activeTurn === 'white' ? 'White to move' : 'Black to move'))}
        detailsLabel="Analysis & coach"
        details={studio} tools={<>{header}{tools}</>}
        actions={
          <div className="grid grid-cols-[1fr_1fr_2fr] gap-2">
            <button className="surface-2 grid place-items-center" aria-label="Previous move"
              disabled={!sandboxFen && plyIdx === 0} onClick={stepBack}><ChevronLeft /></button>
            {offerReview ? <>
              <button className="surface-2 grid place-items-center" aria-label="Restart game review"
                onClick={() => jump(0)}><ChevronFirst /></button>
              <button className="bg-emerald-400 text-slate-950 font-semibold leading-tight px-1"
                onClick={() => setReviewing(true)}>Learn from your mistakes</button>
            </> : <>
              <button className="surface-2 grid place-items-center" aria-label="Next move"
                disabled={sandboxFen ? sandboxIdx === sandboxLine.length - 1 : atEnd}
                onClick={stepForward}><ChevronRight /></button>
              <button className="bg-emerald-400 text-slate-950 font-semibold"
                onClick={() => showShap ? setShowShap(false) : sandboxFen ? clearSandbox() : jump(nextKey >= 0 ? nextKey + 1 : atEnd ? 0 : game.plies.length)}>
                {showShap ? 'Hide impact' : sandboxFen ? 'Return to game' : nextKey >= 0 ? 'Next key move' : atEnd ? 'Restart' : 'Go to end'}
              </button>
            </>}
          </div>
        }
      />
    );
  }

  return (
    <div className="sm:px-5 pt-2 sm:pt-3 space-y-3">
      {header}
      {/* Main Studio Split: Resizable Board Left, Full-Height Studio Panel Right */}
      <div
        ref={studioContainerRef}
        className={`flex flex-col lg:flex-row items-stretch gap-3 lg:gap-0 ${draggingSplit ? 'select-none cursor-col-resize' : ''}`}
      >
        {/* Board Column (Full-bleed on narrow mobile; resizable width on desktop) */}
        <div
          className="w-full lg:w-[var(--split-pct)] lg:shrink-0 space-y-2.5 lg:pr-1.5"
          style={{ '--split-pct': `${splitPct}%` } as React.CSSProperties}
        >
          {board}
          {tools}
        </div>

        {/* Desktop Draggable Resizer Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize board & coach panels (double-click to reset)"
          onPointerDown={(e) => {
            e.preventDefault();
            setDraggingSplit(true);
          }}
          onDoubleClick={() => {
            setSplitPct(44);
            try {
              localStorage.setItem('pavlov_analyzer_split_pct', '44');
            } catch {}
          }}
          className="hidden lg:flex w-3.5 shrink-0 items-center justify-center cursor-col-resize group"
        >
          <div
            className={`w-1 h-20 rounded-full transition-colors ${
              draggingSplit ? 'bg-violet-400' : 'bg-white/10 group-hover:bg-violet-400/75'
            }`}
          />
        </div>

        {/* Right/Bottom Progressive Disclosure Studio */}
        {studio}
      </div>
    </div>
  );
};
