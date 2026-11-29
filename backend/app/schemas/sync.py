from typing import Any, Literal

from pydantic import BaseModel


class SyncChange(BaseModel):
    table: str
    op: Literal["upsert", "delete"]
    record_id: str
    payload: dict[str, Any]


class SyncPushRequest(BaseModel):
    changes: list[SyncChange]


class FailedChange(BaseModel):
    table: str
    record_id: str


class SyncPushResponse(BaseModel):
    applied: int
    errors: list[str] = []
    # Cambios que NO se guardaron: el cliente debe dejarlos en su outbox para reintentar.
    failed: list[FailedChange] = []


class SyncPullResponse(BaseModel):
    exercises: list[dict[str, Any]] = []
    routines: list[dict[str, Any]] = []
    routine_days: list[dict[str, Any]] = []
    routine_day_exercises: list[dict[str, Any]] = []
    sessions: list[dict[str, Any]] = []
    session_exercises: list[dict[str, Any]] = []
    sets: list[dict[str, Any]] = []
    profiles: list[dict[str, Any]] = []
    body_metrics: list[dict[str, Any]] = []
    food_logs: list[dict[str, Any]] = []
    activity_logs: list[dict[str, Any]] = []
    pulled_at: str
