"""Pair with Weave and renew expired desktop sessions."""

from collections.abc import Mapping
from typing import Any

import probatio
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_ACCESS_TOKEN, CONF_CODE, CONF_URL
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    BooleanSelector,
    DeviceSelector,
    DeviceSelectorConfig,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from . import DOMAIN
from .client import Stale, Unauthorized, Unavailable, WeaveClient
from .mobile import ANNOUNCE, PHONE, android, notify_service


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
            target = entry.data if entry else user_input
            phone = target.get(PHONE)
            announce = target.get(ANNOUNCE, False)
            app = android(self.hass, phone) if phone else None
            owner = app.data.get("user_id") if app else None
            user = await self.hass.auth.async_get_user(owner) if owner else None
            if (phone or announce) and (
                not user
                or not user.is_active
                or not user.is_admin
                or (entry and entry.data.get("user_id") != owner)
            ):
                errors["base"] = "invalid_phone"
            elif announce and not notify_service(self.hass, app):
                errors["base"] = "missing_notify"
        if user_input is not None and not errors:
            url = entry.data[CONF_URL] if entry else user_input[CONF_URL]
            try:
                client = WeaveClient(async_get_clientsession(self.hass), url)
                code = user_input[CONF_CODE].replace(" ", "").replace("-", "")
                token, device = await client.pair(code)
            except ValueError:
                errors["base"] = "invalid_url"
            except Unauthorized:
                errors["base"] = "invalid_auth"
            except (Unavailable, Stale):
                errors["base"] = "cannot_connect"
            else:
                data = {CONF_URL: client.url, CONF_ACCESS_TOKEN: token}
                if phone:
                    data.update({PHONE: phone, ANNOUNCE: announce, "user_id": owner})
                title = f"Weave Assist · {device}" if device else "Weave Assist"
                if entry:
                    return self.async_update_reload_and_abort(
                        entry, title=title, data=data
                    )
                return self.async_create_entry(title=title, data=data)

        fields = {}
        if not renew:
            fields[probatio.Required(CONF_URL)] = TextSelector(
                TextSelectorConfig(type=TextSelectorType.URL)
            )
        fields[probatio.Required(probatio.Secret(CONF_CODE))] = TextSelector(
            TextSelectorConfig(type=TextSelectorType.PASSWORD)
        )
        if not renew:
            fields[probatio.Optional(PHONE)] = DeviceSelector(
                DeviceSelectorConfig(filter={"integration": "mobile_app"})
            )
            fields[probatio.Optional(ANNOUNCE, default=False)] = BooleanSelector()
        return self.async_show_form(
            step_id="reauth_confirm" if renew else "user",
            data_schema=probatio.Schema(fields),
            errors=errors,
        )
