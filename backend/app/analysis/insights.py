from __future__ import annotations

import hashlib
import json
import math
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any, Callable

import chess
import numpy as np
from scipy.stats import spearmanr
from sklearn.cluster import KMeans
from sklearn.decomposition import PCA
from sklearn.preprocessing import StandardScaler

from app.analysis.graph_features import STRUCT_FEATURE_NAMES
from app.analysis.highlights import POSITIVE_MOTIF_META, detect_positive_signals_for_ply
from app.analysis.maia_engine import ELO_SWEEP_GRID, Maia3Service
from app.analysis.crossroads import crossroads_move
from app.analysis.transient_filter import classify_transient_game, is_afk_think_spike, parse_time_control_s
from app.db.database import db_read, db_write, get_current_db_path
from app.db.research_db import compute_user_elo_roi_roadmap

_INSIGHTS_MEM_CACHE: dict[str, tuple[str, int, dict[str, Any]]] = {}
_CACHE_VERSION = "v8"


def _safe_elo_roi_roadmap() -> dict[str, Any]:
    try:
        with db_read() as conn:
            return compute_user_elo_roi_roadmap(conn)
    except Exception:
        return {"available": False}


def _insights_cache_key(speed_filter: str, color_filter: str) -> str:
    tenant = get_current_db_path().stem
    return f"insights_{_CACHE_VERSION}:{tenant}:{speed_filter or 'all'}:{color_filter or 'all'}"


def _compute_insights_fingerprint(speed_filter: str, color_filter: str) -> str:
    """Fast (<2ms) deterministic fingerprint of all tables contributing to Insights Lab."""
    clauses = ["source != 'master'"]
    params: list[Any] = []
    if speed_filter:
        clauses.append("speed = ?")
        params.append(speed_filter)
    if color_filter in ("white", "black"):
        clauses.append("focus_color = ?")
        params.append(color_filter)
    where_sql = " AND ".join(clauses)

    with db_read() as conn:
        g_row = conn.execute(
            f"""
            SELECT COUNT(*) as n,
                   SUM(CASE WHEN analysis_status='done' THEN 1 ELSE 0 END) as n_done,
                   COALESCE(MAX(played_at), 0) as max_played,
                   COALESCE(MAX(analyzed_at), 0) as max_an
            FROM games WHERE {where_sql}
            """,
            params,
        ).fetchone()
        r_row = conn.execute("SELECT COUNT(*) as n, COALESCE(MAX(id), 0) as max_id FROM review_logs").fetchone()
        c_row = conn.execute("SELECT COUNT(*) as n FROM training_cards").fetchone()
        p_row = conn.execute("SELECT COALESCE(updated_at, 0) as u FROM learner_profile WHERE id = 1").fetchone()
        a_row = conn.execute("SELECT COALESCE(MAX(id), 0) as max_id FROM adaptation_events").fetchone()

    sig = (
        f"{_CACHE_VERSION}|{speed_filter}|{color_filter}|"
        f"{g_row['n']}|{g_row['n_done']}|{g_row['max_played']}|{g_row['max_an']}|"
        f"{r_row['n']}|{r_row['max_id']}|{c_row['n']}|{p_row['u'] if p_row else 0}|{a_row['max_id']}"
    )
    return hashlib.sha1(sig.encode()).hexdigest()[:16]


def get_cached_insights_report(speed_filter: str = "", color_filter: str = "") -> dict[str, Any] | None:
    """Return cached Insights report if its data fingerprint matches current DB state (<2ms)."""
    c_filt = color_filter.strip().lower() if color_filter else ""
    if c_filt not in ("white", "black"):
        c_filt = ""
    key = _insights_cache_key(speed_filter, c_filt)
    fp = _compute_insights_fingerprint(speed_filter, c_filt)

    mem = _INSIGHTS_MEM_CACHE.get(key)
    if mem and mem[0] == fp:
        return {**mem[2], "cache_hit": True, "cached_at": mem[1]}

    with db_read() as conn:
        row = conn.execute("SELECT payload_json, fetched_at FROM explorer_cache WHERE cache_key = ?", (key,)).fetchone()
    if row:
        try:
            wrapper = json.loads(row["payload_json"])
            if wrapper.get("fingerprint") == fp and isinstance(wrapper.get("data"), dict):
                data = wrapper["data"]
                ts = int(row["fetched_at"])
                _INSIGHTS_MEM_CACHE[key] = (fp, ts, data)
                return {**data, "cache_hit": True, "cached_at": ts}
        except Exception:
            pass
    return None


def _store_insights_cache(speed_filter: str, color_filter: str, fp: str, report: dict[str, Any]) -> int:
    now_ms = int(time.time() * 1000)
    key = _insights_cache_key(speed_filter, color_filter)
    _INSIGHTS_MEM_CACHE[key] = (fp, now_ms, report)
    try:
        with db_write() as conn:
            conn.execute(
                """
                INSERT INTO explorer_cache(cache_key, payload_json, fetched_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json, fetched_at=excluded.fetched_at
                """,
                (key, json.dumps({"fingerprint": fp, "data": report}), now_ms),
            )
    except Exception:
        pass
    return now_ms


def _perf_elo(rows: list[dict[str, Any]]) -> float:
    if not rows:
        return 0.0
    avg_opp = np.mean([r["opp_elo"] for r in rows])
    sc = max(0.03, min(0.97, float(np.mean([r["score"] for r in rows]))))
    return round(float(avg_opp - 400.0 * math.log10(1.0 / sc - 1.0)), 1)


def compute_full_insights_report(
    speed_filter: str = "",
    color_filter: str = "",
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """
    Aggregates ALL cross-game non-Stockfish analyses across the user's database
    (filterable by speed AND color: combined | white | black),
    with automatic fingerprint-keyed in-memory + SQLite persistence cache!
    """
    t_start = time.perf_counter()
    c_filt = color_filter.strip().lower() if color_filter else ""
    if c_filt not in ("white", "black"):
        c_filt = ""

    if not force:
        cached = get_cached_insights_report(speed_filter, c_filt)
        if cached is not None:
            return cached

    current_fp = _compute_insights_fingerprint(speed_filter, c_filt)

    def _emit(stage: str, status: str, pct: int, detail: str, extra: dict[str, Any] | None = None) -> None:
        if not on_progress:
            return
        payload: dict[str, Any] = {
            "type": "stage",
            "stage": stage,
            "status": status,
            "pct": pct,
            "elapsed_ms": int((time.perf_counter() - t_start) * 1000),
            "detail": detail,
        }
        if extra:
            payload.update(extra)
        on_progress(payload)

    scope_lbl = f"{c_filt.upper() if c_filt else 'COMBINED'} · {(speed_filter or 'ALL').upper()}"
    _emit("corpus_index", "running", 4, f"Mounting SQLite WAL corpus [{scope_lbl}] & loading games + focus plies…")
    with db_read() as conn:
        q = "SELECT * FROM games WHERE source != 'master'"
        params: list[Any] = []
        if speed_filter:
            q += " AND speed = ?"
            params.append(speed_filter)
        if c_filt:
            q += " AND focus_color = ?"
            params.append(c_filt)
        q += " ORDER BY played_at ASC"
        games = [dict(r) for r in conn.execute(q, params).fetchall()]

        pos_sql = """
            SELECT gp.*, g.opening_family, g.url as game_url, g.played_at, g.speed,
                   g.white, g.black, g.focus_color, g.focus_result
            FROM game_positions gp
            JOIN games g ON g.id = gp.game_id
            WHERE g.source != 'master' AND g.analysis_status = 'done' AND gp.is_focus = 1 AND gp.ply >= 4
        """
        if speed_filter:
            pos_sql += " AND g.speed = ?"
        if c_filt:
            pos_sql += " AND g.focus_color = ?"
        pos_rows = [dict(r) for r in conn.execute(pos_sql, params).fetchall()]

        adapt_events = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM adaptation_events ORDER BY created_at DESC LIMIT 30"
            ).fetchall()
        ]
        profile_row = conn.execute("SELECT * FROM learner_profile WHERE id = 1").fetchone()
        reviews = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM review_logs ORDER BY reviewed_at DESC LIMIT 300"
            ).fetchall()
        ]
        cards = [dict(r) for r in conn.execute("SELECT * FROM training_cards").fetchall()]

    if not games:
        _emit("corpus_index", "done", 100, "No synced user games found yet.")
        return {
            "has_data": False,
            "total_games": 0,
            "analyzed_games": 0,
            "message": "Sync a Lichess or Chess.com account (or import PGNs) to unlock the Insights Lab.",
        }

    _emit(
        "corpus_index",
        "done",
        14,
        f"Loaded {len(games):,} games · {len(pos_rows):,} analyzed focus plies · {len(reviews)} FSRS reviews",
        {"games": len(games), "plies": len(pos_rows)},
    )
    _emit("tempo_contagion", "running", 18, "Computing rating trajectory, tilt streaks & Sigman Tempo Contagion (AFK-guarded)…")

    # --- 1. Trajectory, Color Split, Sessions & Tilt ---
    traj_rows = []
    for g in games:
        fc = g["focus_color"]
        my_elo = g["white_elo"] if fc == "white" else g["black_elo"]
        opp_elo = g["black_elo"] if fc == "white" else g["white_elo"]
        sc = 1.0 if g["focus_result"] == "win" else (0.5 if g["focus_result"] == "draw" else 0.0)
        dt = datetime.fromtimestamp(g["played_at"] / 1000.0, tz=timezone.utc)
        traj_rows.append({
            "id": g["id"], "played_at": g["played_at"], "date": dt.strftime("%Y-%m-%d"),
            "hour": dt.hour, "color": fc, "my_elo": my_elo, "opp_elo": opp_elo,
            "rating_diff": g["rating_diff"] or 0, "result": g["focus_result"], "score": sc,
            "status": g["status"], "opening_family": g["opening_family"], "clocks_json": g["clocks_json"],
            "time_control": g["time_control"], "analysis_status": g["analysis_status"],
            "summary": json.loads(g["summary_json"] or "{}"), "url": g["url"],
        })

    step = max(1, len(traj_rows) // 80)
    curve = [
        {"idx": i + 1, "date": traj_rows[i]["date"], "elo": traj_rows[i]["my_elo"]}
        for i in range(0, len(traj_rows), step)
    ]
    if curve and curve[-1]["idx"] != len(traj_rows):
        curve.append({"idx": len(traj_rows), "date": traj_rows[-1]["date"], "elo": traj_rows[-1]["my_elo"]})

    elos = [r["my_elo"] for r in traj_rows]
    peak_i = int(np.argmax(elos))
    white_rows = [r for r in traj_rows if r["color"] == "white"]
    black_rows = [r for r in traj_rows if r["color"] == "black"]

    # Sessions & Tilt
    sessions: list[list[dict[str, Any]]] = []
    for r in traj_rows:
        if not sessions or (r["played_at"] - sessions[-1][-1]["played_at"]) > 45 * 60 * 1000:
            sessions.append([r])
        else:
            sessions[-1].append(r)

    after_loss2, after_win = [], []
    by_gnum = defaultdict(list)
    for s in sessions:
        streak = 0
        for idx, r in enumerate(s):
            by_gnum[min(idx + 1, 5)].append(r)
            if idx > 0:
                if streak <= -2:
                    after_loss2.append(r)
                elif streak >= 1:
                    after_win.append(r)
            streak = (streak + 1 if streak > 0 else 1) if r["result"] == "win" else (
                (streak - 1 if streak < 0 else -1) if r["result"] == "loss" else 0
            )

    # --- 2. Tempo Contagion & Clock Unused at Resignation (excluding transient AFK games & single-move AFK spikes!) ---
    opp_dts, my_dts, fast_replies, slow_replies = [], [], [], []
    resign_unused_clks = []
    fast_opp_scores, slow_opp_scores = [], []
    transient_games_filtered = 0
    afk_moves_filtered = 0
    for r in traj_rows:
        is_tr, _ = classify_transient_game({
            "status": r["status"],
            "focus_result": r["result"],
            "plies_count": len(json.loads(r["clocks_json"] or "[]")),
            "time_control": r["time_control"],
            "clocks_json": r["clocks_json"],
            "focus_color": r["color"],
        })
        if is_tr:
            transient_games_filtered += 1
            continue
        clks = json.loads(r["clocks_json"] or "[]")
        if len(clks) < 14:
            continue
        init_s, inc_s = parse_time_control_s(r["time_control"])

        my_col = 0 if r["color"] == "white" else 1
        my_clks = [clks[i] / 100.0 for i in range(my_col, len(clks), 2)]
        if my_clks and r["result"] == "loss" and r["status"] == "resign" and len(clks) >= 16:
            resign_unused_clks.append(my_clks[-1])

        last = [init_s, init_s]
        dts = []
        for ply, c_cs in enumerate(clks):
            c_s = c_cs / 100.0
            side = ply % 2
            dt = 0.0 if ply < 2 else max(0.0, last[side] - c_s + inc_s)
            dts.append((side, dt))
            last[side] = c_s

        opp_game = [
            dt for ply, (s, dt) in enumerate(dts)
            if ply >= 10 and s != my_col and not is_afk_think_spike(dt, init_s)
        ]
        if opp_game:
            med_o = float(np.median(opp_game))
            if med_o <= 6.0:
                fast_opp_scores.append(r["score"])
            elif med_o >= 12.0:
                slow_opp_scores.append(r["score"])

        for ply in range(10, len(dts)):
            s, dt = dts[ply]
            if s != my_col:
                continue
            odt = dts[ply - 1][1]
            if is_afk_think_spike(dt, init_s) or is_afk_think_spike(odt, init_s):
                afk_moves_filtered += 1
                continue
            opp_dts.append(odt)
            my_dts.append(dt)
            if odt <= 3.0:
                fast_replies.append(dt)
            elif odt > 12.0:
                slow_replies.append(dt)

    tempo_rho = None
    if len(opp_dts) >= 20 and np.std(opp_dts) > 1e-6 and np.std(my_dts) > 1e-6:
        rv, pv = spearmanr(opp_dts, my_dts)
        tempo_rho = {"rho": round(float(rv), 3), "p": float(f"{pv:.2e}"), "n": len(opp_dts)}

    tempo_contagion = {
        "correlation": tempo_rho,
        "pct_fast_after_opp_fast": round(float(np.mean([x <= 4.0 for x in fast_replies])) * 100.0, 1) if fast_replies else None,
        "pct_fast_after_opp_slow": round(float(np.mean([x <= 4.0 for x in slow_replies])) * 100.0, 1) if slow_replies else None,
        "median_reply_after_fast": round(float(np.median(fast_replies)), 2) if fast_replies else None,
        "median_reply_after_slow": round(float(np.median(slow_replies)), 2) if slow_replies else None,
        "score_vs_fast_opp_pct": round(float(np.mean(fast_opp_scores)) * 100.0, 1) if fast_opp_scores else None,
        "score_vs_slow_opp_pct": round(float(np.mean(slow_opp_scores)) * 100.0, 1) if slow_opp_scores else None,
        "median_unused_clock_resign_s": round(float(np.median(resign_unused_clks)), 0) if resign_unused_clks else None,
        "pct_resign_over_5m_left": round(float(np.mean([x > 300 for x in resign_unused_clks])) * 100.0, 1) if resign_unused_clks else None,
        "transient_games_filtered": transient_games_filtered,
        "afk_moves_filtered": afk_moves_filtered,
    }

    _emit(
        "tempo_contagion",
        "done",
        30,
        f"Quarantined {transient_games_filtered} AFK games & {afk_moves_filtered} clock cliffs · Tempo ρ={tempo_rho['rho'] if tempo_rho else '—'}",
    )
    _emit("graph_voc", "running", 34, "Correlating Russek VOC, Maia Policy Entropy & Barthelemy Graph Fragility…")

    # --- 3. Deep Analyzed Position Telemetry ---
    analyzed_games = [r for r in traj_rows if r["analysis_status"] == "done"]
    phase_stats = {}
    for ph in ("opening", "middlegame", "endgame"):
        pr = [p for p in pos_rows if p["phase_label"] == ph]
        if pr:
            phase_stats[ph] = {
                "plies": len(pr),
                "mean_acc": round(float(np.mean([p["lichess_acc"] for p in pr])), 1),
                "blindspot_rate": round(sum(1 for p in pr if p["mistake_type"] == "personal_blindspot") / len(pr) * 100.0, 1),
                "mean_residual": round(float(np.mean([p["residual_err"] for p in pr])), 2),
            }

    # Clock decay + VOC meta-reasoning (excluding AFK single-move clock cliffs!)
    timed = [p for p in pos_rows if p["think_time"] is not None and not is_afk_think_spike(p["think_time"], 600.0)]
    voc_corr = ent_corr = frag_corr = None
    if len(timed) >= 15:
        tt = [p["think_time"] for p in timed]
        for name, vals in [
            ("voc", [p["voc"] for p in timed]),
            ("ent", [p["policy_entropy"] for p in timed]),
            ("frag", [p["fragility"] for p in timed]),
        ]:
            if np.std(tt) > 1e-6 and np.std(vals) > 1e-6:
                rv, pv = spearmanr(tt, vals)
                res_c = {"rho": round(float(rv), 3), "p": round(float(pv), 4)}
                if name == "voc":
                    voc_corr = res_c
                elif name == "ent":
                    ent_corr = res_c
                else:
                    frag_corr = res_c

    clk_buckets = {}
    for lbl, fn in [
        (">50% clock", lambda p: (p["clk_frac"] or 0) > 0.50),
        ("20–50% clock", lambda p: 0.20 < (p["clk_frac"] or 0) <= 0.50),
        ("10–20% clock", lambda p: 0.10 < (p["clk_frac"] or 0) <= 0.20),
        ("<10% clock", lambda p: (p["clk_frac"] or 0) <= 0.10),
    ]:
        br = [p for p in timed if fn(p)]
        if br:
            clk_buckets[lbl] = {
                "plies": len(br),
                "mean_think_s": round(float(np.mean([p["think_time"] for p in br])), 1),
                "blindspot_rate": round(sum(1 for p in br if p["mistake_type"] == "personal_blindspot") / len(br) * 100.0, 1),
            }

    _emit(
        "graph_voc",
        "done",
        42,
        f"Clock triad locked across {len(timed)} focus plies (VOC ρ={voc_corr['rho'] if voc_corr else '—'}, Fragility ρ={frag_corr['rho'] if frag_corr else '—'})",
    )
    _emit("spatial_horizon", "running", 46, "Projecting 8×8 POV Tunnel-Vision heatmap, Horizon Depth & Beginner Magnets…")

    # --- 4. Spatial & Geometric Tunnel-Vision Audit (8x8 POV Heatmap — combined + per-color!) ---
    hm_miss = np.zeros((8, 8), dtype=int)
    hm_tot = np.zeros((8, 8), dtype=int)
    hm_w_miss = np.zeros((8, 8), dtype=int)
    hm_w_tot = np.zeros((8, 8), dtype=int)
    hm_b_miss = np.zeros((8, 8), dtype=int)
    hm_b_tot = np.zeros((8, 8), dtype=int)
    dir_m, dir_f = Counter(), Counter()
    pc_m, pc_f = Counter(), Counter()
    q_m, q_f, fo_m, fo_f = 0, 0, 0, 0

    for p in pos_rows:
        is_miss = p["delta_win"] >= 8.0
        # Target square in POV
        if p["sf_best_uci"] and len(p["sf_best_uci"]) >= 4:
            try:
                to_sq = chess.parse_square(p["sf_best_uci"][2:4])
                r_idx = chess.square_rank(to_sq) if p["color"] == "white" else 7 - chess.square_rank(to_sq)
                f_idx = chess.square_file(to_sq) if p["color"] == "white" else 7 - chess.square_file(to_sq)
                hm_tot[r_idx, f_idx] += 1
                if is_miss:
                    hm_miss[r_idx, f_idx] += 1
                if p["color"] == "white":
                    hm_w_tot[r_idx, f_idx] += 1
                    if is_miss:
                        hm_w_miss[r_idx, f_idx] += 1
                else:
                    hm_b_tot[r_idx, f_idx] += 1
                    if is_miss:
                        hm_b_miss[r_idx, f_idx] += 1
            except Exception:
                pass
        (dir_m if is_miss else dir_f)[p["direction"]] += 1
        (pc_m if is_miss else pc_f)[p["piece_type"]] += 1
        if p["is_quiet_best"]:
            if is_miss:
                q_m += 1
            else:
                q_f += 1
        else:
            if is_miss:
                fo_m += 1
            else:
                fo_f += 1

    spatial_audit = {
        "quiet_miss_pct": round(q_m / max(1, q_m + q_f) * 100.0, 1),
        "forcing_miss_pct": round(fo_m / max(1, fo_m + fo_f) * 100.0, 1),
        "by_direction": {
            k: {"n": dir_m[k] + dir_f[k], "miss_pct": round(dir_m[k] / max(1, dir_m[k] + dir_f[k]) * 100.0, 1)}
            for k in ("backward", "forward", "lateral")
            if (dir_m[k] + dir_f[k]) > 0
        },
        "by_piece": {
            k: {"n": pc_m[k] + pc_f[k], "miss_pct": round(pc_m[k] / max(1, pc_m[k] + pc_f[k]) * 100.0, 1)}
            for k in ("pawn", "knight", "bishop", "rook", "queen", "king")
            if (pc_m[k] + pc_f[k]) > 0
        },
        "heatmap_missed": hm_miss.tolist(),
        "heatmap_total": hm_tot.tolist(),
        "heatmap_white_missed": hm_w_miss.tolist(),
        "heatmap_white_total": hm_w_tot.tolist(),
        "heatmap_black_missed": hm_b_miss.tolist(),
        "heatmap_black_total": hm_b_tot.tolist(),
    }

    # --- 5. Cognitive Horizon Depth + Beginner Magnets + Resignation Autopsy ---
    h_counts = Counter()
    for p in pos_rows:
        hd = p["horizon_depth"]
        if hd is None:
            continue
        if hd <= 1:
            h_counts["1-ply Direct"] += 1
        elif hd == 2:
            h_counts["2-ply Reply"] += 1
        elif hd <= 4:
            h_counts["3-4 ply Tactic"] += 1
        else:
            h_counts["5+ ply Deep"] += 1
    tot_h = sum(h_counts.values())
    horizon_dist = {k: {"count": v, "pct": round(v / max(1, tot_h) * 100.0, 1)} for k, v in h_counts.items()}

    magnets_fallen = sorted(
        [p for p in pos_rows if p["skill_grad_played"] <= -0.15 and p["delta_win"] >= 7.0],
        key=lambda x: x["skill_grad_played"],
    )[:6]
    master_instincts = sum(1 for p in pos_rows if p["skill_grad_played"] >= 0.15 and p["delta_win"] < 3.0)

    # --- 5b. Engine vs Human Crossroads & Intuition-Override Rate ---
    cr_items: list[dict[str, Any]] = []
    override_thinks: list[float] = []
    bait_thinks: list[float] = []
    overrode_items: list[dict[str, Any]] = []
    bait_items: list[dict[str, Any]] = []
    months: dict[str, list[int]] = {}
    for p in pos_rows:
        m0 = crossroads_move(p)
        if not m0:
            continue
        sf_uci = p["sf_best_uci"]
        voc_val = float(p["voc"])
        m0_uci = m0["uci"]
        dw = float(p.get("delta_win") or 0.0)
        is_override = p["uci"] == sf_uci
        if p.get("played_at"):
            month = datetime.fromtimestamp(p["played_at"] / 1000, tz=timezone.utc).strftime("%Y-%m")
            counts = months.setdefault(month, [0, 0])
            counts[0] += int(is_override)
            counts[1] += 1
        is_exact_lure = p.get("uci") == m0_uci
        t_val = p.get("think_time")
        valid_t = t_val is not None and 0.0 <= float(t_val) <= 180.0
        entry = {
            "game_id": p["game_id"],
            "ply": int(p["ply"]),
            "move_number": int(p["move_number"]),
            "color": p["color"],
            "opening": p.get("opening_family") or "",
            "played": p["san"],
            "lure": m0.get("san") or m0_uci,
            "lure_prob": round(float(m0.get("prob") or 0.0) * 100.0, 0),
            "best": p["sf_best_san"],
            "voc": round(voc_val, 1),
            "delta_win": round(dw, 1),
            "think_s": round(float(t_val), 1) if t_val is not None else None,
            "exact_lure": is_exact_lure,
        }
        cr_items.append(entry)
        if is_override:
            overrode_items.append(entry)
            if valid_t:
                override_thinks.append(float(t_val))
        elif is_exact_lure:
            bait_items.append(entry)
            if valid_t:
                bait_thinks.append(float(t_val))

    top_missed_baits = sorted(
        bait_items,
        key=lambda x: (x["voc"], x["lure_prob"]),
        reverse=True,
    )[:5]
    top_overrides = sorted(
        overrode_items,
        key=lambda x: (x["voc"], x["lure_prob"]),
        reverse=True,
    )[:4]
    intuition_override = {
        "total_crossroads": len(cr_items),
        "overrode_count": len(overrode_items),
        "took_bait_count": len(bait_items),
        "other_count": len(cr_items) - len(overrode_items) - len(bait_items),
        "monthly": [
            {"month": month, "hits": hits, "total": total, "rate": round(100 * hits / total)}
            for month, (hits, total) in sorted(months.items())
        ],
        "override_rate_pct": round(len(overrode_items) / max(1, len(cr_items)) * 100.0, 1) if cr_items else 0.0,
        "avg_think_override_s": round(float(np.mean(override_thinks)), 1) if override_thinks else None,
        "avg_think_bait_s": round(float(np.mean(bait_thinks)), 1) if bait_thinks else None,
        "top_missed_baits": top_missed_baits,
        "top_overrides": top_overrides,
    }

    premature_resignations = []
    for g in analyzed_games:
        ra = g["summary"].get("resignation_audit")
        if ra and ra.get("is_premature"):
            premature_resignations.append({
                "game_id": g["id"], "url": g["url"], "opening": g["opening_family"],
                "color": g["color"], **ra,
            })

    _emit(
        "spatial_horizon",
        "done",
        54,
        f"8×8 POV grid locked · Quiet miss {spatial_audit['quiet_miss_pct']}% vs Forcing {spatial_audit['forcing_miss_pct']}% · {len(magnets_fallen)} magnets",
    )
    _emit("embedding_pca", "running", 58, "Mean-centering 256d Maia-3 + 40d Graph embeddings & clustering mistake archetypes…")

    # --- 6. Game-Deduplicated 2D PCA Embedding Map & Cross-Game Archetypes ---
    archetypes: list[dict[str, Any]] = []
    pca_points: list[dict[str, Any]] = []
    valid_emb_rows = [p for p in pos_rows if p["maia_emb"] is not None and p["struct_vec"] is not None and p["ply"] >= 8]
    if len(valid_emb_rows) >= 16:
        raw_m = np.vstack([np.frombuffer(p["maia_emb"], dtype=np.float32) for p in valid_emb_rows])
        m_cen = raw_m - raw_m.mean(axis=0, keepdims=True)
        m_cen /= np.maximum(1e-8, np.linalg.norm(m_cen, axis=1, keepdims=True))

        raw_s = np.vstack([np.frombuffer(p["struct_vec"], dtype=np.float32) for p in valid_emb_rows])
        s_z = StandardScaler().fit_transform(raw_s)
        s_n = s_z / np.maximum(1e-8, np.linalg.norm(s_z, axis=1, keepdims=True))

        cause_raw = np.array([
            [p["voc"], p["fragility"], p["tension"], p["phase"], p["clk_frac"] or 0.5, p["think_time"] or 10.0, p["residual_err"], p["only_move_gap"]]
            for p in valid_emb_rows
        ], dtype=np.float32)
        c_z = StandardScaler().fit_transform(cause_raw)
        c_n = c_z / np.maximum(1e-8, np.linalg.norm(c_z, axis=1, keepdims=True))

        fused = np.hstack([m_cen * math.sqrt(0.35), s_n * math.sqrt(0.45), c_n * math.sqrt(0.20)])

        by_game: dict[str, list[int]] = defaultdict(list)
        for idx, p in enumerate(valid_emb_rows):
            if p["delta_win"] >= 6.0 and p["residual_err"] >= 2.0:
                by_game[p["game_id"]].append(idx)
        leak_idxs = []
        for idxs in by_game.values():
            idxs.sort(key=lambda i: valid_emb_rows[i]["residual_err"], reverse=True)
            leak_idxs.extend(idxs[:2])

        if len(leak_idxs) >= 6:
            k = min(4, max(2, len(leak_idxs) // 5))
            X_lk = fused[leak_idxs]
            km = KMeans(n_clusters=k, random_state=42, n_init=10)
            lbls = km.fit_predict(X_lk)
            coords = PCA(n_components=2, random_state=42).fit_transform(X_lk)
            base_s = s_z.mean(axis=0)

            for cid in range(k):
                m_pos = [m for m, l in enumerate(lbls) if l == cid]
                mems = [leak_idxs[m] for m in m_pos]
                m_recs = [valid_emb_rows[i] for i in mems]
                ds = s_z[mems].mean(axis=0) - base_s
                traits = [
                    f"{'High' if ds[j] > 0 else 'Low'} {STRUCT_FEATURE_NAMES[j].replace('_', ' ')} ({ds[j]:+.1f}σ)"
                    for j in np.argsort(np.abs(ds))[::-1][:3]
                    if abs(ds[j]) >= 0.35
                ]
                avg_res = float(np.mean([r["residual_err"] for r in m_recs]))
                avg_tt = float(np.mean([r["think_time"] for r in m_recs if r["think_time"] is not None] or [0.0]))
                avg_clk = float(np.mean([(r["clk_frac"] or 0.5) * 100.0 for r in m_recs]))
                avg_t = float(np.mean([r["tension"] for r in m_recs]))
                dom_phase = Counter(r["phase_label"] for r in m_recs).most_common(1)[0][0]

                # Human-readable archetype naming
                if avg_t >= 9.0:
                    name = "High-Tension Tactical Overload"
                elif avg_tt > 0 and avg_tt <= 8.5 and avg_clk >= 65:
                    name = "Rushed Early-Middlegame Pivots"
                elif dom_phase == "endgame":
                    name = "Endgame Precision Leaks"
                elif any("king" in t.lower() for t in traits):
                    name = "Exposed-King Defensive Pressure"
                else:
                    name = f"{dom_phase.title()} Advantage Over-Pressing"

                archetypes.append({
                    "cluster_id": cid,
                    "name": name,
                    "count": len(mems),
                    "distinct_games": len({r["game_id"] for r in m_recs}),
                    "avg_residual": round(avg_res, 1),
                    "avg_delta_win": round(float(np.mean([r["delta_win"] for r in m_recs])), 1),
                    "avg_think_s": round(avg_tt, 1),
                    "avg_clock_pct": round(avg_clk, 0),
                    "elo_leverage": round(len(mems) * max(0.0, avg_res), 1),
                    "traits": traits,
                    "examples": [
                        {"game_id": r["game_id"], "ply": r["ply"], "move": f"{r['move_number']}.{r['san']}", "best": r["sf_best_san"], "residual": r["residual_err"]}
                        for r in sorted(m_recs, key=lambda x: x["residual_err"], reverse=True)[:3]
                    ],
                })
            archetypes.sort(key=lambda x: x["elo_leverage"], reverse=True)
            id_map = {a["cluster_id"]: ni for ni, a in enumerate(archetypes)}
            for ni, a in enumerate(archetypes):
                a["rank"] = ni
            pca_points = [
                {
                    "x": round(float(coords[m, 0]), 3),
                    "y": round(float(coords[m, 1]), 3),
                    "cluster": id_map[int(lbls[m])],
                    "game_id": valid_emb_rows[leak_idxs[m]]["game_id"],
                    "ply": valid_emb_rows[leak_idxs[m]]["ply"],
                    "move": f"{valid_emb_rows[leak_idxs[m]]['move_number']}.{valid_emb_rows[leak_idxs[m]]['san']}",
                    "best": valid_emb_rows[leak_idxs[m]]["sf_best_san"],
                    "residual": valid_emb_rows[leak_idxs[m]]["residual_err"],
                }
                for m in range(len(leak_idxs))
            ]

    _emit(
        "embedding_pca",
        "done",
        68,
        f"Projected {len(pca_points)} game-deduplicated leaks into {len(archetypes)} weakness archetypes",
    )
    _emit("maia_ghost_sweep", "running", 70, f"Executing Maia-3 5M 7-Elo continuous neural sweep ({min(180, len(pos_rows))} plies × 1100–2300 Elo)…")

    # --- 7. Maia-3 Continuous Elo-Sweep "Ghost Rating" Spectrum (capped at latest 180 plies) ---
    ghost_spectrum: dict[str, Any] = {}
    if len(pos_rows) >= 24:
        sample_p = pos_rows[-180:]
        maia = Maia3Service.get()
        if maia.ensure_loaded():
            sweep_in = [(chess.Board(p["fen"]), p["uci"]) for p in sample_p]

            def _on_elo_step(ei: int, elo_v: int, mean_ll: float) -> None:
                if on_progress:
                    pct = 72 + int(((ei + 1) / len(ELO_SWEEP_GRID)) * 20)
                    on_progress({
                        "type": "elo_tick",
                        "stage": "maia_ghost_sweep",
                        "idx": ei,
                        "total": len(ELO_SWEEP_GRID),
                        "elo": elo_v,
                        "mean_ll": mean_ll,
                        "pct": pct,
                        "elapsed_ms": int((time.perf_counter() - t_start) * 1000),
                        "detail": f"Maia-3 neural pass [{ei+1}/{len(ELO_SWEEP_GRID)}]: {elo_v} Elo grid (logL={mean_ll:.3f})",
                    })

            pmat = maia.compute_ghost_elo_sweep(sweep_in, on_elo_step=_on_elo_step)

            def _mle(idxs: list[int]) -> float | None:
                if len(idxs) < 8:
                    return None
                ll = np.sum(np.log(np.clip(pmat[idxs], 1e-6, 1.0)), axis=0)
                bi = int(np.argmax(ll))
                if 0 < bi < len(ELO_SWEEP_GRID) - 1:
                    y0, y1, y2 = ll[bi - 1], ll[bi], ll[bi + 1]
                    den = y0 - 2 * y1 + y2
                    off = max(-1.0, min(1.0, 0.5 * (y0 - y2) / den)) if abs(den) > 1e-9 else 0.0
                    return round(float(ELO_SWEEP_GRID[bi] + off * (ELO_SWEEP_GRID[1] - ELO_SWEEP_GRID[0])), 0)
                return float(ELO_SWEEP_GRID[bi])

            ghost_spectrum = {
                "overall": _mle(list(range(len(sample_p)))),
                "white": _mle([i for i, p in enumerate(sample_p) if p["color"] == "white"]),
                "black": _mle([i for i, p in enumerate(sample_p) if p["color"] == "black"]),
                "opening": _mle([i for i, p in enumerate(sample_p) if p["phase_label"] == "opening"]),
                "middlegame": _mle([i for i, p in enumerate(sample_p) if p["phase_label"] == "middlegame"]),
                "endgame": _mle([i for i, p in enumerate(sample_p) if p["phase_label"] == "endgame"]),
                "when_winning": _mle([i for i, p in enumerate(sample_p) if p["sf_best_win"] >= 65.0]),
                "when_equal_or_worse": _mle([i for i, p in enumerate(sample_p) if p["sf_best_win"] < 65.0]),
                "fast_moves": _mle([i for i, p in enumerate(sample_p) if p["think_time"] is not None and p["think_time"] <= 4.0]),
                "deep_think": _mle([i for i, p in enumerate(sample_p) if p["think_time"] is not None and p["think_time"] > 15.0]),
            }

    _emit(
        "maia_ghost_sweep",
        "done",
        94,
        f"Ghost Rating converged -> Overall {int(ghost_spectrum['overall']) if ghost_spectrum.get('overall') else '—'} Elo",
    )
    _emit("adaptation_sync", "running", 96, "Syncing 3-timescale FSRS, Framing & Sensory UX Thompson posteriors…")

    # --- 7b. Cross-Game Signature Strengths & Hall of Fame Good Moves ---
    strength_totals: Counter[str] = Counter()
    hall_of_fame: list[dict[str, Any]] = []
    game_map = {g["id"]: g for g in games}
    for p in pos_rows:
        sigs = detect_positive_signals_for_ply(p)
        if not sigs:
            continue
        for s in sigs:
            strength_totals[s["kind"]] += 1
        top = sigs[0]
        gm = game_map.get(p["game_id"], {})
        opp = gm.get("black") if gm.get("focus_color") == "white" else gm.get("white")
        meta = POSITIVE_MOTIF_META[top["kind"]]
        hall_of_fame.append({
            "game_id": p["game_id"],
            "ply": int(p["ply"]),
            "move": f"{p['move_number']}.{p['san']}" if p["color"] == "white" else f"{p['move_number']}...{p['san']}",
            "kind": top["kind"],
            "label": meta["label"],
            "symbol": meta["symbol"],
            "tone": meta["tone"],
            "metric": top["metric"],
            "reason": top["reason"],
            "score": round(float(top["score"]), 1),
            "opponent": opp or "",
            "opening": gm.get("opening_family") or "",
        })
    hall_of_fame.sort(key=lambda x: x["score"], reverse=True)
    # Pick top 6 diverse Hall-of-Fame moves across metrics & games
    top_hall: list[dict[str, Any]] = []
    seen_hof_keys: set[tuple[str, int]] = set()
    used_hof_kinds: set[str] = set()
    for item in hall_of_fame:
        if len(top_hall) >= 6:
            break
        k = (item["game_id"], item["ply"])
        if k in seen_hof_keys or item["kind"] in used_hof_kinds:
            continue
        seen_hof_keys.add(k)
        used_hof_kinds.add(item["kind"])
        top_hall.append(item)
    if len(top_hall) < 6:
        for item in hall_of_fame:
            if len(top_hall) >= 6:
                break
            k = (item["game_id"], item["ply"])
            if k not in seen_hof_keys:
                seen_hof_keys.add(k)
                top_hall.append(item)

    comebacks_count = sum(
        1
        for g in analyzed_games
        if any(pr.get("kind") == "grit_comeback" for pr in (g["summary"].get("game_praises") or []))
    )
    best_streak_overall = max(
        (int(g["summary"].get("best_precision_streak") or 0) for g in analyzed_games),
        default=0,
    )
    strengths_showcase = {
        "counts": {k: int(strength_totals.get(k, 0)) for k in POSITIVE_MOTIF_META},
        "total_standout_moves": sum(int(v) for v in strength_totals.values()),
        "comebacks_saved": comebacks_count,
        "best_precision_streak": best_streak_overall,
        "hall_of_fame": top_hall,
    }

    # --- 8. 3-Timescale (Seconds / Hours / Days) Adaptation Telemetry ---
    from app.db.database import DEFAULT_SENSORY_BANDIT

    prof = dict(profile_row) if profile_row else {}
    bandit = json.loads(prof.get("bandit_json") or "{}")
    raw_sb = json.loads(prof.get("sensory_bandit_json") or "{}")
    sensory_bandit = {}
    for k, dv in DEFAULT_SENSORY_BANDIT.items():
        merged = dict(dv)
        if k in raw_sb and isinstance(raw_sb[k], dict):
            merged.update(raw_sb[k])
        sensory_bandit[k] = merged
    best_s_arm = max(
        sensory_bandit.items(),
        key=lambda kv: float(kv[1]["alpha"]) / max(0.01, float(kv[1]["alpha"]) + float(kv[1]["beta"])),
    )[0]
    recent_out = json.loads(prof.get("recent_outcomes_json") or "[]")
    rolling_acc = round(float(np.mean(recent_out)) * 100.0, 1) if recent_out else None
    eng_vals = [float(r["engagement_score"]) for r in reviews if r.get("engagement_score") is not None]
    avg_engage_pct = round(float(np.mean(eng_vals)) * 100.0, 1) if eng_vals else None
    it_vals = [int(r["inter_trial_ms"]) for r in reviews if r.get("inter_trial_ms") and int(r["inter_trial_ms"]) > 0]
    avg_inter_s = round(float(np.mean(it_vals)) / 1000.0, 1) if it_vals else None

    delayed_reviews = [r for r in reviews if r["is_cold_probe"] or r["scaffolding_level"] == "retrieval"]
    delayed_ret = round(float(np.mean([r["correct"] for r in delayed_reviews])) * 100.0, 1) if delayed_reviews else None

    # Real-game transfer check: compare earliest half vs latest half of analyzed games' blindspot rate
    transfer_delta = None
    if len(analyzed_games) >= 4:
        mid = len(analyzed_games) // 2
        early_bs = np.mean([g["summary"].get("personal_blindspots_count", 0) for g in analyzed_games[:mid]])
        late_bs = np.mean([g["summary"].get("personal_blindspots_count", 0) for g in analyzed_games[mid:]])
        transfer_delta = {
            "early_blindspots_per_game": round(float(early_bs), 2),
            "recent_blindspots_per_game": round(float(late_bs), 2),
            "delta": round(float(late_bs - early_bs), 2),
        }

    _emit("adaptation_sync", "done", 100, f"Neural telemetry locked · Leading UX arm: {sensory_bandit[best_s_arm]['label']}")

    report = {
        "has_data": True,
        "color_filter": c_filt or "all",
        "speed_filter": speed_filter or "all",
        "total_games": len(games),
        "analyzed_games": len(analyzed_games),
        "analyzed_plies": len(pos_rows),
        "trajectory": {
            "current_elo": elos[-1],
            "peak_elo": elos[peak_i],
            "peak_date": traj_rows[peak_i]["date"],
            "date_span": f"{traj_rows[0]['date']} → {traj_rows[-1]['date']}",
            "curve": curve,
            "white": {
                "n": len(white_rows),
                "score_pct": round(float(np.mean([r["score"] for r in white_rows])) * 100.0, 1) if white_rows else 0,
                "perf_elo": _perf_elo(white_rows),
                "net_elo": sum(r["rating_diff"] for r in white_rows),
            },
            "black": {
                "n": len(black_rows),
                "score_pct": round(float(np.mean([r["score"] for r in black_rows])) * 100.0, 1) if black_rows else 0,
                "perf_elo": _perf_elo(black_rows),
                "net_elo": sum(r["rating_diff"] for r in black_rows),
            },
            "tilt_after_2_losses_pct": round(float(np.mean([r["score"] for r in after_loss2])) * 100.0, 1) if after_loss2 else None,
            "score_after_win_pct": round(float(np.mean([r["score"] for r in after_win])) * 100.0, 1) if after_win else None,
        },
        "tempo_contagion": tempo_contagion,
        "phase_stats": phase_stats,
        "clock_decay": clk_buckets,
        "meta_reasoning": {
            "voc_corr": voc_corr,
            "entropy_corr": ent_corr,
            "fragility_corr": frag_corr,
            "mean_tension": round(float(np.mean([p["tension"] for p in pos_rows])), 2) if pos_rows else 0.0,
            "premature_liquidations": sum(1 for p in pos_rows if p["premature_liquidation"]),
            "mean_trap_posed": round(float(np.mean([p["trap_value"] for p in pos_rows])), 2) if pos_rows else 0.0,
        },
        "spatial_audit": spatial_audit,
        "horizon_depth": horizon_dist,
        "skill_gradient": {
            "beginner_magnets_count": len(magnets_fallen),
            "master_instincts_count": master_instincts,
            "top_magnets": [
                {
                    "game_id": m["game_id"], "ply": m["ply"], "move": f"{m['move_number']}.{m['san']}",
                    "best": m["sf_best_san"], "grad": m["skill_grad_played"],
                    "delta_win": m["delta_win"], "think_s": m["think_time"],
                }
                for m in magnets_fallen
            ],
        },
        "premature_resignations": premature_resignations[:8],
        "intuition_override": intuition_override,
        "strengths_showcase": strengths_showcase,
        "ghost_spectrum": ghost_spectrum,
        "archetypes": archetypes,
        "pca_points": pca_points,
        "adaptation_loop": {
            "seconds": {
                "rolling_accuracy_pct": rolling_acc,
                "target_pct": 85.0,
                "window_size": len(recent_out),
                "scaffolding_status": (
                    "Boosted Guidance" if (rolling_acc is not None and rolling_acc < 74)
                    else ("Pure Retrieval Challenge" if (rolling_acc is not None and rolling_acc > 91) else "Optimal Flow (~85%)")
                ),
            },
            "hours": {
                "total_cards": len(cards),
                "puzzle_cards": sum(1 for c in cards if c["card_type"] == "puzzle"),
                "opening_cards": sum(1 for c in cards if c["card_type"] == "opening"),
                "recent_events": [
                    {"timescale": e["timescale"], "trigger": e["trigger_metric"], "action": e["action_taken"], "at": e["created_at"]}
                    for e in adapt_events[:10]
                ],
            },
            "days": {
                "delayed_retention_pct": delayed_ret,
                "total_reviews": len(reviews),
                "bandit_arms": bandit,
                "sensory_bandit": sensory_bandit,
                "sensory_policy": prof.get("sensory_policy", "auto"),
                "best_sensory_arm": best_s_arm,
                "best_sensory_label": sensory_bandit[best_s_arm]["label"],
                "avg_engagement_pct": avg_engage_pct,
                "avg_inter_trial_s": avg_inter_s,
                "real_game_transfer": transfer_delta,
                "motivation_mode": prof.get("motivation_mode", "achiever"),
                "weekly_goal_days": prof.get("weekly_goal_days", 4),
                "active_days_count": len(json.loads(prof.get("active_days_json") or "[]")),
                "streak_shields": prof.get("streak_shields", 2),
                "mastery_xp": prof.get("mastery_xp", 0),
            },
        },
        "elo_roi_roadmap": _safe_elo_roi_roadmap(),
    }
    ts = _store_insights_cache(speed_filter, c_filt, current_fp, report)
    return {**report, "cache_hit": False, "cached_at": ts}
