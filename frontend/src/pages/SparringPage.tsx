import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Bot,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Flag,
  Lightbulb,
  Loader2,
  Play,
  RotateCcw,
  Save,
  Sparkles,
  Swords,
  Undo2,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api } from '../api/client';
import { ChessBoard, type BoardArrow, type BoardPlayerStrip } from '../components/ChessBoard';
import type { BoardTheme } from '../types/chess';
import { classifySparringFeedback } from '../utils/moveClassify';
import { soundEngine } from '../utils/sound';

export interface SparringSeed {
  fen: string;
  orientation: 'white' | 'black';
  botEngine?: 'maia' | 'stockfish';
  botElo?: number;
  repertoireId?: string;
  label?: string;
  mistakeSan?: string;
  bestSan?: string;
  tick: number;
}

interface SparringPageProps {
  initialMode?: 'free' | 'repertoire';
  boardTheme: BoardTheme;
  seed?: SparringSeed | null;
  onOpenGame: (gameId: string) => void;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const SparringPage: React.FC<SparringPageProps> = ({ boardTheme, initialMode = 'free', seed = null, onOpenGame }) => {
  const [mode, setMode] = useState<'free' | 'repertoire' | 'position'>(initialMode);
  const [startFen, setStartFen] = useState<string>(START_FEN);
  const [uciMoves, setUciMoves] = useState<string[]>([]);
  const [playerColor, setPlayerColor] = useState<'white' | 'black'>('white');
  const [botEngine, setBotEngine] = useState<'maia' | 'stockfish'>('maia');
  const [botElo, setBotElo] = useState<number>(1500);
  const [temperature, setTemperature] = useState<number>(0.35);
  const [coachLive, setCoachLive] = useState<boolean>(true);
  const [evalEngine, setEvalEngine] = useState<'sf' | 'maia'>('sf');
  const [repertoires, setRepertoires] = useState<Array<Record<string, any>>>([]);
  const [selectedRepId, setSelectedRepId] = useState<string>('');
  const [modeLabel, setModeLabel] = useState<string>('Maia Sparring');
  const [seedNote, setSeedNote] = useState<{ mistakeSan?: string; bestSan?: string } | null>(null);

  const [thinking, setThinking] = useState<boolean>(false);
  const [hintLoading, setHintLoading] = useState<boolean>(false);
  const [hintData, setHintData] = useState<{ best_uci: string; best_san: string; pv_san: string[] } | null>(null);
  const [inBook, setInBook] = useState<boolean>(false);
  const [sfWinWhite, setSfWinWhite] = useState<number | null>(50);
  const [sfCpWhite, setSfCpWhite] = useState<number | null>(0);
  const [maiaWinWhite, setMaiaWinWhite] = useState<number | null>(50);
  const [playerFeedback, setPlayerFeedback] = useState<Record<string, any> | null>(null);
  const [lastPlayerMoveSq, setLastPlayerMoveSq] = useState<string | null>(null);
  const [maiaTop, setMaiaTop] = useState<Array<{ uci: string; san: string; prob: number }>>([]);
  const [gameOver, setGameOver] = useState<{ over: boolean; result: string; termination: string }>({
    over: false,
    result: '*',
    termination: '',
  });
  const [saving, setSaving] = useState<boolean>(false);
  const [savedGameId, setSavedGameId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [fenDraft, setFenDraft] = useState<string>(START_FEN);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    api
      .listRepertoires()
      .then((res) => setRepertoires(res.repertoires || []))
      .catch(() => {});
  }, []);

  const { fen, sanHistory, lastMove, turn } = useMemo(() => {
    let c: Chess;
    try {
      c = new Chess(startFen);
    } catch {
      c = new Chess(START_FEN);
    }
    const sans: string[] = [];
    let last: [string, string] | null = null;
    for (const u of uciMoves) {
      try {
        const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || 'q' });
        if (mv) {
          sans.push(mv.san);
          last = [mv.from, mv.to];
        }
      } catch {
        break;
      }
    }
    return {
      fen: c.fen(),
      sanHistory: sans,
      lastMove: last,
      turn: (c.turn() === 'w' ? 'white' : 'black') as 'white' | 'black',
    };
  }, [startFen, uciMoves]);

  const opponentName =
    botEngine === 'stockfish'
      ? botElo >= 3200
        ? 'Stockfish 19 (Max)'
        : `Stockfish 19 (${botElo} Elo)`
      : `Maia-3 (${botElo} Elo)`;

  const requestBotMove = useCallback(
    async (
      boardFen: string,
      opts?: {
        lastPlayerFen?: string;
        lastPlayerUci?: string;
        engine?: 'maia' | 'stockfish';
        elo?: number;
        temp?: number;
        repId?: string;
        coach?: boolean;
      }
    ) => {
      const seq = ++reqSeqRef.current;
      const eng = opts?.engine ?? botEngine;
      const elo = opts?.elo ?? botElo;
      setThinking(true);
      setErrorMsg('');
      setHintData(null);
      try {
        const res = await api.sparringMove({
          fen: boardFen,
          bot_engine: eng,
          bot_elo: elo,
          player_elo: Math.min(2500, elo),
          temperature: opts?.temp ?? temperature,
          repertoire_id: opts?.repId ?? (mode === 'repertoire' ? selectedRepId : ''),
          last_player_fen: opts?.lastPlayerFen || '',
          last_player_uci: opts?.lastPlayerUci || '',
          include_coach_eval: opts?.coach ?? coachLive,
        });
        if (seq !== reqSeqRef.current) return;

        if (res.player_feedback) {
          setPlayerFeedback(res.player_feedback);
          const lbl = String(res.player_feedback.label || '').toLowerCase();
          if ((opts?.coach ?? coachLive) && (lbl === 'best' || res.player_feedback.repertoire_check?.in_book)) {
            window.setTimeout(() => soundEngine.playGoodMove(), 85);
          }
        }
        setInBook(Boolean(res.in_repertoire_book));
        setSfWinWhite(res.sf_win_pct_white);
        setSfCpWhite(res.sf_eval_cp_white);
        setMaiaWinWhite(res.human_win_pct_white);
        setMaiaTop(res.maia_top_moves || []);

        if (res.bot_move_uci) {
          const botTo = res.bot_move_uci.slice(2, 4);
          if (opts?.lastPlayerUci && botTo === opts.lastPlayerUci.slice(2, 4)) {
            setLastPlayerMoveSq(null);
          }
          setUciMoves((prev) => [...prev, res.bot_move_uci!]);
          try {
            const tmp = new Chess(boardFen);
            const bmv = tmp.move({
              from: res.bot_move_uci.slice(0, 2),
              to: botTo,
              promotion: res.bot_move_uci[4] || 'q',
            });
            if (bmv?.captured) soundEngine.playCapture();
            else if (tmp.inCheck()) soundEngine.playCheck();
            else soundEngine.playMove();
          } catch {
            soundEngine.playMove();
          }
        }
        if (res.game_over) {
          setGameOver({ over: true, result: res.result, termination: res.termination });
        }
      } catch (e: any) {
        if (seq === reqSeqRef.current) setErrorMsg(e?.message || `${eng === 'stockfish' ? 'Stockfish' : 'Maia'} move failed`);
      } finally {
        if (seq === reqSeqRef.current) setThinking(false);
      }
    },
    [botEngine, botElo, temperature, mode, selectedRepId, coachLive]
  );

  // Apply external seed (e.g., "Retry from Mistake" or "Spar Repertoire")
  useEffect(() => {
    if (!seed?.fen) return;
    reqSeqRef.current += 1;
    const nextStart = seed.fen;
    const nextColor = seed.orientation;
    const nextEngine = seed.botEngine || botEngine;
    const nextElo = seed.botElo || botElo;
    setStartFen(nextStart);
    setFenDraft(nextStart);
    setUciMoves([]);
    setPlayerColor(nextColor);
    if (seed.botEngine) setBotEngine(seed.botEngine);
    if (seed.botElo) setBotElo(seed.botElo);
    if (seed.repertoireId) {
      setMode('repertoire');
      setSelectedRepId(seed.repertoireId);
    } else if (nextStart !== START_FEN) {
      setMode('position');
    } else {
      setMode('free');
    }
    setModeLabel(
      seed.label ||
        (nextStart !== START_FEN
          ? `Retry Position vs. ${nextEngine === 'stockfish' ? 'Stockfish 19' : 'Maia'}`
          : nextEngine === 'stockfish'
            ? 'Stockfish Sparring'
            : 'Maia Sparring')
    );
    setSeedNote(seed.mistakeSan || seed.bestSan ? { mistakeSan: seed.mistakeSan, bestSan: seed.bestSan } : null);
    setPlayerFeedback(null);
    setLastPlayerMoveSq(null);
    setHintData(null);
    setSavedGameId(null);
    setGameOver({ over: false, result: '*', termination: '' });
    setInBook(false);

    const c = new Chess(nextStart);
    const sideToMove = c.turn() === 'w' ? 'white' : 'black';
    if (sideToMove !== nextColor && !c.isGameOver()) {
      requestBotMove(nextStart, { engine: nextEngine, elo: nextElo, repId: seed.repertoireId || '' });
    }
  }, [seed?.tick]);

  const startFreshGame = (
    nextStart = startFen,
    nextColor = playerColor,
    nextMode = mode,
    nextRepId = selectedRepId,
    nextEngine = botEngine,
    nextElo = botElo
  ) => {
    let c: Chess;
    try {
      c = new Chess(nextStart);
    } catch {
      setErrorMsg('Invalid FEN string. Check piece placement and turn fields.');
      return;
    }
    reqSeqRef.current += 1;
    setStartFen(nextStart);
    setFenDraft(nextStart);
    setUciMoves([]);
    setPlayerFeedback(null);
    setLastPlayerMoveSq(null);
    setHintData(null);
    setSavedGameId(null);
    setGameOver({ over: false, result: '*', termination: '' });
    setSfWinWhite(50);
    setSfCpWhite(0);
    setMaiaWinWhite(50);
    setInBook(false);
    setErrorMsg('');

    const sideToMove = c.turn() === 'w' ? 'white' : 'black';
    if (sideToMove !== nextColor && !c.isGameOver()) {
      requestBotMove(nextStart, {
        engine: nextEngine,
        elo: nextElo,
        repId: nextMode === 'repertoire' ? nextRepId : '',
      });
    }
  };

  const handlePlayerMove = (from: string, to: string, promotion?: string): boolean => {
    if (thinking || gameOver.over || turn !== playerColor) return false;
    const c = new Chess(fen);
    const beforeFen = fen;
    try {
      const mv = c.move({ from, to, promotion: promotion || 'q' });
      if (!mv) return false;
      const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
      setUciMoves((prev) => [...prev, uci]);
      setLastPlayerMoveSq(mv.to);
      setPlayerFeedback(null);
      setHintData(null);
      setSavedGameId(null);
      if (mv.captured) soundEngine.playCapture();
      else if (c.inCheck()) soundEngine.playCheck();
      else soundEngine.playMove();
      if (c.isGameOver()) {
        const result = c.isCheckmate() ? (playerColor === 'white' ? '1-0' : '0-1') : '1/2-1/2';
        const termination = c.isCheckmate() ? 'checkmate' : c.isStalemate() ? 'stalemate' : 'draw';
        setGameOver({ over: true, result, termination });
        return true;
      }
      requestBotMove(c.fen(), { lastPlayerFen: beforeFen, lastPlayerUci: uci });
      return true;
    } catch {
      return false;
    }
  };

  const handleTakeback = () => {
    if (thinking || uciMoves.length === 0) return;
    reqSeqRef.current += 1;
    setGameOver({ over: false, result: '*', termination: '' });
    setHintData(null);
    setPlayerFeedback(null);
    setLastPlayerMoveSq(null);
    // Pop back to player's turn (usually 2 plies, or 1 if it was Maia's turn)
    setUciMoves((prev) => {
      if (prev.length >= 2 && turn === playerColor) return prev.slice(0, -2);
      return prev.slice(0, -1);
    });
  };

  const handleHint = async () => {
    if (thinking || gameOver.over) return;
    setHintLoading(true);
    try {
      const res = await api.sparringHint(fen, botElo);
      setHintData({ best_uci: res.best_uci, best_san: res.best_san, pv_san: res.pv_san || [] });
    } catch (e: any) {
      setErrorMsg(e?.message || 'Hint unavailable');
    } finally {
      setHintLoading(false);
    }
  };

  const handleResign = () => {
    if (gameOver.over) return;
    reqSeqRef.current += 1;
    setThinking(false);
    setGameOver({
      over: true,
      result: playerColor === 'white' ? '0-1' : '1-0',
      termination: 'resign',
    });
  };

  const handleSaveGame = async () => {
    if (uciMoves.length === 0 || saving) return;
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await api.saveSparringGame({
        start_fen: startFen,
        uci_moves: uciMoves,
        player_color: playerColor,
        bot_engine: botEngine,
        bot_elo: botElo,
        player_elo: Math.min(2500, botElo),
        result: gameOver.over ? gameOver.result : '*',
        termination: gameOver.over ? gameOver.termination : 'aborted',
        mode_label: modeLabel,
        auto_analyze: true,
      });
      setSavedGameId(res.id);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Could not save game');
    } finally {
      setSaving(false);
    }
  };

  const arrows: BoardArrow[] = useMemo(() => {
    const out: BoardArrow[] = [];
    if (hintData?.best_uci && hintData.best_uci.length >= 4) {
      out.push({
        from: hintData.best_uci.slice(0, 2),
        to: hintData.best_uci.slice(2, 4),
        color: '#10b981',
        width: 'thick',
        label: hintData.best_san,
      });
    } else if (
      coachLive &&
      playerFeedback &&
      (playerFeedback.label === 'mistake' || playerFeedback.label === 'blunder') &&
      playerFeedback.best_uci?.length >= 4 &&
      uciMoves.length > 0
    ) {
      out.push({
        from: playerFeedback.best_uci.slice(0, 2),
        to: playerFeedback.best_uci.slice(2, 4),
        color: '#f59e0b',
        dashed: true,
      });
    }
    return out;
  }, [hintData, coachLive, playerFeedback, uciMoves.length]);

  const evalLabel = useMemo(() => {
    if (!coachLive) return '';
    if (evalEngine === 'maia') return maiaWinWhite != null ? `${Math.round(maiaWinWhite)}%` : '';
    if (sfCpWhite == null) return '';
    if (Math.abs(sfCpWhite) >= 950) return sfCpWhite > 0 ? '+M' : '-M';
    const pawns = sfCpWhite / 100;
    return `${pawns >= 0 ? '+' : ''}${pawns.toFixed(1)}`;
  }, [coachLive, evalEngine, sfCpWhite, maiaWinWhite]);

  const feedbackStyle = (label: string) => {
    if (label === 'best') return 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300';
    if (label === 'good') return 'bg-sky-500/15 border-sky-500/30 text-sky-300';
    if (label === 'inaccuracy') return 'bg-amber-500/15 border-amber-500/30 text-amber-300';
    if (label === 'mistake') return 'bg-orange-500/15 border-orange-500/30 text-orange-300';
    return 'bg-rose-500/15 border-rose-500/30 text-rose-300';
  };

  const sparringMoveBadge = useMemo(() => {
    if (!coachLive || !playerFeedback || !lastPlayerMoveSq) return null;
    return classifySparringFeedback(playerFeedback, lastPlayerMoveSq);
  }, [coachLive, playerFeedback, lastPlayerMoveSq]);

  const topPlayerStrip: BoardPlayerStrip = {
    name: botEngine === 'stockfish' ? 'Stockfish 19' : 'Maia-3',
    rating: botEngine === 'stockfish' && botElo >= 3200 ? 'Max' : botElo,
    badge: inBook ? 'Book' : botEngine === 'stockfish' ? 'Engine' : 'Human AI',
    subtitle: thinking
      ? botEngine === 'stockfish'
        ? 'Calculating with Stockfish 19…'
        : `Thinking like a ${botElo} human…`
      : gameOver.over
        ? `Game Over: ${gameOver.result} (${gameOver.termination})`
        : undefined,
    isTurn: !gameOver.over && turn !== playerColor,
    color: playerColor === 'white' ? 'black' : 'white',
  };

  const bottomPlayerStrip: BoardPlayerStrip = {
    name: 'You',
    badge: coachLive ? 'Coach Live' : 'Blind',
    subtitle: gameOver.over
      ? `${gameOver.result} · ${gameOver.termination}`
      : turn === playerColor
        ? 'Your turn to move'
        : undefined,
    isTurn: !gameOver.over && turn === playerColor,
    color: playerColor,
    isFocus: true,
  };

  return (
    <div className="space-y-5">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-zinc-100 flex items-center gap-2">
            <Swords className="w-5 h-5 text-emerald-400" />
            Sparring Arena
          </h1>
          <p className="text-xs text-zinc-400 mt-0.5">
            Play against human-like Maia-3 or calibrated Stockfish 19, retry game mistakes, or spar your opening repertoires.
          </p>
        </div>
        <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-xl p-1">
          {[
            { id: 'free', label: 'Free Play', icon: <Bot className="w-3.5 h-3.5" /> },
            { id: 'repertoire', label: 'Repertoire Spar', icon: <BookOpen className="w-3.5 h-3.5" /> },
            { id: 'position', label: 'From Position', icon: <Sparkles className="w-3.5 h-3.5" /> },
          ].map((m) => (
            <button
              key={m.id}
              onClick={() => {
                setMode(m.id as any);
                if (m.id === 'free') {
                  setModeLabel(botEngine === 'stockfish' ? 'Stockfish Sparring' : 'Maia Sparring');
                  setSeedNote(null);
                  startFreshGame(START_FEN, playerColor, 'free', '');
                } else if (m.id === 'repertoire') {
                  const rep = repertoires.find((r) => r.id === selectedRepId) || repertoires[0];
                  if (rep) {
                    setSelectedRepId(rep.id);
                    const c = rep.color === 'black' ? 'black' : 'white';
                    setPlayerColor(c);
                    setModeLabel(`Repertoire Spar: ${rep.name}`);
                    setSeedNote(null);
                    startFreshGame(START_FEN, c, 'repertoire', rep.id);
                  }
                }
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
                mode === m.id ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {m.icon}
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Board */}
        <div className="lg:col-span-7 space-y-2.5">
          {/* Compact Match Status & Live Coach Switch */}
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="text-xs text-zinc-400 flex items-center gap-2 min-w-0">
              {thinking ? (
                <span className={`inline-flex items-center gap-1.5 font-medium ${botEngine === 'stockfish' ? 'text-emerald-300' : 'text-indigo-300'}`}>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {botEngine === 'stockfish' ? 'Stockfish 19 calculating…' : `${opponentName} thinking…`}
                </span>
              ) : gameOver.over ? (
                <span className="text-amber-300 font-semibold">
                  Game Over · {gameOver.result} ({gameOver.termination})
                </span>
              ) : (
                <span className="truncate">{modeLabel}</span>
              )}
            </div>
            <button
              onClick={() => setCoachLive((v) => !v)}
              className="text-xs px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center gap-1.5 shrink-0 cursor-pointer"
              title="Toggle live Stockfish eval bar & Chess.com move badges"
            >
              {coachLive ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-400" />}
              {coachLive ? 'Coach Live' : 'Blind Match'}
            </button>
          </div>

          <ChessBoard
            fen={fen}
            orientation={playerColor}
            theme={boardTheme}
            interactive={(mode !== 'repertoire' || !!selectedRepId) && !thinking && !gameOver.over && turn === playerColor}
            onMove={handlePlayerMove}
            lastMove={lastMove}
            arrows={arrows}
            showEvalBar={coachLive}
            evalWinPctWhite={evalEngine === 'maia' ? maiaWinWhite : sfWinWhite}
            evalLabel={evalLabel}
            evalEngine={evalEngine}
            onToggleEvalEngine={() => setEvalEngine((e) => (e === 'sf' ? 'maia' : 'sf'))}
            moveBadge={sparringMoveBadge}
            topPlayer={topPlayerStrip}
            bottomPlayer={bottomPlayerStrip}
          />

          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => startFreshGame()}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
            <button
              onClick={handleTakeback}
              disabled={thinking || uciMoves.length === 0}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 text-xs font-medium flex items-center gap-1.5"
            >
              <Undo2 className="w-3.5 h-3.5" /> Takeback
            </button>
            <button
              onClick={handleHint}
              disabled={thinking || hintLoading || gameOver.over}
              className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 disabled:opacity-40 text-amber-300 text-xs font-medium flex items-center gap-1.5"
            >
              {hintLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lightbulb className="w-3.5 h-3.5" />}
              Hint
            </button>
            <button
              onClick={handleResign}
              disabled={gameOver.over}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-40 text-zinc-300 text-xs font-medium flex items-center gap-1.5"
            >
              <Flag className="w-3.5 h-3.5" /> Resign
            </button>
            <div className="flex-1" />
            {savedGameId ? (
              <button
                onClick={() => onOpenGame(savedGameId)}
                className="px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Open in Analyzer
              </button>
            ) : (
              <button
                onClick={handleSaveGame}
                disabled={uciMoves.length === 0 || saving}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                Save &amp; Analyze
              </button>
            )}
          </div>
        </div>

        {/* Right: Settings, Coach Feedback, Move List */}
        <div className="lg:col-span-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {errorMsg}
            </div>
          )}

          {/* Seed context banner (Retry from Mistake) */}
          {seedNote && (
            <div className="p-3.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 space-y-1">
              <div className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> {modeLabel}
              </div>
              <p className="text-xs text-zinc-300">
                {seedNote.mistakeSan ? (
                  <>
                    In your game you played <span className="font-mono text-rose-300">{seedNote.mistakeSan}</span>.
                    {seedNote.bestSan && (
                      <>
                        {' '}
                        Engine preferred <span className="font-mono text-emerald-300">{seedNote.bestSan}</span>.
                      </>
                    )}{' '}
                    Play it out against {opponentName} and convert the position!
                  </>
                ) : (
                  `Play this position out against ${opponentName}.`
                )}
              </p>
            </div>
          )}

          {/* Live Coach Feedback */}
          {coachLive && playerFeedback && (
            <div className={`p-3.5 rounded-2xl border ${feedbackStyle(playerFeedback.label)} space-y-1.5`}>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="uppercase tracking-wider">
                  Last Move: {playerFeedback.played_san} — {playerFeedback.label}
                </span>
                {playerFeedback.delta_win > 0 && <span>−{playerFeedback.delta_win}% Win</span>}
              </div>
              {playerFeedback.label !== 'best' && playerFeedback.best_san && (
                <div className="text-xs opacity-90">
                  Engine top choice: <span className="font-mono font-semibold">{playerFeedback.best_san}</span>
                </div>
              )}
              {playerFeedback.repertoire_check && (
                <div className="text-xs pt-1 border-t border-white/10">
                  {playerFeedback.repertoire_check.in_book ? (
                    <span className="text-emerald-300">✓ Matched your repertoire line!</span>
                  ) : (
                    <span className="text-amber-200">
                      Repertoire line was{' '}
                      <span className="font-mono font-semibold">{playerFeedback.repertoire_check.expected_san}</span>
                      {playerFeedback.repertoire_check.plan_note ? ` — ${playerFeedback.repertoire_check.plan_note}` : ''}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {hintData && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
              <div className="font-semibold flex items-center gap-1.5">
                <Lightbulb className="w-3.5 h-3.5 text-emerald-400" /> Best Move: <span className="font-mono">{hintData.best_san}</span>
              </div>
              {hintData.pv_san.length > 1 && (
                <div className="text-[11px] text-zinc-400 mt-1 font-mono">Line: {hintData.pv_san.join(' ')}</div>
              )}
            </div>
          )}

          {/* Sparring Configuration */}
          <div className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Sparring Setup</div>

            {mode === 'repertoire' && (
              <div className="space-y-1.5">
                <label className="text-xs text-zinc-400">Repertoire to Spar</label>
                {repertoires.length === 0 ? (
                  <div className="text-xs text-zinc-500">No repertoires saved yet — create or import one in Openings → Repertoire Tree.</div>
                ) : (
                  <select
                    value={selectedRepId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedRepId(id);
                      const rep = repertoires.find((r) => r.id === id);
                      if (rep) {
                        const c = rep.color === 'black' ? 'black' : 'white';
                        setPlayerColor(c);
                        setModeLabel(`Repertoire Spar: ${rep.name}`);
                        startFreshGame(START_FEN, c, 'repertoire', id);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
                  >
                    <option value="" disabled>Choose a repertoire</option>
                    {repertoires.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.color}, {r.card_count} cards)
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {mode === 'position' && (
              <div className="space-y-1.5">
                <label className="text-xs text-zinc-400">Starting FEN</label>
                <div className="flex gap-2">
                  <input
                    value={fenDraft}
                    onChange={(e) => setFenDraft(e.target.value)}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-zinc-200"
                  />
                  <button
                    onClick={() => startFreshGame(fenDraft.trim(), playerColor, 'position', '')}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3 h-3" /> Load
                  </button>
                </div>
              </div>
            )}

            {/* Opponent Engine Picker */}
            <div className="space-y-1.5">
              <span className="text-xs text-zinc-400">Opponent</span>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  { id: 'maia', label: 'Maia-3', sub: 'Human-like', icon: <Bot className="w-3.5 h-3.5" /> },
                  { id: 'stockfish', label: 'Stockfish 19', sub: 'Engine', icon: <Cpu className="w-3.5 h-3.5" /> },
                ] as const).map((op) => {
                  const active = botEngine === op.id;
                  const sparringMoveBadge = useMemo(() => {
    if (!coachLive || !playerFeedback || !lastPlayerMoveSq) return null;
    return classifySparringFeedback(playerFeedback, lastPlayerMoveSq);
  }, [coachLive, playerFeedback, lastPlayerMoveSq]);

  const topPlayerStrip: BoardPlayerStrip = {
    name: botEngine === 'stockfish' ? 'Stockfish 19' : 'Maia-3',
    rating: botEngine === 'stockfish' && botElo >= 3200 ? 'Max' : botElo,
    badge: inBook ? 'Book' : botEngine === 'stockfish' ? 'Engine' : 'Human AI',
    subtitle: thinking
      ? botEngine === 'stockfish'
        ? 'Calculating with Stockfish 19…'
        : `Thinking like a ${botElo} human…`
      : gameOver.over
        ? `Game Over: ${gameOver.result} (${gameOver.termination})`
        : undefined,
    isTurn: !gameOver.over && turn !== playerColor,
    color: playerColor === 'white' ? 'black' : 'white',
  };

  const bottomPlayerStrip: BoardPlayerStrip = {
    name: 'You',
    badge: coachLive ? 'Coach Live' : 'Blind',
    subtitle: gameOver.over
      ? `${gameOver.result} · ${gameOver.termination}`
      : turn === playerColor
        ? 'Your turn to move'
        : undefined,
    isTurn: !gameOver.over && turn === playerColor,
    color: playerColor,
    isFocus: true,
  };

  return (
                    <button
                      key={op.id}
                      type="button"
                      onClick={() => {
                        if (op.id === botEngine) return;
                        const clampedElo = op.id === 'maia' ? Math.min(2500, botElo) : botElo;
                        setBotEngine(op.id);
                        setBotElo(clampedElo);
                        if (mode === 'free') {
                          setModeLabel(op.id === 'stockfish' ? 'Stockfish Sparring' : 'Maia Sparring');
                        }
                        if (uciMoves.length === 0) {
                          startFreshGame(startFen, playerColor, mode, selectedRepId, op.id, clampedElo);
                        }
                      }}
                      className={`px-3 py-2 rounded-xl border text-left transition cursor-pointer flex items-center gap-2 ${
                        active
                          ? op.id === 'stockfish'
                            ? 'bg-emerald-500/18 border-emerald-500/45 text-emerald-200'
                            : 'bg-indigo-500/18 border-indigo-500/45 text-indigo-200'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {op.icon}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold leading-tight">{op.label}</div>
                        <div className="text-[10px] opacity-75">{op.sub}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Side */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-zinc-400">Play as</span>
              <div className="flex gap-1.5">
                {(['white', 'black'] as const).map((c) => (
                  <button
                    key={c}
                    onClick={() => {
                      if (c === playerColor) return;
                      if (uciMoves.length > 0 && !gameOver.over && !window.confirm('Switching sides will restart the current sparring game. Continue?')) {
                        return;
                      }
                      setPlayerColor(c);
                      startFreshGame(startFen, c);
                    }}
                    className={`px-3 py-1 rounded-lg text-xs font-medium capitalize border cursor-pointer ${
                      playerColor === c
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>

            {/* Opponent Strength */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">
                  {botEngine === 'stockfish' ? 'Stockfish 19 Strength' : 'Maia-3 Strength'}
                </span>
                <span
                  className={`font-mono font-semibold ${
                    botEngine === 'stockfish' ? 'text-emerald-300' : 'text-indigo-300'
                  }`}
                >
                  {botEngine === 'stockfish' && botElo >= 3200 ? 'Max (3200+)' : `${botElo} Elo`}
                </span>
              </div>
              <input
                type="range"
                min={800}
                max={botEngine === 'stockfish' ? 3200 : 2500}
                step={50}
                value={botElo}
                onChange={(e) => setBotElo(Number(e.target.value))}
                className="w-full accent-emerald-500"
              />
              <div className="flex justify-between gap-1">
                {(botEngine === 'stockfish'
                  ? [
                      { elo: 1350, label: '1350' },
                      { elo: 1700, label: '1700' },
                      { elo: 2000, label: '2000' },
                      { elo: 2400, label: '2400' },
                      { elo: 3200, label: 'Max' },
                    ]
                  : [
                      { elo: 1100, label: '1100' },
                      { elo: 1400, label: '1400' },
                      { elo: 1600, label: '1600' },
                      { elo: 1900, label: '1900' },
                      { elo: 2200, label: '2200' },
                    ]
                ).map((preset) => (
                  <button
                    key={preset.elo}
                    onClick={() => setBotElo(preset.elo)}
                    className={`flex-1 py-1 rounded text-[10px] font-mono border cursor-pointer ${
                      botElo === preset.elo
                        ? botEngine === 'stockfish'
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                          : 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Temperature / Variety */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-zinc-400">Move Variety</span>
              <div className="flex gap-1">
                {[
                  { label: 'Strict', val: 0.05 },
                  { label: 'Realistic', val: 0.35 },
                  { label: 'Creative', val: 0.8 },
                ].map((t) => (
                  <button
                    key={t.label}
                    onClick={() => setTemperature(t.val)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                      Math.abs(temperature - t.val) < 0.05
                        ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Maia Policy Peek + Move List */}
          <div className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Moves ({sanHistory.length} plies)</span>
              {coachLive && maiaTop.length > 0 && (
                <span className="text-[11px] text-zinc-500">
                  {botEngine === 'stockfish' ? 'Stockfish lines:' : 'Maia considered:'}{' '}
                  {maiaTop.slice(0, 3).map((m, i) => (
                    <span key={m.uci} className="font-mono text-zinc-300">
                      {i > 0 ? ', ' : ''}
                      {m.san}
                      {botEngine === 'maia' || maiaTop.length > 1 ? ` (${Math.round(m.prob * 100)}%)` : ''}
                    </span>
                  ))}
                </span>
              )}
            </div>
            <div className="max-h-44 overflow-y-auto rounded-xl bg-zinc-950/70 border border-zinc-800/80 p-2.5 font-mono text-xs text-zinc-300 leading-relaxed">
              {sanHistory.length === 0 ? (
                <span className="text-zinc-500 italic">Make a move on the board to begin sparring…</span>
              ) : (
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {sanHistory.map((s, idx) => (
                    <span key={idx} className={idx === sanHistory.length - 1 ? 'text-emerald-300 font-semibold' : ''}>
                      {idx % 2 === 0 ? <span className="text-zinc-500 mr-1">{Math.floor(idx / 2) + 1}.</span> : null}
                      {s}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
