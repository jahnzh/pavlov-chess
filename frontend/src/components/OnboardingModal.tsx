import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  CheckCircle2,
  HardDrive,
  RefreshCw,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import type { LearnerProfile } from '../types/chess';
import type { NavTab } from './Layout';
import { MiniBoard } from './MiniBoard';
import { PieceGlyph } from './PieceGlyph';

interface OnboardingModalProps {
  open: boolean;
  profile: LearnerProfile | null;
  onClose: () => void;
  onNavigate: (tab: NavTab) => void;
  onAccountConnected?: () => void;
}

// Iconic real-game tactical moment used in Slide 1 visual preview
const PREVIEW_ENDGAME_FEN = '8/2r3pp/3KB1k1/3n2B1/3P4/5P2/5P1P/8 w - - 0 35';

// Zoomed 4x4 tactical board crop (files c-f, ranks 5-2) for crisp Slide 3 Visual AI Coach preview
const ZOOM_PIECES: Record<string, string> = {
  e5: 'wP',
  c4: 'wB',
  d4: 'wP',
  c3: 'wP',
  e3: 'bN',
  f3: 'wN',
  f2: 'wP',
};
const ZOOM_RANKS = [5, 4, 3, 2];
const ZOOM_FILES = ['c', 'd', 'e', 'f'];

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  profile,
  onClose,
  onNavigate,
  onAccountConnected,
}) => {
  const [step, setStep] = useState(0);
  const [plat, setPlat] = useState<'lichess' | 'chesscom'>('lichess');
  const [username, setUsername] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState('');
  const [connectErr, setConnectErr] = useState('');

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  if (!open) return null;

  const prog = profile?.progress;
  const hasAccount = (prog?.accounts_connected ?? 0) > 0;
  const boardTheme = profile?.board_theme || 'walnut';

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    setConnecting(true);
    setConnectErr('');
    setConnectMsg('');
    try {
      await api.addAccount({
        platform: plat,
        username: username.trim(),
        initial_max_games: 0,
      });
      setConnectMsg(`Connected ${username.trim()} — syncing in the background.`);
      setUsername('');
      onAccountConnected?.();
    } catch (err: any) {
      setConnectErr(err?.message || 'Could not connect account');
    } finally {
      setConnecting(false);
    }
  };

  const steps = [
    {
      badge: '1 / 3',
      title: 'Every game becomes your trainer',
      content: (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-[196px_1fr] gap-4 items-center">
            {/* Real Mini Chessboard Visual */}
            <div className="relative mx-auto w-[184px] sm:w-[196px]">
              <MiniBoard
                fen={PREVIEW_ENDGAME_FEN}
                theme={boardTheme}
                arrows={[
                  { from: 'e6', to: 'd5', color: '#10b981', opacity: 0.94 },
                  { from: 'g5', to: 'f4', color: '#f43f5e', opacity: 0.82 },
                ]}
                highlightSquares={{
                  d5: 'rgba(16, 185, 129, 0.28)',
                  f4: 'rgba(244, 63, 94, 0.24)',
                }}
                className="w-full"
              />
              <div className="mt-1.5 flex items-center justify-center gap-2 text-[10.5px] font-mono">
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  Bxd5!
                </span>
                <span className="text-slate-500">vs</span>
                <span className="inline-flex items-center gap-1 text-rose-400">
                  <span className="w-2 h-2 rounded-full bg-rose-400" />
                  Bf4??
                </span>
              </div>
            </div>

            {/* 3-Step Visual Loop */}
            <div className="space-y-2.5">
              <div className="surface-2 rounded-xl px-3.5 py-2.5 flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                  <RefreshCw className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">1. Auto-Sync Games</div>
                  <div className="text-[11px] text-slate-400">Lichess &amp; Chess.com stream automatically.</div>
                </div>
              </div>

              <div className="surface-2 rounded-xl px-3.5 py-2.5 flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-300 shrink-0">
                  <Zap className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">2. Engine + Human Analysis</div>
                  <div className="text-[11px] text-slate-400">Finds mistakes you made that players at your rating usually spot.</div>
                </div>
              </div>

              <div className="surface-2 rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-300 shrink-0">
                    <Brain className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">3. Smart Spaced Drills</div>
                    <div className="text-[11px] text-slate-400">Mistakes return right before you forget.</div>
                  </div>
                </div>
                {/* Mini FSRS forgetting/retention curve */}
                <svg viewBox="0 0 68 28" className="w-16 h-7 shrink-0 hidden sm:block" aria-hidden="true">
                  <path
                    d="M2,6 Q11,19 18,22 L18,6 Q31,15 41,17 L41,5 Q55,10 66,11"
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <circle cx="18" cy="6" r="2.3" fill="#10b981" />
                  <circle cx="41" cy="5" r="2.3" fill="#10b981" />
                  <circle cx="66" cy="11" r="2.3" fill="#38bdf8" />
                </svg>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-2 text-[11px] text-slate-400">
            <HardDrive className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>Continuously auto-saved locally — safe to close anytime.</span>
          </div>
        </div>
      ),
    },
    {
      badge: '2 / 3',
      title: hasAccount ? 'Live Sync Active' : 'Connect Lichess or Chess.com',
      content: (
        <div className="space-y-4">
          {hasAccount ? (
            <div className="surface-2 rounded-2xl p-4 sm:p-5 space-y-4 border border-emerald-500/25">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-emerald-300">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                  Connected &amp; Streaming
                </div>
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="surface-1 rounded-xl py-3 px-2">
                  <div className="text-2xl font-mono font-bold text-white tabular-nums">
                    {prog?.games_total ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Games</div>
                </div>
                <div className="surface-1 rounded-xl py-3 px-2">
                  <div className="text-2xl font-mono font-bold text-emerald-300 tabular-nums">
                    {prog?.games_analyzed ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Analyzed</div>
                </div>
                <div className="surface-1 rounded-xl py-3 px-2">
                  <div className="text-2xl font-mono font-bold text-violet-300 tabular-nums">
                    {prog?.cards_total ?? 0}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Drills</div>
                </div>
              </div>

              <p className="text-xs text-slate-400 text-center">
                New games analyze automatically in the background.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              <form onSubmit={handleConnect} className="surface-2 rounded-2xl p-4 space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {(['lichess', 'chesscom'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPlat(p)}
                      className={`py-2.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                        plat === p
                          ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                          : 'surface-1 text-slate-400 hover:text-white'
                      }`}
                    >
                      {p === 'lichess' ? 'Lichess' : 'Chess.com'}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder={plat === 'lichess' ? 'Lichess username' : 'Chess.com username'}
                    className="flex-1 px-3.5 py-2.5 rounded-xl surface-1 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500/60"
                  />
                  <button
                    type="submit"
                    disabled={connecting || !username.trim()}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition cursor-pointer"
                  >
                    {connecting ? 'Linking…' : 'Connect'}
                  </button>
                </div>
                {connectMsg && <p className="text-xs text-emerald-300">{connectMsg}</p>}
                {connectErr && <p className="text-xs text-rose-300">{connectErr}</p>}
              </form>

              {/* Minimal visual flow strip */}
              <div className="grid grid-cols-3 gap-2 text-center text-[11px] text-slate-400">
                <div className="surface-2 rounded-xl py-2 px-2">Public games only</div>
                <div className="surface-2 rounded-xl py-2 px-2">No API key needed</div>
                <div className="surface-2 rounded-xl py-2 px-2">Skip &amp; link later</div>
              </div>
            </div>
          )}
        </div>
      ),
    },
    {
      badge: '3 / 3',
      title: 'See patterns at a glance',
      content: (
        <div className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Visual 1: Dual SF19 x Maia-3 Telemetry Curve */}
            <div className="surface-2 rounded-xl p-3 flex flex-col justify-between gap-2.5">
              <div className="h-[120px] rounded-lg surface-1 p-2.5 flex flex-col justify-between overflow-hidden">
                <div className="flex items-center justify-between text-[9.5px] font-mono">
                  <span className="inline-flex items-center gap-1 text-emerald-400">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    SF19
                  </span>
                  <span className="inline-flex items-center gap-1 text-violet-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400" />
                    Maia-3
                  </span>
                </div>
                <svg viewBox="0 0 140 74" className="w-full flex-1" aria-hidden="true">
                  <defs>
                    <linearGradient id="onbSfFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  {/* Midline */}
                  <line x1="2" y1="36" x2="138" y2="36" stroke="var(--chart-grid)" strokeDasharray="3 3" strokeWidth="1" />
                  {/* Subtle fragility bars along bottom */}
                  {[16, 30, 44, 58, 72, 86, 100, 114].map((x, idx) => {
                    const h = [4, 7, 11, 6, 15, 9, 5, 4][idx];
                    return (
                      <rect
                        key={x}
                        x={x - 1.5}
                        y={72 - h}
                        width="3"
                        height={h}
                        rx="1"
                        fill="#f59e0b"
                        fillOpacity="0.35"
                      />
                    );
                  })}
                  {/* Soft area under SF19 curve */}
                  <path
                    d="M4,34 L22,29 L40,21 L58,26 L76,14 L94,52 L112,48 L134,53 L134,72 L4,72 Z"
                    fill="url(#onbSfFill)"
                  />
                  {/* SF19 Win% curve */}
                  <path
                    d="M4,34 L22,29 L40,21 L58,26 L76,14 L94,52 L112,48 L134,53"
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Maia-3 Human curve */}
                  <path
                    d="M4,37 L22,34 L40,30 L58,31 L76,27 L94,39 L112,42 L134,46"
                    fill="none"
                    stroke="#a78bfa"
                    strokeWidth="1.8"
                    strokeDasharray="4 3"
                    strokeLinecap="round"
                  />
                  {/* Vertical turning-point hairline + glowing blindspot marker */}
                  <line x1="76" y1="6" x2="76" y2="68" stroke="#f43f5e" strokeOpacity="0.35" strokeWidth="1" />
                  <circle cx="76" cy="14" r="6.5" fill="#f43f5e" fillOpacity="0.22" />
                  <circle cx="76" cy="14" r="3.6" fill="#f43f5e" stroke="#0b0f19" strokeWidth="1.4" />
                </svg>
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Blindspot Curves</div>
                <div className="text-[11px] text-slate-400">Engine vs. your Elo peers.</div>
              </div>
            </div>

            {/* Visual 2: Advanced Analytics Beyond Stockfish (Cognitive Radar + Ghost Elo) */}
            <div className="surface-2 rounded-xl p-3 flex flex-col justify-between gap-2.5">
              <div className="h-[120px] rounded-lg surface-1 px-2.5 py-2 flex flex-col items-center justify-between overflow-hidden">
                <div className="w-full flex items-center justify-between text-[9.5px] font-mono">
                  <span className="text-sky-300">Ghost Elo</span>
                  <span className="text-emerald-400 font-semibold tabular-nums">1740</span>
                </div>
                <svg viewBox="0 0 120 82" className="w-full flex-1" aria-hidden="true">
                  {/* Concentric pentagon rings */}
                  <polygon
                    points="60,8 95,33 82,73 38,73 25,33"
                    fill="none"
                    stroke="var(--chart-grid)"
                    strokeWidth="1"
                  />
                  <polygon
                    points="60,22 81,37 73,61 47,61 39,37"
                    fill="none"
                    stroke="var(--chart-grid)"
                    strokeWidth="0.8"
                    strokeDasharray="2 2"
                  />
                  {/* Axes */}
                  {[
                    [60, 8],
                    [95, 33],
                    [82, 73],
                    [38, 73],
                    [25, 33],
                  ].map(([x, y], idx) => (
                    <line key={idx} x1="60" y1="43" x2={x} y2={y} stroke="var(--chart-grid)" strokeWidth="0.8" />
                  ))}
                  {/* Player cognitive fingerprint polygon */}
                  <polygon
                    points="60,14 89,35 74,64 49,56 32,35"
                    fill="rgba(56, 189, 248, 0.22)"
                    stroke="#38bdf8"
                    strokeWidth="1.9"
                    strokeLinejoin="round"
                  />
                  {/* Highlighted strength & leak vertices */}
                  <circle cx="60" cy="14" r="2.7" fill="#10b981" />
                  <circle cx="89" cy="35" r="2.7" fill="#38bdf8" />
                  <circle cx="49" cy="56" r="2.9" fill="#f43f5e" />
                </svg>
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Beyond Stockfish</div>
                <div className="text-[11px] text-slate-400">Ghost Elo, traps &amp; cognitive leaks.</div>
              </div>
            </div>

            {/* Visual 3: Zoomed 4x4 Visual AI Coach with Clean Floating Hover Callout */}
            <div className="surface-2 rounded-xl p-3 flex flex-col justify-between gap-2.5">
              <div className="h-[120px] rounded-lg surface-1 px-2 py-1.5 flex flex-col items-center justify-center gap-1.5 overflow-hidden">
                <div className="relative w-[76px] h-[76px] rounded-lg overflow-hidden ring-1 ring-white/15 shadow-md shrink-0">
                  <div className="grid grid-cols-4 grid-rows-4 w-full h-full">
                    {ZOOM_RANKS.flatMap((rank, ri) =>
                      ZOOM_FILES.map((file, ci) => {
                        const sq = `${file}${rank}`;
                        const isLight = (ri + ci) % 2 === 1;
                        const pc = ZOOM_PIECES[sq];
                        return (
                          <div
                            key={sq}
                            className="relative flex items-center justify-center"
                            style={{ backgroundColor: isLight ? '#f0d9b5' : '#b58863' }}
                          >
                            {sq === 'e3' && (
                              <div className="absolute inset-0 bg-rose-500/20" />
                            )}
                            {pc && (
                              <div className="relative z-10 w-[90%] h-[90%]">
                                <PieceGlyph piece={pc} />
                              </div>
                            )}
                            {sq === 'e3' && (
                              <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full z-20 pointer-events-none">
                                <circle cx="50" cy="50" r="41" fill="none" stroke="#0b0f19" strokeWidth="13" strokeDasharray="18 10" strokeOpacity="0.82" />
                                <circle cx="50" cy="50" r="41" fill="none" stroke="#f43f5e" strokeWidth="7.5" strokeDasharray="18 10" />
                              </svg>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {/* Crisp dark-cased emerald arrow f2 (col 3, row 3) -> e3 (col 2, row 2) */}
                  <svg viewBox="0 0 400 400" className="absolute inset-0 w-full h-full z-25 pointer-events-none">
                    <defs>
                      <marker id="onbCoachAh" markerWidth="4" markerHeight="4" refX="2.5" refY="2" orient="auto">
                        <polygon points="0 0, 4 2, 0 4" fill="#10b981" stroke="#0b0f19" strokeWidth="0.4" />
                      </marker>
                    </defs>
                    <line x1="342" y1="342" x2="264" y2="264" stroke="#0b0f19" strokeWidth="26" strokeLinecap="round" strokeOpacity="0.65" />
                    <line x1="342" y1="342" x2="264" y2="264" stroke="#10b981" strokeWidth="16" strokeLinecap="round" markerEnd="url(#onbCoachAh)" />
                  </svg>
                </div>
                <div className="w-full px-2 py-0.5 rounded-md bg-[#0b0f19] border border-emerald-400/55 text-[9.5px] font-mono text-emerald-200 flex items-center justify-center gap-1.5 shadow">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span className="truncate">fxe3 — wins free Ne3</span>
                </div>
              </div>
              <div>
                <div className="text-xs font-semibold text-white">Visual AI Coach</div>
                <div className="text-[11px] text-slate-400">Hover arrows for the why.</div>
              </div>
            </div>
          </div>

          <div className="text-[11px] text-slate-400 text-center">
            Hover or tap any <span className="font-mono text-slate-300">?</span> icon for quick metric tooltips.
          </div>
        </div>
      ),
    },
  ];

  const current = steps[step];
  const isLast = step === steps.length - 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/70 backdrop-blur-sm animate-caissa-pop"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl surface-1 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Header */}
        <div className="px-5 pt-4 pb-3 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10.5px] font-mono font-semibold text-emerald-400 shrink-0">
              <Sparkles className="w-3 h-3" />
              {current.badge}
            </span>
            <h2 className="text-base sm:text-lg font-semibold text-white truncate">{current.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Visual Body */}
        <div className="px-5 py-4 overflow-y-auto flex-1">{current.content}</div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/[0.08] surface-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {steps.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setStep(i)}
                aria-label={`Go to step ${i + 1}`}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  i === step ? 'w-6 bg-emerald-400' : i < step ? 'w-2 bg-emerald-500/50' : 'w-2 bg-white/15'
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-2">
            {step > 0 ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(0, s - 1))}
                className="px-3 py-1.5 rounded-lg surface-1 hover:bg-white/10 text-xs text-slate-300 flex items-center gap-1 transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg hover:bg-white/[0.06] text-xs text-slate-400 hover:text-slate-200 transition cursor-pointer"
              >
                Skip
              </button>
            )}

            {!isLast ? (
              <button
                type="button"
                onClick={() => setStep((s) => Math.min(steps.length - 1, s + 1))}
                className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1 transition cursor-pointer"
              >
                Next <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate('home');
                  }}
                  className="px-3 py-1.5 rounded-lg surface-1 hover:bg-white/10 text-xs text-slate-200 font-medium transition cursor-pointer"
                >
                  Go to Home
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate('trainer');
                  }}
                  className="px-4 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center gap-1 transition cursor-pointer"
                >
                  Start Training <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
