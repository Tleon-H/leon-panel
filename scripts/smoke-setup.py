"""Check enrollment and the ARM64 monitor using a disposable loopback instance."""
import http.client
import json
import secrets
import sys


def post(path, payload, token=""):
    conn = http.client.HTTPConnection("127.0.0.1", 13099, timeout=20)
    try:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["token"] = token
        conn.request("POST", "/api/" + path, json.dumps(payload), headers)
        response = conn.getresponse()
        assert response.status == 200
        return json.load(response)
    finally:
        conn.close()


code = sys.stdin.readline().strip()
assert len(code) == 43
credentials = {"username": "admin@leon.local", "password": code}
before = post("login", credentials)
assert before["code"] == 1008 and "data" not in before
login = post("login", {**credentials, "newPassword": secrets.token_urlsafe(32)})
assert login["code"] == 0 and login["data"]["token"]
memory = post("system/monitor/getMemonyState", {}, login["data"]["token"])
assert memory["code"] == 0 and memory["data"]["total"] > 0
assert 0 <= memory["data"]["usedPercent"] <= 100
