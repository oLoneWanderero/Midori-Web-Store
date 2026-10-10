"""Model registry for Alembic; import domain models here as they are implemented."""

from app.db.base import Base as Base
from app.models.login_rate_limit import LoginRateLimit as LoginRateLimit
from app.models.user import User as User
from app.models.user import UserRole as UserRole
from app.models.user import UserSession as UserSession
