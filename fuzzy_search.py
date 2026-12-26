"""Rank existing inventory entries locally. Model hints are optional, untrusted data."""
from __future__ import annotations

import heapq
import re
import unicodedata
from datetime import date, timedelta
from pathlib import Path


def _fold(text):
    text = unicodedata.normalize("NFKC", text or "").casefold()
    if "号冰箱" in text:
        text = re.sub(r"[零〇一二两三四五六七八九十]{1,4}(?=号冰箱)", _number, text)
    return re.sub(r"[\W_]+", "", text.replace("α", "alpha").replace("β", "beta"))


def _species_aliases():
    # Read only strings in the existing dropdown, never evaluate JavaScript.
    try:
        script = (Path(__file__).with_name("public") / "app.js").read_text(encoding="utf8")
    except OSError:
        return {}
    groups = {}
    for row in re.findall(r"\{\s*cn:\s*'[^']+',\s*latin:\s*'[^']+',\s*aliases:\s*\[[^\]]*]\s*}", script):
        names = tuple(dict.fromkeys(_fold(s) for s in re.findall(r"'([^']+)'", row)))
        groups.update(dict.fromkeys(names, names))
    return groups


_NUMS = "零一二三四五六七八九"
_PLACE = re.compile(r"\d+号冰箱|第?\d+排|[a-z]列|第\d+盒|上层|下层|上架|下架|最[内外里]侧|最里面|靠门|未定位")
_CODE = re.compile(r"(?:[ul]|s\d+)\d+[a-l]\d{3,4}")


def _number(match):
    s = match.group().replace("两", "二").replace("〇", "零")
    if "十" in s:
        tens, _, ones = s.partition("十")
        if len(tens) > 1 or len(ones) > 1 or "十" in ones:
            return s
        return str(10 * _NUMS.index(tens or "一") + _NUMS.index(ones or "零"))
    return "".join(str(_NUMS.index(c)) for c in s)


_ALIASES = _species_aliases()


def _date(value):
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _parse(query, hints):
    text = unicodedata.normalize("NFKC", query[:500]).casefold()
    text = re.sub(r"(?<=[\d零〇一二两三四五六七八九十])\s+(?=年|月|日|号|格|排|列|盒)", "", text)
    text = re.sub(r"[零〇一二两三四五六七八九十]{1,4}(?=年|月|日|号|格|排|列|个?盒)", _number, text)
    today = date.today()
    prev = today.replace(day=1) - timedelta(days=1)
    for phrase, number in (("去年", today.year - 1), ("今年", today.year), ("前年", today.year - 2)):
        text = text.replace(phrase, str(number) + "年")
    text = re.sub("上个?月", f"{prev.year}年{prev.month}月", text)
    text = re.sub("这个月|本月", f"{today.year}年{today.month}月", text)
    text = re.sub(r"^((?:19|20)\d\d)$", r"\1年", text.strip())
    text = re.sub(r"(?<![\da-z])((?:19|20)\d\d)[./-](\d{1,2})(?:[./-](\d{1,2}))?(?!\d)",
                  lambda m: f"{m[1]}年{m[2]}月" + (m[3] + "日" if m[3] else ""), text)
    when = []
    for unit in ("年", "月份?", "[日号](?!冰箱|盒|格)"):
        pattern = rf"(?<![\da-z])(\d{{4}}){unit}" if unit == "年" else rf"(?<![\da-z])(\d{{1,2}}){unit}"
        match = re.search(pattern, text) if len(when) < 2 or when[1] else None
        when.append(int(match[1]) if match else None)
        if match:
            text = text[:match.start()] + " " + text[match.end():]
    slot = hints.get("slot")
    if type(slot) is not int or not 1 <= slot <= 81:
        slot = None
    match = re.search(r"(?:第?\s*(\d+)\s*(?:号?\s*格子?|号位)|格子?\s*(\d+))", text)
    if match:
        slot = int(match[1] or match[2])
        text = text[:match.start()] + " " + text[match.end():]
    text = re.sub(r"(?:最?外面|最外边|靠门口)", "最外侧", text)
    text = re.sub(r"第\s*(\d+)\s*个?盒子?", r"第\1盒", text)
    text = re.sub(r"第\s*(\d+)\s*排", r"第\1排", text)
    text = re.sub(r"最里边|最里头", "最里面", text)
    text = re.sub(r"(?<![a-z])([a-z])\.\s+", r"\1.", text)
    text = re.sub(r"(?<=[a-z0-9零〇一二两三四五六七八九])\s+(?=[a-z0-9零〇一二两三四五六七八九]\b)", "", text)
    text = re.sub(r"(?<=[a-z])\s+(?=[0-9零〇一二两三四五六七八九]{2,})", "", text)
    text = re.sub(r"(?<=[a-z])[零〇一二两三四五六七八九]{2,}", _number, text)
    text = re.sub(r"(\d+)\s*号\s*冰箱", r"\1号冰箱", text)
    text = _PLACE.sub(r" \g<0> ", text)
    text = re.sub(
        r"帮我|麻烦|请问|请|我想|找一?找|找一?下|查一?下|搜索|查询|检索|看看|找|哪里|在哪儿?|什么位置|"
        r"我记得|好像|可能|大概|大约|应该|类似|那个|那[株支个些]|这个|有没有|有个|一种|一株|一下|"
        r"保种盒|盒子|盒位码?|保藏|保存|存放|冻存|登记|存[过了]?|[菌君军][株珠朱]|菌种|备注|编号|名字|名称|"
        r"里面有|里有|写着|包含|含有|叫做|叫|是在|放在|的|是|吗|呢|吧|了|[，。,、？?；;：:]+", " ", text)
    text = re.sub(r"(?<=[\u4e00-\u9fff])(?=[a-z])|(?<=[a-z\d])(?!号冰箱)(?=[\u4e00-\u9fff]{2,})", " ", text)
    terms = [_fold(s) for s in text.split()]
    return when, slot, [s for s in dict.fromkeys(terms) if s and s not in (
        "在", "里", "有", "我", "那", "盒", "中", "为", "下", "它", "它在", "想", "于", "哪里", "上", "边")]


def _at_place(term, raw, address):
    # Use boundaries before folding: a 1-unit depth must not match 10, and
    # freezer 1 must not match freezer 11, even when the code also ends in 1.
    if _CODE.fullmatch(term):
        return bool(raw) and term == _fold(raw.split()[0])
    if term.endswith("号冰箱"):
        return bool(re.search(r"(?<!\d)" + term, _fold(raw.partition(" ")[2] or raw)))
    if term[0].isdecimal():
        return bool(re.search(r"(?<!\d)" + term, address))
    return term in address


def _typo(word):
    # One substitution, insertion, deletion or adjacent key swap. Restrict
    # short terms and coordinates to avoid filling results with nearby drawers.
    n = len(word)
    if n > 32 or n < 3 or word.isdecimal() or (n == 3 and word.isascii()):
        return None
    variants = []
    for i in range(n):
        variants.append(word[:i] + "." + word[i + 1:])
        if i and n >= 4:
            variants.append(word[:i] + "." + word[i:])
            variants.append(word[:i - 1] + word[i] + word[i - 1] + word[i + 1:])
        if n >= 5:
            variants.append(word[:i] + word[i + 1:])
    return re.compile("|".join(variants))


def _match(term, typo, fields, aliases):
    scores = []
    for label, value, weight in fields:
        if label == "位置" and term.isdecimal():
            continue
        if term in value:
            reason = f"{label}一致" if term == value else f"{label}含「{term[:14]}」"
            scores.append((weight + (4 if term == value else 0), reason))
        elif typo and label in ("名称", "物种", "盒名"):
            if typo.fullmatch(value) or (len(value) > len(term) and typo.search(value)):
                scores.append((weight - 4, f"{label}相似"))
    if any(term in name for name in aliases):
        scores.append((8, "物种别名匹配"))
    elif typo and any(typo.fullmatch(name) for name in aliases):
        scores.append((5, "物种别名相似"))
    return max(scores, default=(0, ""))


def rank_records(query: str, records: list[dict], hints: dict | None = None, limit: int = 30) -> list[dict]:
    """Return copies with concise reasons, keeping the input order for equal scores."""
    if limit <= 0 or not query.strip():
        return []
    hints = hints if isinstance(hints, dict) else {}
    when, slot, terms = _parse(query, hints)
    start, end = _date(hints.get("dateFrom")), _date(hints.get("dateTo"))
    # A known calendar month takes precedence over a model's rolling 30-day window.
    # For explicit ranges use the whole interval rather than the first date alone.
    if (start or end) and re.search(r"至|到(?=\s*[\d零一二三四五六七八九十])|[~～]|之前|之后|以前|以后", query):
        when = [None, None, None]
    elif when[1] and not re.search(r"月初|月中|月底|月末|上旬|中旬|下旬", query):
        start = end = None
    use_date = any(v is not None for v in when) or start or end
    extra = []
    for key in ("terms", "aliases"):
        values = hints.get(key)
        if isinstance(values, list):
            extra.extend(_fold(v[:80]) for v in values[:10] if isinstance(v, str))
    original = set(terms[:12])
    places = {s for s in original if _PLACE.fullmatch(s) or _CODE.fullmatch(s)}
    concepts = original - places
    words = [(s, _typo(s) if s in concepts else None) for s in dict.fromkeys(terms[:12] + extra) if s]

    def candidates():
        for row in records:
            reasons = []
            if slot is not None:
                if row.get("slot") != slot:
                    continue
                reasons.append(f"第{slot}格")
            if use_date:
                day = _date(row.get("storageDate"))
                if not day or (start and day < start) or (end and day > end):
                    continue
                if any(v is not None and v != part for v, part in zip(when, (day.year, day.month, day.day))):
                    continue
                reasons.append(f"保藏日期 {day.isoformat()}")
            raw = (row.get("address") or "").strip()
            address = _fold(raw)
            if any(not _at_place(s, raw, address) for s in places):
                continue
            fields = [(label, _fold(row.get(key)), weight) for key, label, weight in (
                ("strainName", "名称", 10), ("species", "物种", 9), ("boxName", "盒名", 8),
                ("notes", "备注", 6))] + [("位置", address, 7)]
            aliases = _ALIASES.get(fields[1][1], ())
            hits, bonus = [], (0, "")
            for term, typo in words:
                hit = _match(term, typo, fields, aliases)
                if term.isdecimal() and int(term) == row.get("slot"):
                    hit = max(hit, (11, f"第{row['slot']}格"))
                if hit[0]:
                    if term in original:
                        hits.append(hit)
                    else:
                        bonus = max(bonus, hit)
            if not hits and not bonus[0] and (original or not reasons):
                continue
            if not bonus[0] and (len(hits) - len(places)) * 2 < len(concepts):
                continue
            if bonus[0]:
                hits.append((bonus[0] * 0.7, bonus[1]))
            hits.sort(reverse=True)
            score = sum(s for s, _ in hits)
            explanations = [r for _, r in hits[:2]] + reasons + [r for _, r in hits[2:]]
            yield score, {**row, "reasons": list(dict.fromkeys(explanations))[:3]}

    return [row for _, row in heapq.nlargest(limit, candidates(), key=lambda pair: pair[0])]
