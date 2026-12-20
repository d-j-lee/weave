"""Exercise HA core's config flow and speech against the real loopback Weave server."""

import asyncio
import re
import shutil
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import yaml
from aiohttp import ClientSession
from homeassistant import bootstrap, core, loader
from homeassistant.components import conversation
from homeassistant.components.automation.config import async_validate_config_item
from homeassistant.config_entries import ConfigEntryState
from homeassistant.util import dt

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://weave.test"


class AssistantTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.host = await asyncio.create_subprocess_exec(
            "node",
            str(ROOT / "tests/host.cjs"),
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
        if cmd in ("pair", "count"):
            return (
                (await asyncio.wait_for(self.host.stdout.readline(), 3))
                .decode()
                .strip()
            )
        await self.host.stdin.drain()
        await self.fixture("count")  # read barrier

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
