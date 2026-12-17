from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import time
from typing import Any

import chess
from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel

from app.db.database import db_read, db_write, get_settings, update_settings
from app.db.puzzle_bank import (
    PAVLOV_MOTIF_TO_LICHESS,
    THEME_LABELS,
    import_lichess_csv_lines,
    pb_read,
    stream_download_lichess_puzzles,
)
from app.db.seed import normalize_fen_key

router = APIRouter(prefix="/api/puzzles", tags=["puzzles"])


class PuzzleAttemptReq(BaseModel):
    solved: bool
    time_ms: int = 0


class ImportLichessReq(BaseModel):
    max_puzzles: int = 12000
    min_rating: int = 800
    max_rating: int = 2500
    min_popularity: int = 75
    theme_filter: str = ""


def _resolve_theme(raw: str) -> str:
    t = (raw or "").strip()
    if not t or t.lower() == "all":
        return ""
    if t in THEME_LABELS:
        return t
    return PAVLOV_MOTIF_TO_LICHESS.get(t.lower(), t)


def _format_puzzle(row: dict[str, Any]) -> dict[str, Any]:
    moves = (row["moves"] or "").strip().split()
    setup_uci = moves[0] if moves else ""
    solution_ucis = moves[1:] if len(moves) > 1 else []
    bd = chess.Board(row["fen"])
    setup_san = ""
    if setup_uci:
        mv = chess.Move.from_uci(setup_uci)
        if mv in bd.legal_moves:
            setup_san = bd.san(mv)
            bd.push(mv)
    fen_after = bd.fen()
    player_color = "white" if bd.turn == chess.WHITE else "black"
    themes = [t for t in (row["themes"] or "").split() if t]
    return {
        "id": row["id"],
        "fen": row["fen"],
        "fen_after_setup": fen_after,
        "setup_uci": setup_uci,
        "setup_san": setup_san,
        "solution_ucis": solution_ucis,
        "player_color": player_color,
        "rating": row["rating"],
        "popularity": row["popularity"],
        "themes": themes,
        "theme_labels": [THEME_LABELS.get(t, t) for t in themes],
        "opening_tags": row["opening_tags"] or "",
        "game_url": row["game_url"] or "",
    }


def _get_user_puzzle_rating() -> int:
    s = get_settings()
    try:
        return int(float(s.get("puzzle_bank_rating", 1500)))
    except Exception:
        return 1500


@router.get("/stats")
def get_puzzle_bank_stats() -> dict[str, Any]:
    with pb_read() as conn:
        total = conn.execute("SELECT COUNT(*) FROM puzzle_bank").fetchone()[0]
        theme_rows = conn.execute(
            """
            SELECT theme, COUNT(*) AS cnt
            FROM puzzle_themes
            GROUP BY theme
            ORDER BY cnt DESC
            LIMIT 40
            """
        ).fetchall()
        buckets = conn.execute(
            """
            SELECT (rating / 200) * 200 AS bucket, COUNT(*) AS cnt
            FROM puzzle_bank
            GROUP BY bucket
            ORDER BY bucket ASC
            """
        ).fetchall()

    with db_read() as uconn:
        att = uconn.execute(
            "SELECT COUNT(*) AS n, SUM(solved) AS s FROM puzzle_bank_attempts"
        ).fetchone()
        attempted = int(att["n"] or 0)
        solved = int(att["s"] or 0)

    user_rating = _get_user_puzzle_rating()
    themes_out = [
        {
            "theme": r["theme"],
            "label": THEME_LABELS.get(r["theme"], r["theme"]),
            "count": int(r["cnt"]),
        }
        for r in theme_rows
    ]
    return {
        "total_puzzles": int(total),
        "themes": themes_out,
        "rating_buckets": [{"min_rating": int(b["bucket"]), "count": int(b["cnt"])} for b in buckets],
        "user_rating": user_rating,
        "attempted_count": attempted,
        "solved_count": solved,
        "accuracy_pct": round(solved / attempted * 100.0, 1) if attempted else 0.0,
    }


@router.get("/next")
def get_next_puzzles(
    theme: str = "",
    min_rating: int | None = None,
    max_rating: int | None = None,
    auto_match: bool = True,
    unsolved_only: bool = True,
    count: int = 1,
) -> dict[str, Any]:
    resolved_theme = _resolve_theme(theme)
    user_rating = _get_user_puzzle_rating()
    if min_rating is None and max_rating is None and auto_match:
        lo = max(600, user_rating - 175)
        hi = min(2800, user_rating + 175)
    else:
        lo = min_rating if min_rating is not None else 600
        hi = max_rating if max_rating is not None else 2800

    limit_n = max(1, min(15, count))
    solved_ids: set[str] = set()
    if unsolved_only:
        with db_read() as uconn:
            solved_ids = {
                r["puzzle_id"]
                for r in uconn.execute(
                    "SELECT DISTINCT puzzle_id FROM puzzle_bank_attempts WHERE solved = 1"
                ).fetchall()
            }

    def _query(r_lo: int, r_hi: int, th: str) -> list[dict[str, Any]]:
        with pb_read() as conn:
            if th:
                rows = conn.execute(
                    """
                    SELECT pb.*
                    FROM puzzle_themes pt
                    JOIN puzzle_bank pb ON pb.id = pt.puzzle_id
                    WHERE pt.theme = ? AND pt.rating BETWEEN ? AND ?
                    ORDER BY RANDOM()
                    LIMIT ?
                    """,
                    (th, r_lo, r_hi, limit_n + 25),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT *
                    FROM puzzle_bank
                    WHERE rating BETWEEN ? AND ?
                    ORDER BY RANDOM()
                    LIMIT ?
                    """,
                    (r_lo, r_hi, limit_n + 25),
                ).fetchall()
        out = [dict(r) for r in rows if r["id"] not in solved_ids]
        if not out and rows:
            out = [dict(r) for r in rows]
        return out[:limit_n]

    picked = _query(lo, hi, resolved_theme)
    # Widen rating band gracefully if small bank has few matches in exact window
    if not picked and resolved_theme:
        picked = _query(400, 3000, resolved_theme)
    if not picked:
        picked = _query(400, 3000, "")

    formatted = []
    for row in picked:
        try:
            formatted.append(_format_puzzle(row))
        except Exception:
            continue

    return {
        "puzzles": formatted,
        "resolved_theme": resolved_theme,
        "user_rating": user_rating,
        "rating_window": [lo, hi],
    }


@router.post("/{puzzle_id}/attempt")
def record_puzzle_attempt(puzzle_id: str, req: PuzzleAttemptReq) -> dict[str, Any]:
    with pb_read() as conn:
        row = conn.execute("SELECT id, rating, themes FROM puzzle_bank WHERE id = ?", (puzzle_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Puzzle not found")

    p_rating = int(row["rating"])
    old_rating = _get_user_puzzle_rating()
    expected = 1.0 / (1.0 + math.pow(10.0, (p_rating - old_rating) / 400.0))
    score = 1.0 if req.solved else 0.0
    delta = int(round(24.0 * (score - expected)))
    if req.solved and delta < 1:
        delta = 1
    if not req.solved and delta > -1:
        delta = -1
    new_rating = max(600, min(2800, old_rating + delta))
    now_ms = int(time.time() * 1000)

    with db_write() as uconn:
        uconn.execute(
            """
            INSERT INTO puzzle_bank_attempts(puzzle_id, solved, rating_before, rating_after, puzzle_rating, time_ms, themes, attempted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (puzzle_id, 1 if req.solved else 0, old_rating, new_rating, p_rating, max(0, req.time_ms), row["themes"], now_ms),
        )
    update_settings({"puzzle_bank_rating": str(new_rating)})

    return {
        "puzzle_id": puzzle_id,
        "solved": req.solved,
        "rating_before": old_rating,
        "new_rating": new_rating,
        "rating_delta": new_rating - old_rating,
    }


@router.post("/{puzzle_id}/add-to-fsrs")
def add_bank_puzzle_to_fsrs(puzzle_id: str) -> dict[str, Any]:
    with pb_read() as conn:
        row = conn.execute("SELECT * FROM puzzle_bank WHERE id = ?", (puzzle_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Puzzle not found")

    fmt = _format_puzzle(dict(row))
    if not fmt["solution_ucis"]:
        raise HTTPException(400, "Puzzle has no solution moves")

    bd = chess.Board(fmt["fen_after_setup"])
    sol_uci = fmt["solution_ucis"][0]
    sol_san = bd.san(chess.Move.from_uci(sol_uci))
    fkey = normalize_fen_key(fmt["fen_after_setup"])
    now_ms = int(time.time() * 1000)
    cid = f"pzl_bank_{hashlib.sha1(puzzle_id.encode()).hexdigest()[:10]}"
    primary_theme = fmt["theme_labels"][0] if fmt["theme_labels"] else "Tactic"
    title = f"Lichess Bank ({fmt['rating']}) — {primary_theme}"
    plan_note = f"Motifs: {', '.join(fmt['theme_labels'][:4])}. Find the winning tactic ({sol_san})."

    with db_write() as uconn:
        uconn.execute(
            """
            INSERT OR REPLACE INTO training_cards(
                id, card_type, repertoire_id, game_id, game_url, ply, color, fen, fen_key,
                setup_moves_json, parent_fen_key, solution_uci, solution_san, solution_line_json,
                title, plan_note, motifs_json, opening_family, priority_score, elo_threshold,
                due_at, created_at
            ) VALUES (?, 'puzzle', '', '', ?, 0, ?, ?, ?, '[]', '', ?, ?, ?, ?, ?, ?, '', 70.0, ?, ?, ?)
            """,
            (
                cid,
                fmt["game_url"],
                fmt["player_color"],
                fmt["fen_after_setup"],
                fkey,
                sol_uci,
                sol_san,
                json.dumps(fmt["solution_ucis"]),
                title,
                plan_note,
                json.dumps(fmt["themes"][:5]),
                fmt["rating"],
                now_ms,
                now_ms,
            ),
        )
    return {"card_id": cid, "title": title, "solution_san": sol_san}


@router.post("/import-lichess")
async def import_from_lichess(req: ImportLichessReq) -> dict[str, Any]:
    max_p = max(100, min(100000, int(req.max_puzzles)))
    try:
        res = await asyncio.to_thread(
            stream_download_lichess_puzzles,
            max_p,
            max(400, req.min_rating),
            min(3200, req.max_rating),
            max(-100, min(100, req.min_popularity)),
            _resolve_theme(req.theme_filter),
        )
        return {"ok": True, **res}
    except Exception as exc:
        raise HTTPException(502, f"Lichess puzzle stream import failed: {exc}")


@router.post("/import-csv")
async def import_from_csv(
    file: UploadFile = File(...),
    max_puzzles: int = 25000,
    min_popularity: int = 40,
) -> dict[str, Any]:
    raw = await file.read()
    text = raw.decode("utf-8", errors="ignore")
    res = await asyncio.to_thread(
        import_lichess_csv_lines,
        io.StringIO(text),
        400,
        3200,
        min_popularity,
        max(100, min(100000, max_puzzles)),
        "",
    )
    return {"ok": True, **res}
