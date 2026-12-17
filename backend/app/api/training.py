from __future__ import annotations

import hashlib
import io
import json
import time
from typing import Any, Literal

import chess
import chess.pgn
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.analysis.crossroads import MIN_GAP, crossroads_move, drill_score, save_bait_drill
from app.analysis.move_explainer import explain_move_concretely
from app.db.database import db_read, db_write
from app.db.research_db import get_roi_motif_boosts
from app.db.seed import lookup_plan_for_opening, normalize_fen_key
from app.services.achievements import evaluate_achievements, mark_achievements_seen
from app.services.fsrs import record_card_review, select_adaptive_pedagogy

router = APIRouter(prefix="/api/training", tags=["training"])


class ReviewSubmitReq(BaseModel):
    card_id: str
    correct: bool
    rating: int = 3  # 1=Again, 2=Hard, 3=Good, 4=Easy
    response_ms: int = 4000
    confidence: str = "normal"  # sure | normal | guess
    framing_arm: str = "plan"
    scaffolding_level: str = "faded"
    is_cold_probe: bool = True
    sensory_arm: str = "harmonic_combo"
    sensory_intensity: float = 0.65
    inter_trial_ms: int = 0
    hints_used: int = 0
    revealed: bool = False
    away_ms: int = 0
    was_afk: bool = False


class CreateRepertoireReq(BaseModel):
    name: str
    color: str  # white | black
    description: str = ""
    opening_family: str = ""
    pgn: str = ""


class AddRepertoireCardReq(BaseModel):
    fen: str
    solution_uci: str
    setup_moves: list[str] = []
    plan_note: str = ""
    refutation_note: str = ""
    title: str = ""


class PuzzleFromGameReq(BaseModel):
    game_id: str
    ply: int
    mode: Literal["puzzle", "bait"] = "puzzle"


class ExplainMoveReq(BaseModel):
    fen: str
    move_uci: str
    played_uci: str = ""


class ProfileUpdateReq(BaseModel):
    motivation_mode: str | None = None
    sound_enabled: bool | None = None
    haptics_enabled: bool | None = None
    board_theme: str | None = None
    weekly_goal_days: int | None = None
    sensory_policy: str | None = None
    sensory_intensity_cap: float | None = None


def _hydrate_card(c: dict[str, Any], profile: dict[str, Any]) -> dict[str, Any]:
    out = dict(c)
    out["setup_moves"] = json.loads(out.pop("setup_moves_json") or "[]")
    out["solution_line"] = json.loads(out.pop("solution_line_json") or "[]")
    out["refutation_line"] = json.loads(out.pop("refutation_line_json") or "[]")
    out["motifs"] = json.loads(out.pop("motifs_json") or "[]")
    out["pedagogy"] = select_adaptive_pedagogy(out, profile)
    return out


@router.get("/queue")
def get_training_queue(
    card_type: str = Query("all"),  # all | puzzle | opening
    repertoire_id: str = "",
    include_upcoming: bool = False,
    limit: int = Query(25, ge=1, le=60),
) -> dict[str, Any]:
    """
    Returns adaptive FSRS queue with:
      - Strict due-card scheduling by default (plus 15-min intraday learning/relearning cards)
      - Optional explicit finite Practice-Ahead pass (`include_upcoming=true`)
      - Interleaving across distinct opening families/puzzles (unless brand-new miniblock!)
      - Sibling dispersal for routine reviews (Wozniak Rule 11)
      - Live Expertise-Reversal scaffolding + Thompson-Sampling framing per card!
    """
    now_ms = int(time.time() * 1000)
    learn_ahead_ms = now_ms + 15 * 60 * 1000
    due_cond = "(due_at <= ? OR (state IN ('learning', 'relearning') AND due_at <= ?))"

    base_clauses = ["1=1"]
    base_params: list[Any] = []
    if card_type == "bait":
        base_clauses.append("card_type = 'puzzle' AND motifs_json LIKE '%\"resist_the_bait\"%'")
    elif card_type in ("puzzle", "opening"):
        base_clauses.append("card_type = ?")
        base_params.append(card_type)
    if repertoire_id:
        base_clauses.append("repertoire_id = ?")
        base_params.append(repertoire_id)

    base_where = " AND ".join(base_clauses)
    clauses = list(base_clauses)
    params = list(base_params)
    if not include_upcoming:
        clauses.append(due_cond)
        params.extend([now_ms, learn_ahead_ms])

    where_sql = " AND ".join(clauses)
    with db_read() as conn:
        prof = dict(conn.execute("SELECT * FROM learner_profile WHERE id = 1").fetchone())
        rows = [
            dict(r)
            for r in conn.execute(
                f"""
                SELECT * FROM training_cards
                WHERE {where_sql}
                ORDER BY
                    CASE WHEN {due_cond} THEN 0 ELSE 1 END ASC,
                    priority_score DESC,
                    due_at ASC
                LIMIT ?
                """,
                [*params, now_ms, learn_ahead_ms, limit * 2],
            ).fetchall()
        ]
        due_puzzles = conn.execute(
            f"SELECT COUNT(*) FROM training_cards WHERE card_type='puzzle' AND {due_cond}",
            (now_ms, learn_ahead_ms),
        ).fetchone()[0]
        due_openings = conn.execute(
            f"SELECT COUNT(*) FROM training_cards WHERE card_type='opening' AND {due_cond}",
            (now_ms, learn_ahead_ms),
        ).fetchone()[0]
        due_bait = conn.execute(
            f"SELECT COUNT(*) FROM training_cards WHERE card_type='puzzle' AND motifs_json LIKE '%\"resist_the_bait\"%' AND {due_cond}",
            (now_ms, learn_ahead_ms),
        ).fetchone()[0]
        total_puzzles = conn.execute("SELECT COUNT(*) FROM training_cards WHERE card_type='puzzle'").fetchone()[0]
        total_openings = conn.execute("SELECT COUNT(*) FROM training_cards WHERE card_type='opening'").fetchone()[0]
        total_bait = conn.execute(
            "SELECT COUNT(*) FROM training_cards WHERE card_type='puzzle' AND motifs_json LIKE '%\"resist_the_bait\"%'"
        ).fetchone()[0]
        total_cards = total_puzzles + total_openings
        deck_total = conn.execute(f"SELECT COUNT(*) FROM training_cards WHERE {base_where}", base_params).fetchone()[0]
        deck_due = conn.execute(
            f"SELECT COUNT(*) FROM training_cards WHERE {base_where} AND {due_cond}",
            [*base_params, now_ms, learn_ahead_ms],
        ).fetchone()[0]
        next_due_row = conn.execute(
            f"SELECT MIN(due_at) as nxt FROM training_cards WHERE {base_where} AND due_at > ?",
            [*base_params, now_ms],
        ).fetchone()
        next_due_at = int(next_due_row["nxt"]) if next_due_row and next_due_row["nxt"] is not None else None
        roi_boosts = get_roi_motif_boosts(conn)

    # Apply research-backed Elo-ROI priority boosts to cards targeting the user's top rating-band deficits
    if roi_boosts and rows:
        def _roi_key(c: dict[str, Any]) -> tuple[int, float, int]:
            is_due_now = 0 if (c["due_at"] <= now_ms or (c["state"] in ("learning", "relearning") and c["due_at"] <= learn_ahead_ms)) else 1
            base_p = float(c.get("priority_score") or 50.0)
            mult = 1.0
            try:
                motifs = json.loads(c.get("motifs_json") or "[]")
            except Exception:
                motifs = []
            for m in motifs:
                if m in roi_boosts:
                    mult = max(mult, roi_boosts[m])
            if c.get("card_type") == "opening" and "opening_deviation" in roi_boosts:
                mult = max(mult, roi_boosts["opening_deviation"])
            return (is_due_now, -(base_p * mult), int(c["due_at"]))

        rows.sort(key=_roi_key)

    # Blocked-to-Interleaved scheduling (Carvalho & Goldstone 2015; Yan et al. 2017):
    # Keep brand-new opening cards (reps==0) in short 2-card miniblocks, interleave mature cards!
    new_cards = [r for r in rows if r["reps"] == 0]
    mature_cards = [r for r in rows if r["reps"] > 0]

    # Interleave mature cards so consecutive items don't share the exact same parent_fen_key
    interleaved: list[dict[str, Any]] = []
    remaining = list(mature_cards)
    last_parent = ""
    while remaining and len(interleaved) < limit:
        pick_i = 0
        for idx, cand in enumerate(remaining):
            if not last_parent or cand.get("parent_fen_key") != last_parent:
                pick_i = idx
                break
        chosen = remaining.pop(pick_i)
        last_parent = chosen.get("parent_fen_key") or chosen.get("opening_family") or ""
        interleaved.append(chosen)

    # Blend: up to 35% new (miniblocked) + 65% interleaved reviews (aiming at ~85% success rate!)
    ordered: list[dict[str, Any]] = []
    if interleaved and new_cards:
        ni, mi = 0, 0
        while len(ordered) < limit and (ni < len(new_cards) or mi < len(interleaved)):
            for _ in range(2):
                if mi < len(interleaved) and len(ordered) < limit:
                    ordered.append(interleaved[mi]); mi += 1
            if ni < len(new_cards) and len(ordered) < limit:
                ordered.append(new_cards[ni]); ni += 1
    else:
        ordered = (new_cards + interleaved)[:limit]

    hydrated_cards = []
    for c in ordered:
        hc = _hydrate_card(c, prof)
        hc["is_due"] = bool(
            int(c.get("due_at") or 0) <= now_ms
            or (c.get("state") in ("learning", "relearning") and int(c.get("due_at") or 0) <= learn_ahead_ms)
        )
        hydrated_cards.append(hc)

    return {
        "cards": hydrated_cards,
        "is_practice_ahead": bool(include_upcoming),
        "counts": {
            "due_puzzles": due_puzzles,
            "due_openings": due_openings,
            "due_bait": due_bait,
            "due_total": due_puzzles + due_openings,
            "total_puzzles": total_puzzles,
            "total_openings": total_openings,
            "total_bait": total_bait,
            "total_cards": total_cards,
            "deck_total": deck_total,
            "deck_due": deck_due,
            "next_due_at": next_due_at,
        },
        "profile": {
            "motivation_mode": prof["motivation_mode"],
            "rolling_outcomes": json.loads(prof["recent_outcomes_json"] or "[]"),
            "mastery_xp": prof["mastery_xp"],
            "weekly_goal_days": prof["weekly_goal_days"],
            "active_days": json.loads(prof["active_days_json"] or "[]"),
            "streak_shields": prof["streak_shields"],
        },
    }


@router.post("/review")
def submit_review(req: ReviewSubmitReq) -> dict[str, Any]:
    try:
        res = record_card_review(
            card_id=req.card_id,
            correct=req.correct,
            rating=max(1, min(4, req.rating)),
            response_ms=max(0, req.response_ms),
            confidence=req.confidence,
            framing_arm=req.framing_arm,
            scaffolding_level=req.scaffolding_level,
            is_cold_probe=req.is_cold_probe,
            sensory_arm=req.sensory_arm,
            sensory_intensity=max(0.25, min(1.0, req.sensory_intensity)),
            inter_trial_ms=max(0, req.inter_trial_ms),
            hints_used=max(0, req.hints_used),
            revealed=req.revealed,
            away_ms=max(0, req.away_ms),
            was_afk=req.was_afk,
        )
        try:
            ach = evaluate_achievements()
            res["newly_unlocked_achievements"] = ach.get("newly_unlocked", [])
        except Exception:
            res["newly_unlocked_achievements"] = []
        return res
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.get("/achievements")
def get_achievements() -> dict[str, Any]:
    return evaluate_achievements()


@router.post("/achievements/mark-seen")
def mark_all_achievements_seen() -> dict[str, Any]:
    mark_achievements_seen()
    return {"ok": True}


@router.get("/repertoires")
def list_repertoires() -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    with db_read() as conn:
        reps = [dict(r) for r in conn.execute("SELECT * FROM repertoires ORDER BY created_at DESC").fetchall()]
        for rep in reps:
            cards = [
                dict(c)
                for c in conn.execute(
                    "SELECT id, title, fen, solution_san, state, stability, reps, due_at, opp_frequency, plan_note FROM training_cards WHERE repertoire_id = ? ORDER BY priority_score DESC",
                    (rep["id"],),
                ).fetchall()
            ]
            rep["card_count"] = len(cards)
            rep["due_count"] = sum(1 for c in cards if c["due_at"] <= now_ms)
            rep["mastered_count"] = sum(1 for c in cards if c["stability"] >= 5.0)
            rep["mastery_pct"] = round(rep["mastered_count"] / max(1, len(cards)) * 100.0, 0) if cards else 0
            rep["cards"] = cards
    return {"repertoires": reps}


def _extract_pgn_tree_cards(
    pgn_text: str,
    rep_id: str,
    color: str,
    opening_family: str,
) -> list[dict[str, Any]]:
    """Walks a branching PGN study/repertoire (including RAV variations & comments!) into FSRS DAG cards."""
    stream = io.StringIO(pgn_text)
    target_turn = chess.WHITE if color == "white" else chess.BLACK
    cards: list[dict[str, Any]] = []
    seen_fens: set[str] = set()
    now_ms = int(time.time() * 1000)

    def walk(node: chess.pgn.GameNode, board: chess.Board, setup: list[str], parent_fkey: str) -> None:
        fan = len(node.variations)
        for var in node.variations:
            mv = var.move
            if board.turn == target_turn:
                fen = board.fen()
                fkey = normalize_fen_key(fen)
                if fkey not in seen_fens:
                    seen_fens.add(fkey)
                    san = board.san(mv)
                    comment = (var.comment or "").strip()
                    plan_txt = comment or lookup_plan_for_opening(opening_family, fen)
                    cid = f"op_{rep_id}_{hashlib.sha1(fkey.encode()).hexdigest()[:10]}"
                    cards.append({
                        "id": cid, "repertoire_id": rep_id, "color": color,
                        "fen": fen, "fen_key": fkey,
                        "setup_moves_json": json.dumps(setup),
                        "parent_fen_key": parent_fkey,
                        "solution_uci": mv.uci(), "solution_san": san,
                        "solution_line_json": json.dumps([mv.uci()]),
                        "title": f"{opening_family or 'Repertoire'} — Move {board.fullmove_number}",
                        "plan_note": plan_txt,
                        "refutation_note": "",
                        "game_anchor_note": "",
                        "opening_family": opening_family,
                        "fan_count": max(1, fan),
                        "due_at": now_ms, "created_at": now_ms,
                    })
                next_parent = fkey
            else:
                next_parent = parent_fkey
            b2 = board.copy(stack=False)
            b2.push(mv)
            walk(var, b2, setup + [mv.uci()], next_parent)

    while True:
        pg = chess.pgn.read_game(stream)
        if pg is None:
            break
        walk(pg, pg.board(), [], "")
    return cards


@router.post("/repertoires")
def create_repertoire(req: CreateRepertoireReq) -> dict[str, Any]:
    if req.color not in ("white", "black"):
        raise HTTPException(400, "color must be 'white' or 'black'")
    now_ms = int(time.time() * 1000)
    rep_id = f"rep_{hashlib.sha1(f'{req.name}:{now_ms}'.encode()).hexdigest()[:10]}"
    cards = _extract_pgn_tree_cards(req.pgn, rep_id, req.color, req.opening_family or req.name) if req.pgn.strip() else []

    with db_write() as conn:
        conn.execute(
            """
            INSERT INTO repertoires(id, name, color, description, opening_family, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (rep_id, req.name.strip(), req.color, req.description, req.opening_family or req.name.strip(), "pgn" if cards else "custom", now_ms),
        )
        for c in cards:
            conn.execute(
                """
                INSERT OR IGNORE INTO training_cards(
                    id, card_type, repertoire_id, color, fen, fen_key, setup_moves_json,
                    parent_fen_key, solution_uci, solution_san, solution_line_json,
                    title, plan_note, refutation_note, game_anchor_note,
                    motifs_json, opening_family, fan_count, priority_score, due_at, created_at
                ) VALUES (?, 'opening', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '["repertoire"]', ?, ?, 40.0, ?, ?)
                """,
                (
                    c["id"], rep_id, c["color"], c["fen"], c["fen_key"], c["setup_moves_json"],
                    c["parent_fen_key"], c["solution_uci"], c["solution_san"], c["solution_line_json"],
                    c["title"], c["plan_note"], c["refutation_note"], c["game_anchor_note"],
                    c["opening_family"], c["fan_count"], c["due_at"], c["created_at"],
                ),
            )
    return {"id": rep_id, "name": req.name, "cards_created": len(cards)}


@router.post("/repertoires/{rep_id}/cards")
def add_card_to_repertoire(rep_id: str, req: AddRepertoireCardReq) -> dict[str, Any]:
    with db_read() as conn:
        rep = conn.execute("SELECT * FROM repertoires WHERE id = ?", (rep_id,)).fetchone()
    if not rep:
        raise HTTPException(404, "Repertoire not found")
    bd = chess.Board(req.fen)
    mv = chess.Move.from_uci(req.solution_uci)
    if mv not in bd.legal_moves:
        raise HTTPException(400, "Illegal move for FEN")
    san = bd.san(mv)
    fkey = normalize_fen_key(req.fen)
    now_ms = int(time.time() * 1000)
    cid = f"op_{rep_id}_{hashlib.sha1(fkey.encode()).hexdigest()[:10]}"
    title = req.title.strip() or f"{rep['name']} — Move {bd.fullmove_number}"
    plan_txt = req.plan_note.strip() or lookup_plan_for_opening(rep["opening_family"], req.fen)

    with db_write() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO training_cards(
                id, card_type, repertoire_id, color, fen, fen_key, setup_moves_json,
                solution_uci, solution_san, solution_line_json,
                title, plan_note, refutation_note, motifs_json, opening_family,
                priority_score, due_at, created_at
            ) VALUES (?, 'opening', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '["repertoire"]', ?, 55.0, ?, ?)
            """,
            (
                cid, rep_id, rep["color"], req.fen, fkey, json.dumps(req.setup_moves),
                req.solution_uci, san, json.dumps([req.solution_uci]),
                title, plan_txt, req.refutation_note, rep["opening_family"], now_ms, now_ms,
            ),
        )
    return {"id": cid, "solution_san": san}


@router.delete("/repertoires/{rep_id}")
def delete_repertoire(rep_id: str) -> dict[str, Any]:
    with db_write() as conn:
        conn.execute("DELETE FROM training_cards WHERE repertoire_id = ?", (rep_id,))
        conn.execute("DELETE FROM repertoires WHERE id = ?", (rep_id,))
    return {"ok": True}


class ImportRepPgnReq(BaseModel):
    pgn: str


class CoverageReq(BaseModel):
    source: str = "personal"  # personal | lichess | masters
    min_freq: float = 0.08
    max_depth: int = 10


@router.get("/repertoires/{rep_id}/tree")
def get_repertoire_tree(rep_id: str) -> dict[str, Any]:
    from app.services.repertoire_tree import build_repertoire_tree

    try:
        return build_repertoire_tree(rep_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/repertoires/{rep_id}/import-pgn")
def import_repertoire_pgn(rep_id: str, req: ImportRepPgnReq) -> dict[str, Any]:
    from app.services.repertoire_tree import import_pgn_into_repertoire

    if not req.pgn.strip():
        raise HTTPException(400, "PGN text is empty")
    try:
        return import_pgn_into_repertoire(rep_id, req.pgn)
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.get("/repertoires/{rep_id}/export-pgn")
def export_repertoire_as_pgn(rep_id: str) -> dict[str, Any]:
    from app.services.repertoire_tree import export_repertoire_pgn

    try:
        return {"pgn": export_repertoire_pgn(rep_id)}
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/repertoires/{rep_id}/coverage")
async def get_repertoire_coverage(rep_id: str, req: CoverageReq) -> dict[str, Any]:
    from app.services.repertoire_tree import analyze_repertoire_coverage

    if req.source not in ("personal", "lichess", "masters"):
        raise HTTPException(400, "source must be personal, lichess, or masters")
    try:
        return await analyze_repertoire_coverage(
            rep_id,
            source=req.source,
            min_freq=max(0.02, min(0.5, float(req.min_freq))),
            max_depth=max(4, min(16, int(req.max_depth))),
        )
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.delete("/cards/{card_id}")
def delete_card(card_id: str) -> dict[str, Any]:
    with db_write() as conn:
        conn.execute("DELETE FROM training_cards WHERE id = ?", (card_id,))
    return {"ok": True}


@router.post("/cards/from-game")
def create_puzzle_from_game_ply(req: PuzzleFromGameReq) -> dict[str, Any]:
    with db_read() as conn:
        pos = conn.execute(
            """
            SELECT gp.*, g.url as game_url, g.opening_family, g.opening_name
            FROM game_positions gp JOIN games g ON g.id = gp.game_id
            WHERE gp.game_id = ? AND gp.ply = ?
            """,
            (req.game_id, req.ply),
        ).fetchone()
    if not pos:
        raise HTTPException(404, "Position not found")
    p = dict(pos)
    sol_uci = p["sf_best_uci"] or p["uci"]
    sol_san = p["sf_best_san"] or p["san"]
    now_ms = int(time.time() * 1000)

    if req.mode == "bait":
        lure = crossroads_move(p)
        if not lure:
            raise HTTPException(400, "This position has no qualifying Maia alternative.")
        with db_write() as conn:
            created = save_bait_drill(conn, p, lure, now_ms)
        return {"id": f"bait_{req.game_id}_{req.ply}", "solution_san": sol_san, "mode": "bait", "created": created}

    cid = f"puz_{req.game_id}_{req.ply}"
    title = f"Custom Drill — {p['opening_family']} (Move {p['move_number']})"
    plan_note = lookup_plan_for_opening(p["opening_name"], p["fen"])
    ref_note = f"Your move {p['san']} dropped {p['delta_win']}% Win — find the concrete improvement."
    anchor_note = f"Move {p['move_number']} in {p['white']} vs {p['black']}."
    motifs_json_str = p["motifs_json"] or "[]"
    with db_write() as conn:
        conn.execute(
            """
            INSERT OR IGNORE INTO training_cards(
                id, card_type, game_id, game_url, ply, color, fen, fen_key,
                solution_uci, solution_san, solution_line_json, played_uci, played_san,
                title, plan_note, refutation_note, game_anchor_note, motifs_json,
                opening_family, priority_score, due_at, created_at
            ) VALUES (?, 'puzzle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 84.0, ?, ?)
            """,
            (
                cid, req.game_id, p["game_url"], req.ply, p["color"],
                p["fen"], p["fen_key"], sol_uci, sol_san, json.dumps([sol_uci]),
                p["uci"], p["san"],
                title, plan_note, ref_note, anchor_note, motifs_json_str,
                p["opening_family"], now_ms, now_ms,
            ),
        )
    return {"id": cid, "solution_san": sol_san, "mode": "puzzle"}


@router.post("/generate-bait-drills")
def generate_resist_the_bait_drills(max_drills: int = Query(8, ge=1, le=20)) -> dict[str, Any]:
    """
    Scan already-analyzed games for high-VOC Engine vs Human Crossroads positions
    and generate 'Resist the Bait' inhibitory-control drills immediately (zero re-analysis!).
    """
    now_ms = int(time.time() * 1000)
    with db_read() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT gp.*, g.url as game_url, g.opening_family
                FROM game_positions gp
                JOIN games g ON g.id = gp.game_id
                WHERE g.source != 'master'
                  AND g.analysis_status = 'done'
                  AND gp.is_focus = 1
                  AND gp.ply >= 6
                  AND gp.voc >= ?
                  AND gp.only_move_gap >= 6.0
                  AND gp.best_human_prob >= 0.03
                  AND gp.sf_best_uci != ''
                ORDER BY gp.voc DESC
                LIMIT 120
                """, (MIN_GAP,)
            ).fetchall()
        ]
        existing_fens = {
            r["fen_key"]
            for r in conn.execute(
                "SELECT fen_key FROM training_cards WHERE motifs_json LIKE '%\"resist_the_bait\"%'"
            ).fetchall()
        }

    picked: list[tuple[dict[str, Any], dict[str, Any], float]] = []
    seen_fens = set(existing_fens)
    seen_games: dict[str, int] = {}

    for p in rows:
        fkey = p["fen_key"]
        if fkey in seen_fens:
            continue
        lure = crossroads_move(p)
        if lure:
            score = drill_score(p, lure)
            if score:
                picked.append((p, lure, score))

    picked.sort(key=lambda x: x[2], reverse=True)
    created = 0
    with db_write() as conn:
        for p, lure, _ in picked:
            if p["fen_key"] in seen_fens or seen_games.get(p["game_id"], 0) >= 2:
                continue
            if save_bait_drill(conn, p, lure, now_ms):
                seen_fens.add(p["fen_key"])
                seen_games[p["game_id"]] = seen_games.get(p["game_id"], 0) + 1
                created += 1
                if created >= max_drills:
                    break

    return {"created_cards": created, "candidates_scanned": len(rows)}


@router.post("/explain-move")
def explain_training_move(req: ExplainMoveReq) -> dict[str, Any]:
    """
    On-demand concrete 'Why this move?' board-grounded explainer:
    Returns direct threats (via null-move probe), interactive continuation PV steps,
    and Stockfish MultiPV × Maia-3 strong-human practical alternatives!
    """
    try:
        return explain_move_concretely(req.fen, req.move_uci, played_uci=req.played_uci)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.get("/profile")
def get_learner_profile() -> dict[str, Any]:
    from datetime import datetime, timezone
    from app.db.database import DEFAULT_SENSORY_BANDIT

    now_ms = int(time.time() * 1000)
    day_start_ms = int(datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)

    with db_read() as conn:
        p = dict(conn.execute("SELECT * FROM learner_profile WHERE id = 1").fetchone())
        rev_today = conn.execute(
            "SELECT COUNT(*) as n, COALESCE(SUM(correct), 0) as c FROM review_logs WHERE reviewed_at >= ?",
            (day_start_ms,),
        ).fetchone()
        rev_all = conn.execute(
            "SELECT COUNT(*) as n, COALESCE(SUM(correct), 0) as c, COALESCE(MAX(reviewed_at), 0) as last_at FROM review_logs"
        ).fetchone()
        card_stats = conn.execute(
            """
            SELECT
                COUNT(*) as total,
                SUM(CASE WHEN reps = 0 THEN 1 ELSE 0 END) as new_cnt,
                SUM(CASE WHEN reps > 0 AND stability < 5.0 THEN 1 ELSE 0 END) as learning_cnt,
                SUM(CASE WHEN stability >= 5.0 THEN 1 ELSE 0 END) as mastered_cnt,
                SUM(CASE WHEN card_type = 'puzzle' AND stability >= 5.0 THEN 1 ELSE 0 END) as puzzles_mastered,
                SUM(CASE WHEN card_type = 'opening' AND stability >= 5.0 THEN 1 ELSE 0 END) as openings_mastered
            FROM training_cards
            """
        ).fetchone()
        game_stats = conn.execute(
            """
            SELECT
                COUNT(*) as total,
                SUM(CASE WHEN analysis_status = 'done' THEN 1 ELSE 0 END) as analyzed,
                COALESCE(MAX(analyzed_at), 0) as last_an
            FROM games
            WHERE source != 'master'
            """
        ).fetchone()
        acc_cnt = conn.execute("SELECT COUNT(*) FROM sync_accounts").fetchone()[0]

    p["bandit"] = json.loads(p.pop("bandit_json") or "{}")
    raw_sb = json.loads(p.pop("sensory_bandit_json", "") or "{}")
    sb = {}
    for k, dv in DEFAULT_SENSORY_BANDIT.items():
        merged = dict(dv)
        if k in raw_sb and isinstance(raw_sb[k], dict):
            merged.update(raw_sb[k])
        sb[k] = merged
    p["sensory_bandit"] = sb
    p["sensory_policy"] = p.get("sensory_policy") or "auto"
    p["sensory_intensity_cap"] = float(p.get("sensory_intensity_cap") or 0.9)
    p["session_combo"] = int(p.get("session_combo") or 0)
    p["recent_outcomes"] = json.loads(p.pop("recent_outcomes_json") or "[]")
    p["recent_latencies"] = json.loads(p.pop("recent_latencies_json", "[]") or "[]")
    p["recent_inter_trial"] = json.loads(p.pop("recent_inter_trial_json", "[]") or "[]")
    p["active_days"] = json.loads(p.pop("active_days_json") or "[]")
    p["rolling_accuracy_pct"] = round(sum(p["recent_outcomes"]) / len(p["recent_outcomes"]) * 100.0, 1) if p["recent_outcomes"] else None
    best_s = max(sb.items(), key=lambda kv: kv[1]["alpha"] / max(0.01, kv[1]["alpha"] + kv[1]["beta"]))
    p["best_sensory_arm"] = best_s[0]
    p["best_sensory_label"] = best_s[1]["label"]

    last_saved_at = max(
        int(p.get("updated_at") or 0),
        int(rev_all["last_at"] or 0),
        int(game_stats["last_an"] or 0),
    ) or now_ms
    p["progress"] = {
        "reviews_today": int(rev_today["n"] or 0),
        "correct_today": int(rev_today["c"] or 0),
        "reviews_total": int(rev_all["n"] or 0),
        "correct_total": int(rev_all["c"] or 0),
        "cards_total": int(card_stats["total"] or 0),
        "cards_new": int(card_stats["new_cnt"] or 0),
        "cards_learning": int(card_stats["learning_cnt"] or 0),
        "cards_mastered": int(card_stats["mastered_cnt"] or 0),
        "puzzles_mastered": int(card_stats["puzzles_mastered"] or 0),
        "openings_mastered": int(card_stats["openings_mastered"] or 0),
        "games_total": int(game_stats["total"] or 0),
        "games_analyzed": int(game_stats["analyzed"] or 0),
        "accounts_connected": int(acc_cnt or 0),
        "last_saved_at": last_saved_at,
    }
    return p


@router.patch("/profile")
def update_learner_profile(req: ProfileUpdateReq) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    with db_write() as conn:
        if req.motivation_mode in ("achiever", "explorer", "quest", "zen"):
            conn.execute("UPDATE learner_profile SET motivation_mode = ?, updated_at = ? WHERE id = 1", (req.motivation_mode, now_ms))
            conn.execute(
                "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, created_at) VALUES('days', 'motivation_mode_changed', ?, ?)",
                (f"Switched adaptive motivation persona to '{req.motivation_mode}'.", now_ms),
            )
        if req.sensory_policy in ("auto", "tactile_zen", "harmonic_combo", "crisp_kinetic", "affirmative_glow"):
            conn.execute("UPDATE learner_profile SET sensory_policy = ?, updated_at = ? WHERE id = 1", (req.sensory_policy, now_ms))
            conn.execute(
                "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, created_at) VALUES('hours', 'sensory_policy_updated', ?, ?)",
                (f"Set sensory reward policy to '{req.sensory_policy}'.", now_ms),
            )
        if req.sensory_intensity_cap is not None:
            cap = round(max(0.25, min(1.0, float(req.sensory_intensity_cap))), 2)
            conn.execute("UPDATE learner_profile SET sensory_intensity_cap = ?, updated_at = ? WHERE id = 1", (cap, now_ms))
        if req.sound_enabled is not None:
            conn.execute("UPDATE learner_profile SET sound_enabled = ?, updated_at = ? WHERE id = 1", (1 if req.sound_enabled else 0, now_ms))
        if req.haptics_enabled is not None:
            conn.execute("UPDATE learner_profile SET haptics_enabled = ?, updated_at = ? WHERE id = 1", (1 if req.haptics_enabled else 0, now_ms))
        if req.board_theme in ("walnut", "sage", "slate"):
            conn.execute("UPDATE learner_profile SET board_theme = ?, updated_at = ? WHERE id = 1", (req.board_theme, now_ms))
        if req.weekly_goal_days is not None:
            conn.execute("UPDATE learner_profile SET weekly_goal_days = ?, updated_at = ? WHERE id = 1", (max(1, min(7, req.weekly_goal_days)), now_ms))
    return get_learner_profile()
