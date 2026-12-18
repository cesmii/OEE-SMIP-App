"""Backfill and live against a fake Historian that behaves like Timebase's REST API."""

import json
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

import pytest

from oee_simulator.__main__ import main


class FakeHistorian:
    def __init__(self):
        self.datasets: dict[str, dict] = {}
        self.late = 0
        self.tokens: list[str] = []

    def handler(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, body=None):
                data = b"" if body is None else json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _body(self):
                return json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"null")

            def do_POST(self):
                url = urlparse(self.path)
                if url.path == "/auth/token":
                    fake.tokens.append(self.rfile.read(int(self.headers["content-length"])).decode())
                    return self._send(200, {"access_token": "t0k", "expires_in": 3600})
                assert self.headers.get("authorization") == "Bearer t0k"
                parts = [unquote(p) for p in url.path.split("/")[3:]]
                body = self._body()
                if parts == []:
                    fake.datasets[body["n"]] = {"tags": {}, "data": {}}
                    return self._send(200, {})
                dataset = fake.datasets[parts[0]]
                if parts[1:] == ["tags"]:
                    for tag in body:
                        dataset["tags"][tag["n"]] = tag
                    return self._send(200, {})
                if parts[1:] == ["data"]:
                    accepted = 0
                    for tag, points in body.items():
                        series = dataset["data"].setdefault(tag, [])
                        for point in points:
                            # Timebase flags anything behind the newest stored point as late (193).
                            if series and point["t"] <= series[-1]["t"]:
                                fake.late += 1
                                point = {**point, "q": 193}
                            series.append(point)
                            accepted += 1
                    return self._send(200, {"a": accepted, "r": {"cs": 0, "pp": 0, "lda": 0}})
                return self._send(404)

            def do_GET(self):
                url = urlparse(self.path)
                parts = [unquote(p) for p in url.path.split("/")[3:]]
                if parts[0] not in fake.datasets:
                    return self._send(404, {"error": "no dataset"})
                if len(parts) == 1:
                    return self._send(200, {"n": parts[0]})
                names = parse_qs(url.query).get("tagname", [])
                data = fake.datasets[parts[0]]["data"]
                return self._send(200, {"tl": [{"t": {"n": n}, "d": data.get(n, [])[-1:]} for n in names]})

            def do_DELETE(self):
                fake.datasets.pop(unquote(urlparse(self.path).path.split("/")[3]), None)
                return self._send(200)

        return Handler


@pytest.fixture
def fake(monkeypatch):
    historian = FakeHistorian()
    server = ThreadingHTTPServer(("127.0.0.1", 0), historian.handler())
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("OEE_SIM_CLIENT_SECRET", "s3cret")
    historian.url = f"http://127.0.0.1:{server.server_address[1]}"
    yield historian
    server.shutdown()


def run(fake, *args):
    main(["--historian", fake.url, "--pulse", fake.url, *args])


def test_backfill_then_live_writes_every_tag_in_order_with_no_late_points(fake):
    run(fake, "backfill", "--days", "2")
    data = fake.datasets["OEEReference"]["data"]
    assert set(data) == {f"Line{i}.{t}" for i in (1, 2, 3) for t in ("State", "TotalCount", "RejectCount")}
    assert fake.datasets["OEEReference"]["tags"]["Line1.State"]["u"]["20"] == "Running"
    assert "client_id=OEE+Simulator" in fake.tokens[0] and "client_secret=s3cret" in fake.tokens[0]
    before = sum(len(series) for series in data.values())

    later = (datetime.now(timezone.utc) + timedelta(hours=3)).isoformat()
    run(fake, "live", "--until", later)
    assert sum(len(series) for series in data.values()) > before
    assert fake.late == 0
    for series in data.values():
        stamps = [point["t"] for point in series]
        assert stamps == sorted(stamps) and len(stamps) == len(set(stamps))


def test_backfill_will_not_write_old_history_into_an_existing_dataset(fake):
    run(fake, "backfill", "--days", "1")
    with pytest.raises(SystemExit, match="already exists"):
        run(fake, "backfill", "--days", "1")
    run(fake, "backfill", "--days", "1", "--reset")
    assert fake.late == 0


def test_live_needs_a_backfill_first(fake):
    run(fake, "backfill", "--days", "1")
    fake.datasets["OEEReference"]["data"].clear()
    with pytest.raises(SystemExit, match="Run 'backfill' first"):
        run(fake, "live", "--until", datetime.now(timezone.utc).isoformat())
