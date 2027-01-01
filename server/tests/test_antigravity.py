import asyncio
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from antigravity import AntigravityACP, environment, GeminiProtocolError, models, probe
import gemini_runner


OVERRIDE = "AGENTSDOCK_AGY_HTTPS_PROXY"
LOCAL_PROXY = "http://127.0.0.1:7890"


class TestAntigravity(unittest.IsolatedAsyncioTestCase):
    def test_isolated_credentials(self):
        self.assertEqual(environment(dict(HOME='/tmp',AGENTSDOCK_AGENT_TOKEN='private',OPENAI_API_KEY='private')),dict(HOME='/tmp'))

    async def test_native_resume(self):
        client=AntigravityACP(on_update=AsyncMock(),on_permission=AsyncMock())
        client.capabilities={"loadSession": True}
        client.request=AsyncMock(return_value={"modes":{"currentModeId":"default"}})
        sid='12345678-1234-1234-1234-123456789abc'
        await client.open_native('/tmp',sid,'auto')
        self.assertEqual(client.session_id,sid)
        client.request.assert_awaited_once_with('session/load',dict(sessionId=sid,cwd='/tmp',mcpServers=[]))

    async def test_no_fallback_on_wrong_identity(self):
        client=AntigravityACP(on_update=AsyncMock(),on_permission=AsyncMock())
        client.capabilities={"loadSession": True}
        client.request=AsyncMock(return_value={"sessionId":"different"})
        with self.assertRaises(GeminiProtocolError):
            await client.open_native('/tmp','12345678-1234-1234-1234-123456789abc','auto')
        self.assertIsNone(client.session_id)


class AntigravityProxy(unittest.IsolatedAsyncioTestCase):
    def test_opt_in_changes_only_https_in_the_child_environment(self):
        base = {"HOME": "/tmp", "LANG": "C", "LC_ALL": "C", "HTTP_PROXY": "original-http",
                "http_proxy": "lower-http", "HTTPS_PROXY": "original-https", "https_proxy": "lower-https",
                "NO_PROXY": "example.invalid", "no_proxy": "localhost"}
        self.assertEqual(environment(base), base)
        for port in (1, 7890, 65535):
            proxy = f"http://127.0.0.1:{port}"
            source = {**base, OVERRIDE: proxy, "AGENTSDOCK_AGENT_TOKEN": "private"}
            original = source.copy()
            self.assertEqual(environment(source), {**base, "HTTPS_PROXY": proxy, "https_proxy": proxy})
            self.assertEqual(source, original)
        self.assertEqual(environment(base), base)

    def test_invalid_overrides_never_become_proxy_settings(self):
        for value in ("", " http://127.0.0.1:80", "http://localhost:80", "http://[::1]:80",
                      "http://127.0.0.2:80", "http://127.0.0.1.example.invalid:80",
                      "http://example.invalid:80", "https://127.0.0.1:80", "socks5://127.0.0.1:80",
                      "http://user@127.0.0.1:80", "http://127.0.0.1:0", "http://127.0.0.1:65536",
                      "http://127.0.0.1:100000", "http://127.0.0.1:１２３", "http://127.0.0.1",
                      "http://127.0.0.1:-1", "http://127.0.0.1:00080", LOCAL_PROXY + "/",
                      LOCAL_PROXY + "@example.invalid", LOCAL_PROXY + "?x", LOCAL_PROXY + "#x",
                      LOCAL_PROXY + "\n", LOCAL_PROXY + " "):
            with self.subTest(value=value):
                self.assertEqual(environment({OVERRIDE: value}), {})
                inherited = {"HTTPS_PROXY": "existing", "https_proxy": "existing-lower"}
                self.assertEqual(environment({**inherited, OVERRIDE: value}), inherited)

    def test_login_status_and_models_both_receive_the_local_proxy(self):
        api = SimpleNamespace(
            runner_env=lambda: {OVERRIDE: LOCAL_PROXY, "OPENAI_API_KEY": "private"},
            runtime_probe_timeout=lambda seconds: seconds,
            runtime_diagnostic_payload=lambda backend, status, **kwargs: (backend, status),
            runtime_option=lambda value, label: (value, label),
        )
        replies = [SimpleNamespace(returncode=0, stdout="Signed in"),
                   SimpleNamespace(returncode=0, stdout="model-1\tModel One\nmodel-2\tModel Two\n")]
        with patch("antigravity.executable", return_value="fixture"), patch(
            "antigravity.subprocess.run", side_effect=replies
        ) as run:
            self.assertEqual(probe(api), ("antigravity", "ready"))
            self.assertEqual(models(api, "fixture"), [("model-1", "Model One"), ("model-2", "Model Two")])
        self.assertEqual([call.args[0] for call in run.call_args_list],
                         [["fixture", "login", "--status"], ["fixture", "models"]])
        for call in run.call_args_list:
            self.assertEqual(call.kwargs["env"], {"HTTPS_PROXY": LOCAL_PROXY, "https_proxy": LOCAL_PROXY})

    async def test_each_acp_launch_uses_its_own_environment_for_new_resume_and_clone(self):
        native_id = "12345678-1234-1234-1234-123456789abc"
        with tempfile.TemporaryDirectory() as directory:
            cwd = str(Path(directory).resolve())
            for resume, clone, enabled in ((False, False, True), (True, False, True),
                                           (True, True, True), (True, False, False)):
                with self.subTest(resume=resume, clone=clone, enabled=enabled):
                    sess = {"backend": "antigravity", "cwd": cwd, "_agy_executable": "fixture"}
                    if resume:
                        sess.update(session_id=native_id, antigravity_session_cwd=cwd)
                    source = {"HOME": cwd, **({OVERRIDE: LOCAL_PROXY} if enabled else {})}
                    api = SimpleNamespace(
                        STORE=SimpleNamespace(sessions={"s": sess}),
                        ACTIVE={"s": {"run_id": "r", "backend": "antigravity", "provider_tools_ready": asyncio.Event()}},
                        ACTIVE_LOCK=asyncio.Lock(), DELETING_SESSIONS=set(), STOPPED_RUNS=set(),
                        runner_env=lambda: source, run_event_metadata=lambda _: {},
                        validate_provider_runtime_env=lambda _: {}, opencode_helper_output_redactor=lambda *_: lambda x: x,
                        turn_slot_is_owned=AsyncMock(return_value=True), append_event=AsyncMock(),
                        persist_run_provider_session=AsyncMock(), mark_provider_turn_ready=AsyncMock(),
                        session_prompt_addendum=lambda _: "", record_runtime_success=Mock(),
                        clear_reasoning_summary_stream=AsyncMock(), clear_active_process=AsyncMock(),
                        finalize_owned_turn_finished=AsyncMock(), join_task_despite_caller_cancellation=lambda task: task,
                    )

                    async def launch(client, *args, **kwargs):
                        client.capabilities = {"loadSession": True}

                    replies = [{"sessionId": native_id, "modes": {"currentModeId": "default"}},
                               {"stopReason": "end_turn"}]
                    with patch.object(AntigravityACP, "start", autospec=True, side_effect=launch) as start, \
                            patch.object(AntigravityACP, "request", side_effect=replies) as request, \
                            patch.object(AntigravityACP, "close"), patch("gemini_content.attachments", return_value=[]):
                        await gemini_runner.run(api, "s", "r", "fixture", sess, Path(cwd),
                                                standalone_provider_context=clone)
                    api.record_runtime_success.assert_called_once_with("antigravity")
                    start.assert_awaited_once()
                    self.assertEqual(start.call_args.args[1], ["fixture", "acp", "--stdio"])
                    expected = {"HOME": cwd}
                    if enabled:
                        expected.update(HTTPS_PROXY=LOCAL_PROXY, https_proxy=LOCAL_PROXY)
                    self.assertEqual(start.call_args.kwargs["env"], expected)
                    self.assertNotIn("HTTPS_PROXY", source)
                    method = "session/load" if resume and not clone else "session/new"
                    self.assertEqual([call.args[0] for call in request.await_args_list], [method, "session/prompt"])
