from __future__ import annotations

import hashlib
import time
from typing import Any

import chess
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pydantic import BaseModel

from app.config import BOOKS_DIR
from app.db.database import db_read, db_write
from app.db.seed import ECO_CATALOG
from app.services.opening_book import (
    compute_practical_opening_scores,
    compute_repertoire_leak_radar,
    explore_lichess_book,
    explore_personal_book,
    explore_polyglot_book,
    generate_repertoire_from_leaks,
)

router = APIRouter(prefix="/api/openings", tags=["openings"])


class PracticalScoreReq(BaseModel):
    fen: str = chess.STARTING_FEN
    moves: list[str] = []
    opp_elo: int = 1600


@router.get("/explore")
async def explore_opening(
    fen: str = Query(chess.STARTING_FEN),
    source: str = Query("personal"),  # personal | masters | lichess | polyglot
    color: str = Query(""),
    book_id: str = Query(""),
) -> dict[str, Any]:
    try:
        chess.Board(fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")

    if source == "personal":
        return explore_personal_book(fen, color_filter=color)
    if source in ("masters", "lichess"):
        return await explore_lichess_book(fen, db_type=source)
    if source == "polyglot":
        return explore_polyglot_book(fen, book_id=book_id)
    raise HTTPException(400, f"Unknown source '{source}'")


@router.post("/practical")
def practical_opening_scores(req: PracticalScoreReq) -> dict[str, Any]:
    try:
        if not chess.Board(req.fen).is_valid():
            raise ValueError("Illegal board position")
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")
    return compute_practical_opening_scores(req.fen, move_ucis=req.moves, opp_elo=req.opp_elo)


@router.get("/eco")
def get_eco_encyclopedia() -> dict[str, Any]:
    return {"openings": ECO_CATALOG}


@router.get("/leaks")
def get_repertoire_leaks(min_games: int = Query(3, ge=1, le=20)) -> dict[str, Any]:
    return compute_repertoire_leak_radar(min_games=min_games)


@router.post("/generate-leak-drills")
def build_leak_drills(max_leaks: int = Query(5, ge=1, le=10)) -> dict[str, Any]:
    return generate_repertoire_from_leaks(max_leaks=max_leaks)


@router.get("/books")
def list_polyglot_books() -> dict[str, Any]:
    with db_read() as conn:
        rows = [dict(r) for r in conn.execute("SELECT id, name, size_bytes, uploaded_at FROM polyglot_books ORDER BY uploaded_at DESC").fetchall()]
    return {"books": rows}


@router.post("/books/upload")
async def upload_polyglot_book(file: UploadFile = File(...)) -> dict[str, Any]:
    data = await file.read()
    if len(data) < 16 or len(data) % 16 != 0:
        raise HTTPException(400, "Invalid Polyglot .bin book (size must be a positive multiple of 16 bytes)")
    now_ms = int(time.time() * 1000)
    bid = f"book_{hashlib.sha1(data[:256] + str(now_ms).encode()).hexdigest()[:10]}"
    safe_name = (file.filename or "opening.bin").replace("/", "_")
    dest = BOOKS_DIR / f"{bid}_{safe_name}"
    dest.write_bytes(data)
    with db_write() as conn:
        conn.execute(
            "INSERT INTO polyglot_books(id, name, file_path, size_bytes, uploaded_at) VALUES (?, ?, ?, ?, ?)",
            (bid, safe_name, str(dest), len(data), now_ms),
        )
    return {"id": bid, "name": safe_name, "size_bytes": len(data)}
