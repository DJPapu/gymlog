"""Login con passkeys (WebAuthn): Face ID en iPhone, Touch ID / Windows Hello en PC.

Flujo:
- Alta de dispositivo: /auth/register/options (con código de alta o sesión ya iniciada)
  -> navigator.credentials.create() -> /auth/register/verify -> devuelve token de sesión.
- Login: /auth/login/options -> navigator.credentials.get() (Face ID)
  -> /auth/login/verify -> devuelve token de sesión.
"""

import hmac
import json
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.auth import CurrentUser, hash_token, user_from_token
from app.config import settings
from app.db import get_db
from app.models.auth import AuthSession, WebAuthnCredential

router = APIRouter(prefix="/auth", tags=["auth"])

_RP_NAME = "GymLog"
_CHALLENGE_TTL_S = 300

# Retos pendientes en memoria: challenge_id -> (challenge, kind, origin, expira, datos)
# (Render free corre una sola instancia; si se reinicia, el usuario simplemente reintenta.)
_challenges: dict[str, tuple[bytes, str, str, float, dict[str, Any]]] = {}

# Freno simple a la fuerza bruta del código de alta.
_failed_setup: list[float] = []
_MAX_FAILED_SETUP = 10
_FAILED_WINDOW_S = 900


def _origin_and_rp(request: Request) -> tuple[str, str]:
    origin = (request.headers.get("origin") or "").rstrip("/")
    if origin not in settings.webauthn_origins_list:
        raise HTTPException(status_code=400, detail=f"Origen no permitido para passkeys: {origin!r}")
    rp_id = urlparse(origin).hostname or ""
    return origin, rp_id


def _store_challenge(challenge: bytes, kind: str, origin: str, data: dict[str, Any] | None = None) -> str:
    now = time.monotonic()
    for k in [k for k, v in _challenges.items() if v[3] < now]:
        _challenges.pop(k, None)
    challenge_id = secrets.token_urlsafe(16)
    _challenges[challenge_id] = (challenge, kind, origin, now + _CHALLENGE_TTL_S, data or {})
    return challenge_id


def _pop_challenge(challenge_id: str, kind: str, origin: str) -> tuple[bytes, dict[str, Any]]:
    item = _challenges.pop(challenge_id, None)
    if item is None or item[1] != kind or item[2] != origin or item[3] < time.monotonic():
        raise HTTPException(status_code=400, detail="El reto ha caducado; vuelve a intentarlo.")
    return item[0], item[4]


def _new_session(db: Session, user_id: str, credential_id: str) -> str:
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    # Limpieza de sesiones caducadas
    db.execute(delete(AuthSession).where(AuthSession.expires_at < now))
    db.add(
        AuthSession(
            token_hash=hash_token(token),
            user_id=user_id,
            credential_id=credential_id,
            expires_at=now + timedelta(days=settings.session_days),
        )
    )
    return token


def _expected_setup_code() -> str:
    return settings.setup_code or settings.api_secret


def _bearer_user(authorization: str | None, db: Session) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return user_from_token(authorization[7:].strip(), db)
    return None


# ── Estado ────────────────────────────────────────────────────────────────────


@router.get("/status")
def auth_status(db: Session = Depends(get_db)) -> dict[str, Any]:
    count = db.execute(select(func.count()).select_from(WebAuthnCredential)).scalar_one()
    return {
        "has_credentials": count > 0,
        # Sin código configurado y sin dispositivos: el primero se registra sin código.
        "setup_code_required": bool(_expected_setup_code()) or count > 0,
    }


# ── Alta de dispositivo ───────────────────────────────────────────────────────


class RegisterOptionsRequest(BaseModel):
    setup_code: str | None = None
    device_name: str | None = None


@router.post("/register/options")
def register_options(
    body: RegisterOptionsRequest,
    request: Request,
    db: Session = Depends(get_db),
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    origin, rp_id = _origin_and_rp(request)
    existing = list(db.execute(select(WebAuthnCredential)).scalars())

    authorized = _bearer_user(authorization, db) is not None  # añadir otro dispositivo
    if not authorized:
        expected = _expected_setup_code()
        if expected:
            now = time.monotonic()
            _failed_setup[:] = [t for t in _failed_setup if t > now - _FAILED_WINDOW_S]
            if len(_failed_setup) >= _MAX_FAILED_SETUP:
                raise HTTPException(status_code=429, detail="Demasiados intentos. Espera 15 minutos.")
            if not hmac.compare_digest((body.setup_code or "").strip(), expected):
                _failed_setup.append(now)
                raise HTTPException(status_code=403, detail="Código de alta incorrecto.")
        elif existing:
            raise HTTPException(
                status_code=403,
                detail="Ya hay dispositivos registrados: inicia sesión en uno y añade este desde allí, "
                "o configura SETUP_CODE en el servidor.",
            )

    options = generate_registration_options(
        rp_id=rp_id,
        rp_name=_RP_NAME,
        user_id=settings.fixed_user_id.encode(),
        user_name="valentin",
        user_display_name="GymLog",
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(c.id)) for c in existing
        ],
    )
    challenge_id = _store_challenge(
        options.challenge, "register", origin, {"device_name": (body.device_name or "")[:100]}
    )
    return {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}


class VerifyRequest(BaseModel):
    challenge_id: str
    credential: dict[str, Any]


@router.post("/register/verify")
def register_verify(
    body: VerifyRequest, request: Request, db: Session = Depends(get_db)
) -> dict[str, str]:
    origin, rp_id = _origin_and_rp(request)
    challenge, data = _pop_challenge(body.challenge_id, "register", origin)
    try:
        verified = verify_registration_response(
            credential=body.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            require_user_verification=True,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"No se pudo verificar la passkey: {exc}") from exc

    cred_id = bytes_to_base64url(verified.credential_id)
    db.add(
        WebAuthnCredential(
            id=cred_id,
            user_id=settings.fixed_user_id,
            public_key=bytes_to_base64url(verified.credential_public_key),
            sign_count=verified.sign_count,
            device_name=data.get("device_name") or None,
            last_used_at=datetime.now(timezone.utc),
        )
    )
    token = _new_session(db, settings.fixed_user_id, cred_id)
    db.commit()
    return {"token": token}


# ── Login ─────────────────────────────────────────────────────────────────────


@router.post("/login/options")
def login_options(request: Request) -> dict[str, Any]:
    origin, rp_id = _origin_and_rp(request)
    # Sin allowCredentials: el sistema ofrece las passkeys guardadas de este sitio (Face ID).
    options = generate_authentication_options(
        rp_id=rp_id, user_verification=UserVerificationRequirement.REQUIRED
    )
    challenge_id = _store_challenge(options.challenge, "login", origin)
    return {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}


@router.post("/login/verify")
def login_verify(
    body: VerifyRequest, request: Request, db: Session = Depends(get_db)
) -> dict[str, str]:
    origin, rp_id = _origin_and_rp(request)
    challenge, _ = _pop_challenge(body.challenge_id, "login", origin)
    cred = db.get(WebAuthnCredential, str(body.credential.get("id", "")))
    if cred is None:
        raise HTTPException(status_code=401, detail="Este dispositivo no está registrado.")
    try:
        verified = verify_authentication_response(
            credential=body.credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id,
            expected_origin=origin,
            credential_public_key=base64url_to_bytes(cred.public_key),
            credential_current_sign_count=cred.sign_count,
            require_user_verification=True,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=401, detail=f"No se pudo verificar: {exc}") from exc

    cred.sign_count = verified.new_sign_count
    cred.last_used_at = datetime.now(timezone.utc)
    token = _new_session(db, cred.user_id, cred.id)
    db.commit()
    return {"token": token}


# ── Sesión ────────────────────────────────────────────────────────────────────


@router.post("/logout")
def logout(
    user_id: CurrentUser,
    db: Session = Depends(get_db),
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    token = (authorization or "")[7:].strip()
    db.execute(delete(AuthSession).where(AuthSession.token_hash == hash_token(token)))
    db.commit()
    return {"ok": True}


@router.get("/devices")
def list_devices(user_id: CurrentUser, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    creds = db.execute(
        select(WebAuthnCredential).where(WebAuthnCredential.user_id == user_id)
    ).scalars()
    return [
        {
            "id": c.id,
            "device_name": c.device_name,
            "created_at": c.created_at.isoformat() if c.created_at else None,
            "last_used_at": c.last_used_at.isoformat() if c.last_used_at else None,
        }
        for c in creds
    ]
