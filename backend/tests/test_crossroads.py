import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import chess

from app.analysis.crossroads import crossroads_move, drill_score, save_bait_drill
from app.db.database import CURRENT_DB_PATH, db_write, init_db
from app.services.opening_book import compute_practical_opening_scores


class CrossroadsTests(unittest.TestCase):
    def setUp(self):
        self.lure = {"uci": "e2e4", "san": "e4", "prob": 0.45}
        self.position = {
            "game_id": "test", "game_url": "", "ply": 0, "move_number": 1, "color": "white",
            "fen": chess.STARTING_FEN, "fen_key": "test", "opening_family": "Test",
            "maia_top": [self.lure], "voc": 8, "only_move_gap": 6, "best_human_prob": .1,
            "uci": "d2d4", "san": "d4", "sf_best_uci": "d2d4", "sf_best_san": "d4",
        }

    def test_threshold_and_agreement(self):
        p = self.position
        self.assertEqual(crossroads_move(p), self.lure)
        self.assertIsNone(crossroads_move(dict(p, voc=7.99)))
        self.assertIsNone(crossroads_move(dict(p, sf_best_uci="e2e4")))
        self.assertIsNone(crossroads_move(dict(p, maia_top=[], maia_top_json="invalid")))
        p["maia_top_json"] = json.dumps(p.pop("maia_top"))
        self.assertEqual(crossroads_move(p), self.lure)
        self.assertGreater(drill_score(p, self.lure), 0)
        self.assertEqual(drill_score(dict(p, only_move_gap=1), self.lure), 0)

    def test_repeat_extraction_preserves_reviews(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.db"
            init_db(path)
            with db_write(path) as conn:
                conn.execute("""INSERT INTO games(id, source, white, black, result, played_at, pgn, created_at)
                                VALUES('test', 'pgn', 'White', 'Black', '*', 1, '', 1)""")
                self.assertTrue(save_bait_drill(conn, self.position, self.lure, 1))
                conn.execute("UPDATE training_cards SET reps=2")
                self.assertFalse(save_bait_drill(conn, self.position, self.lure, 2))
                card = conn.execute("SELECT * FROM training_cards").fetchone()
                self.assertEqual(card["reps"], 2)
                self.assertNotIn("d4", card["plan_note"])
                self.assertEqual(card["played_uci"], "e2e4")

    @patch("app.services.opening_book.StockfishService.get")
    @patch("app.services.opening_book.Maia3Service.get")
    def test_scoring_uses_independent_histories_and_best_defense_for_tail(self, maia, sf):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.db"
            init_db(path)
            token = CURRENT_DB_PATH.set(path)
            self.addCleanup(CURRENT_DB_PATH.reset, token)
            maia.return_value.analyze_game_positions.return_value = [{}, {
                "top_moves": [{"uci": "e7e5", "prob": .6}], "all_probs": {"e7e5": .6}
            }]
            sf.return_value.analyze_ply.return_value = {
                "sf_best_win": 55, "sf_best_move": "c7c5", "sf_best_cp": 50,
                "move_win": {"e7e5": 45, "c7c5": 55},
            }
            result = compute_practical_opening_scores(chess.STARTING_FEN, ["d2d4", "e2e4"])
            self.assertEqual(len(result["scores"]), 2)
            for row in result["scores"]:
                self.assertEqual(row["practical_win_pct"], 51)  # .6 * 55 + .4 * 45
                self.assertEqual(row["opp_lure"]["cost_pct"], 10)
            calls = maia.return_value.analyze_game_positions.call_args_list
            self.assertEqual(len(calls), 2)
            for call in calls:
                root, child = call.args[0]
                self.assertEqual(root.fen(), chess.STARTING_FEN)
                self.assertEqual(child.turn, chess.BLACK)
