from __future__ import annotations

import json
import sqlite3
import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any, Iterator

from app.config import DB_PATH

_LOCKS_GUARD = threading.Lock()
_WRITE_LOCKS: dict[Path, threading.RLock] = {}

CURRENT_DB_PATH: ContextVar[Path] = ContextVar("caissa_current_db_path", default=DB_PATH)
CURRENT_USER_ID: ContextVar[int] = ContextVar("caissa_current_user_id", default=0)


def get_current_db_path() -> Path:
    return CURRENT_DB_PATH.get()


def get_current_user_id() -> int:
    return CURRENT_USER_ID.get()


def _lock_for(db_path: Path) -> threading.RLock:
    resolved = db_path.resolve()
    with _LOCKS_GUARD:
        lk = _WRITE_LOCKS.get(resolved)
        if lk is None:
            lk = threading.RLock()
            _WRITE_LOCKS[resolved] = lk
        return lk


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    target = db_path or CURRENT_DB_PATH.get()
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def db_read(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = get_connection(db_path)
    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def db_write(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    target = db_path or CURRENT_DB_PATH.get()
    with _lock_for(target):
        conn = get_connection(target)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL CHECK(platform IN ('lichess', 'chesscom')),
    username TEXT NOT NULL,
    token TEXT DEFAULT '',
    enabled INTEGER DEFAULT 1,
    poll_interval_sec INTEGER DEFAULT 60,
    last_synced_at INTEGER DEFAULT 0,
    last_game_ts INTEGER DEFAULT 0,
    last_error TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(platform, username)
);

CREATE TABLE IF NOT EXISTS games (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,             -- lichess | chesscom | pgn | master
    external_id TEXT DEFAULT '',
    url TEXT DEFAULT '',
    white TEXT NOT NULL,
    black TEXT NOT NULL,
    white_elo INTEGER DEFAULT 1500,
    black_elo INTEGER DEFAULT 1500,
    focus_player TEXT DEFAULT '',
    focus_color TEXT DEFAULT 'white', -- white | black
    result TEXT NOT NULL,             -- 1-0 | 0-1 | 1/2-1/2 | *
    focus_result TEXT DEFAULT 'draw', -- win | loss | draw
    status TEXT DEFAULT 'unknown',    -- resign | mate | outoftime | draw | unknown
    time_control TEXT DEFAULT '600+0',
    speed TEXT DEFAULT 'rapid',
    rated INTEGER DEFAULT 1,
    eco TEXT DEFAULT '',
    opening_name TEXT DEFAULT 'Unknown',
    opening_family TEXT DEFAULT 'Unknown',
    played_at INTEGER NOT NULL,       -- unix ms
    plies_count INTEGER DEFAULT 0,
    rating_diff INTEGER DEFAULT 0,
    pgn TEXT NOT NULL,
    clocks_json TEXT DEFAULT '[]',    -- centiseconds per ply if available
    analysis_status TEXT DEFAULT 'pending', -- pending | running | done | error
    analyzed_at INTEGER DEFAULT 0,
    summary_json TEXT DEFAULT '{}',   -- game accuracy, drift windows, shap, coach brief, motifs, deviation
    briefing_seen INTEGER DEFAULT 0,  -- for zero-touch post-game briefing inbox!
    created_at INTEGER NOT NULL,
    UNIQUE(source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_games_played_at ON games(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_games_analysis ON games(analysis_status);
CREATE INDEX IF NOT EXISTS idx_games_opening ON games(opening_family);
CREATE INDEX IF NOT EXISTS idx_games_source ON games(source);

CREATE TABLE IF NOT EXISTS game_positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    ply INTEGER NOT NULL,
    move_number INTEGER NOT NULL,
    color TEXT NOT NULL,
    is_focus INTEGER DEFAULT 0,
    fen TEXT NOT NULL,
    fen_key TEXT NOT NULL,            -- first 4 FEN fields for exact transposition search
    san TEXT NOT NULL,
    uci TEXT NOT NULL,
    sf_best_uci TEXT DEFAULT '',
    sf_best_san TEXT DEFAULT '',
    sf_best_cp REAL DEFAULT 0.0,
    sf_best_win REAL DEFAULT 50.0,
    played_win REAL DEFAULT 50.0,
    delta_win REAL DEFAULT 0.0,
    lichess_acc REAL DEFAULT 100.0,
    only_move_gap REAL DEFAULT 0.0,
    sf_sharpness REAL DEFAULT 0.0,
    gb_instability REAL DEFAULT 0.0,
    human_win_pct REAL DEFAULT 50.0,
    human_engine_skew REAL DEFAULT 0.0,
    policy_entropy REAL DEFAULT 0.0,
    played_human_prob REAL DEFAULT 0.0,
    best_human_prob REAL DEFAULT 0.0,
    expected_human_err REAL DEFAULT 0.0,
    residual_err REAL DEFAULT 0.0,
    voc REAL DEFAULT 0.0,
    trap_value REAL DEFAULT 0.0,
    skill_grad_played REAL DEFAULT 0.0,
    skill_grad_best REAL DEFAULT 0.0,
    mistake_type TEXT DEFAULT 'none',
    motifs_json TEXT DEFAULT '[]',
    think_time REAL,
    clk_before REAL,
    clk_frac REAL,
    fragility REAL DEFAULT 0.0,
    tension REAL DEFAULT 0.0,
    phase REAL DEFAULT 1.0,
    phase_label TEXT DEFAULT 'opening',
    premature_liquidation INTEGER DEFAULT 0,
    horizon_depth INTEGER,
    direction TEXT DEFAULT 'forward',
    piece_type TEXT DEFAULT 'pawn',
    is_quiet_best INTEGER DEFAULT 0,
    sf_multipv_json TEXT DEFAULT '[]',
    maia_top_json TEXT DEFAULT '[]',
    maia_emb BLOB,                    -- float32[256] neutral-Elo embedding
    struct_vec BLOB,                  -- float32[40] interpretable structural+graph vector
    bm25_tokens TEXT DEFAULT '',      -- space-separated Ganguly SIGIR 2014 tokens
    UNIQUE(game_id, ply)
);

CREATE INDEX IF NOT EXISTS idx_pos_fen_key ON game_positions(fen_key);
CREATE INDEX IF NOT EXISTS idx_pos_game ON game_positions(game_id, ply);
CREATE INDEX IF NOT EXISTS idx_pos_focus_mistake ON game_positions(is_focus, mistake_type);

-- Unified FSRS cards powering BOTH Personalized Puzzles & Opening Repertoire Lines!
CREATE TABLE IF NOT EXISTS training_cards (
    id TEXT PRIMARY KEY,
    card_type TEXT NOT NULL CHECK(card_type IN ('puzzle', 'opening')),
    repertoire_id TEXT DEFAULT '',    -- empty for puzzles
    game_id TEXT DEFAULT '',
    game_url TEXT DEFAULT '',
    ply INTEGER DEFAULT 0,
    color TEXT NOT NULL,              -- white | black (player perspective)
    fen TEXT NOT NULL,
    fen_key TEXT NOT NULL,
    setup_moves_json TEXT DEFAULT '[]', -- UCI moves from startpos to reach position (for line context vs cold probe!)
    parent_fen_key TEXT DEFAULT '',     -- DAG parent for FIRe upward credit & sibling dispersal
    solution_uci TEXT NOT NULL,
    solution_san TEXT NOT NULL,
    solution_line_json TEXT DEFAULT '[]', -- multi-ply continuation [uci, ...]
    played_uci TEXT DEFAULT '',           -- user's mistake / beginner magnet move (for counterfactual refutation!)
    played_san TEXT DEFAULT '',
    refutation_line_json TEXT DEFAULT '[]', -- tactical refutation of played_uci!
    title TEXT NOT NULL,
    plan_note TEXT DEFAULT '',            -- Conceptual Plan framing (Arm A)
    refutation_note TEXT DEFAULT '',      -- Counterfactual "Why Not?" framing (Arm B)
    game_anchor_note TEXT DEFAULT '',     -- Personal Game Anchor framing (Arm C)
    motifs_json TEXT DEFAULT '[]',
    opening_family TEXT DEFAULT '',
    fan_count INTEGER DEFAULT 1,          -- branching factor at parent (Anderson 1974)
    opp_frequency REAL DEFAULT 1.0,       -- how often player's real opponents play this branch!
    priority_score REAL DEFAULT 1.0,
    elo_threshold INTEGER DEFAULT 1500,   -- Maia-3 Elo acquisition estimate
    -- FSRS-4.5 DSR state
    state TEXT DEFAULT 'new',             -- new | learning | review | relearning
    stability REAL DEFAULT 0.0,
    difficulty REAL DEFAULT 5.0,
    reps INTEGER DEFAULT 0,
    lapses INTEGER DEFAULT 0,
    last_review_at INTEGER DEFAULT 0,
    due_at INTEGER NOT NULL,
    last_cold_probe_at INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cards_due ON training_cards(card_type, due_at);
CREATE INDEX IF NOT EXISTS idx_cards_rep ON training_cards(repertoire_id);
CREATE INDEX IF NOT EXISTS idx_cards_fen ON training_cards(fen_key);

CREATE TABLE IF NOT EXISTS repertoires (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL CHECK(color IN ('white', 'black')),
    description TEXT DEFAULT '',
    opening_family TEXT DEFAULT '',
    source TEXT DEFAULT 'custom',      -- custom | pgn | auto_leak
    target_elo_recovery REAL DEFAULT 0.0,
    created_at INTEGER NOT NULL
);

-- Learner Adaptive Profile: Hexad motivation mode, Thompson-Sampling framing bandit, 85% rolling accuracy, weekly cadence!
CREATE TABLE IF NOT EXISTS learner_profile (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    motivation_mode TEXT DEFAULT 'achiever', -- achiever | explorer | quest | zen
    sound_enabled INTEGER DEFAULT 1,
    haptics_enabled INTEGER DEFAULT 1,
    board_theme TEXT DEFAULT 'walnut',       -- walnut | sage | slate
    -- Thompson Sampling Beta(alpha, beta) for 4 pedagogical framing arms:
    bandit_json TEXT NOT NULL,
    -- Co-Optimized Sensory Reward Bandit (visual + audible feedback arms):
    sensory_bandit_json TEXT DEFAULT '',
    sensory_policy TEXT DEFAULT 'auto',      -- auto | tactile_zen | harmonic_combo | crisp_kinetic | affirmative_glow
    sensory_intensity_cap REAL DEFAULT 0.9,
    session_combo INTEGER DEFAULT 0,
    recent_latencies_json TEXT DEFAULT '[]',
    recent_inter_trial_json TEXT DEFAULT '[]',
    -- Rolling accuracy window for Wilson's 85% Rule
    recent_outcomes_json TEXT DEFAULT '[]',
    -- Weekly cadence + Streak Shield (Silverman & Barasch 2023)
    weekly_goal_days INTEGER DEFAULT 4,
    active_days_json TEXT DEFAULT '[]',
    streak_shields INTEGER DEFAULT 2,
    mastery_xp INTEGER DEFAULT 0,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS review_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL,
    card_type TEXT NOT NULL,
    rating INTEGER NOT NULL,          -- 1=Again, 2=Hard, 3=Good, 4=Easy
    correct INTEGER NOT NULL,
    response_ms INTEGER DEFAULT 0,
    confidence TEXT DEFAULT 'normal', -- sure | normal | guess
    framing_arm TEXT DEFAULT 'plan',  -- plan | refutation | anchor | socratic
    scaffolding_level TEXT DEFAULT 'faded', -- guided | faded | retrieval
    is_cold_probe INTEGER DEFAULT 0,
    hypercorrection INTEGER DEFAULT 0,
    sensory_arm TEXT DEFAULT 'harmonic_combo',
    sensory_intensity REAL DEFAULT 0.65,
    inter_trial_ms INTEGER DEFAULT 0,
    engagement_score REAL DEFAULT 0.5,
    hints_used INTEGER DEFAULT 0,
    revealed INTEGER DEFAULT 0,
    combo_before INTEGER DEFAULT 0,
    away_ms INTEGER DEFAULT 0,
    was_afk INTEGER DEFAULT 0,
    reviewed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS explorer_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS position_coach_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS position_coach_threads (
    thread_key TEXT PRIMARY KEY,
    fen TEXT NOT NULL,
    turns_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS polyglot_books (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    size_bytes INTEGER DEFAULT 0,
    uploaded_at INTEGER NOT NULL
);

-- Multi-Timescale Adaptation Telemetry (Seconds / Hours / Days closed-loop control)
CREATE TABLE IF NOT EXISTS adaptation_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timescale TEXT NOT NULL CHECK(timescale IN ('seconds', 'hours', 'days')),
    trigger_metric TEXT NOT NULL,     -- e.g. 'rolling_acc_low', 'fast_confident_error', 'delayed_recall_win', 'real_game_transfer'
    action_taken TEXT NOT NULL,       -- human-readable adaptation description
    detail_json TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_adapt_ts ON adaptation_events(timescale, created_at DESC);

CREATE TABLE IF NOT EXISTS daily_snapshots (
    day TEXT PRIMARY KEY,             -- YYYY-MM-DD
    rapid_elo INTEGER DEFAULT 0,
    blindspot_rate REAL DEFAULT 0.0,
    drill_accuracy REAL DEFAULT 0.0,
    delayed_retention REAL DEFAULT 0.0,
    reviews_done INTEGER DEFAULT 0,
    games_analyzed INTEGER DEFAULT 0,
    best_framing_arm TEXT DEFAULT 'plan',
    transfer_score REAL DEFAULT 0.0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_achievements (
    id TEXT PRIMARY KEY,
    unlocked_at INTEGER NOT NULL,
    progress_val REAL DEFAULT 0.0,
    target_val REAL DEFAULT 1.0,
    evidence_text TEXT DEFAULT '',
    evidence_game_id TEXT DEFAULT '',
    seen INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS puzzle_bank_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    puzzle_id TEXT NOT NULL,
    solved INTEGER NOT NULL,
    rating_before INTEGER DEFAULT 1500,
    rating_after INTEGER DEFAULT 1500,
    puzzle_rating INTEGER DEFAULT 1500,
    time_ms INTEGER DEFAULT 0,
    themes TEXT DEFAULT '',
    attempted_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pb_attempts_pid ON puzzle_bank_attempts(puzzle_id);
CREATE INDEX IF NOT EXISTS idx_pb_attempts_ts ON puzzle_bank_attempts(attempted_at DESC);
"""

DEFAULT_SETTINGS = {
    "auto_sync_enabled": "true",
    "auto_analyze_enabled": "true",
    "auto_extract_puzzles": "true",
    "llm_provider": "none",          # none | ollama | openai
    "llm_base_url": "http://localhost:11434",
    "llm_model": "llama3.2",
    "llm_api_key": "",
    "focus_username": "",
    "notify_post_game": "true",
}

DEFAULT_BANDIT = {
    "plan": {"alpha": 2.0, "beta": 1.0, "label": "Conceptual Plan First", "trials": 0, "wins": 0},
    "refutation": {"alpha": 2.0, "beta": 1.0, "label": "Counterfactual Refutation", "trials": 0, "wins": 0},
    "anchor": {"alpha": 2.0, "beta": 1.0, "label": "Personal Game Anchor", "trials": 0, "wins": 0},
    "socratic": {"alpha": 2.0, "beta": 1.0, "label": "Socratic Minimal", "trials": 0, "wins": 0},
}

DEFAULT_SENSORY_BANDIT = {
    "tactile_zen": {
        "alpha": 2.0,
        "beta": 1.0,
        "label": "Tactile Zen",
        "tagline": "Warm wood thud · subtle emerald square bloom · zero visual noise",
        "trials": 0,
        "wins": 0,
        "avg_engage": 0.67,
        "avg_inter_trial_ms": 0,
    },
    "harmonic_combo": {
        "alpha": 2.0,
        "beta": 1.0,
        "label": "Harmonic Combo",
        "tagline": "Ascending pentatonic marimba · radial ripple · combo momentum",
        "trials": 0,
        "wins": 0,
        "avg_engage": 0.67,
        "avg_inter_trial_ms": 0,
    },
    "crisp_kinetic": {
        "alpha": 2.0,
        "beta": 1.0,
        "label": "Crisp Kinetic",
        "tagline": "Snappy acoustic snap · piece spring pop · spark burst",
        "trials": 0,
        "wins": 0,
        "avg_engage": 0.67,
        "avg_inter_trial_ms": 0,
    },
    "affirmative_glow": {
        "alpha": 2.0,
        "beta": 1.0,
        "label": "Affirmative Glow",
        "tagline": "Warm cadence · gentle error cushion · breakthrough shimmer",
        "trials": 0,
        "wins": 0,
        "avg_engage": 0.67,
        "avg_inter_trial_ms": 0,
    },
}


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db(db_path: Path = DB_PATH) -> None:
    now_ms = int(time.time() * 1000)
    with db_write(db_path) as conn:
        conn.executescript(SCHEMA_SQL)
        # Safe online migrations for existing databases
        _ensure_column(conn, "learner_profile", "sensory_bandit_json", "TEXT DEFAULT ''")
        _ensure_column(conn, "learner_profile", "sensory_policy", "TEXT DEFAULT 'auto'")
        _ensure_column(conn, "learner_profile", "sensory_intensity_cap", "REAL DEFAULT 0.9")
        _ensure_column(conn, "learner_profile", "session_combo", "INTEGER DEFAULT 0")
        _ensure_column(conn, "learner_profile", "recent_latencies_json", "TEXT DEFAULT '[]'")
        _ensure_column(conn, "learner_profile", "recent_inter_trial_json", "TEXT DEFAULT '[]'")
        _ensure_column(conn, "review_logs", "sensory_arm", "TEXT DEFAULT 'harmonic_combo'")
        _ensure_column(conn, "review_logs", "sensory_intensity", "REAL DEFAULT 0.65")
        _ensure_column(conn, "review_logs", "inter_trial_ms", "INTEGER DEFAULT 0")
        _ensure_column(conn, "review_logs", "engagement_score", "REAL DEFAULT 0.5")
        _ensure_column(conn, "review_logs", "hints_used", "INTEGER DEFAULT 0")
        _ensure_column(conn, "review_logs", "revealed", "INTEGER DEFAULT 0")
        _ensure_column(conn, "review_logs", "combo_before", "INTEGER DEFAULT 0")
        _ensure_column(conn, "review_logs", "away_ms", "INTEGER DEFAULT 0")
        _ensure_column(conn, "review_logs", "was_afk", "INTEGER DEFAULT 0")
        _ensure_column(conn, "game_positions", "sf_multipv_json", "TEXT DEFAULT '[]'")

        for k, v in DEFAULT_SETTINGS.items():
            conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (k, v))
        conn.execute(
            """
            INSERT OR IGNORE INTO learner_profile(id, bandit_json, sensory_bandit_json, updated_at)
            VALUES(1, ?, ?, ?)
            """,
            (json.dumps(DEFAULT_BANDIT), json.dumps(DEFAULT_SENSORY_BANDIT), now_ms),
        )
        conn.execute(
            """
            UPDATE learner_profile
            SET sensory_bandit_json = ?
            WHERE id = 1 AND (sensory_bandit_json IS NULL OR sensory_bandit_json = '')
            """,
            (json.dumps(DEFAULT_SENSORY_BANDIT),),
        )
        # Strip accidental move spoilers like " (h4)" from any existing training card titles
        conn.execute(
            """
            UPDATE training_cards
            SET title = TRIM(SUBSTR(title, 1, LENGTH(title) - LENGTH(' (' || solution_san || ')')))
            WHERE solution_san != '' AND title LIKE '% (' || solution_san || ')'
            """
        )
        conn.execute(
            """
            UPDATE training_cards
            SET refutation_note = REPLACE(refutation_note, 'Playing ' || solution_san, 'Finding the best reply')
            WHERE solution_san != '' AND refutation_note LIKE '%Playing ' || solution_san || '%'
            """
        )
    _repair_stale_puzzle_cues(db_path)


def _repair_stale_puzzle_cues(db_path: Path = DB_PATH) -> None:
    """
    Upgrade any existing puzzle cards whose plan_note/motifs used the old engine-only
    'is_quiet' flag (e.g. mislabeling defensive blocks like 21.Bd3 as 'quiet') or
    attached move-3 opening boilerplate to middlegame puzzles (ply >= 14).
    """
    try:
        import chess
        from app.analysis.graph_features import classify_move_geometry
        from app.db.seed import ECO_CATALOG
    except Exception:
        return

    opening_boilerplate = [e["plan"] for e in ECO_CATALOG] + [
        "Improve your worst-placed piece, maintain central tension",
    ]

    with db_read(db_path) as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, ply, color, fen, solution_uci, plan_note, motifs_json FROM training_cards WHERE card_type = 'puzzle'"
            ).fetchall()
        ]
    updates: list[tuple[str, str, str]] = []
    for r in rows:
        try:
            note = r.get("plan_note") or ""
            if "You were NOT lost!" in note:
                continue
            bd = chess.Board(r["fen"])
            mv = chess.Move.from_uci(r["solution_uci"])
            if mv not in bd.legal_moves:
                continue
            col = chess.WHITE if r["color"] == "white" else chess.BLACK
            geo = classify_move_geometry(bd, mv, col)
            motifs = json.loads(r.get("motifs_json") or "[]")
            changed = False

            if not geo["is_quiet"] and "missed_quiet_move" in motifs:
                motifs = [m for m in motifs if m != "missed_quiet_move"]
                if geo["is_defensive_save"] and "defensive_save" not in motifs:
                    motifs.append("defensive_save")
                elif geo["is_tactical_threat"] and "tactical_threat" not in motifs:
                    motifs.append("tactical_threat")
                changed = True

            is_forcing_strike = bd.gives_check(mv) or bd.is_capture(mv)
            has_opening_boilerplate = int(r.get("ply") or 0) >= 14 and any(bp in note for bp in opening_boilerplate)
            needs_forcing_relabel = is_forcing_strike and geo["is_defensive_save"] and "active defensive move" in note
            needs_note_fix = (
                (not geo["is_quiet"] and "Quiet positional/prophylactic" in note)
                or has_opening_boilerplate
                or needs_forcing_relabel
            )
            if needs_note_fix:
                if geo["is_defensive_save"] and is_forcing_strike:
                    note = f"Your {geo['saved_piece']} is under attack — look for a forcing counter-strike (checks, captures, or discovered attacks)!"
                elif geo["is_defensive_save"] and geo["is_tactical_threat"]:
                    note = f"Your {geo['saved_piece']} is under attack! Find the active defensive move that neutralizes the threat with counter-pressure."
                elif geo["is_defensive_save"]:
                    note = f"Your {geo['saved_piece']} is under attack — find the cleanest interposition, escape, or defense."
                elif is_forcing_strike and geo["is_tactical_threat"]:
                    note = "Forcing tactical strike! Calculate checks, captures, and discovered attacks first."
                elif geo["is_tactical_threat"]:
                    note = "Seize the initiative with an active tactical threat — scan checks, forks, pins, discovered attacks, and loose pieces."
                elif geo["is_quiet"]:
                    note = f"Quiet positional/prophylactic move ({geo['piece_type']}) beats forcing play."
                elif geo["direction"] == "backward":
                    note = "Look backward! A retreating move holds or wins the key square."
                else:
                    note = "Forcing tactical sequence — calculate checks, captures, and direct threats first."
                changed = True

            if changed:
                updates.append((note, json.dumps(motifs), r["id"]))
        except Exception:
            continue

    if updates:
        with db_write(db_path) as conn:
            conn.executemany("UPDATE training_cards SET plan_note = ?, motifs_json = ? WHERE id = ?", updates)

    # Also downgrade false-quiet defensive saves / tactical threats in already-analyzed game_positions
    with db_read(db_path) as conn:
        pos_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, color, fen, sf_best_uci, motifs_json FROM game_positions WHERE is_quiet_best = 1 AND sf_best_uci != ''"
            ).fetchall()
        ]
    pos_updates: list[tuple[str, int]] = []
    for pr in pos_rows:
        try:
            bd = chess.Board(pr["fen"])
            mv = chess.Move.from_uci(pr["sf_best_uci"])
            if mv not in bd.legal_moves:
                continue
            col = chess.WHITE if pr["color"] == "white" else chess.BLACK
            geo = classify_move_geometry(bd, mv, col)
            if not geo["is_quiet"]:
                motifs = json.loads(pr.get("motifs_json") or "[]")
                if "missed_quiet_move" in motifs:
                    motifs = [m for m in motifs if m != "missed_quiet_move"]
                    if geo["is_defensive_save"] and "defensive_save" not in motifs:
                        motifs.append("defensive_save")
                    elif geo["is_tactical_threat"] and "tactical_threat" not in motifs:
                        motifs.append("tactical_threat")
                pos_updates.append((json.dumps(motifs), pr["id"]))
        except Exception:
            continue
    if pos_updates:
        with db_write(db_path) as conn:
            conn.executemany(
                "UPDATE game_positions SET is_quiet_best = 0, motifs_json = ? WHERE id = ?",
                pos_updates,
            )

    # Cap any Day-1 cards whose stability inflated past FSRS's theoretical Day-1 max (13.82d)
    # from the old rapid-loop FIRe/cram bug so they return on a sane schedule.
    try:
        from app.services.fsrs import next_interval_days
        max_day1_s = 13.82
        max_day1_ivl_ms = int(next_interval_days(max_day1_s) * 86400000)
        with db_write(db_path) as conn:
            conn.execute(
                """
                UPDATE training_cards
                SET stability = ?, due_at = last_review_at + ?
                WHERE stability > 14.5
                  AND last_review_at > 0
                  AND created_at > 0
                  AND (last_review_at - created_at) < 86400000
                """,
                (max_day1_s, max_day1_ivl_ms),
            )
    except Exception:
        pass

    # Backfill / upgrade multi-metric standout moves, encouraging coach briefs, & positive ply motifs
    # on any already-analyzed games whose summary predates HIGHLIGHTS_VERSION.
    try:
        from app.analysis.coach import build_deterministic_coach_brief
        from app.analysis.highlights import (
            HIGHLIGHTS_VERSION,
            POSITIVE_MOTIF_META,
            compute_game_highlights,
            detect_positive_signals_for_ply,
        )

        pos_motif_keys = set(POSITIVE_MOTIF_META.keys())
        with db_read(db_path) as conn:
            done_games = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT id, focus_color, focus_result, white_elo, black_elo, opening_name, summary_json
                    FROM games
                    WHERE source != 'master' AND analysis_status = 'done'
                    """
                ).fetchall()
            ]
        game_updates: list[tuple[str, str]] = []
        pos_motif_updates: list[tuple[str, int]] = []
        for g in done_games:
            summ = json.loads(g.get("summary_json") or "{}")
            if int(summ.get("highlights_version") or 0) >= HIGHLIGHTS_VERSION:
                continue
            with db_read(db_path) as conn:
                pos_list = [
                    dict(p)
                    for p in conn.execute(
                        """
                        SELECT id, ply, move_number, color, is_focus, san, uci, delta_win, only_move_gap,
                               expected_human_err, residual_err, voc, trap_value, skill_grad_played,
                               played_human_prob, best_human_prob, think_time, human_engine_skew,
                               sf_best_win, human_win_pct, played_win, fragility, is_quiet_best,
                               direction, maia_top_json, motifs_json
                        FROM game_positions
                        WHERE game_id = ? AND is_focus = 1
                        ORDER BY ply ASC
                        """,
                        (g["id"],),
                    ).fetchall()
                ]
            if not pos_list:
                continue
            for p in pos_list:
                old_motifs = json.loads(p.get("motifs_json") or "[]")
                # Strip previous positive motifs and re-evaluate cleanly with v2 gates
                new_motifs = [m for m in old_motifs if m not in pos_motif_keys]
                for s in detect_positive_signals_for_ply(p):
                    if s["kind"] not in new_motifs:
                        new_motifs.append(s["kind"])
                if new_motifs != old_motifs:
                    pos_motif_updates.append((json.dumps(new_motifs), p["id"]))

            hl = compute_game_highlights(
                focus_recs=pos_list,
                game=g,
                mean_acc=float(summ.get("mean_acc") or 0.0),
                personal_blindspots_count=int(summ.get("personal_blindspots_count") or 0),
                mean_tension=float(summ.get("mean_tension") or 0.0),
                premature_liquidations=int(summ.get("premature_liquidations") or 0),
            )
            summ["highlights_version"] = hl["highlights_version"]
            summ["standout_moves"] = hl["standout_moves"]
            summ["standout_count"] = hl["standout_count"]
            summ["positive_counts"] = hl["positive_counts"]
            summ["game_praises"] = hl["game_praises"]
            summ["best_precision_streak"] = hl["best_precision_streak"]
            summ["coach_brief"] = build_deterministic_coach_brief(summ)
            game_updates.append((json.dumps(summ), g["id"]))

        if pos_motif_updates or game_updates:
            with db_write(db_path) as conn:
                if pos_motif_updates:
                    conn.executemany("UPDATE game_positions SET motifs_json = ? WHERE id = ?", pos_motif_updates)
                if game_updates:
                    conn.executemany("UPDATE games SET summary_json = ? WHERE id = ?", game_updates)
    except Exception:
        pass


def get_settings(db_path: Path | None = None) -> dict[str, str]:
    with db_read(db_path) as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        res = dict(DEFAULT_SETTINGS)
        for r in rows:
            res[r["key"]] = r["value"]
        return res


def update_settings(updates: dict[str, Any], db_path: Path | None = None) -> dict[str, str]:
    with db_write(db_path) as conn:
        for k, v in updates.items():
            if v is None:
                continue
            val = "true" if v is True else ("false" if v is False else str(v))
            conn.execute(
                "INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (k, val),
            )
    return get_settings(db_path)


def cache_get_json(cache_key: str) -> Any | None:
    """Read a persistent JSON cache entry from `position_coach_cache` (returns None on miss/error)."""
    try:
        with db_read() as conn:
            row = conn.execute(
                "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                (cache_key,),
            ).fetchone()
            if row and row["payload_json"]:
                return json.loads(row["payload_json"])
    except Exception:
        pass
    return None


def cache_put_json(cache_key: str, payload: Any) -> None:
    """Persist a JSON cache entry into `position_coach_cache`."""
    try:
        now_ms = int(time.time() * 1000)
        with db_write() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS position_coach_cache (
                    cache_key TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO position_coach_cache(cache_key, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (cache_key, json.dumps(payload), now_ms),
            )
    except Exception:
        pass
