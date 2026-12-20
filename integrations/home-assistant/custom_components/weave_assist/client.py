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
class View:
    revision: str
    spoken: str
    listen: bool
    notice_id: str | None
    pending_title: str | None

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
        notice = data.get("notice")
        key = notice.get("id") if isinstance(notice, dict) else None
        return cls(
            revision,
            spoken,
            listen,
            key if data.get("watch") == "changes" and isinstance(key, str) else None,
            title,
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

    async def pair(self, code: str) -> str:
        if not re.fullmatch(r"[0-9]{10}", code):
            raise Unauthorized
        result = await self._post("/api/pair", {"code": code, "client": "assist"})
        token = result.get("token")
        if not isinstance(token, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", token):
            raise Unavailable
        return token

    async def view(self) -> View:
        return View.parse(await self._post("/api/view", {}))

    async def say(self, text: str, revision: str) -> View:
        return View.parse(
            await self._post("/api/say", {"text": text, "revision": revision})
        )

    async def logout(self) -> None:
        await self._post("/api/logout", {})
