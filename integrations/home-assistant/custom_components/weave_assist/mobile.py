"""Bind execution and opt-in result announcements to one Android registration."""

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry
from homeassistant.util import slugify

PHONE = "phone"
ANNOUNCE = "announce"


def android(hass: HomeAssistant, device_id: str) -> ConfigEntry | None:
    """Resolve the Assist registry ID to exactly one enabled Companion registration."""
    device = device_registry.async_get(hass).async_get(device_id)
    if not device or device.disabled:
        return None
    apps = [
        entry
        for entry in hass.config_entries.async_entries("mobile_app")
        if entry.entry_id in device.config_entries and not entry.disabled_by
    ]
    if len(apps) != 1 or apps[0].data.get("os_name") != "Android":
        return None
    return apps[0]


def notify_service(hass: HomeAssistant, app: ConfigEntry) -> str | None:
    """Match HA's mobile_app service naming, refusing ambiguous or missing targets."""

    def name(entry: ConfigEntry) -> str:
        return slugify("mobile_app_" + entry.data.get("device_name", ""))

    service = name(app)
    if not app.data.get("device_name") or not hass.services.has_service(
        "notify", service
    ):
        return None
    if any(
        name(other) == service and other != app
        for other in hass.config_entries.async_entries("mobile_app")
    ):
        return None
    return service
