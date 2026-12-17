import type { SensoryArm } from '../types/chess';

/**
 * Co-Optimized Procedural Web Audio API Chess Foley & Adaptive Reward Engine (<5ms latency).
 * Parameters (arm, intensity, comboStep, errorSoftness, isBreakthrough) are continuously
 * modulated by the joint sensory-pedagogical bandit to optimize flow, responsiveness & retention.
 */

const PENTATONIC_HZ = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66]; // C5 D5 E5 G5 A5 C6 D6

export interface AdaptiveRewardSoundParams {
  arm: SensoryArm;
  intensity: number;       // 0.25 .. 1.0
  comboStep?: number;      // 0 .. 6
  isBreakthrough?: boolean;
  isAffirmation?: boolean;
}

export interface AdaptiveMissSoundParams {
  arm: SensoryArm;
  errorSoftness: number;   // 0.2 .. 1.0 (higher = gentler cushion)
  isHypercorrection?: boolean;
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  public soundEnabled = true;
  public hapticsEnabled = true;

  private ensureContext(): AudioContext | null {
    if (!this.soundEnabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private reducedMotion(): boolean {
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  public vibrate(pattern: number | number[]) {
    if (!this.hapticsEnabled || this.reducedMotion()) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  private playTone(
    ctx: AudioContext,
    freq: number,
    startOffset: number,
    duration: number,
    peakGain: number,
    type: OscillatorType = 'sine',
    endFreq?: number,
  ) {
    const t = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), t + duration * 0.85);
    }
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, peakGain), t + Math.min(0.016, duration * 0.15));
    gain.gain.exponentialRampToValueAtTime(0.0006, t + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + duration + 0.015);
  }

  private playWoodTransient(ctx: AudioContext, freq: number, gainPeak: number, dur = 0.042) {
    const now = ctx.currentTime;
    const bufSize = Math.max(64, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufSize * 0.26));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(1.7, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(gainPeak, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(ctx.destination);
    noise.start(now);
  }

  /** Warm wooden piece thud */
  public playMove() {
    this.vibrate(10);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 195, 0, 0.065, 0.2, 'triangle', 72);
  }

  /** Crisp wood-on-wood capture clack */
  public playCapture() {
    this.vibrate(14);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playWoodTransient(ctx, 1150, 0.3, 0.045);
    this.playTone(ctx, 240, 0, 0.065, 0.17, 'sine', 88);
  }

  /** Subtle bright tap for check */
  public playCheck() {
    this.vibrate([12, 24, 12]);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 520, 0, 0.1, 0.15, 'sine', 360);
  }

  /** Soft muted low thump for generic wrong move */
  public playWrong() {
    this.playAdaptiveMiss({ arm: 'harmonic_combo', errorSoftness: 0.45 });
  }

  /** Gentle warm major-9th harmonic chime for milestones */
  public playMastery() {
    this.playAdaptiveReward({ arm: 'harmonic_combo', intensity: 0.72, comboStep: 2, isBreakthrough: false });
  }

  /**
   * Co-Optimized Adaptive Success Reward Sound:
   * Modulated in real time by the training algorithm's selected Sensory Arm, RPE intensity,
   * combo pitch step, and Breakthrough / Affirmation state.
   */
  public playAdaptiveReward({
    arm,
    intensity,
    comboStep = 0,
    isBreakthrough = false,
    isAffirmation = false,
  }: AdaptiveRewardSoundParams) {
    const gainScale = 0.55 + Math.max(0.25, Math.min(1.0, intensity)) * 0.65;
    const step = Math.max(0, Math.min(PENTATONIC_HZ.length - 1, comboStep));

    if (arm === 'tactile_zen') {
      this.vibrate(isBreakthrough ? [10, 26, 12] : 10);
      const ctx = this.ensureContext();
      if (!ctx) return;
      // Deep warm marimba fifth — calm, never arcade-y
      this.playTone(ctx, 261.63, 0, 0.24, 0.075 * gainScale, 'sine');
      this.playTone(ctx, 392.0, 0.045, 0.30, 0.065 * gainScale, 'sine');
      if (isBreakthrough || isAffirmation) {
        this.playTone(ctx, 523.25, 0.095, 0.36, 0.055 * gainScale, 'sine');
      }
      return;
    }

    if (arm === 'harmonic_combo') {
      this.vibrate(isBreakthrough ? [14, 24, 18, 20, 22] : [12, 20, 14]);
      const ctx = this.ensureContext();
      if (!ctx) return;
      const root = PENTATONIC_HZ[step];
      const fifth = root * 1.498;
      const oct = root * 2.0;
      this.playTone(ctx, root, 0, 0.26, 0.095 * gainScale, 'sine');
      this.playTone(ctx, root * 2, 0, 0.14, 0.025 * gainScale, 'triangle'); // woody marimba overtone
      this.playTone(ctx, fifth, 0.045, 0.32, 0.08 * gainScale, 'sine');
      if (intensity >= 0.68 || isBreakthrough) {
        this.playTone(ctx, oct, 0.095, 0.38, 0.06 * gainScale, 'sine');
      }
      if (isBreakthrough) {
        this.playTone(ctx, oct * 1.25, 0.145, 0.44, 0.055 * gainScale, 'sine');
      }
      return;
    }

    if (arm === 'crisp_kinetic') {
      this.vibrate(isBreakthrough ? [10, 18, 12, 18, 22] : [10, 16, 14]);
      const ctx = this.ensureContext();
      if (!ctx) return;
      // Precision acoustic click transient + razor-crisp triad snap
      this.playWoodTransient(ctx, 1650, 0.18 * gainScale, 0.028);
      const base = PENTATONIC_HZ[Math.min(5, step + 1)];
      this.playTone(ctx, base, 0.01, 0.17, 0.09 * gainScale, 'triangle');
      this.playTone(ctx, base * 1.25, 0.04, 0.20, 0.085 * gainScale, 'sine');
      this.playTone(ctx, base * 1.5, 0.075, 0.25, 0.075 * gainScale, 'sine');
      if (isBreakthrough) {
        this.playTone(ctx, base * 2.0, 0.11, 0.34, 0.07 * gainScale, 'sine');
      }
      return;
    }

    // affirmative_glow: warm major-7th harp bloom designed to lock in confidence & recovery!
    this.vibrate(isBreakthrough || isAffirmation ? [14, 28, 18] : 14);
    const ctx = this.ensureContext();
    if (!ctx) return;
    const notes = isBreakthrough || isAffirmation
      ? [329.63, 415.3, 493.88, 622.25, 659.25] // E4 G#4 B4 D#5 E5 warm glow
      : [329.63, 415.3, 493.88, 659.25];
    notes.forEach((f, idx) => {
      this.playTone(ctx, f, idx * 0.052, 0.40, 0.07 * gainScale, 'sine');
    });
  }

  /**
   * Co-Optimized Miss / Error Feedback Sound:
   * Dynamically softened by `errorSoftness` so rough streaks get a calm cushion instead of tilt!
   */
  public playAdaptiveMiss({ arm, errorSoftness, isHypercorrection = false }: AdaptiveMissSoundParams) {
    const soft = Math.max(0.2, Math.min(1.0, errorSoftness));
    const gain = (1.15 - soft * 0.65) * 0.18;

    if (arm === 'affirmative_glow' || soft >= 0.72) {
      // Ultra-gentle muted wood cushion — zero punishment buzz
      this.vibrate(10);
      const ctx = this.ensureContext();
      if (!ctx) return;
      this.playTone(ctx, 175, 0, 0.13, gain * 0.85, 'sine', 135);
      return;
    }

    if (arm === 'tactile_zen') {
      this.vibrate(10);
      const ctx = this.ensureContext();
      if (!ctx) return;
      this.playTone(ctx, 118, 0, 0.11, gain * 0.8, 'triangle', 74);
      return;
    }

    if (isHypercorrection) {
      // Crisp "pause & look again" double-note curiosity cue (not harsh!)
      this.vibrate([12, 26, 12]);
      const ctx = this.ensureContext();
      if (!ctx) return;
      this.playTone(ctx, 260, 0, 0.10, gain * 0.9, 'sine', 220);
      this.playTone(ctx, 200, 0.085, 0.14, gain * 0.85, 'sine', 165);
      return;
    }

    this.vibrate([12, 24, 12]);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 145, 0, 0.13, gain, 'sine', 82);
  }

  /** One-tap audition preview for Sensory Arm cards in Trainer / Settings */
  public playAudition(arm: SensoryArm, intensity = 0.78) {
    this.playAdaptiveReward({ arm, intensity, comboStep: 3, isBreakthrough: true });
  }

  /** Subtle futuristic telemetry lock-on harmonic when Cognitive Insights scan converges */
  public playTelemetryLock() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 440, 0, 0.14, 0.04, 'sine');
    this.playTone(ctx, 659.25, 0.055, 0.22, 0.045, 'sine');
    this.playTone(ctx, 880, 0.11, 0.30, 0.035, 'triangle');
  }

  /** Warm celebratory major-9th arpeggio when a new chess achievement unlocks */
  public playAchievementUnlock() {
    this.vibrate([15, 25, 20]);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 523.25, 0, 0.18, 0.06, 'sine');       // C5
    this.playTone(ctx, 659.25, 0.07, 0.20, 0.065, 'sine');   // E5
    this.playTone(ctx, 783.99, 0.14, 0.24, 0.07, 'triangle'); // G5
    this.playTone(ctx, 1046.5, 0.22, 0.42, 0.065, 'sine');   // C6
    this.playTone(ctx, 1174.66, 0.28, 0.45, 0.035, 'sine');  // D6 shimmer
  }

  /** Crisp, subtle Chess.com-style reward chime for Best / Excellent moves */
  public playGoodMove() {
    this.vibrate(10);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 659.25, 0, 0.12, 0.055, 'sine');      // E5
    this.playTone(ctx, 880.0, 0.045, 0.18, 0.06, 'sine');    // A5
  }

  /** Luminous sparkling chime for Brilliant (!!) and Great (!) moves */
  public playBrilliantMove() {
    this.vibrate([12, 20, 14]);
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 587.33, 0, 0.14, 0.055, 'sine');       // D5
    this.playTone(ctx, 880.0, 0.05, 0.18, 0.065, 'sine');     // A5
    this.playTone(ctx, 1174.66, 0.10, 0.28, 0.06, 'triangle'); // D6 sparkle
  }
}

export const soundEngine = new SoundEngine();
