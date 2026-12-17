from __future__ import annotations

import hashlib
import io
import json
import math
import time
from typing import Any

import chess
import chess.pgn
import numpy as np

from app.analysis.crossroads import crossroads_move, drill_score, save_bait_drill
from app.analysis.coach import build_deterministic_coach_brief
from app.analysis.graph_features import (
    board_to_bm25_tokens,
    classify_move_geometry,
    extract_structural_and_graph_features,
)
from app.analysis.highlights import compute_game_highlights, detect_positive_signals_for_ply
from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService, cp_to_win_pct
from app.analysis.transient_filter import classify_transient_game, is_afk_think_spike, parse_time_control_s
from app.db.database import db_read, db_write, get_current_db_path, get_settings
from app.db.seed import lookup_plan_for_opening, normalize_fen_key


def _parse_tc(tc_str: str) -> tuple[float, float]:
    if not tc_str or tc_str == "-":
        return (600.0, 0.0)
    if "+" in tc_str:
        a, b = tc_str.split("+", 1)
        try:
            return (float(a) * 60.0 if float(a) <= 60 else float(a), float(b))
        except ValueError:
            return (600.0, 0.0)
    try:
        v = float(tc_str)
        return (v * 60.0 if v <= 60 else v, 0.0)
    except ValueError:
        return (600.0, 0.0)


def _detect_strategic_drift(ply_records: list[dict[str, Any]], focus_color: str) -> list[dict[str, Any]]:
    mine = [r for r in ply_records if r["color"] == focus_color and r["ply"] >= 10]
    if len(mine) < 5:
        return []
    windows = []
    n, i = len(mine), 0
    while i < n - 4:
        best_win = None
        for span in range(4, min(8, n - i)):
            seg = mine[i : i + span + 1]
            max_single = max(r["delta_win"] for r in seg[:-1])
            if max_single >= 9.5:
                continue
            drop = seg[0]["sf_best_win"] - seg[-1]["sf_best_win"]
            own_leak = sum(r["delta_win"] for r in seg[:-1])
            if drop >= 14.0 and own_leak >= 9.5:
                if best_win is None or drop > best_win["win_drop"]:
                    sf0, sf1 = seg[0]["_struct_feat"], seg[-1]["_struct_feat"]
                    checks = [
                        ("Mobility", sf1["_raw_mobility_diff"] - sf0["_raw_mobility_diff"]),
                        ("King Shield", (sf1["_raw_shield_diff"] - sf0["_raw_shield_diff"]) * 5.0),
                        ("King Safety", (sf1["_raw_king_danger_diff"] - sf0["_raw_king_danger_diff"]) * 3.0),
                        ("Center Control", (sf1["center_ctrl_diff"] - sf0["center_ctrl_diff"]) * 6.0),
                        ("Space", (sf1["space_diff"] - sf0["space_diff"]) * 4.0),
                        ("Piece Synergy", (sf1["synergy_diff"] - sf0["synergy_diff"]) * 8.0),
                    ]
                    checks.sort(key=lambda x: x[1])
                    best_win = {
                        "start_move": seg[0]["move_number"],
                        "end_move": seg[-1]["move_number"],
                        "start_ply": seg[0]["ply"],
                        "end_ply": seg[-1]["ply"],
                        "start_win": round(seg[0]["sf_best_win"], 1),
                        "end_win": round(seg[-1]["sf_best_win"], 1),
                        "win_drop": round(drop, 1),
                        "max_single_drop": round(max_single, 1),
                        "moves": [r["san"] for r in seg[:-1]],
                        "top_concept_decays": [
                            {"concept": c, "delta": round(v, 1)} for c, v in checks[:3] if v < -0.5
                        ],
                    }
        if best_win:
            windows.append(best_win)
            i += 4
        else:
            i += 1
    return windows


def _detect_motifs(board: chess.Board, best_uci: str, played_uci: str, r: dict[str, Any]) -> list[str]:
    motifs: list[str] = []
    if r["mistake_type"] == "personal_blindspot":
        motifs.append("personal_blindspot")
    if r["skill_grad_played"] <= -0.15 and r["delta_win"] >= 7.0:
        motifs.append("beginner_magnet")
    for sig in detect_positive_signals_for_ply(r):
        if sig["kind"] not in motifs:
            motifs.append(sig["kind"])
    if r["think_time"] is not None and r["voc"] >= 8.0 and r["think_time"] <= 5.5 and r["delta_win"] >= 9.0:
        motifs.append("impulsive_high_voc")
    if r["think_time"] is not None and r["voc"] <= 1.5 and r["only_move_gap"] <= 3.0 and r["think_time"] >= 30.0:
        motifs.append("low_voc_clock_burn")
    if r["premature_liquidation"]:
        motifs.append("premature_liquidation")
    if abs(r["sf_best_win"] - 50.0) <= 6.0 and r["human_engine_skew"] <= -11.0:
        motifs.append("human_unequal_trap")
    if r["delta_win"] >= 8.0:
        if r["direction"] == "backward":
            motifs.append("missed_backward_move")
        geo = r.get("_best_geom") or {}
        if geo.get("is_defensive_save"):
            motifs.append("defensive_save")
        elif geo.get("is_tactical_threat"):
            motifs.append("tactical_threat")
        elif r["is_quiet_best"]:
            motifs.append("missed_quiet_move")
        # Quick tactical motif check on best move
        try:
            bmv = chess.Move.from_uci(best_uci)
            b2 = board.copy(stack=False)
            if bmv in b2.legal_moves:
                if b2.gives_check(bmv):
                    motifs.append("forcing_check")
                b2.push(bmv)
                # Fork check: moved piece attacks >= 2 valuable opponent pieces
                to_sq = bmv.to_square
                attacked_vals = [
                    p.piece_type
                    for sq in b2.attacks(to_sq)
                    if (p := b2.piece_at(sq)) is not None and p.color == b2.turn and p.piece_type >= chess.KNIGHT
                ]
                if len(attacked_vals) >= 2:
                    motifs.append("missed_fork")
        except Exception:
            pass
    return motifs


def analyze_game_by_id(game_id: str) -> dict[str, Any]:
    """
    Full Zero-Touch Beyond-Stockfish Analysis Pipeline (~7-8s/game on CPU):
      1. Maia-3 5M batched whole-game pass (policy, WDL, neutral-Elo 256d embeddings, skill-gradient)
      2. Stockfish 19 MultiPV=3 + Guid-Bratko instability + candidate probes (Diff, Residual, VOC, TrapValue)
      3. Piece-Interaction Graph Fragility & Tension + Premature Liquidation
      4. Cognitive Horizon Depth on major mistakes (1-ply vs 2-ply vs 3-4 vs 5+)
      5. Strategic Drift Windows + Dynamic Piece-Ablation SHAP on top critical moment
      6. Premature Resignation Autopsy + Auto-Extraction of Personalized Puzzles & Repertoire Deviations!
    """
    t0 = time.time()
    with db_read() as conn:
        row = conn.execute("SELECT * FROM games WHERE id = ?", (game_id,)).fetchone()
        if not row:
            raise ValueError(f"Game {game_id} not found")
        game = dict(row)

    with db_write() as conn:
        conn.execute("UPDATE games SET analysis_status = 'running' WHERE id = ?", (game_id,))

    try:
        pg = chess.pgn.read_game(io.StringIO(game["pgn"]))
        if pg is None:
            raise ValueError("Invalid PGN")

        focus_color = game["focus_color"]
        focus_bool = chess.WHITE if focus_color == "white" else chess.BLACK
        clocks_cs = json.loads(game.get("clocks_json") or "[]")
        init_s, inc_s = _parse_tc(game.get("time_control") or "10+0")

        boards: list[chess.Board] = []
        moves: list[chess.Move] = []
        sans: list[str] = []
        board = pg.board()
        for mv in pg.mainline_moves():
            boards.append(board.copy(stack=False))
            moves.append(mv)
            sans.append(board.san(mv))
            board.push(mv)
        final_board = board.copy(stack=False)

        if not boards:
            raise ValueError("Empty move list")

        # Think times from centisecond clocks
        last_clk = {chess.WHITE: init_s, chess.BLACK: init_s}
        think_times: list[float | None] = []
        clk_before_list: list[float] = []
        for idx, bd in enumerate(boards):
            prev = last_clk[bd.turn]
            clk_before_list.append(prev)
            if idx < len(clocks_cs):
                c_after = float(clocks_cs[idx]) / 100.0
                dt = 0.0 if idx < 2 else max(0.0, prev - c_after + inc_s)
                think_times.append(round(dt, 2))
                last_clk[bd.turn] = c_after
            else:
                think_times.append(None)

        maia = Maia3Service.get()
        sf = StockfishService.get()

        maia_res = maia.analyze_game_positions(
            boards, game["white_elo"], game["black_elo"], include_skill_gradient=True
        )

        ply_records: list[dict[str, Any]] = []
        for idx, (bd, mv, san, m_res) in enumerate(zip(boards, moves, sans, maia_res)):
            struct_feat, struct_vec = extract_structural_and_graph_features(bd)
            bm25_toks = board_to_bm25_tokens(bd)

            if idx < 4:
                sf_res = {
                    "sf_best_move": mv.uci(),
                    "sf_best_cp": 20.0 if bd.turn == chess.WHITE else -20.0,
                    "sf_best_win": 52.0 if bd.turn == chess.WHITE else 48.0,
                    "only_move_gap": 0.0,
                    "sf_sharpness": 0.3,
                    "gb_instability": 0.0,
                    "pv_ucis": [mv.uci()],
                    "multipv_lines": [],
                    "played_refutation_ucis": [],
                    "move_win": {mv.uci(): 52.0 if bd.turn == chess.WHITE else 48.0},
                    "move_cp": {mv.uci(): 20.0 if bd.turn == chess.WHITE else -20.0},
                }
            else:
                sf_res = sf.analyze_ply(bd, mv, [x["uci"] for x in m_res["top_moves"][:4]])

            mv_uci = mv.uci()
            sf_best_uci = sf_res["sf_best_move"]
            sf_best_win = sf_res["sf_best_win"]
            played_win = sf_res["move_win"].get(mv_uci, sf_best_win)
            delta_win = max(0.0, sf_best_win - played_win)

            # Expected Human Error Diff(s, r)
            num, den = 0.0, 0.0
            for cand_uci, cand_w in sf_res["move_win"].items():
                p = m_res["all_probs"].get(cand_uci, 0.0)
                num += p * max(0.0, sf_best_win - cand_w)
                den += p
            expected_human_err = (num / den) if den > 0.05 else 0.0
            residual_err = delta_win - expected_human_err

            maia_top1_uci = m_res["top_moves"][0]["uci"] if m_res["top_moves"] else mv_uci
            voc = max(0.0, sf_best_win - sf_res["move_win"].get(maia_top1_uci, sf_best_win))
            skew = m_res["human_win_pct"] - sf_best_win

            played_p = m_res["all_probs"].get(mv_uci, 0.0)
            best_p = m_res["all_probs"].get(sf_best_uci, 0.0)
            p900_played = m_res["probs_900"].get(mv_uci, played_p)
            p2500_played = m_res["probs_2500"].get(mv_uci, played_p)
            p900_best = m_res["probs_900"].get(sf_best_uci, best_p)
            p2500_best = m_res["probs_2500"].get(sf_best_uci, best_p)

            mistake_type = "none"
            if delta_win >= 9.0:
                if residual_err >= 5.5:
                    mistake_type = "personal_blindspot"
                elif best_p < 0.06 and played_p >= 0.20:
                    mistake_type = "engine_only_subtlety"
                else:
                    mistake_type = "shared_human_trap"
            elif delta_win >= 4.5 and residual_err >= 3.5:
                mistake_type = "mild_personal_leak"

            try:
                bmv = chess.Move.from_uci(sf_best_uci)
                sf_best_san = bd.san(bmv) if bmv in bd.legal_moves else sf_best_uci
                best_geom = classify_move_geometry(bd, bmv, bd.turn)
                best_is_cap = bd.is_capture(bmv)
            except Exception:
                sf_best_san = sf_best_uci
                best_geom = {
                    "direction": "forward",
                    "piece_type": "pawn",
                    "is_quiet": False,
                    "is_defensive_save": False,
                    "saved_piece": "",
                    "save_kind": "",
                    "is_tactical_threat": False,
                    "threatened_target": "",
                }
                best_is_cap = False

            ph = struct_feat["phase"]
            phase_label = "opening" if idx < 18 else ("endgame" if ph < 0.30 else "middlegame")
            acc = max(0.0, min(100.0, 103.1668 * math.exp(-0.04354 * delta_win) - 3.1669))

            rec: dict[str, Any] = {
                "ply": idx,
                "move_number": idx // 2 + 1,
                "color": "white" if bd.turn == chess.WHITE else "black",
                "is_focus": 1 if bd.turn == focus_bool else 0,
                "fen": bd.fen(),
                "fen_key": normalize_fen_key(bd.fen()),
                "san": san,
                "uci": mv_uci,
                "sf_best_uci": sf_best_uci,
                "sf_best_san": sf_best_san,
                "sf_best_cp": round(sf_res["sf_best_cp"], 1),
                "sf_best_win": round(sf_best_win, 2),
                "played_win": round(played_win, 2),
                "delta_win": round(delta_win, 2),
                "lichess_acc": round(acc, 1),
                "only_move_gap": round(sf_res["only_move_gap"], 2),
                "sf_sharpness": round(sf_res["sf_sharpness"], 3),
                "gb_instability": round(sf_res["gb_instability"], 2),
                "human_win_pct": m_res["human_win_pct"],
                "human_engine_skew": round(skew, 2),
                "policy_entropy": m_res["policy_entropy"],
                "played_human_prob": round(played_p, 4),
                "best_human_prob": round(best_p, 4),
                "expected_human_err": round(expected_human_err, 2),
                "residual_err": round(residual_err, 2),
                "voc": round(voc, 2),
                "trap_value": 0.0,
                "skill_grad_played": round(p2500_played - p900_played, 4),
                "skill_grad_best": round(p2500_best - p900_best, 4),
                "mistake_type": mistake_type,
                "think_time": think_times[idx],
                "clk_before": round(clk_before_list[idx], 1),
                "clk_frac": round(clk_before_list[idx] / max(1.0, init_s), 3),
                "fragility": round(struct_feat["_raw_fragility"], 4),
                "tension": round(struct_feat["_raw_tension"], 2),
                "phase": round(ph, 3),
                "phase_label": phase_label,
                "premature_liquidation": 0,
                "horizon_depth": None,
                "direction": best_geom["direction"],
                "piece_type": best_geom["piece_type"],
                "is_quiet_best": 1 if best_geom["is_quiet"] else 0,
                "_best_geom": best_geom,
                "sf_multipv": sf_res.get("multipv_lines", []),
                "maia_top": m_res["top_moves"],
                "maia_emb": m_res["maia_emb"],
                "struct_vec": struct_vec,
                "bm25_tokens": " ".join(bm25_toks),
                "_struct_feat": struct_feat,
                "_played_is_cap": bd.is_capture(mv),
                "_best_is_cap": best_is_cap,
                "_pv_ucis": sf_res.get("pv_ucis", [sf_best_uci]),
                "_refutation_ucis": sf_res.get("played_refutation_ucis", []),
                "_p900_played": p900_played,
                "_p2500_played": p2500_played,
                "_board": bd,
            }
            ply_records.append(rec)

        # Backfill TrapValue = next ply's Diff(s') & Premature Liquidation
        for i in range(len(ply_records) - 1):
            cur, nxt = ply_records[i], ply_records[i + 1]
            cur["trap_value"] = nxt["expected_human_err"]
            if (
                cur["ply"] >= 10
                and cur["_played_is_cap"]
                and not cur["_best_is_cap"]
                and (cur["tension"] - nxt["tension"]) >= 2.0
                and cur["delta_win"] >= 3.5
            ):
                cur["premature_liquidation"] = 1

        # Cognitive Horizon Depth on focus mistakes (delta_win >= 10%)
        for r in ply_records:
            if r["is_focus"] and r["delta_win"] >= 10.0:
                try:
                    d_hor, ref_pv = sf.compute_horizon_depth(
                        r["_board"], chess.Move.from_uci(r["uci"]), chess.Move.from_uci(r["sf_best_uci"])
                    )
                    r["horizon_depth"] = d_hor
                    if ref_pv:
                        r["_refutation_ucis"] = ref_pv
                except Exception:
                    r["horizon_depth"] = 1
            r["motifs"] = _detect_motifs(r["_board"], r["sf_best_uci"], r["uci"], r)

        # Strategic Drift Windows
        drift_windows = _detect_strategic_drift(ply_records, focus_color)

        # Dynamic Piece-SHAP on the #1 highest-residual focus position
        focus_recs = [r for r in ply_records if r["is_focus"] and r["ply"] >= 8]
        piece_shap = None
        if focus_recs:
            crit = max(focus_recs, key=lambda x: x["residual_err"] + 0.3 * x["delta_win"])
            piece_shap = {
                "ply": crit["ply"],
                "move_number": crit["move_number"],
                "san": crit["san"],
                "best_san": crit["sf_best_san"],
                "delta_win": crit["delta_win"],
                "residual_err": crit["residual_err"],
                "fen": crit["fen"],
                "pieces": sf.compute_piece_shap(crit["_board"], depth=10),
            }

        # Detect transient AFK / RL-interruption games (abandoned, move-5 doorbell resign, AFK timeout)
        is_transient_game, transient_reason = classify_transient_game(game)

        # Premature Resignation Autopsy (strictly guarded against early RL-interruption resigns!)
        resignation_audit = None
        if (
            not is_transient_game
            and game["focus_result"] == "loss"
            and game["status"] == "resign"
            and not final_board.is_game_over()
            and len(boards) >= 16
        ):
            qe = sf.quick_eval(final_board, depth=12)
            stm_matches = final_board.turn == focus_bool
            sf_cp_me = qe["cp_stm"] if stm_matches else -qe["cp_stm"]
            sf_win_me = qe["win_stm"] if stm_matches else (100.0 - qe["win_stm"])
            h_stm = maia.predict_single_human_wdl(final_board, game["white_elo"], game["black_elo"])
            human_win_me = h_stm if stm_matches else round(100.0 - h_stm, 1)
            is_prem = sf_cp_me >= -320.0
            resignation_audit = {
                "is_premature": is_prem,
                "move_number": len(boards) // 2 + 1,
                "ply": len(boards),
                "sf_cp": round(sf_cp_me, 0),
                "sf_win": round(sf_win_me, 1),
                "human_win": human_win_me,
                "best_uci": qe["best_uci"] if stm_matches else "",
                "best_san": qe["best_san"] if stm_matches else "",
                "pv_ucis": qe["pv_ucis"] if stm_matches else [],
                "fen": final_board.fen(),
            }

        # Repertoire Deviation Check (against user's saved opening repertoire cards!)
        repertoire_deviation = None
        with db_read() as conn:
            rep_cards = conn.execute(
                """
                SELECT tc.id, tc.fen_key, tc.solution_uci, tc.solution_san, tc.repertoire_id, r.name as rep_name
                FROM training_cards tc
                LEFT JOIN repertoires r ON r.id = tc.repertoire_id
                WHERE tc.card_type = 'opening' AND tc.color = ?
                """,
                (focus_color,),
            ).fetchall()
        rep_by_fen = {rc["fen_key"]: dict(rc) for rc in rep_cards}
        for r in focus_recs[:20]:
            rc = rep_by_fen.get(r["fen_key"])
            if rc and r["uci"] != rc["solution_uci"]:
                repertoire_deviation = {
                    "card_id": rc["id"],
                    "repertoire_id": rc["repertoire_id"],
                    "repertoire_name": rc["rep_name"] or "Opening Repertoire",
                    "ply": r["ply"],
                    "move_number": r["move_number"],
                    "played_san": r["san"],
                    "book_san": rc["solution_san"],
                    "delta_win": r["delta_win"],
                }
                break

        # Build compact summary highlights
        blindspots = sorted(
            [r for r in focus_recs if r["mistake_type"] == "personal_blindspot"],
            key=lambda x: x["residual_err"],
            reverse=True,
        )
        impulsive = sorted(
            [r for r in focus_recs if "impulsive_high_voc" in r["motifs"]],
            key=lambda x: x["delta_win"],
            reverse=True,
        )
        magnets = sorted(
            [r for r in focus_recs if "beginner_magnet" in r["motifs"]],
            key=lambda x: x["skill_grad_played"],
        )

        my_accs = [r["lichess_acc"] for r in ply_records if r["is_focus"] and r["ply"] >= 4]
        mean_acc = round(float(np.mean(my_accs)), 1) if my_accs else 0.0
        mean_tension = round(float(np.mean([r["tension"] for r in focus_recs])), 2) if focus_recs else 0.0
        prem_liq = sum(1 for r in focus_recs if r["premature_liquidation"])
        highlights = compute_game_highlights(
            focus_recs=focus_recs,
            game=game,
            mean_acc=mean_acc,
            personal_blindspots_count=len(blindspots),
            mean_tension=mean_tension,
            premature_liquidations=prem_liq,
        )
        summary: dict[str, Any] = {
            "opening_name": game["opening_name"],
            "focus_result": game["focus_result"],
            "is_transient_afk": is_transient_game,
            "transient_reason": transient_reason,
            "mean_acc": mean_acc,
            "personal_blindspots_count": len(blindspots),
            "shared_traps_count": sum(1 for r in focus_recs if r["mistake_type"] == "shared_human_trap"),
            "engine_only_count": sum(1 for r in focus_recs if r["mistake_type"] == "engine_only_subtlety"),
            "mean_tension": mean_tension,
            "mean_fragility": round(float(np.mean([r["fragility"] for r in focus_recs])), 4) if focus_recs else 0.0,
            "mean_trap_posed": round(float(np.mean([r["trap_value"] for r in focus_recs])), 2) if focus_recs else 0.0,
            "premature_liquidations": prem_liq,
            "highlights_version": highlights["highlights_version"],
            "standout_moves": highlights["standout_moves"],
            "standout_count": highlights["standout_count"],
            "positive_counts": highlights["positive_counts"],
            "game_praises": highlights["game_praises"],
            "best_precision_streak": highlights["best_precision_streak"],
            "personal_blindspots": [
                {
                    "ply": r["ply"], "move": f"{r['move_number']}.{r['san']}", "best": r["sf_best_san"],
                    "delta_win": r["delta_win"], "expected_err": r["expected_human_err"],
                    "residual": r["residual_err"], "best_p": r["best_human_prob"],
                    "horizon": r["horizon_depth"], "fen": r["fen"],
                }
                for r in blindspots[:4]
            ],
            "impulsive_misses": [
                {
                    "ply": r["ply"], "move": f"{r['move_number']}.{r['san']}", "best": r["sf_best_san"],
                    "think_s": r["think_time"], "clk_left_s": r["clk_before"],
                    "voc": r["voc"], "delta_win": r["delta_win"],
                }
                for r in impulsive[:3]
            ],
            "beginner_magnets": [
                {
                    "ply": r["ply"], "move": f"{r['move_number']}.{r['san']}", "best": r["sf_best_san"],
                    "p_900": round(r["_p900_played"], 2), "p_2500": round(r["_p2500_played"], 2),
                    "grad": r["skill_grad_played"], "delta_win": r["delta_win"],
                }
                for r in magnets[:3]
            ],
            "drift_windows": drift_windows[:3],
            "piece_shap": piece_shap,
            "resignation_audit": resignation_audit,
            "repertoire_deviation": repertoire_deviation,
            "elapsed_s": round(time.time() - t0, 2),
        }
        summary["coach_brief"] = build_deterministic_coach_brief(summary)

        # Persist plies, embeddings, summary, AND auto-extracted Personalized Puzzles!
        now_ms = int(time.time() * 1000)
        puzzles_created = 0
        settings = get_settings(get_current_db_path())
        extract_puzzles = settings.get("auto_extract_puzzles", "true") == "true"

        with db_write() as conn:
            conn.execute("DELETE FROM game_positions WHERE game_id = ?", (game_id,))
            for r in ply_records:
                conn.execute(
                    """
                    INSERT INTO game_positions(
                        game_id, ply, move_number, color, is_focus, fen, fen_key, san, uci,
                        sf_best_uci, sf_best_san, sf_best_cp, sf_best_win, played_win, delta_win,
                        lichess_acc, only_move_gap, sf_sharpness, gb_instability,
                        human_win_pct, human_engine_skew, policy_entropy,
                        played_human_prob, best_human_prob, expected_human_err, residual_err,
                        voc, trap_value, skill_grad_played, skill_grad_best, mistake_type,
                        motifs_json, think_time, clk_before, clk_frac, fragility, tension,
                        phase, phase_label, premature_liquidation, horizon_depth,
                        direction, piece_type, is_quiet_best, sf_multipv_json, maia_top_json,
                        maia_emb, struct_vec, bm25_tokens
                    ) VALUES (
                        ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
                    )
                    """,
                    (
                        game_id, r["ply"], r["move_number"], r["color"], r["is_focus"],
                        r["fen"], r["fen_key"], r["san"], r["uci"],
                        r["sf_best_uci"], r["sf_best_san"], r["sf_best_cp"], r["sf_best_win"],
                        r["played_win"], r["delta_win"], r["lichess_acc"], r["only_move_gap"],
                        r["sf_sharpness"], r["gb_instability"], r["human_win_pct"],
                        r["human_engine_skew"], r["policy_entropy"], r["played_human_prob"],
                        r["best_human_prob"], r["expected_human_err"], r["residual_err"],
                        r["voc"], r["trap_value"], r["skill_grad_played"], r["skill_grad_best"],
                        r["mistake_type"], json.dumps(r["motifs"]), r["think_time"],
                        r["clk_before"], r["clk_frac"], r["fragility"], r["tension"],
                        r["phase"], r["phase_label"], r["premature_liquidation"],
                        r["horizon_depth"], r["direction"], r["piece_type"], r["is_quiet_best"],
                        json.dumps(r["sf_multipv"]),
                        json.dumps(r["maia_top"]),
                        r["maia_emb"].astype(np.float32).tobytes(),
                        r["struct_vec"].astype(np.float32).tobytes(),
                        r["bm25_tokens"],
                    ),
                )

            # Personalized Puzzle Extraction (Nie et al. 2026 + Anti-Magnet + Resignation Rescue!)
            # Skip auto-extracting puzzles from abandoned / AFK-timeout games so we never overtrain on non-chess noise!
            if extract_puzzles and not (is_transient_game and transient_reason in ("abandoned_or_aborted", "afk_timeout")):
                # 1. Resignation Rescue Puzzle (highest emotional + pedagogical impact!)
                if resignation_audit and resignation_audit["is_premature"] and resignation_audit["best_uci"]:
                    cid = f"puz_resign_{game_id}"
                    cur = conn.execute(
                        """
                        INSERT OR IGNORE INTO training_cards(
                            id, card_type, game_id, game_url, ply, color, fen, fen_key,
                            solution_uci, solution_san, solution_line_json,
                            title, plan_note, refutation_note, game_anchor_note,
                            motifs_json, opening_family, priority_score, elo_threshold, due_at, created_at
                        ) VALUES (?, 'puzzle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            cid, game_id, game["url"], resignation_audit["ply"], focus_color,
                            resignation_audit["fen"], normalize_fen_key(resignation_audit["fen"]),
                            resignation_audit["best_uci"], resignation_audit["best_san"],
                            json.dumps(resignation_audit["pv_ucis"]),
                            f"Resignation Rescue — {game['opening_family']} (Move {resignation_audit['move_number']})",
                            f"You were NOT lost! Stockfish evaluated {resignation_audit['sf_cp']/100.0:+.2f} ({resignation_audit['sf_win']}%). Find the saving or winning strike.",
                            "Clicking resign here gave away real rating points. Always scan checks, captures, and counter-threats before resigning.",
                            f"From your game vs {game['black'] if focus_color=='white' else game['white']} — you resigned on this exact turn!",
                            json.dumps(["resignation_rescue", "personal_blindspot"]),
                            game["opening_family"], 95.0, max(1100, game["white_elo" if focus_color == "white" else "black_elo"]),
                            now_ms, now_ms,
                        ),
                    )
                    if cur.rowcount > 0:
                        puzzles_created += 1

                # 2. Top 2 Unique-Move Personal Blindspot / Beginner Magnet Puzzles from this game
                candidates = [
                    r for r in focus_recs
                    if r["delta_win"] >= 11.0
                    and (r["residual_err"] >= 6.0 or "beginner_magnet" in r["motifs"])
                    and (r["only_move_gap"] >= 8.0 or r["delta_win"] >= 22.0)
                    and r["best_human_prob"] >= 0.03
                ]
                candidates.sort(
                    key=lambda r: r["residual_err"] * (1.25 if "beginner_magnet" in r["motifs"] else 1.0) + 0.4 * r["only_move_gap"],
                    reverse=True,
                )
                for r in candidates[:2]:
                    cid = f"puz_{game_id}_{r['ply']}"
                    is_mag = "beginner_magnet" in r["motifs"]
                    opp_name = game["black"] if focus_color == "white" else game["white"]
                    geo = r.get("_best_geom") or classify_move_geometry(
                        r["_board"],
                        chess.Move.from_uci(r["sf_best_uci"]),
                        chess.WHITE if focus_color == "white" else chess.BLACK,
                    )
                    # Only append opening template boilerplate during the actual opening (ply < 14),
                    # never on Move-21 middlegame tactics!
                    op_plan = lookup_plan_for_opening(game["opening_name"], r["fen"]) if r["ply"] < 14 else ""

                    bmv_sol = chess.Move.from_uci(r["sf_best_uci"])
                    is_forcing_strike = r["_board"].gives_check(bmv_sol) or r["_board"].is_capture(bmv_sol)
                    if geo["is_defensive_save"] and is_forcing_strike:
                        plan_txt = f"Your {geo['saved_piece']} is under attack — look for a forcing counter-strike (checks, captures, or discovered attacks)!"
                    elif geo["is_defensive_save"] and geo["is_tactical_threat"]:
                        plan_txt = f"Your {geo['saved_piece']} is under attack! Find the active defensive move that neutralizes the threat with counter-pressure."
                    elif geo["is_defensive_save"]:
                        plan_txt = f"Your {geo['saved_piece']} is under attack — find the cleanest interposition, escape, or defense."
                    elif is_forcing_strike and geo["is_tactical_threat"]:
                        plan_txt = "Forcing tactical strike! Calculate checks, captures, and discovered attacks first."
                    elif geo["is_tactical_threat"]:
                        plan_txt = "Seize the initiative with an active tactical threat — scan checks, forks, pins, discovered attacks, and loose pieces."
                    elif geo["is_quiet"]:
                        plan_txt = f"Quiet positional/prophylactic move ({geo['piece_type']}) beats forcing play."
                    elif geo["direction"] == "backward":
                        plan_txt = "Look backward! A retreating move holds or wins the key square."
                    else:
                        plan_txt = "Forcing tactical sequence — calculate checks, captures, and direct threats first."
                    if op_plan:
                        plan_txt = f"{plan_txt} {op_plan}"

                    ref_txt = (
                        f"Your move {r['san']} dropped {r['delta_win']}% Win"
                        + (f" — a Beginner Magnet ({int(r['_p900_played']*100)}% of 900s play it vs {int(r['_p2500_played']*100)}% of 2500s)!" if is_mag else ".")
                        + (f" Refuted in {r['horizon_depth']} ply!" if r["horizon_depth"] and r["horizon_depth"] <= 2 else "")
                    )
                    anchor_txt = (
                        f"Move {r['move_number']} vs {opp_name} ({game['opening_family']}): "
                        + (f"you moved in {r['think_time']}s with {int(r['clk_before'])}s left (VOC {r['voc']}%)." if r["think_time"] is not None else f"find the move {int(r['best_human_prob']*100)}% of your peers spot.")
                    )
                    prio = round(min(100.0, r["residual_err"] + 0.5 * r["only_move_gap"] + (15.0 if is_mag else 0.0)), 1)
                    title_prefix = "Anti-Magnet Trap" if is_mag else ("Impulsive VOC Drill" if "impulsive_high_voc" in r["motifs"] else "Personal Blindspot")

                    cur = conn.execute(
                        """
                        INSERT OR IGNORE INTO training_cards(
                            id, card_type, game_id, game_url, ply, color, fen, fen_key,
                            solution_uci, solution_san, solution_line_json,
                            played_uci, played_san, refutation_line_json,
                            title, plan_note, refutation_note, game_anchor_note,
                            motifs_json, opening_family, priority_score, elo_threshold, due_at, created_at
                        ) VALUES (?, 'puzzle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            cid, game_id, game["url"], r["ply"], focus_color,
                            r["fen"], r["fen_key"], r["sf_best_uci"], r["sf_best_san"],
                            json.dumps(r["_pv_ucis"][:4]),
                            r["uci"], r["san"], json.dumps(r["_refutation_ucis"][:4]),
                            f"{title_prefix} — {game['opening_family']} (Move {r['move_number']})",
                            plan_txt, ref_txt, anchor_txt,
                            json.dumps(r["motifs"]), game["opening_family"], prio,
                            max(1000, min(2400, int(1900 - r["best_human_prob"] * 900))),
                            now_ms, now_ms,
                        ),
                    )
                    if cur.rowcount > 0:
                        puzzles_created += 1

                # Add at most one distinct Resist the Bait card per game.
                used_fens = {r["fen_key"] for r in candidates[:2]}
                bait_candidates = []
                for r in focus_recs:
                    lure = crossroads_move(r)
                    if lure and r["fen_key"] not in used_fens:
                        score = drill_score(r, lure)
                        if score:
                            bait_candidates.append((score, r, lure))
                if bait_candidates:
                    _, r, lure = max(bait_candidates, key=lambda item: item[0])
                    position = dict(r, game_id=game_id, game_url=game["url"], opening_family=game["opening_family"])
                    if save_bait_drill(conn, position, lure, now_ms):
                        puzzles_created += 1

            # If user deviated from a memorized Opening Repertoire card, pull it due NOW (Hours loop!)
            if repertoire_deviation:
                conn.execute(
                    "UPDATE training_cards SET due_at = ?, priority_score = priority_score + 15 WHERE id = ?",
                    (now_ms, repertoire_deviation["card_id"]),
                )
                conn.execute(
                    """
                    INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at)
                    VALUES('hours', 'repertoire_deviation', ?, ?, ?)
                    """,
                    (
                        f"Re-queued '{repertoire_deviation['repertoire_name']}' move {repertoire_deviation['move_number']} ({repertoire_deviation['book_san']}) after game deviation.",
                        json.dumps(repertoire_deviation),
                        now_ms,
                    ),
                )

            if puzzles_created > 0:
                conn.execute(
                    """
                    INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at)
                    VALUES('hours', 'post_game_puzzle_injection', ?, ?, ?)
                    """,
                    (
                        f"Extracted {puzzles_created} personalized drill(s) from game vs {game['black'] if focus_color=='white' else game['white']}.",
                        json.dumps({"game_id": game_id, "puzzles_created": puzzles_created}),
                        now_ms,
                    ),
                )

            summary["puzzles_extracted"] = puzzles_created
            conn.execute(
                """
                UPDATE games
                SET analysis_status = 'done', analyzed_at = ?, summary_json = ?
                WHERE id = ?
                """,
                (now_ms, json.dumps(summary), game_id),
            )

        return summary
    except Exception as exc:
        with db_write() as conn:
            conn.execute(
                "UPDATE games SET analysis_status = 'error', summary_json = ? WHERE id = ?",
                (json.dumps({"error": str(exc)}), game_id),
            )
        raise
