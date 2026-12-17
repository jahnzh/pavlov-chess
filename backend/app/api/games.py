from __future__ import annotations

import asyncio
import json
from typing import Any

import chess
from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from app.analysis.coach import build_deterministic_coach_brief
from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService
from app.config import STOCKFISH_MAIN_DEPTH
from app.db.database import cache_get_json, cache_put_json, db_read, db_write
from app.db.seed import normalize_fen_key
from app.services.similarity import find_similar_positions
from app.services.sync_service import import_pgn_bulk
from app.services.worker import worker

router = APIRouter(prefix="/api/games", tags=["games"])


def _read_summary(raw: str | None) -> dict[str, Any]:
    """Refresh saved template wording without rerunning engines or replacing AI notes."""
    summary = json.loads(raw or "{}")
    if (summary.get("coach_brief") or {}).get("source") == "deterministic_grounded":
        summary["coach_brief"] = build_deterministic_coach_brief(summary)
    return summary


class PgnImportReq(BaseModel):
    pgn: str
    focus_player: str = ""
    auto_analyze: bool = True


class FenReq(BaseModel):
    fen: str
    mode: str = "hybrid"
    limit: int = 8
    exclude_game_id: str = ""


class BatchAnalyzeReq(BaseModel):
    limit: int = 10


@router.get("")
def list_games(
    search: str = "",
    source: str = "",
    color: str = "",
    result: str = "",
    opening: str = "",
    analysis_status: str = "",
    fen: str = "",
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    clauses = ["1=1"]
    params: list[Any] = []

    if search.strip():
        s = f"%{search.strip()}%"
        clauses.append("(g.white LIKE ? OR g.black LIKE ? OR g.opening_name LIKE ? OR g.eco LIKE ?)")
        params.extend([s, s, s, s])
    if source:
        clauses.append("g.source = ?")
        params.append(source)
    if color in ("white", "black"):
        clauses.append("g.focus_color = ?")
        params.append(color)
    if result in ("win", "loss", "draw"):
        clauses.append("g.focus_result = ?")
        params.append(result)
    if opening.strip():
        clauses.append("g.opening_family LIKE ?")
        params.append(f"%{opening.strip()}%")
    if analysis_status:
        clauses.append("g.analysis_status = ?")
        params.append(analysis_status)

    join_sql = ""
    if fen.strip():
        fkey = normalize_fen_key(fen.strip())
        join_sql = "JOIN game_positions gp_f ON gp_f.game_id = g.id"
        clauses.append("gp_f.fen_key = ?")
        params.append(fkey)

    where_sql = " AND ".join(clauses)
    with db_read() as conn:
        total = conn.execute(f"SELECT COUNT(DISTINCT g.id) FROM games g {join_sql} WHERE {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT DISTINCT g.id, g.source, g.url, g.white, g.black, g.white_elo, g.black_elo,
                   g.focus_player, g.focus_color, g.result, g.focus_result, g.status,
                   g.time_control, g.speed, g.eco, g.opening_name, g.opening_family,
                   g.played_at, g.plies_count, g.rating_diff, g.analysis_status,
                   g.briefing_seen, g.summary_json
            FROM games g {join_sql}
            WHERE {where_sql}
            ORDER BY g.played_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    items = []
    for r in rows:
        d = dict(r)
        summ = _read_summary(d.pop("summary_json"))
        d["mean_acc"] = summ.get("mean_acc")
        d["blindspots_count"] = summ.get("personal_blindspots_count", 0)
        d["headline"] = (summ.get("coach_brief") or {}).get("headline", "")
        d["has_resignation_alert"] = bool((summ.get("resignation_audit") or {}).get("is_premature"))
        d["puzzles_extracted"] = summ.get("puzzles_extracted", 0)
        items.append(d)

    return {"total": total, "games": items}


_GREAT_MOTIFS = {
    "deep_think_payoff",
    "master_instinct",
    "pressure_setter",
    "quiet_gem",
    "fortress_defense",
}


def _classify_ply_kind(p: dict[str, Any]) -> str | None:
    """Mirror frontend classifyPlyRecord() 1-for-1 for consistent game-level move tallies."""
    uci = p.get("uci") or ""
    if len(uci) < 4:
        return None
    ply = int(p.get("ply") or 0)
    if ply < 4:
        return "book"
    sf_best_uci = p.get("sf_best_uci") or ""
    if not sf_best_uci:
        return None
    raw_motifs = p.get("motifs_json")
    if isinstance(raw_motifs, str):
        try:
            motifs = json.loads(raw_motifs) or []
        except Exception:
            motifs = []
    elif isinstance(raw_motifs, list):
        motifs = raw_motifs
    else:
        motifs = []
    motif_set = set(motifs)
    delta_win = float(p.get("delta_win") or 0.0)
    only_move_gap = float(p.get("only_move_gap") or 0.0)
    mistake_type = p.get("mistake_type") or "none"

    if "peer_outperformer" in motif_set or "clutch_only_move" in motif_set:
        return "brilliant"
    if (motif_set & _GREAT_MOTIFS) or (only_move_gap >= 10.0 and delta_win < 1.5):
        return "great"
    if mistake_type == "personal_blindspot" or delta_win >= 17.0:
        return "blunder"
    if delta_win >= 10.0 and only_move_gap >= 12.0:
        return "miss"
    if delta_win >= 9.0:
        return "mistake"
    if mistake_type in ("shared_human_trap", "mild_personal_leak") or delta_win >= 4.5:
        return "inaccuracy"
    if uci == sf_best_uci or delta_win < 0.8:
        return "best"
    if delta_win < 2.2:
        return "excellent"
    return "good"


def _tally_focus_move_counts(plies: list[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {
        "brilliant": 0,
        "great": 0,
        "best": 0,
        "excellent": 0,
        "good": 0,
        "book": 0,
        "inaccuracy": 0,
        "mistake": 0,
        "miss": 0,
        "blunder": 0,
    }
    for p in plies:
        if not p.get("is_focus"):
            continue
        kind = _classify_ply_kind(p)
        if kind and kind in counts:
            counts[kind] += 1
    return counts


@router.get("/briefings")
def get_post_game_briefings(limit: int = 8) -> dict[str, Any]:
    """Zero-Touch Post-Game Briefing Inbox: newly auto-analyzed games waiting for review."""
    with db_read() as conn:
        rows = conn.execute(
            """
            SELECT id, source, url, white, black, white_elo, black_elo, focus_color,
                   focus_result, opening_name, opening_family, time_control, played_at,
                   analyzed_at, briefing_seen, summary_json
            FROM games
            WHERE source != 'master' AND analysis_status = 'done'
            ORDER BY played_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        pending_count = conn.execute("SELECT COUNT(*) FROM games WHERE analysis_status IN ('pending', 'running')").fetchone()[0]

        game_ids = [r["id"] for r in rows]
        pos_by_game: dict[str, list[dict[str, Any]]] = {}
        if game_ids:
            placeholders = ",".join("?" for _ in game_ids)
            pos_rows = conn.execute(
                f"""
                SELECT game_id, ply, move_number, color, is_focus, fen, san, uci,
                       sf_best_uci, sf_best_san, sf_best_win, played_win, delta_win,
                       only_move_gap, mistake_type, motifs_json
                FROM game_positions
                WHERE game_id IN ({placeholders})
                ORDER BY game_id, ply ASC
                """,
                game_ids,
            ).fetchall()
            for pr in pos_rows:
                pos_by_game.setdefault(pr["game_id"], []).append(dict(pr))

    briefings = []
    for r in rows:
        d = dict(r)
        summ = _read_summary(d.pop("summary_json"))
        d["summary"] = summ
        focus_col = d.get("focus_color") or "white"
        plies = pos_by_game.get(d["id"], [])
        ply_lookup = {p["ply"]: p for p in plies}
        d["move_counts"] = _tally_focus_move_counts(plies)

        # Compact focus-player win% sparkline (up to 28 points)
        curve_full: list[float] = []
        for p in plies:
            w = float(p["sf_best_win"] if p["sf_best_win"] is not None else 50.0)
            focus_w = w if p["color"] == focus_col else (100.0 - w)
            curve_full.append(round(max(0.0, min(100.0, focus_w)), 1))
        if plies:
            last_p = plies[-1]
            lw = float(last_p["played_win"] if last_p["played_win"] is not None else 50.0)
            curve_full.append(round(max(0.0, min(100.0, lw if last_p["color"] == focus_col else (100.0 - lw))), 1))

        if len(curve_full) > 28:
            step = (len(curve_full) - 1) / 27.0
            d["win_curve"] = [curve_full[round(i * step)] for i in range(28)]
        else:
            d["win_curve"] = curve_full

        # Board-first Spotlight position (top personal blindspot, else top standout move, else biggest swing)
        spotlight = None
        top_bs = (summ.get("personal_blindspots") or [None])[0]
        top_st = (summ.get("standout_moves") or [None])[0]

        if top_bs and isinstance(top_bs.get("ply"), int) and top_bs["ply"] in ply_lookup:
            p = ply_lookup[top_bs["ply"]]
            spotlight = {
                "kind": "blindspot",
                "ply": p["ply"],
                "move_number": p["move_number"],
                "color": p["color"],
                "fen": p["fen"],
                "san": p["san"],
                "uci": p["uci"],
                "best_san": p["sf_best_san"],
                "best_uci": p["sf_best_uci"],
                "delta_win": round(float(p["delta_win"] or 0.0), 1),
                "sf_best_win": round(float(p["sf_best_win"] or 50.0), 1),
                "played_win": round(float(p["played_win"] or 50.0), 1),
                "label": "Key Turning Point",
                "symbol": "??",
            }
        elif top_st and isinstance(top_st.get("ply"), int) and top_st["ply"] in ply_lookup:
            p = ply_lookup[top_st["ply"]]
            spotlight = {
                "kind": "standout",
                "ply": p["ply"],
                "move_number": p["move_number"],
                "color": p["color"],
                "fen": p["fen"],
                "san": p["san"],
                "uci": p["uci"],
                "best_san": p["sf_best_san"],
                "best_uci": p["sf_best_uci"],
                "delta_win": round(float(p["delta_win"] or 0.0), 1),
                "sf_best_win": round(float(p["sf_best_win"] or 50.0), 1),
                "played_win": round(float(p["played_win"] or 50.0), 1),
                "label": top_st.get("label") or "Standout Move",
                "symbol": top_st.get("symbol") or "!",
            }
        elif plies:
            focus_plies = [p for p in plies if p.get("is_focus")] or plies
            p = max(focus_plies, key=lambda x: abs(float(x.get("delta_win") or 0.0)))
            spotlight = {
                "kind": "moment",
                "ply": p["ply"],
                "move_number": p["move_number"],
                "color": p["color"],
                "fen": p["fen"],
                "san": p["san"],
                "uci": p["uci"],
                "best_san": p["sf_best_san"],
                "best_uci": p["sf_best_uci"],
                "delta_win": round(float(p["delta_win"] or 0.0), 1),
                "sf_best_win": round(float(p["sf_best_win"] or 50.0), 1),
                "played_win": round(float(p["played_win"] or 50.0), 1),
                "label": "Key Moment",
                "symbol": "",
            }
        d["spotlight"] = spotlight
        briefings.append(d)
    return {
        "briefings": briefings,
        "unseen_count": sum(1 for b in briefings if not b["briefing_seen"]),
        "pending_analysis_count": pending_count,
        "currently_analyzing": worker.current_analyzing_game_id,
    }


@router.post("/briefings/mark-all-seen")
def mark_all_briefings_seen() -> dict[str, Any]:
    with db_write() as conn:
        conn.execute("UPDATE games SET briefing_seen = 1 WHERE source != 'master' AND analysis_status = 'done' AND briefing_seen = 0")
    return {"ok": True}


@router.post("/{game_id}/seen")
def mark_briefing_seen(game_id: str) -> dict[str, Any]:
    with db_write() as conn:
        conn.execute("UPDATE games SET briefing_seen = 1 WHERE id = ?", (game_id,))
    return {"ok": True}


@router.get("/{game_id}")
def get_game_detail(game_id: str) -> dict[str, Any]:
    with db_read() as conn:
        row = conn.execute("SELECT * FROM games WHERE id = ?", (game_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Game not found")
        game = dict(row)
        pos_rows = conn.execute(
            """
            SELECT ply, move_number, color, is_focus, fen, san, uci,
                   sf_best_uci, sf_best_san, sf_best_cp, sf_best_win, played_win, delta_win,
                   lichess_acc, only_move_gap, sf_sharpness, gb_instability,
                   human_win_pct, human_engine_skew, policy_entropy,
                   played_human_prob, best_human_prob, expected_human_err, residual_err,
                   voc, trap_value, skill_grad_played, skill_grad_best, mistake_type,
                   motifs_json, think_time, clk_before, clk_frac, fragility, tension,
                   phase, phase_label, premature_liquidation, horizon_depth,
                   direction, piece_type, is_quiet_best, sf_multipv_json, maia_top_json
            FROM game_positions
            WHERE game_id = ?
            ORDER BY ply ASC
            """,
            (game_id,),
        ).fetchall()

    game["summary"] = _read_summary(game.pop("summary_json"))
    game["clocks"] = json.loads(game.pop("clocks_json") or "[]")
    sf_svc = StockfishService.get()
    plies = []
    for pr in pos_rows:
        p = dict(pr)
        p["motifs"] = json.loads(p.pop("motifs_json") or "[]")
        p["maia_top"] = json.loads(p.pop("maia_top_json") or "[]")
        sf_mpv = json.loads(p.pop("sf_multipv_json") or "[]")
        p["sf_multipv"] = sf_mpv
        if sf_mpv and int(p.get("ply") or 0) >= 4:
            try:
                sf_svc.seed_multipv(chess.Board(p["fen"]), sf_mpv, STOCKFISH_MAIN_DEPTH)
            except Exception:
                pass
        plies.append(p)
    game["plies"] = plies
    return game


@router.post("/{game_id}/analyze")
def queue_game_analysis(game_id: str) -> dict[str, Any]:
    with db_write() as conn:
        cur = conn.execute(
            "UPDATE games SET analysis_status = 'pending', briefing_seen = 0 WHERE id = ?",
            (game_id,),
        )
        if cur.rowcount == 0:
            raise HTTPException(404, "Game not found")
    worker.trigger_analysis_wakeup()
    return {"ok": True, "game_id": game_id, "status": "pending"}


@router.post("/analyze-batch")
def queue_batch_analysis(req: BatchAnalyzeReq) -> dict[str, Any]:
    with db_write() as conn:
        rows = conn.execute(
            """
            SELECT id FROM games
            WHERE source != 'master' AND analysis_status IN ('indexed', 'error')
            ORDER BY played_at DESC
            LIMIT ?
            """,
            (max(1, min(30, req.limit)),),
        ).fetchall()
        ids = [r["id"] for r in rows]
        for gid in ids:
            conn.execute("UPDATE games SET analysis_status = 'pending' WHERE id = ?", (gid,))
    if ids:
        worker.trigger_analysis_wakeup()
    return {"queued": len(ids), "game_ids": ids}


@router.post("/import-pgn")
def import_pgn(req: PgnImportReq) -> dict[str, Any]:
    res = import_pgn_bulk(req.pgn, focus_player=req.focus_player, auto_analyze=req.auto_analyze)
    if res["imported"] > 0 and req.auto_analyze:
        worker.trigger_analysis_wakeup()
    return res


@router.post("/import-pgn-file")
async def import_pgn_file(
    file: UploadFile = File(...),
    focus_player: str = Form(""),
    auto_analyze: bool = Form(True),
) -> dict[str, Any]:
    text = (await file.read()).decode("utf-8", errors="ignore")
    res = import_pgn_bulk(text, focus_player=focus_player, auto_analyze=auto_analyze)
    if res["imported"] > 0 and auto_analyze:
        worker.trigger_analysis_wakeup()
    return res


@router.get("/{game_id}/export-pgn")
def export_pgn(game_id: str) -> PlainTextResponse:
    with db_read() as conn:
        row = conn.execute("SELECT pgn FROM games WHERE id = ?", (game_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Game not found")
    return PlainTextResponse(row["pgn"], media_type="application/x-chess-pgn")


@router.post("/piece-shap")
def compute_live_piece_shap(req: FenReq) -> dict[str, Any]:
    try:
        bd = chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")
    sf = StockfishService.get()
    return {"fen": req.fen, "pieces": sf.compute_piece_shap(bd, depth=10)}


@router.post("/similar")
def search_similar_positions(req: FenReq) -> dict[str, Any]:
    try:
        chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")
    return find_similar_positions(req.fen, mode=req.mode, limit=req.limit, exclude_game_id=req.exclude_game_id)


def _hydrate_eval_fen_from_existing(bd: chess.Board, fen4: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None, str]:
    """
    Reuse already-computed Stockfish + Maia results for `fen4` (catching transpositions,
    analyzed game plies, saved Coach dossiers/variations, and parent Stockfish PV continuations!).
    """
    sf_svc = StockfishService.get()
    sf_out: dict[str, Any] | None = None
    maia_out: dict[str, Any] | None = None
    source = "computed"

    # 1. Check in-memory Stockfish transposition + PV-child cache (0ms!)
    q_hit = sf_svc.lookup_cached_quick(bd, min_depth=10)
    if q_hit is not None:
        sf_out = q_hit[0]
        source = "pv_reuse"

    # 2. Check existing SQLite `game_positions` (indexed by fen_key) & Coach variation caches
    try:
        with db_read() as conn:
            # 2a. Analyzed game position hit
            gp = conn.execute(
                """
                SELECT gp.ply, gp.sf_best_uci, gp.sf_best_san, gp.sf_best_cp, gp.sf_best_win,
                       gp.sf_multipv_json, gp.human_win_pct, gp.policy_entropy, gp.maia_top_json
                FROM game_positions gp
                JOIN games g ON g.id = gp.game_id
                WHERE gp.fen_key = ?
                  AND g.analysis_status = 'done'
                  AND (
                      (gp.maia_top_json IS NOT NULL AND gp.maia_top_json != '[]' AND gp.maia_top_json != '')
                      OR (gp.sf_multipv_json IS NOT NULL AND gp.sf_multipv_json != '[]' AND gp.sf_multipv_json != '')
                  )
                ORDER BY
                    (CASE WHEN gp.sf_multipv_json IS NOT NULL AND gp.sf_multipv_json != '[]' AND gp.sf_multipv_json != '' THEN 0 ELSE 1 END),
                    (CASE WHEN gp.ply >= 4 THEN 0 ELSE 1 END),
                    g.played_at DESC
                LIMIT 1
                """,
                (fen4,),
            ).fetchone()
            if gp:
                mpv_raw = json.loads(gp["sf_multipv_json"] or "[]")
                if isinstance(mpv_raw, list) and mpv_raw and int(gp["ply"] or 0) >= 4:
                    sf_svc.seed_multipv(bd, mpv_raw, STOCKFISH_MAIN_DEPTH)
                    if sf_out is None:
                        q2 = sf_svc.lookup_cached_quick(bd, min_depth=9)
                        if q2 is not None:
                            sf_out = q2[0]
                            source = "game_analysis"
                elif sf_out is None and int(gp["ply"] or 0) >= 4 and gp["sf_best_uci"]:
                    sf_out = {
                        "cp_stm": round(float(gp["sf_best_cp"] or 0.0), 1),
                        "win_stm": round(float(gp["sf_best_win"] if gp["sf_best_win"] is not None else 50.0), 2),
                        "best_uci": str(gp["sf_best_uci"]),
                        "best_san": str(gp["sf_best_san"] or gp["sf_best_uci"]),
                        "pv_ucis": [str(gp["sf_best_uci"])],
                    }
                    source = "game_analysis"

                maia_raw = json.loads(gp["maia_top_json"] or "[]")
                if isinstance(maia_raw, list) and maia_raw:
                    maia_out = {
                        "human_win_pct": round(float(gp["human_win_pct"] if gp["human_win_pct"] is not None else 50.0), 1),
                        "policy_entropy": round(float(gp["policy_entropy"] or 0.0), 3),
                        "top_moves": maia_raw[:5],
                    }
                    if source == "computed":
                        source = "game_analysis"

            # 2b. Saved AI Coach dossier or variation cache hit (`{fen4}|elo:*`, `sfvar|{fen4}`, `maiavar|{fen4}|elo:*`)
            if sf_out is None or maia_out is None:
                drow = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key LIKE ? ORDER BY updated_at DESC LIMIT 1",
                    (f"{fen4}|elo:%",),
                ).fetchone()
                if drow and drow["payload_json"]:
                    dos = json.loads(drow["payload_json"])
                    if isinstance(dos, dict):
                        sf_d = dos.get("stockfish")
                        if sf_out is None and isinstance(sf_d, dict) and sf_d.get("lines"):
                            sf_svc.seed_multipv(bd, sf_d["lines"], int(sf_d.get("depth", 12)))
                            q3 = sf_svc.lookup_cached_quick(bd, min_depth=9)
                            if q3 is not None:
                                sf_out = q3[0]
                                source = "coach_dossier"
                        m_d = dos.get("maia")
                        if maia_out is None and isinstance(m_d, dict) and m_d.get("top_human_moves"):
                            maia_out = {
                                "human_win_pct": round(float(m_d.get("human_win_pct_stm", 50.0)), 1),
                                "policy_entropy": 0.0,
                                "top_moves": [
                                    {"uci": m["uci"], "san": m["san"], "prob": float(m.get("probability", 0.0))}
                                    for m in m_d["top_human_moves"][:5]
                                    if isinstance(m, dict) and m.get("uci")
                                ],
                            }
                            if source == "computed":
                                source = "coach_dossier"

            if sf_out is None:
                srow = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                    (f"sfvar|{fen4}",),
                ).fetchone()
                if srow and srow["payload_json"]:
                    sd = json.loads(srow["payload_json"])
                    if isinstance(sd, dict) and sd.get("lines"):
                        sf_svc.seed_multipv(bd, sd["lines"], int(sd.get("depth", 12)))
                        q4 = sf_svc.lookup_cached_quick(bd, min_depth=9)
                        if q4 is not None:
                            sf_out = q4[0]
                            source = "coach_variation"

            if maia_out is None:
                mrow = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key LIKE ? ORDER BY updated_at DESC LIMIT 1",
                    (f"maiavar|{fen4}|elo:%",),
                ).fetchone()
                if mrow and mrow["payload_json"]:
                    md = json.loads(mrow["payload_json"])
                    if isinstance(md, dict) and md.get("top_human_moves"):
                        maia_out = {
                            "human_win_pct": round(float(md.get("human_win_pct_stm", 50.0)), 1),
                            "policy_entropy": 0.0,
                            "top_moves": [
                                {"uci": m["uci"], "san": m["san"], "prob": float(m.get("probability", 0.0))}
                                for m in md["top_human_moves"][:5]
                                if isinstance(m, dict) and m.get("uci")
                            ],
                        }
    except Exception:
        pass

    return sf_out, maia_out, source


@router.post("/eval-fen")
async def eval_live_fen(req: FenReq) -> dict[str, Any]:
    try:
        bd = chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")

    if bd.is_game_over():
        cp = -1000.0 if bd.is_checkmate() else 0.0
        win = 0.0 if bd.is_checkmate() else 50.0
        return {
            "fen": req.fen,
            "cached": True,
            "source": "terminal",
            "stockfish": {"cp_stm": cp, "win_stm": win, "best_uci": "", "best_san": "", "pv_ucis": []},
            "maia": {"human_win_pct": win, "policy_entropy": 0.0, "top_moves": []},
        }

    fen4 = " ".join(bd.fen().split()[:4])
    cache_key = f"evalfen_v1|{fen4}"
    cached = await asyncio.to_thread(cache_get_json, cache_key)
    if isinstance(cached, dict):
        # Also warm Stockfish PV-child cache from the cached PV so stepping forward is instant!
        sf_c = cached.get("stockfish")
        if isinstance(sf_c, dict) and sf_c.get("pv_ucis"):
            StockfishService.get()._seed_pv_chain(bd, sf_c["pv_ucis"], float(sf_c.get("cp_stm", 0.0)), 12, is_best_line=True)
        return {**cached, "fen": req.fen, "cached": True, "source": "cache"}

    sf_reused, maia_reused, source = await asyncio.to_thread(_hydrate_eval_fen_from_existing, bd, fen4)

    def _run_sf() -> dict[str, Any]:
        return StockfishService.get().quick_eval(bd, depth=12, min_cached_depth=10)

    def _run_maia() -> dict[str, Any]:
        m = Maia3Service.get().analyze_game_positions([bd], 1600, 1600, include_skill_gradient=False)[0]
        return {
            "human_win_pct": m["human_win_pct"],
            "policy_entropy": m["policy_entropy"],
            "top_moves": m["top_moves"][:5],
        }

    sf_task = asyncio.to_thread(_run_sf) if sf_reused is None else None
    maia_task = asyncio.to_thread(_run_maia) if maia_reused is None else None

    if sf_task and maia_task:
        sf, maia = await asyncio.gather(sf_task, maia_task)
    elif sf_task:
        sf, maia = await sf_task, maia_reused
    elif maia_task:
        sf, maia = sf_reused, await maia_task
    else:
        sf, maia = sf_reused, maia_reused

    res = {
        "fen": req.fen,
        "cached": sf_reused is not None and maia_reused is not None,
        "source": source,
        "sf_reused": sf_reused is not None,
        "maia_reused": maia_reused is not None,
        "stockfish": sf,
        "maia": maia,
    }
    await asyncio.to_thread(cache_put_json, cache_key, res)
    return res
