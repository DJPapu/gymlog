"""
Test fixtures usando SQLite en memoria (una única conexión para evitar el problema
de que cada conexión a :memory: crea una BD distinta).

La app real exige una sesión iniciada con passkey: `auth(user_id)` crea una sesión
válida directamente en la BD de test y devuelve la cabecera Authorization.
"""

import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app.auth import hash_token
from app.db import get_db
from app.main import app
from app.models import AuthSession, Base  # side-effect: registers all table metadata

TEST_USER_A = "user-a-uuid-1234"
TEST_USER_B = "user-b-uuid-5678"

_current_db: Session | None = None


@pytest.fixture(scope="session")
def connection():
    """Single SQLite in-memory connection shared across all tests."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
    )
    conn = engine.connect()
    Base.metadata.create_all(bind=conn)
    yield conn
    conn.close()
    engine.dispose()


@pytest.fixture()
def db_session(connection):
    """Each test gets its own transaction that rolls back at the end."""
    global _current_db
    trans = connection.begin_nested()
    session = Session(bind=connection)

    @event.listens_for(session, "after_transaction_end")
    def restart_savepoint(s, transaction):
        if transaction.nested and not transaction._parent.nested:
            s.expire_all()

    _current_db = session
    yield session
    _current_db = None
    session.close()
    trans.rollback()


@pytest.fixture()
def client(db_session, monkeypatch):
    # Simula producción (Postgres): el token de desarrollo NO se acepta.
    monkeypatch.setattr("app.config.settings.database_url", "postgresql://test-only")
    # No ejecutar migraciones ni importar catálogo al arrancar la app en tests.
    monkeypatch.setattr("app.main.command.upgrade", lambda *a, **k: None)
    monkeypatch.setattr("app.scripts.import_catalog.main", lambda *a, **k: None)

    def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db
    with TestClient(app, base_url="http://testserver/api") as c:
        yield c
    app.dependency_overrides.clear()


def auth(user_id: str = TEST_USER_A) -> dict[str, str]:
    """Crea una sesión válida para `user_id` y devuelve la cabecera Authorization."""
    assert _current_db is not None, "auth() necesita el fixture client/db_session"
    token = secrets.token_urlsafe(16)
    _current_db.add(
        AuthSession(
            token_hash=hash_token(token),
            user_id=user_id,
            credential_id="test-credential",
            expires_at=datetime.now(timezone.utc) + timedelta(days=1),
        )
    )
    _current_db.flush()
    return {"Authorization": f"Bearer {token}"}
