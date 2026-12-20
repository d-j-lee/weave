"""Korean Weave conversations and optional privacy-preserving change signals."""

import asyncio
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from time import monotonic

from homeassistant.components import conversation
from homeassistant.core import HomeAssistant
from homeassistant.helpers import intent
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval

from . import WeaveEntry
from .client import Stale, Unauthorized, Unavailable, View


@dataclass(frozen=True, slots=True)
class Turn:
    revision: str
    expires: float
    read_back: bool


def _asks_confirmation(text: str) -> bool:
    # Recognize the host's confirmation vocabulary, including Korean STT variants.
    words = re.sub(r"[\s\ufeff]", "", unicodedata.normalize("NFKC", text))
    return "확정" in words or "검토요청" in words


async def async_setup_entry(
    hass: HomeAssistant,
    entry: WeaveEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    async_add_entities([WeaveConversation(entry)])


class WeaveConversation(
    conversation.ConversationEntity, conversation.AbstractConversationAgent
):
    _attr_name = "Weave Assist"

    def __init__(self, entry: WeaveEntry) -> None:
        self.entry = entry
        self._attr_unique_id = entry.entry_id
        self._busy = asyncio.Lock()
        self._notice: str | None = None
        self._expired = False
        self._turns: dict[tuple[str, str, str | None], Turn] = {}

    @property
    def supported_languages(self) -> list[str]:
        return ["ko"]

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        conversation.async_set_agent(self.hass, self.entry, self)
        self.async_on_remove(
            async_track_time_interval(self.hass, self._poll, timedelta(seconds=30))
        )

    async def async_will_remove_from_hass(self) -> None:
        conversation.async_unset_agent(self.hass, self.entry)
        await super().async_will_remove_from_hass()

    def _reauth(self) -> None:
        self._expired = True
        self._turns.clear()
        self.entry.async_start_reauth(self.hass)

    async def _poll(self, now: datetime) -> None:
        if self._expired or self._busy.locked():
            return
        async with self._busy:
            try:
                view = await self.entry.runtime_data.view()
            except Unauthorized:
                self._reauth()
                return
            except (Unavailable, Stale):
                return
            if view.notice_id and view.notice_id != self._notice:
                self._notice = view.notice_id
                self.hass.bus.async_fire("weave_assist_notice")

    async def _reply(
        self, request: conversation.ConversationInput, conversation_id: str
    ) -> tuple[str, bool]:
        user_id = request.context.user_id
        user = await self.hass.auth.async_get_user(user_id) if user_id else None
        if not user or not user.is_admin or not user.is_active:
            return (
                "홈 어시스턴트 관리자 계정으로 연결한 휴대폰에서만 사용할 수 있어요.",
                False,
            )
        text = request.text.strip()
        if not text or len(text) > 300:
            return "한 번에 한 가지씩 짧게 말씀해 주세요.", True

        key = (user_id, conversation_id, request.device_id)
        client = self.entry.runtime_data
        async with self._busy:
            try:
                if self._expired:
                    raise Unauthorized
                # Polls must never advance the revision the speaker actually heard.
                last = self._turns.get(key)
                if last and last.expires < monotonic():
                    return await self._refresh(key, "대화가 오래돼 다시 확인했어요.")
                revision = last.revision if last else (await client.view()).revision
                # A fresh /view revision or a refresh is not evidence the user
                # heard which draft was selected. Read it back before confirming.
                review = _asks_confirmation(text) and not (last and last.read_back)
                try:
                    view = await client.say("내 선택" if review else text, revision)
                except Stale:
                    return await self._refresh(
                        key, "상황이 바뀌어 요청을 반영하지 않았어요."
                    )
            except Stale:
                return "위브 상태를 다시 확인해 주세요.", False
            except Unauthorized:
                self._reauth()
                return (
                    "연결이 만료됐어요. PC에서 새 코드를 받아 홈 어시스턴트에서 다시 연결해 주세요.",
                    False,
                )
            except Unavailable:
                return (
                    "위브 응답을 확인할 수 없어요. 연결을 확인하고 브리핑부터 다시 요청해 주세요.",
                    False,
                )
            same = last and last.read_back and last.revision == view.revision
            # A list of alternatives may contain the very same title. Recognize
            # only an actual selection change or the host's current-draft reply.
            read_back = bool(
                view.pending_title
                and (
                    same
                    or (
                        view.pending_title in view.spoken
                        and (
                            view.revision != revision
                            or view.spoken.startswith("선택한 초안이에요.")
                        )
                    )
                )
            )
            self._remember(key, view, read_back)
            if review and read_back:
                return f"{view.spoken} PC 검토를 원하면 확정이라고 말씀해 주세요.", True
            return view.spoken, view.listen

    async def _refresh(
        self, key: tuple[str, str, str | None], reason: str
    ) -> tuple[str, bool]:
        # Refresh by reading only. Never repeat a choice against new facts.
        view = await self.entry.runtime_data.view()
        self._remember(key, view)
        return f"{reason} {view.spoken} 선택지를 들을까요?", True

    def _remember(
        self, key: tuple[str, str, str | None], view: View, read_back: bool = False
    ) -> None:
        self._turns.pop(key, None)
        self._turns[key] = Turn(view.revision, monotonic() + 120, read_back)
        if len(self._turns) > 32:
            del self._turns[next(iter(self._turns))]

    async def _async_handle_message(
        self, user_input: conversation.ConversationInput, chat_log: conversation.ChatLog
    ) -> conversation.ConversationResult:
        spoken, listen = await self._reply(user_input, chat_log.conversation_id)
        chat_log.async_add_assistant_content_without_tools(
            conversation.AssistantContent(agent_id=self.entity_id, content=spoken)
        )
        response = intent.IntentResponse(language=user_input.language)
        response.async_set_speech(spoken)
        return conversation.ConversationResult(
            response=response,
            conversation_id=chat_log.conversation_id,
            continue_conversation=listen,
        )
