"""Verified image storage with compensating cleanup around catalog transactions."""

import logging
import re
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.models import Product, ProductImage, ProductStatus
from app.schemas.staff_catalog import ImageOrderInput, StaffProductResponse
from app.services.staff_catalog_common import (
    conflict,
    lock_product,
    lock_staff,
    missing,
    staff_change,
)
from app.services.staff_products import ensure_editable, read_product

logger = logging.getLogger("midori.uploads")
ALLOWED_FORMATS = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}
STORED_NAME = re.compile(r"[0-9a-f]{32}\.webp")


def invalid_image() -> ApiError:
    return ApiError(422, "INVALID_IMAGE", "Изображение не поддерживается или повреждено.")


def normalize_image(data: bytes, content_type: str | None, settings: Settings) -> bytes:
    if len(data) > settings.max_upload_size:
        raise ApiError(413, "UPLOAD_TOO_LARGE", "Превышен размер изображения.")
    try:
        with Image.open(BytesIO(data), formats=list(ALLOWED_FORMATS)) as image:
            if (
                ALLOWED_FORMATS.get(image.format or "") != content_type
                or image.width * image.height > settings.max_upload_pixels
                or getattr(image, "n_frames", 1) != 1
            ):
                raise invalid_image()
            image.verify()
        with Image.open(BytesIO(data), formats=list(ALLOWED_FORMATS)) as image:
            image.load()
            with ImageOps.exif_transpose(image) as oriented:
                mode = (
                    "RGBA"
                    if "A" in oriented.getbands() or "transparency" in oriented.info
                    else "RGB"
                )
                with oriented.convert(mode) as clean:
                    output = BytesIO()
                    # Re-encoding drops filenames, appended payloads and source metadata.
                    clean.save(output, format="WEBP", quality=88, method=4)
                    result = output.getvalue()
        if len(result) > settings.max_upload_size:
            raise ApiError(413, "UPLOAD_TOO_LARGE", "Превышен размер изображения.")
        return result
    except (
        OSError,
        ValueError,
        SyntaxError,
        UnidentifiedImageError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ):
        raise invalid_image() from None


def remove_files(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError as error:
            logger.error(
                "Upload cleanup failed",
                extra={"event": "upload_cleanup_failed", "exception_type": type(error).__name__},
            )


def cleanup_failed_upload(session: Session, product_id: int, created: list[Path]) -> None:
    if not created:
        return
    try:
        # A lost commit acknowledgement can mean the transaction actually succeeded.
        # Verify independently before deleting files; the failed session may be unusable.
        with Session(bind=session.get_bind()) as verification:
            verification.execute(text("SET LOCAL lock_timeout = '5s'"))
            # Wait for any in-flight COMMIT to finish before observing its references.
            verification.scalar(
                select(Product.id).where(Product.id == product_id).with_for_update()
            )
            referenced = set(
                verification.scalars(
                    select(ProductImage.url).where(
                        ProductImage.url.in_([f"/uploads/{path.name}" for path in created])
                    )
                )
            )
    except SQLAlchemyError as error:
        logger.error(
            "Upload cleanup deferred",
            extra={"event": "upload_cleanup_failed", "exception_type": type(error).__name__},
        )
        return
    remove_files([path for path in created if f"/uploads/{path.name}" not in referenced])


def stored_path(url: str, settings: Settings) -> Path | None:
    name = url.removeprefix("/uploads/")
    if not url.startswith("/uploads/") or STORED_NAME.fullmatch(name) is None:
        return None
    path = settings.upload_dir / name
    if path.resolve().parent != settings.upload_dir.resolve() or path.is_symlink():
        return None
    return path


def image_rows(session: Session, product_id: int) -> list[ProductImage]:
    return list(
        session.scalars(
            select(ProductImage)
            .where(ProductImage.product_id == product_id)
            .order_by(ProductImage.position, ProductImage.id)
            .execution_options(populate_existing=True)
        )
    )


def upload_images(
    session: Session, token: str | None, product_id: int, images: list[bytes], settings: Settings
) -> StaffProductResponse:
    created: list[Path] = []
    try:
        with staff_change(session):
            lock_staff(session, token)
            product, _ = lock_product(session, product_id)
            ensure_editable(product)
            existing = image_rows(session, product_id)
            if not images or len(existing) + len(images) > 8:
                raise conflict("IMAGE_LIMIT_EXCEEDED")
            settings.upload_dir.mkdir(parents=True, exist_ok=True)
            for index, data in enumerate(images):
                path = settings.upload_dir / f"{uuid4().hex}.webp"
                with path.open("xb") as destination:
                    created.append(path)
                    destination.write(data)
                session.add(
                    ProductImage(
                        product_id=product_id,
                        url=f"/uploads/{path.name}",
                        alt=product.name,
                        position=len(existing) + index,
                        is_primary=not existing and index == 0,
                    )
                )
            product.updated_at = func.clock_timestamp()
            session.flush()
            response = read_product(session, product_id)
        return response
    except Exception:
        cleanup_failed_upload(session, product_id, created)
        raise


def arrange_images(
    session: Session, token: str | None, product_id: int, data: ImageOrderInput
) -> StaffProductResponse:
    with staff_change(session):
        lock_staff(session, token)
        product, _ = lock_product(session, product_id)
        ensure_editable(product)
        images = image_rows(session, product_id)
        if (
            len(set(data.image_ids)) != len(data.image_ids)
            or set(data.image_ids) != {image.id for image in images}
            or data.primary_image_id not in data.image_ids
        ):
            raise conflict("IMAGE_ORDER_CONFLICT")
        # Clear the partial unique index before assigning a different primary image.
        session.execute(
            update(ProductImage)
            .where(ProductImage.product_id == product_id)
            .values(is_primary=False)
        )
        by_id = {image.id: image for image in images}
        for position, image_id in enumerate(data.image_ids):
            image = by_id[image_id]
            image.position = position
            image.is_primary = image_id == data.primary_image_id
        product.updated_at = func.clock_timestamp()
        session.flush()
        response = read_product(session, product_id)
    return response


def delete_image(
    session: Session, token: str | None, product_id: int, image_id: int, settings: Settings
) -> StaffProductResponse:
    cleanup: list[Path] = []
    with staff_change(session):
        lock_staff(session, token)
        product, _ = lock_product(session, product_id)
        ensure_editable(product)
        images = image_rows(session, product_id)
        image = next((row for row in images if row.id == image_id), None)
        if image is None:
            raise missing("IMAGE_NOT_FOUND")
        if product.status is ProductStatus.PUBLISHED and len(images) == 1:
            raise conflict("PUBLISH_REQUIREMENTS")
        path = stored_path(image.url, settings)
        if path is not None:
            cleanup.append(path)
        session.delete(image)
        session.flush()
        remaining = [row for row in images if row.id != image_id]
        for position, row in enumerate(remaining):
            row.position = position
        if remaining and not any(row.is_primary for row in remaining):
            remaining[0].is_primary = True
        product.updated_at = func.clock_timestamp()
        session.flush()
        response = read_product(session, product_id)
    # Committed references disappear before files; a failed transaction keeps old files.
    remove_files(cleanup)
    return response
