import { MobileSession, useMobileSession } from '../components/MobileSession';
import React, { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Compass,
  Eye,
  Flame,
  HelpCircle,
  Lightbulb,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Sliders,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import { Chess } from 'chess.js';
import { api } from '../api/client';
import { ChessBoard, type BoardArrow, type RewardBurst } from '../components/ChessBoard';
import { InfoTooltip, MOTIF_EXPLANATIONS } from '../components/InfoTooltip';
import { MotifPuzzleBank } from '../components/MotifPuzzleBank';
import { PositionAgentPanel } from '../components/PositionAgentPanel';
import { ChessRefText } from '../components/MarkdownText';
import type { BoardHoverFocus } from '../utils/chessRefs';
import type { BoardMoveBadge } from '../utils/moveClassify';
import type { AchievementItem, BoardOverlay, BoardTheme, LearnerProfile, MotivationMode, SensoryArm, SensoryPolicyMode, TrainingCard } from '../types/chess';
import { soundEngine } from '../utils/sound';

interface TrainerPageProps {
  boardTheme: BoardTheme;
  profile: LearnerProfile | null;
  onProfileUpdated: (p: LearnerProfile) => void;
  onSaveStateChange?: (state: 'saved' | 'saving' | 'error') => void;
  onAchievementsUnlocked?: (items: AchievementItem[]) => void;
  onOpenGame: (gameId: string) => void;
  onExploreFen?: (fen: string, orientation: 'white' | 'black') => void;
  onSparPosition?: (fen: string, orientation: 'white' | 'black', label: string) => void;
  motifBankSeed?: { theme: string; tick: number } | null;
  repertoireSeed?: { repId: string | null; tick: number } | null;
  refreshTick: number;
}

function formatDueCountdown(nextDueAt?: number | null): string {
  if (!nextDueAt) return '';
  const diffMs = nextDueAt - Date.now();
  if (diffMs <= 60_000) return 'in less than a minute';
  const totalMins = Math.round(diffMs / 60_000);
  if (totalMins < 60) return `in ${totalMins}m`;
  const totalHours = Math.round(diffMs / 3_600_000);
  if (totalHours < 36) {
    const h = Math.floor(diffMs / 3_600_000);
    const m = Math.round((diffMs % 3_600_000) / 60_000);
    return m > 0 ? `in ${h}h ${m}m` : `in ${h}h`;
  }
  const days = Math.floor(diffMs / 86_400_000);
  const remH = Math.round((diffMs % 86_400_000) / 3_600_000);
  return remH > 0 && days < 10 ? `in ${days}d ${remH}h` : `in ${days}d`;
}

export const TrainerPage: React.FC<TrainerPageProps> = ({
  boardTheme,
  profile,
  onProfileUpdated,
  onSaveStateChange,
  onAchievementsUnlocked,
  onOpenGame,
  onExploreFen,
  onSparPosition,
  motifBankSeed = null,
  repertoireSeed = null,
  refreshTick,
}) => {
  const [subTab, setSubTab] = useState<'drill' | 'bank' | 'repertoires' | 'adapt'>('drill');
  const [deckFilter, setDeckFilter] = useState<'all' | 'puzzle' | 'opening' | 'bait'>('all');
  const [activeRepFilter, setActiveRepFilter] = useState('');
  const [practiceAhead, setPracticeAhead] = useState(false);
  const [roundComplete, setRoundComplete] = useState(false);
  const [sessionStats, setSessionStats] = useState({ reviewed: 0, correct: 0 });
  const [saveNotice, setSaveNotice] = useState<string>('');
  const [cards, setCards] = useState<TrainingCard[]>([]);
  const [buildingBait, setBuildingBait] = useState(false);
  const [baitNotice, setBaitNotice] = useState('');
  const [counts, setCounts] = useState<{
    due_bait?: number;
    due_puzzles: number;
    due_openings: number;
    due_total: number;
    total_puzzles?: number;
    total_openings?: number;
    total_cards: number;
    deck_total?: number;
    deck_due?: number;
    next_due_at?: number | null;
  }>({ due_puzzles: 0, due_openings: 0, due_total: 0, total_cards: 0, deck_total: 0, deck_due: 0, next_due_at: null });
  const [cardIdx, setCardIdx] = useState(0);
  const [loading, setLoading] = useState(true);

  // Live drill state
  const [displayFen, setDisplayFen] = useState(new Chess().fen());
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [arrows, setArrows] = useState<BoardArrow[]>([]);
  const [shakeKey, setShakeKey] = useState(0);
  const [rewardBurst, setRewardBurst] = useState<RewardBurst | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [confidence, setConfidence] = useState<'sure' | 'normal' | 'guess'>('normal');
  const [hintRevealed, setHintRevealed] = useState(false);
  const [solvedState, setSolvedState] = useState<'active' | 'solved' | 'failed'>('active');
  const [feedbackBanner, setFeedbackBanner] = useState<{ kind: string; text: string } | null>(null);
  const [sessionCombo, setSessionCombo] = useState<number>(profile?.session_combo || 0);
  const [auditionArm, setAuditionArm] = useState<{ arm: SensoryArm; tick: number } | null>(null);
  const [isCurrentlyAway, setIsCurrentlyAway] = useState(false);
  const [excludedAwaySec, setExcludedAwaySec] = useState(0);
  const [explanation, setExplanation] = useState<Awaited<ReturnType<typeof api.explainMove>> | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [pvStepIdx, setPvStepIdx] = useState<number>(-1);
  const [showCoachChat, setShowCoachChat] = useState(false);
  const [agentOverlay, setAgentOverlay] = useState<BoardOverlay | null>(null);
  const [hoverFocus, setHoverFocus] = useState<BoardHoverFocus | null>(null);

  useEffect(() => {
    setHoverFocus(null);
  }, [displayFen, showCoachChat]);
  const cardShownAtRef = useRef<number>(Date.now());
  const prevCardCompletedAtRef = useRef<number>(0);
  const firstActionAtRef = useRef<number>(0);
  const awayMsRef = useRef<number>(0);
  const awayStartedAtRef = useRef<number | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const burstIdRef = useRef<number>(1);

  // Foreground Active-Focus Stopwatch: pauses timing whenever tab is hidden, window loses focus,
  // or learner is idle >75s, and resumes immediately on refocus/activity!
  useEffect(() => {
    const enterAway = () => {
      if (awayStartedAtRef.current === null) {
        awayStartedAtRef.current = Date.now();
        setIsCurrentlyAway(true);
      }
    };
    const exitAway = () => {
      const now = Date.now();
      lastActivityAtRef.current = now;
      if (awayStartedAtRef.current !== null) {
        const delta = Math.max(0, now - awayStartedAtRef.current);
        awayMsRef.current += delta;
        awayStartedAtRef.current = null;
        setIsCurrentlyAway(false);
        if (awayMsRef.current >= 5000) {
          setExcludedAwaySec(Math.round(awayMsRef.current / 1000));
        }
      } else {
        setIsCurrentlyAway(false);
      }
    };
    const onVis = () => {
      if (document.hidden) enterAway();
      else exitAway();
    };
    const onActivity = () => exitAway();

    const idleTicker = window.setInterval(() => {
      if (awayStartedAtRef.current === null && Date.now() - lastActivityAtRef.current > 75000) {
        awayStartedAtRef.current = lastActivityAtRef.current + 75000;
        setIsCurrentlyAway(true);
      }
    }, 5000);

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', enterAway);
    window.addEventListener('focus', exitAway);
    window.addEventListener('pointermove', onActivity, { passive: true });
    window.addEventListener('pointerdown', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    return () => {
      window.clearInterval(idleTicker);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', enterAway);
      window.removeEventListener('focus', exitAway);
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
    };
  }, []);

  useEffect(() => {
    if (typeof profile?.session_combo === 'number') {
      setSessionCombo(profile.session_combo);
    }
  }, [profile?.session_combo]);

  // Repertoires state
  const [repertoires, setRepertoires] = useState<Array<Record<string, any>>>([]);
  const [newRepName, setNewRepName] = useState('');
  const [newRepColor, setNewRepColor] = useState<'white' | 'black'>('black');
  const [newRepPgn, setNewRepPgn] = useState('');
  const [creatingRep, setCreatingRep] = useState(false);

  const cardsRef = useRef<TrainingCard[]>([]);
  const roundCompleteRef = useRef(false);
  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);
  useEffect(() => {
    roundCompleteRef.current = roundComplete;
  }, [roundComplete]);

  const loadQueue = async (ahead = practiceAhead) => {
    setLoading(true);
    try {
      const [q, reps] = await Promise.all([
        api.getQueue(deckFilter, activeRepFilter, ahead),
        api.listRepertoires(),
      ]);
      setCards(q.cards);
      setCounts(q.counts);
      setRepertoires(reps.repertoires);
      setCardIdx(0);
      setRoundComplete(false);
    } finally {
      setLoading(false);
    }
  };

  // Explicit filter/deck change: reload queue cleanly
  useEffect(() => {
    loadQueue(practiceAhead);
  }, [deckFilter, activeRepFilter, practiceAhead]);

  // Background SSE refreshTick (e.g. 60s auto-sync): never interrupt or reset an active drill!
  useEffect(() => {
    if (refreshTick === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const [q, reps] = await Promise.all([
          api.getQueue(deckFilter, activeRepFilter, practiceAhead),
          api.listRepertoires(),
        ]);
        if (cancelled) return;
        setCounts(q.counts);
        setRepertoires(reps.repertoires);
        const curCards = cardsRef.current;
        if (curCards.length === 0 && !roundCompleteRef.current) {
          if (q.cards.length > 0) {
            setCards(q.cards);
            setCardIdx(0);
            setRoundComplete(false);
          }
        } else if (curCards.length > 0 && !roundCompleteRef.current) {
          // Preserve active drill & index; only append newly extracted cards
          const existingIds = new Set(curCards.map((c) => c.id));
          const fresh = q.cards.filter((c) => !existingIds.has(c.id));
          if (fresh.length > 0) {
            setCards((prev) => [...prev, ...fresh]);
          }
        }
      } catch {
        // ignore transient background refresh errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const card = roundComplete ? null : (cards[cardIdx] || null);
  const mobile = useMobileSession();
  const [inSession, setInSession] = useState(false);
  const [paused, setPaused] = useState(false);
  const [grading, setGrading] = useState(false);
  useEffect(() => {
    if (!card && !loading) setInSession(false);
  }, [card, loading]);


  // Proactively precompute Stockfish 19 + Maia-3 + SHAP for the current drill card
  // (both pre-move and post-solution FEN) so AI Coach answers without waiting for engine runs!
  useEffect(() => {
    if (!card?.fen) return;
    let postFen: string | undefined;
    if (card.solution_uci && card.solution_uci.length >= 4) {
      try {
        const c = new Chess(card.fen);
        const mv = c.move({
          from: card.solution_uci.slice(0, 2),
          to: card.solution_uci.slice(2, 4),
          promotion: card.solution_uci[4],
        });
        if (mv) postFen = c.fen();
      } catch {
        // ignore invalid move
      }
    }
    api.precomputeAgent(postFen || card.fen, postFen ? card.fen : undefined).catch(() => {});
  }, [card?.id, card?.fen, card?.solution_uci]);

  // Reset feedback before painting the next position.
  useLayoutEffect(() => {
    if (!card) return;
    setPaused(false);
    setDisplayFen(card.fen);
    setLastMove(null);
    setArrows([]);
    setRewardBurst(null);
    setAttempts(0);
    setHintsUsed(0);
    setConfidence('normal');
    setHintRevealed(false);
    setSolvedState('active');
    setFeedbackBanner(null);
    setIsCurrentlyAway(document.hidden);
    setExcludedAwaySec(0);
    setExplanation(null);
    setExplaining(false);
    setPvStepIdx(-1);
    setAgentOverlay(null);
    setShowCoachChat(false);
    cardShownAtRef.current = Date.now();
    firstActionAtRef.current = 0;
    awayMsRef.current = 0;
    awayStartedAtRef.current = document.hidden ? Date.now() : null;
    lastActivityAtRef.current = Date.now();
  }, [card?.id, cardIdx]);

  const sensory = card?.pedagogy.sensory || {
    arm: 'harmonic_combo' as SensoryArm,
    label: 'Harmonic Combo',
    policy_mode: 'auto' as SensoryPolicyMode,
    intensity: 0.68,
    rpe_surprise: 0.5,
    combo_step: Math.min(6, sessionCombo),
    error_softness: 0.45,
    particle_budget: 7,
    anticipation_glow: false,
    posterior_pct: 67,
    reason: 'Co-optimizing visual + audio reward',
  };

  const originHintSq = useMemo(() => {
    if (!card || solvedState !== 'active') return null;
    if (card.pedagogy.show_origin_hint || hintRevealed) {
      return card.solution_uci.slice(0, 2);
    }
    return null;
  }, [card, solvedState, hintRevealed]);

  const handleBoardMove = (from: string, to: string, promotion?: string) => {
    if (!card || solvedState !== 'active') return false;
    if (!firstActionAtRef.current) firstActionAtRef.current = Date.now();
    const uci = `${from}${to}${promotion || ''}`;
    const expected = card.solution_uci;
    const matched = uci === expected || `${from}${to}` === expected.slice(0, 4);

    if (matched) {
      const c = new Chess(card.fen);
      const mv = c.move({ from: expected.slice(0, 2), to: expected.slice(2, 4), promotion: expected[4] || 'q' });
      if (mv) {
        if (mv.captured) soundEngine.playCapture();
        else if (c.inCheck()) soundEngine.playCheck();
        else soundEngine.playMove();
        setDisplayFen(c.fen());
        setLastMove([mv.from, mv.to]);
      }

      const elapsedMs = Date.now() - cardShownAtRef.current;
      const hesitant = confidence === 'guess' || elapsedMs >= 11000;
      const isBreakthrough =
        attempts === 0 &&
        (hesitant || card.difficulty >= 6.4 || card.lapses >= 1 || sensory.rpe_surprise >= 0.72);
      const isPracticeCard = practiceAhead && card.is_due === false;
      const nextCombo = isPracticeCard
        ? sessionCombo
        : attempts === 0 && hintsUsed === 0
          ? sessionCombo + 1
          : Math.max(1, sessionCombo);
      if (!isPracticeCard) setSessionCombo(nextCombo);

      // Co-Optimized Audible Reward (modulated by Sensory Bandit arm, RPE intensity & combo pitch!)
      setTimeout(() => {
        soundEngine.playAdaptiveReward({
          arm: sensory.arm,
          intensity: isBreakthrough ? Math.min(1, sensory.intensity + 0.16) : sensory.intensity,
          comboStep: Math.min(6, nextCombo),
          isBreakthrough,
          isAffirmation: hesitant,
        });
      }, 90);

      // Co-Optimized Visual Reward Burst on Target Square
      const badge =
        isBreakthrough
          ? 'Breakthrough!'
          : hesitant
            ? 'Calibrated!'
            : nextCombo >= 2 && sensory.arm !== 'tactile_zen'
              ? `×${nextCombo} Flow`
              : `${card.solution_san} ✓`;
      burstIdRef.current += 1;
      setRewardBurst({
        id: burstIdRef.current,
        square: expected.slice(2, 4),
        kind: isBreakthrough ? 'breakthrough' : 'success',
        arm: sensory.arm,
        intensity: isBreakthrough ? Math.min(1, sensory.intensity + 0.15) : sensory.intensity,
        particleBudget: isBreakthrough ? Math.max(8, sensory.particle_budget + 2) : sensory.particle_budget,
        badge: profile?.motivation_mode === 'zen' && sensory.arm === 'tactile_zen' ? undefined : badge,
      });

      setArrows([{ from: expected.slice(0, 2), to: expected.slice(2, 4), color: 'emerald' }]);
      setSolvedState('solved');

      setFeedbackBanner({
        kind: hesitant ? 'affirmation' : 'mastered',
        text: hesitant
          ? `Spot on (${card.solution_san})! Confirming hesitant hits doubles retention: ${card.plan_note || 'Keep this template active!'}`
          : `Clean recall: ${card.solution_san}! ${card.plan_note || ''}`,
      });
      return true;
    }

    // Wrong move -> Co-Optimized Soft Cushion vs Tactile Shake + Hypercorrection!
    const nextAttempts = attempts + 1;
    setAttempts(nextAttempts);
    setSessionCombo(0);
    const elapsedMs = Date.now() - cardShownAtRef.current;
    const isHyper = confidence === 'sure' || elapsedMs <= 4200;

    soundEngine.playAdaptiveMiss({
      arm: sensory.arm,
      errorSoftness: sensory.error_softness,
      isHypercorrection: isHyper,
    });

    if (sensory.error_softness >= 0.65 || sensory.arm === 'affirmative_glow') {
      // Gentle amber cushion pulse — prevents frustration/abandonment on tough streaks!
      burstIdRef.current += 1;
      setRewardBurst({
        id: burstIdRef.current,
        square: to,
        kind: 'calm_miss',
        arm: sensory.arm,
        intensity: sensory.intensity,
        particleBudget: 0,
      });
    } else {
      setShakeKey((k) => k + 1);
    }

    let wrongSan = `${from}${to}`;
    try {
      const tmp = new Chess(card.fen);
      const tried = tmp.move({ from, to, promotion: 'q' });
      if (tried?.san) wrongSan = tried.san;
    } catch {}

    setArrows([{ from, to, color: sensory.error_softness >= 0.65 ? 'amber' : 'rose', opacity: 0.82 }]);
    setFeedbackBanner({
      kind: isHyper ? 'hypercorrection' : 'wrong',
      text: isHyper
        ? `Fast-miss catch! You played quickly with high confidence — ${card.refutation_note || `re-check opponent's immediate threats and try again.`}`
        : `Not ${wrongSan}. ${card.refutation_note || 'Try again or tap Hint for the piece glow.'}`,
    });
    return false;
  };

  const handleRevealSolution = () => {
    if (!card) return;
    if (!firstActionAtRef.current) firstActionAtRef.current = Date.now();
    setSessionCombo(0);
    const expected = card.solution_uci;
    const c = new Chess(card.fen);
    try {
      const mv = c.move({ from: expected.slice(0, 2), to: expected.slice(2, 4), promotion: expected[4] || 'q' });
      if (mv) {
        soundEngine.playMove();
        setDisplayFen(c.fen());
        setLastMove([mv.from, mv.to]);
      }
    } catch {}
    setArrows([{ from: expected.slice(0, 2), to: expected.slice(2, 4), color: 'emerald' }]);
    setSolvedState('failed');
    setFeedbackBanner({
      kind: 'reveal',
      text: `Solution: ${card.solution_san}. ${card.refutation_note || card.plan_note}`,
    });
  };

  const handleGrade = async (rating: number) => {
    if (!card || loading || grading || (mobile && !inSession)) return;
    setGrading(true);
    const correct = solvedState === 'solved' && attempts === 0 && rating >= 2;
    const now = Date.now();
    const ongoingAway = awayStartedAtRef.current ? Math.max(0, now - awayStartedAtRef.current) : 0;
    const totalAwayMs = awayMsRef.current + ongoingAway;
    const rawElapsedMs = Math.max(0, now - cardShownAtRef.current);
    const activeElapsedMs = Math.max(0, rawElapsedMs - totalAwayMs);
    const interTrialMs =
      prevCardCompletedAtRef.current > 0
        ? Math.max(0, (firstActionAtRef.current || now) - prevCardCompletedAtRef.current)
        : 0;
    const wasAfk = excludedAwaySec >= 5 || totalAwayMs >= 5000 || interTrialMs > 35000;
    prevCardCompletedAtRef.current = now;

    onSaveStateChange?.('saving');
    try {
      const res = await api.submitReview({
        card_id: card.id,
        correct,
        rating,
        response_ms: activeElapsedMs,
        confidence,
        framing_arm: card.pedagogy.framing_arm,
        scaffolding_level: card.pedagogy.scaffolding_level,
        is_cold_probe: card.pedagogy.is_cold_probe,
        sensory_arm: sensory.arm,
        sensory_intensity: sensory.intensity,
        inter_trial_ms: interTrialMs,
        hints_used: hintsUsed,
        revealed: solvedState === 'failed',
        away_ms: totalAwayMs,
        was_afk: wasAfk,
      });
      if (res?.practice_ahead_locked) {
        setSaveNotice(`Practice Ahead · review schedule locked`);
      } else if (res?.sensory_feedback) {
        const sf = res.sensory_feedback;
        setSessionCombo(sf.session_combo ?? 0);
        const nextWhen = formatDueCountdown(res.fsrs?.due_at);
        setSaveNotice(
          `Saved · ${card.solution_san} due ${nextWhen || 'soon'}`
        );
      }
      const updatedProf = await api.getProfile();
      onProfileUpdated(updatedProf);
      onSaveStateChange?.('saved');
      if (Array.isArray(res?.newly_unlocked_achievements) && res.newly_unlocked_achievements.length > 0) {
        onAchievementsUnlocked?.(res.newly_unlocked_achievements);
      }
    } catch {
      onSaveStateChange?.('error');
      // allow offline progression
    }
    setGrading(false);
    setSessionStats((s) => ({
      reviewed: s.reviewed + 1,
      correct: s.correct + (correct ? 1 : 0),
    }));
    if (cardIdx + 1 < cards.length) {
      setCardIdx((i) => i + 1);
    } else if (practiceAhead) {
      // Finite Practice-Ahead pass finished — NEVER auto-loop!
      setRoundComplete(true);
    } else {
      // Re-fetch strictly due cards (picks up any intraday "Again" cards; otherwise shows All Caught Up!)
      loadQueue(false);
    }
  };

  const explanationRequest = useRef(0);
  useEffect(() => {
    explanationRequest.current++;
  }, [card?.id, cardIdx]);

  const handleExplainMove = async () => {
    if (!card || explaining) return;
    const request = ++explanationRequest.current;
    setExplaining(true);
    try {
      const res = await api.explainMove(card.fen, card.solution_uci, card.played_uci || '');
      if (request !== explanationRequest.current) return;
      setExplanation(res);
      setPvStepIdx(0);
    } catch {
      // ignore transient error
    } finally {
      if (request === explanationRequest.current) setExplaining(false);
    }
  };

  const handleStepPv = (idx: number) => {
    if (!card || !explanation) return;
    if (idx < 0) {
      setDisplayFen(card.fen);
      setLastMove(null);
      setArrows([{ from: card.solution_uci.slice(0, 2), to: card.solution_uci.slice(2, 4), color: 'emerald' }]);
      setPvStepIdx(-1);
      return;
    }
    const step = explanation.pv_steps[idx];
    if (!step) return;
    soundEngine.playMove();
    setDisplayFen(step.fen);
    setLastMove([step.uci.slice(0, 2), step.uci.slice(2, 4)]);
    const nxt = explanation.pv_steps[idx + 1];
    setArrows(
      nxt
        ? [{ from: nxt.uci.slice(0, 2), to: nxt.uci.slice(2, 4), color: 'indigo', opacity: 0.7 }]
        : [{ from: step.uci.slice(0, 2), to: step.uci.slice(2, 4), color: 'emerald' }],
    );
    setPvStepIdx(idx);
  };

  const handleRetireCard = async () => {
    if (!card) return;
    if (!window.confirm('Retire this drill permanently from your review queue?')) return;
    try {
      await api.deleteCard(card.id);
    } catch {}
    const nextCards = cards.filter((c) => c.id !== card.id);
    setCards(nextCards);
    if (cardIdx >= nextCards.length) setCardIdx(Math.max(0, nextCards.length - 1));
    loadQueue();
  };

  useEffect(() => {
    if (motifBankSeed?.tick) {
      setSubTab('bank');
    }
  }, [motifBankSeed?.tick]);

  useEffect(() => {
    if (!repertoireSeed?.tick) return;
    setSubTab('drill');
    if (repertoireSeed.repId) {
      setDeckFilter('opening');
      setActiveRepFilter(String(repertoireSeed.repId));
    } else {
      setDeckFilter('all');
      setActiveRepFilter('');
    }
    setPracticeAhead(false);
    setRoundComplete(false);
  }, [repertoireSeed?.tick, repertoireSeed?.repId]);

  useEffect(() => {
    if (subTab !== 'drill' || solvedState === 'active' || !card) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '1') { e.preventDefault(); handleGrade(1); }
      else if (e.key === '2') { e.preventDefault(); handleGrade(2); }
      else if (e.key === '3' && solvedState !== 'failed') { e.preventDefault(); handleGrade(3); }
      else if (e.key === '4' && solvedState !== 'failed') { e.preventDefault(); handleGrade(4); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [subTab, solvedState, card, mobile, inSession, grading, loading]);

  const displayTitle = useMemo(() => {
    if (!card) return '';
    // Defensive spoiler shield: strip trailing "(Nf3)" / "(h4)" move spoilers from titles!
    const stripped = card.title.replace(/\s+\(([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O-O|O-O)\)\s*$/, '');
    return stripped || card.title;
  }, [card]);

  const handleCreateRep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRepName.trim()) return;
    setCreatingRep(true);
    try {
      await api.createRepertoire({
        name: newRepName.trim(),
        color: newRepColor,
        opening_family: newRepName.trim(),
        pgn: newRepPgn,
      });
      setNewRepName('');
      setNewRepPgn('');
      loadQueue();
    } finally {
      setCreatingRep(false);
    }
  };

  const mode = profile?.motivation_mode || 'achiever';


  const board = card && (
    <ChessBoard
      fen={displayFen}
      orientation={card.color}
      theme={boardTheme}
      interactive={solvedState === 'active'}
      onMove={handleBoardMove}
      lastMove={lastMove}
      arrows={solvedState === 'active' && card.motifs.includes('resist_the_bait') && card.played_uci
        ? [...arrows, { from: card.played_uci.slice(0, 2), to: card.played_uci.slice(2, 4), color: 'amber', label: 'Avoid' }]
        : arrows}
      agentOverlay={agentOverlay}
      onClearAgentOverlay={() => setAgentOverlay(null)}
      hoverFocus={hoverFocus}
      shakeKey={shakeKey}
      originHintSquare={originHintSq}
      rewardBurst={rewardBurst}
      anticipationGlow={false}
      moveBadge={
        solvedState === 'solved' && lastMove && pvStepIdx <= 0
          ? ({
              square: lastMove[1],
              kind:
                attempts === 0 && hintsUsed === 0
                  ? sessionCombo >= 3
                    ? 'brilliant'
                    : 'best'
                  : 'excellent',
              label: attempts === 0 && hintsUsed === 0 ? (sessionCombo >= 3 ? 'Brilliant' : 'Best') : 'Solved',
              san: card.solution_san,
              detail:
                attempts === 0 && hintsUsed === 0
                  ? `${card.solution_san} — Clean first-try recall!`
                  : `${card.solution_san} — Correct move`,
            } satisfies BoardMoveBadge)
          : solvedState === 'failed' && lastMove && pvStepIdx <= 0
            ? ({
                square: lastMove[1],
                kind: 'best',
                label: 'Best',
                san: card.solution_san,
                detail: `${card.solution_san} — Solution move`,
              } satisfies BoardMoveBadge)
            : null
      }
    />
  );
  const confidenceControls = (
    <div className="flex items-center gap-1">
      {(['sure', 'normal', 'guess'] as const).map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => setConfidence(c)}
          className={`h-10 px-2.5 rounded-lg text-[11px] font-semibold capitalize transition ${
            confidence === c
              ? 'bg-violet-500/25 text-violet-200 border border-violet-500/40'
              : 'surface-1 text-slate-400 hover:text-slate-200'
          }`}
        >
          {c}
        </button>
      ))}
      <InfoTooltip
        title="Confidence Calibration (Optional)"
        body="Pick Sure, Normal, or Guess before playing a move. Confident mistakes trigger Hypercorrection repair; lucky guesses earn Hesitant Affirmation — both boost long-term memory."
        className="ml-0.5"
      />
    </div>
  );
  const hints = (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          if (!firstActionAtRef.current) firstActionAtRef.current = Date.now();
          setHintRevealed(true);
          setHintsUsed((h) => h + 1);
        }}
        disabled={solvedState !== 'active'}
        className="h-10 px-3 rounded-lg surface-1 hover:bg-white/10 disabled:opacity-40 text-xs text-amber-300 flex items-center gap-1.5"
      >
        <Lightbulb className="w-4 h-4" /> Hint
      </button>
      <button
        type="button"
        onClick={handleRevealSolution}
        disabled={solvedState !== 'active'}
        className="h-10 px-3 rounded-lg surface-1 hover:bg-white/10 disabled:opacity-40 text-xs text-slate-300 flex items-center gap-1.5"
      >
        <Eye className="w-4 h-4" /> Show
      </button>
    </div>
  );
  const ratings = (
    <div className="grid grid-cols-4 gap-2">
      {([
        [1, 'Again', 'Retry soon', 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border-rose-500/30'],
        [2, 'Hard', 'Shorter', 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border-amber-500/30'],
        [3, 'Good', 'Standard', 'bg-emerald-500/25 hover:bg-emerald-500/35 text-emerald-100 border-emerald-500/40'],
        [4, 'Easy', 'Longer', 'bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border-indigo-500/30'],
      ] as const).map(([r, lbl, sub, cls]) => {
        const disabledAfterReveal = solvedState === 'failed' && r >= 3;
        return (
          <button
            key={r}
            type="button"
            disabled={disabledAfterReveal || loading || grading}
            onClick={() => handleGrade(r)}
            title={disabledAfterReveal ? 'Solution was revealed — rate Again or Hard' : `${lbl} (key ${r})`}
            className={`h-12 rounded-lg border font-semibold text-xs transition flex flex-col items-center justify-center leading-tight cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${cls}`}
          >
            <span>{lbl}</span>
            <span className="text-[9.5px] font-normal opacity-75 mt-0.5">{sub}</span>
          </button>
        );
      })}
    </div>
  );
  const details = card && (
    <div className="lg:col-span-6 xl:col-span-7 px-3 sm:px-0 space-y-3">
      <div className="surface-1 rounded-xl p-4 space-y-3 max-lg:flex max-lg:flex-col max-lg:gap-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap text-[10.5px] font-mono">
              <span className={`px-2 py-0.5 rounded uppercase font-semibold ${
                card.card_type === 'puzzle' ? 'bg-rose-500/20 text-rose-300' : 'bg-indigo-500/20 text-indigo-300'
              }`}>
                {card.card_type}
              </span>
              {practiceAhead && card.is_due === false && (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-500/30">
                  Practice Ahead
                </span>
              )}
            </div>
            <h2 className="text-lg font-semibold text-white mt-1.5">{displayTitle}</h2>
            <div className="text-sm text-slate-400 mt-0.5">
              Play as <strong className="text-slate-200 capitalize">{card.color}</strong>
            </div>
          </div>
          {card.game_id && (
            <button
              type="button"
              onClick={() => onOpenGame(card.game_id)}
              className="px-3 py-1.5 rounded-lg surface-2 hover:bg-white/10 text-xs font-medium text-slate-300 shrink-0 cursor-pointer"
            >
              Source Game
            </button>
          )}
        </div>

        {/* Adaptive Framing Cue */}
        {card.motifs.includes('resist_the_bait') ? (
          <div className="surface-2 rounded-xl p-3.5 border-l-2 border-l-amber-400 text-sm">
            {solvedState === 'active'
              ? card.pedagogy.framing_text || `Avoid ${card.played_san}. Find the strongest move for ${card.color}.`
              : card.refutation_note}
          </div>
        ) : card.pedagogy.framing_text ? (
          <div className="surface-2 rounded-xl p-3.5 border-l-2 border-l-violet-400">
            <p className="text-sm text-slate-200 leading-relaxed">{card.pedagogy.framing_text}</p>
          </div>
        ) : (
          <div className="text-sm text-slate-400">
            Find the best move for <span className="capitalize text-slate-200">{card.color}</span>.
          </div>
        )}

        {/* Feedback Banner (Hypercorrection / Affirmation / Mastery) */}
        {feedbackBanner && (
          <div
            className={`rounded-xl p-3 text-xs leading-relaxed animate-caissa-pop border ${
              feedbackBanner.kind === 'mastered' || feedbackBanner.kind === 'affirmation'
                ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                : feedbackBanner.kind === 'hypercorrection'
                  ? 'bg-amber-500/12 border-amber-500/35 text-amber-200'
                  : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
            }`}
          >
            {feedbackBanner.text}
          </div>
        )}

        {/* Concrete "Why This Move?" + Explore Sandbox + Retire Controls */}
        {solvedState !== 'active' && (
          <div className="space-y-2.5 max-lg:order-first">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleExplainMove}
                disabled={explaining}
                className="px-3 py-1.5 rounded-lg bg-violet-500/20 hover:bg-violet-500/30 border border-violet-500/40 text-violet-200 text-xs font-semibold flex items-center gap-1.5 transition"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                {explaining ? 'Analyzing why…' : `Why ${card.solution_san}?`}
              </button>
              <button
                type="button"
                onClick={() => setShowCoachChat((v) => !v)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                  showCoachChat
                    ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-200'
                    : 'surface-2 hover:bg-white/10 text-violet-200'
                }`}
              >
                <Bot className="w-3.5 h-3.5" />
                {showCoachChat ? 'Hide AI Coach' : 'Discuss with AI Coach'}
              </button>
              {onExploreFen && (
                <button
                  type="button"
                  onClick={() => onExploreFen(card.fen, card.color)}
                  className="px-3 py-1.5 rounded-lg surface-2 hover:bg-white/10 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition"
                  title="Open this exact position in the Sandbox with live Stockfish 19 + Maia-3"
                >
                  <Compass className="w-3.5 h-3.5 text-emerald-400" /> Explore Line
                </button>
              )}
              <button
                type="button"
                onClick={handleRetireCard}
                className="ml-auto px-2.5 py-1.5 rounded-lg hover:bg-rose-500/15 text-slate-500 hover:text-rose-300 text-[11px] flex items-center gap-1 transition"
                title="Retire / delete this card if you don't want to drill it"
              >
                <Trash2 className="w-3.5 h-3.5" /> Retire
              </button>
            </div>

            {showCoachChat && (
              <PositionAgentPanel
                fen={displayFen}
                activeOverlay={agentOverlay}
                onOverlayChange={setAgentOverlay}
                onHoverFocus={setHoverFocus}
                compact
                context={{
                  orientation: card.color,
                  pre_move_fen: card.fen,
                  puzzle_goal: `Solution was ${card.solution_san} (${card.card_type})`,
                  motifs: card.motifs,
                }}
              />
            )}

            {explanation && (
              <div className="surface-2 rounded-xl p-3.5 space-y-3 border border-violet-500/25 animate-caissa-pop">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" /> Concrete Move Breakdown · {explanation.move_san} ({explanation.eval_str})
                  </span>
                  <span className="text-[10.5px] font-mono text-slate-400 tabular-nums">
                    2100+ human: {explanation.human_pct}%
                  </span>
                </div>

                <ul className="space-y-1.5 text-xs text-slate-200 leading-relaxed">
                  {explanation.reasons.map((r, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="text-emerald-400 mt-0.5">•</span>
                      <span>
                        <ChessRefText
                          text={r}
                          fen={displayFen}
                          onHoverChessRef={setHoverFocus}
                        />
                      </span>
                    </li>
                  ))}
                </ul>

                {/* Interactive Continuation Stepper (watch the threat unfold on the board!) */}
                {explanation.pv_steps.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                    <div className="text-[10.5px] uppercase tracking-wider text-slate-400">
                      Click moves to play out continuation on board:
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleStepPv(-1)}
                        className={`px-2 py-1 rounded text-[11px] font-mono transition ${
                          pvStepIdx === -1 ? 'bg-white/15 text-white' : 'bg-white/[0.04] text-slate-400 hover:text-white'
                        }`}
                      >
                        Before
                      </button>
                      {explanation.pv_steps.map((st, idx) => (
                        <button
                          key={st.idx}
                          type="button"
                          onClick={() => handleStepPv(idx)}
                          className={`px-2 py-1 rounded text-[11px] font-mono transition ${
                            pvStepIdx === idx
                              ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/40'
                              : 'bg-white/[0.05] text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Practical Human Alternatives */}
                {explanation.alternatives.length > 1 && (
                  <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                    <div className="text-[10.5px] uppercase tracking-wider text-slate-400">
                      Engine vs Practical Human Alternatives:
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                      {explanation.alternatives.map((alt) => (
                        <div
                          key={alt.uci}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] border ${
                            alt.is_solution
                              ? 'bg-emerald-500/12 border-emerald-500/40 text-emerald-200'
                              : alt.severity === 'blunder'
                                ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                                : alt.severity === 'warn'
                                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                                  : 'bg-white/[0.03] border-white/[0.06] text-slate-300'
                          }`}
                        >
                          <div className="flex justify-between font-mono font-semibold">
                            <span>{alt.san}</span>
                            <span>{alt.eval_str}</span>
                          </div>
                          <div className="flex justify-between text-[10px] mt-0.5 opacity-80">
                            <span>{alt.tag}</span>
                            <span>{alt.human_pct}% human</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Spaced Repetition Grading Row (after solve or reveal) */}
        {!mobile && solvedState !== 'active' && (
          <div className="pt-2 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                Rate recall to save &amp; schedule next review:
                <InfoTooltip
                  title="Spaced Review Rating"
                  body="Pick how well you recalled this position to schedule its next review: Again (retry soon), Hard (shorter gap), Good (standard spacing), Easy (longer gap). Shortcuts: keys 1–4."
                />
              </span>
              <span className="text-[10px] font-mono text-emerald-400/80 hidden sm:inline">Keys 1–4 · Auto-saves</span>
            </div>
            {ratings}
          </div>
        )}

        {isCurrentlyAway && (
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200">
            Timer paused — resumes when you interact.
          </div>
        )}

        {/* Motifs (hidden until solved/revealed to avoid spoiling the tactic) */}
        {solvedState !== 'active' && card.motifs.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {card.motifs.map((m) => {
              const info = MOTIF_EXPLANATIONS[m];
              return info ? (
                <InfoTooltip key={m} title={info.title} body={info.body}>
                  <span className="px-2 py-0.5 rounded bg-white/[0.05] hover:bg-white/[0.10] text-[10.5px] font-mono text-slate-400 hover:text-slate-200 transition">
                    #{m}
                  </span>
                </InfoTooltip>
              ) : (
                <span key={m} className="px-2 py-0.5 rounded bg-white/[0.05] text-[10.5px] font-mono text-slate-400">
                  #{m}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (mobile && inSession && card && subTab === 'drill') {
    const active = solvedState === 'active';
    const solved = solvedState === 'solved';
    return (
      <MobileSession
        title={practiceAhead ? 'Practice ahead' : 'Training'}
        progress={cardIdx + 1} total={cards.length}
        onExit={() => {
          setPaused(true);
          setInSession(false);
        }}
        board={board}
        strip={
          <div className="flex items-center justify-center gap-3">
            {active ? <>
              <span className="text-xs text-slate-400">Confidence</span>
              {confidenceControls}
            </> : <span className="text-sm font-medium">{grading ? 'Saving…' : 'How well did you remember?'}</span>}
          </div>
        }
        headline={active
          ? <span className="flex items-center gap-2">
              <span className={`size-4 rounded-full border border-slate-400 ${card.color === 'white' ? 'bg-white' : 'bg-slate-950'}`} />
              {card.color === 'white' ? 'White' : 'Black'} to move
            </span>
          : <span className={solved ? 'text-emerald-400' : 'text-amber-400'}>
              {solved ? 'Correct' : 'Solution'} · {card.solution_san}
            </span>}
        message={!active ? (solved ? card.plan_note || 'Well played.' :
          card.refutation_note || card.plan_note || 'Choose Again or Hard to review this position.') :
          feedbackBanner?.text || (hintRevealed ? 'Move the highlighted piece.' :
          card.pedagogy.framing_text || (card.motifs.includes('resist_the_bait')
            ? 'Avoid ' + card.played_san + '. Find a stronger move.' : displayTitle))}
        actions={active ? <div className="session-hints">{hints}</div> : ratings}
        details={details}
        detailsLabel={active ? 'Position details' : 'Why this move?'}
        onDetails={() => { if (!active && !explanation) handleExplainMove(); }}
      />
    );
  }

  return (
    <div className="sm:px-6 pt-3 sm:pt-6 space-y-4">
      {/* Header & Sub-Tabs */}
      <div className="px-3.5 sm:px-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-white">Train</h1>
        <div className="flex flex-wrap gap-1.5">
          {([
            ['drill', `Session (${counts.due_total})`],
            ['bank', 'Motif Bank'],
            ['repertoires', `Repertoires (${repertoires.length})`],
            ['adapt', 'Preferences'],
          ] as const).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3.5 py-2 rounded-xl text-sm font-medium transition cursor-pointer ${
                subTab === id ? 'bg-white/12 text-white' : 'surface-1 text-slate-400 hover:text-white'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {subTab === 'bank' && (
        <div className="px-3.5 sm:px-0">
          <MotifPuzzleBank
            boardTheme={boardTheme}
            initialTheme={motifBankSeed?.theme || ''}
            onSparPosition={onSparPosition}
            onCardAddedToFsrs={() => loadQueue()}
          />
        </div>
      )}

      {subTab === 'drill' && (
        <div className="space-y-3">
          {/* Deck Filter Bar */}
          <div className="px-3.5 sm:px-0 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ['all', `All Due (${counts.due_total})`],
                ['puzzle', `Personal Puzzles (${counts.due_puzzles} due)`],
                ['bait', `Resist the Bait (${counts.due_bait ?? 0} due)`],
                ['opening', `Opening Lines (${counts.due_openings} due)`],
              ] as const).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setDeckFilter(id);
                    setActiveRepFilter('');
                    setPracticeAhead(false);
                    setRoundComplete(false);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                    deckFilter === id && !activeRepFilter
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'surface-1 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
              {activeRepFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveRepFilter('');
                    setDeckFilter('all');
                    setPracticeAhead(false);
                    setRoundComplete(false);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 text-[11px] font-medium flex items-center gap-1.5 hover:bg-emerald-500/30 transition cursor-pointer"
                  title="Clear repertoire filter"
                >
                  Repertoire: {repertoires.find((r) => String(r.id) === String(activeRepFilter))?.name || `#${activeRepFilter}`} ✕
                </button>
              )}
              {practiceAhead && (
                <button
                  type="button"
                  onClick={() => {
                    setPracticeAhead(false);
                    setRoundComplete(false);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-200 text-[11px] font-mono flex items-center gap-1.5 hover:bg-amber-500/25 transition"
                  title="Exit Practice Ahead and return to due reviews"
                >
                  Practice Ahead (1 round) · Exit ✕
                </button>
              )}
            </div>
            {mode !== 'zen' && profile && (
              <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-400">
                {sessionCombo >= 2 && (
                  <InfoTooltip
                    title="Clean Recall Streak"
                    body="Consecutive due cards solved cleanly on your first try without hints. Early Practice-Ahead rounds keep this locked."
                  >
                    <span className="flex items-center gap-1 text-emerald-300 font-semibold">
                      <Flame className="w-3.5 h-3.5 text-amber-400" /> ×{sessionCombo}
                    </span>
                  </InfoTooltip>
                )}
                <InfoTooltip
                  title="Target Accuracy (85% Sweet Spot)"
                  body="Your rolling 12-card accuracy compared to the ~85% learning sweet spot. Above 88%, hints fade to build pure recall; below 75%, extra guidance activates automatically."
                >
                  <span>Accuracy: <strong className="text-violet-300">{profile.rolling_accuracy_pct ?? 85}%</strong> / 85%</span>
                </InfoTooltip>
                <InfoTooltip
                  title="Streak Shields"
                  body="Forgiving weekly cadence buffers that keep your study momentum intact on busy days."
                >
                  <span className="flex items-center gap-1 text-amber-300">
                    <Shield className="w-3.5 h-3.5" /> {profile.streak_shields}
                  </span>
                </InfoTooltip>
              </div>
            )}
          </div>

          {/* Calm Single-Line Progress Strip */}
          {(() => {
            const prog = profile?.progress;
            const totalC = prog?.cards_total || counts.total_cards || 0;
            const masteredC = prog?.cards_mastered || 0;
            const queuePct = cards.length > 0 ? Math.round(((roundComplete ? cards.length : cardIdx) / cards.length) * 100) : 100;
            return (
              <div className="mx-3.5 sm:mx-0 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <div className="flex items-center gap-2.5">
                    <span className="font-medium text-slate-200 tabular-nums">
                      {cards.length > 0 && !roundComplete
                        ? `Card ${cardIdx + 1} of ${cards.length}`
                        : 'Session complete'}
                    </span>
                    {totalC > 0 && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span className="font-mono tabular-nums text-emerald-300/90">
                          {masteredC}/{totalC} mastered
                        </span>
                      </>
                    )}
                  </div>
                  {saveNotice && (
                    <span className="text-xs font-mono text-emerald-300/85 tabular-nums flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      {saveNotice}
                    </span>
                  )}
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${practiceAhead ? 'bg-amber-400' : 'bg-emerald-400'}`}
                    style={{ width: `${Math.max(cards.length > 0 ? 5 : 100, queuePct)}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {deckFilter === 'bait' && !card && !loading && (
            <div className="flex flex-wrap items-center gap-3 px-3.5 sm:px-0 text-xs">
              <button type="button" disabled={buildingBait} className="rounded-lg border border-amber-400/30 bg-amber-500/10 text-amber-300 px-3 py-2"
                onClick={async () => {
                  setBuildingBait(true);
                  setBaitNotice('');
                  try {
                    const result = await api.generateBaitDrills();
                    if (result.created_cards) await loadQueue(false);
                    else setBaitNotice('No new qualifying positions. Try again after more games are analyzed.');
                  } catch {
                    setBaitNotice('Could not load drills. Please retry.');
                  } finally {
                    setBuildingBait(false);
                  }
                }}>
                {buildingBait ? 'Searching…' : 'Find positions in my games'}
              </button>
              <span role="status" className="text-slate-400">{baitNotice}</span>
            </div>
          )}
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-400">Loading adaptive FSRS queue…</div>
          ) : !card ? (
            <div className="mx-3.5 sm:mx-0 surface-1 rounded-2xl p-8 text-center space-y-4">
              {(counts.deck_total ?? counts.total_cards) === 0 ? (
                <>
                  <Brain className="w-8 h-8 text-emerald-400 mx-auto" />
                  <div className="text-sm font-semibold">No drill cards in this deck yet!</div>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    {deckFilter === 'bait' ? 'Find a stronger move when Maia’s most likely choice gives away at least 8 percentage points of win probability.' : <>
                    Sync &amp; analyze your games to auto-extract Personal Blindspots, Beginner Magnets &amp; Resignation Rescues — or click &ldquo;Auto-Build FSRS Leak Patch&rdquo; in the Opening Book!</>}
                  </p>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-9 h-9 text-emerald-400 mx-auto" />
                  <div className="space-y-1">
                    <div className="text-base font-semibold text-white">
                      {roundComplete
                        ? `Practice Ahead Complete (${cards.length} card${cards.length === 1 ? '' : 's'})`
                        : deckFilter === 'opening'
                          ? 'Opening Lines — All Caught Up!'
                          : deckFilter === 'puzzle'
                            ? 'Personal Puzzles — All Caught Up!'
                            : 'All Caught Up! Zero Cards Due'}
                    </div>
                    <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                      {sessionStats.reviewed > 0 && (
                        <>
                          This sitting: <strong className="text-emerald-300">{sessionStats.reviewed}</strong> reviewed ·{' '}
                          <strong className="text-slate-200">{Math.round((sessionStats.correct / sessionStats.reviewed) * 100)}%</strong> clean recall.{' '}
                        </>
                      )}
                      {counts.next_due_at ? (
                        <>
                          Next card in this deck is scheduled <strong className="text-slate-200">{formatDueCountdown(counts.next_due_at)}</strong>. FSRS-4.5 spaces reviews out so you retain more with less cramming.
                        </>
                      ) : (
                        'Every scheduled review in this deck is complete.'
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {deckFilter !== 'puzzle' && counts.due_puzzles > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeckFilter('puzzle');
                          setActiveRepFilter('');
                          setPracticeAhead(false);
                          setRoundComplete(false);
                        }}
                        className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition"
                      >
                        Switch to Personal Puzzles ({counts.due_puzzles} due) →
                      </button>
                    )}
                    {deckFilter !== 'opening' && counts.due_openings > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeckFilter('opening');
                          setActiveRepFilter('');
                          setPracticeAhead(false);
                          setRoundComplete(false);
                        }}
                        className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition"
                      >
                        Switch to Opening Lines ({counts.due_openings} due) →
                      </button>
                    )}
                    {roundComplete ? (
                      <>
                        <button
                          type="button"
                          onClick={() => loadQueue(true)}
                          className="px-3.5 py-2 rounded-lg surface-2 hover:bg-white/10 text-amber-200 border border-amber-500/30 text-xs font-medium flex items-center gap-1.5 transition"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Run 1 More Practice Round
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPracticeAhead(false);
                            setRoundComplete(false);
                          }}
                          className="px-3.5 py-2 rounded-lg surface-2 hover:bg-white/10 text-slate-300 text-xs font-medium transition"
                        >
                          Return to Due Queue
                        </button>
                      </>
                    ) : (
                      (counts.deck_total ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPracticeAhead(true);
                            setRoundComplete(false);
                          }}
                          className="px-3.5 py-2 rounded-lg surface-2 hover:bg-white/10 text-amber-200 border border-amber-500/30 text-xs font-medium flex items-center gap-1.5 transition"
                          title="Drill 1 finite pass of upcoming cards without inflating FSRS intervals or bandits"
                        >
                          <Play className="w-3.5 h-3.5" /> Practice Ahead (1 round · {counts.deck_total} card{counts.deck_total === 1 ? '' : 's'})
                        </button>
                      )
                    )}
                  </div>
                </>
              )}
            </div>
          ) : mobile ? (
            <div className="px-3.5">
              <button type="button" onClick={() => {
                if (solvedState === 'active' && !firstActionAtRef.current) {
                  cardShownAtRef.current = Date.now();
                  awayMsRef.current = 0;
                  setExcludedAwaySec(0);
                }
                setInSession(true);
              }} className="flex items-center justify-center gap-2 rounded-xl w-full h-12 bg-emerald-400 text-slate-950 font-semibold">
                <Play size={18} /> {paused || cardIdx || solvedState !== 'active' ? 'Resume training' : 'Start training'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Board Column */}
              <div className="lg:col-span-6 xl:col-span-5 space-y-2.5">
                {board}
                {/* Thumb-Zone Drill Actions */}
                <div className="px-3 sm:px-0 flex items-center justify-between gap-2">
                  {confidenceControls}
                  {hints}
                </div>
              </div>

              {/* Adaptive Teaching Card Right/Bottom */}
              {details}
            </div>
          )}
        </div>
      )}

      {subTab === 'repertoires' && (
        <div className="px-3.5 sm:px-0 grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 space-y-3">
            {repertoires.length === 0 ? (
              <div className="surface-1 rounded-xl p-6 text-center text-xs text-slate-400">
                No repertoires yet. Create one on the right, paste a PGN tree, or auto-generate from the Opening Leak Radar!
              </div>
            ) : (
              repertoires.map((rep) => (
                <div key={rep.id} className="surface-1 rounded-xl p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono uppercase">
                          {rep.color}
                        </span>
                        <span className="text-sm font-semibold text-white">{rep.name}</span>
                      </div>
                      <p className="text-xs text-slate-400 mt-0.5">{rep.description || rep.opening_family}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setDeckFilter('opening');
                          setActiveRepFilter(rep.id);
                          setPracticeAhead(false);
                          setRoundComplete(false);
                          setSubTab('drill');
                        }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs"
                      >
                        Drill ({rep.due_count} due)
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Delete repertoire "${rep.name}" and all its drills?`)) return;
                          await api.deleteRepertoire(rep.id);
                          loadQueue();
                        }}
                        className="p-1.5 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-300 cursor-pointer"
                        title="Delete repertoire"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
                    <div className="flex-1 h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                      <div className="h-full bg-emerald-400" style={{ width: `${rep.mastery_pct}%` }} />
                    </div>
                    <span>{rep.mastery_pct}% mastered ({rep.card_count} positions)</span>
                  </div>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleCreateRep} className="lg:col-span-5 surface-1 rounded-xl p-4 space-y-3 h-fit">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" /> Create / Import PGN Repertoire Tree
            </div>
            <input
              type="text"
              value={newRepName}
              onChange={(e) => setNewRepName(e.target.value)}
              placeholder="e.g. Caro-Kann 2.Nf3 Repair"
              className="w-full px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs text-white"
            />
            <div className="flex gap-2">
              {(['white', 'black'] as const).map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => setNewRepColor(col)}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold capitalize border transition ${
                    newRepColor === col ? 'bg-white/12 border-emerald-500/40 text-white' : 'bg-[#0d1017] border-white/10 text-slate-400'
                  }`}
                >
                  Train as {col}
                </button>
              ))}
            </div>
            <textarea
              rows={5}
              value={newRepPgn}
              onChange={(e) => setNewRepPgn(e.target.value)}
              placeholder="Optional: Paste branching PGN lines with {comments} — Pavlov turns every variation into spaced-review opening drills."
              className="w-full px-3 py-2 rounded-lg bg-[#0d1017] border border-white/10 text-xs font-mono text-slate-200"
            />
            <button
              type="submit"
              disabled={creatingRep || !newRepName.trim()}
              className="w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs"
            >
              {creatingRep ? 'Importing Tree…' : 'Create Repertoire'}
            </button>
          </form>
        </div>
      )}

      {subTab === 'adapt' && profile && (
        <div className="px-3.5 sm:px-0 space-y-4">
          {/* Co-Optimized Visual & Audible Sensory Reward Bandit (Full-Width Hero Card) */}
          <div className="surface-1 rounded-xl p-4 space-y-4 border border-emerald-500/20">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5" /> Adaptive Audio &amp; Visual Feedback
                </div>
                <p className="text-xs text-slate-400 mt-1 max-w-2xl">
                  Visual cues, move chimes, and gentle miss feedback automatically adapt to the style that keeps your focus and long-term recall highest.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <InfoTooltip
                  title="Sensory Intensity Cap"
                  body="Sets the maximum visual particle brightness and chime volume for automatic reward scaling. Changes save immediately to your local profile."
                >
                  <span className="text-[11px] font-mono text-slate-400">
                    Cap: <strong className="text-emerald-300 tabular-nums">{Math.round((profile.sensory_intensity_cap ?? 0.9) * 100)}%</strong>
                  </span>
                </InfoTooltip>
                <input
                  type="range"
                  min={30}
                  max={100}
                  step={5}
                  value={Math.round((profile.sensory_intensity_cap ?? 0.9) * 100)}
                  onChange={async (e) => {
                    const cap = Number(e.target.value) / 100;
                    const p = await api.updateProfile({ sensory_intensity_cap: cap });
                    onProfileUpdated(p);
                  }}
                  aria-label="Sensory Intensity Cap"
                  className="w-24 accent-emerald-400 cursor-pointer"
                />
              </div>
            </div>

            {/* Policy Override Strip (SDT Autonomy!) */}
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ['auto', 'Auto-Adapt'],
                ['tactile_zen', 'Pin: Tactile Zen'],
                ['harmonic_combo', 'Pin: Harmonic Combo'],
                ['crisp_kinetic', 'Pin: Crisp Kinetic'],
                ['affirmative_glow', 'Pin: Affirmative Glow'],
              ] as Array<[SensoryPolicyMode, string]>).map(([pol, lbl]) => {
                const active = (profile.sensory_policy || 'auto') === pol;
                return (
                  <button
                    key={pol}
                    type="button"
                    onClick={async () => {
                      const p = await api.updateProfile({ sensory_policy: pol });
                      onProfileUpdated(p);
                      if (pol !== 'auto') {
                        soundEngine.playAudition(pol, profile.sensory_intensity_cap ?? 0.85);
                        setAuditionArm({ arm: pol, tick: Date.now() });
                      }
                    }}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition border ${
                      active
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/45'
                        : 'surface-2 text-slate-400 border-white/[0.06] hover:text-white'
                    }`}
                  >
                    {lbl}
                  </button>
                );
              })}
            </div>

            {/* 4 Live Sensory Arm Posterior & Audition Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {Object.entries(profile.sensory_bandit || {}).map(([armKey, st]) => {
                const arm = armKey as SensoryArm;
                const mean = Math.round((st.alpha / Math.max(0.01, st.alpha + st.beta)) * 100);
                const isBest = profile.best_sensory_arm === arm;
                const isAuditioning = auditionArm?.arm === arm;
                return (
                  <div
                    key={arm}
                    className={`relative overflow-hidden surface-2 rounded-xl p-3 space-y-2 border transition ${
                      isBest ? 'border-emerald-500/40' : 'border-white/[0.06]'
                    }`}
                  >
                    {isAuditioning && (
                      <div
                        key={auditionArm.tick}
                        className="absolute inset-0 pointer-events-none animate-caissa-soft-cushion"
                      />
                    )}
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                          {st.label}
                          {isBest && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-mono uppercase">
                              Leading
                            </span>
                          )}
                        </div>
                        <div className="text-[10.5px] text-slate-400 mt-0.5 leading-snug">{st.tagline}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          soundEngine.playAudition(arm, profile.sensory_intensity_cap ?? 0.85);
                          setAuditionArm({ arm, tick: Date.now() });
                        }}
                        title={`Audition ${st.label} audio & visual feel`}
                        className="px-2 py-1 rounded-md bg-white/[0.07] hover:bg-emerald-500/25 text-emerald-300 text-[10.5px] font-semibold flex items-center gap-1 shrink-0 transition"
                      >
                        <Play className="w-3 h-3" /> Test
                      </button>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] font-mono tabular-nums">
                        <span className="text-slate-400">Effectiveness</span>
                        <span className="text-emerald-300 font-bold">{mean}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                        <div className="h-full bg-emerald-400 rounded-full transition-all" style={{ width: `${mean}%` }} />
                      </div>
                      <div className="flex justify-between text-[10px] font-mono text-slate-500 tabular-nums pt-0.5">
                        <span>{st.trials} trials</span>
                        <span>
                          {st.avg_inter_trial_ms ? `${(st.avg_inter_trial_ms / 1000).toFixed(1)}s next-rep` : 'Exploring'}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Hexad Motivation Persona Switcher */}
          <div className="surface-1 rounded-xl p-4 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              SDT / Hexad Adaptive Motivation Style
            </div>
            <p className="text-xs text-slate-400">
              Research (Lavoué 2019; Sailer &amp; Homner 2020) shows mismatched gamification lowers motivation. Pick the style that fuels you — zero punitive streak cliffs.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {([
                ['achiever', 'Achiever', 'Mastery graphs, Elo-leak bars & competence'],
                ['explorer', 'Explorer', 'Open sandbox discovery & hidden refutations'],
                ['quest', 'Quest', 'Forgiving weekly cadence + automatic Streak Shields'],
                ['zen', 'Zen Study', 'Zero XP, zero badges — calm grandmaster focus'],
              ] as Array<[MotivationMode, string, string]>).map(([id, title, desc]) => (
                <button
                  key={id}
                  type="button"
                  onClick={async () => {
                    const p = await api.updateProfile({ motivation_mode: id });
                    onProfileUpdated(p);
                  }}
                  className={`p-3 rounded-xl text-left border transition ${
                    profile.motivation_mode === id
                      ? 'bg-emerald-500/15 border-emerald-500/45 text-white'
                      : 'surface-2 border-white/[0.06] text-slate-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="text-xs font-semibold">{title}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Thompson-Sampling Pedagogical Framing Bandit */}
          <div className="surface-1 rounded-xl p-4 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-violet-300 flex items-center gap-1.5">
              <Target className="w-3.5 h-3.5" /> Thompson-Sampling Framing Bandit (3× Delayed-Recall Weight)
            </div>
            <p className="text-xs text-slate-400">
              Instead of debunked static learning styles, Caissa empirically tests which explanation framing produces your highest delayed recall &amp; adapts automatically.
            </p>
            <div className="space-y-2.5">
              {Object.entries(profile.bandit || {}).map(([armKey, st]) => {
                const mean = Math.round((st.alpha / (st.alpha + st.beta)) * 100);
                return (
                  <div key={armKey} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-medium text-slate-200">{st.label}</span>
                      <span className="font-mono tabular-nums text-violet-300">
                        {mean}% posterior ({st.trials} trials)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-white/[0.07] overflow-hidden">
                      <div className="h-full bg-violet-400 rounded-full transition-all" style={{ width: `${mean}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          </div>
        </div>
      )}
    </div>
  );
};
