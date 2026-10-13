"""Multipart parsing after role checks and bounded body reception."""

from fastapi import APIRouter, Depends, Request
from python_multipart.exceptions import MultipartParseError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException

from app.api.dependencies import DatabaseSession, SessionToken, require_roles
from app.api.v1.staff_catalog import parse_id
from app.core.errors import ApiError, error_response_docs
from app.models import UserRole
from app.schemas.staff_catalog import ImageOrderInput, StaffProductResponse
from app.services import product_images

router = APIRouter(
    prefix="/staff/products",
    tags=["Staff images"],
    dependencies=[Depends(require_roles(UserRole.STAFF, UserRole.ADMIN))],
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("Staff access or CSRF protection failed"),
        404: error_response_docs("The product or image is unavailable"),
        409: error_response_docs("Image order, count or product state conflicts"),
        413: error_response_docs("The upload exceeds configured limits"),
    },
)


@router.post(
    "/{product_id}/images",
    response_model=StaffProductResponse,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["files"],
                        "additionalProperties": False,
                        "properties": {
                            "files": {
                                "type": "array",
                                "minItems": 1,
                                "maxItems": 8,
                                "items": {"type": "string", "format": "binary"},
                            }
                        },
                    }
                }
            },
        },
    },
)
async def upload_images(
    product_id: str, request: Request, session: DatabaseSession, token: SessionToken
) -> StaffProductResponse:
    identifier = parse_id(product_id, "PRODUCT_NOT_FOUND")
    settings = request.app.state.settings
    if (
        request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        != "multipart/form-data"
    ):
        raise ApiError(422, "VALIDATION_ERROR", "Требуется multipart-загрузка.")
    try:
        async with request.form(
            max_files=8, max_fields=0, max_part_size=settings.max_upload_size
        ) as form:
            parts = form.multi_items()
            if not parts or any(
                name != "files" or not isinstance(file, UploadFile) for name, file in parts
            ):
                raise ApiError(422, "VALIDATION_ERROR", "Выберите изображения для загрузки.")
            normalized: list[bytes] = []
            for _, file in parts:
                assert isinstance(file, UploadFile)
                data = await file.read(settings.max_upload_size + 1)
                normalized.append(
                    await run_in_threadpool(
                        product_images.normalize_image, data, file.content_type, settings
                    )
                )
    except HTTPException, MultipartParseError:
        raise ApiError(422, "VALIDATION_ERROR", "Некорректная загрузка изображений.") from None
    return await run_in_threadpool(
        product_images.upload_images, session, token, identifier, normalized, settings
    )


@router.patch("/{product_id}/images/order", response_model=StaffProductResponse)
def arrange_images(
    product_id: str, data: ImageOrderInput, session: DatabaseSession, token: SessionToken
) -> StaffProductResponse:
    return product_images.arrange_images(
        session, token, parse_id(product_id, "PRODUCT_NOT_FOUND"), data
    )


@router.delete("/{product_id}/images/{image_id}", response_model=StaffProductResponse)
def delete_image(
    product_id: str, image_id: str, request: Request, session: DatabaseSession, token: SessionToken
) -> StaffProductResponse:
    return product_images.delete_image(
        session,
        token,
        parse_id(product_id, "PRODUCT_NOT_FOUND"),
        parse_id(image_id, "IMAGE_NOT_FOUND"),
        request.app.state.settings,
    )
