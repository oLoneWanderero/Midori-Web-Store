"""Review read contracts with separate public, author and administrator fields."""

from typing import Annotated, Self

from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field, model_validator

from app.schemas.account_order import SafeId


def integer_parameter(value: object) -> int:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    if isinstance(value, str) and value.isascii() and value.isdecimal():
        digits = value.lstrip("0") or "0"
        if len(digits) <= 16:
            return int(digits)
    raise ValueError("Use a positive integer parameter")


def boolean_parameter(value: object) -> bool | None:
    if value is None or isinstance(value, bool):
        return value
    if value == "true":
        return True
    if value == "false":
        return False
    raise ValueError("Use true or false")


ReviewParameterId = Annotated[int, Field(gt=0, le=2**53 - 1), BeforeValidator(integer_parameter)]


class ReviewPageQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    page: ReviewParameterId = 1
    page_size: Annotated[int, Field(ge=1, le=100), BeforeValidator(integer_parameter)] = 10


class AdminReviewQuery(ReviewPageQuery):
    product_id: ReviewParameterId | None = None
    is_hidden: Annotated[bool | None, BeforeValidator(boolean_parameter)] = None


class NoReviewParameters(BaseModel):
    """Own-review and administrator-detail reads have no query parameters."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class PublicReviewResponse(BaseModel):
    id: SafeId
    rating: Annotated[int, Field(strict=True, ge=1, le=5)]
    comment: Annotated[str | None, Field(strict=True, min_length=1, max_length=2000)]
    author_name: Annotated[str, Field(strict=True, min_length=2, max_length=100)]
    created_at: AwareDatetime
    updated_at: AwareDatetime


class OwnReviewResponse(PublicReviewResponse):
    product_id: SafeId
    version: SafeId
    is_hidden: Annotated[bool, Field(strict=True)]
    hidden_reason: Annotated[str | None, Field(strict=True, min_length=3, max_length=500)]

    @model_validator(mode="after")
    def consistent_visibility(self) -> Self:
        if self.is_hidden != (self.hidden_reason is not None):
            raise ValueError("Hidden reviews require a reason")
        return self


class OwnReviewEnvelope(BaseModel):
    review: OwnReviewResponse | None


class AdminReviewResponse(OwnReviewResponse):
    author_id: SafeId
    product_name: Annotated[str, Field(strict=True, min_length=1, max_length=200)]
    product_slug: Annotated[str, Field(max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")]
    hidden_at: AwareDatetime | None
    hidden_by: SafeId | None

    @model_validator(mode="after")
    def consistent_moderation(self) -> Self:
        if self.is_hidden:
            if self.hidden_at is None or self.hidden_by is None:
                raise ValueError("Hidden reviews require moderation metadata")
        elif self.hidden_at is not None or self.hidden_by is not None:
            raise ValueError("Visible reviews have no moderation metadata")
        return self


class ReviewPage[ReviewType: BaseModel](BaseModel):
    items: list[ReviewType]
    total: Annotated[int, Field(strict=True, ge=0, le=2**53 - 1)]
    page: SafeId
    page_size: Annotated[int, Field(strict=True, ge=1, le=100)]
