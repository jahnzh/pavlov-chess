# Opening Learning Psychology, DAG-Aware SRS, Adaptive Pedagogy & Evidence-Based Gamification

> **Purpose:** Primary-source cognitive science and educational psychology foundation for Caissa Lab's Opening Trainer, Personalized Puzzle Engine, Adaptive Teaching Policy, and Motivation System.

---

## 1. Cognitive Psychology of Learning Chess Openings

### 1.1 Template Theory & Conceptual Encoding
* **Chase & Simon (1973)** (*Cognitive Psychology*, 4:55–81) and **Gobet & Simon (1996)** (*Cognitive Psychology*, 31:1–40; Template Theory / CHREST) establish that masters represent openings not as flat move strings, but as **templates**: an invariant **core** (pawn structure + king/piece skeleton) plus variable **slots** linked directly to strategic plans and tactical motifs. Creating a new LTM chunk takes ~8s; filling a slot in an activated template takes ~250ms.
* **Cooke, Atlas, Lane, & Berger (1993)** (*Am. J. Psychol.*, 106:321–351) proved that presenting a high-level conceptual/strategic description **before** viewing a board significantly improves recall over presenting it afterward—top-down schemas drive perceptual encoding.
* **Lane & Chang (2018)** (*Memory & Cognition*, 46:337–348) showed declarative conceptual knowledge predicts chess memory ($r=.67$, +16% unique variance beyond hours of experience), while **Chassy & Gobet (2011)** (*PLoS ONE*, 6:e26692; 76,562 games) confirmed sequence knowledge scales linearly with Elo ($R^2 = 0.99$). **Synthesis:** Anchor sequence retrieval directly onto semantic plan templates.

### 1.2 Breaking *Einstellung* (Autopilot Blindness)
* **Bilalić, McLeod, & Gobet (2008a, *Cognition*; 2008b, *Cognitive Psychology*):** Eye-tracking proved that familiar schemas unconsciously lock gaze onto habitual squares, costing up to **~3 SD (~600 Elo)** in problem-solving flexibility when a subtle board change invalidates the familiar move.
* **Design law:** Inject **anti-*Einstellung* discriminative contrast drills** (juxtaposing near-identical move orders like `1.e4 c6 2.Nf3 d5` vs. `1.e4 c6 2.d4 d5`) so autopilot triggers get caught and repaired.

### 1.3 Retrieval Practice, Blocked-to-Interleaved Schedules & Errorful Learning
* **Testing Effect:** Roediger & Karpicke (2006, *Psych. Sci.*); Rowland (2014, *Psych. Bull.*, $g = 0.50$); Yang et al. (2021, $g = 0.50$). Active cold retrieval vastly beats passive line replay.
* **Blocked-to-Interleaved Progression:** Carvalho & Goldstone (2014, 2015); Yan et al. (2017, *JEP: Applied*); Brunmair & Richter (2019, *Psych. Bull.*, overall $g = 0.42$, visual categories $g = 0.67$); Rohrer et al. (2020, $d = 0.83$). **Short miniblocks** help induce a brand-new opening family schema, after which **interleaved active retrieval** across confusable sibling branches maximizes discrimination.
* **Elaborative Interrogation ("Why / Why Not?"):** Pressley et al. (1987, 1988, $>1\text{ SD}$ on confusable facts); Bisra et al. (2018, $g = 0.55$). Explaining *why* a move works and *why* the tempting magnet fails directly neutralizes confusable-branch interference.
* **Errorful Attempt + Hypercorrection:** Kornell, Hays, & Bjork (2009); Hays et al. (2013); Butterfield & Metcalfe (2001); Metcalfe (2017). Attempting a move and failing—followed by **immediate concrete refutation feedback**—potentiates subsequent learning, especially when high-confidence errors trigger metacognitive surprise (**hypercorrection**). Conversely, verifying **low-confidence correct answers** doubles retention (Butler, Karpicke, & Roediger, 2008).

### 1.4 DAG-Aware FSRS Scheduling (Solving the Tree Dependency Problem)
* **FSRS / DSR Core:** Ye, Su, & Cao (2022, *ACM SIGKDD*); Su et al. (2023, *IEEE TKDE*). Power-law forgetting $R(t, S) = (1 + \frac{19}{81}\frac{t}{S})^{-0.5}$ cuts review load ~20–30% vs. SM-2 and prevents ease hell.
* **Tree / DAG Adjustments:**
  1. **FIRe-style Upward Implicit Credit (Skycak 2023):** Reviewing a deep leaf credits traversed ancestors fractionally so opening roots don't spam the queue.
  2. **Cold-Entry Probes vs. Serial Chaining:** Replaying from move 1 artificially inflates retrievability at ply 10 via motor priming. Cold-entry probes jump straight to the target position to verify true transposition-resilient stability.
  3. **Fan Effect (Anderson 1974) & Retrieval-Induced Forgetting (Anderson, Bjork, & Bjork 1994; Murayama et al. 2014, $g=0.35$):** High-fan branching tabiyas get higher initial difficulty priors; drilling one main branch risks inhibiting sibling sidelines unless siblings are dispersed in routine reviews and interleaved during targeted confusion repair.

---

## 2. Evidence-Based Adaptive Teaching Styles (Zero VARK Pseudoscience)

* **Pashler et al. (2008, *PSPI*):** Static VARK learning styles lack crossover experimental evidence. Adapt instead along **three empirically validated axes**:
  1. **Expertise Reversal & Adaptive Worked-Example Fading** (Kalyuga et al., 2003; Salden et al., 2010; Barbieri et al., 2023, $g=0.48$):
     * *New items (`reps = 0`):* Guided schema + visual target hint / worked example.
     * *Developing (`reps 1–2`):* Faded scaffolding (conceptual cue on demand).
     * *Automated (`stability ≥ 7d`):* Pure unguided retrieval (removes redundancy overload that actively hurts experienced learners).
  2. **The 85% Rule + ZPDES Contextual Bandit** (Wilson et al., 2019, *Nature Communications* — optimal learning gradient at `84.13%` accuracy / `15.87%` error rate; Clément et al., 2015, ZPDES; Williams et al., 2016, AXIS Thompson Sampling; Doroudi et al., 2019):
     * Dynamically calibrates session mix toward ~85% success and uses a **Thompson-Sampling Bandit** over 4 pedagogical framings (*Conceptual Plan First*, *Counterfactual Refutation*, *Personal Game Anchor*, *Minimal Socratic*) optimizing actual learner retention & speed.
  3. **KLI Knowledge-Type Alignment** (Koedinger et al., 2012, *Cognitive Science*): Fluency moves → spaced retrieval; tactical induction → interleaved varied puzzles; strategic sense-making → elaborative "why" prompts.

---

## 3. SDT-Aligned, Hexad-Adaptive Gamification

* **Overjustification Warning:** Deci, Koestner, & Ryan (1999, *Psych. Bull.*, $k=128$) found expected engagement/completion rewards significantly undermine intrinsic motivation ($d = -0.36$ to $-0.40$), while informational competence feedback enhances it ($d = +0.33$). Hanus & Fox (2015) confirmed mandatory badges/leaderboards lowered final exam scores via lost intrinsic motivation.
* **What Actually Works:** Sailer & Homner (2020, *Educ. Psych. Rev.*) meta-analysis found significant gains (cognitive $g = 0.49$, motivational $g = 0.36$, behavioral $g = 0.25$), especially when combining **competence graphs** (Sailer et al., 2017) with **meaningful narrative/goal framing** (e.g., patching a real Elo leak from your games!).
* **Hexad Tailoring & Avoiding Mismatch Penalties:** Tondello et al. (2016, 2019); Lavoué et al. (2019) proved counter-adapted mechanics *increase amotivation*. Caissa Lab therefore exposes 4 switchable + behavior-adaptive modes: **Achiever (Mastery Graphs)**, **Explorer (Open Discovery)**, **Quest (Forgiving Weekly Cadence + Streak Shield)**, and **Zen (Zero Gamification Chrome)**.
* **Forgiving Cadence & Streak Repair:** Silverman & Barasch (2023, *JCR*) showed broken streaks cause steep abandonment cliffs and goal displacement, while **repair/shield mechanics** attenuate collapse. All XP/cadence credit is mastery-gated to prevent Baker et al. (2004) "gaming the system."
