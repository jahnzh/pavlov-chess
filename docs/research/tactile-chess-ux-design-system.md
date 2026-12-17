# Tactile Game Feel, Chess Board Ergonomics & Calm PWA Design System

> **Purpose:** Engineering & visual craft specification grounded in Swink (2008), Jonasson & Purho (2012), Saffer (2013), Nielsen/Doherty latency thresholds, Apple HIG, Material Design 3, WCAG 2.1/2.2, Tufte (1983/2006), and Lichess/Chessground ergonomics.

---

## 1. Latency & Tactile "Game Feel" Rules
* **≤100 ms direct manipulation (Nielsen 1993; Swink 2008):** Pointer-down piece lift, square selection, and legal-move dots update synchronously with zero network wait.
* **<400 ms cognitive flow (Doherty & Thadani 1982):** Drill validation, hint reveal, and opponent auto-reply settle smoothly inside the Doherty window.
* **100% interruptible motion (Apple Fluid Interfaces 2018; MD3 Springs):** Smooth 160 ms piece slides; rapid history stepping disables slide animation; wrong drill moves trigger a calm 260 ms NYT-Games-style horizontal shake + spring snap-back (gated by `prefers-reduced-motion`).
* **<10 ms Procedural Web Audio Foley:** Synthesized in-memory via `AudioContext` (unlocked on first gesture, 1-tap mute): warm wooden thud (quiet move), crisp double wood clack (capture), resonant tap (check), muted low thud (wrong drill move), gentle major-9th harmonic chime (drill mastery). Optional `navigator.vibrate(10)` haptic tap on Android.

## 2. Board & Mobile Ergonomics
* **Full-bleed mobile geometry (`<640 px`):** Edge-to-edge board yields ≥45 × 45 px squares on 360 px phones (clearing Apple HIG's 44 pt minimum). Coordinates sit cleanly inside edge squares (`a1`–`a8`, `a1`–`h1`) in opposing square ink.
* **Responsive Eval Bar:** Vertical bar beside the board on desktop; slim 8 px animated horizontal eval strip directly above the board on portrait mobile (zero horizontal square width stolen), mapped via Lichess's Win% sigmoid.
* **Anti-fatigue palettes (WCAG ≥3:1 piece contrast):** Walnut/Maple (`#f0d9b5` / `#b58863`), Tournament Sage (`#eeeed2` / `#769656`), and Midnight Slate (`#cbd5e1` / `#64748b`). Clean `cburnett`-proportioned inline SVG Staunton silhouettes with crisp outer strokes.
* **Touch-drag ergonomics:** `touch-action: none` on the board, translucent origin ghost piece during drag, ~32 px vertical finger-lift offset on touch pointers so thumbs never hide landing squares, tap-to-move + drag-to-move hybrid, and ≥44 px thumb-zone controls below the board.

## 3. Calm Editorial Aesthetics & Native PWA Shell
* **Layered obsidian surface ladder (Linear / MD3, never flat `#000`):** Canvas `#0b0d11` → Panel `#12151c` → Elevated Card `#181c26` → Popover `#202634`, separated by `1px rgba(255,255,255,0.07)` hairlines. Primary ink `#eef1f6`, secondary `#8b95a7`.
* **Typography & Color Restraint:** Geometric sans UI + `font-variant-numeric: tabular-nums` monospace for clocks, Elo, evals, and SAN notation. 90%+ achromatic chrome so semantic colors carry unambiguous meaning: **Emerald** (best / mastery / positive SHAP), **Amber** (tension / human trap / VOC), **Rose** (personal blindspot / negative SHAP), **Violet/Indigo** (neural Maia-3 / embeddings).
* **Two-tier progressive disclosure (Tufte / Apple Health):** 60-Second Calm Post-Game Card (1 headline + inline sparkline + 3 numbers + 1 CTA) expands cleanly into the Deep Studio (Piece-SHAP heatmap, Maia-3 policy bars, Graph Fragility/Tension, 2D Mistake Map).
* **Native PWA polish:** `display: standalone`, matching dark `theme_color`, `100dvh`, `env(safe-area-inset-*)`, `overscroll-behavior: none`, offline drill caching with quiet status pill, and non-intrusive install/notification opt-in.
