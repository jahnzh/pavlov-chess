from __future__ import annotations

import threading
from collections import deque
from types import SimpleNamespace
from typing import Any, Callable

import chess
import numpy as np
import torch

from app.config import MAIA3_MODEL_NAME

ELO_SWEEP_GRID = [900, 1150, 1400, 1650, 1900, 2200, 2500]


class Maia3Service:
    """
    Lazy-loaded, thread-safe singleton wrapper around Maia-3 5M (ICLR 2026).
    Provides batched whole-game inference (~0.7s/game on CPU):
      - Skill-conditioned human move policy pi_human(a | s, elo_self, elo_opp)
      - Human WDL (W, D, L) & Human Win% (for Engine-Equal / Human-Unequal skew)
      - Neutral-Elo (1600) 256-dim Chessformer embeddings via `last_ln` forward hook
      - Skill-gradient (pi_2500 - pi_900) for Beginner Magnets vs. Master Instincts
      - Continuous Elo-sweep for Maia-3 "Ghost Rating" Spectrum!
    """

    _instance: Maia3Service | None = None
    _init_lock = threading.Lock()

    def __init__(self) -> None:
        self._infer_lock = threading.Lock()
        self._loaded = False
        self._load_error: str | None = None
        self.model = None
        self.cfg = None
        self.all_moves: list[str] = []
        self.all_moves_dict: dict[str, int] = {}
        self.idx_to_move: dict[int, str] = {}
        self._last_emb: torch.Tensor | None = None

    @classmethod
    def get(cls) -> Maia3Service:
        if cls._instance is None:
            with cls._init_lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    def ensure_loaded(self) -> bool:
        if self._loaded:
            return True
        if self._load_error is not None:
            return False
        with self._init_lock:
            if self._loaded:
                return True
            try:
                from maia3.model_registry import (
                    apply_model_config,
                    resolve_checkpoint_path,
                    resolve_model_spec,
                )
                from maia3.uci import load_model
                from maia3.utils import get_all_possible_moves

                spec = resolve_model_spec(MAIA3_MODEL_NAME)
                cfg = SimpleNamespace(
                    device="cpu",
                    checkpoint_path=None,
                    checkpoint_filename=None,
                    cache_dir=None,
                    revision=None,
                    local_files_only=False,
                    force_download=False,
                    hf_token=None,
                    trust_checkpoint=False,
                    use_amp=False,
                    elo=1600,
                )
                apply_model_config(cfg, spec)
                cfg.checkpoint_path = resolve_checkpoint_path(spec)
                model = load_model(cfg)
                model.last_ln.register_forward_hook(self._hook_last_ln)

                self.cfg = cfg
                self.model = model
                self.all_moves = get_all_possible_moves()
                self.all_moves_dict = {m: i for i, m in enumerate(self.all_moves)}
                self.idx_to_move = {i: m for m, i in self.all_moves_dict.items()}
                self._loaded = True
                return True
            except Exception as exc:
                self._load_error = str(exc)
                return False

    def _hook_last_ln(self, _module, _inp, out):
        self._last_emb = out.detach().cpu()

    def is_ready(self) -> bool:
        return self._loaded

    def _build_tokens_and_masks(self, boards: list[chess.Board]):
        from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board

        hist = deque(maxlen=self.cfg.history)
        tokens_list = []
        masks = []
        for bd in boards:
            hist.append(tokenize_board(bd))
            tokens_list.append(get_historical_tokens(hist, self.cfg, 0.0, 0.0, 0.0, 0.0))
            masks.append(get_legal_moves_mask(bd, self.all_moves_dict))
        return torch.stack(tokens_list), masks

    @torch.no_grad()
    def analyze_game_positions(
        self,
        boards: list[chess.Board],
        white_elo: int,
        black_elo: int,
        include_skill_gradient: bool = True,
    ) -> list[dict[str, Any]]:
        """
        Single batched inference for a game:
          1. Actual-Elo pass -> human move probabilities + human WDL
          2. Neutral-Elo (1600) pass -> skill-invariant 256-dim embeddings
          3. Optional 900 & 2500 pass -> Skill-Gradient (Beginner Magnets vs. Master Instincts!)
        """
        if not boards or not self.ensure_loaded():
            return [
                {
                    "top_moves": [],
                    "all_probs": {},
                    "policy_entropy": 0.0,
                    "human_win_pct": 50.0,
                    "human_wdl": (0.4, 0.2, 0.4),
                    "maia_emb": np.zeros(256, dtype=np.float32),
                    "probs_900": {},
                    "probs_2500": {},
                }
                for _ in boards
            ]

        from maia3.uci import wdl_from_value_logits
        from maia3.utils import mirror_move

        w_elo = max(600, min(2600, int(white_elo or 1550)))
        b_elo = max(600, min(2600, int(black_elo or 1550)))

        with self._infer_lock:
            batch_tokens, masks = self._build_tokens_and_masks(boards)
            n = len(boards)
            self_elos = torch.tensor(
                [w_elo if bd.turn == chess.WHITE else b_elo for bd in boards], dtype=torch.long
            )
            oppo_elos = torch.tensor(
                [b_elo if bd.turn == chess.WHITE else w_elo for bd in boards], dtype=torch.long
            )

            # Pass 1: Actual Elo policy + Human WDL
            logits_move, logits_value, _ = self.model(batch_tokens, self_elos, oppo_elos)

            # Pass 2: Neutral Elo (1600) embeddings (removes Elo confound!)
            neu = torch.full((n,), 1600, dtype=torch.long)
            _ = self.model(batch_tokens, neu, neu)
            embs = self._last_emb.numpy().copy()

            # Pass 3: Skill-Gradient (900 vs 2500)
            lm_900 = lm_2500 = None
            if include_skill_gradient:
                e900 = torch.full((n,), 900, dtype=torch.long)
                e2500 = torch.full((n,), 2500, dtype=torch.long)
                lm_900, _, _ = self.model(batch_tokens, e900, e900)
                lm_2500, _, _ = self.model(batch_tokens, e2500, e2500)

        results: list[dict[str, Any]] = []
        for i, bd in enumerate(boards):
            mask = masks[i]
            logits = logits_move[i].float().masked_fill(~mask, float("-inf"))
            probs = torch.softmax(logits, dim=-1)

            p900_t = torch.softmax(lm_900[i].float().masked_fill(~mask, float("-inf")), dim=-1) if lm_900 is not None else None
            p2500_t = torch.softmax(lm_2500[i].float().masked_fill(~mask, float("-inf")), dim=-1) if lm_2500 is not None else None

            k = min(6, int(mask.sum().item()))
            top_p, top_idx = torch.topk(probs, k=k) if k > 0 else (torch.tensor([]), torch.tensor([]))
            top_moves = []
            for pv, idx_m in zip(top_p.tolist(), top_idx.tolist()):
                uci = self.idx_to_move[idx_m]
                if bd.turn == chess.BLACK:
                    uci = mirror_move(uci)
                try:
                    san = bd.san(chess.Move.from_uci(uci))
                except Exception:
                    san = uci
                top_moves.append({"uci": uci, "san": san, "prob": round(float(pv), 4)})

            all_probs: dict[str, float] = {}
            probs_900: dict[str, float] = {}
            probs_2500: dict[str, float] = {}
            for mv in bd.legal_moves:
                mu = mv.uci()
                key = mu if bd.turn == chess.WHITE else mirror_move(mu)
                mi = self.all_moves_dict.get(key)
                if mi is not None:
                    all_probs[mu] = float(probs[mi].item())
                    if p900_t is not None:
                        probs_900[mu] = float(p900_t[mi].item())
                    if p2500_t is not None:
                        probs_2500[mu] = float(p2500_t[mi].item())

            pv_arr = np.array(list(all_probs.values()), dtype=np.float64)
            pv_arr = pv_arr[pv_arr > 1e-9]
            entropy = float(-np.sum(pv_arr * np.log2(pv_arr))) if len(pv_arr) else 0.0

            w_pm, d_pm, l_pm = wdl_from_value_logits(logits_value[i])
            w_f, d_f, l_f = w_pm / 1000.0, d_pm / 1000.0, l_pm / 1000.0
            human_win_pct = (w_f + 0.5 * d_f) * 100.0

            e = embs[i].astype(np.float32)
            norm = float(np.linalg.norm(e))
            if norm > 1e-8:
                e = e / norm

            results.append({
                "top_moves": top_moves,
                "all_probs": all_probs,
                "policy_entropy": round(entropy, 3),
                "human_win_pct": round(human_win_pct, 2),
                "human_wdl": (w_f, d_f, l_f),
                "maia_emb": e,
                "probs_900": probs_900,
                "probs_2500": probs_2500,
            })
        return results

    @torch.no_grad()
    def predict_single_human_wdl(
        self,
        board: chess.Board,
        self_elo: int = 1550,
        oppo_elo: int = 1550,
    ) -> float:
        """Fast single-board Human Win% for side to move (used in Resignation Autopsy)."""
        if not self.ensure_loaded():
            return 50.0
        from maia3.uci import wdl_from_value_logits

        with self._infer_lock:
            toks, _ = self._build_tokens_and_masks([board])
            se = torch.tensor([max(600, min(2600, self_elo))], dtype=torch.long)
            oe = torch.tensor([max(600, min(2600, oppo_elo))], dtype=torch.long)
            _, lv, _ = self.model(toks, se, oe)
        w_pm, d_pm, _ = wdl_from_value_logits(lv[0])
        return round((w_pm + 0.5 * d_pm) / 10.0, 1)

    @torch.no_grad()
    def compute_ghost_elo_sweep(
        self,
        items: list[tuple[chess.Board, str]],
        on_elo_step: Callable[[int, int, float], None] | None = None,
    ) -> np.ndarray:
        """
        Given [(board, played_uci), ...], returns probability matrix (N, len(ELO_SWEEP_GRID))
        for computing Maia-3 Continuous Elo Inversion ("Ghost Rating" Spectrum!).
        """
        if not items or not self.ensure_loaded():
            return np.full((len(items), len(ELO_SWEEP_GRID)), 0.1, dtype=np.float64)

        from maia3.dataset import get_historical_tokens, get_legal_moves_mask, tokenize_board
        from maia3.utils import mirror_move

        toks = []
        masks = []
        move_idxs = []
        for bd, uci in items:
            h = deque([tokenize_board(bd)], maxlen=self.cfg.history)
            toks.append(get_historical_tokens(h, self.cfg, 0.0, 0.0, 0.0, 0.0))
            masks.append(get_legal_moves_mask(bd, self.all_moves_dict))
            key = uci if bd.turn == chess.WHITE else mirror_move(uci)
            move_idxs.append(self.all_moves_dict.get(key, 0))

        batch = torch.stack(toks)
        n = len(items)
        out = np.zeros((n, len(ELO_SWEEP_GRID)), dtype=np.float64)

        with self._infer_lock:
            for ei, elo_v in enumerate(ELO_SWEEP_GRID):
                et = torch.full((n,), elo_v, dtype=torch.long)
                for start in range(0, n, 128):
                    end = min(n, start + 128)
                    lm, _, _ = self.model(batch[start:end], et[start:end], et[start:end])
                    for li in range(end - start):
                        gi = start + li
                        logits = lm[li].float().masked_fill(~masks[gi], float("-inf"))
                        probs = torch.softmax(logits, dim=-1)
                        out[gi, ei] = float(probs[move_idxs[gi]].item())
                if on_elo_step:
                    mean_ll = float(np.mean(np.log(np.clip(out[:, ei], 1e-6, 1.0))))
                    on_elo_step(ei, int(elo_v), round(mean_ll, 4))
        return out
