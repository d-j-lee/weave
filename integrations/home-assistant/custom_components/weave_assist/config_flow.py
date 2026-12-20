"""Pair with Weave and renew expired desktop sessions."""

from collections.abc import Mapping
from typing import Any

import probatio
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_ACCESS_TOKEN, CONF_CODE, CONF_URL
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from . import DOMAIN
from .client import Stale, Unauthorized, Unavailable, WeaveClient


class WeaveFlow(ConfigFlow, domain=DOMAIN):
    async def async_step_user(self, user_input=None) -> ConfigFlowResult:
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")
        return await self._form(user_input, False)

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> ConfigFlowResult:
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input=None) -> ConfigFlowResult:
        return await self._form(user_input, True)

    async def _form(self, user_input: dict | None, renew: bool) -> ConfigFlowResult:
        errors = {}
        entry = self._get_reauth_entry() if renew else None
        if user_input is not None:
            url = entry.data[CONF_URL] if entry else user_input[CONF_URL]
            try:
                client = WeaveClient(async_get_clientsession(self.hass), url)
                code = user_input[CONF_CODE].replace(" ", "").replace("-", "")
                token = await client.pair(code)
            except ValueError:
                errors["base"] = "invalid_url"
            except Unauthorized:
                errors["base"] = "invalid_auth"
            except (Unavailable, Stale):
                errors["base"] = "cannot_connect"
            else:
                data = {CONF_URL: client.url, CONF_ACCESS_TOKEN: token}
                if entry:
                    return self.async_update_reload_and_abort(entry, data=data)
                return self.async_create_entry(title="Weave Assist", data=data)

        fields = {}
        if not renew:
            fields[probatio.Required(CONF_URL)] = TextSelector(
                TextSelectorConfig(type=TextSelectorType.URL)
            )
        fields[probatio.Required(probatio.Secret(CONF_CODE))] = TextSelector(
            TextSelectorConfig(type=TextSelectorType.PASSWORD)
        )
        return self.async_show_form(
            step_id="reauth_confirm" if renew else "user",
            data_schema=probatio.Schema(fields),
            errors=errors,
        )
