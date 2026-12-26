#!/usr/bin/env python3
"""菌藏 · 菌株保种盒

A dependency-free Python server that serves the single-page app and a small
SQLite-backed JSON API. Data lives in ./data/strainbox.db (override the folder
with STRAINBOX_DATA_DIR).
"""
from __future__ import annotations

import hashlib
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
DEFAULT_LAYOUT = {"columns": 3, "upper": [4, 5], "lower": [5, 4]}
LOCATION_FIELDS = ("layer", "rack", "row", "column", "depth")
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

            CREATE TABLE IF NOT EXISTS freezer_layout (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                layout TEXT NOT NULL
            );

            -- Existing boxes have no row here until explicitly placed.
            CREATE TABLE IF NOT EXISTS box_locations (
                box_id TEXT PRIMARY KEY REFERENCES boxes(id) ON DELETE CASCADE,
                layer TEXT NOT NULL CHECK (layer IN ('upper', 'lower')),
                rack INTEGER NOT NULL CHECK (rack BETWEEN 1 AND 2),
                row INTEGER NOT NULL CHECK (row BETWEEN 1 AND 15),
                column INTEGER NOT NULL CHECK (column BETWEEN 1 AND 8),
                depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 4),
                UNIQUE (layer, rack, row, column, depth)
            );

            CREATE VIEW IF NOT EXISTS located_boxes AS
                SELECT b.*, b.rowid AS box_order, l.layer, l.rack, l.row, l.column, l.depth
                FROM boxes b LEFT JOIN box_locations l ON b.id = l.box_id;
            """
        )
        conn.execute(
            "INSERT OR IGNORE INTO freezer_layout (id, layout) VALUES (1, ?)",
            (json.dumps(DEFAULT_LAYOUT),),
        )
        conn.commit()


def new_box_id() -> str:
    return "box_" + uuid.uuid4().hex[:12]


def get_layout(conn: sqlite3.Connection) -> dict:
    return json.loads(conn.execute("SELECT layout FROM freezer_layout WHERE id = 1").fetchone()[0])


def read_location(row: sqlite3.Row) -> dict | None:
    if row["layer"] is None:
        return None
    return {key: row[key] for key in LOCATION_FIELDS}


def location_code(loc: dict) -> str:
    layer = "U" if loc["layer"] == "upper" else "L"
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
    return {"boxes": get_box_summaries(conn), "stats": get_stats(conn), "layout": get_layout(conn)}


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


def validate_layout(value) -> dict:
    if not isinstance(value, dict) or type(value.get("columns")) is not int or not 1 <= value["columns"] <= 8:
        raise ApiError(400, "冰箱列数应为 1–8 之间的整数", "invalid_layout")
    layout = {"columns": value["columns"]}
    for layer, title in (("upper", "上层"), ("lower", "下层")):
        rows = value.get(layer)
        if (not isinstance(rows, list) or len(rows) != 2
                or any(type(n) is not int or not 0 <= n <= 15 for n in rows) or not sum(rows)):
            raise ApiError(400, f"{title}每架应为 0–15 排，合计至少 1 排", "invalid_layout")
        layout[layer] = rows
    return layout


def fits_layout(loc: dict, layout: dict) -> bool:
    return loc["column"] <= layout["columns"] and loc["row"] <= layout[loc["layer"]][loc["rack"] - 1]


def validate_location(value, layout: dict) -> dict | None:
    if value is None:
        return None
    if (not isinstance(value, dict) or value.get("layer") not in ("upper", "lower")
            or any(type(value.get(k)) is not int or value[k] < 1 for k in LOCATION_FIELDS[1:])
            or value["rack"] > 2 or value["depth"] > 4):
        raise ApiError(400, "请选择层、架、排、列和从外到里的第 1–4 个盒位", "invalid_location")
    if not fits_layout(value, layout):
        raise ApiError(400, "这个位置超出了冰箱布局，请重新选择", "invalid_location")
    return {k: value[k] for k in LOCATION_FIELDS}


def set_location(conn: sqlite3.Connection, box_id: str, loc: dict | None) -> None:
    if loc is None:
        conn.execute("DELETE FROM box_locations WHERE box_id = ?", (box_id,))
        return
    try:
        conn.execute(
            """
            INSERT INTO box_locations (box_id, layer, rack, row, column, depth)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(box_id) DO UPDATE SET layer = excluded.layer, rack = excluded.rack,
                row = excluded.row, column = excluded.column, depth = excluded.depth
            """,
            (box_id, *(loc[k] for k in LOCATION_FIELDS)),
        )
    except sqlite3.IntegrityError as exc:
        raise ApiError(409, f"盒位 {location_code(loc)} 已被占用，请选择其他位置", "location_occupied") from exc


def save_layout(conn: sqlite3.Connection, layout: dict) -> None:
    for box in conn.execute("SELECT * FROM located_boxes WHERE layer IS NOT NULL"):
        loc = read_location(box)
        if not fits_layout(loc, layout):
            raise ApiError(
                409,
                f"「{box['name']}」仍在 {location_code(loc)}，请先将它移出该位置再缩小布局",
                "layout_occupied",
            )
    conn.execute("UPDATE freezer_layout SET layout = ? WHERE id = 1", (json.dumps(layout),))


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


def location_text(loc: dict | None) -> str:
    if loc is None:
        return "未定位"
    level = "上层" if loc["layer"] == "upper" else "下层"
    shelf = "上架" if loc["rack"] == 1 else "下架"
    side = {1: "最外侧 靠门", 4: "最内侧 最里侧 最里面 靠内壁"}.get(loc["depth"], "")
    return (f"{location_code(loc)} {level} {shelf} 第{loc['row']}排 "
            f"{chr(64 + loc['column'])}列 外起第{loc['depth']}盒 {side}")


def matching_boxes(conn: sqlite3.Connection, query: str, box_id: str | None) -> list[dict]:
    needle = query.casefold()
    terms = re.findall(r"[^\s·›/→（）()]+", needle)
    matches = []
    for box in get_box_summaries(conn):
        if box_id and box["id"] != box_id:
            continue
        # Leave bare numbers available for slot and name searches.
        address = location_text(box["location"]).casefold().replace(" ", "")
        if needle in box["name"].casefold() or (
            terms and not needle.isdecimal() and all(term in address for term in terms)
        ):
            matches.append(box)
    return matches


def search_records(conn: sqlite3.Connection, query: str, box_id: str | None) -> dict:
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
            SELECT s.box_id, b.name AS box_name, b.layer, b.rack, b.row, b.column, b.depth,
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
    matched_boxes = matching_boxes(conn, query, box_id)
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
        SELECT s.box_id, b.name AS box_name, b.layer, b.rack, b.row, b.column, b.depth,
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
        "boxId": box_id or "",
        "matchedBoxes": matched_boxes,
        "total": total,
        "results": [serialize_search_row(r) for r in rows],
    }


def list_strains(conn: sqlite3.Connection) -> dict:
    """Return every stored strain across all boxes, in box + slot order."""
    rows = conn.execute(
        """
        SELECT s.box_id, b.name AS box_name, b.layer, b.rack, b.row, b.column, b.depth,
               s.slot, s.strain_name, s.species,
               s.storage_date, s.notes, s.updated_at
        FROM slots s JOIN located_boxes b ON b.id = s.box_id
        ORDER BY b.created_at ASC, b.box_order ASC, s.slot ASC
        """
    ).fetchall()
    items = [serialize_search_row(r) for r in rows]
    return {"total": len(items), "items": items}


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
        "version": 2,
        "exportedAt": utc_now(),
        "layout": get_layout(conn),
        "boxes": boxes,
    }


def normalize_import(raw, layout: dict) -> list[dict]:
    if not isinstance(raw, dict):
        raise ApiError(400, "备份文件格式不正确：缺少数据对象")
    raw_boxes = raw.get("boxes")
    if not isinstance(raw_boxes, list):
        raise ApiError(400, "备份文件格式不正确：缺少 boxes 列表")

    now = utc_now()
    normalized: list[dict] = []
    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    seen_positions: set[str] = set()

    for index, raw_box in enumerate(raw_boxes, start=1):
        label = f"第 {index} 个保种盒"
        if not isinstance(raw_box, dict):
            raise ApiError(400, f"{label}的格式不正确")
        try:
            name = validate_box_name(raw_box.get("name"))
            note = validate_box_note(raw_box.get("note", ""))
            loc = validate_location(raw_box.get("location"), layout)
        except ApiError as exc:
            raise ApiError(400, f"备份文件{label}：{exc.message}")
        folded = name.casefold()
        if folded in seen_names:
            raise ApiError(400, f"备份文件中存在重名保种盒「{name}」")
        seen_names.add(folded)
        if loc:
            code = location_code(loc)
            if code in seen_positions:
                raise ApiError(400, f"备份文件中有多个保种盒占用了 {code}", "location_occupied")
            seen_positions.add(code)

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
    now = utc_now()
    with closing(connect()) as conn:
        try:
            conn.execute("BEGIN IMMEDIATE")
            # Backups created before locations existed keep the appliance settings.
            layout = validate_layout(raw["layout"]) if isinstance(raw, dict) and "layout" in raw else get_layout(conn)
            boxes = normalize_import(raw, layout)
            conn.execute("DELETE FROM boxes")
            save_layout(conn, layout)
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
# HTTP layer
# ---------------------------------------------------------------------------

class StrainBoxHandler(BaseHTTPRequestHandler):
    server_version = "StrainBox/1.0"
    protocol_version = "HTTP/1.1"

    # ---- response helpers -------------------------------------------------

    def send_json(self, status: int, payload: dict, extra_headers: dict | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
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
        try:
            if path.startswith("/api/"):
                if method == "OPTIONS":
                    self.send_preflight()
                else:
                    self.handle_api(method, path, query)
            elif method == "GET":
                self.serve_static(path)
            else:
                self.send_error_json(405, "不支持的请求方式", "method_not_allowed")
        except ApiError as exc:
            self.send_error_json(exc.status, exc.message, exc.code)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            traceback.print_exc()
            self.send_error_json(500, "保存服务暂时出了点问题，请稍后重试", "internal_error")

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
                result = list_strains(conn)
            self.send_json(200, result)
            return

        if path == "/api/layout" and method == "PUT":
            layout = validate_layout(self.read_json())
            with closing(connect()) as conn, conn:
                conn.execute("BEGIN IMMEDIATE")
                save_layout(conn, layout)
                result = snapshot(conn)
            self.send_json(200, result)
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
            loc = validate_location(data.get("location"), get_layout(conn))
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
                set_location(conn, box_id, validate_location(data["location"], get_layout(conn)))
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
