from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException


@dataclass
class APIError(Exception):
    status_code: int
    code: str
    message: str
    details: Any = None


def request_id(request: Request) -> str:
    value = getattr(request.state, "request_id", None)
    if value:
        return value
    return request.headers.get("X-Request-ID") or str(uuid4())


def error_payload(request: Request, code: str, message: str, details: Any = None) -> dict[str, Any]:
    return {
        "error": {
            "code": code,
            "message": message,
            "details": details if details is not None else {},
            "request_id": request_id(request),
        }
    }


def api_error_handler(request: Request, exc: APIError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content=error_payload(request, exc.code, exc.message, exc.details),
        headers={"X-Request-ID": request_id(request)},
    )


def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    details = [
        {
            "loc": list(error.get("loc", ())),
            "message": error.get("msg", "Invalid value"),
            "type": error.get("type"),
        }
        for error in exc.errors()
    ]
    return JSONResponse(
        status_code=422,
        content=error_payload(request, "validation_error", "Request validation failed", details),
        headers={"X-Request-ID": request_id(request)},
    )


def http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    status = exc.status_code
    code = "not_found" if status == 404 else "http_error"
    message = "Not found" if status == 404 else str(exc.detail or "Request failed")
    return JSONResponse(
        status_code=status,
        content=error_payload(request, code, message),
        headers={"X-Request-ID": request_id(request)},
    )


def unhandled_error_handler(request: Request, _exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=500,
        content=error_payload(request, "internal_error", "Internal server error"),
        headers={"X-Request-ID": request_id(request)},
    )
