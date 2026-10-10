"""Exercise access dependencies through FastAPI with migrated PostgreSQL sessions."""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import delete, event, update

from app.api.dependencies import (
    AdminUser,
    AuthenticatedUser,
    CustomerUser,
    DatabaseSession,
    OptionalUser,
    StaffUser,
    require_roles,
    require_user,
)
from app.core.config import Settings
from app.core.passwords import hash_password
from app.core.session_tokens import generate_session_token, hash_session_token
from app.db.session import Database
from app.main import create_app
from app.models import User, UserRole, UserSession

pytestmark = pytest.mark.postgres
PREFIX = "/access-check"
GUARDS = ("authenticated", "customer", "staff", "admin")


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def account(migrated_database: Database, password_hash: str) -> User:
    with migrated_database.sessions.begin() as session:
        user = User(name="Анна", email="anna@example.com", password_hash=password_hash)
        session.add(user)
    return user


@pytest.fixture
def token(migrated_database: Database, account: User) -> str:
    token = generate_session_token()
    now = datetime.now(UTC)
    with migrated_database.sessions.begin() as session:
        session.add(
            UserSession(
                user_id=account.id,
                token_hash=hash_session_token(token),
                created_at=now,
                expires_at=now + timedelta(hours=24),
            )
        )
    return token


@pytest.fixture
def client(migrated_database: Database) -> Iterator[TestClient]:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    app = create_app(settings)
    probe = APIRouter(prefix=PREFIX)
    app.state.protected_calls = 0

    @probe.get("/optional")
    def optional(user: OptionalUser) -> dict[str, int | None]:
        return {"user_id": user.id if user is not None else None}

    @probe.get("/authenticated")
    def authenticated(user: AuthenticatedUser) -> dict[str, int]:
        return {"user_id": user.id}

    @probe.get("/customer")
    def customer(user: CustomerUser) -> dict[str, int]:
        return {"user_id": user.id}

    @probe.get("/staff")
    def staff(user: StaffUser) -> dict[str, int]:
        return {"user_id": user.id}

    @probe.get("/admin")
    def admin(user: AdminUser) -> dict[str, int]:
        return {"user_id": user.id}

    @probe.post("/staff")
    def mutate_staff(user: StaffUser, session: DatabaseSession) -> dict[str, int]:
        # A forbidden handler must never reach its write or commit.
        user.name = "Изменено сотрудником"
        session.commit()
        app.state.protected_calls += 1
        return {"user_id": user.id}

    @probe.get("/twice", dependencies=[Depends(require_user)])
    def twice(
        user: AuthenticatedUser, optional_user: OptionalUser, session: DatabaseSession
    ) -> dict[str, bool]:
        return {"shared": user is optional_user is session.get(User, user.id)}

    app.include_router(probe)
    with TestClient(app, raise_server_exceptions=False) as browser:
        yield browser


def assert_denied(response: Response, status: int, code: str) -> None:
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert response.json()["error"]["details"] == {}
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize("role", list(UserRole))
def test_role_matrix_is_enforced_by_the_server(
    client: TestClient, account: User, token: str, migrated_database: Database, role: UserRole
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=role))
    client.cookies.set("midori_session", token)
    allowed = {
        "authenticated": set(UserRole),
        "customer": {UserRole.CUSTOMER},
        "staff": {UserRole.STAFF, UserRole.ADMIN},
        "admin": {UserRole.ADMIN},
    }
    for guard, roles in allowed.items():
        response = client.get(f"{PREFIX}/{guard}")
        if role in roles:
            assert response.status_code == 200 and response.json() == {"user_id": account.id}
            assert response.headers["Cache-Control"] == "no-store"
            assert "Cookie" in response.headers["Vary"]
            assert "Set-Cookie" not in response.headers
        else:
            assert_denied(response, 403, "FORBIDDEN")
        assert token not in response.text and account.email not in response.text
    assert client.get(f"{PREFIX}/optional").json() == {"user_id": account.id}


def test_a_guest_is_none_and_cannot_enter_any_protected_handler(client: TestClient) -> None:
    response = client.get(f"{PREFIX}/optional")
    assert response.status_code == 200 and response.json() == {"user_id": None}
    assert response.headers["Cache-Control"] == "no-store"
    assert "Cookie" in response.headers["Vary"]
    for guard in GUARDS:
        assert_denied(client.get(f"{PREFIX}/{guard}"), 401, "AUTH_REQUIRED")
    assert set(UserRole) == {UserRole.CUSTOMER, UserRole.STAFF, UserRole.ADMIN}


@pytest.mark.parametrize("cookie", ["", "malformed", "unknown"])
def test_an_invalid_cookie_never_falls_back_to_a_guest(client: TestClient, cookie: str) -> None:
    client.cookies.set(
        "midori_session", generate_session_token() if cookie == "unknown" else cookie
    )
    for guard in (*GUARDS, "optional"):
        assert_denied(client.get(f"{PREFIX}/{guard}"), 401, "AUTH_REQUIRED")


@pytest.mark.parametrize(
    ("state", "status", "code"),
    [
        ("revoked", 401, "AUTH_REQUIRED"),
        ("expired", 401, "SESSION_EXPIRED"),
        ("blocked", 403, "ACCOUNT_BLOCKED"),
    ],
)
def test_access_requires_an_active_unblocked_session_for_every_guard(
    client: TestClient,
    account: User,
    token: str,
    migrated_database: Database,
    state: str,
    status: int,
    code: str,
) -> None:
    client.cookies.set("midori_session", token)
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=UserRole.ADMIN))
        if state == "revoked":
            session.execute(delete(UserSession))
        elif state == "expired":
            now = datetime.now(UTC)
            session.execute(
                update(UserSession).values(created_at=now - timedelta(days=2), expires_at=now)
            )
        else:
            session.execute(update(User).where(User.id == account.id).values(is_blocked=True))
    for guard in (*GUARDS, "optional"):
        assert_denied(client.get(f"{PREFIX}/{guard}"), status, code)


def test_role_changes_take_effect_on_the_next_request_without_a_new_login(
    client: TestClient, account: User, token: str, migrated_database: Database
) -> None:
    client.cookies.set("midori_session", token)
    assert_denied(client.get(f"{PREFIX}/staff"), 403, "FORBIDDEN")
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=UserRole.ADMIN))
    assert client.get(f"{PREFIX}/admin").status_code == 200
    assert client.get(f"{PREFIX}/staff").status_code == 200
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=UserRole.STAFF))
    assert_denied(client.get(f"{PREFIX}/admin"), 403, "FORBIDDEN")
    assert client.get(f"{PREFIX}/staff").status_code == 200
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=UserRole.CUSTOMER))
    assert_denied(client.get(f"{PREFIX}/staff"), 403, "FORBIDDEN")
    assert client.get(f"{PREFIX}/authenticated").status_code == 200


def test_client_headers_and_parameters_cannot_elevate_a_customer_role(
    client: TestClient, token: str
) -> None:
    client.cookies.set("midori_session", token)
    client.cookies.set("role", "ADMIN")
    response = client.get(
        f"{PREFIX}/admin?role=ADMIN&user_id=1",
        headers={
            "X-Role": "ADMIN",
            "X-User-ID": "1",
            "Authorization": "Bearer private-admin-token",
        },
    )
    assert_denied(response, 403, "FORBIDDEN")
    assert "private-" not in response.text and "ADMIN" not in response.text


@pytest.mark.parametrize("role", list(UserRole))
def test_staff_mutations_require_both_csrf_and_an_allowed_role(
    client: TestClient,
    account: User,
    token: str,
    migrated_database: Database,
    mutation_headers: Callable[[TestClient], dict[str, str]],
    role: UserRole,
) -> None:
    with migrated_database.sessions.begin() as session:
        session.execute(update(User).where(User.id == account.id).values(role=role))
    client.cookies.set("midori_session", token)
    assert_denied(client.post(f"{PREFIX}/staff"), 403, "CSRF_INVALID")
    response = client.post(f"{PREFIX}/staff", headers=mutation_headers(client))
    allowed = role in {UserRole.STAFF, UserRole.ADMIN}
    if allowed:
        assert response.status_code == 200
    else:
        assert_denied(response, 403, "FORBIDDEN")
    assert isinstance(client.app, FastAPI)
    assert client.app.state.protected_calls == int(allowed)
    with migrated_database.sessions() as session:
        saved = session.get(User, account.id)
        assert saved is not None
        assert saved.name == ("Изменено сотрудником" if allowed else "Анна")


def test_guests_with_valid_csrf_still_cannot_mutate_staff_data(
    client: TestClient, mutation_headers: Callable[[TestClient], dict[str, str]]
) -> None:
    assert_denied(
        client.post(f"{PREFIX}/staff", headers=mutation_headers(client)), 401, "AUTH_REQUIRED"
    )
    assert isinstance(client.app, FastAPI)
    assert client.app.state.protected_calls == 0


def test_repeated_dependencies_share_one_lookup_and_database_session_per_request(
    client: TestClient, token: str
) -> None:
    client.cookies.set("midori_session", token)
    assert isinstance(client.app, FastAPI)
    database: Database = client.app.state.database
    statements: list[str] = []

    def count_query(
        connection: object,
        cursor: object,
        statement: str,
        parameters: object,
        context: object,
        executemany: bool,
    ) -> None:
        statements.append(statement)

    event.listen(database.engine, "before_cursor_execute", count_query)
    try:
        response = client.get(f"{PREFIX}/twice")
        assert response.status_code == 200 and response.json() == {"shared": True}
        # One session lookup and one account lookup, despite three uses of the dependencies.
        assert len(statements) == 2
        statements.clear()
        assert client.get(f"{PREFIX}/twice").status_code == 200
        assert len(statements) == 2  # The next request must re-read the database.
    finally:
        event.remove(database.engine, "before_cursor_execute", count_query)


def test_ambiguous_session_cookies_are_rejected(client: TestClient, token: str) -> None:
    response = client.get(
        f"{PREFIX}/optional", headers={"Cookie": f"midori_session={token}; midori_session={token}"}
    )
    assert_denied(response, 403, "CSRF_INVALID")


def test_configured_session_cookie_is_used(client: TestClient, token: str) -> None:
    assert isinstance(client.app, FastAPI)
    client.app.state.settings = client.app.state.settings.model_copy(
        update={"session_cookie_name": "custom_session"}
    )
    client.cookies.set("midori_session", token)
    assert client.get(f"{PREFIX}/optional").json() == {"user_id": None}
    client.cookies.set("custom_session", token)
    assert client.get(f"{PREFIX}/authenticated").status_code == 200


def test_probe_routes_do_not_exist_in_the_real_application() -> None:
    assert all(not path.startswith(PREFIX) for path in create_app(Settings()).openapi()["paths"])


def test_empty_role_allowlists_fail_at_startup() -> None:
    with pytest.raises(ValueError, match="at least one valid UserRole"):
        require_roles()
