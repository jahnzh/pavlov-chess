from __future__ import annotations

import os
import sqlite3
import tempfile
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from app.config import AUTH_DB_PATH, BOOKS_DIR, DATA_DIR
from app.db.auth_db import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SEC,
    authenticate_user,
    count_users,
    create_initial_admin,
    create_invite,
    create_session,
    create_user_direct,
    delete_session,
    delete_user_account,
    get_active_session_counts,
    get_invite_status,
    get_user_by_session,
    get_user_full_by_id,
    list_invites_and_users,
    normalize_username,
    register_with_invite,
    reset_user_password,
    resolve_user_db_path,
    revoke_invite,
    revoke_user_sessions,
    set_user_active,
    update_user_admin,
    validate_password,
    validate_username,
)
from app.db.database import CURRENT_DB_PATH, CURRENT_USER_ID, init_db
from app.db.seed import seed_master_reference_games

router = APIRouter(prefix="/api/auth", tags=["auth"])


class SetupReq(BaseModel):
    username: str
    display_name: str = ""
    password: str


class LoginReq(BaseModel):
    username: str
    password: str


class RegisterReq(BaseModel):
    invite_token: str
    username: str
    display_name: str = ""
    password: str


class CreateInviteReq(BaseModel):
    label: str = ""
    max_uses: int = 1
    expires_days: int | None = 14
    role: str = "user"


class ToggleUserReq(BaseModel):
    active: bool


class AdminCreateUserReq(BaseModel):
    username: str
    display_name: str = ""
    password: str
    role: str = "user"


class AdminUpdateUserReq(BaseModel):
    display_name: str | None = None
    role: str | None = None
    is_active: bool | None = None


class AdminResetPasswordReq(BaseModel):
    password: str


def _is_https(request: Request) -> bool:
    proto = request.headers.get("x-forwarded-proto", "")
    return proto.lower() == "https" or request.url.scheme == "https"


def _set_session_cookie(response: Response, request: Request, raw_token: str) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        samesite="lax",
        secure=_is_https(request),
        max_age=SESSION_TTL_SEC,
        path="/",
    )


def _public_user(u: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": u["id"],
        "username": u["username"],
        "display_name": u["display_name"],
        "role": u["role"],
        "created_at": u.get("created_at", 0),
    }


def _require_admin(request: Request) -> dict[str, Any]:
    user = get_user_by_session(request.cookies.get(SESSION_COOKIE_NAME))
    if not user:
        raise HTTPException(401, "Authentication required.")
    if user["role"] != "admin":
        raise HTTPException(403, "Admin access required.")
    return user


@router.get("/me")
def auth_me(request: Request) -> dict[str, Any]:
    needs_setup = count_users() == 0
    if needs_setup:
        return {"authenticated": False, "needs_setup": True, "user": None}
    user = get_user_by_session(request.cookies.get(SESSION_COOKIE_NAME))
    if not user:
        return {"authenticated": False, "needs_setup": False, "user": None}
    return {"authenticated": True, "needs_setup": False, "user": _public_user(user)}


@router.post("/setup")
def auth_setup(req: SetupReq, request: Request, response: Response) -> dict[str, Any]:
    if count_users() > 0:
        raise HTTPException(400, "Admin account already exists. Please sign in or use an invite link.")
    uname = normalize_username(req.username)
    if err := validate_username(uname):
        raise HTTPException(400, err)
    if err := validate_password(req.password):
        raise HTTPException(400, err)
    try:
        user = create_initial_admin(uname, req.display_name, req.password)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    raw = create_session(int(user["id"]))
    _set_session_cookie(response, request, raw)
    return {"ok": True, "user": _public_user(user)}


@router.post("/login")
def auth_login(req: LoginReq, request: Request, response: Response) -> dict[str, Any]:
    user = authenticate_user(req.username, req.password)
    if not user:
        raise HTTPException(401, "Invalid username or password.")
    raw = create_session(int(user["id"]))
    _set_session_cookie(response, request, raw)
    return {"ok": True, "user": _public_user(user)}


@router.post("/logout")
def auth_logout(request: Request, response: Response) -> dict[str, Any]:
    delete_session(request.cookies.get(SESSION_COOKIE_NAME))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/invite/{token}")
def check_invite(token: str) -> dict[str, Any]:
    return get_invite_status(token)


@router.post("/register")
def auth_register(req: RegisterReq, request: Request, response: Response) -> dict[str, Any]:
    uname = normalize_username(req.username)
    if err := validate_username(uname):
        raise HTTPException(400, err)
    if err := validate_password(req.password):
        raise HTTPException(400, err)
    try:
        user = register_with_invite(req.invite_token, uname, req.display_name, req.password)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    # Initialize the new user's isolated SQLite database & seed master reference games
    user_db = resolve_user_db_path(user["db_filename"])
    tok_db = CURRENT_DB_PATH.set(user_db)
    tok_uid = CURRENT_USER_ID.set(int(user["id"]))
    try:
        init_db(user_db)
        seed_master_reference_games()
    finally:
        CURRENT_DB_PATH.reset(tok_db)
        CURRENT_USER_ID.reset(tok_uid)

    raw = create_session(int(user["id"]))
    _set_session_cookie(response, request, raw)
    return {"ok": True, "user": _public_user(user)}


def _sqlite_disk_bytes(db_path: Path) -> int:
    total = 0
    for suffix in ("", "-wal", "-shm"):
        p = Path(f"{db_path}{suffix}")
        try:
            if p.exists():
                total += p.stat().st_size
        except OSError:
            pass
    return total


def _inspect_user_db_stats(db_path: Path) -> dict[str, Any]:
    stats: dict[str, Any] = {
        "db_exists": db_path.exists(),
        "db_size_bytes": _sqlite_disk_bytes(db_path),
        "games_total": 0,
        "games_analyzed": 0,
        "cards_total": 0,
        "reviews_total": 0,
        "repertoires_total": 0,
        "sync_accounts": [],
        "llm_provider": "none",
        "llm_configured": False,
        "onboarding_seen": True,
    }
    if not db_path.exists():
        return stats
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "games" in tables:
            row = conn.execute(
                """
                SELECT COUNT(*) AS tot,
                       SUM(CASE WHEN analysis_status = 'done' THEN 1 ELSE 0 END) AS done
                FROM games WHERE source != 'master'
                """
            ).fetchone()
            if row:
                stats["games_total"] = int(row["tot"] or 0)
                stats["games_analyzed"] = int(row["done"] or 0)
        if "training_cards" in tables:
            stats["cards_total"] = int(conn.execute("SELECT COUNT(*) FROM training_cards").fetchone()[0] or 0)
        if "review_logs" in tables:
            stats["reviews_total"] = int(conn.execute("SELECT COUNT(*) FROM review_logs").fetchone()[0] or 0)
        if "repertoires" in tables:
            stats["repertoires_total"] = int(conn.execute("SELECT COUNT(*) FROM repertoires").fetchone()[0] or 0)
        if "sync_accounts" in tables:
            accts = conn.execute(
                "SELECT platform, username, enabled FROM sync_accounts ORDER BY id ASC"
            ).fetchall()
            stats["sync_accounts"] = [
                {"platform": r["platform"], "username": r["username"], "enabled": bool(r["enabled"])}
                for r in accts
            ]
        if "settings" in tables:
            s_rows = dict(
                conn.execute(
                    "SELECT key, value FROM settings WHERE key IN ('llm_provider', 'llm_api_key', 'onboarding_seen')"
                ).fetchall()
            )
            prov = (s_rows.get("llm_provider") or "none").strip().lower()
            has_key = bool((s_rows.get("llm_api_key") or "").strip())
            stats["llm_provider"] = prov
            stats["llm_configured"] = prov != "none" and (prov == "ollama" or has_key)
            stats["onboarding_seen"] = s_rows.get("onboarding_seen") != "false"
    except Exception:
        pass
    finally:
        if conn is not None:
            conn.close()
    return stats


def _set_user_onboarding_flag(db_path: Path, seen: bool) -> None:
    if not db_path.exists():
        return
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    try:
        conn.execute(
            "INSERT INTO settings(key, value) VALUES('onboarding_seen', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            ("true" if seen else "false",),
        )
        conn.commit()
    finally:
        conn.close()


def _dir_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    total = 0
    for f in path.rglob("*"):
        if f.is_file():
            try:
                total += f.stat().st_size
            except OSError:
                pass
    return total


@router.get("/admin/overview")
def admin_overview(request: Request) -> dict[str, Any]:
    _require_admin(request)
    base = list_invites_and_users()
    sess_counts = get_active_session_counts()
    enriched_users = []
    users_bytes_total = 0
    for u in base["users"]:
        db_p = resolve_user_db_path(u["db_filename"])
        st = _inspect_user_db_stats(db_p)
        users_bytes_total += st["db_size_bytes"]
        enriched_users.append(
            {
                **u,
                "active_sessions": sess_counts.get(int(u["id"]), 0),
                **st,
            }
        )

    shared_bytes = (
        _sqlite_disk_bytes(AUTH_DB_PATH)
        + _sqlite_disk_bytes(DATA_DIR / "puzzle_bank.db")
        + _sqlite_disk_bytes(DATA_DIR / "research_benchmarks.db")
        + _dir_bytes(BOOKS_DIR)
    )
    return {
        "invites": base["invites"],
        "users": enriched_users,
        "storage_summary": {
            "users_bytes": users_bytes_total,
            "shared_bytes": shared_bytes,
            "total_bytes": users_bytes_total + shared_bytes,
            "books_bytes": _dir_bytes(BOOKS_DIR),
        },
    }


@router.post("/admin/invites")
def admin_create_invite(req: CreateInviteReq, request: Request) -> dict[str, Any]:
    admin = _require_admin(request)
    inv = create_invite(
        created_by=int(admin["id"]),
        label=req.label,
        max_uses=req.max_uses,
        expires_days=req.expires_days,
        role=req.role,
    )
    return {"invite": inv}


@router.delete("/admin/invites/{token}")
def admin_revoke_invite(token: str, request: Request, permanent: bool = Query(False)) -> dict[str, Any]:
    _require_admin(request)
    revoke_invite(token, permanent=permanent)
    return {"ok": True}


@router.post("/admin/users")
def admin_create_user(req: AdminCreateUserReq, request: Request) -> dict[str, Any]:
    _require_admin(request)
    uname = normalize_username(req.username)
    if err := validate_username(uname):
        raise HTTPException(400, err)
    if err := validate_password(req.password):
        raise HTTPException(400, err)
    try:
        user = create_user_direct(uname, req.display_name, req.password, role=req.role)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    # Initialize the new user's isolated SQLite DB & seed master reference games
    user_db = resolve_user_db_path(user["db_filename"])
    tok_db = CURRENT_DB_PATH.set(user_db)
    tok_uid = CURRENT_USER_ID.set(int(user["id"]))
    try:
        init_db(user_db)
        _set_user_onboarding_flag(user_db, False)
        seed_master_reference_games()
    finally:
        CURRENT_DB_PATH.reset(tok_db)
        CURRENT_USER_ID.reset(tok_uid)

    return {"ok": True, "user": _public_user(user)}


@router.patch("/admin/users/{user_id}")
def admin_update_user(user_id: int, req: AdminUpdateUserReq, request: Request) -> dict[str, Any]:
    admin = _require_admin(request)
    try:
        updated = update_user_admin(
            user_id=user_id,
            actor_id=int(admin["id"]),
            display_name=req.display_name,
            role=req.role,
            is_active=req.is_active,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"ok": True, "user": updated}


@router.post("/admin/users/{user_id}/toggle")
def admin_toggle_user(user_id: int, req: ToggleUserReq, request: Request) -> dict[str, Any]:
    admin = _require_admin(request)
    try:
        update_user_admin(user_id=user_id, actor_id=int(admin["id"]), is_active=req.active)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    return {"ok": True}


@router.post("/admin/users/{user_id}/reset-password")
def admin_reset_password(user_id: int, req: AdminResetPasswordReq, request: Request) -> dict[str, Any]:
    _require_admin(request)
    if err := validate_password(req.password):
        raise HTTPException(400, err)
    try:
        revoked = reset_user_password(user_id, req.password)
    except ValueError as exc:
        raise HTTPException(404, str(exc))
    return {"ok": True, "revoked_sessions": revoked}


@router.post("/admin/users/{user_id}/sign-out")
def admin_sign_out_user(user_id: int, request: Request) -> dict[str, Any]:
    _require_admin(request)
    if not get_user_full_by_id(user_id):
        raise HTTPException(404, "User not found.")
    revoked = revoke_user_sessions(user_id)
    return {"ok": True, "revoked_sessions": revoked}


@router.post("/admin/users/{user_id}/onboarding")
def admin_trigger_user_onboarding(user_id: int, request: Request) -> dict[str, Any]:
    _require_admin(request)
    user = get_user_full_by_id(user_id)
    if not user:
        raise HTTPException(404, "User not found.")
    db_p = resolve_user_db_path(user["db_filename"])
    _set_user_onboarding_flag(db_p, False)
    return {"ok": True, "username": user["username"]}


@router.post("/admin/onboarding/reset-all")
def admin_trigger_all_onboarding(request: Request) -> dict[str, Any]:
    _require_admin(request)
    users = list_invites_and_users()["users"]
    count = 0
    for u in users:
        db_p = resolve_user_db_path(u["db_filename"])
        if db_p.exists():
            _set_user_onboarding_flag(db_p, False)
            count += 1
    return {"ok": True, "updated_users": count}


@router.get("/admin/users/{user_id}/backup")
def admin_download_user_backup(
    user_id: int,
    request: Request,
    strip_secrets: bool = Query(False),
) -> FileResponse:
    _require_admin(request)
    user = get_user_full_by_id(user_id)
    if not user:
        raise HTTPException(404, "User not found.")
    src_path = resolve_user_db_path(user["db_filename"])
    if not src_path.exists():
        raise HTTPException(404, "User database file not found.")

    # Use SQLite online backup API so WAL-mode live databases export as a clean, atomic single .db file!
    fd, tmp_name = tempfile.mkstemp(prefix=f"pavlov_backup_{user['username']}_", suffix=".db")
    os.close(fd)
    src_conn = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True, timeout=15.0)
    dst_conn = sqlite3.connect(tmp_name)
    try:
        src_conn.backup(dst_conn)
        if strip_secrets:
            tables = {r[0] for r in dst_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            if "settings" in tables:
                dst_conn.execute("UPDATE settings SET value = '' WHERE key = 'llm_api_key'")
            if "sync_accounts" in tables:
                dst_conn.execute("UPDATE sync_accounts SET token = ''")
            dst_conn.commit()
    except Exception as exc:
        src_conn.close()
        dst_conn.close()
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise HTTPException(500, f"Backup failed: {exc}")
    finally:
        src_conn.close()
        dst_conn.close()

    date_tag = time.strftime("%Y%m%d")
    suffix = "_sanitized" if strip_secrets else ""
    filename = f"pavlov_{user['username']}_{date_tag}{suffix}.db"
    return FileResponse(
        path=tmp_name,
        media_type="application/octet-stream",
        filename=filename,
        background=BackgroundTask(lambda p: os.path.exists(p) and os.unlink(p), tmp_name),
    )


@router.delete("/admin/users/{user_id}")
def admin_delete_user(
    user_id: int,
    request: Request,
    wipe_data: bool = Query(False),
) -> dict[str, Any]:
    admin = _require_admin(request)
    try:
        deleted = delete_user_account(user_id=user_id, actor_id=int(admin["id"]), delete_feedback=wipe_data)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    wiped_files: list[str] = []
    if wipe_data:
        db_p = resolve_user_db_path(deleted["db_filename"])
        # Safety check: ensure file is inside DATA_DIR
        try:
            db_p.resolve().relative_to(DATA_DIR.resolve())
        except ValueError:
            raise HTTPException(400, "Refusing to delete file outside data directory.")

        # Remove any uploaded Polyglot .bin opening books referenced by this user's DB
        if db_p.exists():
            try:
                conn = sqlite3.connect(f"file:{db_p}?mode=ro", uri=True, timeout=5.0)
                tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                if "opening_books" in tables:
                    for (fpath,) in conn.execute("SELECT path FROM opening_books").fetchall():
                        bp = Path(fpath)
                        if bp.exists() and bp.is_file():
                            try:
                                bp.resolve().relative_to(BOOKS_DIR.resolve())
                                bp.unlink()
                                wiped_files.append(bp.name)
                            except Exception:
                                pass
                conn.close()
            except Exception:
                pass

        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{db_p}{suffix}")
            try:
                if p.exists():
                    p.unlink()
                    wiped_files.append(p.name)
            except OSError:
                pass

    return {
        "ok": True,
        "deleted_username": deleted["username"],
        "wiped_data": wipe_data,
        "wiped_files": wiped_files,
    }
