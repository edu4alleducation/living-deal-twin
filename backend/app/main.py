from __future__ import annotations

import uuid
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.compliance_saved import router as compliance_saved_router
from app.api.compliance_search import router as compliance_search_router
from app.api.delivery import router as delivery_router
from app.api.operations import router as operations_router
from app.api.providers import router as providers_router
from app.api.routes import router
from app.api.schemas import CONTRACT_ONLY_SCHEMAS, ErrorEnvelope
from app.api.web_sessions import router as web_session_router
from app.api.workspace_files import router as files_router
from app.api.workflows import router as workflow_router
from app.api.workspace_views import router as workspace_views_router
from app.db.session import engine
from app.errors import (
    APIError,
    api_error_handler,
    http_error_handler,
    unhandled_error_handler,
    validation_error_handler,
)
from app.integrations.feishu import router as feishu_router


def _inject_contract_only_schemas(document: dict[str, Any]) -> None:
    components = document.setdefault("components", {}).setdefault("schemas", {})
    for name, model in CONTRACT_ONLY_SCHEMAS.items():
        if name in components:
            continue
        schema = model.model_json_schema(ref_template="#/components/schemas/{model}")
        defs = schema.pop("$defs", {})
        for definition_name, definition in defs.items():
            components.setdefault(definition_name, definition)
        description = schema.get("description", "")
        schema["description"] = (
            description + " Contract-only schema; no mutation route is enabled."
        ).strip()
        components[name] = schema


def create_app() -> FastAPI:
    app = FastAPI(
        title="Living Deal Twin API",
        version="0.1.0",
        description="Evidence, scenario previews and case updates for 商机分身.",
        docs_url="/docs",
        redoc_url="/redoc",
    )
    app.include_router(compliance_search_router)
    app.include_router(compliance_saved_router)
    app.include_router(router)
    from app.api.conversations import router as conversations_router

    app.include_router(web_session_router)
    app.include_router(conversations_router)
    app.include_router(files_router)
    app.include_router(workflow_router)
    app.include_router(delivery_router)
    from app.api.sales_quotes import router as sales_quotes_router

    app.include_router(sales_quotes_router)
    app.include_router(workspace_views_router)
    app.include_router(providers_router)
    app.include_router(feishu_router)
    app.include_router(operations_router)
    app.add_exception_handler(APIError, api_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(StarletteHTTPException, http_error_handler)
    app.add_exception_handler(Exception, unhandled_error_handler)

    @app.middleware("http")
    async def request_id_middleware(request: Request, call_next):
        request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
        request.state.request_id = request_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        return response

    @app.get("/healthz", tags=["operations"], response_model=dict[str, str])
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.get(
        "/readyz",
        tags=["operations"],
        response_model=dict[str, str],
        responses={503: {"model": ErrorEnvelope, "description": "Database is not ready"}},
    )
    def readyz() -> dict[str, str]:
        try:
            with engine.connect() as connection:
                connection.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            raise APIError(503, "not_ready", "Database is not ready", {}) from exc
        return {"status": "ok"}

    original_openapi = app.openapi

    def openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        document = original_openapi()
        _inject_contract_only_schemas(document)
        app.openapi_schema = document
        return document

    app.openapi = openapi  # type: ignore[method-assign]
    return app


app = create_app()
