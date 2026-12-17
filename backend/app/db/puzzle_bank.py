from __future__ import annotations

import csv
import io
import sqlite3
import subprocess
import threading
from contextlib import contextmanager
from typing import Any, Iterable, Iterator

import chess

from app.config import PUZZLE_BANK_DB_PATH

_PB_LOCK = threading.RLock()

THEME_LABELS: dict[str, str] = {
    "fork": "Fork",
    "pin": "Pin",
    "skewer": "Skewer",
    "discoveredAttack": "Discovered Attack",
    "doubleCheck": "Double Check",
    "backRankMate": "Back-Rank Mate",
    "mateIn1": "Mate in 1",
    "mateIn2": "Mate in 2",
    "mateIn3": "Mate in 3",
    "deflection": "Deflection",
    "attraction": "Attraction",
    "sacrifice": "Sacrifice",
    "hangingPiece": "Hanging Piece",
    "trappedPiece": "Trapped Piece",
    "quietMove": "Quiet Move",
    "clearance": "Clearance",
    "intermezzo": "Intermezzo / Zwischenzug",
    "xRayAttack": "X-Ray Attack",
    "smotheredMate": "Smothered Mate",
    "endgame": "Endgame",
    "promotion": "Promotion",
    "zugzwang": "Zugzwang",
    "kingsideAttack": "Kingside Attack",
    "queensideAttack": "Queenside Attack",
    "exposedKing": "Exposed King",
    "interference": "Interference",
    "defensiveMove": "Defensive Move",
    "crushing": "Crushing Tactic",
    "advantage": "Winning Advantage",
    "middlegame": "Middlegame",
    "opening": "Opening Tactic",
}

# Maps Pavlov's internal motif slugs to Lichess puzzle theme keys
PAVLOV_MOTIF_TO_LICHESS: dict[str, str] = {
    "fork": "fork",
    "pin": "pin",
    "skewer": "skewer",
    "discovered_attack": "discoveredAttack",
    "discovered": "discoveredAttack",
    "double_check": "doubleCheck",
    "back_rank": "backRankMate",
    "mate_in_1": "mateIn1",
    "mate_in_2": "mateIn2",
    "deflection": "deflection",
    "attraction": "attraction",
    "sacrifice": "sacrifice",
    "hanging_piece": "hangingPiece",
    "hanging": "hangingPiece",
    "trapped_piece": "trappedPiece",
    "quiet_move": "quietMove",
    "quiet": "quietMove",
    "clearance": "clearance",
    "intermezzo": "intermezzo",
    "xray": "xRayAttack",
    "smothered_mate": "smotheredMate",
    "endgame": "endgame",
    "promotion": "promotion",
    "king_safety": "exposedKing",
    "exposed_king": "exposedKing",
    "defensive": "defensiveMove",
    "missed_tactic": "crushing",
}

# Verified starter tactical puzzles (Lichess format: fen before opponent's setup move, moves = [setup_uci, player1, opp1, ...])
STARTER_PUZZLES: list[tuple[str, str, str, int, int, str]] = [
    # Back-rank mate / Mate in 1 & 2
    ("st_001", "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1", "g8f8 d1d8", 950, 95, "backRankMate mateIn1 endgame"),
    ("st_002", "r4rk1/5ppp/8/8/8/8/5PPP/3R1RK1 b - - 0 1", "f8e8 d1d8 e8d8 f1d1", 1250, 92, "backRankMate deflection endgame"),
    ("st_003", "5rk1/5ppp/8/8/8/2B5/5PPP/4R1K1 b - - 0 1", "f8c8 e1e8 c8e8", 1100, 88, "backRankMate sacrifice"),
    # Fork
    ("st_004", "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3", "g7g6 h5f3", 1050, 85, "opening advantage"),
    ("st_005", "r2qkb1r/ppp2ppp/2n2n2/3pp1N1/2B1P3/8/PPPP1PPP/RNBQK2R b KQkq - 1 5", "f6e4 g5f7 e8f7 d1f3", 1450, 92, "fork sacrifice opening"),
    ("st_006", "4k3/8/8/3n4/8/2N5/1R3PPP/6K1 b - - 0 1", "d5c3 b2b8 e8e7 b8b7", 1300, 88, "fork endgame"),
    ("st_007", "r1bq1rk1/ppp2ppp/2np1n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 b - - 0 6", "c8g4 h2h3 g4h5 g2g4", 1500, 86, "pin middlegame"),
    # Pin & Skewer
    ("st_008", "4r1k1/5ppp/8/8/2B5/8/5PPP/4R1K1 b - - 0 1", "e8e1 c4f1", 1150, 87, "pin defensiveMove endgame"),
    ("st_009", "6k1/5ppp/8/4q3/8/8/5PPP/3R2K1 b - - 0 1", "g8h8 d1d8 e5e8 d8e8", 1000, 94, "backRankMate pin mateIn2"),
    ("st_010", "r3k2r/ppp2ppp/2n5/3q4/3P4/8/PPP2PPP/R2QKB1R b KQkq - 0 10", "e8c8 d1g4 c8b8", 1350, 84, "middlegame advantage"),
    # Smothered mate & Kingside attack
    ("st_011", "r5rk/5Npp/8/8/8/8/5PPP/6K1 b - - 0 1", "h8g8 f7h6 g8h8", 1600, 95, "smotheredMate doubleCheck"),
    ("st_012", "5rk1/5ppp/8/6N1/8/1Q6/5PPP/6K1 b - - 0 1", "g8h8 g5f7 f8f7 b3f7", 1400, 91, "fork sacrifice kingsideAttack"),
    # Discovered attack & Deflection
    ("st_013", "r1b1k2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq - 4 4", "f6g4 e1g1", 1200, 85, "opening defensiveMove"),
    ("st_014", "3r2k1/5ppp/8/8/1b6/2N5/5PPP/3R2K1 b - - 0 1", "d8d1 c3d1", 1000, 90, "hangingPiece endgame"),
    # Promotion & Endgame
    ("st_015", "8/4P1k1/8/8/8/8/6K1/8 b - - 0 1", "g7f7 e7e8q", 900, 92, "promotion endgame"),
    ("st_016", "8/1P6/8/8/8/6k1/8/6K1 b - - 0 1", "g3f4 b7b8q", 850, 94, "promotion endgame"),
]


def _get_conn() -> sqlite3.Connection:
    PUZZLE_BANK_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(PUZZLE_BANK_DB_PATH), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


@contextmanager
def pb_read() -> Iterator[sqlite3.Connection]:
    conn = _get_conn()
    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def pb_write() -> Iterator[sqlite3.Connection]:
    with _PB_LOCK:
        conn = _get_conn()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def init_puzzle_bank_db() -> None:
    with pb_write() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS puzzle_bank (
                id TEXT PRIMARY KEY,
                fen TEXT NOT NULL,
                moves TEXT NOT NULL,
                rating INTEGER NOT NULL,
                popularity INTEGER DEFAULT 80,
                nb_plays INTEGER DEFAULT 100,
                themes TEXT NOT NULL,
                opening_tags TEXT DEFAULT '',
                game_url TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_pb_rating ON puzzle_bank(rating);
            CREATE INDEX IF NOT EXISTS idx_pb_pop ON puzzle_bank(popularity DESC);

            CREATE TABLE IF NOT EXISTS puzzle_themes (
                puzzle_id TEXT NOT NULL REFERENCES puzzle_bank(id) ON DELETE CASCADE,
                theme TEXT NOT NULL,
                rating INTEGER NOT NULL,
                PRIMARY KEY (puzzle_id, theme)
            );
            CREATE INDEX IF NOT EXISTS idx_pt_theme_rating ON puzzle_themes(theme, rating);
            """
        )
        cnt = conn.execute("SELECT COUNT(*) FROM puzzle_bank").fetchone()[0]
        if cnt == 0:
            _seed_starter_locked(conn)


def _validate_puzzle_moves(fen: str, moves_str: str) -> bool:
    parts = moves_str.strip().split()
    if len(parts) < 2:
        return False
    try:
        bd = chess.Board(fen)
        for u in parts:
            mv = chess.Move.from_uci(u)
            if mv not in bd.legal_moves:
                return False
            bd.push(mv)
        return True
    except Exception:
        return False


def _seed_starter_locked(conn: sqlite3.Connection) -> int:
    inserted = 0
    for pid, fen, moves, rating, pop, themes in STARTER_PUZZLES:
        if not _validate_puzzle_moves(fen, moves):
            continue
        conn.execute(
            """
            INSERT OR IGNORE INTO puzzle_bank(id, fen, moves, rating, popularity, nb_plays, themes, opening_tags, game_url)
            VALUES (?, ?, ?, ?, ?, 100, ?, '', '')
            """,
            (pid, fen, moves, rating, pop, themes),
        )
        for th in themes.split():
            conn.execute(
                "INSERT OR IGNORE INTO puzzle_themes(puzzle_id, theme, rating) VALUES (?, ?, ?)",
                (pid, th, rating),
            )
        inserted += 1
    return inserted


def import_lichess_csv_lines(
    lines: Iterable[str],
    min_rating: int = 700,
    max_rating: int = 2600,
    min_popularity: int = 50,
    max_puzzles: int = 15000,
    theme_filter: str = "",
) -> dict[str, Any]:
    """
    Import puzzles from Lichess CC0 CSV rows:
      PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags
    """
    reader = csv.reader(lines)
    theme_want = theme_filter.strip()
    pb_batch: list[tuple[Any, ...]] = []
    pt_batch: list[tuple[Any, ...]] = []
    imported = 0
    scanned = 0

    def flush(conn: sqlite3.Connection) -> None:
        if not pb_batch:
            return
        conn.executemany(
            """
            INSERT OR IGNORE INTO puzzle_bank(id, fen, moves, rating, popularity, nb_plays, themes, opening_tags, game_url)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            pb_batch,
        )
        conn.executemany(
            "INSERT OR IGNORE INTO puzzle_themes(puzzle_id, theme, rating) VALUES (?, ?, ?)",
            pt_batch,
        )
        pb_batch.clear()
        pt_batch.clear()

    with pb_write() as conn:
        for row in reader:
            if not row or len(row) < 8:
                continue
            if row[0] == "PuzzleId":
                continue
            scanned += 1
            try:
                pid = row[0].strip()
                fen = row[1].strip()
                moves = row[2].strip()
                rating = int(row[3])
                pop = int(row[5]) if row[5] else 0
                nb_plays = int(row[6]) if row[6] else 0
                themes = row[7].strip()
                game_url = row[8].strip() if len(row) > 8 else ""
                opening_tags = row[9].strip() if len(row) > 9 else ""
            except (ValueError, IndexError):
                continue

            if rating < min_rating or rating > max_rating:
                continue
            if pop < min_popularity:
                continue
            theme_list = [t for t in themes.split() if t]
            if theme_want and theme_want not in theme_list:
                continue
            if len(moves.split()) < 2:
                continue

            pb_batch.append((pid, fen, moves, rating, pop, nb_plays, themes, opening_tags, game_url))
            for th in theme_list:
                pt_batch.append((pid, th, rating))
            imported += 1

            if len(pb_batch) >= 1000:
                flush(conn)
            if imported >= max_puzzles:
                break

        flush(conn)
        total = conn.execute("SELECT COUNT(*) FROM puzzle_bank").fetchone()[0]

    return {"scanned": scanned, "imported": imported, "total_in_bank": total}


def stream_download_lichess_puzzles(
    max_puzzles: int = 12000,
    min_rating: int = 800,
    max_rating: int = 2500,
    min_popularity: int = 75,
    theme_filter: str = "",
) -> dict[str, Any]:
    """
    Streams Lichess's official CC0 puzzle database (`lichess_db_puzzle.csv.zst`)
    through `curl | zstd -dc` and stops immediately once `max_puzzles` qualifying
    high-popularity puzzles are imported!
    """
    url = "https://database.lichess.org/lichess_db_puzzle.csv.zst"
    curl_proc = subprocess.Popen(
        ["curl", "-fsSL", url],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    zstd_proc = subprocess.Popen(
        ["zstd", "-dc"],
        stdin=curl_proc.stdout,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    if curl_proc.stdout is not None:
        curl_proc.stdout.close()

    try:
        assert zstd_proc.stdout is not None
        res = import_lichess_csv_lines(
            zstd_proc.stdout,
            min_rating=min_rating,
            max_rating=max_rating,
            min_popularity=min_popularity,
            max_puzzles=max_puzzles,
            theme_filter=theme_filter,
        )
    finally:
        for p in (zstd_proc, curl_proc):
            try:
                p.terminate()
                p.wait(timeout=3)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
    return res
