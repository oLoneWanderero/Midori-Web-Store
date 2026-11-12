"""Review publication, public pages, the author's review and administrator-only reads."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from pydantic import BeforeValidator

from app.api.dependencies import AdminUser, AuthenticatedUser, DatabaseSession, SessionToken
from app.core.errors import error_response_docs
from app.schemas.product_review import (
    AdminReviewQuery,
    AdminReviewResponse,
    NoReviewParameters,
    OwnReviewEnvelope,
    OwnReviewResponse,
    PublicReviewResponse,
    ReviewCreateRequest,
    ReviewPage,
    ReviewPageQuery,
    integer_parameter,
)
from app.services import product_reviews

ReviewPathId = Annotated[int, Path(gt=0, le=2**53 - 1), BeforeValidator(integer_parameter)]


def no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(tags=["Reviews"], dependencies=[Depends(no_store)])


@router.get(
    "/products/{product_id}/reviews",
    response_model=ReviewPage[PublicReviewResponse],
    operation_id="product_reviews_list",
    summary="List public reviews of a visible product",
    description=(
        "No authentication or CSRF is required; invalid session cookies are ignored. "
        "Only unhidden reviews of non-deleted authors are returned. Out-of-stock products "
        "remain readable; unknown and non-public products return the same 404. "
        "Order is created_at DESC, id DESC. Items, total and product visibility use one SQL "
        "snapshot. No account contacts or moderation metadata are exposed."
    ),
    responses={404: error_response_docs("The product is unknown or not publicly visible")},
)
def public_reviews(
    product_id: ReviewPathId, filters: Annotated[ReviewPageQuery, Query()], session: DatabaseSession
) -> ReviewPage[PublicReviewResponse]:
    return product_reviews.list_public_reviews(session, product_id, filters)


@router.post(
    "/products/{product_id}/reviews",
    response_model=OwnReviewResponse,
    status_code=201,
    operation_id="product_reviews_create",
    summary="Publish the current user's review of a visible product",
    description=(
        "Requires a valid session of any role, an allowed Origin and double-submit CSRF. "
        "Only rating (strict integer 1–5) and optional plain-text comment are accepted. "
        "Comment line endings become LF; outer whitespace is stripped; empty text becomes "
        "null. The normalized limit is 2000 Unicode code points; NUL and unpaired surrogates "
        "are rejected. The author comes from the session, all metadata from the server. "
        "Out-of-stock public products are allowed. A hidden or visible existing review, "
        "including an identical retry, returns REVIEW_ALREADY_EXISTS. Concurrent creation "
        "is protected by a database constraint. The response is returned after commit. "
        "After a lost response, read the own-review endpoint before retrying. "
        "Query parameters are not accepted."
    ),
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("The account is blocked or CSRF validation failed"),
        404: error_response_docs("The product is unknown or not publicly visible"),
        409: error_response_docs("A review already exists for this product and author"),
    },
)
def create_review(
    product_id: ReviewPathId,
    data: ReviewCreateRequest,
    filters: Annotated[NoReviewParameters, Query()],
    user: AuthenticatedUser,
    token: SessionToken,
    session: DatabaseSession,
) -> OwnReviewResponse:
    return product_reviews.create_review(session, token, product_id, data)


@router.get(
    "/products/{product_id}/reviews/me",
    response_model=OwnReviewEnvelope,
    operation_id="product_reviews_own",
    summary="Get the current author's review independently of the public page",
    description=(
        "Requires a valid session of any role, without CSRF. Includes a hidden own review "
        "and its reason, including reviews of archived products. If no own review exists, "
        "a visible product returns review=null and an unknown or non-public product returns "
        "404. Query parameters are not accepted. Contacts and moderator identity are omitted."
    ),
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("The account is blocked"),
        404: error_response_docs("No own review exists and the product is not public"),
    },
)
def own_review(
    product_id: ReviewPathId,
    filters: Annotated[NoReviewParameters, Query()],
    user: AuthenticatedUser,
    session: DatabaseSession,
) -> OwnReviewEnvelope:
    return product_reviews.get_own_review(session, product_id, user.id)


@router.get(
    "/admin/reviews",
    response_model=ReviewPage[AdminReviewResponse],
    operation_id="admin_reviews_list",
    summary="List reviews for administrative moderation",
    description=(
        "Only ADMIN can read this list. Includes hidden reviews and archived products, "
        "excluding deleted authors. Optional product_id and is_hidden=true/false filters "
        "apply before counting and pagination. Unknown product IDs give an empty page. "
        "Order is created_at DESC, id DESC; items and total use one SQL snapshot."
    ),
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("Administrator access is required"),
    },
)
def admin_reviews(
    filters: Annotated[AdminReviewQuery, Query()], user: AdminUser, session: DatabaseSession
) -> ReviewPage[AdminReviewResponse]:
    return product_reviews.list_admin_reviews(session, filters)


@router.get(
    "/admin/reviews/{review_id}",
    response_model=AdminReviewResponse,
    operation_id="admin_reviews_detail",
    summary="Read review details for an administrator",
    description=(
        "Only ADMIN can read moderation details, including hiding reason, time and actor. "
        "Unknown reviews and reviews of deleted authors return 404. Query parameters are "
        "not accepted. Author contacts and session data are never returned."
    ),
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("Administrator access is required"),
        404: error_response_docs("The review does not exist"),
    },
)
def admin_review(
    review_id: ReviewPathId,
    filters: Annotated[NoReviewParameters, Query()],
    user: AdminUser,
    session: DatabaseSession,
) -> AdminReviewResponse:
    return product_reviews.get_admin_review(session, review_id)
