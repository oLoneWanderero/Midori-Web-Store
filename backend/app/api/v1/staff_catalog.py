"""Role-protected product, brand and warehouse endpoints."""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, Query, Request, Response

from app.api.dependencies import DatabaseSession, SessionToken, require_roles
from app.core.errors import error_response_docs
from app.models import StockMovementType, UserRole
from app.schemas.account_order import AccountOrderQuery, CancelAccountOrderRequest
from app.schemas.staff_catalog import (
    BrandInput,
    BrandResponse,
    StaffCatalogOptions,
    StaffPage,
    StaffProductInput,
    StaffProductQuery,
    StaffProductResponse,
    StaffProductSummary,
    StaffSearchQuery,
)
from app.schemas.staff_inventory import (
    AdjustStockInput,
    ReceiveStockInput,
    StaffInventoryResponse,
    StockMovementResponse,
    WriteOffStockInput,
)
from app.services import staff_brands, staff_inventory, staff_product_deletion, staff_products
from app.services.staff_catalog_common import missing

router = APIRouter(
    prefix="/staff",
    tags=["Staff catalog"],
    dependencies=[Depends(require_roles(UserRole.STAFF, UserRole.ADMIN))],
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("Staff access or CSRF protection failed"),
        404: error_response_docs("The requested object is unavailable"),
        409: error_response_docs("The operation conflicts with current catalog or stock"),
    },
)
EmptyBody = Annotated[CancelAccountOrderRequest | None, Body()]


def parse_id(value: str, code: str) -> int:
    if not value.isascii() or not value.isdecimal() or value.startswith("0") or len(value) > 16:
        raise missing(code)
    result = int(value)
    if result > 2**53 - 1:
        raise missing(code)
    return result


@router.get("/catalog/options", response_model=StaffCatalogOptions)
def options(session: DatabaseSession) -> StaffCatalogOptions:
    return staff_products.catalog_options(session)


@router.get("/products", response_model=StaffPage[StaffProductSummary])
def products(
    filters: Annotated[StaffProductQuery, Query()], session: DatabaseSession
) -> StaffPage[StaffProductSummary]:
    return staff_products.list_products(session, filters)


@router.get("/products/{product_id}", response_model=StaffProductResponse)
def product(product_id: str, session: DatabaseSession) -> StaffProductResponse:
    return staff_products.read_product(session, parse_id(product_id, "PRODUCT_NOT_FOUND"))


@router.post("/products", response_model=StaffProductResponse, status_code=201)
def create_product(
    data: StaffProductInput, session: DatabaseSession, token: SessionToken
) -> StaffProductResponse:
    return staff_products.save_product(session, token, data)


@router.put("/products/{product_id}", response_model=StaffProductResponse)
def update_product(
    product_id: str, data: StaffProductInput, session: DatabaseSession, token: SessionToken
) -> StaffProductResponse:
    return staff_products.save_product(
        session, token, data, parse_id(product_id, "PRODUCT_NOT_FOUND")
    )


@router.post("/products/{product_id}/publish", response_model=StaffProductResponse)
def publish_product(
    product_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> StaffProductResponse:
    return staff_products.change_product_state(
        session, token, parse_id(product_id, "PRODUCT_NOT_FOUND"), publish=True
    )


@router.post("/products/{product_id}/archive", response_model=StaffProductResponse)
def archive_product(
    product_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> StaffProductResponse:
    return staff_products.change_product_state(
        session, token, parse_id(product_id, "PRODUCT_NOT_FOUND"), publish=False
    )


@router.post("/products/{product_id}/restore", response_model=StaffProductResponse)
def restore_product(
    product_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> StaffProductResponse:
    return staff_products.restore_product(session, token, parse_id(product_id, "PRODUCT_NOT_FOUND"))


@router.delete("/products/{product_id}", status_code=204)
def delete_product(
    product_id: str,
    request: Request,
    session: DatabaseSession,
    token: SessionToken,
    data: EmptyBody = None,
) -> Response:
    staff_product_deletion.delete_product(
        session, token, parse_id(product_id, "PRODUCT_NOT_FOUND"), request.app.state.settings
    )
    return Response(status_code=204)


@router.get("/brands", response_model=StaffPage[BrandResponse])
def brands(
    filters: Annotated[StaffSearchQuery, Query()], session: DatabaseSession
) -> StaffPage[BrandResponse]:
    return staff_brands.list_brands(session, filters)


@router.get("/brands/{brand_id}", response_model=BrandResponse)
def brand(brand_id: str, session: DatabaseSession) -> BrandResponse:
    return staff_brands.read_brand(session, parse_id(brand_id, "BRAND_NOT_FOUND"))


@router.post("/brands", response_model=BrandResponse, status_code=201)
def create_brand(data: BrandInput, session: DatabaseSession, token: SessionToken) -> BrandResponse:
    return staff_brands.save_brand(session, token, data)


@router.put("/brands/{brand_id}", response_model=BrandResponse)
def update_brand(
    brand_id: str, data: BrandInput, session: DatabaseSession, token: SessionToken
) -> BrandResponse:
    return staff_brands.save_brand(session, token, data, parse_id(brand_id, "BRAND_NOT_FOUND"))


@router.post("/brands/{brand_id}/archive", response_model=BrandResponse)
def archive_brand(
    brand_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> BrandResponse:
    return staff_brands.change_brand_state(
        session, token, parse_id(brand_id, "BRAND_NOT_FOUND"), restore=False
    )


@router.post("/brands/{brand_id}/restore", response_model=BrandResponse)
def restore_brand(
    brand_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> BrandResponse:
    return staff_brands.change_brand_state(
        session, token, parse_id(brand_id, "BRAND_NOT_FOUND"), restore=True
    )


@router.delete("/brands/{brand_id}", status_code=204)
def delete_brand(
    brand_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> Response:
    staff_brands.delete_brand(session, token, parse_id(brand_id, "BRAND_NOT_FOUND"))
    return Response(status_code=204)


@router.get("/inventory", response_model=StaffPage[StaffInventoryResponse])
def inventory(
    filters: Annotated[StaffSearchQuery, Query()], session: DatabaseSession
) -> StaffPage[StaffInventoryResponse]:
    return staff_inventory.list_inventory(session, filters)


@router.get("/inventory/{sku_id}", response_model=StaffInventoryResponse)
def inventory_item(sku_id: str, session: DatabaseSession) -> StaffInventoryResponse:
    return staff_inventory.read_inventory(session, parse_id(sku_id, "INVENTORY_NOT_FOUND"))


@router.get("/inventory/{sku_id}/movements", response_model=StaffPage[StockMovementResponse])
def movements(
    sku_id: str, filters: Annotated[AccountOrderQuery, Query()], session: DatabaseSession
) -> StaffPage[StockMovementResponse]:
    return staff_inventory.list_movements(session, parse_id(sku_id, "INVENTORY_NOT_FOUND"), filters)


@router.post("/inventory/{sku_id}/receive", response_model=StaffInventoryResponse)
def receive_stock(
    sku_id: str, data: ReceiveStockInput, session: DatabaseSession, token: SessionToken
) -> StaffInventoryResponse:
    return staff_inventory.change_stock(
        session,
        token,
        parse_id(sku_id, "INVENTORY_NOT_FOUND"),
        StockMovementType.RECEIPT,
        data.quantity,
        data.comment,
    )


@router.post("/inventory/{sku_id}/write-off", response_model=StaffInventoryResponse)
def write_off_stock(
    sku_id: str, data: WriteOffStockInput, session: DatabaseSession, token: SessionToken
) -> StaffInventoryResponse:
    return staff_inventory.change_stock(
        session,
        token,
        parse_id(sku_id, "INVENTORY_NOT_FOUND"),
        StockMovementType.WRITE_OFF,
        data.quantity,
        data.reason,
    )


@router.post("/inventory/{sku_id}/adjust", response_model=StaffInventoryResponse)
def adjust_stock(
    sku_id: str, data: AdjustStockInput, session: DatabaseSession, token: SessionToken
) -> StaffInventoryResponse:
    return staff_inventory.change_stock(
        session,
        token,
        parse_id(sku_id, "INVENTORY_NOT_FOUND"),
        StockMovementType.ADJUSTMENT,
        data.actual_on_hand,
        data.reason,
    )
