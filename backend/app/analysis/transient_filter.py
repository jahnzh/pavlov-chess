from __future__ import annotations

import json
from typing import Any

TRANSIENT_STATUSES = {"aborted", "nostart", "abandon", "abandoned", "cheat"}


def parse_time_control_s(tc: str | None) -> tuple[float, float]:
    """Parse '10+0', '600+0', '3+2', etc. into (initial_seconds, increment_seconds)."""
    raw = (tc or "10+0").strip()
    parts = raw.split("+")
    try:
        base = float(parts[0])
        init_s = base * 60.0 if base <= 60.0 else base
        inc_s = float(parts[1]) if len(parts) > 1 else 0.0
        return max(30.0, init_s), max(0.0, inc_s)
    except Exception:
        return 600.0, 0.0


def is_afk_think_spike(think_s: float | None, init_s: float = 600.0) -> bool:
    """
    Detect a single-move AFK/distraction clock cliff so one 4-minute doorbell interruption
    never corrupts Tempo Contagion, VOC Meta-Reasoning, or Clock Decay regressions.
    """
    if think_s is None or think_s <= 0:
        return False
    # Classical (>25m) allows long deep thinks; cap rapid/blitz/bullet spikes at max(120s, 35% of base clock)
    if init_s >= 1500.0:
        return think_s > max(420.0, 0.40 * init_s)
    return think_s > max(120.0, 0.35 * init_s)


def classify_transient_game(game: dict[str, Any]) -> tuple[bool, str]:
    """
    Identify games dominated by transient real-life interruptions (AFK disconnect,
    abandonment, move-5 doorbell resign) so Opening Leak Radar, Resignation Autopsy,
    Tilt Check, and Puzzle Extraction never overtrain on non-chess noise!
    """
    status = str(game.get("status") or "").strip().lower()
    if status in TRANSIENT_STATUSES:
        return True, "abandoned_or_aborted"

    focus_res = str(game.get("focus_result") or "").strip().lower()
    plies = int(game.get("plies_count") or 0)
    init_s, _ = parse_time_control_s(game.get("time_control"))

    clks_raw = game.get("clocks_json")
    clks: list[int] = []
    if isinstance(clks_raw, list):
        clks = clks_raw
    elif isinstance(clks_raw, str) and clks_raw:
        try:
            clks = json.loads(clks_raw)
        except Exception:
            clks = []

    fc = str(game.get("focus_color") or "white").lower()
    my_col = 0 if fc == "white" else 1
    my_clks_s = [clks[i] / 100.0 for i in range(my_col, len(clks), 2)] if clks else []
    last_clk_s = my_clks_s[-1] if my_clks_s else None

    # 1. Early real-life interruption resign (before move 7 with plenty of clock left)
    if focus_res == "loss" and status == "resign" and 0 < plies < 14:
        if last_clk_s is None or last_clk_s >= 0.70 * init_s:
            return True, "early_resign_interruption"

    # 2. AFK timeout: lost on time while still holding a huge chunk of clock on last recorded move!
    if focus_res == "loss" and status == "outoftime":
        if 0 < plies < 16:
            return True, "afk_timeout"
        if last_clk_s is not None and last_clk_s >= max(120.0, 0.30 * init_s):
            return True, "afk_timeout"

    return False, ""


def classify_review_transient(
    response_ms: int,
    away_ms: int,
    inter_trial_ms: int,
    was_afk: bool,
) -> dict[str, bool]:
    """
    Determine whether a training card review contains AFK / tab-switch / session-gap noise
    so neither FSRS latency heuristics nor the Sensory/Framing bandits overtrain on breaks.
    Active in-focus chess calculation (up to 3 min) is NOT treated as AFK.
    """
    response_afk = bool(was_afk) or away_ms >= 15000 or response_ms > 180000
    inter_trial_afk = bool(was_afk) or away_ms >= 15000 or inter_trial_ms > 90000
    session_gap = inter_trial_ms > 180000  # > 3 minutes between reps
    return {
        "response_afk": response_afk,
        "inter_trial_afk": inter_trial_afk,
        "session_gap": session_gap,
    }
