"""Human-only Lichess Board API. OAuth secrets stay in the auth database."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import secrets
import time
from typing import Literal
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.config import USER_AGENT
from app.db.auth_db import SESSION_COOKIE_NAME, auth_read, auth_write
from app.db.database import db_write, get_current_user_id, get_settings
from app.services.sync_service import ingest_lichess_games
from app.services.worker import worker


def same_site(request: Request):
    # Play requests can change a rating. Never accept a cross-origin form post.
    if request.method != "GET":
        origin = urlsplit(request.headers.get("origin", ""))
        if origin.netloc != request.headers.get("host") or origin.scheme not in ("http", "https"):
            raise HTTPException(403, "Open Play from Pavlov.")
        if origin.scheme != "https" and origin.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise HTTPException(403, "Online play requires HTTPS.")


router = APIRouter(prefix="/api/play", dependencies=[Depends(same_site)])
HOST = "https://lichess.org"
CLIENT = "pavlov-chess"
NDJSON = {"Accept": "application/x-ndjson"}
STREAM_HEADERS = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
_pending: dict[str, tuple[float, int, bytes, str, str]] = {}
_seeking: set[int] = set()
_cooldown: dict[int, float] = {}


def account(required=True):
    with auth_read() as conn:
        row = conn.execute("SELECT * FROM lichess_play WHERE user_id=?", (get_current_user_id(),)).fetchone()
    if not row and required:
        raise HTTPException(401, "Connect your Lichess account to play.")
    return dict(row) if row else None


def client(token: str = ""):
    if _cooldown.get(get_current_user_id(), 0) > time.monotonic():
        raise HTTPException(429, "Lichess is rate limiting requests. Wait a minute.")
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return httpx.AsyncClient(base_url=HOST, headers=headers, timeout=httpx.Timeout(12, connect=8))


def check(response: httpx.Response):
    if response.is_success:
        return
    if response.status_code == 429:
        _cooldown[get_current_user_id()] = time.monotonic() + 60
        raise HTTPException(429, "Lichess is rate limiting requests. Wait a minute.")
    if response.status_code == 401:
        raise HTTPException(401, "Lichess authorization expired. Reconnect to play.")
    raise HTTPException(response.status_code if response.is_client_error else 502,
                        "Lichess declined this request. Check the game or your account permissions.")


async def call(token: str, method: str, path: str, **kwargs):
    try:
        async with client(token) as http:
            response = await http.request(method, path, **kwargs)
            check(response)
            return response.json() if response.content else {}
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "Could not reach Lichess. Please try again.")


def session_key(request: Request):
    return hashlib.sha256(request.cookies[SESSION_COOKIE_NAME].encode()).digest()


@router.post("/connect")
async def connect(request: Request):
    if account(False):
        raise HTTPException(409, "Disconnect the current account first.")
    now = time.monotonic()
    for key, entry in list(_pending.items()):
        if entry[0] <= now or entry[1] == get_current_user_id():
            _pending.pop(key)
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    redirect = request.headers["origin"] + "/api/play/callback"
    _pending[state] = (now + 600, get_current_user_id(), session_key(request), verifier, redirect)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return {"url": HOST + "/oauth?" + urlencode({
        "response_type": "code", "client_id": CLIENT, "redirect_uri": redirect,
        "scope": "board:play", "code_challenge_method": "S256", "code_challenge": challenge,
        "state": state,
    })}


@router.get("/callback")
async def callback(request: Request, state: str = "", code: str = ""):
    def back(result):
        return RedirectResponse("/#play/" + result, status_code=303,
                                headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    entry = _pending.pop(state, None)
    if not entry or entry[0] <= time.monotonic() or entry[1] != get_current_user_id() or entry[2] != session_key(request):
        return back("expired")
    if not code:
        return back("cancelled")
    try:
        result = await call("", "POST", "/api/token", data={
            "grant_type": "authorization_code", "code": code, "code_verifier": entry[3],
            "redirect_uri": entry[4], "client_id": CLIENT,
        })
        token = result["access_token"]
        me = await call(token, "GET", "/api/account")
        if me.get("title") == "BOT":
            return back("human-only")
        with auth_write() as conn:
            conn.execute("INSERT OR IGNORE INTO lichess_play(user_id,username,access_token) VALUES(?,?,?)",
                         (entry[1], me["username"], token))
    except (HTTPException, KeyError):
        return back("failed")
    return back("connected")


@router.get("/status")
def status():
    row = account(False)
    return {"username": row and row["username"], "gameId": row and row["game_id"]}


@router.post("/disconnect")
async def disconnect():
    row = account()
    try:
        await call(row["access_token"], "DELETE", "/api/token")
    except HTTPException as exc:
        if exc.status_code != 401:
            raise
    with auth_write() as conn:
        conn.execute("DELETE FROM lichess_play WHERE user_id=?", (row["user_id"],))
    return {"ok": True}


def compatible(game):
    variant = game.get("variant") or {}
    return (re.fullmatch(r"[a-zA-Z0-9]{8}", game.get("gameId", "")) and
            variant.get("key") == "standard" and game.get("speed") in ("rapid", "classical", "blitz") and
            (game.get("compat") or {}).get("board", True))


def remember(row, game_id):
    with auth_write() as conn:
        changed = conn.execute("""UPDATE lichess_play SET game_id=? WHERE user_id=? AND access_token=?
                                  AND (game_id IS NULL OR game_id=?)""",
                               (game_id, row["user_id"], row["access_token"], game_id))
        if not changed.rowcount:
            raise HTTPException(409, "Refresh to recover your active game.")
    return {"gameId": game_id}


@router.post("/resume")
async def resume():
    row = account()
    if row["game_id"]:
        return {"gameId": row["game_id"]}
    result = await call(row["access_token"], "GET", "/api/account/playing")
    for game in result["nowPlaying"]:
        if compatible(game):
            return remember(row, game["gameId"])
    return {"gameId": None}


class Match(BaseModel):
    clock: Literal["10+0", "10+5", "15+10", "30+0", "30+20", "3+2", "5+0", "5+3"]
    rated: bool = False
    opponent: str = Field(default="", pattern=r"^(?:[A-Za-z0-9_-]{2,30})?$")
    color: Literal["white", "black", "random"] = "random"


def packet(data):
    return json.dumps(data, separators=(",", ":")) + "\n"


async def find_match(row, match: Match):
    """Subscribe first. Closing the browser request closes both Lichess streams."""
    uid = row["user_id"]
    minutes, inc = match.clock.split("+")
    form = {"rated": str(match.rated).lower(), "color": match.color, "variant": "standard"}
    if match.opponent:
        path = "/api/challenge/" + match.opponent
        form.update({"clock.limit": str(int(minutes) * 60), "clock.increment": inc, "keepAliveStream": "true"})
    else:
        path = "/api/board/seek"
        form.update({"time": minutes, "increment": inc})
    queue = asyncio.Queue()

    async def receive(stream, name):
        try:
            async for line in stream.aiter_lines():
                if line.strip():
                    await queue.put((name, json.loads(line)))
        except (httpx.HTTPError, ValueError):
            await queue.put(("error", {}))
        finally:
            await queue.put((name, None))

    if uid in _seeking:
        yield packet({"error": "A search is already open in another tab."})
        return
    _seeking.add(uid)
    try:
        async with client(row["access_token"]) as http:
            http.timeout = httpx.Timeout(45, connect=8)
            async with http.stream("GET", "/api/stream/event", headers=NDJSON) as events:
                check(events)
                async with http.stream("POST", path, data=form, headers=NDJSON if match.opponent else {}) as seek:
                    if seek.status_code in (400, 404):
                        yield packet({"error": "Check the username and challenge settings." if match.opponent
                                      else "Lichess declined this time control. Try 15+10."})
                        return
                    check(seek)
                    tasks = [asyncio.create_task(receive(events, "events")), asyncio.create_task(receive(seek, "seek"))]
                    try:
                        yield packet({"searching": True})
                        deadline = time.monotonic() + 180
                        challenge_id = None
                        while (remaining := deadline - time.monotonic()) > 0:
                            try:
                                source, event = await asyncio.wait_for(queue.get(), min(remaining, 6))
                            except asyncio.TimeoutError:
                                yield "\n"
                                continue
                            if source == "error" or (source == "events" and event is None):
                                raise HTTPException(502, "Connection lost. Check for an ongoing game.")
                            if source == "seek":
                                if event is None or event.get("done") == "accepted":
                                    deadline = min(deadline, time.monotonic() + 5)
                                elif event.get("done"):
                                    yield packet({"error": "Challenge " + str(event["done"])})
                                    return
                                else:
                                    challenge_id = event.get("id") or (event.get("challenge") or {}).get("id")
                                continue
                            game = event.get("game", {})
                            if event.get("type") == "gameStart" and compatible(game):
                                if match.opponent and game["gameId"] != challenge_id and (
                                    game.get("opponent", {}).get("id", "").lower() != match.opponent.lower()
                                ):
                                    continue
                                yield packet(remember(row, game["gameId"]))
                                return
                        yield packet({"error": "No match found. Try again."})
                    finally:
                        for task in tasks:
                            task.cancel()
                        await asyncio.gather(*tasks, return_exceptions=True)
    except HTTPException as exc:
        yield packet({"error": exc.detail, "status": exc.status_code})
    except httpx.HTTPError:
        yield packet({"error": "Lichess connection interrupted. Check for an ongoing game."})
    finally:
        _seeking.discard(uid)


@router.post("/match")
async def match_game(match: Match):
    row = account()
    if row["game_id"]:
        raise HTTPException(409, "Resume your active game first.")
    if not match.opponent and int(match.clock.split("+")[0]) < 10:
        raise HTTPException(400, "Choose rapid or classical for matchmaking.")
    if match.opponent.lower() == row["username"].lower():
        raise HTTPException(400, "Choose a different player.")
    return StreamingResponse(find_match(row, match), media_type="application/x-ndjson", headers=STREAM_HEADERS)


def current(game_id: str):
    row = account()
    if row["game_id"] != game_id:
        raise HTTPException(409, "This game is no longer active. Refresh Play.")
    return row


def clear_game(user_id, game_id):
    with auth_write() as conn:
        conn.execute("UPDATE lichess_play SET game_id=NULL WHERE user_id=? AND game_id=?", (user_id, game_id))


async def stream_game(row):
    try:
        async with client(row["access_token"]) as http:
            http.timeout = httpx.Timeout(35, connect=8)
            async with http.stream("GET", "/api/board/game/stream/" + row["game_id"], headers=NDJSON) as stream:
                check(stream)
                async for line in stream.aiter_lines():
                    if not line:
                        yield "\n"
                        continue
                    event = json.loads(line)
                    if event["type"] in ("gameFull", "gameState", "opponentGone"):
                        state = event.get("state", event)
                        if state.get("status") in ("aborted", "noStart"):
                            # Aborts may never appear in the game export API.
                            clear_game(row["user_id"], row["game_id"])
                        yield packet(event)
                        if state.get("status") and state["status"] not in ("started", "created"):
                            return
    except HTTPException as exc:
        yield packet({"error": exc.detail, "status": exc.status_code})
    except (httpx.HTTPError, ValueError, KeyError):
        yield packet({"error": "Live connection interrupted."})


@router.get("/game/{game_id}")
async def game_stream(game_id: str):
    return StreamingResponse(stream_game(current(game_id)), media_type="application/x-ndjson", headers=STREAM_HEADERS)


class Action(BaseModel):
    action: Literal["move", "abort", "resign", "draw/yes", "draw/no", "claim-victory"]
    move: str = Field(default="", pattern=r"^(?:[a-h][1-8][a-h][1-8][qrbn]?)?$")


@router.post("/game/{game_id}/action")
async def act(game_id: str, req: Action):
    row = current(game_id)
    if req.action == "move" and not req.move:
        raise HTTPException(400, "Choose a legal move.")
    path = req.action + ("/" + req.move if req.action == "move" else "")
    return await call(row["access_token"], "POST", f"/api/board/game/{game_id}/{path}")


@router.post("/game/{game_id}/finish")
async def finish(game_id: str):
    row = current(game_id)
    game = await call(row["access_token"], "GET", "/game/export/" + game_id,
                      params={"pgnInJson": "true", "clocks": "true", "opening": "true", "evals": "false"})
    players = {(p.get("user") or {}).get("id", "").lower() for p in game.get("players", {}).values()}
    if game.get("id") != game_id or row["username"].lower() not in players or game.get("variant") != "standard":
        raise HTTPException(403, "Game doesn't match this account.")
    if game.get("status") not in ("mate", "resign", "stalemate", "timeout", "draw", "outoftime",
                                   "cheat", "noStart", "aborted", "variantEnd", "unknownFinish"):
        raise HTTPException(409, "Waiting for the final Lichess result.")
    gid = None
    if game["status"] not in ("aborted", "noStart") and game.get("moves"):
        if not game.get("pgn"):
            raise HTTPException(409, "Waiting for the completed game.")
        auto = get_settings().get("auto_analyze_enabled") == "true"
        await asyncio.to_thread(ingest_lichess_games, row["username"], [game], auto_queue_limit=int(auto))
        gid = "li_" + game_id
        if auto:
            with db_write() as conn:
                conn.execute("UPDATE games SET analysis_status='pending', briefing_seen=0 WHERE id=? AND analysis_status='indexed'", (gid,))
            worker.trigger_analysis_wakeup()
    clear_game(row["user_id"], game_id)
    return {"id": gid}
