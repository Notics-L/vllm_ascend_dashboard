"""Lightweight authenticated secret encryption for DB-stored credentials (stdlib only)."""

import base64
from hashlib import sha256
import hmac
from secrets import token_bytes

from core.config import get_settings

_ENC_PREFIX = "enc:v1:"


def _keystream(master_key: bytes, nonce: bytes, length: int) -> bytes:
    blocks = bytearray()
    counter = 0
    while len(blocks) < length:
        blocks.extend(
            hmac.new(
                master_key,
                nonce + counter.to_bytes(4, "big"),
                sha256,
            ).digest()
        )
        counter += 1
    return bytes(blocks[:length])


def encrypt_secret(plaintext: str) -> str:
    secret_key = get_settings().secret_key
    if not secret_key:
        return plaintext
    master = sha256(secret_key.encode("utf-8")).digest()
    nonce = token_bytes(16)
    raw = plaintext.encode("utf-8")
    stream = _keystream(master, nonce, len(raw))
    ciphertext = bytes(a ^ b for a, b in zip(raw, stream, strict=True))
    mac = hmac.new(master, nonce + ciphertext, sha256).digest()
    encoded = base64.urlsafe_b64encode(nonce + mac + ciphertext).decode("ascii")
    return f"{_ENC_PREFIX}{encoded}"


def decrypt_secret(stored: str | None) -> str | None:
    if not stored:
        return None
    if not stored.startswith(_ENC_PREFIX):
        return stored
    secret_key = get_settings().secret_key
    if not secret_key:
        return None
    try:
        blob = base64.urlsafe_b64decode(stored[len(_ENC_PREFIX) :].encode("ascii"))
        if len(blob) < 48:
            return None
        nonce, mac, ciphertext = blob[:16], blob[16:48], blob[48:]
        master = sha256(secret_key.encode("utf-8")).digest()
        expected_mac = hmac.new(master, nonce + ciphertext, sha256).digest()
        if not hmac.compare_digest(mac, expected_mac):
            return None
        stream = _keystream(master, nonce, len(ciphertext))
        raw = bytes(a ^ b for a, b in zip(ciphertext, stream, strict=True))
        return raw.decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
