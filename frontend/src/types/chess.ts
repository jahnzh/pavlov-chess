export type BoardTheme = 'walnut' | 'sage' | 'slate';
export type MotivationMode = 'achiever' | 'explorer' | 'quest' | 'zen';

export interface OverlayArrow {
  from: string;
  to: string;
  color: string;
  opacity?: number;
  width?: 'thin' | 'normal' | 'thick';
  dashed?: boolean;
  note?: string;
}

export interface OverlaySquare {
  square: string;
  color: string;
  opacity?: number;
  style?: 'fill' | 'ring' | 'outline' | 'hatch';
  label?: string;
  note?: string;
}

export interface OverlayMarker {
  square: string;
  kind: 'ring' | 'target' | 'badge' | 'pulse' | 'x' | 'star' | 'warning' | 'shield';
  color: string;
  opacity?: number;
  label?: string;
  note?: string;
}

export interface OverlayLegendItem {
  color: string;
  opacity?: number;
  label: string;
}

export interface BoardOverlay {
  arrows: OverlayArrow[];
  squares: OverlaySquare[];
  markers: OverlayMarker[];
  legend: OverlayLegendItem[];
}

export interface MoveCountsMap {
  brilliant: number;
  great: number;
  best: number;
  excellent: number;
  good: number;
  book: number;
  inaccuracy: number;
  mistake: number;
  miss: number;
  blunder: number;
}

export interface GameSummaryItem {
  id: string;
  source: string;
  url: string;
  white: string;
  black: string;
  white_elo: number;
  black_elo: number;
  focus_player: string;
  focus_color: 'white' | 'black';
  result: string;
  focus_result: 'win' | 'loss' | 'draw';
  status: string;
  time_control: string;
  speed: string;
  eco: string;
  opening_name: string;
  opening_family: string;
  played_at: number;
  plies_count: number;
  rating_diff: number;
  analysis_status: 'pending' | 'running' | 'done' | 'indexed' | 'error';
  briefing_seen: number;
  mean_acc?: number;
  blindspots_count?: number;
  headline?: string;
  has_resignation_alert?: boolean;
  puzzles_extracted?: number;
  move_counts?: MoveCountsMap;
}

export interface BriefLink {
  ply: number;
  kind: 'standout' | 'clock' | 'blindspot' | 'temptation' | 'opening' | 'drift' | 'resignation' | 'pieces';
  label: string;
}

export interface PieceShapEntry {
  square: string;
  piece: string;
  color: 'white' | 'black';
  raw_impact_cp: number;
  dynamic_surplus_cp: number;
}

export interface PlyRecord {
  ply: number;
  move_number: number;
  color: 'white' | 'black';
  is_focus: number;
  fen: string;
  san: string;
  uci: string;
  sf_best_uci: string;
  sf_best_san: string;
  sf_multipv?: Array<{ move_uci: string; win_pct_stm: number; pv_san: string }>;
  sf_best_cp: number;
  sf_best_win: number;
  played_win: number;
  delta_win: number;
  lichess_acc: number;
  only_move_gap: number;
  sf_sharpness: number;
  gb_instability: number;
  human_win_pct: number;
  human_engine_skew: number;
  policy_entropy: number;
  played_human_prob: number;
  best_human_prob: number;
  expected_human_err: number;
  residual_err: number;
  voc: number;
  trap_value: number;
  skill_grad_played: number;
  skill_grad_best: number;
  mistake_type: string;
  motifs: string[];
  think_time: number | null;
  clk_before: number | null;
  clk_frac: number | null;
  fragility: number;
  tension: number;
  phase: number;
  phase_label: string;
  premature_liquidation: number;
  horizon_depth: number | null;
  direction: string;
  piece_type: string;
  is_quiet_best: number;
  maia_top: Array<{ uci: string; san: string; prob: number }>;
}

export interface BriefingSpotlight {
  kind: 'blindspot' | 'standout' | 'moment';
  ply: number;
  move_number: number;
  color: 'white' | 'black';
  fen: string;
  san: string;
  uci: string;
  best_san: string;
  best_uci: string;
  delta_win: number;
  sf_best_win: number;
  played_win: number;
  label: string;
  symbol: string;
}

export interface GameDetail extends GameSummaryItem {
  pgn: string;
  clocks: number[];
  win_curve?: number[];
  spotlight?: BriefingSpotlight | null;
  summary: {
    mean_acc?: number;
    personal_blindspots_count?: number;
    shared_traps_count?: number;
    engine_only_count?: number;
    mean_tension?: number;
    mean_fragility?: number;
    mean_trap_posed?: number;
    premature_liquidations?: number;
    puzzles_extracted?: number;
    standout_moves?: Array<{
      ply: number;
      move_number: number;
      move: string;
      san: string;
      kind: string;
      label: string;
      symbol: string;
      tone: string;
      extra_labels?: string[];
      metric: string;
      reason: string;
      score: number;
      think_s?: number | null;
    }>;
    standout_count?: number;
    positive_counts?: Record<string, number>;
    game_praises?: Array<{ kind: string; badge: string; text: string }>;
    best_precision_streak?: number;
    personal_blindspots?: Array<Record<string, any>>;
    impulsive_misses?: Array<Record<string, any>>;
    beginner_magnets?: Array<Record<string, any>>;
    drift_windows?: Array<{
      start_move: number;
      end_move: number;
      start_ply: number;
      end_ply: number;
      start_win: number;
      end_win: number;
      win_drop: number;
      max_single_drop: number;
      moves: string[];
      top_concept_decays: Array<{ concept: string; delta: number }>;
    }>;
    piece_shap?: {
      ply: number;
      move_number: number;
      san: string;
      best_san: string;
      delta_win: number;
      residual_err: number;
      fen: string;
      pieces: PieceShapEntry[];
    };
    resignation_audit?: {
      is_premature: boolean;
      move_number: number;
      ply: number;
      sf_cp: number;
      sf_win: number;
      human_win: number;
      best_uci: string;
      best_san: string;
      fen: string;
    };
    repertoire_deviation?: {
      repertoire_name: string;
      move_number: number;
      ply: number;
      played_san: string;
      book_san: string;
    };
    coach_brief?: {
      links?: Record<string, BriefLink>;
      source: string;
      headline: string;
      strengths?: string[];
      improvements?: string[];
      takeaways: string[];
      verification?: { verified: boolean; checked_moves: number; unverified_moves: string[] };
    };
  };
  plies: PlyRecord[];
}

export type SensoryArm = 'tactile_zen' | 'harmonic_combo' | 'crisp_kinetic' | 'affirmative_glow';
export type SensoryPolicyMode = 'auto' | SensoryArm;

export interface SensoryBanditArm {
  alpha: number;
  beta: number;
  label: string;
  tagline?: string;
  trials: number;
  wins: number;
  avg_engage?: number;
  avg_inter_trial_ms?: number;
}

export interface SensoryDirective {
  arm: SensoryArm;
  label: string;
  tagline?: string;
  policy_mode: SensoryPolicyMode;
  intensity: number;
  rpe_surprise: number;
  combo_step: number;
  error_softness: number;
  particle_budget: number;
  anticipation_glow: boolean;
  posterior_pct: number;
  reason: string;
}

export interface AdaptivePedagogy {
  scaffolding_level: 'guided' | 'faded' | 'retrieval';
  framing_arm: 'plan' | 'refutation' | 'anchor' | 'socratic';
  framing_label: string;
  framing_text: string;
  is_cold_probe: boolean;
  show_origin_hint: boolean;
  rolling_accuracy_pct: number;
  flow_adjustment: string;
  sensory?: SensoryDirective;
}

export interface TrainingCard {
  id: string;
  card_type: 'puzzle' | 'opening';
  repertoire_id: string;
  game_id: string;
  game_url: string;
  ply: number;
  color: 'white' | 'black';
  fen: string;
  fen_key: string;
  setup_moves: string[];
  solution_uci: string;
  solution_san: string;
  solution_line: string[];
  played_uci: string;
  played_san: string;
  refutation_line: string[];
  title: string;
  plan_note: string;
  refutation_note: string;
  game_anchor_note: string;
  motifs: string[];
  opening_family: string;
  fan_count: number;
  opp_frequency: number;
  priority_score: number;
  elo_threshold: number;
  state: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  due_at: number;
  is_due?: boolean;
  pedagogy: AdaptivePedagogy;
}

export interface ProgressSummary {
  reviews_today: number;
  correct_today: number;
  reviews_total: number;
  correct_total: number;
  cards_total: number;
  cards_new: number;
  cards_learning: number;
  cards_mastered: number;
  puzzles_mastered: number;
  openings_mastered: number;
  games_total: number;
  games_analyzed: number;
  accounts_connected: number;
  last_saved_at: number;
}

export interface LearnerProfile {
  motivation_mode: MotivationMode;
  sound_enabled: number;
  haptics_enabled: number;
  board_theme: BoardTheme;
  weekly_goal_days: number;
  active_days: string[];
  streak_shields: number;
  mastery_xp: number;
  rolling_accuracy_pct: number | null;
  recent_outcomes: number[];
  bandit: Record<string, { alpha: number; beta: number; label: string; trials: number; wins: number }>;
  sensory_bandit?: Record<SensoryArm, SensoryBanditArm>;
  sensory_policy?: SensoryPolicyMode;
  sensory_intensity_cap?: number;
  session_combo?: number;
  best_sensory_arm?: SensoryArm;
  best_sensory_label?: string;
  progress?: ProgressSummary;
}

export interface AchievementItem {
  id: string;
  title: string;
  description: string;
  category: 'grit' | 'mastery' | 'clock' | 'training';
  rarity: 'common' | 'rare' | 'epic' | 'mythic';
  points: number;
  icon: string;
  current: number;
  target: number;
  pct: number;
  unlocked: boolean;
  unlocked_at: number | null;
  seen: boolean;
  evidence_text: string;
  evidence_game_id: string;
}

export interface AchievementsPayload {
  achievements: AchievementItem[];
  newly_unlocked: AchievementItem[];
  summary: {
    unlocked_count: number;
    total_count: number;
    unseen_count: number;
    points: number;
    max_points: number;
    rank_title: string;
    next_rank_title: string | null;
    next_rank_points: number | null;
  };
}

export interface LiveEvent {
  type: string;
  ts: number;
  [key: string]: any;
}
