"""Exercise HA core's config flow and speech against the real loopback Weave server."""

import asyncio
import re
import shutil
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import yaml
from aiohttp import ClientSession
from homeassistant import bootstrap, core, loader
from homeassistant.auth.const import GROUP_ID_ADMIN
from homeassistant.components import conversation
from homeassistant.components.automation.config import async_validate_config_item
from homeassistant.config_entries import SOURCE_IGNORE, ConfigEntry, ConfigEntryState
from homeassistant.helpers import device_registry
from homeassistant.util import dt

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://weave.test"


class AssistantTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.delegation = self._testMethodName.startswith("test_delegation")
        script = (
            ROOT.parents[1] / "tools/assistant-fixture.cjs"
            if self.delegation
            else ROOT / "tests/host.cjs"
        )
        self.host = await asyncio.create_subprocess_exec(
            "node",
            str(script),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
        )
        self.addAsyncCleanup(self.shutdown_host)
        port = int(await self.host.stdout.readline())
        original_post = ClientSession.post

        # No certificate or tunnel required in this test. Only the test domain
        # maps to loopback. Production always uses verified HTTPS.
        def post(session, url, **kwargs):
            self.assertTrue(url.startswith(ORIGIN + "/api/"))
            self.assertFalse(kwargs["allow_redirects"])
            return original_post(
                session, url.replace(ORIGIN, f"http://127.0.0.1:{port}"), **kwargs
            )

        temp = self.enterContext(TemporaryDirectory())
        shutil.copytree(ROOT / "custom_components", Path(temp) / "custom_components")
        self.hass = core.HomeAssistant(temp)
        self.addAsyncCleanup(self.hass.async_stop, force=True)
        loader.async_setup(self.hass)
        self.hass.config.skip_pip = True
        config = {
            "http": {"server_host": "127.0.0.1"},
            "conversation": {},
            "homeassistant": {
                "latitude": 0,
                "longitude": 0,
                "elevation": 0,
                "time_zone": "UTC",
                "unit_system": "metric",
                "country": "KR",
            },
        }
        self.assertIsNotNone(await bootstrap.async_from_config_dict(config, self.hass))
        self.enterContext(patch.object(ClientSession, "post", post))
        admin = await self.hass.auth.async_create_user("Weave user")
        self.context = core.Context(user_id=admin.id)

    async def shutdown_host(self):
        self.host.stdin.close()
        self.assertEqual(await asyncio.wait_for(self.host.wait(), 5), 0)

    async def fixture(self, cmd):
        self.host.stdin.write((cmd + "\n").encode())
        if self.delegation or cmd in ("pair", "count"):
            return (
                (await asyncio.wait_for(self.host.stdout.readline(), 3))
                .decode()
                .strip()
            )
        await self.host.stdin.drain()
        await self.fixture("count")  # read barrier

    async def setup_delegation(self, *, announce=True):
        entries = self.hass.config_entries
        # Real registry and HA service dispatch. The phone is synthetic and
        # SOURCE_IGNORE keeps the live mobile_app platform and push network off.
        self.app = ConfigEntry(
            domain="mobile_app",
            title="My phone",
            source=SOURCE_IGNORE,
            version=1,
            minor_version=1,
            options={},
            unique_id="test-phone",
            discovery_keys={},
            subentries_data=[],
            data={
                "os_name": "Android",
                "device_name": "My Phone",
                "user_id": self.context.user_id,
            },
        )
        await entries.async_add(self.app)
        self.phone = (
            device_registry.async_get(self.hass)
            .async_get_or_create(
                config_entry_id=self.app.entry_id,
                identifiers={("mobile_app", "test-phone")},
            )
            .id
        )
        flow = await entries.flow.async_init("weave_assist", context={"source": "user"})
        args = {"url": ORIGIN, "code": await self.fixture("pair"), "announce": True}
        bad = await entries.flow.async_configure(flow["flow_id"], args)
        self.assertEqual(bad["errors"]["base"], "invalid_phone")
        args["phone"] = self.phone
        missing = await entries.flow.async_configure(flow["flow_id"], args)
        self.assertEqual(missing["errors"]["base"], "missing_notify")
        self.sent = []

        async def capture(call):
            self.sent.append(call.data)

        self.hass.services.async_register("notify", "mobile_app_my_phone", capture)
        if not announce:
            del args["announce"]
        result = await entries.flow.async_configure(flow["flow_id"], args)
        await self.hass.async_block_till_done()
        self.entry = result["result"]
        self.addAsyncCleanup(entries.async_remove, self.entry.entry_id)
        self.agent = conversation.async_get_agent(
            self.hass, "conversation.weave_assist"
        )
        self.assertEqual(self.entry.data["user_id"], self.context.user_id)
        self.assertEqual(self.entry.data["announce"], announce)
        self.session = None
        device = (await self.entry.runtime_data.view()).device
        self.assertRegex(device, r"^[A-F0-9]{6}$")
        self.assertIn(device, self.entry.title)
        self.assertIn(" ".join(device), (await self.speak("기기 번호"))[0])
        self.assertEqual(await self.fixture("delegate"), "ok")

    async def speak(self, text, *, context=None, device=None, fresh=False):
        response = await conversation.async_converse(
            self.hass,
            text,
            None if fresh else self.session,
            context or self.context,
            device_id=device if device is not None else self.phone,
            language="ko",
            agent_id="conversation.weave_assist",
        )
        if not fresh and not context and not device:
            self.session = response.conversation_id
        return response.response.speech["plain"][
            "speech"
        ], response.continue_conversation

    async def test_delegation_requires_matching_phone_user_dialog_and_revision(self):
        await self.setup_delegation()
        self.assertTrue((await self.speak("브리핑"))[1])
        self.assertIn("테스트 재실행", (await self.speak("위임 목록"))[0])
        self.assertIn("실행 확정", (await self.speak("첫 번째"))[0])
        other = await self.hass.auth.async_create_user(
            "Other admin", group_ids=[GROUP_ID_ADMIN]
        )
        self.assertTrue(other.is_admin)
        for kwargs in (
            {"device": "other"},
            {"device": ""},
            {"context": core.Context(user_id=other.id), "fresh": True},
        ):
            self.assertIn("지정한", (await self.speak("실행 확정", **kwargs))[0])
        self.assertIn("먼저", (await self.speak("실행 확정", fresh=True))[0])
        self.assertIn("실행 확정", (await self.speak("확정"))[0])
        self.assertEqual(await self.fixture("status"), "0")
        speech, listen = await self.speak("위브야, 실행 확정.")
        self.assertFalse(listen)
        self.assertEqual(speech, "테스트 3개 중 3개 통과했어요.")
        self.assertEqual((await self.speak("결과 알려줘"))[0], speech)
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        await self.agent._poll(dt.utcnow())
        self.assertFalse(self.sent)
        self.assertEqual(await self.fixture("status"), "1")

        self.assertIn("실행 확정", (await self.speak("테스트 다시 돌려줘"))[0])
        key = (self.context.user_id, self.session, self.phone)
        old = self.agent._turns[key]
        self.agent._turns[key] = replace(old, expires=0)
        self.assertIn("오래돼", (await self.speak("실행 확정"))[0])
        self.assertNotEqual(old.token, self.agent._turns[key].token)
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        await self.speak("테스트 재실행")
        await self.fixture("change")
        self.assertIn("바뀌어", (await self.speak("실행 확정"))[0])
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        self.assertEqual(await self.fixture("status"), "1")

    async def test_delegation_correction_clears_pending_without_confirming_review(self):
        await self.setup_delegation()
        await self.speak("선택지")
        await self.speak("첫 번째")
        draft = (await self.entry.runtime_data.view()).pending_title
        self.assertTrue(draft)
        await self.speak("테스트 재실행")
        self.assertIn("실행 확정", (await self.speak("확정"))[0])
        self.assertIn("실행 확정", (await self.speak("검토 확정"))[0])
        self.assertTrue((await self.entry.runtime_data.view()).execution_title)
        await self.speak("실행 확정 말고 취소해줘")
        view = await self.entry.runtime_data.view()
        self.assertIsNone(view.execution_title)
        self.assertEqual(view.pending_title, draft)
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        self.assertEqual(await self.fixture("status"), "0")
        self.assertIn(draft, (await self.speak("검토 확정"))[0])
        self.assertEqual((await self.entry.runtime_data.view()).pending_title, draft)
        self.assertIn("PC 검토용", (await self.speak("확정"))[0])

    async def test_delegation_invalid_or_negative_turn_requires_reselection(self):
        await self.setup_delegation()
        for text in ("아니, " + "실행 취소 " * 60, "  ", "실행\n확정", "🙅" * 151):
            self.assertIn("실행 확정", (await self.speak("테스트 재실행"))[0])
            self.assertIn("다시 선택", (await self.speak(text))[0])
            self.assertNotIn(
                (self.context.user_id, self.session, self.phone), self.agent._turns
            )
            self.assertIn("먼저", (await self.speak("실행 확정"))[0])
            self.assertEqual(await self.fixture("status"), "0")
        await self.speak("테스트 재실행")
        await self.speak("실행 확정 하지 마")
        self.assertIsNone((await self.entry.runtime_data.view()).execution_title)
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        self.assertEqual(await self.fixture("status"), "0")
        await self.speak("테스트 다시 돌려줘")
        self.assertIn("통과", (await self.speak("실행 확정"))[0])
        self.assertEqual(await self.fixture("status"), "1")

    async def test_delegation_lost_confirmation_identifies_previous_result(self):
        await self.setup_delegation()
        from custom_components.weave_assist.client import Unavailable

        await self.speak("테스트 재실행")
        self.assertIn("통과", (await self.speak("실행 확정"))[0])
        await self.speak("테스트 재실행")
        client = self.entry.runtime_data
        with patch.object(client, "say", side_effect=Unavailable):
            self.assertIn("결과 알려줘", (await self.speak("실행 확정"))[0])
        speech = (await self.speak("결과 알려줘", fresh=True))[0]
        self.assertIn("이번 요청이 접수됐는지 확인하지 못했어요", speech)
        self.assertIn("이전 실행 결과", speech)
        self.assertEqual(await self.fixture("status"), "1")

        # A lost reply after actual acceptance yields a *new* job ID.
        await self.speak("테스트 재실행")
        send = client.say

        async def lost_reply(*args):
            await send(*args)
            raise Unavailable

        with patch.object(client, "say", lost_reply):
            self.assertIn("결과 알려줘", (await self.speak("실행 확정"))[0])
        async with asyncio.timeout(3):
            while (await client.view()).job.status == "running":
                await asyncio.sleep(0.05)
        self.assertEqual(
            (await self.speak("결과 알려줘"))[0], "테스트 3개 중 3개 통과했어요."
        )
        self.assertEqual(await self.fixture("status"), "2")

    async def test_delegation_result_alias_cancels_duplicate_announcement(self):
        await self.setup_delegation()
        await self.fixture("slow")
        await self.speak("테스트 재실행")
        await self.speak("실행 확정")
        await self.fixture("finish")
        self.assertEqual(
            (await self.speak("방금 결과 다시 알려줘"))[0],
            "테스트 3개 중 3개 통과했어요.",
        )
        await self.agent._poll_result(dt.utcnow())
        self.assertFalse(self.sent)

    async def test_delegation_cancel_revoke_and_reauth(self):
        await self.setup_delegation()
        await self.speak("테스트 재실행")
        await self.speak("취소")
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        await self.speak("테스트 재실행")
        await self.fixture("revoke")
        self.assertIn("바뀌어", (await self.speak("실행 확정"))[0])
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])
        self.assertEqual(await self.fixture("status"), "0")
        await self.entry.runtime_data.logout()
        self.assertIn("만료", (await self.speak("브리핑"))[0])
        await self.hass.async_block_till_done()
        flow = next(self.entry.async_get_active_flows(self.hass, {"reauth"}))
        result = await self.hass.config_entries.flow.async_configure(
            flow["flow_id"], {"code": await self.fixture("pair")}
        )
        self.assertEqual(result["reason"], "reauth_successful")
        await self.hass.async_block_till_done()
        self.assertEqual(self.entry.data["phone"], self.phone)
        self.assertEqual(self.entry.data["user_id"], self.context.user_id)
        self.assertTrue(self.entry.data["announce"])
        self.assertIn((await self.entry.runtime_data.view()).device, self.entry.title)
        self.assertIn("먼저", (await self.speak("실행 확정"))[0])

    async def test_delegation_long_job_one_targeted_announcement(self):
        await self.setup_delegation()
        await self.fixture("slow")
        await self.speak("테스트 다시 돌려줘")
        self.assertIn("이 폰", (await self.speak("실행 확정"))[0])
        await self.agent._poll_result(dt.utcnow())
        self.assertFalse(self.sent)
        await self.fixture("finish")
        await self.agent._poll_result(dt.utcnow())
        await self.agent._poll(dt.utcnow())
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.sent[0]["message"], "TTS")
        self.assertEqual(
            self.sent[0]["data"]["tts_text"], "테스트 3개 중 3개 통과했어요."
        )
        self.assertEqual(self.sent[0]["data"]["ttl"], 0)
        self.assertEqual(
            (await self.speak("실행 결과"))[0], self.sent[0]["data"]["tts_text"]
        )
        self.assertEqual(await self.fixture("status"), "1")

    async def test_delegation_private_result_suppressed_after_phone_change(self):
        await self.setup_delegation()
        await self.fixture("slow")
        await self.speak("테스트 다시 돌려줘")
        await self.speak("실행 확정")
        self.assertIn("접수", (await self.speak("결과 알려줘"))[0])
        self.hass.config_entries.async_update_entry(
            self.app, data={**self.app.data, "user_id": "different"}
        )
        await self.fixture("finish")
        await self.agent._poll_result(dt.utcnow())
        self.assertFalse(self.sent)
        self.assertIn("지정한", (await self.speak("결과 알려줘"))[0])
        self.assertEqual(await self.fixture("status"), "1")

    async def test_delegation_manual_result_claims_pending_announcement(self):
        await self.setup_delegation()
        await self.fixture("slow")
        await self.speak("테스트 재실행")
        await self.speak("실행 확정")
        self.assertIn("접수", (await self.speak("실행 결과"))[0])
        await self.fixture("finish")
        # Completion changes the revision. A stale result query may only read.
        self.assertEqual(
            (await self.speak("결과 알려줘"))[0], "테스트 3개 중 3개 통과했어요."
        )
        await self.agent._poll_result(dt.utcnow())
        self.assertFalse(self.sent)
        self.assertEqual(await self.fixture("status"), "1")

    async def test_delegation_long_job_requires_opt_in(self):
        await self.setup_delegation(announce=False)
        await self.fixture("slow")
        await self.speak("테스트 재실행")
        self.assertIn("결과 알려줘", (await self.speak("실행 확정"))[0])
        await self.fixture("finish")
        await self.agent._poll(dt.utcnow())
        self.assertFalse(self.sent)
        self.assertEqual(
            (await self.speak("결과 알려줘"))[0], "테스트 3개 중 3개 통과했어요."
        )

    async def test_notification_examples(self):
        source = (ROOT / "README.md").read_text(encoding="utf-8")
        examples = re.findall(r"```yaml\n(.*?)```", source, re.DOTALL)
        self.assertEqual(len(examples), 2)
        for raw in examples:
            config = yaml.safe_load(raw)
            self.assertEqual(config["triggers"][0]["event_type"], "weave_assist_notice")
            self.assertIsNotNone(
                await async_validate_config_item(self.hass, "automation", config)
            )

    async def test_confirmation_requires_current_spoken_draft(self):
        entries = self.hass.config_entries
        flow = await entries.flow.async_init("weave_assist", context={"source": "user"})
        result = await entries.flow.async_configure(
            flow["flow_id"], {"url": ORIGIN, "code": await self.fixture("pair")}
        )
        await self.hass.async_block_till_done()
        client = result["result"].runtime_data
        session = None

        async def say(text):
            nonlocal session
            reply = await conversation.async_converse(
                self.hass,
                text,
                session,
                self.context,
                language="ko",
                agent_id="conversation.weave_assist",
            )
            session = reply.conversation_id
            return reply.response.speech["plain"]["speech"], reply.continue_conversation

        async def elsewhere(text):
            return await client.say(text, (await client.view()).revision)

        # Another client picked a draft. A fresh invocation has not read it yet.
        await elsewhere("1번")
        speech, listen = await say("확정")
        self.assertTrue(listen)
        self.assertIn("검증 기록", speech)
        self.assertIn("선택한 초안", (await elsewhere("내 선택")).spoken)
        self.assertIn("PC 검토용", (await say("확정"))[0])

        # The speaker heard a different choice before the conflict.
        await say("1번")
        await elsewhere("2번")
        self.assertIn("바뀌어", (await say("확정"))[0])
        await say("선택지")
        speech, listen = await say("위브야, 피씨 검토 요청.")
        self.assertTrue(listen)
        self.assertIn("작업 흐름", speech)
        self.assertIn("선택한 초안", (await elsewhere("내 선택")).spoken)
        self.assertIn("PC 검토용", (await say("초안 확정해 주세요"))[0])

        # Briefing alone, including a list that happens to contain the title,
        # cannot substitute for the speaker hearing the selected draft.
        session = None
        await elsewhere("1번")
        await say("브리핑")
        await say("선택지")
        self.assertTrue((await say("PC 검토 요청"))[1])
        self.assertIn("선택한 초안", (await elsewhere("내 선택")).spoken)
        await entries.async_remove(result["result"].entry_id)

    async def test_assist(self):
        entries = self.hass.config_entries
        flow = await entries.flow.async_init("weave_assist", context={"source": "user"})
        self.assertEqual(flow["step_id"], "user")
        code = await self.fixture("pair")
        for url in (
            "http://weave.test",
            ORIGIN + "/x",
            "https://user@weave.test",
            ORIGIN + "?x=1",
        ):
            result = await entries.flow.async_configure(
                flow["flow_id"], {"url": url, "code": code}
            )
            self.assertEqual(result["errors"]["base"], "invalid_url")

        invalid = await entries.flow.async_configure(
            flow["flow_id"],
            {"url": ORIGIN, "code": str((int(code) + 1) % 10**10).zfill(10)},
        )
        self.assertEqual(invalid["errors"]["base"], "invalid_auth")
        result = await entries.flow.async_configure(
            flow["flow_id"], {"url": ORIGIN, "code": code}
        )
        self.assertEqual(result["type"], "create_entry")
        entry = result["result"]
        await self.hass.async_block_till_done()
        self.assertEqual(entry.state, ConfigEntryState.LOADED)
        self.assertNotIn("code", entry.data)
        self.assertEqual(await self.fixture("count"), "1")
        entity_id = "conversation.weave_assist"
        agent = conversation.async_get_agent(self.hass, entity_id)
        self.assertEqual(agent.supported_languages, ["ko"])
        session = None

        async def say(text):
            nonlocal session
            reply = await conversation.async_converse(
                self.hass,
                text,
                session,
                self.context,
                language="ko",
                agent_id=entity_id,
            )
            if session:
                self.assertEqual(reply.conversation_id, session)
            session = reply.conversation_id
            return reply.response.speech["plain"]["speech"], reply.continue_conversation

        denied = await conversation.async_converse(
            self.hass, "브리핑", None, core.Context(), language="ko", agent_id=entity_id
        )
        self.assertIn("관리자", denied.response.speech["plain"]["speech"])
        self.assertTrue((await say("브리핑"))[1])
        self.assertIn("검증 기록", (await say("첫 번째"))[0])
        self.assertIn("작업 흐름", (await say("아니 두 번째"))[0])
        speech, listen = await say("확정")
        self.assertIn("PC", speech)
        self.assertFalse(listen)
        self.assertIn("작업 흐름", (await say("내 선택"))[0])
        events = []
        remove = self.hass.bus.async_listen("weave_assist_notice", events.append)
        await say("변화 알려줘")
        await self.fixture("change")
        await agent._poll(dt.utcnow())
        await agent._poll(dt.utcnow())
        await self.hass.async_block_till_done()
        self.assertEqual(len(events), 1)
        self.assertFalse(events[0].data)
        changed, listen = await say("첫 번째")
        self.assertIn("바뀌어", changed)
        self.assertIn("검증이 필요해요!", changed)
        self.assertTrue(listen)
        self.assertIn("없어요", (await say("내 선택"))[0])
        await say("조용히")
        await self.fixture("change")
        await agent._poll(dt.utcnow())
        await self.hass.async_block_till_done()
        self.assertEqual(len(events), 1)
        remove()
        await entry.runtime_data.logout()
        self.assertIn("만료", (await say("브리핑"))[0])
        await self.hass.async_block_till_done()
        reauth = next(entry.async_get_active_flows(self.hass, {"reauth"}))
        result = await entries.flow.async_configure(
            reauth["flow_id"], {"code": await self.fixture("pair")}
        )
        self.assertEqual(result["reason"], "reauth_successful")
        await self.hass.async_block_till_done()
        self.assertTrue((await say("브리핑"))[1])
        await entries.async_remove(entry.entry_id)
        await self.hass.async_block_till_done()
        self.assertEqual(await self.fixture("count"), "0")
