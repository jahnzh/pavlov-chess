import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  Lightbulb,
  Loader2,
  RefreshCw,
  Swords,
  Target,
  Upload,
  XCircle,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api, type BankPuzzle, type PuzzleBankStats } from '../api/client';
import { ChessBoard, type BoardArrow, type RewardBurst } from './ChessBoard';
import type { BoardTheme } from '../types/chess';
import { soundEngine } from '../utils/sound';

interface MotifPuzzleBankProps {
  boardTheme: BoardTheme;
  initialTheme?: string;
  onSparPosition?: (fen: string, orientation: 'white' | 'black', label: string) => void;
  onCardAddedToFsrs?: () => void;
}

const RATING_PRESETS = [
  { id: 'auto', label: 'Auto-Match Elo', min: undefined, max: undefined, auto: true },
  { id: '800-1200', label: '800–1200', min: 800, max: 1200, auto: false },
  { id: '1200-1600', label: '1200–1600', min: 1200, max: 1600, auto: false },
  { id: '1600-2000', label: '1600–2000', min: 1600, max: 2000, auto: false },
  { id: '2000+', label: '2000+', min: 2000, max: 2800, auto: false },
];

export const MotifPuzzleBank: React.FC<MotifPuzzleBankProps> = ({
  boardTheme,
  initialTheme = '',
  onSparPosition,
  onCardAddedToFsrs,
}) => {
  const [stats, setStats] = useState<PuzzleBankStats | null>(null);
  const [selectedTheme, setSelectedTheme] = useState<string>(initialTheme);
  const [ratingPreset, setRatingPreset] = useState<string>('auto');
  const [puzzle, setPuzzle] = useState<BankPuzzle | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [displayFen, setDisplayFen] = useState<string>(new Chess().fen());
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [stepIdx, setStepIdx] = useState<number>(0); // index in solution_ucis (player moves are 0, 2, 4...)
  const [status, setStatus] = useState<'setup' | 'solving' | 'solved' | 'failed'>('solving');
  const [hadMiss, setHadMiss] = useState<boolean>(false);
  const [shakeKey, setShakeKey] = useState<number>(0);
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [solutionArrows, setSolutionArrows] = useState<BoardArrow[]>([]);
  const [rewardBurst, setRewardBurst] = useState<RewardBurst | null>(null);
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const [addedToFsrs, setAddedToFsrs] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [importNotice, setImportNotice] = useState<string>('');
  const startTimeRef = useRef<number>(Date.now());
  const pendingTimersRef = useRef<number[]>([]);

  const clearPendingTimers = useCallback(() => {
    for (const id of pendingTimersRef.current) {
      window.clearTimeout(id);
    }
    pendingTimersRef.current = [];
  }, []);

  useEffect(() => clearPendingTimers, [clearPendingTimers]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialTheme) setSelectedTheme(initialTheme);
  }, [initialTheme]);

  const loadStats = useCallback(async () => {
    try {
      const s = await api.getPuzzleBankStats();
      setStats(s);
    } catch {
      // ignore
    }
  }, []);

  const loadNextPuzzle = useCallback(
    async (themeOverride?: string, presetOverride?: string) => {
      setLoading(true);
      setHintSquare(null);
      setSolutionArrows([]);
      setAddedToFsrs(false);
      setHadMiss(false);
      setLastDelta(null);
      try {
        const th = themeOverride !== undefined ? themeOverride : selectedTheme;
        const prId = presetOverride !== undefined ? presetOverride : ratingPreset;
        const pr = RATING_PRESETS.find((p) => p.id === prId) || RATING_PRESETS[0];
        const res = await api.getNextBankPuzzles({
          theme: th,
          min_rating: pr.min,
          max_rating: pr.max,
          auto_match: pr.auto,
          count: 1,
        });
        const p = res.puzzles[0] || null;
        clearPendingTimers();
        setPuzzle(p);
        setStepIdx(0);
        if (p) {
          setStatus('setup');
          setDisplayFen(p.fen);
          setLastMove(null);
          // Animate opponent's setup move
          const tid = window.setTimeout(() => {
            setDisplayFen(p.fen_after_setup);
            if (p.setup_uci.length >= 4) {
              setLastMove([p.setup_uci.slice(0, 2), p.setup_uci.slice(2, 4)]);
            }
            setStatus('solving');
            startTimeRef.current = Date.now();
            soundEngine.playMove();
          }, 320);
          pendingTimersRef.current.push(tid);
        } else {
          setStatus('solving');
        }
      } catch {
        setPuzzle(null);
      } finally {
        setLoading(false);
      }
    },
    [selectedTheme, ratingPreset]
  );

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  useEffect(() => {
    loadNextPuzzle(selectedTheme, ratingPreset);
  }, [selectedTheme, ratingPreset]);

  const recordResult = async (p: BankPuzzle, solved: boolean) => {
    try {
      const res = await api.recordPuzzleBankAttempt(p.id, solved, Date.now() - startTimeRef.current);
      setLastDelta(res.rating_delta);
      setStats((prev) =>
        prev
          ? {
              ...prev,
              user_rating: res.new_rating,
              attempted_count: prev.attempted_count + 1,
              solved_count: prev.solved_count + (solved ? 1 : 0),
              accuracy_pct: Math.round(((prev.solved_count + (solved ? 1 : 0)) / (prev.attempted_count + 1)) * 1000) / 10,
            }
          : prev
      );
    } catch {
      // ignore
    }
  };

  const handleMove = (from: string, to: string, promotion?: string): boolean => {
    if (!puzzle || (status !== 'solving' && status !== 'failed')) return false;
    const expectedUci = puzzle.solution_ucis[stepIdx];
    if (!expectedUci) return false;

    const c = new Chess(displayFen);
    let mv: any = null;
    try {
      mv = c.move({ from, to, promotion: promotion || 'q' });
    } catch {
      return false;
    }
    if (!mv) return false;
    const playedUci = `${mv.from}${mv.to}${mv.promotion || ''}`;

    const isExact = playedUci === expectedUci;
    const isAltMate = c.isCheckmate();

    if (isExact || isAltMate) {
      setDisplayFen(c.fen());
      setLastMove([mv.from, mv.to]);
      setHintSquare(null);
      setSolutionArrows([]);
      soundEngine.playMove();

      const nextOppIdx = stepIdx + 1;
      if (isAltMate || nextOppIdx >= puzzle.solution_ucis.length) {
        // Puzzle complete!
        setStatus('solved');
        soundEngine.playMastery();
        setRewardBurst({
          id: Date.now(),
          square: mv.to,
          kind: hadMiss ? 'success' : 'breakthrough',
          arm: 'harmonic_combo',
          intensity: 0.75,
          particleBudget: 18,
          badge: hadMiss ? 'Solved' : 'Clean!',
        });
        if (!hadMiss) {
          recordResult(puzzle, true);
        }
        return true;
      }

      // Play opponent reply automatically
      const oppUci = puzzle.solution_ucis[nextOppIdx];
      const tid = window.setTimeout(() => {
        const c2 = new Chess(c.fen());
        try {
          const omv = c2.move({
            from: oppUci.slice(0, 2),
            to: oppUci.slice(2, 4),
            promotion: oppUci[4] || 'q',
          });
          if (omv) {
            setDisplayFen(c2.fen());
            setLastMove([omv.from, omv.to]);
            setStepIdx(nextOppIdx + 1);
            soundEngine.playMove();
          }
        } catch {
          setStatus('solved');
        }
      }, 280);
      pendingTimersRef.current.push(tid);
      return true;
    } else {
      // Wrong move
      setShakeKey((k) => k + 1);
      soundEngine.playWrong();
      if (!hadMiss) {
        setHadMiss(true);
        setStatus('failed');
        recordResult(puzzle, false);
      }
      return false;
    }
  };

  const handleHint = () => {
    if (!puzzle) return;
    const u = puzzle.solution_ucis[stepIdx];
    if (u && u.length >= 4) {
      setHintSquare(u.slice(0, 2));
    }
  };

  const handleShowSolution = () => {
    if (!puzzle) return;
    const u = puzzle.solution_ucis[stepIdx];
    if (u && u.length >= 4) {
      setSolutionArrows([{ from: u.slice(0, 2), to: u.slice(2, 4), color: '#10b981', width: 'thick' }]);
    }
    if (!hadMiss) {
      setHadMiss(true);
      setStatus('failed');
      recordResult(puzzle, false);
    }
  };

  const handleAddToFsrs = async () => {
    if (!puzzle || addedToFsrs) return;
    try {
      await api.addBankPuzzleToFsrs(puzzle.id);
      setAddedToFsrs(true);
      onCardAddedToFsrs?.();
    } catch {
      // ignore
    }
  };

  const handleStreamImportLichess = async (count: number) => {
    setImporting(true);
    setImportNotice(`Streaming ${count.toLocaleString()} high-rated Lichess CC0 puzzles…`);
    try {
      const res = await api.importLichessPuzzles({
        max_puzzles: count,
        min_rating: 800,
        max_rating: 2500,
        min_popularity: 75,
      });
      setImportNotice(`Imported ${res.imported.toLocaleString()} puzzles! Bank now has ${res.total_in_bank.toLocaleString()} puzzles.`);
      await loadStats();
      await loadNextPuzzle();
    } catch (e: any) {
      setImportNotice(`Import failed: ${e?.message || 'network error'}`);
    } finally {
      setImporting(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportNotice(`Importing ${file.name}…`);
    try {
      const res = await api.importPuzzleCsv(file, 30000);
      setImportNotice(`Imported ${res.imported.toLocaleString()} puzzles! Bank total: ${res.total_in_bank.toLocaleString()}.`);
      await loadStats();
      await loadNextPuzzle();
    } catch (err: any) {
      setImportNotice(`CSV import failed: ${err?.message || 'error'}`);
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  const topThemes = useMemo(() => (stats?.themes || []).slice(0, 14), [stats]);

  return (
    <div className="space-y-4">
      {/* Top Stats & Importer Bar */}
      <div className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Puzzle Bank</div>
            <div className="text-lg font-bold text-zinc-100 font-mono">
              {(stats?.total_puzzles || 0).toLocaleString()}{' '}
              <span className="text-xs font-normal text-zinc-400">puzzles</span>
            </div>
          </div>
          <div className="h-8 w-px bg-zinc-800" />
          <div>
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Bank Elo</div>
            <div className="text-lg font-bold text-emerald-300 font-mono flex items-center gap-1.5">
              {stats?.user_rating ?? 1500}
              {lastDelta !== null && (
                <span className={`text-xs ${lastDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {lastDelta >= 0 ? `+${lastDelta}` : lastDelta}
                </span>
              )}
            </div>
          </div>
          <div className="h-8 w-px bg-zinc-800" />
          <div>
            <div className="text-[11px] uppercase tracking-wider text-zinc-500">Accuracy</div>
            <div className="text-sm font-semibold text-zinc-200 font-mono">
              {stats?.attempted_count ? `${stats.accuracy_pct}% (${stats.solved_count}/${stats.attempted_count})` : '—'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleStreamImportLichess(12000)}
            disabled={importing}
            className="px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 disabled:opacity-50 text-indigo-200 text-xs font-medium flex items-center gap-1.5"
            title="Stream 12,000 popular CC0 puzzles directly from database.lichess.org"
          >
            {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudDownload className="w-3.5 h-3.5" />}
            {(stats?.total_puzzles || 0) < 500 ? 'Download 12k Lichess Puzzles' : 'Fetch +12k More'}
          </button>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={importing}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5" /> Import CSV
          </button>
          <input ref={fileInputRef} type="file" accept=".csv,.txt" onChange={handleCsvUpload} className="hidden" />
        </div>
      </div>

      {importNotice && (
        <div className="px-3.5 py-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-xs text-indigo-200 flex items-center justify-between">
          <span>{importNotice}</span>
          <button onClick={() => setImportNotice('')} className="text-zinc-400 hover:text-zinc-200 text-xs">
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="p-3.5 rounded-2xl bg-zinc-900/60 border border-zinc-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-emerald-400" />
            <span className="text-xs font-semibold text-zinc-200">Motif Filter</span>
            <select
              value={selectedTheme}
              onChange={(e) => setSelectedTheme(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200"
            >
              <option value="">All Motifs ({(stats?.total_puzzles || 0).toLocaleString()})</option>
              {(stats?.themes || []).map((t) => (
                <option key={t.theme} value={t.theme}>
                  {t.label} ({t.count.toLocaleString()})
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-1">
            {RATING_PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => setRatingPreset(p.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border ${
                  ratingPreset === p.id
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {topThemes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setSelectedTheme('')}
              className={`px-2 py-0.5 rounded-full text-[11px] border ${
                !selectedTheme
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              All
            </button>
            {topThemes.map((t) => (
              <button
                key={t.theme}
                onClick={() => setSelectedTheme(t.theme)}
                className={`px-2 py-0.5 rounded-full text-[11px] border ${
                  selectedTheme === t.theme
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {t.label} <span className="opacity-60">{t.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Puzzle Board & Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7">
          {loading ? (
            <div className="aspect-square rounded-2xl bg-zinc-900/60 border border-zinc-800 flex items-center justify-center text-zinc-400 text-sm gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-400" /> Loading tactic…
            </div>
          ) : puzzle ? (
            <ChessBoard
              fen={displayFen}
              orientation={puzzle.player_color}
              theme={boardTheme}
              interactive={status === 'solving' || status === 'failed'}
              onMove={handleMove}
              lastMove={lastMove}
              arrows={solutionArrows}
              shakeKey={shakeKey}
              originHintSquare={hintSquare}
              rewardBurst={rewardBurst}
            />
          ) : (
            <div className="aspect-square rounded-2xl bg-zinc-900/60 border border-zinc-800 flex flex-col items-center justify-center text-zinc-400 text-sm gap-3 p-6 text-center">
              <p>No puzzles found for this filter.</p>
              <button
                onClick={() => handleStreamImportLichess(12000)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                Download 12,000 Lichess Puzzles
              </button>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-4">
          {puzzle && (
            <div className="p-4 rounded-2xl bg-zinc-900/70 border border-zinc-800 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-bold text-zinc-100 capitalize">
                    {puzzle.player_color} to move
                  </div>
                  <div className="text-xs text-zinc-400">
                    Puzzle Elo: <span className="font-mono text-zinc-200">{puzzle.rating}</span>
                    {puzzle.setup_san && (
                      <>
                        {' '}
                        · Opponent played <span className="font-mono text-amber-300">{puzzle.setup_san}</span>
                      </>
                    )}
                  </div>
                </div>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-800 text-zinc-400">
                  #{puzzle.id}
                </span>
              </div>

              {/* Status Banner */}
              {status === 'solved' && (
                <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <div>
                    <div className="font-semibold">Tactic Solved!</div>
                    <div className="text-[11px] opacity-80">
                      {hadMiss ? 'Solved after retry.' : 'Clean first-try solve!'}
                    </div>
                  </div>
                </div>
              )}
              {status === 'failed' && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                  <XCircle className="w-4 h-4 shrink-0" />
                  <div>
                    <div className="font-semibold">Not quite — keep looking!</div>
                    <div className="text-[11px] opacity-80">Try another move, use a hint, or add this tactic to FSRS.</div>
                  </div>
                </div>
              )}

              {/* Theme tags (revealed after solve/fail or if filtered) */}
              <div className="space-y-1.5">
                <div className="text-[11px] uppercase tracking-wider text-zinc-500">Motif Tags</div>
                <div className="flex flex-wrap gap-1.5">
                  {status === 'solved' || status === 'failed' ? (
                    puzzle.theme_labels.map((lbl) => (
                      <span
                        key={lbl}
                        className="px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 text-[11px] border border-zinc-700"
                      >
                        {lbl}
                      </span>
                    ))
                  ) : (
                    <span className="text-xs text-zinc-500 italic">
                      {selectedTheme
                        ? `Filtered: ${(stats?.themes || []).find((t) => t.theme === selectedTheme)?.label || selectedTheme} (other tags hidden until solved)`
                        : 'Hidden while solving so you spot the pattern yourself'}
                    </span>
                  )}
                </div>
              </div>

              {/* Controls */}
              <div className="flex flex-wrap gap-2 pt-1">
                {status !== 'solved' && (
                  <>
                    <button
                      onClick={handleHint}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-medium flex items-center gap-1.5"
                    >
                      <Lightbulb className="w-3.5 h-3.5" /> Hint
                    </button>
                    <button
                      onClick={handleShowSolution}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium"
                    >
                      Show Move
                    </button>
                  </>
                )}
                <button
                  onClick={() => loadNextPuzzle()}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 ml-auto"
                >
                  {status === 'solved' ? 'Next Puzzle' : 'Skip'} <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Bridge to FSRS & Maia Sparring */}
              <div className="pt-3 border-t border-zinc-800 flex flex-wrap gap-2">
                <button
                  onClick={handleAddToFsrs}
                  disabled={addedToFsrs}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-zinc-200 text-xs font-medium flex items-center gap-1.5"
                >
                  {addedToFsrs ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                  {addedToFsrs ? 'Added to Review Queue' : 'Add to Review Queue'}
                </button>
                {onSparPosition && (
                  <button
                    onClick={() =>
                      onSparPosition(puzzle.fen_after_setup, puzzle.player_color, `Puzzle #${puzzle.id} (${puzzle.rating})`)
                    }
                    className="px-3 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-200 text-xs font-medium flex items-center gap-1.5"
                  >
                    <Swords className="w-3.5 h-3.5" /> Spar vs. Maia
                  </button>
                )}
                {puzzle.game_url && (
                  <a
                    href={puzzle.game_url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 text-xs flex items-center gap-1 ml-auto"
                  >
                    Source <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
