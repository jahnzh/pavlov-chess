from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.analysis.stockfish_engine import StockfishService
from app.api import agent, auth, feedback, games, insights, openings, play, puzzles, sparring, sync_settings, training
from app.config import FRONTEND_DIST_DIR, STOCKFISH_PATH, USERS_DB_DIR
from app.db.auth_db import SESSION_COOKIE_NAME, get_user_by_session, init_auth_db, resolve_user_db_path
from app.db.database import CURRENT_DB_PATH, CURRENT_USER_ID, init_db
from app.db.puzzle_bank import init_puzzle_bank_db
from app.db.research_db import init_research_db
from app.db.seed import seed_master_reference_games
from app.services.worker import worker


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_auth_db()
    init_research_db()
    init_puzzle_bank_db()
    init_db()
    # Run safe online migrations on any existing per-user SQLite databases as well
    if USERS_DB_DIR.exists():
        for udb in sorted(USERS_DB_DIR.glob("*.db")):
            try:
                init_db(udb)
            except Exception:
                pass
    seed_master_reference_games()
    await worker.start()
    try:
        yield
    finally:
        await worker.stop()
        StockfishService.get().close()


app = FastAPI(
    title="Caissa Lab — Beyond-Stockfish Chess Training API",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def tenant_auth_middleware(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and not path.startswith("/api/auth/") and path != "/api/health":
        user = get_user_by_session(request.cookies.get(SESSION_COOKIE_NAME))
        if not user:
            return JSONResponse({"detail": "Authentication required"}, status_code=401)
        if user.get("live_game") and path.startswith((
            "/api/agent/", "/api/openings/", "/api/sparring/", "/api/training/explain-move",
            "/api/games/piece-shap", "/api/games/eval-fen", "/api/games/similar",
        )):
            return JSONResponse({"detail": "Analysis is paused during live games."}, status_code=409)
        db_p = resolve_user_db_path(user["db_filename"])
        tok_db = CURRENT_DB_PATH.set(db_p)
        tok_uid = CURRENT_USER_ID.set(int(user["id"]))
        try:
            return await call_next(request)
        finally:
            CURRENT_DB_PATH.reset(tok_db)
            CURRENT_USER_ID.reset(tok_uid)
    return await call_next(request)


app.include_router(auth.router)
app.include_router(agent.router)
app.include_router(feedback.router)
app.include_router(games.router)
app.include_router(play.router)
app.include_router(training.router)
app.include_router(puzzles.router)
app.include_router(sparring.router)
app.include_router(openings.router)
app.include_router(insights.router)
app.include_router(sync_settings.router)


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "stockfish_ready": STOCKFISH_PATH.exists(),
        "currently_analyzing": worker.current_analyzing_game_id,
    }


# Serve built PWA frontend in self-hosted single-container/production mode!
if FRONTEND_DIST_DIR.exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
    icons_dir = FRONTEND_DIST_DIR / "icons"
    if icons_dir.exists():
        app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="icons")

    @app.get("/manifest.webmanifest")
    def serve_manifest():
        return FileResponse(
            str(FRONTEND_DIST_DIR / "manifest.webmanifest"),
            media_type="application/manifest+json",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

    @app.get("/sw.js")
    def serve_sw():
        return FileResponse(
            str(FRONTEND_DIST_DIR / "sw.js"),
            media_type="application/javascript",
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Service-Worker-Allowed": "/",
            },
        )

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith(("api/", "assets/", "icons/")):
            raise HTTPException(status_code=404, detail="Not found")
        return FileResponse(
            str(FRONTEND_DIST_DIR / "index.html"),
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )
