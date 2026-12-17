from __future__ import annotations

import json
from typing import Any

HIGHLIGHTS_VERSION = 2

POSITIVE_MOTIF_META: dict[str, dict[str, str]] = {
    "peer_outperformer": {
        "label": "Peer Outperformer",
        "symbol": "!!",
        "tone": "emerald",
    },
    "deep_think_payoff": {
        "label": "Deep-Think Payoff",
        "symbol": "!",
        "tone": "cyan",
    },
    "clutch_only_move": {
        "label": "Clutch Only-Move",
        "symbol": "!!",
        "tone": "emerald",
    },
    "master_instinct": {
        "label": "Master Instinct",
        "symbol": "!",
        "tone": "violet",
    },
    "pressure_setter": {
        "label": "Pressure Setter",
        "symbol": "!",
        "tone": "amber",
    },
    "quiet_gem": {
        "label": "Quiet / Retreating Gem",
        "symbol": "!",
        "tone": "sky",
    },
    "fortress_defense": {
        "label": "Nerves of Steel",
        "symbol": "!",
        "tone": "teal",
    },
}


def _parse_maia_top(r: dict[str, Any]) -> list[dict[str, Any]]:
    mt = r.get("maia_top")
    if isinstance(mt, list):
        return mt
    raw = r.get("maia_top_json")
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return parsed
        except Exception:
            pass
    return []


def detect_positive_signals_for_ply(r: dict[str, Any]) -> list[dict[str, Any]]:
    """
    Evaluate a single played move across 7 distinct Beyond-Stockfish positive metrics.
    Strict earned-praise gates prevent trivial/equal moves or #1 autopilot peer moves
    (like routine 15.O-O with VOC 0%) from being labeled 'Master Instinct' or 'Quiet Gem'.
    """
    ply = int(r.get("ply") or 0)
    if ply < 8:
        return []

    delta = float(r.get("delta_win") or 0.0)
    if delta > 3.2:
        return []

    san = str(r.get("san") or "")
    uci = str(r.get("uci") or "")
    played_p = float(r.get("played_human_prob") or 0.0)
    best_p = float(r.get("best_human_prob") or 0.0)
    exp_err = float(r.get("expected_human_err") or 0.0)
    res_err = float(r.get("residual_err") or 0.0)
    voc = float(r.get("voc") or 0.0)
    omg = float(r.get("only_move_gap") or 0.0)
    trap_v = float(r.get("trap_value") or 0.0)
    grad = float(r.get("skill_grad_played") or 0.0)
    think = r.get("think_time")
    skew = float(r.get("human_engine_skew") or 0.0)
    sf_win = float(r.get("sf_best_win") or 50.0)
    h_win = float(r.get("human_win_pct") or 50.0)
    is_quiet = bool(r.get("is_quiet_best"))
    direction = str(r.get("direction") or "forward")

    maia_top = _parse_maia_top(r)
    top1 = maia_top[0] if maia_top else None
    is_peer_top1 = bool(top1 and ((uci and top1.get("uci") == uci) or (san and top1.get("san") == san)))
    top1_san = str(top1.get("san") or "") if top1 else ""
    top1_pct = int(round(float(top1.get("prob") or 0.0) * 100)) if top1 else 0
    is_routine_castle = san in ("O-O", "O-O-O")

    # Don't praise trivial 86%+ autopilot recaptures unless deep calculation or trap was posed
    is_trivial = played_p >= 0.86 and best_p >= 0.86

    hits: list[dict[str, Any]] = []

    # 1. Peer Outperformer (nailed a position where Elo peers average big errors!)
    if not is_trivial and delta <= 2.5 and res_err <= -7.0 and exp_err >= 8.0 and played_p <= 0.72:
        hits.append({
            "kind": "peer_outperformer",
            "score": abs(res_err) * 1.45 + exp_err * 0.45,
            "metric": f"Residual {res_err:+.1f}% (peers lose {exp_err:.0f}%)",
            "reason": f"Peers at your rating lose {exp_err:.0f}% Win on average here — you nailed the exact move ({delta:.1f}% loss)!",
        })

    # 2. Deep-Think Payoff (rewarding great clock discipline on high-VOC pivots!)
    if delta <= 2.5 and voc >= 7.5 and think is not None and float(think) >= 9.0 and played_p <= 0.78:
        hits.append({
            "kind": "deep_think_payoff",
            "score": voc * 1.25 + min(20.0, float(think)) * 0.5,
            "metric": f"{float(think):.1f}s think · VOC {voc:.0f}%",
            "reason": f"Paused {float(think):.1f}s on a critical pivot (+{voc:.0f}% Win at stake) and found the optimal move!",
        })

    # 3. Clutch Only-Move (every alternative collapses by >=11% Win!)
    if not is_trivial and delta <= 2.5 and omg >= 11.0 and (played_p <= 0.72 or (omg >= 25.0 and played_p <= 0.85)):
        hits.append({
            "kind": "clutch_only_move",
            "score": omg * 1.25 + (1.0 - played_p) * 14.0,
            "metric": f"Only-move +{omg:.0f}% gap",
            "reason": f"Threaded the needle! Every alternative dropped ≥{omg:.0f}% Win, and you found the narrow path.",
        })

    # 4. Master Instinct (MUST beat peers — NOT the #1 peer autopilot move — AND carry real stakes!)
    has_real_stakes = exp_err >= 3.5 or omg >= 4.5 or voc >= 4.5
    if (
        not is_trivial
        and not is_routine_castle
        and delta <= 2.5
        and grad >= 0.20
        and has_real_stakes
        and (not is_peer_top1 or played_p <= 0.24)
        and played_p <= 0.45
    ):
        alt_txt = f" (most peers play {top1_san} at {top1_pct}%)" if (not is_peer_top1 and top1_san) else ""
        hits.append({
            "kind": "master_instinct",
            "score": grad * 42.0 + max(exp_err, omg, voc) * 0.9 + (1.0 - played_p) * 10.0,
            "metric": f"Skill grad +{grad:.2f} · {int(played_p * 100)}% peer",
            "reason": f"Master-level choice (+{grad:.2f} toward 2500s) — only {int(played_p * 100)}% of peers find this{alt_txt}.",
        })

    # 5. Pressure / Trap Setter (posed a huge practical problem for the opponent!)
    if delta <= 3.0 and trap_v >= 12.0 and played_p <= 0.84:
        hits.append({
            "kind": "pressure_setter",
            "score": trap_v * 1.2,
            "metric": f"Trap posed +{trap_v:.0f}%",
            "reason": f"Posed a tough practical problem — opponents at this level average -{trap_v:.0f}% Win replying here!",
        })

    # 6. Quiet / Retreating Gem (MUST beat #1 peer move, low peer prob <=35%, and real stakes!)
    if (
        not is_trivial
        and not is_routine_castle
        and not is_peer_top1
        and ply >= 10
        and delta <= 2.0
        and (is_quiet or direction == "backward")
        and played_p <= 0.35
        and (omg >= 3.5 or exp_err >= 3.5 or voc >= 4.5)
    ):
        kind_word = "retreating" if direction == "backward" else "quiet positional"
        alt_txt = f" (most peers play {top1_san} at {top1_pct}%)" if top1_san else ""
        hits.append({
            "kind": "quiet_gem",
            "score": (1.0 - played_p) * 20.0 + max(omg, exp_err, voc) * 1.1,
            "metric": f"{'Backward' if direction == 'backward' else 'Quiet'} · {int(played_p * 100)}% peer",
            "reason": f"Subtle {kind_word} gem — only {int(played_p * 100)}% of peers spot this{alt_txt}.",
        })

    # 7. Nerves of Steel / Resilient Defense (holding tough human-unequal defensive spots)
    if (
        not is_trivial
        and ply >= 20
        and delta <= 2.0
        and sf_win <= 55.0
        and skew <= -12.0
        and played_p <= 0.65
    ):
        hits.append({
            "kind": "fortress_defense",
            "score": abs(skew) * 0.9 + (1.0 - played_p) * 8.0,
            "metric": f"Held vs {h_win:.0f}% human pressure",
            "reason": f"Ice-cold defense under heavy practical pressure ({h_win:.0f}% human expectation vs {sf_win:.0f}% objective).",
        })

    hits.sort(key=lambda x: x["score"], reverse=True)
    return hits


def compute_game_highlights(
    focus_recs: list[dict[str, Any]],
    game: dict[str, Any],
    mean_acc: float,
    personal_blindspots_count: int,
    mean_tension: float,
    premature_liquidations: int,
) -> dict[str, Any]:
    """
    Build diverse Standout Moves (up to 4 across distinct Beyond-Stockfish metrics)
    and encouraging Game-Level Praises (grit comeback, upset vs higher Elo, precision streak, etc.).
    """
    candidates: list[dict[str, Any]] = []
    positive_counts: dict[str, int] = {}

    for r in focus_recs:
        sigs = detect_positive_signals_for_ply(r)
        if not sigs:
            continue
        top = sigs[0]
        for s in sigs:
            positive_counts[s["kind"]] = positive_counts.get(s["kind"], 0) + 1
        move_lbl = f"{r['move_number']}.{r['san']}" if r.get("color") == "white" else f"{r['move_number']}...{r['san']}"
        meta = POSITIVE_MOTIF_META[top["kind"]]
        # Combine secondary tags if this move excelled in multiple metrics (e.g. Peer Outperformer + Deep-Think Payoff!)
        extra_tags = [POSITIVE_MOTIF_META[s["kind"]]["label"] for s in sigs[1:3]]
        candidates.append({
            "ply": int(r["ply"]),
            "move_number": int(r["move_number"]),
            "move": move_lbl,
            "san": r["san"],
            "kind": top["kind"],
            "label": meta["label"],
            "symbol": meta["symbol"],
            "tone": meta["tone"],
            "extra_labels": extra_tags,
            "metric": top["metric"],
            "reason": top["reason"],
            "score": round(float(top["score"]), 1),
            "think_s": r.get("think_time"),
            "all_kinds": [s["kind"] for s in sigs],
        })

    # Select up to 4 diverse standout moves (prefer distinct metric categories first!)
    candidates.sort(key=lambda x: x["score"], reverse=True)
    selected: list[dict[str, Any]] = []
    used_kinds: set[str] = set()
    used_plies: set[int] = set()

    # Pass 1: pick highest-scoring move for each unique category
    for c in candidates:
        if len(selected) >= 4:
            break
        if c["ply"] in used_plies:
            continue
        # If primary kind already used, check if this move has an unused secondary kind!
        chosen_kind = c["kind"]
        if chosen_kind in used_kinds:
            alt = next((k for k in c["all_kinds"] if k not in used_kinds), None)
            if alt:
                chosen_kind = alt
                # Re-pull reason/metric for that alt kind
                src_r = next((x for x in focus_recs if int(x["ply"]) == c["ply"]), None)
                if src_r:
                    alt_sig = next((s for s in detect_positive_signals_for_ply(src_r) if s["kind"] == alt), None)
                    if alt_sig:
                        meta = POSITIVE_MOTIF_META[alt]
                        c = {
                            **c,
                            "kind": alt,
                            "label": meta["label"],
                            "symbol": meta["symbol"],
                            "tone": meta["tone"],
                            "extra_labels": [POSITIVE_MOTIF_META[k]["label"] for k in c["all_kinds"] if k != alt][:2],
                            "metric": alt_sig["metric"],
                            "reason": alt_sig["reason"],
                        }
            else:
                continue
        used_kinds.add(chosen_kind)
        used_plies.add(c["ply"])
        selected.append({k: v for k, v in c.items() if k != "all_kinds"})

    # Pass 2: fill remaining slots up to 4 if fewer than 4 distinct categories existed
    if len(selected) < 4:
        for c in candidates:
            if len(selected) >= 4:
                break
            if c["ply"] not in used_plies:
                used_plies.add(c["ply"])
                selected.append({k: v for k, v in c.items() if k != "all_kinds"})

    # Game-level encouraging praises
    praises: list[dict[str, str]] = []
    focus_color = game.get("focus_color", "white")
    focus_result = game.get("focus_result", "draw")
    my_elo = int(game.get("white_elo" if focus_color == "white" else "black_elo") or 0)
    opp_elo = int(game.get("black_elo" if focus_color == "white" else "white_elo") or 0)
    elo_diff = opp_elo - my_elo

    # 1. Gritty Comeback / Never-Give-Up Save
    mid_wins = [float(r.get("played_win") or 50.0) for r in focus_recs if int(r.get("ply") or 0) >= 12]
    min_win = min(mid_wins) if mid_wins else 50.0
    if focus_result in ("win", "draw") and min_win <= 20.0:
        verb = "flipped a lost game into a win" if focus_result == "win" else "saved a draw from a lost position"
        praises.append({
            "kind": "grit_comeback",
            "badge": "Gritty Comeback",
            "text": f"Never gave up — you {verb} after dropping to {min_win:.0f}% Win!",
        })

    # 2. Upset / Strong Result vs Higher-Rated Opponent
    if my_elo > 0 and opp_elo > 0:
        if focus_result == "win" and elo_diff >= 25:
            praises.append({
                "kind": "upset_result",
                "badge": f"+{elo_diff} Elo Upset",
                "text": f"Beat a higher-rated opponent ({opp_elo} vs {my_elo})!",
            })
        elif focus_result == "draw" and elo_diff >= 45:
            praises.append({
                "kind": "upset_result",
                "badge": f"Held +{elo_diff} Elo Opp",
                "text": f"Held a {opp_elo}-rated opponent (+{elo_diff} Elo above you) to a solid draw.",
            })

    # 3. Longest Clean Precision Streak (consecutive focus moves with ΔWin <= 2.5% from ply >= 6)
    best_streak = 0
    best_streak_span = (0, 0)
    cur_streak = 0
    cur_start = 0
    for r in focus_recs:
        if int(r.get("ply") or 0) < 6:
            continue
        if float(r.get("delta_win") or 0.0) <= 2.5:
            if cur_streak == 0:
                cur_start = int(r["move_number"])
            cur_streak += 1
            if cur_streak > best_streak:
                best_streak = cur_streak
                best_streak_span = (cur_start, int(r["move_number"]))
        else:
            cur_streak = 0
    if best_streak >= 8:
        praises.append({
            "kind": "precision_streak",
            "badge": f"{best_streak}-Move Precision Streak",
            "text": f"Played {best_streak} accurate moves in a row (moves {best_streak_span[0]}–{best_streak_span[1]}) with ≤2.5% Win loss each!",
        })

    # 4. High Overall Accuracy / Clean Game
    if mean_acc >= 86.0:
        praises.append({
            "kind": "high_accuracy",
            "badge": f"{mean_acc:.1f}% Accuracy",
            "text": f"Sharp overall execution at {mean_acc:.1f}% accuracy across the game.",
        })
    if personal_blindspots_count == 0 and len(focus_recs) >= 12:
        praises.append({
            "kind": "zero_blindspots",
            "badge": "Zero Personal Blindspots",
            "text": "Clean decision-making — zero personal blindspots against your Elo peers!",
        })
    elif premature_liquidations == 0 and mean_tension >= 6.5:
        praises.append({
            "kind": "tension_control",
            "badge": "Poise Under Tension",
            "text": f"Handled high board tension ({mean_tension:.1f}) without premature liquidations.",
        })

    return {
        "highlights_version": HIGHLIGHTS_VERSION,
        "standout_moves": selected,
        "standout_count": len(candidates),
        "positive_counts": positive_counts,
        "game_praises": praises[:3],
        "best_precision_streak": best_streak,
    }
