from __future__ import annotations

from collections import Counter
from typing import Any

import chess
import networkx as nx
import numpy as np

from app.analysis.stockfish_engine import PIECE_BASE_CP

STRUCT_FEATURE_NAMES = [
    "phase", "material_diff", "pawn_diff", "doubled_diff", "isolated_diff",
    "islands_diff", "passed_diff", "chains_diff", "stm_iqp", "opp_iqp",
    "stm_hanging", "space_diff", "center_pawns_diff", "stm_shield", "opp_shield",
    "shield_diff", "stm_king_open", "stm_king_attackers", "king_danger_diff",
    "opposite_castling", "same_castling", "bishop_pair_diff", "bad_bishop_diff",
    "outposts_diff", "open_rooks_diff", "rook_7th_diff", "mobility_diff",
    "center_ctrl_diff", "fragility", "max_attacked_bc", "tension",
    "mutual_attacks", "stm_loose", "opp_loose", "synergy_diff", "graph_density",
    "queens_on", "minor_imbalance", "symmetry", "pawn_tension_total",
]


def compute_interaction_graph_metrics(board: chess.Board) -> dict[str, float]:
    """
    Barthelemy (2025, Physical Review E) Fragility F(s) = sum_{v in attacked} betweenness(v)
    + Cerioli, Lee & Servedio (2025) Strategic Tension T(s) & piece synergy.
    """
    G = nx.DiGraph()
    occupied = [sq for sq in chess.SQUARES if board.piece_at(sq) is not None]
    for sq in occupied:
        G.add_node(sq)

    attack_edges = 0
    defense_edges = 0
    stm_defense_edges = 0
    opp_defense_edges = 0
    attacked_nodes = set()
    attack_pairs = set()

    for sq in occupied:
        p = board.piece_at(sq)
        if p is None:
            continue
        for target in board.attacks(sq):
            tp = board.piece_at(target)
            if tp is None:
                continue
            if tp.color != p.color:
                G.add_edge(sq, target, kind="attack")
                attack_edges += 1
                attacked_nodes.add(target)
                attack_pairs.add((sq, target))
            else:
                G.add_edge(sq, target, kind="defense")
                defense_edges += 1
                if p.color == board.turn:
                    stm_defense_edges += 1
                else:
                    opp_defense_edges += 1

    if len(G) >= 3 and G.number_of_edges() > 0:
        bc = nx.betweenness_centrality(G, normalized=True)
        fragility = float(sum(bc.get(n, 0.0) for n in attacked_nodes))
        max_node_bc = float(max((bc.get(n, 0.0) for n in attacked_nodes), default=0.0))
    else:
        fragility = 0.0
        max_node_bc = 0.0

    mutual_attacks = sum(1 for (u, v) in attack_pairs if (v, u) in attack_pairs) // 2

    stm = board.turn
    opp = not stm
    stm_loose = 0
    opp_loose = 0
    for sq in occupied:
        p = board.piece_at(sq)
        if p is None or p.piece_type == chess.KING:
            continue
        atk = len(board.attackers(not p.color, sq))
        dfn = len(board.attackers(p.color, sq))
        if atk > dfn:
            if p.color == stm:
                stm_loose += 1
            else:
                opp_loose += 1

    center = [chess.E4, chess.D4, chess.E5, chess.D5]
    contested_center = sum(
        1 for sq in center if board.is_attacked_by(chess.WHITE, sq) and board.is_attacked_by(chess.BLACK, sq)
    )

    tension = float(attack_edges + 2.0 * mutual_attacks + 0.5 * contested_center)
    n_pieces = max(1, len(occupied))
    stm_cnt = max(1, sum(1 for sq in occupied if board.piece_at(sq).color == stm))
    opp_cnt = max(1, sum(1 for sq in occupied if board.piece_at(sq).color == opp))

    return {
        "fragility": fragility,
        "max_attacked_bc": max_node_bc,
        "tension": tension,
        "attack_edges": float(attack_edges),
        "defense_edges": float(defense_edges),
        "mutual_attacks": float(mutual_attacks),
        "stm_loose": float(stm_loose),
        "opp_loose": float(opp_loose),
        "synergy_diff": float(stm_defense_edges / stm_cnt - opp_defense_edges / opp_cnt),
        "graph_density": float(G.number_of_edges() / max(1, n_pieces * (n_pieces - 1))),
    }


def _pawn_features(board: chess.Board, color: chess.Color) -> dict[str, float]:
    pawns = list(board.pieces(chess.PAWN, color))
    opp_pawns = list(board.pieces(chess.PAWN, not color))
    files = Counter(chess.square_file(sq) for sq in pawns)
    doubled = sum(max(0, c - 1) for c in files.values())
    isolated = sum(1 for sq in pawns if files[chess.square_file(sq) - 1] == 0 and files[chess.square_file(sq) + 1] == 0)

    occ_files = sorted(f for f, c in files.items() if c > 0)
    islands, prev = 0, -2
    for f in occ_files:
        if f > prev + 1:
            islands += 1
        prev = f

    passed, chains = 0, 0
    direction = 1 if color == chess.WHITE else -1
    for sq in pawns:
        f, r = chess.square_file(sq), chess.square_rank(sq)
        is_passed = not any(
            abs(chess.square_file(osq) - f) <= 1
            and ((color == chess.WHITE and chess.square_rank(osq) > r) or (color == chess.BLACK and chess.square_rank(osq) < r))
            for osq in opp_pawns
        )
        if is_passed:
            passed += 1
        br = r - direction
        if 0 <= br <= 7:
            for df in (-1, 1):
                if 0 <= f + df <= 7:
                    bp = board.piece_at(chess.square(f + df, br))
                    if bp and bp.piece_type == chess.PAWN and bp.color == color:
                        chains += 1
                        break

    has_iqp = 1.0 if (files[3] > 0 and files[2] == 0 and files[4] == 0) else 0.0
    has_hanging = 1.0 if (files[2] > 0 and files[3] > 0 and files[1] == 0 and files[4] == 0) else 0.0
    space_pawns = sum(1 for sq in pawns if (chess.square_rank(sq) >= 3 if color == chess.WHITE else chess.square_rank(sq) <= 4))
    return {
        "count": float(len(pawns)),
        "doubled": float(doubled),
        "isolated": float(isolated),
        "islands": float(islands),
        "passed": float(passed),
        "chains": float(chains),
        "has_iqp": has_iqp,
        "has_hanging": has_hanging,
        "space": float(space_pawns),
        "center_pawns": float(files[3] + files[4]),
    }


def _king_safety(board: chess.Board, color: chess.Color) -> dict[str, float]:
    ksq = board.king(color)
    if ksq is None:
        return {"shield": 0.0, "open_near": 0.0, "attackers_near": 0.0, "side": 0.0}
    kf, kr = chess.square_file(ksq), chess.square_rank(ksq)
    direction = 1 if color == chess.WHITE else -1
    shield = 0.0
    for df in (-1, 0, 1):
        nf = kf + df
        if 0 <= nf <= 7:
            for dr in (1, 2):
                nr = kr + direction * dr
                if 0 <= nr <= 7:
                    p = board.piece_at(chess.square(nf, nr))
                    if p and p.piece_type == chess.PAWN and p.color == color:
                        shield += 1.0 if dr == 1 else 0.5
                        break
    p_files = {chess.square_file(sq) for sq in board.pieces(chess.PAWN, color)}
    open_near = sum(1 for df in (-1, 0, 1) if 0 <= kf + df <= 7 and (kf + df) not in p_files)
    ring = list(board.attacks(ksq)) + [ksq]
    attackers_near = sum(len(board.attackers(not color, sq)) for sq in ring)
    side = -1.0 if kf <= 2 else (1.0 if kf >= 5 else 0.0)
    return {"shield": shield, "open_near": float(open_near), "attackers_near": float(attackers_near), "side": side}


def _piece_activity(board: chess.Board, color: chess.Color) -> dict[str, float]:
    pawns = list(board.pieces(chess.PAWN, color))
    opp_pawns = list(board.pieces(chess.PAWN, not color))
    p_files = {chess.square_file(sq) for sq in pawns}
    op_files = {chess.square_file(sq) for sq in opp_pawns}
    bishops = list(board.pieces(chess.BISHOP, color))
    bishop_pair = 1.0 if len(bishops) >= 2 else 0.0

    bad_bishop = 0.0
    for bsq in bishops:
        b_col = (chess.square_file(bsq) + chess.square_rank(bsq)) % 2
        same = sum(1 for psq in pawns if (chess.square_file(psq) + chess.square_rank(psq)) % 2 == b_col)
        bad_bishop += same / max(1, len(pawns))

    outposts = 0.0
    direction = 1 if color == chess.WHITE else -1
    for nsq in board.pieces(chess.KNIGHT, color):
        nf, nr = chess.square_file(nsq), chess.square_rank(nsq)
        if not ((3 <= nr <= 5) if color == chess.WHITE else (2 <= nr <= 4)):
            continue
        br = nr - direction
        defended = 0 <= br <= 7 and any(
            0 <= nf + df <= 7
            and (bp := board.piece_at(chess.square(nf + df, br))) is not None
            and bp.piece_type == chess.PAWN and bp.color == color
            for df in (-1, 1)
        )
        if defended and not any(
            abs(chess.square_file(op) - nf) == 1
            and ((color == chess.WHITE and chess.square_rank(op) > nr) or (color == chess.BLACK and chess.square_rank(op) < nr))
            for op in opp_pawns
        ):
            outposts += 1.0

    open_rooks, rook_7th = 0.0, 0.0
    t7 = 6 if color == chess.WHITE else 1
    for rsq in board.pieces(chess.ROOK, color):
        rf, rr = chess.square_file(rsq), chess.square_rank(rsq)
        if rf not in p_files:
            open_rooks += 1.0 if rf not in op_files else 0.5
        if rr == t7:
            rook_7th += 1.0

    mobility = sum(
        len(board.attacks(sq))
        for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN)
        for sq in board.pieces(pt, color)
    )
    center_ctrl = sum(len(board.attackers(color, sq)) for sq in (chess.E4, chess.D4, chess.E5, chess.D5))
    return {
        "bishop_pair": bishop_pair,
        "bad_bishop": bad_bishop,
        "outposts": outposts,
        "open_rooks": open_rooks,
        "rook_7th": rook_7th,
        "mobility": float(mobility),
        "center_ctrl": float(center_ctrl),
    }


def extract_structural_and_graph_features(board: chess.Board) -> tuple[dict[str, float], np.ndarray]:
    stm, opp = board.turn, not board.turn
    gp = compute_interaction_graph_metrics(board)
    sp, op = _pawn_features(board, stm), _pawn_features(board, opp)
    sk, ok = _king_safety(board, stm), _king_safety(board, opp)
    sa, oa = _piece_activity(board, stm), _piece_activity(board, opp)

    phase_pts = (
        len(board.pieces(chess.KNIGHT, True)) + len(board.pieces(chess.KNIGHT, False))
        + len(board.pieces(chess.BISHOP, True)) + len(board.pieces(chess.BISHOP, False))
        + 2 * (len(board.pieces(chess.ROOK, True)) + len(board.pieces(chess.ROOK, False)))
        + 4 * (len(board.pieces(chess.QUEEN, True)) + len(board.pieces(chess.QUEEN, False)))
    )
    phase = min(1.0, phase_pts / 24.0)

    def mat(c: chess.Color) -> float:
        return sum(len(board.pieces(pt, c)) * val for pt, val in PIECE_BASE_CP.items()) / 100.0

    opp_castling = 1.0 if (sk["side"] * ok["side"] == -1.0) else 0.0
    same_castling = 1.0 if (sk["side"] * ok["side"] == 1.0) else 0.0
    queens_on = float(len(board.pieces(chess.QUEEN, True)) + len(board.pieces(chess.QUEEN, False))) / 2.0
    minor_imb = float(
        (len(board.pieces(chess.BISHOP, stm)) - len(board.pieces(chess.KNIGHT, stm)))
        - (len(board.pieces(chess.BISHOP, opp)) - len(board.pieces(chess.KNIGHT, opp)))
    ) / 2.0

    sf_cnt = [len([sq for sq in board.pieces(chess.PAWN, stm) if chess.square_file(sq) == f]) for f in range(8)]
    of_cnt = [len([sq for sq in board.pieces(chess.PAWN, opp) if chess.square_file(sq) == f]) for f in range(8)]
    symmetry = 1.0 - sum(abs(a - b) for a, b in zip(sf_cnt, of_cnt)) / max(1.0, sum(sf_cnt) + sum(of_cnt))

    pawn_tension = sum(
        1.0
        for psq in board.pieces(chess.PAWN, stm)
        for t in board.attacks(psq)
        if (tp := board.piece_at(t)) is not None and tp.piece_type == chess.PAWN and tp.color == opp
    )

    feat = {
        "phase": phase,
        "material_diff": (mat(stm) - mat(opp)) / 5.0,
        "pawn_diff": (sp["count"] - op["count"]) / 4.0,
        "doubled_diff": (sp["doubled"] - op["doubled"]) / 2.0,
        "isolated_diff": (sp["isolated"] - op["isolated"]) / 2.0,
        "islands_diff": (sp["islands"] - op["islands"]) / 2.0,
        "passed_diff": (sp["passed"] - op["passed"]) / 2.0,
        "chains_diff": (sp["chains"] - op["chains"]) / 3.0,
        "stm_iqp": sp["has_iqp"],
        "opp_iqp": op["has_iqp"],
        "stm_hanging": sp["has_hanging"],
        "space_diff": (sp["space"] - op["space"]) / 4.0,
        "center_pawns_diff": (sp["center_pawns"] - op["center_pawns"]) / 2.0,
        "stm_shield": sk["shield"] / 3.0,
        "opp_shield": ok["shield"] / 3.0,
        "shield_diff": (sk["shield"] - ok["shield"]) / 3.0,
        "stm_king_open": sk["open_near"] / 3.0,
        "stm_king_attackers": sk["attackers_near"] / 6.0,
        "king_danger_diff": (ok["attackers_near"] - sk["attackers_near"]) / 6.0,
        "opposite_castling": opp_castling,
        "same_castling": same_castling,
        "bishop_pair_diff": sa["bishop_pair"] - oa["bishop_pair"],
        "bad_bishop_diff": sa["bad_bishop"] - oa["bad_bishop"],
        "outposts_diff": (sa["outposts"] - oa["outposts"]) / 2.0,
        "open_rooks_diff": (sa["open_rooks"] - oa["open_rooks"]) / 2.0,
        "rook_7th_diff": sa["rook_7th"] - oa["rook_7th"],
        "mobility_diff": (sa["mobility"] - oa["mobility"]) / 20.0,
        "center_ctrl_diff": (sa["center_ctrl"] - oa["center_ctrl"]) / 6.0,
        "fragility": gp["fragility"],
        "max_attacked_bc": gp["max_attacked_bc"],
        "tension": gp["tension"] / 15.0,
        "mutual_attacks": gp["mutual_attacks"] / 4.0,
        "stm_loose": gp["stm_loose"] / 3.0,
        "opp_loose": gp["opp_loose"] / 3.0,
        "synergy_diff": gp["synergy_diff"],
        "graph_density": gp["graph_density"] * 5.0,
        "queens_on": queens_on,
        "minor_imbalance": minor_imb,
        "symmetry": symmetry,
        "pawn_tension_total": pawn_tension / 3.0,
    }
    vec = np.array([feat[k] for k in STRUCT_FEATURE_NAMES], dtype=np.float32)
    feat["_raw_fragility"] = gp["fragility"]
    feat["_raw_tension"] = gp["tension"]
    feat["_raw_mobility_diff"] = sa["mobility"] - oa["mobility"]
    feat["_raw_shield_diff"] = sk["shield"] - ok["shield"]
    feat["_raw_king_danger_diff"] = ok["attackers_near"] - sk["attackers_near"]
    return feat, vec


def board_to_bm25_tokens(board: chess.Board) -> list[str]:
    """Ganguly, Leveling & Jones (ACM SIGIR 2014) structural pseudo-document."""
    b = board.mirror() if board.turn == chess.BLACK else board
    tokens: list[str] = []
    for sq in chess.SQUARES:
        p = b.piece_at(sq)
        if p is None:
            continue
        col = "W" if p.color == chess.WHITE else "B"
        sym = p.symbol().upper()
        sqn = chess.square_name(sq)
        if p.piece_type == chess.PAWN:
            t = f"P:{col}:{sqn}"
            tokens.extend([t, t, f"PF:{col}:{sqn[0]}"])
        else:
            tokens.append(f"SQ:{col}{sym}:{sqn}")
            zone = f"{'Q' if chess.square_file(sq) < 3 else ('C' if chess.square_file(sq) < 5 else 'K')}{'H' if chess.square_rank(sq) < 4 else 'A'}"
            tokens.append(f"ZN:{col}{sym}:{zone}")
    for sq in chess.SQUARES:
        p = b.piece_at(sq)
        if p is None:
            continue
        pt = f"{'W' if p.color == chess.WHITE else 'B'}{p.symbol().upper()}"
        for tsq in b.attacks(sq):
            tp = b.piece_at(tsq)
            if tp is None:
                continue
            tt = f"{'W' if tp.color == chess.WHITE else 'B'}{tp.symbol().upper()}"
            tokens.append(f"{'DEF' if tp.color == p.color else 'ATK'}:{pt}->{tt}")
    if len(b.pieces(chess.QUEEN, True)) == 0 and len(b.pieces(chess.QUEEN, False)) == 0:
        tokens.extend(["MOTIF:QUEENLESS", "MOTIF:QUEENLESS"])
    return tokens


_GEO_PVAL = {
    chess.PAWN: 1,
    chess.KNIGHT: 3,
    chess.BISHOP: 3,
    chess.ROOK: 5,
    chess.QUEEN: 9,
    chess.KING: 100,
}


def _find_threatened_friendly_pieces(board: chess.Board, color: chess.Color) -> dict[int, tuple[int, str]]:
    """
    Find friendly non-pawn pieces currently under winning/hanging attack:
      - Attacked by a lower-value opponent piece (e.g., Bb5 attacking Qe2!), OR
      - Attacked and completely undefended!
    """
    opp = not color
    threatened: dict[int, tuple[int, str]] = {}
    for sq in chess.SQUARES:
        pc = board.piece_at(sq)
        if not pc or pc.color != color or pc.piece_type in (chess.PAWN, chess.KING):
            continue
        atks = list(board.attackers(opp, sq))
        if not atks:
            continue
        my_val = _GEO_PVAL[pc.piece_type]
        min_atk_val = min(_GEO_PVAL[board.piece_at(a).piece_type] for a in atks if board.piece_at(a))
        defs = list(board.attackers(color, sq))
        is_defended = bool(defs)
        min_def_val = min((_GEO_PVAL[board.piece_at(d).piece_type] for d in defs if board.piece_at(d)), default=999)
        under_defended = (not is_defended) or (len(atks) > len(defs) and min_def_val >= min_atk_val)
        if min_atk_val < my_val or under_defended:
            threatened[sq] = (my_val, f"{chess.piece_name(pc.piece_type)} on {chess.square_name(sq)}")
    return threatened


def classify_move_geometry(board: chess.Board, mv: chess.Move, color: chess.Color) -> dict[str, Any]:
    """
    Human-grounded move classifier (distinguishes genuine quiet/prophylactic moves from
    forced defensive saves/interpositions and direct tactical attacks/counter-attacks!).
    """
    fr, to = mv.from_square, mv.to_square
    fr_r = chess.square_rank(fr) if color == chess.WHITE else 7 - chess.square_rank(fr)
    to_r = chess.square_rank(to) if color == chess.WHITE else 7 - chess.square_rank(to)
    dr = to_r - fr_r
    p = board.piece_at(fr)
    direction = "backward" if dr < 0 else ("lateral" if dr == 0 else "forward")
    piece_type = chess.piece_name(p.piece_type) if p else "pawn"
    my_val = _GEO_PVAL[p.piece_type] if p else 1
    opp = not color

    is_cap = board.is_capture(mv)
    gives_chk = board.gives_check(mv)
    is_promo = mv.promotion is not None

    b_after = board.copy(stack=False)
    b_after.push(mv)

    # 1. Defensive Save / Interposition (e.g., 21.Bd3 blocking Bb5 attacking Qe2!)
    threat_before = _find_threatened_friendly_pieces(board, color)
    threat_after = _find_threatened_friendly_pieces(b_after, color)
    saved_pieces: list[tuple[int, str, str]] = []
    for sq, (val, desc) in threat_before.items():
        if sq == fr:
            # The attacked piece itself escaped to safety
            if to not in threat_after:
                saved_pieces.append((val, desc, "escape"))
        elif sq not in threat_after:
            # Another attacked piece (e.g. Qe2) is no longer under winning attack!
            had_slider_block = any(
                a not in b_after.attackers(opp, sq)
                for a in board.attackers(opp, sq)
                if a != to
            )
            saved_pieces.append((val, desc, "block" if had_slider_block else "defend"))
    saved_pieces.sort(reverse=True)
    is_defensive_save = len(saved_pieces) > 0
    saved_piece = saved_pieces[0][1] if saved_pieces else ""
    save_kind = saved_pieces[0][2] if saved_pieces else ""

    # 2. Direct Tactical Attack / Counter-Attack / Discovered Attack
    tactical_targets: list[tuple[int, str]] = []
    for t_sq in b_after.attacks(to):
        tp = b_after.piece_at(t_sq)
        if not tp or tp.color != opp or tp.piece_type == chess.PAWN:
            continue
        t_val = _GEO_PVAL[tp.piece_type]
        is_undef = not b_after.is_attacked_by(opp, t_sq)
        # Attacking enemy Queen/Rook, higher-value piece, undefended minor piece, OR counter-attacking an attacker!
        if (
            tp.piece_type in (chess.QUEEN, chess.ROOK)
            or t_val > my_val
            or is_undef
            or (is_defensive_save and t_val >= my_val)
        ):
            tactical_targets.append((t_val, f"{chess.piece_name(tp.piece_type)} on {chess.square_name(t_sq)}"))

    # Discovered attack check (vacating `fr` uncovers friendly slider onto enemy Q/R or undefended piece)
    for s_sq in chess.SQUARES:
        if s_sq in (fr, to):
            continue
        sp = b_after.piece_at(s_sq)
        if not sp or sp.color != color or sp.piece_type not in (chess.ROOK, chess.BISHOP, chess.QUEEN):
            continue
        new_t = b_after.attacks(s_sq) & ~board.attacks(s_sq)
        for t_sq in new_t:
            tp = b_after.piece_at(t_sq)
            if tp and tp.color == opp and tp.piece_type != chess.PAWN:
                t_val = _GEO_PVAL[tp.piece_type]
                if t_val >= 5 or t_val > _GEO_PVAL[sp.piece_type] or not b_after.is_attacked_by(opp, t_sq):
                    tactical_targets.append((t_val, f"{chess.piece_name(tp.piece_type)} on {chess.square_name(t_sq)}"))

    tactical_targets.sort(reverse=True)
    is_tactical_threat = len(tactical_targets) > 0
    threatened_target = tactical_targets[0][1] if tactical_targets else ""

    # Genuinely quiet ONLY when NOT capture, check, promotion, defensive save, or direct tactical attack!
    is_quiet = (not is_cap) and (not gives_chk) and (not is_promo) and (not is_defensive_save) and (not is_tactical_threat)

    return {
        "direction": direction,
        "piece_type": piece_type,
        "is_quiet": is_quiet,
        "is_defensive_save": is_defensive_save,
        "saved_piece": saved_piece,
        "save_kind": save_kind,
        "is_tactical_threat": is_tactical_threat,
        "threatened_target": threatened_target,
    }
