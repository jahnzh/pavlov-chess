from __future__ import annotations

import json
import time
from collections import Counter
from typing import Any

from app.db.database import db_read, db_write

RARITY_POINTS = {
    "common": 25,
    "rare": 50,
    "epic": 100,
    "mythic": 200,
}

COLLECTOR_RANKS = [
    (0, "Club Apprentice"),
    (200, "Pattern Seeker"),
    (500, "Sharp Tactician"),
    (900, "Positional Strategist"),
    (1350, "Candidate Master"),
    (1800, "International Master"),
    (2200, "Grandmaster Collector"),
]

# 18 skill-, grit-, clock-, and memory-grounded collectible achievements
ACHIEVEMENT_CATALOG: list[dict[str, Any]] = [
    # --- Grit & Mindset ---
    {
        "id": "never_say_die",
        "title": "Phoenix Rising",
        "description": "Save a win or draw after dropping to ≤20% Win without resigning.",
        "category": "grit",
        "rarity": "rare",
        "icon": "flame",
        "target": 1,
    },
    {
        "id": "comeback_artist",
        "title": "Unhinged Grit",
        "description": "Rescue 5 lost positions (≤20% Win → win or draw) through sheer resilience.",
        "category": "grit",
        "rarity": "epic",
        "icon": "shield",
        "target": 5,
    },
    {
        "id": "giant_slayer",
        "title": "Giant Slayer",
        "description": "Defeat an opponent rated at least +50 Elo above you in a full game.",
        "category": "grit",
        "rarity": "rare",
        "icon": "swords",
        "target": 1,
    },
    {
        "id": "david_vs_goliath",
        "title": "Titan Toppler",
        "description": "Defeat an opponent rated at least +100 Elo above you in a full game.",
        "category": "grit",
        "rarity": "mythic",
        "icon": "crown",
        "target": 1,
    },
    # --- Beyond-Stockfish Mastery ---
    {
        "id": "needle_threader",
        "title": "Needle Threader",
        "description": "Find 5 Clutch Only-Moves where every alternative drops ≥11% Win.",
        "category": "mastery",
        "rarity": "rare",
        "icon": "crosshair",
        "target": 5,
    },
    {
        "id": "master_mind",
        "title": "Master Instinct",
        "description": "Play 15 genuine Master Instinct moves that beat peers and align with 2500+ players.",
        "category": "mastery",
        "rarity": "epic",
        "icon": "sparkles",
        "target": 15,
    },
    {
        "id": "quiet_assassin",
        "title": "Silent Assassin",
        "description": "Find 15 subtle Quiet or Retreating Gems missed by ≥65% of peers.",
        "category": "mastery",
        "rarity": "rare",
        "icon": "feather",
        "target": 15,
    },
    {
        "id": "peer_crusher",
        "title": "Above Your Rating",
        "description": "Land 25 Peer Outperformer moves where peers at your rating average big errors.",
        "category": "mastery",
        "rarity": "epic",
        "icon": "trending",
        "target": 25,
    },
    {
        "id": "trap_architect",
        "title": "Trap Architect",
        "description": "Play 10 sound Pressure Setter moves posing ≥12% practical traps for opponents.",
        "category": "mastery",
        "rarity": "rare",
        "icon": "zap",
        "target": 10,
    },
    {
        "id": "laser_focus",
        "title": "Surgical Precision",
        "description": "Finish an analyzed game (≥20 moves) with ≥90% accuracy.",
        "category": "mastery",
        "rarity": "epic",
        "icon": "target",
        "target": 1,
    },
    {
        "id": "iron_streak",
        "title": "Untouchable Flow",
        "description": "Play a 15-move Precision Streak (≤2.5% Win loss each) in a single game.",
        "category": "mastery",
        "rarity": "rare",
        "icon": "activity",
        "target": 15,
    },
    # --- Clock Discipline & Composure ---
    {
        "id": "deep_thinker",
        "title": "Patience Pays Off",
        "description": "Convert 5 Deep-Think Payoffs — pausing ≥9s on high-VOC pivots and nailing the best move.",
        "category": "clock",
        "rarity": "common",
        "icon": "clock",
        "target": 5,
    },
    {
        "id": "ice_in_veins",
        "title": "Nerves of Steel",
        "description": "Play 5 ice-cold defensive resources under heavy human-unequal pressure.",
        "category": "clock",
        "rarity": "epic",
        "icon": "snowflake",
        "target": 5,
    },
    {
        "id": "zero_blindspot_game",
        "title": "Spotless Mind",
        "description": "Complete a full analyzed game (≥15 of your moves) with zero Personal Blindspots.",
        "category": "clock",
        "rarity": "mythic",
        "icon": "gem",
        "target": 1,
    },
    # --- Training, Memory & Archive ---
    {
        "id": "first_review",
        "title": "Neural Spark",
        "description": "Save 10 spaced-repetition FSRS reviews to build lasting board memory.",
        "category": "training",
        "rarity": "common",
        "icon": "brain",
        "target": 10,
    },
    {
        "id": "memory_forger",
        "title": "Memory Forger",
        "description": "Save 100 spaced-repetition FSRS reviews in your local training archive.",
        "category": "training",
        "rarity": "rare",
        "icon": "layers",
        "target": 100,
    },
    {
        "id": "card_master",
        "title": "Pattern Lock-In",
        "description": "Graduate 10 personal puzzles or opening lines to Mastered (FSRS stability ≥5 days).",
        "category": "training",
        "rarity": "epic",
        "icon": "award",
        "target": 10,
    },
    {
        "id": "clean_sweep",
        "title": "Grandmaster Archive",
        "description": "Sync 500+ games and deeply analyze 15+ games with Stockfish 19 + Maia-3.",
        "category": "training",
        "rarity": "rare",
        "icon": "database",
        "target": 15,
    },
    # --- Long-Term Stretch Trophies ---
    {
        "id": "immortal_accuracy",
        "title": "Immortal Game",
        "description": "Play a full analyzed game (≥25 moves) at ≥95% overall accuracy.",
        "category": "mastery",
        "rarity": "mythic",
        "icon": "crown",
        "target": 1,
    },
    {
        "id": "clutch_legend",
        "title": "Tightrope Legend",
        "description": "Find 50 Clutch Only-Moves across your deeply analyzed games.",
        "category": "mastery",
        "rarity": "mythic",
        "icon": "crosshair",
        "target": 50,
    },
    {
        "id": "clock_sage",
        "title": "Chronomancer",
        "description": "Convert 25 Deep-Think Payoffs — turning patient clock investment into optimal moves.",
        "category": "clock",
        "rarity": "epic",
        "icon": "clock",
        "target": 25,
    },
    {
        "id": "grand_forger",
        "title": "Iron Memory",
        "description": "Complete 500 FSRS spaced-repetition reviews saved to your local archive.",
        "category": "training",
        "rarity": "epic",
        "icon": "layers",
        "target": 500,
    },
    {
        "id": "vault_keeper",
        "title": "Repertoire Vault",
        "description": "Graduate 30 personal puzzles or opening lines to Mastered (FSRS stability ≥5 days).",
        "category": "training",
        "rarity": "mythic",
        "icon": "gem",
        "target": 30,
    },
    {
        "id": "weekly_devotion",
        "title": "Steady Cadence",
        "description": "Train across 7 distinct calendar days to lock in long-term delayed recall.",
        "category": "training",
        "rarity": "rare",
        "icon": "flame",
        "target": 7,
    },
]


def _rank_for_points(pts: int) -> tuple[str, str | None, int | None]:
    rank_title = COLLECTOR_RANKS[0][1]
    next_title = None
    next_pts = None
    for idx, (thresh, title) in enumerate(COLLECTOR_RANKS):
        if pts >= thresh:
            rank_title = title
            if idx + 1 < len(COLLECTOR_RANKS):
                next_pts, next_title = COLLECTOR_RANKS[idx + 1]
            else:
                next_pts, next_title = None, None
    return rank_title, next_title, next_pts


def evaluate_achievements() -> dict[str, Any]:
    """
    Evaluate all 18 achievements live against SQLite games, positions, and FSRS reviews,
    persisting any newly earned trophies into `user_achievements` with evidence & timestamp!
    """
    now_ms = int(time.time() * 1000)

    with db_read() as conn:
        existing_rows = {
            r["id"]: dict(r)
            for r in conn.execute("SELECT * FROM user_achievements").fetchall()
        }
        all_games = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, white, black, white_elo, black_elo, focus_color, focus_result,
                       plies_count, analysis_status, summary_json, opening_family, played_at
                FROM games
                WHERE source != 'master'
                ORDER BY played_at DESC
                """
            ).fetchall()
        ]
        rev_count = conn.execute("SELECT COUNT(*) FROM review_logs").fetchone()[0]
        mastered_cards = conn.execute("SELECT COUNT(*) FROM training_cards WHERE stability >= 5.0").fetchone()[0]
        prof_row = conn.execute("SELECT active_days_json FROM learner_profile WHERE id = 1").fetchone()
        active_days_cnt = len(json.loads(prof_row["active_days_json"] or "[]")) if prof_row else 0
        pos_motifs = conn.execute(
            """
            SELECT gp.game_id, gp.move_number, gp.color, gp.san, gp.motifs_json, g.white, g.black, g.focus_color
            FROM game_positions gp
            JOIN games g ON g.id = gp.game_id
            WHERE g.source != 'master' AND g.analysis_status = 'done' AND gp.is_focus = 1
            """
        ).fetchall()

    # Aggregate real metrics + capture concrete best evidence (game_id + human note)
    motif_counts: Counter[str] = Counter()
    motif_sample: dict[str, tuple[str, str]] = {}
    for pr in pos_motifs:
        motifs = json.loads(pr["motifs_json"] or "[]")
        for m in motifs:
            motif_counts[m] += 1
            if m not in motif_sample:
                opp = pr["black"] if pr["focus_color"] == "white" else pr["white"]
                mv = f"{pr['move_number']}.{pr['san']}" if pr["color"] == "white" else f"{pr['move_number']}...{pr['san']}"
                motif_sample[m] = (pr["game_id"], f"{mv} vs {opp}")

    analyzed_games = [g for g in all_games if g["analysis_status"] == "done"]
    comeback_games: list[tuple[str, str]] = []
    precision_90_games: list[tuple[str, str]] = []
    precision_95_games: list[tuple[str, str]] = []
    zero_bs_games: list[tuple[str, str]] = []
    best_streak = 0
    best_streak_ev: tuple[str, str] = ("", "")

    for g in analyzed_games:
        summ = json.loads(g.get("summary_json") or "{}")
        opp = g["black"] if g["focus_color"] == "white" else g["white"]
        opp_elo = g["black_elo"] if g["focus_color"] == "white" else g["white_elo"]
        acc = float(summ.get("mean_acc") or 0.0)
        plies = int(g.get("plies_count") or 0)

        for pr in summ.get("game_praises") or []:
            if pr.get("kind") == "grit_comeback":
                comeback_games.append((g["id"], f"{g['focus_result'].title()} vs {opp} ({opp_elo})"))
                break

        if acc >= 90.0 and plies >= 40:
            precision_90_games.append((g["id"], f"{acc:.1f}% acc vs {opp} ({g['opening_family']})"))
        if acc >= 95.0 and plies >= 50:
            precision_95_games.append((g["id"], f"{acc:.1f}% acc vs {opp} ({g['opening_family']})"))

        if int(summ.get("personal_blindspots_count") or 0) == 0 and plies >= 30:
            zero_bs_games.append((g["id"], f"0 blindspots ({acc:.1f}%) vs {opp}"))

        st = int(summ.get("best_precision_streak") or 0)
        if st > best_streak:
            best_streak = st
            best_streak_ev = (g["id"], f"{st} accurate moves in a row vs {opp}")

    upset_50: list[tuple[int, str, str]] = []
    upset_100: list[tuple[int, str, str]] = []
    for g in all_games:
        if g["focus_result"] != "win" or int(g.get("plies_count") or 0) < 16:
            continue
        my_elo = int(g["white_elo"] if g["focus_color"] == "white" else g["black_elo"] or 0)
        opp_elo = int(g["black_elo"] if g["focus_color"] == "white" else g["white_elo"] or 0)
        opp = g["black"] if g["focus_color"] == "white" else g["white"]
        if "bot" in (opp or "").lower():
            continue
        diff = opp_elo - my_elo
        if my_elo > 0 and opp_elo > 0 and diff <= 400:
            if diff >= 50:
                upset_50.append((diff, g["id"], f"Beat {opp} ({opp_elo} vs {my_elo}, +{diff} Elo)"))
            if diff >= 100:
                upset_100.append((diff, g["id"], f"Beat {opp} ({opp_elo} vs {my_elo}, +{diff} Elo)"))
    upset_50.sort(reverse=True)
    upset_100.sort(reverse=True)

    # Map achievement id -> (current_val, evidence_game_id, evidence_text)
    measured: dict[str, tuple[int, str, str]] = {
        "never_say_die": (len(comeback_games), comeback_games[0][0] if comeback_games else "", comeback_games[0][1] if comeback_games else ""),
        "comeback_artist": (len(comeback_games), comeback_games[0][0] if comeback_games else "", comeback_games[0][1] if comeback_games else ""),
        "giant_slayer": (len(upset_50), upset_50[0][1] if upset_50 else "", upset_50[0][2] if upset_50 else ""),
        "david_vs_goliath": (len(upset_100), upset_100[0][1] if upset_100 else "", upset_100[0][2] if upset_100 else ""),
        "needle_threader": (motif_counts["clutch_only_move"], *(motif_sample.get("clutch_only_move", ("", "")))),
        "master_mind": (motif_counts["master_instinct"], *(motif_sample.get("master_instinct", ("", "")))),
        "quiet_assassin": (motif_counts["quiet_gem"], *(motif_sample.get("quiet_gem", ("", "")))),
        "peer_crusher": (motif_counts["peer_outperformer"], *(motif_sample.get("peer_outperformer", ("", "")))),
        "trap_architect": (motif_counts["pressure_setter"], *(motif_sample.get("pressure_setter", ("", "")))),
        "laser_focus": (len(precision_90_games), precision_90_games[0][0] if precision_90_games else "", precision_90_games[0][1] if precision_90_games else ""),
        "iron_streak": (best_streak, best_streak_ev[0], best_streak_ev[1]),
        "deep_thinker": (motif_counts["deep_think_payoff"], *(motif_sample.get("deep_think_payoff", ("", "")))),
        "ice_in_veins": (motif_counts["fortress_defense"], *(motif_sample.get("fortress_defense", ("", "")))),
        "zero_blindspot_game": (len(zero_bs_games), zero_bs_games[0][0] if zero_bs_games else "", zero_bs_games[0][1] if zero_bs_games else ""),
        "first_review": (int(rev_count), "", f"{rev_count} reviews saved in SQLite"),
        "memory_forger": (int(rev_count), "", f"{rev_count} lifetime FSRS reviews"),
        "card_master": (int(mastered_cards), "", f"{mastered_cards} cards at ≥5d FSRS stability"),
        "clean_sweep": (
            len(analyzed_games) if len(all_games) >= 500 else min(len(analyzed_games), 14),
            analyzed_games[0]["id"] if analyzed_games else "",
            f"{len(all_games)} synced · {len(analyzed_games)} analyzed",
        ),
        "immortal_accuracy": (
            len(precision_95_games),
            precision_95_games[0][0] if precision_95_games else "",
            precision_95_games[0][1] if precision_95_games else "",
        ),
        "clutch_legend": (motif_counts["clutch_only_move"], *(motif_sample.get("clutch_only_move", ("", "")))),
        "clock_sage": (motif_counts["deep_think_payoff"], *(motif_sample.get("deep_think_payoff", ("", "")))),
        "grand_forger": (int(rev_count), "", f"{rev_count} lifetime FSRS reviews"),
        "vault_keeper": (int(mastered_cards), "", f"{mastered_cards} mastered cards (≥5d stability)"),
        "weekly_devotion": (int(active_days_cnt), "", f"{active_days_cnt} active study days"),
    }

    newly_unlocked: list[dict[str, Any]] = []
    inserts: list[tuple[str, int, float, float, str, str]] = []
    items: list[dict[str, Any]] = []

    total_pts = 0
    max_pts = 0

    for spec in ACHIEVEMENT_CATALOG:
        aid = spec["id"]
        target = int(spec["target"])
        pts = RARITY_POINTS[spec["rarity"]]
        max_pts += pts
        cur_val, ev_gid, ev_txt = measured.get(aid, (0, "", ""))
        prev = existing_rows.get(aid)
        unlocked = prev is not None or cur_val >= target
        unlocked_at = int(prev["unlocked_at"]) if prev else (now_ms if cur_val >= target else None)
        seen = bool(prev["seen"]) if prev else False

        if prev is None and cur_val >= target:
            inserts.append((aid, now_ms, float(cur_val), float(target), ev_txt, ev_gid))

        if unlocked:
            total_pts += pts

        entry = {
            "id": aid,
            "title": spec["title"],
            "description": spec["description"],
            "category": spec["category"],
            "rarity": spec["rarity"],
            "points": pts,
            "icon": spec["icon"],
            "current": int(cur_val),
            "target": target,
            "pct": min(100, int(round(cur_val / max(1, target) * 100))),
            "unlocked": unlocked,
            "unlocked_at": unlocked_at,
            "seen": seen,
            "evidence_text": (prev.get("evidence_text") if prev and prev.get("evidence_text") else ev_txt) or "",
            "evidence_game_id": (prev.get("evidence_game_id") if prev and prev.get("evidence_game_id") else ev_gid) or "",
        }
        items.append(entry)
        if prev is None and cur_val >= target:
            newly_unlocked.append(entry)

    if inserts:
        with db_write() as conn:
            conn.executemany(
                """
                INSERT OR IGNORE INTO user_achievements(id, unlocked_at, progress_val, target_val, evidence_text, evidence_game_id, seen)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                """,
                inserts,
            )

    unlocked_count = sum(1 for x in items if x["unlocked"])
    unseen_count = sum(1 for x in items if x["unlocked"] and not x["seen"])
    rank_title, next_rank_title, next_rank_pts = _rank_for_points(total_pts)

    return {
        "achievements": items,
        "newly_unlocked": newly_unlocked,
        "summary": {
            "unlocked_count": unlocked_count,
            "total_count": len(items),
            "unseen_count": unseen_count,
            "points": total_pts,
            "max_points": max_pts,
            "rank_title": rank_title,
            "next_rank_title": next_rank_title,
            "next_rank_points": next_rank_pts,
        },
    }


def mark_achievements_seen() -> None:
    with db_write() as conn:
        conn.execute("UPDATE user_achievements SET seen = 1 WHERE seen = 0")
