"""Minimal Timebase Historian REST and Pulse token client."""

from __future__ import annotations

import time
from datetime import datetime, timezone
from urllib.parse import quote

import requests

from .scenario import Point


class HistorianError(RuntimeError):
    pass


class PulseToken:
    """Client-credentials token from Timebase Pulse, refreshed before it expires."""

    def __init__(self, pulse_url: str, client_id: str, client_secret: str):
        self.url = pulse_url.rstrip("/") + "/auth/token"
        self.client_id = client_id
        self.client_secret = client_secret
        self._token = ""
        self._expires = 0.0

    def __call__(self) -> str:
        if time.time() > self._expires - 300:
            response = requests.post(
                self.url,
                data={
                    "grant_type": "client_credentials",
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                },
                timeout=30,
            )
            body = response.json() if response.content else {}
            if response.status_code != 200 or "access_token" not in body:
                raise HistorianError(
                    f"Pulse refused the token request: {body.get('error_description') or response.status_code}"
                )
            self._token = body["access_token"]
            self._expires = time.time() + int(body.get("expires_in", 3600))
        return self._token


def _iso(at: datetime) -> str:
    return at.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


class Historian:
    def __init__(self, base_url: str, token: PulseToken | None):
        self.base = base_url.rstrip("/") + "/api/datasets"
        self.token = token

    def _request(self, method: str, path: str, **kwargs):
        headers = {"Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token()}"
        response = requests.request(
            method, self.base + path, headers=headers, timeout=60, allow_redirects=False, **kwargs
        )
        if response.status_code >= 300:
            raise HistorianError(f"{method} {path} answered {response.status_code}: {response.text[:300]}")
        if "json" not in response.headers.get("content-type", "") and response.content:
            raise HistorianError(
                f"{method} {path} returned {response.headers.get('content-type')}, not JSON. Check the Historian address."
            )
        return response.json() if response.content else None

    def dataset_exists(self, name: str) -> bool:
        try:
            self._request("GET", f"/{quote(name)}")
            return True
        except HistorianError as error:
            if " 404" in str(error):
                return False
            raise

    def create_dataset(self, name: str) -> None:
        # No purge; accept late points up to 30 days (the default) so a rerun can never lose data silently.
        self._request("POST", "", json={"n": name, "pa": 0, "ps": 0, "lda": 30})

    def delete_dataset(self, name: str) -> None:
        self._request("DELETE", f"/{quote(name)}")

    def define_tags(self, name: str, definitions: list[dict]) -> None:
        self._request("POST", f"/{quote(name)}/tags", json=definitions)

    def newest(self, name: str, tag_names: list[str]) -> datetime | None:
        """Timestamp of the newest stored point across the tags, if any."""
        body = self._request(
            "GET", f"/{quote(name)}/data", params=[("tagname", tag) for tag in tag_names]
        )
        newest = None
        for entry in (body or {}).get("tl", []):
            for point in entry.get("d", []):
                if point.get("q") == 192 or point.get("v") is not None:
                    at = datetime.fromisoformat(point["t"].replace("Z", "+00:00"))
                    newest = at if newest is None or at > newest else newest
        return newest

    def write(self, name: str, points: list[Point], batch: int = 2000) -> int:
        """Write points in time order; fail loudly if the Historian drops any.

        Each request carries one tag only. Requests that mixed many tags, several
        sharing exact timestamps, lost some readings while reporting them as accepted;
        one tag per request did not.
        """
        by_tag: dict[str, list[Point]] = {}
        for point in points:
            by_tag.setdefault(point.tag, []).append(point)
        written = 0
        for tag, series in by_tag.items():
            for i in range(0, len(series), batch):
                chunk = series[i : i + batch]
                body = {tag: [{"t": _iso(p.at), "v": p.value, "q": p.quality} for p in chunk]}
                result = self._request("POST", f"/{quote(name)}/data", json=body) or {}
                dropped = result.get("r", {})
                if any(dropped.get(key) for key in ("cs", "pp", "lda")):
                    raise HistorianError(
                        f"The Historian dropped points for {tag}: {dropped}. Use a fresh dataset (--reset)."
                    )
                written += result.get("a", len(chunk))
        return written
