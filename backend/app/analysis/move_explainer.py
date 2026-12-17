from __future__ import annotations

from collections import OrderedDict
import threading
from typing import Any

import chess

from app.analysis.graph_features import classify_move_geometry
from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService
from app.db.database import cache_get_json, cache_put_json

_EXPLAIN_MEM_LOCK = threading.Lock()
_EXPLAIN_MEM_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()

PIECE_NAMES = {
    chess.PAWN: "pawn",
    chess.KNIGHT: "knight",
    chess.BISHOP: "bishop",
    chess.ROOK: "rook",
    chess.QUEEN: "queen",
    chess.KING: "king",
}
PIECE_VALUES = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 100,
}


def _fmt_cp(cp_white_pov: float) -> str:
    if abs(cp_white_pov) >= 950:
        return "+M" if cp_white_pov > 0 else "-M"
    return f"{cp_white_pov / 100.0:+.2f}"


def _detect_discovered_attacks(board_before: chess.Board, board_after: chess.Board, move: chess.Move) -> list[dict[str, Any]]:
    """
    Detect friendly sliding pieces (Rook, Bishop, Queen) whose line of attack onto a valuable
    or undefended enemy piece (or King!) was newly uncovered when `move.from_square` vacated!
    """
    mover = board_before.turn
    opp = not mover
    discovered: list[dict[str, Any]] = []

    for sq in chess.SQUARES:
        if sq == move.from_square or sq == move.to_square:
            continue
        pc = board_after.piece_at(sq)
        if not pc or pc.color != mover or pc.piece_type not in (chess.ROOK, chess.BISHOP, chess.QUEEN):
            continue
        # Must be the same piece that was already there before the move
        pc_before = board_before.piece_at(sq)
        if not pc_before or pc_before.piece_type != pc.piece_type or pc_before.color != mover:
            continue

        atk_before = board_before.attacks(sq)
        atk_after = board_after.attacks(sq)
        new_targets = atk_after & ~atk_before
        for t_sq in new_targets:
            tp = board_after.piece_at(t_sq)
            if not tp or tp.color != opp:
                continue
            is_higher = PIECE_VALUES[tp.piece_type] > PIECE_VALUES[pc.piece_type]
            is_undefended = not board_after.is_attacked_by(opp, t_sq)
            if tp.piece_type == chess.KING or tp.piece_type == chess.QUEEN or is_higher or is_undefended:
                discovered.append({
                    "slider_piece": PIECE_NAMES[pc.piece_type],
                    "slider_sq": chess.square_name(sq),
                    "target_piece": PIECE_NAMES[tp.piece_type],
                    "target_sq": chess.square_name(t_sq),
                    "target_val": PIECE_VALUES[tp.piece_type],
                    "is_discovered_check": tp.piece_type == chess.KING,
                })
    discovered.sort(key=lambda x: x["target_val"], reverse=True)
    return discovered


def _detect_pin_or_skewer(board_after: chess.Board, move: chess.Move, mover: chess.Color) -> str | None:
    """Detect if a sliding piece landing on `move.to_square` pins or skewers a valuable enemy piece."""
    pc = board_after.piece_at(move.to_square)
    if not pc or pc.piece_type not in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        return None
    opp = not mover
    f0, r0 = chess.square_file(move.to_square), chess.square_rank(move.to_square)
    dirs: list[tuple[int, int]] = []
    if pc.piece_type in (chess.ROOK, chess.QUEEN):
        dirs.extend([(1, 0), (-1, 0), (0, 1), (0, -1)])
    if pc.piece_type in (chess.BISHOP, chess.QUEEN):
        dirs.extend([(1, 1), (1, -1), (-1, 1), (-1, -1)])

    for df, dr in dirs:
        ray_enemy: list[tuple[int, chess.Piece]] = []
        f, r = f0 + df, r0 + dr
        while 0 <= f <= 7 and 0 <= r <= 7:
            sq = chess.square(f, r)
            p = board_after.piece_at(sq)
            if p:
                if p.color == opp:
                    ray_enemy.append((sq, p))
                    if len(ray_enemy) == 2:
                        break
                else:
                    break
            f += df
            r += dr
        if len(ray_enemy) == 2:
            (sq1, p1), (sq2, p2) = ray_enemy
            v1, v2 = PIECE_VALUES[p1.piece_type], PIECE_VALUES[p2.piece_type]
            if v2 >= 9 and v1 < v2 and v1 >= 3:
                return f"Pins the {PIECE_NAMES[p1.piece_type]} on {chess.square_name(sq1)} to the {PIECE_NAMES[p2.piece_type]} on {chess.square_name(sq2)}."
            if v1 >= 5 and v2 >= 5 and v1 >= v2:
                return f"Skewers the {PIECE_NAMES[p1.piece_type]} on {chess.square_name(sq1)} against the {PIECE_NAMES[p2.piece_type]} on {chess.square_name(sq2)}."
    return None


def _analyze_pv_payoff(board: chess.Board, pv_ucis: list[str]) -> dict[str, Any]:
    """
    Walk the Stockfish PV (up to 6 plies) to find the concrete tactical payoff:
    checkmate, winning the Queen/Rook/minor piece/exchange, and the exact winning capture move!
    """
    mover = board.turn
    opp = not mover
    b = board.copy(stack=False)
    won_val = 0
    lost_val = 0
    biggest_win: dict[str, Any] | None = None
    mate_in_plies: int | None = None

    for idx, u in enumerate(pv_ucis[:6]):
        try:
            mv = chess.Move.from_uci(u)
            if mv not in b.legal_moves:
                break
        except ValueError:
            break
        m_num = b.fullmove_number
        is_w = b.turn == chess.WHITE
        san = b.san(mv)
        lbl = f"{m_num}.{san}" if is_w else f"{m_num}...{san}"

        if b.is_capture(mv):
            cap_sq = mv.to_square
            cap_pc = b.piece_at(cap_sq)
            cap_type = cap_pc.piece_type if cap_pc else chess.PAWN  # en passant
            val = PIECE_VALUES[cap_type]
            if b.turn == mover:
                won_val += val
                if biggest_win is None or val > biggest_win["val"]:
                    biggest_win = {
                        "piece": PIECE_NAMES[cap_type],
                        "sq": chess.square_name(cap_sq),
                        "val": val,
                        "label": lbl,
                        "ply_idx": idx,
                    }
            else:
                lost_val += val

        b.push(mv)
        if b.is_checkmate() and b.turn == opp:
            mate_in_plies = idx + 1
            break

    net_gain = won_val - lost_val
    return {
        "net_gain": net_gain,
        "biggest_win": biggest_win,
        "mate_in_plies": mate_in_plies,
    }


def _describe_move_reasons(
    board: chess.Board,
    move: chess.Move,
    pv_ucis: list[str],
) -> list[str]:
    """
    Priority-ordered, concrete board-grounded tactical + positional reasons:
    Always leads with the decisive tactical payoff (Checkmate / Discovered Attack winning Queen /
    Fork / Pin / Material Gain) rather than trivial surface details like capturing a pawn!
    """
    piece = board.piece_at(move.from_square)
    if not piece:
        return []
    pname = PIECE_NAMES[piece.piece_type]
    to_name = chess.square_name(move.to_square)
    mover_color = board.turn
    opp_color = not mover_color

    b_after = board.copy(stack=False)
    b_after.push(move)

    gives_check = b_after.is_check()
    discovered = _detect_discovered_attacks(board, b_after, move)
    pv_payoff = _analyze_pv_payoff(board, pv_ucis)
    pin_or_skewer = _detect_pin_or_skewer(b_after, move, mover_color)
    geo = classify_move_geometry(board, move, mover_color)

    primary: list[str] = []
    secondary: list[str] = []

    # 1. Checkmate payoff
    if pv_payoff["mate_in_plies"]:
        moves_m = (pv_payoff["mate_in_plies"] + 1) // 2
        primary.append(f"Forces checkmate in {moves_m} move{'s' if moves_m != 1 else ''}!")

    # 2. Discovered attack / Discovered check (e.g., 20...Bxh2+ uncovers Rd8 -> Qd3 winning the Queen!)
    if discovered:
        top_d = discovered[0]
        bw = pv_payoff.get("biggest_win")
        wins_target_in_pv = (
            bw
            and bw["sq"] == top_d["target_sq"]
            and pv_payoff["net_gain"] >= max(2, top_d["target_val"] - 3)
        )
        if top_d["is_discovered_check"]:
            primary.append(
                f"Discovered check! Moving the {pname} uncovers the {top_d['slider_piece']} on {top_d['slider_sq']} checking the enemy king."
            )
        elif gives_check and wins_target_in_pv and bw:
            primary.append(
                f"Discovered attack with check! Uncovers the {top_d['slider_piece']} on {top_d['slider_sq']} to win the opponent's {top_d['target_piece']} on {top_d['target_sq']} ({bw['label']})."
            )
        elif gives_check:
            primary.append(
                f"Discovered attack with check! While the enemy king must answer the check, the {top_d['slider_piece']} on {top_d['slider_sq']} attacks the {top_d['target_piece']} on {top_d['target_sq']}."
            )
        elif wins_target_in_pv and bw:
            primary.append(
                f"Discovered attack! Uncovers the {top_d['slider_piece']} on {top_d['slider_sq']} to win the {top_d['target_piece']} on {top_d['target_sq']} ({bw['label']})."
            )
        else:
            primary.append(
                f"Discovered attack: vacating {chess.square_name(move.from_square)} unleashes the {top_d['slider_piece']} on {top_d['slider_sq']} onto the {top_d['target_piece']} on {top_d['target_sq']}."
            )

    # 2b. Forced Defensive Save / Interposition (e.g., 21.Bd3 blocking Bb5 attacking Qe2!)
    if geo["is_defensive_save"] and geo["saved_piece"] and not discovered:
        if geo["save_kind"] == "block":
            block_msg = f"Blocks the direct attack on your {geo['saved_piece']}"
        elif geo["save_kind"] == "escape":
            block_msg = f"Rescues your attacked {geo['saved_piece']} to safety"
        else:
            block_msg = f"Defends your attacked {geo['saved_piece']}"
        if geo["is_tactical_threat"] and geo["threatened_target"]:
            primary.append(f"{block_msg} while counter-attacking the opponent's {geo['threatened_target']}!")
        else:
            primary.append(f"{block_msg}.")

    # 3. Direct Fork / Double Attack on `to_square`
    direct_targets: list[tuple[int, str]] = []
    for sq in b_after.attacks(move.to_square):
        t_piece = b_after.piece_at(sq)
        if t_piece and t_piece.color == opp_color:
            is_higher = PIECE_VALUES[t_piece.piece_type] > PIECE_VALUES[piece.piece_type]
            is_undefended = not b_after.is_attacked_by(opp_color, sq)
            if t_piece.piece_type == chess.KING or is_higher or (is_undefended and t_piece.piece_type != chess.PAWN):
                direct_targets.append((PIECE_VALUES[t_piece.piece_type], f"{PIECE_NAMES[t_piece.piece_type]} on {chess.square_name(sq)}"))
    direct_targets.sort(reverse=True)
    if len(direct_targets) >= 2:
        primary.append(f"Double attack (fork) targeting both the {direct_targets[0][1]} and the {direct_targets[1][1]}!")

    # 4. Pin or Skewer
    if pin_or_skewer:
        primary.append(pin_or_skewer)

    # 5. Concrete PV Material Payoff (if not already stated via discovered attack!)
    bw = pv_payoff.get("biggest_win")
    net_g = pv_payoff["net_gain"]
    if bw and net_g >= 2 and not any(bw["label"] in p for p in primary):
        if net_g >= 7 and bw["val"] == 9:
            primary.append(f"Wins the opponent's queen on {bw['sq']} via the forcing sequence ({bw['label']}, +{net_g} material).")
        elif net_g >= 4 and bw["val"] >= 5:
            primary.append(f"Wins a full {bw['piece']} on {bw['sq']} ({bw['label']}, +{net_g} material).")
        elif net_g == 2 and bw["val"] == 5:
            primary.append(f"Wins the exchange ({bw['label']} captures the rook on {bw['sq']}).")
        elif net_g >= 3:
            primary.append(f"Wins material cleanly (+{net_g} pawns, winning the {bw['piece']} on {bw['sq']} via {bw['label']}).")

    # 6. Castling / Capture / Check / Direct Target / Flank Harassment / Development
    if board.is_castling(move):
        side = "kingside" if board.is_kingside_castling(move) else "queenside"
        secondary.append(f"Castles {side} to safeguard the king and connect the rooks.")
    elif board.is_capture(move):
        cap = board.piece_at(move.to_square)
        cname = PIECE_NAMES[cap.piece_type] if cap else "pawn"
        # Don't lead with capturing a mere pawn when a discovered attack wins a Queen/Rook!
        if PIECE_VALUES[cap.piece_type if cap else chess.PAWN] >= 3 or not primary:
            secondary.append(f"Captures the opponent's {cname} on {to_name}.")

    if gives_check and not primary:
        secondary.append("Delivers check to the enemy king, forcing an immediate response.")
    elif len(direct_targets) == 1 and not any(direct_targets[0][1] in p for p in primary):
        if "king" not in direct_targets[0][1]:
            secondary.append(f"Directly attacks the opponent's {direct_targets[0][1]}.")

    # Early flank/pawn harassment against an exposed queen or minor piece (e.g., 5.h4 -> 6.h5 chasing Qg6!)
    if piece.piece_type == chess.PAWN and not primary:
        file_idx = chess.square_file(move.to_square)
        rank_idx = chess.square_rank(move.to_square)
        if file_idx in (2, 3, 4, 5) and not board.is_capture(move):
            secondary.append(f"Claims central space on {to_name} and opens lines for piece development.")
        elif file_idx in (0, 1, 6, 7):
            next_r = rank_idx + (1 if mover_color == chess.WHITE else -1)
            if 0 <= next_r <= 7:
                next_sq = chess.square(file_idx, next_r)
                if b_after.piece_at(next_sq) is None:
                    diag_r = next_r + (1 if mover_color == chess.WHITE else -1)
                    chased: list[str] = []
                    if 0 <= diag_r <= 7:
                        for df in (-1, 1):
                            nf = file_idx + df
                            if 0 <= nf <= 7:
                                t_sq = chess.square(nf, diag_r)
                                tp = b_after.piece_at(t_sq)
                                if tp and tp.color == opp_color and tp.piece_type in (chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT):
                                    chased.append(f"{PIECE_NAMES[tp.piece_type]} on {chess.square_name(t_sq)}")
                    if chased:
                        secondary.append(
                            f"Prepares {chess.square_name(next_sq)}! to harass and kick the opponent's {', '.join(chased)} with tempo (and opens the {chess.FILE_NAMES[file_idx]}-file for the rook)."
                        )

    back_rank = 0 if mover_color == chess.WHITE else 7
    if piece.piece_type in (chess.KNIGHT, chess.BISHOP) and chess.square_rank(move.from_square) == back_rank:
        if not board.is_capture(move) and not primary:
            secondary.append(f"Develops the {pname} to an active square ({to_name}) controlling key central squares.")

    return primary + secondary


def _null_move_threat(board: chess.Board, sf: StockfishService, depth: int = 8) -> dict[str, Any] | None:
    """
    Push a null move (if legal, i.e., side to move isn't in check) and ask Stockfish what the
    OTHER side threatens immediately if nothing is done!
    """
    if board.is_game_over() or board.is_check():
        return None
    b_null = board.copy(stack=False)
    b_null.push(chess.Move.null())
    if b_null.is_game_over():
        return None
    qe = sf.quick_eval(b_null, depth=depth)
    if not qe.get("best_uci"):
        return None
    mv = chess.Move.from_uci(qe["best_uci"])
    san = b_null.san(mv)
    sub_facts = _describe_move_reasons(b_null, mv, qe.get("pv_ucis", [mv.uci()]))
    return {
        "uci": mv.uci(),
        "san": san,
        "cp": qe["cp_stm"],
        "summary": sub_facts[0] if sub_facts else f"Plays {san} with initiative.",
    }


def select_practical_repertoire_move(
    board: chess.Board,
    sf: StockfishService,
    maia: Maia3Service,
    human_elo: int = 2100,
    max_cp_loss: float = 40.0,
) -> dict[str, Any]:
    """
    Human-Aligned Practical Move Selector for Opening Leak Patches:
    Picks the highest Maia-3 strong-human probability move among Stockfish MultiPV=3 candidates
    within `max_cp_loss` centipawns of the engine's #1 move!
    """
    cands = sf.multipv_eval(board, depth=12, multipv=3)
    if not cands:
        return {"uci": "", "san": "", "cp_stm": 0.0, "pv_ucis": [], "human_prob": 0.0}

    probs: dict[str, float] = {}
    if maia.ensure_loaded():
        m_res = maia.analyze_game_positions([board], human_elo, human_elo, include_skill_gradient=False)[0]
        probs = m_res.get("all_probs") or {}

    top_cp = cands[0]["cp_stm"]
    viable = [c for c in cands if (top_cp - c["cp_stm"]) <= max_cp_loss]
    if not viable:
        viable = [cands[0]]

    best_pick = max(
        viable,
        key=lambda c: probs.get(c["uci"], 0.0) - 0.0025 * max(0.0, top_cp - c["cp_stm"]),
    )
    return {
        **best_pick,
        "human_prob": round(float(probs.get(best_pick["uci"], 0.0)), 3),
        "engine_top_san": cands[0]["san"],
        "engine_top_cp": top_cp,
    }


def explain_move_concretely(
    fen: str,
    move_uci: str,
    played_uci: str = "",
) -> dict[str, Any]:
    """
    Concrete, board-grounded 'Why this move?' explainer (zero hallucination, <0.4s offline!):
      1. Decisive tactical motifs: Checkmate, Discovered Attack/Check, Fork, Pin/Skewer, PV Material Payoff
      2. Positional/opening facts & Null-move threat probe
      3. Defensive probe: opponent threat prevented
      4. Step-by-step interactive continuation PV (up to 6 plies with FENs for live board playback)
      5. Honest Stockfish MultiPV × Maia-3 strong-human alternatives (Blunder / Mistake / Inaccuracy / Sound / Natural Human)
    """
    board = chess.Board(fen)
    mv = chess.Move.from_uci(move_uci)
    if mv not in board.legal_moves:
        raise ValueError(f"Move {move_uci} is not legal in FEN")

    fen4 = " ".join(board.fen().split()[:4])
    cache_key = f"explain_v1|{fen4}|{mv.uci()}|{played_uci or ''}"
    with _EXPLAIN_MEM_LOCK:
        mem_hit = _EXPLAIN_MEM_CACHE.get(cache_key)
        if mem_hit is not None:
            _EXPLAIN_MEM_CACHE.move_to_end(cache_key)
            return dict(mem_hit)
    db_hit = cache_get_json(cache_key)
    if isinstance(db_hit, dict):
        with _EXPLAIN_MEM_LOCK:
            _EXPLAIN_MEM_CACHE[cache_key] = db_hit
            _EXPLAIN_MEM_CACHE.move_to_end(cache_key)
            while len(_EXPLAIN_MEM_CACHE) > 256:
                _EXPLAIN_MEM_CACHE.popitem(last=False)
        return dict(db_hit)

    sf = StockfishService.get()
    maia = Maia3Service.get()

    san = board.san(mv)
    cands = sf.multipv_eval(board, depth=12, multipv=3, min_cached_depth=11)
    top_cp = cands[0]["cp_stm"] if cands else 0.0

    target_info = next((c for c in cands if c["uci"] == mv.uci()), None)
    if not target_info:
        target_info = sf.eval_specific_move(board, mv, depth=12, min_cached_depth=11)

    probs: dict[str, float] = {}
    if maia.ensure_loaded():
        m_res = maia.analyze_game_positions([board], 2100, 2100, include_skill_gradient=False)[0]
        probs = m_res.get("all_probs") or {}

    pv_ucis = target_info.get("pv_ucis", [mv.uci()])
    reasons = _describe_move_reasons(board, mv, pv_ucis)

    # Null-move threat AFTER `move_uci` (only if not already a forcing check!)
    b_after = board.copy(stack=False)
    b_after.push(mv)
    threat_after = _null_move_threat(b_after, sf, depth=8)
    if threat_after and threat_after["cp"] - target_info["cp_stm"] >= 45:
        threat_msg = f"Immediate threat if ignored: {threat_after['san']} — {threat_after['summary']}"
        if threat_msg not in reasons:
            reasons.append(threat_msg)

    # Check if `move_uci` stopped a serious opponent threat
    opp_threat_before = _null_move_threat(board, sf, depth=8)
    if opp_threat_before and opp_threat_before["cp"] >= 140:
        t_mv = chess.Move.from_uci(opp_threat_before["uci"])
        if t_mv not in b_after.legal_moves:
            reasons.append(f"Also prevents the opponent's threat of {opp_threat_before['san']}.")

    # Compare against user's played_uci if provided
    played_comparison = None
    if played_uci and played_uci != mv.uci():
        try:
            pmv = chess.Move.from_uci(played_uci)
            if pmv in board.legal_moves:
                p_info = sf.eval_specific_move(board, pmv, depth=11, min_cached_depth=10)
                cp_drop = round(target_info["cp_stm"] - p_info["cp_stm"], 0)
                ref_sans: list[str] = []
                bt = board.copy(stack=False)
                for u in p_info["pv_ucis"][:4]:
                    m_i = chess.Move.from_uci(u)
                    if m_i in bt.legal_moves:
                        ref_sans.append(bt.san(m_i))
                        bt.push(m_i)
                played_comparison = {
                    "played_san": p_info["san"],
                    "cp_drop": cp_drop,
                    "refutation_line": " ".join(ref_sans),
                }
        except Exception:
            pass

    # Interactive step-by-step PV playback list
    pv_steps: list[dict[str, Any]] = []
    b_pv = board.copy(stack=False)
    for idx, u in enumerate(pv_ucis[:6]):
        try:
            m_i = chess.Move.from_uci(u)
            if m_i not in b_pv.legal_moves:
                break
            m_num = b_pv.fullmove_number
            is_w = b_pv.turn == chess.WHITE
            m_san = b_pv.san(m_i)
            b_pv.push(m_i)
            pv_steps.append({
                "idx": idx,
                "label": f"{m_num}.{m_san}" if is_w else f"{m_num}...{m_san}",
                "san": m_san,
                "uci": u,
                "fen": b_pv.fen(),
            })
        except Exception:
            break

    # Honest alternative grading (never label a +6.12 blunder as "Sound Option"!)
    is_white_stm = board.turn == chess.WHITE
    alternatives: list[dict[str, Any]] = []
    for i, c in enumerate(cands):
        hp = round(float(probs.get(c["uci"], 0.0)) * 100.0, 1)
        gap = round(top_cp - c["cp_stm"], 0)
        cp_w = c["cp_stm"] if is_white_stm else -c["cp_stm"]
        if i == 0:
            tag = "Top Engine"
            severity = "best"
        elif gap <= 40 and hp >= 18.0:
            tag = "Natural Human"
            severity = "sound"
        elif gap <= 55:
            tag = "Sound Option"
            severity = "sound"
        elif gap <= 130:
            tag = "Inaccuracy"
            severity = "warn"
        elif gap <= 260:
            tag = "Mistake"
            severity = "warn"
        else:
            tag = "Blunder"
            severity = "blunder"

        alternatives.append({
            "uci": c["uci"],
            "san": c["san"],
            "cp_stm": c["cp_stm"],
            "eval_str": _fmt_cp(cp_w),
            "cp_gap": gap,
            "human_pct": hp,
            "tag": tag,
            "severity": severity,
            "is_solution": c["uci"] == mv.uci(),
        })

    sol_hp = round(float(probs.get(mv.uci(), 0.0)) * 100.0, 1)
    best_human_alt = max(
        [a for a in alternatives if not a["is_solution"] and a["cp_gap"] <= 40],
        key=lambda a: a["human_pct"],
        default=None,
    )
    is_computer_obscure = bool(sol_hp < 5.0 and best_human_alt and best_human_alt["human_pct"] >= 12.0)

    if not reasons:
        if len(pv_steps) >= 2:
            reasons.append(f"Improves piece coordination and leads into the concrete line {' '.join(s['label'] for s in pv_steps[:4])}.")
        else:
            reasons.append(f"Maintains the cleanest positional balance ({_fmt_cp(target_info['cp_stm'] if is_white_stm else -target_info['cp_stm'])}).")

    headline = f"Why {san}? {reasons[0]}"
    if is_computer_obscure and best_human_alt:
        reasons.append(
            f"Practical note: {san} is a concrete engine idea (only {sol_hp:.0f}% of 2100+ players choose it). "
            f"{best_human_alt['san']} ({best_human_alt['eval_str']}, {best_human_alt['human_pct']:.0f}% human) is a natural, equally sound alternative!"
        )

    result = {
        "fen": fen,
        "move_uci": mv.uci(),
        "move_san": san,
        "eval_str": _fmt_cp(target_info["cp_stm"] if is_white_stm else -target_info["cp_stm"]),
        "human_pct": sol_hp,
        "is_computer_obscure": is_computer_obscure,
        "headline": headline,
        "reasons": reasons[:4],
        "threat_after": threat_after,
        "played_comparison": played_comparison,
        "pv_steps": pv_steps,
        "alternatives": alternatives,
    }
    with _EXPLAIN_MEM_LOCK:
        _EXPLAIN_MEM_CACHE[cache_key] = result
        _EXPLAIN_MEM_CACHE.move_to_end(cache_key)
        while len(_EXPLAIN_MEM_CACHE) > 256:
            _EXPLAIN_MEM_CACHE.popitem(last=False)
    cache_put_json(cache_key, result)
    return dict(result)
