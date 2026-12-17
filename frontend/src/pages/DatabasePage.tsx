import React, { useEffect, useState } from 'react';
import { Cpu, FileUp, Filter, Search, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import type { GameSummaryItem } from '../types/chess';

interface DatabasePageProps {
  onOpenGame: (gameId: string) => void;
  refreshTick: number;
}

export const DatabasePage: React.FC<DatabasePageProps> = ({ onOpenGame, refreshTick }) => {
  const [games, setGames] = useState<GameSummaryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(80);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [color, setColor] = useState('');
  const [result, setResult] = useState('');
  const [fenFilter, setFenFilter] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [pgnInput, setPgnInput] = useState('');
  const [focusPlayer, setFocusPlayer] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [statusIsError, setStatusIsError] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [importing, setImporting] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = async (targetLimit = limit) => {
    setLoading(true);
    try {
      const res = await api.listGames({
        search,
        source,
        color,
        result,
        fen: fenFilter,
        limit: targetLimit,
      });
      setGames(res.games);
      setTotal(res.total);
      setLoadError('');
    } catch (e: any) {
      setLoadError(e?.message || 'Could not load games.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLimit(80);
    const t = setTimeout(() => load(80), 150);
    return () => clearTimeout(t);
  }, [search, source, color, result, fenFilter, refreshTick]);

  const handleImport = async () => {
    if (!pgnInput.trim() || importing) return;
    setImporting(true);
    try {
      const res = await api.importPgn(pgnInput, focusPlayer, true);
      setStatusMsg(`Imported ${res.imported} game(s) and queued for Stockfish + Maia-3 analysis.`);
      setStatusIsError(false);
      setPgnInput('');
      setShowImport(false);
      load();
    } catch (e: any) {
      setStatusMsg(e.message || 'Import failed');
      setStatusIsError(true);
    } finally {
      setImporting(false);
    }
  };

  const handlePgnFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPgnInput(reader.result);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleBatchAnalyze = async () => {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.analyzeBatch(10);
      setStatusMsg(
        res.queued > 0
          ? `Queued ${res.queued} games for background analysis!`
          : 'All recent user games are already analyzed.'
      );
      setStatusIsError(false);
      load();
    } catch (e: any) {
      setStatusMsg(e?.message || 'Failed to queue batch analysis.');
      setStatusIsError(true);
    } finally {
      setBatchBusy(false);
    }
  };

  const hasFilters = Boolean(search || source || color || result || fenFilter);
  const clearFilters = () => {
    setSearch('');
    setSource('');
    setColor('');
    setResult('');
    setFenFilter('');
  };

  return (
    <div className="px-4 sm:px-8 pt-6 sm:pt-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Games</h1>
          <span className="text-sm font-mono text-slate-500 tabular-nums">
            {total.toLocaleString()}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleBatchAnalyze}
            disabled={batchBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl surface-1 hover:bg-white/[0.06] text-sm font-medium text-emerald-300 transition cursor-pointer disabled:opacity-50"
          >
            <Cpu className="w-4 h-4" /> {batchBusy ? 'Queuing…' : 'Analyze 10'}
          </button>
          <button
            type="button"
            onClick={() => setShowImport((s) => !s)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition cursor-pointer"
          >
            <FileUp className="w-4 h-4" /> Import PGN
          </button>
        </div>
      </div>

      {loadError && (
        <div className="surface-2 rounded-xl px-4 py-3 text-sm text-rose-300 border border-rose-500/30 flex justify-between items-center gap-3">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => load()}
            className="px-3 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {statusMsg && (
        <div
          className={`surface-2 rounded-xl px-4 py-3 text-sm border flex justify-between items-center ${
            statusIsError
              ? 'text-rose-300 border-rose-500/30'
              : 'text-emerald-300 border-emerald-500/25'
          }`}
        >
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg('')} className="text-slate-400 hover:text-white cursor-pointer">✕</button>
        </div>
      )}

      {showImport && (
        <div className="surface-1 rounded-2xl p-5 space-y-3 border border-emerald-500/25">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-300">Import PGN</div>
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg surface-2 hover:bg-white/[0.06] text-xs text-slate-300 cursor-pointer">
              <FileUp className="w-3.5 h-3.5 text-emerald-400" />
              Upload .pgn file
              <input type="file" accept=".pgn,text/plain" onChange={handlePgnFile} className="hidden" />
            </label>
          </div>
          <input
            type="text"
            value={focusPlayer}
            onChange={(e) => setFocusPlayer(e.target.value)}
            placeholder="Your player name in the PGN (optional)"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#0d1017] border border-white/10 text-sm text-white"
          />
          <textarea
            rows={5}
            value={pgnInput}
            onChange={(e) => setPgnInput(e.target.value)}
            placeholder="Paste one or multiple PGN games here…"
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#0d1017] border border-white/10 text-sm font-mono text-slate-200"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowImport(false)} className="px-3.5 py-2 text-sm text-slate-400 hover:text-white cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={importing || !pgnInput.trim()}
              className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-semibold text-sm cursor-pointer disabled:opacity-50"
            >
              {importing ? 'Importing…' : 'Import & Analyze'}
            </button>
          </div>
        </div>
      )}

      {/* Clean Filter Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search player, opening, or ECO…"
            className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-[#12151c] border border-white/[0.08] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/50"
          />
        </div>
        <select
          value={source}
          onChange={(e) => setSource(e.target.value)}
          className="px-3 py-2.5 rounded-xl bg-[#12151c] border border-white/[0.08] text-sm text-slate-200"
        >
          <option value="">All Sources</option>
          <option value="lichess">Lichess</option>
          <option value="chesscom">Chess.com</option>
          <option value="pgn">PGN Imports</option>
          <option value="master">Master Reference DB</option>
        </select>
        <div className="grid grid-cols-2 gap-2">
          <select
            value={color}
            onChange={(e) => setColor(e.target.value)}
            className="px-3 py-2.5 rounded-xl bg-[#12151c] border border-white/[0.08] text-sm text-slate-200"
          >
            <option value="">Color</option>
            <option value="white">White</option>
            <option value="black">Black</option>
          </select>
          <select
            value={result}
            onChange={(e) => setResult(e.target.value)}
            className="px-3 py-2.5 rounded-xl bg-[#12151c] border border-white/[0.08] text-sm text-slate-200"
          >
            <option value="">Result</option>
            <option value="win">Win</option>
            <option value="loss">Loss</option>
            <option value="draw">Draw</option>
          </select>
        </div>
        <div className="relative">
          <Filter className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-3" />
          <input
            type="text"
            value={fenFilter}
            onChange={(e) => setFenFilter(e.target.value)}
            placeholder="FEN filter…"
            className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#12151c] border border-white/[0.08] text-sm font-mono text-slate-200 placeholder:text-slate-500"
          />
        </div>
      </div>

      {/* Clean Hairline Games List */}
      <div>
        {loading && games.length === 0 ? (
          <div className="text-sm text-slate-400 py-8 text-center">Loading games…</div>
        ) : games.length === 0 ? (
          <div className="surface-1 rounded-2xl p-8 text-center text-sm text-slate-400 space-y-3">
            <div>No games match these filters.</div>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="px-3.5 py-1.5 rounded-lg surface-2 hover:bg-white/[0.08] text-xs font-medium text-emerald-300 cursor-pointer"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <>
          <div className="border-t border-white/[0.07] divide-y divide-white/[0.06]">
            {games.map((g) => {
              const resBar =
                g.focus_result === 'win'
                  ? 'bg-emerald-400'
                  : g.focus_result === 'loss'
                    ? 'bg-rose-400'
                    : 'bg-slate-500';
              const resColor =
                g.focus_result === 'win'
                  ? 'text-emerald-400'
                  : g.focus_result === 'loss'
                    ? 'text-rose-400'
                    : 'text-slate-400';
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onOpenGame(g.id)}
                  className="w-full py-3.5 px-3 -mx-3 rounded-xl hover:bg-white/[0.035] text-left flex items-center justify-between gap-4 transition cursor-pointer"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className={`w-1 h-9 rounded-full shrink-0 ${resBar}`} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap text-[15px] font-medium text-white">
                        <span>
                          {g.white} <span className="text-slate-500 font-mono text-xs">{g.white_elo}</span>
                        </span>
                        <span className="text-slate-500 font-normal text-xs">vs</span>
                        <span>
                          {g.black} <span className="text-slate-500 font-mono text-xs">{g.black_elo}</span>
                        </span>
                        {g.source === 'master' && (
                          <span className="text-[11px] font-mono text-amber-300/80">Master</span>
                        )}
                      </div>
                      <div className="text-sm text-slate-400 truncate mt-0.5">
                        {g.opening_name} · {g.time_control} · {new Date(g.played_at).toLocaleDateString()}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0 font-mono tabular-nums">
                    {g.analysis_status === 'done' && g.mean_acc !== undefined ? (
                      <span className="text-sm font-semibold text-emerald-300 flex items-center gap-1">
                        <Sparkles className="w-3.5 h-3.5 opacity-75" />
                        {Math.round(g.mean_acc)}%
                      </span>
                    ) : g.analysis_status === 'pending' || g.analysis_status === 'running' ? (
                      <span className="text-xs text-amber-300">Analyzing…</span>
                    ) : null}
                    <span className={`text-sm font-bold w-10 text-right ${resColor}`}>{g.result}</span>
                  </div>
                </button>
              );
            })}
          </div>
          {games.length < total && (
            <div className="pt-4 flex flex-col items-center gap-2">
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                Showing {games.length.toLocaleString()} of {total.toLocaleString()} games
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  const next = limit + 80;
                  setLimit(next);
                  load(next);
                }}
                className="px-4 py-2 rounded-xl surface-1 hover:bg-white/[0.06] text-sm font-medium text-slate-200 cursor-pointer disabled:opacity-50"
              >
                {loading ? 'Loading…' : 'Load More Games'}
              </button>
            </div>
          )}
          </>
        )}
      </div>
    </div>
  );
};
