from typing import Annotated

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import settings

_bearer = HTTPBearer()

_DEV_TOKEN = "dev-local-user"


def verify_token(credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer)]) -> str:
    """Verifica el token estático y devuelve el user_id fijo.
    Acepta api_secret (si está configurado) o el token de desarrollo 'dev-local-user'.
    El frontend compilado sin VITE_API_SECRET usa el token de desarrollo por defecto."""
    token = credentials.credentials

    if (settings.api_secret and token == settings.api_secret) or token == _DEV_TOKEN:
        return settings.fixed_user_id

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Token inválido",
        headers={"WWW-Authenticate": "Bearer"},
    )


CurrentUser = Annotated[str, Depends(verify_token)]
