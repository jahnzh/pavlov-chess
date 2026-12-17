from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from app.db.database import get_settings
from app.services.position_agent import (
    PROVIDER_DEFAULTS,
    append_coach_thread_exchange,
    clear_coach_thread,
    get_or_precompute_dossier,
    load_coach_thread,
    run_position_agent,
)

router = APIRouter(prefix="/api/agent", tags=["agent"])


class ChatMessage(BaseModel):
    role: str
    content: str


class PositionChatReq(BaseModel):
    fen: str
    messages: list[ChatMessage] = Field(default_factory=list)
    context: dict[str, Any] | None = None


class PositionPrecomputeReq(BaseModel):
    fen: str
    pre_move_fen: str | None = None
    elo: int | None = None


@router.get("/status")
def agent_status() -> dict[str, Any]:
    s = get_settings()
    provider = (s.get("llm_provider") or "none").strip().lower()
    has_key = bool((s.get("llm_api_key") or "").strip())
    configured = provider != "none" and (provider == "ollama" or has_key)
    defaults = PROVIDER_DEFAULTS.get(provider, PROVIDER_DEFAULTS["openai"])
    return {
        "configured": configured,
        "provider": provider,
        "model": (s.get("llm_model") or defaults["model"]).strip(),
        "base_url": (s.get("llm_base_url") or defaults["base_url"]).strip(),
        "has_api_key": has_key,
        "providers": PROVIDER_DEFAULTS,
    }


@router.post("/precompute")
async def agent_precompute(req: PositionPrecomputeReq) -> dict[str, Any]:
    """Hydrate or warm Stockfish 19 MultiPV, Maia-3, and Board Control (reusing initial game analysis when present)."""
    try:
        dossier, cached, elapsed_ms = await get_or_precompute_dossier(req.fen, elo=req.elo, include_shap=False)
        if req.pre_move_fen and req.pre_move_fen.strip() != req.fen.strip():
            await get_or_precompute_dossier(req.pre_move_fen, elo=req.elo, include_shap=False)
        return {
            "ready": True,
            "cached": cached,
            "source": dossier.get("source", "computed"),
            "has_shap": dossier.get("shap") is not None,
            "elapsed_ms": elapsed_ms,
        }
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        raise HTTPException(500, f"Precompute error: {exc}")


@router.get("/thread")
def agent_get_thread(fen: str = Query(...)) -> dict[str, Any]:
    """Return any saved AI Position Coach conversation turns for this position."""
    return {"fen": fen, "turns": load_coach_thread(fen)}


@router.delete("/thread")
def agent_clear_thread(fen: str = Query(...)) -> dict[str, Any]:
    """Clear the saved AI Position Coach conversation for this position."""
    clear_coach_thread(fen)
    return {"ok": True}


@router.post("/chat")
async def agent_chat(req: PositionChatReq) -> dict[str, Any]:
    if not req.messages:
        raise HTTPException(400, "At least one message is required.")
    try:
        res = await run_position_agent(
            fen=req.fen,
            messages=[m.model_dump() for m in req.messages],
            context=req.context,
        )
        # Persist the latest user + assistant exchange for this board position
        last_user = next((m.content for m in reversed(req.messages) if m.role == "user"), "")
        if last_user:
            append_coach_thread_exchange(req.fen, last_user, res)
        return res
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    except RuntimeError as exc:
        raise HTTPException(502, str(exc))
    except Exception as exc:
        raise HTTPException(500, f"Coach agent error: {exc}")
