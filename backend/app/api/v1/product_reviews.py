"""Public review reads, versioned author operations and ADMIN-only moderation."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BeforeValidator

from app.api.dependencies import AdminUser, AuthenticatedUser, DatabaseSession, SessionToken
from app.core.errors import ApiError, error_response_docs
from app.schemas.product_review import (
    AdminReviewQuery,
    AdminReviewResponse,
    NoReviewParameters,
    OwnReviewEnvelope,
    OwnReviewResponse,
    PublicReviewResponse,
    ReviewCreateRequest,
    ReviewDeleteQuery,
    ReviewHideRequest,
    ReviewPage,
    ReviewPageQuery,
    ReviewUpdateRequest,
    ReviewVersionRequest,
    integer_parameter,
)
from app.services import product_reviews, review_changes

ReviewPathId = Annotated[int, Path(gt=0, le=2**53 - 1), BeforeValidator(integer_parameter)]


def no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(tags=["Reviews"], dependencies=[Depends(no_store)])


async def no_body(request: Request) -> None:
    if await request.body():
        raise ApiError(422, "VALIDATION_ERROR", "Тело запроса не допускается.")


CHANGE_ERRORS: dict[int | str, dict[str, Any]] = {
    401: error_response_docs("A valid session is required"),
    403: error_response_docs("The account is blocked, access is denied or CSRF validation failed"),
    404: error_response_docs("The review is missing or unavailable to the current actor"),
    409: error_response_docs("The expected review version is no longer current"),
}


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


@router.put(
    "/reviews/{review_id}",
    response_model=OwnReviewResponse,
    operation_id="product_reviews_update",
    summary="Replace the current author's rating and comment",
    description=(
        "Requires a current session of any role and CSRF. Only the author can edit; missing "
        "and foreign reviews return the same 404. Archived and non-public products are allowed. "
        "Rating and version are required strict JSON integers; an omitted comment clears it. "
        "Comment normalization matches publication. The expected version is checked under "
        "a row lock before comparing content. Actual changes increment version and updated_at; "
        "unchanged content keeps both. A hidden review remains hidden with its moderation "
        "metadata intact. Query parameters and server-controlled fields are rejected. "
        "The response follows commit; after a lost response, read the own-review endpoint."
    ),
    responses=CHANGE_ERRORS,
)
def update_review(
    review_id: ReviewPathId,
    data: ReviewUpdateRequest,
    filters: Annotated[NoReviewParameters, Query()],
    user: AuthenticatedUser,
    token: SessionToken,
    session: DatabaseSession,
) -> OwnReviewResponse:
    return review_changes.update_review(session, token, review_id, data)


@router.delete(
    "/reviews/{review_id}",
    status_code=204,
    response_class=Response,
    operation_id="product_reviews_delete",
    summary="Delete the current author's review at its expected version",
    description=(
        "Requires a current session of any role and CSRF. The positive safe-integer version "
        "query parameter is mandatory; no body or other query parameters are accepted. "
        "Only the author can delete, including hidden reviews of archived products. "
        "Version is checked under a row lock. A successful deletion commits before returning "
        "204 with no body. Missing, foreign and already-deleted reviews return the same 404. "
        "A delayed retry addresses the old review ID and cannot delete a newly created review."
    ),
    dependencies=[Depends(no_body)],
    responses=CHANGE_ERRORS,
)
def delete_review(
    review_id: ReviewPathId,
    filters: Annotated[ReviewDeleteQuery, Query()],
    user: AuthenticatedUser,
    token: SessionToken,
    session: DatabaseSession,
) -> Response:
    review_changes.delete_review(session, token, review_id, filters.version)
    return Response(status_code=204)


@router.post(
    "/admin/reviews/{review_id}/hide",
    response_model=AdminReviewResponse,
    operation_id="admin_reviews_hide",
    summary="Hide a review with a reason as ADMIN",
    description=(
        "Only a current ADMIN session can hide reviews; CSRF is required. The body accepts "
        "only version and a plain-text reason of 3–500 Unicode code points after normalization. "
        "The version is checked before any no-op detection. A real change increments version "
        "and records the current moderator and UTC timestamp. Repeating the same reason at "
        "the current version preserves all metadata. Rating and author text cannot be edited. "
        "Archived products and blocked authors are allowed; deleted authors return 404. "
        "Query parameters are rejected; the response follows commit."
    ),
    responses=CHANGE_ERRORS,
)
def hide_review(
    review_id: ReviewPathId,
    data: ReviewHideRequest,
    filters: Annotated[NoReviewParameters, Query()],
    user: AdminUser,
    token: SessionToken,
    session: DatabaseSession,
) -> AdminReviewResponse:
    return review_changes.change_visibility(
        session, token, review_id, data.version, reason=data.reason
    )


@router.post(
    "/admin/reviews/{review_id}/restore",
    response_model=AdminReviewResponse,
    operation_id="admin_reviews_restore",
    summary="Restore a hidden review as ADMIN",
    description=(
        "Only a current ADMIN session can restore reviews; CSRF is required. The body accepts "
        "only the required strict safe-integer version. The version is checked under the row "
        "lock before no-op detection. Restoration clears reason, moderator and hiding time "
        "and increments version and updated_at. An already-visible review at the current "
        "version is unchanged. Product visibility still controls public reads. Deleted authors "
        "return 404. Query parameters are rejected; the response follows commit."
    ),
    responses=CHANGE_ERRORS,
)
def restore_review(
    review_id: ReviewPathId,
    data: ReviewVersionRequest,
    filters: Annotated[NoReviewParameters, Query()],
    user: AdminUser,
    token: SessionToken,
    session: DatabaseSession,
) -> AdminReviewResponse:
    return review_changes.change_visibility(session, token, review_id, data.version, reason=None)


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
