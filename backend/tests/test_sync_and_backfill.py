"""Sync push (cambios fallidos) y relleno de micronutrientes con Gemini simulado."""
import json
import sys
import time
import types
import uuid
from datetime import datetime, timezone

from app.config import settings
from app.models import FoodLog
from app.routers import admin as admin_mod
from tests.conftest import TEST_USER_A, auth

UID = TEST_USER_A


def test_push_reports_failed_changes(client):
    now = datetime.now(timezone.utc).isoformat()
    good = str(uuid.uuid4())
    changes = [
        {"table": "routines", "op": "upsert", "record_id": good,
         "payload": {"id": good, "name": "A", "is_active": True, "updated_at": now}},
        {"table": "nope", "op": "upsert", "record_id": "x1", "payload": {}},
        {"table": "routines", "op": "upsert", "record_id": "bad",
         "payload": {"id": "bad", "campo_que_no_existe": 1, "updated_at": now}},
    ]
    r = client.post("/sync/push", json={"changes": changes}, headers=auth()).json()
    assert r["applied"] == 1
    assert {(f["table"], f["record_id"]) for f in r["failed"]} == {("nope", "x1"), ("routines", "bad")}

def _fake_genai(monkeypatch, behaviour):
    calls = []
    class Resp:
        def __init__(self, text): self.text, self.candidates = text, []
    class Models:
        def generate_content(self, model, contents, config):
            calls.append(model)
            return behaviour(model, contents)
    class Client:
        def __init__(self, api_key, http_options=None):
            assert http_options.timeout == admin_mod._BACKFILL_CALL_TIMEOUT_MS
            self.models = Models()
    gt = types.SimpleNamespace(HttpOptions=lambda timeout: types.SimpleNamespace(timeout=timeout),
                               GenerateContentConfig=lambda **k: k)
    genai = types.SimpleNamespace(Client=Client)
    google = types.ModuleType("google"); google.genai = genai
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.genai", genai)
    monkeypatch.setitem(sys.modules, "google.genai.types", gt)
    genai.types = gt
    monkeypatch.setattr(settings, "gemini_api_key", "k")
    monkeypatch.setattr(admin_mod, "_backfill_preferred_model", None)
    return calls, Resp

def _add_logs(db, n):
    for i in range(n):
        kw = {"micronutrients": None} if i % 2 else {}  # mitad JSON null, mitad NULL SQL
        db.add(FoodLog(id=str(uuid.uuid4()), user_id=UID, description=f"comida {i}", weight_g=100,
                       calories_kcal=100, logged_at=datetime.now().date(),
                       updated_at=datetime.now(timezone.utc), **kw))
    db.commit()

def test_backfill_one_call_per_batch_and_fallback(client, db_session, monkeypatch):
    db = db_session
    _add_logs(db, 12)
    def beh(model, prompt):
        if model == "gemini-3.5-flash-lite":
            raise Exception("404 not found")
        n = prompt.count('" (100 g)')
        return Resp(json.dumps({"items": [{"i": i, "iron_mg": 1.234, "zinc_mg": 2} for i in range(n)]}))
    calls, Resp = _fake_genai(monkeypatch, beh)
    r = client.post("/admin/backfill-micronutrients?limit=10", headers=auth()).json()
    assert r["updated"] == 10 and r["remaining"] == 2 and r["model"] == "gemini-3.1-flash-lite"
    assert calls == ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]
    r2 = client.post("/admin/backfill-micronutrients?limit=10", headers=auth()).json()
    assert r2["updated"] == 2 and r2["remaining"] == 0
    assert calls[2] == "gemini-3.1-flash-lite"  # recuerda el modelo que funcionó
    db.expire_all(); log = db.query(FoodLog).first()
    assert log.micronutrients == {"iron_mg": 1.23, "zinc_mg": 2.0}

def test_backfill_reports_error_and_respects_budget(client, db_session, monkeypatch):
    db = db_session
    _add_logs(db, 3)
    monkeypatch.setattr(admin_mod, "_BACKFILL_BUDGET_S", 0.05)
    def beh(model, prompt):
        time.sleep(0.1); return Resp('{"items": [')  # JSON cortado
    calls, Resp = _fake_genai(monkeypatch, beh)
    r = client.post("/admin/backfill-micronutrients", headers=auth()).json()
    assert r["updated"] == 0 and r["remaining"] == 3
    assert len(calls) == 1 and "tiempo agotado" in r["last_error"]


def test_push_profile_with_local_id_updates_existing(client):
    """El móvil guarda el perfil con id 'local-user-dev'; el servidor usa el user_id real."""
    def change(name, ts):
        return {"table": "profiles", "op": "upsert", "record_id": "local-user-dev",
                "payload": {"user_id": "local-user-dev", "display_name": name, "units": "kg",
                            "updated_at": ts}}
    h = auth()
    r1 = client.post("/sync/push", json={"changes": [change("A", "2026-11-29T10:00:00Z")]}, headers=h).json()
    r2 = client.post("/sync/push", json={"changes": [change("Valentin", "2026-11-29T13:12:36Z")]}, headers=h).json()
    assert r1["failed"] == [] and r2["failed"] == [], (r1, r2)
    profiles = client.get("/sync/pull", headers=h).json()["profiles"]
    assert [(p["user_id"], p["display_name"]) for p in profiles] == [(TEST_USER_A, "Valentin")]
