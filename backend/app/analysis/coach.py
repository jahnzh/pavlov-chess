from __future__ import annotations

import re
from typing import Any

import chess
import httpx

from app.db.database import get_settings

SAN_TOKEN_RE = re.compile(r"\b([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O-O|O-O)\b")


def verify_coach_claims_against_board(text: str, critical_fens: list[str]) -> dict[str, Any]:
    """
    Lightweight deterministic claim verifier inspired by ACT-Eval (Hebbar et al. 2026):
    Checks mentioned SAN moves against the critical game positions so hallucinated
    illegal moves are caught and annotated.
    """
    boards = []
    for f in critical_fens:
        try:
            boards.append(chess.Board(f))
        except Exception:
            pass
    if not boards:
        return {"verified": True, "checked_moves": 0, "unverified_moves": []}

    mentioned = set(SAN_TOKEN_RE.findall(text))
    # Filter out common English/non-move noise like 'a1' only if needed; check SAN parse
    checked = 0
    unverified = []
    for tok in mentioned:
        if len(tok) < 2 or tok in ("a1", "b2", "c3", "d4", "e4", "e5", "f6", "g7", "h8"):
            continue
        # Only verify tokens that look like piece moves or captures
        if tok[0] in "KQRBNO" or "x" in tok or "+" in tok:
            checked += 1
            valid_somewhere = False
            for bd in boards:
                try:
                    bd.parse_san(tok)
                    valid_somewhere = True
                    break
                except Exception:
                    continue
            if not valid_somewhere:
                unverified.append(tok)
    return {
        "verified": len(unverified) == 0,
        "checked_moves": checked,
        "unverified_moves": unverified[:5],
    }


def piece_comparison(moment: dict[str, Any] | None) -> str:
    """Describe the largest departures from normal material value, in pawns."""
    if not moment or not moment.get("pieces"):
        return ""
    pieces = moment["pieces"]
    strongest = max(pieces, key=lambda p: p["dynamic_surplus_cp"])
    weakest = min(pieces, key=lambda p: p["dynamic_surplus_cp"])

    def describe(piece: dict[str, Any], description: str) -> str:
        symbol = piece["piece"]
        side = "White" if symbol.isupper() else "Black"
        name = chess.piece_name(chess.Piece.from_symbol(symbol).piece_type)
        value = piece["dynamic_surplus_cp"] / 100
        amount = f"{value:+.2f}".replace("-", "−")
        unit = "pawn" if abs(round(value, 2)) == 1 else "pawns"
        return f"{side}’s {name} on {piece['square']} was {description} ({amount} {unit})"

    parts = []
    high = strongest["dynamic_surplus_cp"]
    low = weakest["dynamic_surplus_cp"]
    # Only call out deviations of at least 1.2 pawns from normal value.
    if high >= 120:
        parts.append(describe(strongest, "exceptionally strong" if high >= 250 else "much stronger than usual"))
    if low <= -120:
        parts.append(describe(weakest, "much weaker than usual"))
    if not parts:
        return ""
    return f"On move {moment['move_number']}, " + ", while ".join(parts) + "."


_STANDOUT_NOTES = {
    "peer_outperformer": "You found a strong move where players at your level often struggle.",
    "deep_think_payoff": "You took your time and found a strong move in a tricky position.",
    "clutch_only_move": "You found the only move that kept your chances intact.",
    "master_instinct": "You spotted a move that stronger players are more likely to find.",
    "pressure_setter": "You gave your opponent a difficult decision.",
    "quiet_gem": "You found a subtle move that’s easy to overlook.",
    "fortress_defense": "You held your position under pressure.",
}


def build_deterministic_coach_brief(summary: dict[str, Any]) -> dict[str, Any]:
    """Turn the saved analysis into a short, player-facing review."""
    res = summary.get("focus_result", "draw")
    acc = summary.get("mean_acc", 0.0)
    opening = summary.get("opening_name", "Unknown")
    blindspots = summary.get("personal_blindspots", [])
    impulsive = summary.get("impulsive_misses", [])
    drifts = summary.get("drift_windows", [])
    resign_audit = summary.get("resignation_audit")
    magnets = summary.get("beginner_magnets", [])
    deviation = summary.get("repertoire_deviation")
    shap = summary.get("piece_shap")
    standouts = summary.get("standout_moves", [])
    praises = summary.get("game_praises", [])

    # Save the source ply with each observation. The same SAN can occur
    # several times in a game, and suggested moves need not have been played.
    links: dict[str, dict[str, Any]] = {}

    def link(slot: str, source: dict[str, Any], kind: str, label: str) -> None:
        ply = source.get("start_ply" if kind == "drift" else "ply")
        if isinstance(ply, int) and label:
            links[slot] = {"ply": ply, "kind": kind, "label": label}

    praise_kinds = {p["kind"] for p in praises}
    result = {"win": "You won", "loss": "You lost", "draw": "You drew"}.get(res, "You played")
    if "grit_comeback" in praise_kinds:
        result = "You came back to win" if res == "win" else "You fought back for a draw"
    elif "upset_result" in praise_kinds and res == "win":
        result = "You beat a higher-rated opponent"
    if opening and opening != "Unknown":
        result += f" in the {opening}"
    headline = f"{result} ({acc:g}% accuracy)."
    if standouts:
        star = standouts[0]
        link("headline", star, "standout", star["move"] + star.get("symbol", ""))
        headline += f" Your standout move was {star['move']}{star.get('symbol', '')}"
    elif resign_audit and resign_audit.get("is_premature"):
        link("headline", resign_audit, "resignation", "when you resigned")
        headline += " You still had chances when you resigned."

    strengths: list[str] = []
    improvements: list[str] = []
    for star in standouts[:2]:
        note = _STANDOUT_NOTES.get(star.get("kind"), star.get("reason", ""))
        if star.get("kind") == "deep_think_payoff" and star.get("think_s") is not None:
            note = f"You took your time and found a strong move ({star['think_s']:g} seconds)."
        link(f"strengths.{len(strengths)}", star, "standout", star["move"])
        strengths.append(f"{star['move']} — {note}")

    if "zero_blindspots" in praise_kinds:
        strengths.append("You avoided major mistakes in positions that players at your level usually handle well.")
    if "precision_streak" in praise_kinds:
        streak = next(pr for pr in praises if pr["kind"] == "precision_streak")
        length = re.match(r"(\d+)-Move", streak["badge"])
        if length:
            strengths.append(f"You played {length[1]} accurate moves in a row.")
    if "tension_control" in praise_kinds:
        strengths.append("You kept the tension in the position without rushing to trade pieces.")
    if not strengths and "upset_result" in praise_kinds:
        strengths.append("You held your own against a higher-rated opponent.")
    if not strengths and "high_accuracy" in praise_kinds:
        strengths.append("Your moves consistently kept your position close to the best available line.")

    if resign_audit and resign_audit.get("is_premature"):
        link(f"improvements.{len(improvements)}", resign_audit, "resignation", resign_audit["best_san"])
        improvements.append(
            f"Before resigning on move {resign_audit['move_number']}, you could still have played "
            f"{resign_audit['best_san']}. Try that position again."
        )
    if impulsive:
        imp = impulsive[0]
        link(f"improvements.{len(improvements)}", imp, "clock", imp["move"])
        improvements.append(
            f"You played {imp['move']} quickly ({imp['think_s']} seconds). "
            f"With {int(imp['clk_left_s'])} seconds left, you had time to consider {imp['best']}."
        )
    if blindspots:
        bs = blindspots[0]
        link(f"improvements.{len(improvements)}", bs, "blindspot", bs["move"])
        improvements.append(
            f"Try {bs['best']} instead of {bs['move']}. Your move sharply reduced your chances of winning "
            f"(down {bs['delta_win']:g} percentage points)."
        )
    if magnets and (not blindspots or magnets[0]["ply"] != blindspots[0]["ply"]):
        mg = magnets[0]
        link(f"improvements.{len(improvements)}", mg, "temptation", mg["move"])
        improvements.append(f"{mg['move']} looks tempting. Replay the position and compare it with {mg['best']}.")
    if drifts:
        dr = drifts[0]
        link(f"improvements.{len(improvements)}", dr, "drift", f"moves {dr['start_move']} and {dr['end_move']}")
        improvements.append(
            f"Small mistakes added up between moves {dr['start_move']} and {dr['end_move']}. "
            f"Your chances of winning gradually fell (from {dr['start_win']}% to {dr['end_win']}%)."
        )
    if deviation:
        link(f"improvements.{len(improvements)}", deviation, "opening", deviation["played_san"])
        improvements.append(
            f"On move {deviation['move_number']}, you played {deviation['played_san']}. "
            f"Your opening line calls for {deviation['book_san']}. Review it in training."
        )

    comparison = piece_comparison(shap)
    takeaways = strengths[:2] + improvements[:2]
    if comparison:
        improvements = improvements[:2]
        link(f"improvements.{len(improvements)}", shap, "pieces", f"move {shap['move_number']}")
        improvements.append(comparison)
        takeaways = takeaways[:3] + [comparison]

    return {
        "source": "deterministic_grounded",
        "headline": headline,
        "links": {slot: target for slot, target in links.items()
                  if slot == "headline" or int(slot.split(".")[1]) < 3},
        "strengths": strengths[:3],
        "improvements": improvements[:3],
        "takeaways": takeaways[:4],
        "verification": {"verified": True, "checked_moves": 0, "unverified_moves": []},
    }


async def generate_grounded_coach_brief(summary: dict[str, Any]) -> dict[str, Any]:
    """
    Uses deterministic coach by default, OR enriches via configured Ollama / OpenAI-compatible LLM
    strictly grounded in verified Stockfish+Maia-3+Graph+SHAP telemetry + ACT-Eval verification.
    """
    base = build_deterministic_coach_brief(summary)
    settings = get_settings()
    provider = settings.get("llm_provider", "none")
    if provider not in ("ollama", "openai"):
        return base

    base_url = settings.get("llm_base_url", "").rstrip("/")
    model = settings.get("llm_model", "llama3.2")
    api_key = settings.get("llm_api_key", "")
    if not base_url:
        return base

    prompt = (
        "You are an encouraging, elite chess coach. NEVER invent moves or squares not in the verified telemetry below.\n"
        "Use everyday chess language. Lead with what went well, then suggest one move to review. "
        "Avoid technical labels, acronyms and repeated stats. Put supporting numbers in parentheses. "
        "Include the supplied piece comparison verbatim if present.\n"
        "Return 1 punchy encouraging headline (<=18 words) followed by 3–4 bullet takeaways (1 sentence each).\n\n"
        f"VERIFIED TELEMETRY:\n"
        f"Opening: {summary.get('opening_name')} | Result: {summary.get('focus_result')} | Accuracy: {summary.get('mean_acc')}%\n"
        f"Game Praises: {summary.get('game_praises', [])[:2]}\n"
        f"Standout Good Moves: {summary.get('standout_moves', [])[:3]}\n"
        f"Personal Blindspots: {summary.get('personal_blindspots', [])[:2]}\n"
        f"Impulsive High-VOC Misses: {summary.get('impulsive_misses', [])[:2]}\n"
        f"Beginner Magnets: {summary.get('beginner_magnets', [])[:2]}\n"
        f"Strategic Drift Windows: {summary.get('drift_windows', [])[:1]}\n"
        f"Resignation Audit: {summary.get('resignation_audit')}\n"
        f"Piece comparison: {piece_comparison(summary.get('piece_shap'))}\n"
    )

    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            if provider == "ollama":
                r = await client.post(
                    f"{base_url}/api/generate",
                    json={"model": model, "prompt": prompt, "stream": False},
                )
                r.raise_for_status()
                raw_text = r.json().get("response", "").strip()
            else:
                headers = {"Content-Type": "application/json"}
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"
                r = await client.post(
                    f"{base_url}/v1/chat/completions",
                    headers=headers,
                    json={
                        "model": model,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.3,
                        "max_tokens": 350,
                    },
                )
                r.raise_for_status()
                raw_text = r.json()["choices"][0]["message"]["content"].strip()

        lines = [ln.strip().lstrip("-*• ").strip() for ln in raw_text.splitlines() if ln.strip()]
        if not lines:
            return base

        fens = [b.get("fen", "") for b in summary.get("personal_blindspots", []) if b.get("fen")]
        if summary.get("piece_shap", {}) and summary["piece_shap"].get("fen"):
            fens.append(summary["piece_shap"]["fen"])
        verif = verify_coach_claims_against_board(raw_text, fens)

        return {
            "source": f"llm:{provider}:{model}",
            "headline": lines[0][:180],
            "takeaways": lines[1:5] if len(lines) > 1 else base["takeaways"],
            "verification": verif,
        }
    except Exception:
        return base
