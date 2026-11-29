from contextlib import asynccontextmanager
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.routing import APIRouter
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.routers import admin, auth, exercises, nutrition, routines, sync

# frontend/dist lives two levels above main.py (src/backend/app/main.py → src/frontend/dist)
_FRONTEND_DIST = Path(__file__).parent.parent.parent / "frontend" / "dist"


class _SPAFiles(StaticFiles):
    """Serve index.html for any path that doesn't match a static file."""

    async def get_response(self, path: str, scope):
        try:
            resp = await super().get_response(path, scope)
            # Prevent browsers from caching index.html so they always get
            # the latest version after a deploy.
            if path in ("", ".", "index.html"):
                resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
            return resp
        except StarletteHTTPException as exc:
            if exc.status_code == 404:
                resp = FileResponse(str(_FRONTEND_DIST / "index.html"))
                resp.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
                return resp
            raise


@asynccontextmanager
async def lifespan(app: FastAPI):
    cfg = Config("alembic.ini")
    command.upgrade(cfg, "head")
    from app.scripts.import_catalog import main as import_catalog
    import_catalog()
    yield


app = FastAPI(title="GymLog API", version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=86400,
)

# All API routes grouped under /api so they don't conflict with frontend SPA routes.
# The Cloudflare Pages proxy (functions/api/[[path]].js) forwards /api/* unchanged.
api_router = APIRouter(prefix="/api")
api_router.include_router(auth.router)
api_router.include_router(exercises.router)
api_router.include_router(routines.router)
api_router.include_router(sync.router)
api_router.include_router(admin.router)
api_router.include_router(nutrition.router)


@api_router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "version": "0.3.0"}


app.include_router(api_router)

# Serve the React SPA for all non-API paths (must be mounted AFTER the API router).
if _FRONTEND_DIST.exists():
    app.mount("/", _SPAFiles(directory=str(_FRONTEND_DIST), html=True), name="spa")
