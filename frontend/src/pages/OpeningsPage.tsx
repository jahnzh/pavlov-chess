import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BookmarkPlus,
  Cpu,
  GitBranch,
  RotateCcw,
  RotateCw,
  Sparkles,
  Swords,
  TrendingUp,
  Undo2,
  Zap,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api } from '../api/client';
import { ChessBoard, type BoardArrow } from '../components/ChessBoard';
import { InfoTooltip } from '../components/InfoTooltip';
import { RepertoireTreePanel } from '../components/RepertoireTreePanel';
import type { SparringSeed } from './SparringPage';
import type { BoardTheme } from '../types/chess';
import { soundEngine } from '../utils/sound';

interface OpeningsPageProps {
  boardTheme: BoardTheme;
  onNavigateTrainer: (repId?: string) => void;
  onOpenGame: (gameId: string) => void;
  onSparPosition?: (seed: Omit<SparringSeed, 'tick'>) => void;
  exploreSeed?: { fen: string; orientation: 'white' | 'black'; tick: number } | null;
}

export const OpeningsPage: React.FC<OpeningsPageProps> = ({
  boardTheme,
  onNavigateTrainer,
  onOpenGame,
  onSparPosition,
  exploreSeed = null,
}) => {
  const [tab, setTab] = useState<'explorer' | 'tree' | 'leaks'>('explorer');
  const [baseFen, setBaseFen] = useState<string>('');
  const [moveUcis, setMoveUcis] = useState<string[]>([]);
  const [orientation, setOrientation] = useState<'white' | 'black'>('white');
  const [bookSource, setBookSource] = useState<'personal' | 'masters' | 'lichess' | 'polyglot'>('personal');
  const [books, setBooks] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedBookId, setSelectedBookId] = useState('');
  const [explorerData, setExplorerData] = useState<Record<string, any> | null>(null);
  const [explorerLoading, setExplorerLoading] = useState(false);
  const [liveEval, setLiveEval] = useState<Record<string, any> | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalEngine, setEvalEngine] = useState<'sf' | 'maia'>(() => {
    try {
      return localStorage.getItem('pavlov_eval_engine') === 'maia' ? 'maia' : 'sf';
    } catch {
      return 'sf';
    }
  });
  const toggleEvalEngine = () => {
    setEvalEngine((prev) => {
      const next = prev === 'sf' ? 'maia' : 'sf';
      try {
        localStorage.setItem('pavlov_eval_engine', next);
      } catch {}
      return next;
    });
  };

  // Leak Radar state
  const [leaksData, setLeaksData] = useState<Record<string, any> | null>(null);
  const [generatingDrills, setGeneratingDrills] = useState(false);
  const [toast, setToast] = useState('');

  // Repertoire quick-save
  const [repertoires, setRepertoires] = useState<Array<Record<string, any>>>([]);
  const [saveRepId, setSaveRepId] = useState('');
  const evalCacheRef = useRef<Map<string, Record<string, any>>>(new Map());
  const fen4Key = (f: string) => f.trim().split(/\s+/).slice(0, 4).join(' ');

  useEffect(() => {
    if (exploreSeed?.fen) {
      setBaseFen(exploreSeed.fen);
      setMoveUcis([]);
      setOrientation(exploreSeed.orientation);
      setTab('explorer');
      setLiveEval(null);
    }
  }, [exploreSeed?.tick]);

  const { fen, sanHistory, lastMove } = useMemo(() => {
    const c = baseFen ? new Chess(baseFen) : new Chess();
    const sans: string[] = [];
    let last: [string, string] | null = null;
    for (const u of moveUcis) {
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
    return { fen: c.fen(), sanHistory: sans, lastMove: last };
  }, [baseFen, moveUcis]);

  useEffect(() => {
    api.listBooks().then((r) => {
      setBooks(r.books);
      if (r.books[0]) setSelectedBookId(r.books[0].id);
    }).catch(() => {});
    api.listRepertoires().then((r) => {
      setRepertoires(r.repertoires);
      if (r.repertoires[0]) setSaveRepId(r.repertoires[0].id);
    }).catch(() => {});
    api.getLeaks(2).then(setLeaksData).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    setExplorerLoading(true);
    setExplorerData(null);
    const cached = evalCacheRef.current.get(fen4Key(fen));
    setLiveEval(cached || null);
    api
      .exploreOpening(fen, bookSource, '', selectedBookId)
      .then(data => { if (!cancelled) setExplorerData(data); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setExplorerLoading(false); });
    return () => { cancelled = true; };
  }, [fen, bookSource, selectedBookId]);

  const pushMove = (from: string, to: string, promotion?: string) => {
    try {
      const c = new Chess(fen);
      const mv = c.move({ from, to, promotion: promotion || 'q' });
      if (!mv) return false;
      if (mv.captured) soundEngine.playCapture();
      else if (c.inCheck()) soundEngine.playCheck();
      else soundEngine.playMove();
      setMoveUcis((prev) => [...prev, `${mv.from}${mv.to}${mv.promotion || ''}`]);
      return true;
    } catch {
      return false;
    }
  };

  const arrows: BoardArrow[] = useMemo(() => {
    const out: BoardArrow[] = [];
    const topMoves = explorerData?.moves || [];
    if (topMoves[0]?.uci) {
      out.push({ from: topMoves[0].uci.slice(0, 2), to: topMoves[0].uci.slice(2, 4), color: 'indigo', opacity: 0.78, label: 'Top book' });
    }
    if (topMoves[1]?.uci) {
      out.push({ from: topMoves[1].uci.slice(0, 2), to: topMoves[1].uci.slice(2, 4), color: 'amber', opacity: 0.52, label: '2nd book' });
    }
    if (evalEngine === 'maia' && liveEval?.maia?.top_moves?.[0]?.uci) {
      const u = liveEval.maia.top_moves[0].uci;
      out.unshift({ from: u.slice(0, 2), to: u.slice(2, 4), color: 'violet', opacity: 0.88, label: 'Maia-3 human' });
    } else if (liveEval?.stockfish?.best_uci) {
      const u = liveEval.stockfish.best_uci;
      out.unshift({ from: u.slice(0, 2), to: u.slice(2, 4), color: 'emerald', opacity: 0.85, label: 'SF 19 best' });
    }
    return out.slice(0, 3);
  }, [explorerData, liveEval, evalEngine]);

  const evalWhiteWin = useMemo(() => {
    if (!liveEval) return 50;
    let isWhiteTurn = true;
    try {
      isWhiteTurn = new Chess(fen).turn() === 'w';
    } catch {}
    const raw = evalEngine === 'maia' ? liveEval.maia?.human_win_pct ?? 50 : liveEval.stockfish?.win_stm ?? 50;
    return isWhiteTurn ? raw : 100 - raw;
  }, [liveEval, fen, evalEngine]);

  const evalLabel = useMemo(() => {
    if (!liveEval) return '';
    if (evalEngine === 'maia') {
      const sidePct = Math.round(evalWhiteWin >= 50 ? evalWhiteWin : 100 - evalWhiteWin);
      return `${sidePct}%`;
    }
    let isWhiteTurn = true;
    try {
      isWhiteTurn = new Chess(fen).turn() === 'w';
    } catch {}
    const cpWhite = isWhiteTurn ? liveEval.stockfish?.cp_stm ?? 0 : -(liveEval.stockfish?.cp_stm ?? 0);
    if (Math.abs(cpWhite) >= 990) return cpWhite > 0 ? '+M' : '-M';
    return `${cpWhite >= 0 ? '+' : ''}${(cpWhite / 100).toFixed(1)}`;
  }, [liveEval, fen, evalEngine, evalWhiteWin]);

  const handleEvalLive = async () => {
    const fkey = fen4Key(fen);
    const cached = evalCacheRef.current.get(fkey);
    if (cached) {
      setLiveEval(cached);
      return;
    }
    setEvalLoading(true);
    try {
      const res = await api.evalFen(fen);
      evalCacheRef.current.set(fkey, res);
      setLiveEval(res);
    } finally {
      setEvalLoading(false);
    }
  };

  const handleSaveMoveToRep = async (uci: string) => {
    let targetId = saveRepId;
    if (!targetId) {
      const created = await api.createRepertoire({
        name: `My ${orientation === 'white' ? 'White' : 'Black'} Repertoire`,
        color: orientation,
        opening_family: explorerData?.opening || 'Custom',
      });
      targetId = created.id;
      setSaveRepId(targetId);
      const reps = await api.listRepertoires();
      setRepertoires(reps.repertoires);
    }
    const res = await api.addCardToRepertoire(targetId, {
      fen,
      solution_uci: uci,
      setup_moves: moveUcis,
      plan_note: explorerData?.plan || '',
    });
    setToast(`Saved ${res.solution_san} into your Repertoire!`);
    setTimeout(() => setToast(''), 5000);
  };

  const handleGenerateLeakDrills = async () => {
    setGeneratingDrills(true);
    setToast('');
    try {
      const res = await api.generateLeakDrills(5);
      setToast(
        res.created_cards > 0
          ? `Created ${res.created_cards} opening drills patching your top ${res.leaks_patched} bleeding lines!`
          : 'All top opening leaks already have drills — head to Train!'
      );
      const reps = await api.listRepertoires();
      setRepertoires(reps.repertoires);
    } catch (e: any) {
      setToast(e.message || 'Could not generate leak drills');
    } finally {
      setGeneratingDrills(false);
    }
  };

  return (
    <div className="sm:px-6 pt-3 sm:pt-6 space-y-4">
      <div className="px-3.5 sm:px-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Openings</h1>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setTab('explorer')}
            className={`px-3.5 py-2 rounded-xl text-sm font-medium flex items-center gap-1.5 transition cursor-pointer ${
              tab === 'explorer' ? 'bg-white/12 text-white' : 'surface-1 text-slate-400 hover:text-white'
            }`}
          >
            <BookOpen className="w-4 h-4" /> Explorer
          </button>
          <button
            type="button"
            onClick={() => setTab('tree')}
            className={`px-3.5 py-2 rounded-xl text-sm font-medium flex items-center gap-1.5 transition cursor-pointer ${
              tab === 'tree' ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35' : 'surface-1 text-slate-400 hover:text-white'
            }`}
          >
            <GitBranch className="w-4 h-4" /> Repertoire Tree
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('leaks');
              api.getLeaks(2).then(setLeaksData).catch(() => {});
            }}
            className={`px-3.5 py-2 rounded-xl text-sm font-medium flex items-center gap-1.5 transition cursor-pointer ${
              tab === 'leaks' ? 'bg-rose-500/20 text-rose-200 border border-rose-500/35' : 'surface-1 text-slate-400 hover:text-white'
            }`}
          >
            <AlertTriangle className="w-4 h-4" /> Leak Radar
            {leaksData?.leaks?.length ? (
              <span className="px-1.5 py-0.5 rounded-full bg-rose-500/25 text-rose-200 text-xs font-mono">
                {leaksData.leaks.length}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {toast && (
        <div className="mx-3.5 sm:mx-0 surface-2 border-emerald-500/30 rounded-xl px-3.5 py-2.5 text-xs text-emerald-300 flex items-center justify-between gap-2">
          <span>{toast}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigateTrainer()}
              className="px-2.5 py-1 rounded bg-emerald-500 text-slate-950 font-semibold shrink-0 cursor-pointer"
            >
              Drill Now
            </button>
            <button
              type="button"
              onClick={() => setToast('')}
              className="px-1.5 py-1 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {tab === 'tree' ? (
        <div className="px-3.5 sm:px-0">
          <RepertoireTreePanel
            boardTheme={boardTheme}
            onNavigateTrainer={onNavigateTrainer}
            onSparRepertoire={
              onSparPosition
                ? (repId, color, name) =>
                    onSparPosition({
                      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
                      orientation: color,
                      repertoireId: repId,
                      label: `Repertoire Spar: ${name}`,
                    })
                : undefined
            }
          />
        </div>
      ) : tab === 'explorer' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Interactive Board */}
          <div className="lg:col-span-5 space-y-2.5">
            <ChessBoard
              fen={fen}
              orientation={orientation}
              theme={boardTheme}
              onMove={pushMove}
              lastMove={lastMove}
              arrows={arrows}
              showEvalBar={Boolean(liveEval)}
              evalWinPctWhite={evalWhiteWin}
              evalLabel={evalLabel}
              evalEngine={evalEngine}
              onToggleEvalEngine={toggleEvalEngine}
            />
            <div className="px-2 sm:px-0 flex items-center justify-between gap-2">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setBaseFen('');
                    setMoveUcis([]);
                  }}
                  className="h-10 px-3 rounded-lg surface-1 hover:bg-white/10 text-xs flex items-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset
                </button>
                <button
                  type="button"
                  onClick={() => setMoveUcis((m) => m.slice(0, -1))}
                  className="h-10 px-3 rounded-lg surface-1 hover:bg-white/10 text-xs flex items-center gap-1"
                >
                  <Undo2 className="w-3.5 h-3.5" /> Back
                </button>
                <button
                  type="button"
                  onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}
                  className="w-10 h-10 rounded-lg surface-1 hover:bg-white/10 flex items-center justify-center"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleEvalLive}
                disabled={evalLoading}
                className="h-10 px-3 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center gap-1.5"
              >
                <Cpu className="w-3.5 h-3.5" /> {evalLoading ? 'Evaluating…' : 'SF19 + Maia-3'}
              </button>
            </div>
            {sanHistory.length > 0 && (
              <div className="mx-2 sm:mx-0 surface-1 rounded-lg px-3 py-2 text-xs font-mono text-slate-300 flex flex-wrap gap-x-2 gap-y-1">
                {sanHistory.map((s, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setMoveUcis((m) => m.slice(0, i + 1))}
                    className="hover:text-emerald-300"
                  >
                    {i % 2 === 0 ? `${Math.floor(i / 2) + 1}.` : ''}
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right Panel: Book Moves + Template Plan + Live Engine */}
          <div className="lg:col-span-7 px-3 sm:px-0 space-y-3">
            {/* Book Source Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1 items-center">
                {([
                  ['personal', 'My Games'],
                  ['masters', 'Lichess Masters'],
                  ['lichess', 'Lichess 1600–2200'],
                  ...(books.length ? ([['polyglot', 'Polyglot .bin']] as const) : []),
                ] as const).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setBookSource(id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                      bookSource === id ? 'bg-indigo-500/25 text-indigo-200 border border-indigo-500/40' : 'surface-1 text-slate-400 hover:text-white'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
                <InfoTooltip
                  title="Transposition-Aware Opening Explorer"
                  body="Play any moves on the board to compare your personal win/draw/loss rates and Perf Elo against Lichess Masters, club players (1600–2200), or uploaded Polyglot .bin books. Bookmark any move to add it to your FSRS repertoire."
                  className="ml-1"
                />
              </div>
              {repertoires.length > 0 && (
                <select
                  value={saveRepId}
                  onChange={(e) => setSaveRepId(e.target.value)}
                  className="px-2 py-1.5 rounded-lg bg-[#0d1017] border border-white/10 text-[11px] text-slate-300"
                >
                  {repertoires.map((r) => (
                    <option key={r.id} value={r.id}>Save to: {r.name}</option>
                  ))}
                </select>
              )}
            </div>

            {/* Template Theory Strategic Plan Banner (Gobet & Simon 1996; Cooke 1993) */}
            {explorerData && (
              <div className="surface-1 rounded-xl p-3.5 border-l-2 border-l-emerald-400">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    {explorerData.eco && <span className="font-mono text-emerald-400 mr-1.5">{explorerData.eco}</span>}
                    {explorerData.opening || 'Starting Position'}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                    {(explorerData.total_games || 0).toLocaleString()} games
                  </span>
                </div>
                {explorerData.plan && (
                  <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                    <span className="text-emerald-400 font-semibold">Typical Plan: </span>
                    {explorerData.plan}
                  </p>
                )}
              </div>
            )}

            {/* Live Stockfish + Maia-3 Sandbox Strip */}
            {liveEval && (
              <div className="surface-2 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-3 font-mono tabular-nums">
                  <span className="text-emerald-300 font-bold">
                    Stockfish: {liveEval.stockfish.best_san} ({(() => {
                      let isW = true;
                      try { isW = new Chess(fen).turn() === 'w'; } catch {}
                      const cpW = isW ? liveEval.stockfish.cp_stm : -liveEval.stockfish.cp_stm;
                      return `${cpW >= 0 ? '+' : ''}${(cpW / 100).toFixed(2)}`;
                    })()})
                  </span>
                  <span className="text-violet-300">
                    Human Win: {liveEval.maia.human_win_pct}%
                  </span>
                </div>
                <div className="flex gap-1.5 flex-wrap">
                  {liveEval.maia.top_moves.slice(0, 3).map((m: any) => (
                    <button
                      key={m.uci}
                      type="button"
                      onClick={() => pushMove(m.uci.slice(0, 2), m.uci.slice(2, 4))}
                      className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] font-mono text-[11px] text-slate-200"
                    >
                      {m.san} {Math.round(m.prob * 100)}%
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!explorerLoading && (
              <PracticalScores key={JSON.stringify([fen, bookSource, selectedBookId])}
                fen={fen} moves={(explorerData?.moves || []).slice(0, 6).map((m: { uci: string }) => m.uci)}
                play={uci => pushMove(uci.slice(0, 2), uci.slice(2, 4), uci[4])} />
            )}
            {/* Candidate Moves with Stacked Win/Draw/Loss Bars */}
            <div className="surface-1 rounded-xl overflow-hidden">
              {explorerLoading ? (
                <div className="p-6 text-center text-xs text-slate-400">Querying opening tree…</div>
              ) : !explorerData?.moves?.length ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No book moves found at this position in {bookSource}. Try switching to Lichess Masters or click SF19 + Maia-3.
                </div>
              ) : (
                <div className="divide-y divide-white/[0.06]">
                  <div className="px-3.5 py-2 flex items-center gap-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <span className="w-14 shrink-0">Move</span>
                    <span className="w-16 text-right shrink-0">Games</span>
                    <span className="flex-1">White / Draw / Black</span>
                    <span className="hidden sm:inline w-14 text-right shrink-0">Perf</span>
                    <span className="w-7 shrink-0" />
                  </div>
                  {explorerData.moves.map((m: any) => {
                    const tot = Math.max(1, (m.white || 0) + (m.draws || 0) + (m.black || 0));
                    const wp = ((m.white || 0) / tot) * 100;
                    const dp = ((m.draws || 0) / tot) * 100;
                    const bp = ((m.black || 0) / tot) * 100;
                    return (
                      <div
                        key={m.uci}
                        className="px-3.5 py-2.5 hover:bg-white/[0.04] flex items-center gap-3 transition"
                      >
                        <button
                          type="button"
                          onClick={() => pushMove(m.uci.slice(0, 2), m.uci.slice(2, 4), m.uci[4])}
                          className="w-14 text-left font-mono font-bold text-sm text-white hover:text-emerald-300 shrink-0"
                        >
                          {m.san}
                        </button>
                        <span className="w-16 text-right font-mono text-xs text-slate-400 tabular-nums shrink-0">
                          {m.games.toLocaleString()}
                        </span>
                        <div className="flex-1 h-4 rounded overflow-hidden flex text-[9.5px] font-mono font-bold tabular-nums">
                          {wp > 0 && (
                            <div style={{ width: `${wp}%` }} className="bg-slate-200 text-slate-900 flex items-center justify-center overflow-hidden">
                              {wp >= 18 ? `${Math.round(wp)}%` : ''}
                            </div>
                          )}
                          {dp > 0 && (
                            <div style={{ width: `${dp}%` }} className="bg-slate-500 text-white flex items-center justify-center overflow-hidden">
                              {dp >= 18 ? `${Math.round(dp)}%` : ''}
                            </div>
                          )}
                          {bp > 0 && (
                            <div style={{ width: `${bp}%` }} className="bg-[#252a36] text-slate-200 flex items-center justify-center overflow-hidden">
                              {bp >= 18 ? `${Math.round(bp)}%` : ''}
                            </div>
                          )}
                        </div>
                        {m.perf_elo && (
                          <span className="hidden sm:inline w-14 text-right font-mono text-xs text-slate-300 tabular-nums">
                            {m.perf_elo}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleSaveMoveToRep(m.uci)}
                          title="Save this move into FSRS Repertoire"
                          className="p-1.5 rounded-md hover:bg-emerald-500/20 text-slate-400 hover:text-emerald-300 transition shrink-0"
                        >
                          <BookmarkPlus className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Game-Informed Repertoire Leak Radar Tab */
        <div className="px-3.5 sm:px-0 space-y-4">
          <div className="surface-2 rounded-2xl p-4 sm:p-5 border border-rose-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                <Zap className="w-4 h-4" /> Game-Informed Opening Training
                <InfoTooltip
                  title="Opening Leak Radar & Auto-Patch"
                  body="Scans your actual games (excluding AFK/abandoned games) to find recurring early positions where your score drops, then selects practical, human-aligned moves (Stockfish 19 × Maia-3) and saves them straight into your FSRS trainer."
                />
              </div>
              <h2 className="text-base sm:text-lg font-semibold mt-0.5">
                Auto-Detected Bleeding Opening Branches ({leaksData?.total_games_scanned || 0} games scanned)
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Instead of memorizing obscure GM sidelines, patch the exact move orders your real opponents play against you — ranked by expected Elo recovery.
              </p>
            </div>
            <button
              type="button"
              onClick={handleGenerateLeakDrills}
              disabled={generatingDrills || !leaksData?.leaks?.length}
              className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 shrink-0 transition"
            >
              <Sparkles className="w-4 h-4" />
              {generatingDrills ? 'Building Drills…' : 'Auto-Build Leak Patch'}
            </button>
          </div>

          {(leaksData?.leaks || []).length === 0 ? (
            <div className="surface-1 rounded-2xl p-8 text-center text-sm text-slate-400">
              No recurring opening leaks detected yet. Sync and analyze more games to reveal patterns in your opening results.
            </div>
          ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {(leaksData?.leaks || []).map((lk: any) => (
              <div key={lk.id} className="surface-1 rounded-xl p-4 space-y-2.5 border-l-2 border-l-rose-500">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono uppercase">
                        As {lk.color}
                      </span>
                      <span className="text-sm font-semibold text-white">{lk.opening}</span>
                    </div>
                    <div className="font-mono text-xs text-amber-300 mt-1">{lk.line_san}</div>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div className="text-sm font-bold text-rose-400">{lk.score_pct}% ({lk.net_elo >= 0 ? '+' : ''}{lk.net_elo} Elo)</div>
                    <div className="text-[10.5px] text-slate-400">{lk.games} games · perf {lk.perf_elo}</div>
                  </div>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{lk.plan}</p>
                <div className="flex items-center justify-between pt-1 text-[11px]">
                  <span className="text-emerald-300 font-mono">Est. recovery: +{lk.elo_recovery} Elo</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setBaseFen('');
                        setOrientation(lk.color);
                        setMoveUcis(lk.prefix_ucis);
                        setTab('explorer');
                      }}
                      className="px-2.5 py-1 rounded-md surface-2 hover:bg-white/10 text-slate-200 font-medium cursor-pointer"
                    >
                      Open in Explorer
                    </button>
                    {lk.sample_game_ids?.[0] && (
                      <button
                        type="button"
                        onClick={() => onOpenGame(lk.sample_game_ids[0])}
                        className="px-2.5 py-1 rounded-md surface-2 hover:bg-white/10 text-slate-300 cursor-pointer"
                      >
                        Sample Game
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
          )}

          {(leaksData?.strengths || []).length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5" /> Your Strongest Weapon Branches
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {(leaksData?.strengths || []).map((st: any) => (
                  <div key={st.id} className="surface-1 rounded-xl p-3 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-white truncate">
                        ({st.color[0].toUpperCase()}) {st.opening_family}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 truncate">{st.line_san}</div>
                    </div>
                    <span className="font-mono font-bold text-emerald-400 tabular-nums shrink-0">
                      {st.score_pct}% ({st.games}g)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function PracticalScores({ fen, moves, play }: { fen: string; moves: string[]; play: (uci: string) => void }) {
  const [elo, setElo] = useState(1600);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.practicalOpeningScores>>>();
  async function compare() {
    setBusy(true);
    setError('');
    try {
      const data = await api.practicalOpeningScores(fen, moves, elo);
      setResult(data);
      if (!data.scores.length) setError('No candidate moves available.');
    } catch {
      setError('Could not score these moves. Try again later.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="surface-1 rounded-xl p-3 space-y-2 text-xs">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <label className="text-slate-400">Opponent Elo
          <select className="ml-2 rounded-md surface-2 p-1 text-slate-200" value={elo} disabled={busy}
            onChange={e => { setElo(Number(e.target.value)); setResult(undefined); setError(''); }}>
            {[900, 1200, 1400, 1600, 1800, 2000, 2200, 2500].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={compare}
          className="px-3 py-1.5 rounded-lg border border-violet-400/30 bg-violet-500/10 text-violet-200">
          {busy ? 'Scoring replies…' : 'Compare practical scores'}
        </button>
      </div>
      {error && <p role="status">{error}</p>}
      {!!result?.scores.length && <>
        <p className="text-slate-400 text-[11px]">Estimated win chance for {fen.split(' ')[1] === 'w' ? 'White' : 'Black'} against Maia’s predicted replies. Unscored replies assume best defense.</p>
        <div className="grid grid-cols-3 text-right text-slate-400"><span className="text-left">Move</span><span>Best defense</span><span>Practical</span></div>
        {result.scores.map(s => (
          <button type="button" key={s.uci} onClick={() => play(s.uci)}
            className="w-full grid grid-cols-3 text-right py-1.5 border-t border-white/5 font-mono hover:bg-white/5">
            <strong className="text-left">{s.san}</strong><span>{s.sf_win_pct}%</span>
            <span className="text-emerald-300">{s.practical_win_pct}%</span>
            {s.opp_lure && <span className="col-span-3 text-left font-sans text-[11px] text-amber-300">
              Maia predicts {s.opp_lure.san} ({s.opp_lure.prob_pct}%) · costs opponent {s.opp_lure.cost_pct} points vs {s.opp_lure.best_reply_san}
            </span>}
          </button>
        ))}
      </>}
    </section>
  );
}
