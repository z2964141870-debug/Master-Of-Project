"""Reply style belongs to provider context, never to saved user input."""
from pathlib import Path
import unittest
from unittest.mock import patch

import agent_server as api
from gemini_import import visible_items


class PlainReplies(unittest.TestCase):
    def test_style_stays_in_provider_context(self):
        custom = 'Reply in English. Return JSON only.'
        path = Path('/tmp/manifest.json')
        sid = 'sess_test'
        for backend, make in (
            ('codex', lambda s: api.codex_thread_instructions(sid, s)),
            ('claude', lambda s: api.session_system_prompt(sid, s, path)),
            ('cursor', lambda s: api.cursor_provider_instructions(sid, s, path)),
            ('opencode', lambda s: api.opencode_provider_instructions(sid, s, path)),
            ('gemini', api.session_prompt_addendum),
            ('antigravity', api.session_prompt_addendum),
        ):
            with self.subTest(backend=backend), patch.object(api, 'codex_user_developer_instructions', return_value=''):
                session = {'backend': backend, 'system_prompt': custom, 'session_id': 'existing'}
                before = session.copy()
                instructions = make(session)
                self.assertIn('直接回答', instructions)
                self.assertEqual(instructions.count(api.PLAIN_REPLY_STYLE), 1)
                self.assertEqual(instructions.count(custom), 1)
                self.assertEqual(make(session), instructions)
                self.assertEqual(session, before)
                self.assertIn(api.PLAIN_REPLY_STYLE, make({'backend': backend}))

    def test_style_is_a_default_and_preserves_required_output(self):
        style = api.PLAIN_REPLY_STYLE
        for word in ('用户', '默认', '中文', '追问', '风险', '未完成', 'JSON', '工具', '语言', '格式'):
            self.assertIn(word, style)
        self.assertLess(len(style), 300)
        self.assertEqual(api.session_prompt_addendum({}), '')
        self.assertEqual(api.session_prompt_addendum({'backend': 'codex'}), '')

    def test_native_gemini_import_hides_only_the_exact_app_suffix(self):
        question = '请原样返回 {"ok":true}\n[Master Of Project reply style]'
        suffix = api.session_prompt_addendum({'backend': 'gemini'})
        legacy_sw = api.LEGACY_STARWHARF_ACP_REPLY_STYLE_SUFFIX
        legacy_ad = api.LEGACY_ACP_REPLY_STYLE_SUFFIX
        self.assertIn('直接回答', suffix)
        self.assertIn('[Master Of Project reply style]', suffix)
        self.assertIn('[StarWharf reply style]', legacy_sw)
        self.assertIn('[AgentsDock reply style]', legacy_ad)
        rows = [
            {'id': 'one', 'type': 'user', 'content': question + suffix},
            {'id': 'two', 'type': 'gemini', 'content': question + suffix},
            {'id': 'three', 'type': 'user', 'content': question + suffix + '这是一个例子'},
            {'id': 'four', 'type': 'user', 'content': question + legacy_sw},
            {'id': 'five', 'type': 'user', 'content': question + legacy_ad},
        ]
        result = visible_items(api, {'messages': rows})
        self.assertEqual([r['text'] for r in result], [question, question + suffix, question + suffix + '这是一个例子', question, question])
        self.assertEqual(rows[0]['content'], question + suffix)
        self.assertEqual(api.strip_agentsdock_generated_user_text(question + suffix), question + suffix)

    def test_retained_envelopes_refresh_once_and_preserve_follow_up(self):
        path = Path('/tmp/manifest.json')
        for backend in ('cursor', 'opencode'):
            with self.subTest(backend=backend):
                build = getattr(api, f'build_{backend}_provider_prompt')
                session = {'backend': backend, 'session_id': 'existing', backend + '_instruction_hash': 'old'}
                text, digest, added, _ = build('sess_test', session, '训练卡住了吗？', path)
                self.assertTrue(added)
                self.assertIn('直接回答', text)
                session[backend + '_instruction_hash'] = digest
                session[backend + '_instruction_version'] = getattr(api, backend.upper() + '_PROMPT_POLICY_VERSION')
                follow = '详细解释原因，并给出操作步骤。'
                text, same, added, _ = build('sess_test', session, follow, path)
                self.assertEqual(same, digest)
                self.assertFalse(added)
                self.assertEqual(text, '[Current user prompt]\n' + follow)
