"""StarWharf unified relay profile hub: CRUD, key masking, probe, and one-click apply."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import threading
from urllib.parse import urlsplit
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

import codex_provider
import provider_connections as connections

PATH = "/api/admin/relays"
BACKENDS = ("claude", "codex", "opencode", "gemini")
MAX_BODY_BYTES = 16 * 1024
MAX_PROFILES = 128
ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")

DEFAULT_PROTOCOL = {
    "claude": "anthropic",
    "codex": "responses",
    "opencode": "chat_completions",
    "gemini": "gemini",
}
DEFAULT_AUTH_HEADER = {
    "claude": "bearer",
    "codex": "bearer",
    "opencode": "bearer",
    "gemini": "x-goog-api-key",
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _key_hint(api_key: str) -> str:
    key = (api_key or "").strip()
    if len(key) < 8:
        return "••••"
    prefix = key[:3] if key.startswith(("sk-", "AIz")) else ""
    return f"{prefix}…{key[-4:]}" if prefix else f"••••{key[-4:]}"


def _host_and_insecure(base_url: str) -> tuple[str, bool]:
    parsed = urlsplit(base_url)
    host = parsed.netloc
    insecure = parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
    return host, insecure


def _sanitize_text(value: object, max_len: int, field_name: str, *, required: bool = False) -> str:
    if value is None:
        if required:
            raise HTTPException(400, f"Missing {field_name}.")
        return ""
    if not isinstance(value, str):
        raise HTTPException(400, f"Invalid {field_name}.")
    cleaned = " ".join(value.split())
    if required and not cleaned:
        raise HTTPException(400, f"{field_name} cannot be empty.")
    if len(cleaned) > max_len:
        raise HTTPException(400, f"{field_name} is too long.")
    return cleaned


def _validate_relay_fields(payload: dict, existing: dict | None = None) -> dict:
    backend = payload.get("backend") if existing is None else existing["backend"]
    if backend not in BACKENDS:
        raise HTTPException(400, "Unsupported backend for relay hub.")
    if existing is not None and "backend" in payload and payload["backend"] != existing["backend"]:
        raise HTTPException(400, "Cannot change the backend of an existing relay. Create a new relay instead.")

    name = _sanitize_text(payload.get("name", existing["name"] if existing else None), 100, "name", required=True)
    notes = _sanitize_text(payload.get("notes", existing["notes"] if existing else ""), 200, "notes", required=False)

    raw_url = payload.get("base_url", existing["base_url"] if existing else "")
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise HTTPException(400, "Base URL is required.")
    base_url = raw_url.strip()

    raw_key = payload.get("api_key")
    if raw_key is None or (isinstance(raw_key, str) and not raw_key.strip()):
        if existing is None or not existing.get("api_key"):
            raise HTTPException(400, "API key is required.")
        api_key = existing["api_key"]
    elif isinstance(raw_key, str):
        api_key = raw_key.strip()
    else:
        raise HTTPException(400, "Invalid API key.")

    raw_model = payload.get("model", existing["model"] if existing else "")
    model = "" if raw_model is None else str(raw_model).strip() if isinstance(raw_model, str) else None
    if model is None:
        raise HTTPException(400, "Invalid model.")

    protocol = payload.get("protocol", existing["protocol"] if existing else DEFAULT_PROTOCOL[backend])
    auth_header = payload.get("auth_header", existing["auth_header"] if existing else DEFAULT_AUTH_HEADER[backend])

    if backend == "codex":
        if protocol != "responses" or auth_header != "bearer":
            raise HTTPException(400, "Codex relays use responses protocol with bearer authentication.")
        selected = codex_provider.validate_selection(
            {"base_url": base_url, "api_key": api_key, "model": model or None},
            saved_source=True,
        )
        normalized_url = selected["base_url"]
        normalized_model = selected.get("model") or ""
    else:
        selected = connections.selection(
            backend,
            {
                "base_url": base_url,
                "api_key": api_key,
                "model": model,
                "protocol": protocol,
                "auth_header": auth_header,
                "expected_revision": 0,
            },
            saved_source=True,
        )
        normalized_url = selected["base_url"]
        normalized_model = selected.get("model") or ""

    if api_key in name or api_key in notes or api_key in normalized_model:
        raise HTTPException(400, "Do not place the API key inside name, model, or notes.")

    relay_id = existing["id"] if existing else payload.get("id")
    if relay_id is None or relay_id == "":
        relay_id = f"relay-{uuid.uuid4().hex[:12]}"
    elif not isinstance(relay_id, str) or not ID_RE.fullmatch(relay_id):
        raise HTTPException(400, "Invalid relay id.")

    host, insecure = _host_and_insecure(normalized_url)
    return {
        "id": relay_id,
        "name": name,
        "backend": backend,
        "base_url": normalized_url,
        "host": host,
        "insecure": insecure,
        "api_key": api_key,
        "model": normalized_model,
        "protocol": protocol,
        "auth_header": auth_header,
        "notes": notes,
        "updated_at": _utc_now(),
    }


def _public_record(rec: dict, active: bool = False) -> dict:
    return {
        "id": rec["id"],
        "name": rec["name"],
        "backend": rec["backend"],
        "base_url": rec["base_url"],
        "host": rec["host"],
        "insecure": bool(rec["insecure"]),
        "has_api_key": bool(rec.get("api_key")),
        "key_hint": _key_hint(rec.get("api_key", "")),
        "model": rec.get("model") or "",
        "protocol": rec["protocol"],
        "auth_header": rec["auth_header"],
        "notes": rec.get("notes") or "",
        "updated_at": rec["updated_at"],
        "active": active,
    }


def _selection_for_probe(rec: dict) -> dict:
    if rec["backend"] == "codex":
        return {
            "base_url": rec["base_url"],
            "api_key": rec["api_key"],
            "model": rec.get("model") or None,
        }
    return {
        "base_url": rec["base_url"],
        "api_key": rec["api_key"],
        "model": rec.get("model") or None,
        "protocol": rec["protocol"],
        "auth_header": rec["auth_header"],
    }


class RelayProfileStore:
    """Private 0700/0600 atomic JSON store for user-managed relay profiles."""

    def __init__(self, root: Path):
        self.root = root
        self.path = root / "relay-profiles.json"
        self.lock = threading.RLock()

    def _ensure_dir(self) -> None:
        if self.root.is_symlink() or self.root.parent.is_symlink():
            raise ValueError("unsafe relay store directory")
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = self.root.stat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or (info.st_mode & 0o077):
            os.chmod(self.root, 0o700)

    def _read_unlocked(self) -> dict:
        if not self.path.exists():
            return {"revision": 0, "relays": []}
        if self.path.is_symlink():
            raise ValueError("unsafe relay store file")
        data = json.loads(self.path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("relays"), list):
            return {"revision": 0, "relays": []}
        rev = data.get("revision", 0)
        return {"revision": rev if isinstance(rev, int) and rev >= 0 else 0, "relays": list(data["relays"])}

    def _write_unlocked(self, data: dict) -> None:
        self._ensure_dir()
        raw = json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True).encode("utf-8")
        fd, tmp_name = tempfile.mkstemp(prefix=".relay-", dir=str(self.root))
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(raw)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, self.path)
        finally:
            if os.path.exists(tmp_name):
                with suppress(OSError):
                    os.unlink(tmp_name)

    def snapshot(self) -> tuple[int, list[dict]]:
        with self.lock:
            state = self._read_unlocked()
            return state["revision"], [dict(item) for item in state["relays"]]

    def get(self, relay_id: str) -> dict | None:
        with self.lock:
            state = self._read_unlocked()
            for item in state["relays"]:
                if item.get("id") == relay_id:
                    return dict(item)
            return None

    def create(self, payload: dict) -> tuple[int, dict]:
        with self.lock:
            state = self._read_unlocked()
            if len(state["relays"]) >= MAX_PROFILES:
                raise HTTPException(400, "Maximum number of relay profiles reached.")
            record = _validate_relay_fields(payload, existing=None)
            if any(r.get("id") == record["id"] for r in state["relays"]):
                raise HTTPException(409, "Relay id already exists.")
            state["relays"].append(record)
            state["revision"] += 1
            self._write_unlocked(state)
            return state["revision"], dict(record)

    def update(self, relay_id: str, payload: dict) -> tuple[int, dict]:
        if not ID_RE.fullmatch(relay_id):
            raise HTTPException(400, "Invalid relay id.")
        with self.lock:
            state = self._read_unlocked()
            idx = next((i for i, r in enumerate(state["relays"]) if r.get("id") == relay_id), None)
            if idx is None:
                raise HTTPException(404, "Relay profile not found.")
            updated = _validate_relay_fields(payload, existing=state["relays"][idx])
            state["relays"][idx] = updated
            state["revision"] += 1
            self._write_unlocked(state)
            return state["revision"], dict(updated)

    def delete(self, relay_id: str) -> tuple[int, bool]:
        if not ID_RE.fullmatch(relay_id):
            raise HTTPException(400, "Invalid relay id.")
        with self.lock:
            state = self._read_unlocked()
            before = len(state["relays"])
            state["relays"] = [r for r in state["relays"] if r.get("id") != relay_id]
            if len(state["relays"]) == before:
                raise HTTPException(404, "Relay profile not found.")
            state["revision"] += 1
            self._write_unlocked(state)
            return state["revision"], True


def _is_active(api, rec: dict) -> bool:
    backend = rec["backend"]
    try:
        if backend == "codex":
            store = api.CODEX_PROVIDER_STORE
            with store.lock:
                cur = store.selection(include_key=True) or {}
            if not cur:
                return False
            return (
                cur.get("base_url") == rec["base_url"]
                and cur.get("api_key") == rec["api_key"]
                and (cur.get("model") or "") == (rec.get("model") or "")
            )
        cur = api.PROVIDER_CONNECTION_STORE.read(backend)
        if not cur or cur.get("base_url") != rec["base_url"]:
            return False
        if cur.get("api_key") != rec["api_key"]:
            return False
        return (cur.get("model") or "") == (rec.get("model") or "")
    except Exception:
        return False


def cc_switch_rows(api) -> list[tuple[str, str, str, dict]]:
    """Return StarWharf-managed relay profiles formatted for unified CC Switch menu."""
    store = getattr(api, "RELAY_PROFILE_STORE", None)
    if store is None:
        return []
    _, relays = store.snapshot()
    out = []
    for rec in relays:
        if rec.get("backend") not in ("claude", "codex", "opencode"):
            continue
        if not rec.get("model"):
            continue
        out.append((f"sw:{rec['id']}", rec["backend"], rec["name"], _selection_for_probe(rec)))
    return out


async def _read_json_body(request: Request) -> dict:
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise HTTPException(413, "Payload too large.")
    try:
        body = json.loads(raw.decode("utf-8"))
    except Exception:
        raise HTTPException(400, "Invalid JSON body.") from None
    if not isinstance(body, dict):
        raise HTTPException(400, "JSON body must be an object.")
    return body


async def _apply_gemini(api, rec: dict, selected: dict, revision: int) -> None:
    store = api.PROVIDER_CONNECTION_STORE
    payload = {**selected, "expected_revision": revision}
    async with api.STORE._lock:
        await asyncio.to_thread(store.write, "gemini", revision, payload, "verified")
        with store.lock:
            if store.read("gemini")["revision"] != revision + 1:
                raise HTTPException(409, "Gemini connection changed.")
            binding = store.bind({"backend": "gemini", "provider_connection": "custom"})["credential_id"]
        pending = {
            "backend": "gemini",
            "provider_connection": "custom",
            "provider_connection_revision": binding,
            "model": selected.get("model"),
            "effort": None,
        }
        changed = []
        for sid, session in api.STORE.sessions.items():
            if session.get("backend") != "gemini":
                continue
            busy = sid in api.BUSY_SESSIONS or api.ACTIVE.get(sid) is not None or sid in api.SERVER_MAINTENANCE_SESSIONS
            if busy:
                session["_cc_pending"] = pending.copy()
            else:
                session.pop("_cc_pending", None)
                session.update(pending)
                changed.append(sid)
        await api.STORE.save(durable=True)
    for sid in changed:
        session = api.STORE.sessions.get(sid)
        if session:
            await api.broadcast_provider_runtime_changed(sid, {
                "type": "provider_runtime_changed",
                "runtime": "provider_connection",
                "backend": "gemini",
                "ephemeral": True,
                "session_id": sid,
                "session": api.public_session(session),
            })


def create_router(api):
    import cc_switch

    router = APIRouter()
    headers = {"Cache-Control": "no-store"}
    locks = {backend: asyncio.Lock() for backend in BACKENDS}

    @router.get(PATH)
    async def list_relays(request: Request):
        api.require_native_admin_control(request)
        revision, relays = await asyncio.to_thread(api.RELAY_PROFILE_STORE.snapshot)
        items = [_public_record(rec, active=_is_active(api, rec)) for rec in relays]
        active_by_backend = {}
        for item in items:
            if item["active"] and item["backend"] not in active_by_backend:
                active_by_backend[item["backend"]] = item["id"]
        return JSONResponse(
            {"revision": revision, "relays": items, "active_by_backend": active_by_backend},
            headers=headers,
        )

    @router.post(PATH)
    async def create_relay(request: Request):
        api.require_native_admin_control(request)
        body = await _read_json_body(request)
        revision, rec = await asyncio.to_thread(api.RELAY_PROFILE_STORE.create, body)
        return JSONResponse(
            {"revision": revision, "relay": _public_record(rec, active=_is_active(api, rec))},
            status_code=201,
            headers=headers,
        )

    @router.put(PATH + "/{relay_id}")
    async def update_relay(relay_id: str, request: Request):
        api.require_native_admin_control(request)
        body = await _read_json_body(request)
        revision, rec = await asyncio.to_thread(api.RELAY_PROFILE_STORE.update, relay_id, body)
        return JSONResponse(
            {"revision": revision, "relay": _public_record(rec, active=_is_active(api, rec))},
            headers=headers,
        )

    @router.delete(PATH + "/{relay_id}")
    async def delete_relay(relay_id: str, request: Request):
        api.require_native_admin_control(request)
        revision, deleted = await asyncio.to_thread(api.RELAY_PROFILE_STORE.delete, relay_id)
        return JSONResponse({"revision": revision, "deleted": deleted}, headers=headers)

    @router.post(PATH + "/{relay_id}/test")
    async def test_relay(relay_id: str, request: Request):
        api.require_native_admin_control(request)
        rec = await asyncio.to_thread(api.RELAY_PROFILE_STORE.get, relay_id)
        if rec is None:
            raise HTTPException(404, "Relay profile not found.")
        selected = _selection_for_probe(rec)
        try:
            status = await cc_switch.check(rec["backend"], selected)
        except Exception:
            status = "unavailable"
        finally:
            selected.clear()
        if status not in connections.RESULTS:
            status = "unavailable"
        return JSONResponse({"status": status}, headers=headers)

    @router.post(PATH + "/{relay_id}/apply")
    async def apply_relay(relay_id: str, request: Request):
        api.require_native_admin_control(request)
        body = await _read_json_body(request)
        confirm_http = body.get("confirm_http", False)
        if type(confirm_http) is not bool:
            raise HTTPException(400, "Invalid confirm_http flag.")
        rec = await asyncio.to_thread(api.RELAY_PROFILE_STORE.get, relay_id)
        if rec is None:
            raise HTTPException(404, "Relay profile not found.")
        if rec["insecure"] and not confirm_http:
            raise HTTPException(400, "HTTP relay requires explicit confirm_http acknowledgement.")
        backend = rec["backend"]
        if locks[backend].locked():
            return JSONResponse({"status": "changed"}, headers=headers)
        async with locks[backend]:
            selected = _selection_for_probe(rec)
            try:
                status = await cc_switch.check(backend, selected)
                if status != "verified":
                    return JSONResponse(
                        {"status": status if status in connections.RESULTS else "unavailable"},
                        headers=headers,
                    )
                if backend == "codex":
                    store = api.CODEX_PROVIDER_STORE
                    with store.lock:
                        revision = store.revision()
                    task = asyncio.create_task(
                        cc_switch._switch_all(api, backend, selected, revision, {"name": rec["name"], "insecure": rec["insecure"]})
                    )
                elif backend == "gemini":
                    revision = api.PROVIDER_CONNECTION_STORE.read("gemini")["revision"]
                    task = asyncio.create_task(_apply_gemini(api, rec, selected, revision))
                else:
                    revision = api.PROVIDER_CONNECTION_STORE.read(backend)["revision"]
                    payload = {**selected, "expected_revision": revision}
                    task = asyncio.create_task(
                        cc_switch._switch_all(api, backend, payload, revision, {"name": rec["name"], "insecure": rec["insecure"]})
                    )
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    with suppress(Exception):
                        await task
                    raise
                return JSONResponse({"status": "verified"}, headers=headers)
            except HTTPException as exc:
                return JSONResponse({"status": "changed" if exc.status_code == 409 else "unavailable"}, headers=headers)
            except Exception:
                return JSONResponse({"status": "unavailable"}, headers=headers)
            finally:
                selected.clear()

    return router
