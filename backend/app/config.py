from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")

    database_url: str = ""
    api_secret: str = ""          # alternativa a setup_code para registrar dispositivos
    fixed_user_id: str = "local-user-dev"  # user_id fijo que se usa en todas las tablas
    cors_origins: str = "http://localhost:5173"
    gemini_api_key: str = ""
    # Login con passkeys (Face ID / Touch ID / Windows Hello)
    # Orígenes desde los que se permite registrar/usar passkeys (el rp_id es su hostname).
    webauthn_origins: str = "https://gymlog-5y6y.onrender.com,http://localhost:5173"
    # Código para dar de alta un dispositivo nuevo. Si está vacío se usa api_secret; si
    # ambos están vacíos, solo se puede registrar el PRIMER dispositivo (bootstrap).
    setup_code: str = ""
    session_days: int = 30

    @property
    def webauthn_origins_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.webauthn_origins.split(",") if o.strip()]

    @property
    def is_local_dev(self) -> bool:
        """BD SQLite local (o sin BD): se acepta el token de desarrollo."""
        return not self.database_url or self.database_url.startswith("sqlite")

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",")]


settings = Settings()
