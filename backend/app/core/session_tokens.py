"""Opaque session tokens: 256 random bits for cookies, SHA-256 digests for PostgreSQL."""

import hashlib
import re
import secrets


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_session_token(token: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise ValueError("Invalid session token format")
    return hashlib.sha256(token.encode("ascii")).hexdigest()
