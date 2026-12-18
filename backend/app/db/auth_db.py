from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from app.config import AUTH_DB_PATH, DATA_DIR, DB_PATH, USERS_DB_DIR

_AUTH_LOCK = threading.RLock()
SESSION_COOKIE_NAME = "pavlov_session"
SESSION_TTL_SEC = 30 * 24 * 3600  # 30 days
USERNAME_RE = re.compile(r"^[a-z0-9_.-]{3,32}$")

AUTH_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
    db_filename TEXT NOT NULL UNIQUE,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL DEFAULT 0
);

-- Play authorization belongs to the account, outside downloadable game databases.
CREATE TABLE IF NOT EXISTS lichess_play (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    access_token TEXT NOT NULL,
    game_id TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS invite_links (
    token TEXT PRIMARY KEY,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    label TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
    max_uses INTEGER NOT NULL DEFAULT 1,
    uses_count INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'bug',
    message TEXT NOT NULL,
    page TEXT NOT NULL DEFAULT '',
    context_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved')),
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback_reports(created_at DESC);
"""


def _connect_auth() -> sqlite3.Connection:
    AUTH_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(AUTH_DB_PATH), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def auth_read() -> Iterator[sqlite3.Connection]:
    conn = _connect_auth()
    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def auth_write() -> Iterator[sqlite3.Connection]:
    with _AUTH_LOCK:
        conn = _connect_auth()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def init_auth_db() -> None:
    USERS_DB_DIR.mkdir(parents=True, exist_ok=True)
    with auth_write() as conn:
        conn.executescript(AUTH_SCHEMA_SQL)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        alg, salt_hex, dk_hex = stored.split("$", 2)
        if alg != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=len(expected))
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def resolve_user_db_path(db_filename: str) -> Path:
    if db_filename == "caissa.db":
        return DB_PATH
    return (DATA_DIR / db_filename).resolve()


def normalize_username(raw: str) -> str:
    return raw.strip().lower()


def validate_username(username: str) -> str | None:
    if not USERNAME_RE.match(username):
        return "Username must be 3–32 characters (letters, numbers, ., _, -)."
    return None


def validate_password(password: str) -> str | None:
    if len(password) < 8:
        return "Password must be at least 8 characters."
    if len(password) > 128:
        return "Password is too long."
    return None


def count_users() -> int:
    with auth_read() as conn:
        return int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0])


def create_initial_admin(username: str, display_name: str, password: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    uname = normalize_username(username)
    dname = display_name.strip() or uname
    pw_hash = hash_password(password)
    with auth_write() as conn:
        cnt = int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0])
        if cnt > 0:
            raise ValueError("Admin account already exists.")
        cur = conn.execute(
            """
            INSERT INTO users(username, display_name, password_hash, role, db_filename, is_active, created_at, last_login_at)
            VALUES (?, ?, ?, 'admin', 'caissa.db', 1, ?, ?)
            """,
            (uname, dname, pw_hash, now_ms, now_ms),
        )
        uid = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    return dict(row)


def authenticate_user(username: str, password: str) -> dict[str, Any] | None:
    uname = normalize_username(username)
    with auth_read() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ? AND is_active = 1", (uname,)).fetchone()
    if not row or not verify_password(password, row["password_hash"]):
        return None
    now_ms = int(time.time() * 1000)
    with auth_write() as conn:
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_ms, row["id"]))
    return dict(row)


def create_session(user_id: int) -> str:
    raw = secrets.token_urlsafe(32)
    now_ms = int(time.time() * 1000)
    exp_ms = now_ms + SESSION_TTL_SEC * 1000
    with auth_write() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now_ms,))
        conn.execute(
            "INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (_hash_token(raw), user_id, exp_ms, now_ms),
        )
    return raw


def get_user_by_session(raw_token: str | None) -> dict[str, Any] | None:
    if not raw_token:
        return None
    now_ms = int(time.time() * 1000)
    with auth_read() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.role, u.db_filename, u.is_active, u.created_at, u.last_login_at, lp.game_id AS live_game
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN lichess_play lp ON lp.user_id = u.id
            WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
            """,
            (_hash_token(raw_token), now_ms),
        ).fetchone()
    return dict(row) if row else None


def delete_session(raw_token: str | None) -> None:
    if not raw_token:
        return
    with auth_write() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_hash_token(raw_token),))


def create_invite(
    created_by: int,
    label: str = "",
    max_uses: int = 1,
    expires_days: int | None = 14,
    role: str = "user",
) -> dict[str, Any]:
    token = secrets.token_urlsafe(20)
    now_ms = int(time.time() * 1000)
    exp_ms = (now_ms + int(expires_days) * 86400 * 1000) if (expires_days and expires_days > 0) else None
    max_u = max(1, min(100, int(max_uses or 1)))
    clean_role = "admin" if (role or "").strip().lower() == "admin" else "user"
    with auth_write() as conn:
        conn.execute(
            """
            INSERT INTO invite_links(token, created_by, label, role, max_uses, uses_count, expires_at, revoked, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?)
            """,
            (token, created_by, label.strip()[:80], clean_role, max_u, exp_ms, now_ms),
        )
        row = conn.execute("SELECT * FROM invite_links WHERE token = ?", (token,)).fetchone()
    return dict(row)


def get_invite_status(token: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    with auth_read() as conn:
        row = conn.execute("SELECT * FROM invite_links WHERE token = ?", (token.strip(),)).fetchone()
    if not row:
        return {"valid": False, "reason": "Invite link not found."}
    inv = dict(row)
    if inv["revoked"]:
        return {"valid": False, "reason": "This invite link has been revoked."}
    if inv["expires_at"] is not None and inv["expires_at"] < now_ms:
        return {"valid": False, "reason": "This invite link has expired."}
    remaining = inv["max_uses"] - inv["uses_count"]
    if remaining <= 0:
        return {"valid": False, "reason": "This invite link has already been used."}
    return {
        "valid": True,
        "label": inv["label"],
        "remaining_uses": remaining,
        "expires_at": inv["expires_at"],
    }


def register_with_invite(invite_token: str, username: str, display_name: str, password: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    uname = normalize_username(username)
    dname = display_name.strip() or uname
    pw_hash = hash_password(password)

    with auth_write() as conn:
        inv = conn.execute("SELECT * FROM invite_links WHERE token = ?", (invite_token.strip(),)).fetchone()
        if not inv:
            raise ValueError("Invalid invite link.")
        if inv["revoked"]:
            raise ValueError("This invite link has been revoked.")
        if inv["expires_at"] is not None and inv["expires_at"] < now_ms:
            raise ValueError("This invite link has expired.")
        if inv["uses_count"] >= inv["max_uses"]:
            raise ValueError("This invite link has already been used.")

        exists = conn.execute("SELECT 1 FROM users WHERE username = ?", (uname,)).fetchone()
        if exists:
            raise ValueError("That username is already taken.")

        # Reserve unique per-user SQLite DB filename
        temp_name = f"users/user_{secrets.token_hex(8)}.db"
        cur = conn.execute(
            """
            INSERT INTO users(username, display_name, password_hash, role, db_filename, is_active, created_at, last_login_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (uname, dname, pw_hash, inv["role"], temp_name, now_ms, now_ms),
        )
        uid = int(cur.lastrowid)
        final_name = f"users/user_{uid}.db"
        conn.execute("UPDATE users SET db_filename = ? WHERE id = ?", (final_name, uid))
        conn.execute("UPDATE invite_links SET uses_count = uses_count + 1 WHERE token = ?", (invite_token.strip(),))
        user_row = dict(conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone())

    return user_row


def list_invites_and_users() -> dict[str, Any]:
    with auth_read() as conn:
        invites = [dict(r) for r in conn.execute("SELECT * FROM invite_links ORDER BY created_at DESC").fetchall()]
        users = [
            dict(r)
            for r in conn.execute(
                "SELECT id, username, display_name, role, db_filename, is_active, created_at, last_login_at FROM users ORDER BY id ASC"
            ).fetchall()
        ]
    return {"invites": invites, "users": users}


def revoke_invite(token: str, permanent: bool = False) -> None:
    with auth_write() as conn:
        if permanent:
            conn.execute("DELETE FROM invite_links WHERE token = ?", (token,))
        else:
            conn.execute("UPDATE invite_links SET revoked = 1 WHERE token = ?", (token,))


def get_active_session_counts() -> dict[int, int]:
    now_ms = int(time.time() * 1000)
    with auth_read() as conn:
        rows = conn.execute(
            "SELECT user_id, COUNT(*) AS cnt FROM sessions WHERE expires_at > ? GROUP BY user_id",
            (now_ms,),
        ).fetchall()
    return {int(r["user_id"]): int(r["cnt"]) for r in rows}


def create_user_direct(
    username: str,
    display_name: str,
    password: str,
    role: str = "user",
) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    uname = normalize_username(username)
    dname = display_name.strip() or uname
    clean_role = "admin" if (role or "").strip().lower() == "admin" else "user"
    pw_hash = hash_password(password)
    with auth_write() as conn:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (uname,)).fetchone():
            raise ValueError("That username is already taken.")
        temp_name = f"users/user_{secrets.token_hex(8)}.db"
        cur = conn.execute(
            """
            INSERT INTO users(username, display_name, password_hash, role, db_filename, is_active, created_at, last_login_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, 0)
            """,
            (uname, dname, pw_hash, clean_role, temp_name, now_ms),
        )
        uid = int(cur.lastrowid)
        final_name = f"users/user_{uid}.db"
        conn.execute("UPDATE users SET db_filename = ? WHERE id = ?", (final_name, uid))
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    return dict(row)


def set_user_active(user_id: int, active: bool) -> None:
    with auth_write() as conn:
        conn.execute("UPDATE users SET is_active = ? WHERE id = ? AND role != 'admin'", (1 if active else 0, user_id))
        if not active:
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))


def update_user_admin(
    user_id: int,
    actor_id: int,
    display_name: str | None = None,
    role: str | None = None,
    is_active: bool | None = None,
) -> dict[str, Any]:
    with auth_write() as conn:
        target = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not target:
            raise ValueError("User not found.")

        next_name = target["display_name"] if display_name is None else (display_name.strip() or target["username"])
        next_role = target["role"]
        if role is not None:
            r_norm = role.strip().lower()
            if r_norm not in ("admin", "user"):
                raise ValueError("Role must be 'admin' or 'user'.")
            if user_id == actor_id and r_norm != "admin":
                raise ValueError("You cannot demote your own admin account.")
            next_role = r_norm

        next_active = int(target["is_active"])
        if is_active is not None:
            if user_id == actor_id and not is_active:
                raise ValueError("You cannot disable your own account.")
            next_active = 1 if is_active else 0

        # Ensure at least one active admin always remains
        if target["role"] == "admin" and (next_role != "admin" or next_active == 0):
            other_admins = int(
                conn.execute(
                    "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
                    (user_id,),
                ).fetchone()[0]
            )
            if other_admins == 0:
                raise ValueError("Cannot demote or disable the last active admin.")

        conn.execute(
            "UPDATE users SET display_name = ?, role = ?, is_active = ? WHERE id = ?",
            (next_name[:64], next_role, next_active, user_id),
        )
        if next_active == 0:
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        row = conn.execute(
            "SELECT id, username, display_name, role, db_filename, is_active, created_at, last_login_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    return dict(row)


def reset_user_password(user_id: int, new_password: str) -> int:
    pw_hash = hash_password(new_password)
    with auth_write() as conn:
        cur = conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (pw_hash, user_id))
        if cur.rowcount == 0:
            raise ValueError("User not found.")
        scur = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        return int(scur.rowcount)


def revoke_user_sessions(user_id: int) -> int:
    with auth_write() as conn:
        cur = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        return int(cur.rowcount)


def delete_user_account(user_id: int, actor_id: int, delete_feedback: bool = False) -> dict[str, Any]:
    if user_id == actor_id:
        raise ValueError("You cannot delete your own account while signed in.")
    with auth_write() as conn:
        target = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not target:
            raise ValueError("User not found.")
        if target["role"] == "admin":
            other_admins = int(
                conn.execute(
                    "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
                    (user_id,),
                ).fetchone()[0]
            )
            if other_admins == 0:
                raise ValueError("Cannot delete the last active admin.")
        info = dict(target)
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        if delete_feedback:
            conn.execute("DELETE FROM feedback_reports WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return info


def get_user_full_by_id(user_id: int) -> dict[str, Any] | None:
    with auth_read() as conn:
        row = conn.execute(
            "SELECT id, username, display_name, role, db_filename, is_active, created_at, last_login_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    return dict(row) if row else None


def list_active_user_dbs() -> list[tuple[int, Path]]:
    try:
        with auth_read() as conn:
            rows = conn.execute("SELECT id, db_filename FROM users WHERE is_active = 1 ORDER BY id ASC").fetchall()
        if rows:
            return [(int(r["id"]), resolve_user_db_path(r["db_filename"])) for r in rows]
    except Exception:
        pass
    return [(0, DB_PATH)]


def get_user_by_id(user_id: int) -> dict[str, Any] | None:
    with auth_read() as conn:
        row = conn.execute(
            "SELECT id, username, display_name, role, is_active FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
    return dict(row) if row else None


def create_feedback_report(
    user_id: int,
    username: str,
    display_name: str,
    category: str,
    message: str,
    page: str = "",
    context_json: str = "{}",
) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    cat = category.strip().lower()
    if cat not in ("bug", "ui", "analysis", "idea", "other"):
        cat = "bug"
    with auth_write() as conn:
        cur = conn.execute(
            """
            INSERT INTO feedback_reports(user_id, username, display_name, category, message, page, context_json, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
            """,
            (user_id, username, display_name, cat, message.strip(), page.strip()[:120], context_json, now_ms),
        )
        fid = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM feedback_reports WHERE id = ?", (fid,)).fetchone()
    return dict(row)


def list_feedback_reports(limit: int = 100) -> list[dict[str, Any]]:
    with auth_read() as conn:
        rows = conn.execute(
            "SELECT * FROM feedback_reports ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT ?",
            (max(1, min(500, limit)),),
        ).fetchall()
    return [dict(r) for r in rows]


def update_feedback_status(feedback_id: int, status: str) -> None:
    st = "resolved" if status == "resolved" else "open"
    with auth_write() as conn:
        conn.execute("UPDATE feedback_reports SET status = ? WHERE id = ?", (st, feedback_id))


def delete_feedback_report(feedback_id: int) -> None:
    with auth_write() as conn:
        conn.execute("DELETE FROM feedback_reports WHERE id = ?", (feedback_id,))
