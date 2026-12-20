"""Exercise Harbor cleanup against the public board and cancellation routes."""

import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from urllib.parse import urlsplit

import pytest

import run_opencorvus_automationbench as runner


@pytest.mark.parametrize(
    ("status", "start", "expected"),
    [
        ("inactive", 1, "already_stopped"),
        ("inactive", 3, "already_inactive"),
        ("running", 3, "acknowledged"),
    ],
)
def test_admitted_task_cleanup(tmp_path, monkeypatch, status, start, expected):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            assert urlsplit(self.path).path == "/task/task-1/board"
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({
                "task": {"id": "task-1", "status": status},
                "executionProjection": {
                    "taskID": "task-1",
                    "occurrences": [{"preparedAt": start}],
                    "stopBoundaries": [{"eventID": "stop", "settledAt": 2}],
                },
            }).encode())

        def do_POST(self):
            assert urlsplit(self.path).path == "/task/task-1/cancel"
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"status":"stopped","settledEventID":"new-stop"}')

    monkeypatch.setattr(runner, "LOGS", tmp_path)
    monkeypatch.setattr(runner, "ENTRYPOINT", "task")
    monkeypatch.delenv("OPENCORVUS_SERVER_PASSWORD", raising=False)
    (tmp_path / "task-create-response.json").write_text('{"task_id":"task-1"}')
    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        monkeypatch.setattr(runner, "SERVER", f"http://127.0.0.1:{server.server_port}")
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            receipt = runner.cancel_admitted_execution()
        finally:
            server.shutdown()
            thread.join()
    assert receipt["request_status"] == "acknowledged"
    action = receipt["actions"][-1]
    assert action["status"] == expected
    if status == "running":
        assert action["response"]["settledEventID"] == "new-stop"
    elif start == 1:
        assert action["stop_boundary"]["eventID"] == "stop"
