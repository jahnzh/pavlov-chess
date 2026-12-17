from __future__ import annotations

import asyncio
import contextvars
import json
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

from app.analysis.coach import generate_grounded_coach_brief
from app.analysis.pipeline import analyze_game_by_id
from app.db.auth_db import list_active_user_dbs
from app.db.database import (
    CURRENT_DB_PATH,
    CURRENT_USER_ID,
    db_read,
    db_write,
    get_current_db_path,
    get_current_user_id,
    get_settings,
)
from app.services.achievements import evaluate_achievements
from app.services.sync_service import sync_chesscom_account, sync_lichess_account


class BackgroundWorker:
    """
    Zero-Touch Post-Game Sync & Analysis Daemon:
      - Polls enabled Lichess & Chess.com accounts automatically on schedule
      - Enqueues every newly finished game into the Stockfish 19 + Maia-3 5M analysis queue without asking
      - Broadcasts real-time Server-Sent Events (SSE) to desktop & mobile PWAs when post-game briefings land!
    """

    def __init__(self) -> None:
        self._stop_event = asyncio.Event()
        self._wake_analysis = asyncio.Event()
        self._tasks: list[asyncio.Task] = []
        self._subscribers: dict[int, set[asyncio.Queue]] = defaultdict(set)
        self.current_analyzing_game_id: str | None = None
        self._analyzing_by_user: dict[int, str | None] = {}
        self._active_syncs_by_user: dict[int, int] = defaultdict(int)
        self._sync_progress_by_user: dict[int, dict[str, Any] | None] = {}
        self._backfill_tasks: dict[tuple[int, int], asyncio.Task] = {}

    def is_syncing_for(self, user_id: int | None = None) -> bool:
        uid = get_current_user_id() if user_id is None else user_id
        return self._active_syncs_by_user.get(uid, 0) > 0

    def sync_progress_for(self, user_id: int | None = None) -> dict[str, Any] | None:
        uid = get_current_user_id() if user_id is None else user_id
        return self._sync_progress_by_user.get(uid)

    def current_analyzing_for(self, user_id: int | None = None) -> str | None:
        uid = get_current_user_id() if user_id is None else user_id
        return self._analyzing_by_user.get(uid)

    @property
    def is_syncing(self) -> bool:
        return self.is_syncing_for()

    @property
    def sync_progress(self) -> dict[str, Any] | None:
        return self.sync_progress_for()

    def subscribe(self, user_id: int | None = None) -> asyncio.Queue:
        uid = get_current_user_id() if user_id is None else user_id
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        self._subscribers[uid].add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue, user_id: int | None = None) -> None:
        uid = get_current_user_id() if user_id is None else user_id
        self._subscribers[uid].discard(q)

    def broadcast(self, event_type: str, data: dict[str, Any], user_id: int | None = None) -> None:
        uid = get_current_user_id() if user_id is None else user_id
        msg = {"type": event_type, "ts": int(time.time() * 1000), **data}
        subs = self._subscribers.get(uid)
        if not subs:
            return
        dead = []
        for q in list(subs):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            subs.discard(q)

    def trigger_analysis_wakeup(self) -> None:
        self._wake_analysis.set()

    async def start(self) -> None:
        self._stop_event.clear()
        self._tasks = [
            asyncio.create_task(self._sync_loop(), name="caissa-auto-sync"),
            asyncio.create_task(self._analysis_loop(), name="caissa-auto-analysis"),
        ]

    async def stop(self) -> None:
        self._stop_event.set()
        self._wake_analysis.set()
        all_tasks = list(self._tasks) + list(self._backfill_tasks.values())
        for t in all_tasks:
            t.cancel()
        await asyncio.gather(*all_tasks, return_exceptions=True)

    def start_background_sync(self, account_id: int, max_games: int = 0, backfill: bool = True) -> bool:
        """Launch a non-blocking streaming full-history sync task in the background."""
        uid = get_current_user_id()
        db_p = get_current_db_path()
        key = (uid, account_id)
        existing = self._backfill_tasks.get(key)
        if existing and not existing.done():
            return False

        async def _runner() -> None:
            t_db = CURRENT_DB_PATH.set(db_p)
            t_uid = CURRENT_USER_ID.set(uid)
            try:
                await self.sync_account_now(account_id, max_games=max_games, backfill=backfill)
            except Exception:
                pass
            finally:
                CURRENT_DB_PATH.reset(t_db)
                CURRENT_USER_ID.reset(t_uid)
                self._backfill_tasks.pop(key, None)

        self._backfill_tasks[key] = asyncio.create_task(_runner(), name=f"caissa-backfill-{uid}-{account_id}")
        return True

    async def sync_account_now(self, account_id: int, max_games: int | None = 40, backfill: bool = False) -> dict[str, Any]:
        uid = get_current_user_id()
        with db_read() as conn:
            row = conn.execute("SELECT * FROM sync_accounts WHERE id = ?", (account_id,)).fetchone()
        if not row:
            raise ValueError("Account not found")
        acc = dict(row)
        unlimited = (max_games is None or max_games <= 0)
        self._active_syncs_by_user[uid] += 1
        if unlimited or self._sync_progress_by_user.get(uid) is None:
            self._sync_progress_by_user[uid] = {
                "platform": acc["platform"],
                "username": acc["username"],
                "fetched": 0,
                "inserted": 0,
                "full_history": unlimited,
            }
        self.broadcast("sync_started", {
            "platform": acc["platform"],
            "username": acc["username"],
            "full_history": unlimited,
        }, user_id=uid)
        since_ts = 0 if (backfill or unlimited) else int(acc.get("last_game_ts") or 0)
        woke_once = False

        def _on_progress(fetched_cnt: int, inserted_cnt: int) -> None:
            nonlocal woke_once
            prog = {
                "platform": acc["platform"],
                "username": acc["username"],
                "fetched": fetched_cnt,
                "inserted": inserted_cnt,
                "full_history": unlimited,
            }
            self._sync_progress_by_user[uid] = prog
            self.broadcast("sync_progress", dict(prog), user_id=uid)
            if inserted_cnt > 0 and not woke_once:
                woke_once = True
                self.trigger_analysis_wakeup()

        try:
            if acc["platform"] == "lichess":
                res = await sync_lichess_account(
                    username=acc["username"],
                    token=acc.get("token", ""),
                    since_ms=since_ts,
                    max_games=None if unlimited else max_games,
                    auto_queue_limit=6,
                    on_progress=_on_progress,
                )
            else:
                res = await sync_chesscom_account(
                    username=acc["username"],
                    since_ms=since_ts,
                    max_months=None if unlimited else (3 if backfill else 2),
                    max_games=None if unlimited else max_games,
                    auto_queue_limit=6,
                    on_progress=_on_progress,
                )
            now_ms = int(time.time() * 1000)
            with db_write() as conn:
                conn.execute(
                    "UPDATE sync_accounts SET last_synced_at = ?, last_game_ts = ?, last_error = '' WHERE id = ?",
                    (now_ms, max(int(acc.get("last_game_ts") or 0), int(res.get("newest_ts") or 0)), account_id),
                )
            self.broadcast("sync_complete", {
                "platform": acc["platform"],
                "username": acc["username"],
                "fetched": res["fetched"],
                "inserted": res["inserted"],
                "full_history": unlimited,
            })
            if res["inserted"] > 0:
                self.trigger_analysis_wakeup()
            return res
        except Exception as exc:
            with db_write() as conn:
                conn.execute("UPDATE sync_accounts SET last_error = ? WHERE id = ?", (str(exc)[:300], account_id))
            self.broadcast("sync_error", {"platform": acc["platform"], "username": acc["username"], "error": str(exc)[:200]})
            raise
        finally:
            self._active_syncs_by_user[uid] = max(0, self._active_syncs_by_user[uid] - 1)
            if self._active_syncs_by_user[uid] == 0 or unlimited:
                self._sync_progress_by_user[uid] = None

    async def _sync_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                for uid, db_p in list_active_user_dbs():
                    if not db_p.exists():
                        continue
                    t_db = CURRENT_DB_PATH.set(db_p)
                    t_uid = CURRENT_USER_ID.set(uid)
                    try:
                        settings = get_settings()
                        if settings.get("auto_sync_enabled", "true") == "true":
                            now_ms = int(time.time() * 1000)
                            with db_read() as conn:
                                accs = [dict(r) for r in conn.execute("SELECT * FROM sync_accounts WHERE enabled = 1").fetchall()]
                            for acc in accs:
                                active_bf = self._backfill_tasks.get((uid, acc["id"]))
                                if active_bf and not active_bf.done():
                                    continue
                                interval_ms = max(20, int(acc.get("poll_interval_sec") or 60)) * 1000
                                if now_ms - int(acc.get("last_synced_at") or 0) >= interval_ms:
                                    try:
                                        await self.sync_account_now(acc["id"], max_games=25)
                                    except Exception:
                                        pass
                    finally:
                        CURRENT_DB_PATH.reset(t_db)
                        CURRENT_USER_ID.reset(t_uid)
            except Exception:
                pass
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=15.0)
            except asyncio.TimeoutError:
                pass

    async def _analysis_loop(self) -> None:
        loop = asyncio.get_running_loop()
        while not self._stop_event.is_set():
            did_work = False
            try:
                for uid, db_p in list_active_user_dbs():
                    if self._stop_event.is_set() or not db_p.exists():
                        continue
                    t_db = CURRENT_DB_PATH.set(db_p)
                    t_uid = CURRENT_USER_ID.set(uid)
                    try:
                        settings = get_settings()
                        if settings.get("auto_analyze_enabled", "true") != "true":
                            continue
                        with db_read() as conn:
                            row = conn.execute(
                                "SELECT id, white, black, focus_result, opening_family FROM games WHERE analysis_status = 'pending' ORDER BY played_at DESC LIMIT 1"
                            ).fetchone()
                        if not row:
                            continue
                        did_work = True
                        gid = row["id"]
                        self.current_analyzing_game_id = gid
                        self._analyzing_by_user[uid] = gid
                        self.broadcast("analysis_started", {
                            "game_id": gid,
                            "white": row["white"],
                            "black": row["black"],
                        }, user_id=uid)
                        try:
                            ctx = contextvars.copy_context()
                            summary = await loop.run_in_executor(None, ctx.run, analyze_game_by_id, gid)
                            if settings.get("llm_provider", "none") in ("ollama", "openai"):
                                brief = await generate_grounded_coach_brief(summary)
                                summary["coach_brief"] = brief
                                with db_write() as conn:
                                    conn.execute("UPDATE games SET summary_json = ? WHERE id = ?", (json.dumps(summary), gid))
                            self.broadcast("analysis_complete", {
                                "game_id": gid,
                                "white": row["white"],
                                "black": row["black"],
                                "result": row["focus_result"],
                                "opening": row["opening_family"],
                                "accuracy": summary.get("mean_acc", 0),
                                "headline": summary.get("coach_brief", {}).get("headline", "Post-game briefing ready!"),
                                "puzzles_extracted": summary.get("puzzles_extracted", 0),
                            }, user_id=uid)
                            try:
                                ach_res = evaluate_achievements()
                                if ach_res.get("newly_unlocked"):
                                    self.broadcast("achievement_unlocked", {
                                        "achievements": ach_res["newly_unlocked"][:3],
                                        "total_unlocked": ach_res["summary"]["unlocked_count"],
                                    }, user_id=uid)
                            except Exception:
                                pass
                            # Precompute Position Coach dossier (Stockfish MultiPV + Maia-3 + SHAP) for key turning point
                            try:
                                from app.services.position_agent import precompute_dossier_sync

                                key_ply = None
                                top_bs = (summary.get("personal_blindspots") or [None])[0]
                                top_st = (summary.get("standout_moves") or [None])[0]
                                if top_bs and isinstance(top_bs.get("ply"), int):
                                    key_ply = top_bs["ply"]
                                elif top_st and isinstance(top_st.get("ply"), int):
                                    key_ply = top_st["ply"]
                                if key_ply is not None:
                                    with db_read() as conn:
                                        prow = conn.execute(
                                            "SELECT fen FROM game_positions WHERE game_id = ? AND ply = ?",
                                            (gid, key_ply),
                                        ).fetchone()
                                    if prow and prow["fen"]:
                                        ctx_pc = contextvars.copy_context()
                                        await loop.run_in_executor(None, ctx_pc.run, precompute_dossier_sync, prow["fen"])
                            except Exception:
                                pass
                        except Exception as exc:
                            self.broadcast("analysis_error", {"game_id": gid, "error": str(exc)[:200]}, user_id=uid)
                        finally:
                            self.current_analyzing_game_id = None
                            self._analyzing_by_user[uid] = None
                    finally:
                        CURRENT_DB_PATH.reset(t_db)
                        CURRENT_USER_ID.reset(t_uid)
            except Exception:
                pass

            if did_work:
                continue
            self._wake_analysis.clear()
            try:
                await asyncio.wait_for(self._wake_analysis.wait(), timeout=8.0)
            except asyncio.TimeoutError:
                pass


worker = BackgroundWorker()
