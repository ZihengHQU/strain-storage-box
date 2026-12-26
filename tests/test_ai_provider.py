"""All requests use a loopback stub and a throwaway settings directory."""
import json
import os
import tempfile
import threading
import time
import unittest
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import MagicMock, patch

import ai_provider as ai


KEY = "simulated-test-key"


class Qwen4Tests(unittest.TestCase):
    preset = {"provider": "qwen4", "model": "qwen4:35b-a3b", "baseUrl": "http://127.0.0.1:8081/v1"}
    weights = r"D:\local models\main.gguf"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.file = self.path / "ai-settings.json"
        self.calls = []
        self.show = {"modelfile": f'# generated\nFROM "{self.weights}"\nFROM D:\\projector.gguf'}
        self.models = {"data": [{"id": "d:/local models/main.gguf"}]}
        reply = {"message": {"content": '{"slot":17}'}}
        self.routes = {(11434, "/api/show"): self.show, (8081, "/v1/models"): self.models,
                       (8081, "/v1/chat/completions"): {"choices": [reply]}, (11434, "/api/chat"): reply}
        for kind, callback in (("HTTPConnection", self.connect), ("HTTPSConnection", AssertionError("unexpected HTTPS"))):
            mock = patch.object(ai.http.client, kind, side_effect=callback)
            mock.start()
            self.addCleanup(mock.stop)

    def connect(self, host, port, timeout):
        self.assertEqual(host, "127.0.0.1")
        self.assertIn(port, (8081, 11434))
        conn = MagicMock()

        def request(method, path, body=None, headers=None):
            self.assertNotIn("Authorization", headers)
            self.calls.append((port, path, json.loads(body) if body else None, conn))
            reply = self.routes[port, path]
            if isinstance(reply, Exception):
                raise reply
            response = conn.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = json.dumps(reply).encode()

        conn.request.side_effect = request
        return conn

    def test_fixed_config_no_credentials_no_calls_on_save(self):
        self.assertEqual(ai.public_config(self.path)["provider"], "offline")
        for extra in ({"apiKey": KEY}, {"apiKey": KEY, "clearKey": True}, {"model": "qwen4:cloud"},
                      {"baseUrl": "http://127.0.0.1:11434"}, {"baseUrl": "https://example.invalid"}):
            with self.subTest(extra=extra), self.assertRaises(ai.ProviderError):
                ai.save_config(self.path, {**self.preset, **extra})
        result = ai.save_config(self.path, {**self.preset, "apiKey": "", "modelFingerprint": "a" * 64})
        self.assertEqual(result, {**self.preset, "hasKey": False})
        self.assertEqual(ai.public_config(self.path), result)
        self.assertEqual(json.loads(self.file.read_bytes()), self.preset)
        with self.assertRaisesRegex(ai.ProviderError, "重新打开"):
            ai.parse_query(self.path, "查询", expected_service=("llamacpp", self.preset["baseUrl"], "other"))
        self.assertFalse(self.calls)

    def test_prefer_verified_weights_and_reuse_private_fingerprint(self):
        ai.save_config(self.path, self.preset)
        selection = tuple(self.preset[k] for k in ("provider", "baseUrl", "model"))
        self.assertEqual(ai.parse_query(self.path, "示例", expected_service=selection)["slot"], 17)
        self.assertEqual([c[1] for c in self.calls], ["/api/show", "/v1/models", "/v1/chat/completions"])
        self.assertEqual(self.calls[0][2], {"model": self.preset["model"]})
        self.assertIs(self.calls[1][3], self.calls[2][3])
        self.assertEqual(self.calls[2][2]["model"], self.models["data"][0]["id"])
        self.assertEqual(self.calls[2][2]["messages"][1]["content"], "示例")
        self.assertNotIn("main.gguf", self.file.read_text())
        self.assertEqual(ai.public_config(self.path), {**self.preset, "hasKey": False})
        self.routes[11434, "/api/show"] = ConnectionRefusedError()
        self.assertEqual(ai.test_connection(self.path), {"ok": True})
        self.models["data"] = [{"id": "D:/other/main.gguf"}]
        self.calls.clear()
        with self.assertRaises(ai.ProviderError):
            ai.parse_query(self.path, "示例")
        self.assertEqual([c[1] for c in self.calls], ["/api/show", "/v1/models"])

    def test_ollama_fallback_for_unavailable_or_unrelated_model(self):
        ai.save_config(self.path, self.preset)
        for models in (ConnectionRefusedError(), {"data": [{"id": r"D:\projector.gguf"}]},
                       {"data": [{"id": self.weights}, {"id": "other"}]}, {"data": [{"id": "main.gguf"}]}):
            self.calls.clear()
            self.routes[8081, "/v1/models"] = models
            self.assertEqual(ai.test_connection(self.path), {"ok": True})
            self.assertEqual([c[1] for c in self.calls], ["/api/show", "/v1/models", "/api/chat"])
            self.assertIs(self.calls[0][3], self.calls[2][3])
            self.assertEqual(self.calls[-1][2]["model"], self.preset["model"])
            self.assertFalse(self.calls[-1][2]["think"])

    def test_never_infer_when_primary_source_cannot_be_verified(self):
        ai.save_config(self.path, self.preset)
        for invalid in (ConnectionRefusedError(), {"modelfile": "FROM model:cloud"},
                        {"modelfile": "FROM other.gguf\nFROM " + self.weights},
                        {**self.show, "name": "other"}, {**self.show, "remote_host": "cloud.example"}):
            self.calls.clear()
            self.routes[11434, "/api/show"] = invalid
            with self.assertRaises(ai.ProviderError) as error:
                ai.test_connection(self.path)
            self.assertNotIn("main.gguf", str(error.exception))
            self.assertEqual([c[1] for c in self.calls], ["/api/show"])

    def test_verified_endpoint_failure_does_not_start_a_second_inference(self):
        ai.save_config(self.path, self.preset)
        self.routes[8081, "/v1/chat/completions"] = TimeoutError(self.weights)
        with self.assertRaisesRegex(ai.ProviderError, "超时"):
            ai.test_connection(self.path)
        self.assertEqual([c[1] for c in self.calls], ["/api/show", "/v1/models", "/v1/chat/completions"])


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append((self.path, self.headers.get("Authorization"), body))
        self.send_response(self.server.status)
        if self.server.status == 302:
            self.send_header("Location", "/redirected")
        self.end_headers()
        time.sleep(self.server.delay)
        try:
            self.wfile.write(self.server.result)
        except OSError:
            pass


class ProviderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.file = self.path / "ai-settings.json"
        self.addCleanup(ai._SESSION_KEYS.pop, self.file, None)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        self.server.requests = []
        self.server.status, self.server.delay = 200, 0
        self.reply({"slot": 17})
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.url = "http://127.0.0.1:%d/v1" % self.server.server_port
        self.payload = {"provider": "ollama", "model": "test-model", "baseUrl": self.url}

    def save(self, **changes):
        return ai.save_config(self.path, {**self.payload, **changes})

    def reply(self, fields, fenced=False):
        content = json.dumps(fields, ensure_ascii=False)
        if fenced:
            content = "\x60\x60\x60json\n" + content + "\n\x60\x60\x60"
        self.server.result = json.dumps({"choices": [{"message": {"content": content}}]}).encode()

    def test_default_and_offline_reset(self):
        default = {"provider": "offline", "baseUrl": "", "model": "", "hasKey": False}
        self.assertEqual(ai.public_config(self.path), default)
        self.assertFalse(self.file.exists())
        self.save(apiKey=KEY)
        self.assertEqual(ai.save_config(self.path, {"provider": "offline"}), default)
        self.assertEqual(ai.public_config(self.path), default)
        self.assertNotIn("protectedKey", self.file.read_text())
        with self.assertRaises(ai.ProviderError):
            ai.test_connection(self.path)
        self.assertEqual(self.server.requests, [])

    def test_request_scope_and_connection_probe(self):
        (self.path / "other.txt").write_text("private-note")
        self.save(provider="lmstudio", baseUrl=self.url + "/chat/completions/")
        self.assertEqual(ai.test_connection(self.path), {"ok": True})
        self.assertEqual(self.server.requests[0][2]["messages"][1]["content"], "查询第17格的记录")
        fields = {"terms": ["测试盒"], "aliases": ["样本盒"], "slot": 1,
                  "dateFrom": "2026-12-01", "dateTo": "2026-12-31"}
        self.reply(fields, fenced=True)
        self.assertEqual(ai.parse_query(self.path, "查测试盒第1格"), fields)
        path, auth, body = self.server.requests[-1]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertIsNone(auth)
        self.assertEqual(set(body), {"model", "messages", "stream", "max_tokens"})
        self.assertEqual(len(body["messages"]), 2)
        self.assertIn(date.today().isoformat(), body["messages"][0]["content"])
        self.assertEqual(body["messages"][1], {"role": "user", "content": "查测试盒第1格"})
        self.assertNotIn("private-note", str(body))
        self.assertNotIn("查询第17格", str(body))

    def test_ollama_native_short_query(self):
        self.save(baseUrl=self.url[:-3])
        self.server.result = json.dumps({"message": {"content": '{"slot":17}'}}).encode()
        result = ai.parse_query(self.path, "第17格")
        self.assertEqual(result["slot"], 17)
        path, auth, body = self.server.requests[-1]
        self.assertEqual(path, "/api/chat")
        self.assertIsNone(auth)
        self.assertEqual(body["format"], "json")
        self.assertFalse(body["think"])
        self.assertEqual(body["options"]["num_ctx"], 4096)
        self.assertEqual(body["messages"][1]["content"], "第17格")

    def test_llama_cpp_restricts_response_fields(self):
        self.save(provider="llamacpp")
        ai.test_connection(self.path)
        path, auth, body = self.server.requests[-1]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertFalse(body["chat_template_kwargs"]["enable_thinking"])
        schema = body["response_format"]["json_schema"]["schema"]
        self.assertEqual(set(schema["required"]), {"terms", "aliases", "dateFrom", "dateTo", "slot"})
        self.assertFalse(schema["additionalProperties"])

    def test_secret_binding_and_clear(self):
        config = self.save(apiKey=KEY)
        self.assertEqual(config, {**self.payload, "hasKey": True})
        self.assertEqual(ai.public_config(self.path), config)
        self.assertNotIn(KEY, self.file.read_text())
        if os.name != "nt":
            self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertTrue(self.save(model="new", apiKey="")["hasKey"])
        ai.test_connection(self.path)
        self.assertEqual(self.server.requests[-1][:2], ("/v1/chat/completions", "Bearer " + KEY))
        for changes in ({"baseUrl": self.url + "/other"}, {"provider": "custom"}):
            with self.assertRaises(ai.ProviderError):
                self.save(**changes)
        self.assertFalse(self.save(clearKey=True, baseUrl=self.url + "/other")["hasKey"])
        ai.test_connection(self.path)
        self.assertEqual(self.server.requests[-1][:2], ("/v1/other/chat/completions", None))

    def test_changed_file_cannot_forward_key(self):
        self.save(apiKey=KEY)
        data = json.loads(self.file.read_bytes())
        data["baseUrl"] += "/modified"
        self.file.write_text(json.dumps(data))
        with self.assertRaises(ai.ProviderError):
            ai.test_connection(self.path)
        self.assertEqual(self.server.requests, [])

    def test_expected_service_matches_provider_and_full_url(self):
        self.save(apiKey=KEY)
        model = self.payload["model"]
        for stale in (("custom", self.url, model), ("ollama", self.url + "/other", model),
                      ("ollama", self.url.replace("127.0.0.1", "localhost"), model),
                      ("ollama", self.url, model + ":cloud")):
            with self.subTest(stale=stale), self.assertRaisesRegex(ai.ProviderError, "重新打开"):
                ai.parse_query(self.path, "描述", expected_service=stale)
        self.assertEqual(self.server.requests, [])
        parsed = ai.parse_query(self.path, "描述", expected_service=("ollama", self.url, model))
        self.assertEqual(parsed["slot"], 17)
        self.assertEqual(len(self.server.requests), 1)

    def test_input_validation_and_presets(self):
        bad = ["http://example.test", "http://localhost.example.test", "http://127.0.0.1@host",
               "http://[::1]:99999", "https://host?token=anything", "file:///tmp",
               "https://host#fragment", "https://host\\@evil", "https://example.test\r\n"]
        for url in bad:
            with self.subTest(url=url), self.assertRaises(ai.ProviderError):
                self.save(provider="custom", baseUrl=url, apiKey=KEY)
        for provider in ("ollama", "lmstudio", "deepseek", "doubao", "bad"):
            with self.assertRaises(ai.ProviderError):
                self.save(provider=provider, baseUrl="https://example.test/v1", apiKey=KEY)
        for provider, url in (("deepseek", "https://api.deepseek.com"),
                              ("doubao", "https://ark.cn-beijing.volces.com/api/v3")):
            with self.assertRaises(ai.ProviderError):
                self.save(provider=provider, baseUrl=url, clearKey=True)
            self.assertTrue(self.save(provider=provider, baseUrl=url, apiKey=KEY)["hasKey"])
        self.save(provider="custom", baseUrl="http://[::1]:8080/v1", clearKey=True)
        self.assertEqual(self.server.requests, [])

    def test_bounded_output_and_bad_schema(self):
        self.save()
        self.reply({"terms": ["a", "a", "  "], "aliases": [str(i) for i in range(30)]})
        result = ai.parse_query(self.path, "查编号")
        self.assertEqual(result, {"terms": ["a"], "aliases": [str(i) for i in range(12)],
                                  "slot": None, "dateFrom": "", "dateTo": ""})
        for bad in ({"slot": True}, {"slot": 82}, {"terms": "x"}, {"terms": ["x", {}]},
                    {"dateTo": "2025-02-29"}, {"dateFrom": "2026-12-31", "dateTo": "2026-01-01"},
                    {"action": "delete"}, {"terms": [], "instructions": "ignored"}):
            self.reply(bad)
            with self.subTest(bad=bad), self.assertRaises(ai.ProviderError):
                ai.parse_query(self.path, "任意检索")

    def test_errors_never_return_upstream_text_or_follow_redirects(self):
        self.save(apiKey=KEY)
        self.server.result = ("secret-body-" + KEY).encode()
        for status in (302, 401, 429, 500, 200):
            self.server.status = status
            with self.assertRaises(ai.ProviderError) as caught:
                ai.test_connection(self.path)
            self.assertNotIn(KEY, str(caught.exception))
            self.assertNotIn("secret-body", str(caught.exception))
        self.assertEqual(len(self.server.requests), 5)
        self.server.result = b" " * (ai._MAX_RESPONSE + 1)
        with self.assertRaisesRegex(ai.ProviderError, "过大"):
            ai.test_connection(self.path)
        self.server.delay = 0.15
        with patch.object(ai, "_LOCAL_TIMEOUT", 0.03), self.assertRaisesRegex(ai.ProviderError, "超时"):
            ai.test_connection(self.path)

    def test_model_discovery_uses_only_default_ports_and_no_key(self):
        self.save(apiKey=KEY)
        data = [{"id": "demo:cloud", "owner": "private"}, {"id": "demo"}, {"id": "demo"},
                {"id": ""}, {"id": 7}, {"id": "x\ny"}, {"id": "x" * 257}, None]
        for provider, port in (("ollama", 11434), ("lmstudio", 1234), ("llamacpp", 8081)):
            with patch.object(ai.http.client, "HTTPConnection") as constructor:
                conn = constructor.return_value
                response = conn.getresponse.return_value.__enter__.return_value
                response.status = 200
                response.read.return_value = json.dumps({"data": data}).encode()
                self.assertEqual(ai.list_local_models(provider), {"models": ["demo:cloud", "demo"]})
                constructor.assert_called_once_with("127.0.0.1", port, timeout=3)
                conn.request.assert_called_once_with("GET", "/v1/models", headers={"Accept": "application/json"})
                response.read.assert_called_once_with(ai._MAX_RESPONSE + 1)
                conn.close.assert_called_once()

    def test_model_discovery_failures_do_not_redirect_or_expose_response(self):
        with patch.object(ai.http.client, "HTTPConnection") as constructor:
            for provider in ([], None, "custom", "deepseek", "http://localhost", "ollama:1234"):
                with self.assertRaises(ai.ProviderError):
                    ai.list_local_models(provider)
            constructor.assert_not_called()
            conn = constructor.return_value
            response = conn.getresponse.return_value.__enter__.return_value
            for status, body in ((302, b""), (500, b""), (200, KEY.encode()),
                                 (200, b'{"data":{}}'), (200, b"x" * (ai._MAX_RESPONSE + 1))):
                response.status = status
                response.read.return_value = body
                with self.assertRaises(ai.ProviderError) as caught:
                    ai.list_local_models("ollama")
                self.assertNotIn(KEY, str(caught.exception))
            self.assertEqual(conn.request.call_count, 5)
            response.read.side_effect = TimeoutError(KEY)
            with self.assertRaisesRegex(ai.ProviderError, "超时"):
                ai.list_local_models("lmstudio")

    def test_inference_timeout_per_provider(self):
        for provider, timeout in (("ollama", 90), ("lmstudio", 90), ("custom", 25), ("deepseek", 25), ("doubao", 25)):
            cloud = provider in ai._CLOUD
            config = {**self.payload, "provider": provider}
            if cloud:
                config["baseUrl"] = "https://" + ai._CLOUD[provider]
            cls = "HTTPSConnection" if cloud else "HTTPConnection"
            with patch.object(ai.http.client, cls) as constructor:
                constructor.return_value.request.side_effect = TimeoutError()
                with self.assertRaisesRegex(ai.ProviderError, "超时"):
                    ai._request(config, "", "测试")
                self.assertEqual(constructor.call_args.kwargs["timeout"], timeout)

    def test_atomic_save_keeps_old_file_on_failure(self):
        old = self.save(apiKey=KEY)
        with patch.object(os, "replace", side_effect=OSError(KEY)):
            with self.assertRaises(ai.ProviderError) as caught:
                self.save(apiKey="new-dummy-key")
        self.assertNotIn(KEY, str(caught.exception))
        self.assertEqual(list(self.path.iterdir()), [self.file])
        self.assertEqual(ai.public_config(self.path), old)
        ai.test_connection(self.path)
        self.assertEqual(self.server.requests[-1][1], "Bearer " + KEY)


if __name__ == "__main__":
    unittest.main()
