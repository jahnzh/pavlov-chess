from __future__ import annotations

import hashlib
import io
import json
import math
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import chess
import chess.pgn
import chess.polyglot
import httpx

from app.analysis.maia_engine import Maia3Service
from app.analysis.move_explainer import explain_move_concretely, select_practical_repertoire_move
from app.analysis.stockfish_engine import StockfishService
from app.analysis.transient_filter import classify_transient_game
from app.config import BOOKS_DIR, USER_AGENT
from app.db.database import cache_get_json, cache_put_json, db_read, db_write
from app.db.seed import ECO_CATALOG, get_eco_index, lookup_plan_for_opening, normalize_fen_key


def compute_practical_opening_scores(
    fen: str,
    move_ucis: list[str] | None = None,
    opp_elo: int = 1600,
) -> dict[str, Any]:
    """
    Evaluate candidate opening moves by Practical Expected Win% against a human opponent at `opp_elo`:
      Practical Win% = sum_r P_maia(opp reply r | opp_elo) * SF_win%(our side after r)
    Highlights sound lines where Maia's #1 human reply disagrees with Stockfish and hands you a real trap edge!
    """
    board = chess.Board(fen)
    opp_elo = max(900, min(2500, int(opp_elo or 1600)))
    fkey = normalize_fen_key(fen)

    maia = Maia3Service.get()
    sf = StockfishService.get()

    parsed_cands: list[tuple[chess.Move, str]] = []
    seen_u: set[str] = set()
    for raw_u in (move_ucis or [])[:8]:
        u = str(raw_u or "").strip()
        if not u or u in seen_u:
            continue
        try:
            mv = chess.Move.from_uci(u)
            if mv in board.legal_moves:
                parsed_cands.append((mv, board.san(mv)))
                seen_u.add(u)
        except Exception:
            continue
        if len(parsed_cands) >= 6:
            break

    # Fall back to Maia candidates for positions outside the book.
    if not parsed_cands:
        m_root = maia.analyze_game_positions([board], opp_elo, opp_elo, include_skill_gradient=False)[0]
        for tm in (m_root.get("top_moves") or [])[:5]:
            u = tm.get("uci", "")
            if u and u not in seen_u:
                try:
                    mv = chess.Move.from_uci(u)
                    if mv in board.legal_moves:
                        parsed_cands.append((mv, board.san(mv)))
                        seen_u.add(u)
                except Exception:
                    continue

    if not parsed_cands:
        return {"fen": fen, "opp_elo": opp_elo, "scores": [], "cached": False}

    clean_ucis = [mv.uci() for mv, _ in parsed_cands]
    cache_key = f"practical_v2:{fkey}:{board.halfmove_clock}:{opp_elo}:{','.join(clean_ucis)}"
    cached_payload = cache_get_json(cache_key)
    if isinstance(cached_payload, dict) and isinstance(cached_payload.get("scores"), list):
        return {**cached_payload, "fen": fen, "cached": True}

    results: list[dict[str, Any]] = []
    for mv, san in parsed_cands:
        uci = mv.uci()
        cb = board.copy(stack=False)
        cb.push(mv)
        if cb.is_game_over():
            our_win = 100.0 if cb.is_checkmate() else 50.0
            results.append({
                "uci": uci,
                "san": san,
                "sf_win_pct": our_win,
                "sf_cp": 999.0 if cb.is_checkmate() else 0.0,
                "practical_win_pct": our_win,
                "human_win_pct": our_win,
                "trap_bonus": 0.0,
                "opp_lure": None,
            })
            continue

        # Maia treats a batch as consecutive moves. Sibling variations must
        # each start with the same parent, regardless of candidate ordering.
        m_res = maia.analyze_game_positions([board, cb], opp_elo, opp_elo, include_skill_gradient=False)[-1]
        opp_top = (m_res.get("top_moves") or [])[:4]
        if not opp_top:
            raise RuntimeError("Maia could not predict replies")
        opp_top_ucis = [x["uci"] for x in opp_top]
        probe_mv = chess.Move.from_uci(opp_top_ucis[0])
        sf_res = sf.analyze_ply(cb, probe_mv, opp_top_ucis, depth_main=12, depth_extra=10)
        sf_opp_best_win = float(sf_res["sf_best_win"])
        sf_opp_best_uci = sf_res["sf_best_move"]
        try:
            sf_opp_best_san = cb.san(chess.Move.from_uci(sf_opp_best_uci))
        except Exception:
            sf_opp_best_san = sf_opp_best_uci

        our_sf_win = round(max(0.0, min(100.0, 100.0 - sf_opp_best_win)), 1)
        our_sf_cp = round(-float(sf_res["sf_best_cp"]), 1)

        # Practical Expected Score: conservative tail assumes SF-best for unmeasured low-prob replies
        all_probs = m_res.get("all_probs") or {}
        w_num = 0.0
        w_den = 0.0
        for cand_uci, opp_w in (sf_res.get("move_win") or {}).items():
            p = float(all_probs.get(cand_uci, 0.0))
            if p <= 0.0:
                continue
            w_num += p * (100.0 - float(opp_w))
            w_den += p
        rem = max(0.0, 1.0 - w_den)
        our_practical_win = round(max(0.0, min(100.0, w_num + rem * (100.0 - sf_opp_best_win))), 1)
        trap_bonus = round(max(0.0, our_practical_win - our_sf_win), 1)
        human_win_pct = round(max(0.0, min(100.0, 100.0 - float(m_res.get("human_win_pct", 50.0)))), 1)

        # Find the opponent's most dangerous human lure (Maia reply that loses >= 4.5% vs SF best)
        opp_lure = None
        best_lure_ev = 0.0
        for r_item in opp_top[:3]:
            r_uci = r_item.get("uci") or ""
            r_prob = float(r_item.get("prob") or 0.0)
            if not r_uci or r_uci == sf_opp_best_uci or r_prob < 0.14:
                continue
            opp_w = (sf_res.get("move_win") or {}).get(r_uci)
            if opp_w is None:
                continue
            cost = max(0.0, sf_opp_best_win - float(opp_w))
            if cost >= 4.5 and (r_prob * cost) > best_lure_ev:
                best_lure_ev = r_prob * cost
                opp_lure = {
                    "san": r_item.get("san") or r_uci,
                    "uci": r_uci,
                    "prob_pct": int(round(r_prob * 100)),
                    "cost_pct": round(cost, 1),
                    "best_reply_san": sf_opp_best_san,
                }

        results.append({
            "uci": uci,
            "san": san,
            "sf_win_pct": our_sf_win,
            "sf_cp": our_sf_cp,
            "practical_win_pct": our_practical_win,
            "human_win_pct": human_win_pct,
            "trap_bonus": trap_bonus,
            "opp_lure": opp_lure,
        })

    results.sort(key=lambda row: row["practical_win_pct"], reverse=True)
    payload = {"fen": fen, "opp_elo": opp_elo, "scores": results}
    cache_put_json(cache_key, payload)
    return {**payload, "cached": False}


def explore_personal_book(fen: str, color_filter: str = "") -> dict[str, Any]:
    """
    Query the player's own synced games at exact FEN (transposition-aware via fen_key!)
    returning per-move Win/Draw/Loss bars, performance Elo, average accuracy, and avg clock!
    """
    fkey = normalize_fen_key(fen)
    with db_read() as conn:
        q = """
            SELECT gp.san, gp.uci, gp.is_focus, gp.lichess_acc, gp.delta_win, gp.think_time,
                   g.result, g.focus_color, g.focus_result, g.white_elo, g.black_elo, g.id as game_id,
                   g.white, g.black, g.opening_name
            FROM game_positions gp
            JOIN games g ON g.id = gp.game_id
            WHERE gp.fen_key = ? AND g.source != 'master'
        """
        params: list[Any] = [fkey]
        if color_filter in ("white", "black"):
            q += " AND g.focus_color = ?"
            params.append(color_filter)
        rows = [dict(r) for r in conn.execute(q, params).fetchall()]

    by_move: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in rows:
        by_move[(r["uci"], r["san"])].append(r)

    moves_out = []
    for (uci, san), items in by_move.items():
        n = len(items)
        w = sum(1 for x in items if x["result"] == "1-0")
        d = sum(1 for x in items if x["result"] == "1/2-1/2")
        b = sum(1 for x in items if x["result"] == "0-1")
        my_score = sum(1.0 if x["focus_result"] == "win" else (0.5 if x["focus_result"] == "draw" else 0.0) for x in items) / n
        opp_elos = [x["black_elo"] if x["focus_color"] == "white" else x["white_elo"] for x in items]
        sc_c = max(0.03, min(0.97, my_score))
        perf = round(float(sum(opp_elos) / n - 400.0 * math.log10(1.0 / sc_c - 1.0)), 0)
        accs = [x["lichess_acc"] for x in items if x["lichess_acc"] is not None and x["delta_win"] is not None]
        moves_out.append({
            "uci": uci,
            "san": san,
            "games": n,
            "white": w,
            "draws": d,
            "black": b,
            "my_score_pct": round(my_score * 100.0, 1),
            "perf_elo": perf,
            "avg_acc": round(sum(accs) / len(accs), 1) if accs else None,
        })
    moves_out.sort(key=lambda x: x["games"], reverse=True)

    eco_hit = get_eco_index().get(fkey)
    is_start = fkey == normalize_fen_key(chess.STARTING_FEN)
    return {
        "source": "personal",
        "fen": fen,
        "total_games": len(rows),
        "opening": (
            "Starting Position — Personal Repertoire Tree"
            if is_start
            else (eco_hit["name"] if eco_hit else (rows[0]["opening_name"] if rows else ""))
        ),
        "eco": eco_hit["eco"] if eco_hit else "",
        "plan": (
            "Play a move on the board or click a branch below to inspect your win rates, performance Elo, and Template Theory plans."
            if is_start
            else (eco_hit["plan"] if eco_hit else lookup_plan_for_opening(rows[0]["opening_name"] if rows else "", fen))
        ),
        "moves": moves_out[:14],
    }


async def explore_lichess_book(fen: str, db_type: str = "masters") -> dict[str, Any]:
    """Cached proxy for Lichess Masters or Lichess Community Opening Explorer."""
    fkey = normalize_fen_key(fen)
    cache_key = f"li_{db_type}_{fkey}"
    now_ms = int(time.time() * 1000)

    with db_read() as conn:
        hit = conn.execute("SELECT payload_json, fetched_at FROM explorer_cache WHERE cache_key = ?", (cache_key,)).fetchone()
        if hit and (now_ms - hit["fetched_at"]) < 7 * 86400000:
            return json.loads(hit["payload_json"])

    base = "https://explorer.lichess.ovh/masters" if db_type == "masters" else "https://explorer.lichess.ovh/lichess"
    params: dict[str, Any] = {"fen": fen}
    if db_type != "masters":
        params["speeds"] = "rapid,classical,blitz"
        params["ratings"] = "1600,1800,2000,2200"

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get(base, params=params, headers={"User-Agent": USER_AGENT})
            if r.status_code != 200:
                return {"source": db_type, "fen": fen, "total_games": 0, "moves": [], "error": f"Explorer HTTP {r.status_code}"}
            data = r.json()
    except Exception as exc:
        return {"source": db_type, "fen": fen, "total_games": 0, "moves": [], "error": str(exc)}

    moves_out = []
    tot = int(data.get("white", 0)) + int(data.get("draws", 0)) + int(data.get("black", 0))
    for m in data.get("moves", [])[:12]:
        w, d, b = int(m.get("white", 0)), int(m.get("draws", 0)), int(m.get("black", 0))
        n = w + d + b
        moves_out.append({
            "uci": m.get("uci", ""),
            "san": m.get("san", ""),
            "games": n,
            "white": w,
            "draws": d,
            "black": b,
            "avg_rating": m.get("averageRating"),
        })

    op = data.get("opening") or {}
    payload = {
        "source": db_type,
        "fen": fen,
        "total_games": tot,
        "opening": op.get("name", ""),
        "eco": op.get("eco", ""),
        "plan": lookup_plan_for_opening(op.get("name", ""), fen),
        "moves": moves_out,
    }
    with db_write() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO explorer_cache(cache_key, payload_json, fetched_at) VALUES(?, ?, ?)",
            (cache_key, json.dumps(payload), now_ms),
        )
    return payload


def explore_polyglot_book(fen: str, book_id: str) -> dict[str, Any]:
    with db_read() as conn:
        row = conn.execute("SELECT * FROM polyglot_books WHERE id = ?", (book_id,)).fetchone()
    if not row:
        return {"source": "polyglot", "fen": fen, "total_games": 0, "moves": [], "error": "Book not found"}
    path = Path(row["file_path"])
    if not path.exists():
        return {"source": "polyglot", "fen": fen, "total_games": 0, "moves": [], "error": "Book file missing"}

    board = chess.Board(fen)
    entries = []
    with chess.polyglot.open_reader(str(path)) as reader:
        for e in reader.find_all(board):
            entries.append({"uci": e.move.uci(), "san": board.san(e.move), "games": int(e.weight), "weight": int(e.weight), "white": 0, "draws": 0, "black": 0})
    tot = sum(e["weight"] for e in entries)
    for e in entries:
        e["pct"] = round(e["weight"] / max(1, tot) * 100.0, 1)
    return {"source": f"polyglot:{row['name']}", "fen": fen, "total_games": tot, "moves": entries[:15], "plan": lookup_plan_for_opening("", fen)}


def compute_repertoire_leak_radar(min_games: int = 3) -> dict[str, Any]:
    """
    Game-Informed Opening Leak Radar:
    Mines ALL synced games to locate exact opening prefixes (plies 4..8) where the player
    systematically bleeds Elo compared to their baseline, ranked by Expected Elo Recovery!
    Fingerprint-cached in SQLite until new games arrive.
    """
    with db_read() as conn:
        fp_row = conn.execute(
            "SELECT COUNT(*) AS cnt, COALESCE(MAX(played_at), 0) AS mx FROM games WHERE source != 'master'"
        ).fetchone()
        leak_cache_key = f"leaks_v1|min:{min_games}|n:{fp_row['cnt']}|mx:{fp_row['mx']}"
    cached = cache_get_json(leak_cache_key)
    if isinstance(cached, dict):
        return cached

    with db_read() as conn:
        raw_games = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, focus_color, focus_result, status, plies_count, time_control, clocks_json,
                       rating_diff, white_elo, black_elo, opening_name, opening_family, pgn
                FROM games WHERE source != 'master'
                ORDER BY played_at DESC LIMIT 600
                """
            ).fetchall()
        ]

    # Filter out AFK timeouts, abandoned games, and early RL-interruption resignations
    # so transient non-chess interruptions NEVER pollute Opening Leak Radar or Repertoire Patches!
    games = []
    excluded_transient = 0
    for g in raw_games:
        is_tr, _ = classify_transient_game(g)
        if is_tr:
            excluded_transient += 1
            continue
        games.append(g)

    if not games:
        return {
            "total_games_scanned": 0,
            "excluded_transient_games": excluded_transient,
            "white_baseline_pct": 50.0,
            "black_baseline_pct": 50.0,
            "leaks": [],
            "strengths": [],
        }

    w_scores = [1.0 if g["focus_result"] == "win" else (0.5 if g["focus_result"] == "draw" else 0.0) for g in games if g["focus_color"] == "white"]
    b_scores = [1.0 if g["focus_result"] == "win" else (0.5 if g["focus_result"] == "draw" else 0.0) for g in games if g["focus_color"] == "black"]
    w_base = sum(w_scores) / max(1, len(w_scores))
    b_base = sum(b_scores) / max(1, len(b_scores))

    # Group by exact 6-ply (3 full moves) & 4-ply (2 full moves) move prefixes!
    prefix_buckets: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)

    for g in games:
        pg = chess.pgn.read_game(io.StringIO(g["pgn"]))
        if not pg:
            continue
        bd = pg.board()
        sans, ucis = [], []
        for mv in list(pg.mainline_moves())[:10]:
            sans.append(bd.san(mv))
            ucis.append(mv.uci())
            bd.push(mv)
        if len(sans) < 4:
            continue
        sc = 1.0 if g["focus_result"] == "win" else (0.5 if g["focus_result"] == "draw" else 0.0)
        opp_elo = g["black_elo"] if g["focus_color"] == "white" else g["white_elo"]
        # Index 6-ply signature if available, else 4-ply
        depth = 6 if len(sans) >= 6 else 4
        key_str = " ".join(sans[:depth])
        prefix_buckets[(g["focus_color"], key_str)].append({
            "game_id": g["id"], "score": sc, "rdiff": g["rating_diff"] or 0,
            "opp_elo": opp_elo, "opening": g["opening_name"], "family": g["opening_family"],
            "sans": sans, "ucis": ucis,
        })

    leaks = []
    strengths = []
    for (col, line_str), items in prefix_buckets.items():
        if len(items) < min_games:
            continue
        n = len(items)
        avg_sc = sum(x["score"] for x in items) / n
        net_elo = sum(x["rdiff"] for x in items)
        avg_opp = sum(x["opp_elo"] for x in items) / n
        sc_c = max(0.03, min(0.97, avg_sc))
        perf = round(float(avg_opp - 400.0 * math.log10(1.0 / sc_c - 1.0)), 0)
        base = w_base if col == "white" else b_base
        # Expected Elo recovery if lifted to 52%
        elo_recovery = round(n * max(0.0, 0.52 - avg_sc) * 6.5, 1)

        # Replay prefix to get target FEN
        b = chess.Board()
        prefix_ucis = items[0]["ucis"][: len(line_str.split())]
        for u in prefix_ucis:
            b.push_uci(u)

        # Find most common next move player actually played!
        next_ply_idx = len(prefix_ucis)
        my_turn_at_end = (b.turn == chess.WHITE and col == "white") or (b.turn == chess.BLACK and col == "black")
        common_next = Counter(x["sans"][next_ply_idx] for x in items if len(x["sans"]) > next_ply_idx).most_common(2)

        entry = {
            "id": hashlib.sha1(f"{col}:{line_str}".encode()).hexdigest()[:10],
            "color": col,
            "line_san": line_str,
            "prefix_ucis": prefix_ucis,
            "fen": b.fen(),
            "opening": Counter(x["opening"] for x in items).most_common(1)[0][0],
            "opening_family": Counter(x["family"] for x in items).most_common(1)[0][0],
            "games": n,
            "score_pct": round(avg_sc * 100.0, 1),
            "net_elo": net_elo,
            "perf_elo": perf,
            "elo_recovery": elo_recovery,
            "my_turn_next": my_turn_at_end,
            "common_continuations": [{"san": s, "count": c} for s, c in common_next],
            "sample_game_ids": [x["game_id"] for x in items[:4]],
            "plan": lookup_plan_for_opening(items[0]["opening"], b.fen()),
        }
        if avg_sc < 0.46 or net_elo <= -10:
            leaks.append(entry)
        elif avg_sc >= 0.57 and n >= max(3, min_games):
            strengths.append(entry)

    leaks.sort(key=lambda x: (x["elo_recovery"], -x["net_elo"]), reverse=True)
    strengths.sort(key=lambda x: (x["net_elo"], x["games"]), reverse=True)

    result = {
        "total_games_scanned": len(games),
        "excluded_transient_games": excluded_transient,
        "white_baseline_pct": round(w_base * 100.0, 1),
        "black_baseline_pct": round(b_base * 100.0, 1),
        "leaks": leaks[:10],
        "strengths": strengths[:6],
    }
    cache_put_json(leak_cache_key, result)
    return result


def generate_repertoire_from_leaks(max_leaks: int = 5) -> dict[str, Any]:
    """
    Game-Informed Opening Trainer Generator:
    Takes the top bleeding lines from Repertoire Leak Radar, computes Stockfish 19's
    recommended sound reply + Maia-3 opponent continuation, and builds an FSRS
    Opening Repertoire complete with:
      - Conceptual Plan Note (Template Theory)
      - Counterfactual Refutation Note ("Why your old line bled Elo")
      - Frequency-weighted priority scores & parent-child DAG keys!
    """
    radar = compute_repertoire_leak_radar(min_games=2)
    leaks = radar["leaks"][:max_leaks]
    if not leaks:
        radar = compute_repertoire_leak_radar(min_games=1)
        leaks = radar["leaks"][:max_leaks]
    if not leaks:
        return {"created_cards": 0, "repertoires": [], "message": "No bleeding opening lines detected yet (sync more games first)."}

    sf = StockfishService.get()
    maia = Maia3Service.get()
    now_ms = int(time.time() * 1000)
    created_cards = 0
    rep_ids = set()

    with db_write() as conn:
        for leak in leaks:
            col = leak["color"]
            rep_id = f"rep_auto_leaks_{col}"
            rep_name = f"Game-Informed Leak Patch ({col.title()})"
            conn.execute(
                """
                INSERT OR IGNORE INTO repertoires(id, name, color, description, opening_family, source, target_elo_recovery, created_at)
                VALUES (?, ?, ?, ?, ?, 'auto_leak', ?, ?)
                """,
                (
                    rep_id, rep_name, col,
                    f"Auto-generated from your worst-scoring {col} opening branches, weighted by your actual opponents' frequencies.",
                    leak["opening_family"], leak["elo_recovery"], now_ms,
                ),
            )
            rep_ids.add(rep_id)

            # Walk the prefix moves and create 2 progressive FSRS nodes starting where it's the player's turn!
            bd = chess.Board()
            setup = []
            for u in leak["prefix_ucis"]:
                bd.push_uci(u)
                setup.append(u)

            target_turn = chess.WHITE if col == "white" else chess.BLACK
            parent_fkey = ""

            # If it's opponent's turn at end of prefix, advance 1 ply using opponent's most common move or Maia top-1
            if bd.turn != target_turn and not bd.is_game_over():
                opp_mv = None
                if leak["common_continuations"]:
                    try:
                        opp_mv = bd.parse_san(leak["common_continuations"][0]["san"])
                    except Exception:
                        opp_mv = None
                if opp_mv is None:
                    qe = sf.quick_eval(bd, depth=10)
                    if qe["best_uci"]:
                        opp_mv = chess.Move.from_uci(qe["best_uci"])
                if opp_mv and opp_mv in bd.legal_moves:
                    bd.push(opp_mv)
                    setup.append(opp_mv.uci())

            # Create 2 consecutive player decision cards along the repair branch (Template + follow-up!)
            for step_i in range(2):
                if bd.is_game_over() or bd.turn != target_turn:
                    break
                # Human-aligned practical move selection (SF MultiPV=3 × Maia-3 2100!)
                # Avoids obscure computer flank moves when a natural human move is within 0.40 pawns!
                pick = select_practical_repertoire_move(bd, sf, maia, human_elo=2100, max_cp_loss=40.0)
                best_uci = pick["uci"]
                best_san = pick["san"]
                if not best_uci:
                    break

                fen = bd.fen()
                fkey = normalize_fen_key(fen)
                cid = f"op_{rep_id}_{hashlib.sha1(fkey.encode()).hexdigest()[:10]}"

                # Build concrete, SPOILER-FREE plan cue grounded in the actual position!
                eco_plan = lookup_plan_for_opening(leak["opening"], fen)
                try:
                    exp = explain_move_concretely(fen, best_uci)
                    raw_hint = exp["reasons"][0] if exp.get("reasons") else eco_plan
                    # Ensure the exact SAN move string is never spoiled in the pre-solve cue!
                    plan_txt = raw_hint.replace(best_san, "the key move") if best_san in raw_hint else raw_hint
                except Exception:
                    plan_txt = eco_plan

                ref_txt = (
                    f"You score only {leak['score_pct']}% ({leak['net_elo']:+d} Elo across {leak['games']} games) after {leak['line_san']}. "
                    f"Find the clean, practical move that neutralizes this sideline without falling into autopilot."
                )
                anchor_txt = f"Faced {leak['games']}× in your real games (estimated +{leak['elo_recovery']} Elo recovery)."

                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO training_cards(
                        id, card_type, repertoire_id, color, fen, fen_key,
                        setup_moves_json, parent_fen_key,
                        solution_uci, solution_san, solution_line_json,
                        title, plan_note, refutation_note, game_anchor_note,
                        motifs_json, opening_family, fan_count, opp_frequency, priority_score, due_at, created_at
                    ) VALUES (?, 'opening', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cid, rep_id, col, fen, fkey,
                        json.dumps(setup), parent_fkey,
                        best_uci, best_san, json.dumps(pick["pv_ucis"][:6]),
                        f"{leak['opening_family']} Patch — Move {bd.fullmove_number}",
                        plan_txt, ref_txt, anchor_txt,
                        json.dumps(["opening_leak_patch", "anti_einstellung"]),
                        leak["opening_family"], max(1, len(leak["common_continuations"])),
                        float(leak["games"]), round(50.0 + leak["elo_recovery"], 1), now_ms, now_ms,
                    ),
                )
                if cur.rowcount > 0:
                    created_cards += 1

                # Advance our move + Maia's most likely opponent human reply for step 2!
                parent_fkey = fkey
                bd.push_uci(best_uci)
                setup.append(best_uci)
                if not bd.is_game_over():
                    m_out = maia.analyze_game_positions([bd], 1600, 1600, include_skill_gradient=False)[0]
                    if m_out["top_moves"]:
                        rep_u = m_out["top_moves"][0]["uci"]
                        bd.push_uci(rep_u)
                        setup.append(rep_u)
                    else:
                        break

        if created_cards > 0:
            conn.execute(
                "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('days', 'opening_leak_patch_generated', ?, ?, ?)",
                (f"Built {created_cards} frequency-weighted FSRS opening drill card(s) from your top {len(leaks)} bleeding lines.", json.dumps({"leaks": len(leaks), "cards": created_cards}), now_ms),
            )

    return {"created_cards": created_cards, "repertoires": list(rep_ids), "leaks_patched": len(leaks)}
