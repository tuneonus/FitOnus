"""How graph state is turned into checkpoint bytes: an explicit type allow-list, then AES-256-GCM.

Two defences, both on by default because checkpoints hold member health data (injuries, limitations,
training history) and outlive the request that produced them:

1. **Allow-listed deserialization.** LangGraph's default `JsonPlusSerializer` revives ANY importable
   class named in a checkpoint (with a warning). Ours revives only the state types a workflow lists,
   so a tampered row cannot make the service construct arbitrary objects.
2. **Authenticated encryption.** Every blob the serializer writes (graph state, pending writes,
   interrupt payloads, resume values) is encrypted with AES-256-GCM under a random 96-bit nonce.
   The cipher name stored next to the blob carries a key id (a hash prefix, never the key), so a
   rotated key can still read older threads while new writes use the current key. A blob that was
   NOT encrypted is refused on read instead of being trusted.

What this does not cover, by LangGraph's design: top-level state values that are plain `str`, `int`,
`float`, `bool` or `None` are stored inline in the `checkpoints.checkpoint` JSONB, unencrypted. So
workflow state must keep member-written text inside lists or models (see the workout planner state).
`tests/test_checkpoint_postgres_integration.py` scans every stored column for canary strings.
"""

import hashlib
import os
from collections.abc import Iterable, Sequence
from typing import Any, Final

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from langgraph.checkpoint.serde.base import CipherProtocol, SerializerProtocol
from langgraph.checkpoint.serde.encrypted import EncryptedSerializer
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer

CIPHER_NAME: Final = "aesgcm"
NONCE_BYTES: Final = 12
KEY_BYTES: Final = 32


class CheckpointCryptoError(Exception):
    """A checkpoint blob could not be decrypted (unknown key, tampered bytes, or not encrypted)."""


def key_id(key: bytes) -> str:
    """A short, non-reversible label for a key, stored with each blob to pick the key on read."""
    return hashlib.sha256(b"onusfit-checkpoint-key:" + key).hexdigest()[:12]


class AesGcmCipher(CipherProtocol):
    """AES-256-GCM with a fresh random nonce per blob; `previous` keys are only used to decrypt."""

    def __init__(self, current: bytes, previous: Sequence[bytes] = ()) -> None:
        for key in (current, *previous):
            if len(key) != KEY_BYTES:
                raise ValueError("checkpoint encryption keys must be 32 bytes")
        self._current_id = key_id(current)
        self._ciphers: dict[str, AESGCM] = {key_id(k): AESGCM(k) for k in previous}
        self._ciphers[self._current_id] = AESGCM(current)

    def encrypt(self, plaintext: bytes) -> tuple[str, bytes]:
        nonce = os.urandom(NONCE_BYTES)
        sealed = self._ciphers[self._current_id].encrypt(nonce, plaintext, None)
        return f"{CIPHER_NAME}.{self._current_id}", nonce + sealed

    def decrypt(self, ciphername: str, ciphertext: bytes) -> bytes:
        name, _, kid = ciphername.partition(".")
        cipher = self._ciphers.get(kid) if name == CIPHER_NAME else None
        if cipher is None:
            raise CheckpointCryptoError("checkpoint blob uses an unknown encryption key")
        try:
            return cipher.decrypt(ciphertext[:NONCE_BYTES], ciphertext[NONCE_BYTES:], None)
        except InvalidTag:
            raise CheckpointCryptoError("checkpoint blob failed authentication") from None


class StrictEncryptedSerializer(EncryptedSerializer):
    """`EncryptedSerializer` that refuses unencrypted blobs instead of deserializing them."""

    def loads_typed(self, data: tuple[str, bytes]) -> Any:
        type_tag = data[0]
        if "+" not in type_tag:
            raise CheckpointCryptoError("unencrypted checkpoint blob refused")
        return super().loads_typed(data)


def build_checkpoint_serializer(
    *,
    current_key: bytes,
    previous_keys: Sequence[bytes] = (),
    allowed_types: Iterable[type[Any]],
) -> SerializerProtocol:
    """The serializer every checkpointer in this service uses."""
    inner = JsonPlusSerializer(allowed_msgpack_modules=tuple(allowed_types))
    return StrictEncryptedSerializer(AesGcmCipher(current_key, previous_keys), inner)
