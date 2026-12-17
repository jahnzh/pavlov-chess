import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Award,
  Brain,
  CheckCircle2,
  Clock,
  Crosshair,
  Crown,
  Database,
  ExternalLink,
  Feather,
  Flame,
  Gem,
  Layers,
  Lock,
  Shield,
  Snowflake,
  Sparkles,
  Swords,
  Target,
  TrendingUp,
  Trophy,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import { InfoTooltip } from '../components/InfoTooltip';
import type { AchievementItem, AchievementsPayload } from '../types/chess';

interface AchievementsPageProps {
  onOpenGame: (gameId: string) => void;
  onSeenUpdated?: () => void;
  refreshTick: number;
}

const ICON_MAP: Record<string, React.FC<{ className?: string }>> = {
  flame: Flame,
  shield: Shield,
  swords: Swords,
  crown: Crown,
  crosshair: Crosshair,
  sparkles: Sparkles,
  feather: Feather,
  trending: TrendingUp,
  zap: Zap,
  target: Target,
  activity: Activity,
  clock: Clock,
  snowflake: Snowflake,
  gem: Gem,
  brain: Brain,
  layers: Layers,
  award: Award,
  database: Database,
};

const RARITY_STYLES: Record<
  AchievementItem['rarity'],
  { label: string; badge: string; ring: string; medalBg: string; bar: string }
> = {
  common: {
    label: 'Common',
    badge: 'bg-slate-500/20 text-slate-200 border-slate-400/30',
    ring: 'border-slate-400/25',
    medalBg: 'from-slate-500/35 to-slate-700/40 text-slate-100 border-slate-400/40',
    bar: 'bg-slate-300',
  },
  rare: {
    label: 'Rare',
    badge: 'bg-sky-500/20 text-sky-200 border-sky-400/35',
    ring: 'border-sky-500/35',
    medalBg: 'from-sky-500/35 to-cyan-600/35 text-sky-100 border-sky-400/50',
    bar: 'bg-sky-400',
  },
  epic: {
    label: 'Epic',
    badge: 'bg-violet-500/20 text-violet-200 border-violet-400/35',
    ring: 'border-violet-500/35',
    medalBg: 'from-violet-500/40 to-fuchsia-600/35 text-violet-100 border-violet-400/55',
    bar: 'bg-violet-400',
  },
  mythic: {
    label: 'Mythic',
    badge: 'bg-amber-500/20 text-amber-200 border-amber-400/45',
    ring: 'border-amber-400/45 shadow-[0_0_24px_-8px_rgba(251,191,36,0.35)]',
    medalBg: 'from-amber-400/45 to-orange-500/35 text-amber-100 border-amber-300/65',
    bar: 'bg-amber-400',
  },
};

const CATEGORY_LABELS: Record<string, string> = {
  all: 'All Trophies',
  grit: 'Grit & Mindset',
  mastery: 'Mastery',
  clock: 'Clock & Composure',
  training: 'Training & Archive',
};

function formatDate(ts: number | null): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '';
  }
}

export const AchievementsPage: React.FC<AchievementsPageProps> = ({
  onOpenGame,
  onSeenUpdated,
  refreshTick,
}) => {
  const [data, setData] = useState<AchievementsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [catFilter, setCatFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unlocked' | 'locked'>('all');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    api
      .getAchievements()
      .then((res) => {
        if (!active) return;
        setData(res);
        if (res.summary.unseen_count > 0) {
          api.markAchievementsSeen().then(() => onSeenUpdated?.()).catch(() => {});
        }
      })
      .catch((err: any) => {
        if (active) setLoadError(err?.message || 'Could not load trophies.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshTick]);

  const filtered = useMemo(() => {
    const list = data?.achievements || [];
    return list
      .filter((a) => (catFilter === 'all' ? true : a.category === catFilter))
      .filter((a) =>
        statusFilter === 'all' ? true : statusFilter === 'unlocked' ? a.unlocked : !a.unlocked,
      )
      .sort((a, b) => {
        // Unlocked first (newest or highest rarity), then closest-to-unlocking!
        if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
        if (a.unlocked && b.unlocked) return b.points - a.points;
        return b.pct - a.pct;
      });
  }, [data, catFilter, statusFilter]);

  if (loadError && !data) {
    return (
      <div className="p-8 max-w-md mx-auto text-center space-y-3">
        <div className="text-sm font-semibold text-rose-300">Could not load Trophy Case</div>
        <div className="text-xs text-slate-400">{loadError}</div>
      </div>
    );
  }

  if (loading && !data) {
    return <div className="p-8 text-center text-xs text-slate-400">Loading your Trophy Case…</div>;
  }

  const summ = data?.summary;
  const pctTotal = summ ? Math.round((summ.unlocked_count / Math.max(1, summ.total_count)) * 100) : 0;
  const rankPct =
    summ && summ.next_rank_points
      ? Math.min(100, Math.round((summ.points / summ.next_rank_points) * 100))
      : 100;

  // Find closest locked trophy to motivate next session!
  const nextClosest = (data?.achievements || [])
    .filter((a) => !a.unlocked)
    .sort((a, b) => b.pct - a.pct)[0];

  return (
    <div className="px-3.5 sm:px-6 pt-4 sm:pt-6 pb-8 space-y-5">
      {/* Header & Collector Rank Banner */}
      <div className="surface-1 rounded-2xl p-5 border border-amber-400/25 bg-gradient-to-br from-[#141925] via-[#111520] to-[#17161d] space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-400/35 to-emerald-500/25 border border-amber-300/50 flex items-center justify-center shrink-0 shadow-lg">
              <Trophy className="w-6 h-6 text-amber-300" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 text-[10.5px] font-mono uppercase tracking-wider text-amber-300">
                <span>Collector Rank</span>
                <InfoTooltip
                  title="Skill-Grounded Achievements"
                  body="Every trophy is earned automatically from real chess growth — gritty comebacks, upset wins, Beyond-Stockfish standout moves, clock discipline, and saved FSRS mastery. All unlocks are saved permanently in your local SQLite database."
                />
              </div>
              <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-white">
                {summ?.rank_title || 'Club Apprentice'}
              </h1>
              <p className="text-sm text-slate-400 mt-0.5">
                Earned automatically from your games, comebacks, and training milestones.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="text-right">
              <div className="text-2xl font-mono font-bold tabular-nums text-amber-300">
                {summ?.unlocked_count ?? 0}
                <span className="text-sm text-slate-500"> / {summ?.total_count ?? 18}</span>
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                {pctTotal}% collected · {summ?.points ?? 0} pts
              </div>
            </div>
          </div>
        </div>

        {/* Rank Progress + Next Closest Target */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <div className="surface-2 rounded-xl p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className="text-slate-300">
                {summ?.next_rank_title ? `Next Rank: ${summ.next_rank_title}` : 'Max Collector Rank Reached!'}
              </span>
              <span className="text-amber-300 tabular-nums">
                {summ?.points ?? 0}
                {summ?.next_rank_points ? ` / ${summ.next_rank_points} pts` : ' pts'}
              </span>
            </div>
            <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-300 rounded-full transition-all duration-500"
                style={{ width: `${Math.max(4, rankPct)}%` }}
              />
            </div>
          </div>

          {nextClosest ? (
            <div className="surface-2 rounded-xl p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10.5px] uppercase tracking-wider text-emerald-300 font-semibold">
                  Closest Next Trophy
                </div>
                <div className="text-xs font-semibold text-white truncate mt-0.5">{nextClosest.title}</div>
                <div className="text-[11px] text-slate-400 truncate">{nextClosest.description}</div>
              </div>
              <div className="text-right shrink-0 font-mono tabular-nums">
                <div className="text-sm font-bold text-emerald-300">
                  {nextClosest.current}/{nextClosest.target}
                </div>
                <div className="text-[10px] text-slate-500">{nextClosest.pct}%</div>
              </div>
            </div>
          ) : summ && summ.total_count > 0 && summ.unlocked_count >= summ.total_count ? (
            <div className="surface-2 rounded-xl p-3 flex items-center gap-2.5 text-xs text-emerald-300 font-semibold">
              <CheckCircle2 className="w-5 h-5" /> Every single trophy in Pavlov collected!
            </div>
          ) : null}
        </div>
      </div>

      {/* Category & Unlock Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(CATEGORY_LABELS).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setCatFilter(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                catFilter === k
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                  : 'surface-1 text-slate-400 hover:text-white'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div className="flex items-center rounded-lg p-0.5 surface-1 border border-white/10 text-[11px]">
          {([
            ['all', 'All'],
            ['unlocked', `Unlocked (${summ?.unlocked_count ?? 0})`],
            ['locked', `Locked (${(summ?.total_count ?? 0) - (summ?.unlocked_count ?? 0)})`],
          ] as const).map(([v, lbl]) => (
            <button
              key={v}
              type="button"
              onClick={() => setStatusFilter(v)}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                statusFilter === v ? 'bg-white/12 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Collectible Medallion Grid */}
      {filtered.length === 0 ? (
        <div className="surface-1 rounded-2xl p-8 text-center text-sm text-slate-400 space-y-3">
          <div>No trophies match these filters.</div>
          <button
            type="button"
            onClick={() => {
              setCatFilter('all');
              setStatusFilter('all');
            }}
            className="px-3.5 py-1.5 rounded-lg surface-2 hover:bg-white/[0.08] text-xs font-medium text-emerald-300 cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {filtered.map((ach) => {
          const IconComp = ICON_MAP[ach.icon] || Trophy;
          const st = RARITY_STYLES[ach.rarity];
          return (
            <div
              key={ach.id}
              className={`surface-1 rounded-2xl p-4 border transition flex flex-col justify-between gap-3 ${
                ach.unlocked ? st.ring : 'border-white/[0.06] opacity-80 hover:opacity-100'
              }`}
            >
              <div className="flex items-start gap-3">
                {/* Collectible Medallion */}
                <div
                  className={`w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0 bg-gradient-to-br ${
                    ach.unlocked
                      ? st.medalBg
                      : 'from-white/[0.04] to-white/[0.01] text-slate-500 border-white/10'
                  }`}
                >
                  <IconComp className={`w-5 h-5 ${ach.unlocked ? '' : 'opacity-45'}`} />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5 flex-wrap">
                    <span className={`text-sm font-semibold ${ach.unlocked ? 'text-white' : 'text-slate-300'}`}>
                      {ach.title}
                    </span>
                    <div className="flex items-center gap-1">
                      {ach.unlocked && !ach.seen && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9.5px] font-mono font-bold uppercase">
                          NEW
                        </span>
                      )}
                      <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono uppercase font-semibold ${st.badge}`}>
                        {st.label} · +{ach.points}
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">{ach.description}</p>
                </div>
              </div>

              {/* Footer: Evidence (if unlocked) OR Progress Bar (if locked) */}
              {ach.unlocked ? (
                <div className="pt-2.5 border-t border-white/[0.06] flex items-center justify-between gap-2 text-[11px]">
                  <div className="min-w-0 text-emerald-300/90 truncate flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {ach.evidence_text || `Unlocked ${formatDate(ach.unlocked_at)}`}
                    </span>
                  </div>
                  {ach.evidence_game_id ? (
                    <button
                      type="button"
                      onClick={() => onOpenGame(ach.evidence_game_id)}
                      className="px-2 py-1 rounded-md surface-2 hover:bg-white/10 text-slate-200 hover:text-emerald-300 font-medium inline-flex items-center gap-1 shrink-0 transition"
                    >
                      Game <ExternalLink className="w-3 h-3" />
                    </button>
                  ) : (
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">
                      {formatDate(ach.unlocked_at)}
                    </span>
                  )}
                </div>
              ) : (
                <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>Progress</span>
                    <span>
                      <strong className="text-slate-200">{ach.current}</strong> / {ach.target} ({ach.pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${st.bar}`}
                      style={{ width: `${Math.max(ach.current > 0 ? 4 : 0, ach.pct)}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
};
