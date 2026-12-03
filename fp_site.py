# -*- coding: utf-8 -*-
"""식품원료 검색(/fp): "식품에 사용할 수 있는 원료 목록"([별표 1~3])을 검색·열람하게 해 주는 화면과 API.

데이터는 build_foodmat.py 가 hwpx 에서 만든 foodmat.json 이다(hwpx 는 서버에 올리지 않는다). 원료 5천여 건이라 모두 메모리에 올려 두고 찾는다.
생약 검색(app.py)에 블루프린트로 붙는다(app.register_blueprint(fp)).
"""
import json
import re
from collections import Counter
from pathlib import Path

from flask import Blueprint, abort, jsonify, render_template, request

HERE = Path(__file__).resolve().parent
fp = Blueprint("fp", __name__, url_prefix="/fp")

_DATA = None  # 처음 쓸 때 한 번 읽는다
JAMO_ONLY = re.compile(r"^[ㄱ-ㆎ\s]+$")  # 'ㄱ' 처럼 글자가 되다 만 자음·모음만 있는 검색어는 찾지 않는다
GRP_ORDER = {"식물성": 0, "동물성": 1, "미생물": 2, "기타": 3, "": 4}
SCOPES = ("name", "sci", "part", "cond")


def _norm(s):
    return re.sub(r"[\s\-‐‑–·ㆍ,]+", "", s or "").lower()


def _load():
    global _DATA
    if _DATA is not None:
        return _DATA
    raw = json.loads((HERE / "foodmat.json").read_text(encoding="utf-8"))
    recs = raw["records"]
    for r in recs:
        r["_n"] = _norm(r["name"])
        r["_alt"] = [_norm(a) for a in r["alt"]]
        r["_sci"] = [_norm(s) for s in r["sci"]]
        r["_part"] = _norm(" ".join(f'{p["n"]} {p["herb"]}' for p in r["parts"]))
        r["_cond"] = _norm(r["cond"] + " " + r["rem"])
    by_name = {}
    for r in recs:
        by_name.setdefault(r["_n"], []).append(r["i"])
    _DATA = {
        "recs": recs,
        "by_name": by_name,
        "notes": raw["notes"],
        "bp": raw["bp"],
        "source": raw.get("source", ""),
        "sorted": sorted(recs, key=lambda r: (0 if "가" <= r["name"][:1] <= "힣" else 1, r["name"], r["bp"], r["i"])),  # 한글 이름이 먼저, 영문(미생물 학명 등)은 뒤
    }
    return _DATA


def _brief(r):
    """목록·검색 결과 한 줄에 필요한 것만"""
    return {"i": r["i"], "name": r["name"], "mk": r["mk"], "bp": r["bp"], "grp": r["grp"],
            "alt": r["alt"], "sci": r["sci"][:2], "sci_i": r.get("sci_i", [])[:2]}


def _filter_args():
    bps = {int(x) for x in request.args.get("bp", "1,2,3").split(",") if x.strip() in ("1", "2", "3")}
    grps = {x for x in request.args.get("grp", "식물성,동물성,미생물,기타").split(",") if x in GRP_ORDER}
    return bps, grps


def _allowed(r, bps, grps):
    return r["bp"] in bps and (r["bp"] == 3 or r["grp"] in grps)  # 별표 3 은 분류가 없다


@fp.route("/")
def index():
    d = _load()
    c = Counter(r["bp"] for r in d["recs"])
    return render_template("fp.html", total=len(d["recs"]), c1=c[1], c2=c[2], c3=c[3])


@fp.route("/api/list")
def api_list():
    d = _load()
    bps, grps = _filter_args()
    return jsonify([_brief(r) for r in d["sorted"] if _allowed(r, bps, grps)])


def _rank(r, q, scopes):
    """작을수록 앞. 맞는 곳이 없으면 None"""
    best = None

    def put(v):
        nonlocal best
        if best is None or v < best:
            best = v
    if "name" in scopes:
        if r["_n"] == q:
            put(0)
        elif r["_n"].startswith(q):
            put(1)
        elif q in r["_n"]:
            put(2)
        for a in r["_alt"]:
            if a == q:
                put(3)
            elif a.startswith(q):
                put(4)
            elif q in a:
                put(5)
    if "sci" in scopes:
        for s in r["_sci"]:
            if s == q:
                put(6)
            elif s.startswith(q):
                put(7)
            elif q in s:
                put(8)
    if "part" in scopes and q in r["_part"]:
        put(9)
    if "cond" in scopes and q in r["_cond"]:
        put(10)
    return best


LIMIT = 1500


@fp.route("/api/search")
def api_search():
    d = _load()
    q0 = request.args.get("q", "").strip()
    scopes = [s for s in request.args.get("scope", "name,sci").split(",") if s in SCOPES]
    bps, grps = _filter_args()
    out = {"q": q0, "total": 0, "items": [], "truncated": False}
    if not q0 or JAMO_ONLY.match(q0) or not scopes:
        return jsonify(out)
    q = _norm(q0)
    if not q:
        return jsonify(out)
    hits = []
    for r in d["recs"]:
        if not _allowed(r, bps, grps):
            continue
        k = _rank(r, q, scopes)
        if k is not None:
            hits.append((k, r))
    hits.sort(key=lambda t: (t[0], t[1]["name"], t[1]["bp"], t[1]["i"]))
    out["total"] = len(hits)
    out["truncated"] = len(hits) > LIMIT
    out["items"] = [dict(_brief(r), k=k) for k, r in hits[:LIMIT]]
    return jsonify(out)


@fp.route("/api/detail")
def api_detail():
    d = _load()
    try:
        i = int(request.args.get("i", ""))
        r = d["recs"][i]
    except (ValueError, IndexError):
        abort(404)
    same = [_brief(o) for j in d["by_name"].get(r["_n"], []) if j != i for o in [d["recs"][j]]]
    notes = d["notes"].get(f'{r["bp"]}:{r["grp"]}', [])
    keep = ("i", "no", "bp", "grp", "name", "mk", "alt", "sci", "sci_i", "parts", "rem", "cond", "ref6", "note3")
    rec = {k: r[k] for k in keep if k in r}
    rec["bp_title"] = d["bp"].get(str(r["bp"]), "")
    return jsonify({"rec": rec, "same": same, "notes": notes})
