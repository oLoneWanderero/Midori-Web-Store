"""Real image decoding, bounded uploads, ordering and filesystem compensation."""

from io import BytesIO
from pathlib import Path
from typing import BinaryIO

import pytest
from catalog_test_helpers import CatalogContext, image_bytes
from PIL import Image
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.core.http import Application
from app.services import product_images

pytestmark = pytest.mark.postgres
ROOT = "/api/v1/staff/products"


def test_error_after_commit_preserves_already_referenced_files(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine

    def lost_acknowledgement(session: Session) -> None:
        if session.bind is engine:
            raise RuntimeError("synthetic lost commit acknowledgement")

    event.listen(Session, "after_commit", lost_acknowledgement)
    try:
        response = ctx.client.post(
            f"{ROOT}/{product['id']}/images",
            files={"files": ("photo.png", image_bytes(), "image/png")},
            headers=ctx.headers,
        )
    finally:
        event.remove(Session, "after_commit", lost_acknowledgement)
    assert response.status_code == 500
    images = ctx.client.get(f"{ROOT}/{product['id']}").json()["images"]
    assert len(images) == 2
    assert all(ctx.client.get(image["url"]).status_code == 200 for image in images)
    assert len(list(ctx.settings.upload_dir.iterdir())) == 2


def test_invalid_crc_and_malformed_multipart_return_validation_errors(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    data = bytearray(image_bytes())
    chunk = data.index(b"IDAT")
    crc = chunk + 4 + int.from_bytes(data[chunk - 4 : chunk], "big")
    data[crc] ^= 1
    path = f"{ROOT}/{product['id']}/images"
    before = ctx.state()
    response = ctx.client.post(
        path, files={"files": ("bad-crc.png", bytes(data), "image/png")}, headers=ctx.headers
    )
    assert response.status_code == 422
    for content_type in ("multipart/form-data", "multipart/form-data; boundary=test-boundary"):
        response = ctx.client.post(
            path, content=b"broken multipart", headers={**ctx.headers, "Content-Type": content_type}
        )
        assert response.status_code == 422
    assert ctx.state() == before and not ctx.settings.upload_dir.exists()


def test_per_file_size_limit_is_enforced_by_the_endpoint(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    response = ctx.client.post(
        f"{ROOT}/{product['id']}/images",
        files={"files": ("large.png", b"x" * (ctx.settings.max_upload_size + 1), "image/png")},
        headers=ctx.headers,
    )
    assert response.status_code == 413 and not ctx.settings.upload_dir.exists()


def test_failed_delete_preserves_the_old_file_and_primary_image(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    image = ctx.upload(product["id"])["images"][0]
    before = ctx.state()
    files = set(ctx.settings.upload_dir.iterdir())
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine

    def fail_commit(session: Session) -> None:
        if session.bind is engine:
            raise RuntimeError("synthetic deletion commit failure")

    event.listen(Session, "before_commit", fail_commit)
    try:
        response = ctx.client.delete(
            f"{ROOT}/{product['id']}/images/{image['id']}", headers=ctx.headers
        )
    finally:
        event.remove(Session, "before_commit", fail_commit)
    assert response.status_code == 500
    assert ctx.state() == before and set(ctx.settings.upload_dir.iterdir()) == files


@pytest.mark.parametrize(
    "format,mime", [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")]
)
def test_supported_images_are_normalized_and_draft_access_is_private(
    staff_catalog: CatalogContext, format: str, mime: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    response = ctx.client.post(
        f"{ROOT}/{product['id']}/images",
        files={"files": ("../../private-name.exe", image_bytes(format), mime)},
        headers=ctx.headers,
    )
    assert response.status_code == 200, response.text
    images = response.json()["images"]
    assert len(images) == 1 and images[0]["is_primary"] and images[0]["position"] == 0
    url = images[0]["url"]
    assert "private-name" not in url and url.endswith(".webp")
    retrieved = ctx.client.get(url)
    assert retrieved.status_code == 200 and retrieved.headers["content-type"] == "image/webp"
    assert retrieved.headers["x-content-type-options"] == "nosniff"
    with Image.open(BytesIO(retrieved.content)) as stored:
        assert stored.format == "WEBP" and stored.size == (24, 24)
    ctx.client.cookies.clear()
    assert ctx.client.get(url).status_code == 404


@pytest.mark.parametrize(
    "payload,mime",
    [
        (b"<svg><script>secret</script></svg>", "image/svg+xml"),
        (b"not an image", "image/png"),
        (image_bytes(), "image/jpeg"),
        (image_bytes()[:32], "image/png"),
    ],
)
def test_invalid_or_mislabeled_images_leave_no_files_or_records(
    staff_catalog: CatalogContext, payload: bytes, mime: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    before = ctx.state()
    response = ctx.client.post(
        f"{ROOT}/{product['id']}/images",
        files={"files": ("secret.svg", payload, mime)},
        headers=ctx.headers,
    )
    assert response.status_code == 422 and "secret.svg" not in response.text
    assert ctx.state() == before and not ctx.settings.upload_dir.exists()


def test_file_byte_pixel_and_animation_limits(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    small = ctx.settings.model_copy(update={"max_upload_size": 10})
    with pytest.raises(ApiError) as failure:
        product_images.normalize_image(image_bytes(), "image/png", small)
    assert failure.value.status_code == 413
    small_pixels = ctx.settings.model_copy(update={"max_upload_pixels": 100})
    with pytest.raises(ApiError) as failure:
        product_images.normalize_image(image_bytes(), "image/png", small_pixels)
    assert failure.value.code == "INVALID_IMAGE"
    with Image.new("RGB", (10, 10), "red") as first, Image.new("RGB", (10, 10), "blue") as second:
        output = BytesIO()
        first.save(output, format="WEBP", save_all=True, append_images=[second], duration=50)
    with pytest.raises(ApiError):
        product_images.normalize_image(output.getvalue(), "image/webp", ctx.settings)


def test_source_metadata_and_appended_payload_are_not_stored(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    with Image.new("RGB", (24, 24), "green") as image:
        exif = Image.Exif()
        exif[0x010E] = "private metadata"
        output = BytesIO()
        image.save(output, format="JPEG", exif=exif)
    stored = product_images.normalize_image(
        output.getvalue() + b"private appended payload", "image/jpeg", ctx.settings
    )
    assert b"private" not in stored
    with Image.open(BytesIO(stored)) as image:
        assert not image.getexif()


def test_image_order_primary_replacement_and_total_limit(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/{product['id']}/images"
    images = ctx.upload(product["id"], 3)["images"]
    identifiers = [image["id"] for image in images]
    arranged = ctx.client.patch(
        path + "/order",
        json={"image_ids": identifiers[::-1], "primary_image_id": identifiers[2]},
        headers=ctx.headers,
    )
    assert arranged.status_code == 200, arranged.text
    assert [image["id"] for image in arranged.json()["images"]] == identifiers[::-1]
    assert sum(image["is_primary"] for image in arranged.json()["images"]) == 1
    before = ctx.state()
    for order, primary in (
        (identifiers[:2], identifiers[0]),
        ([identifiers[0]] * 3, identifiers[0]),
        (identifiers, 99999),
    ):
        assert (
            ctx.client.patch(
                path + "/order",
                json={"image_ids": order, "primary_image_id": primary},
                headers=ctx.headers,
            ).status_code
            == 409
        )
        assert ctx.state() == before
    deleted = ctx.client.delete(f"{path}/{identifiers[2]}", headers=ctx.headers)
    assert deleted.status_code == 200 and deleted.json()["images"][0]["is_primary"]
    assert len(list(ctx.settings.upload_dir.iterdir())) == 2
    ctx.upload(product["id"], 6)
    before = ctx.state()
    assert (
        ctx.client.post(
            path, files={"files": ("photo.png", image_bytes(), "image/png")}, headers=ctx.headers
        ).status_code
        == 409
    )
    assert len(list(ctx.settings.upload_dir.iterdir())) == 8 and ctx.state() == before


def test_a_bad_file_in_a_batch_does_not_store_other_files(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    before = ctx.state()
    files = [
        ("files", ("good.png", image_bytes(), "image/png")),
        ("files", ("bad.png", b"bad", "image/png")),
    ]
    assert (
        ctx.client.post(
            f"{ROOT}/{product['id']}/images", files=files, headers=ctx.headers
        ).status_code
        == 422
    )
    assert ctx.state() == before and not ctx.settings.upload_dir.exists()


@pytest.mark.parametrize("failure", ["write", "insert", "response", "commit"])
def test_failed_upload_cleans_new_files_and_preserves_old_files(
    staff_catalog: CatalogContext, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    ctx.upload(product["id"])
    before, files = ctx.state(), set(ctx.settings.upload_dir.iterdir())
    assert isinstance(ctx.client.app, Application)
    engine = ctx.client.app.state.database.engine

    def fail_insert(*args: object) -> None:
        if failure == "insert" and str(args[2]).startswith("INSERT INTO product_images"):
            raise RuntimeError("synthetic image insert failure")

    def fail_commit(session: Session) -> None:
        if failure == "commit" and session.bind is engine:
            raise RuntimeError("synthetic image commit failure")

    def fail_response(*args: object) -> None:
        raise RuntimeError("synthetic image response failure")

    original = Path.open
    if failure == "response":
        monkeypatch.setattr(product_images, "read_product", fail_response)
    elif failure == "write":

        def fail_write(path: Path, *args: object, **kwargs: object) -> BinaryIO:
            raise OSError("synthetic file failure")

        monkeypatch.setattr(Path, "open", fail_write)
    event.listen(engine, "after_cursor_execute", fail_insert)
    event.listen(Session, "before_commit", fail_commit)
    try:
        response = ctx.client.post(
            f"{ROOT}/{product['id']}/images",
            files={"files": ("new.png", image_bytes(), "image/png")},
            headers=ctx.headers,
        )
    finally:
        event.remove(engine, "after_cursor_execute", fail_insert)
        event.remove(Session, "before_commit", fail_commit)
        if failure == "write":
            monkeypatch.setattr(Path, "open", original)
    assert response.status_code == 500
    assert ctx.state() == before and set(ctx.settings.upload_dir.iterdir()) == files


def test_published_images_are_public_and_last_image_can_be_removed(
    staff_catalog: CatalogContext,
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    image = ctx.upload(product["id"])["images"][0]
    assert (
        ctx.client.post(f"{ROOT}/{product['id']}/publish", headers=ctx.headers).status_code == 200
    )
    ctx.client.cookies.clear()
    assert ctx.client.get(image["url"]).status_code == 200
    assert ctx.client.get("/uploads/" + "a" * 32 + ".webp").status_code == 404
    assert ctx.client.get("/uploads/not-an-image.txt").status_code == 404
    ctx.client.cookies.set("midori_session", ctx.actor.token)
    assert ctx.client.get("/api/v1/auth/csrf").status_code == 204
    deleted = ctx.client.delete(f"{ROOT}/{product['id']}/images/{image['id']}", headers=ctx.headers)
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["images"] == [] and deleted.json()["status"] == "PUBLISHED"
    assert list(ctx.settings.upload_dir.iterdir()) == []
    ctx.client.cookies.clear()
    assert ctx.client.get(image["url"]).status_code == 404
    items = ctx.client.get("/api/v1/products").json()["items"]
    assert len(items) == 1 and items[0]["image_url"] == "/images/product-placeholder.svg"


def test_form_limits_and_unknown_fields_do_not_write_files(staff_catalog: CatalogContext) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/{product['id']}/images"
    files = [("files", ("photo.png", image_bytes(), "image/png"))] * 9
    assert ctx.client.post(path, files=files, headers=ctx.headers).status_code == 422
    assert (
        ctx.client.post(
            path, files={"other": ("photo.png", image_bytes(), "image/png")}, headers=ctx.headers
        ).status_code
        == 422
    )
    assert ctx.client.post(path, json={}, headers=ctx.headers).status_code == 422
    assert not ctx.settings.upload_dir.exists()


@pytest.mark.parametrize("image_count", [1, 2])
def test_archived_product_images_can_be_deleted_including_the_last_one(
    staff_catalog: CatalogContext, image_count: int
) -> None:
    ctx = staff_catalog
    product = ctx.create()
    path = f"{ROOT}/{product['id']}"
    images = ctx.upload(product["id"], image_count)["images"]
    assert ctx.client.post(path + "/publish", headers=ctx.headers).status_code == 200
    assert ctx.client.post(path + "/archive", headers=ctx.headers).status_code == 200
    before = ctx.state()
    for index, image in enumerate(images):
        response = ctx.client.delete(f"{path}/images/{image['id']}", headers=ctx.headers)
        assert response.status_code == 200, response.text
        saved = response.json()
        assert saved["status"] == "ARCHIVED" and saved["sku"]["is_active"] is False
        remaining = saved["images"]
        assert len(remaining) == image_count - index - 1
        if remaining:
            assert sum(row["is_primary"] for row in remaining) == 1
        assert ctx.client.get(image["url"]).status_code == 404
    assert list(ctx.settings.upload_dir.iterdir()) == []
    after = ctx.state()
    for table in (1, 2, 4, 5):
        assert after[table] == before[table]
