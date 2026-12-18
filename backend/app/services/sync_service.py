from __future__ import annotations

import asyncio
import hashlib
import io
import json
import re
import time
from datetime import datetime, timezone
from typing import Any, Callable

import chess
import chess.pgn
import httpx

from app.config import USER_AGENT
from app.db.database import db_read, db_write
from app.db.seed import classify_opening_from_board_history, normalize_fen_key

CLK_RE = re.compile(r"\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]")


def _parse_clk_cs(comment: str) -> int | None:
    m = CLK_RE.search(comment or "")
    if not m:
        return None
    sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return int(round(sec * 100))


def _index_game_light_positions(
    conn,
    game_id: str,
    pgn_text: str,
    focus_color: str,
    max_plies: int = 36,
) -> tuple[int, str, str, list[int]]:
    """
    Fast light indexing of positions upon ingest so Opening Book, Leak Radar,
    and Exact Position Search work immediately across hundreds of synced games!
    """
    pg = chess.pgn.read_game(io.StringIO(pgn_text))
    if not pg:
        return 0, "", "", []

    board = pg.board()
    boards_for_eco: list[chess.Board] = []
    clocks_cs: list[int] = []
    node = pg
    ply = 0
    focus_bool = chess.WHITE if focus_color == "white" else chess.BLACK

    while node.variations:
        nxt = node.variation(0)
        mv = nxt.move
        if ply < 20:
            boards_for_eco.append(board.copy(stack=False))
        clk = _parse_clk_cs(nxt.comment)
        if clk is not None:
            clocks_cs.append(clk)

        if ply < max_plies:
            fen = board.fen()
            san = board.san(mv)
            conn.execute(
                """
                INSERT OR IGNORE INTO game_positions(
                    game_id, ply, move_number, color, is_focus, fen, fen_key, san, uci
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    game_id, ply, ply // 2 + 1,
                    "white" if board.turn == chess.WHITE else "black",
                    1 if board.turn == focus_bool else 0,
                    fen, normalize_fen_key(fen), san, mv.uci(),
                ),
            )
        board.push(mv)
        node = nxt
        ply += 1

    eco, op_name = classify_opening_from_board_history(boards_for_eco)
    return ply, eco, op_name, clocks_cs


def _upsert_game_record(conn, rec: dict[str, Any]) -> bool:
    cur = conn.execute(
        """
        INSERT OR IGNORE INTO games(
            id, source, external_id, url, white, black, white_elo, black_elo,
            focus_player, focus_color, result, focus_result, status, time_control,
            speed, rated, eco, opening_name, opening_family, played_at, plies_count,
            rating_diff, pgn, clocks_json, analysis_status, briefing_seen, created_at
        ) VALUES (
            :id, :source, :external_id, :url, :white, :black, :white_elo, :black_elo,
            :focus_player, :focus_color, :result, :focus_result, :status, :time_control,
            :speed, :rated, :eco, :opening_name, :opening_family, :played_at, :plies_count,
            :rating_diff, :pgn, :clocks_json, :analysis_status, :briefing_seen, :created_at
        )
        """,
        rec,
    )
    return cur.rowcount > 0


def ingest_lichess_games(
    username: str, chunk: list[dict[str, Any]], start_idx: int = 0,
    since_ms: int = 0, auto_queue_limit: int = 1,
) -> tuple[list[str], int]:
    """Index confirmed game exports from either account sync or live play."""
    u_low = username.strip().lower()
    now_ms = int(time.time() * 1000)

    inserted_loc: list[str] = []
    newest_loc = since_ms
    with db_write() as conn:
        for offset, g in enumerate(chunk):
            idx = start_idx + offset
            ext_id = str(g.get("id", ""))
            if not ext_id:
                continue
            gid = f"li_{ext_id}"
            players = g.get("players") or {}
            w_user = (players.get("white", {}).get("user") or {})
            b_user = (players.get("black", {}).get("user") or {})
            w_name = w_user.get("name") or w_user.get("id") or "White"
            b_name = b_user.get("name") or b_user.get("id") or "Black"
            w_elo = int(players.get("white", {}).get("rating") or 1500)
            b_elo = int(players.get("black", {}).get("rating") or 1500)
            focus_color = "white" if w_user.get("id", "").lower() == u_low or w_name.lower() == u_low else "black"
            me_p = players.get(focus_color, {})
            rdiff = int(me_p.get("ratingDiff") or 0)
            winner = g.get("winner")
            if winner == "white":
                result = "1-0"
            elif winner == "black":
                result = "0-1"
            else:
                result = "1/2-1/2"
            if winner is None:
                focus_result = "draw"
            elif winner == focus_color:
                focus_result = "win"
            else:
                focus_result = "loss"
            clk = g.get("clock") or {}
            tc = f"{int(clk.get('initial', 600)) // 60}+{int(clk.get('increment', 0))}" if clk else g.get("speed", "rapid")
            op = g.get("opening") or {}
            op_name = op.get("name") or "Unknown"
            op_fam = op_name.split(":")[0].strip()
            eco = op.get("eco") or ""
            played_at = int(g.get("createdAt") or now_ms)
            newest_loc = max(newest_loc, played_at)
            clocks_arr = g.get("clocks") or []
            pgn_text = g.get("pgn") or ""
            # Queue newest games automatically for deep analysis; older archive games are light-indexed immediately!
            a_status = "pending" if (since_ms > 0 or idx < auto_queue_limit) else "indexed"
            ok = _upsert_game_record(
                conn,
                {
                    "id": gid,
                    "source": "lichess",
                    "external_id": ext_id,
                    "url": f"https://lichess.org/{ext_id}",
                    "white": w_name,
                    "black": b_name,
                    "white_elo": w_elo,
                    "black_elo": b_elo,
                    "focus_player": username.strip(),
                    "focus_color": focus_color,
                    "result": result,
                    "focus_result": focus_result,
                    "status": str(g.get("status", "unknown")),
                    "time_control": tc,
                    "speed": str(g.get("speed", "rapid")),
                    "rated": 1 if g.get("rated", True) else 0,
                    "eco": eco,
                    "opening_name": op_name,
                    "opening_family": op_fam,
                    "played_at": played_at,
                    "plies_count": len(clocks_arr),
                    "rating_diff": rdiff,
                    "pgn": pgn_text,
                    "clocks_json": json.dumps(clocks_arr),
                    "analysis_status": a_status,
                    "briefing_seen": 0 if a_status == "pending" else 1,
                    "created_at": now_ms,
                },
            )
            if ok:
                plies_cnt, eco2, op2, clk2 = _index_game_light_positions(conn, gid, pgn_text, focus_color)
                if plies_cnt > 0:
                    conn.execute(
                        "UPDATE games SET plies_count = ?, eco = COALESCE(NULLIF(eco,''), ?), opening_name = CASE WHEN opening_name='Unknown' AND ?!='' THEN ? ELSE opening_name END, opening_family = CASE WHEN opening_family='Unknown' AND ?!='' THEN ? ELSE opening_family END, clocks_json = CASE WHEN clocks_json='[]' AND ?!='' THEN ? ELSE clocks_json END WHERE id = ?",
                        (plies_cnt, eco2, op2, op2, op2, op2.split(":")[0].strip(), json.dumps(clk2) if clk2 else "", json.dumps(clk2), gid),
                    )
                inserted_loc.append(gid)
    return inserted_loc, newest_loc


async def sync_lichess_account(
    username: str,
    token: str = "",
    since_ms: int = 0,
    max_games: int | None = 60,
    perf_type: str = "",
    auto_queue_limit: int = 6,
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:
    """
    Stream games from Lichess NDJSON API in 50-game chunks.
    Pass max_games=None or max_games=0 to stream the player's entire lifetime history!
    Note: Always passes a descriptive User-Agent (avoids Lichess/Cloudflare bare-UA 404).
    """
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/x-ndjson",
    }
    if token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"

    params: dict[str, Any] = {
        "clocks": "true",
        "opening": "true",
        "pgnInJson": "true",
        "ongoing": "false",
    }
    if max_games and max_games > 0:
        params["max"] = max_games
    if since_ms > 0:
        params["since"] = since_ms + 1
    if perf_type:
        params["perfType"] = perf_type

    url = f"https://lichess.org/api/games/user/{username.strip()}"
    def _ingest_chunk(chunk: list[dict[str, Any]], start_idx: int) -> tuple[list[str], int]:
        return ingest_lichess_games(username, chunk, start_idx, since_ms, auto_queue_limit)

    total_fetched = 0
    inserted_ids: list[str] = []
    newest_ts = since_ms
    buf: list[dict[str, Any]] = []
    stream_timeout = httpx.Timeout(connect=20.0, read=60.0, write=20.0, pool=20.0)

    async with httpx.AsyncClient(timeout=stream_timeout, follow_redirects=True) as client:
        async with client.stream("GET", url, headers=headers, params=params) as resp:
            if resp.status_code != 200:
                body = (await resp.aread()).decode("utf-8", errors="ignore")
                raise RuntimeError(f"Lichess API error {resp.status_code}: {body[:200]}")
            async for raw_line in resp.aiter_lines():
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    g = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if g.get("variant", "standard") != "standard" or not g.get("pgn"):
                    continue
                buf.append(g)
                if len(buf) >= 50:
                    ins_c, n_ts = await asyncio.to_thread(_ingest_chunk, buf, total_fetched)
                    total_fetched += len(buf)
                    inserted_ids.extend(ins_c)
                    newest_ts = max(newest_ts, n_ts)
                    buf = []
                    if on_progress:
                        on_progress(total_fetched, len(inserted_ids))

    if buf:
        ins_c, n_ts = await asyncio.to_thread(_ingest_chunk, buf, total_fetched)
        total_fetched += len(buf)
        inserted_ids.extend(ins_c)
        newest_ts = max(newest_ts, n_ts)
        if on_progress:
            on_progress(total_fetched, len(inserted_ids))

    return {
        "platform": "lichess",
        "username": username,
        "fetched": total_fetched,
        "inserted": len(inserted_ids),
        "inserted_ids": inserted_ids[:100],
        "newest_ts": newest_ts,
    }


async def sync_chesscom_account(
    username: str,
    since_ms: int = 0,
    max_months: int | None = 2,
    max_games: int | None = 80,
    auto_queue_limit: int = 6,
    on_progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:
    """
    Sync games from Chess.com Published-Data monthly archives.
    Pass max_months=None or max_games=0 to stream the player's entire lifetime history month-by-month!
    """
    headers = {"User-Agent": USER_AGENT}
    u_clean = username.strip().lower()
    archives_url = f"https://api.chess.com/pub/player/{u_clean}/games/archives"
    now_ms = int(time.time() * 1000)

    def _ingest_cc_chunk(chunk: list[dict[str, Any]], start_idx: int) -> tuple[list[str], int]:
        inserted_loc: list[str] = []
        newest_loc = since_ms
        with db_write() as conn:
            for offset, g in enumerate(chunk):
                idx = start_idx + offset
                ext_id = str(g.get("uuid") or g.get("url", "").split("/")[-1])
                if not ext_id:
                    continue
                gid = f"cc_{ext_id[:16]}"
                w_obj = g.get("white") or {}
                b_obj = g.get("black") or {}
                w_name = w_obj.get("username", "White")
                b_name = b_obj.get("username", "Black")
                w_elo = int(w_obj.get("rating") or 1500)
                b_elo = int(b_obj.get("rating") or 1500)
                focus_color = "white" if w_name.lower() == u_clean else "black"

                w_res = w_obj.get("result", "")
                b_res = b_obj.get("result", "")
                if w_res == "win":
                    result = "1-0"
                    focus_result = "win" if focus_color == "white" else "loss"
                    status = b_res or "resign"
                elif b_res == "win":
                    result = "0-1"
                    focus_result = "win" if focus_color == "black" else "loss"
                    status = w_res or "resign"
                else:
                    result = "1/2-1/2"
                    focus_result = "draw"
                    status = w_res or "draw"

                status_map = {"resigned": "resign", "timeout": "outoftime", "checkmated": "mate", "abandoned": "resign"}
                status = status_map.get(status, status)

                eco_url = g.get("eco") or ""
                op_name = eco_url.rstrip("/").split("/")[-1].replace("-", " ") if "/openings/" in eco_url else "Unknown"
                op_fam = " ".join(op_name.split()[:3]) if op_name != "Unknown" else "Unknown"
                played_at = int((g.get("end_time") or time.time()) * 1000)
                newest_loc = max(newest_loc, played_at)
                pgn_text = g.get("pgn") or ""
                a_status = "pending" if (since_ms > 0 or idx < auto_queue_limit) else "indexed"

                ok = _upsert_game_record(
                    conn,
                    {
                        "id": gid,
                        "source": "chesscom",
                        "external_id": ext_id,
                        "url": g.get("url", ""),
                        "white": w_name,
                        "black": b_name,
                        "white_elo": w_elo,
                        "black_elo": b_elo,
                        "focus_player": username.strip(),
                        "focus_color": focus_color,
                        "result": result,
                        "focus_result": focus_result,
                        "status": status,
                        "time_control": str(g.get("time_control", "600")),
                        "speed": str(g.get("time_class", "rapid")),
                        "rated": 1 if g.get("rated", True) else 0,
                        "eco": "",
                        "opening_name": op_name,
                        "opening_family": op_fam,
                        "played_at": played_at,
                        "plies_count": 0,
                        "rating_diff": 0,
                        "pgn": pgn_text,
                        "clocks_json": "[]",
                        "analysis_status": a_status,
                        "briefing_seen": 0 if a_status == "pending" else 1,
                        "created_at": now_ms,
                    },
                )
                if ok:
                    plies_cnt, eco2, op2, clk2 = _index_game_light_positions(conn, gid, pgn_text, focus_color)
                    conn.execute(
                        """
                        UPDATE games SET plies_count = ?, eco = ?, clocks_json = ?,
                        opening_name = CASE WHEN opening_name='Unknown' AND ?!='' THEN ? ELSE opening_name END,
                        opening_family = CASE WHEN opening_family='Unknown' AND ?!='' THEN ? ELSE opening_family END
                        WHERE id = ?
                        """,
                        (plies_cnt, eco2, json.dumps(clk2), op2, op2, op2, op2.split(":")[0].strip(), gid),
                    )
                    inserted_loc.append(gid)
        return inserted_loc, newest_loc

    total_fetched = 0
    inserted_ids: list[str] = []
    newest_ts = since_ms
    unlimited = (max_games is None or max_games <= 0)

    async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
        r_arch = await client.get(archives_url, headers=headers)
        if r_arch.status_code != 200:
            raise RuntimeError(f"Chess.com API error {r_arch.status_code}: {r_arch.text[:200]}")
        archives = r_arch.json().get("archives", [])
        target_archives = list(reversed(archives)) if (unlimited or not max_months) else list(reversed(archives[-max_months:]))

        for m_idx, m_url in enumerate(target_archives):
            r_m = await client.get(m_url, headers=headers)
            if r_m.status_code != 200:
                continue
            gs = r_m.json().get("games", [])
            month_chunk: list[dict[str, Any]] = []
            for g in reversed(gs):
                if g.get("rules") == "chess" and g.get("pgn"):
                    end_ms = int((g.get("end_time") or 0) * 1000)
                    if since_ms > 0 and end_ms <= since_ms:
                        continue
                    month_chunk.append(g)
                    if not unlimited and (total_fetched + len(month_chunk)) >= max_games:
                        break
            if month_chunk:
                ins_c, n_ts = await asyncio.to_thread(_ingest_cc_chunk, month_chunk, total_fetched)
                total_fetched += len(month_chunk)
                inserted_ids.extend(ins_c)
                newest_ts = max(newest_ts, n_ts)
                if on_progress:
                    on_progress(total_fetched, len(inserted_ids))
            if not unlimited and total_fetched >= max_games:
                break
            if m_idx + 1 < len(target_archives):
                await asyncio.sleep(0.12)  # Polite pacing for Chess.com archives

    return {
        "platform": "chesscom",
        "username": username,
        "fetched": total_fetched,
        "inserted": len(inserted_ids),
        "inserted_ids": inserted_ids[:100],
        "newest_ts": newest_ts,
    }


def import_pgn_bulk(pgn_text: str, focus_player: str = "", auto_analyze: bool = True) -> dict[str, Any]:
    """Import one or multiple games from raw PGN text."""
    stream = io.StringIO(pgn_text)
    inserted_ids: list[str] = []
    now_ms = int(time.time() * 1000)
    idx = 0

    with db_write() as conn:
        while True:
            pg = chess.pgn.read_game(stream)
            if pg is None:
                break
            exporter = chess.pgn.StringExporter(headers=True, variations=False, comments=True)
            one_pgn = pg.accept(exporter)
            h = pg.headers
            w = h.get("White", "White")
            b = h.get("Black", "Black")
            fp = focus_player.strip() or w
            focus_color = "black" if b.lower() == fp.lower() else "white"
            res = h.get("Result", "*")
            if res == "1-0":
                fres = "win" if focus_color == "white" else "loss"
            elif res == "0-1":
                fres = "win" if focus_color == "black" else "loss"
            else:
                fres = "draw"

            ext_id = hashlib.sha1(one_pgn.encode("utf-8")).hexdigest()[:16]
            gid = f"pgn_{ext_id}"
            date_s = h.get("UTCDate") or h.get("Date") or ""
            try:
                dt = datetime.strptime(date_s.replace("?", "01"), "%Y.%m.%d").replace(tzinfo=timezone.utc)
                played_at = int(dt.timestamp() * 1000)
            except Exception:
                played_at = now_ms - idx * 1000

            op_name = h.get("Opening") or "Unknown"
            a_status = "pending" if (auto_analyze and idx < 10) else "indexed"
            ok = _upsert_game_record(
                conn,
                {
                    "id": gid,
                    "source": "pgn",
                    "external_id": ext_id,
                    "url": h.get("Site", "") if str(h.get("Site", "")).startswith("http") else "",
                    "white": w,
                    "black": b,
                    "white_elo": int(h.get("WhiteElo", 1500)) if str(h.get("WhiteElo", "")).isdigit() else 1500,
                    "black_elo": int(h.get("BlackElo", 1500)) if str(h.get("BlackElo", "")).isdigit() else 1500,
                    "focus_player": fp,
                    "focus_color": focus_color,
                    "result": res,
                    "focus_result": fres,
                    "status": h.get("Termination", "unknown").lower(),
                    "time_control": h.get("TimeControl", "600+0"),
                    "speed": "rapid",
                    "rated": 1,
                    "eco": h.get("ECO", ""),
                    "opening_name": op_name,
                    "opening_family": op_name.split(":")[0].strip(),
                    "played_at": played_at,
                    "plies_count": 0,
                    "rating_diff": 0,
                    "pgn": one_pgn,
                    "clocks_json": "[]",
                    "analysis_status": a_status,
                    "briefing_seen": 0 if a_status == "pending" else 1,
                    "created_at": now_ms,
                },
            )
            if ok:
                plies_cnt, eco2, op2, clk2 = _index_game_light_positions(conn, gid, one_pgn, focus_color)
                conn.execute(
                    """
                    UPDATE games SET plies_count = ?, clocks_json = ?,
                    eco = COALESCE(NULLIF(eco,''), ?),
                    opening_name = CASE WHEN opening_name='Unknown' AND ?!='' THEN ? ELSE opening_name END,
                    opening_family = CASE WHEN opening_family='Unknown' AND ?!='' THEN ? ELSE opening_family END
                    WHERE id = ?
                    """,
                    (plies_cnt, json.dumps(clk2), eco2, op2, op2, op2, op2.split(":")[0].strip(), gid),
                )
                inserted_ids.append(gid)
            idx += 1

    return {"imported": len(inserted_ids), "game_ids": inserted_ids}
