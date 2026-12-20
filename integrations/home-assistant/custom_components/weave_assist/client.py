"""Transport for a single paired Weave workspace."""

import asyncio
import re
from dataclasses import dataclass

from aiohttp import ClientError, ClientSession
from yarl import URL


class Unavailable(Exception):
    """No usable Weave response."""


class Unauthorized(Exception):
    """Pair with a fresh code."""


class Stale(Exception):
    """Another channel changed the decision."""


def origin(value: str) -> str:
    """Keep only a trusted HTTPS origin. Paths and credentials are not allowed."""
    url = URL(value.strip())
    if (
        url.scheme != "https"
        or not url.host
        or url.raw_user is not None
        or url.raw_password is not None
        or url.raw_path != "/"
        or url.query_string
        or url.fragment
        or not url.port
    ):
        raise ValueError
    return str(url.origin())


@dataclass(frozen=True, slots=True)
class Job:
    id: str
    status: str
    summary: str

    @classmethod
    def parse(cls, data: dict) -> "Job":
        if (
            not isinstance(data, dict)
            or not isinstance(data.get("id"), str)
            or not data["id"]
            or data.get("status") not in ("running", "succeeded", "failed", "held")
            or not isinstance(data.get("summary"), str)
            or (data["status"] != "running" and not data["summary"].strip())
        ):
            raise Unavailable
        return cls(data["id"], data["status"], data["summary"])


@dataclass(frozen=True, slots=True)
class View:
    revision: str
    spoken: str
    listen: bool
    notice_id: str | None
    pending_title: str | None
    device: str | None
    execution_title: str | None
    job: Job | None

    @classmethod
    def parse(cls, data: dict) -> "View":
        revision = data.get("revision")
        spoken = data.get("spoken")
        listen = data.get("listen")
        if (
            not isinstance(revision, str)
            or not revision
            or not isinstance(spoken, str)
            or not spoken.strip()
            or not isinstance(listen, bool)
        ):
            raise Unavailable
        draft = data.get("draft")
        title = None
        if draft is not None:
            if (
                not isinstance(draft, dict)
                or not isinstance(draft.get("confirmed"), bool)
                or not isinstance(draft.get("title"), str)
                or not draft["title"].strip()
            ):
                raise Unavailable
            if not draft["confirmed"]:
                title = draft["title"]
        device = data.get("device")
        if device is not None and (
            not isinstance(device, str) or not re.fullmatch(r"[A-F0-9]{6}", device)
        ):
            raise Unavailable
        voice = data.get("voice")
        execution_title = None
        job = None
        if voice is not None:
            if not isinstance(voice, dict):
                raise Unavailable
            pending = voice.get("pending")
            if pending is not None:
                if (
                    not isinstance(pending, dict)
                    or not isinstance(pending.get("title"), str)
                    or not pending["title"].strip()
                ):
                    raise Unavailable
                execution_title = pending["title"]
            if voice.get("job") is not None:
                job = Job.parse(voice["job"])
        notice = data.get("notice")
        key = notice.get("id") if isinstance(notice, dict) else None
        return cls(
            revision,
            spoken,
            listen,
            key if data.get("watch") == "changes" and isinstance(key, str) else None,
            title,
            device,
            execution_title,
            job,
        )


class WeaveClient:
    def __init__(self, session: ClientSession, url: str, token: str | None = None):
        self.session = session
        self.url = origin(url)
        self._token = token

    async def _post(self, path: str, body: dict) -> dict:
        headers = {}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        try:
            async with (
                asyncio.timeout(6),
                self.session.post(
                    self.url + path, json=body, headers=headers, allow_redirects=False
                ) as response,
            ):
                if response.status in (401, 403):
                    raise Unauthorized
                if response.status == 409:
                    raise Stale
                if response.status != 200:
                    raise Unavailable
                data = await response.json()
                if not isinstance(data, dict):
                    raise Unavailable
                return data
        except (TimeoutError, ClientError, ValueError):
            # Never include tokens, speech or remote errors in the exception.
            raise Unavailable from None

    async def pair(self, code: str) -> tuple[str, str | None]:
        if not re.fullmatch(r"[0-9]{10}", code):
            raise Unauthorized
        result = await self._post("/api/pair", {"code": code, "client": "assist"})
        token = result.get("token")
        if not isinstance(token, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", token):
            raise Unavailable
        view = result.get("view")
        if not isinstance(view, dict):
            raise Unavailable
        return token, View.parse(view).device

    async def view(self) -> View:
        return View.parse(await self._post("/api/view", {}))

    async def say(self, text: str, revision: str, turn: str | None = None) -> View:
        body = {"text": text, "revision": revision}
        if turn:
            body["turn"] = turn
        return View.parse(await self._post("/api/say", body))

    async def logout(self) -> None:
        await self._post("/api/logout", {})
