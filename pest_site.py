"""식품 중 농약 잔류허용기준 검색(탭 '식품중 농약잔류')의 서버 쪽.

데이터는 build_pesticide.py 가 [별표 4] hwpx 에서 만든 pesticide_mrl.json 이다(hwpx 는 서버에 올리지 않는다).
농약 457종 x 식품 약 14,000건이라 모두 메모리에 올려 두고 검색한다.
"""
import json
import re
from pathlib import Path

from flask import Blueprint, abort, jsonify, request

HERE = Path(__file__).resolve().parent
pest = Blueprint("pest", __name__)

_DATA = None  # 처음 쓸 때 한 번 읽는다
_MARK_RE = re.compile(r"†|T|\([EFfR]\)")


def _norm(s):
    return re.sub(r"[\s\-‐‑–]+", "", s or "").lower()


def _load():
    global _DATA
    if _DATA is not None:
        return _DATA
    raw = json.loads((HERE / "pesticide_mrl.json").read_text(encoding="utf-8"))
    pests = raw["pesticides"]
    by_id = {p["id"]: p for p in pests}
    by_title = {f'{p["ko"]}({p["en"]})': p["id"] for p in pests}
    foods = {}  # 식품명 -> [(농약 id, 값, 표시)]
    for p in pests:
        p["n"] = len(p["foods"]) + len(p["animals"])
        p["_k"] = (_norm(p["ko"]), _norm(p["en"]))
        for kind, rows in (("plant", p["foods"]), ("animal", p["animals"])):
            for name, val, mark in rows:
                foods.setdefault(name, []).append((p["id"], val, mark))
    for r in raw["revoked"]:
        r["_k"] = (_norm(r["ko"]), _norm(r["en"]))
    _DATA = {
        "pests": pests,
        "by_id": by_id,
        "by_title": by_title,
        "foods": foods,
        "food_keys": {n: _norm(n) for n in foods},
        "revoked": raw["revoked"],
        "notes": raw["notes"],
        "source": raw.get("source", ""),
    }
    return _DATA


def _marks_in(mark_strs):
    """쓰인 표시 기호에 대한 설명 {기호: 설명}"""
    d = _load()
    used = []
    for m in mark_strs:
        for t in _MARK_RE.findall(m or ""):
            if t not in used:
                used.append(t)
    return {t: d["notes"].get(t, "") for t in used}


def _rank(key, q):
    return 0 if key == q else 1 if key.startswith(q) else 2


@pest.route("/api/pest_list")
def api_pest_list():
    d = _load()
    return jsonify([{"id": p["id"], "ko": p["ko"], "en": p["en"], "n": p["n"]} for p in d["pests"]])


@pest.route("/api/pest_foods")
def api_pest_foods():
    d = _load()
    return jsonify([{"name": n, "n": len(v)} for n, v in sorted(d["foods"].items())])


@pest.route("/api/pest_search")
def api_pest_search():
    """q 를 농약명(한글·영문)과 식품명에서 찾는다. scope = 'pest,food' 중 찾을 곳(쉼표로 이어서)."""
    d = _load()
    raw = (request.args.get("q") or "").strip()
    scopes = set((request.args.get("scope") or "pest,food").split(","))
    q = _norm(raw)
    out = {"q": raw, "pest": [], "food": [], "revoked": []}
    if not q:
        return jsonify(out)
    if "pest" in scopes:
        hits = []
        for p in d["pests"]:
            ko, en = p["_k"]
            if q in ko or q in en:
                hits.append((min(_rank(ko, q) if q in ko else 9, _rank(en, q) if q in en else 9), ko, p))
        hits.sort(key=lambda h: (h[0], h[1]))
        out["pest"] = [{"id": p["id"], "ko": p["ko"], "en": p["en"], "n": p["n"], "see": bool(p["see"] and not p["n"])} for _, _, p in hits]
        rv = [r for r in d["revoked"] if q in r["_k"][0] or q in r["_k"][1]]
        out["revoked"] = [{"no": r["no"], "ko": r["ko"], "en": r["en"]} for r in rv]
    if "food" in scopes:
        hits = [(_rank(k, q), k, n) for n, k in d["food_keys"].items() if q in k]
        hits.sort(key=lambda h: (h[0], h[1]))
        out["food"] = [{"name": n, "n": len(d["foods"][n])} for _, _, n in hits]
    return jsonify(out)


@pest.route("/api/pest_detail")
def api_pest_detail():
    d = _load()
    try:
        p = d["by_id"][int(request.args.get("id", ""))]
    except (ValueError, KeyError):
        abort(404)
    see = None
    if p["see"]:
        sid = d["by_title"].get(p["see"])
        see = {"title": p["see"], "id": sid}
    marks = _marks_in([m for _, _, m in p["foods"] + p["animals"]])
    return jsonify({"id": p["id"], "ko": p["ko"], "en": p["en"], "defs": p["defs"], "foods": p["foods"], "animals": p["animals"], "see": see, "notes": p["notes"], "marks": marks})


@pest.route("/api/pest_food")
def api_pest_food():
    d = _load()
    name = request.args.get("name", "")
    rows = d["foods"].get(name)
    if rows is None:
        abort(404)
    items = []
    for pid, val, mark in rows:
        p = d["by_id"][pid]
        items.append({"id": pid, "ko": p["ko"], "en": p["en"], "val": val, "mark": mark})
    items.sort(key=lambda x: x["ko"])
    return jsonify({"name": name, "items": items, "marks": _marks_in([i["mark"] for i in items])})


@pest.route("/api/pest_revoked")
def api_pest_revoked():
    d = _load()
    try:
        no = int(request.args.get("no", ""))
    except ValueError:
        abort(404)
    r = next((x for x in d["revoked"] if x["no"] == no), None)
    if not r:
        abort(404)
    return jsonify({"no": r["no"], "ko": r["ko"], "en": r["en"], "def": r["def"], "date": r["date"]})
