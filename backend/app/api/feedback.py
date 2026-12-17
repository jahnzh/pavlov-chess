from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException
from pydantic import BaseModel

from app.db.auth_db import (
    create_feedback_report,
    delete_feedback_report,
    get_user_by_id,
    list_feedback_reports,
    update_feedback_status,
)
from app.db.database import get_current_user_id

router = APIRouter(prefix="/api/feedback", tags=["feedback"])

ORCA_CLI_PATH = os.environ.get("ORCA_CLI_COMMAND", "")
ORCA_FEEDBACK_AUTOMATION_ID = os.environ.get("PAVLOV_ORCA_AUTOMATION_ID", "")
FEEDBACK_WEBHOOK_URL = os.environ.get("PAVLOV_FEEDBACK_WEBHOOK_URL", "").strip()

_LAST_TRIGGER_TS: float = 0.0
_TRIGGER_COOLDOWN_SEC = 30.0


class FeedbackSubmitReq(BaseModel):
    category: str = "bug"
    message: str
    page: str = ""
    context: dict[str, Any] | None = None


class FeedbackStatusReq(BaseModel):
    status: str  # open | resolved


def _require_admin() -> dict[str, Any]:
    uid = get_current_user_id()
    user = get_user_by_id(uid)
    if not user or user.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    return user


async def _dispatch_feedback_webhook(report: dict[str, Any]) -> None:
    """Event-driven trigger: fires outbound HTTP webhook (if configured) and Orca automation immediately."""
    global _LAST_TRIGGER_TS

    # 1. Optional outbound HTTP webhook (Slack / Discord / n8n / custom receiver)
    webhook_url = os.environ.get("PAVLOV_FEEDBACK_WEBHOOK_URL", FEEDBACK_WEBHOOK_URL).strip()
    if webhook_url:
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                await client.post(
                    webhook_url,
                    json={"event": "feedback.created", "report": report},
                )
        except Exception as exc:
            print(f"[feedback webhook] outbound POST failed: {exc}")

    # 2. Local Orca on-demand automation trigger (debounced 30s)
    auto_id = os.environ.get("PAVLOV_ORCA_AUTOMATION_ID", ORCA_FEEDBACK_AUTOMATION_ID).strip()
    cli = Path(ORCA_CLI_PATH)
    now = time.monotonic()
    if auto_id and cli.is_file() and (now - _LAST_TRIGGER_TS >= _TRIGGER_COOLDOWN_SEC):
        _LAST_TRIGGER_TS = now
        try:
            proc = await asyncio.create_subprocess_exec(
                str(cli),
                "automations",
                "run",
                auto_id,
                "--json",
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=20.0)
            if proc.returncode != 0:
                print(f"[feedback webhook] orca automation trigger error ({proc.returncode}): {stderr.decode(errors='ignore')[:300]}")
            else:
                print(f"[feedback webhook] triggered Orca automation {auto_id} for report #{report.get('id')}")
        except Exception as exc:
            print(f"[feedback webhook] orca automation trigger exception: {exc}")


@router.post("")
def submit_feedback(req: FeedbackSubmitReq, background_tasks: BackgroundTasks) -> dict[str, Any]:
    msg = (req.message or "").strip()
    if len(msg) < 3:
        raise HTTPException(400, "Please describe the issue or feedback (at least 3 characters).")
    if len(msg) > 4000:
        msg = msg[:4000]
    uid = get_current_user_id()
    user = get_user_by_id(uid)
    username = user["username"] if user else "user"
    display_name = user["display_name"] if user else "User"
    ctx_str = json.dumps(req.context or {})[:2000]
    report = create_feedback_report(
        user_id=uid,
        username=username,
        display_name=display_name,
        category=req.category,
        message=msg,
        page=req.page,
        context_json=ctx_str,
    )
    background_tasks.add_task(_dispatch_feedback_webhook, report)
    return {"ok": True, "report": report}


@router.get("/admin")
def admin_list_feedback(limit: int = 100) -> dict[str, Any]:
    _require_admin()
    rows = list_feedback_reports(limit=limit)
    out = []
    open_count = 0
    for r in rows:
        if r.get("status") == "open":
            open_count += 1
        try:
            ctx = json.loads(r.get("context_json") or "{}")
        except Exception:
            ctx = {}
        out.append({**r, "context": ctx})
    return {"reports": out, "open_count": open_count}


@router.patch("/admin/{feedback_id}")
def admin_update_feedback(feedback_id: int, req: FeedbackStatusReq) -> dict[str, Any]:
    _require_admin()
    update_feedback_status(feedback_id, req.status)
    return {"ok": True}


@router.delete("/admin/{feedback_id}")
def admin_delete_feedback(feedback_id: int) -> dict[str, Any]:
    _require_admin()
    delete_feedback_report(feedback_id)
    return {"ok": True}
