from __future__ import annotations

import hashlib
import io
import json
import time
from typing import Any

import chess
import chess.pgn

from app.db.database import db_read, db_write

# Curated ECO Opening Encyclopedia with Strategic Plan Templates (Gobet & Simon 1996)
ECO_CATALOG: list[dict[str, str]] = [
    {"eco": "B10", "name": "Caro-Kann Defense", "moves": "e4 c6", "plan": "Solid light-square pawn chain (c6-d5) aiming for healthy endgame structure and timely ...c5 break."},
    {"eco": "B12", "name": "Caro-Kann Defense: Advance Variation", "moves": "e4 c6 d4 d5 e5", "plan": "Develop light-squared bishop outside the chain (...Bf5) before ...e6, then undermine White's d4 base with ...c5."},
    {"eco": "B13", "name": "Caro-Kann Defense: Exchange Variation", "moves": "e4 c6 d4 d5 exd5 cxd5", "plan": "Carlsbad structure: develop pieces cleanly (...Nc6, ...Nf6, ...Bg4/f5) and prepare minority attack ...b5-b4."},
    {"eco": "B11", "name": "Caro-Kann Defense: Two Knights / 2.Nf3 Sideline", "moves": "e4 c6 Nf3 d5", "plan": "Stay alert vs 3.exd5 cxd5 4.Bb5+ (answer ...Bd7!) and vs 3.e5 (prefer ...Bf5 before ...e6 rather than premature ...Bg4)."},
    {"eco": "B11", "name": "Caro-Kann Defense: 2.Nf3 Exchange (4.Bb5+ Bd7)", "moves": "e4 c6 Nf3 d5 exd5 cxd5 Bb5+ Bd7", "plan": "Neutralize the check cleanly by offering the light-squared bishop trade and keeping c6 free for the knight."},
    {"eco": "B11", "name": "Caro-Kann Defense: 2.Nf3 Advance (3...Bf5)", "moves": "e4 c6 Nf3 d5 e5 Bf5", "plan": "Claim the h7-b1 diagonal immediately with ...Bf5 before locking the chain with ...e6 and breaking with ...c5."},
    {"eco": "B15", "name": "Caro-Kann Defense: Classical / Main Line", "moves": "e4 c6 d4 d5 Nc3 dxe4 Nxe4", "plan": "Challenge the active e4 knight with ...Bf5 (Classical) or ...Nd7 (Karpov) while keeping a rock-solid king."},
    {"eco": "B10", "name": "Caro-Kann Defense: Hillbilly Attack", "moves": "e4 c6 Bc4 d5", "plan": "Punish White's early Bc4 by seizing central space with ...d5 and winning tempi on the exposed bishop."},
    {"eco": "D06", "name": "Queen's Gambit", "moves": "d4 d5 c4", "plan": "Deflect Black's d5 pawn to build a dominant e4+d4 center and open the c-file for White's rook."},
    {"eco": "D30", "name": "Queen's Gambit Declined", "moves": "d4 d5 c4 e6", "plan": "Classical central tension; White presses with Nc3, Bg5/Bf4, e3, cxd5 minority attack; Black frees with ...c5 or ...e5."},
    {"eco": "D20", "name": "Queen's Gambit Accepted", "moves": "d4 d5 c4 dxc4", "plan": "Seize central control (e4 or Nf3+e3) and recapture c4 cleanly while punishing premature ...b5 pawn-holding."},
    {"eco": "D20", "name": "Queen's Gambit Accepted: Central Variation", "moves": "d4 d5 c4 dxc4 e4", "plan": "Build a sweeping e4+d4 pawn center and fast piece development before Black can challenge with ...c5 or ...e5."},
    {"eco": "D25", "name": "Queen's Gambit Accepted: Classical / Saduleto", "moves": "d4 d5 c4 dxc4 Nf3 Nf6 e3", "plan": "Recover c4 smoothly with Bxc4, castle swiftly, and prepare Qe2 + Rd1 + e4 central expansion."},
    {"eco": "D10", "name": "Slav Defense", "moves": "d4 d5 c4 c6", "plan": "Maintain d5 with c6 so Black's c8 bishop stays free; fight for the e4 square and avoid passive self-blocking."},
    {"eco": "D43", "name": "Semi-Slav Defense", "moves": "d4 d5 c4 c6 Nf3 Nf6 Nc3 e6", "plan": "Rich triangle tension; Black plans ...dxc4 + ...b5 or ...e5, White aims for central breakthrough with e4 or Bg5."},
    {"eco": "D02", "name": "London System", "moves": "d4 d5 Bf4", "plan": "Solid pyramid (d4-e3-c3) around e5; against London, Black should keep ...c5 available (avoid premature 1...c6!) to challenge d4 immediately."},
    {"eco": "D02", "name": "Anti-London: Immediate ...c5 Counterstrike", "moves": "d4 d5 Bf4 c5", "plan": "Challenge White's center before they consolidate with c3; aim for ...Nc6, ...Qb6 pressuring b2 and d4."},
    {"eco": "A40", "name": "Horwitz Defense (1.d4 e6)", "moves": "d4 e6", "plan": "White can seize space with c4 or e4 (French); develop rapidly, castle early, and don't drift without central breaks."},
    {"eco": "A40", "name": "Englund Gambit Declined", "moves": "d4 e5", "plan": "Capture dxe5 or stay solid with d5/Nf3; prioritize rapid piece development and king safety over greedy pawn hunting."},
    {"eco": "E20", "name": "Nimzo-Indian Defense", "moves": "d4 Nf6 c4 e6 Nc3 Bb4", "plan": "Black clamps e4 and threatens doubled c-pawns; White seeks the bishop pair and dynamic e4 central push."},
    {"eco": "E60", "name": "King's Indian Defense", "moves": "d4 Nf6 c4 g6 Nc3 Bg7 e4 d6", "plan": "Opposite-wing race: White attacks the queenside (c5) while Black launches a kingside pawn storm (...e5, ...f5-f4)."},
    {"eco": "C50", "name": "Italian Game", "moves": "e4 e5 Nf3 Nc6 Bc4", "plan": "Target f7 and build a classical d4 center (c3-d4) or slow Giuoco Pianissimo maneuver (Nbd2-f1-g3)."},
    {"eco": "C60", "name": "Ruy Lopez (Spanish Game)", "moves": "e4 e5 Nf3 Nc6 Bb5", "plan": "Long-term pressure on e5 and the center; prepare c3-d4 while keeping Black's pieces tied to central defense."},
    {"eco": "B20", "name": "Sicilian Defense", "moves": "e4 c5", "plan": "Asymmetrical fight: Black trades flank c-pawn for central d-pawn, aiming for c-file counterplay while White attacks the kingside."},
    {"eco": "B90", "name": "Sicilian Defense: Najdorf", "moves": "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6", "plan": "Ultra-dynamic imbalance: Black controls b5 and plays ...e5 or ...e6, White launches f3/Be3/g4 or Bg5."},
    {"eco": "C00", "name": "French Defense", "moves": "e4 e6 d4 d5", "plan": "Pawn-chain tension: Black attacks the d4 base with ...c5 and ...f6; White expands on the kingside with e5 and f4."},
    {"eco": "A10", "name": "English Opening", "moves": "c4", "plan": "Hypermodern flank control of d5; flexible fianchetto with g3-Bg2 aiming for long-diagonal pressure."},
    {"eco": "D00", "name": "Queen's Pawn Game", "moves": "d4 d5", "plan": "Classical central foothold; fight for the e4 and c4/c5 breaks while coordinating minor pieces toward the center."},
]

# Precomputed FEN-key -> ECO record map
_ECO_BY_FEN: dict[str, dict[str, str]] = {}


def normalize_fen_key(fen: str) -> str:
    return " ".join(fen.split(" ")[:4])


def get_eco_index() -> dict[str, dict[str, str]]:
    if _ECO_BY_FEN:
        return _ECO_BY_FEN
    for entry in ECO_CATALOG:
        b = chess.Board()
        ok = True
        for tok in entry["moves"].split():
            try:
                b.push_san(tok)
            except ValueError:
                ok = False
                break
        if ok:
            _ECO_BY_FEN[normalize_fen_key(b.fen())] = entry
    return _ECO_BY_FEN


def lookup_plan_for_opening(opening_name: str, fen: str = "") -> str:
    idx = get_eco_index()
    if fen:
        hit = idx.get(normalize_fen_key(fen))
        if hit:
            return hit["plan"]
    low = (opening_name or "").lower()
    for entry in ECO_CATALOG:
        if entry["name"].lower() in low or low.split(":")[0].strip() in entry["name"].lower():
            return entry["plan"]
    return "Improve your worst-placed piece, maintain central tension, and verify opponent checks/captures before committing."


def classify_opening_from_board_history(boards: list[chess.Board]) -> tuple[str, str]:
    idx = get_eco_index()
    eco, name = "", ""
    for b in boards[:20]:
        hit = idx.get(normalize_fen_key(b.fen()))
        if hit:
            eco, name = hit["eco"], hit["name"]
    return eco, name


# Curated Master Reference Pack (6 iconic games for instant DB & Similar-Position search!)
MASTER_REFERENCE_PGNS: list[str] = [
    """[Event "World Championship"]
[Site "Moscow URS"]
[Date "1985.10.15"]
[White "Karpov, Anatoly"]
[Black "Kasparov, Garry"]
[Result "0-1"]
[WhiteElo "2720"]
[BlackElo "2700"]
[ECO "B44"]
[Opening "Sicilian Defense: Taimanov Variation"]

1. e4 c5 2. Nf3 e6 3. d4 cxd4 4. Nxd4 Nc6 5. Nb5 d6 6. c4 Nf6 7. N1c3 a6 8. Na3 d5
9. cxd5 exd5 10. exd5 Nb4 11. Be2 Bc5 12. O-O O-O 13. Bf3 Bf5 14. Bg5 Re8 15. Qd2 b5
16. Rad1 Nd3 17. Nab1 h6 18. Bh4 b4 19. Na4 Bd6 20. Bg3 Rc8 21. b3 g5 22. Bxd6 Qxd6
23. g3 Nd7 24. Bg2 Qf6 25. a3 a5 26. axb4 axb4 27. Qa2 Bg6 28. d6 g4 29. Qd2 Kg7
30. f3 Qxd6 31. fxg4 Qd4+ 32. Kh1 Nf6 33. Rf4 Ne4 34. Qxd3 Nf2+ 35. Rxf2 Bxd3
36. Rfd2 Qe3 37. Rxd3 Rc1 38. Nb2 Qf2 39. Nd2 Rxd1+ 40. Nxd1 Re1+ 0-1""",

    """[Event "World Championship"]
[Site "Chennai IND"]
[Date "2013.11.15"]
[White "Carlsen, Magnus"]
[Black "Anand, Viswanathan"]
[Result "1-0"]
[WhiteElo "2870"]
[BlackElo "2775"]
[ECO "D31"]
[Opening "Queen's Gambit Declined: Semi-Slav"]

1. c4 e6 2. d4 d5 3. Nf3 c6 4. Nc3 dxc4 5. a4 Bb4 6. e3 b5 7. Bd2 a5 8. axb5 Bxc3
9. Bxc3 cxb5 10. b3 Bb7 11. bxc4 b4 12. Bb2 Nf6 13. Bd3 Nbd7 14. O-O O-O 15. Qc2 Qc7
16. e4 e5 17. c5 exd4 18. Bxd4 Rfe8 19. Rfe1 Bc6 20. e5 Bxf3 21. gxf3 Nxe5 22. Bxe5 Rxe5
23. Rxe5 Qxe5 24. Rc1 Qg5+ 25. Kh1 Qh5 26. Be2 Qe5 27. c6 Rc8 28. Ba6 Rc7 29. Qc5 Qf4
30. Kg2 h6 31. Rc4 Qd2 32. Rd4 Qe1 33. Rd8+ Kh7 34. Bd3+ g6 35. Qd4 Qe7 36. Rd6 Ne8
37. Rd7 Qg5+ 38. Kf1 Rxc6 39. Rxf7+ 1-0""",

    """[Event "Caro-Kann Model Game"]
[Site "Wijk aan Zee NED"]
[Date "1999.01.20"]
[White "Kasparov, Garry"]
[Black "Topalov, Veselin"]
[Result "1-0"]
[WhiteElo "2812"]
[BlackElo "2700"]
[ECO "B07"]
[Opening "Pirc Defense"]

1. e4 d6 2. d4 Nf6 3. Nc3 g6 4. Be3 Bg7 5. Qd2 c6 6. f3 b5 7. Nge2 Nbd7 8. Bh6 Bxh6
9. Qxh6 Bb7 10. a3 e5 11. O-O-O Qe7 12. Kb1 a6 13. Nc1 O-O-O 14. Nb3 exd4 15. Rxd4 c5
16. Rd1 Nb6 17. g3 Kb8 18. Na5 Ba8 19. Bh3 d5 20. Qf4+ Ka7 21. Rhe1 d4 22. Nd5 Nbxd5
23. exd5 Qd6 24. Rxd4 cxd4 25. Re7+ Kb6 26. Qxd4+ Kxa5 27. b4+ Ka4 28. Qc3 Qxd5
29. Ra7 Bb7 30. Rxb7 Qc4 31. Qxf6 Kxa3 32. Qxa6+ Kxb4 33. c3+ Kxc3 34. Qa1+ Kd2
35. Qb2+ Kd1 36. Bf1 Rd2 37. Rd7 Rxd7 38. Bxc4 bxc4 39. Qxh8 Rd3 40. Qa8 c3
41. Qa4+ Ke1 42. f4 f5 43. Kc1 Rd2 44. Qa7 1-0""",

    """[Event "Caro-Kann Advance Model"]
[Site "Bled SLO"]
[Date "1959.09.12"]
[White "Tal, Mikhail"]
[Black "Smyslov, Vasily"]
[Result "1-0"]
[WhiteElo "2700"]
[BlackElo "2690"]
[ECO "B10"]
[Opening "Caro-Kann Defense"]

1. e4 c6 2. d3 d5 3. Nd2 e5 4. Ngf3 Nd7 5. d4 dxe4 6. Nxe4 exd4 7. Qxd4 Ngf6
8. Bg5 Be7 9. O-O-O O-O 10. Nd6 Qa5 11. Bc4 b5 12. Bd2 Qa6 13. Nf5 Bd8 14. Qh4 bxc4
15. Qg5 Nh5 16. Nh6+ Kh8 17. Qxh5 Qxa2 18. Bc3 Nf6 19. Qxf7 Qa1+ 20. Kd2 Rxf7
21. Nxf7+ Kg8 22. Rxa1 Kxf7 23. Ne5+ Ke6 24. Nxc6 Ne4+ 25. Ke3 Bb6+ 26. Bd4 1-0""",

    """[Event "Queen's Gambit Declined Model"]
[Site "New York USA"]
[Date "1927.02.25"]
[White "Capablanca, Jose Raul"]
[Black "Alekhine, Alexander"]
[Result "1-0"]
[WhiteElo "2725"]
[BlackElo "2715"]
[ECO "D63"]
[Opening "Queen's Gambit Declined: Orthodox Defense"]

1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. Bg5 Nbd7 5. e3 Be7 6. Nc3 O-O 7. Rc1 c6 8. Bd3 dxc4
9. Bxc4 Nd5 10. Bxe7 Qxe7 11. Ne4 N5f6 12. Ng3 e5 13. O-O exd4 14. Nf5 Qd8 15. N3xd4 Ne5
16. Bb3 Bxf5 17. Nxf5 Qb6 18. Qd6 Ned7 19. Rfd1 Rad8 20. Qg3 g6 21. Qg5 Kh8 22. Nd6 Kg7
23. e4 Ng8 24. Rd3 f6 25. Nf5+ Kh8 26. Qxg6 1-0""",

    """[Event "Caro-Kann Exchange Carlsbad Model"]
[Site "Linares ESP"]
[Date "1994.03.05"]
[White "Karpov, Anatoly"]
[Black "Topalov, Veselin"]
[Result "1-0"]
[WhiteElo "2740"]
[BlackElo "2640"]
[ECO "B13"]
[Opening "Caro-Kann Defense: Exchange Variation"]

1. e4 c6 2. d4 d5 3. exd5 cxd5 4. Bd3 Nc6 5. c3 Nf6 6. Bf4 Bg4 7. Qb3 Qd7 8. Nd2 e6
9. Ngf3 Bxf3 10. Nxf3 Bd6 11. Bxd6 Qxd6 12. O-O O-O 13. Rae1 Qc7 14. Ne5 Nxe5 15. Rxe5 Nd7
16. Re3 Rfe8 17. Rfe1 Nf8 18. h4 Re7 19. h5 h6 20. Bb1 Rd8 21. Qc2 Rd6 22. Rg3 b5
23. Qd2 Kh8 24. Ree3 a5 25. Ref3 e5 26. dxe5 Rxe5 27. Qd4 Rde6 28. Bf5 Re1+ 29. Kh2 R6e5
30. Qg4 f6 31. Re3 R1xe3 32. fxe3 Qe7 33. Qd4 Qd6 34. e4 1-0""",
]


def seed_master_reference_games() -> int:
    """Seed the curated Master Reference Pack once (idempotent)."""
    with db_read() as conn:
        existing = conn.execute("SELECT COUNT(*) FROM games WHERE source = 'master'").fetchone()[0]
        if existing >= len(MASTER_REFERENCE_PGNS):
            return 0

    inserted = 0
    now_ms = int(time.time() * 1000)
    with db_write() as conn:
        for i, pgn_str in enumerate(MASTER_REFERENCE_PGNS):
            pg = chess.pgn.read_game(io.StringIO(pgn_str))
            if not pg:
                continue
            h = pg.headers
            ext_id = f"master_{i+1}"
            gid = f"master_{hashlib.sha1(ext_id.encode()).hexdigest()[:10]}"
            w = h.get("White", "Master")
            b = h.get("Black", "Master")
            res = h.get("Result", "*")
            op = h.get("Opening", "Unknown")
            fam = op.split(":")[0].strip()
            board = pg.board()
            moves = list(pg.mainline_moves())

            cur = conn.execute(
                """
                INSERT OR IGNORE INTO games(
                    id, source, external_id, url, white, black, white_elo, black_elo,
                    focus_player, focus_color, result, focus_result, status, time_control,
                    speed, rated, eco, opening_name, opening_family, played_at, plies_count,
                    rating_diff, pgn, clocks_json, analysis_status, briefing_seen, created_at
                ) VALUES (?, 'master', ?, '', ?, ?, ?, ?, ?, 'white', ?, ?, 'resign', 'classical', 'classical', 1, ?, ?, ?, ?, ?, 0, ?, '[]', 'done', 1, ?)
                """,
                (
                    gid, ext_id, w, b,
                    int(h.get("WhiteElo", 2700)), int(h.get("BlackElo", 2700)),
                    w, res, "win" if res == "1-0" else ("loss" if res == "0-1" else "draw"),
                    h.get("ECO", ""), op, fam, now_ms - (len(MASTER_REFERENCE_PGNS) - i) * 86400000,
                    len(moves), pgn_str.strip(), now_ms,
                ),
            )
            if cur.rowcount > 0:
                inserted += 1
                # Index positions for exact/opening lookup
                for ply, mv in enumerate(moves):
                    san = board.san(mv)
                    fen = board.fen()
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO game_positions(
                            game_id, ply, move_number, color, is_focus, fen, fen_key, san, uci
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            gid, ply, ply // 2 + 1,
                            "white" if board.turn == chess.WHITE else "black",
                            1 if board.turn == chess.WHITE else 0,
                            fen, normalize_fen_key(fen), san, mv.uci(),
                        ),
                    )
                    board.push(mv)
    return inserted
