import React from 'react';
import { CheckCircle2, Circle, Loader2 } from 'lucide-react';

export interface InsightStageState {
  id: string;
  code: string;
  title: string;
  status: 'queued' | 'running' | 'done';
  detail: string;
  elapsedMs?: number;
}

export interface EloSweepPoint {
  elo: number;
  mean_ll: number;
}

export interface InsightLogLine {
  id: number;
  elapsedMs: number;
  text: string;
  kind: 'stage' | 'elo' | 'done';
}

export const INITIAL_INSIGHT_STAGES: InsightStageState[] = [
  { id: 'corpus_index', code: '01', title: 'Load Game Archive', status: 'queued', detail: 'Waiting…' },
  { id: 'tempo_contagion', code: '02', title: 'Clock & Tempo Analysis', status: 'queued', detail: 'Waiting…' },
  { id: 'graph_voc', code: '03', title: 'Fragility, Tension & VOC', status: 'queued', detail: 'Waiting…' },
  { id: 'spatial_horizon', code: '04', title: 'Spatial & Horizon Depth', status: 'queued', detail: 'Waiting…' },
  { id: 'embedding_pca', code: '05', title: 'Position Archetypes', status: 'queued', detail: 'Waiting…' },
  { id: 'maia_ghost_sweep', code: '06', title: 'Maia-3 Elo Spectrum', status: 'queued', detail: 'Waiting…' },
  { id: 'adaptation_sync', code: '07', title: 'Training Telemetry', status: 'queued', detail: 'Waiting…' },
];

interface InsightsSciFiLoaderProps {
  stages: InsightStageState[];
  pct: number;
  eloTicks: EloSweepPoint[];
  logs: InsightLogLine[];
  speedLabel: string;
  colorLabel: string;
}

export const InsightsSciFiLoader: React.FC<InsightsSciFiLoaderProps> = ({
  stages,
  pct,
  eloTicks,
  speedLabel,
  colorLabel,
}) => {
  const clampedPct = Math.max(0, Math.min(100, Math.round(pct)));
  const activeStage = stages.find((s) => s.status === 'running') || stages.find((s) => s.status === 'queued') || stages[stages.length - 1];
  const sweepPct = Math.min(100, Math.round((eloTicks.length / 7) * 100));

  return (
    <div className="px-3.5 sm:px-6 pt-6 max-w-2xl mx-auto">
      <div className="surface-1 rounded-xl border border-white/[0.08] p-5 space-y-5">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Computing Insights</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {speedLabel} · {colorLabel}
              {activeStage ? ` · ${activeStage.title}` : ''}
            </p>
          </div>
          <span className="text-sm font-mono font-semibold tabular-nums text-emerald-400">
            {clampedPct}%
          </span>
        </div>

        {/* Main Progress Bar */}
        <div className="w-full h-2 rounded-full bg-white/[0.07] overflow-hidden">
          <div
            className="h-full bg-emerald-400 transition-all duration-300 ease-out"
            style={{ width: `${clampedPct}%` }}
          />
        </div>

        {/* Optional Maia-3 Sweep Sub-Bar when active */}
        {eloTicks.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Maia-3 Elo sweep ({eloTicks.length}/7)</span>
              <span className="font-mono tabular-nums">{sweepPct}%</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full bg-slate-300 transition-all duration-200 ease-out"
                style={{ width: `${sweepPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Minimal Stage Checklist */}
        <div className="space-y-2 pt-1 border-t border-white/[0.06]">
          {stages.map((st) => (
            <div key={st.id} className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {st.status === 'done' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : st.status === 'running' ? (
                  <Loader2 className="w-3.5 h-3.5 text-slate-200 animate-spin shrink-0" />
                ) : (
                  <Circle className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                )}
                <span
                  className={`truncate ${
                    st.status === 'done'
                      ? 'text-slate-400'
                      : st.status === 'running'
                        ? 'text-white font-medium'
                        : 'text-slate-500'
                  }`}
                >
                  {st.title}
                </span>
              </div>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                {st.status === 'done' && st.elapsedMs !== undefined
                  ? `${(st.elapsedMs / 1000).toFixed(1)}s`
                  : st.status === 'running'
                    ? 'Running'
                    : ''}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
