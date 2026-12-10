from contextlib import asynccontextmanager
import json
from pathlib import Path
from sysconfig import get_path

from fastapi import FastAPI

from controller.auth_controller import router as auth_router
from controller.system_config_controller import router as system_config_router
from controller.system_setting_controller import router as system_setting_router
from controller.user_controller import router as user_router
from core.config import get_settings, load_env, reset_settings_cache
from core.error_handlers import register_exception_handlers
from core.middleware import RequestContextMiddleware
from core.logging import configure_logging, get_logger
from db.session import create_database_engine


def _load_route_groups() -> dict[str, dict[str, object]]:
    routes_file = Path(__file__).with_name("routes.json")
    if not routes_file.is_file():
        routes_file = Path(get_path("data")) / "share" / "vllm-ascend-dashboard" / "routes.json"
    return json.loads(routes_file.read_text(encoding="utf-8"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    load_env()
    reset_settings_cache()
    settings = get_settings()
    configure_logging()
    engine = create_database_engine(settings.database_url) if settings.database_url else None
    app.state.database_engine = engine
    get_logger(__name__).info(
        "api.started",
        env=settings.env,
        database_configured=engine is not None,
    )
    try:
        yield
    finally:
        if engine is not None:
            engine.dispose()


def create_app() -> FastAPI:
    load_env()
    settings = get_settings()
    route_groups = _load_route_groups()
    auth_prefix = str(route_groups["auth"]["prefix"])

    application = FastAPI(title=settings.app_title, lifespan=lifespan)
    application.add_middleware(
        RequestContextMiddleware,
        no_store_prefixes=(auth_prefix,),
    )
    register_exception_handlers(application)

    application.include_router(auth_router, **route_groups["auth"])
    application.include_router(user_router, **route_groups["users"])
    application.include_router(system_setting_router, **route_groups["system"])
    application.include_router(system_config_router, **route_groups["system_config"])
    return application


app = create_app()
