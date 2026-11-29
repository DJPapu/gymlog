"""Flujo completo de passkeys con un autenticador software (simula Face ID)."""

import base64
import hashlib
import json
import struct

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

from app.config import settings

ORIGIN = "https://gymlog-5y6y.onrender.com"
RP_ID = "gymlog-5y6y.onrender.com"
H = {"Origin": ORIGIN}


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def b64u_dec(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class SoftAuthenticator:
    """Autenticador de plataforma mínimo: clave P-256, attestation 'none', UV activado."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.cred_id = b"cred-" + bytes(range(16))
        self.sign_count = 0

    def _cose_key(self) -> bytes:
        nums = self.key.public_key().public_numbers()
        return cbor2.dumps({1: 2, 3: -7, -1: 1, -2: nums.x.to_bytes(32, "big"), -3: nums.y.to_bytes(32, "big")})

    def create(self, options: dict, origin: str = ORIGIN) -> dict:
        client_data = json.dumps(
            {"type": "webauthn.create", "challenge": options["challenge"], "origin": origin}
        ).encode()
        auth_data = (
            hashlib.sha256(options["rp"]["id"].encode()).digest()
            + bytes([0x45])  # UP | UV | AT
            + struct.pack(">I", 0)
            + bytes(16)
            + struct.pack(">H", len(self.cred_id))
            + self.cred_id
            + self._cose_key()
        )
        att_obj = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        return {
            "id": b64u(self.cred_id),
            "rawId": b64u(self.cred_id),
            "type": "public-key",
            "response": {"clientDataJSON": b64u(client_data), "attestationObject": b64u(att_obj)},
        }

    def get(self, options: dict, origin: str = ORIGIN, uv: bool = True) -> dict:
        client_data = json.dumps(
            {"type": "webauthn.get", "challenge": options["challenge"], "origin": origin}
        ).encode()
        self.sign_count += 1
        auth_data = (
            hashlib.sha256(options["rpId"].encode()).digest()
            + bytes([0x05 if uv else 0x01])
            + struct.pack(">I", self.sign_count)
        )
        sig = self.key.sign(auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        return {
            "id": b64u(self.cred_id),
            "rawId": b64u(self.cred_id),
            "type": "public-key",
            "response": {
                "clientDataJSON": b64u(client_data),
                "authenticatorData": b64u(auth_data),
                "signature": b64u(sig),
                "userHandle": b64u(settings.fixed_user_id.encode()),
            },
        }


@pytest.fixture()
def setup_code(monkeypatch):
    monkeypatch.setattr("app.config.settings.setup_code", "codigo-secreto-123")
    import app.routers.auth as auth_router

    auth_router._failed_setup.clear()
    return "codigo-secreto-123"


def _register(client, dev: SoftAuthenticator, code: str | None, headers: dict | None = None):
    r = client.post("/auth/register/options", json={"setup_code": code, "device_name": "iPhone"},
                    headers={**H, **(headers or {})})
    if r.status_code != 200:
        return r
    body = r.json()
    assert body["options"]["rp"]["id"] == RP_ID
    assert body["options"]["authenticatorSelection"]["userVerification"] == "required"
    return client.post("/auth/register/verify",
                       json={"challenge_id": body["challenge_id"], "credential": dev.create(body["options"])},
                       headers=H)


def _login(client, dev: SoftAuthenticator, **kw):
    body = client.post("/auth/login/options", headers=H).json()
    return client.post("/auth/login/verify",
                       json={"challenge_id": body["challenge_id"], "credential": dev.get(body["options"], **kw)},
                       headers=H)


def test_full_flow_register_login_and_use_api(client, setup_code):
    phone = SoftAuthenticator()
    r = _register(client, phone, setup_code)
    assert r.status_code == 200, r.text
    reg_token = r.json()["token"]
    assert client.get("/exercises/", headers={"Authorization": f"Bearer {reg_token}"}).status_code == 200

    r = _login(client, phone)
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    assert client.get("/exercises/", headers={"Authorization": f"Bearer {token}"}).status_code == 200

    # logout invalida la sesión
    assert client.post("/auth/logout", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    assert client.get("/exercises/", headers={"Authorization": f"Bearer {token}"}).status_code == 401

    devices = client.get("/auth/devices", headers={"Authorization": f"Bearer {reg_token}"}).json()
    assert [d["device_name"] for d in devices] == ["iPhone"]


def test_register_requires_setup_code(client, setup_code):
    r = _register(client, SoftAuthenticator(), "incorrecto")
    assert r.status_code == 403
    r = _register(client, SoftAuthenticator(), None)
    assert r.status_code == 403


def test_add_second_device_with_existing_session(client, setup_code):
    token = _register(client, SoftAuthenticator(), setup_code).json()["token"]
    pc = SoftAuthenticator()
    pc.cred_id = b"cred-pc-" + bytes(range(8))
    r = _register(client, pc, None, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text


def test_bootstrap_without_code_only_first_device(client, monkeypatch):
    monkeypatch.setattr("app.config.settings.setup_code", "")
    monkeypatch.setattr("app.config.settings.api_secret", "")
    assert client.get("/auth/status").json() == {"has_credentials": False, "setup_code_required": False}
    assert _register(client, SoftAuthenticator(), None).status_code == 200
    second = SoftAuthenticator()
    second.cred_id = b"otro-" + bytes(range(10))
    assert _register(client, second, None).status_code == 403


def test_login_rejects_unknown_device_and_bad_origin_and_no_uv(client, setup_code):
    phone = SoftAuthenticator()
    _register(client, phone, setup_code)

    stranger = SoftAuthenticator()
    stranger.cred_id = b"desconocido-1234"
    assert _login(client, stranger).status_code == 401

    # Origen no permitido
    r = client.post("/auth/login/options", headers={"Origin": "https://evil.example"})
    assert r.status_code == 400

    # Sin verificación de usuario (Face ID) → rechazado
    assert _login(client, phone, uv=False).status_code == 401

    # Firma de otro autenticador con el mismo id → rechazado
    impostor = SoftAuthenticator()
    impostor.cred_id = phone.cred_id
    assert _login(client, impostor).status_code == 401


def test_challenge_cannot_be_reused(client, setup_code):
    phone = SoftAuthenticator()
    _register(client, phone, setup_code)
    body = client.post("/auth/login/options", headers=H).json()
    cred = phone.get(body["options"])
    payload = {"challenge_id": body["challenge_id"], "credential": cred}
    assert client.post("/auth/login/verify", json=payload, headers=H).status_code == 200
    assert client.post("/auth/login/verify", json=payload, headers=H).status_code == 400
