"""Public category fields used to reconstruct the visible catalog tree."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

CategoryId = Annotated[int, Field(strict=True, gt=0, le=2**53 - 1)]


class CategoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: CategoryId
    parent_id: CategoryId | None
    slug: Annotated[str, Field(max_length=100, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    name: Annotated[str, Field(min_length=1, max_length=100)]
    description: str | None


class CategoriesResponse(BaseModel):
    items: list[CategoryResponse]
