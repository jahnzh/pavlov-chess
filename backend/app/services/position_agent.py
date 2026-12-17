from __future__ import annotations

import asyncio
import json
import re
import threading
import time
from collections import OrderedDict
from typing import Any

import chess
import httpx

from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService
from app.config import STOCKFISH_MAIN_DEPTH
from app.db.database import db_read, db_write, get_settings
from app.db.research_db import compute_user_elo_roi_roadmap

VALID_SQ_RE = re.compile(r"^[a-h][1-8]$")
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

NAMED_COLORS = {
    "emerald",
    "green",
    "amber",
    "yellow",
    "rose",
    "red",
    "indigo",
    "blue",
    "sky",
    "cyan",
    "violet",
    "purple",
    "orange",
    "teal",
    "lime",
    "pink",
    "white",
    "slate",
}

PROVIDER_DEFAULTS: dict[str, dict[str, str]] = {
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
    },
    "anthropic": {
        "base_url": "https://api.anthropic.com",
        "model": "claude-sonnet-4-20250514",
    },
    "gemini": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-2.5-flash",
    },
    "openrouter": {
        "base_url": "https://openrouter.ai/api/v1",
        "model": "anthropic/claude-sonnet-4",
    },
    "ollama": {
        "base_url": "http://localhost:11434",
        "model": "llama3.2",
    },
    "openai_compatible": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
    },
}


def _norm_color(raw: Any, default: str = "emerald") -> str:
    if not isinstance(raw, str):
        return default
    c = raw.strip().lower()
    if c in NAMED_COLORS:
        return c
    if HEX_COLOR_RE.match(c):
        return c
    return default


def _clamp_opacity(raw: Any, default: float = 0.75) -> float:
    try:
        v = float(raw)
    except (TypeError, ValueError):
        return default
    return round(max(0.08, min(1.0, v)), 3)


def _norm_sq(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    s = raw.strip().lower()
    return s if VALID_SQ_RE.match(s) else None


def _trim_clean(raw: Any, max_len: int) -> str:
    """Collapse whitespace and trim cleanly on a word boundary — never chop words or parens in half."""
    if not raw:
        return ""
    s = re.sub(r"\s+", " ", str(raw)).strip()
    if len(s) <= max_len:
        return s
    cut = s[: max_len - 1]
    if " " in cut and cut.rfind(" ") >= max_len // 2:
        cut = cut[: cut.rfind(" ")]
    cut = cut.rstrip(" ,;:-—–(")
    return f"{cut}…" if cut else s[:max_len]


def _color_family(c: str) -> str:
    s = c.strip().lower()
    if s in ("red", "rose", "pink"):
        return "red"
    if s in ("green", "emerald", "teal", "lime"):
        return "green"
    if s in ("amber", "yellow", "orange"):
        return "amber"
    if s in ("blue", "sky", "cyan", "indigo"):
        return "blue"
    if s in ("purple", "violet"):
        return "violet"
    return s


def normalize_overlay(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {"arrows": [], "squares": [], "markers": [], "legend": []}

    # Deduplicate identical (from, to) arrows (keep latest/most specific while preserving hover note)
    arrows_by_pair: dict[tuple[str, str], dict[str, Any]] = {}
    for a in (raw.get("arrows") or [])[:24]:
        if not isinstance(a, dict):
            continue
        fr = _norm_sq(a.get("from"))
        to = _norm_sq(a.get("to"))
        if not fr or not to or fr == to:
            continue
        width = a.get("width", "normal")
        if width not in ("thin", "normal", "thick"):
            width = "normal"
        note = _trim_clean(a.get("note") or a.get("explanation") or a.get("label"), 140)
        prev = arrows_by_pair.get((fr, to))
        if prev and not note:
            note = prev.get("note", "")
        arrows_by_pair[(fr, to)] = {
            "from": fr,
            "to": to,
            "color": _norm_color(a.get("color"), "emerald"),
            "opacity": _clamp_opacity(a.get("opacity"), 0.86),
            "width": width,
            "dashed": bool(a.get("dashed", False)),
            "note": note,
        }
    arrows = list(arrows_by_pair.values())

    markers = []
    valid_kinds = {"ring", "target", "badge", "pulse", "x", "star", "warning", "shield"}
    markers_by_sq: dict[str, list[dict[str, Any]]] = {}
    for m in (raw.get("markers") or [])[:32]:
        if not isinstance(m, dict):
            continue
        s = _norm_sq(m.get("square"))
        if not s:
            continue
        kind = str(m.get("kind", "ring")).strip().lower()
        if kind not in valid_kinds:
            kind = "ring"
        mk_obj = {
            "square": s,
            "kind": kind,
            "color": _norm_color(m.get("color"), "amber"),
            "opacity": _clamp_opacity(m.get("opacity"), 0.94),
            "label": _trim_clean(m.get("label"), 8),
            "note": _trim_clean(m.get("note") or m.get("explanation"), 140),
        }
        markers.append(mk_obj)
        markers_by_sq.setdefault(s, []).append(mk_obj)

    raw_squares = [sq for sq in (raw.get("squares") or [])[:64] if isinstance(sq, dict)]
    is_heatmap = len(raw_squares) >= 9
    squares = []
    for sq in raw_squares:
        s = _norm_sq(sq.get("square"))
        if not s:
            continue
        style = sq.get("style", "fill")
        if style not in ("fill", "ring", "outline", "hatch"):
            style = "fill"
        col = _norm_color(sq.get("color"), "sky")
        op = _clamp_opacity(sq.get("opacity"), 0.32)
        lbl = _trim_clean(sq.get("label"), 8)
        note = _trim_clean(sq.get("note") or sq.get("explanation"), 140)

        sq_mks = markers_by_sq.get(s) or []
        if sq_mks:
            # Propagate square note onto marker if marker didn't carry one
            if note and not sq_mks[0].get("note"):
                sq_mks[0]["note"] = note
            # Never stack duplicate corner labels on a square that already has a marker badge/icon
            if lbl and any(
                mk.get("label") or mk.get("kind") in ("star", "warning", "shield", "x")
                for mk in sq_mks
            ):
                lbl = ""
            # Prevent same-color solid fill from swallowing a ring/target/pulse marker!
            same_fam = any(_color_family(mk["color"]) == _color_family(col) for mk in sq_mks)
            if style == "fill" and same_fam:
                if not is_heatmap:
                    # Drop redundant same-color fill on non-heatmap diagrams so the ring/target pops cleanly
                    if lbl and not sq_mks[0].get("label"):
                        sq_mks[0]["label"] = lbl
                    continue
                op = min(op, 0.22)
            elif style == "fill":
                op = min(op, 0.26)

        squares.append(
            {
                "square": s,
                "color": col,
                "opacity": op,
                "style": style,
                "label": lbl,
                "note": note,
            }
        )

    legend = []
    for lg in (raw.get("legend") or [])[:8]:
        if not isinstance(lg, dict):
            continue
        lbl = _trim_clean(lg.get("label"), 84)
        if not lbl:
            continue
        legend.append(
            {
                "color": _norm_color(lg.get("color"), "emerald"),
                "opacity": _clamp_opacity(lg.get("opacity"), 0.88),
                "label": lbl,
            }
        )

    return {
        "arrows": arrows,
        "squares": squares,
        "markers": markers,
        "legend": legend,
    }


def _apply_moves(base_fen: str, moves: list[str] | None) -> tuple[chess.Board, list[str], str | None]:
    board = chess.Board(base_fen)
    applied: list[str] = []
    for tok in moves or []:
        t = str(tok).strip()
        if not t:
            continue
        try:
            mv = board.parse_san(t)
        except Exception:
            try:
                mv = chess.Move.from_uci(t.lower())
                if mv not in board.legal_moves:
                    return board, applied, f"Illegal move '{t}' at {board.fen()}"
            except Exception:
                return board, applied, f"Could not parse move '{t}' at {board.fen()}"
        applied.append(board.san(mv))
        board.push(mv)
    return board, applied, None


def describe_board_for_llm(fen: str, context: dict[str, Any] | None = None) -> str:
    board = chess.Board(fen)
    rows = str(board).splitlines()
    ascii_lines = [f"{8 - i} | {row}" for i, row in enumerate(rows)]
    ascii_lines.append("  +----------------")
    ascii_lines.append("    a b c d e f g h")

    piece_order = [chess.KING, chess.QUEEN, chess.ROOK, chess.BISHOP, chess.KNIGHT, chess.PAWN]
    piece_names = {
        chess.KING: "K",
        chess.QUEEN: "Q",
        chess.ROOK: "R",
        chess.BISHOP: "B",
        chess.KNIGHT: "N",
        chess.PAWN: "P",
    }

    def _inv(color: chess.Color) -> str:
        parts = []
        for pt in piece_order:
            sqs = [chess.square_name(sq) for sq in sorted(board.pieces(pt, color))]
            if sqs:
                parts.append(f"{piece_names[pt]}: {', '.join(sqs)}")
        return "; ".join(parts)

    side = "White" if board.turn == chess.WHITE else "Black"
    castling = board.castling_xfen()
    ep = chess.square_name(board.ep_square) if board.ep_square is not None else "none"
    status = (
        "Checkmate"
        if board.is_checkmate()
        else "Stalemate"
        if board.is_stalemate()
        else "In Check"
        if board.is_check()
        else "Active"
    )

    lines = [
        f"FEN: {board.fen()}",
        f"Side to move: {side} | Fullmove: {board.fullmove_number} | Castling: {castling} | EP: {ep} | Status: {status}",
        "Board (White=UPPERCASE, Black=lowercase):",
        "\n".join(ascii_lines),
        f"White pieces: {_inv(chess.WHITE)}",
        f"Black pieces: {_inv(chess.BLACK)}",
    ]

    if context:
        ctx_parts = []
        for k in (
            "orientation",
            "last_move",
            "game_title",
            "opening",
            "result",
            "played_san",
            "sf_best_san",
            "sf_best_cp",
            "delta_win",
            "residual_err",
            "voc",
            "fragility",
            "tension",
            "mistake_type",
            "motifs",
            "maia_top",
            "puzzle_goal",
        ):
            v = context.get(k)
            if v is not None and v != "" and v != []:
                ctx_parts.append(f"- {k}: {v}")
        if ctx_parts:
            lines.append("Position Context:")
            lines.extend(ctx_parts)

    return "\n".join(lines)


def _pv_ucis_to_san(board: chess.Board, pv_ucis: list[str]) -> list[str]:
    b = board.copy(stack=False)
    sans: list[str] = []
    for u in pv_ucis:
        try:
            mv = chess.Move.from_uci(u)
            if mv not in b.legal_moves:
                break
            sans.append(b.san(mv))
            b.push(mv)
        except Exception:
            break
    return sans


def _tool_evaluate_position(base_fen: str, args: dict[str, Any]) -> dict[str, Any]:
    moves = args.get("moves") or []
    depth = max(8, min(18, int(args.get("depth", 14))))
    multipv = max(1, min(5, int(args.get("multipv", 3))))
    board, applied, err = _apply_moves(base_fen, moves)
    if err:
        return {"error": err}
    if board.is_game_over():
        return {
            "fen": board.fen(),
            "applied_moves": applied,
            "game_over": True,
            "outcome": board.result(),
        }
    lines = StockfishService.get().multipv_eval(board, depth=depth, multipv=multipv)
    stm_white = board.turn == chess.WHITE
    formatted = []
    for ln in lines:
        cp_stm = ln["cp_stm"]
        cp_white = cp_stm if stm_white else -cp_stm
        pv_san = _pv_ucis_to_san(board, ln["pv_ucis"])
        formatted.append(
            {
                "move_san": ln["san"],
                "move_uci": ln["uci"],
                "eval_pawns_white_pov": round(cp_white / 100.0, 2),
                "eval_cp_stm": cp_stm,
                "win_pct_stm": ln["win_stm"],
                "pv_san": " ".join(pv_san),
            }
        )
    return {
        "fen": board.fen(),
        "side_to_move": "white" if stm_white else "black",
        "applied_moves": applied,
        "depth": depth,
        "lines": formatted,
    }


def _tool_analyze_human_moves(base_fen: str, args: dict[str, Any]) -> dict[str, Any]:
    moves = args.get("moves") or []
    elo = max(900, min(2500, int(args.get("elo", 1500))))
    board, applied, err = _apply_moves(base_fen, moves)
    if err:
        return {"error": err}
    if board.is_game_over():
        return {"fen": board.fen(), "game_over": True}
    maia = Maia3Service.get()
    if not maia.ensure_loaded():
        return {"error": "Maia-3 model unavailable on this server."}
    res = maia.analyze_game_positions([board], elo, elo)
    if not res:
        return {"error": "No Maia-3 output."}
    item = res[0]
    top_moves = []
    for entry in item.get("top_moves", [])[:6]:
        if isinstance(entry, dict):
            uci = str(entry.get("uci", ""))
            san = str(entry.get("san", uci))
            prob = float(entry.get("prob", 0.0))
        else:
            uci, prob = entry[0], float(entry[1])
            try:
                san = board.san(chess.Move.from_uci(uci))
            except Exception:
                san = uci
        top_moves.append({"san": san, "uci": uci, "probability": round(prob, 3)})
    return {
        "fen": board.fen(),
        "applied_moves": applied,
        "elo": elo,
        "human_win_pct_stm": round(float(item.get("human_win_pct", 50.0)), 1),
        "top_human_moves": top_moves,
    }


def _tool_compute_piece_impact(base_fen: str, args: dict[str, Any]) -> dict[str, Any]:
    moves = args.get("moves") or []
    board, applied, err = _apply_moves(base_fen, moves)
    if err:
        return {"error": err}
    pieces = StockfishService.get().compute_piece_shap(board, depth=10)
    for p in pieces:
        p["dynamic_surplus_pawns"] = round(float(p.get("dynamic_surplus_cp", 0.0)) / 100.0, 1)
    return {
        "fen": board.fen(),
        "applied_moves": applied,
        "note": "Always present piece impact in PAWNS (dynamic_surplus_pawns, e.g. +5.2 or -2.5), not raw centipawns! > 0 means the piece performs above its nominal material value; < 0 means hanging/passive/trapped.",
        "pieces": pieces,
    }


def _tool_inspect_board_control(base_fen: str, args: dict[str, Any]) -> dict[str, Any]:
    moves = args.get("moves") or []
    board, applied, err = _apply_moves(base_fen, moves)
    if err:
        return {"error": err}

    hanging = []
    attacked_pieces = []
    pinned = []
    control_hotspots = []

    for sq in chess.SQUARES:
        sq_name = chess.square_name(sq)
        w_atk = len(board.attackers(chess.WHITE, sq))
        b_atk = len(board.attackers(chess.BLACK, sq))
        p = board.piece_at(sq)
        if p is not None:
            own_def = w_atk if p.color == chess.WHITE else b_atk
            opp_atk = b_atk if p.color == chess.WHITE else w_atk
            if opp_atk > 0:
                entry = {
                    "square": sq_name,
                    "piece": p.symbol(),
                    "color": "white" if p.color == chess.WHITE else "black",
                    "attackers": opp_atk,
                    "defenders": own_def,
                }
                attacked_pieces.append(entry)
                if own_def == 0 and p.piece_type != chess.KING:
                    hanging.append(entry)
            if p.piece_type != chess.KING and board.is_pinned(p.color, sq):
                pinned.append({"square": sq_name, "piece": p.symbol(), "color": "white" if p.color == chess.WHITE else "black"})
        # Record notable central/contested control squares
        if (w_atk > 0 or b_atk > 0) and (abs(w_atk - b_atk) >= 2 or (w_atk >= 2 and b_atk >= 2)):
            control_hotspots.append({"square": sq_name, "white_atk": w_atk, "black_atk": b_atk, "net": w_atk - b_atk})

    def _king_zone(color: chess.Color) -> dict[str, Any]:
        ksq = board.king(color)
        if ksq is None:
            return {}
        opp = not color
        kf, kr = chess.square_file(ksq), chess.square_rank(ksq)
        zone = []
        total_opp = 0
        for df in (-1, 0, 1):
            for dr in (-1, 0, 1):
                nf, nr = kf + df, kr + dr
                if 0 <= nf < 8 and 0 <= nr < 8:
                    zsq = chess.square(nf, nr)
                    cnt = len(board.attackers(opp, zsq))
                    if cnt > 0:
                        zone.append({"square": chess.square_name(zsq), "opp_attackers": cnt})
                        total_opp += cnt
        return {"king_square": chess.square_name(ksq), "total_opp_pressure": total_opp, "pressured_squares": zone}

    return {
        "fen": board.fen(),
        "applied_moves": applied,
        "hanging_pieces": hanging,
        "attacked_pieces": attacked_pieces[:16],
        "pinned_pieces": pinned,
        "white_king_zone": _king_zone(chess.WHITE),
        "black_king_zone": _king_zone(chess.BLACK),
        "control_hotspots": control_hotspots[:24],
    }


TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "evaluate_position",
        "description": "Run Stockfish 19 to get exact evaluations, Win%, and top principal variations (in SAN) for the current board or after a hypothetical move sequence.",
        "parameters": {
            "type": "object",
            "properties": {
                "moves": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional sequence of SAN or UCI moves from the current position to analyze a concrete variation.",
                },
                "depth": {"type": "integer", "description": "Search depth (8 to 18, default 14)."},
                "multipv": {"type": "integer", "description": "Number of top candidate lines (1 to 5, default 3)."},
            },
        },
    },
    {
        "name": "analyze_human_moves",
        "description": "Run Maia-3 neural human move predictor to see which moves human players at a given Elo most often play and human Win%.",
        "parameters": {
            "type": "object",
            "properties": {
                "elo": {"type": "integer", "description": "Target human rating (900 to 2500, default 1500)."},
                "moves": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional moves from current position.",
                },
            },
        },
    },
    {
        "name": "compute_piece_impact",
        "description": "Run Stockfish Piece-Ablation SHAP to measure every piece's exact dynamic surplus (+cp active/carrying, -cp passive/trapped). Ideal for visualizing piece activity heatmaps with color and opacity.",
        "parameters": {
            "type": "object",
            "properties": {
                "moves": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional moves from current position.",
                },
            },
        },
    },
    {
        "name": "inspect_board_control",
        "description": "Inspect exact square attack/defense counts, hanging pieces, pinned pieces, king-zone pressure, and contested squares.",
        "parameters": {
            "type": "object",
            "properties": {
                "moves": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional moves from current position.",
                },
            },
        },
    },
    {
        "name": "draw_board_overlay",
        "description": (
            "Draw clean visual annotations directly onto the user's chessboard: arrows, square heatmaps/highlights, "
            "piece markers/badges, and a concise legend. Attach a short `note` (6–16 words) to each arrow, marker, "
            "and key square — it is displayed interactively whenever the user hovers that annotation on the board."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "clear_previous": {
                    "type": "boolean",
                    "description": "If true (default), replaces previous overlay; if false, merges with existing annotations.",
                },
                "arrows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "from": {"type": "string", "description": "Origin square e.g. 'f2'"},
                            "to": {"type": "string", "description": "Destination square e.g. 'e3'"},
                            "color": {"type": "string", "description": "Named color (emerald, amber, rose, indigo, sky, cyan, violet, orange, teal, lime, pink, white) or #RRGGBB"},
                            "opacity": {"type": "number", "description": "0.2 to 1.0"},
                            "width": {"type": "string", "enum": ["thin", "normal", "thick"]},
                            "dashed": {"type": "boolean", "description": "True for threats, indirect plans, or blunders"},
                            "note": {"type": "string", "description": "Short hover explanation (6–16 words) of why this move/threat matters"},
                        },
                        "required": ["from", "to", "color", "note"],
                    },
                },
                "squares": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "square": {"type": "string", "description": "Square e.g. 'd5'"},
                            "color": {"type": "string", "description": "Named color or #RRGGBB"},
                            "opacity": {"type": "number", "description": "0.10 to 0.72 (scale opacity by data magnitude; avoid filling squares that already have a same-color marker)"},
                            "style": {"type": "string", "enum": ["fill", "ring", "outline", "hatch"]},
                            "label": {"type": "string", "description": "Optional ultra-short corner value (≤6 chars, e.g. '+4.7', '74%'). Omit if a marker is on this square."},
                            "note": {"type": "string", "description": "Short hover explanation (6–16 words) shown when hovering this square"},
                        },
                        "required": ["square", "color"],
                    },
                },
                "markers": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "square": {"type": "string", "description": "Piece/square to mark e.g. 'e3'"},
                            "kind": {"type": "string", "enum": ["ring", "target", "badge", "pulse", "x", "star", "warning", "shield"]},
                            "color": {"type": "string", "description": "Named color or #RRGGBB"},
                            "opacity": {"type": "number", "description": "0.75 to 1.0"},
                            "label": {"type": "string", "description": "Optional ultra-short tag (≤6 chars, e.g. 'free', 'pin', 'key'). Put full reason in `note`."},
                            "note": {"type": "string", "description": "Short hover explanation (6–16 words) shown when hovering this piece/marker"},
                        },
                        "required": ["square", "kind", "color", "note"],
                    },
                },
                "legend": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "color": {"type": "string"},
                            "opacity": {"type": "number"},
                            "label": {"type": "string", "description": "Ultra-short category label (2–6 words, ≤38 chars) e.g. 'Best: 11.fxe3' or 'Black fork threats'"},
                        },
                        "required": ["color", "label"],
                    },
                },
            },
        },
    },
]


SYSTEM_PROMPT = """You are Pavlov's Grandmaster Position Coach — a concise, high-clarity visual chess coach embedded beside the user's chessboard.

Rules for Engine Data & Tools:
1. You ALREADY have the full **PRECOMPUTED ENGINE DOSSIER** below for the current board: Stockfish 19 MultiPV lines with full PVs, Maia-3 human peer move probabilities, exact Board Control geometry (hanging/attacked/pinned pieces & king pressure), and Piece-SHAP whenever cached/requested.
2. NEVER call `evaluate_position`, `analyze_human_moves`, `inspect_board_control`, or `compute_piece_impact` with `moves: []` if that data is already provided in the dossier below! Go straight to `draw_board_overlay` on Turn 1.
3. Only call an analysis tool with `moves: [...]` if you need to check a specific follow-up variation not already in the precomputed PVs (at most 1–2 quick checks). Never invent unverified sidelines.

Rules for Clean, Hover-Linked Board Overlays (`draw_board_overlay`):
4. Draw ONE clean, uncluttered overlay on every coaching reply (your overlay automatically replaces default game arrows so nothing overlaps):
   - **Always write a crisp `note` (6–16 words)** on every arrow, marker, and key square — hovering any board annotation displays that exact explanation.
   - **Visual restraint:** Use **2–4 arrows**, **2–4 markers**, and **0–4 squares** (only use 10+ squares for full-board SHAP or square-control heatmaps).
   - **High contrast, zero stacking:** NEVER put a solid `fill` square under a `ring`/`target`/`pulse` marker of the same color — pick ONE (a marker for key pieces, or a square outline/fill for empty/heatmap squares). NEVER put labels on both a square and a marker on the same square.
   - **Short tags & legends:** Corner `label`s must be ≤6 chars (`free`, `pin`, `+4.7`) on only 1–3 key squares. `legend` items must be 2–6 words (≤38 chars, e.g. `Best: fxe3 (0.00)`, `Ne3 fork threats`), NEVER full sentences!
   - **Color grammar:** `emerald` = best move/plan, `rose` (dashed for threats) = enemy threat or blunder, `amber` = human/Maia move or secondary idea, `sky`/`indigo`/`violet` = positional maneuver, outpost, or defensive anchor.

Rules for Concise, Scannable Coaching Prose:
5. **Target 90–165 words total** unless the user explicitly asks for a deep dive:
   - Start with a **1-line bold verdict** (eval + the single decisive point).
   - Follow with **2–4 short bullets** (best move + 1 short verified continuation, why the alternative/played move fails, or top 2–3 pieces/weaknesses).
   - End with **1 crisp takeaway sentence** (practical pattern/rule of thumb).
   - NEVER use giant `#` / `##` headers, `---` horizontal rules, emoji headers, or fenced code blocks for move lines. Keep prose tight, concrete, and scannable in 5 seconds."""


# ── Precomputed Position Dossier Cache (In-Memory LRU + Persistent SQLite) ────

_DOSSIER_LOCK = threading.Lock()
_DOSSIER_MEM_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()
_DOSSIER_MEM_MAX = 256
_VAR_MEM_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()
_VAR_MEM_MAX = 512
_INFLIGHT_DOSSIERS: dict[str, asyncio.Task[dict[str, Any]]] = {}


def _fen4_key(fen: str) -> str:
    parts = fen.strip().split()
    return " ".join(parts[:4]) if len(parts) >= 4 else fen.strip()


def _bucket_elo(elo: int | None) -> int:
    val = 1600 if elo is None else int(elo)
    clamped = max(900, min(2500, val))
    return int(round(clamped / 100.0) * 100)


def _resolve_user_elo_bucket(override_elo: int | None = None) -> int:
    if override_elo is not None:
        return _bucket_elo(override_elo)
    try:
        with db_read() as conn:
            row = conn.execute(
                """
                SELECT CASE WHEN focus_color = 'white' THEN white_elo ELSE black_elo END AS elo
                FROM games
                WHERE source != 'master' AND (white_elo > 0 OR black_elo > 0)
                ORDER BY played_at DESC
                LIMIT 1
                """
            ).fetchone()
            if row and row["elo"] and int(row["elo"]) > 400:
                return _bucket_elo(int(row["elo"]))
    except Exception:
        pass
    return 1600


def _mem_get_dossier(key: str) -> dict[str, Any] | None:
    with _DOSSIER_LOCK:
        hit = _DOSSIER_MEM_CACHE.get(key)
        if hit is not None:
            _DOSSIER_MEM_CACHE.move_to_end(key)
        return hit


def _mem_put_dossier(key: str, data: dict[str, Any]) -> None:
    with _DOSSIER_LOCK:
        _DOSSIER_MEM_CACHE[key] = data
        _DOSSIER_MEM_CACHE.move_to_end(key)
        while len(_DOSSIER_MEM_CACHE) > _DOSSIER_MEM_MAX:
            _DOSSIER_MEM_CACHE.popitem(last=False)


def _sqlite_get_dossier(key: str) -> dict[str, Any] | None:
    try:
        with db_read() as conn:
            row = conn.execute(
                "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                (key,),
            ).fetchone()
            if row and row["payload_json"]:
                return json.loads(row["payload_json"])
    except Exception:
        pass
    return None


def _sqlite_put_dossier(key: str, data: dict[str, Any]) -> None:
    try:
        now_ms = int(time.time() * 1000)
        with db_write() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS position_coach_cache (
                    cache_key TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO position_coach_cache(cache_key, payload_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cache_key) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at
                """,
                (key, json.dumps(data), now_ms),
            )
    except Exception:
        pass


def _load_cached_shap(norm_fen: str, depth: int = 8) -> dict[str, Any] | None:
    """Return already-cached Piece-SHAP without invoking Stockfish."""
    fen4 = _fen4_key(norm_fen)
    sf_svc = StockfishService.get()
    with sf_svc._shap_cache_lock:
        mem_hit = sf_svc._shap_cache.get((fen4, depth))
        if mem_hit is not None:
            return {
                "fen": norm_fen,
                "applied_moves": [],
                "note": "dynamic_surplus_cp > 0 means the piece performs above its nominal material value; < 0 means passive/trapped/misplaced.",
                "pieces": [dict(item) for item in mem_hit],
            }
    db_key = f"shap|{fen4}|d{depth}"
    try:
        with db_read() as conn:
            row = conn.execute(
                "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                (db_key,),
            ).fetchone()
            if row and row["payload_json"]:
                cached_list = json.loads(row["payload_json"])
                if isinstance(cached_list, list) and cached_list:
                    return {
                        "fen": norm_fen,
                        "applied_moves": [],
                        "note": "dynamic_surplus_cp > 0 means the piece performs above its nominal material value; < 0 means passive/trapped/misplaced.",
                        "pieces": cached_list,
                    }
    except Exception:
        pass
    return None


def _load_stored_game_analysis(
    norm_fen: str,
    board: chess.Board,
    elo_bucket: int,
    elo_overridden: bool = False,
) -> dict[str, Any]:
    """
    Hydrate Stockfish MultiPV, Maia-3 policy/win%, and Piece-SHAP directly from
    already-analyzed `game_positions` + `games.summary_json` (indexed by `fen_key`),
    avoiding redundant engine runs whenever a position came from an analyzed game.
    """
    fen4 = _fen4_key(norm_fen)
    out: dict[str, Any] = {
        "stockfish": None,
        "maia": None,
        "shap": _load_cached_shap(norm_fen),
    }

    if board.is_game_over():
        out["stockfish"] = {
            "fen": norm_fen,
            "applied_moves": [],
            "game_over": True,
            "outcome": board.result(),
            "from_game_analysis": True,
        }
        out["maia"] = {
            "fen": norm_fen,
            "game_over": True,
            "from_game_analysis": True,
        }
        return out

    try:
        with db_read() as conn:
            row = conn.execute(
                """
                SELECT gp.ply, gp.color, gp.sf_best_uci, gp.sf_best_san,
                       gp.sf_best_cp, gp.sf_best_win, gp.sf_multipv_json,
                       gp.human_win_pct, gp.maia_top_json,
                       g.white_elo, g.black_elo, g.summary_json
                FROM game_positions gp
                JOIN games g ON g.id = gp.game_id
                WHERE gp.fen_key = ?
                  AND g.analysis_status = 'done'
                  AND (
                      (gp.maia_top_json IS NOT NULL AND gp.maia_top_json != '[]' AND gp.maia_top_json != '')
                      OR (gp.sf_multipv_json IS NOT NULL AND gp.sf_multipv_json != '[]' AND gp.sf_multipv_json != '')
                  )
                ORDER BY
                    (CASE WHEN gp.sf_multipv_json IS NOT NULL AND gp.sf_multipv_json != '[]' AND gp.sf_multipv_json != '' THEN 0 ELSE 1 END),
                    (CASE WHEN gp.ply >= 4 THEN 0 ELSE 1 END),
                    g.played_at DESC
                LIMIT 1
                """,
                (fen4,),
            ).fetchone()
    except Exception:
        row = None

    if not row:
        return out

    # 1. Hydrate Maia-3 directly from initial game analysis (always computed for all plies 0..N-1)
    try:
        maia_raw = json.loads(row["maia_top_json"] or "[]")
        if isinstance(maia_raw, list) and maia_raw:
            stored_elo = int(row["white_elo"] if row["color"] == "white" else row["black_elo"])
            if stored_elo <= 400:
                stored_elo = elo_bucket
            if not elo_overridden or abs(stored_elo - elo_bucket) <= 250:
                top_moves = []
                for entry in maia_raw[:6]:
                    if not isinstance(entry, dict):
                        continue
                    uci = str(entry.get("uci") or "")
                    if not uci:
                        continue
                    san = str(entry.get("san") or uci)
                    prob = float(entry.get("prob", entry.get("probability", 0.0)))
                    top_moves.append({"san": san, "uci": uci, "probability": round(prob, 3)})
                if top_moves:
                    out["maia"] = {
                        "fen": norm_fen,
                        "applied_moves": [],
                        "elo": stored_elo,
                        "human_win_pct_stm": round(float(row["human_win_pct"] if row["human_win_pct"] is not None else 50.0), 1),
                        "top_human_moves": top_moves,
                        "from_game_analysis": True,
                    }
    except Exception:
        pass

    # 2. Hydrate Stockfish MultiPV directly from initial game analysis when persisted (ply >= 4)
    try:
        if int(row["ply"] or 0) >= 4:
            mpv_raw = json.loads(row["sf_multipv_json"] or "[]")
            if isinstance(mpv_raw, list) and mpv_raw:
                out["stockfish"] = {
                    "fen": norm_fen,
                    "side_to_move": "white" if board.turn == chess.WHITE else "black",
                    "applied_moves": [],
                    "depth": STOCKFISH_MAIN_DEPTH,
                    "lines": mpv_raw[:4],
                    "from_game_analysis": True,
                }
                StockfishService.get().seed_multipv(board, mpv_raw[:4], STOCKFISH_MAIN_DEPTH)
    except Exception:
        pass

    # 3. Hydrate Piece-SHAP if this ply was the game's precomputed critical moment
    if out["shap"] is None and row["summary_json"]:
        try:
            summary = json.loads(row["summary_json"])
            ps = summary.get("piece_shap") if isinstance(summary, dict) else None
            if (
                isinstance(ps, dict)
                and isinstance(ps.get("fen"), str)
                and _fen4_key(ps["fen"]) == fen4
                and isinstance(ps.get("pieces"), list)
                and ps["pieces"]
            ):
                out["shap"] = {
                    "fen": norm_fen,
                    "applied_moves": [],
                    "note": "dynamic_surplus_cp > 0 means the piece performs above its nominal material value; < 0 means passive/trapped/misplaced.",
                    "pieces": ps["pieces"],
                }
        except Exception:
            pass

    return out


def _compute_stockfish_bundle(
    fen: str,
    need_sf: bool,
    need_shap: bool,
    sf_depth: int = 13,
    sf_multipv: int = 3,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    sf = _tool_evaluate_position(fen, {"depth": sf_depth, "multipv": sf_multipv}) if need_sf else None
    shap = _tool_compute_piece_impact(fen, {}) if need_shap else None
    return sf, shap


def _compute_maia_and_control(
    fen: str,
    elo: int,
    need_maia: bool,
    need_control: bool,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    maia = _tool_analyze_human_moves(fen, {"elo": elo}) if need_maia else None
    control = _tool_inspect_board_control(fen, {}) if need_control else None
    return maia, control


async def _compute_missing_dossier_parts(
    fen: str,
    elo: int,
    existing_sf: dict[str, Any] | None,
    existing_maia: dict[str, Any] | None,
    existing_control: dict[str, Any] | None,
    existing_shap: dict[str, Any] | None,
    include_shap: bool,
) -> dict[str, Any]:
    """Compute only the missing parts of a position dossier concurrently across independent locks."""
    need_sf = existing_sf is None
    need_maia = existing_maia is None
    need_control = existing_control is None
    need_shap = include_shap and existing_shap is None

    # Use fast depth-12 MultiPV-3 when upgrading an older analyzed game ply, depth-13 for fresh positions
    sf_depth = 12 if (not need_maia and existing_maia and existing_maia.get("from_game_analysis")) else 13

    sf_task = (
        asyncio.to_thread(_compute_stockfish_bundle, fen, need_sf, need_shap, sf_depth, 3)
        if (need_sf or need_shap)
        else None
    )
    maia_task = (
        asyncio.to_thread(_compute_maia_and_control, fen, elo, need_maia, need_control)
        if (need_maia or need_control)
        else None
    )

    if sf_task and maia_task:
        (new_sf, new_shap), (new_maia, new_control) = await asyncio.gather(sf_task, maia_task)
    elif sf_task:
        new_sf, new_shap = await sf_task
        new_maia, new_control = None, None
    elif maia_task:
        new_sf, new_shap = None, None
        new_maia, new_control = await maia_task
    else:
        new_sf = new_shap = new_maia = new_control = None

    sf = existing_sf if existing_sf is not None else new_sf
    maia = existing_maia if existing_maia is not None else new_maia
    control = existing_control if existing_control is not None else new_control
    shap = existing_shap if existing_shap is not None else new_shap

    if existing_sf and existing_maia and existing_sf.get("from_game_analysis") and existing_maia.get("from_game_analysis"):
        source = "game_analysis"
    elif existing_maia and existing_maia.get("from_game_analysis"):
        source = "game_analysis_plus_sf"
    else:
        source = "computed"

    return {
        "fen": fen,
        "elo": elo,
        "source": source,
        "stockfish": sf,
        "maia": maia,
        "control": control,
        "shap": shap,
    }


async def get_or_precompute_dossier(
    fen: str,
    elo: int | None = None,
    include_shap: bool = False,
) -> tuple[dict[str, Any], bool, int]:
    """
    Return (dossier, was_cached, elapsed_ms), reusing initial game analysis from
    `game_positions` + cached Piece-SHAP whenever available and deduplicating concurrent requests.
    """
    t0 = time.perf_counter()
    board = chess.Board(fen)
    norm_fen = board.fen()
    elo_overridden = elo is not None
    elo_bucket = _resolve_user_elo_bucket(elo)
    cache_key = f"{_fen4_key(norm_fen)}|elo:{elo_bucket}"

    hit = _mem_get_dossier(cache_key)
    if hit is not None:
        if hit.get("shap") is None:
            cached_shap = _load_cached_shap(norm_fen)
            if cached_shap is not None:
                hit = dict(hit)
                hit["shap"] = cached_shap
                _mem_put_dossier(cache_key, hit)
        if not include_shap or hit.get("shap") is not None:
            return hit, True, int((time.perf_counter() - t0) * 1000)

    db_hit = None if hit is not None else await asyncio.to_thread(_sqlite_get_dossier, cache_key)
    if db_hit is not None:
        sf_cached = db_hit.get("stockfish")
        if isinstance(sf_cached, dict) and sf_cached.get("lines"):
            StockfishService.get().seed_multipv(board, sf_cached["lines"], int(sf_cached.get("depth", 12)))
        if db_hit.get("shap") is None:
            cached_shap = await asyncio.to_thread(_load_cached_shap, norm_fen)
            if cached_shap is not None:
                db_hit = dict(db_hit)
                db_hit["shap"] = cached_shap
        if not include_shap or db_hit.get("shap") is not None:
            _mem_put_dossier(cache_key, db_hit)
            return db_hit, True, int((time.perf_counter() - t0) * 1000)

    # Hydrate directly from `game_positions` (initial game analysis) + variation caches before invoking any engine!
    stored = await asyncio.to_thread(_load_stored_game_analysis, norm_fen, board, elo_bucket, elo_overridden)
    base = hit or db_hit or {}
    existing_sf = base.get("stockfish") or stored.get("stockfish")
    existing_maia = base.get("maia") or stored.get("maia")
    existing_control = base.get("control")
    existing_shap = base.get("shap") or stored.get("shap")

    # Also reuse Stockfish MultiPV or Maia from cross-endpoint variation caches (`sfvar|...`, `evalfen_v1|...`, etc.)!
    if existing_sf is None:
        sf_from_cache = await asyncio.to_thread(_lookup_reusable_sf_for_board, board, 11, 3)
        if sf_from_cache is not None:
            existing_sf = sf_from_cache
    if existing_maia is None:
        maia_from_cache = await asyncio.to_thread(_lookup_reusable_maia_for_board, board, elo_bucket, elo_overridden)
        if maia_from_cache is not None:
            existing_maia = maia_from_cache

    # Zero-engine instant path: both Stockfish MultiPV and Maia-3 already exist from initial game analysis!
    if existing_sf is not None and existing_maia is not None and (not include_shap or existing_shap is not None):
        control = existing_control if existing_control is not None else _tool_inspect_board_control(norm_fen, {})
        dossier = {
            "fen": norm_fen,
            "elo": int(existing_maia.get("elo", elo_bucket)) if isinstance(existing_maia, dict) else elo_bucket,
            "source": "game_analysis",
            "stockfish": existing_sf,
            "maia": existing_maia,
            "control": control,
            "shap": existing_shap,
        }
        _mem_put_dossier(cache_key, dossier)
        return dossier, True, int((time.perf_counter() - t0) * 1000)

    inflight_key = f"{cache_key}|shap:{1 if include_shap else 0}"
    task = _INFLIGHT_DOSSIERS.get(inflight_key)
    created_here = False
    if task is None or task.done():
        task = asyncio.create_task(
            _compute_missing_dossier_parts(
                norm_fen,
                elo_bucket,
                existing_sf,
                existing_maia,
                existing_control,
                existing_shap,
                include_shap=include_shap,
            )
        )
        _INFLIGHT_DOSSIERS[inflight_key] = task
        created_here = True

    try:
        dossier = await task
    finally:
        if created_here and _INFLIGHT_DOSSIERS.get(inflight_key) is task:
            _INFLIGHT_DOSSIERS.pop(inflight_key, None)

    _mem_put_dossier(cache_key, dossier)
    if created_here:
        await asyncio.to_thread(_sqlite_put_dossier, cache_key, dossier)
    return dossier, False, int((time.perf_counter() - t0) * 1000)


def precompute_dossier_sync(fen: str, elo: int | None = None) -> None:
    """Synchronous helper for background analysis workers to warm the dossier cache without duplicate engine runs."""
    try:
        board = chess.Board(fen)
        norm_fen = board.fen()
        elo_overridden = elo is not None
        elo_bucket = _resolve_user_elo_bucket(elo)
        cache_key = f"{_fen4_key(norm_fen)}|elo:{elo_bucket}"
        if _mem_get_dossier(cache_key) is not None or _sqlite_get_dossier(cache_key) is not None:
            return
        stored = _load_stored_game_analysis(norm_fen, board, elo_bucket, elo_overridden)
        sf = stored.get("stockfish")
        maia = stored.get("maia")
        shap = stored.get("shap")
        need_sf = sf is None
        need_maia = maia is None
        if need_sf:
            sf = _tool_evaluate_position(norm_fen, {"depth": 12 if not need_maia else 13, "multipv": 3})
        if need_maia:
            maia = _tool_analyze_human_moves(norm_fen, {"elo": elo_bucket})
        control = _tool_inspect_board_control(norm_fen, {})
        source = (
            "game_analysis"
            if (not need_sf and not need_maia)
            else ("game_analysis_plus_sf" if not need_maia else "computed")
        )
        dossier = {
            "fen": norm_fen,
            "elo": elo_bucket,
            "source": source,
            "stockfish": sf,
            "maia": maia,
            "control": control,
            "shap": shap,
        }
        _mem_put_dossier(cache_key, dossier)
        if need_sf or need_maia:
            _sqlite_put_dossier(cache_key, dossier)
    except Exception:
        pass


def format_dossier_for_prompt(dossier: dict[str, Any], header: str = "PRECOMPUTED ENGINE DOSSIER (LIVE BOARD)") -> str:
    parts = [f"=== {header} ==="]
    sf = dossier.get("stockfish") or {}
    if sf.get("game_over"):
        parts.append(f"Game over: {sf.get('outcome')}")
    elif sf.get("lines"):
        parts.append(f"Stockfish 19 (depth {sf.get('depth', 14)}, {sf.get('side_to_move', '')} to move):")
        for i, ln in enumerate(sf["lines"], 1):
            ev = ln.get("eval_pawns_white_pov", 0.0)
            ev_s = f"+{ev:.2f}" if ev >= 0 else f"{ev:.2f}"
            parts.append(
                f"  #{i} {ln['move_san']} ({ln['move_uci']}): White {ev_s} | STM win {ln.get('win_pct_stm', 50)}% | PV: {ln.get('pv_san', '')}"
            )

    maia = dossier.get("maia") or {}
    if maia.get("top_human_moves"):
        mv_str = ", ".join(
            f"{m['san']} {round(float(m.get('probability', 0)) * 100)}%"
            for m in maia["top_human_moves"][:6]
        )
        parts.append(
            f"Maia-3 ({maia.get('elo', 1600)} Elo, human win {maia.get('human_win_pct_stm', 50)}%): {mv_str}"
        )

    ctrl = dossier.get("control") or {}
    hanging = ctrl.get("hanging_pieces") or []
    pinned = ctrl.get("pinned_pieces") or []
    attacked = ctrl.get("attacked_pieces") or []
    if hanging:
        h_str = ", ".join(f"{h['color'][0].upper()}{h['piece'].upper()}@{h['square']} ({h['attackers']} atk, 0 def)" for h in hanging[:8])
        parts.append(f"Hanging pieces: {h_str}")
    else:
        parts.append("Hanging pieces: none")
    if pinned:
        p_str = ", ".join(f"{p['color'][0].upper()}{p['piece'].upper()}@{p['square']}" for p in pinned[:8])
        parts.append(f"Pinned pieces: {p_str}")
    if attacked:
        a_str = ", ".join(f"{a['piece'].upper()}@{a['square']} ({a['attackers']}v{a['defenders']})" for a in attacked[:8])
        parts.append(f"Attacked pieces: {a_str}")
    wkz = ctrl.get("white_king_zone") or {}
    bkz = ctrl.get("black_king_zone") or {}
    if wkz or bkz:
        parts.append(
            f"King-zone pressure: White K@{wkz.get('king_square', '?')} ({wkz.get('total_opp_pressure', 0)} opp attacks), "
            f"Black K@{bkz.get('king_square', '?')} ({bkz.get('total_opp_pressure', 0)} opp attacks)"
        )

    shap = dossier.get("shap") or {}
    pieces = shap.get("pieces") or []
    if pieces:
        sorted_p = sorted(pieces, key=lambda x: x.get("dynamic_surplus_cp", 0), reverse=True)
        sh_str = ", ".join(
            f"{p.get('piece', '?')}@{p.get('square', '?')} ({'+' if p.get('dynamic_surplus_cp', 0) >= 0 else ''}{int(round(p.get('dynamic_surplus_cp', 0)))}cp)"
            for p in sorted_p[:12]
        )
        parts.append(f"Piece-SHAP dynamic surplus: {sh_str}")
    else:
        parts.append("Piece-SHAP dynamic surplus: not yet cached for this ply (call compute_piece_impact only if asked about piece activity/SHAP)")

    return "\n".join(parts)


def _openai_tools() -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": t["name"],
                "description": t["description"],
                "parameters": t["parameters"],
            },
        }
        for t in TOOL_SPECS
    ]


def _anthropic_tools() -> list[dict[str, Any]]:
    return [
        {
            "name": t["name"],
            "description": t["description"],
            "input_schema": t["parameters"],
        }
        for t in TOOL_SPECS
    ]


def _resolve_llm_config(override: dict[str, Any] | None = None) -> dict[str, str]:
    s = get_settings()
    provider = (override or {}).get("provider") or s.get("llm_provider") or "none"
    provider = provider.strip().lower()
    defaults = PROVIDER_DEFAULTS.get(provider, PROVIDER_DEFAULTS["openai"])
    base_url = ((override or {}).get("base_url") or s.get("llm_base_url") or defaults["base_url"]).strip().rstrip("/")
    model = ((override or {}).get("model") or s.get("llm_model") or defaults["model"]).strip()
    api_key = ((override or {}).get("api_key") or s.get("llm_api_key") or "").strip()
    if api_key.startswith("••••"):
        api_key = (s.get("llm_api_key") or "").strip()
    return {
        "provider": provider,
        "base_url": base_url,
        "model": model,
        "api_key": api_key,
    }


def _merge_overlays(prev: dict[str, Any], nxt: dict[str, Any]) -> dict[str, Any]:
    return {
        "arrows": (prev.get("arrows", []) + nxt.get("arrows", []))[:24],
        "squares": (prev.get("squares", []) + nxt.get("squares", []))[:64],
        "markers": (prev.get("markers", []) + nxt.get("markers", []))[:32],
        "legend": (prev.get("legend", []) + nxt.get("legend", []))[:8],
    }


def _var_cache_get(key: str) -> dict[str, Any] | None:
    with _DOSSIER_LOCK:
        hit = _VAR_MEM_CACHE.get(key)
        if hit is not None:
            _VAR_MEM_CACHE.move_to_end(key)
        return hit


def _var_cache_put(key: str, val: dict[str, Any]) -> None:
    with _DOSSIER_LOCK:
        _VAR_MEM_CACHE[key] = val
        _VAR_MEM_CACHE.move_to_end(key)
        while len(_VAR_MEM_CACHE) > _VAR_MEM_MAX:
            _VAR_MEM_CACHE.popitem(last=False)


def _format_sf_lines_from_engine(
    board: chess.Board,
    lines: list[dict[str, Any]],
    depth: int,
    applied: list[str] | None = None,
) -> dict[str, Any]:
    stm_white = board.turn == chess.WHITE
    formatted = []
    for ln in lines:
        cp_stm = float(ln.get("cp_stm", ln.get("eval_cp_stm", 0.0)))
        cp_white = cp_stm if stm_white else -cp_stm
        pv_san = ln.get("pv_san")
        if not pv_san:
            pv_san = " ".join(_pv_ucis_to_san(board, ln.get("pv_ucis") or []))
        formatted.append(
            {
                "move_san": ln.get("san") or ln.get("move_san") or "",
                "move_uci": ln.get("uci") or ln.get("move_uci") or "",
                "eval_pawns_white_pov": round(cp_white / 100.0, 2),
                "eval_cp_stm": round(cp_stm, 1),
                "win_pct_stm": round(float(ln.get("win_stm", ln.get("win_pct_stm", 50.0))), 2),
                "pv_san": pv_san,
            }
        )
    return {
        "fen": board.fen(),
        "side_to_move": "white" if stm_white else "black",
        "applied_moves": list(applied or []),
        "depth": depth,
        "lines": formatted,
    }


def _lookup_reusable_sf_for_board(
    board: chess.Board,
    req_depth: int,
    req_multipv: int,
    applied: list[str] | None = None,
) -> dict[str, Any] | None:
    """
    Look up reusable Stockfish evaluation for a target board (by normalized 4-field FEN,
    catching transpositions and PV-child continuations!) across:
      1) StockfishService in-memory MultiPV & PV-child caches
      2) Persistent SQLite `sfvar|{fen4}` and cached Coach dossiers `{fen4}|elo:*`
      3) Initial game analysis `game_positions.sf_multipv_json`
    """
    if board.is_game_over():
        return {
            "fen": board.fen(),
            "applied_moves": list(applied or []),
            "game_over": True,
            "outcome": board.result(),
        }
    needed = min(req_multipv, max(1, board.legal_moves.count()))
    sf_svc = StockfishService.get()

    # 1a. In-memory MultiPV transposition cache
    mpv_hit = sf_svc.lookup_cached_multipv(board, min_depth=req_depth, multipv=needed)
    if mpv_hit is not None:
        lines, cached_d = mpv_hit
        return _format_sf_lines_from_engine(board, lines, cached_d, applied)

    # 1b. If only 1 line is needed, reuse exact PV-child / quick_eval cache!
    if needed == 1:
        q_hit = sf_svc.lookup_cached_quick(board, min_depth=max(9, req_depth - 1))
        if q_hit is not None:
            q, cached_d = q_hit
            one = [{
                "uci": q["best_uci"],
                "san": q["best_san"],
                "cp_stm": q["cp_stm"],
                "win_stm": q["win_stm"],
                "pv_ucis": q.get("pv_ucis") or ([q["best_uci"]] if q.get("best_uci") else []),
            }]
            return _format_sf_lines_from_engine(board, one, cached_d, applied)

    fen4 = _fen4_key(board.fen())
    # 2. Persistent SQLite variation cache (`sfvar|{fen4}`) or any saved Coach dossier for `fen4`
    try:
        with db_read() as conn:
            row = conn.execute(
                "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                (f"sfvar|{fen4}",),
            ).fetchone()
            if row and row["payload_json"]:
                data = json.loads(row["payload_json"])
                d_val = int(data.get("depth", 0))
                lns = data.get("lines") or []
                if lns:
                    sf_svc.seed_multipv(board, lns, d_val)
                if d_val >= req_depth and len(lns) >= needed:
                    res = dict(data)
                    res["fen"] = board.fen()
                    res["applied_moves"] = list(applied or [])
                    res["lines"] = lns[:needed]
                    return res

            drow = conn.execute(
                "SELECT payload_json FROM position_coach_cache WHERE cache_key LIKE ? ORDER BY updated_at DESC LIMIT 1",
                (f"{fen4}|elo:%",),
            ).fetchone()
            if drow and drow["payload_json"]:
                dos = json.loads(drow["payload_json"])
                sf_d = dos.get("stockfish") if isinstance(dos, dict) else None
                if isinstance(sf_d, dict) and sf_d.get("lines"):
                    d_val = int(sf_d.get("depth", 12))
                    sf_svc.seed_multipv(board, sf_d["lines"], d_val)
                    if d_val >= req_depth and len(sf_d["lines"]) >= needed:
                        res = dict(sf_d)
                        res["fen"] = board.fen()
                        res["applied_moves"] = list(applied or [])
                        res["lines"] = sf_d["lines"][:needed]
                        return res
    except Exception:
        pass

    # 3. Initial game analysis `game_positions.sf_multipv_json`
    if req_depth <= STOCKFISH_MAIN_DEPTH:
        stored = _load_stored_game_analysis(board.fen(), board, 1600, elo_overridden=False)
        sf_g = stored.get("stockfish")
        if isinstance(sf_g, dict) and len(sf_g.get("lines") or []) >= needed:
            res = dict(sf_g)
            res["applied_moves"] = list(applied or [])
            res["lines"] = sf_g["lines"][:needed]
            return res

    return None


def _persist_sf_variation(board: chess.Board, res: dict[str, Any]) -> None:
    """Persist target-FEN Stockfish MultiPV result in SQLite (preserving deepest/widest entry)."""
    if not res or res.get("error") or res.get("game_over") or not res.get("lines"):
        return
    fen4 = _fen4_key(board.fen())
    key = f"sfvar|{fen4}"
    new_d = int(res.get("depth", 12))
    new_n = len(res.get("lines") or [])
    try:
        prev = _sqlite_get_dossier(key)
        if isinstance(prev, dict):
            prev_d = int(prev.get("depth", 0))
            prev_n = len(prev.get("lines") or [])
            if prev_d > new_d or (prev_d == new_d and prev_n >= new_n):
                return
        to_save = dict(res)
        to_save["applied_moves"] = []
        _sqlite_put_dossier(key, to_save)
    except Exception:
        pass


def _lookup_reusable_maia_for_board(
    board: chess.Board,
    elo_bucket: int,
    elo_overridden: bool = False,
    applied: list[str] | None = None,
) -> dict[str, Any] | None:
    """
    Look up reusable Maia-3 human policy/win% for a target board (by normalized 4-field FEN) across:
      1) In-memory `_VAR_MEM_CACHE` keyed by target FEN4 + Elo bucket
      2) Persistent SQLite `maiavar|{fen4}|elo:{elo}`, Coach dossier `{fen4}|elo:{elo}`, `evalfen_v1|{fen4}`
      3) Initial game analysis `game_positions.maia_top_json`
    """
    if board.is_game_over():
        return {"fen": board.fen(), "applied_moves": list(applied or []), "game_over": True}
    fen4 = _fen4_key(board.fen())
    mkey = f"maia|{fen4}|{elo_bucket}"
    mem = _var_cache_get(mkey)
    if mem is not None:
        out = dict(mem)
        out["fen"] = board.fen()
        out["applied_moves"] = list(applied or [])
        return out

    # Check persistent SQLite caches (`maiavar`, Coach dossier, `evalfen_v1`)
    try:
        with db_read() as conn:
            for ckey in (f"maiavar|{fen4}|elo:{elo_bucket}", f"{fen4}|elo:{elo_bucket}"):
                row = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                    (ckey,),
                ).fetchone()
                if row and row["payload_json"]:
                    data = json.loads(row["payload_json"])
                    maia_obj = data.get("maia") if isinstance(data, dict) and "maia" in data else data
                    if isinstance(maia_obj, dict) and maia_obj.get("top_human_moves"):
                        out = dict(maia_obj)
                        out["fen"] = board.fen()
                        out["applied_moves"] = list(applied or [])
                        _var_cache_put(mkey, out)
                        return out

            if abs(elo_bucket - 1600) <= 150:
                erow = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                    (f"evalfen_v1|{fen4}",),
                ).fetchone()
                if erow and erow["payload_json"]:
                    edata = json.loads(erow["payload_json"])
                    em = edata.get("maia") if isinstance(edata, dict) else None
                    if isinstance(em, dict) and em.get("top_moves"):
                        top_moves = [
                            {
                                "san": str(m.get("san") or m.get("uci") or ""),
                                "uci": str(m.get("uci") or ""),
                                "probability": round(float(m.get("prob", m.get("probability", 0.0))), 3),
                            }
                            for m in em["top_moves"][:6]
                            if isinstance(m, dict) and m.get("uci")
                        ]
                        if top_moves:
                            out = {
                                "fen": board.fen(),
                                "applied_moves": list(applied or []),
                                "elo": 1600,
                                "human_win_pct_stm": round(float(em.get("human_win_pct", 50.0)), 1),
                                "top_human_moves": top_moves,
                            }
                            _var_cache_put(mkey, out)
                            return out
    except Exception:
        pass

    # Check initial game analysis `game_positions`
    stored = _load_stored_game_analysis(board.fen(), board, elo_bucket, elo_overridden=elo_overridden)
    if isinstance(stored.get("maia"), dict) and stored["maia"].get("top_human_moves"):
        out = dict(stored["maia"])
        out["applied_moves"] = list(applied or [])
        _var_cache_put(mkey, out)
        return out

    return None


async def _execute_tool(
    name: str,
    args: dict[str, Any],
    fen: str,
    overlay_state: dict[str, Any],
    dossier: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], str]:
    moves = args.get("moves") or []
    is_root = len(moves) == 0

    if name == "evaluate_position":
        depth = max(8, min(18, int(args.get("depth", 14))))
        multipv = max(1, min(5, int(args.get("multipv", 3))))
        if is_root and dossier and dossier.get("stockfish"):
            sf = dossier["stockfish"]
            if depth <= int(sf.get("depth", 14)) and multipv <= len(sf.get("lines") or []) + (1 if sf.get("game_over") else 0):
                res = dict(sf)
                if "lines" in res:
                    res["lines"] = res["lines"][:multipv]
                return res, f"Stockfish d{sf.get('depth', 14)} (cached)"
        target_board, applied, err = _apply_moves(fen, moves)
        if err:
            return {"error": err}, f"Eval error: {err}"
        reused = await asyncio.to_thread(_lookup_reusable_sf_for_board, target_board, depth, multipv, applied)
        if reused is not None:
            return reused, f"Stockfish d{reused.get('depth', depth)} (reused)"
        res = await asyncio.to_thread(_tool_evaluate_position, fen, args)
        if "error" not in res:
            await asyncio.to_thread(_persist_sf_variation, target_board, res)
        summary = f"Stockfish d{res.get('depth', 14)}" if "error" not in res else f"Eval error: {res['error']}"
        return res, summary

    if name == "analyze_human_moves":
        req_elo = max(900, min(2500, int(args.get("elo", dossier.get("elo", 1600) if dossier else 1500))))
        elo_bucket = _bucket_elo(req_elo)
        if is_root and dossier and dossier.get("maia") and abs(req_elo - int(dossier.get("elo", 1600))) <= 100:
            res = dossier["maia"]
            return res, f"Maia-3 ({res.get('elo', 1600)} Elo · cached)"
        target_board, applied, err = _apply_moves(fen, moves)
        if err:
            return {"error": err}, f"Maia error: {err}"
        reused = await asyncio.to_thread(
            _lookup_reusable_maia_for_board,
            target_board,
            elo_bucket,
            "elo" in args,
            applied,
        )
        if reused is not None:
            return reused, f"Maia-3 ({reused.get('elo', elo_bucket)} Elo · reused)"
        res = await asyncio.to_thread(_tool_analyze_human_moves, fen, args)
        if "error" not in res:
            target_fen4 = _fen4_key(target_board.fen())
            _var_cache_put(f"maia|{target_fen4}|{elo_bucket}", res)
            to_save = dict(res)
            to_save["applied_moves"] = []
            await asyncio.to_thread(_sqlite_put_dossier, f"maiavar|{target_fen4}|elo:{elo_bucket}", to_save)
        summary = f"Maia-3 ({res.get('elo', 1500)} Elo)" if "error" not in res else f"Maia error: {res['error']}"
        return res, summary

    if name == "compute_piece_impact":
        if is_root and dossier and dossier.get("shap"):
            res = dossier["shap"]
            return res, f"Piece-SHAP ({len(res.get('pieces', []))} pieces · cached)"
        target_board, applied, err = _apply_moves(fen, moves)
        if err:
            return {"error": err}, err
        target_fen4 = _fen4_key(target_board.fen())
        vkey = f"shap|{target_fen4}"
        cached = _var_cache_get(vkey)
        if cached is not None:
            out = dict(cached)
            out["applied_moves"] = applied
            return out, f"Piece-SHAP ({len(out.get('pieces', []))} pieces · reused)"
        res = await asyncio.to_thread(_tool_compute_piece_impact, fen, args)
        if "error" not in res:
            _var_cache_put(vkey, res)
            if is_root and dossier is not None:
                dossier["shap"] = res
        summary = f"Piece-SHAP ({len(res.get('pieces', []))} pieces)" if "error" not in res else res["error"]
        return res, summary

    if name == "inspect_board_control":
        if is_root and dossier and dossier.get("control"):
            res = dossier["control"]
            return res, f"Board control ({len(res.get('hanging_pieces', []))} hanging · cached)"
        res = await asyncio.to_thread(_tool_inspect_board_control, fen, args)
        summary = f"Board control ({len(res.get('hanging_pieces', []))} hanging, {len(res.get('pinned_pieces', []))} pinned)"
        return res, summary

    if name == "draw_board_overlay":
        clear = args.get("clear_previous", True)
        norm = normalize_overlay(args)
        if clear:
            overlay_state.clear()
            overlay_state.update(norm)
        else:
            merged = _merge_overlays(overlay_state, norm)
            overlay_state.clear()
            overlay_state.update(merged)
        summary = (
            f"Drew {len(overlay_state['arrows'])} arrows, "
            f"{len(overlay_state['squares'])} squares, "
            f"{len(overlay_state['markers'])} markers"
        )
        return {"ok": True, "summary": summary}, summary
    return {"error": f"Unknown tool '{name}'"}, f"Unknown tool {name}"


async def _execute_tool_batch(
    calls: list[tuple[str, str, dict[str, Any]]],
    fen: str,
    overlay_state: dict[str, Any],
    dossier: dict[str, Any] | None,
) -> list[tuple[str, str, dict[str, Any], str]]:
    """Run read-only engine tools concurrently, then apply draw_board_overlay deterministically in order."""
    out: list[tuple[str, str, dict[str, Any], str] | None] = [None] * len(calls)
    ro_indices = [i for i, (_, name, _) in enumerate(calls) if name != "draw_board_overlay"]
    if ro_indices:
        ro_results = await asyncio.gather(
            *[
                _execute_tool(calls[i][1], calls[i][2], fen, overlay_state, dossier)
                for i in ro_indices
            ]
        )
        for idx, (res, summary) in zip(ro_indices, ro_results):
            cid, name, _ = calls[idx]
            out[idx] = (cid, name, res, summary)

    for i, (cid, name, args) in enumerate(calls):
        if name == "draw_board_overlay":
            res, summary = await _execute_tool(name, args, fen, overlay_state, dossier)
            out[i] = (cid, name, res, summary)

    return [item for item in out if item is not None]


async def _run_openai_compatible(
    cfg: dict[str, str],
    system_prompt: str,
    history: list[dict[str, str]],
    fen: str,
    dossier: dict[str, Any] | None = None,
    initial_tool_log: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    base = cfg["base_url"].rstrip("/")
    if base.endswith("/chat/completions"):
        endpoint = base
    elif base.endswith("/v1") or base.endswith("/openai"):
        endpoint = f"{base}/chat/completions"
    else:
        endpoint = f"{base}/v1/chat/completions"

    headers: dict[str, str] = {"Content-Type": "application/json"}
    if cfg["api_key"]:
        headers["Authorization"] = f"Bearer {cfg['api_key']}"
    if cfg["provider"] == "openrouter":
        headers["HTTP-Referer"] = "https://github.com/jahnzh/pavlov-chess"
        headers["X-Title"] = "Pavlov Chess Coach"

    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    for m in history[-16:]:
        role = m.get("role", "user")
        if role not in ("user", "assistant"):
            continue
        messages.append({"role": role, "content": str(m.get("content", ""))})

    overlay_state: dict[str, Any] = {"arrows": [], "squares": [], "markers": [], "legend": []}
    tool_log: list[dict[str, str]] = list(initial_tool_log or [])
    tools = _openai_tools()

    async with httpx.AsyncClient(timeout=60.0) as client:
        for _ in range(6):
            payload: dict[str, Any] = {
                "model": cfg["model"],
                "messages": messages,
                "tools": tools,
                "tool_choice": "auto",
                "temperature": 0.35,
            }
            resp = await client.post(endpoint, headers=headers, json=payload)
            if resp.status_code >= 400:
                detail = resp.text[:400]
                raise RuntimeError(f"LLM API error ({resp.status_code}): {detail}")
            data = resp.json()
            choice = (data.get("choices") or [{}])[0]
            msg = choice.get("message") or {}
            tool_calls = msg.get("tool_calls") or []

            if not tool_calls:
                return {
                    "reply": (msg.get("content") or "").strip(),
                    "overlay": overlay_state,
                    "tool_calls": tool_log,
                    "model": cfg["model"],
                    "provider": cfg["provider"],
                }

            messages.append(
                {
                    "role": "assistant",
                    "content": msg.get("content") or "",
                    "tool_calls": tool_calls,
                }
            )
            parsed_batch: list[tuple[str, str, dict[str, Any]]] = []
            for tc in tool_calls:
                fn = tc.get("function") or {}
                name = fn.get("name", "")
                raw_args = fn.get("arguments", "{}")
                try:
                    parsed_args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                except Exception:
                    parsed_args = {}
                parsed_batch.append((tc.get("id", name), name, parsed_args))

            executed = await _execute_tool_batch(parsed_batch, fen, overlay_state, dossier)
            for cid, name, result, summary in executed:
                tool_log.append({"name": name, "summary": summary})
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": cid,
                        "content": json.dumps(result),
                    }
                )

    return {
        "reply": "I finished analyzing the position and updating the board overlays.",
        "overlay": overlay_state,
        "tool_calls": tool_log,
        "model": cfg["model"],
        "provider": cfg["provider"],
    }


async def _run_anthropic(
    cfg: dict[str, str],
    system_prompt: str,
    history: list[dict[str, str]],
    fen: str,
    dossier: dict[str, Any] | None = None,
    initial_tool_log: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    base = cfg["base_url"].rstrip("/")
    endpoint = base if base.endswith("/v1/messages") else f"{base}/v1/messages"
    headers = {
        "Content-Type": "application/json",
        "x-api-key": cfg["api_key"],
        "anthropic-version": "2023-06-01",
    }

    messages: list[dict[str, Any]] = []
    for m in history[-16:]:
        role = m.get("role", "user")
        if role not in ("user", "assistant"):
            continue
        messages.append({"role": role, "content": str(m.get("content", ""))})

    overlay_state: dict[str, Any] = {"arrows": [], "squares": [], "markers": [], "legend": []}
    tool_log: list[dict[str, str]] = list(initial_tool_log or [])
    tools = _anthropic_tools()

    async with httpx.AsyncClient(timeout=60.0) as client:
        for _ in range(6):
            payload = {
                "model": cfg["model"],
                "max_tokens": 1400,
                "system": system_prompt,
                "messages": messages,
                "tools": tools,
                "temperature": 0.35,
            }
            resp = await client.post(endpoint, headers=headers, json=payload)
            if resp.status_code >= 400:
                detail = resp.text[:400]
                raise RuntimeError(f"Anthropic API error ({resp.status_code}): {detail}")
            data = resp.json()
            blocks = data.get("content") or []
            tool_uses = [b for b in blocks if b.get("type") == "tool_use"]
            text_parts = [b.get("text", "") for b in blocks if b.get("type") == "text"]

            if not tool_uses:
                return {
                    "reply": "\n".join(p for p in text_parts if p).strip(),
                    "overlay": overlay_state,
                    "tool_calls": tool_log,
                    "model": cfg["model"],
                    "provider": cfg["provider"],
                }

            messages.append({"role": "assistant", "content": blocks})
            parsed_batch = [(tu.get("id", tu.get("name", "")), tu.get("name", ""), tu.get("input") or {}) for tu in tool_uses]
            executed = await _execute_tool_batch(parsed_batch, fen, overlay_state, dossier)
            tool_results = []
            for cid, name, result, summary in executed:
                tool_log.append({"name": name, "summary": summary})
                tool_results.append(
                    {
                        "type": "tool_result",
                        "tool_use_id": cid,
                        "content": json.dumps(result),
                    }
                )
            messages.append({"role": "user", "content": tool_results})

    return {
        "reply": "I finished analyzing the position and updating the board overlays.",
        "overlay": overlay_state,
        "tool_calls": tool_log,
        "model": cfg["model"],
        "provider": cfg["provider"],
    }


async def run_position_agent(
    fen: str,
    messages: list[dict[str, str]],
    context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    # Validate FEN early
    try:
        chess.Board(fen)
    except Exception as exc:
        raise ValueError(f"Invalid FEN: {exc}") from exc

    cfg = _resolve_llm_config()
    if cfg["provider"] == "none":
        raise ValueError("No AI provider configured yet. Add your API key in the Coach setup or Settings.")
    if cfg["provider"] != "ollama" and not cfg["api_key"]:
        raise ValueError(f"Please add an API key for {cfg['provider']} in Coach setup or Settings.")

    # Hydrate Stockfish 19 + Maia-3 + Board Control from initial game analysis / cache (only compute SHAP on demand or if already cached!)
    last_user_msg = next((m.get("content", "") for m in reversed(messages) if m.get("role") == "user"), "").lower()
    wants_shap = any(
        tok in last_user_msg
        for tok in ("shap", "piece activity", "piece impact", "piece surplus", "ablation")
    )
    dossier, was_cached, elapsed_ms = await get_or_precompute_dossier(fen, include_shap=wants_shap)
    dossier_block = format_dossier_for_prompt(dossier, "PRECOMPUTED ENGINE DOSSIER (LIVE BOARD)")

    # If the user solved a puzzle and is asking about the move just played (e.g. "Why is c5 best?"),
    # also attach the pre-move Stockfish/Maia comparison so the coach has both sides on Turn 1!
    pre_move_block = ""
    pre_fen = (context or {}).get("pre_move_fen")
    if isinstance(pre_fen, str) and pre_fen.strip() and _fen4_key(pre_fen) != _fen4_key(fen):
        try:
            pre_dossier, _, _ = await get_or_precompute_dossier(pre_fen, include_shap=False)
            pre_move_block = "\n\n" + format_dossier_for_prompt(
                pre_dossier, "PRECOMPUTED ENGINE DOSSIER (BEFORE SOLUTION MOVE)"
            )
        except Exception:
            pass

    board_snapshot = describe_board_for_llm(fen, context)
    roi_note = ""
    try:
        with db_read() as conn:
            rm = compute_user_elo_roi_roadmap(conn)
        levers = rm.get("top_levers") or []
        if levers:
            top_str = "; ".join(
                f"{lv['label']} (user {lv['user_value']} vs {rm.get('next_band') or rm.get('current_band')} target {lv['next_band_p50']}, est +{lv['est_elo_gain']} Elo)"
                for lv in levers[:3]
            )
            roi_note = f"\n\n=== USER ELO-ROI PROFILE ({rm.get('user_elo')} Elo, band {rm.get('current_band')}) ===\nTop research-backed improvement levers: {top_str}"
    except Exception:
        pass

    full_system = (
        f"{SYSTEM_PROMPT}\n\n"
        f"=== CURRENT POSITION ===\n{board_snapshot}\n\n"
        f"{dossier_block}{pre_move_block}{roi_note}"
    )

    parts_lbl = ["SF19", "Maia-3"]
    if dossier.get("shap"):
        parts_lbl.append("SHAP")
    src = dossier.get("source")
    if src == "game_analysis":
        timing_lbl = "from game analysis"
    elif was_cached:
        timing_lbl = "cached"
    else:
        timing_lbl = f"{elapsed_ms}ms"
    initial_log = [
        {
            "name": "precomputed",
            "summary": f"{' · '.join(parts_lbl)} ({timing_lbl})",
        }
    ]

    if cfg["provider"] == "anthropic":
        res = await _run_anthropic(cfg, full_system, messages, fen, dossier=dossier, initial_tool_log=initial_log)
    else:
        res = await _run_openai_compatible(cfg, full_system, messages, fen, dossier=dossier, initial_tool_log=initial_log)
    res["precomputed_cached"] = was_cached
    res["precompute_ms"] = elapsed_ms
    return res


# ── Persistent Per-Position AI Coach Conversation Threads ────────────────────

def _ensure_threads_table(conn: Any) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS position_coach_threads (
            thread_key TEXT PRIMARY KEY,
            fen TEXT NOT NULL,
            turns_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        )
        """
    )


def load_coach_thread(fen: str) -> list[dict[str, Any]]:
    """Load saved AI Position Coach turns (with overlays & tool logs) for a board FEN."""
    key = _fen4_key(fen)
    try:
        with db_read() as conn:
            row = conn.execute(
                "SELECT turns_json FROM position_coach_threads WHERE thread_key = ?",
                (key,),
            ).fetchone()
            if row and row["turns_json"]:
                data = json.loads(row["turns_json"])
                if isinstance(data, list):
                    return data
    except Exception:
        pass
    return []


def append_coach_thread_exchange(
    fen: str,
    user_text: str,
    assistant_res: dict[str, Any],
) -> list[dict[str, Any]]:
    """Persist a user + assistant turn pair (including overlay + tool_calls) for this position."""
    key = _fen4_key(fen)
    now_ms = int(time.time() * 1000)
    existing = load_coach_thread(fen)
    next_id = max((int(t.get("id", 0)) for t in existing), default=0) + 1
    existing.append(
        {
            "id": next_id,
            "role": "user",
            "content": user_text,
            "fen": fen,
            "created_at": now_ms,
        }
    )
    existing.append(
        {
            "id": next_id + 1,
            "role": "assistant",
            "content": assistant_res.get("reply", ""),
            "fen": fen,
            "overlay": assistant_res.get("overlay"),
            "tool_calls": assistant_res.get("tool_calls") or [],
            "model": assistant_res.get("model"),
            "created_at": now_ms,
        }
    )
    trimmed = existing[-30:]
    try:
        with db_write() as conn:
            _ensure_threads_table(conn)
            conn.execute(
                """
                INSERT INTO position_coach_threads(thread_key, fen, turns_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(thread_key) DO UPDATE SET
                    fen = excluded.fen,
                    turns_json = excluded.turns_json,
                    updated_at = excluded.updated_at
                """,
                (key, fen, json.dumps(trimmed), now_ms),
            )
    except Exception:
        pass
    return trimmed


def clear_coach_thread(fen: str) -> None:
    """Clear the saved AI Coach thread for this position."""
    key = _fen4_key(fen)
    try:
        with db_write() as conn:
            _ensure_threads_table(conn)
            conn.execute("DELETE FROM position_coach_threads WHERE thread_key = ?", (key,))
    except Exception:
        pass
