import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient

from app.api import play
from app.db import auth_db, database
from app.main import app


class PlayTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.db = root / "games.db"
        self.enterContext(patch.multiple(auth_db, AUTH_DB_PATH=root / "auth.db", DATA_DIR=root))
        auth_db.init_auth_db()
        database.init_db(self.db)
        with auth_db.auth_write() as conn:
            conn.execute("""INSERT INTO users(username,display_name,password_hash,db_filename,created_at)
                            VALUES('tester','Tester','unused','games.db',1)""")
        self.web = TestClient(app, base_url="https://testserver", follow_redirects=False)
        self.addCleanup(self.web.close)
        self.web.headers["origin"] = "https://testserver"
        self.web.cookies.set(auth_db.SESSION_COOKIE_NAME, auth_db.create_session(1))
        self.enterContext(patch.object(play, "client", lambda token="": httpx.AsyncClient(
            base_url=play.HOST, transport=httpx.MockTransport(self.lichess))))
        self.wakeup = self.enterContext(patch.object(play.worker, "trigger_analysis_wakeup"))
        self.game = {"gameId": "abcd1234", "variant": {"key": "standard"},
                     "speed": "rapid", "compat": {"board": True}, "opponent": {"id": "friend"}}
        self.status = "started"
        self.playing = []
        self.path = "/api/play/game/abcd1234"

    def lichess(self, request):
        path = request.url.path
        if path == "/api/token":
            if request.method == "DELETE":
                return httpx.Response(204)
            self.assertIn(b"code_verifier=", request.content)
            return httpx.Response(200, json={"access_token": "mock-secret"})
        if path == "/api/account":
            return httpx.Response(200, json={"username": "Tester"})
        if path == "/api/account/playing":
            return httpx.Response(200, json={"nowPlaying": self.playing})
        if path == "/api/stream/event":
            return httpx.Response(200, text=play.packet({"type": "gameStart", "game": self.game}))
        if path == "/api/board/seek":
            self.assertIn(b"time=10", request.content)
            return httpx.Response(200, text="\n")
        if path == "/api/challenge/Friend":
            self.assertIn(b"clock.limit=300", request.content)
            return httpx.Response(200, text=play.packet({"id": "abcd1234"}))
        if path == "/api/board/game/stream/abcd1234":
            return httpx.Response(200, text=play.packet({"type": "gameState", "status": self.status}))
        if path == "/api/board/game/abcd1234/move/e2e4":
            return httpx.Response(200, json={"ok": True})
        if path == "/game/export/abcd1234":
            return httpx.Response(200, json={"id": "abcd1234", "players": {
                "white": {"user": {"id": "tester"}}, "black": {"user": {"id": "friend"}}},
                "variant": "standard", "status": self.status, "moves": "e4 e5", "winner": "black",
                "pgn": "1. e4 e5 0-1"})
        self.fail(path)

    def connect(self):
        url = self.web.post("/api/play/connect").json()["url"]
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query["scope"], ["board:play"])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        cb = "/api/play/callback?code=fake&state=" + query["state"][0]
        self.assertEqual(self.web.get(cb).headers["location"], "/#play/connected")
        self.assertEqual(self.web.get(cb).headers["location"], "/#play/expired")
        self.assertEqual(self.web.get("/api/play/status").json(), {"username": "Tester", "gameId": None})

    def test_seek_move_and_import(self):
        self.connect()
        res = self.web.post("/api/play/match", json={"clock": "10+0"})
        self.assertEqual(json.loads(res.text.splitlines()[-1]), {"gameId": "abcd1234"})
        self.assertEqual(self.web.post("/api/games/eval-fen").status_code, 409)
        self.assertEqual(self.web.get(self.path).json()["status"], "started")
        self.assertEqual(self.web.get("/api/play/game/other123").status_code, 409)
        action = self.path + "/action"
        self.assertEqual(self.web.post(action, json={"action": "move", "move": "bad"}).status_code, 422)
        self.assertTrue(self.web.post(action, json={"action": "move", "move": "e2e4"}).json()["ok"])
        self.assertEqual(self.web.post(self.path + "/finish").status_code, 409)
        self.wakeup.assert_not_called()
        self.status = "resign"
        self.assertEqual(self.web.post(self.path + "/finish").json(), {"id": "li_abcd1234"})
        self.wakeup.assert_called_once()
        self.assertEqual(self.web.post(self.path + "/finish").status_code, 409)
        with database.db_read(self.db) as conn:
            self.assertEqual(tuple(conn.execute("SELECT focus_color,plies_count,analysis_status FROM games").fetchone()),
                             ("white", 2, "pending"))
        self.assertIsNone(self.web.get("/api/play/status").json()["gameId"])

    def test_friend_abort_and_resume(self):
        self.connect()
        res = self.web.post("/api/play/match", json={"clock": "5+0", "opponent": "Friend"})
        self.assertIn("abcd1234", res.text)
        self.status = "aborted"
        self.assertEqual(self.web.get(self.path).json()["status"], "aborted")
        self.assertIsNone(self.web.get("/api/play/status").json()["gameId"])
        self.wakeup.assert_not_called()
        self.playing = [dict(self.game, gameId="other123", compat={"board": False}), self.game]
        self.assertEqual(self.web.post("/api/play/resume").json()["gameId"], "abcd1234")

    def test_review_settings_follow_the_player(self):
        other = self.db.with_name("other.db")
        database.init_db(other)
        token = database.CURRENT_DB_PATH.set(self.db)
        try:
            self.assertEqual(database.get_settings()["auto_analyze_enabled"], "true")
            database.update_settings({"auto_analyze_enabled": False})
            self.assertEqual(database.get_settings()["auto_analyze_enabled"], "false")
            self.assertEqual(database.get_settings(other)["auto_analyze_enabled"], "true")
        finally:
            database.CURRENT_DB_PATH.reset(token)
        self.connect()
        self.playing = [self.game]
        self.web.post("/api/play/resume")
        self.status = "resign"
        self.assertEqual(self.web.post(self.path + "/finish").json(), {"id": "li_abcd1234"})
        self.wakeup.assert_not_called()
        with database.db_read(self.db) as conn:
            self.assertEqual(conn.execute("SELECT analysis_status FROM games").fetchone()[0], "indexed")

    def test_permissions(self):
        self.assertEqual(self.web.post("/api/play/connect", headers={"origin": "https://other"}).status_code, 403)
        self.connect()
        self.assertEqual(self.web.post("/api/play/match", json={"clock": "3+2"}).status_code, 400)
        self.assertTrue(self.web.post("/api/play/disconnect").json()["ok"])
        self.assertEqual(self.web.post("/api/play/resume").status_code, 401)
