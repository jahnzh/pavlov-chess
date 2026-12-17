from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.db.database import db_read, db_write, get_settings, update_settings
from app.services.worker import worker

router = APIRouter(prefix="/api", tags=["sync-settings"])


class AddAccountReq(BaseModel):
    platform: str  # lichess | chesscom
    username: str
    token: str = ""
    poll_interval_sec: int = 60
    sync_immediately: bool = True
    initial_max_games: int = 50


class SettingsUpdateReq(BaseModel):
    auto_sync_enabled: bool | None = None
    auto_analyze_enabled: bool | None = None
    auto_extract_puzzles: bool | None = None
    llm_provider: str | None = None
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_api_key: str | None = None
    focus_username: str | None = None
    notify_post_game: bool | None = None
    onboarding_seen: bool | None = None


@router.get("/sync/accounts")
def list_accounts() -> dict[str, Any]:
    with db_read() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT id, platform, username, enabled, poll_interval_sec, last_synced_at, last_game_ts, last_error, created_at FROM sync_accounts ORDER BY id ASC"
            ).fetchall()
        ]
    return {"accounts": rows}


@router.post("/sync/accounts")
async def add_account(req: AddAccountReq) -> dict[str, Any]:
    plat = req.platform.strip().lower()
    if plat not in ("lichess", "chesscom"):
        raise HTTPException(400, "platform must be 'lichess' or 'chesscom'")
    uname = req.username.strip()
    if not uname:
        raise HTTPException(400, "username required")
    now_ms = int(time.time() * 1000)

    with db_write() as conn:
        existing = conn.execute(
            "SELECT id FROM sync_accounts WHERE platform = ? AND LOWER(username) = LOWER(?)",
            (plat, uname),
        ).fetchone()
        if existing:
            acc_id = existing["id"]
            conn.execute(
                "UPDATE sync_accounts SET username = ?, token = CASE WHEN ? != '' THEN ? ELSE token END, enabled = 1, poll_interval_sec = ? WHERE id = ?",
                (uname, req.token.strip(), req.token.strip(), max(20, req.poll_interval_sec), acc_id),
            )
        else:
            cur = conn.execute(
                """
                INSERT INTO sync_accounts(platform, username, token, enabled, poll_interval_sec, created_at)
                VALUES (?, ?, ?, 1, ?, ?)
                """,
                (plat, uname, req.token.strip(), max(20, req.poll_interval_sec), now_ms),
            )
            acc_id = cur.lastrowid
    update_settings({"focus_username": uname})

    sync_res = None
    background_started = False
    if req.sync_immediately:
        if req.initial_max_games <= 0:
            # Stream entire lifetime archive in the background without blocking HTTP!
            background_started = worker.start_background_sync(acc_id, max_games=0, backfill=True)
            sync_res = {"background": True, "full_history": True, "already_running": not background_started}
        else:
            try:
                sync_res = await worker.sync_account_now(
                    acc_id,
                    max_games=max(10, min(250, req.initial_max_games)),
                    backfill=True,
                )
            except Exception as exc:
                raise HTTPException(502, f"Account saved, but initial sync failed: {exc}")

    return {
        "id": acc_id,
        "platform": plat,
        "username": uname,
        "background_sync": background_started,
        "sync_result": sync_res,
    }


@router.post("/sync/accounts/{account_id}/sync")
async def trigger_sync_account(account_id: int, max_games: int = 50, full_history: bool = False) -> dict[str, Any]:
    if full_history or max_games <= 0:
        started = worker.start_background_sync(account_id, max_games=0, backfill=True)
        return {"background": True, "full_history": True, "started": started}
    try:
        return await worker.sync_account_now(account_id, max_games=max(10, min(250, max_games)))
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    except Exception as exc:
        raise HTTPException(502, str(exc))


@router.delete("/sync/accounts/{account_id}")
def delete_account(account_id: int) -> dict[str, Any]:
    with db_write() as conn:
        conn.execute("DELETE FROM sync_accounts WHERE id = ?", (account_id,))
    return {"ok": True}


@router.get("/sync/status")
def get_sync_status() -> dict[str, Any]:
    with db_read() as conn:
        pending = conn.execute("SELECT COUNT(*) FROM games WHERE analysis_status = 'pending'").fetchone()[0]
        done = conn.execute("SELECT COUNT(*) FROM games WHERE analysis_status = 'done' AND source != 'master'").fetchone()[0]
        total = conn.execute("SELECT COUNT(*) FROM games WHERE source != 'master'").fetchone()[0]
        accs = conn.execute("SELECT COUNT(*) FROM sync_accounts WHERE enabled = 1").fetchone()[0]
    return {
        "is_syncing": worker.is_syncing_for(),
        "sync_progress": worker.sync_progress_for(),
        "currently_analyzing": worker.current_analyzing_for(),
        "pending_analysis": pending,
        "analyzed_games": done,
        "total_user_games": total,
        "enabled_accounts": accs,
    }


@router.get("/settings")
def read_settings() -> dict[str, Any]:
    s = get_settings()
    masked = dict(s)
    if masked.get("llm_api_key"):
        masked["llm_api_key_set"] = True
        masked["llm_api_key"] = "••••" + masked["llm_api_key"][-4:]
    else:
        masked["llm_api_key_set"] = False
    return masked


@router.patch("/settings")
def patch_settings(req: SettingsUpdateReq) -> dict[str, Any]:
    data = req.model_dump(exclude_none=True)
    # Don't overwrite real API key with masked placeholder
    if data.get("llm_api_key", "").startswith("••••"):
        data.pop("llm_api_key", None)
    return update_settings(data)


@router.post("/settings/test-llm")
async def test_llm_connection() -> dict[str, Any]:
    from app.services.position_agent import PROVIDER_DEFAULTS

    s = get_settings()
    prov = (s.get("llm_provider") or "none").strip().lower()
    defaults = PROVIDER_DEFAULTS.get(prov, PROVIDER_DEFAULTS["openai"])
    url = (s.get("llm_base_url") or defaults["base_url"]).strip().rstrip("/")
    api_key = (s.get("llm_api_key") or "").strip()

    if prov == "none":
        return {"ok": True, "message": "Deterministic grounded coach active (no external LLM configured)."}
    if prov != "ollama" and not api_key:
        return {"ok": False, "message": f"API key required for {prov}."}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if prov == "ollama":
                r = await client.get(f"{url}/api/tags")
                r.raise_for_status()
                models = [m.get("name") for m in r.json().get("models", [])]
                return {"ok": True, "message": f"Connected to Ollama ({len(models)} models available).", "models": models[:10]}
            if prov == "anthropic":
                r = await client.get(
                    f"{url}/v1/models",
                    headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
                )
                r.raise_for_status()
                return {"ok": True, "message": "Connected to Anthropic API."}
            headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
            models_url = f"{url}/models" if (url.endswith("/v1") or url.endswith("/openai")) else f"{url}/v1/models"
            r = await client.get(models_url, headers=headers)
            r.raise_for_status()
            return {"ok": True, "message": f"Connected to {prov} API."}
    except Exception as exc:
        return {"ok": False, "message": f"Connection failed: {exc}"}


@router.get("/events")
async def sse_events():
    """Real-time Server-Sent Events stream for instant post-game analysis notifications."""
    from app.db.database import get_current_user_id

    uid = get_current_user_id()
    q = worker.subscribe(uid)

    async def gen():
        try:
            yield f"data: {json.dumps({'type': 'connected', 'ts': int(time.time() * 1000)})}\n\n"
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield f"data: {json.dumps(msg)}\n\n"
                except asyncio.TimeoutError:
                    yield f": heartbeat\n\n"
        finally:
            worker.unsubscribe(q, uid)

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
