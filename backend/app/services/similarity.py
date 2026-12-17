from __future__ import annotations

import math
import threading
from collections import OrderedDict
from typing import Any

import chess
import numpy as np
from rank_bm25 import BM25Okapi
from sklearn.preprocessing import StandardScaler

from app.analysis.graph_features import board_to_bm25_tokens, extract_structural_and_graph_features
from app.analysis.maia_engine import Maia3Service
from app.db.database import CURRENT_DB_PATH, DB_PATH, db_read
from app.db.research_db import load_research_reference_positions

_SIM_LOCK = threading.Lock()
_CORPUS_CACHE: dict[str, tuple[int, list[dict[str, Any]], np.ndarray, np.ndarray, Any, Any]] = {}
_QUERY_EMB_CACHE: OrderedDict[str, np.ndarray] = OrderedDict()
_RESULT_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()


def _get_query_maia_emb(fen4: str, query_board: chess.Board) -> np.ndarray:
    with _SIM_LOCK:
        hit = _QUERY_EMB_CACHE.get(fen4)
        if hit is not None:
            _QUERY_EMB_CACHE.move_to_end(fen4)
            return hit
    maia = Maia3Service.get()
    emb = maia.analyze_game_positions([query_board], 1600, 1600, include_skill_gradient=False)[0]["maia_emb"]
    with _SIM_LOCK:
        _QUERY_EMB_CACHE[fen4] = emb
        _QUERY_EMB_CACHE.move_to_end(fen4)
        while len(_QUERY_EMB_CACHE) > 256:
            _QUERY_EMB_CACHE.popitem(last=False)
    return emb


def _load_or_cache_corpus() -> tuple[str, int, list[dict[str, Any]], np.ndarray, np.ndarray, StandardScaler | None, BM25Okapi | None]:
    db_key = str(CURRENT_DB_PATH.get() or DB_PATH)
    with db_read() as conn:
        cnt_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM game_positions WHERE maia_emb IS NOT NULL AND struct_vec IS NOT NULL AND ply >= 8"
        ).fetchone()
        pos_cnt = int(cnt_row["cnt"]) if cnt_row else 0

    with _SIM_LOCK:
        cached = _CORPUS_CACHE.get(db_key)
        if cached is not None and cached[0] == pos_cnt:
            return db_key, cached[0], cached[1], cached[2], cached[3], cached[4], cached[5]

    with db_read() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT gp.game_id, gp.ply, gp.move_number, gp.fen, gp.san, gp.sf_best_san,
                       gp.delta_win, gp.residual_err, gp.phase, gp.maia_emb, gp.struct_vec, gp.bm25_tokens,
                       g.white, g.black, g.opening_family, g.source, g.result, g.url
                FROM game_positions gp
                JOIN games g ON g.id = gp.game_id
                WHERE gp.maia_emb IS NOT NULL AND gp.struct_vec IS NOT NULL AND gp.ply >= 8
                LIMIT 2500
                """
            ).fetchall()
        ]

    # Merge shared 2000+ Elo Lichess research cohort reference positions
    research_rows = load_research_reference_positions(limit=2500)
    if research_rows:
        rows.extend(research_rows)

    if not rows:
        empty = np.zeros((0, 1), dtype=np.float32)
        with _SIM_LOCK:
            _CORPUS_CACHE[db_key] = (pos_cnt, [], empty, empty, None, None)
        return db_key, pos_cnt, [], empty, empty, None, None

    maia_raw = np.vstack([np.frombuffer(r["maia_emb"], dtype=np.float32) for r in rows])
    struct_raw = np.vstack([np.frombuffer(r["struct_vec"], dtype=np.float32) for r in rows])
    scaler = StandardScaler().fit(struct_raw)
    bm25 = BM25Okapi([(r["bm25_tokens"] or "").split() for r in rows])

    meta_rows = [
        {k: v for k, v in r.items() if k not in ("maia_emb", "struct_vec", "bm25_tokens")}
        for r in rows
    ]
    with _SIM_LOCK:
        _CORPUS_CACHE[db_key] = (pos_cnt, meta_rows, maia_raw, struct_raw, scaler, bm25)
    return db_key, pos_cnt, meta_rows, maia_raw, struct_raw, scaler, bm25


def find_similar_positions(
    fen: str,
    mode: str = "hybrid",  # hybrid | neural | structural | bm25
    limit: int = 8,
    exclude_game_id: str = "",
) -> dict[str, Any]:
    """
    Dual-Lens Vector Similarity Search across all analyzed games & Master Reference games:
      - Mean-centers Neutral-Elo Maia-3 256d embeddings to eliminate cone anisotropy!
      - Standardizes 40d interpretable structural + piece-interaction graph vectors
      - Supports Ganguly (SIGIR 2014) sparse BM25 structural pseudo-document retrieval
      - Caches corpus matrices, BM25 index, query embeddings, and search results in memory!
    """
    query_board = chess.Board(fen)
    fen4 = " ".join(query_board.fen().split()[:4])

    db_key, pos_cnt, rows, maia_raw, struct_raw, scaler, bm25 = _load_or_cache_corpus()
    if not rows:
        return {"mode": mode, "query_fen": fen, "matches": [], "indexed_positions": 0}

    res_key = f"{db_key}|{pos_cnt}|{fen4}|{mode}|{limit}|{exclude_game_id}"
    with _SIM_LOCK:
        res_hit = _RESULT_CACHE.get(res_key)
        if res_hit is not None:
            _RESULT_CACHE.move_to_end(res_key)
            return dict(res_hit)

    if mode == "bm25":
        q_bm25 = board_to_bm25_tokens(query_board)
        raw_s = bm25.get_scores(q_bm25)
        mx = float(np.max(raw_s)) if len(raw_s) and np.max(raw_s) > 0 else 1.0
        scores = raw_s / mx
    else:
        maia_cen = None
        struct_n = None
        if mode in ("neural", "hybrid"):
            q_maia = _get_query_maia_emb(fen4, query_board)
            maia_mat = np.vstack([q_maia, maia_raw])
            maia_cen = maia_mat - maia_mat.mean(axis=0, keepdims=True)
            maia_cen /= np.maximum(1e-8, np.linalg.norm(maia_cen, axis=1, keepdims=True))
        if mode in ("structural", "hybrid"):
            _, q_struct = extract_structural_and_graph_features(query_board)
            struct_mat = np.vstack([q_struct, struct_raw])
            struct_z = scaler.transform(struct_mat) if scaler is not None else StandardScaler().fit_transform(struct_mat)
            struct_n = struct_z / np.maximum(1e-8, np.linalg.norm(struct_z, axis=1, keepdims=True))

        if mode == "neural":
            scores = maia_cen[1:] @ maia_cen[0]
        elif mode == "structural":
            scores = struct_n[1:] @ struct_n[0]
        else:
            hyb = np.hstack([maia_cen * math.sqrt(0.55), struct_n * math.sqrt(0.45)])
            scores = hyb[1:] @ hyb[0]

    order = np.argsort(scores)[::-1]
    matches = []
    seen_games = {exclude_game_id} if exclude_game_id else set()

    for idx in order:
        r = rows[int(idx)]
        if r["game_id"] in seen_games:
            continue
        seen_games.add(r["game_id"])
        matches.append({
            "game_id": r["game_id"],
            "ply": r["ply"],
            "move_number": r["move_number"],
            "fen": r["fen"],
            "san": r["san"],
            "sf_best_san": r["sf_best_san"],
            "delta_win": r["delta_win"],
            "residual_err": r["residual_err"],
            "similarity": round(float(scores[int(idx)]), 3),
            "white": r["white"],
            "black": r["black"],
            "opening": r["opening_family"],
            "source": r["source"],
            "result": r["result"],
            "url": r["url"],
        })
        if len(matches) >= limit:
            break

    out = {
        "mode": mode,
        "query_fen": fen,
        "indexed_positions": len(rows),
        "matches": matches,
    }
    with _SIM_LOCK:
        _RESULT_CACHE[res_key] = out
        _RESULT_CACHE.move_to_end(res_key)
        while len(_RESULT_CACHE) > 256:
            _RESULT_CACHE.popitem(last=False)
    return dict(out)
