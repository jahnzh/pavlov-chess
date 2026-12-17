import type { BoardOverlay, GameDetail, GameSummaryItem, LearnerProfile, LiveEvent, TrainingCard } from '../types/chess';

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'user';
  created_at?: number;
}

export interface AdminUserRecord extends AuthUser {
  db_filename: string;
  is_active: number;
  last_login_at: number;
  active_sessions: number;
  db_exists: boolean;
  db_size_bytes: number;
  games_total: number;
  games_analyzed: number;
  cards_total: number;
  reviews_total: number;
  repertoires_total: number;
  sync_accounts: Array<{ platform: string; username: string; enabled: boolean }>;
  llm_provider: string;
  llm_configured: boolean;
  onboarding_seen: boolean;
}

export interface AdminStorageSummary {
  users_bytes: number;
  shared_bytes: number;
  total_bytes: number;
  books_bytes: number;
}

export interface InviteRecord {
  token: string;
  label: string;
  role: string;
  max_uses: number;
  uses_count: number;
  expires_at: number | null;
  revoked: number;
  created_at: number;
}

export interface FeedbackReport {
  id: number;
  user_id: number;
  username: string;
  display_name: string;
  category: 'bug' | 'ui' | 'analysis' | 'idea' | 'other';
  message: string;
  page: string;
  context: Record<string, any>;
  status: 'open' | 'resolved';
  created_at: number;
}

export interface BankPuzzle {
  id: string;
  fen: string;
  fen_after_setup: string;
  setup_uci: string;
  setup_san: string;
  solution_ucis: string[];
  player_color: 'white' | 'black';
  rating: number;
  popularity: number;
  themes: string[];
  theme_labels: string[];
  opening_tags: string;
  game_url: string;
}

export interface PuzzleBankStats {
  total_puzzles: number;
  themes: Array<{ theme: string; label: string; count: number }>;
  rating_buckets: Array<{ min_rating: number; count: number }>;
  user_rating: number;
  attempted_count: number;
  solved_count: number;
  accuracy_pct: number;
}

export interface RepertoireTreeNode {
  id: string;
  uci: string;
  san: string;
  ply: number;
  move_number: number;
  color: string;
  fen: string;
  fen_key: string;
  setup_moves: string[];
  is_my_move: boolean;
  card: {
    id: string;
    state: string;
    stability: number;
    reps: number;
    lapses: number;
    due_at: number;
    is_due: boolean;
    is_mastered: boolean;
    plan_note: string;
    opp_frequency: number;
    priority_score: number;
  } | null;
  children: RepertoireTreeNode[];
}

export interface RepertoireTreeRes {
  repertoire: Record<string, any>;
  tree: RepertoireTreeNode;
  stats: {
    total_cards: number;
    due_count: number;
    mastered_count: number;
    mastery_pct: number;
    max_depth: number;
    leaf_lines: number;
  };
}

export interface RepertoireCoverageRes {
  repertoire_id: string;
  source: string;
  min_freq_pct: number;
  nodes_checked: number;
  coverage_pct: number;
  gaps_count: number;
  gaps: Array<{
    parent_fen: string;
    after_fen: string;
    after_fen_key: string;
    setup_moves: string[];
    line_san: string;
    opp_move_san: string;
    opp_move_uci: string;
    opp_freq_pct: number;
    games: number;
    impact: number;
    ply: number;
    suggested_reply_uci: string;
    suggested_reply_san: string;
  }>;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const txt = await res.text();
    let msg = txt || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(txt);
      if (parsed?.detail) msg = String(parsed.detail);
    } catch {
      // keep raw text
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => req<{ status: string; stockfish_ready: boolean; currently_analyzing: string | null }>('/api/health'),

  // Auth & Invite Links
  getAuthMe: () => req<{ authenticated: boolean; needs_setup: boolean; user: AuthUser | null }>('/api/auth/me'),
  setupAdmin: (body: { username: string; display_name?: string; password: string }) =>
    req<{ ok: boolean; user: AuthUser }>('/api/auth/setup', { method: 'POST', body: JSON.stringify(body) }),
  login: (body: { username: string; password: string }) =>
    req<{ ok: boolean; user: AuthUser }>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  checkInvite: (token: string) =>
    req<{ valid: boolean; label?: string; remaining_uses?: number; expires_at?: number | null; reason?: string }>(
      `/api/auth/invite/${encodeURIComponent(token)}`
    ),
  registerWithInvite: (body: { invite_token: string; username: string; display_name?: string; password: string }) =>
    req<{ ok: boolean; user: AuthUser }>('/api/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  getAdminOverview: () =>
    req<{
      invites: InviteRecord[];
      users: AdminUserRecord[];
      storage_summary: AdminStorageSummary;
    }>('/api/auth/admin/overview'),
  createInvite: (body: { label?: string; max_uses?: number; expires_days?: number | null; role?: 'user' | 'admin' }) =>
    req<{ invite: InviteRecord }>('/api/auth/admin/invites', { method: 'POST', body: JSON.stringify(body) }),
  revokeInvite: (token: string, permanent = false) =>
    req<{ ok: boolean }>(`/api/auth/admin/invites/${encodeURIComponent(token)}${permanent ? '?permanent=true' : ''}`, {
      method: 'DELETE',
    }),
  toggleUserActive: (userId: number, active: boolean) =>
    req<{ ok: boolean }>(`/api/auth/admin/users/${userId}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ active }),
    }),
  adminCreateUser: (body: { username: string; display_name?: string; password: string; role?: 'user' | 'admin' }) =>
    req<{ ok: boolean; user: AuthUser }>('/api/auth/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateUser: (userId: number, body: { display_name?: string; role?: 'admin' | 'user'; is_active?: boolean }) =>
    req<{ ok: boolean; user: AuthUser }>(`/api/auth/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  adminResetPassword: (userId: number, password: string) =>
    req<{ ok: boolean; revoked_sessions: number }>(`/api/auth/admin/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  adminSignOutUser: (userId: number) =>
    req<{ ok: boolean; revoked_sessions: number }>(`/api/auth/admin/users/${userId}/sign-out`, { method: 'POST' }),
  adminTriggerOnboarding: (userId: number) =>
    req<{ ok: boolean; username: string }>(`/api/auth/admin/users/${userId}/onboarding`, { method: 'POST' }),
  adminTriggerAllOnboarding: () =>
    req<{ ok: boolean; updated_users: number }>('/api/auth/admin/onboarding/reset-all', { method: 'POST' }),
  adminDeleteUser: (userId: number, wipeData: boolean) =>
    req<{ ok: boolean; deleted_username: string; wiped_data: boolean; wiped_files: string[] }>(
      `/api/auth/admin/users/${userId}?wipe_data=${wipeData ? 'true' : 'false'}`,
      { method: 'DELETE' }
    ),
  adminBackupUserUrl: (userId: number, stripSecrets = false) =>
    `/api/auth/admin/users/${userId}/backup${stripSecrets ? '?strip_secrets=true' : ''}`,

  // Games & Briefings
  listGames: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    });
    return req<{ total: number; games: GameSummaryItem[] }>(`/api/games?${qs.toString()}`);
  },
  getBriefings: (limit = 8) =>
    req<{
      briefings: Array<GameDetail>;
      unseen_count: number;
      pending_analysis_count: number;
      currently_analyzing: string | null;
    }>(`/api/games/briefings?limit=${limit}`),
  markBriefingSeen: (id: string) => req<{ ok: boolean }>(`/api/games/${id}/seen`, { method: 'POST' }),
  markAllBriefingsSeen: () => req<{ ok: boolean }>('/api/games/briefings/mark-all-seen', { method: 'POST' }),
  getGame: (id: string) => req<GameDetail>(`/api/games/${id}`),
  queueAnalyze: (id: string) => req<{ ok: boolean }>(`/api/games/${id}/analyze`, { method: 'POST' }),
  analyzeBatch: (limit = 10) =>
    req<{ queued: number; game_ids: string[] }>('/api/games/analyze-batch', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    }),
  importPgn: (pgn: string, focus_player = '', auto_analyze = true) =>
    req<{ imported: number; game_ids: string[] }>('/api/games/import-pgn', {
      method: 'POST',
      body: JSON.stringify({ pgn, focus_player, auto_analyze }),
    }),
  computePieceShap: (fen: string) =>
    req<{ fen: string; pieces: Array<{ square: string; piece: string; color: 'white' | 'black'; raw_impact_cp: number; dynamic_surplus_cp: number }> }>(
      '/api/games/piece-shap',
      { method: 'POST', body: JSON.stringify({ fen }) }
    ),
  findSimilar: (fen: string, mode = 'hybrid', exclude_game_id = '', limit = 8) =>
    req<{ mode: string; indexed_positions: number; matches: Array<Record<string, any>> }>('/api/games/similar', {
      method: 'POST',
      body: JSON.stringify({ fen, mode, exclude_game_id, limit }),
    }),
  evalFen: (fen: string) =>
    req<{
      fen: string;
      stockfish: { cp_stm: number; win_stm: number; best_uci: string; best_san: string; pv_ucis: string[] };
      maia: { human_win_pct: number; policy_entropy: number; top_moves: Array<{ uci: string; san: string; prob: number }> };
    }>('/api/games/eval-fen', { method: 'POST', body: JSON.stringify({ fen }) }),

  // Training & Adaptive Profile
  getQueue: (card_type = 'all', repertoire_id = '', include_upcoming = false) => {
    const qs = new URLSearchParams({ card_type, include_upcoming: String(include_upcoming) });
    if (repertoire_id) qs.set('repertoire_id', repertoire_id);
    return req<{
      cards: TrainingCard[];
      is_practice_ahead?: boolean;
      counts: {
        due_puzzles: number;
        due_openings: number;
        due_bait?: number;
        due_total: number;
        total_puzzles?: number;
        total_openings?: number;
        total_bait?: number;
        total_cards: number;
        deck_total?: number;
        deck_due?: number;
        next_due_at?: number | null;
      };
      profile: Record<string, any>;
    }>(`/api/training/queue?${qs.toString()}`);
  },
  submitReview: (body: {
    card_id: string;
    correct: boolean;
    rating: number;
    response_ms: number;
    confidence: string;
    framing_arm: string;
    scaffolding_level: string;
    is_cold_probe: boolean;
    sensory_arm?: string;
    sensory_intensity?: number;
    inter_trial_ms?: number;
    hints_used?: number;
    revealed?: boolean;
    away_ms?: number;
    was_afk?: boolean;
  }) => req<Record<string, any>>('/api/training/review', { method: 'POST', body: JSON.stringify(body) }),
  listRepertoires: () => req<{ repertoires: Array<Record<string, any>> }>('/api/training/repertoires'),
  createRepertoire: (body: { name: string; color: 'white' | 'black'; description?: string; opening_family?: string; pgn?: string }) =>
    req<{ id: string; name: string; cards_created: number }>('/api/training/repertoires', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  addCardToRepertoire: (repId: string, body: { fen: string; solution_uci: string; setup_moves?: string[]; plan_note?: string; title?: string }) =>
    req<{ id: string; solution_san: string }>(`/api/training/repertoires/${repId}/cards`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteRepertoire: (repId: string) => req<{ ok: boolean }>(`/api/training/repertoires/${repId}`, { method: 'DELETE' }),
  deleteCard: (cardId: string) => req<{ ok: boolean }>(`/api/training/cards/${cardId}`, { method: 'DELETE' }),
  createPuzzleFromGame: (game_id: string, ply: number, mode: 'puzzle' | 'bait' = 'puzzle') =>
    req<{ id: string; solution_san: string; mode?: string; created?: boolean }>('/api/training/cards/from-game', {
      method: 'POST',
      body: JSON.stringify({ game_id, ply, mode }),
    }),
  generateBaitDrills: (max_drills = 8) =>
    req<{ created_cards: number; candidates_scanned: number }>(
      `/api/training/generate-bait-drills?max_drills=${max_drills}`,
      { method: 'POST' }
    ),
  explainMove: (fen: string, move_uci: string, played_uci = '') =>
    req<{
      fen: string;
      move_uci: string;
      move_san: string;
      eval_str: string;
      human_pct: number;
      is_computer_obscure: boolean;
      headline: string;
      reasons: string[];
      threat_after?: { uci: string; san: string; cp: number; summary: string } | null;
      played_comparison?: { played_san: string; cp_drop: number; refutation_line: string } | null;
      pv_steps: Array<{ idx: number; label: string; san: string; uci: string; fen: string }>;
      alternatives: Array<{
        uci: string;
        san: string;
        cp_stm: number;
        eval_str: string;
        cp_gap: number;
        human_pct: number;
        tag: string;
        severity?: 'best' | 'sound' | 'warn' | 'blunder';
        is_solution: boolean;
      }>;
    }>('/api/training/explain-move', {
      method: 'POST',
      body: JSON.stringify({ fen, move_uci, played_uci }),
    }),
  getProfile: () => req<LearnerProfile>('/api/training/profile'),
  getAchievements: () => req<import('../types/chess').AchievementsPayload>('/api/training/achievements'),
  markAchievementsSeen: () => req<{ ok: boolean }>('/api/training/achievements/mark-seen', { method: 'POST' }),
  updateProfile: (
    body: Partial<{
      motivation_mode: string;
      sound_enabled: boolean;
      haptics_enabled: boolean;
      board_theme: string;
      weekly_goal_days: number;
      sensory_policy: string;
      sensory_intensity_cap: number;
    }>
  ) => req<LearnerProfile>('/api/training/profile', { method: 'PATCH', body: JSON.stringify(body) }),

  // Opening Book & Leak Radar
  exploreOpening: (fen: string, source = 'personal', color = '', book_id = '') => {
    const qs = new URLSearchParams({ fen, source });
    if (color) qs.set('color', color);
    if (book_id) qs.set('book_id', book_id);
    return req<Record<string, any>>(`/api/openings/explore?${qs.toString()}`);
  },
  practicalOpeningScores: (fen: string, moves: string[], opp_elo = 1600) =>
    req<{
      fen: string;
      opp_elo: number;
      cached?: boolean;
      scores: Array<{
        uci: string;
        san: string;
        sf_win_pct: number;
        sf_cp: number;
        practical_win_pct: number;
        human_win_pct: number;
        trap_bonus: number;
        opp_lure: {
          san: string;
          uci: string;
          prob_pct: number;
          cost_pct: number;
          best_reply_san: string;
        } | null;
      }>;
    }>('/api/openings/practical', {
      method: 'POST',
      body: JSON.stringify({ fen, moves, opp_elo }),
    }),
  getEco: () => req<{ openings: Array<{ eco: string; name: string; moves: string; plan: string }> }>('/api/openings/eco'),
  getLeaks: (min_games = 2) => req<Record<string, any>>(`/api/openings/leaks?min_games=${min_games}`),
  generateLeakDrills: (max_leaks = 5) =>
    req<{ created_cards: number; repertoires: string[]; leaks_patched: number }>(
      `/api/openings/generate-leak-drills?max_leaks=${max_leaks}`,
      { method: 'POST' }
    ),
  listBooks: () => req<{ books: Array<{ id: string; name: string; size_bytes: number; uploaded_at: number }> }>('/api/openings/books'),
  uploadBook: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<{ id: string; name: string; size_bytes: number }>('/api/openings/books/upload', { method: 'POST', body: fd });
  },

  // Insights Lab
  getInsights: (speed = '', color = '', force = false) => {
    const qs = new URLSearchParams();
    if (speed) qs.set('speed', speed);
    if (color) qs.set('color', color);
    if (force) qs.set('force', 'true');
    const q = qs.toString();
    return req<Record<string, any>>(`/api/insights${q ? `?${q}` : ''}`);
  },
  runResignationAutopsy: (limit = 50) =>
    req<Record<string, any>>(`/api/insights/resignation-autopsy?limit=${limit}`, { method: 'POST' }),

  // Sync & Settings
  listAccounts: () => req<{ accounts: Array<Record<string, any>> }>('/api/sync/accounts'),
  addAccount: (body: { platform: 'lichess' | 'chesscom'; username: string; token?: string; poll_interval_sec?: number; initial_max_games?: number }) =>
    req<Record<string, any>>('/api/sync/accounts', { method: 'POST', body: JSON.stringify(body) }),
  syncAccountNow: (id: number, max_games = 60, full_history = false) =>
    req<Record<string, any>>(
      `/api/sync/accounts/${id}/sync?max_games=${max_games}&full_history=${full_history}`,
      { method: 'POST' },
    ),
  deleteAccount: (id: number) => req<{ ok: boolean }>(`/api/sync/accounts/${id}`, { method: 'DELETE' }),
  getSyncStatus: () =>
    req<{
      is_syncing: boolean;
      sync_progress?: { platform: string; username: string; fetched: number; inserted: number; full_history: boolean } | null;
      currently_analyzing: string | null;
      pending_analysis: number;
      analyzed_games: number;
      total_user_games: number;
      enabled_accounts: number;
    }>('/api/sync/status'),
  getSettings: () => req<Record<string, any>>('/api/settings'),
  updateSettings: (body: Record<string, any>) =>
    req<Record<string, any>>('/api/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  testLlm: () => req<{ ok: boolean; message: string; models?: string[] }>('/api/settings/test-llm', { method: 'POST' }),

  // Interactive AI Position Coach Agent
  getAgentStatus: () =>
    req<{
      configured: boolean;
      provider: string;
      model: string;
      base_url: string;
      has_api_key: boolean;
      providers: Record<string, { base_url: string; model: string }>;
    }>('/api/agent/status'),
  precomputeAgent: (fen: string, preMoveFen?: string) =>
    req<{ ready: boolean; cached: boolean; source?: string; has_shap?: boolean; elapsed_ms: number }>('/api/agent/precompute', {
      method: 'POST',
      body: JSON.stringify({ fen, pre_move_fen: preMoveFen || undefined }),
    }),
  getAgentThread: (fen: string) =>
    req<{
      fen: string;
      turns: Array<{
        id: number;
        role: 'user' | 'assistant';
        content: string;
        fen: string;
        overlay?: BoardOverlay;
        tool_calls?: Array<{ name: string; summary: string }>;
      }>;
    }>(`/api/agent/thread?fen=${encodeURIComponent(fen)}`),
  clearAgentThread: (fen: string) =>
    req<{ ok: boolean }>(`/api/agent/thread?fen=${encodeURIComponent(fen)}`, { method: 'DELETE' }),
  chatWithAgent: (body: {
    fen: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    context?: Record<string, any>;
  }) =>
    req<{
      reply: string;
      overlay: BoardOverlay;
      tool_calls: Array<{ name: string; summary: string }>;
      model: string;
      provider: string;
      precomputed_cached?: boolean;
      precompute_ms?: number;
    }>('/api/agent/chat', { method: 'POST', body: JSON.stringify(body) }),

  // Global User Feedback & Bug Reports
  submitFeedback: (body: {
    category: 'bug' | 'ui' | 'analysis' | 'idea' | 'other';
    message: string;
    page: string;
    context?: Record<string, any>;
  }) => req<{ ok: boolean; report: FeedbackReport }>('/api/feedback', { method: 'POST', body: JSON.stringify(body) }),
  listAdminFeedback: () =>
    req<{ reports: FeedbackReport[]; open_count: number }>('/api/feedback/admin'),
  updateFeedbackStatus: (id: number, status: 'open' | 'resolved') =>
    req<{ ok: boolean }>(`/api/feedback/admin/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  deleteFeedback: (id: number) =>
    req<{ ok: boolean }>(`/api/feedback/admin/${id}`, { method: 'DELETE' }),

  // Play vs. Maia-3 / Stockfish 19 Sparring
  sparringMove: (body: {
    fen: string;
    bot_engine?: 'maia' | 'stockfish';
    bot_elo?: number;
    player_elo?: number;
    temperature?: number;
    repertoire_id?: string;
    last_player_fen?: string;
    last_player_uci?: string;
    include_coach_eval?: boolean;
  }) =>
    req<{
      bot_engine?: 'maia' | 'stockfish';
      bot_move_uci: string | null;
      bot_move_san: string | null;
      bot_move_prob?: number;
      new_fen: string;
      in_repertoire_book: boolean;
      maia_top_moves: Array<{ uci: string; san: string; prob: number }>;
      human_win_pct_white: number;
      sf_eval_cp_white: number;
      sf_win_pct_white: number;
      player_feedback: Record<string, any> | null;
      game_over: boolean;
      result: string;
      termination: string;
    }>('/api/sparring/move', { method: 'POST', body: JSON.stringify(body) }),
  sparringHint: (fen: string, player_elo = 1500) =>
    req<{
      best_uci: string;
      best_san: string;
      cp_stm: number;
      win_stm: number;
      pv_san: string[];
      maia_top: Array<{ uci: string; san: string; prob: number }>;
    }>('/api/sparring/hint', { method: 'POST', body: JSON.stringify({ fen, player_elo }) }),
  saveSparringGame: (body: {
    start_fen: string;
    uci_moves: string[];
    player_color: 'white' | 'black';
    bot_engine?: 'maia' | 'stockfish';
    bot_elo: number;
    player_elo: number;
    result: string;
    termination: string;
    mode_label: string;
    auto_analyze?: boolean;
  }) => req<{ id: string; queued_for_analysis: boolean }>('/api/sparring/save-game', { method: 'POST', body: JSON.stringify(body) }),

  // Motif Puzzle Bank (Lichess CC0)
  getPuzzleBankStats: () => req<PuzzleBankStats>('/api/puzzles/stats'),
  getNextBankPuzzles: (params: {
    theme?: string;
    min_rating?: number;
    max_rating?: number;
    auto_match?: boolean;
    unsolved_only?: boolean;
    count?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.theme) qs.set('theme', params.theme);
    if (params.min_rating !== undefined) qs.set('min_rating', String(params.min_rating));
    if (params.max_rating !== undefined) qs.set('max_rating', String(params.max_rating));
    if (params.auto_match !== undefined) qs.set('auto_match', String(params.auto_match));
    if (params.unsolved_only !== undefined) qs.set('unsolved_only', String(params.unsolved_only));
    if (params.count !== undefined) qs.set('count', String(params.count));
    return req<{ puzzles: BankPuzzle[]; resolved_theme: string; user_rating: number; rating_window: [number, number] }>(
      `/api/puzzles/next?${qs.toString()}`
    );
  },
  recordPuzzleBankAttempt: (puzzleId: string, solved: boolean, time_ms: number) =>
    req<{ puzzle_id: string; solved: boolean; rating_before: number; new_rating: number; rating_delta: number }>(
      `/api/puzzles/${encodeURIComponent(puzzleId)}/attempt`,
      { method: 'POST', body: JSON.stringify({ solved, time_ms }) }
    ),
  addBankPuzzleToFsrs: (puzzleId: string) =>
    req<{ card_id: string; title: string; solution_san: string }>(
      `/api/puzzles/${encodeURIComponent(puzzleId)}/add-to-fsrs`,
      { method: 'POST' }
    ),
  importLichessPuzzles: (body: {
    max_puzzles?: number;
    min_rating?: number;
    max_rating?: number;
    min_popularity?: number;
    theme_filter?: string;
  }) =>
    req<{ ok: boolean; scanned: number; imported: number; total_in_bank: number }>('/api/puzzles/import-lichess', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importPuzzleCsv: (file: File, max_puzzles = 25000) => {
    const fd = new FormData();
    fd.append('file', file);
    return req<{ ok: boolean; scanned: number; imported: number; total_in_bank: number }>(
      `/api/puzzles/import-csv?max_puzzles=${max_puzzles}`,
      { method: 'POST', body: fd }
    );
  },

  // Visual Repertoire Tree, PGN Study Import & Coverage
  getRepertoireTree: (repId: string) => req<RepertoireTreeRes>(`/api/training/repertoires/${encodeURIComponent(repId)}/tree`),
  importRepertoirePgn: (repId: string, pgn: string) =>
    req<{ chapters: number; added: number; updated: number; total_cards: number }>(
      `/api/training/repertoires/${encodeURIComponent(repId)}/import-pgn`,
      { method: 'POST', body: JSON.stringify({ pgn }) }
    ),
  exportRepertoirePgn: (repId: string) =>
    req<{ pgn: string }>(`/api/training/repertoires/${encodeURIComponent(repId)}/export-pgn`),
  analyzeRepertoireCoverage: (repId: string, body: { source: 'personal' | 'lichess' | 'masters'; min_freq?: number; max_depth?: number }) =>
    req<RepertoireCoverageRes>(`/api/training/repertoires/${encodeURIComponent(repId)}/coverage`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

export function streamInsightsReport(
  speed: string,
  color: string,
  force: boolean,
  handlers: {
    onEvent: (ev: Record<string, any>) => void;
    onComplete: (data: Record<string, any>, cacheHit: boolean) => void;
    onError: (err: string) => void;
  },
): () => void {
  const qs = new URLSearchParams();
  if (speed) qs.set('speed', speed);
  if (color) qs.set('color', color);
  if (force) qs.set('force', 'true');
  const url = `/api/insights/stream${qs.toString() ? `?${qs.toString()}` : ''}`;
  const es = new EventSource(url);
  let finished = false;

  es.onmessage = (e) => {
    try {
      const parsed = JSON.parse(e.data) as Record<string, any>;
      if (parsed.type === 'complete') {
        finished = true;
        es.close();
        handlers.onComplete(parsed.data, Boolean(parsed.cache_hit));
      } else if (parsed.type === 'error') {
        finished = true;
        es.close();
        handlers.onError(parsed.message || 'Insights computation error');
      } else {
        handlers.onEvent(parsed);
      }
    } catch {
      // ignore malformed chunk
    }
  };
  es.onerror = () => {
    if (!finished) {
      finished = true;
      es.close();
      // Fallback to standard REST endpoint if SSE stream drops
      api
        .getInsights(speed, color, force)
        .then((d) => handlers.onComplete(d, Boolean(d?.cache_hit)))
        .catch((err) => handlers.onError(String(err?.message || 'Connection error')));
    }
  };
  return () => {
    finished = true;
    es.close();
  };
}

export function subscribeLiveEvents(onEvent: (ev: LiveEvent) => void): () => void {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => {
    try {
      const parsed = JSON.parse(e.data) as LiveEvent;
      onEvent(parsed);
    } catch {
      // ignore heartbeats
    }
  };
  return () => es.close();
}
