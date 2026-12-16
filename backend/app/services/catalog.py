"""Create a draft, its sole SKU and zero stock as one database transaction."""

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models import Inventory, Product, ProductStatus, Sku
from app.schemas.catalog import ProductCreate


def create_product(session: Session, data: ProductCreate) -> Product:
    """Use a fresh session. This operation commits the complete draft or rolls it back."""
    product = Product(
        name=data.name,
        slug=data.slug,
        category_id=data.category_id,
        brand_id=data.brand_id,
        country_of_origin=data.country_of_origin,
        description=data.description,
        manufacturer=data.manufacturer,
        ingredients=data.ingredients,
        characteristics=data.characteristics,
        status=ProductStatus.DRAFT,
    )
    product.sku = Sku(**data.sku.model_dump(), is_active=True)
    try:
        session.add(product)
        session.flush()
        session.add(Inventory(sku_id=product.sku.id, on_hand=0, reserved=0))
        session.commit()
    except SQLAlchemyError:
        session.rollback()
        raise
    return product
