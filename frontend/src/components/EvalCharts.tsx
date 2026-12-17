import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PlyRecord } from '../types/chess';

interface EvalChartsProps {
  plies: PlyRecord[];
  activePly: number;
  onSelectPly: (ply: number) => void;
  focusColor: 'white' | 'black';
}

type LaneId = 'clock_voc' | 'complexity' | 'skew_residual' | 'skill_entropy';

const LANE_META: Array<{ id: LaneId; label: string; hint: string }> = [
  { id: 'clock_voc', label: 'Clock & Think Value', hint: 'Time spent (s) vs how much extra thinking paid off' },
  { id: 'complexity', label: 'Sharpness & Tension', hint: 'Position fragility, piece tension & only-move gap' },
  { id: 'skew_residual', label: 'Human vs. Engine', hint: 'Human–Engine gap & personal miss vs your peers' },
  { id: 'skill_entropy', label: 'Mastery & Options', hint: 'Master instinct vs beginner trap & number of candidate moves' },
];

const STANDOUT_MOTIFS = new Set([
  'peer_outperformer',
  'clutch_only_move',
  'master_instinct',
  'quiet_gem',
  'deep_think_payoff',
  'fortress_defense',
]);

function loadSavedLanes(): LaneId[] {
  try {
    const raw = localStorage.getItem('pavlov_eval_lanes_v1');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = new Set<string>(LANE_META.map((l) => l.id));
      return parsed.filter((x): x is LaneId => typeof x === 'string' && valid.has(x));
    }
  } catch {}
  return [];
}

/**
 * Multi-Lane Synchronized Chess Telemetry Timeline:
 *  - Primary lane: clean SF Win% + Maia-3 Human Win% + Blindspot / Standout markers
 *  - 4 toggleable synchronized sub-lanes (Clock & VOC, Complexity, Skew & Residual, Skill & Entropy)
 *  - Exact ResizeObserver pixel mapping (zero SVG letterboxing), shared active scrubber + hover readout
 */
export const EvalCharts: React.FC<EvalChartsProps> = ({ plies, activePly, onSelectPly, focusColor }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [chartW, setChartW] = useState(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [openLanes, setOpenLanes] = useState<LaneId[]>(loadSavedLanes);
  const [showMaia, setShowMaia] = useState(true);
  const [showStandouts, setShowStandouts] = useState(true);
  const [showCrossroads, setShowCrossroads] = useState(true);

  const isCrossroadsPly = (p?: PlyRecord | null): boolean => {
    if (!p || p.ply < 4 || !p.sf_best_uci) return false;
    const m0 = p.maia_top?.[0];
    return Boolean(m0?.uci && m0.uci !== p.sf_best_uci && (p.voc || 0) >= 8);
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect?.width || 560);
      if (w >= 120) setChartW(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toggleLane = (id: LaneId) => {
    setOpenLanes((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem('pavlov_eval_lanes_v1', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const toWhiteWin = (p: PlyRecord, val: number) => (p.color === 'white' ? val : 100 - val);

  const stats = useMemo(() => {
    if (!plies.length) return null;
    const lastPly = plies[plies.length - 1];
    const sfSeries = [...plies.map((p) => toWhiteWin(p, p.sf_best_win)), toWhiteWin(lastPly, lastPly.played_win)];
    const maiaSeries = [...plies.map((p) => toWhiteWin(p, p.human_win_pct)), toWhiteWin(lastPly, lastPly.human_win_pct)];

    // Robust 95th-percentile cap for think time so a single long tank doesn't flatten the rest
    const focusThinks = plies
      .filter((p) => p.is_focus && p.think_time !== null && p.think_time >= 0)
      .map((p) => p.think_time as number)
      .sort((a, b) => a - b);
    const p95Think = focusThinks.length
      ? focusThinks[Math.min(focusThinks.length - 1, Math.floor(focusThinks.length * 0.92))]
      : 30;
    const maxThink = Math.max(10, p95Think * 1.15);

    const maxVoc = Math.max(12, ...plies.map((p) => (p.is_focus ? p.voc || 0 : 0)));
    const maxFrag = Math.max(0.35, ...plies.map((p) => p.fragility || 0));
    const maxTension = Math.max(8, ...plies.map((p) => p.tension || 0));
    const maxOnlyMove = Math.max(15, ...plies.map((p) => p.only_move_gap || 0));
    const maxSkew = Math.max(20, ...plies.map((p) => Math.abs(p.human_engine_skew || 0)));
    const maxResidual = Math.max(12, ...plies.map((p) => (p.is_focus ? Math.max(0, p.residual_err || 0) : 0)));
    const maxGrad = Math.max(0.35, ...plies.map((p) => (p.is_focus ? Math.abs(p.skill_grad_played || 0) : 0)));
    const maxEntropy = Math.max(2.0, ...plies.map((p) => p.policy_entropy || 0));

    return {
      sfSeries,
      maiaSeries,
      maxThink,
      maxVoc,
      maxFrag,
      maxTension,
      maxOnlyMove,
      maxSkew,
      maxResidual,
      maxGrad,
      maxEntropy,
      hasThinkData: focusThinks.length > 0,
    };
  }, [plies]);

  if (!plies.length || !stats) return null;

  const padX = 6;
  const n = Math.max(1, stats.sfSeries.length - 1);
  const innerW = Math.max(80, chartW - padX * 2);
  const sx = (i: number) => padX + (i / n) * innerW;
  const barW = Math.max(2.5, Math.min(8, innerW / Math.max(12, plies.length * 1.35)));

  const clientXToIdx = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const rel = (x - padX) / Math.max(1, rect.width - padX * 2);
    return Math.max(0, Math.min(plies.length, Math.round(rel * n)));
  };

  const handleSvgMove = (e: React.MouseEvent<SVGSVGElement>) => {
    setHoverIdx(clientXToIdx(e));
  };
  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    onSelectPly(clientXToIdx(e));
  };

  // Active inspection ply (prefer hovered ply, fall back to activePly)
  const inspectIdx = hoverIdx !== null ? hoverIdx : activePly;
  const inspectPly = inspectIdx < plies.length ? plies[inspectIdx] : plies[plies.length - 1];
  const isFinalInspect = inspectIdx >= plies.length;

  // Primary Win% lane geometry
  const mainH = 108;
  const mainPadY = 10;
  const syWin = (pct: number) => mainPadY + (1 - Math.max(0, Math.min(100, pct)) / 100) * (mainH - mainPadY * 2);
  const sfPts = stats.sfSeries.map((w, i) => `${sx(i).toFixed(1)},${syWin(w).toFixed(1)}`).join(' ');
  const maiaPts = stats.maiaSeries.map((w, i) => `${sx(i).toFixed(1)},${syWin(w).toFixed(1)}`).join(' ');
  const areaPts = `${sx(0).toFixed(1)},${syWin(50).toFixed(1)} ${sfPts} ${sx(stats.sfSeries.length - 1).toFixed(1)},${syWin(50).toFixed(1)}`;

  const renderScrubbers = (h: number) => (
    <>
      {hoverIdx !== null && hoverIdx >= 0 && hoverIdx <= plies.length && (
        <line
          x1={sx(hoverIdx)}
          y1={2}
          x2={sx(hoverIdx)}
          y2={h - 2}
          stroke="var(--scrubber-ink, #eef1f6)"
          strokeWidth={1}
          strokeDasharray="3 3"
          opacity={0.42}
          pointerEvents="none"
        />
      )}
      {activePly >= 0 && activePly <= plies.length && (
        <line
          x1={sx(activePly)}
          y1={2}
          x2={sx(activePly)}
          y2={h - 2}
          stroke="var(--scrubber-ink, #eef1f6)"
          strokeWidth={1.5}
          opacity={0.85}
          pointerEvents="none"
        />
      )}
    </>
  );

  const subH = 62;
  const subPadY = 6;
  const syUnit = (frac: number) => subPadY + (1 - Math.max(0, Math.min(1, frac))) * (subH - subPadY * 2);
  const syBipolar = (frac: number) => {
    const c = Math.max(-1, Math.min(1, frac));
    return subPadY + ((1 - c) / 2) * (subH - subPadY * 2);
  };
  const midSubY = subH / 2;

  return (
    <div
      className="surface-1 rounded-xl p-3 space-y-2.5"
      onMouseLeave={() => setHoverIdx(null)}
    >
      {/* Top Header: Live Inspect Readout + Interactive Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold uppercase tracking-wider text-slate-300">Win%</span>
          {inspectPly && (
            <span className="font-mono tabular-nums text-slate-300 truncate">
              {isFinalInspect
                ? `Final · SF ${Math.round(stats.sfSeries[stats.sfSeries.length - 1])}%`
                : `${inspectPly.move_number}${inspectPly.color === 'black' ? '…' : '.'}${inspectPly.san} · SF ${Math.round(stats.sfSeries[inspectIdx])}%`}
              {showMaia && !isFinalInspect ? ` · Maia ${Math.round(stats.maiaSeries[inspectIdx])}%` : ''}
              {!isFinalInspect && isCrossroadsPly(inspectPly) && inspectPly.maia_top?.[0]
                ? ` · ◆ ${inspectPly.maia_top[0].san} −${Math.round(inspectPly.voc)} pp`
                : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="inline-flex items-center gap-1 text-slate-300">
            <span className="w-2.5 h-0.5 bg-emerald-400 inline-block" /> SF
          </span>
          <button
            type="button"
            onClick={() => setShowMaia((v) => !v)}
            className={`inline-flex items-center gap-1 transition cursor-pointer ${
              showMaia ? 'text-slate-200' : 'text-slate-500 opacity-50 line-through'
            }`}
            title="Toggle Maia-3 Human Win% curve"
          >
            <span className="w-2.5 h-0.5 bg-violet-400 inline-block border-t border-dashed" /> Maia
          </button>
          <button
            type="button"
            onClick={() => setShowCrossroads((v) => !v)}
            className={`inline-flex items-center gap-1 transition cursor-pointer ${
              showCrossroads ? 'text-amber-200' : 'text-slate-500 opacity-50 line-through'
            }`}
            title="Crossroads · Cyan = Stockfish, amber = Maia, gray = other move, outline = opponent"
          >
            <span className="w-2 h-2 rotate-45 bg-amber-400 inline-block" /> Crossroads
          </button>
          <button
            type="button"
            onClick={() => setShowStandouts((v) => !v)}
            className={`inline-flex items-center gap-1 transition cursor-pointer ${
              showStandouts ? 'text-slate-200' : 'text-slate-500 opacity-50 line-through'
            }`}
            title="Toggle Standout Move dots"
          >
            <span className="w-2 h-2 rounded-full bg-cyan-400 inline-block" /> Good
          </button>
          <span className="inline-flex items-center gap-1 text-slate-300">
            <span className="w-2 h-2 rounded-full bg-rose-500 inline-block" /> Blindspot
          </span>
        </div>
      </div>

      {/* Primary Win% SVG (pixel-exact width via ResizeObserver) */}
      <div ref={containerRef} className="w-full">
        <svg
          width={chartW}
          height={mainH}
          viewBox={`0 0 ${chartW} ${mainH}`}
          className="block w-full cursor-pointer select-none"
          onMouseMove={handleSvgMove}
          onClick={handleSvgClick}
        >
          <line
            x1={padX}
            y1={syWin(50)}
            x2={chartW - padX}
            y2={syWin(50)}
            stroke="var(--chart-grid, rgba(255,255,255,0.12))"
            strokeDasharray="3,3"
          />
          <text x={padX + 2} y={11} fontSize="9" fill="var(--ink-muted, #8b95a7)" opacity={0.7}>
            White ↑
          </text>
          <text x={padX + 2} y={mainH - 4} fontSize="9" fill="var(--ink-muted, #8b95a7)" opacity={0.7}>
            Black ↓
          </text>
          <polygon points={areaPts} fill="#10b981" opacity={0.12} />
          <polyline points={sfPts} fill="none" stroke="#10b981" strokeWidth="2" strokeLinejoin="round" />
          {showMaia && (
            <polyline
              points={maiaPts}
              fill="none"
              stroke="#a78bfa"
              strokeWidth="1.5"
              strokeDasharray="4,3"
              opacity={0.85}
            />
          )}

          {/* Standout Move Dots */}
          {showStandouts &&
            plies.map((p, i) => {
              if (!p.is_focus || p.mistake_type === 'personal_blindspot') return null;
              if (!p.motifs?.some((m) => STANDOUT_MOTIFS.has(m))) return null;
              const isBrilliant =
                p.motifs.includes('peer_outperformer') || p.motifs.includes('clutch_only_move');
              return (
                <circle
                  key={`st-${i}`}
                  cx={sx(i)}
                  cy={syWin(stats.sfSeries[i])}
                  r={isBrilliant ? 3.8 : 3}
                  fill={isBrilliant ? '#22d3ee' : '#34d399'}
                  stroke="var(--surface-1, #0b0d11)"
                  strokeWidth={1.2}
                />
              );
            })}

          {/* Personal Blindspot Dots */}
          {plies.map((p, i) => {
            if (!p.is_focus || p.mistake_type !== 'personal_blindspot') return null;
            return (
              <circle
                key={`bs-${i}`}
                cx={sx(i)}
                cy={syWin(stats.sfSeries[i])}
                r={4.2}
                fill="#f43f5e"
                stroke="var(--surface-1, #0b0d11)"
                strokeWidth={1.2}
              />
            );
          })}

          {/* Engine vs Human Crossroads Diamonds (SF != Maia by >= 8 percentage points) */}
          {showCrossroads &&
            plies.map((p, i) => {
              if (!isCrossroadsPly(p)) return null;
              const cx = sx(i);
              const cy = syWin(stats.sfSeries[i]);
              const overrode = p.uci === p.sf_best_uci;
              const r = p.is_focus ? 6.5 : 3.2;
              const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
              return (
                <polygon
                  key={`cr-${i}`}
                  onClick={e => { e.stopPropagation(); onSelectPly(i); }}
                  points={pts}
                  fill={p.is_focus ? (overrode ? '#22d3ee' : p.uci === p.maia_top[0].uci ? '#f59e0b' : '#94a3b8') : 'none'}
                  stroke={p.is_focus ? 'var(--surface-1, #0b0d11)' : '#a78bfa'}
                  strokeWidth={p.is_focus ? 1.2 : 1.1}
                  opacity={p.is_focus ? 0.95 : 0.65}
                />
              );
            })}

          {renderScrubbers(mainH)}
        </svg>

        {/* Toggleable Synchronized Sub-Lanes */}
        {openLanes.map((laneId) => {
          if (laneId === 'clock_voc') {
            const vocPts = plies
              .map((p, i) => `${sx(i).toFixed(1)},${syUnit((p.is_focus ? p.voc || 0 : 0) / stats.maxVoc).toFixed(1)}`)
              .join(' ');
            return (
              <div key={laneId} className="pt-2 mt-2 border-t border-white/[0.06] space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold uppercase tracking-wider text-slate-300">Clock &amp; VOC</span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-sky-400/70 inline-block" /> Think
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-0.5 bg-amber-400 inline-block" /> VOC
                    </span>
                  </div>
                  {inspectPly && !isFinalInspect && (
                    <span className="font-mono tabular-nums text-slate-300">
                      {inspectPly.think_time !== null ? `${inspectPly.think_time.toFixed(1)}s` : '—'} · VOC +{(inspectPly.voc || 0).toFixed(1)}%
                    </span>
                  )}
                </div>
                <svg
                  width={chartW}
                  height={subH}
                  viewBox={`0 0 ${chartW} ${subH}`}
                  className="block w-full cursor-pointer select-none"
                  onMouseMove={handleSvgMove}
                  onClick={handleSvgClick}
                >
                  <line
                    x1={padX}
                    y1={subH - subPadY}
                    x2={chartW - padX}
                    y2={subH - subPadY}
                    stroke="var(--chart-grid, rgba(255,255,255,0.1))"
                  />
                  {stats.hasThinkData &&
                    plies.map((p, i) => {
                      if (!p.is_focus || p.think_time === null || p.think_time <= 0) return null;
                      const frac = Math.min(1, p.think_time / stats.maxThink);
                      const y = syUnit(frac);
                      const h = Math.max(2, subH - subPadY - y);
                      return (
                        <rect
                          key={`tk-${i}`}
                          x={sx(i) - barW / 2}
                          y={y}
                          width={barW}
                          height={h}
                          rx={1.5}
                          fill="#38bdf8"
                          opacity={0.52}
                        />
                      );
                    })}
                  <polyline points={vocPts} fill="none" stroke="#f59e0b" strokeWidth="1.7" strokeLinejoin="round" />
                  {renderScrubbers(subH)}
                </svg>
              </div>
            );
          }

          if (laneId === 'complexity') {
            const tensPts = plies
              .map((p, i) => `${sx(i).toFixed(1)},${syUnit((p.tension || 0) / stats.maxTension).toFixed(1)}`)
              .join(' ');
            const omPts = plies
              .map((p, i) => `${sx(i).toFixed(1)},${syUnit((p.only_move_gap || 0) / stats.maxOnlyMove).toFixed(1)}`)
              .join(' ');
            return (
              <div key={laneId} className="pt-2 mt-2 border-t border-white/[0.06] space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold uppercase tracking-wider text-slate-300">Complexity</span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-amber-400/75 inline-block" /> Fragility
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-0.5 bg-rose-400 inline-block" /> Tension
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-0.5 bg-cyan-400 inline-block" /> Only-Move
                    </span>
                  </div>
                  {inspectPly && !isFinalInspect && (
                    <span className="font-mono tabular-nums text-slate-300">
                      F {(inspectPly.fragility || 0).toFixed(2)} · T {Math.round(inspectPly.tension || 0)} · OM {(inspectPly.only_move_gap || 0).toFixed(0)}%
                    </span>
                  )}
                </div>
                <svg
                  width={chartW}
                  height={subH}
                  viewBox={`0 0 ${chartW} ${subH}`}
                  className="block w-full cursor-pointer select-none"
                  onMouseMove={handleSvgMove}
                  onClick={handleSvgClick}
                >
                  <line
                    x1={padX}
                    y1={subH - subPadY}
                    x2={chartW - padX}
                    y2={subH - subPadY}
                    stroke="var(--chart-grid, rgba(255,255,255,0.1))"
                  />
                  {plies.map((p, i) => {
                    const frac = (p.fragility || 0) / stats.maxFrag;
                    if (frac <= 0.03) return null;
                    const y = syUnit(frac);
                    const h = Math.max(2, subH - subPadY - y);
                    return (
                      <rect
                        key={`fg-${i}`}
                        x={sx(i) - barW / 2}
                        y={y}
                        width={barW}
                        height={h}
                        rx={1.5}
                        fill="#f59e0b"
                        opacity={0.48}
                      />
                    );
                  })}
                  <polyline points={tensPts} fill="none" stroke="#fb7185" strokeWidth="1.6" strokeLinejoin="round" />
                  <polyline
                    points={omPts}
                    fill="none"
                    stroke="#22d3ee"
                    strokeWidth="1.4"
                    strokeDasharray="3,2"
                    opacity={0.85}
                  />
                  {renderScrubbers(subH)}
                </svg>
              </div>
            );
          }

          if (laneId === 'skew_residual') {
            const skewPts = plies
              .map((p, i) => `${sx(i).toFixed(1)},${syBipolar((p.human_engine_skew || 0) / stats.maxSkew).toFixed(1)}`)
              .join(' ');
            return (
              <div key={laneId} className="pt-2 mt-2 border-t border-white/[0.06] space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                  <div className="flex items-center gap-2.5">
                    <span className="font-semibold uppercase tracking-wider text-slate-300">Skew &amp; Residual</span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-0.5 bg-violet-400 inline-block" /> Human Skew
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-rose-500/75 inline-block" /> Residual Err
                    </span>
                  </div>
                  {inspectPly && !isFinalInspect && (
                    <span className="font-mono tabular-nums text-slate-300">
                      Skew {inspectPly.human_engine_skew > 0 ? '+' : ''}{Math.round(inspectPly.human_engine_skew || 0)}% · Res {inspectPly.residual_err > 0 ? '+' : ''}{(inspectPly.residual_err || 0).toFixed(1)}%
                    </span>
                  )}
                </div>
                <svg
                  width={chartW}
                  height={subH}
                  viewBox={`0 0 ${chartW} ${subH}`}
                  className="block w-full cursor-pointer select-none"
                  onMouseMove={handleSvgMove}
                  onClick={handleSvgClick}
                >
                  <line
                    x1={padX}
                    y1={midSubY}
                    x2={chartW - padX}
                    y2={midSubY}
                    stroke="var(--chart-grid, rgba(255,255,255,0.12))"
                    strokeDasharray="3,3"
                  />
                  {plies.map((p, i) => {
                    if (!p.is_focus || (p.residual_err || 0) <= 1.0) return null;
                    const frac = Math.min(1, (p.residual_err || 0) / stats.maxResidual);
                    const y = syUnit(frac);
                    const h = Math.max(2, subH - subPadY - y);
                    return (
                      <rect
                        key={`rs-${i}`}
                        x={sx(i) - barW / 2}
                        y={y}
                        width={barW}
                        height={h}
                        rx={1.5}
                        fill="#f43f5e"
                        opacity={0.55}
                      />
                    );
                  })}
                  <polyline points={skewPts} fill="none" stroke="#a78bfa" strokeWidth="1.7" strokeLinejoin="round" />
                  {renderScrubbers(subH)}
                </svg>
              </div>
            );
          }

          // skill_entropy
          const entPts = plies
            .map((p, i) => `${sx(i).toFixed(1)},${syUnit((p.policy_entropy || 0) / stats.maxEntropy).toFixed(1)}`)
            .join(' ');
          return (
            <div key={laneId} className="pt-2 mt-2 border-t border-white/[0.06] space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-400">
                <div className="flex items-center gap-2.5">
                  <span className="font-semibold uppercase tracking-wider text-slate-300">Mastery &amp; Options</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-xs bg-emerald-400/80 inline-block" /> Master
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-xs bg-rose-400/80 inline-block" /> Trap
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-sky-400 inline-block" /> Options
                  </span>
                </div>
                {inspectPly && !isFinalInspect && (
                  <span className="font-mono tabular-nums text-slate-300">
                    Grad {inspectPly.skill_grad_played > 0 ? '+' : ''}{(inspectPly.skill_grad_played || 0).toFixed(2)} · H {(inspectPly.policy_entropy || 0).toFixed(2)}
                  </span>
                )}
              </div>
              <svg
                width={chartW}
                height={subH}
                viewBox={`0 0 ${chartW} ${subH}`}
                className="block w-full cursor-pointer select-none"
                onMouseMove={handleSvgMove}
                onClick={handleSvgClick}
              >
                <line
                  x1={padX}
                  y1={midSubY}
                  x2={chartW - padX}
                  y2={midSubY}
                  stroke="var(--chart-grid, rgba(255,255,255,0.12))"
                  strokeDasharray="3,3"
                />
                {plies.map((p, i) => {
                  if (!p.is_focus) return null;
                  const g = p.skill_grad_played || 0;
                  if (Math.abs(g) < 0.03) return null;
                  const yVal = syBipolar(g / stats.maxGrad);
                  const top = Math.min(midSubY, yVal);
                  const h = Math.max(2, Math.abs(yVal - midSubY));
                  return (
                    <rect
                      key={`sg-${i}`}
                      x={sx(i) - barW / 2}
                      y={top}
                      width={barW}
                      height={h}
                      rx={1.5}
                      fill={g >= 0 ? '#10b981' : '#f43f5e'}
                      opacity={0.68}
                    />
                  );
                })}
                <polyline points={entPts} fill="none" stroke="#38bdf8" strokeWidth="1.5" opacity={0.8} strokeLinejoin="round" />
                {renderScrubbers(subH)}
              </svg>
            </div>
          );
        })}
      </div>

      {/* Footer: Move Axis + Toggleable Metric Lane Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
        <div className="flex items-center gap-1.5 flex-wrap">
          {LANE_META.map((lm) => {
            const active = openLanes.includes(lm.id);
            return (
              <button
                key={lm.id}
                type="button"
                title={lm.hint}
                onClick={() => toggleLane(lm.id)}
                className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition cursor-pointer border ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-white/[0.04] text-slate-400 border-white/[0.07] hover:text-slate-200 hover:bg-white/[0.08]'
                }`}
              >
                {active ? '✓ ' : '+ '}
                {lm.label}
              </button>
            );
          })}
        </div>
        <div className="text-[10px] font-mono text-slate-500 tabular-nums shrink-0">
          Move 1 – {Math.ceil(plies.length / 2)} · {focusColor}
        </div>
      </div>
    </div>
  );
};
