#!/usr/bin/env python3
"""菌藏 · 菌株保种盒

A dependency-free Python server that serves the single-page app and a small
SQLite-backed JSON API. Data lives in ./data/strainbox.db (override the folder
with STRAINBOX_DATA_DIR).
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import mimetypes
import os
import re
import socket
import sqlite3
import sys
import threading
import time
import traceback
import uuid
from contextlib import closing
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import ai_provider
import fuzzy_search

APP_NAME = "菌藏 · 菌株保种盒"
FROZEN = bool(getattr(sys, "frozen", False))
if FROZEN:
    # PyInstaller 单文件模式：静态资源在临时解包目录 _MEIPASS，数据保存在 exe 同级的 data 文件夹
    APP_DIR = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR)).resolve()
else:
    APP_DIR = Path(__file__).resolve().parent
    RESOURCE_DIR = APP_DIR
PUBLIC_DIR = (RESOURCE_DIR / "public").resolve()
DATA_DIR = Path(os.environ.get("STRAINBOX_DATA_DIR", str(APP_DIR / "data"))).resolve()
DB_PATH = DATA_DIR / "strainbox.db"
INSTANCE_ID = hashlib.sha256(str(DB_PATH).lower().encode("utf-8")).hexdigest()[:12]
LAN_ENABLED = False
MAX_BODY = 20 * 1024 * 1024
SLOT_MIN, SLOT_MAX = 1, 81
SEARCH_LIMIT = 100
LEGACY_LAYOUT = {"columns": 3, "upper": [4, 5], "lower": [5, 4]}
DEFAULT_FREEZER_ID = "freezer_1"
LOCATION_FIELDS = ("freezerId", "layer", "rack", "row", "column", "depth")
CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
}


class ApiError(Exception):
    def __init__(self, status: int, message: str, code: str = "bad_request"):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code


# ---------------------------------------------------------------------------
# Database helpers
# ---------------------------------------------------------------------------

def utc_now() -> str:
    return (
        datetime.now(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 8000")
    return conn


def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        conn.executescript(
            """
            BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS boxes (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL COLLATE NOCASE UNIQUE,
                note        TEXT NOT NULL DEFAULT '',
                created_at  TEXT NOT NULL,
                updated_at  TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS slots (
                box_id       TEXT NOT NULL REFERENCES boxes(id) ON DELETE CASCADE,
                slot         INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 81),
                strain_name  TEXT NOT NULL,
                species      TEXT NOT NULL DEFAULT '',
                storage_date TEXT NOT NULL DEFAULT '',
                notes        TEXT NOT NULL DEFAULT '',
                updated_at   TEXT NOT NULL,
                PRIMARY KEY (box_id, slot)
            );

            CREATE INDEX IF NOT EXISTS idx_slots_box ON slots(box_id);
            CREATE INDEX IF NOT EXISTS idx_slots_updated ON slots(updated_at DESC);

            CREATE TABLE IF NOT EXISTS freezers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                revision INTEGER NOT NULL CHECK (revision > 0),
                layout TEXT NOT NULL
            );
            """
        )
        init_locations(conn)
        conn.commit()


def init_locations(conn: sqlite3.Connection) -> None:
    """Migrate the single-freezer schema and its coordinates in the same transaction."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(box_locations)")}
    legacy = bool(columns) and "freezer_id" not in columns
    if legacy:
        conn.execute("DROP VIEW IF EXISTS located_boxes")
        conn.execute("ALTER TABLE box_locations RENAME TO legacy_locations")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS box_locations (
            box_id TEXT PRIMARY KEY REFERENCES boxes(id) ON DELETE CASCADE,
            freezer_id TEXT NOT NULL REFERENCES freezers(id) ON DELETE RESTRICT,
            layer INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 8),
            rack INTEGER NOT NULL CHECK (rack BETWEEN 1 AND 6),
            row INTEGER NOT NULL CHECK (row BETWEEN 1 AND 20),
            column INTEGER NOT NULL CHECK (column BETWEEN 1 AND 12),
            depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 10),
            UNIQUE (freezer_id, layer, rack, row, column, depth)
        )
    """)
    conn.execute("""
        CREATE VIEW IF NOT EXISTS located_boxes AS
            SELECT b.*, b.rowid AS box_order, l.freezer_id AS freezerId,
                   l.layer, l.rack, l.row, l.column, l.depth
            FROM boxes b LEFT JOIN box_locations l ON b.id = l.box_id
    """)
    if legacy:
        config = conn.execute("SELECT layout FROM freezer_layout WHERE id = 1").fetchone()
        old = json.loads(config["layout"]) if config else LEGACY_LAYOUT
        freezer = legacy_freezer(old)
        insert_freezer(conn, freezer)
        for item in conn.execute("SELECT * FROM legacy_locations"):
            loc = legacy_location(dict(item), old)
            set_location(conn, item["box_id"], loc)
        conn.execute("DROP TABLE legacy_locations")
        conn.execute("DROP TABLE freezer_layout")
    elif not conn.execute("SELECT 1 FROM freezers LIMIT 1").fetchone():
        insert_freezer(conn, legacy_freezer(LEGACY_LAYOUT))


def new_box_id() -> str:
    return "box_" + uuid.uuid4().hex[:12]


def get_freezers(conn: sqlite3.Connection) -> list[dict]:
    return [
        {"id": r["id"], "name": r["name"], "revision": r["revision"], "layout": json.loads(r["layout"])}
        for r in conn.execute("SELECT * FROM freezers ORDER BY rowid")
    ]


def insert_freezer(conn: sqlite3.Connection, freezer: dict) -> None:
    conn.execute(
        "INSERT INTO freezers (id, name, revision, layout) VALUES (?, ?, ?, ?)",
        (freezer["id"], freezer["name"], freezer["revision"], json.dumps(freezer["layout"])),
    )


def read_location(row: sqlite3.Row) -> dict | None:
    if row["layer"] is None:
        return None
    return {key: row[key] for key in LOCATION_FIELDS}


def location_code(loc: dict, freezer: dict) -> str:
    if len(freezer["layout"]["layers"]) == 2:
        layer = "U" if loc["layer"] == 1 else "L"
    else:
        layer = f"S{loc['layer']}-"
    column = chr(64 + loc["column"])
    return f"{layer}{loc['rack']}-{column}{loc['row']:02d}-{loc['depth']}"


def get_box_summaries(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """
        SELECT b.*,
               (SELECT COUNT(*) FROM slots s WHERE s.box_id = b.id) AS occupied
        FROM located_boxes b
        ORDER BY b.created_at ASC, b.box_order ASC
        """
    ).fetchall()
    return [
        {
            "id": r["id"],
            "name": r["name"],
            "note": r["note"] or "",
            "location": read_location(r),
            "createdAt": r["created_at"],
            "updatedAt": r["updated_at"],
            "occupied": int(r["occupied"]),
        }
        for r in rows
    ]


def get_stats(conn: sqlite3.Connection) -> dict:
    row = conn.execute(
        """
        SELECT (SELECT COUNT(*) FROM boxes) AS boxes,
               (SELECT COUNT(*) FROM slots) AS strains
        """
    ).fetchone()
    boxes = int(row["boxes"])
    strains = int(row["strains"])
    capacity = boxes * 81
    return {
        "boxes": boxes,
        "strains": strains,
        "capacity": capacity,
        "empty": capacity - strains,
    }


def get_box_detail(conn: sqlite3.Connection, box_id: str) -> dict:
    row = get_box_or_404(conn, box_id)
    slot_rows = conn.execute(
        """
        SELECT slot, strain_name, species, storage_date, notes, updated_at
        FROM slots WHERE box_id = ? ORDER BY slot ASC
        """,
        (box_id,),
    ).fetchall()
    return {
        "id": row["id"],
        "name": row["name"],
        "note": row["note"] or "",
        "location": read_location(row),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "occupied": len(slot_rows),
        "slots": [
            {
                "slot": int(s["slot"]),
                "strainName": s["strain_name"],
                "species": s["species"] or "",
                "storageDate": s["storage_date"] or "",
                "notes": s["notes"] or "",
                "updatedAt": s["updated_at"],
            }
            for s in slot_rows
        ],
    }


def snapshot(conn: sqlite3.Connection) -> dict:
    return {"boxes": get_box_summaries(conn), "stats": get_stats(conn), "freezers": get_freezers(conn)}


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def clean_text(value, label: str, max_len: int, required: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, f"{label}格式不正确")
    value = value.strip()
    if required and not value:
        raise ApiError(400, f"请填写{label}")
    if len(value) > max_len:
        raise ApiError(400, f"{label}不能超过 {max_len} 个字")
    return value


def validate_box_name(value) -> str:
    name = clean_text(value, "保种盒名称", 40, required=True)
    return re.sub(r"\s+", " ", name)


def validate_box_note(value) -> str:
    return clean_text(value, "备注", 160)


def legacy_freezer(value) -> dict:
    """Convert v2 layouts, omitting racks disabled with a zero row count."""
    if not isinstance(value, dict) or type(value.get("columns")) is not int or not 1 <= value["columns"] <= 8:
        raise ApiError(400, "冰箱列数应为 1–8 之间的整数", "invalid_layout")
    layers = []
    for layer, title in (("upper", "上层"), ("lower", "下层")):
        rows = value.get(layer)
        if (not isinstance(rows, list) or len(rows) != 2
                or any(type(n) is not int or not 0 <= n <= 15 for n in rows) or not sum(rows)):
            raise ApiError(400, f"{title}每架应为 0–15 排，合计至少 1 排", "invalid_layout")
        racks = [
            {"name": name, "rows": count, "columns": value["columns"], "depth": 4}
            for name, count in zip(("上架", "下架"), rows) if count > 0
        ]
        layers.append({"name": title, "racks": racks})
    return {"id": DEFAULT_FREEZER_ID, "name": "1 号冰箱", "revision": 1, "layout": {"layers": layers}}


def legacy_location(value, old: dict) -> dict | None:
    if value is None:
        return None
    if (not isinstance(value, dict) or value.get("layer") not in ("upper", "lower")
            or any(type(value.get(k)) is not int or value[k] < 1 for k in LOCATION_FIELDS[2:])
            or value["rack"] > 2 or value["depth"] > 4 or value["column"] > old["columns"]
            or value["row"] > old[value["layer"]][value["rack"] - 1]):
        raise ApiError(400, "旧版盒位超出冰箱布局", "invalid_location")
    return {
        "freezerId": DEFAULT_FREEZER_ID,
        "layer": 1 if value["layer"] == "upper" else 2,
        "rack": value["rack"] if old[value["layer"]][0] else 1,
        "row": value["row"], "column": value["column"], "depth": value["depth"],
    }


def freezer_label(value, label: str, max_len: int = 12) -> str:
    text = clean_text(value, label, max_len, required=True)
    if re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", text):
        raise ApiError(400, f"{label}含有无法显示的字符")
    return re.sub(r"\s+", " ", text)


def validate_layout(value) -> dict:
    layers = value.get("layers") if isinstance(value, dict) else None
    if not isinstance(layers, list) or not 1 <= len(layers) <= 8:
        raise ApiError(400, "每台冰箱应设置 1–8 层", "invalid_layout")
    result = []
    for layer in layers:
        racks = layer.get("racks") if isinstance(layer, dict) else None
        if not isinstance(racks, list) or not 1 <= len(racks) <= 6:
            raise ApiError(400, "每层应设置 1–6 个架子", "invalid_layout")
        layer_name = freezer_label(layer.get("name"), "层名")
        if any(item["name"].casefold() == layer_name.casefold() for item in result):
            raise ApiError(400, f"层名「{layer_name}」重复", "invalid_layout")
        shelves = []
        for rack in racks:
            if not isinstance(rack, dict):
                raise ApiError(400, "架子信息格式不正确", "invalid_layout")
            name = freezer_label(rack.get("name"), "架名")
            if any(item["name"].casefold() == name.casefold() for item in shelves):
                raise ApiError(400, f"「{layer_name}」内的架名「{name}」重复", "invalid_layout")
            shelf = {"name": name}
            for field, label, limit in (("rows", "排数", 20), ("columns", "列数", 12), ("depth", "每抽屉盒位数", 10)):
                n = rack.get(field)
                if type(n) is not int or not 1 <= n <= limit:
                    raise ApiError(400, f"「{layer_name} · {name}」{label}应为 1–{limit} 的整数", "invalid_layout")
                shelf[field] = n
            shelves.append(shelf)
        result.append({"name": layer_name, "racks": shelves})
    return {"layers": result}


def validate_revision(value) -> int:
    if type(value) is not int or not 1 <= value <= 9007199254740991:
        raise ApiError(400, "请提供正确的冰箱版本号", "invalid_revision")
    return value


def fits_layout(loc: dict, layout: dict) -> bool:
    layers = layout["layers"]
    if loc["layer"] > len(layers):
        return False
    racks = layers[loc["layer"] - 1]["racks"]
    if loc["rack"] > len(racks):
        return False
    rack = racks[loc["rack"] - 1]
    return loc["column"] <= rack["columns"] and loc["row"] <= rack["rows"] and loc["depth"] <= rack["depth"]


def validate_location(value, freezers: dict) -> dict | None:
    if value is None:
        return None
    if (not isinstance(value, dict) or not isinstance(value.get("freezerId"), str)
            or any(type(value.get(k)) is not int or value[k] < 1 for k in LOCATION_FIELDS[1:])):
        raise ApiError(400, "请选择冰箱、层、架、排、列和从外到里的盒位", "invalid_location")
    if value["freezerId"] not in freezers:
        raise ApiError(400, "找不到所选冰箱，请重新选择", "invalid_location")
    if not fits_layout(value, freezers[value["freezerId"]]["layout"]):
        raise ApiError(400, "这个位置超出了冰箱布局，请重新选择", "invalid_location")
    return {k: value[k] for k in LOCATION_FIELDS}


def set_location(conn: sqlite3.Connection, box_id: str, loc: dict | None) -> None:
    if loc is None:
        conn.execute("DELETE FROM box_locations WHERE box_id = ?", (box_id,))
        return
    try:
        conn.execute(
            """
            INSERT INTO box_locations (box_id, freezer_id, layer, rack, row, column, depth)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(box_id) DO UPDATE SET freezer_id = excluded.freezer_id,
                layer = excluded.layer, rack = excluded.rack,
                row = excluded.row, column = excluded.column, depth = excluded.depth
            """,
            (box_id, *(loc[k] for k in LOCATION_FIELDS)),
        )
    except sqlite3.IntegrityError as exc:
        raise ApiError(409, "该盒位已被占用，请选择其他位置", "location_occupied") from exc


def check_layout(conn: sqlite3.Connection, freezer: dict, layout: dict) -> None:
    def check_order(before, after):
        positions = {item["name"].casefold(): index for index, item in enumerate(before)}
        for index, item in enumerate(after):
            if positions.get(item["name"].casefold(), index) != index:
                raise ApiError(400, "只能从末尾增减层或架，请保留已有顺序", "invalid_layout")

    old_layers = freezer["layout"]["layers"]
    check_order(old_layers, layout["layers"])
    for old, new in zip(old_layers, layout["layers"]):
        check_order(old["racks"], new["racks"])
    for box in conn.execute("SELECT * FROM located_boxes WHERE freezerId = ?", (freezer["id"],)):
        loc = read_location(box)
        if not fits_layout(loc, layout):
            raise ApiError(
                409,
                f"「{box['name']}」仍在 {location_code(loc, freezer)}，请先移出该盒再缩小布局",
                "layout_occupied",
            )


def change_freezer(method: str, data: dict, freezer_id: str | None = None) -> dict:
    with closing(connect()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        freezers = {f["id"]: f for f in get_freezers(conn)}
        if method == "POST":
            current = {}
            revision = 1
            freezer_id = "freezer_" + uuid.uuid4().hex[:12]
        else:
            if freezer_id not in freezers:
                raise ApiError(404, "冰箱不存在或已被删除", "freezer_not_found")
            current = freezers[freezer_id]
            if current["revision"] != validate_revision(data.get("revision")):
                raise ApiError(409, "冰箱设置已变更，请刷新后重试", "freezer_changed")
            revision = current["revision"] + 1
        if method == "DELETE":
            if len(freezers) == 1:
                raise ApiError(409, "请至少保留一台冰箱", "last_freezer")
            if conn.execute("SELECT 1 FROM box_locations WHERE freezer_id = ? LIMIT 1", (freezer_id,)).fetchone():
                raise ApiError(409, "冰箱中还有保种盒，请先移出所有盒子", "freezer_occupied")
            conn.execute("DELETE FROM freezers WHERE id = ?", (freezer_id,))
            return snapshot(conn)

        name = freezer_label(data.get("name", current.get("name")), "冰箱名称", 40)
        if any(f["id"] != freezer_id and f["name"].casefold() == name.casefold() for f in freezers.values()):
            raise ApiError(409, "已存在同名冰箱，请换一个名称", "freezer_name_exists")
        layout = validate_layout(data.get("layout", current.get("layout")))
        freezer = {"id": freezer_id, "name": name, "revision": revision, "layout": layout}
        if method == "POST":
            insert_freezer(conn, freezer)
        else:
            check_layout(conn, current, layout)
            conn.execute(
                "UPDATE freezers SET name = ?, revision = ?, layout = ? WHERE id = ?",
                (name, revision, json.dumps(layout), freezer_id),
            )
        return {**snapshot(conn), "freezer": freezer}


def validate_slot_payload(data: dict) -> dict:
    if not isinstance(data, dict):
        raise ApiError(400, "提交的内容格式不正确")
    strain_name = clean_text(data.get("strainName"), "菌株名称或编号", 80, required=True)
    strain_name = re.sub(r"\s+", " ", strain_name)
    species = clean_text(data.get("species"), "物种名称", 80)
    storage_date = clean_text(data.get("storageDate"), "保藏日期", 10)
    if storage_date:
        try:
            date.fromisoformat(storage_date)
        except ValueError:
            raise ApiError(400, "保藏日期格式应为 YYYY-MM-DD")
    notes = clean_text(data.get("notes"), "备注", 600)
    return {
        "strain_name": strain_name,
        "species": species,
        "storage_date": storage_date,
        "notes": notes,
    }


def ensure_unique_name(conn: sqlite3.Connection, name: str, exclude_id: str | None = None) -> None:
    if exclude_id:
        row = conn.execute(
            "SELECT id FROM boxes WHERE name = ? COLLATE NOCASE AND id != ?",
            (name, exclude_id),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT id FROM boxes WHERE name = ? COLLATE NOCASE", (name,)
        ).fetchone()
    if row is not None:
        raise ApiError(409, f"已存在名为「{name}」的保种盒，请换一个名称", "box_name_exists")


def get_box_or_404(conn: sqlite3.Connection, box_id: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM located_boxes WHERE id = ?",
        (box_id,),
    ).fetchone()
    if row is None:
        raise ApiError(404, "这个保种盒不存在，可能已被删除", "box_not_found")
    return row


def parse_slot_number(raw: str) -> int:
    try:
        n = int(raw)
    except (TypeError, ValueError):
        raise ApiError(400, "保藏位置编号不正确")
    if n < SLOT_MIN or n > SLOT_MAX:
        raise ApiError(400, "保藏位置编号应在 1–81 之间")
    return n


def escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def serialize_search_row(r: sqlite3.Row) -> dict:
    return {
        "boxId": r["box_id"],
        "boxName": r["box_name"],
        "location": read_location(r),
        "slot": int(r["slot"]),
        "strainName": r["strain_name"],
        "species": r["species"] or "",
        "storageDate": r["storage_date"] or "",
        "notes": r["notes"] or "",
        "updatedAt": r["updated_at"],
    }


def location_text(loc: dict | None, freezers: dict) -> str:
    if loc is None:
        return "未定位"
    freezer = freezers[loc["freezerId"]]
    layer = freezer["layout"]["layers"][loc["layer"] - 1]
    rack = layer["racks"][loc["rack"] - 1]
    side = "最外侧 靠门" if loc["depth"] == 1 else ""
    if loc["depth"] == rack["depth"]:
        side += " 最内侧 最里侧 最里面 靠内壁"
    return (f"{location_code(loc, freezer)} {freezer['name']} {layer['name']} {rack['name']} 第{loc['row']}排 "
            f"{chr(64 + loc['column'])}列 外起第{loc['depth']}盒 {side}")


def matching_boxes(conn: sqlite3.Connection, query: str, box_id: str | None, freezers: dict) -> list[dict]:
    needle = query.casefold()
    terms = re.findall(r"[^\s·›/→（）()]+", needle)
    # Keep a complete appliance name together (the "1" in "1 号冰箱" is not a rack number).
    selected = {
        fid for fid, f in freezers.items()
        if needle == f["name"].casefold() or needle.startswith(f["name"].casefold() + " ")
    }
    codes = {t for t in terms if re.fullmatch(r"(?:[ul]|s\d+-)\d+-[a-l]\d{2}-\d+", t)}
    matches = []
    for box in get_box_summaries(conn):
        if box_id and box["id"] != box_id:
            continue
        if needle in box["name"].casefold():
            matches.append(box)
            continue
        loc = box["location"]
        if selected and (not loc or loc["freezerId"] not in selected):
            continue
        if codes and (not loc or codes != {location_code(loc, freezers[loc["freezerId"]]).casefold()}):
            continue
        # Leave bare numbers available for slot and name searches.
        address = location_text(loc, freezers).casefold().replace(" ", "")
        if terms and (selected or not needle.isdecimal()) and all(term in address for term in terms):
            matches.append(box)
    return matches


def search_records(conn: sqlite3.Connection, query: str, box_id: str | None) -> dict:
    freezers = get_freezers(conn)
    query = query.strip()
    where = []
    params: list = []
    if box_id:
        where.append("s.box_id = ?")
        params.append(box_id)

    if not query:
        clause = " AND ".join(where) if where else "1 = 1"
        total = int(
            conn.execute(
                f"""
                SELECT COUNT(*)
                FROM slots s JOIN boxes b ON b.id = s.box_id
                WHERE {clause}
                """,
                params,
            ).fetchone()[0]
        )
        rows = conn.execute(
            f"""
            SELECT s.box_id, b.name AS box_name, b.freezerId, b.layer, b.rack, b.row, b.column, b.depth,
                   s.slot, s.strain_name, s.species,
                   s.storage_date, s.notes, s.updated_at
            FROM slots s JOIN located_boxes b ON b.id = s.box_id
            WHERE {clause}
            ORDER BY s.updated_at DESC, s.slot ASC
            LIMIT 8
            """,
            params,
        ).fetchall()
        return {
            "query": "",
            "freezers": freezers,
            "boxId": box_id or "",
            "matchedBoxes": [],
            "total": total,
            "results": [serialize_search_row(r) for r in rows],
        }

    if len(query) > 120:
        query = query[:120]
    like = f"%{escape_like(query)}%"
    prefix = f"{escape_like(query)}%"
    conditions = [
        "s.strain_name LIKE ? ESCAPE '\\'",
        "s.species LIKE ? ESCAPE '\\'",
        "s.notes LIKE ? ESCAPE '\\'",
        "s.storage_date LIKE ? ESCAPE '\\'",
    ]
    search_params: list = [like, like, like, like]
    matched_boxes = matching_boxes(conn, query, box_id, {f["id"]: f for f in freezers})
    if matched_boxes:
        matched_ids = {box["id"] for box in matched_boxes}
        conn.create_function("matches_box", 1, matched_ids.__contains__)
        conditions.append("matches_box(s.box_id)")
    if query.isdecimal() and SLOT_MIN <= int(query) <= SLOT_MAX:
        conditions.append("s.slot = ?")
        search_params.append(int(query))

    clause = "(" + " OR ".join(conditions) + ")"
    all_where = [clause] + where
    all_params = search_params + params
    where_sql = " AND ".join(all_where)

    total = int(
        conn.execute(
            f"""
            SELECT COUNT(*)
            FROM slots s JOIN boxes b ON b.id = s.box_id
            WHERE {where_sql}
            """,
            all_params,
        ).fetchone()[0]
    )
    rows = conn.execute(
        f"""
        SELECT s.box_id, b.name AS box_name, b.freezerId, b.layer, b.rack, b.row, b.column, b.depth,
               s.slot, s.strain_name, s.species,
               s.storage_date, s.notes, s.updated_at
        FROM slots s JOIN located_boxes b ON b.id = s.box_id
        WHERE {where_sql}
        ORDER BY
            CASE
                WHEN s.strain_name = ? COLLATE NOCASE THEN 0
                WHEN s.strain_name LIKE ? ESCAPE '\\' THEN 1
                ELSE 2
            END,
            s.updated_at DESC,
            s.slot ASC
        LIMIT {SEARCH_LIMIT}
        """,
        all_params + [query, prefix],
    ).fetchall()
    return {
        "query": query,
        "freezers": freezers,
        "boxId": box_id or "",
        "matchedBoxes": matched_boxes,
        "total": total,
        "results": [serialize_search_row(r) for r in rows],
    }


def list_strains(conn: sqlite3.Connection) -> dict:
    """Return every stored strain across all boxes, in box + slot order."""
    rows = conn.execute(
        """
        SELECT s.box_id, b.name AS box_name, b.freezerId, b.layer, b.rack, b.row, b.column, b.depth,
               s.slot, s.strain_name, s.species,
               s.storage_date, s.notes, s.updated_at
        FROM slots s JOIN located_boxes b ON b.id = s.box_id
        ORDER BY b.created_at ASC, b.box_order ASC, s.slot ASC
        """
    ).fetchall()
    items = [serialize_search_row(r) for r in rows]
    return {"total": len(items), "items": items, "freezers": get_freezers(conn)}


def export_payload(conn: sqlite3.Connection) -> dict:
    summaries = get_box_summaries(conn)
    boxes = []
    for summary in summaries:
        detail = get_box_detail(conn, summary["id"])
        boxes.append(
            {
                "id": detail["id"],
                "name": detail["name"],
                "note": detail["note"],
                "location": detail["location"],
                "createdAt": detail["createdAt"],
                "updatedAt": detail["updatedAt"],
                "slots": detail["slots"],
            }
        )
    return {
        "app": "strainbox",
        "version": 3,
        "exportedAt": utc_now(),
        "freezers": get_freezers(conn),
        "boxes": boxes,
    }


def import_freezers(raw: dict, existing: list[dict]) -> tuple[dict, dict | None]:
    version = raw.get("version", 3 if "freezers" in raw else 2 if "layout" in raw else 1)
    if type(version) is not int or version not in (1, 2, 3):
        raise ApiError(400, "无法识别备份版本，请使用对应版本的菌藏")
    if version == 1:
        if "freezers" in raw or "layout" in raw:
            raise ApiError(400, "备份版本与冰箱设置不符")
        return {f["id"]: f for f in existing}, None
    legacy = None
    if version == 2:
        if "freezers" in raw:
            raise ApiError(400, "备份版本与冰箱设置不符")
        legacy = raw.get("layout")
        items = [legacy_freezer(legacy)]
    else:
        items = raw.get("freezers")
        if not isinstance(items, list) or not items:
            raise ApiError(400, "备份文件中至少应有一台冰箱")

    current = {f["id"]: f for f in existing}
    freezers = {}
    names = set()
    for item in items:
        key = item.get("id") if isinstance(item, dict) else None
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key) or key in freezers:
            raise ApiError(400, "备份文件中的冰箱编号无效或重复")
        name = freezer_label(item.get("name"), "冰箱名称", 40)
        if name.casefold() in names:
            raise ApiError(400, f"备份文件中存在重名冰箱「{name}」")
        names.add(name.casefold())
        layout = validate_layout(item.get("layout"))
        revision = validate_revision(item.get("revision"))
        previous = current.get(key)
        if previous and (previous["name"] != name or previous["layout"] != layout):
            # Invalidate editors opened against the configuration being replaced.
            revision = max(revision, previous["revision"] + 1)
        elif previous:
            revision = max(revision, previous["revision"])
        freezers[key] = {"id": key, "name": name, "revision": revision, "layout": layout}
    return freezers, legacy


def normalize_import(raw: dict, freezers: dict, legacy: dict | None) -> list[dict]:
    raw_boxes = raw.get("boxes")
    if not isinstance(raw_boxes, list):
        raise ApiError(400, "备份文件格式不正确：缺少 boxes 列表")

    now = utc_now()
    normalized: list[dict] = []
    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    seen_positions: set[tuple] = set()

    for index, raw_box in enumerate(raw_boxes, start=1):
        label = f"第 {index} 个保种盒"
        if not isinstance(raw_box, dict):
            raise ApiError(400, f"{label}的格式不正确")
        try:
            name = validate_box_name(raw_box.get("name"))
            note = validate_box_note(raw_box.get("note", ""))
            value = raw_box.get("location")
            loc = legacy_location(value, legacy) if legacy else validate_location(value, freezers)
        except ApiError as exc:
            raise ApiError(400, f"备份文件{label}：{exc.message}")
        folded = name.casefold()
        if folded in seen_names:
            raise ApiError(400, f"备份文件中存在重名保种盒「{name}」")
        seen_names.add(folded)
        if loc:
            key = tuple(loc[field] for field in LOCATION_FIELDS)
            if key in seen_positions:
                freezer = freezers[loc["freezerId"]]
                code = location_code(loc, freezer)
                raise ApiError(400, f"多个保种盒占用了「{freezer['name']}」的 {code}", "location_occupied")
            seen_positions.add(key)

        raw_id = raw_box.get("id")
        box_id = str(raw_id) if isinstance(raw_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", raw_id) else ""
        if not box_id or box_id in seen_ids:
            box_id = new_box_id()
        seen_ids.add(box_id)

        created_at = raw_box.get("createdAt") if isinstance(raw_box.get("createdAt"), str) else now
        updated_at = raw_box.get("updatedAt") if isinstance(raw_box.get("updatedAt"), str) else now
        created_at = created_at[:40] or now
        updated_at = updated_at[:40] or now

        raw_slots = raw_box.get("slots", [])
        if not isinstance(raw_slots, list):
            raise ApiError(400, f"备份文件{label}：slots 应为列表")
        if len(raw_slots) > 81:
            raise ApiError(400, f"备份文件{label}：最多只能包含 81 个保藏位置")

        slots: dict[int, dict] = {}
        for raw_slot in raw_slots:
            if not isinstance(raw_slot, dict):
                raise ApiError(400, f"备份文件{label}：存在格式不正确的菌株记录")
            slot_no = raw_slot.get("slot")
            if isinstance(slot_no, bool) or not isinstance(slot_no, int) or not SLOT_MIN <= slot_no <= SLOT_MAX:
                raise ApiError(400, f"备份文件{label}：保藏位置编号应在 1–81 之间")
            if slot_no in slots:
                raise ApiError(400, f"备份文件{label}：第 {slot_no} 格出现了重复记录")
            try:
                data = validate_slot_payload(
                    {
                        "strainName": raw_slot.get("strainName"),
                        "species": raw_slot.get("species", ""),
                        "storageDate": raw_slot.get("storageDate", ""),
                        "notes": raw_slot.get("notes", ""),
                    }
                )
            except ApiError as exc:
                raise ApiError(400, f"备份文件{label}第 {slot_no} 格：{exc.message}")
            data["slot"] = slot_no
            data["updated_at"] = (
                raw_slot.get("updatedAt")[:40] if isinstance(raw_slot.get("updatedAt"), str) else updated_at
            ) or updated_at
            slots[slot_no] = data

        normalized.append(
            {
                "id": box_id,
                "name": name,
                "note": note,
                "location": loc,
                "created_at": created_at,
                "updated_at": updated_at,
                "slots": [slots[k] for k in sorted(slots)],
            }
        )
    return normalized


def import_payload(raw) -> dict:
    if not isinstance(raw, dict):
        raise ApiError(400, "备份文件格式不正确：缺少数据对象")
    now = utc_now()
    with closing(connect()) as conn:
        try:
            conn.execute("BEGIN IMMEDIATE")
            freezers, legacy = import_freezers(raw, get_freezers(conn))
            boxes = normalize_import(raw, freezers, legacy)
            conn.execute("DELETE FROM boxes")
            conn.execute("DELETE FROM freezers")
            for freezer in freezers.values():
                insert_freezer(conn, freezer)
            for box in boxes:
                conn.execute(
                    "INSERT INTO boxes (id, name, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (box["id"], box["name"], box["note"], box["created_at"], box["updated_at"]),
                )
                if box["location"]:
                    set_location(conn, box["id"], box["location"])
                for slot in box["slots"]:
                    conn.execute(
                        """
                        INSERT INTO slots (box_id, slot, strain_name, species, storage_date, notes, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            box["id"],
                            slot["slot"],
                            slot["strain_name"],
                            slot["species"],
                            slot["storage_date"],
                            slot["notes"],
                            slot["updated_at"],
                        ),
                    )
            result = snapshot(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        result["importedAt"] = now
        return result


def parse_target_slot(raw) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise ApiError(400, "目标位置编号不正确")
    if raw < SLOT_MIN or raw > SLOT_MAX:
        raise ApiError(400, "目标位置编号应在 1–81 之间")
    return raw


def transfer_slot(source_box_id: str, source_slot: int, data: dict) -> dict:
    """Move or copy one slot record to another slot (same or another box).

    Moving into an occupied slot requires ``overwrite: true``; otherwise the
    call is rejected with 409 so the UI can ask the user to confirm.
    """
    target_box_id = clean_text(data.get("targetBoxId"), "目标保种盒", 64, required=True)
    target_slot = parse_target_slot(data.get("targetSlot"))
    mode = data.get("mode")
    if mode not in ("move", "copy"):
        raise ApiError(400, "转移方式不正确，应为 move 或 copy")
    overwrite = data.get("overwrite") is True
    now = utc_now()

    with closing(connect()) as conn:
        try:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                source_box = get_box_or_404(conn, source_box_id)
                source = conn.execute(
                    """
                    SELECT strain_name, species, storage_date, notes
                    FROM slots WHERE box_id = ? AND slot = ?
                    """,
                    (source_box_id, source_slot),
                ).fetchone()
                if source is None:
                    raise ApiError(404, "这一格还没有菌株记录，无法移动或复制", "slot_empty")
                target_box = get_box_or_404(conn, target_box_id)
                if target_box_id == source_box_id and target_slot == source_slot:
                    raise ApiError(400, "目标位置与当前位置相同，无需移动或复制", "same_slot")
                occupant = conn.execute(
                    "SELECT strain_name FROM slots WHERE box_id = ? AND slot = ?",
                    (target_box_id, target_slot),
                ).fetchone()
                if occupant is not None and not overwrite:
                    raise ApiError(
                        409,
                        f"目标位置（{target_box['name']} 第 {target_slot} 格）已有菌株"
                        f"「{occupant['strain_name']}」，确认覆盖后才能继续",
                        "target_occupied",
                    )
                conn.execute(
                    """
                    INSERT INTO slots (box_id, slot, strain_name, species, storage_date, notes, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(box_id, slot) DO UPDATE SET
                        strain_name = excluded.strain_name,
                        species = excluded.species,
                        storage_date = excluded.storage_date,
                        notes = excluded.notes,
                        updated_at = excluded.updated_at
                    """,
                    (
                        target_box_id,
                        target_slot,
                        source["strain_name"],
                        source["species"],
                        source["storage_date"],
                        source["notes"],
                        now,
                    ),
                )
                if mode == "move":
                    conn.execute(
                        "DELETE FROM slots WHERE box_id = ? AND slot = ?",
                        (source_box_id, source_slot),
                    )
                    conn.execute(
                        "UPDATE boxes SET updated_at = ? WHERE id = ?", (now, source_box_id)
                    )
                conn.execute(
                    "UPDATE boxes SET updated_at = ? WHERE id = ?", (now, target_box_id)
                )
                result = snapshot(conn)
                result["sourceBox"] = get_box_detail(conn, source_box_id)
                result["targetBox"] = get_box_detail(conn, target_box_id)
        except sqlite3.IntegrityError:
            raise ApiError(409, "目标保种盒不存在或已被删除", "box_not_found")

        result["transferred"] = {
            "mode": mode,
            "strainName": source["strain_name"],
            "from": {"boxId": source_box_id, "boxName": source_box["name"], "slot": source_slot},
            "to": {"boxId": target_box_id, "boxName": target_box["name"], "slot": target_slot},
        }
        return result


# ---------------------------------------------------------------------------
# Assisted search. Only the user's query can reach a configured provider.
# ---------------------------------------------------------------------------

def public_ai_fields(config: dict, local: bool) -> dict:
    result = {"provider": config["provider"], "model": config["model"], "canConfigure": local}
    if local:
        result.update(baseUrl=config["baseUrl"], hasKey=bool(config["hasKey"]))
    return result


def assisted_search(data: dict, local: bool) -> dict:
    query = clean_text(data.get("q"), "检索内容", 500, required=True)
    freezer_id = clean_text(data.get("freezerId"), "冰箱编号", 64)
    use_model = data.get("useModel", False)
    if type(use_model) is not bool or re.search(r"[\ud800-\udfff]", query):
        raise ApiError(400, "检索参数不正确")
    if use_model and not local:
        raise ApiError(403, "仅本机可调用模型，请使用离线检索", "local_only")

    # Take one coherent snapshot. Do not keep a read transaction open while
    # ranking records or waiting for a model.
    with closing(connect()) as conn:
        conn.execute("BEGIN")
        inventory = list_strains(conn)
    freezers = {f["id"]: f for f in inventory["freezers"]}
    if freezer_id and freezer_id not in freezers:
        raise ApiError(404, "冰箱不存在或已被删除", "freezer_not_found")
    records = []
    for record in inventory["items"]:
        loc = record["location"]
        if freezer_id and (not loc or loc["freezerId"] != freezer_id):
            continue
        record["address"] = location_text(loc, freezers)
        records.append(record)

    mode = provider = "offline"
    message = "已在本机完成离线检索。"
    hints = None
    terms = []
    if use_model:
        try:
            # A different model on the same local endpoint may use a cloud service.
            selected = (data.get("provider"), data.get("baseUrl"), data.get("model"))
            parsed = ai_provider.parse_query(DATA_DIR, query, expected_service=selected)
            provider = selected[0]
            terms = list(dict.fromkeys(parsed.get("terms", []) + parsed.get("aliases", [])))
            hints = parsed
            mode = "model"
            message = "模型已解析检索条件，记录在本机匹配。"
        except ai_provider.ProviderError as exc:
            mode = "fallback"
            message = f"{exc}已改用本机离线检索。"
        except Exception:
            # An unexpected provider error may contain credentials or response text.
            mode = "fallback"
            message = "模型暂时不可用，已改用本机离线检索。"

    results = fuzzy_search.rank_records(query, records, hints=hints, limit=30)
    if mode == "model" and not results:
        results = fuzzy_search.rank_records(query, records, limit=30)
        if results:
            mode = "fallback"
            message = "模型给出的条件没有匹配记录，已按原描述在本机检索。"
            terms = []
    return {
        "results": results, "freezers": inventory["freezers"], "mode": mode,
        "message": message, "terms": terms, "provider": provider,
    }


# ---------------------------------------------------------------------------
# HTTP layer
# ---------------------------------------------------------------------------

class StrainBoxHandler(BaseHTTPRequestHandler):
    server_version = "StrainBox/1.0"
    protocol_version = "HTTP/1.1"
    ai_route = False

    # ---- response helpers -------------------------------------------------

    def send_json(self, status: int, payload: dict, extra_headers: dict | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if not self.ai_route:
            for key, value in CORS_HEADERS.items():
                self.send_header(key, value)
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def send_error_json(self, status: int, message: str, code: str) -> None:
        self.send_json(status, {"error": {"code": code, "message": message}})

    def read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ApiError(400, "请求格式不正确")
        if length <= 0:
            return {}
        if length > MAX_BODY:
            raise ApiError(413, "提交的内容过大，无法保存")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "请求内容不是有效的 JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "请求内容格式不正确")
        return data

    # ---- routing ----------------------------------------------------------

    def do_GET(self) -> None:
        self.route("GET")

    def do_HEAD(self) -> None:
        self.route("GET")

    def do_POST(self) -> None:
        self.route("POST")

    def do_PATCH(self) -> None:
        self.route("PATCH")

    def do_PUT(self) -> None:
        self.route("PUT")

    def do_DELETE(self) -> None:
        self.route("DELETE")

    def do_OPTIONS(self) -> None:
        self.route("OPTIONS")

    def send_preflight(self) -> None:
        self.send_response(204)
        for key, value in CORS_HEADERS.items():
            self.send_header(key, value)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def route(self, method: str) -> None:
        parsed = urlparse(self.path)
        path = parsed.path or "/"
        if len(path) > 1 and path.endswith("/"):
            path = path.rstrip("/")
        query = parse_qs(parsed.query, keep_blank_values=True)
        self.ai_route = path == "/api/ai" or path.startswith("/api/ai/")
        try:
            if self.ai_route:
                self.handle_ai(method, path)
            elif path.startswith("/api/"):
                if method == "OPTIONS":
                    self.send_preflight()
                else:
                    self.handle_api(method, path, query)
            elif method == "GET":
                self.serve_static(path)
            else:
                self.send_error_json(405, "不支持的请求方式", "method_not_allowed")
        except ApiError as exc:
            if self.ai_route:
                self.close_connection = True
            self.send_error_json(exc.status, exc.message, exc.code)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            if not self.ai_route:
                traceback.print_exc()
            self.send_error_json(500, "保存服务暂时出了点问题，请稍后重试", "internal_error")

    def check_ai_origin(self) -> bool:
        """Allow only the serving address. Loopback privileges also need a local peer."""
        address, port = self.connection.getsockname()[:2]
        loopback = ipaddress.ip_address(address).is_loopback
        names = {address if ":" not in address else f"[{address}]"}
        if loopback:
            names.add("localhost")
        authorities = {f"{name}:{port}" for name in names}
        if port == 80:
            authorities.update(names)
        host = self.headers.get("Host", "").lower()
        origins = self.headers.get_all("Origin", [])
        if (len(self.headers.get_all("Host", [])) != 1 or host not in authorities
                or (origins and origins != ["http://" + host])
                or self.headers.get("Sec-Fetch-Site", "none") not in ("none", "same-origin")):
            raise ApiError(403, "仅可从本服务页面访问智能检索", "origin_denied")
        return (loopback and ipaddress.ip_address(self.client_address[0]).is_loopback
                and not any(k in self.headers for k in ("Forwarded", "X-Forwarded-For", "X-Real-IP")))

    def handle_ai(self, method: str, path: str) -> None:
        local = self.check_ai_origin()
        if method == "OPTIONS":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path not in ("/api/ai/config", "/api/ai/test", "/api/ai/models", "/api/ai/search"):
            raise ApiError(404, "接口不存在", "not_found")
        if method not in (("GET", "PUT") if path == "/api/ai/config" else ("POST",)):
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")
        if method != "GET":
            if not local and path != "/api/ai/search":
                raise ApiError(403, "仅本机可配置、列出和测试模型", "local_only")
            if len(self.headers.get_all("Content-Type", [])) != 1 or self.headers.get_content_type() != "application/json":
                raise ApiError(415, "请使用 JSON 提交请求", "json_required")
            data = self.read_json()
        try:
            if path == "/api/ai/config":
                config = (ai_provider.public_config(DATA_DIR) if method == "GET"
                          else ai_provider.save_config(DATA_DIR, data))
                result = public_ai_fields(config, local)
            elif path == "/api/ai/test":
                ai_provider.test_connection(DATA_DIR)
                result = {"ok": True}
            elif path == "/api/ai/models":
                if set(data) != {"provider"} or urlparse(self.path).query:
                    raise ApiError(400, "读取模型列表时只需提供模型服务名称。")
                result = ai_provider.list_local_models(data["provider"])
            else:
                result = assisted_search(data, local)
        except ai_provider.ProviderError as exc:
            raise ApiError(400, str(exc), "provider_error") from None
        self.send_json(200, result)

    def handle_api(self, method: str, path: str, query: dict) -> None:
        # Health check
        if path == "/api/health" and method == "GET":
            self.send_json(200, {"ok": True, "app": "strainbox", "instance": INSTANCE_ID, "lan": LAN_ENABLED, "time": utc_now()})
            return

        # /api/export
        if path == "/api/export" and method == "GET":
            with closing(connect()) as conn:
                conn.execute("BEGIN")
                payload = export_payload(conn)
            stamp = datetime.now().strftime("%Y%m%d-%H%M")
            filename = f"strainbox-backup-{stamp}.json"
            self.send_json(
                200,
                payload,
                {"Content-Disposition": f'attachment; filename="{filename}"'},
            )
            return

        # /api/import
        if path == "/api/import" and method == "POST":
            body = self.read_json()
            raw = body.get("data", body) if isinstance(body.get("data"), dict) else body
            result = import_payload(raw)
            self.send_json(200, result)
            return

        # /api/search
        if path == "/api/search" and method == "GET":
            q = (query.get("q") or [""])[0]
            box_id = (query.get("boxId") or [""])[0].strip()
            with closing(connect()) as conn:
                conn.execute("BEGIN")
                result = search_records(conn, q, box_id or None)
            self.send_json(200, result)
            return

        # /api/strains
        if path == "/api/strains" and method == "GET":
            with closing(connect()) as conn:
                conn.execute("BEGIN")
                result = list_strains(conn)
                result.update(boxes=get_box_summaries(conn), stats=get_stats(conn))
            self.send_json(200, result)
            return

        if path == "/api/freezers":
            if method == "POST":
                self.send_json(201, change_freezer(method, self.read_json()))
                return
            if method == "GET":
                with closing(connect()) as conn:
                    freezers = get_freezers(conn)
                self.send_json(200, {"freezers": freezers})
                return
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")

        match = re.fullmatch(r"/api/freezers/([^/]+)", path)
        if match:
            if method == "PATCH":
                data = self.read_json()
            elif method == "DELETE":
                revision = query.get("revision", [""])[0]
                if not re.fullmatch(r"[1-9][0-9]{0,15}", revision):
                    raise ApiError(400, "请提供正确的冰箱版本号", "invalid_revision")
                data = {"revision": int(revision)}
            else:
                raise ApiError(405, "不支持的请求方式", "method_not_allowed")
            self.send_json(200, change_freezer(method, data, unquote(match.group(1))))
            return

        # /api/boxes
        if path == "/api/boxes":
            if method == "GET":
                with closing(connect()) as conn:
                    conn.execute("BEGIN")
                    result = snapshot(conn)
                self.send_json(200, result)
                return
            if method == "POST":
                self.create_box()
                return
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")

        # /api/boxes/<id>/slots/<n>/transfer
        match = re.fullmatch(r"/api/boxes/([^/]+)/slots/([^/]+)/transfer", path)
        if match:
            box_id = unquote(match.group(1))
            slot_no = parse_slot_number(unquote(match.group(2)))
            if method == "POST":
                data = self.read_json()
                result = transfer_slot(box_id, slot_no, data)
                self.send_json(200, result)
                return
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")

        # /api/boxes/<id>/slots/<n>
        match = re.fullmatch(r"/api/boxes/([^/]+)/slots/([^/]+)", path)
        if match:
            box_id = unquote(match.group(1))
            slot_no = parse_slot_number(unquote(match.group(2)))
            if method == "PUT":
                self.save_slot(box_id, slot_no)
                return
            if method == "DELETE":
                self.clear_slot(box_id, slot_no)
                return
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")

        # /api/boxes/<id>
        match = re.fullmatch(r"/api/boxes/([^/]+)", path)
        if match:
            box_id = unquote(match.group(1))
            if method == "GET":
                with closing(connect()) as conn:
                    conn.execute("BEGIN")
                    result = {"box": get_box_detail(conn, box_id)}
                    if query.get("overview") == ["1"]:
                        result.update(snapshot(conn))
                    else:
                        result["freezers"] = get_freezers(conn)
                self.send_json(200, result)
                return
            if method == "PATCH":
                self.update_box(box_id)
                return
            if method == "DELETE":
                self.delete_box(box_id)
                return
            raise ApiError(405, "不支持的请求方式", "method_not_allowed")

        raise ApiError(404, "接口不存在", "not_found")

    # ---- API operations ---------------------------------------------------

    def create_box(self) -> None:
        data = self.read_json()
        name = validate_box_name(data.get("name"))
        note = validate_box_note(data.get("note", ""))
        now = utc_now()
        box_id = new_box_id()
        with closing(connect()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            ensure_unique_name(conn, name)
            loc = validate_location(data.get("location"), {f["id"]: f for f in get_freezers(conn)})
            conn.execute(
                "INSERT INTO boxes (id, name, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (box_id, name, note, now, now),
            )
            if loc:
                set_location(conn, box_id, loc)
            result = snapshot(conn)
            result["box"] = get_box_detail(conn, box_id)
        self.send_json(201, result)

    def update_box(self, box_id: str) -> None:
        data = self.read_json()
        with closing(connect()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE")
            current = get_box_or_404(conn, box_id)
            if "previousLocation" in data and data["previousLocation"] != read_location(current):
                raise ApiError(409, "这个保种盒的位置已变更，请刷新后重试", "location_changed")
            name = validate_box_name(data["name"]) if "name" in data else current["name"]
            note = validate_box_note(data["note"]) if "note" in data else current["note"]
            ensure_unique_name(conn, name, exclude_id=box_id)
            if "location" in data:
                freezers = {f["id"]: f for f in get_freezers(conn)}
                set_location(conn, box_id, validate_location(data["location"], freezers))
            conn.execute(
                "UPDATE boxes SET name = ?, note = ?, updated_at = ? WHERE id = ?",
                (name, note, utc_now(), box_id),
            )
            result = snapshot(conn)
            result["box"] = get_box_detail(conn, box_id)
        self.send_json(200, result)

    def delete_box(self, box_id: str) -> None:
        with closing(connect()) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                current = get_box_or_404(conn, box_id)
                occupied = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM slots WHERE box_id = ?", (box_id,)
                    ).fetchone()[0]
                )
                conn.execute("DELETE FROM boxes WHERE id = ?", (box_id,))
                result = snapshot(conn)
            result["deleted"] = {
                "id": current["id"],
                "name": current["name"],
                "strains": occupied,
            }
        self.send_json(200, result)

    def save_slot(self, box_id: str, slot_no: int) -> None:
        data = self.read_json()
        cleaned = validate_slot_payload(data)
        now = utc_now()
        with closing(connect()) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                get_box_or_404(conn, box_id)
                conn.execute(
                    """
                    INSERT INTO slots (box_id, slot, strain_name, species, storage_date, notes, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(box_id, slot) DO UPDATE SET
                        strain_name = excluded.strain_name,
                        species = excluded.species,
                        storage_date = excluded.storage_date,
                        notes = excluded.notes,
                        updated_at = excluded.updated_at
                    """,
                    (
                        box_id,
                        slot_no,
                        cleaned["strain_name"],
                        cleaned["species"],
                        cleaned["storage_date"],
                        cleaned["notes"],
                        now,
                    ),
                )
                conn.execute(
                    "UPDATE boxes SET updated_at = ? WHERE id = ?", (now, box_id)
                )
                result = snapshot(conn)
                result["box"] = get_box_detail(conn, box_id)
        self.send_json(200, result)

    def clear_slot(self, box_id: str, slot_no: int) -> None:
        now = utc_now()
        with closing(connect()) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                get_box_or_404(conn, box_id)
                cursor = conn.execute(
                    "DELETE FROM slots WHERE box_id = ? AND slot = ?", (box_id, slot_no)
                )
                if cursor.rowcount == 0:
                    raise ApiError(404, "这一格本来就是空的", "slot_empty")
                conn.execute(
                    "UPDATE boxes SET updated_at = ? WHERE id = ?", (now, box_id)
                )
                result = snapshot(conn)
                result["box"] = get_box_detail(conn, box_id)
        self.send_json(200, result)

    # ---- static files -----------------------------------------------------

    def serve_static(self, path: str) -> None:
        if path == "/":
            relative = "index.html"
        else:
            relative = unquote(path.lstrip("/"))
        try:
            candidate = (PUBLIC_DIR / relative).resolve()
            candidate.relative_to(PUBLIC_DIR)
        except (ValueError, OSError):
            self.send_error_json(404, "页面不存在", "not_found")
            return
        if not candidate.is_file():
            self.send_error_json(404, "页面不存在", "not_found")
            return
        ctype = mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        try:
            body = candidate.read_bytes()
        except OSError:
            self.send_error_json(500, "页面读取失败", "internal_error")
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))


class StrainBoxServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _print_line(text: str) -> None:
    try:
        print(text, flush=True)
    except Exception:
        pass


def _auto_open_disabled() -> bool:
    return os.environ.get("STRAINBOX_NO_BROWSER", "").strip() not in ("", "0", "false", "False")


def _port_available(host: str, port: int) -> bool:
    """在不启用 SO_REUSEADDR 的前提下探测端口是否空闲（Windows 下更可靠）。"""
    probes = [host]
    if host in ("0.0.0.0", "", "::"):
        probes.append("127.0.0.1")
    elif host == "127.0.0.1":
        probes.append("0.0.0.0")
    for probe_host in probes:
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            probe.bind((probe_host, port))
        except OSError:
            return False
        finally:
            probe.close()
    return True


def _health_info(port: int) -> dict:
    try:
        from urllib.request import urlopen

        with urlopen(f"http://127.0.0.1:{port}/api/health", timeout=0.4) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _lan_addresses() -> list[str]:
    """获取本机可被同局域网设备访问的 IPv4 地址（默认路由网卡优先）。"""
    ips: list[str] = []

    def add(ip: str) -> None:
        if ip and not ip.startswith(("127.", "169.254.", "0.")) and ip not in ips:
            ips.append(ip)

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.settimeout(0.3)
            # UDP connect 不会真的发包，只用于让系统选出默认路由网卡的 IP
            probe.connect(("10.255.255.255", 1))
            add(probe.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(str(info[4][0]))
    except OSError:
        pass
    return ips


def _find_running_instance(preferred_port: int, require_lan: bool = False) -> str:
    """查找同一数据目录下已经在运行的实例，返回其访问地址。"""
    for offset in range(3):
        port = preferred_port + offset
        info = _health_info(port)
        if info.get("app") == "strainbox" and info.get("instance") == INSTANCE_ID:
            if require_lan and not info.get("lan"):
                continue
            return f"http://127.0.0.1:{port}/"
    return ""


def _create_server(host: str, preferred_port: int, allow_fallback: bool) -> tuple["StrainBoxServer", int]:
    attempts = 21 if allow_fallback else 1
    last_error: Exception | None = None
    for offset in range(attempts):
        port = preferred_port + offset
        if not _port_available(host, port):
            last_error = OSError(f"端口 {port} 已被占用")
            continue
        try:
            return StrainBoxServer((host, port), StrainBoxHandler), port
        except OSError as exc:
            last_error = exc
    raise SystemExit(f"无法启动 {APP_NAME}：{last_error}")


def _set_console_title() -> None:
    if os.name != "nt":
        return
    try:
        import ctypes

        k32 = ctypes.windll.kernel32
        k32.SetConsoleTitleW("菌藏 · 菌株保种盒（关闭此窗口即退出）")
        # 统一控制台为 UTF-8，避免不同系统区域设置下中文提示乱码
        k32.SetConsoleOutputCP(65001)
        k32.SetConsoleCP(65001)
    except Exception:
        pass
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _open_browser_later(url: str) -> None:
    def worker() -> None:
        time.sleep(1.2)
        try:
            import webbrowser

            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=worker, daemon=True).start()


def main() -> None:
    global LAN_ENABLED
    init_db()
    preferred_port = int(os.environ.get("PORT", "8000"))
    lan_mode = "--lan" in sys.argv[1:]
    # 打包版默认只监听本机 127.0.0.1，避免触发 Windows 防火墙弹窗；
    # 加 --lan 启动（或双击 手机访问-菌藏.bat）即监听 0.0.0.0，供同一 Wi-Fi 下的手机访问
    default_host = "127.0.0.1" if FROZEN else "0.0.0.0"
    host = "0.0.0.0" if lan_mode else os.environ.get("HOST", default_host)
    LAN_ENABLED = host in ("0.0.0.0", "", "::")

    if FROZEN:
        _set_console_title()
        running_url = _find_running_instance(preferred_port, require_lan=lan_mode)
        if running_url:
            _print_line(f"{APP_NAME} 已经在运行：{running_url}")
            _print_line("已为您打开浏览器页面；如未自动弹出，请手动访问上面的地址。")
            if not _auto_open_disabled():
                try:
                    import webbrowser

                    webbrowser.open(running_url)
                except Exception:
                    pass
                time.sleep(1.0)
            return

    server, port = _create_server(host, preferred_port, allow_fallback=FROZEN)
    url = f"http://127.0.0.1:{port}/"

    if FROZEN:
        _print_line("=" * 58)
        _print_line(f"  {APP_NAME} 已启动")
        _print_line(f"  本机访问：{url}")
        if port != preferred_port:
            _print_line(f"  （端口 {preferred_port} 被占用，已自动改用 {port}）")
        if LAN_ENABLED:
            lan_ips = _lan_addresses()
            if lan_ips:
                _print_line(f"  手机访问（同一 Wi-Fi）：http://{lan_ips[0]}:{port}/")
            else:
                _print_line("  手机访问：未检测到局域网 IP，请确认电脑已连接 Wi-Fi")
            _print_line("  首次开启时 Windows 防火墙请选择「允许访问」")
        else:
            _print_line("  手机访问：双击「手机访问-菌藏.bat」可开启局域网访问")
        _print_line(f"  数据文件：{DB_PATH}")
        _print_line("  使用期间请保持本窗口开启；关闭本窗口即退出程序。")
        _print_line("=" * 58)
        if not _auto_open_disabled():
            _open_browser_later(url)
    else:
        print(f"{APP_NAME} -> http://{host}:{port} (db: {DB_PATH})", flush=True)
        if LAN_ENABLED:
            lan_ips = _lan_addresses()
            if lan_ips:
                print(f"手机访问（同一 Wi-Fi）: http://{lan_ips[0]}:{port}/", flush=True)
                print("首次开启时 Windows 防火墙请选择「允许访问」", flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
