from __future__ import annotations

import asyncio
import io
import json
import time
from typing import Any

import chess
import chess.pgn
from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse

from app.analysis.insights import compute_full_insights_report, get_cached_insights_report
from app.analysis.maia_engine import Maia3Service
from app.analysis.stockfish_engine import StockfishService
from app.analysis.transient_filter import parse_time_control_s
from app.db.database import cache_get_json, cache_put_json, db_read, db_write
from app.db.seed import normalize_fen_key

router = APIRouter(prefix="/api/insights", tags=["insights"])


@router.get("")
def get_insights(
    speed: str = Query(""),
    color: str = Query(""),
    force: bool = Query(False),
) -> dict[str, Any]:
    return compute_full_insights_report(speed_filter=speed, color_filter=color, force=force)


@router.get("/stream")
async def stream_insights(
    speed: str = Query(""),
    color: str = Query(""),
    force: bool = Query(False),
):
    """
    Real-time SSE computation stream for the Sci-Fi Cognitive Insights HUD:
    Returns cached snapshot instantaneously when fingerprint matches (unless force=true);
    otherwise streams live stage completions + Maia-3 per-Elo sweep ticks, ending with `complete`.
    """
    if not force:
        cached = get_cached_insights_report(speed_filter=speed, color_filter=color)
        if cached is not None:
            async def _cached_gen():
                yield f"data: {json.dumps({'type': 'complete', 'cache_hit': True, 'data': cached})}\n\n"
            return StreamingResponse(
                _cached_gen(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def _on_progress(ev: dict[str, Any]) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, ev)

    async def _worker() -> None:
        try:
            report = await asyncio.to_thread(compute_full_insights_report, speed, color, _on_progress, force)
            await queue.put({"type": "complete", "cache_hit": False, "data": report})
        except Exception as exc:
            await queue.put({"type": "error", "message": str(exc)})
        finally:
            await queue.put(None)

    task = asyncio.create_task(_worker())

    async def _gen():
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield f"data: {json.dumps(item)}\n\n"
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/resignation-autopsy")
def run_bulk_resignation_autopsy(limit: int = Query(40, ge=5, le=120)) -> dict[str, Any]:
    """
    Fast bulk Resignation Autopsy across synced losses (~2-4 seconds for 40 games!):
    Audits exact final board with Stockfish 19 + Maia-3 and auto-extracts
    Resignation Rescue puzzles for every winning/equal/fightable resignation!
    """
    with db_read() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, url, focus_color, white, black, white_elo, black_elo,
                       opening_family, pgn, clocks_json, time_control
                FROM games
                WHERE source != 'master' AND focus_result = 'loss' AND status = 'resign'
                ORDER BY played_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        ]

    sf = StockfishService.get()
    maia = Maia3Service.get()
    now_ms = int(time.time() * 1000)
    findings = []
    puzzles_added = 0
    skipped_transient = 0

    for g in rows:
        resign_key = f"resign_eval_v1|{g['id']}"
        cached_item = cache_get_json(resign_key)
        if isinstance(cached_item, dict):
            if cached_item.get("skipped_transient"):
                skipped_transient += 1
            elif cached_item.get("finding"):
                findings.append(cached_item["finding"])
            continue

        pg = chess.pgn.read_game(io.StringIO(g["pgn"]))
        if not pg:
            continue
        b = pg.board()
        plies = 0
        for mv in pg.mainline_moves():
            b.push(mv)
            plies += 1
        if plies < 16 or b.is_game_over():
            skipped_transient += 1
            cache_put_json(resign_key, {"skipped_transient": True})
            continue

        fc_bool = chess.WHITE if g["focus_color"] == "white" else chess.BLACK
        clks = json.loads(g["clocks_json"] or "[]")
        my_clks = clks[0::2] if fc_bool == chess.WHITE else clks[1::2]
        clk_left = round(my_clks[-1] / 100.0, 1) if my_clks else 0.0
        init_s, _ = parse_time_control_s(g.get("time_control"))

        qe = sf.quick_eval(b, depth=10)
        stm_me = b.turn == fc_bool
        cp_me = qe["cp_stm"] if stm_me else -qe["cp_stm"]
        win_me = qe["win_stm"] if stm_me else (100.0 - qe["win_stm"])
        if cp_me < -320.0:
            cache_put_json(resign_key, {"finding": None})
            continue
        # Early opening resign with >85% clock left & near-equal position is almost certainly an RL interruption, not chess tilt
        if plies < 20 and clk_left > 0.85 * init_s and cp_me >= -150.0:
            skipped_transient += 1
            cache_put_json(resign_key, {"skipped_transient": True})
            continue

        h_stm = maia.predict_single_human_wdl(b, g["white_elo"], g["black_elo"])
        h_me = h_stm if stm_me else round(100.0 - h_stm, 1)

        finding = {
            "game_id": g["id"],
            "url": g["url"],
            "opening": g["opening_family"],
            "color": g["focus_color"],
            "move_number": plies // 2 + 1,
            "ply": plies,
            "sf_cp": round(cp_me, 0),
            "sf_win": round(win_me, 1),
            "human_win": h_me,
            "clk_left_s": clk_left,
            "best_uci": qe["best_uci"] if stm_me else "",
            "best_san": qe["best_san"] if stm_me else "",
            "fen": b.fen(),
        }
        findings.append(finding)
        cache_put_json(resign_key, {"finding": finding})

        if stm_me and qe["best_uci"]:
            cid = f"puz_resign_{g['id']}"
            with db_write() as conn:
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO training_cards(
                        id, card_type, game_id, game_url, ply, color, fen, fen_key,
                        solution_uci, solution_san, solution_line_json,
                        title, plan_note, refutation_note, game_anchor_note,
                        motifs_json, opening_family, priority_score, due_at, created_at
                    ) VALUES (?, 'puzzle', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 95.0, ?, ?)
                    """,
                    (
                        cid, g["id"], g["url"], plies, g["focus_color"],
                        b.fen(), normalize_fen_key(b.fen()),
                        qe["best_uci"], qe["best_san"], json.dumps(qe["pv_ucis"][:4]),
                        f"Resignation Rescue — {g['opening_family']} (Move {plies // 2 + 1})",
                        f"You resigned here at {cp_me/100.0:+.2f} ({win_me:.0f}% Win, {int(clk_left)}s left)! Find the saving/winning continuation.",
                        "Before clicking resign, always scan checks, captures, and counter-attacks — you abandoned real Elo here!",
                        f"Game vs {g['black'] if g['focus_color']=='white' else g['white']} ({g['opening_family']}).",
                        json.dumps(["resignation_rescue"]), g["opening_family"], now_ms, now_ms,
                    ),
                )
                if cur.rowcount > 0:
                    puzzles_added += 1

    findings.sort(key=lambda x: x["sf_cp"], reverse=True)
    return {
        "audited_resignations": len(rows),
        "skipped_transient_afk": skipped_transient,
        "premature_found": len(findings),
        "rescue_puzzles_created": puzzles_added,
        "findings": findings[:12],
    }
