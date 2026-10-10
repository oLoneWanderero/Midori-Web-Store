"""Password hashing preserves input and rejects mismatches and invalid hashes."""

import pytest
from argon2 import PasswordHasher, Type, extract_parameters
from argon2.profiles import RFC_9106_LOW_MEMORY

from app.core.passwords import hash_password, password_needs_rehash, verify_password


def test_hash_uses_argon2id_random_salts_and_pinned_parameters() -> None:
    password = "  пароЛь-秘密-123  "
    first = hash_password(password)
    second = hash_password(password)
    assert first != second
    assert extract_parameters(first) == RFC_9106_LOW_MEMORY
    assert password not in first
    assert verify_password(password, first)
    assert verify_password(password, second)
    assert not verify_password(password.strip(), first)
    assert not verify_password(password.lower(), first)
    assert not password_needs_rehash(first)


def test_a_legacy_argon2id_profile_can_be_verified_and_upgraded() -> None:
    password = "legacy-password"
    previous = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, type=Type.ID)
    old_hash = previous.hash(password)
    assert verify_password(password, old_hash)
    assert password_needs_rehash(old_hash)
    replacement = hash_password(password)
    assert verify_password(password, replacement)
    assert not password_needs_rehash(replacement)


@pytest.mark.parametrize("password", ["", "1234567", "x" * 129])
def test_password_length_is_bounded_without_disclosure(password: str) -> None:
    with pytest.raises(ValueError, match="between 8 and 128"):
        hash_password(password)


@pytest.mark.parametrize("password", ["12345678", "я" * 128])
def test_boundary_lengths_work(password: str) -> None:
    encoded = hash_password(password)
    assert verify_password(password, encoded)


@pytest.mark.parametrize("encoded", ["", "raw-password", "$argon2id$bad", "$argon2i$bad"])
def test_invalid_hashes_fail_closed(encoded: str) -> None:
    assert not verify_password("some-password", encoded)


def test_wrong_password_fails() -> None:
    encoded = hash_password("correct-password")
    assert not verify_password("another-password", encoded)
    assert not verify_password("", encoded)
    assert not verify_password("x" * 129, encoded)
