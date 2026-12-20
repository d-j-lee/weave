"""Weave Assist for a single personal project."""

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import CONF_ACCESS_TOKEN, CONF_URL, Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .client import Stale, Unauthorized, Unavailable, WeaveClient

DOMAIN = "weave_assist"
PLATFORMS = [Platform.CONVERSATION]
type WeaveEntry = ConfigEntry[WeaveClient]


def _client(hass: HomeAssistant, entry: WeaveEntry) -> WeaveClient:
    return WeaveClient(
        async_get_clientsession(hass),
        entry.data[CONF_URL],
        entry.data[CONF_ACCESS_TOKEN],
    )


async def async_setup_entry(hass: HomeAssistant, entry: WeaveEntry) -> bool:
    """Keep the agent available to explain disconnection and initiate reauth."""
    entry.runtime_data = _client(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: WeaveEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: WeaveEntry) -> None:
    try:
        await _client(hass, entry).logout()
    except Unauthorized:
        return
    except (Unavailable, Stale):
        logging.getLogger(__name__).warning(
            "Could not revoke the connection. Disable sharing on the Weave PC."
        )
