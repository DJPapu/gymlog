"""Autenticación: sesiones creadas al iniciar sesión con una passkey (Face ID).

El frontend envía `Authorization: Bearer <token de sesión>`. En la BD solo se guarda
el SHA-256 del token. En desarrollo local (BD SQLite) se acepta además el token
'dev-local-user' para no tener que registrar passkeys en localhost.
"""

import hashlib
from datetime import datetime, timezone
from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models.auth import AuthSession

_bearer = HTTPBearer()

DEV_TOKEN = "dev-local-user"


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _as_aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def user_from_token(token: str, db: Session) -> str | None:
    if settings.is_local_dev and token == DEV_TOKEN:
        return settings.fixed_user_id
    sess = db.execute(
        select(AuthSession).where(AuthSession.token_hash == hash_token(token))
    ).scalar_one_or_none()
    if sess is None or _as_aware(sess.expires_at) < datetime.now(timezone.utc):
        return None
    return sess.user_id


def verify_token(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer)],
    db: Session = Depends(get_db),
) -> str:
    user_id = user_from_token(credentials.credentials, db)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sesión no válida o caducada",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user_id


CurrentUser = Annotated[str, Depends(verify_token)]
