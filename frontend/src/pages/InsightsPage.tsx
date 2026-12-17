import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  Brain,
  Clock,
  Crosshair,
  Flame,
  RefreshCw,
  Sparkles,
  Star,
  Zap,
} from 'lucide-react';
import { api, streamInsightsReport } from '../api/client';
import {
  INITIAL_INSIGHT_STAGES,
  InsightsSciFiLoader,
  type EloSweepPoint,
  type InsightLogLine,
  type InsightStageState,
} from '../components/InsightsSciFiLoader';
import { InfoTooltip } from '../components/InfoTooltip';
import { soundEngine } from '../utils/sound';

interface InsightsPageProps {
  onOpenGame: (gameId: string, ply?: number) => void;
  onDrillMotif?: (theme: string) => void;
  refreshTick: number;
}

// Client-side hot cache so navigating between tabs renders Insights in 0ms until new data arrives or Re-Scan is clicked
const insightsClientCache = new Map<string, Record<string, any>>();

export const InsightsPage: React.FC<InsightsPageProps> = ({ onOpenGame, onDrillMotif, refreshTick }) => {
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [speed, setSpeed] = useState('');
  const [colorFilter, setColorFilter] = useState<'' | 'white' | 'black'>('');
  const [heatmapSlice, setHeatmapSlice] = useState<'auto' | 'combined' | 'white' | 'black'>('auto');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pinnedCluster, setPinnedCluster] = useState<number | null>(null);
  const [scanNonce, setScanNonce] = useState(0);
  const [forceNextScan, setForceNextScan] = useState(false);
  const [baitBusy, setBaitBusy] = useState(false);
  const [baitToast, setBaitToast] = useState('');
  const [stages, setStages] = useState<InsightStageState[]>(INITIAL_INSIGHT_STAGES);
  const [scanPct, setScanPct] = useState(4);
  const [eloTicks, setEloTicks] = useState<EloSweepPoint[]>([]);
  const [scanLogs, setScanLogs] = useState<InsightLogLine[]>([]);
  const [auditingResigns, setAuditingResigns] = useState(false);
  const [resignAuditRes, setResignAuditRes] = useState<Record<string, any> | null>(null);
  const [hoveredDot, setHoveredDot] = useState<Record<string, any> | null>(null);
  const [activeCluster, setActiveCluster] = useState<number | null>(null);
  const logIdRef = useRef(1);

  useEffect(() => {
    const cacheKey = `${speed}|${colorFilter}|${refreshTick}`;
    const force = forceNextScan;
    if (force) setForceNextScan(false);

    if (!force && insightsClientCache.has(cacheKey)) {
      setData(insightsClientCache.get(cacheKey)!);
      setLoading(false);
      return;
    }

    // Only flash the full sci-fi HUD after a tiny 90ms grace delay so server-side SQLite cache hits (<15ms) render seamlessly!
    let hudTimer: number | null = null;
    if (force) {
      setLoading(true);
    } else {
      hudTimer = window.setTimeout(() => setLoading(true), 90);
    }
    setStages(INITIAL_INSIGHT_STAGES.map((s) => ({ ...s })));
    setScanPct(4);
    setEloTicks([]);
    setScanLogs([{ id: ++logIdRef.current, elapsedMs: 0, text: `INIT_SCAN [${(colorFilter || 'combined').toUpperCase()} · ${(speed || 'all').toUpperCase()}]`, kind: 'stage' }]);

    const cancel = streamInsightsReport(speed, colorFilter, force, {
      onEvent: (ev) => {
        if (hudTimer !== null) {
          window.clearTimeout(hudTimer);
          hudTimer = null;
        }
        setLoading(true);
        if (typeof ev.pct === 'number') setScanPct(ev.pct);
        if (ev.type === 'stage' && ev.stage) {
          setStages((prev) =>
            prev.map((s) =>
              s.id === ev.stage
                ? { ...s, status: ev.status === 'done' ? 'done' : 'running', detail: ev.detail || s.detail, elapsedMs: ev.elapsed_ms }
                : s,
            ),
          );
          setScanLogs((prev) => [
            ...prev.slice(-14),
            {
              id: ++logIdRef.current,
              elapsedMs: ev.elapsed_ms || 0,
              text: `${String(ev.stage).toUpperCase()}: ${ev.detail}`,
              kind: ev.status === 'done' ? 'done' : 'stage',
            },
          ]);
        } else if (ev.type === 'elo_tick') {
          setEloTicks((prev) => [...prev.filter((t) => t.elo !== ev.elo), { elo: ev.elo, mean_ll: ev.mean_ll }]);
          setStages((prev) =>
            prev.map((s) =>
              s.id === 'maia_ghost_sweep'
                ? { ...s, status: 'running', detail: ev.detail || s.detail }
                : s,
            ),
          );
          setScanLogs((prev) => [
            ...prev.slice(-14),
            {
              id: ++logIdRef.current,
              elapsedMs: ev.elapsed_ms || 0,
              text: ev.detail || `MAIA3_GRID ${ev.elo} Elo (logL=${ev.mean_ll})`,
              kind: 'elo',
            },
          ]);
        }
      },
      onComplete: (report, cacheHit) => {
        if (hudTimer !== null) {
          window.clearTimeout(hudTimer);
          hudTimer = null;
        }
        insightsClientCache.set(cacheKey, report);
        setScanPct(100);
        setData(report);
        setLoadError('');
        if (cacheHit) {
          setLoading(false);
        } else {
          soundEngine.playTelemetryLock();
          window.setTimeout(() => setLoading(false), 260);
        }
      },
      onError: (err?: any) => {
        if (hudTimer !== null) window.clearTimeout(hudTimer);
        setLoadError(typeof err === 'string' ? err : err?.message || 'Could not load insights report.');
        setLoading(false);
      },
    });
    return () => {
      if (hudTimer !== null) window.clearTimeout(hudTimer);
      cancel();
    };
  }, [speed, colorFilter, refreshTick, scanNonce]);

  const handleBulkResignAutopsy = async () => {
    setAuditingResigns(true);
    try {
      const res = await api.runResignationAutopsy(50);
      setResignAuditRes(res);
    } finally {
      setAuditingResigns(false);
    }
  };

  if (loading) {
    return (
      <InsightsSciFiLoader
        stages={stages}
        pct={scanPct}
        eloTicks={eloTicks}
        logs={scanLogs}
        speedLabel={speed ? speed.toUpperCase() : 'ALL SPEEDS'}
        colorLabel={colorFilter ? colorFilter.toUpperCase() : 'COMBINED'}
      />
    );
  }

  if (loadError && !data) {
    return (
      <div className="px-4 pt-10 max-w-md mx-auto text-center space-y-3">
        <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
        <h2 className="text-base font-semibold text-white">Could not load Insights</h2>
        <p className="text-xs text-slate-400">{loadError}</p>
        <button
          type="button"
          onClick={() => {
            setLoadError('');
            setScanNonce((n) => n + 1);
          }}
          className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
        >
          Retry Scan
        </button>
      </div>
    );
  }

  if (!data?.has_data) {
    return (
      <div className="px-4 pt-8 text-center space-y-3">
        <Activity className="w-8 h-8 text-emerald-400 mx-auto" />
        <h2 className="text-base font-semibold">No Matching Games</h2>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          {data?.message || 'Connect a Lichess or Chess.com account or switch speed/color filters.'}
        </p>
        {(speed || colorFilter) && (
          <button
            type="button"
            onClick={() => { setSpeed(''); setColorFilter(''); }}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs"
          >
            Reset Filters
          </button>
        )}
      </div>
    );
  }

  const traj = data.trajectory || {};
  const tempo = data.tempo_contagion || {};
  const ghost = data.ghost_spectrum || {};
  const spatial = data.spatial_audit || {};
  const horizon = data.horizon_depth || {};
  const adapt = data.adaptation_loop || {};
  const roi = data.elo_roi_roadmap || {};
  const pcaPts = data.pca_points || [];
  const archetypes = data.archetypes || [];
  const curve = traj.curve || [];

  // Trajectory SVG helper
  const renderTrajSvg = () => {
    if (curve.length < 2) return null;
    const W = 680, H = 155, pL = 40, pR = 14, pT = 14, pB = 22;
    const elos = curve.map((c: any) => c.elo);
    const minE = Math.min(...elos) - 25;
    const maxE = Math.max(...elos) + 25;
    const maxI = Math.max(1, curve[curve.length - 1].idx);
    const sx = (i: number) => pL + (i / maxI) * (W - pL - pR);
    const sy = (e: number) => pT + (1 - (e - minE) / Math.max(1, maxE - minE)) * (H - pT - pB);
    const pts = curve.map((c: any) => `${sx(c.idx).toFixed(1)},${sy(c.elo).toFixed(1)}`).join(' ');
    const area = `${sx(curve[0].idx).toFixed(1)},${H - pB} ${pts} ${sx(curve[curve.length - 1].idx).toFixed(1)},${H - pB}`;
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36 sm:h-40">
        {[minE + 25, Math.round((minE + maxE) / 2), maxE - 25].map((lv, idx) => (
          <g key={idx}>
            <line x1={pL} y1={sy(lv)} x2={W - pR} y2={sy(lv)} stroke="rgba(255,255,255,0.08)" strokeDasharray="3,3" />
            <text x={pL - 6} y={sy(lv) + 3} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="monospace">{Math.round(lv)}</text>
          </g>
        ))}
        <polygon points={area} fill="#34d399" opacity="0.12" />
        <polyline points={pts} fill="none" stroke="#34d399" strokeWidth="2.2" strokeLinejoin="round" />
        <text x={pL} y={H - 5} fontSize="9.5" fill="#64748b">{curve[0].date}</text>
        <text x={W - pR} y={H - 5} textAnchor="end" fontSize="9.5" fill="#64748b">{curve[curve.length - 1].date}</text>
      </svg>
    );
  };

  // Ghost rating rows
  const rawGhostRows: Array<[string, number | null | undefined]> = [
    ['Overall Ghost Elo', ghost.overall],
    ['White Games', ghost.white],
    ['Black Games', ghost.black],
    ['Endgame', ghost.endgame],
    ['Opening', ghost.opening],
    ['Middlegame', ghost.middlegame],
    ['Equal / Worse', ghost.when_equal_or_worse],
    ['When Winning (≥65%)', ghost.when_winning],
    ['Fast Moves (≤4s)', ghost.fast_moves],
    ['Deep Think (>15s)', ghost.deep_think],
  ];
  const ghostRows: Array<[string, number]> = rawGhostRows.filter(
    (row): row is [string, number] => typeof row[1] === 'number',
  );

  const validGhosts = ghostRows.map(([, v]) => v);
  const gMin = validGhosts.length ? Math.min(...validGhosts) - 60 : 1200;
  const gMax = validGhosts.length ? Math.max(...validGhosts) + 60 : 1800;
  const gRef = ghost.overall || 1500;

  return (
    <div className="px-3.5 sm:px-6 pt-4 sm:pt-6 space-y-5">
      {/* Header with Color Split (Combined / White / Black) + Speed Filter + Re-Scan */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Insights</h1>
          <p className="text-sm text-slate-400 mt-0.5 tabular-nums">
            {data.total_games} {colorFilter ? `${colorFilter} ` : ''}games · {data.analyzed_games} analyzed
            {tempo.transient_games_filtered ? ` · ${tempo.transient_games_filtered} AFK excluded` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Combined | White | Black Toggle */}
          <div className="flex items-center rounded-lg p-0.5 surface-1 border border-white/10">
            {([
              ['', 'Combined'],
              ['white', 'White'],
              ['black', 'Black'],
            ] as const).map(([col, lbl]) => (
              <button
                key={col || 'all'}
                type="button"
                onClick={() => {
                  setColorFilter(col);
                  setHeatmapSlice('auto');
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition ${
                  colorFilter === col
                    ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/35'
                    : 'text-slate-400 hover:text-white border border-transparent'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            {(['', 'rapid', 'blitz', 'classical'] as const).map((sp) => (
              <button
                key={sp || 'all'}
                type="button"
                onClick={() => setSpeed(sp)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium capitalize transition ${
                  speed === sp ? 'bg-white/12 text-white' : 'surface-1 text-slate-400 hover:text-white'
                }`}
              >
                {sp || 'All'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              insightsClientCache.delete(`${speed}|${colorFilter}|${refreshTick}`);
              setForceNextScan(true);
              setScanNonce((n) => n + 1);
            }}
            title={data.cache_hit ? 'Cached snapshot — click to force fresh neural re-scan' : 'Re-run neural telemetry scan'}
            className="px-2 py-1.5 rounded-lg surface-1 hover:bg-white/10 text-cyan-300 text-[11px] font-mono flex items-center gap-1.5 transition"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {data.cache_hit ? <span className="text-slate-400">Cached</span> : null}
          </button>
        </div>
      </div>

      {/* Research-Backed Elo-ROI Roadmap (53,791-player longitudinal benchmark) */}
      {roi?.available && (roi.top_levers?.length > 0 || roi.strengths?.length > 0) && (
        <div className="surface-1 rounded-xl overflow-hidden border border-white/[0.08]">
          <div className="px-4 py-2.5 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-white">Elo-ROI Roadmap</span>
              <span className="font-mono text-emerald-400 font-semibold">{roi.current_band}</span>
              {roi.next_band && (
                <>
                  <span className="text-slate-500">→</span>
                  <span className="font-mono text-slate-300">{roi.next_band}</span>
                </>
              )}
            </div>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {(roi.cohort_players || 53791).toLocaleString()} players · {(roi.panel5_players || 21048).toLocaleString()} 5-wave panel
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-white/[0.06]">
            {/* Top Improvement Levers */}
            <div className="lg:col-span-8 divide-y divide-white/[0.05]">
              {(roi.top_levers || []).map((lv: any) => (
                <div key={lv.metric} className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-100 truncate">{lv.label}</span>
                      <span className="font-mono tabular-nums text-[11px] shrink-0">
                        <span className="font-bold text-amber-300">{lv.user_value}</span>
                        <span className="text-slate-500 mx-1">→</span>
                        <span className="text-emerald-300">{lv.next_band_p50}</span>
                        <span className="text-slate-500 ml-2">p{lv.percentile}</span>
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="h-full bg-amber-400/80"
                        style={{ width: `${Math.max(4, Math.min(100, lv.percentile))}%` }}
                      />
                    </div>
                  </div>
                  <div className="text-right shrink-0 w-16 font-mono tabular-nums">
                    <div className="font-bold text-emerald-400">+{lv.est_elo_gain}</div>
                    <div className="text-[10px] text-slate-500">est Elo</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Band-Beating Strengths */}
            <div className="lg:col-span-4 px-4 py-3 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                Above {roi.current_band} Peers
              </div>
              {(roi.strengths || []).length === 0 ? (
                <div className="text-xs text-slate-500">Analyze more games to surface peer-beating strengths.</div>
              ) : (
                <div className="space-y-2">
                  {(roi.strengths || []).map((st: any) => (
                    <div key={st.metric} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-200 truncate">{st.label}</span>
                      <span className="font-mono tabular-nums shrink-0">
                        <span className="font-bold text-emerald-300">{st.user_value}</span>
                        <span className="text-slate-500 ml-1.5">p{st.percentile}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[10.5px] uppercase tracking-wider text-slate-400 inline-flex items-center gap-1">
            Current / Peak Elo
            <InfoTooltip
              title="Current & Peak Rating"
              body="Your latest and highest Elo in this filtered slice, plus separate performance Elo as White (W) and Black (B)."
            />
          </div>
          <div className="mt-1 text-xl font-mono font-bold tabular-nums text-emerald-300">
            {traj.current_elo} <span className="text-xs text-slate-500">/ {traj.peak_elo}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
            W {traj.white?.perf_elo || '—'} · B {traj.black?.perf_elo || '—'}
          </div>
        </div>

        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[10.5px] uppercase tracking-wider text-slate-400 inline-flex items-center gap-1">
            Unused Clock on Loss
            <InfoTooltip
              title="Unused Clock on Loss"
              body="Median time still left on your clock when you resign or get mated. High unused clock indicates rushing critical moments instead of using available calculation time."
            />
          </div>
          <div className="mt-1 text-xl font-mono font-bold tabular-nums text-amber-300">
            {tempo.median_unused_clock_resign_s ? `${Math.floor(tempo.median_unused_clock_resign_s / 60)}m ${tempo.median_unused_clock_resign_s % 60}s` : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
            {tempo.pct_resign_over_5m_left !== null ? `${tempo.pct_resign_over_5m_left}% resign >5m left` : 'Needs %clk data'}
          </div>
        </div>

        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[10.5px] uppercase tracking-wider text-slate-400 inline-flex items-center gap-1">
            Tempo Contagion
            <InfoTooltip
              title="Tempo Contagion (Spearman ρ)"
              body="Measures how strongly your move speed mirrors your opponent's speed. High positive ρ means fast opponents drag you into playing faster than your optimal pace."
            />
          </div>
          <div className="mt-1 text-xl font-mono font-bold tabular-nums text-violet-300">
            {tempo.correlation ? `ρ = ${tempo.correlation.rho}` : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
            {tempo.score_vs_slow_opp_pct !== null
              ? `Slow opp ${tempo.score_vs_slow_opp_pct}% vs fast ${tempo.score_vs_fast_opp_pct}%`
              : 'Speed mirroring index'}
          </div>
        </div>

        <div className="surface-1 rounded-xl p-3.5">
          <div className="text-[10.5px] uppercase tracking-wider text-slate-400 inline-flex items-center gap-1">
            Tilt Check (2+ Losses)
            <InfoTooltip
              title="Post-Loss Tilt Check"
              body="Compares your win/draw score right after losing 2+ games in a row versus right after a win. A sharp drop suggests taking a 10-minute reset after consecutive losses."
            />
          </div>
          <div className="mt-1 text-xl font-mono font-bold tabular-nums text-white">
            {traj.tilt_after_2_losses_pct !== null ? `${traj.tilt_after_2_losses_pct}%` : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
            After win: {traj.score_after_win_pct ?? '—'}%
          </div>
        </div>
      </div>

      {/* Rating Trajectory */}
      <div className="surface-1 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">Rating Trajectory ({traj.date_span})</span>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            White {traj.white?.score_pct}% ({traj.white?.net_elo >= 0 ? '+' : ''}{traj.white?.net_elo}) · Black {traj.black?.score_pct}% ({traj.black?.net_elo >= 0 ? '+' : ''}{traj.black?.net_elo})
          </span>
        </div>
        {renderTrajSvg()}
      </div>

      {/* Engine vs Human Crossroads — Intuition-Override Rate */}
      {data.intuition_override && data.intuition_override.total_crossroads > 0 && (() => {
        const io = data.intuition_override;
        const rate = Number(io.override_rate_pct || 0);
        return (
          <div className="surface-1 rounded-xl p-4 space-y-3 border border-amber-500/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rotate-45 bg-amber-400 inline-block shrink-0" />
                <span className="text-xs font-semibold uppercase tracking-wider text-amber-200">
                  Engine vs. Human Crossroads (Intuition-Override)
                </span>
                <InfoTooltip
                  title="Intuition-Override Rate"
                  body="How often you played Stockfish’s top move when Maia’s first choice cost at least 8 percentage points of estimated win probability. Other moves count toward the total only."
                />
              </div>
              <div className="flex items-center gap-2">
                {baitToast && <span className="text-[11px] text-emerald-300">{baitToast}</span>}
                <button
                  type="button"
                  disabled={baitBusy}
                  onClick={async () => {
                    setBaitBusy(true);
                    setBaitToast('');
                    try {
                      const r = await api.generateBaitDrills(8);
                      setBaitToast(
                        r.created_cards > 0
                          ? `Added ${r.created_cards} Resist-the-Bait drill${r.created_cards === 1 ? '' : 's'} to Train!`
                          : 'No new qualifying positions in your analyzed games.'
                      );
                    } catch (e: any) {
                      setBaitToast(e?.message || 'Could not generate drills');
                    } finally {
                      setBaitBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/18 hover:bg-amber-500/28 border border-amber-400/40 text-amber-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {baitBusy ? 'Extracting…' : 'Generate Resist-the-Bait Drills'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="surface-2 rounded-lg p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Override Rate</div>
                <div className={`text-lg font-mono font-bold tabular-nums mt-0.5 ${rate >= 50 ? 'text-cyan-300' : 'text-amber-300'}`}>
                  {rate}%
                </div>
                <div className="text-[10.5px] text-slate-400 tabular-nums">
                  {io.overrode_count} / {io.total_crossroads} crossroads
                </div>
              </div>
              <div className="surface-2 rounded-lg p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Took the Bait</div>
                <div className="text-lg font-mono font-bold tabular-nums text-rose-300 mt-0.5">
                  {io.took_bait_count}
                </div>
                <div className="text-[10.5px] text-slate-400 tabular-nums">
                  {io.other_count} other moves
                </div>
              </div>
              <div className="surface-2 rounded-lg p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Think on Override</div>
                <div className="text-lg font-mono font-bold tabular-nums text-emerald-300 mt-0.5">
                  {io.avg_think_override_s !== null ? `${io.avg_think_override_s}s` : '—'}
                </div>
                <div className="text-[10.5px] text-slate-400">Stockfish choice</div>
              </div>
              <div className="surface-2 rounded-lg p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">Think on Bait</div>
                <div className="text-lg font-mono font-bold tabular-nums text-amber-300 mt-0.5">
                  {io.avg_think_bait_s !== null ? `${io.avg_think_bait_s}s` : '—'}
                </div>
                <div className="text-[10.5px] text-slate-400">Maia choice</div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {io.monthly?.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-300">Monthly override rate</h4>
                  <div className="flex gap-3 overflow-x-auto pb-1">
                    {io.monthly.slice(-12).map((m: { month: string; hits: number; total: number; rate: number }) => (
                      <div key={m.month} className="min-w-20 flex-1 text-[11px] tabular-nums text-slate-400">
                        {m.month}
                        <div className="my-1 h-1.5 rounded-full bg-white/10"><div className="h-full rounded-full bg-cyan-400" style={{ width: `${m.rate}%` }} /></div>
                        <strong className="text-cyan-300">{m.rate}%</strong> · {m.hits}/{m.total}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {(io.top_missed_baits || []).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-300">
                    Top Lures Fallen For
                  </div>
                  <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] overflow-hidden">
                    {io.top_missed_baits.map((m: any, idx: number) => (
                      <button
                        key={`mb-${idx}`}
                        type="button"
                        onClick={() => onOpenGame(m.game_id, m.ply)}
                        className="w-full px-3 py-2 hover:bg-white/[0.04] flex items-center justify-between gap-2 text-xs text-left cursor-pointer"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-mono text-amber-200 font-semibold">
                            {m.move_number}{m.color === 'black' ? '…' : '.'}{m.played}
                          </span>
                          <span className="text-slate-500 mx-1">→</span>
                          <span className="font-mono text-emerald-300 font-semibold">{m.best}</span>
                          <span className="text-slate-400 ml-2 text-[11px]">{m.opening}</span>
                        </div>
                        <span className="font-mono text-[11px] text-amber-300 tabular-nums shrink-0">
                          Maia {m.lure_prob}% · −{m.voc} pp
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(io.top_overrides || []).length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wider text-cyan-300">
                    Top Intuition Overrides
                  </div>
                  <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] overflow-hidden">
                    {io.top_overrides.map((m: any, idx: number) => (
                      <button
                        key={`ov-${idx}`}
                        type="button"
                        onClick={() => onOpenGame(m.game_id, m.ply)}
                        className="w-full px-3 py-2 hover:bg-white/[0.04] flex items-center justify-between gap-2 text-xs text-left cursor-pointer"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-mono text-cyan-300 font-semibold">
                            {m.move_number}{m.color === 'black' ? '…' : '.'}{m.played}
                          </span>
                          <span className="text-slate-400 ml-1.5 text-[11px]">
                            resisted {m.lure} ({m.lure_prob}%)
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-emerald-300 tabular-nums shrink-0">
                          +{m.voc}% saved
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Ghost Rating Spectrum + Spatial Tunnel-Vision 8x8 Heatmap */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" /> Maia-3 Continuous &ldquo;Ghost Rating&rdquo; Spectrum
            <InfoTooltip
              title="Maia-3 Ghost Rating"
              body="Runs your played moves through Maia-3 across 7 Elo levels (1100–2000) to find which rating tier best predicts your actual play. Green bars outperform your baseline; red bars expose specific leaks (e.g., fast moves or converting winning positions)."
            />
          </div>
          {ghostRows.length === 0 ? (
            <div className="text-xs text-slate-400 py-4">Analyze at least 2–3 games to compute your Ghost Rating Spectrum.</div>
          ) : (
            <div className="space-y-2">
              {ghostRows.map(([lbl, val]) => {
                const pct = Math.max(4, Math.min(96, ((val - gMin) / Math.max(1, gMax - gMin)) * 100));
                const refPct = Math.max(4, Math.min(96, ((gRef - gMin) / Math.max(1, gMax - gMin)) * 100));
                const delta = val - gRef;
                const col = delta >= 25 ? '#34d399' : delta <= -25 ? '#f43f5e' : '#818cf8';
                return (
                  <div key={lbl} className="grid grid-cols-12 items-center gap-2 text-xs">
                    <span className="col-span-5 text-slate-300 truncate">{lbl}</span>
                    <div className="col-span-5 h-2.5 rounded-full bg-white/[0.06] relative">
                      <div
                        className="absolute top-0 bottom-0 rounded-full opacity-40"
                        style={{ left: `${Math.min(pct, refPct)}%`, width: `${Math.abs(pct - refPct)}%`, background: col }}
                      />
                      <div className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-white/40" style={{ left: `${refPct}%` }} />
                      <div
                        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full border-2 border-[#12151c]"
                        style={{ left: `${pct}%`, background: col }}
                      />
                    </div>
                    <span className="col-span-2 text-right font-mono font-bold tabular-nums" style={{ color: col }}>
                      {val}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Spatial & Geometric Tunnel-Vision Audit */}
        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <Crosshair className="w-3.5 h-3.5" /> Spatial &amp; Geometric Tunnel-Vision Audit
              <InfoTooltip
                title="Spatial & Geometric Tunnel-Vision"
                body="Maps the exact destination squares of best moves you missed (from your POV) plus miss rates by move direction (backward retreats vs. forward) and Quiet vs. Forcing moves."
              />
            </div>
            {!colorFilter && (
              <div className="flex items-center gap-0.5 surface-2 rounded-md p-0.5 text-[10px] font-mono">
                {([
                  ['combined', 'All'],
                  ['white', 'W'],
                  ['black', 'B'],
                ] as const).map(([v, lbl]) => {
                  const active = (heatmapSlice === 'auto' ? 'combined' : heatmapSlice) === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setHeatmapSlice(v)}
                      className={`px-1.5 py-0.5 rounded transition ${
                        active ? 'bg-amber-400/20 text-amber-200 font-bold' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {(() => {
            const effSlice = colorFilter || (heatmapSlice === 'auto' ? 'combined' : heatmapSlice);
            const hmMissed =
              effSlice === 'white'
                ? spatial.heatmap_white_missed || spatial.heatmap_missed || []
                : effSlice === 'black'
                  ? spatial.heatmap_black_missed || spatial.heatmap_missed || []
                  : spatial.heatmap_missed || [];
            const hmTotal =
              effSlice === 'white'
                ? spatial.heatmap_white_total || spatial.heatmap_total || []
                : effSlice === 'black'
                  ? spatial.heatmap_black_total || spatial.heatmap_total || []
                  : spatial.heatmap_total || [];
            const filesLbl = effSlice === 'black' ? ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'] : ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
            const ranksLbl = effSlice === 'black' ? ['1', '2', '3', '4', '5', '6', '7', '8'] : ['8', '7', '6', '5', '4', '3', '2', '1'];
            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                {/* 8x8 POV Board Miss Heatmap */}
                <div className="max-w-[192px] mx-auto w-full">
                  <svg viewBox="0 0 160 160" className="w-full rounded-lg border border-white/10">
                    {hmMissed.map((rowArr: number[], r: number) =>
                      rowArr.map((m: number, f: number) => {
                        const vr = 7 - r;
                        const tot = hmTotal?.[r]?.[f] || 0;
                        const rate = tot >= 2 ? m / tot : (m > 0 ? 0.5 : 0);
                        return (
                          <g key={`${r}-${f}`}>
                            <rect
                              x={f * 20}
                              y={vr * 20}
                              width={20}
                              height={20}
                              fill={(vr + f) % 2 === 0 ? '#232836' : '#181c26'}
                            />
                            {m > 0 && (
                              <>
                                <rect
                                  x={f * 20}
                                  y={vr * 20}
                                  width={20}
                                  height={20}
                                  fill={`rgba(244,63,94,${Math.min(0.88, 0.24 + rate * 1.05).toFixed(2)})`}
                                />
                                <text x={f * 20 + 10} y={vr * 20 + 13} textAnchor="middle" fontSize="8.5" fill="#fff" fontFamily="monospace">
                                  {m}
                                </text>
                              </>
                            )}
                            {f === 0 && effSlice !== 'combined' && (
                              <text x={1.8} y={vr * 20 + 6.5} fontSize="5.2" fill="rgba(148,163,184,0.6)" fontFamily="monospace">
                                {ranksLbl[vr]}
                              </text>
                            )}
                            {vr === 7 && effSlice !== 'combined' && (
                              <text x={f * 20 + 18.2} y={158.2} textAnchor="end" fontSize="5.2" fill="rgba(148,163,184,0.6)" fontFamily="monospace">
                                {filesLbl[f]}
                              </text>
                            )}
                          </g>
                        );
                      }),
                    )}
                  </svg>
                  <div className="text-[10px] text-slate-500 text-center mt-1">
                    {effSlice === 'white'
                      ? 'White POV (Rank 1 bottom · a–h)'
                      : effSlice === 'black'
                        ? 'Black POV (Rank 8 bottom · h–a)'
                        : 'Combined Player POV (Your back rank bottom)'}
                  </div>
                </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-300">Quiet vs Forcing Miss Rate</span>
                <span className="font-mono font-bold text-rose-300 tabular-nums">
                  {spatial.quiet_miss_pct ?? 0}% vs {spatial.forcing_miss_pct ?? 0}%
                </span>
              </div>
              {Object.entries(spatial.by_direction || {}).map(([dir, v]: [string, any]) => (
                <div key={dir} className="space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="capitalize text-slate-400">{dir} best moves ({v.n})</span>
                    <span className="font-mono text-slate-200 tabular-nums">{v.miss_pct}% missed</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                    <div className="h-full bg-amber-400 rounded-full" style={{ width: `${Math.min(100, v.miss_pct * 3)}%` }} />
                  </div>
                </div>
              ))}
              <div className="pt-1 text-[11px] text-slate-400 flex flex-wrap gap-x-2.5 gap-y-1 font-mono tabular-nums">
                {Object.entries(spatial.by_piece || {}).map(([pc, v]: [string, any]) => (
                  <span key={pc}>{pc}: {v.miss_pct}%</span>
                ))}
              </div>
            </div>
          </div>
            );
          })()}
        </div>
      </div>

      {/* 2D PCA Embedding Map & Linked Cross-Game Archetypes */}
      {(() => {
        const CLUSTER_COLORS = ['#38bdf8', '#f43f5e', '#f59e0b', '#a78bfa'];
        const archById: Record<number, any> = {};
        for (const a of archetypes) archById[a.cluster_id] = a;
        const hoveredArch = hoveredDot ? archById[hoveredDot.cluster] : null;
        return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="surface-1 rounded-xl p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-violet-300 inline-flex items-center gap-1.5">
              Mistake Map
              <InfoTooltip
                title="2D Hybrid Position Embedding Map"
                body="Each dot is a mistake from your games projected from Maia-3 neural embeddings + 40 structural features. Closer dots = similar positions; larger dots = bigger residual error vs. peers; color = weakness archetype."
              />
            </div>
            <span className="text-[10.5px] text-slate-500">
              Color = archetype · Size = severity
            </span>
          </div>
          {pcaPts.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">Analyze more games to populate your mistake map.</div>
          ) : (
            <>
              <svg viewBox="0 0 360 190" className="w-full h-48 rounded-lg bg-[#0d1017] border border-white/[0.07]">
                {(() => {
                  const xs = pcaPts.map((p: any) => p.x);
                  const ys = pcaPts.map((p: any) => p.y);
                  const minX = Math.min(...xs) - 0.12, maxX = Math.max(...xs) + 0.12;
                  const minY = Math.min(...ys) - 0.12, maxY = Math.max(...ys) + 0.12;
                  const mapX = (x: number) => 22 + ((x - minX) / Math.max(0.01, maxX - minX)) * 316;
                  const mapY = (y: number) => 20 + (1 - (y - minY) / Math.max(0.01, maxY - minY)) * 150;

                  // Compute soft centroid halo per cluster
                  const groups: Record<number, Array<{ cx: number; cy: number }>> = {};
                  const mapped = pcaPts.map((p: any) => {
                    const cx = mapX(p.x);
                    const cy = mapY(p.y);
                    if (!groups[p.cluster]) groups[p.cluster] = [];
                    groups[p.cluster].push({ cx, cy });
                    return { ...p, cx, cy };
                  });

                  return (
                    <>
                      {/* Subtle cluster halos */}
                      {Object.entries(groups).map(([cidStr, pts]) => {
                        const cid = Number(cidStr);
                        const col = CLUSTER_COLORS[cid % CLUSTER_COLORS.length];
                        const mx = pts.reduce((s, p) => s + p.cx, 0) / pts.length;
                        const my = pts.reduce((s, p) => s + p.cy, 0) / pts.length;
                        const rx = Math.max(22, Math.min(72, Math.max(...pts.map((p) => Math.abs(p.cx - mx))) + 14));
                        const ry = Math.max(18, Math.min(54, Math.max(...pts.map((p) => Math.abs(p.cy - my))) + 12));
                        const dimmed = activeCluster !== null && activeCluster !== cid;
                        return (
                          <ellipse
                            key={`halo-${cid}`}
                            cx={mx}
                            cy={my}
                            rx={rx}
                            ry={ry}
                            fill={col}
                            fillOpacity={dimmed ? 0.02 : activeCluster === cid ? 0.14 : 0.07}
                            stroke={col}
                            strokeOpacity={dimmed ? 0.06 : activeCluster === cid ? 0.45 : 0.18}
                            strokeDasharray="3 3"
                          />
                        );
                      })}
                      {/* Individual mistake dots */}
                      {mapped.map((p: any, i: number) => {
                        const col = CLUSTER_COLORS[p.cluster % CLUSTER_COLORS.length];
                        const r = Math.max(3.5, Math.min(8, 3 + (p.residual || 5) / 8));
                        const dimmed = activeCluster !== null && activeCluster !== p.cluster;
                        return (
                          <circle
                            key={i}
                            cx={p.cx}
                            cy={p.cy}
                            r={hoveredDot === p ? r + 1.5 : r}
                            fill={col}
                            fillOpacity={dimmed ? 0.16 : 0.88}
                            stroke={hoveredDot === p ? 'var(--scrubber-ink, #eef1f6)' : 'var(--surface-0, #0b0d11)'}
                            strokeWidth={hoveredDot === p ? 1.5 : 1}
                            className="cursor-pointer transition-opacity"
                            onMouseEnter={() => setHoveredDot(p)}
                            onMouseLeave={() => setHoveredDot(null)}
                            onClick={() => onOpenGame(p.game_id, typeof p.ply === 'number' ? p.ply : undefined)}
                          />
                        );
                      })}
                    </>
                  );
                })()}
              </svg>

              {/* Interactive Color Legend linked to Archetypes */}
              {archetypes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {archetypes.map((a: any) => {
                    const col = CLUSTER_COLORS[a.cluster_id % CLUSTER_COLORS.length];
                    const isSel = (pinnedCluster ?? activeCluster) === a.cluster_id;
                    return (
                      <button
                        key={a.cluster_id}
                        type="button"
                        onMouseEnter={() => { if (pinnedCluster === null) setActiveCluster(a.cluster_id); }}
                        onMouseLeave={() => { if (pinnedCluster === null) setActiveCluster(null); }}
                        onClick={() => {
                          setPinnedCluster((cur) => {
                            const next = cur === a.cluster_id ? null : a.cluster_id;
                            setActiveCluster(next);
                            return next;
                          });
                        }}
                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] border transition cursor-pointer ${
                          isSel
                            ? 'bg-white/10 border-white/25 text-white'
                            : 'bg-white/[0.03] border-white/[0.06] text-slate-300 hover:bg-white/[0.07]'
                        }`}
                      >
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: col }} />
                        <span className="truncate max-w-[170px]">{a.name}</span>
                        <span className="font-mono text-[10px] text-slate-500">{a.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="surface-2 rounded-lg px-3 py-2 text-xs text-slate-300 min-h-[34px] flex items-center justify-between gap-2">
                {hoveredDot ? (
                  <>
                    <span className="truncate">
                      <span
                        className="inline-block w-2 h-2 rounded-full mr-1.5 align-middle"
                        style={{ backgroundColor: CLUSTER_COLORS[hoveredDot.cluster % CLUSTER_COLORS.length] }}
                      />
                      <strong className="font-mono text-rose-300">{hoveredDot.move}</strong>
                      <span className="text-slate-500 mx-1">→</span>
                      <strong className="font-mono text-emerald-400">{hoveredDot.best}</strong>
                      {hoveredArch && <span className="text-slate-400"> · {hoveredArch.name}</span>}
                    </span>
                    <span className="font-mono text-rose-300 shrink-0">+{hoveredDot.residual}%</span>
                  </>
                ) : (
                  <span className="text-slate-400">Hover a dot or archetype to inspect · click any dot to open that game.</span>
                )}
              </div>
            </>
          )}
        </div>

        {/* Recurring Weakness Archetypes Ranked by Elo Leverage */}
        <div className="surface-1 rounded-xl p-4 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-rose-300 inline-flex items-center gap-1.5">
            Weakness Archetypes
            <InfoTooltip
              title="Recurring Weakness Archetypes & Elo Leverage"
              body="Each archetype matches a colored cluster on the Mistake Map, ranked by Elo Leverage (frequency × average Residual Error vs. peers)."
            />
          </div>
          {archetypes.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">Need ≥6 personal leaks across multiple games to cluster archetypes.</div>
          ) : (
            <div className="divide-y divide-white/[0.05] rounded-lg overflow-hidden border border-white/[0.06]">
              {archetypes.map((a: any) => {
                const col = CLUSTER_COLORS[a.cluster_id % CLUSTER_COLORS.length];
                const isSel = activeCluster === a.cluster_id;
                return (
                  <div
                    key={a.cluster_id}
                    onMouseEnter={() => setActiveCluster(a.cluster_id)}
                    onMouseLeave={() => setActiveCluster(null)}
                    className={`px-3 py-2.5 space-y-1 transition cursor-pointer ${
                      isSel ? 'bg-white/[0.07]' : 'hover:bg-white/[0.04]'
                    }`}
                    style={{ borderLeft: `3px solid ${col}` }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-white flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: col }} />
                        <span className="truncate">{a.name}</span>
                      </span>
                      <span className="font-mono text-rose-300 tabular-nums shrink-0">
                        +{a.avg_residual}% · {a.distinct_games}g
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 pl-4.5 flex items-center justify-between gap-2">
                      <span>
                        Think {a.avg_think_s}s ({a.avg_clock_pct}% clk)
                        {a.traits?.length > 0 ? ` · ${a.traits.join(' · ')}` : ''}
                      </span>
                      {onDrillMotif && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const nm = String(a.name || '').toLowerCase();
                            const guess = nm.includes('endgame')
                              ? 'endgame'
                              : nm.includes('quiet')
                                ? 'quietMove'
                                : nm.includes('opening')
                                  ? 'opening'
                                  : nm.includes('defen')
                                    ? 'defensiveMove'
                                    : nm.includes('king')
                                      ? 'exposedKing'
                                      : 'crushing';
                            onDrillMotif(guess);
                          }}
                          className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-[10px] font-medium shrink-0"
                        >
                          Drill Bank →
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
        );
      })()}

      {/* Premature Resignation Autopsy + Cognitive Horizon + 3-Timescale Adaptation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" /> Premature Resignation Autopsy
              <InfoTooltip
                title="Premature Resignation Autopsy"
                body="Scans your resigned games (filtering out AFK/early disconnects) for positions where Stockfish and Maia-3 say you were still winning or very fightable — and turns them into Resignation Rescue drills."
              />
            </span>
            <button
              type="button"
              onClick={handleBulkResignAutopsy}
              disabled={auditingResigns}
              className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/35 text-rose-200 text-[11px] font-semibold flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${auditingResigns ? 'animate-spin' : ''}`} />
              {auditingResigns ? 'Auditing…' : 'Audit 50 Losses & Extract Rescues'}
            </button>
          </div>
          {resignAuditRes && (
            <div className="text-xs text-emerald-300 surface-2 rounded-lg px-3 py-2">
              Audited {resignAuditRes.audited_resignations} resignations → found {resignAuditRes.premature_found} fightable/winning resignations (+{resignAuditRes.rescue_puzzles_created} Rescue Puzzles added!).
            </div>
          )}
          {(() => {
            const list = resignAuditRes?.findings || data.premature_resignations || [];
            if (!list.length) return <div className="text-xs text-slate-400">Click Audit to scan all resigned losses for missed wins/draws.</div>;
            return (
              <div className="space-y-1.5">
                {list.slice(0, 5).map((r: any) => (
                  <button
                    key={r.game_id}
                    type="button"
                    onClick={() => onOpenGame(r.game_id)}
                    className="w-full surface-2 hover:bg-white/[0.06] rounded-lg px-3 py-2 flex items-center justify-between text-xs text-left"
                  >
                    <span className="truncate">
                      <strong className="text-white">{r.opening}</strong> · move {r.move_number}
                      {r.best_san && <span className="text-emerald-400 font-mono ml-1.5">({r.best_san})</span>}
                    </span>
                    <span className="font-mono tabular-nums text-rose-300 shrink-0">
                      SF {(r.sf_cp / 100).toFixed(1)} · H {r.human_win}%
                    </span>
                  </button>
                ))}
              </div>
            );
          })()}
        </div>

        {/* 3-Timescale Adaptation Loop Telemetry (Seconds · Hours · Days) */}
        <div className="surface-1 rounded-xl p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <Brain className="w-3.5 h-3.5" /> Adaptive Learning Loop (Seconds · Hours · Days)
            <InfoTooltip
              title="Adaptive Learning Loop"
              body="Seconds: tunes hints & feedback around your 85% accuracy target. Hours: converts recent game leaks into spaced drills. Days: tracks long-term retention and whether your real-game blindspots are dropping."
            />
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="surface-2 rounded-lg p-2.5">
              <div className="text-[10px] uppercase text-slate-400">Seconds</div>
              <div className="text-sm font-mono font-bold text-violet-300 mt-0.5 tabular-nums">
                {adapt.seconds?.rolling_accuracy_pct ?? '85'}%
              </div>
              <div className="text-[10px] text-slate-400 truncate mt-0.5">{adapt.seconds?.scaffolding_status}</div>
            </div>
            <div className="surface-2 rounded-lg p-2.5">
              <div className="text-[10px] uppercase text-slate-400">Hours</div>
              <div className="text-sm font-mono font-bold text-emerald-300 mt-0.5 tabular-nums">
                {adapt.hours?.total_cards ?? 0} cards
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">{adapt.hours?.puzzle_cards ?? 0}p / {adapt.hours?.opening_cards ?? 0}o</div>
            </div>
            <div className="surface-2 rounded-lg p-2.5">
              <div className="text-[10px] uppercase text-slate-400">Days Transfer</div>
              <div className="text-sm font-mono font-bold text-amber-300 mt-0.5 tabular-nums">
                {adapt.days?.delayed_retention_pct !== null && adapt.days?.delayed_retention_pct !== undefined
                  ? `${adapt.days.delayed_retention_pct}%`
                  : `${adapt.days?.total_reviews ?? 0} rev`}
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5">
                {adapt.days?.real_game_transfer ? `Blindspots ${adapt.days.real_game_transfer.delta >= 0 ? '+' : ''}${adapt.days.real_game_transfer.delta}/game` : 'Tracking transfer'}
              </div>
            </div>
          </div>

          {/* Co-Optimized Sensory UX Bandit Summary */}
          {adapt.days?.sensory_bandit && (
            <div className="surface-2 rounded-lg p-2.5 flex items-center justify-between gap-2 text-[11px]">
              <div className="min-w-0">
                <span className="text-slate-400">Sensory UX Bandit: </span>
                <strong className="text-emerald-300">{adapt.days.best_sensory_label || 'Harmonic Combo'}</strong>
                <span className="text-slate-500 ml-1.5 font-mono">({adapt.days.sensory_policy === 'auto' ? 'auto' : 'pinned'})</span>
              </div>
              <div className="font-mono tabular-nums text-slate-300 shrink-0">
                {adapt.days.avg_engagement_pct !== null && adapt.days.avg_engagement_pct !== undefined
                  ? `Engage ${adapt.days.avg_engagement_pct}%`
                  : 'Calibrating'}
                {adapt.days.avg_inter_trial_s ? ` · ${adapt.days.avg_inter_trial_s}s flow` : ''}
              </div>
            </div>
          )}

          <div className="space-y-1 max-h-36 overflow-y-auto">
            {(adapt.hours?.recent_events || []).slice(0, 5).map((ev: any, i: number) => (
              <div key={i} className="text-[11px] flex items-start gap-2 text-slate-300">
                <span className={`px-1.5 py-0.2 rounded font-mono uppercase text-[9.5px] shrink-0 mt-0.5 ${
                  ev.timescale === 'seconds'
                    ? 'bg-violet-500/20 text-violet-300'
                    : ev.timescale === 'hours'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-amber-500/20 text-amber-300'
                }`}>
                  {ev.timescale}
                </span>
                <span className="leading-snug">{ev.action}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Signature Strengths & Hall of Fame Best Moves Across All 7 Metrics */}
      {data.strengths_showcase && (data.strengths_showcase.total_standout_moves > 0 || (data.strengths_showcase.hall_of_fame || []).length > 0) && (
        <div className="surface-1 rounded-xl p-4 space-y-3 border border-emerald-500/25">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
              <Award className="w-4 h-4 text-amber-300" /> Your Signature Strengths &amp; Best Moves
              <InfoTooltip
                title="Multi-Metric Strength Profile"
                body="Celebrates your best moves across 7 Beyond-Stockfish signals (Peer Outperformers, Deep-Think Payoffs, Clutch Only-Moves, Master Instincts, Pressure Setters, Quiet Gems, and Nerves of Steel) — click any Hall-of-Fame move to inspect the game."
              />
            </div>
            <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums">
              {data.strengths_showcase.comebacks_saved > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-200 border border-emerald-500/30">
                  {data.strengths_showcase.comebacks_saved} comeback{data.strengths_showcase.comebacks_saved === 1 ? '' : 's'} saved
                </span>
              )}
              {data.strengths_showcase.best_precision_streak >= 8 && (
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-200 border border-cyan-500/30">
                  Best streak: {data.strengths_showcase.best_precision_streak} moves
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[11px] font-mono tabular-nums">
            {(
              [
                ['peer_outperformer', 'Peer Outperformers', 'bg-emerald-500/15 text-emerald-200 border-emerald-500/30'],
                ['deep_think_payoff', 'Deep-Think Payoffs', 'bg-cyan-500/15 text-cyan-200 border-cyan-500/30'],
                ['clutch_only_move', 'Clutch Only-Moves', 'bg-emerald-500/15 text-emerald-200 border-emerald-500/30'],
                ['master_instinct', 'Master Instincts', 'bg-violet-500/15 text-violet-200 border-violet-500/30'],
                ['pressure_setter', 'Pressure Setters', 'bg-amber-500/15 text-amber-200 border-amber-500/30'],
                ['quiet_gem', 'Quiet / Retreating Gems', 'bg-sky-500/15 text-sky-200 border-sky-500/30'],
                ['fortress_defense', 'Nerves of Steel', 'bg-teal-500/15 text-teal-200 border-teal-500/30'],
              ] as const
            )
              .filter(([k]) => (data.strengths_showcase.counts?.[k] || 0) > 0)
              .map(([k, lbl, cls]) => (
                <span key={k} className={`px-2 py-0.5 rounded-md border ${cls}`}>
                  {lbl}: <strong>{data.strengths_showcase.counts[k]}</strong>
                </span>
              ))}
          </div>

          {(data.strengths_showcase.hall_of_fame || []).length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {data.strengths_showcase.hall_of_fame.map((m: any, idx: number) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onOpenGame(m.game_id)}
                  className="surface-2 hover:bg-emerald-500/[0.08] rounded-lg p-2.5 text-left space-y-1 transition border border-white/[0.05] hover:border-emerald-500/30"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-bold text-emerald-300 flex items-center gap-1">
                      <Star className="w-3 h-3 text-amber-300" /> {m.move}{m.symbol}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-200 text-[10px] font-semibold">
                      {m.label}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 leading-snug line-clamp-2">{m.reason}</div>
                  <div className="text-[10px] text-slate-500 font-mono truncate">
                    vs {m.opponent} · {m.opening}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Cognitive Horizon Depth + Beginner Magnets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="surface-1 rounded-xl p-4 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-amber-300" /> Cognitive Horizon Depth (Where Blunders Fail)
            <InfoTooltip
              title="Cognitive Horizon Depth"
              body="Measures how many half-moves (plies) deep it takes Stockfish to refute your major blunders: 1-ply = immediate hanging piece, 2-ply = simple tactic/reply, 3–4+ ply = deeper calculation."
            />
          </div>
          {Object.keys(horizon).length === 0 ? (
            <div className="text-xs text-slate-400">Analyze games to measure 1-ply vs 2-ply vs deep calculation horizons.</div>
          ) : (
            <div className="space-y-2">
              {Object.entries(horizon).map(([k, v]: [string, any]) => (
                <div key={k} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-300">{k}</span>
                    <span className="font-mono text-slate-200 tabular-nums">{v.pct}% ({v.count})</span>
                  </div>
                  <div className="h-2 rounded-full bg-white/[0.06] overflow-hidden">
                    <div className="h-full bg-rose-400 rounded-full" style={{ width: `${v.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="surface-1 rounded-xl p-4 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
            <Flame className="w-3.5 h-3.5" /> Beginner Magnets Fallen For (π₂₅₀₀ − π₉₀₀)
            <InfoTooltip
              title="Beginner Magnets (Skill Gradient)"
              body="Compares how often a 2500 player vs. a 900 player chooses your played move in Maia-3. Large negative values mean the move is a classic low-Elo magnet that strong players instinctively reject."
            />
          </div>
          {(data.skill_gradient?.top_magnets || []).length === 0 ? (
            <div className="text-xs text-slate-400">No Beginner Magnets flagged yet. Master instincts played: {data.skill_gradient?.master_instincts_count || 0}.</div>
          ) : (
            <div className="space-y-1.5">
              {data.skill_gradient.top_magnets.map((m: any, i: number) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onOpenGame(m.game_id)}
                  className="w-full surface-2 hover:bg-white/[0.06] rounded-lg px-3 py-2 flex items-center justify-between text-xs"
                >
                  <span className="font-mono text-white">
                    {m.move} <span className="text-emerald-400">(best {m.best})</span>
                  </span>
                  <span className="font-mono tabular-nums text-rose-300">
                    grad {m.grad} · -{m.delta_win}% {m.think_s !== null ? `· ${m.think_s}s` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
