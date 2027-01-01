"""Server-local, read-only CC Switch source picker for authenticated native clients."""
from __future__ import annotations

import asyncio
from contextlib import closing, contextmanager, suppress
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

import codex_provider
import provider_connections as connections

try:
    import tomllib
except ImportError:  # Optional Codex TOML support on Python 3.10.
    tomllib = None

PATH = "/api/admin/cc-switch"
_SECRET = secrets.token_bytes(32)
_SNAPSHOT_LOCK = threading.Lock()
_SIZE_LIMIT = 256 * 1024 * 1024


def database():
    home = Path.home()
    local = home / ".cc-switch/cc-switch.db"
    if local.exists() or not hasattr(os, "uname") or "microsoft" not in os.uname().release.lower():
        return local, False
    # WSL can see the same user's Windows database. Never accept a path from a client.
    return Path("/mnt/c/Users") / home.name / ".cc-switch/cc-switch.db", True


def _stamp(path):
    if path.is_symlink():
        raise ValueError("Unsafe database")
    if not path.exists():
        return None
    st = path.stat()
    if not path.is_file() or st.st_size > _SIZE_LIMIT:
        raise ValueError("Invalid snapshot")
    return st.st_ino, st.st_mtime_ns, st.st_size


@contextmanager
def _snapshot(path, windows):
    if not windows:
        yield path
        return
    # SQLite's native locks cannot be shared across DrvFS. Take a consistent
    # private snapshot including outstanding WAL frames, never the shared index.
    files = (path, Path(str(path) + "-wal"))
    with tempfile.TemporaryDirectory(prefix="agentsdock-cc-") as folder:
        target = Path(folder) / path.name
        for _ in range(3):
            start = [_stamp(p) for p in files]
            for source, stamp in zip(files, start):
                dest = target.parent / source.name
                if stamp is None:
                    dest.unlink(missing_ok=True)
                else:
                    shutil.copyfile(source, dest)
            if start == [_stamp(p) for p in files]:
                yield target
                return
        raise OSError("Busy database")


def rows():
    path, windows = database()
    if not path.is_file():
        return []
    with _SNAPSHOT_LOCK, _snapshot(path, windows) as snapshot:
        with closing(sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA query_only=ON")
            return db.execute("""
                SELECT id, app_type, name, settings_config FROM providers
                WHERE category IS NOT 'official' AND app_type IN ('claude','codex','opencode')
                AND length(settings_config) <= 262144 ORDER BY app_type, sort_index, name, id LIMIT 256
            """).fetchall()


def _variants(backend, settings):
    if backend == "codex":
        if not tomllib:
            return
        config = tomllib.loads(settings["config"])
        provider = config["model_providers"][config["model_provider"]]
        if provider.get("wire_api", "responses") != "responses":
            return
        yield dict(base_url=provider["base_url"], api_key=settings["auth"]["OPENAI_API_KEY"], model=config["model"])
    elif backend == "claude":
        env = settings["env"]
        bearer = env.get("ANTHROPIC_AUTH_TOKEN")
        models = [env.get("ANTHROPIC_MODEL")] + [
            env.get("ANTHROPIC_DEFAULT_" + tier + "_MODEL") for tier in ("SONNET", "OPUS", "HAIKU")]
        for model in dict.fromkeys(filter(None, models)):
            yield dict(base_url=env["ANTHROPIC_BASE_URL"], api_key=bearer or env["ANTHROPIC_API_KEY"],
                       protocol="anthropic", auth_header="bearer" if bearer else "x-api-key", model=model)
    elif backend == "opencode":
        protocol = {"@ai-sdk/openai-compatible": "chat_completions", "@ai-sdk/openai": "responses",
                    "@ai-sdk/anthropic": "anthropic"}[settings["npm"]]
        opts = settings["options"]
        for model in list(settings["models"].keys())[:128]:
            yield dict(base_url=opts["baseURL"], api_key=opts["apiKey"], model=model, protocol=protocol,
                       auth_header="x-api-key" if protocol == "anthropic" else "bearer")


def _choice(identifier, backend, name, variant, current, revision):
    if backend == "codex":
        selected = codex_provider.validate_selection(variant, saved_source=True)
    else:
        selected = connections.selection(backend, dict(variant, expected_revision=revision), saved_source=True)
    key = selected["api_key"]
    url = urlsplit(selected["base_url"])
    host = url.netloc
    insecure = url.scheme == "http" and url.hostname not in {"localhost", "127.0.0.1", "::1"}
    model = selected["model"]
    if (not model or key.startswith(("$", "{", "PROXY_MANAGED")) or key in selected["base_url"]
            or not isinstance(name, str) or not name.strip()):
        return None
    label = " ".join(name.split())[:100]
    if any(key in field or re.search(r"(?i)sk-[a-z0-9_-]{12,}|://|[a-f0-9]{40,}", field)
           for field in (label, model, host)):
        return None
    # The opaque choice expires on a provider edit, credential rotation, server
    # restart or another client's change. No source IDs or key hashes leave here.
    raw = json.dumps([identifier, backend, label, selected, revision], sort_keys=True).encode()
    choice = hmac.new(_SECRET, raw, hashlib.sha256).hexdigest()
    active = all(current.get(k) == v for k, v in selected.items() if k != "expected_revision")
    return (dict(id=choice, backend=backend, name=label, host=host, model=model, active=active, insecure=insecure),
            selected, revision)


def choices(api):
    results, states = [], {}

    def _state(backend):
        if backend not in states:
            if backend == "codex":
                store = api.CODEX_PROVIDER_STORE
                with store.lock:
                    states[backend] = (store.selection(include_key=True) or {}, store.revision())
            else:
                current = api.PROVIDER_CONNECTION_STORE.read(backend)
                states[backend] = (current, current["revision"])
        return states[backend]

    # Include StarWharf-managed relay profiles in the unified switcher menu.
    try:
        import relay_profiles
        for identifier, backend, name, variant in relay_profiles.cc_switch_rows(api):
            if backend == "codex" and api.CODEX_TRANSPORT == api.CODEX_TRANSPORT_EXEC:
                continue
            try:
                item = _choice(identifier, backend, name, variant, *_state(backend))
                if item:
                    results.append(item)
            except (HTTPException, ValueError, TypeError):
                continue
            if len(results) >= 512:
                return results
    except Exception:
        pass

    for identifier, backend, name, raw in rows():
        if backend == "codex" and api.CODEX_TRANSPORT == api.CODEX_TRANSPORT_EXEC:
            continue
        try:
            for variant in _variants(backend, json.loads(raw)):
                try:
                    item = _choice(identifier, backend, name, variant, *_state(backend))
                    if item:
                        results.append(item)
                except (HTTPException, ValueError, TypeError):
                    continue
                if len(results) >= 512:
                    return results
        except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
            continue
    return results


async def _load(api, choice=None):
    def resolve():
        entries = choices(api)
        if choice is None:
            return [entry[0] for entry in entries]
        return next((entry for entry in entries if hmac.compare_digest(entry[0]["id"], choice)), None)
    try:
        return await asyncio.to_thread(resolve)
    except Exception:
        raise HTTPException(503, "CC Switch is unavailable.") from None


async def check(backend, selected):
    if backend == "codex":
        status = await connections.probe_credentials(selected)
        if status != "model_required":
            return status
        selected = {**selected, "protocol": "responses", "auth_header": "bearer"}
    return await connections.probe(selected)



AGENTS = ("codex", "claude", "opencode")


def _busy(api, sid):
    return sid in api.BUSY_SESSIONS or api.ACTIVE.get(sid) is not None or sid in api.SERVER_MAINTENANCE_SESSIONS


def _adopt(session, pending):
    session.pop("_cc_pending", None)
    if pending["backend"] == session.get("backend"):
        session.update(pending)


async def _announce(api, sid):
    session = api.STORE.sessions.get(sid)
    if session:
        await api.broadcast_provider_runtime_changed(sid, {
            "type": "provider_runtime_changed", "runtime": "provider_connection",
            "backend": session["backend"], "ephemeral": True, "session_id": sid,
            "session": api.public_session(session),
        })


async def finish_pending(api, sid):
    async with api.STORE._lock:
        session = api.STORE.sessions.get(sid)
        if not session or not session.get("_cc_pending") or _busy(api, sid):
            return
        _adopt(session, session["_cc_pending"])
        await api.STORE.save(durable=True)
    await _announce(api, sid)


async def _switch_all(api, backend, selected, revision, public):
    source = {"mode": "custom" if selected else "default",
              "name": public["name"] if selected else "", "model": selected.get("model") if selected else None}
    if backend == "codex":
        await api.mutate_codex_provider(dict(selected, connection_verified=True) if selected else None,
                                        cc_source=source, expected_revision=revision)
        return
    store = api.PROVIDER_CONNECTION_STORE
    async with api.STORE._lock:
        binding = None
        if selected:
            await asyncio.to_thread(store.write, backend, revision, selected, "verified")
            # Pin the exact verified revision before exposing the new source.
            with store.lock:
                if store.read(backend)["revision"] != revision + 1:
                    raise HTTPException(409, "Source changed")
                binding = store.bind({"backend": backend, "provider_connection": "custom"})["credential_id"]
        api.CODEX_PROVIDER_STORE.set_cc_source(backend, source)
        pending = dict(backend=backend, provider_connection=source["mode"], provider_connection_revision=binding,
                       model=source["model"], effort=None)
        changed = []
        for sid, session in api.STORE.sessions.items():
            if session.get("backend") != backend:
                continue
            if _busy(api, sid):
                session["_cc_pending"] = pending.copy()
            else:
                _adopt(session, pending)
                changed.append(sid)
        await api.STORE.save(durable=True)
    for sid in changed:
        await _announce(api, sid)


def create_router(api):
    router = APIRouter()
    headers = {"Cache-Control": "no-store"}
    locks = {backend: asyncio.Lock() for backend in AGENTS}

    @router.get(PATH)
    async def catalog(request: Request):
        api.require_native_admin_control(request)
        entries = await _load(api)
        defaults = {backend: api.CODEX_PROVIDER_STORE.cc_source(backend).get("mode") for backend in AGENTS}
        for entry in entries:
            entry["active"] = entry["active"] and defaults[entry["backend"]] != "default"
        return JSONResponse({"choices": entries, "defaults": defaults}, headers=headers)

    @router.post(PATH)
    async def apply(request: Request):
        api.require_native_admin_control(request)
        try:
            body = await request.json()
            if (not isinstance(body, dict) or set(body) != {"id", "backend", "confirm_http", "scope"}
                    or body["backend"] not in AGENTS or body["scope"] != "all_chats"
                    or type(body["confirm_http"]) is not bool
                    or not re.fullmatch("native|[0-9a-f]{64}", body["id"])):
                raise ValueError
        except (TypeError, ValueError, RecursionError):
            raise HTTPException(400, "Choose a source and confirm all chats for this agent.") from None
        backend = body["backend"]
        if locks[backend].locked():
            return JSONResponse({"status": "changed"}, headers=headers)
        async with locks[backend]:
            native = body["id"] == "native"
            if native:
                public, selected, revision = {"backend": backend, "insecure": False}, None, None
            else:
                entry = await _load(api, body["id"])
                if not entry:
                    return JSONResponse({"status": "changed"}, headers=headers)
                public, selected, revision = entry
            if public["backend"] != backend or public["insecure"] != body["confirm_http"]:
                raise HTTPException(400, "Agent or HTTP acknowledgement does not match the selected source.")
            try:
                result = "native" if native else await check(backend, selected)
                if result in {"verified", "native"}:
                    if not native and not await _load(api, body["id"]):
                        result = "changed"
                    else:
                        task = asyncio.create_task(_switch_all(api, backend, selected, revision, public))
                        try:
                            await asyncio.shield(task)
                        except asyncio.CancelledError:
                            with suppress(Exception):
                                await task
                            raise
            except HTTPException as exc:
                result = "changed" if exc.status_code == 409 else "unavailable"
            except Exception:
                result = "unavailable"
            finally:
                if selected:
                    selected.clear()
            return JSONResponse({"status": result if result in connections.RESULTS | {"changed", "native"} else "unavailable"},
                                headers=headers)
    return router
