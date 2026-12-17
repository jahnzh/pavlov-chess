from __future__ import annotations

import asyncio
import hashlib
import io
import json
import time
from typing import Any

import chess
import chess.pgn

from app.analysis.stockfish_engine import StockfishService
from app.db.database import db_read, db_write
from app.db.seed import lookup_plan_for_opening, normalize_fen_key
from app.services.opening_book import explore_lichess_book, explore_personal_book


def build_repertoire_tree(rep_id: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    with db_read() as conn:
        rep_row = conn.execute("SELECT * FROM repertoires WHERE id = ?", (rep_id,)).fetchone()
        if not rep_row:
            raise ValueError("Repertoire not found")
        rep = dict(rep_row)
        cards = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, fen, fen_key, setup_moves_json, solution_uci, solution_san,
                       plan_note, refutation_note, state, stability, difficulty, reps, lapses,
                       due_at, opp_frequency, priority_score, title
                FROM training_cards
                WHERE repertoire_id = ?
                ORDER BY priority_score DESC
                """,
                (rep_id,),
            ).fetchall()
        ]

    rep_color = rep["color"]
    start_bd = chess.Board()
    root: dict[str, Any] = {
        "id": "root",
        "uci": "",
        "san": "Start",
        "ply": 0,
        "move_number": 0,
        "color": "",
        "fen": start_bd.fen(),
        "fen_key": normalize_fen_key(start_bd.fen()),
        "setup_moves": [],
        "is_my_move": False,
        "card": None,
        "_children_map": {},
    }

    max_depth = 0
    for c in cards:
        try:
            setup = json.loads(c["setup_moves_json"] or "[]")
        except Exception:
            setup = []
        sol_uci = (c["solution_uci"] or "").strip()
        full_line = list(setup) + ([sol_uci] if sol_uci else [])

        bd = chess.Board()
        curr = root
        path_ucis: list[str] = []
        for idx, uci in enumerate(full_line):
            try:
                mv = chess.Move.from_uci(uci)
            except ValueError:
                break
            if mv not in bd.legal_moves:
                break
            mover_color = "white" if bd.turn == chess.WHITE else "black"
            san = bd.san(mv)
            move_no = bd.fullmove_number
            bd.push(mv)
            path_ucis.append(uci)
            ply = len(path_ucis)
            max_depth = max(max_depth, ply)

            cmap: dict[str, dict[str, Any]] = curr["_children_map"]
            if uci not in cmap:
                cmap[uci] = {
                    "id": "/".join(path_ucis),
                    "uci": uci,
                    "san": san,
                    "ply": ply,
                    "move_number": move_no,
                    "color": mover_color,
                    "fen": bd.fen(),
                    "fen_key": normalize_fen_key(bd.fen()),
                    "setup_moves": list(path_ucis),
                    "is_my_move": mover_color == rep_color,
                    "card": None,
                    "_children_map": {},
                }
            curr = cmap[uci]
            # Attach card metadata to the player's move node (final step of full_line)
            if idx == len(full_line) - 1 and sol_uci:
                is_due = int(c["due_at"] or 0) <= now_ms
                is_mastered = float(c["stability"] or 0.0) >= 5.0
                curr["card"] = {
                    "id": c["id"],
                    "state": c["state"],
                    "stability": round(float(c["stability"] or 0.0), 1),
                    "reps": int(c["reps"] or 0),
                    "lapses": int(c["lapses"] or 0),
                    "due_at": int(c["due_at"] or 0),
                    "is_due": is_due,
                    "is_mastered": is_mastered,
                    "plan_note": c["plan_note"] or "",
                    "opp_frequency": float(c["opp_frequency"] or 1.0),
                    "priority_score": float(c["priority_score"] or 40.0),
                }

    leaf_lines = 0

    def finalize(node: dict[str, Any]) -> dict[str, Any]:
        nonlocal leaf_lines
        cmap = node.pop("_children_map")
        kids = [finalize(ch) for ch in cmap.values()]
        kids.sort(
            key=lambda x: (
                -(x["card"]["priority_score"] if x["card"] else 0.0),
                -len(x["children"]),
                x["san"],
            )
        )
        if not kids and node["ply"] > 0:
            leaf_lines += 1
        node["children"] = kids
        return node

    tree = finalize(root)
    due_count = sum(1 for c in cards if int(c["due_at"] or 0) <= now_ms)
    mastered_count = sum(1 for c in cards if float(c["stability"] or 0.0) >= 5.0)
    mastery_pct = round(mastered_count / max(1, len(cards)) * 100.0, 1) if cards else 0.0

    return {
        "repertoire": rep,
        "tree": tree,
        "stats": {
            "total_cards": len(cards),
            "due_count": due_count,
            "mastered_count": mastered_count,
            "mastery_pct": mastery_pct,
            "max_depth": max_depth,
            "leaf_lines": leaf_lines,
        },
    }


def export_repertoire_pgn(rep_id: str) -> str:
    data = build_repertoire_tree(rep_id)
    rep = data["repertoire"]
    tree = data["tree"]

    game = chess.pgn.Game()
    game.headers["Event"] = f"Pavlov Repertoire: {rep['name']}"
    game.headers["Site"] = "Pavlov Chess Trainer"
    game.headers["White"] = "Repertoire" if rep["color"] == "white" else "Opponent"
    game.headers["Black"] = "Opponent" if rep["color"] == "white" else "Repertoire"
    game.headers["Result"] = "*"

    def add_children(pgn_node: chess.pgn.GameNode, tree_node: dict[str, Any]) -> None:
        for ch in tree_node.get("children", []):
            try:
                mv = chess.Move.from_uci(ch["uci"])
            except ValueError:
                continue
            nxt = pgn_node.add_variation(mv)
            if ch.get("card") and ch["card"].get("plan_note"):
                nxt.comment = ch["card"]["plan_note"]
            add_children(nxt, ch)

    add_children(game, tree)
    return str(game)


def import_pgn_into_repertoire(rep_id: str, pgn_text: str) -> dict[str, Any]:
    with db_read() as conn:
        rep = conn.execute("SELECT * FROM repertoires WHERE id = ?", (rep_id,)).fetchone()
    if not rep:
        raise ValueError("Repertoire not found")

    color = rep["color"]
    opening_family = rep["opening_family"] or rep["name"]
    target_turn = chess.WHITE if color == "white" else chess.BLACK
    stream = io.StringIO(pgn_text)
    now_ms = int(time.time() * 1000)

    cards_to_upsert: list[dict[str, Any]] = []
    seen_fens: set[str] = set()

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
                    cards_to_upsert.append(
                        {
                            "id": cid,
                            "fen": fen,
                            "fen_key": fkey,
                            "setup_moves_json": json.dumps(setup),
                            "parent_fen_key": parent_fkey,
                            "solution_uci": mv.uci(),
                            "solution_san": san,
                            "solution_line_json": json.dumps([mv.uci()]),
                            "title": f"{opening_family} — Move {board.fullmove_number}",
                            "plan_note": plan_txt,
                            "fan_count": max(1, fan),
                        }
                    )
                next_parent = fkey
            else:
                next_parent = parent_fkey
            b2 = board.copy(stack=False)
            b2.push(mv)
            walk(var, b2, setup + [mv.uci()], next_parent)

    chapters = 0
    while True:
        pg = chess.pgn.read_game(stream)
        if pg is None:
            break
        chapters += 1
        walk(pg, pg.board(), [], "")

    added = 0
    updated = 0
    with db_write() as conn:
        for c in cards_to_upsert:
            existing = conn.execute("SELECT id FROM training_cards WHERE id = ?", (c["id"],)).fetchone()
            if existing:
                # Preserve FSRS state; only update move/note/setup if changed
                conn.execute(
                    """
                    UPDATE training_cards
                    SET solution_uci = ?, solution_san = ?, solution_line_json = ?,
                        setup_moves_json = ?, parent_fen_key = ?,
                        plan_note = CASE WHEN ? != '' THEN ? ELSE plan_note END,
                        fan_count = ?
                    WHERE id = ?
                    """,
                    (
                        c["solution_uci"],
                        c["solution_san"],
                        c["solution_line_json"],
                        c["setup_moves_json"],
                        c["parent_fen_key"],
                        c["plan_note"],
                        c["plan_note"],
                        c["fan_count"],
                        c["id"],
                    ),
                )
                updated += 1
            else:
                conn.execute(
                    """
                    INSERT INTO training_cards(
                        id, card_type, repertoire_id, color, fen, fen_key, setup_moves_json,
                        parent_fen_key, solution_uci, solution_san, solution_line_json,
                        title, plan_note, refutation_note, game_anchor_note,
                        motifs_json, opening_family, fan_count, priority_score, due_at, created_at
                    ) VALUES (?, 'opening', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '["repertoire"]', ?, ?, 45.0, ?, ?)
                    """,
                    (
                        c["id"],
                        rep_id,
                        color,
                        c["fen"],
                        c["fen_key"],
                        c["setup_moves_json"],
                        c["parent_fen_key"],
                        c["solution_uci"],
                        c["solution_san"],
                        c["solution_line_json"],
                        c["title"],
                        c["plan_note"],
                        opening_family,
                        c["fan_count"],
                        now_ms,
                        now_ms,
                    ),
                )
                added += 1
        total = conn.execute("SELECT COUNT(*) FROM training_cards WHERE repertoire_id = ?", (rep_id,)).fetchone()[0]

    return {"chapters": chapters, "added": added, "updated": updated, "total_cards": int(total)}


async def analyze_repertoire_coverage(
    rep_id: str,
    source: str = "personal",  # personal | lichess | masters
    min_freq: float = 0.08,
    max_depth: int = 10,
) -> dict[str, Any]:
    """
    Walks opponent decision nodes in the repertoire tree and compares covered branches
    against Personal DB or Lichess Masters/Community frequencies to compute Coverage %
    and rank the highest-impact uncovered opponent replies!
    """
    tree_data = build_repertoire_tree(rep_id)
    rep = tree_data["repertoire"]
    rep_color = rep["color"]
    tree = tree_data["tree"]

    with db_read() as conn:
        covered_fens = {
            r["fen_key"]
            for r in conn.execute(
                "SELECT fen_key FROM training_cards WHERE repertoire_id = ?", (rep_id,)
            ).fetchall()
        }

    # Collect opponent decision nodes (where it is opponent's turn to reply)
    opp_nodes: list[tuple[dict[str, Any], list[str], float]] = []

    def collect(node: dict[str, Any], san_path: list[str], reach: float) -> None:
        if node["ply"] >= max_depth:
            return
        bd = chess.Board(node["fen"])
        turn_color = "white" if bd.turn == chess.WHITE else "black"
        if turn_color != rep_color:
            # Opponent's turn! Only check root (for Black) or nodes reached via our repertoire
            if node["ply"] == 0 or node["is_my_move"]:
                opp_nodes.append((node, list(san_path), reach))
        kids = node.get("children", [])
        for ch in kids:
            next_reach = reach if turn_color == rep_color else reach * max(0.15, 1.0 / max(1, len(kids)))
            collect(ch, san_path + [ch["san"]], next_reach)

    collect(tree, [], 1.0)
    # Limit API calls if querying external Lichess explorer
    max_nodes = 18 if source in ("lichess", "masters") else 45
    opp_nodes = opp_nodes[:max_nodes]

    total_weight = 0.0
    covered_weight = 0.0
    gaps: list[dict[str, Any]] = []
    min_games = 2 if source == "personal" else 20

    for node, san_path, reach in opp_nodes:
        fen = node["fen"]
        if source == "personal":
            book = await asyncio.to_thread(explore_personal_book, fen, rep_color)
        else:
            book = await explore_lichess_book(fen, "masters" if source == "masters" else "lichess")

        moves = book.get("moves") or []
        tot_g = int(book.get("total_games") or 0)
        if tot_g < min_games or not moves:
            continue

        bd = chess.Board(fen)
        node_covered_mass = 0.0
        node_relevant_mass = 0.0

        for m in moves[:8]:
            g_cnt = int(m.get("games") or 0)
            freq = g_cnt / max(1, tot_g)
            if freq < min_freq or g_cnt < min_games:
                continue
            uci = m.get("uci") or ""
            san = m.get("san") or uci
            try:
                mv = chess.Move.from_uci(uci)
                if mv not in bd.legal_moves:
                    continue
            except ValueError:
                continue

            b_after = bd.copy(stack=False)
            b_after.push(mv)
            after_fen = b_after.fen()
            after_key = normalize_fen_key(after_fen)

            node_relevant_mass += freq
            if after_key in covered_fens:
                node_covered_mass += freq
            else:
                gaps.append(
                    {
                        "parent_fen": fen,
                        "after_fen": after_fen,
                        "after_fen_key": after_key,
                        "setup_moves": list(node["setup_moves"]) + [uci],
                        "line_san": " ".join(san_path + [san]),
                        "opp_move_san": san,
                        "opp_move_uci": uci,
                        "opp_freq_pct": round(freq * 100.0, 1),
                        "games": g_cnt,
                        "impact": round(reach * freq * 100.0, 2),
                        "ply": node["ply"] + 1,
                    }
                )

        if node_relevant_mass > 0:
            total_weight += reach
            covered_weight += reach * min(1.0, node_covered_mass / node_relevant_mass)

    gaps.sort(key=lambda x: (x["impact"], x["games"]), reverse=True)
    top_gaps = gaps[:12]

    # Suggest a strong reply for the top uncovered gaps using quick Stockfish eval
    def _fill_suggestions(items: list[dict[str, Any]]) -> None:
        sf = StockfishService.get()
        for g in items:
            try:
                b = chess.Board(g["after_fen"])
                if not b.is_game_over():
                    q = sf.quick_eval(b, depth=10, min_cached_depth=8)
                    g["suggested_reply_uci"] = q.get("best_uci", "")
                    g["suggested_reply_san"] = q.get("best_san", "")
                else:
                    g["suggested_reply_uci"] = ""
                    g["suggested_reply_san"] = ""
            except Exception:
                g["suggested_reply_uci"] = ""
                g["suggested_reply_san"] = ""

    if top_gaps:
        await asyncio.to_thread(_fill_suggestions, top_gaps)

    coverage_pct = round((covered_weight / total_weight) * 100.0, 1) if total_weight > 0 else (100.0 if covered_fens else 0.0)
    return {
        "repertoire_id": rep_id,
        "source": source,
        "min_freq_pct": round(min_freq * 100.0, 1),
        "nodes_checked": len(opp_nodes),
        "coverage_pct": coverage_pct,
        "gaps_count": len(gaps),
        "gaps": top_gaps,
    }
