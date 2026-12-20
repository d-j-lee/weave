"""Korean Weave conversations, result speech and optional change signals."""

import asyncio
import logging
import re
import secrets
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from time import monotonic

from homeassistant.components import conversation
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import intent
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval

from . import WeaveEntry
from .client import Job, Stale, Unauthorized, Unavailable, View
from .mobile import ANNOUNCE, PHONE, android, notify_service

type Speaker = tuple[str, str, str | None]


@dataclass(frozen=True, slots=True)
class Turn:
    revision: str
    expires: float
    token: str
    read_back: bool = False
    execution: bool = False
    job_id: str | None = None


@dataclass(frozen=True, slots=True)
class Announcement:
    job_id: str
    user_id: str


def _line(text: str) -> str:
    words = re.sub(r"[\s\ufeff]", "", unicodedata.normalize("NFKC", text))
    return re.sub(r"^위브(?:야|비서)?[,!]?", "", words)


def _draft_confirmation(line: str, last: Turn | None) -> bool:
    """Only replace complete review commands. Send corrections intact to the host."""
    if last and last.read_back:
        return False
    if re.fullmatch(r"검토확정[.!]*", line):
        # The host's explicit review shortcut bypasses the execution menu.
        return True
    if last and last.execution:
        return False
    return bool(
        re.fullmatch(
            r"(?:(?:(?:초안|선택)(?:을)?)?확정(?:해(?:줘요?|주세요)|할게)?|(?:PC|피시|피씨)검토요청)[.!]*",
            line,
            re.IGNORECASE,
        )
    )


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
        self._turns: dict[Speaker, Turn] = {}
        self._announcement: Announcement | None = None
        self._prior_to_unacknowledged: str | None = None

    @property
    def supported_languages(self) -> list[str]:
        return ["ko"]

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        conversation.async_set_agent(self.hass, self.entry, self)
        self.async_on_remove(
            async_track_time_interval(self.hass, self._poll, timedelta(seconds=30))
        )
        self.async_on_remove(
            async_track_time_interval(
                self.hass, self._poll_result, timedelta(seconds=5)
            )
        )

    async def async_will_remove_from_hass(self) -> None:
        self._announcement = None
        conversation.async_unset_agent(self.hass, self.entry)
        await super().async_will_remove_from_hass()

    def _reauth(self) -> None:
        self._expired = True
        self._turns.clear()
        self._announcement = None
        self.entry.async_start_reauth(self.hass)

    async def _poll_result(self, now: datetime) -> None:
        if self._announcement:
            await self._poll(now)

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
            if self._announcement:
                await self._announce(view, self._announcement)

    async def _announce(self, view: View, queued: Announcement) -> None:
        job = view.job
        if not job or job.id != queued.job_id:
            self._announcement = None
            return
        if job.status == "running":
            return
        # Claim once even when the service raises or delivery is uncertain.
        self._announcement = None
        user = await self.hass.auth.async_get_user(queued.user_id)
        if not user or not user.is_active or not user.is_admin:
            return
        app = android(self.hass, self.entry.data[PHONE])
        if not app or app.data.get("user_id") != user.id:
            return
        service = notify_service(self.hass, app)
        if service:
            try:
                async with asyncio.timeout(5):
                    await self.hass.services.async_call(
                        "notify",
                        service,
                        {
                            "message": "TTS",
                            "data": {
                                "tts_text": job.summary,
                                "ttl": 0,
                                "priority": "high",
                            },
                        },
                        blocking=True,
                    )
                return
            except (HomeAssistantError, TimeoutError):
                pass
        logging.getLogger(__name__).warning(
            "Could not announce the Weave result. Ask for it on the paired phone."
        )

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
        phone = self.entry.data.get(PHONE)
        if phone:
            app = android(self.hass, phone)
            if (
                phone != request.device_id
                or user.id != self.entry.data.get("user_id")
                or not app
                or app.data.get("user_id") != user.id
            ):
                return "위브에 지정한 안드로이드 휴대폰에서 다시 불러 주세요.", False
        key = (user_id, conversation_id, request.device_id)
        client = self.entry.runtime_data
        async with self._busy:
            text = request.text
            # Match the host's UTF-16 length and character checks before
            # stripping whitespace. A rejected turn may have been a correction.
            if (
                not isinstance(text, str)
                or not text.strip()
                or len(text) > 300
                or re.search(r"[\x00-\x1f\x7f\u2028\u2029\ud800-\udfff]", text)
                or len(text.encode("utf-16-le")) > 600
            ):
                self._turns.pop(key, None)
                return (
                    "한 번에 한 가지씩 짧게 말씀해 주세요. 실행하려면 다시 선택해 주세요.",
                    True,
                )
            text = text.strip()
            line = _line(text)
            execute = bool(re.fullmatch(r"실행확정[.!]*", line))
            result = bool(
                re.fullmatch(
                    r"(?:방금|최근|마지막)?(?:실행|작업|테스트|검증)?결과(?:를|가)?"
                    r"(?:어때|어떻게됐어|알려줘|읽어줘|다시알려줘|브리핑|말해줘)?[.!?]*",
                    line,
                )
            )
            try:
                if self._expired:
                    raise Unauthorized
                if re.fullmatch(r"(?:기기|연결)(?:번호|식별표)(?:알려줘)?[.!?]*", line):
                    self._turns.pop(key, None)
                    device = (await client.view()).device
                    if not device:
                        return "PC에서 위브 비서를 업데이트해 주세요.", False
                    return (
                        f"위브 연결 번호는 {' '.join(device)}입니다. PC의 홈 어시스턴트 연결과 대조해 주세요.",
                        False,
                    )
                # Polls must never advance the revision the speaker actually heard.
                last = self._turns.get(key)
                if last and last.expires <= monotonic():
                    return await self._refresh(
                        key, "대화가 오래돼 다시 확인했어요.", result
                    )
                if execute and not (phone and last and last.execution):
                    if not phone:
                        return (
                            "위브 통합에서 안드로이드 휴대폰을 먼저 지정해 주세요.",
                            False,
                        )
                    return (
                        "이 대화에서 먼저 실행할 일을 고르고 조건을 들어 주세요. 위임 목록을 들을까요?",
                        True,
                    )
                revision = last.revision if last else (await client.view()).revision
                token = last.token if last else secrets.token_hex(16)
                # A fresh /view revision or a refresh is not evidence the user
                # heard which draft was selected. Read it back before confirming.
                review = _draft_confirmation(line, last)
                try:
                    view = await client.say(
                        "내 선택" if review else text,
                        revision,
                        token if phone else None,
                    )
                except (Unavailable, asyncio.CancelledError):
                    if execute and last:
                        # The request might have failed before or after host acceptance.
                        self._prior_to_unacknowledged = last.job_id
                        self._turns.pop(key, None)
                    raise
                except Stale:
                    return await self._refresh(
                        key, "상황이 바뀌어 요청을 반영하지 않았어요.", result
                    )
                if execute and view.job and view.job.status == "running":
                    self._prior_to_unacknowledged = None
                    self._turns.pop(key, None)
                    return await self._wait_result(user.id, view.job.id)
            except Stale:
                return "위브 상태를 다시 확인해 주세요.", False
            except Unauthorized:
                self._reauth()
                return (
                    "연결이 만료됐어요. PC에서 새 코드를 받아 홈 어시스턴트에서 다시 연결해 주세요.",
                    False,
                )
            except Unavailable:
                self._turns.pop(key, None)
                return (
                    "위브 응답을 확인할 수 없어요. 다시 실행하기 전에 결과 알려줘라고 말씀해 주세요."
                    if execute
                    else "위브 응답을 확인할 수 없어요. 연결을 확인하고 브리핑부터 다시 요청해 주세요.",
                    False,
                )
            same = last and last.read_back and last.revision == view.revision
            # A list of alternatives may contain the very same title. Recognize
            # only an actual selection change or the host's current-draft reply.
            read_back = bool(
                not view.execution_title
                and view.pending_title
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
            execution = bool(
                view.execution_title
                and view.execution_title in view.spoken
                and "실행 확정" in view.spoken
                and (view.revision != revision or (last and last.execution))
            )
            self._turns[key] = Turn(
                view.revision,
                monotonic() + 120,
                token,
                read_back,
                execution,
                view.job.id if view.job else None,
            )
            self._trim()
            if review and read_back:
                return f"{view.spoken} PC 검토를 원하면 확정이라고 말씀해 주세요.", True
            if view.job and view.job.summary == view.spoken:
                return self._read_result(view.job), view.listen
            return view.spoken, view.listen

    def _read_result(self, job: Job) -> str:
        """Claim a manually spoken result, including aliases handled by the host."""
        if (
            job.status != "running"
            and self._announcement
            and self._announcement.job_id == job.id
        ):
            self._announcement = None
        if job.id == self._prior_to_unacknowledged:
            return (
                "이번 요청이 접수됐는지 확인하지 못했어요. 이전 실행 결과예요. "
                + job.summary
            )
        return job.summary

    async def _wait_result(self, user_id: str, job_id: str) -> tuple[str, bool]:
        """Wait briefly for this job alone. Never replay an accepted command."""
        # If Assist times out during the wait, the accepted job is still tracked.
        self._announcement = (
            Announcement(job_id, user_id) if self.entry.data.get(ANNOUNCE) else None
        )
        try:
            async with asyncio.timeout(2):
                while True:
                    await asyncio.sleep(0.25)
                    current = await self.entry.runtime_data.view()
                    job = current.job
                    if not job or job.id != job_id:
                        self._announcement = None
                        return (
                            "실행 상태가 달라졌어요. 결과 알려줘라고 말씀해 주세요.",
                            False,
                        )
                    if job.status != "running":
                        self._announcement = None
                        return job.summary, False
        except (Unavailable, Stale, TimeoutError):
            if self._announcement:
                return "접수했어요. 끝나면 이 폰으로 결과를 알려 드릴게요.", False
            return "접수했어요. 잠시 뒤 결과 알려줘라고 말씀해 주세요.", False

    async def _refresh(
        self, key: Speaker, reason: str, result: bool
    ) -> tuple[str, bool]:
        # Refresh by reading only. Never repeat a choice against new facts.
        view = await self.entry.runtime_data.view()
        self._turns[key] = Turn(view.revision, monotonic() + 120, secrets.token_hex(16))
        self._trim()
        if result and view.job:
            return self._read_result(view.job), False
        return f"{reason} {view.spoken} 선택지를 들을까요?", True

    def _trim(self) -> None:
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
