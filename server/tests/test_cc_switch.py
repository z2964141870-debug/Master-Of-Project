"""Only synthetic profiles, local WAL files and isolated production stores."""
import ast
import asyncio
from contextlib import suppress
import json
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import cc_switch as cc
from tests import test_codex_auth_isolated as auth

SECRET = "synthetic-private-key-for-cc"
URL = "http://relay.invalid:3000/api/v1"


def codex(key=SECRET, base=URL):
    return json.dumps({"auth": {"OPENAI_API_KEY": key}, "config": (
        'model="demo-model"\nmodel_provider="relay"\n[model_providers.relay]\n'
        'wire_api="responses"\nbase_url="' + base + '"')})


class SwitchTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        folder = Path(root.name)
        self.path = folder / "cc-switch.db"
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE providers(id,app_type,name,settings_config,category,sort_index)")
        self.enterContext(patch.object(cc, "database", return_value=(self.path, True)))
        self.probe = self.enterContext(patch.object(cc, "check", AsyncMock(return_value="verified")))
        fixture = auth.CodexAuthTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        ns = fixture.ns
        ns.update(codex_provider=cc.codex_provider, CODEX_PROVIDER_STORE=cc.codex_provider.ProviderStore(folder / "codex"),
                  PROVIDER_CONNECTION_STORE=cc.connections.ConnectionStore(folder / "connections"),
                  CODEX_TRANSPORT="app-server", CODEX_TRANSPORT_EXEC="exec", CODEX_PROVIDER_SETTINGS_LOCK=asyncio.Lock(),
                  STORE=SimpleNamespace(_lock=asyncio.Lock(), sessions={}, save=AsyncMock()),
                  suppress=suppress, session_codex_thread_id=lambda s: None,
                  schedule_codex_subagent_limit_application=lambda sid: None,
                  broadcast_codex_provider_changed=AsyncMock(), public_session=lambda s: {},
                  broadcast_provider_runtime_changed=AsyncMock())
        tree = ast.parse(Path(cc.__file__).with_name("agent_server.py").read_text())
        functions = [n for n in tree.body if isinstance(n, ast.AsyncFunctionDef)
                     and n.name in {"mutate_codex_provider", "replace_codex_provider_settings", "apply_codex_provider_when_idle"}]
        exec(compile(ast.Module(body=functions, type_ignores=[]), "agent_server.py", "exec"), ns)
        self.api = SimpleNamespace(**ns)
        self.app = FastAPI()
        self.app.middleware("http")(ns["require_agent_token"])
        self.app.include_router(cc.create_router(self.api))
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def add(self, name="Demo", kind="codex", raw=None, category="custom"):
        with self.db:
            self.db.execute("INSERT INTO providers VALUES(?,?,?,?,?,0)", (name, kind, name, raw or codex(), category))

    def catalog(self):
        response = self.client.get(cc.PATH, headers=auth.NATIVE)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertNotIn(SECRET, response.text)
        self.assertNotIn("/api/v1", response.text)
        return response.json()["choices"]

    def apply(self, item, confirm=True):
        return self.client.post(cc.PATH, headers=auth.NATIVE, json={"id": item["id"], "backend": item["backend"], "confirm_http": confirm, "scope": "all_chats"})

    def test_live_wal_add_rename_rotate_delete_and_restart(self):
        self.assertEqual(self.catalog(), [])
        self.add()
        first, = self.catalog()
        self.assertTrue(first["insecure"])
        self.assertEqual(first["host"], "relay.invalid:3000")
        with self.db:
            self.db.execute("UPDATE providers SET name='Renamed', settings_config=?", (codex(key="rotated-demo"),))
        second, = self.catalog()
        self.assertEqual(second["name"], "Renamed")
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(self.apply(first).json()["status"], "changed")
        with patch.object(cc, "_SECRET", b"restart"):
            self.assertNotEqual(self.catalog()[0]["id"], second["id"])
            self.assertEqual(self.apply(second).json()["status"], "changed")
        with self.db:
            self.db.execute("DELETE FROM providers")
        self.assertEqual(self.catalog(), [])
        self.probe.assert_not_called()

    def test_http_guard_manual_forms_and_old_codex_session(self):
        self.add()
        old = dict(base_url="https://old.invalid/v1", api_key="old-key", model="old-model")
        store = self.api.CODEX_PROVIDER_STORE
        store.save(old)
        previous = store.revision()
        session = {"backend": "codex", "codex_provider": "custom", "codex_provider_revision": previous}
        self.api.STORE.sessions.update(previous=session, other={"backend": "claude"}, official={"backend": "codex"})
        item, = self.catalog()
        self.assertEqual(self.apply(item, False).status_code, 400)
        self.probe.assert_not_called()
        with self.assertRaises(HTTPException):
            cc.codex_provider.validate_selection({**old, "base_url": URL})
        self.assertEqual(self.apply(item).json()["status"], "verified")
        self.assertTrue(self.catalog()[0]["active"])
        self.assertEqual(store.selection(include_key=True)["api_key"], SECRET)
        self.assertEqual(store.for_session(session, include_key=True)["api_key"], "old-key")
        for name in ("official", "previous"):
            pending = self.api.STORE.sessions[name]["_codex_provider_pending"]
            self.assertEqual(pending["codex_provider_revision"], store.revision())
            self.assertEqual(pending["codex_provider"], "custom")
        self.assertNotIn("_codex_provider_pending", self.api.STORE.sessions["other"])
        self.assertEqual(self.apply({"id": "native", "backend": "codex"}, False).json()["status"], "native")
        self.assertEqual(store.cc_source("codex")["mode"], "default")
        self.assertEqual(self.api.STORE.sessions["official"]["_codex_provider_pending"]["codex_provider"], "default")
        self.assertEqual(self.apply(item).json()["status"], "changed")
        self.probe.assert_awaited_once()

    def test_multiple_agents_and_failed_probe(self):
        self.add("Claude", "claude", json.dumps({"env": {"ANTHROPIC_BASE_URL": URL,
                 "ANTHROPIC_AUTH_TOKEN": SECRET, "ANTHROPIC_DEFAULT_SONNET_MODEL": "model-a"}}))
        self.add("Code", "opencode", json.dumps({"npm": "@ai-sdk/openai-compatible",
                 "options": {"baseURL": URL, "apiKey": SECRET}, "models": {"one": {}, "two": {}}}))
        self.add("Official", category="official")
        self.add("Broken", raw="not-json")
        self.add("Unsafe", raw=codex(base=URL + "?token=bad"))
        self.add(SECRET)
        entries = self.catalog()
        self.assertEqual([e["model"] for e in entries], ["model-a", "one", "two"])
        self.probe.return_value = "authentication_failed"
        self.assertEqual(self.apply(entries[0]).json()["status"], "authentication_failed")
        self.assertFalse(self.api.PROVIDER_CONNECTION_STORE.read("claude")["configured"])
        self.probe.return_value = "verified"
        for item in entries[:2]:
            self.assertEqual(self.apply(item).json()["status"], "verified")
            self.assertTrue(self.api.PROVIDER_CONNECTION_STORE.read(item["backend"])["configured"])

    def test_switch_all_claude_and_defer_running_chat(self):
        self.add("Claude", "claude", json.dumps({"env": {"ANTHROPIC_BASE_URL": URL,
                 "ANTHROPIC_API_KEY": SECRET, "ANTHROPIC_MODEL": "claude-example"}}))
        item, = self.catalog()
        sessions = self.api.STORE.sessions
        sessions.update(a={"backend": "claude"}, b={"backend": "claude"}, c={"backend": "codex"})
        self.api.BUSY_SESSIONS.add("b")
        self.assertEqual(self.apply(item).json()["status"], "verified")
        self.assertNotIn("provider_connection", sessions["b"])
        self.assertNotIn("provider_connection", sessions["c"])
        self.assertEqual(sessions["a"]["provider_connection"], "custom")
        self.api.BUSY_SESSIONS.clear()
        asyncio.run(cc.finish_pending(self.api, "b"))
        self.assertEqual(sessions["b"]["model"], "claude-example")
        self.assertEqual(self.apply({"id": "native", "backend": "claude"}, False).json()["status"], "native")
        for sid in ("a", "b"):
            self.assertEqual(sessions[sid]["provider_connection"], "default")
            self.assertIsNone(sessions[sid]["provider_connection_revision"])
        self.assertEqual(sessions["c"], {"backend": "codex"})

    def test_auth_and_payload(self):
        for headers in ({}, {"Authorization": "Bearer synthetic-native-token"}, {**auth.NATIVE, "Origin": "https://example.invalid"}):
            self.assertIn(self.client.get(cc.PATH, headers=headers).status_code, [401, 403])
        self.assertEqual(self.client.post(cc.PATH, headers=auth.NATIVE, json={
            "id": "a" * 64, "base_url": URL, "confirm_http": True}).status_code, 400)
        self.probe.assert_not_called()
