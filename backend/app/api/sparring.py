from __future__ import annotations

import asyncio
import hashlib
import io
import json
import math
import random
import time
from typing import Any

import chess
import chess.pgn
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService, cp_to_win_pct
from app.db.database import db_read, db_write, get_settings
from app.db.seed import normalize_fen_key
from app.services.sync_service import _index_game_light_positions, _upsert_game_record

router = APIRouter(prefix="/api/sparring", tags=["sparring"])


class SparringMoveReq(BaseModel):
    fen: str
    bot_engine: str = "maia"  # maia | stockfish
    bot_elo: int = 1500
    player_elo: int = 1500
    temperature: float = 0.35
    repertoire_id: str = ""
    last_player_fen: str = ""
    last_player_uci: str = ""
    include_coach_eval: bool = True


class SparringHintReq(BaseModel):
    fen: str
    player_elo: int = 1500


class SaveSparringGameReq(BaseModel):
    start_fen: str = chess.STARTING_FEN
    uci_moves: list[str]
    player_color: str = "white"
    bot_engine: str = "maia"  # maia | stockfish
    bot_elo: int = 1500
    player_elo: int = 1500
    result: str = "*"
    termination: str = "normal"
    mode_label: str = "Maia Sparring"
    auto_analyze: bool = True


def _game_over_info(bd: chess.Board) -> tuple[bool, str, str]:
    if not bd.is_game_over(claim_draw=True):
        return False, "*", ""
    if bd.is_checkmate():
        res = "0-1" if bd.turn == chess.WHITE else "1-0"
        return True, res, "checkmate"
    if bd.is_stalemate():
        return True, "1/2-1/2", "stalemate"
    if bd.is_insufficient_material():
        return True, "1/2-1/2", "insufficient"
    if bd.can_claim_threefold_repetition():
        return True, "1/2-1/2", "repetition"
    if bd.can_claim_fifty_moves():
        return True, "1/2-1/2", "fifty_moves"
    return True, "1/2-1/2", "draw"


def _sample_maia_move(
    bd: chess.Board,
    all_probs: dict[str, float],
    temperature: float,
) -> tuple[chess.Move, float]:
    legal = list(bd.legal_moves)
    if not legal:
        raise ValueError("No legal moves")
    if not all_probs:
        mv = random.choice(legal)
        return mv, 1.0 / len(legal)

    scored: list[tuple[chess.Move, float]] = []
    for mv in legal:
        p = float(all_probs.get(mv.uci(), 0.0))
        scored.append((mv, max(1e-6, p)))
    scored.sort(key=lambda x: x[1], reverse=True)

    temp = max(0.0, min(1.5, float(temperature)))
    if temp <= 0.05:
        return scored[0]

    # Top-k nucleus filter so Maia doesn't pick 0.01% nonsense moves
    top_k = scored[:8]
    inv_t = 1.0 / temp
    weights = [math.pow(p, inv_t) for _, p in top_k]
    total_w = sum(weights)
    if total_w <= 0:
        return top_k[0]
    r = random.random() * total_w
    acc = 0.0
    for (mv, p), w in zip(top_k, weights):
        acc += w
        if acc >= r:
            return mv, p
    return top_k[0]


def _lookup_repertoire_opponent_moves(rep_id: str, fen_key: str) -> list[tuple[str, float]]:
    """
    Find opponent moves from a repertoire's saved lines that transition from `fen_key`
    to one of the repertoire's player-decision cards.
    """
    if not rep_id:
        return []
    out: dict[str, float] = {}
    with db_read() as conn:
        rows = conn.execute(
            "SELECT setup_moves_json, opp_frequency FROM training_cards WHERE repertoire_id = ?",
            (rep_id,),
        ).fetchall()
    for r in rows:
        try:
            setup = json.loads(r["setup_moves_json"] or "[]")
        except Exception:
            continue
        if not setup:
            continue
        b = chess.Board()
        for uci in setup:
            cur_key = normalize_fen_key(b.fen())
            try:
                mv = chess.Move.from_uci(uci)
            except ValueError:
                break
            if mv not in b.legal_moves:
                break
            if cur_key == fen_key:
                freq = float(r["opp_frequency"] or 1.0)
                out[uci] = max(out.get(uci, 0.0), max(0.05, freq))
                break
            b.push(mv)
    return sorted(out.items(), key=lambda x: x[1], reverse=True)


def _lookup_repertoire_expected_move(rep_id: str, fen_key: str) -> dict[str, str] | None:
    if not rep_id:
        return None
    with db_read() as conn:
        row = conn.execute(
            "SELECT solution_uci, solution_san, plan_note FROM training_cards WHERE repertoire_id = ? AND fen_key = ? LIMIT 1",
            (rep_id, fen_key),
        ).fetchone()
    if not row:
        return None
    return {
        "solution_uci": row["solution_uci"],
        "solution_san": row["solution_san"],
        "plan_note": row["plan_note"] or "",
    }


def _evaluate_player_move(
    last_fen: str,
    last_uci: str,
    rep_id: str,
) -> dict[str, Any] | None:
    if not last_fen or not last_uci:
        return None
    try:
        bd = chess.Board(last_fen)
        mv = chess.Move.from_uci(last_uci)
        if mv not in bd.legal_moves:
            return None
        played_san = bd.san(mv)
    except Exception:
        return None

    sf = StockfishService.get()
    before = sf.quick_eval(bd, depth=10, min_cached_depth=8)
    best_uci = before.get("best_uci", "")
    best_san = before.get("best_san", "")
    best_win = float(before.get("win_stm", 50.0))

    bd_after = bd.copy(stack=False)
    bd_after.push(mv)
    if bd_after.is_checkmate():
        played_win = 100.0
    elif bd_after.is_game_over():
        played_win = 50.0
    elif last_uci == best_uci:
        played_win = best_win
    else:
        after = sf.quick_eval(bd_after, depth=10, min_cached_depth=8)
        played_win = 100.0 - float(after.get("win_stm", 50.0))

    delta_win = max(0.0, best_win - played_win)
    if last_uci == best_uci or delta_win < 1.5:
        label = "best"
    elif delta_win < 5.0:
        label = "good"
    elif delta_win < 10.0:
        label = "inaccuracy"
    elif delta_win < 18.0:
        label = "mistake"
    else:
        label = "blunder"

    rep_note = None
    if rep_id:
        exp = _lookup_repertoire_expected_move(rep_id, normalize_fen_key(last_fen))
        if exp:
            rep_note = {
                "in_book": exp["solution_uci"] == last_uci,
                "expected_san": exp["solution_san"],
                "expected_uci": exp["solution_uci"],
                "plan_note": exp["plan_note"],
            }

    return {
        "played_san": played_san,
        "played_uci": last_uci,
        "best_san": best_san,
        "best_uci": best_uci,
        "delta_win": round(delta_win, 1),
        "label": label,
        "repertoire_check": rep_note,
    }


@router.post("/move")
async def play_maia_move(req: SparringMoveReq) -> dict[str, Any]:
    try:
        bd = chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")

    bot_engine = "stockfish" if (req.bot_engine or "").strip().lower() == "stockfish" else "maia"
    bot_elo = max(800, min(3200 if bot_engine == "stockfish" else 2600, int(req.bot_elo)))
    player_elo = max(600, min(2600, int(req.player_elo)))

    player_fb = None
    if req.include_coach_eval and req.last_player_fen and req.last_player_uci:
        player_fb = await asyncio.to_thread(
            _evaluate_player_move, req.last_player_fen, req.last_player_uci, req.repertoire_id
        )

    over, res, term = _game_over_info(bd)
    if over:
        return {
            "bot_engine": bot_engine,
            "bot_move_uci": None,
            "bot_move_san": None,
            "new_fen": bd.fen(),
            "in_repertoire_book": False,
            "maia_top_moves": [],
            "human_win_pct_white": 100.0 if res == "1-0" else (0.0 if res == "0-1" else 50.0),
            "sf_eval_cp_white": 1000.0 if res == "1-0" else (-1000.0 if res == "0-1" else 0.0),
            "sf_win_pct_white": 100.0 if res == "1-0" else (0.0 if res == "0-1" else 50.0),
            "player_feedback": player_fb,
            "game_over": True,
            "result": res,
            "termination": term,
        }

    def _choose_and_eval() -> dict[str, Any]:
        # Repertoire book override works for BOTH Maia-3 and Stockfish 19 sparring
        rep_moves = _lookup_repertoire_opponent_moves(req.repertoire_id, normalize_fen_key(bd.fen()))
        in_rep = False
        chosen_mv: chess.Move | None = None
        chosen_prob = 0.0
        top_moves: list[dict[str, Any]] = []
        hum_win_w = 50.0

        if bot_engine == "maia":
            w_elo = bot_elo if bd.turn == chess.WHITE else player_elo
            b_elo = bot_elo if bd.turn == chess.BLACK else player_elo
            m_out = Maia3Service.get().analyze_game_positions(
                [bd], w_elo, b_elo, include_skill_gradient=False
            )[0]
            all_probs: dict[str, float] = m_out.get("all_probs") or {}
            top_moves = m_out.get("top_moves", [])[:5]
            hum_stm = float(m_out.get("human_win_pct", 50.0))
            hum_win_w = hum_stm if bd.turn == chess.WHITE else (100.0 - hum_stm)

            if rep_moves:
                weighted: list[tuple[chess.Move, float]] = []
                for uci, freq in rep_moves:
                    try:
                        mv = chess.Move.from_uci(uci)
                        if mv in bd.legal_moves:
                            mp = float(all_probs.get(uci, 0.15))
                            weighted.append((mv, max(0.02, mp) * freq))
                    except ValueError:
                        continue
                if weighted:
                    in_rep = True
                    tot = sum(w for _, w in weighted)
                    r = random.random() * tot
                    acc = 0.0
                    for mv, w in weighted:
                        acc += w
                        if acc >= r:
                            chosen_mv = mv
                            chosen_prob = float(all_probs.get(mv.uci(), 0.0))
                            break
                    if chosen_mv is None:
                        chosen_mv = weighted[0][0]
                        chosen_prob = float(all_probs.get(chosen_mv.uci(), 0.0))

            if chosen_mv is None:
                chosen_mv, chosen_prob = _sample_maia_move(bd, all_probs, req.temperature)
        else:
            # Stockfish 19 opponent (calibrated UCI_Elo or Max full strength)
            if rep_moves:
                weighted_sf: list[tuple[chess.Move, float]] = []
                for uci, freq in rep_moves:
                    try:
                        mv = chess.Move.from_uci(uci)
                        if mv in bd.legal_moves:
                            weighted_sf.append((mv, max(0.05, freq)))
                    except ValueError:
                        continue
                if weighted_sf:
                    in_rep = True
                    chosen_mv = random.choices(
                        [m for m, _ in weighted_sf],
                        weights=[w for _, w in weighted_sf],
                        k=1,
                    )[0]
                    chosen_prob = 1.0
                    top_moves = [{"uci": chosen_mv.uci(), "san": bd.san(chosen_mv), "prob": 1.0}]

            if chosen_mv is None:
                chosen_mv, top_moves = StockfishService.get().play_sparring_move(
                    bd, bot_elo=bot_elo, temperature=req.temperature
                )
                chosen_prob = float(top_moves[0].get("prob", 1.0)) if top_moves else 1.0

        bot_san = bd.san(chosen_mv)
        bot_uci = chosen_mv.uci()
        bd_next = bd.copy(stack=False)
        bd_next.push(chosen_mv)

        next_over, next_res, next_term = _game_over_info(bd_next)

        # Quick eval after opponent's move (from White POV)
        if next_over:
            sf_cp_w = 1000.0 if next_res == "1-0" else (-1000.0 if next_res == "0-1" else 0.0)
            sf_win_w = 100.0 if next_res == "1-0" else (0.0 if next_res == "0-1" else 50.0)
            hum_win_w = sf_win_w
        else:
            sf_q = StockfishService.get().quick_eval(bd_next, depth=10, min_cached_depth=8)
            cp_stm = float(sf_q.get("cp_stm", 0.0))
            sf_cp_w = cp_stm if bd_next.turn == chess.WHITE else -cp_stm
            sf_win_w = cp_to_win_pct(sf_cp_w)
            if bot_engine == "stockfish":
                if req.include_coach_eval and Maia3Service.get().ensure_loaded():
                    m_after = Maia3Service.get().analyze_game_positions(
                        [bd_next], player_elo, player_elo, include_skill_gradient=False
                    )[0]
                    hum_stm = float(m_after.get("human_win_pct", 50.0))
                    hum_win_w = hum_stm if bd_next.turn == chess.WHITE else (100.0 - hum_stm)
                else:
                    hum_win_w = sf_win_w

        return {
            "bot_engine": bot_engine,
            "bot_move_uci": bot_uci,
            "bot_move_san": bot_san,
            "bot_move_prob": round(chosen_prob, 3),
            "new_fen": bd_next.fen(),
            "in_repertoire_book": in_rep,
            "maia_top_moves": top_moves,
            "human_win_pct_white": round(hum_win_w, 1),
            "sf_eval_cp_white": round(sf_cp_w, 1),
            "sf_win_pct_white": round(sf_win_w, 1),
            "player_feedback": player_fb,
            "game_over": next_over,
            "result": next_res,
            "termination": next_term,
        }

    return await asyncio.to_thread(_choose_and_eval)


@router.post("/hint")
async def get_sparring_hint(req: SparringHintReq) -> dict[str, Any]:
    try:
        bd = chess.Board(req.fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid FEN: {exc}")
    if bd.is_game_over():
        return {"best_uci": "", "best_san": "", "pv_san": [], "maia_top": []}

    def _compute() -> dict[str, Any]:
        sf_q = StockfishService.get().quick_eval(bd, depth=12, min_cached_depth=10)
        pv_san: list[str] = []
        b2 = bd.copy(stack=False)
        for u in (sf_q.get("pv_ucis") or [])[:5]:
            try:
                mv = chess.Move.from_uci(u)
                if mv in b2.legal_moves:
                    pv_san.append(b2.san(mv))
                    b2.push(mv)
            except ValueError:
                break
        m_out = Maia3Service.get().analyze_game_positions(
            [bd], req.player_elo, req.player_elo, include_skill_gradient=False
        )[0]
        return {
            "best_uci": sf_q.get("best_uci", ""),
            "best_san": sf_q.get("best_san", ""),
            "cp_stm": sf_q.get("cp_stm", 0.0),
            "win_stm": sf_q.get("win_stm", 50.0),
            "pv_san": pv_san,
            "maia_top": m_out.get("top_moves", [])[:4],
        }

    return await asyncio.to_thread(_compute)


@router.post("/save-game")
def save_sparring_game(req: SaveSparringGameReq) -> dict[str, Any]:
    if not req.uci_moves:
        raise HTTPException(400, "No moves to save")
    try:
        bd = chess.Board(req.start_fen)
    except ValueError as exc:
        raise HTTPException(400, f"Invalid start FEN: {exc}")

    settings = get_settings()
    player_name = settings.get("focus_username") or "You"
    is_sf = (req.bot_engine or "").strip().lower() == "stockfish"
    if is_sf:
        bot_name = "Stockfish 19 (Max)" if req.bot_elo >= 3200 else f"Stockfish 19 ({req.bot_elo})"
        default_event = "Stockfish Sparring"
    else:
        bot_name = f"Maia-{req.bot_elo}"
        default_event = "Maia Sparring"
    is_white = req.player_color == "white"
    white_name = player_name if is_white else bot_name
    black_name = bot_name if is_white else player_name
    white_elo = req.player_elo if is_white else req.bot_elo
    black_elo = req.bot_elo if is_white else req.player_elo

    game = chess.pgn.Game()
    game.headers["Event"] = req.mode_label or default_event
    game.headers["Site"] = "Pavlov Sparring"
    game.headers["Date"] = time.strftime("%Y.%m.%d")
    game.headers["White"] = white_name
    game.headers["Black"] = black_name
    game.headers["WhiteElo"] = str(white_elo)
    game.headers["BlackElo"] = str(black_elo)
    game.headers["Result"] = req.result or "*"
    if req.start_fen.strip() != chess.STARTING_FEN:
        game.setup(bd)

    node = game
    for uci in req.uci_moves:
        mv = chess.Move.from_uci(uci)
        if mv not in bd.legal_moves:
            break
        node = node.add_variation(mv)
        bd.push(mv)

    pgn_str = str(game)
    now_ms = int(time.time() * 1000)
    ext_id = hashlib.sha1(f"{now_ms}:{pgn_str}".encode()).hexdigest()[:14]
    gid = f"spar_{ext_id}"

    res = req.result or "*"
    if res == "1-0":
        focus_res = "win" if is_white else "loss"
    elif res == "0-1":
        focus_res = "loss" if is_white else "win"
    else:
        focus_res = "draw"

    with db_write() as conn:
        _upsert_game_record(
            conn,
            {
                "id": gid,
                "source": "sparring",
                "external_id": ext_id,
                "url": "",
                "white": white_name,
                "black": black_name,
                "white_elo": white_elo,
                "black_elo": black_elo,
                "focus_player": player_name,
                "focus_color": "white" if is_white else "black",
                "result": res,
                "focus_result": focus_res,
                "status": req.termination or "normal",
                "time_control": "sparring",
                "speed": "rapid",
                "rated": 0,
                "eco": "",
                "opening_name": req.mode_label or default_event,
                "opening_family": req.mode_label or default_event,
                "played_at": now_ms,
                "plies_count": len(req.uci_moves),
                "rating_diff": 0,
                "pgn": pgn_str,
                "clocks_json": "[]",
                "analysis_status": "pending" if req.auto_analyze else "indexed",
                "briefing_seen": 0 if req.auto_analyze else 1,
                "created_at": now_ms,
            },
        )
        plies_cnt, eco2, op2, _ = _index_game_light_positions(conn, gid, pgn_str, "white" if is_white else "black")
        if plies_cnt > 0 and op2:
            conn.execute(
                "UPDATE games SET plies_count = ?, eco = COALESCE(NULLIF(eco,''), ?), opening_name = ?, opening_family = ? WHERE id = ?",
                (plies_cnt, eco2, op2, op2.split(":")[0].strip(), gid),
            )

    return {"id": gid, "queued_for_analysis": req.auto_analyze}
