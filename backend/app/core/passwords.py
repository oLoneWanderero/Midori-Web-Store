"""Argon2id hashing; passwords are never trimmed or normalized."""

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from argon2.profiles import RFC_9106_LOW_MEMORY

_hasher = PasswordHasher.from_parameters(RFC_9106_LOW_MEMORY)


def hash_password(password: str) -> str:
    if not 8 <= len(password) <= 128:
        raise ValueError("Password must contain between 8 and 128 characters")
    return _hasher.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    if not 8 <= len(password) <= 128 or not password_hash.startswith("$argon2id$"):
        return False
    try:
        return _hasher.verify(password_hash, password)
    except InvalidHashError, VerificationError:
        return False


def password_needs_rehash(password_hash: str) -> bool:
    # Call only after successful verification, while the password is available.
    return _hasher.check_needs_rehash(password_hash)
