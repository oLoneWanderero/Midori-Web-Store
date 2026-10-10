"""Session secrets are opaque and only deterministic digests are persisted."""

import base64
import hashlib
import re

import pytest

from app.core.session_tokens import generate_session_token, hash_session_token


def test_tokens_have_256_bits_and_are_suitable_for_cookies() -> None:
    tokens = {generate_session_token() for _ in range(10)}
    assert len(tokens) == 10
    for token in tokens:
        assert re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
        assert len(base64.urlsafe_b64decode(token + "=")) == 32


def test_digest_is_sha256_and_never_contains_the_token() -> None:
    token = generate_session_token()
    encoded = hash_session_token(token)
    assert encoded == hashlib.sha256(token.encode("ascii")).hexdigest()
    assert re.fullmatch(r"[a-f0-9]{64}", encoded)
    assert token not in encoded
    assert hash_session_token(token) == encoded
    assert hash_session_token(generate_session_token()) != encoded


@pytest.mark.parametrize("token", ["", "short", "a" * 42, "a" * 44, "я" * 43, "!" * 43])
def test_malformed_tokens_are_rejected_without_reflecting_input(token: str) -> None:
    with pytest.raises(ValueError) as error:
        hash_session_token(token)
    assert str(error.value) == "Invalid session token format"
