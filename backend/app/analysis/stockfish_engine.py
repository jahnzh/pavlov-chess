from __future__ import annotations

import json
import math
import random
import threading
import time
from collections import OrderedDict, defaultdict
from typing import Any

import chess
import chess.engine

from app.config import (
    STOCKFISH_EXTRA_DEPTH,
    STOCKFISH_HASH_MB,
    STOCKFISH_MAIN_DEPTH,
    STOCKFISH_PATH,
    STOCKFISH_THREADS,
)
from app.db.database import db_read, db_write

PIECE_BASE_CP = {
    chess.PAWN: 100.0,
    chess.KNIGHT: 320.0,
    chess.BISHOP: 330.0,
    chess.ROOK: 500.0,
    chess.QUEEN: 900.0,
}


def cp_to_win_pct(cp: float) -> float:
    """Lichess empirically calibrated Win% sigmoid."""
    cp = max(-1000.0, min(1000.0, float(cp)))
    wc = 2.0 / (1.0 + math.exp(-0.00368208 * cp)) - 1.0
    return 50.0 + 50.0 * wc


def score_to_cp(score: chess.engine.PovScore, pov: chess.Color) -> float:
    s = score.pov(pov)
    if s.is_mate():
        m = s.mate()
        return 1000.0 if (m is not None and m > 0) else -1000.0
    return float(max(-1000, min(1000, s.score() or 0)))


def wdl_sharpness(w: float, d: float, l: float) -> float:
    """Lc0 logistic WDL sharpness."""
    w = max(1e-4, min(1.0 - 1e-4, w))
    l = max(1e-4, min(1.0 - 1e-4, l))
    denom = math.log(1.0 / l - 1.0) + math.log(1.0 / w - 1.0)
    if denom <= 0.05:
        return 5.0
    return max(0.0, min(5.0, 2.0 / denom))


class StockfishService:
    """Thread-safe persistent Stockfish 19 UCI wrapper."""

    _instance: StockfishService | None = None
    _init_lock = threading.Lock()

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._engine: chess.engine.SimpleEngine | None = None
        self._sparring_lock = threading.Lock()
        self._sparring_engine: chess.engine.SimpleEngine | None = None
        self._shap_cache: OrderedDict[tuple[str, int], list[dict[str, Any]]] = OrderedDict()
        self._shap_cache_lock = threading.Lock()
        # Shared position-keyed transposition & PV-child eval caches (reused across game analysis,
        # live sandbox variations, opening explorer, move explainer, and AI Coach!)
        self._eval_cache_lock = threading.Lock()
        self._mpv_cache: OrderedDict[str, tuple[int, list[dict[str, Any]]]] = OrderedDict()
        self._quick_cache: OrderedDict[str, tuple[int, dict[str, Any]]] = OrderedDict()
        self._move_cache: OrderedDict[tuple[str, str], tuple[int, dict[str, Any]]] = OrderedDict()

    @staticmethod
    def _fen4(board: chess.Board) -> str:
        return " ".join(board.fen().split()[:4])

    def _put_quick_locked(self, fen4: str, eff_depth: int, res: dict[str, Any]) -> None:
        prev = self._quick_cache.get(fen4)
        if prev is not None and prev[0] > eff_depth:
            return
        self._quick_cache[fen4] = (eff_depth, dict(res))
        self._quick_cache.move_to_end(fen4)
        while len(self._quick_cache) > 4096:
            self._quick_cache.popitem(last=False)

    def _put_move_locked(self, fen4: str, uci: str, eff_depth: int, res: dict[str, Any]) -> None:
        key = (fen4, uci)
        prev = self._move_cache.get(key)
        if prev is not None and prev[0] > eff_depth:
            return
        self._move_cache[key] = (eff_depth, dict(res))
        self._move_cache.move_to_end(key)
        while len(self._move_cache) > 4096:
            self._move_cache.popitem(last=False)

    def _put_mpv_locked(self, fen4: str, depth: int, lines: list[dict[str, Any]]) -> None:
        prev = self._mpv_cache.get(fen4)
        if prev is not None and (prev[0] > depth or (prev[0] == depth and len(prev[1]) >= len(lines))):
            return
        self._mpv_cache[fen4] = (depth, [dict(x) for x in lines])
        self._mpv_cache.move_to_end(fen4)
        while len(self._mpv_cache) > 2048:
            self._mpv_cache.popitem(last=False)

    def _seed_pv_chain(
        self,
        board: chess.Board,
        pv_ucis: list[str],
        cp_stm: float,
        depth: int,
        is_best_line: bool = True,
    ) -> None:
        """
        Walk a principal variation `m0, m1, m2, ...` and populate child position quick-evals
        with exact sign-flipped minimax scores and best replies (`eff_depth = depth - step`).
        """
        if not pv_ucis or board.is_game_over():
            return
        b = board.copy(stack=False)
        parsed_moves: list[chess.Move] = []
        for u in pv_ucis[:6]:
            try:
                mv = chess.Move.from_uci(u)
                if mv not in b.legal_moves:
                    break
                parsed_moves.append(mv)
                b.push(mv)
            except Exception:
                break
        if not parsed_moves:
            return

        # Re-walk from root to record root move + child positions cleanly
        b = board.copy(stack=False)
        root_fen4 = self._fen4(b)
        root_mv = parsed_moves[0]
        root_san = b.san(root_mv)
        clean_ucis = [m.uci() for m in parsed_moves]
        root_entry = {
            "uci": root_mv.uci(),
            "san": root_san,
            "cp_stm": round(float(cp_stm), 1),
            "win_stm": round(cp_to_win_pct(cp_stm), 2),
            "pv_ucis": clean_ucis,
        }
        with self._eval_cache_lock:
            self._put_move_locked(root_fen4, root_mv.uci(), depth, root_entry)
            if is_best_line:
                self._put_quick_locked(
                    root_fen4,
                    depth,
                    {
                        "cp_stm": root_entry["cp_stm"],
                        "win_stm": root_entry["win_stm"],
                        "best_uci": root_entry["uci"],
                        "best_san": root_entry["san"],
                        "pv_ucis": clean_ucis,
                    },
                )

            cur_cp = float(cp_stm)
            for step in range(len(parsed_moves) - 1):
                if step >= 3:
                    break
                b.push(parsed_moves[step])
                if b.is_game_over():
                    break
                cur_cp = -cur_cp
                eff_depth = depth - (step + 1)
                if eff_depth < 9:
                    break
                nxt_mv = parsed_moves[step + 1]
                if nxt_mv not in b.legal_moves:
                    break
                child_fen4 = self._fen4(b)
                child_pv = clean_ucis[step + 1 :]
                child_san = b.san(nxt_mv)
                child_win = round(cp_to_win_pct(cur_cp), 2)
                child_quick = {
                    "cp_stm": round(cur_cp, 1),
                    "win_stm": child_win,
                    "best_uci": nxt_mv.uci(),
                    "best_san": child_san,
                    "pv_ucis": child_pv,
                }
                self._put_quick_locked(child_fen4, eff_depth, child_quick)
                self._put_move_locked(
                    child_fen4,
                    nxt_mv.uci(),
                    eff_depth,
                    {
                        "uci": nxt_mv.uci(),
                        "san": child_san,
                        "cp_stm": child_quick["cp_stm"],
                        "win_stm": child_win,
                        "pv_ucis": child_pv,
                    },
                )

    def seed_multipv(
        self,
        board: chess.Board,
        lines: list[dict[str, Any]],
        depth: int,
    ) -> None:
        """
        Seed the shared MultiPV + PV-child transposition caches from either `multipv_eval`
        output or persisted `sf_multipv_json` / AI Coach dossier lines.
        """
        if not lines or board.is_game_over():
            return
        normalized: list[dict[str, Any]] = []
        for ln in lines:
            if not isinstance(ln, dict):
                continue
            uci = str(ln.get("uci") or ln.get("move_uci") or "").strip()
            pv_ucis = ln.get("pv_ucis")
            if not isinstance(pv_ucis, list) or not pv_ucis:
                # Reconstruct UCI PV from pv_san if available
                pv_san_raw = str(ln.get("pv_san") or "").strip()
                pv_ucis = []
                if pv_san_raw:
                    bt = board.copy(stack=False)
                    for tok in pv_san_raw.split()[:6]:
                        try:
                            pmv = bt.parse_san(tok)
                            pv_ucis.append(pmv.uci())
                            bt.push(pmv)
                        except Exception:
                            break
                if not pv_ucis and uci:
                    pv_ucis = [uci]
            if not pv_ucis:
                continue
            if not uci:
                uci = str(pv_ucis[0])
            san = str(ln.get("san") or ln.get("move_san") or "")
            if not san:
                try:
                    san = board.san(chess.Move.from_uci(uci))
                except Exception:
                    san = uci
            cp_val = ln.get("cp_stm", ln.get("eval_cp_stm"))
            if cp_val is None:
                continue
            cp_f = round(float(cp_val), 1)
            win_val = ln.get("win_stm", ln.get("win_pct_stm"))
            win_f = round(float(win_val), 2) if win_val is not None else round(cp_to_win_pct(cp_f), 2)
            normalized.append({
                "uci": uci,
                "san": san,
                "cp_stm": cp_f,
                "win_stm": win_f,
                "pv_ucis": [str(u) for u in pv_ucis[:6]],
            })
        if not normalized:
            return
        normalized.sort(key=lambda x: x["cp_stm"], reverse=True)
        fen4 = self._fen4(board)
        with self._eval_cache_lock:
            self._put_mpv_locked(fen4, depth, normalized)
        for idx, item in enumerate(normalized):
            self._seed_pv_chain(board, item["pv_ucis"], item["cp_stm"], depth, is_best_line=(idx == 0))

    def lookup_cached_quick(self, board: chess.Board, min_depth: int = 9) -> tuple[dict[str, Any], int] | None:
        """Return a cached quick_eval (including exact PV-child derivations) if depth >= min_depth."""
        fen4 = self._fen4(board)
        with self._eval_cache_lock:
            hit = self._quick_cache.get(fen4)
            if hit is not None and hit[0] >= min_depth:
                self._quick_cache.move_to_end(fen4)
                return dict(hit[1]), hit[0]
            mpv = self._mpv_cache.get(fen4)
            if mpv is not None and mpv[0] >= min_depth and mpv[1]:
                self._mpv_cache.move_to_end(fen4)
                top = mpv[1][0]
                return (
                    {
                        "cp_stm": top["cp_stm"],
                        "win_stm": top["win_stm"],
                        "best_uci": top["uci"],
                        "best_san": top["san"],
                        "pv_ucis": list(top.get("pv_ucis") or [top["uci"]]),
                    },
                    mpv[0],
                )
        return None

    def lookup_cached_multipv(
        self,
        board: chess.Board,
        min_depth: int = 11,
        multipv: int = 3,
    ) -> tuple[list[dict[str, Any]], int] | None:
        """Return cached MultiPV lines if depth >= min_depth and enough lines are present."""
        if board.is_game_over():
            return [], min_depth
        needed = min(multipv, max(1, board.legal_moves.count()))
        fen4 = self._fen4(board)
        with self._eval_cache_lock:
            hit = self._mpv_cache.get(fen4)
            if hit is not None and hit[0] >= min_depth and len(hit[1]) >= needed:
                self._mpv_cache.move_to_end(fen4)
                return [dict(x) for x in hit[1][:needed]], hit[0]
        return None

    @classmethod
    def get(cls) -> StockfishService:
        if cls._instance is None:
            with cls._init_lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    def _ensure_engine(self) -> chess.engine.SimpleEngine:
        if self._engine is None:
            if not STOCKFISH_PATH.exists():
                raise RuntimeError(f"Stockfish binary missing at {STOCKFISH_PATH}")
            eng = chess.engine.SimpleEngine.popen_uci(str(STOCKFISH_PATH))
            eng.configure({
                "Threads": STOCKFISH_THREADS,
                "Hash": STOCKFISH_HASH_MB,
                "UCI_ShowWDL": True,
            })
            self._engine = eng
        return self._engine

    def _ensure_sparring_engine(self) -> chess.engine.SimpleEngine:
        if self._sparring_engine is None:
            if not STOCKFISH_PATH.exists():
                raise RuntimeError(f"Stockfish binary missing at {STOCKFISH_PATH}")
            eng = chess.engine.SimpleEngine.popen_uci(str(STOCKFISH_PATH))
            eng.configure({
                "Threads": 1,
                "Hash": 32,
            })
            self._sparring_engine = eng
        return self._sparring_engine

    def play_sparring_move(
        self,
        board: chess.Board,
        bot_elo: int = 1600,
        temperature: float = 0.35,
    ) -> tuple[chess.Move, list[dict[str, Any]]]:
        """
        Choose a sparring move with an isolated Stockfish 19 instance so strength-limiting
        UCI options never affect or block the main analysis engine.
        Supports:
          - bot_elo >= 3200: Full-strength Stockfish 19 (Max)
          - 1320..3199: Native UCI_LimitStrength + UCI_Elo calibration
          - 800..1319: Beginner-calibrated shallow MultiPV with controlled variance
        Returns (chosen_move, top_candidates_list).
        """
        if board.is_game_over():
            raise ValueError("Position is already game over")

        legal = list(board.legal_moves)
        if len(legal) == 1:
            mv = legal[0]
            return mv, [{"uci": mv.uci(), "san": board.san(mv), "prob": 1.0}]

        elo = max(800, min(3200, int(bot_elo)))
        temp = max(0.0, min(1.5, float(temperature)))
        stm = board.turn

        with self._sparring_lock:
            eng = self._ensure_sparring_engine()

            if elo >= 3200:
                eng.configure({"UCI_LimitStrength": False, "Skill Level": 20})
                if temp <= 0.12:
                    play_res = eng.play(board, chess.engine.Limit(time=0.32, depth=18))
                    mv = play_res.move or legal[0]
                    return mv, [{"uci": mv.uci(), "san": board.san(mv), "prob": 1.0}]
                mpv = min(3, len(legal))
                infos = eng.analyse(board, chess.engine.Limit(time=0.30, depth=16), multipv=mpv)
                if not isinstance(infos, list):
                    infos = [infos]
                cands: list[tuple[chess.Move, float]] = []
                for info in infos:
                    pv = info.get("pv") or []
                    if pv:
                        cands.append((pv[0], score_to_cp(info["score"], stm)))
                cands.sort(key=lambda x: x[1], reverse=True)
                if not cands:
                    mv = legal[0]
                    return mv, [{"uci": mv.uci(), "san": board.san(mv), "prob": 1.0}]
                best_cp = cands[0][1]
                window = 14.0 if temp < 0.6 else 28.0
                viable = [(m, cp) for m, cp in cands if (best_cp - cp) <= window]
                weights = [math.exp(-(best_cp - cp) / max(8.0, window * 0.6)) for _, cp in viable]
                tot = sum(weights)
                chosen = random.choices([m for m, _ in viable], weights=weights, k=1)[0]
                top_out = [
                    {"uci": m.uci(), "san": board.san(m), "prob": round(w / tot, 3)}
                    for (m, _), w in zip(viable, weights)
                ]
                return chosen, top_out

            if elo >= 1320:
                target_elo = max(1320, min(3190, elo))
                if temp >= 0.6:
                    target_elo = max(1320, min(3190, target_elo + random.randint(-35, 35)))
                eng.configure({"UCI_LimitStrength": True, "UCI_Elo": target_elo})
                play_res = eng.play(board, chess.engine.Limit(time=0.18, depth=14))
                mv = play_res.move or legal[0]
                return mv, [{"uci": mv.uci(), "san": board.san(mv), "prob": 1.0}]

            # Beginner bracket (800..1319, below Stockfish's 1320 UCI_Elo floor)
            eng.configure({"UCI_LimitStrength": False, "Skill Level": 0})
            depth = 2 if elo < 1000 else (3 if elo < 1180 else 4)
            mpv = min(5, len(legal))
            infos = eng.analyse(board, chess.engine.Limit(depth=depth), multipv=mpv)
            if not isinstance(infos, list):
                infos = [infos]
            cands_low: list[tuple[chess.Move, float]] = []
            for info in infos:
                pv = info.get("pv") or []
                if pv:
                    cands_low.append((pv[0], score_to_cp(info["score"], stm)))
            cands_low.sort(key=lambda x: x[1], reverse=True)
            if not cands_low:
                mv = random.choice(legal)
                return mv, [{"uci": mv.uci(), "san": board.san(mv), "prob": 1.0}]
            best_cp = cands_low[0][1]
            # Higher Elo -> tighter scale around best move; lower Elo -> softer spread
            scale = max(45.0, (1360.0 - elo) * (0.35 + temp * 0.45))
            weights = [math.exp(-max(0.0, best_cp - cp) / scale) for _, cp in cands_low]
            tot = sum(weights) or 1.0
            chosen = random.choices([m for m, _ in cands_low], weights=weights, k=1)[0]
            top_out = [
                {"uci": m.uci(), "san": board.san(m), "prob": round(w / tot, 3)}
                for (m, _), w in zip(cands_low, weights)
            ]
            return chosen, top_out

    def close(self) -> None:
        with self._lock:
            if self._engine is not None:
                try:
                    self._engine.quit()
                except Exception:
                    pass
                self._engine = None
        with self._sparring_lock:
            if self._sparring_engine is not None:
                try:
                    self._sparring_engine.quit()
                except Exception:
                    pass
                self._sparring_engine = None

    def analyze_ply(
        self,
        board: chess.Board,
        played_move: chess.Move,
        maia_top_ucis: list[str],
        depth_main: int = STOCKFISH_MAIN_DEPTH,
        depth_extra: int = STOCKFISH_EXTRA_DEPTH,
    ) -> dict[str, Any]:
        stm = board.turn
        legal_count = board.legal_moves.count()
        mpv = min(3, max(1, legal_count))

        depth_pv: dict[int, dict[int, tuple[str, float]]] = defaultdict(dict)
        final_infos: dict[int, Any] = {}

        with self._lock:
            eng = self._ensure_engine()
            with eng.analysis(board, chess.engine.Limit(depth=depth_main), multipv=mpv) as analysis:
                for info in analysis:
                    if "pv" not in info or "score" not in info or "depth" not in info:
                        continue
                    d = info["depth"]
                    idx = info.get("multipv", 1)
                    mv_uci = info["pv"][0].uci()
                    cp = score_to_cp(info["score"], stm)
                    depth_pv[d][idx] = (mv_uci, cp)
                    final_infos[idx] = info

            # Guid-Bratko depth instability (zero extra compute!)
            gb_instability = 0.0
            prev_best = None
            for d in sorted(depth_pv.keys()):
                if 1 not in depth_pv[d]:
                    continue
                cb_mv, cb_cp = depth_pv[d][1]
                if prev_best is not None and cb_mv != prev_best:
                    if 2 in depth_pv[d]:
                        gap = max(0.0, cp_to_win_pct(cb_cp) - cp_to_win_pct(depth_pv[d][2][1]))
                    else:
                        gap = 5.0
                    gb_instability += gap
                prev_best = cb_mv

            move_cp: dict[str, float] = {}
            move_win: dict[str, float] = {}
            multipv_lines: list[dict[str, Any]] = []
            stm_white = stm == chess.WHITE
            for idx, info in sorted(final_infos.items()):
                pv = info.get("pv") or []
                if not pv:
                    continue
                mv_uci = pv[0].uci()
                cp = score_to_cp(info["score"], stm)
                move_cp[mv_uci] = cp
                move_win[mv_uci] = cp_to_win_pct(cp)
                cp_white = cp if stm_white else -cp
                pv_san_list: list[str] = []
                b_tmp = board.copy(stack=False)
                for pmv in pv[:6]:
                    if pmv not in b_tmp.legal_moves:
                        break
                    pv_san_list.append(b_tmp.san(pmv))
                    b_tmp.push(pmv)
                multipv_lines.append({
                    "move_san": pv_san_list[0] if pv_san_list else mv_uci,
                    "move_uci": mv_uci,
                    "eval_pawns_white_pov": round(cp_white / 100.0, 2),
                    "eval_cp_stm": round(cp, 1),
                    "win_pct_stm": round(move_win[mv_uci], 2),
                    "pv_san": " ".join(pv_san_list),
                })
            multipv_lines.sort(key=lambda x: x["eval_cp_stm"], reverse=True)

            best_info = final_infos.get(1)
            if best_info is None:
                return {
                    "sf_best_move": played_move.uci(),
                    "sf_best_cp": 0.0,
                    "sf_best_win": 50.0,
                    "only_move_gap": 0.0,
                    "sf_sharpness": 0.0,
                    "gb_instability": 0.0,
                    "pv_ucis": [played_move.uci()],
                    "multipv_lines": [],
                    "move_win": {played_move.uci(): 50.0},
                    "move_cp": {played_move.uci(): 0.0},
                }

            sf_best_move = best_info["pv"][0].uci()
            pv_ucis = [m.uci() for m in best_info["pv"][:6]]
            sf_best_cp = score_to_cp(best_info["score"], stm)
            sf_best_win = cp_to_win_pct(sf_best_cp)

            only_move_gap = 0.0
            if 2 in final_infos:
                only_move_gap = max(0.0, sf_best_win - cp_to_win_pct(score_to_cp(final_infos[2]["score"], stm)))

            sf_sharp = 0.0
            if "wdl" in best_info and best_info["wdl"] is not None:
                wdl_obj = best_info["wdl"].pov(stm)
                sf_sharp = wdl_sharpness(wdl_obj.wins / 1000.0, wdl_obj.draws / 1000.0, wdl_obj.losses / 1000.0)

            to_eval: list[chess.Move] = []
            seen = set(move_cp.keys())
            if played_move.uci() not in seen:
                to_eval.append(played_move)
                seen.add(played_move.uci())
            for uci in maia_top_ucis[:4]:
                if uci not in seen:
                    try:
                        mv = chess.Move.from_uci(uci)
                        if mv in board.legal_moves:
                            to_eval.append(mv)
                            seen.add(uci)
                    except ValueError:
                        pass

            played_pv_refutation: list[str] = []
            for mv in to_eval:
                info_m = eng.analyse(board, chess.engine.Limit(depth=depth_extra), root_moves=[mv])
                cp_m = score_to_cp(info_m["score"], stm)
                move_cp[mv.uci()] = cp_m
                move_win[mv.uci()] = cp_to_win_pct(cp_m)
                if mv == played_move and "pv" in info_m:
                    played_pv_refutation = [m.uci() for m in info_m["pv"][1:5]]

        actual_best_win = max(move_win.values())
        if actual_best_win > sf_best_win:
            sf_best_win = actual_best_win

        # Seed shared transposition & PV-child caches so immediate exploration reuses this search!
        if multipv_lines:
            self.seed_multipv(board, multipv_lines, depth_main)

        return {
            "sf_best_move": sf_best_move,
            "sf_best_cp": sf_best_cp,
            "sf_best_win": sf_best_win,
            "only_move_gap": only_move_gap,
            "sf_sharpness": sf_sharp,
            "gb_instability": gb_instability,
            "pv_ucis": pv_ucis,
            "multipv_lines": multipv_lines,
            "played_refutation_ucis": played_pv_refutation,
            "move_win": move_win,
            "move_cp": move_cp,
        }

    def quick_eval(
        self,
        board: chess.Board,
        depth: int = 11,
        min_cached_depth: int | None = None,
    ) -> dict[str, Any]:
        if board.is_game_over():
            if board.is_checkmate():
                return {"cp_stm": -1000.0, "win_stm": 0.0, "best_uci": "", "best_san": "", "pv_ucis": []}
            return {"cp_stm": 0.0, "win_stm": 50.0, "best_uci": "", "best_san": "", "pv_ucis": []}
        req_min = depth if min_cached_depth is None else min_cached_depth
        cached = self.lookup_cached_quick(board, min_depth=req_min)
        if cached is not None:
            return cached[0]
        with self._lock:
            eng = self._ensure_engine()
            info = eng.analyse(board, chess.engine.Limit(depth=depth))
        stm = board.turn
        cp = score_to_cp(info["score"], stm)
        pv = [m.uci() for m in info.get("pv", [])[:6]]
        res = {
            "cp_stm": round(cp, 1),
            "win_stm": round(cp_to_win_pct(cp), 2),
            "best_uci": pv[0] if pv else "",
            "best_san": board.san(chess.Move.from_uci(pv[0])) if pv else "",
            "pv_ucis": pv,
        }
        if pv:
            self._seed_pv_chain(board, pv, cp, depth, is_best_line=True)
        return res

    def multipv_eval(
        self,
        board: chess.Board,
        depth: int = 12,
        multipv: int = 3,
        min_cached_depth: int | None = None,
    ) -> list[dict[str, Any]]:
        """Evaluate top-N candidate moves with full PV lines and centipawn/Win% scores."""
        if board.is_game_over():
            return []
        mpv = min(multipv, max(1, board.legal_moves.count()))
        req_min = depth if min_cached_depth is None else min_cached_depth
        cached = self.lookup_cached_multipv(board, min_depth=req_min, multipv=mpv)
        if cached is not None:
            return cached[0]
        with self._lock:
            eng = self._ensure_engine()
            infos = eng.analyse(board, chess.engine.Limit(depth=depth), multipv=mpv)
        if not isinstance(infos, list):
            infos = [infos]
        stm = board.turn
        out: list[dict[str, Any]] = []
        for info in infos:
            pv = info.get("pv") or []
            if not pv:
                continue
            mv = pv[0]
            cp = score_to_cp(info["score"], stm)
            out.append({
                "uci": mv.uci(),
                "san": board.san(mv),
                "cp_stm": round(cp, 1),
                "win_stm": round(cp_to_win_pct(cp), 2),
                "pv_ucis": [m.uci() for m in pv[:6]],
            })
        out.sort(key=lambda x: x["cp_stm"], reverse=True)
        self.seed_multipv(board, out, depth)
        return out

    def eval_specific_move(
        self,
        board: chess.Board,
        move: chess.Move,
        depth: int = 12,
        min_cached_depth: int | None = None,
    ) -> dict[str, Any]:
        """Evaluate one specific move and return its score + concrete continuation PV."""
        req_min = depth if min_cached_depth is None else min_cached_depth
        fen4 = self._fen4(board)
        with self._eval_cache_lock:
            hit = self._move_cache.get((fen4, move.uci()))
            if hit is not None and hit[0] >= req_min:
                self._move_cache.move_to_end((fen4, move.uci()))
                return dict(hit[1])
        with self._lock:
            eng = self._ensure_engine()
            info = eng.analyse(board, chess.engine.Limit(depth=depth), root_moves=[move])
        stm = board.turn
        cp = score_to_cp(info["score"], stm)
        pv = [m.uci() for m in info.get("pv", [])[:6]]
        res = {
            "uci": move.uci(),
            "san": board.san(move),
            "cp_stm": round(cp, 1),
            "win_stm": round(cp_to_win_pct(cp), 2),
            "pv_ucis": pv,
        }
        if pv:
            self._seed_pv_chain(board, pv, cp, depth, is_best_line=False)
        else:
            with self._eval_cache_lock:
                self._put_move_locked(fen4, move.uci(), depth, res)
        return res

    def compute_horizon_depth(
        self,
        board: chess.Board,
        played_move: chess.Move,
        best_move: chess.Move,
    ) -> tuple[int, list[str]]:
        """
        Cognitive Horizon Depth (1-ply vs 2-ply vs 3-4 ply vs 5+ ply):
        Returns (first_refutation_depth, refutation_pv_ucis).
        """
        after_p = board.copy(stack=False)
        after_p.push(played_move)
        after_b = board.copy(stack=False)
        after_b.push(best_move)

        first_d = 8
        ref_pv: list[str] = []
        with self._lock:
            eng = self._ensure_engine()
            for d in (1, 2, 3, 4, 6, 8):
                if after_p.is_game_over():
                    return 1, []
                ip = eng.analyse(after_p, chess.engine.Limit(depth=d))
                ib = eng.analyse(after_b, chess.engine.Limit(depth=d)) if not after_b.is_game_over() else None
                wp = 100.0 - cp_to_win_pct(score_to_cp(ip["score"], after_p.turn))
                wb = 100.0 if (ib is None and after_b.is_checkmate()) else (
                    50.0 if ib is None else 100.0 - cp_to_win_pct(score_to_cp(ib["score"], after_b.turn))
                )
                if (wb - wp) >= 9.0:
                    first_d = d
                    ref_pv = [m.uci() for m in ip.get("pv", [])[:4]]
                    break
        return first_d, ref_pv

    def compute_piece_shap(self, board: chess.Board, depth: int = 10) -> list[dict[str, Any]]:
        """
        Deterministic Dynamic Piece-Ablation Attribution (Spinnato 2025 SHAP-style):
        phi_dyn(piece) = (V_full - V_without_piece) - MaterialBaseline(piece)
        Runs single-threaded with clean hash per board so values are 100% reproducible
        (zero Lazy-SMP or transposition-table drift), and caches per (4-field FEN, depth)
        in memory + SQLite so the SHAP button and AI Coach always show identical values.
        """
        fen4 = " ".join(board.fen().split()[:4])
        mem_key = (fen4, depth)
        with self._shap_cache_lock:
            hit = self._shap_cache.get(mem_key)
            if hit is not None:
                self._shap_cache.move_to_end(mem_key)
                return [dict(item) for item in hit]

        db_key = f"shap_v2|{fen4}|d{depth}"
        try:
            with db_read() as conn:
                row = conn.execute(
                    "SELECT payload_json FROM position_coach_cache WHERE cache_key = ?",
                    (db_key,),
                ).fetchone()
                if row and row["payload_json"]:
                    cached_list = json.loads(row["payload_json"])
                    if isinstance(cached_list, list):
                        with self._shap_cache_lock:
                            self._shap_cache[mem_key] = cached_list
                            self._shap_cache.move_to_end(mem_key)
                            while len(self._shap_cache) > 512:
                                self._shap_cache.popitem(last=False)
                        return [dict(item) for item in cached_list]
        except Exception:
            pass

        with self._lock:
            eng = self._ensure_engine()
            # Force single-thread + clean hash (game=object()) for 100% bit-exact determinism
            if STOCKFISH_THREADS != 1:
                eng.configure({"Threads": 1})
            try:
                base_cp_w = score_to_cp(
                    eng.analyse(board, chess.engine.Limit(depth=depth), game=object())["score"],
                    chess.WHITE,
                )
                attributions = []
                for sq in chess.SQUARES:
                    p = board.piece_at(sq)
                    if p is None or p.piece_type == chess.KING:
                        continue
                    mod = board.copy(stack=False)
                    mod.remove_piece_at(sq)
                    mod.ep_square = None
                    if not mod.is_valid():
                        continue
                    mod_cp_w = score_to_cp(
                        eng.analyse(mod, chess.engine.Limit(depth=depth), game=object())["score"],
                        chess.WHITE,
                    )
                    raw = (base_cp_w - mod_cp_w) if p.color == chess.WHITE else (mod_cp_w - base_cp_w)
                    surplus = raw - PIECE_BASE_CP[p.piece_type]
                    attributions.append({
                        "square": chess.square_name(sq),
                        "piece": p.symbol(),
                        "color": "white" if p.color == chess.WHITE else "black",
                        "raw_impact_cp": round(raw, 1),
                        "dynamic_surplus_cp": round(surplus, 1),
                    })
            finally:
                if STOCKFISH_THREADS != 1:
                    eng.configure({"Threads": STOCKFISH_THREADS})
        attributions.sort(key=lambda x: x["dynamic_surplus_cp"], reverse=True)

        with self._shap_cache_lock:
            self._shap_cache[mem_key] = attributions
            self._shap_cache.move_to_end(mem_key)
            while len(self._shap_cache) > 512:
                self._shap_cache.popitem(last=False)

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
                    (db_key, json.dumps(attributions), now_ms),
                )
        except Exception:
            pass

        return [dict(item) for item in attributions]
