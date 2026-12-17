import json
import unittest

from app.analysis.coach import piece_comparison
from app.api.games import _read_summary


class CoachBriefTests(unittest.TestCase):
    def setUp(self):
        self.moment = {"ply": 35, "move_number": 18, "pieces": [
            {"piece": "Q", "square": "e2", "dynamic_surplus_cp": -142},
            {"piece": "n", "square": "f6", "dynamic_surplus_cp": 554},
        ]}

    def test_saved_game_uses_plain_language(self):
        summary = {
            "coach_brief": {"source": "deterministic_grounded", "headline": "Old brief"},
            "piece_shap": self.moment, "mean_acc": 89, "focus_result": "win",
            "standout_moves": [{"ply": 37, "kind": "peer_outperformer", "label": "Peer Outperformer",
                                "move": "19...Rxf4", "symbol": "!!"}],
        }
        brief = _read_summary(json.dumps(summary))["coach_brief"]
        self.assertIn("19...Rxf4!!", brief["headline"])
        self.assertEqual(brief["links"]["headline"]["ply"], 37)
        self.assertEqual(brief["links"]["strengths.0"]["kind"], "standout")
        self.assertEqual(brief["links"]["improvements.0"], {"kind": "pieces", "ply": 35, "label": "move 18"})
        self.assertNotIn("Peer Outperformer", str(brief))
        self.assertIn("On move 18, Black’s knight on f6 was exceptionally strong (+5.54 pawns), "
                      "while White’s queen on e2 was much weaker than usual (−1.42 pawns).",
                      brief["improvements"])
        self.assertIn(brief["improvements"][0], brief["takeaways"])

    def test_no_exaggeration_or_self_comparison(self):
        self.moment["pieces"][1]["dynamic_surplus_cp"] = 12
        self.assertNotIn("knight", piece_comparison(self.moment))
        self.moment["pieces"].pop()
        self.assertEqual(piece_comparison(self.moment).count("queen"), 1)
        self.moment["pieces"][0]["dynamic_surplus_cp"] = -5
        self.assertEqual(piece_comparison(self.moment), "")
        self.assertEqual(piece_comparison(None), "")

    def test_links_stay_aligned_when_piece_note_replaces_a_tip(self):
        data = {
            "coach_brief": {"source": "deterministic_grounded"},
            "piece_shap": self.moment,
            "personal_blindspots": [{"ply": 19, "best": "c5", "move": "10.c6", "delta_win": 20}],
            "drift_windows": [{"start_ply": 20, "start_move": 11, "end_move": 16, "start_win": 64, "end_win": 48}],
            "repertoire_deviation": {"move_number": 2, "ply": 3, "book_san": "c5", "played_san": "e5"},
        }
        brief = _read_summary(json.dumps(data))["coach_brief"]
        for index, kind in enumerate(["blindspot", "drift", "pieces"]):
            target = brief["links"][f"improvements.{index}"]
            self.assertEqual(target["kind"], kind)
            self.assertIn(target["label"], brief["improvements"][index])

    def test_preserve_custom_coach_notes(self):
        data = {"coach_brief": {"source": "llm:custom", "headline": "Saved note"}}
        self.assertEqual(_read_summary(json.dumps(data)), data)
