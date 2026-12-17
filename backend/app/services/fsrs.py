from __future__ import annotations

import json
import math
import random
import time
from datetime import datetime, timezone
from typing import Any

from app.analysis.transient_filter import classify_review_transient
from app.db.database import DEFAULT_BANDIT, DEFAULT_SENSORY_BANDIT, db_read, db_write

# FSRS-4.5 default weights (Ye et al., KDD 2022 / open-spaced-repetition)
W = [
    0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031,
    1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755,
]
FACTOR = 19.0 / 81.0
DECAY = -0.5


def retrievability(elapsed_days: float, stability: float) -> float:
    if stability <= 0.0:
        return 0.0
    return math.pow(1.0 + FACTOR * max(0.0, elapsed_days) / stability, DECAY)


def next_interval_days(stability: float, target_retention: float = 0.88) -> float:
    """FSRS interval targeting ~88% retention (matching Wilson's ~85% optimal learning rate!)."""
    if stability <= 0.0:
        return 0.01
    ivl = (stability / FACTOR) * (math.pow(target_retention, 1.0 / DECAY) - 1.0)
    return max(0.05, min(365.0, ivl))


def fsrs_step(
    state: str,
    stability: float,
    difficulty: float,
    reps: int,
    lapses: int,
    last_review_at: int,
    rating: int,  # 1=Again, 2=Hard, 3=Good, 4=Easy
    fan_count: int = 1,
    is_cold_probe: bool = True,
    now_ms: int | None = None,
) -> dict[str, Any]:
    """
    DAG-aware FSRS-4.5 step:
      - Incorporates Anderson (1974) Fan Effect difficulty prior on high-fan branching nodes
      - Discounts stability gain slightly if recalled via serial path-chaining instead of cold probe
    """
    now_ms = now_ms or int(time.time() * 1000)
    elapsed_days = max(0.0, (now_ms - last_review_at) / 86400000.0) if last_review_at > 0 else 0.0
    fan_penalty = min(1.2, 0.22 * max(0, fan_count - 1))

    if state == "new" or reps == 0 or stability <= 0.0:
        init_s = W[max(0, min(3, rating - 1))]
        init_d = max(1.0, min(10.0, W[4] - math.exp(W[5] * (rating - 1)) + 1.0 + fan_penalty))
        if rating == 1:
            new_state = "learning"
            due_ms = now_ms + 3 * 60 * 1000  # 3 min re-test
            lapses += 1
        elif rating == 2:
            new_state = "learning"
            due_ms = now_ms + 12 * 60 * 1000
        else:
            new_state = "review"
            ivl = next_interval_days(init_s)
            due_ms = now_ms + int(ivl * 86400000)
        return {
            "state": new_state,
            "stability": round(init_s, 3),
            "difficulty": round(init_d, 3),
            "reps": reps + 1,
            "lapses": lapses,
            "due_at": due_ms,
            "elapsed_days": elapsed_days,
        }

    r = retrievability(elapsed_days, stability)
    # Mean-reversion difficulty update
    d0_good = W[4] - math.exp(W[5] * 2) + 1.0
    new_d = difficulty - W[6] * (rating - 3)
    new_d = W[7] * d0_good + (1.0 - W[7]) * new_d
    new_d = max(1.0, min(10.0, new_d))

    if rating == 1:
        # Forgetting stability
        new_s = W[11] * math.pow(new_d, -W[12]) * (math.pow(stability + 1.0, W[13]) - 1.0) * math.exp(W[14] * (1.0 - r))
        new_s = max(0.2, min(stability, new_s))
        return {
            "state": "relearning",
            "stability": round(new_s, 3),
            "difficulty": round(new_d, 3),
            "reps": reps + 1,
            "lapses": lapses + 1,
            "due_at": now_ms + 5 * 60 * 1000,
            "elapsed_days": elapsed_days,
        }

    # Prevent same-hour review cramming from inflating stability artificially
    if state == "review" and elapsed_days < 0.05:
        return {
            "state": "review",
            "stability": round(stability, 3),
            "difficulty": round(new_d, 3),
            "reps": reps + 1,
            "lapses": lapses,
            "due_at": max(now_ms + int(next_interval_days(stability) * 86400000), now_ms + 3600000),
            "elapsed_days": elapsed_days,
        }

    hard_pen = W[15] if rating == 2 else 1.0
    easy_bon = W[16] if rating == 4 else 1.0
    cold_mult = 1.0 if is_cold_probe else 0.72  # Discount serial-chaining primed recall!

    s_inc = (
        math.exp(W[8])
        * (11.0 - new_d)
        * math.pow(stability, -W[9])
        * (math.exp(W[10] * (1.0 - r)) - 1.0)
        * hard_pen
        * easy_bon
        * cold_mult
    )
    new_s = max(stability + (0.1 if elapsed_days >= 0.05 else 0.0), stability * (1.0 + s_inc))
    ivl = next_interval_days(new_s)
    return {
        "state": "review",
        "stability": round(new_s, 3),
        "difficulty": round(new_d, 3),
        "reps": reps + 1,
        "lapses": lapses,
        "due_at": now_ms + int(ivl * 86400000),
        "elapsed_days": elapsed_days,
    }


def _decay_beta_toward_prior(
    bandit_dict: dict[str, dict[str, Any]],
    gamma: float = 0.96,
    prior_a: float = 2.0,
    prior_b: float = 1.0,
) -> None:
    """
    Non-stationary Discounted Thompson Sampling (Raj & Kalyani 2017):
    Gently shrinks older evidence above the Beta(2, 1) prior so neither the Framing Bandit
    nor the Sensory UX Bandit ever locks in or overtrains on a single transient mood/session!
    """
    for st in bandit_dict.values():
        a = float(st.get("alpha", prior_a))
        b = float(st.get("beta", prior_b))
        st["alpha"] = round(prior_a + gamma * max(0.0, a - prior_a), 3)
        st["beta"] = round(prior_b + gamma * max(0.0, b - prior_b), 3)


def _load_sensory_bandit(profile: dict[str, Any]) -> dict[str, dict[str, Any]]:
    raw = json.loads(profile.get("sensory_bandit_json") or "{}")
    merged: dict[str, dict[str, Any]] = {}
    for k, default_arm in DEFAULT_SENSORY_BANDIT.items():
        st = dict(default_arm)
        if k in raw and isinstance(raw[k], dict):
            st.update(raw[k])
        merged[k] = st
    return merged


def _select_sensory_policy(
    card: dict[str, Any],
    profile: dict[str, Any],
    scaffolding: str,
    rolling_acc: float,
    is_cold_probe: bool,
) -> dict[str, Any]:
    """
    Joint Sensory-Pedagogical Co-Optimization Policy:
    Selects the visual + audible reward profile (arm) and continuous neuro-sensory
    parameters (intensity, pitch_step, error_softness, particle_budget, anticipation_glow)
    co-optimized with FSRS state, Wilson 85% flow, latency velocity, and Reward Prediction Error (RPE).
    """
    s_bandit = _load_sensory_bandit(profile)
    policy_mode = profile.get("sensory_policy") or "auto"
    intensity_cap = max(0.25, min(1.0, float(profile.get("sensory_intensity_cap") or 0.9)))
    combo = max(0, int(profile.get("session_combo") or 0))
    mode = profile.get("motivation_mode") or "achiever"

    latencies = [x for x in json.loads(profile.get("recent_latencies_json") or "[]") if 0 < x <= 45000]
    inter_trials = [x for x in json.loads(profile.get("recent_inter_trial_json") or "[]") if 0 < x <= 35000]
    med_lat = sorted(latencies)[len(latencies) // 2] if latencies else 5500
    med_inter = sorted(inter_trials)[len(inter_trials) // 2] if inter_trials else 3200
    recent_inter_rising = len(inter_trials) >= 4 and (sum(inter_trials[-2:]) / 2.0) > (med_inter * 1.35 + 800)

    difficulty = float(card.get("difficulty") or 5.0)
    lapses = int(card.get("lapses") or 0)
    priority = float(card.get("priority_score") or 50.0)

    # Contextual state modifiers co-optimized with pedagogical telemetry
    ctx_bonus: dict[str, float] = {k: 0.0 for k in DEFAULT_SENSORY_BANDIT}
    reasons: list[str] = []

    if mode == "zen":
        ctx_bonus["tactile_zen"] += 0.25
        reasons.append("Zen focus persona")
    if rolling_acc < 0.76 or lapses >= 2:
        ctx_bonus["affirmative_glow"] += 0.16
        reasons.append("rough streak cushion")
    if med_lat > 10500 or recent_inter_rising:
        ctx_bonus["crisp_kinetic"] += 0.12
        ctx_bonus["harmonic_combo"] += 0.09
        reasons.append("sluggish tempo re-engagement")
    elif med_lat < 3200 and rolling_acc < 0.82:
        ctx_bonus["tactile_zen"] += 0.14
        reasons.append("fast-impulsive pacing brake")
    elif combo >= 2 and rolling_acc >= 0.80:
        ctx_bonus["harmonic_combo"] += 0.10
        reasons.append(f"flow momentum ×{combo}")

    # Anti-habituation novelty boost if one arm dominates while inter-trial speed slows
    total_trials = sum(int(st.get("trials", 0)) for st in s_bandit.values())
    novelty_triggered = False
    if total_trials >= 6 and recent_inter_rising:
        for k, st in s_bandit.items():
            share = int(st.get("trials", 0)) / max(1, total_trials)
            if share < 0.20:
                ctx_bonus[k] += 0.10
                novelty_triggered = True
        if novelty_triggered:
            reasons.append("anti-habituation exploration")

    if policy_mode in s_bandit:
        chosen_arm = policy_mode
        reasons = [f"user-pinned {s_bandit[chosen_arm]['label']}"]
    else:
        best_arm = "harmonic_combo"
        best_score = -1.0
        for arm_k, st in s_bandit.items():
            sample = random.betavariate(max(0.5, float(st["alpha"])), max(0.5, float(st["beta"])))
            score = sample + ctx_bonus.get(arm_k, 0.0)
            if score > best_score:
                best_score = score
                best_arm = arm_k
        chosen_arm = best_arm

    # Continuous Reward Prediction Error (RPE) scaling:
    # Hard blindspots / lapsed lines earn a richer sensory bloom; trivial reps stay understated!
    rpe_surprise = max(
        0.0,
        min(
            1.0,
            ((difficulty - 3.5) / 6.5) * 0.55
            + min(1.0, lapses * 0.28) * 0.25
            + (0.20 if is_cold_probe else 0.05),
        ),
    )
    raw_intensity = 0.38 + 0.36 * rpe_surprise + 0.045 * min(combo, 6)
    if chosen_arm == "tactile_zen":
        raw_intensity = min(raw_intensity, 0.58)
    intensity = round(max(0.25, min(intensity_cap, raw_intensity)), 2)

    error_softness = round(
        max(
            0.20,
            min(
                1.0,
                0.35
                + (0.35 if rolling_acc < 0.80 else 0.0)
                + (0.25 if chosen_arm == "affirmative_glow" else 0.0)
                + (0.15 if lapses >= 2 else 0.0),
            ),
        ),
        2,
    )

    particle_base = {
        "tactile_zen": 0,
        "affirmative_glow": 6,
        "harmonic_combo": 8,
        "crisp_kinetic": 10,
    }.get(chosen_arm, 6)
    particle_budget = 0 if particle_base == 0 else max(4, int(round(particle_base * intensity)))

    anticipation_glow = (scaffolding == "guided") or (priority >= 72.0 and chosen_arm != "tactile_zen")
    arm_meta = s_bandit[chosen_arm]
    posterior_pct = round(float(arm_meta["alpha"]) / max(0.01, float(arm_meta["alpha"]) + float(arm_meta["beta"])) * 100.0, 0)

    reason_str = (
        f"{arm_meta['label']} ({int(intensity * 100)}% intensity, RPE {rpe_surprise:.2f})"
        + (f" · {' + '.join(reasons[:2])}" if reasons else f" · Thompson posterior {int(posterior_pct)}%")
    )

    return {
        "arm": chosen_arm,
        "label": arm_meta["label"],
        "tagline": arm_meta.get("tagline", ""),
        "policy_mode": policy_mode,
        "intensity": intensity,
        "rpe_surprise": round(rpe_surprise, 2),
        "combo_step": min(6, combo),
        "error_softness": error_softness,
        "particle_budget": particle_budget,
        "anticipation_glow": anticipation_glow,
        "posterior_pct": int(posterior_pct),
        "reason": reason_str,
    }


def select_adaptive_pedagogy(card: dict[str, Any], profile: dict[str, Any]) -> dict[str, Any]:
    """
    Seconds + Hours + Days Adaptive Teaching Policy:
      1. Expertise-Reversal Worked-Example Fading (Kalyuga et al. 2003; Salden et al. 2010):
         - New / struggling -> 'guided' (show schema plan + origin piece highlight available)
         - Developing -> 'faded' (short conceptual cue; attempt first!)
         - Automated (stability >= 7d) -> 'retrieval' (pure clean board, zero clutter!)
      2. Wilson's 85% Optimal Learning Rate Override (rolling last-12 accuracy):
         - Rolling acc < 72% -> temporarily bump scaffolding UP one tier to protect Flow!
         - Rolling acc > 92% -> bump scaffolding DOWN to pure retrieval + cold-entry probe!
      3. Thompson-Sampling Framing Bandit (Clément 2015 / Williams 2016):
         - Samples Beta(alpha, beta) across 4 pedagogical framings:
           'plan' (Template Plan), 'refutation' (Counterfactual "Why Not?"),
           'anchor' (Personal Game Anchor), 'socratic' (Minimal Prompt)
    """
    recent = json.loads(profile.get("recent_outcomes_json") or "[]")
    rolling_acc = (sum(recent) / len(recent)) if len(recent) >= 4 else 0.84

    reps = int(card.get("reps") or 0)
    stab = float(card.get("stability") or 0.0)
    lapses = int(card.get("lapses") or 0)

    # Base scaffolding from Expertise Reversal
    if reps == 0 or (lapses >= 2 and stab < 2.0):
        scaffolding = "guided"
    elif stab < 7.0:
        scaffolding = "faded"
    else:
        scaffolding = "retrieval"

    # Seconds-loop 85% Rule dynamic override
    flow_adjustment = "steady"
    if rolling_acc < 0.72 and scaffolding != "guided":
        scaffolding = "guided" if scaffolding == "faded" else "faded"
        flow_adjustment = "boosted_scaffolding_for_flow"
    elif rolling_acc > 0.92 and scaffolding != "retrieval" and reps >= 1:
        scaffolding = "retrieval"
        flow_adjustment = "faded_for_desirable_difficulty"

    # Cold-entry probe vs. path-context replay (prevents serial-chaining illusion!)
    is_cold_probe = (card["card_type"] == "puzzle") or (reps >= 2 and stab >= 2.0) or (rolling_acc > 0.90)

    # Thompson-Sampling over framing arms (filtered to arms that have content on this card)
    bandit = json.loads(profile.get("bandit_json") or json.dumps(DEFAULT_BANDIT))
    available = ["plan", "socratic"]
    if card.get("refutation_note"):
        available.append("refutation")
    if card.get("game_anchor_note"):
        available.append("anchor")

    best_arm = "plan"
    best_sample = -1.0
    for arm in available:
        st = bandit.get(arm, {"alpha": 2.0, "beta": 1.0})
        sample = random.betavariate(max(0.5, float(st["alpha"])), max(0.5, float(st["beta"])))
        if sample > best_sample:
            best_sample = sample
            best_arm = arm

    # Refutations and game history can name the solution before the first attempt.
    if "resist_the_bait" in card.get("motifs", []):
        best_arm = "plan"

    framing_text = ""
    if scaffolding != "retrieval":
        if best_arm == "plan":
            framing_text = card.get("plan_note") or ""
        elif best_arm == "refutation":
            framing_text = card.get("refutation_note") or card.get("plan_note") or ""
        elif best_arm == "anchor":
            framing_text = card.get("game_anchor_note") or card.get("plan_note") or ""
        else:
            framing_text = "Find the strongest move — check threats, piece activity, and pawn breaks first."

    sensory = _select_sensory_policy(card, profile, scaffolding, rolling_acc, is_cold_probe)

    return {
        "scaffolding_level": scaffolding,
        "framing_arm": best_arm,
        "framing_label": bandit.get(best_arm, {}).get("label", best_arm),
        "framing_text": framing_text,
        "is_cold_probe": is_cold_probe,
        "show_origin_hint": scaffolding == "guided",
        "rolling_accuracy_pct": round(rolling_acc * 100.0, 1),
        "flow_adjustment": flow_adjustment,
        "sensory": sensory,
    }


def record_card_review(
    card_id: str,
    correct: bool,
    rating: int,
    response_ms: int,
    confidence: str,
    framing_arm: str,
    scaffolding_level: str,
    is_cold_probe: bool,
    sensory_arm: str = "harmonic_combo",
    sensory_intensity: float = 0.65,
    inter_trial_ms: int = 0,
    hints_used: int = 0,
    revealed: bool = False,
    away_ms: int = 0,
    was_afk: bool = False,
) -> dict[str, Any]:
    """
    Processes a review and updates ALL THREE adaptation timescales (Seconds / Hours / Days):
      - Updates DAG-aware FSRS-4.5 DSR state + FIRe upward implicit credit on parent opening node
      - Updates Seconds rolling-12 accuracy window (85% rule) + Hypercorrection / Affirmation feedback
      - Updates Thompson-Sampling Framing Bandit (3x reward weight on delayed >=1 day recall!)
      - Updates Forgiving Weekly Cadence + Streak Shield + Mastery-Gated XP
    """
    now_ms = int(time.time() * 1000)
    today = datetime.fromtimestamp(now_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")

    with db_write() as conn:
        card_row = conn.execute("SELECT * FROM training_cards WHERE id = ?", (card_id,)).fetchone()
        if not card_row:
            raise ValueError(f"Card {card_id} not found")
        card = dict(card_row)

        prof_row = conn.execute("SELECT * FROM learner_profile WHERE id = 1").fetchone()
        prof = dict(prof_row)

        # Detect early Practice-Ahead cramming (review card not due yet!)
        is_practice_ahead = (
            int(card.get("reps") or 0) > 0
            and card.get("state") == "review"
            and int(card.get("due_at") or 0) > now_ms + 15 * 60 * 1000
        )
        practice_ahead_locked = is_practice_ahead and rating >= 2

        # 1. FSRS-4.5 step (lock stability/due_at when passing a non-due Practice-Ahead card!)
        if practice_ahead_locked:
            elapsed_days = max(0.0, (now_ms - int(card.get("last_review_at") or 0)) / 86400000.0) if card.get("last_review_at") else 0.0
            fs = {
                "state": card["state"],
                "stability": round(float(card["stability"]), 3),
                "difficulty": round(float(card["difficulty"]), 3),
                "reps": int(card["reps"]),
                "lapses": int(card["lapses"]),
                "due_at": int(card["due_at"]),
                "elapsed_days": elapsed_days,
            }
        else:
            fs = fsrs_step(
                state=card["state"],
                stability=card["stability"],
                difficulty=card["difficulty"],
                reps=card["reps"],
                lapses=card["lapses"],
                last_review_at=card["last_review_at"],
                rating=rating,
                fan_count=card.get("fan_count", 1),
                is_cold_probe=is_cold_probe,
                now_ms=now_ms,
            )
            conn.execute(
                """
                UPDATE training_cards
                SET state = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?,
                    last_review_at = ?, due_at = ?,
                    last_cold_probe_at = CASE WHEN ? THEN ? ELSE last_cold_probe_at END
                WHERE id = ?
                """,
                (
                    fs["state"], fs["stability"], fs["difficulty"], fs["reps"], fs["lapses"],
                    now_ms, fs["due_at"], 1 if is_cold_probe else 0, now_ms, card_id,
                ),
            )

        # 2. FIRe-style Upward Implicit Credit (Skycak 2023) on parent opening node —
        # NEVER fire on early cramming or same-session rapid repeats (prevents 1.12^N stability runaway!)
        parent_credited = False
        eligible_for_fire = (
            not practice_ahead_locked
            and (int(card.get("reps") or 0) == 0 or fs["elapsed_days"] >= 0.25)
        )
        if correct and eligible_for_fire and card["card_type"] == "opening" and card.get("parent_fen_key"):
            p_row = conn.execute(
                "SELECT id, stability, due_at, last_review_at FROM training_cards WHERE card_type='opening' AND fen_key=? AND repertoire_id=?",
                (card["parent_fen_key"], card["repertoire_id"]),
            ).fetchone()
            parent_stale = not p_row["last_review_at"] or (now_ms - int(p_row["last_review_at"])) >= 6 * 3600 * 1000 if p_row else False
            if p_row and p_row["stability"] > 0 and parent_stale:
                boosted_s = round(p_row["stability"] * 1.12, 3)
                boosted_due = max(p_row["due_at"], now_ms + int(next_interval_days(boosted_s) * 86400000 * 0.5))
                conn.execute(
                    "UPDATE training_cards SET stability = ?, due_at = ?, last_review_at = ? WHERE id = ?",
                    (boosted_s, boosted_due, now_ms, p_row["id"]),
                )
                parent_credited = True

        # 3. Transient AFK Guard + Hypercorrection & Low-Confidence Affirmation Detection
        afk_flags = classify_review_transient(response_ms, away_ms, inter_trial_ms, was_afk)
        response_afk = afk_flags["response_afk"]
        inter_trial_afk = afk_flags["inter_trial_afk"]

        fast_confident_err = (not correct) and (not response_afk) and (confidence == "sure" or (0 < response_ms <= 4200))
        hesitant_correct = correct and (confidence == "guess" or (not response_afk and response_ms >= 11000))

        # 4. Update rolling-12 accuracy, bandits, combo & XP ONLY on genuine due reviews
        # (Passing a non-due Practice-Ahead card never inflates streak, XP, or bandit posteriors!)
        recent = json.loads(prof.get("recent_outcomes_json") or "[]")
        bandit = json.loads(prof.get("bandit_json") or json.dumps(DEFAULT_BANDIT))
        s_bandit = _load_sensory_bandit(prof)
        if sensory_arm not in s_bandit:
            sensory_arm = "harmonic_combo"

        if practice_ahead_locked:
            rolling_acc = sum(recent) / len(recent) if recent else 0.85
            is_delayed = False
            is_breakthrough = False
            engage_score = 0.72
            new_combo = int(prof.get("session_combo") or 0)
            xp_gain = 0
            new_xp = int(prof.get("mastery_xp") or 0)
        else:
            recent.append(1 if correct else 0)
            recent = recent[-12:]
            rolling_acc = sum(recent) / len(recent)

            # 5. Update Non-Stationary Discounted Framing Bandit (3x weight on true delayed recall >= 1 day!)
            _decay_beta_toward_prior(bandit, gamma=0.96)
            arm_st = bandit.get(framing_arm, {"alpha": 2.0, "beta": 1.0, "label": framing_arm, "trials": 0, "wins": 0})
            is_delayed = fs["elapsed_days"] >= 0.8
            weight = 3.0 if is_delayed else (0.5 if response_afk else 1.0)
            arm_st["trials"] = int(arm_st.get("trials", 0)) + 1
            if correct:
                arm_st["alpha"] = round(float(arm_st["alpha"]) + weight, 3)
                arm_st["wins"] = int(arm_st.get("wins", 0)) + 1
            else:
                arm_st["beta"] = round(float(arm_st["beta"]) + weight, 3)
            bandit[framing_arm] = arm_st

            # 5b. Co-Optimized Non-Stationary Sensory Reward Bandit (AFK-immune!)
            _decay_beta_toward_prior(s_bandit, gamma=0.96)

            # Sweet-spot focus signal: if AFK/tab-switched occurred, stay neutral (0.72) rather than punishing!
            if revealed:
                r_focus = 0.20
            elif response_afk or response_ms <= 0:
                r_focus = 0.72
            elif 1600 <= response_ms <= 18000:
                r_focus = 1.0
            elif response_ms < 1600:
                r_focus = 0.82 if correct else 0.15
            else:
                r_focus = max(0.50, 1.0 - (response_ms - 18000) / 60000.0)
            r_focus = max(0.05, r_focus - 0.10 * min(3, max(0, hints_used)))

            # Crisp inter-trial initiation velocity — AFK/session breaks are neutral, NEVER a penalty!
            if inter_trial_ms > 0 and not inter_trial_afk:
                if inter_trial_ms <= 3500:
                    r_continue = 1.0
                elif inter_trial_ms <= 9000:
                    r_continue = 0.82
                elif inter_trial_ms <= 22000:
                    r_continue = 0.58
                else:
                    r_continue = 0.40
            else:
                r_continue = 0.72

            is_breakthrough = correct and (hesitant_correct or float(card.get("difficulty") or 5.0) >= 6.4 or int(card.get("lapses") or 0) >= 1)
            r_acc = 1.0 if correct else (0.35 if fast_confident_err else 0.18)
            engage_score = round(
                max(0.05, min(1.0, 0.45 * r_focus + 0.35 * r_acc + 0.20 * r_continue + (0.08 if is_breakthrough else 0.0))),
                3,
            )

            # Downweight AFK-interrupted trials (0.25x) so coffee breaks / phone calls never overtrain UX preferences;
            # Anchor 2.5x on true delayed recall so UX rewards stay aligned with chess memory!
            s_weight = 2.5 if is_delayed else (0.25 if response_afk else 1.0)
            s_st = s_bandit[sensory_arm]
            prev_trials = int(s_st.get("trials", 0))
            if not response_afk:
                s_st["trials"] = prev_trials + 1
            s_st["alpha"] = round(float(s_st["alpha"]) + s_weight * engage_score, 3)
            s_st["beta"] = round(float(s_st["beta"]) + s_weight * (1.0 - engage_score), 3)
            if correct and not response_afk:
                s_st["wins"] = int(s_st.get("wins", 0)) + 1
            if not response_afk:
                s_st["avg_engage"] = round(
                    (float(s_st.get("avg_engage", 0.65)) * min(prev_trials, 15) + engage_score) / (min(prev_trials, 15) + 1),
                    3,
                )
            if inter_trial_ms > 0 and not inter_trial_afk:
                prev_it = float(s_st.get("avg_inter_trial_ms", 0) or inter_trial_ms)
                s_st["avg_inter_trial_ms"] = int(round((prev_it * min(prev_trials, 12) + inter_trial_ms) / (min(prev_trials, 12) + 1)))
            s_bandit[sensory_arm] = s_st

            # Next-step RL continuation credit to PREVIOUS card's sensory arm ONLY on active non-AFK continuation!
            prev_log = conn.execute(
                "SELECT sensory_arm, reviewed_at FROM review_logs ORDER BY id DESC LIMIT 1"
            ).fetchone()
            session_stale = bool(prev_log and (now_ms - prev_log["reviewed_at"]) > 30 * 60 * 1000)
            if prev_log and inter_trial_ms > 0 and not inter_trial_afk and (now_ms - prev_log["reviewed_at"]) <= 180000:
                prev_arm = prev_log["sensory_arm"]
                if prev_arm in s_bandit:
                    s_bandit[prev_arm]["alpha"] = round(float(s_bandit[prev_arm]["alpha"]) + 0.35 * r_continue, 3)
                    s_bandit[prev_arm]["beta"] = round(float(s_bandit[prev_arm]["beta"]) + 0.35 * (1.0 - r_continue), 3)

            # Update rolling latency, inter-trial velocity (AFK-quarantined!), and session combo
            prev_combo = 0 if session_stale else int(prof.get("session_combo") or 0)
            if correct and not revealed and hints_used == 0:
                new_combo = prev_combo + 1
            elif correct:
                new_combo = max(1, prev_combo)
            else:
                new_combo = 0

            recent_lat = [x for x in json.loads(prof.get("recent_latencies_json") or "[]") if 0 < x <= 45000]
            if 0 < response_ms <= 45000 and not response_afk:
                recent_lat.append(response_ms)
                recent_lat = recent_lat[-12:]
            recent_it = [x for x in json.loads(prof.get("recent_inter_trial_json") or "[]") if 0 < x <= 35000]
            if 0 < inter_trial_ms <= 35000 and not inter_trial_afk:
                recent_it.append(inter_trial_ms)
                recent_it = recent_it[-12:]

            # 6. Forgiving Weekly Cadence + Mastery-Gated XP (no farming trivial <1s clicks!)
            active_days = json.loads(prof.get("active_days_json") or "[]")
            if today not in active_days:
                active_days.append(today)
                active_days = active_days[-30:]
            xp_gain = 0
            if correct and response_ms >= 900:
                xp_gain = 25 if is_delayed else (18 if is_cold_probe else 12)
            elif fast_confident_err:
                xp_gain = 5  # Effort & hypercorrection credit!
            new_xp = int(prof.get("mastery_xp") or 0) + xp_gain

            conn.execute(
                """
                UPDATE learner_profile
                SET bandit_json = ?, sensory_bandit_json = ?, recent_outcomes_json = ?,
                    recent_latencies_json = ?, recent_inter_trial_json = ?, session_combo = ?,
                    active_days_json = ?, mastery_xp = ?, updated_at = ?
                WHERE id = 1
                """,
                (
                    json.dumps(bandit), json.dumps(s_bandit), json.dumps(recent),
                    json.dumps(recent_lat), json.dumps(recent_it), new_combo,
                    json.dumps(active_days), new_xp, now_ms,
                ),
            )

            # 7. Log review & emit timescale adaptation events!
            conn.execute(
                """
                INSERT INTO review_logs(
                    card_id, card_type, rating, correct, response_ms, confidence,
                    framing_arm, scaffolding_level, is_cold_probe, hypercorrection,
                    sensory_arm, sensory_intensity, inter_trial_ms, engagement_score,
                    hints_used, revealed, combo_before, away_ms, was_afk, reviewed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    card_id, card["card_type"], rating, 1 if correct else 0, response_ms,
                    confidence, framing_arm, scaffolding_level, 1 if is_cold_probe else 0,
                    1 if fast_confident_err else 0, sensory_arm, sensory_intensity,
                    inter_trial_ms, engage_score, hints_used, 1 if revealed else 0,
                    prev_combo, away_ms, 1 if (response_afk or inter_trial_afk) else 0, now_ms,
                ),
            )

            if response_afk or inter_trial_afk:
                conn.execute(
                    "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('seconds', 'afk_transient_quarantined', ?, ?, ?)",
                    (
                        f"AFK/break detected ({max(away_ms, inter_trial_ms)//1000}s away) — quarantined timing & downweighted bandit update to prevent overtraining.",
                        json.dumps({"away_ms": away_ms, "inter_trial_ms": inter_trial_ms, "response_ms": response_ms}),
                        now_ms,
                    ),
                )
            elif is_breakthrough:
                conn.execute(
                    "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('seconds', 'sensory_breakthrough_bloom', ?, ?, ?)",
                    (
                        f"Breakthrough solve on {card['title']} — amplified '{s_bandit[sensory_arm]['label']}' reward (engage {int(engage_score*100)}%).",
                        json.dumps({"sensory_arm": sensory_arm, "engage_score": engage_score, "combo": new_combo}),
                        now_ms,
                    ),
                )
            elif fast_confident_err:
                conn.execute(
                    "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('seconds', 'hypercorrection_trigger', ?, ?, ?)",
                    (f"Fast confident error on {card['title']} — triggered refutation repair & error-softness cushion.", json.dumps({"card_id": card_id, "response_ms": response_ms, "sensory_arm": sensory_arm}), now_ms),
                )
            elif len(recent) >= 6 and rolling_acc < 0.72:
                conn.execute(
                    "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('seconds', 'flow_acc_below_85', ?, ?, ?)",
                    (f"Rolling accuracy dipped to {rolling_acc*100:.0f}% (<85% target) — stepped up guided scaffolding & Affirmative Glow cushion.", json.dumps({"rolling_acc": round(rolling_acc, 3)}), now_ms),
                )
            elif is_delayed:
                conn.execute(
                    "INSERT INTO adaptation_events(timescale, trigger_metric, action_taken, detail_json, created_at) VALUES('days', 'delayed_recall_bandit_update', ?, ?, ?)",
                    (f"True delayed recall ({fs['elapsed_days']:.1f}d) {'succeeded' if correct else 'lapsed'} under '{framing_arm}' + '{sensory_arm}' (co-optimized update).", json.dumps({"arm": framing_arm, "sensory_arm": sensory_arm, "correct": correct}), now_ms),
                )

            # 8. Upsert longitudinal daily_snapshots row (days timescale)
            day_str = time.strftime("%Y-%m-%d", time.gmtime(now_ms / 1000.0))
            day_start_ms = int(time.mktime(time.strptime(day_str, "%Y-%m-%d")) * 1000)
            day_end_ms = day_start_ms + 86400 * 1000
            day_rev = conn.execute(
                "SELECT COUNT(*) n, AVG(correct) acc FROM review_logs WHERE reviewed_at >= ? AND reviewed_at < ?",
                (day_start_ms, day_end_ms),
            ).fetchone()
            reviews_done = int(day_rev["n"] or 0)
            drill_acc = round(float(day_rev["acc"] or 0.0) * 100.0, 1)

            elo_row = conn.execute(
                """
                SELECT CASE WHEN focus_color = 'white' THEN white_elo ELSE black_elo END AS elo
                FROM games WHERE source != 'master' AND speed IN ('rapid', 'classical')
                ORDER BY played_at DESC LIMIT 1
                """
            ).fetchone()
            if not elo_row:
                elo_row = conn.execute(
                    "SELECT CASE WHEN focus_color = 'white' THEN white_elo ELSE black_elo END AS elo FROM games WHERE source != 'master' ORDER BY played_at DESC LIMIT 1"
                ).fetchone()
            rapid_elo = int(elo_row["elo"]) if (elo_row and elo_row["elo"]) else 0

            games_analyzed = int(
                conn.execute(
                    "SELECT COUNT(*) FROM games WHERE source != 'master' AND analysis_status = 'done'"
                ).fetchone()[0]
                or 0
            )
            bs_row = conn.execute(
                """
                SELECT AVG(CASE WHEN mistake_type = 'personal_blindspot' THEN 1.0 ELSE 0.0 END) AS rate
                FROM game_positions WHERE is_focus = 1
                """
            ).fetchone()
            blindspot_rate = round(float(bs_row["rate"] or 0.0) * 100.0, 2)

            del_row = conn.execute(
                """
                SELECT AVG(correct) AS ret FROM review_logs
                WHERE card_id IN (SELECT id FROM training_cards WHERE reps >= 2)
                """
            ).fetchone()
            delayed_ret = round(float(del_row["ret"] or 0.0) * 100.0, 1)

            best_framing = max(
                bandit.items(),
                key=lambda kv: float(kv[1]["alpha"]) / max(0.01, float(kv[1]["alpha"]) + float(kv[1]["beta"])),
            )[0]
            transfer_score = round(max(0.0, min(100.0, delayed_ret * 0.6 + (100.0 - blindspot_rate * 4.0) * 0.4)), 1)

            conn.execute(
                """
                INSERT INTO daily_snapshots(
                    day, rapid_elo, blindspot_rate, drill_accuracy, delayed_retention,
                    reviews_done, games_analyzed, best_framing_arm, transfer_score, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(day) DO UPDATE SET
                    rapid_elo = excluded.rapid_elo,
                    blindspot_rate = excluded.blindspot_rate,
                    drill_accuracy = excluded.drill_accuracy,
                    delayed_retention = excluded.delayed_retention,
                    reviews_done = excluded.reviews_done,
                    games_analyzed = excluded.games_analyzed,
                    best_framing_arm = excluded.best_framing_arm,
                    transfer_score = excluded.transfer_score,
                    created_at = excluded.created_at
                """,
                (
                    day_str, rapid_elo, blindspot_rate, drill_acc, delayed_ret,
                    reviews_done, games_analyzed, best_framing, transfer_score, now_ms,
                ),
            )

    feedback_mode = "hypercorrection" if fast_confident_err else ("affirmation" if hesitant_correct else ("mastered" if correct else "retry"))
    best_sensory = max(s_bandit.items(), key=lambda kv: kv[1]["alpha"] / max(0.01, kv[1]["alpha"] + kv[1]["beta"]))[0]
    return {
        "card_id": card_id,
        "fsrs": fs,
        "practice_ahead_locked": practice_ahead_locked,
        "parent_fire_credited": parent_credited,
        "feedback_mode": feedback_mode,
        "xp_gain": xp_gain,
        "mastery_xp": new_xp,
        "rolling_accuracy_pct": round(rolling_acc * 100.0, 1),
        "is_delayed_bandit_update": is_delayed,
        "sensory_feedback": {
            "sensory_arm": sensory_arm,
            "engagement_score": engage_score,
            "is_breakthrough": is_breakthrough,
            "afk_quarantined": response_afk or inter_trial_afk,
            "session_combo": new_combo,
            "best_sensory_arm": best_sensory,
            "best_sensory_label": s_bandit[best_sensory]["label"],
            "arm_posterior_pct": round(
                float(s_bandit[sensory_arm]["alpha"]) / max(0.01, float(s_bandit[sensory_arm]["alpha"]) + float(s_bandit[sensory_arm]["beta"])) * 100.0,
                1,
            ),
        },
    }
