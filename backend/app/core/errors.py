"""Translate exceptions into public errors without exposing request data."""

from collections.abc import Mapping
from http import HTTPStatus
from typing import Any, get_args

from fastapi import FastAPI, Request
from fastapi.dependencies.models import Dependant
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, JsonValue
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

from app.core.request_context import REQUEST_ID_HEADER, get_request_id
from app.schemas.errors import ErrorInfo, ErrorResponse

HTTP_ERRORS: dict[int, tuple[str, str]] = {
    400: ("BAD_REQUEST", "Некорректный запрос."),
    401: ("AUTH_REQUIRED", "Необходимо войти в аккаунт."),
    403: ("FORBIDDEN", "Недостаточно прав для выполнения операции."),
    404: ("NOT_FOUND", "Запрашиваемый ресурс не найден."),
    405: ("METHOD_NOT_ALLOWED", "Метод запроса не поддерживается."),
    409: ("CONFLICT", "Данные изменились. Обновите страницу и попробуйте ещё раз."),
    422: ("VALIDATION_ERROR", "Проверьте поля запроса."),
    429: ("RATE_LIMITED", "Слишком много запросов. Попробуйте позже."),
    500: ("INTERNAL_ERROR", "Не удалось выполнить запрос. Попробуйте ещё раз."),
    503: ("UNAVAILABLE", "Сервис временно недоступен. Попробуйте ещё раз."),
}
VALIDATION_CODES = {
    "missing": "REQUIRED",
    "string_too_short": "TOO_SHORT",
    "string_too_long": "TOO_LONG",
}


class ApiError(Exception):
    """An expected failure with explicitly public message and details.

    Services must not put raw exceptions, input values or secrets in these fields.
    """

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: dict[str, JsonValue] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        if not 400 <= status_code <= 599:
            raise ValueError("An API error must use an HTTP error status")
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details if details is not None else {}
        self.headers = headers


def error_response(
    request: Request,
    status_code: int,
    code: str,
    message: str,
    *,
    details: dict[str, JsonValue] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    request_id = get_request_id(request)
    body = ErrorResponse(
        error=ErrorInfo(code=code, message=message, details=details or {}),
        request_id=request_id,
    )
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(mode="json"),
        headers={**(headers or {}), "Cache-Control": "no-store", REQUEST_ID_HEADER: request_id},
    )


def model_field_names(annotation: object) -> set[str]:
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return {field.alias or name for name, field in annotation.model_fields.items()}
    return {name for argument in get_args(annotation) for name in model_field_names(argument)}


def declared_fields(dependant: Dependant) -> dict[str, set[str]]:
    """Only schema-declared top-level names are safe to return to the caller."""
    fields = {
        location: {
            name
            for param in params
            for name in {param.alias, *model_field_names(param.field_info.annotation)}
        }
        for location, params in (
            ("body", dependant.body_params),
            ("query", dependant.query_params),
            ("path", dependant.path_params),
            ("header", dependant.header_params),
            ("cookie", dependant.cookie_params),
        )
    }
    for dependency in dependant.dependencies:
        for location, names in declared_fields(dependency).items():
            fields[location].update(names)
    return fields


def validation_fields(request: Request, exception: RequestValidationError) -> dict[str, JsonValue]:
    route = request.scope.get("route")
    if not isinstance(route, APIRoute):
        return {}
    allowed = declared_fields(route.dependant)
    fields: dict[str, JsonValue] = {}
    for error in exception.errors():
        location = error.get("loc", ())
        if len(location) < 2:
            continue
        source, field = location[:2]
        # Extra fields and dictionary keys may contain passwords or other input data.
        if source in allowed and isinstance(field, str) and field in allowed[source]:
            fields.setdefault(field, VALIDATION_CODES.get(error.get("type", ""), "INVALID"))
    return fields


async def handle_api_error(request: Request, exception: Exception) -> JSONResponse:
    assert isinstance(exception, ApiError)
    return error_response(
        request,
        exception.status_code,
        exception.code,
        exception.message,
        details=exception.details,
        headers=exception.headers,
    )


async def handle_http_error(request: Request, exception: Exception) -> JSONResponse:
    assert isinstance(exception, HTTPException)
    # HTTPException.detail can contain internal data; public domain messages use ApiError.
    code, message = HTTP_ERRORS.get(
        exception.status_code,
        HTTP_ERRORS[500] if exception.status_code >= 500 else ("HTTP_ERROR", "Запрос отклонён."),
    )
    return error_response(request, exception.status_code, code, message, headers=exception.headers)


async def handle_validation_error(request: Request, exception: Exception) -> JSONResponse:
    assert isinstance(exception, RequestValidationError)
    code, message = HTTP_ERRORS[422]
    return error_response(
        request, 422, code, message, details={"fields": validation_fields(request, exception)}
    )


async def handle_internal_error(request: Request, exception: Exception) -> JSONResponse:
    code, message = HTTP_ERRORS[500]
    return error_response(request, 500, code, message)


def register_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, handle_api_error)
    app.add_exception_handler(HTTPException, handle_http_error)
    app.add_exception_handler(RequestValidationError, handle_validation_error)
    app.add_exception_handler(Exception, handle_internal_error)


def error_response_docs(description: str) -> dict[str, Any]:
    return {
        "model": ErrorResponse,
        "description": description,
        "headers": {
            REQUEST_ID_HEADER: {
                "description": "Server-generated request identifier",
                "schema": {"type": "string", "format": "uuid"},
            },
        },
    }


def error_responses() -> dict[int | str, dict[str, Any]]:
    """Describe common failures without FastAPI's default validation envelope."""
    return {
        status: error_response_docs(description)
        for status, description in (
            ("4XX", "The request could not be accepted"),
            (422, "Request validation failed"),
            (500, HTTPStatus.INTERNAL_SERVER_ERROR.phrase),
        )
    }
