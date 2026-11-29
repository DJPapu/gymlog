from datetime import datetime, timedelta, timezone

from app.auth import hash_token
from app.models import AuthSession
from tests.conftest import auth


def test_health_no_auth(client):
    r = client.get("/health")
    assert r.status_code == 200


def test_reject_no_token(client):
    r = client.get("/exercises/")
    assert r.status_code in (401, 403)


def test_reject_invalid_token(client):
    r = client.get("/exercises/", headers={"Authorization": "Bearer token-invalido"})
    assert r.status_code == 401


def test_reject_dev_token_in_production(client):
    r = client.get("/exercises/", headers={"Authorization": "Bearer dev-local-user"})
    assert r.status_code == 401


def test_accept_dev_token_in_local_dev(client, monkeypatch):
    monkeypatch.setattr("app.config.settings.database_url", "sqlite:///./gymlog_dev.db")
    r = client.get("/exercises/", headers={"Authorization": "Bearer dev-local-user"})
    assert r.status_code == 200


def test_reject_expired_session(client, db_session):
    db_session.add(
        AuthSession(
            token_hash=hash_token("caducado"),
            user_id="u",
            credential_id="c",
            expires_at=datetime.now(timezone.utc) - timedelta(minutes=1),
        )
    )
    db_session.flush()
    r = client.get("/exercises/", headers={"Authorization": "Bearer caducado"})
    assert r.status_code == 401


def test_accept_valid_session(client):
    r = client.get("/exercises/", headers=auth())
    assert r.status_code == 200
