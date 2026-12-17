# Beyond-Stockfish Chess Analysis: Primary-Source Literature Review & Novel Feature Design

> **Purpose:** Primary-source synthesis of academic research (cognitive science, chess AI, graph theory, behavioral stylometry, representation learning, and grounded LLM coaching) to inform an advanced, non-Stockfish-only chess training and post-game analysis engine.

---

## Executive Summary: Why Stockfish Centipawns Are Necessary but Insufficient

Standard post-game analysis evaluates every move against a 3600-Elo oracle and reports raw centipawn drops (`?` / `??`). Primary literature across cognitive science, human-AI alignment, and statistical physics identifies **five structural blind spots** of engine-only analysis:

1. **Position difficulty dominates skill and time.** Across millions of games graded against exact tablebases, *inherent position difficulty* predicts human blunders far more strongly than player Elo or remaining clock (Anderson, Kleinberg, & Mullainathan, KDD 2016 / ACM TKDD 2017). Penalizing a 1600 player equally for missing a 1%-human-likelihood computer line and hanging a 70%-findable fork misdirects training.
2. **Engine-equal does not mean human-equal.** Even in Stockfish-18 dead-equal (`±10 cp`) opening positions, human winrates exhibit systematic, reproducible skews favoring one side across rating bands and eras (Park, 2026, `arXiv:2607.25655`).
3. **Single-move thresholds miss gradual "strategic drift."** Multi-move positional erosion (losing space, weakening king shelter, entombing a bishop over 4–8 moves with no individual move exceeding `-0.4` pawns) is invisible to blunder detectors and requires concept-delta tracking or trajectory signatures (Kim et al., NAACL 2025; Turk & Polson, 2026).
4. **Thinking time is a first-class cognitive signal.** Stronger players don't just calculate better—they exhibit sharper *meta-reasoning* (investing clock proportionally to the **Value of Computation**, knowing *when* to think vs. play fast; Russek et al., *Cognitive Science* 2025) and avoid post-loss tilt spirals (Chowdhary et al., *Scientific Reports* 2023).
5. **No single position embedding serves every training task.** Evaluation-trained embeddings cluster by *advantage*, not *strategic plan* or *tactical motif*. Combining **pawn-skeleton/BM25 structural retrieval**, **piece-interaction graphs**, and **skill-invariant neural representations** (Maia-2 / Maia-3) yields both explainability and holistic similarity.

---

## 1. Human-Aligned Chess Models & Behavioral Stylometry

### 1.1 Maia, Maia-2, Maia-3 (Chessformer), and Allie
* **Maia-1** — McIlroy-Young, R., Sen, S., Kleinberg, J., & Anderson, A. (2020). *"Aligning Superhuman AI with Human Behavior: Chess as a Model System."* **ACM SIGKDD 2020** ([arXiv:2006.01855](https://arxiv.org/abs/2006.01855), [GitHub](https://github.com/CSSLab/maia-chess)). Nine separate `6×64` ResNets trained per 100-Elo Lichess bin (1100–1900).
* **Maia-2** — Tang, Z., Jiao, D., McIlroy-Young, R., Kleinberg, J., Sen, S., & Anderson, A. (2024). *"Maia-2: A Unified Model for Human-AI Alignment in Chess."* **NeurIPS 2024** ([arXiv:2409.20553](https://arxiv.org/abs/2409.20553), [GitHub](https://github.com/CSSLab/maia2), PyPI: `maia2`).
  * **Architecture:** $18\times 8\times 8$ single-position board input → 5-block ResNet (`dim=256`) → channel-wise patching → 2-block ViT (`dim=1024`, `last_ln`) with **Skill-Aware Attention** injecting active & opponent Elo embeddings (`elo_dim=128`) into attention queries $Q^*_k = Q_k + (e_a \oplus e_o)W^*$.
  * **Specs:** ~21.2M active inference parameters (~27–45 MB), ~35–50 ms/position on CPU, ~53.25% top-1 human move accuracy.
  * **Embedding Viability (*"Playing Dumb"*):** Jiao, Eilender, & Anderson (2026, [arXiv:2611.03439](https://arxiv.org/abs/2611.03439)) probe 172 chess concepts inside Maia-2 and show internal concept representations at `last_ln` (1024-d) remain **nearly invariant across Elo conditioning**—skill conditioning mostly gates the output mapping. Thus `last_ln` hooks yield rich, skill-invariant neural position embeddings.
* **Maia-3 / Chessformer** — Monroe, D., Eilender, G., Chalmers, P., Tang, Z., & Anderson, A. (2026). *"Chessformer: A Unified Architecture for Chess Modeling."* **ICLR 2026** ([arXiv:2605.19091](https://arxiv.org/abs/2605.19091), [GitHub](https://github.com/CSSLab/maia3), HuggingFace: `UofTCSSLab/Maia3-{5M,23M,79M}`).
  * 64-square-token encoder Transformer with **Geometric Attention Bias (GAB / "smolgen")**:
    $$\text{Attention}(Q,K,V) = \text{softmax}\!\left(\frac{QK^T}{\sqrt{d_k}} + \mathbf{B}(X)\right)V$$
  * Continuous interpolated Elo (600–2600), **57.1% top-1 human accuracy** (91.8% top-5), and a dedicated **5M-parameter CPU model** plus native square-level interpretability tooling.
* **Allie** — Zhang, Y., Jacob, A. P., Lai, V., Fried, D., & Ippolito, D. (2025). *"Human-aligned Chess with a Bit of Search."* **ICLR 2025** ([arXiv:2410.03893](https://arxiv.org/abs/2410.03893), [GitHub](https://github.com/y0mingzhang/allie)). Jointly predicts move policy, **human pondering time** $t_\theta$, and value, scaling MCTS budget dynamically via $N_{\text{sim}} = \lfloor c \cdot t_\theta(m)^C \rfloor$ to hit a 49-Elo calibration gap across 1000–2600 Elo.

### 1.2 Behavioral Stylometry & Individual Adaptation
* **Behavioral Stylometry** — McIlroy-Young, R., Wang, R., Sen, S., Kleinberg, J., & Anderson, A. (2021). *"Detecting Individual Decision-Making Style: Exploring Behavioral Stylometry in Chess."* **NeurIPS 2021** ([arXiv:2208.01366](https://arxiv.org/abs/2208.01366)). Discards opening moves ($k < 15$) to remove opening-book leakage, encodes move transitions via ResNet + ViT into 512-d game vectors trained with **GE2E** metric learning, and represents a player by their normalized centroid (~98% player identification from 100 games).
* **Few-Shot Personalization (Maia4All)** — Tang et al. (2025, [arXiv:2507.21488](https://arxiv.org/abs/2507.21488)) slashes per-player personalization from ~5,000 games (KDD 2022) down to **20 games** via prototype-enriched population modeling.
* **Latent Blunder Profiling** — Rokach & Shapira (2026, *Applied Intelligence* 56:92) show a DeepFM fusing a frozen CNN board encoder with learned user embeddings predicts personal blunders better than Elo alone (0.801 AUC).

---

## 2. Position Embeddings, Piece-Interaction Graphs & Concept Interpretability

### 2.1 Why Piece-Interaction Graphs Capture Tactical Tension & Fragility
* **Fragility & Tipping Points** — Barthelemy, M. (2025). *"Fragility of Chess positions: measure, universality and tipping points."* **Physical Review E** ([arXiv:2410.02333](https://arxiv.org/abs/2410.02333)).
  * Builds a directed **interaction graph** (nodes = pieces; edges = attacks and defenses). Defines position fragility:
    $$F(s) = \sum_{v \in \text{attacked}(s)} C_B(v)$$
    where $C_B(v)$ is node betweenness centrality. Shows a universal curve peaking around move 15–16 (ply 32), pinpointing critical structural tipping points where blunders concentrate.
* **Strategic Tension & Premature Liquidation** — Cerioli, A., Lee, E. D., & Servedio, V. D. P. (2025). *"AI sustains higher strategic tension than humans in chess."* ([arXiv:2508.13213](https://arxiv.org/abs/2508.13213) / [arXiv:2508.11895](https://arxiv.org/abs/2508.11895)).
  * Quantifies **attack/defense balance**, **subgraph coherence/density**, and sustained **tension** on the piece-interaction graph. Proves humans prematurely liquidate tension under cognitive load while tension tolerance scales linearly with Elo.
* **Graph Neural Chess** — Rigaux & Kashima (2024, **AlphaGateau**, NeurIPS 2024, [arXiv:2410.23753](https://arxiv.org/abs/2410.23753)) and **Stockfish 18 (`SFNNv10` `Full_Threats`)** confirm explicit piece-to-piece attack/defense edges yield ~10× faster RL sample efficiency and +46 Elo respectively.

### 2.2 Position Representations, Concept Probing & Similarity Retrieval
* **Concept Probing & Discovery** — McGrath et al. (2022, *PNAS*, [arXiv:2111.09259](https://arxiv.org/abs/2111.09259)) linearly decode 209 chess concepts (93 Stockfish classical HCE features + 116 custom concepts) from AlphaZero; Schut et al. (2025, *PNAS*, [arXiv:2310.16410](https://arxiv.org/abs/2310.16410)) use NMF + dynamic rollouts to discover novel teachable concept prototypes validated with elite GMs.
* **Piece-by-Piece SHAP Attribution** — Spinnato, F. (2025). *"Towards Piece-by-Piece Explanations for Chess Positions with SHAP."* ([arXiv:2510.25775](https://arxiv.org/abs/2510.25775), [GitHub: `fspinna/chessplainer`](https://github.com/fspinna/chessplainer)). Uses piece ablation to attribute Stockfish NNUE evaluations additively back to individual pieces, isolating passive/overloaded/dominant pieces.
* **Sparse Structural IR Retrieval** — Ganguly, Leveling, & Jones (2014, **ACM SIGIR 2014**, [DOI:10.1145/2600428.2609605](https://doi.org/10.1145/2600428.2609605); Python reference [`CSSLab/chess-similarpos`](https://github.com/CSSLab/chess-similarpos)). Converts positions into pseudo-documents of piece placement, mobility/reachability, attack/defense links, and pawn skeletons for fast, transparent BM25 similarity search across openings.
* **Self-Supervised & Contrastive Embeddings** — **SOLIS** (Hamara et al., 2025, [arXiv:2506.04892](https://arxiv.org/abs/2506.04892)), **RePAIR** (Koller et al., 2026, [arXiv:2606.11860](https://arxiv.org/abs/2606.11860) — MAE+JEPA over board trajectories), **ChessCLIP** (Feng et al., NeurIPS 2023, [arXiv:2306.09200](https://arxiv.org/abs/2306.09200)), **Platonic Convergence** (Litman & Sejnowski, 2026, [arXiv:2612.09309](https://arxiv.org/abs/2612.09309)), and **Autoencoder + UMAP Style Clustering** (Sogliuzzo et al., 2026, [arXiv:2605.11893](https://arxiv.org/abs/2605.11893)).

---

## 3. Practicality, Complexity, Value of Computation & Behavioral Diagnostics

### 3.1 Win Probability, Sharpness & Depth Instability
* **Lichess Win% & Volatility-Weighted Accuracy (`scalachess` / `lila`):**
  $$\text{Win\%}(cp) = 50 + 50\left(\frac{2}{1 + \exp(-0.00368208 \cdot cp)} - 1\right)$$
  $$\text{Acc\%} = \text{clamp}\!\Big(103.1668 \cdot \exp(-0.04354 \cdot \Delta\text{Win\%}) - 3.1669,\; 0,\; 100\Big)$$
  Game accuracy blends a rolling-volatility-weighted mean and harmonic mean so sharp moments and single blunders carry proper weight.
* **Lc0 / Stockfish WDL Sharpness:**
  $$\text{Sharpness}(W, L) = \frac{2}{\ln(1/L - 1) + \ln(1/W - 1)}$$
  Cleanly separates dead-equal draws from razor-sharp `0.00` tactical battlegrounds.
* **Guid–Bratko Depth Instability (ICGA 2006 / AIED 2013):**
  $$\text{Instability}(s) = \sum_{d=2}^{D} \Big(E(\text{best}_d) - E(\text{2nd}_d)\Big) \cdot \mathbf{1}\big[\text{best}_d \neq \text{best}_{d-1}\big]$$
  Captures horizon/tactical traps where the engine changes its top choice as search deepens.
* **Regan's Intrinsic Performance Rating (AAAI 2011):** Uses Weber–Fechner logarithmic eval scaling $\delta_i = \int_{v_i}^{v_0}\frac{dz}{1+|z|}$ and separates player skill into **sensitivity ($s$)** (subtle discrimination) and **consistency ($c$)** (tail blunder suppression).

### 3.2 Maia × Stockfish Practical Expectimax & Human-Adjusted Residuals
Combining a skill-conditioned human policy $\pi_{\text{human}}(a \mid s, r)$ with Stockfish Win% $W_{\text{SF}}(s, a)$ (grounded in Jansen's $M^*$ speculative search, 1992; Anderson et al., 2016; Park, 2026):
1. **Expected Human Error (Position Practical Difficulty):**
   $$\text{Diff}(s, r) = \sum_{a \in \mathcal{A}(s)} \pi_{\text{human}}(a \mid s, r) \cdot \Big(W_{\text{SF}}(s, a^*) - W_{\text{SF}}(s, a)\Big)$$
2. **Human-Adjusted Personal Residual (True Blindspot Score):**
   $$\text{Residual}(s, a_{\text{played}}, r) = \Delta W_{\text{SF}}(s, a_{\text{played}}) - \text{Diff}(s, r)$$
   Positive residual = you erred *worse than peers at your rating*; near-zero/negative residual on a high-loss move = objectively brutal position where peers fail just as often.
3. **Practical Pressure / Trap Value (1-Ply Opponent Expectimax):**
   $$\text{TrapValue}(s, a; r_{\text{opp}}) = \mathbb{E}_{b \sim \pi_{\text{human}}(\cdot \mid s', r_{\text{opp}})}\big[W_{\text{SF}}(s', b)\big] - W_{\text{SF}}(s, a)$$
   Measures whether a move poses difficult practical problems for a human opponent vs. simplifying into an effortless reply.

### 3.3 Value of Computation (VOC), Tilt & Cognitive Science of Improvement
* **Template Theory & Deliberate Solo Study:** Masters organize expertise into ~10k–50k perceptual chunks and **templates** (fixed pawn/opening cores + variable piece/plan slots; Chase & Simon, 1973; Gobet & Simon, 1996). Serious solo review carries ~6× the rating leverage of raw game volume (Charness et al., 2005), while training on high-pedagogical-gain personal positions breaks plateaus far better than random Elo-matched puzzles (Nie et al., 2026, [arXiv:2608.14851](https://arxiv.org/abs/2608.14851)).
* **Value of Computation (VOC) Meta-Reasoning:** Russek, Acosta-Kane, van Opheusden, Mattar, & Griffiths (2025, *Cognitive Science*) analyze >12M Lichess games and show human thinking time tracks the **Value of Computation** (expected move quality gained from deliberation vs. fast intuition), and **stronger players exhibit markedly sharper VOC sensitivity**—spending time when calculation changes the best move, and moving quickly when intuition suffices.
* **Tilt & Cold-Streak Asymmetry:** Chowdhary, Iacopini, & Battiston (2023, *Scientific Reports*, >120M Lichess games) show losing streaks are systematically longer than hot streaks due to psychological/cognitive carryover, with RT compression and rising blunder rate across rapid rematches; loss aversion under time pressure is ~2× gain motivation (Wang & Lyu, 2025).
* **Multi-Dimensional Skill Profiling:** Multivariate Elo / Knowledge Tracing (**MELO**, Abdi et al., EDM 2019; **m-Elo**, Balduzzi et al., NeurIPS 2018; **Deep-IRT**, Nie et al., 2026) tracks separate mastery ratings per concept/motif rather than a single scalar rating.

---

## 4. Grounded Anti-Hallucination LLM Coaching

* **Why ungrounded LLMs fail:** Native LLMs play at ~758 Elo (Kolasani et al., 2025, [arXiv:2512.01992](https://arxiv.org/abs/2512.01992)) and hallucinate **22.0% (frontier) to 40–50%+ (smaller open models)** of atomic board claims (Hebbar et al., 2026, **ACT-Eval**, [arXiv:2608.04240](https://arxiv.org/abs/2608.04240)).
* **Validated Grounding Architecture:**
  1. **Symbolic & Neural Extraction:** Stockfish MultiPV + Maia human probabilities + piece-interaction graph metrics + Piece-SHAP attribution + pre/post-move **concept vector deltas** (Kim et al., NAACL 2025, **CCC**, [arXiv:2410.20811](https://arxiv.org/abs/2410.20811)).
  2. **Structured Synthesis:** Feed ONLY verified telemetry + top concept deltas + historical weakness cluster match into the LLM (Lee et al., 2022; Kim et al., 2025).
  3. **Deterministic Atomic Claim Verification:** Check mentioned squares, piece occupancies, legal moves, and attack claims against `python-chess` before display (Hebbar et al., 2026).

---

## 5. Candidate Novel Analyses Selected for Prototyping

Based on the literature above, we select **6 genuinely novel, non-Stockfish-only analyses** to prototype and empirically test on real chess games before finalizing the app architecture:

| # | Novel Analysis Feature | Primary Grounding | Core Signal Beyond Stockfish |
| :- | :--- | :--- | :--- |
| **1** | **Maia × Stockfish Practicality Engine** (`Diff`, `Residual`, `TrapValue`) | Tang et al. (2024), Monroe et al. (2026), Anderson et al. (2016), Park (2026) | Separates *personal blindspots* from *hard-for-everyone* moves; scores practical problem-posing pressure |
| **2** | **Piece-Interaction Graph Fragility & Tension Tracker** | Barthelemy (2025), Cerioli et al. (2025) | Detects structural tipping points ($F$) & *premature tension liquidation* before blunders happen |
| **3** | **VOC Meta-Reasoning & Clock Allocation Profiler** | Russek et al. (2025), Guid & Bratko (2013), Chowdhary et al. (2023) | Measures *when* you think vs. when thinking actually pays off (`VOC`), plus impulsive misses & clock burns |
| **4** | **Piece-by-Piece SHAP Attribution + Strategic Drift Detector** | Spinnato (2025), Kim et al. (2025), Turk & Polson (2026) | Attributes eval to individual pieces & flags multi-move *slow positional leaks* with zero single blunders |
| **5** | **Dual-View Hybrid Position Embeddings & Weakness Clustering** | Ganguly (2014), Jiao et al. (2026), McIlroy-Young (2021), Sogliuzzo (2026) | Combines interpretable structural/graph vectors + neural embeddings (Maia) + BM25 for cross-game mistake archetypes & similar-position retrieval |
| **6** | **Multi-Dimensional Concept Elo + Grounded Coach Brief** | Abdi et al. (2019), Kim et al. (2025), Hebbar et al. (2026) | Per-skill mastery profile (Tactics, Tension, VOC/Clock, Conversion, Pawn Structures) + verified natural-language brief |
