"""Compare Maia's first choice with Stockfish on the same side-to-move scale."""
import json
import sqlite3
from typing import Any

MIN_GAP = 8.0


def crossroads_move(position: dict[str, Any]) -> dict[str, Any] | None:
    """Accept both live pipeline records and persisted positions."""
    if not position.get("sf_best_uci") or float(position.get("voc") or 0) < MIN_GAP:
        return None
    try:
        moves = position.get("maia_top") or json.loads(position.get("maia_top_json") or "[]")
    except (TypeError, ValueError):
        return None
    if not isinstance(moves, list) or not moves or not isinstance(moves[0], dict):
        return None
    move = moves[0]
    if move.get("uci") and move["uci"] != position["sf_best_uci"]:
        return move
    return None


def drill_score(position: dict[str, Any], lure: dict[str, Any]) -> float:
    """Prefer a plausible temptation with a clear, human-findable solution."""
    prob = float(lure.get("prob") or 0)
    if (prob < 0.25 or float(position.get("only_move_gap") or 0) < 6
            or float(position.get("best_human_prob") or 0) < 0.03):
        return 0.0
    return float(position["voc"]) * prob * (1.35 if position["uci"] == lure["uci"] else 1)


def save_bait_drill(conn: sqlite3.Connection, position: dict[str, Any],
                    lure: dict[str, Any], now_ms: int) -> bool:
    """Keep review history when a position is selected again or a game is reanalyzed."""
    p = position
    san = lure.get("san") or lure["uci"]
    probability = round(100 * float(lure.get("prob") or 0))
    gap = float(p["voc"])
    motifs = p.get("motifs") or json.loads(p.get("motifs_json") or "[]")
    plan = (f"Maia gives {san} a {probability}% chance. Avoid the amber move "
            f"and find a stronger continuation for {p['color']}.")
    explanation = (f"Stockfish estimates that {san} costs {gap:.1f} percentage points "
                   f"of win probability compared with {p['sf_best_san']}.")
    cursor = conn.execute(
        """
        INSERT OR IGNORE INTO training_cards(
            id, card_type, game_id, game_url, ply, color, fen, fen_key,
            solution_uci, solution_san, solution_line_json, played_uci, played_san,
            title, plan_note, refutation_note, game_anchor_note, motifs_json,
            opening_family, priority_score, elo_threshold, due_at, created_at
        ) VALUES (?, 'puzzle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            f"bait_{p['game_id']}_{p['ply']}", p["game_id"], p["game_url"], p["ply"],
            p["color"], p["fen"], p["fen_key"], p["sf_best_uci"], p["sf_best_san"],
            json.dumps((p.get("_pv_ucis") or [p["sf_best_uci"]])[:4]), lure["uci"], san,
            f"Resist the Bait — {p['opening_family']} (Move {p['move_number']})",
            plan, explanation, f"{p['color'].title()} played {p['san']} in the game.",
            json.dumps(list(dict.fromkeys([*motifs, "resist_the_bait"]))), p["opening_family"],
            round(min(96, 58 + gap * 1.4), 1),
            max(1000, int(1900 - float(p.get("best_human_prob") or 0) * 900)), now_ms, now_ms,
        ),
    )
    return cursor.rowcount > 0
