"""Serve referenced, normalized images; draft images require staff access."""

from fastapi import APIRouter, Request
from sqlalchemy import select
from starlette.responses import FileResponse

from app.api.dependencies import DatabaseSession, SessionToken
from app.models import Product, ProductImage, UserRole
from app.services.auth import current_user
from app.services.product_images import stored_path
from app.services.products import public_product_query
from app.services.staff_catalog_common import missing

router = APIRouter(tags=["Images"])


@router.get("/uploads/{filename}", response_class=FileResponse)
def uploaded_image(
    filename: str, request: Request, session: DatabaseSession, token: SessionToken
) -> FileResponse:
    path = stored_path(f"/uploads/{filename}", request.app.state.settings)
    if path is None or not path.is_file():
        raise missing("IMAGE_NOT_FOUND")
    product_id = session.scalar(
        select(ProductImage.product_id).where(ProductImage.url == f"/uploads/{filename}")
    )
    if product_id is None:
        raise missing("IMAGE_NOT_FOUND")
    visible = session.scalar(
        public_product_query().with_only_columns(Product.id).where(Product.id == product_id)
    )
    if visible is None and (
        token is None
        or current_user(session, token).role
        not in {
            UserRole.STAFF,
            UserRole.ADMIN,
        }
    ):
        raise missing("IMAGE_NOT_FOUND")
    return FileResponse(
        path,
        media_type="image/webp",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "Vary": "Cookie",
        },
    )
