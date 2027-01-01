"""Unit tests for StarWharf unified relay profile hub."""
import asyncio
from contextlib import suppress
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

import cc_switch as cc
import relay_profiles as rp
from tests import test_codex_auth_isolated as auth

SECRET = "sk-synthetic-relay-secret-1234567890"
NEW_SECRET = "sk-rotated-relay-secret-0987654321"


class RelayProfileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        db_path = folder / "cc-switch.db"
        db = sqlite3.connect(db_path)
        db.execute("CREATE TABLE providers(id,app_type,name,settings_config,category,sort_index)")
        db.close()
        self.enterContext(patch.object(cc, "database", return_value=(db_path, False)))
        self.probe = self.enterContext(patch.object(cc, "check", AsyncMock(return_value="verified")))

        fixture = auth.CodexAuthTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        ns = fixture.ns
        ns.update(
            codex_provider=cc.codex_provider,
            CODEX_PROVIDER_STORE=cc.codex_provider.ProviderStore(folder / "codex"),
            PROVIDER_CONNECTION_STORE=cc.connections.ConnectionStore(folder / "connections"),
            RELAY_PROFILE_STORE=rp.RelayProfileStore(folder / "relays"),
            CODEX_TRANSPORT="app-server",
            CODEX_TRANSPORT_EXEC="exec",
            CODEX_PROVIDER_SETTINGS_LOCK=asyncio.Lock(),
            STORE=SimpleNamespace(_lock=asyncio.Lock(), sessions={}, save=AsyncMock()),
            BUSY_SESSIONS=set(),
            ACTIVE={},
            SERVER_MAINTENANCE_SESSIONS=set(),
            suppress=suppress,
            session_codex_thread_id=lambda s: None,
            schedule_codex_subagent_limit_application=lambda sid: None,
            broadcast_codex_provider_changed=AsyncMock(),
            public_session=lambda s: {},
            broadcast_provider_runtime_changed=AsyncMock(),
        )
        import ast
        tree = ast.parse(Path(cc.__file__).with_name("agent_server.py").read_text())
        functions = [
            n for n in tree.body
            if isinstance(n, ast.AsyncFunctionDef)
            and n.name in {"mutate_codex_provider", "replace_codex_provider_settings", "apply_codex_provider_when_idle"}
        ]
        exec(compile(ast.Module(body=functions, type_ignores=[]), "agent_server.py", "exec"), ns)
        self.api = SimpleNamespace(**ns)
        self.app = FastAPI()
        self.app.middleware("http")(ns["require_agent_token"])
        self.app.include_router(rp.create_router(self.api))
        self.app.include_router(cc.create_router(self.api))
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def test_crud_key_masking_and_preserve_on_edit(self):
        r = self.client.get(rp.PATH, headers=auth.NATIVE)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertEqual(r.json()["relays"], [])

        created = self.client.post(rp.PATH, headers=auth.NATIVE, json={
            "name": "My Claude Relay",
            "backend": "claude",
            "base_url": "https://relay.example.com",
            "api_key": SECRET,
            "model": "claude-sonnet-4-5",
            "notes": "primary relay",
        })
        self.assertEqual(created.status_code, 201, created.text)
        self.assertNotIn(SECRET, created.text)
        relay = created.json()["relay"]
        self.assertTrue(relay["has_api_key"])
        self.assertEqual(relay["key_hint"], "sk-…7890")
        self.assertEqual(relay["protocol"], "anthropic")
        self.assertEqual(relay["auth_header"], "bearer")

        # Update name without api_key -> original key MUST be preserved
        updated = self.client.put(f"{rp.PATH}/{relay['id']}", headers=auth.NATIVE, json={
            "name": "Renamed Relay",
            "api_key": "",
        })
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["relay"]["name"], "Renamed Relay")
        self.assertEqual(self.api.RELAY_PROFILE_STORE.get(relay["id"])["api_key"], SECRET)

        # Rotate key
        rotated = self.client.put(f"{rp.PATH}/{relay['id']}", headers=auth.NATIVE, json={"api_key": NEW_SECRET})
        self.assertEqual(rotated.status_code, 200)
        self.assertNotIn(NEW_SECRET, rotated.text)
        self.assertEqual(rotated.json()["relay"]["key_hint"], "sk-…4321")

        # Unified listing appears inside /api/admin/cc-switch too
        cc_res = self.client.get(cc.PATH, headers=auth.NATIVE)
        self.assertEqual(cc_res.status_code, 200)
        self.assertNotIn(NEW_SECRET, cc_res.text)
        names = [x["name"] for x in cc_res.json()["choices"]]
        self.assertIn("Renamed Relay", names)

        # Delete
        deleted = self.client.delete(f"{rp.PATH}/{relay['id']}", headers=auth.NATIVE)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get(rp.PATH, headers=auth.NATIVE).json()["relays"], [])

    def test_validation_rejects_bad_url_and_key_in_name(self):
        bad_suffix = self.client.post(rp.PATH, headers=auth.NATIVE, json={
            "name": "Bad Claude",
            "backend": "claude",
            "base_url": "https://relay.example.com/v1/messages",
            "api_key": SECRET,
            "model": "claude-sonnet-4-5",
        })
        self.assertEqual(bad_suffix.status_code, 400)

        key_in_name = self.client.post(rp.PATH, headers=auth.NATIVE, json={
            "name": f"oops {SECRET}",
            "backend": "codex",
            "base_url": "https://relay.example.com/v1",
            "api_key": SECRET,
            "model": "gpt-test",
        })
        self.assertEqual(key_in_name.status_code, 400)

    def test_http_confirm_guard_test_and_apply_codex_and_gemini(self):
        codex = self.client.post(rp.PATH, headers=auth.NATIVE, json={
            "name": "LAN Codex",
            "backend": "codex",
            "base_url": "http://relay.invalid:3000/v1",
            "api_key": SECRET,
            "model": "demo-codex",
        }).json()["relay"]
        self.assertTrue(codex["insecure"])

        # Missing confirm_http rejected without probing
        res_no_confirm = self.client.post(f"{rp.PATH}/{codex['id']}/apply", headers=auth.NATIVE, json={"confirm_http": False})
        self.assertEqual(res_no_confirm.status_code, 400)
        self.probe.assert_not_called()

        # Test endpoint works
        res_test = self.client.post(f"{rp.PATH}/{codex['id']}/test", headers=auth.NATIVE, json={})
        self.assertEqual(res_test.json(), {"status": "verified"})

        # Apply with confirm_http=True marks active
        res_apply = self.client.post(f"{rp.PATH}/{codex['id']}/apply", headers=auth.NATIVE, json={"confirm_http": True})
        self.assertEqual(res_apply.json(), {"status": "verified"})
        listed = self.client.get(rp.PATH, headers=auth.NATIVE).json()
        self.assertEqual(listed["active_by_backend"].get("codex"), codex["id"])

        # Gemini relay apply updates session bindings cleanly
        self.api.STORE.sessions["g1"] = {"backend": "gemini"}
        gem = self.client.post(rp.PATH, headers=auth.NATIVE, json={
            "name": "Gemini Relay",
            "backend": "gemini",
            "base_url": "https://gem.example.com",
            "api_key": SECRET,
            "model": "gemini-2.5-pro",
        }).json()["relay"]
        self.assertEqual(gem["protocol"], "gemini")
        self.assertEqual(gem["auth_header"], "x-goog-api-key")
        res_gem = self.client.post(f"{rp.PATH}/{gem['id']}/apply", headers=auth.NATIVE, json={"confirm_http": False})
        self.assertEqual(res_gem.json(), {"status": "verified"})
        self.assertEqual(self.api.STORE.sessions["g1"]["provider_connection"], "custom")
        self.assertEqual(self.api.STORE.sessions["g1"]["model"], "gemini-2.5-pro")
