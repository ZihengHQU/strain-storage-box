"""AI API integration tests using only loopback HTTP, temporary data and mocked models."""
import json
import tempfile
import threading
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

import app


CONFIG = {"provider": "ollama", "model": "test-model", "baseUrl": "http://127.0.0.1:11434/v1"}


class Handler(app.StrainBoxHandler):
    def setup(self):
        super().setup()
        if self.server.simulate_lan:
            self.client_address = ("192.0.2.10", self.client_address[1])

    def log_message(self, *args):
        pass


class AssistedSearchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        data_dir = Path(tmp.name)
        settings = patch.multiple(app, DATA_DIR=data_dir, DB_PATH=data_dir / "test.db")
        settings.start()
        self.addCleanup(settings.stop)
        model = patch.object(app.ai_provider, "_request", side_effect=AssertionError("Unexpected provider call"))
        self.request = model.start()
        self.addCleanup(model.stop)
        app.init_db()
        self.server = app.StrainBoxServer(("127.0.0.1", 0), Handler)
        self.server.simulate_lan = False
        self.base = "http://%s:%s" % self.server.server_address
        thread = threading.Thread(target=self.server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def api(self, method, path, data=None, status=200, headers=None):
        with closing(HTTPConnection(*self.server.server_address, timeout=5)) as conn:
            if headers is None:
                headers = {"Content-Type": "application/json; charset=UTF-8"}
            body = json.dumps(data) if data is not None else None
            conn.request(method, "/api/" + path, body, headers)
            response = conn.getresponse()
            if path.startswith("ai/"):
                self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            raw = response.read()
            self.assertEqual(status, response.status, raw)
            return json.loads(raw) if raw else {}

    def fill(self):
        primary = self.api("GET", "boxes")["freezers"][0]
        second = self.api("POST", "freezers", {"name": "备用冰箱", "layout": primary["layout"]}, 201)["freezer"]
        for i, freezer in enumerate([primary, second, None], 1):
            loc = {"freezerId": freezer["id"], "layer": 1, "rack": 1, "row": 3, "column": 2, "depth": 2} if freezer else None
            box = self.api("POST", "boxes", {"name": f"盒{i}", "location": loc}, 201)["box"]
            self.api("PUT", f"boxes/{box['id']}/slots/{i}", {"strainName": f"示例{i}", "notes": "仅本地数据"})
        return primary, second

    def test_origin_checks_and_json_required(self):
        header = {"Content-Type": "application/json"}
        same = {**header, "Origin": self.base, "Sec-Fetch-Site": "same-origin"}
        self.api("PUT", "ai/config", CONFIG, headers=same)
        self.api("GET", "ai/config")
        self.api("OPTIONS", "ai/test", status=204, headers=same)
        for extra in ({"Origin": "null"}, {"Origin": "http://example.invalid"}, {"Origin": self.base + "/"},
                      {"Host": "example.invalid", "Origin": "http://example.invalid"},
                      {"Host": "localhost:1"}, {"Sec-Fetch-Site": "cross-site"}):
            for method, path in (("GET", "ai/config"), ("PUT", "ai/config"), ("POST", "ai/search"),
                                 ("POST", "ai/test"), ("POST", "ai/models"), ("OPTIONS", "ai/config")):
                with self.subTest(headers=extra, path=path):
                    # The server rejects these headers before reading any request
                    # body. An unread body can reset the Windows loopback socket.
                    result = self.api(method, path, None, 403, {**header, **extra})
                    self.assertEqual(result["error"]["code"], "origin_denied")
        for headers in ({}, {"Content-Type": "text/plain"}):
            self.api("PUT", "ai/config", CONFIG, 415, headers)
            self.api("POST", "ai/test", {}, 415, headers)
            self.api("POST", "ai/models", {"provider": "ollama"}, 415, headers)
            self.api("POST", "ai/search", {"q": "示例"}, 415, headers)
        self.request.assert_not_called()

    def test_configuration_redaction_and_backup_boundary(self):
        self.assertEqual(self.api("GET", "ai/config")["provider"], "offline")
        saved = self.api("PUT", "ai/config", CONFIG)
        self.assertEqual(saved, {**CONFIG, "hasKey": False, "canConfigure": True})
        self.assertEqual(saved, self.api("GET", "ai/config"))
        with patch.object(app.ai_provider, "public_config",
                          return_value={**CONFIG, "hasKey": True, "apiKey": "secret", "protectedKey": "hidden"}):
            self.assertEqual(self.api("GET", "ai/config"), {**saved, "hasKey": True})
        backup = self.api("GET", "export")
        self.assertNotIn(CONFIG["model"], json.dumps(backup))
        self.assertNotIn(CONFIG["baseUrl"], json.dumps(backup))
        self.api("POST", "import", {**backup, "ai": {"provider": "offline"}})
        self.assertEqual(saved, self.api("GET", "ai/config"))
        self.request.assert_not_called()

    def test_lan_read_only_and_offline(self):
        self.fill()
        self.api("PUT", "ai/config", CONFIG)
        self.server.simulate_lan = True
        self.assertEqual(self.api("GET", "ai/config"),
                         {"provider": "ollama", "model": "test-model", "canConfigure": False})
        self.api("PUT", "ai/config", {"provider": "offline"}, 403)
        self.api("POST", "ai/test", {}, 403)
        with patch.object(app.ai_provider, "list_local_models") as discover:
            self.api("POST", "ai/models", {"provider": "ollama"}, 403)
            discover.assert_not_called()
        self.api("POST", "ai/search", {"q": "示例", "useModel": True}, 403)
        result = self.api("POST", "ai/search", {"q": "示例"})
        self.assertEqual(result["mode"], "offline")
        self.assertEqual(len(result["results"]), 3)
        self.request.assert_not_called()

    def test_model_list_is_local_post_only_and_rejects_overrides(self):
        with patch.object(app.ai_provider, "list_local_models", return_value={"models": ["demo:cloud"]}) as discover:
            self.api("GET", "ai/models", status=405)
            self.api("PUT", "ai/models", {"provider": "ollama"}, 405)
            self.api("POST", "ai/models", {}, 400)
            self.api("POST", "ai/models?port=1234", {"provider": "ollama"}, 400)
            for field in ("port", "host", "baseUrl", "url", "apiKey"):
                self.api("POST", "ai/models", {"provider": "ollama", field: "x"}, 400)
            discover.assert_not_called()
            result = self.api("POST", "ai/models", {"provider": "ollama"})
            self.assertEqual(result, {"models": ["demo:cloud"]})
            discover.assert_called_once_with("ollama")
        self.request.assert_not_called()

    def test_offline_scope_reasons_and_location_codes(self):
        first, second = self.fill()
        self.api("PUT", "ai/config", CONFIG)
        all_boxes = self.api("POST", "ai/search", {"q": "示例"})
        self.assertEqual(all_boxes["freezers"], [first, second])
        self.assertEqual(len(all_boxes["results"]), 3)
        self.assertEqual(all_boxes["mode"], "offline")
        result = self.api("POST", "ai/search", {"q": "示例", "freezerId": second["id"], "useModel": False})
        self.assertEqual(len(result["results"]), 1)
        match = result["results"][0]
        self.assertEqual(match["location"]["freezerId"], second["id"])
        self.assertIn("备用冰箱", match["address"])
        self.assertIn("U1-B03-2", match["address"])
        self.assertTrue(match["reasons"])
        by_name = self.api("GET", "search?" + urlencode({"q": first["name"]}))
        self.assertEqual([b["name"] for b in by_name["matchedBoxes"]], ["盒1"])
        self.request.assert_not_called()

    def test_model_opt_in_sends_only_query_and_falls_back(self):
        self.fill()
        self.api("PUT", "ai/config", CONFIG)
        self.request.side_effect = None
        self.request.return_value = json.dumps({"terms": ["示例"], "aliases": ["别名"], "slot": 2})
        self.assertEqual(self.api("POST", "ai/test", {}), {"ok": True})
        self.request.reset_mock()
        data = {"q": "检索示例", "useModel": True, **CONFIG}
        result = self.api("POST", "ai/search", data)
        self.assertEqual(result["mode"], "model")
        self.assertEqual(result["terms"], ["示例", "别名"])
        self.assertEqual(result["provider"], "ollama")
        self.assertEqual([r["slot"] for r in result["results"]], [2])
        self.request.assert_called_once()
        self.assertEqual(self.request.call_args.args[2], data["q"])
        self.assertNotIn("仅本地数据", str(self.request.call_args))
        self.request.return_value = json.dumps({"slot": 77})
        retried = self.api("POST", "ai/search", data)
        self.assertEqual(retried["mode"], "fallback")
        self.assertEqual(len(retried["results"]), 3)
        self.assertIn("原描述", retried["message"])
        for error in (app.ai_provider.ProviderError("连接超时。"), RuntimeError("secret")):
            self.request.side_effect = error
            fallback = self.api("POST", "ai/search", {**data, "q": "示例"})
            self.assertEqual(fallback["mode"], "fallback")
            self.assertEqual(len(fallback["results"]), 3)
            self.assertNotIn("secret", str(fallback))

    def test_missing_or_stale_service_stays_local(self):
        self.fill()
        saved = self.api("PUT", "ai/config", CONFIG)
        query = {"q": "示例", "useModel": True}
        selection = {field: saved[field] for field in ("provider", "baseUrl", "model")}
        for fields in ({}, {"provider": None, "baseUrl": None}, {"provider": saved["provider"]},
                       {"provider": saved["provider"], "baseUrl": saved["baseUrl"]},
                       {**selection, "model": []}, {**selection, "provider": "custom"}):
            with self.subTest(fields=fields):
                result = self.api("POST", "ai/search", {**query, **fields})
                self.assertEqual(result["mode"], "fallback")
                self.assertIn("重新打开", result["message"])
                self.assertEqual(len(result["results"]), 3)
        # A second tab can change the path or select a cloud model on the same origin.
        for change in ({"baseUrl": CONFIG["baseUrl"] + "/other"}, {"model": "test-model:cloud"}):
            self.api("PUT", "ai/config", {**CONFIG, **change})
            stale = self.api("POST", "ai/search", {**query, **selection})
            self.assertEqual(stale["mode"], "fallback")
            self.assertEqual(len(stale["results"]), 3)
        self.request.assert_not_called()

    def test_invalid_queries_and_thirty_result_limit(self):
        self.api("PUT", "ai/config", CONFIG)
        for payload in ({}, {"q": []}, {"q": "  "}, {"q": "检" * 501}, {"q": "示例", "useModel": 1},
                        {"q": "示例", "useModel": "true"}, {"q": "示例", "freezerId": []}):
            self.api("POST", "ai/search", payload, 400)
        self.api("POST", "ai/search", {"q": "示例", "freezerId": "missing", "useModel": True}, 404)
        slots = [{"slot": i, "strainName": f"示例{i}"} for i in range(1, 45)]
        self.api("POST", "import", {"version": 1, "boxes": [{"name": "盒", "slots": slots}]})
        self.assertEqual(len(self.api("POST", "ai/search", {"q": "示例"})["results"]), 30)
        self.request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
