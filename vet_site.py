"""식품 중 동물용의약품 잔류허용기준([별표 5])과 잔류허용기준 설정이 필요없는 물질([별표 6])의 서버 쪽(식품 검색 /fp 의 탭).

데이터는 build_vetdrug.py 가 hwpx 에서 만든 vetdrug_mrl.json, exempt_list.json 이다(hwpx 는 서버에 올리지 않는다).
"""
import json
import re
from pathlib import Path

from flask import Blueprint, abort, jsonify, request

HERE = Path(__file__).resolve().parent
vet = Blueprint("vet", __name__)

_VET = None
_EX = None
_FOODMAT = None


def _norm(s):
    return re.sub(r"[\s\-‐‑–*]+", "", s or "").lower()


def _rank(key, q):
    return 0 if key == q else 1 if key.startswith(q) else 2


def _load_vet():
    global _VET
    if _VET is not None:
        return _VET
    raw = json.loads((HERE / "vetdrug_mrl.json").read_text(encoding="utf-8"))
    drugs = raw["drugs"]
    foods = {}
    for x in drugs:
        x["n"] = len(x["rows"])
        x["_k"] = (_norm(x["ko"]), _norm(x["en"]), _norm(x["cat"]))
        for name, val, mark in x["rows"]:
            foods.setdefault(name, []).append((x["id"], val, mark))
    _VET = {"drugs": drugs, "by_id": {x["id"]: x for x in drugs}, "foods": foods,
            "food_keys": {n: _norm(n) for n in foods}, "notes": raw["notes"],
            "by_ko": {x["_k"][0]: x["id"] for x in drugs}}
    return _VET


def _marks_in(marks):
    d = _load_vet()
    return {t: d["notes"].get(t, "") for t in sorted({m for m in marks if m})}


@vet.route("/api/vet_list")
def api_vet_list():
    d = _load_vet()
    return jsonify([{"id": x["id"], "ko": x["ko"], "en": x["en"], "cat": x["cat"], "n": x["n"]} for x in sorted(d["drugs"], key=lambda x: x["ko"])])


@vet.route("/api/vet_foods")
def api_vet_foods():
    d = _load_vet()
    return jsonify([{"name": n, "n": len(v)} for n, v in sorted(d["foods"].items())])


@vet.route("/api/vet_search")
def api_vet_search():
    """q 를 약품명(한글·영문), 용도, 식품명에서 찾는다. scope = 'drug,cat,food' 중 찾을 곳(쉼표로 이어서)."""
    d = _load_vet()
    raw = (request.args.get("q") or "").strip()
    scopes = set((request.args.get("scope") or "drug,food").split(","))
    q = _norm(raw)
    out = {"q": raw, "drug": [], "food": []}
    if not q:
        return jsonify(out)
    if "drug" in scopes or "cat" in scopes:
        hits = []
        for x in d["drugs"]:
            ko, en, cat = x["_k"]
            r = 9
            if "drug" in scopes:
                if q in ko:
                    r = min(r, _rank(ko, q))
                if q in en:
                    r = min(r, _rank(en, q))
            if "cat" in scopes and q in cat:
                r = min(r, 3)
            if r < 9:
                hits.append((r, ko, x))
        hits.sort(key=lambda h: (h[0], h[1]))
        out["drug"] = [{"id": x["id"], "ko": x["ko"], "en": x["en"], "cat": x["cat"], "n": x["n"]} for _, _, x in hits]
    if "food" in scopes:
        hits = [(_rank(k, q), k, n) for n, k in d["food_keys"].items() if q in k]
        hits.sort(key=lambda h: (h[0], h[1]))
        out["food"] = [{"name": n, "n": len(d["foods"][n])} for _, _, n in hits]
    return jsonify(out)


@vet.route("/api/vet_detail")
def api_vet_detail():
    d = _load_vet()
    try:
        x = d["by_id"][int(request.args.get("id", ""))]
    except (ValueError, KeyError):
        abort(404)
    see_id = None
    if x["see"]:  # '디클로르보스(Dichlorvos) 잔류허용기준에 따른다.'
        m = re.match(r"^\s*(.*?)\s*[\(（]", x["see"])
        see_id = d["by_ko"].get(_norm(m.group(1))) if m else None
    return jsonify({"id": x["id"], "no": x["no"], "ko": x["ko"], "en": x["en"], "extra": x["extra"], "cat": x["cat"],
                    "defs": x["defs"], "rows": x["rows"], "see": x["see"], "see_id": see_id, "notes": x["notes"],
                    "marks": _marks_in([m for _, _, m in x["rows"]])})


@vet.route("/api/vet_food")
def api_vet_food():
    d = _load_vet()
    name = request.args.get("name", "")
    rows = d["foods"].get(name)
    if rows is None:
        abort(404)
    items = []
    for did, val, mark in rows:
        x = d["by_id"][did]
        items.append({"id": did, "ko": x["ko"], "en": x["en"], "cat": x["cat"], "val": val, "mark": mark})
    items.sort(key=lambda i: i["ko"])
    return jsonify({"name": name, "items": items, "marks": _marks_in([i["mark"] for i in items])})


# ---- [별표 6] 설정이 필요없는 물질 ---------------------------------------------------------------------------------
def _load_ex():
    global _EX
    if _EX is not None:
        return _EX
    raw = json.loads((HERE / "exempt_list.json").read_text(encoding="utf-8"))
    for g in raw["groups"]:
        for i, it in enumerate(g["items"]):
            it["i"] = i
            it["_k"] = (_norm(it["ko"]), _norm(it["en"]))
    _EX = {"groups": raw["groups"], "by_key": {g["key"]: g for g in raw["groups"]}}
    return _EX


def _foodmat_links(full):
    """별표 1~3 원료 중 이 생약재 항목(별표 6)에 해당하는 것"""
    global _FOODMAT
    if _FOODMAT is None:
        _FOODMAT = json.loads((HERE / "foodmat.json").read_text(encoding="utf-8"))["records"]
    return [{"i": r["i"], "name": r["name"], "bp": r["bp"], "grp": r["grp"]} for r in _FOODMAT if r.get("ref6") == full]


@vet.route("/api/exempt_list")
def api_exempt_list():
    d = _load_ex()
    return jsonify([{"key": g["key"], "title": g["title"], "items": [{"i": it["i"], "ko": it["ko"], "en": it["en"], "full": it["full"]} for it in g["items"]]} for g in d["groups"]])


@vet.route("/api/exempt_search")
def api_exempt_search():
    """q 를 물질명(한글·영문)에서 찾는다. scope = 'pest,vet,herb' 중 찾을 목록."""
    d = _load_ex()
    raw = (request.args.get("q") or "").strip()
    scopes = set((request.args.get("scope") or "pest,vet,herb").split(","))
    q = _norm(raw)
    out = {"q": raw, "groups": []}
    if not q:
        return jsonify(out)
    for g in d["groups"]:
        if g["key"] not in scopes:
            continue
        hits = []
        for it in g["items"]:
            ko, en = it["_k"]
            if q in ko or q in en:
                hits.append((min(_rank(ko, q) if q in ko else 9, _rank(en, q) if q in en else 9), ko, it))
        hits.sort(key=lambda h: (h[0], h[1]))
        out["groups"].append({"key": g["key"], "title": g["title"], "items": [{"i": it["i"], "ko": it["ko"], "en": it["en"]} for _, _, it in hits]})
    return jsonify(out)


@vet.route("/api/exempt_detail")
def api_exempt_detail():
    d = _load_ex()
    g = d["by_key"].get(request.args.get("key", ""))
    try:
        it = g["items"][int(request.args.get("i", ""))] if g else None
    except (ValueError, IndexError):
        it = None
    if not it:
        abort(404)
    out = {"key": g["key"], "title": g["title"], "i": it["i"], "ko": it["ko"], "en": it["en"], "extra": it["extra"], "full": it["full"], "total": len(g["items"])}
    if g["key"] == "vet" and it["ko"].startswith("생약재"):  # '생약재*': 같은 별표 6 의 생약재 목록
        out["herbs"] = [{"ko": h["ko"], "en": h["en"], "foodmat": _foodmat_links(h["full"])} for h in d["by_key"]["herb"]["items"]]
    return jsonify(out)
