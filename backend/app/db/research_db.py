from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from app.config import DATA_DIR

RESEARCH_DB_PATH = DATA_DIR / "research_benchmarks.db"
APP_DATA_DIR = Path(__file__).resolve().parent.parent / "data"
ELO_BENCHMARKS_JSON = APP_DATA_DIR / "elo_benchmarks.json"
PANEL5_GRANGER_JSON = APP_DATA_DIR / "panel5_granger_results.json"

_LOCK = threading.RLock()

RESEARCH_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS research_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_band_benchmarks (
    band TEXT NOT NULL,
    elo_min INTEGER NOT NULL,
    elo_max INTEGER NOT NULL,
    n_players INTEGER NOT NULL,
    metric TEXT NOT NULL,
    pillar TEXT NOT NULL,
    label TEXT NOT NULL,
    direction TEXT NOT NULL,
    tier TEXT NOT NULL,
    p25 REAL NOT NULL,
    p50 REAL NOT NULL,
    p75 REAL NOT NULL,
    iqr REAL NOT NULL,
    next_band_p50 REAL,
    elo_per_sd REAL NOT NULL DEFAULT 0.0,
    longitudinal_elo_per_sd REAL NOT NULL DEFAULT 0.0,
    mapped_motifs_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (band, metric)
);

CREATE TABLE IF NOT EXISTS research_roi_weights (
    metric TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    direction TEXT NOT NULL,
    global_elo_per_sd REAL NOT NULL DEFAULT 0.0,
    longitudinal_elo_per_sd REAL NOT NULL DEFAULT 0.0,
    leading_elo_per_sd REAL NOT NULL DEFAULT 0.0,
    climber_median_delta REAL,
    plateau_median_delta REAL,
    climber_cohens_d REAL,
    granger_6m_r REAL,
    granger_6m_p REAL,
    granger_6m_elo_per_sd REAL,
    pre_breakout_d REAL,
    pre_breakout_p REAL
);

CREATE TABLE IF NOT EXISTS research_reference_positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id TEXT NOT NULL,
    ply INTEGER NOT NULL,
    move_number INTEGER NOT NULL,
    fen TEXT NOT NULL,
    san TEXT NOT NULL,
    sf_best_san TEXT DEFAULT '',
    delta_win REAL DEFAULT 0.0,
    residual_err REAL DEFAULT 0.0,
    phase REAL DEFAULT 0.5,
    white TEXT NOT NULL,
    black TEXT NOT NULL,
    white_elo INTEGER DEFAULT 2000,
    black_elo INTEGER DEFAULT 2000,
    opening_family TEXT DEFAULT 'Unknown',
    result TEXT DEFAULT '*',
    url TEXT DEFAULT '',
    maia_emb BLOB NOT NULL,
    struct_vec BLOB NOT NULL,
    bm25_tokens TEXT NOT NULL DEFAULT '',
    UNIQUE(game_id, ply)
);

CREATE INDEX IF NOT EXISTS idx_rbb_elo ON research_band_benchmarks(elo_min, elo_max);
CREATE INDEX IF NOT EXISTS idx_rrp_opening ON research_reference_positions(opening_family);
"""


def _connect() -> sqlite3.Connection:
    RESEARCH_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(RESEARCH_DB_PATH), timeout=20.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


def init_research_db(force: bool = False) -> bool:
    """Seed shared read-only research_benchmarks.db from exported Elo-ROI JSON artifacts."""
    if not ELO_BENCHMARKS_JSON.exists():
        return False
    with _LOCK:
        conn = _connect()
        try:
            conn.executescript(RESEARCH_SCHEMA_SQL)
            existing = conn.execute("SELECT COUNT(*) FROM research_band_benchmarks").fetchone()[0]
            if existing > 0 and not force:
                return True

            bench = json.loads(ELO_BENCHMARKS_JSON.read_text(encoding="utf-8"))
            p5 = json.loads(PANEL5_GRANGER_JSON.read_text(encoding="utf-8")) if PANEL5_GRANGER_JSON.exists() else {}

            conn.execute("DELETE FROM research_band_benchmarks")
            conn.execute("DELETE FROM research_roi_weights")
            conn.execute("DELETE FROM research_meta")

            meta_items = {
                "version": str(bench.get("version", "2.0")),
                "speed": str(bench.get("speed", "rapid")),
                "cohort_n_players": str(bench.get("global_eval", {}).get("n_rows", 53791)),
                "longitudinal_n_players": str(bench.get("longitudinal_eval", {}).get("n_rows", 29627)),
                "panel5_n_players": str(p5.get("n_5wave_players", 21048)),
            }
            for k, v in meta_items.items():
                conn.execute("INSERT INTO research_meta(key, value) VALUES (?, ?)", (k, v))

            # Build lookup maps from climber_vs_plateau & 5-wave Granger
            cvp_map = {item["metric"]: item for item in (bench.get("climber_vs_plateau") or []) if isinstance(item, dict)}
            g6_map = {item["metric"]: item for item in (p5.get("granger_6m") or []) if isinstance(item, dict)}
            pb_map = {item["metric"]: item for item in (p5.get("pre_breakout_table") or []) if isinstance(item, dict)}

            global_sd = bench.get("global_elo_per_sd") or {}
            long_sd = bench.get("global_longitudinal_elo_per_sd") or {}
            lead_sd = bench.get("leading_indicator_elo_per_sd") or {}

            seen_metrics: dict[str, tuple[str, str]] = {}
            for band_name, band_data in (bench.get("bands") or {}).items():
                parts = band_name.split("-")
                elo_min = int(parts[0])
                elo_max = int(parts[1])
                n_players = int(band_data.get("n_players", 0))
                for m_key, m_val in (band_data.get("metrics") or {}).items():
                    label = str(m_val.get("label", m_key))
                    direction = str(m_val.get("direction", "higher_is_better"))
                    seen_metrics[m_key] = (label, direction)
                    conn.execute(
                        """
                        INSERT INTO research_band_benchmarks(
                            band, elo_min, elo_max, n_players, metric, pillar, label, direction, tier,
                            p25, p50, p75, iqr, next_band_p50, elo_per_sd, longitudinal_elo_per_sd, mapped_motifs_json
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            band_name,
                            elo_min,
                            elo_max,
                            n_players,
                            m_key,
                            str(m_val.get("pillar", "")),
                            label,
                            direction,
                            str(m_val.get("tier", "A")),
                            float(m_val.get("p25", 0.0)),
                            float(m_val.get("p50", 0.0)),
                            float(m_val.get("p75", 0.0)),
                            float(m_val.get("iqr", 1.0)),
                            float(m_val["next_band_p50"]) if m_val.get("next_band_p50") is not None else None,
                            float(m_val.get("elo_per_sd", 0.0)),
                            float(m_val.get("longitudinal_elo_per_sd", 0.0)),
                            json.dumps(m_val.get("mapped_motifs") or []),
                        ),
                    )

            for m_key, (label, direction) in seen_metrics.items():
                cvp = cvp_map.get(m_key, {})
                g6 = g6_map.get(m_key, {})
                pb = pb_map.get(m_key, {})
                conn.execute(
                    """
                    INSERT INTO research_roi_weights(
                        metric, label, direction, global_elo_per_sd, longitudinal_elo_per_sd, leading_elo_per_sd,
                        climber_median_delta, plateau_median_delta, climber_cohens_d,
                        granger_6m_r, granger_6m_p, granger_6m_elo_per_sd, pre_breakout_d, pre_breakout_p
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        m_key,
                        label,
                        direction,
                        float(global_sd.get(m_key, 0.0)),
                        float(long_sd.get(m_key, 0.0)),
                        float(lead_sd.get(m_key, 0.0)),
                        cvp.get("climber_median_delta"),
                        cvp.get("plateau_median_delta"),
                        cvp.get("cohens_d"),
                        g6.get("partial_r"),
                        g6.get("p_value"),
                        g6.get("future_elo_per_sd"),
                        pb.get("cohens_d"),
                        pb.get("p_value"),
                    ),
                )

            conn.commit()
            return True
        finally:
            conn.close()


def _band_for_elo(elo: int) -> tuple[str, str | None]:
    if elo < 1200:
        return "1000-1200", "1200-1400"
    if elo < 1400:
        return "1200-1400", "1400-1600"
    if elo < 1600:
        return "1400-1600", "1600-1800"
    if elo < 1800:
        return "1600-1800", "1800-2000"
    if elo < 2000:
        return "1800-2000", "2000-2200"
    return "2000-2200", None


def _approx_percentile(val: float, p25: float, p50: float, p75: float, higher_is_better: bool) -> int:
    iqr = max(1e-6, p75 - p25)
    # Piecewise linear interpolation around p25/p50/p75
    if val <= p25:
        raw = 25.0 - ((p25 - val) / iqr) * 25.0
    elif val <= p50:
        raw = 25.0 + ((val - p25) / max(1e-6, p50 - p25)) * 25.0
    elif val <= p75:
        raw = 50.0 + ((val - p50) / max(1e-6, p75 - p50)) * 25.0
    else:
        raw = 75.0 + ((val - p75) / iqr) * 25.0
    pct = raw if higher_is_better else (100.0 - raw)
    return int(max(1, min(99, round(pct))))


def _extract_user_metrics(user_conn: sqlite3.Connection) -> tuple[int, int, dict[str, float]]:
    """Compute the user's real values for the Elo-ROI research metrics from their games & positions."""
    games = user_conn.execute(
        """
        SELECT id, focus_color, white_elo, black_elo, focus_result, status, summary_json
        FROM games
        WHERE source != 'master' AND analysis_status = 'done'
        ORDER BY played_at DESC
        LIMIT 80
        """
    ).fetchall()

    if not games:
        return 1500, 0, {}

    elos = []
    game_ids = []
    premature_resigns = 0
    drift_total = 0
    winning_games = 0
    converted_wins = 0
    losing_games = 0
    saved_games = 0

    for g in games:
        game_ids.append(g["id"])
        e = g["white_elo"] if g["focus_color"] == "white" else g["black_elo"]
        if e and e > 400:
            elos.append(int(e))
        try:
            summ = json.loads(g["summary_json"] or "{}")
        except Exception:
            summ = {}
        ra = summ.get("resignation_audit") or {}
        if ra.get("is_premature"):
            premature_resigns += 1
        drift_total += len(summ.get("drift_windows") or [])

    user_elo = int(round(sum(elos[:20]) / len(elos[:20]))) if elos else 1500
    n_games = len(game_ids)

    placeholders = ",".join("?" for _ in game_ids)
    pos_rows = user_conn.execute(
        f"""
        SELECT game_id, ply, phase_label, lichess_acc, delta_win, sf_best_win,
               motifs_json, is_quiet_best, tension, fragility, think_time, clk_before
        FROM game_positions
        WHERE is_focus = 1 AND game_id IN ({placeholders})
        """,
        game_ids,
    ).fetchall()

    if not pos_rows:
        return user_elo, n_games, {}

    op_accs, mid_accs, end_accs = [], [], []
    op_blunders, end_blunders, major_blunders = 0, 0, 0
    op_n, end_n, total_n = 0, 0, 0
    quiet_bl, quiet_n, forcing_bl, forcing_n = 0, 0, 0, 0
    magnet_n, impulsive_n = 0, 0
    tensions = []
    per_game_max_win: dict[str, float] = {}
    per_game_min_win: dict[str, float] = {}
    ply20_wins = []

    for r in pos_rows:
        total_n += 1
        acc = float(r["lichess_acc"] or 0.0)
        dw = float(r["delta_win"] or 0.0)
        win = float(r["sf_best_win"] or 50.0)
        gid = r["game_id"]
        phase = r["phase_label"] or "middlegame"
        motifs = r["motifs_json"] or "[]"

        per_game_max_win[gid] = max(per_game_max_win.get(gid, 0.0), win)
        per_game_min_win[gid] = min(per_game_min_win.get(gid, 100.0), win)
        if 18 <= int(r["ply"]) <= 22:
            ply20_wins.append(win)

        if phase == "opening":
            op_accs.append(acc)
            op_n += 1
            if dw >= 10.0:
                op_blunders += 1
        elif phase == "endgame":
            end_accs.append(acc)
            end_n += 1
            if dw >= 10.0:
                end_blunders += 1
        else:
            mid_accs.append(acc)

        if dw >= 15.0:
            major_blunders += 1
        if r["is_quiet_best"]:
            quiet_n += 1
            if dw >= 10.0:
                quiet_bl += 1
        else:
            forcing_n += 1
            if dw >= 10.0:
                forcing_bl += 1
        if "beginner_magnet" in motifs:
            magnet_n += 1
        if "impulsive_high_voc" in motifs:
            impulsive_n += 1
        tensions.append(float(r["tension"] or 0.0))

    res_by_gid = {g["id"]: g["focus_result"] for g in games}
    for gid, mx in per_game_max_win.items():
        if mx >= 80.0:
            winning_games += 1
            if res_by_gid.get(gid) == "win":
                converted_wins += 1
    for gid, mn in per_game_min_win.items():
        if mn <= 20.0:
            losing_games += 1
            if res_by_gid.get(gid) in ("win", "draw"):
                saved_games += 1

    metrics: dict[str, float] = {}
    if op_accs:
        metrics["opening_acc"] = round(sum(op_accs) / len(op_accs), 2)
    if ply20_wins:
        metrics["win_pct_at_ply20"] = round(sum(ply20_wins) / len(ply20_wins), 2)
    if op_n >= 10:
        metrics["opening_blunder_rate"] = round(100.0 * op_blunders / op_n, 2)
    if mid_accs:
        metrics["middlegame_acc"] = round(sum(mid_accs) / len(mid_accs), 2)
    if total_n >= 20:
        metrics["major_blunder_rate"] = round(100.0 * major_blunders / total_n, 2)
        metrics["beginner_magnet_rate"] = round(100.0 * magnet_n / total_n, 2)
        metrics["impulsive_blunder_rate"] = round(100.0 * impulsive_n / total_n, 2)
    if quiet_n >= 10 and forcing_n >= 10:
        metrics["quiet_miss_gap"] = round((100.0 * quiet_bl / quiet_n) - (100.0 * forcing_bl / forcing_n), 2)
    if end_accs:
        metrics["endgame_acc"] = round(sum(end_accs) / len(end_accs), 2)
    if end_n >= 10:
        metrics["endgame_blunder_rate"] = round(100.0 * end_blunders / end_n, 2)
    if winning_games >= 3:
        metrics["winning_conversion_pct"] = round(100.0 * converted_wins / winning_games, 1)
    if losing_games >= 3:
        metrics["resilience_save_pct"] = round(100.0 * saved_games / losing_games, 1)
    if n_games >= 3:
        metrics["premature_resign_rate"] = round(100.0 * premature_resigns / n_games, 2)
        metrics["strategic_drift_per_game"] = round(drift_total / n_games, 2)
    if tensions:
        metrics["mean_tension"] = round(sum(tensions) / len(tensions), 2)

    return user_elo, n_games, metrics


def compute_user_elo_roi_roadmap(user_conn: sqlite3.Connection) -> dict[str, Any]:
    """Compare a user's metrics against the shared 53,791-player research DB and rank Elo-ROI levers."""
    if not init_research_db():
        return {"available": False}

    user_elo, n_games, user_metrics = _extract_user_metrics(user_conn)
    band, next_band = _band_for_elo(user_elo)

    rconn = _connect()
    try:
        meta = {r["key"]: r["value"] for r in rconn.execute("SELECT key, value FROM research_meta").fetchall()}
        rows = rconn.execute(
            """
            SELECT b.*, w.global_elo_per_sd, w.leading_elo_per_sd,
                   w.climber_median_delta, w.plateau_median_delta, w.climber_cohens_d,
                   w.granger_6m_r, w.granger_6m_p, w.granger_6m_elo_per_sd, w.pre_breakout_d
            FROM research_band_benchmarks b
            LEFT JOIN research_roi_weights w ON w.metric = b.metric
            WHERE b.band = ?
            """,
            (band,),
        ).fetchall()
    finally:
        rconn.close()

    if not rows or not user_metrics:
        return {
            "available": True,
            "user_elo": user_elo,
            "current_band": band,
            "next_band": next_band,
            "n_games_sample": n_games,
            "cohort_players": int(meta.get("cohort_n_players", 53791)),
            "panel5_players": int(meta.get("panel5_n_players", 21048)),
            "top_levers": [],
            "strengths": [],
            "all_metrics": [],
        }

    scored = []
    for r in rows:
        m = r["metric"]
        if m not in user_metrics:
            continue
        val = user_metrics[m]
        p25, p50, p75 = float(r["p25"]), float(r["p50"]), float(r["p75"])
        # Robust SD estimate from IQR (IQR / 1.349)
        sd_est = max(1e-4, float(r["iqr"]) / 1.349)
        higher = r["direction"] == "higher_is_better"
        target = float(r["next_band_p50"]) if r["next_band_p50"] is not None else p50

        # Positive gap_sd = room to improve toward next band (or current band median if below)
        gap_to_target = (target - val) if higher else (val - target)
        gap_sd = max(0.0, min(2.5, gap_to_target / sd_est))
        z_vs_band = ((val - p50) / sd_est) if higher else ((p50 - val) / sd_est)
        pct = _approx_percentile(val, p25, p50, p75, higher)

        # Blend longitudinal + cross-sectional + Granger Elo-per-SD weight
        long_w = float(r["longitudinal_elo_per_sd"] or 0.0)
        glob_w = float(r["elo_per_sd"] or 0.0)
        eff_elo_per_sd = long_w if long_w > 0 else (glob_w * 0.25)
        est_elo_gain = round(gap_sd * eff_elo_per_sd, 1)

        motifs = json.loads(r["mapped_motifs_json"] or "[]")
        scored.append(
            {
                "metric": m,
                "label": r["label"],
                "pillar": r["pillar"],
                "direction": r["direction"],
                "user_value": val,
                "band_p50": round(p50, 2),
                "next_band_p50": round(target, 2),
                "percentile": pct,
                "z_vs_band": round(z_vs_band, 2),
                "gap_sd": round(gap_sd, 2),
                "elo_per_sd": round(glob_w, 1),
                "longitudinal_elo_per_sd": round(long_w, 1),
                "granger_6m_elo_per_sd": round(float(r["granger_6m_elo_per_sd"]), 2) if r["granger_6m_elo_per_sd"] is not None else None,
                "est_elo_gain": est_elo_gain,
                "mapped_motifs": motifs,
            }
        )

    top_levers = sorted(
        [x for x in scored if x["gap_sd"] > 0.05 and (x["est_elo_gain"] > 0 or x["elo_per_sd"] > 0)],
        key=lambda x: (x["est_elo_gain"], x["gap_sd"] * x["elo_per_sd"]),
        reverse=True,
    )[:4]

    strengths = sorted(
        [x for x in scored if x["z_vs_band"] >= 0.45],
        key=lambda x: x["z_vs_band"],
        reverse=True,
    )[:3]

    return {
        "available": True,
        "user_elo": user_elo,
        "current_band": band,
        "next_band": next_band,
        "band_players": int(rows[0]["n_players"]),
        "n_games_sample": n_games,
        "cohort_players": int(meta.get("cohort_n_players", 53791)),
        "panel5_players": int(meta.get("panel5_n_players", 21048)),
        "top_levers": top_levers,
        "strengths": strengths,
        "all_metrics": sorted(scored, key=lambda x: x["est_elo_gain"], reverse=True),
    }


def get_roi_motif_boosts(user_conn: sqlite3.Connection) -> dict[str, float]:
    """Return motif -> priority multiplier (1.0..1.5) based on the user's top Elo-ROI deficits."""
    try:
        roadmap = compute_user_elo_roi_roadmap(user_conn)
    except Exception:
        return {}
    boosts: dict[str, float] = {}
    for rank, lever in enumerate(roadmap.get("top_levers", [])[:3]):
        # Top lever gets up to +45% priority boost, #2 +30%, #3 +18%
        mult = 1.45 if rank == 0 else (1.30 if rank == 1 else 1.18)
        for motif in lever.get("mapped_motifs") or []:
            boosts[motif] = max(boosts.get(motif, 1.0), mult)
    return boosts


def load_research_reference_positions(limit: int = 2500) -> list[dict[str, Any]]:
    """Load indexed 2000+ Elo Lichess research cohort positions for dual-lens similarity search."""
    if not RESEARCH_DB_PATH.exists():
        return []
    rconn = _connect()
    try:
        has_tbl = rconn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='research_reference_positions'"
        ).fetchone()
        if not has_tbl:
            return []
        rows = rconn.execute(
            """
            SELECT game_id, ply, move_number, fen, san, sf_best_san,
                   delta_win, residual_err, phase, maia_emb, struct_vec, bm25_tokens,
                   white, black, opening_family, 'research' AS source, result, url
            FROM research_reference_positions
            WHERE maia_emb IS NOT NULL AND struct_vec IS NOT NULL
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]
    except Exception:
        return []
    finally:
        rconn.close()
