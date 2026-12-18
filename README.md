# Pavlov

Pavlov is a self-hosted chess trainer for desktop and mobile. It imports your games from Lichess, Chess.com or PGN and turns positions from those games into spaced reviews.

## Play on Lichess

Open **Play → Connect Lichess** and authorize the [Lichess Board API](https://lichess.org/api#tag/Board) with your human account. This permission is separate from importing games by username. Choose **Anyone** for rapid or classical matchmaking, or challenge a friend by username. Casual is the default. Use **Resume a game** to pick up a compatible standard game.

During play the live board shows clocks and moves. Coaching, engine suggestions and evaluations are unavailable. After a completed game Pavlov imports the result into Game Studio and queues review if automatic analysis is enabled. Aborted games are skipped.

Serve Pavlov over HTTPS or localhost. Preserve the original Host header, allow the OAuth callback at `/api/play/callback` and disable proxy buffering for `/api/play/`. Run one backend process because pending OAuth requests and matchmaking are in memory. Protect `backend/data/auth.db` and its backups. It holds the `board:play` access tokens outside individual game backups. **Disconnect** revokes play access and leaves imported games intact.

## Review a game

Open Game Studio and select a move in the Coach Brief. Hover over a linked observation for the supporting numbers, or tap it on mobile. Standout moves show the resulting board. Suggestions take you back to the decision. A piece comparison opens Piece Impact and shows how much each piece contributed relative to its usual material value.

Select **Learn from your mistakes** in Game Studio to replay your inaccuracies, mistakes, misses and blunders in order. On mobile, open **Analysis & coach** to start. Try a better move, ask for a hint or reveal the solution. At the end you can retry any positions you needed help with.

Stockfish evaluates the position. Maia predicts moves a player at a given rating might choose. When Maia’s first choice costs at least eight percentage points of estimated winning chances, the chart marks the position with a diamond. Insights tracks how often you chose Stockfish’s move, Maia’s move or an alternative.

## Train

- **Resist the Bait** lets you practice finding a stronger response to a tempting move from your games.
- **Opening Explorer** combines your games, online databases and Polyglot books. Compare candidate moves against Maia’s likely replies at a chosen rating.
- **Trainer** schedules puzzle and repertoire reviews using FSRS.
- **Sparring** lets you play Maia or Stockfish from the opening or a position you want to retry.

## Run locally

Use Python 3.12, Node.js 22, Git and Stockfish 19. Install the Stockfish executable for your CPU at `backend/bin/stockfish`, or set `CAISSA_STOCKFISH_PATH` to its absolute path.

```bash
git clone https://github.com/jahnzh/pavlov-chess.git
cd pavlov-chess
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
(cd frontend && npm ci)
HOST=127.0.0.1 ./dev.sh --build
```

Open [Pavlov on localhost](http://127.0.0.1:8000) and create the first administrator account before sharing access. Admins can invite other users. In Sync & Setup, connect a chess account or import a PGN. The first Maia analysis needs internet access to download the model. The optional Lichess puzzle importer uses curl and zstd.

### Docker Compose

The Dockerfile targets x86-64 Linux and downloads Stockfish during the build. Run `docker compose up -d --build` and open the same local address. Compose stores app data in the `caissa_data` volume.

### Data and optional services

Account data, games, settings, reviews, and uploaded books live under `backend/data/`. Keep this directory private. Full database backups may include API keys and sync tokens. The built-in Coach Brief works without a language model. If you enable an external AI coach, position and game context may be sent to the configured provider.

## Development

Run `./dev.sh --dev` for FastAPI and the Vite dev server. Run these checks from the repository root.

```bash
(cd backend && .venv/bin/python -m unittest discover -s tests)
(cd frontend && npm run build)
```

See the notes on [analysis](docs/research/beyond-stockfish-analysis.md), [opening practice](docs/research/opening-pedagogy-and-adaptive-gamification.md) and [board design](docs/research/tactile-chess-ux-design-system.md).
