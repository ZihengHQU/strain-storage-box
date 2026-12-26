"""Exercise the local HTTP API against a temporary database, including legacy upgrades."""
import json
import sqlite3
import tempfile
import threading
import unittest
from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

import app


POS = {"freezerId": "freezer_1", "layer": 1, "rack": 1, "row": 3, "column": 2, "depth": 2}
FIRST = "freezers/freezer_1"
LEGACY = {"columns": 8, "upper": [3, 0], "lower": [0, 15]}


def layout(columns=8, rows=15, depth=4):
    return {"layers": [
        {"name": "上层", "racks": [{"name": "上架", "rows": 3, "columns": columns, "depth": depth}]},
        {"name": "下层", "racks": [{"name": "主架", "rows": rows, "columns": columns, "depth": depth}]},
    ]}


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

    def add_freezer(self, name="2 号冰箱", config=None):
        data = {"name": name, "layout": config or layout()}
        return self.api("POST", "freezers", data, 201)["freezer"]

    def resize(self, config, revision=1, status=200):
        return self.api("PATCH", FIRST, {"revision": revision, "layout": config}, status)

    def test_legacy_db_and_repeated_startup(self):
        # Simulate an old database by keeping just the original two tables.
        with closing(sqlite3.connect(app.DB_PATH)) as conn, conn:
            conn.executescript("""
                DROP VIEW located_boxes;
                DROP TABLE box_locations;
                DROP TABLE freezers;
                INSERT INTO boxes VALUES ('old', '原盒', '原备注', 't1', 't2');
                INSERT INTO slots VALUES ('old', 81, '记录', '', '', '', 't2');
            """)
        app.init_db()
        old = self.api("GET", "boxes/old")["box"]
        self.assertIsNone(old["location"])
        self.assertEqual(old["slots"][0]["slot"], 81)
        self.resize(layout())
        self.api("PATCH", "boxes/old", {"location": POS, "previousLocation": None})
        app.init_db()
        result = self.api("GET", "boxes")
        self.assertEqual(result["freezers"][0]["layout"], layout())
        self.assertEqual(result["boxes"][0]["location"], POS)
        updated = self.api("GET", "boxes/old")["box"]
        for key in ("name", "note", "createdAt", "slots"):
            self.assertEqual(updated[key], old[key])

    def test_v2_database_migration_is_atomic_and_preserves_disabled_racks(self):
        with closing(sqlite3.connect(app.DB_PATH)) as conn, conn:
            conn.executescript("""
                DROP VIEW located_boxes;
                DROP TABLE box_locations;
                DROP TABLE freezers;
                CREATE TABLE freezer_layout (id INTEGER PRIMARY KEY, layout TEXT NOT NULL);
                CREATE TABLE box_locations (
                    box_id TEXT PRIMARY KEY REFERENCES boxes(id) ON DELETE CASCADE,
                    layer TEXT, rack INTEGER, row INTEGER, column INTEGER, depth INTEGER
                );
                CREATE VIEW located_boxes AS
                    SELECT b.*, b.rowid AS box_order, l.layer, l.rack, l.row, l.column, l.depth
                    FROM boxes b LEFT JOIN box_locations l ON b.id = l.box_id;
                INSERT INTO boxes VALUES ('old', '旧盒', '原备注', 't1', 't2');
                INSERT INTO slots VALUES ('old', 81, '记录', '', '', '', 't2');
                INSERT INTO box_locations VALUES ('old', 'lower', 1, 15, 8, 4);
            """)
            conn.execute("INSERT INTO freezer_layout VALUES (1, ?)", (json.dumps(LEGACY),))
        # An inconsistent v2 database must remain intact if the conversion fails.
        with self.assertRaises(app.ApiError):
            app.init_db()
        with closing(sqlite3.connect(app.DB_PATH)) as conn, conn:
            self.assertEqual(conn.execute("SELECT rack FROM located_boxes").fetchone()[0], 1)
            conn.execute("UPDATE box_locations SET rack = 2")
        app.init_db()
        app.init_db()
        result = self.api("GET", "boxes/old")
        self.assertEqual(result["box"]["location"], dict(POS, layer=2, row=15, column=8, depth=4))
        self.assertEqual(result["box"]["slots"][0]["slot"], 81)
        racks = result["freezers"][0]["layout"]["layers"][1]["racks"]
        self.assertEqual(racks, [{"name": "下架", "rows": 15, "columns": 8, "depth": 4}])

    def test_manage_freezers_move_across_and_delete_empty(self):
        first = self.api("GET", "boxes")["freezers"][0]
        self.assertEqual(first["name"], "1 号冰箱")
        self.assertEqual([r["rows"] for layer in first["layout"]["layers"] for r in layer["racks"]], [4, 5, 5, 4])
        err = self.api("DELETE", FIRST + "?revision=1", status=409)
        self.assertEqual(err["error"]["code"], "last_freezer")
        for name in ("", "  ", None, "大" * 41, "A\x00B"):
            self.api("POST", "freezers", {"name": name, "layout": layout()}, 400)
        freezer = self.add_freezer('实验室 <A> & "B"')
        path = "freezers/" + freezer["id"]
        self.api("POST", "freezers", {"name": freezer["name"].lower(), "layout": layout()}, 409)
        self.api("PATCH", path, {"name": first["name"], "revision": 1}, 409)
        self.api("PATCH", path, {"name": "新名称"}, 400)
        self.api("PATCH", path, {"name": "新名称", "revision": True}, 400)
        self.api("DELETE", path, status=400)
        renamed = self.api("PATCH", path, {"name": "新名称", "revision": 1})["freezer"]
        self.assertEqual(renamed, dict(freezer, name="新名称", revision=2))
        self.api("DELETE", path + "?revision=1", status=409)
        self.api("PATCH", path, {"name": "失效", "revision": 1}, 409)
        second_position = dict(POS, freezerId=freezer["id"])
        first_box = self.create("甲", POS)
        second_box = self.create("乙", second_position)
        response = self.api("DELETE", path + "?revision=2", status=409)
        self.assertEqual(response["error"]["code"], "freezer_occupied")
        backup = self.api("GET", "export")
        restored = self.api("POST", "import", backup)
        self.assertEqual(restored["freezers"], [first, renamed])
        self.api("DELETE", "boxes/" + first_box["id"])
        moved = self.api("PATCH", "boxes/" + second_box["id"], {
            "location": POS, "previousLocation": second_position,
        })
        self.assertEqual(moved["box"]["location"], POS)
        deleted = self.api("DELETE", path + "?revision=2")
        self.assertEqual(deleted["freezers"], [first])
        self.api("DELETE", path + "?revision=2", status=404)

    def test_heterogeneous_layers_lookup_and_metadata(self):
        config = layout()
        config["layers"].append({"name": "后备层", "racks": [
            {"name": "甲架", "rows": 1, "columns": 1, "depth": 1},
            {"name": "乙架", "rows": 20, "columns": 12, "depth": 10},
        ]})
        freezer = self.add_freezer("备用冰箱", config)
        location = dict(POS, freezerId=freezer["id"], layer=3, rack=2, row=20, column=12, depth=10)
        box = self.create("甲", location)
        path = "boxes/" + box["id"]
        self.api("PUT", path + "/slots/4", {"strainName": "记录"})
        self.create("乙", POS)
        for endpoint in ("boxes", path, path + "?overview=1", "strains", "search", "freezers"):
            self.assertEqual(self.api("GET", endpoint)["freezers"][1], freezer)
        for q in ("备用冰箱", "后备层", "乙架", "s3-2-l20-10", "备用冰箱 最内侧"):
            result = self.api("GET", "search?" + urlencode({"q": q}))
            self.assertEqual([b["id"] for b in result["matchedBoxes"]], [box["id"]])
            self.assertEqual(result["results"][0]["location"], location)
        self.api("POST", "boxes", {"name": "架内越界", "location": dict(location, rack=1)}, 400)
        config["layers"][2]["racks"].pop()
        self.api("PATCH", "freezers/" + freezer["id"], {"layout": config, "revision": 1}, 409)

    def test_revision_serializes_editors(self):
        barrier = threading.Barrier(2)

        def edit(name):
            barrier.wait(timeout=5)
            return self.api("PATCH", FIRST, {"name": name, "revision": 1}, None)

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = sorted(pool.map(edit, ["新名称甲", "新名称乙"]), key=lambda item: item[0])
        self.assertEqual([status for status, _ in responses], [200, 409])
        self.assertEqual(responses[1][1]["error"]["code"], "freezer_changed")
        self.assertEqual(self.api("GET", "freezers")["freezers"][0], responses[0][1]["freezer"])

    def test_v2_backup_and_invalid_v3_restore(self):
        location = {"layer": "lower", "rack": 2, "row": 15, "column": 8, "depth": 4}
        box = {"name": "旧盒", "location": location}
        backup = {"version": 2, "layout": LEGACY, "boxes": [box]}
        result = self.api("POST", "import", backup)
        self.assertEqual(result["boxes"][0]["location"], dict(POS, layer=2, row=15, column=8, depth=4))
        self.api("POST", "import", dict(backup, boxes=[dict(box, location=dict(location, rack=1))]), 400)
        current = self.api("GET", "export")
        freezer = current["freezers"][0]
        for invalid in ([], [None], [freezer, freezer], [freezer, dict(freezer, id="other")],
                        [dict(freezer, id="??")], [dict(freezer, revision=False)], [dict(freezer, layout={})]):
            self.api("POST", "import", dict(current, freezers=invalid), 400)
        poisoned = deepcopy(current)
        poisoned["freezers"][0]["name"] = "替换"
        poisoned["boxes"][0]["location"]["depth"] = 5
        self.api("POST", "import", poisoned, 400)
        self.api("POST", "import", dict(current, version=4), 400)
        for key in ("boxes", "freezers"):
            self.assertEqual(self.api("GET", "export")[key], current[key])

    def test_move_clear_delete_and_reuse(self):
        path = "boxes/" + self.create("甲", POS)["id"]
        renamed = self.api("PATCH", path, {"name": "甲2", "note": "保留"})["box"]
        self.assertEqual(renamed["location"], POS)
        self.api("PUT", path + "/slots/7", {"strainName": "记录"})
        another = dict(POS, layer=2, rack=2, row=1, depth=4)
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
        for field, invalid in (("columns", 0), ("columns", 13), ("columns", True),
                               ("rows", 0), ("rows", 21), ("rows", 1.5), ("rows", None),
                               ("depth", 0), ("depth", 11), ("depth", "4"), ("name", ""), ("name", "架" * 13)):
            with self.subTest(field=field, invalid=invalid):
                config = layout()
                config["layers"][0]["racks"][0][field] = invalid
                self.resize(config, status=400)
        for layers in (None, [], [None], [{}], [{"name": "架", "racks": []}], layout()["layers"] * 5,
                       layout()["layers"][:1] * 2, list(reversed(layout()["layers"]))):
            self.resize({"layers": layers}, status=400)
        for count in (2, 7):
            config = layout()
            config["layers"][0]["racks"] *= count
            self.resize(config, status=400)
        self.resize(layout())
        for loc in ([], {}, "U1-B03-2", dict(POS, rack=2), dict(POS, row=4),
                    dict(POS, column=0), dict(POS, column=9), dict(POS, layer="middle"),
                    dict(POS, freezerId="unknown"), dict(POS, freezerId=[]), dict(POS, layer=True),
                    dict(POS, depth=True), dict(POS, depth=0), dict(POS, depth=5)):
            with self.subTest(loc=loc):
                self.api("POST", "boxes", {"name": "无效", "location": loc}, 400)
        self.assertEqual(self.api("GET", "boxes")["boxes"], [])
        edge = dict(POS, layer=2, row=15, column=8, depth=4)
        self.create("边界", edge)
        for smaller in (layout(columns=7), layout(rows=14), layout(depth=3), {"layers": layout()["layers"][:1]}):
            err = self.resize(smaller, revision=2, status=409)
            self.assertEqual(err["error"]["code"], "layout_occupied")
            self.assertIn("L1-H15-4", err["error"]["message"])
            self.assertEqual(self.api("GET", "boxes")["freezers"][0]["layout"], layout())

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
            shrink = pool.submit(edit, "PATCH", FIRST, {"revision": 1, "layout": layout(columns=1)})
            place = pool.submit(edit, "PATCH", path, {"location": POS, "previousLocation": None})
        final = self.api("GET", "boxes")
        if shrink.result()[0] == 200:
            self.assertEqual(place.result()[0], 400)
            self.assertIsNone(final["boxes"][0]["location"])
            self.assertEqual(final["freezers"][0]["layout"], layout(columns=1))
        else:
            self.assertEqual(shrink.result()[0], 409)
            self.assertEqual(place.result()[0], 200)
            self.assertEqual(final["boxes"][0]["location"], POS)
            rack = final["freezers"][0]["layout"]["layers"][0]["racks"][0]
            self.assertGreaterEqual(rack["columns"], POS["column"])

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
        self.resize(layout())
        self.add_freezer()
        box = self.create("甲", POS)
        self.create("乙")
        self.api("PUT", "boxes/" + box["id"] + "/slots/1", {"strainName": "示例"})
        backup = self.api("GET", "export")
        self.assertEqual(backup["version"], 3)
        self.api("DELETE", "boxes/" + box["id"])
        self.resize(layout(columns=1), revision=2)
        restored = self.api("POST", "import", {"data": backup})
        self.assertEqual(restored["freezers"][0]["layout"], layout())
        self.assertGreater(restored["freezers"][0]["revision"], 3)
        self.assertEqual(restored["freezers"][1], backup["freezers"][1])
        self.assertEqual(self.api("GET", "export")["boxes"], backup["boxes"])
        for loc in (POS, dict(POS, row=4), dict(POS, freezerId="missing")):
            invalid = [backup["boxes"][0], dict(backup["boxes"][1], location=loc)]
            self.api("POST", "import", dict(backup, boxes=invalid), 400)
            self.assertEqual(self.api("GET", "export")["boxes"], backup["boxes"])
        old_box = dict(backup["boxes"][0])
        old_box.pop("location")
        old = self.api("POST", "import", {"version": 1, "boxes": [old_box]})
        self.assertEqual(old["freezers"], restored["freezers"])
        self.assertIsNone(old["boxes"][0]["location"])
        self.assertEqual(old["stats"]["strains"], 1)


if __name__ == "__main__":
    unittest.main()
