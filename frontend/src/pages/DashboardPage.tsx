import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  RefreshCw,
  Sparkles,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import { MoveBadgeCircle } from '../components/ChessBoard';
import { MiniBoard } from '../components/MiniBoard';
import { WinSparkline } from '../components/WinSparkline';
import type { BoardTheme, GameDetail, LearnerProfile, MoveCountsMap } from '../types/chess';
import type { MoveClassification } from '../utils/moveClassify';
import type { NavTab } from '../components/Layout';

const MoveCountsStrip: React.FC<{ counts?: MoveCountsMap }> = ({ counts }) => {
  if (!counts) return null;
  const goodTotal = (counts.excellent || 0) + (counts.good || 0);
  const rawItems: Array<{ kind: MoveClassification; count: number; title: string }> = [
    { kind: 'brilliant', count: counts.brilliant || 0, title: `${counts.brilliant || 0} Brilliant` },
    { kind: 'great', count: counts.great || 0, title: `${counts.great || 0} Great` },
    { kind: 'best', count: counts.best || 0, title: `${counts.best || 0} Best` },
    {
      kind: 'excellent',
      count: goodTotal,
      title: `${counts.excellent || 0} Excellent · ${counts.good || 0} Good`,
    },
    { kind: 'book', count: counts.book || 0, title: `${counts.book || 0} Book` },
    { kind: 'inaccuracy', count: counts.inaccuracy || 0, title: `${counts.inaccuracy || 0} Inaccuracies` },
    { kind: 'mistake', count: counts.mistake || 0, title: `${counts.mistake || 0} Mistakes` },
    { kind: 'miss', count: counts.miss || 0, title: `${counts.miss || 0} Missed Wins` },
    { kind: 'blunder', count: counts.blunder || 0, title: `${counts.blunder || 0} Blunders` },
  ];
  const items = rawItems.filter((x) => x.count > 0);
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      {items.map((it) => (
        <span
          key={it.kind}
          title={it.title}
          className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-slate-300"
        >
          <MoveBadgeCircle kind={it.kind} size="xs" />
          <span>{it.count}</span>
        </span>
      ))}
    </div>
  );
};

interface DashboardPageProps {
  profile: LearnerProfile | null;
  boardTheme?: BoardTheme;
  trophyStats?: { unlocked: number; total: number } | null;
  onOpenGame: (gameId: string) => void;
  onNavigate: (tab: NavTab) => void;
  onOpenGuide?: () => void;
  refreshTick: number;
  onGlobalRefresh: () => void;
}

function formatMoveShort(moveNum: number, color: 'white' | 'black', san: string): string {
  return `${moveNum}${color === 'black' ? '…' : '.'}${san}`;
}

function shortOpening(name?: string | null, family?: string | null): string {
  const raw = (name || family || 'Standard Game').trim();
  if (raw.length <= 34) return raw;
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 4 && colonIdx <= 32) return raw.slice(0, colonIdx);
  return `${raw.slice(0, 32)}…`;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  profile,
  boardTheme = 'walnut',
  onOpenGame,
  onNavigate,
  refreshTick,
  onGlobalRefresh,
}) => {
  const [briefings, setBriefings] = useState<GameDetail[]>([]);
  const [briefingFilter, setBriefingFilter] = useState<'all' | 'unread'>('all');
  const [markingRead, setMarkingRead] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [accounts, setAccounts] = useState<Array<Record<string, any>>>([]);
  const [queueCounts, setQueueCounts] = useState({ due_puzzles: 0, due_openings: 0, due_total: 0, total_cards: 0 });
  const [quickPlat, setQuickPlat] = useState<'lichess' | 'chesscom'>('lichess');
  const [quickUser, setQuickUser] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgIsError, setMsgIsError] = useState(false);
  const [loadError, setLoadError] = useState('');

  const load = async () => {
    try {
      const [b, a, q] = await Promise.all([
        api.getBriefings(8),
        api.listAccounts(),
        api.getQueue('all', '', false),
      ]);
      setBriefings(b.briefings);
      setPendingCount(b.pending_analysis_count);
      setAccounts(a.accounts);
      setQueueCounts(q.counts);
      setLoadError('');
    } catch (err: any) {
      setLoadError(err?.message || 'Could not reach the server. Check your connection and retry.');
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  useEffect(() => {
    if (pendingCount <= 0) return;
    const id = window.setInterval(() => {
      load();
    }, 5000);
    return () => window.clearInterval(id);
  }, [pendingCount]);

  const handleQuickConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickUser.trim()) return;
    setConnecting(true);
    setMsg('');
    setMsgIsError(false);
    try {
      const res = await api.addAccount({
        platform: quickPlat,
        username: quickUser.trim(),
        initial_max_games: 0,
      });
      setMsg(
        res.background_sync || res.sync_result?.background
          ? `Connected ${quickUser.trim()} — syncing your games and analyzing the newest ones now.`
          : `Synced ${res.sync_result?.inserted ?? 0} games for ${quickUser.trim()}.`
      );
      setMsgIsError(false);
      setQuickUser('');
      await load();
      onGlobalRefresh();
    } catch (err: any) {
      setMsg(err.message || 'Sync failed');
      setMsgIsError(true);
    } finally {
      setConnecting(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    setMsg('');
    setMsgIsError(false);
    try {
      let tot = 0;
      for (const acc of accounts) {
        const res = await api.syncAccountNow(acc.id, 40);
        tot += res.inserted || 0;
      }
      setMsg(tot > 0 ? `Synced ${tot} new game${tot === 1 ? '' : 's'} — analysis queued.` : 'Up to date.');
      setMsgIsError(false);
      await load();
      onGlobalRefresh();
    } catch (err: any) {
      setMsg(err.message || 'Sync error');
      setMsgIsError(true);
    } finally {
      setSyncingAll(false);
    }
  };

  const handleOpenBriefing = (g: GameDetail) => {
    if (!g.briefing_seen) {
      setBriefings((prev) => prev.map((b) => (b.id === g.id ? { ...b, briefing_seen: 1 } : b)));
      api.markBriefingSeen(g.id).then(() => onGlobalRefresh()).catch(() => {});
    }
    onOpenGame(g.id);
  };

  const handleMarkAllRead = async () => {
    setMarkingRead(true);
    try {
      await api.markAllBriefingsSeen();
      setBriefings((prev) => prev.map((b) => ({ ...b, briefing_seen: 1 })));
      setBriefingFilter('all');
      onGlobalRefresh();
    } finally {
      setMarkingRead(false);
    }
  };

  const cutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const activeWeekCount = (profile?.active_days || []).filter((d) => {
    const t = Date.parse(String(d));
    return Number.isFinite(t) && t >= cutoffMs;
  }).length;
  const goalDays = profile?.weekly_goal_days || 4;
  const prog = profile?.progress;

  const unreadCount = briefings.filter((b) => !b.briefing_seen).length;
  const visibleBriefings =
    briefingFilter === 'unread' && unreadCount > 0
      ? briefings.filter((b) => !b.briefing_seen)
      : briefings;

  // Featured game for the Board-First Spotlight: prefer newest game with a real spotlight board
  const spotlightGame = visibleBriefings.find((b) => b.spotlight?.fen) || briefings.find((b) => b.spotlight?.fen) || null;
  const sp = spotlightGame?.spotlight || null;
  const spSummary = spotlightGame?.summary || {};
  const spOpp = spotlightGame
    ? spotlightGame.focus_color === 'white'
      ? spotlightGame.black
      : spotlightGame.white
    : '';
  const spStandout = spSummary.standout_moves?.[0];
  const spBlindspotsCount = spSummary.personal_blindspots_count ?? 0;

  // Build arrows + square tints for the Spotlight mini-board
  const spotlightArrows: Array<{ from: string; to: string; color: string; opacity?: number }> = [];
  const spotlightSquares: Record<string, string> = {};
  if (sp) {
    if (sp.kind === 'blindspot') {
      if (sp.uci && sp.uci.length >= 4) {
        const f = sp.uci.slice(0, 2);
        const t = sp.uci.slice(2, 4);
        spotlightArrows.push({ from: f, to: t, color: '#f43f5e', opacity: 0.72 });
        spotlightSquares[t] = 'rgba(244, 63, 94, 0.30)';
      }
      if (sp.best_uci && sp.best_uci.length >= 4) {
        const bf = sp.best_uci.slice(0, 2);
        const bt = sp.best_uci.slice(2, 4);
        spotlightArrows.push({ from: bf, to: bt, color: '#10b981', opacity: 0.95 });
        spotlightSquares[bf] = 'rgba(16, 185, 129, 0.32)';
        spotlightSquares[bt] = 'rgba(16, 185, 129, 0.35)';
      }
    } else if (sp.uci && sp.uci.length >= 4) {
      const f = sp.uci.slice(0, 2);
      const t = sp.uci.slice(2, 4);
      const col = sp.symbol === '!!' ? '#22d3ee' : '#10b981';
      spotlightArrows.push({ from: f, to: t, color: col, opacity: 0.95 });
      spotlightSquares[f] = sp.symbol === '!!' ? 'rgba(34, 211, 238, 0.28)' : 'rgba(16, 185, 129, 0.28)';
      spotlightSquares[t] = sp.symbol === '!!' ? 'rgba(34, 211, 238, 0.36)' : 'rgba(16, 185, 129, 0.34)';
    }
  }

  return (
    <div className="px-4 sm:px-8 pt-6 sm:pt-8 space-y-8">
      {/* Quiet Top Header */}
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Home</h1>
        <div className="flex items-center gap-2.5">
          {pendingCount > 0 && (
            <span className="text-sm text-emerald-300 font-mono tabular-nums flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Analyzing {pendingCount}…
            </span>
          )}
          {accounts.length > 0 && (
            <button
              type="button"
              onClick={handleSyncAll}
              disabled={syncingAll}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl surface-1 hover:bg-white/[0.06] text-sm font-medium text-slate-200 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${syncingAll ? 'animate-spin text-emerald-400' : 'text-slate-400'}`} />
              {syncingAll ? 'Syncing…' : 'Sync'}
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="surface-2 rounded-xl px-4 py-3 text-sm text-rose-300 border border-rose-500/30 flex items-center justify-between gap-3">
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

      {msg && (
        <div
          className={`surface-2 rounded-xl px-4 py-3 text-sm border flex items-center justify-between gap-3 ${
            msgIsError
              ? 'text-rose-300 border-rose-500/30'
              : 'text-emerald-200 border-emerald-500/25'
          }`}
        >
          <span>{msg}</span>
          <button type="button" onClick={() => setMsg('')} className="text-slate-400 hover:text-white cursor-pointer">
            ✕
          </button>
        </div>
      )}

      {/* First-Run Connect Card (only shown when no accounts linked) */}
      {accounts.length === 0 && (
        <div className="surface-1 rounded-2xl p-6 border border-emerald-500/25 space-y-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
              <Zap className="w-4 h-4" /> Connect Account
            </div>
            <h2 className="text-xl font-semibold text-white">Link Lichess or Chess.com</h2>
            <p className="text-[15px] text-slate-400 max-w-xl leading-relaxed">
              Pavlov automatically syncs new games, finds your blindspots, and turns them into daily drills.
            </p>
          </div>
          <form onSubmit={handleQuickConnect} className="flex flex-col sm:flex-row gap-2.5 max-w-2xl">
            <div className="flex rounded-xl overflow-hidden border border-white/10 bg-[#0d1017] shrink-0">
              {(['lichess', 'chesscom'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setQuickPlat(p)}
                  className={`px-4 py-2.5 text-sm font-semibold transition cursor-pointer ${
                    quickPlat === p ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {p === 'lichess' ? 'Lichess' : 'Chess.com'}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={quickUser}
              onChange={(e) => setQuickUser(e.target.value)}
              placeholder={quickPlat === 'lichess' ? 'Lichess username' : 'Chess.com username'}
              className="flex-1 px-4 py-2.5 rounded-xl bg-[#0d1017] border border-white/10 text-[15px] text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
            />
            <button
              type="submit"
              disabled={connecting || !quickUser.trim()}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-sm transition cursor-pointer"
            >
              {connecting ? 'Connecting…' : 'Connect'}
            </button>
          </form>
        </div>
      )}

      {/* Hero Row: Board-First Spotlight + Compact Training Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Board-First Spotlight */}
        {spotlightGame && sp ? (
          <div
            onClick={() => handleOpenBriefing(spotlightGame)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && handleOpenBriefing(spotlightGame)}
            className="lg:col-span-7 surface-1 hover:bg-[#161a24] rounded-2xl p-5 sm:p-6 border border-white/[0.08] hover:border-white/[0.15] transition cursor-pointer group flex flex-col sm:flex-row items-start sm:items-center gap-5 sm:gap-6"
          >
            <MiniBoard
              fen={sp.fen}
              orientation={spotlightGame.focus_color || 'white'}
              theme={boardTheme}
              arrows={spotlightArrows}
              highlightSquares={spotlightSquares}
              className="w-36 sm:w-44"
            />

            <div className="min-w-0 flex-1 space-y-2.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`text-xs font-semibold uppercase tracking-wider ${
                    sp.kind === 'blindspot'
                      ? 'text-rose-300'
                      : sp.symbol === '!!'
                        ? 'text-cyan-300'
                        : 'text-emerald-300'
                  }`}
                >
                  {sp.kind === 'blindspot' ? 'Latest Turning Point' : sp.label} · vs {spOpp}
                </span>
              </div>

              <h2 className="text-xl sm:text-[22px] font-semibold tracking-tight text-white leading-snug">
                {sp.kind === 'blindspot' && sp.best_san
                  ? `Missed ${formatMoveShort(sp.move_number, sp.color, sp.best_san)}`
                  : sp.kind === 'standout'
                    ? `Found ${formatMoveShort(sp.move_number, sp.color, sp.san)}${sp.symbol}`
                    : `${shortOpening(spotlightGame.opening_name, spotlightGame.opening_family)}`}
              </h2>

              <p className="text-[15px] text-slate-300 leading-relaxed">
                {sp.kind === 'blindspot' ? (
                  <>
                    You played{' '}
                    <span className="font-mono font-semibold text-rose-300">{sp.san}</span>
                    {sp.best_san ? (
                      <>
                        {' '}instead of{' '}
                        <span className="font-mono font-semibold text-emerald-300">{sp.best_san}</span>
                      </>
                    ) : null}
                    {sp.delta_win >= 5 ? ` (−${Math.round(sp.delta_win)}% win chance).` : '.'}
                  </>
                ) : (
                  <>
                    {spotlightGame.summary?.standout_moves?.[0]?.reason ||
                      `${Math.round(spSummary.mean_acc ?? 0)}% accuracy in the ${shortOpening(spotlightGame.opening_name, spotlightGame.opening_family)}.`}
                  </>
                )}
              </p>

              {/* Tasteful Move Emblems + CTA */}
              <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {spStandout && (
                    <span
                      title={`${spStandout.move}${spStandout.symbol} · ${spStandout.label}`}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-xs font-semibold border ${
                        spStandout.symbol === '!!'
                          ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/30'
                          : 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30'
                      }`}
                    >
                      <span>{spStandout.symbol || '!'}</span>
                      <span>{spStandout.move}</span>
                    </span>
                  )}
                  {spBlindspotsCount > 0 && (
                    <span
                      title={`${spBlindspotsCount} personal blindspot${spBlindspotsCount === 1 ? '' : 's'}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-xs font-semibold bg-rose-500/15 text-rose-200 border border-rose-400/30"
                    >
                      <span>??</span>
                      <span>{spBlindspotsCount} blindspot{spBlindspotsCount === 1 ? '' : 's'}</span>
                    </span>
                  )}
                </div>

                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-400 group-hover:text-emerald-300 transition">
                  Review Game <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="lg:col-span-7 surface-1 rounded-2xl p-6 border border-white/[0.08] flex flex-col justify-center space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Spotlight</div>
            <div className="text-xl font-semibold text-white">
              {pendingCount > 0 ? 'Analyzing your latest games…' : 'No analyzed games yet'}
            </div>
            <p className="text-[15px] text-slate-400 leading-relaxed">
              {pendingCount > 0
                ? 'Your next turning point will appear right here as soon as analysis finishes.'
                : 'Connect your account or analyze a game from your archive to see key turning points here.'}
            </p>
          </div>
        )}

        {/* Right: Calm Today's Training Card */}
        <div className="lg:col-span-5 surface-1 rounded-2xl p-6 border border-white/[0.08] flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Today&apos;s Queue
              </span>
              {prog && prog.cards_total > 0 && (
                <span className="text-xs font-mono text-slate-400 tabular-nums">
                  {prog.cards_mastered}/{prog.cards_total} mastered
                </span>
              )}
            </div>

            <div className="flex items-baseline gap-3">
              <span className="text-4xl sm:text-[44px] font-mono font-bold tabular-nums leading-none text-white">
                {queueCounts.due_total}
              </span>
              <span className="text-[15px] text-slate-400">
                {queueCounts.due_total === 1 ? 'drill due' : 'drills due'}
              </span>
            </div>

            <div className="text-sm text-slate-400 tabular-nums">
              {queueCounts.due_total > 0
                ? `${queueCounts.due_puzzles} puzzles · ${queueCounts.due_openings} openings`
                : 'All scheduled reviews complete for now.'}
            </div>

            {/* Clean Weekly Study Cadence Bars */}
            <div className="flex items-center gap-2 pt-1">
              <div className="flex items-center gap-1.5">
                {Array.from({ length: goalDays }).map((_, idx) => (
                  <span
                    key={idx}
                    className={`h-1.5 w-7 rounded-full transition-colors ${
                      idx < activeWeekCount ? 'bg-emerald-400' : 'bg-white/[0.09]'
                    }`}
                  />
                ))}
              </div>
              <span className="text-xs font-mono text-slate-400 tabular-nums ml-1">
                {activeWeekCount}/{goalDays} days
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('trainer')}
            className="w-full py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-[15px] flex items-center justify-center gap-2 transition cursor-pointer"
          >
            {queueCounts.due_total > 0 ? 'Start Training' : 'Open Trainer'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Recent Games — Clean Hairline Rows with Iconic Move Emblems & Win Sparkline */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Recent Games
            </h2>
            {unreadCount > 0 && (
              <span className="text-xs font-mono text-emerald-300 tabular-nums">
                {unreadCount} new
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <>
                <div className="inline-flex items-center rounded-lg p-0.5 surface-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setBriefingFilter('all')}
                    className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                      briefingFilter === 'all' ? 'bg-white/12 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setBriefingFilter('unread')}
                    className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                      briefingFilter === 'unread' ? 'bg-emerald-500/20 text-emerald-200' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Unread ({unreadCount})
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={markingRead}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-white/[0.06] text-xs font-medium text-slate-400 hover:text-emerald-300 transition cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  {markingRead ? 'Clearing…' : 'Mark read'}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => onNavigate('database')}
              className="text-xs font-medium text-slate-400 hover:text-white transition cursor-pointer ml-1"
            >
              All games →
            </button>
          </div>
        </div>

        {briefings.length === 0 ? (
          <div className="surface-1 rounded-2xl p-8 text-center text-[15px] text-slate-400">
            {pendingCount > 0
              ? 'Analyzing your newest games in the background…'
              : 'No analyzed games yet.'}
          </div>
        ) : (
          <div className="border-t border-white/[0.07] divide-y divide-white/[0.06]">
            {visibleBriefings.map((g) => {
              const s = g.summary || {};
              const opp = g.focus_color === 'white' ? g.black : g.white;
              const oppElo = g.focus_color === 'white' ? g.black_elo : g.white_elo;
              const topStandout = s.standout_moves?.[0];
              const topBlindspot = s.personal_blindspots?.[0];
              const bsCount = s.personal_blindspots_count ?? 0;
              const accDisplay =
                typeof s.mean_acc === 'number' ? `${Math.round(s.mean_acc)}%` : '—';
              const resBar =
                g.focus_result === 'win'
                  ? 'bg-emerald-400'
                  : g.focus_result === 'loss'
                    ? 'bg-rose-400'
                    : 'bg-slate-500';

              return (
                <div
                  key={g.id}
                  onClick={() => handleOpenBriefing(g)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && handleOpenBriefing(g)}
                  className="py-4 px-3 -mx-3 rounded-xl hover:bg-white/[0.035] transition cursor-pointer flex items-center gap-4"
                >
                  {/* Result accent bar */}
                  <div className={`w-1 h-10 rounded-full shrink-0 ${resBar}`} />

                  {/* Opponent & Opening */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <span
                        title={`Played as ${g.focus_color}`}
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          g.focus_color === 'white'
                            ? 'bg-slate-100 ring-1 ring-slate-400/70'
                            : 'bg-slate-800 ring-1 ring-slate-500'
                        }`}
                      />
                      <span className="text-[16px] font-semibold text-white truncate">
                        {opp}
                      </span>
                      <span className="text-sm font-mono text-slate-500 tabular-nums shrink-0">
                        {oppElo}
                      </span>
                      {!g.briefing_seen && (
                        <span
                          title="Unread briefing"
                          className="w-2 h-2 rounded-full bg-emerald-400 shrink-0"
                        />
                      )}
                    </div>
                    <div className="text-sm text-slate-400 truncate mt-0.5 pl-5">
                      {shortOpening(g.opening_name, g.opening_family)}
                      {g.time_control ? ` · ${g.time_control}` : ''}
                    </div>
                    {g.move_counts && (
                      <div className="pl-5 mt-1.5">
                        <MoveCountsStrip counts={g.move_counts} />
                      </div>
                    )}
                    {(topStandout || bsCount > 0) && (
                      <div className="flex md:hidden items-center gap-1.5 mt-1.5 pl-5">
                        {topStandout && (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border ${
                              topStandout.symbol === '!!'
                                ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/30'
                                : 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30'
                            }`}
                          >
                            {topStandout.move}{topStandout.symbol}
                          </span>
                        )}
                        {bsCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-rose-500/14 text-rose-200 border border-rose-400/30">
                            ?? {topBlindspot?.move || bsCount}{bsCount > 1 ? ` +${bsCount - 1}` : ''}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Iconic Emblems for Especially Good Moves & Blindspots */}
                  <div className="hidden md:flex items-center gap-2 shrink-0">
                    {topStandout && (
                      <span
                        title={`${topStandout.move}${topStandout.symbol} · ${topStandout.label} — ${topStandout.reason}`}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-xs font-semibold border ${
                          topStandout.symbol === '!!'
                            ? 'bg-cyan-500/15 text-cyan-200 border-cyan-400/30'
                            : 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30'
                        }`}
                      >
                        <Sparkles className="w-3 h-3 shrink-0 opacity-85" />
                        <span>{topStandout.move}{topStandout.symbol}</span>
                      </span>
                    )}
                    {bsCount > 0 && (
                      <span
                        title={
                          topBlindspot
                            ? `${topBlindspot.move}?? (best ${topBlindspot.best}) · ${bsCount} personal blindspot${bsCount === 1 ? '' : 's'}`
                            : `${bsCount} personal blindspot${bsCount === 1 ? '' : 's'}`
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-xs font-semibold bg-rose-500/14 text-rose-200 border border-rose-400/30"
                      >
                        <span>??</span>
                        <span>{topBlindspot?.move || `${bsCount}`}</span>
                        {bsCount > 1 && (
                          <span className="text-rose-300/75 text-[11px]">+{bsCount - 1}</span>
                        )}
                      </span>
                    )}
                  </div>

                  {/* Win% Sparkline */}
                  <WinSparkline
                    points={g.win_curve}
                    result={g.focus_result}
                    width={96}
                    height={26}
                    className="hidden sm:block"
                  />

                  {/* Accuracy */}
                  <div className="w-14 text-right shrink-0">
                    <span className="text-[18px] font-mono font-bold tabular-nums text-white">
                      {accDisplay}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
