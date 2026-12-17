from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/
PROJECT_ROOT = BASE_DIR.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

BOOKS_DIR = DATA_DIR / "books"
BOOKS_DIR.mkdir(parents=True, exist_ok=True)

USERS_DB_DIR = DATA_DIR / "users"
USERS_DB_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = Path(os.environ.get("CAISSA_DB_PATH", str(DATA_DIR / "caissa.db")))
AUTH_DB_PATH = Path(os.environ.get("CAISSA_AUTH_DB_PATH", str(DATA_DIR / "auth.db")))
PUZZLE_BANK_DB_PATH = Path(os.environ.get("CAISSA_PUZZLE_BANK_DB_PATH", str(DATA_DIR / "puzzle_bank.db")))
STOCKFISH_PATH = Path(os.environ.get("CAISSA_STOCKFISH_PATH", str(BASE_DIR / "bin" / "stockfish")))
FRONTEND_DIST_DIR = PROJECT_ROOT / "frontend" / "dist"

USER_AGENT = "Pavlov/1.0 (self-hosted chess trainer; https://github.com/jahnzh/pavlov-chess)"

# Engine analysis defaults (tuned for ~6-8s/game on 4-core CPU; 128MB Hash keeps variation trees warm!)
STOCKFISH_THREADS = int(os.environ.get("CAISSA_SF_THREADS", "2"))
STOCKFISH_HASH_MB = int(os.environ.get("CAISSA_SF_HASH", "128"))
STOCKFISH_MAIN_DEPTH = int(os.environ.get("CAISSA_SF_DEPTH", "11"))
STOCKFISH_EXTRA_DEPTH = int(os.environ.get("CAISSA_SF_EXTRA_DEPTH", "9"))
MAIA3_MODEL_NAME = os.environ.get("CAISSA_MAIA3_MODEL", "maia3-5m")
