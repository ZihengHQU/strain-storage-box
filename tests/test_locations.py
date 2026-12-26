"""Exercise the local HTTP API against a temporary database, including legacy upgrades."""
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

import app


POS = {"layer": "upper", "rack": 1, "row": 3, "column": 2, "depth": 2}
CUSTOM = {"columns": 8, "upper": [3, 0], "lower": [0, 15]}


class QuietHandler(app.StrainBoxHandler):
    def log_message(self, *args):
        pass


class LocationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name)
        settings = patch.multiple(app, DATA_DIR=path, DB_PATH=path / "test.db")
        settings.start()
        self.addCleanup(settings.stop)
        app.init_db()
        server = app.StrainBoxServer(("127.0.0.1", 0), QuietHandler)
        self.address = server.server_address
        thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

    def api(self, method, path, data=None, status=200):
        with closing(HTTPConnection(*self.address, timeout=10)) as client:
            body = None if data is None else json.dumps(data)
            client.request(method, "/api/" + path, body, {"Content-Type": "application/json"})
            response = client.getresponse()
            result = json.loads(response.read())
            if status is None:
                return response.status, result
            self.assertEqual(response.status, status, result)
            return result

    def create(self, name, location=None):
        data = {"name": name, "location": location}
        return self.api("POST", "boxes", data, 201)["box"]

    def test_legacy_db_and_repeated_startup(self):
        # Simulate an old database by keeping just the original two tables.
        with closing(sqlite3.connect(app.DB_PATH)) as conn, conn:
            conn.executescript("""
                DROP VIEW located_boxes;
                DROP TABLE freezer_layout;
                DROP TABLE box_locations;
                INSERT INTO boxes VALUES ('old', '原盒', '原备注', 't1', 't2');
                INSERT INTO slots VALUES ('old', 81, '记录', '', '', '', 't2');
            """)
        app.init_db()
        old = self.api("GET", "boxes/old")["box"]
        self.assertIsNone(old["location"])
        self.assertEqual(old["slots"][0]["slot"], 81)
        self.api("PUT", "layout", CUSTOM)
        self.api("PATCH", "boxes/old", {"location": POS, "previousLocation": None})
        app.init_db()
        result = self.api("GET", "boxes")
        self.assertEqual(result["layout"], CUSTOM)
        self.assertEqual(result["boxes"][0]["location"], POS)
        updated = self.api("GET", "boxes/old")["box"]
        for key in ("name", "note", "createdAt", "slots"):
            self.assertEqual(updated[key], old[key])

    def test_move_clear_delete_and_reuse(self):
        path = "boxes/" + self.create("甲", POS)["id"]
        renamed = self.api("PATCH", path, {"name": "甲2", "note": "保留"})["box"]
        self.assertEqual(renamed["location"], POS)
        self.api("PUT", path + "/slots/7", {"strainName": "记录"})
        another = dict(POS, layer="lower", rack=2, row=1, depth=4)
        self.create("乙", another)
        err = self.api("PATCH", path, {"location": another, "name": "失败"}, 409)
        self.assertEqual(err["error"]["code"], "location_occupied")
        self.assertEqual(self.api("GET", path)["box"]["name"], "甲2")
        dest = dict(POS, depth=1)
        moved = self.api("PATCH", path, {"location": dest, "previousLocation": POS})["box"]
        self.assertEqual(moved["location"], dest)
        self.assertEqual(moved["note"], "保留")
        self.assertEqual(moved["slots"][0]["slot"], 7)
        self.create("丙", POS)
        err = self.api("PATCH", path, {"location": None, "previousLocation": POS}, 409)
        self.assertEqual(err["error"]["code"], "location_changed")
        self.assertEqual(self.api("GET", path)["box"]["location"], dest)
        cleared = self.api("PATCH", path, {"location": None})["box"]
        self.assertIsNone(cleared["location"])
        self.assertEqual(cleared["slots"], moved["slots"])
        deleted = self.create("丁", dest)
        self.api("DELETE", "boxes/" + deleted["id"])
        self.create("戊", dest)

    def test_layout_validation_and_conflicts(self):
        for field, invalid in (("columns", 0), ("columns", 9), ("columns", True),
                               ("lower", [0, 0]), ("upper", [1]), ("upper", [None, 4]),
                               ("upper", [1.5, 3]), ("lower", [16, 2]), ("lower", [-1, 2])):
            with self.subTest(field=field, invalid=invalid):
                self.api("PUT", "layout", {**CUSTOM, field: invalid}, 400)
        self.api("PUT", "layout", CUSTOM)
        for loc in ([], {}, "U1-B03-2", dict(POS, rack=2), dict(POS, row=4),
                    dict(POS, column=0), dict(POS, column=9), dict(POS, layer="middle"),
                    dict(POS, depth=True), dict(POS, depth=0), dict(POS, depth=5)):
            with self.subTest(loc=loc):
                self.api("POST", "boxes", {"name": "无效", "location": loc}, 400)
        self.assertEqual(self.api("GET", "boxes")["boxes"], [])
        edge = dict(POS, layer="lower", rack=2, row=15, column=8, depth=4)
        self.create("边界", edge)
        for smaller in (dict(CUSTOM, columns=7), dict(CUSTOM, lower=[0, 14])):
            err = self.api("PUT", "layout", smaller, 409)
            self.assertEqual(err["error"]["code"], "layout_occupied")
            self.assertIn("L2-H15-4", err["error"]["message"])
            self.assertEqual(self.api("GET", "boxes")["layout"], CUSTOM)

    def test_concurrent_claim(self):
        barrier = threading.Barrier(2)

        def claim(name):
            barrier.wait(timeout=5)
            return self.api("POST", "boxes", {"name": name, "location": POS}, None)

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = sorted(pool.map(claim, ["甲", "乙"]), key=lambda item: item[0])
        self.assertEqual([status for status, _ in responses], [201, 409])
        self.assertEqual(responses[1][1]["error"]["code"], "location_occupied")
        self.assertEqual(len(self.api("GET", "boxes")["boxes"]), 1)

    def test_layout_and_location_updates_serialize(self):
        path = "boxes/" + self.create("甲")["id"]
        barrier = threading.Barrier(2)

        def edit(method, endpoint, payload):
            barrier.wait(timeout=5)
            return self.api(method, endpoint, payload, None)

        with ThreadPoolExecutor(max_workers=2) as pool:
            shrink = pool.submit(edit, "PUT", "layout", dict(CUSTOM, columns=1))
            place = pool.submit(edit, "PATCH", path, {"location": POS, "previousLocation": None})
        final = self.api("GET", "boxes")
        if shrink.result()[0] == 200:
            self.assertEqual(place.result()[0], 400)
            self.assertIsNone(final["boxes"][0]["location"])
            self.assertEqual(final["layout"]["columns"], 1)
        else:
            self.assertEqual(shrink.result()[0], 409)
            self.assertEqual(place.result()[0], 200)
            self.assertEqual(final["boxes"][0]["location"], POS)
            self.assertGreaterEqual(final["layout"]["columns"], POS["column"])

    def test_search_including_empty_boxes_and_strain_transfers(self):
        box = self.create("甲", POS)
        inner = self.create("空盒", dict(POS, depth=4))
        outer = self.create("外盒", dict(POS, depth=1))
        loose = self.create("未入库")
        source = "boxes/" + box["id"] + "/slots/6"
        self.api("PUT", source, {"strainName": "示例"})

        def search(q, **kwargs):
            return self.api("GET", "search?" + urlencode(dict(q=q, **kwargs)))

        for q in ("u1-b03-2", "上层 上架 第3排 B列 外起第2盒", "上层上架第3排B列外起第2盒", "甲"):
            response = search(q)
            self.assertEqual(response["matchedBoxes"][0]["id"], box["id"])
            self.assertEqual(response["results"][0]["location"], POS)
        for q, expected in (("最内侧", inner), ("空盒", inner), ("最外侧", outer), ("未定位", loose),
                            ("上层 · 上架 · 第3排 B列 · 外起第4盒（最内侧）", inner)):
            response = search(q)
            self.assertEqual([b["id"] for b in response["matchedBoxes"]], [expected["id"]])
            self.assertEqual(response["total"], 0)
        self.assertEqual(search("上层", boxId=loose["id"])["matchedBoxes"], [])
        self.assertEqual(search("2")["total"], 0)
        self.assertEqual(search("6")["total"], 1)
        self.assertEqual(search("")["results"][0]["location"], POS)
        self.assertEqual(self.api("GET", "strains")["items"][0]["location"], POS)
        self.api("POST", source + "/transfer", {"targetBoxId": inner["id"], "targetSlot": 2, "mode": "move"})
        self.assertEqual(search("示例")["results"][0]["location"], inner["location"])
        cleared = self.api("DELETE", "boxes/" + inner["id"] + "/slots/2")
        self.assertEqual(cleared["box"]["location"], inner["location"])
        self.assertEqual(cleared["stats"]["strains"], 0)

    def test_backup_round_trip_rejected_import_and_legacy_restore(self):
        self.api("PUT", "layout", CUSTOM)
        box = self.create("甲", POS)
        self.create("乙")
        self.api("PUT", "boxes/" + box["id"] + "/slots/1", {"strainName": "示例"})
        backup = self.api("GET", "export")
        self.assertEqual(backup["version"], 2)
        self.api("DELETE", "boxes/" + box["id"])
        self.api("PUT", "layout", {"columns": 1, "upper": [1, 0], "lower": [1, 0]})
        restored = self.api("POST", "import", {"data": backup})
        self.assertEqual(restored["layout"], CUSTOM)
        self.assertEqual(self.api("GET", "export")["boxes"], backup["boxes"])
        for loc in (POS, dict(POS, row=4)):
            invalid = [backup["boxes"][0], dict(backup["boxes"][1], location=loc)]
            self.api("POST", "import", dict(backup, boxes=invalid), 400)
            self.assertEqual(self.api("GET", "export")["boxes"], backup["boxes"])
        old_box = dict(backup["boxes"][0])
        old_box.pop("location")
        old = self.api("POST", "import", {"version": 1, "boxes": [old_box]})
        self.assertEqual(old["layout"], CUSTOM)
        self.assertIsNone(old["boxes"][0]["location"])
        self.assertEqual(old["stats"]["strains"], 1)


if __name__ == "__main__":
    unittest.main()
