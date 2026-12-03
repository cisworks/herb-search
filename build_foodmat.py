"""[별표 1~3] 식품에 사용할 수 있는 원료 목록(hwpx)을 읽어 foodmat.json 으로 만든다(식품원료 검색 /fp 에서 쓴다).

    python build_foodmat.py [원료목록 hwpx] [별표 6 hwpx]

hwpx 는 .gitignore 에 들어 있어 서버(PythonAnywhere)에는 올라가지 않으므로, 이 스크립트로 만든 foodmat.json(커밋 대상)을 앱이 읽는다.
원료목록이 개정되면 새 hwpx 로 이 스크립트를 다시 실행하면 된다.

foodmat.json 구조
  records: [{i, no, bp, grp, name, mk, alt[], sci[], parts[{n, mk, herb}], rem, cond, ref6}]
      i     목록 안의 순번(0부터)               no   고유번호 (A가000100 등)
      bp    별표 번호 1·2·3                     grp  분류 식물성/동물성/미생물/기타 (별표 3 은 '')
      name  명칭(※ 표시는 떼어 낸다)            mk   명칭에 ※ 가 붙었는지
      alt   기타명칭 또는 시장명칭 목록           sci  학명 또는 특성 목록
      parts 사용부위 [{n: 부위, mk: ※ 여부, herb: 생약명}]
      rem   비고(별표 1 미생물만)                cond 사용조건(별표 3 은 제조·사용 조건, 줄 구분은 \\n, <제조 조건>/<사용 조건> 머리말 포함)
      ref6  별표 6(잔류허용기준 설정이 필요없는 물질) 생약재 목록에 같은 이름이 있으면 그 항목 이름
  notes:  {"1:식물성": [표 아래 설명문], ... , "3:": [...]}   (※ 표시 설명 등)
  bp:     {"1": 제목, "2": 제목, "3": 제목}
"""
import glob
import json
import re
import sys
from pathlib import Path

from build_pesticide import read_items

HERE = Path(__file__).resolve().parent
GRP = {"가": "식물성", "나": "동물성", "다": "미생물", "라": "기타"}
BP_TITLE = {
    "1": "식품에 사용할 수 있는 원료",
    "2": "식품에 제한적으로 사용할 수 있는 원료",
    "3": "한시적 기준·규격에서 전환된 원료",
}
ID_RE = re.compile(r"^[ABC][가나다라]?\d{4,}$")


def join_lines(lines):
    """셀 안의 줄들을 한 줄로 잇는다(줄바꿈은 글자가 넘어간 것이라 공백으로 잇고, 줄 끝이 '-' 이면 붙여 쓴다)."""
    out = ""
    for ln in lines:
        ln = ln.replace("　", " ").strip()
        if not ln:
            continue
        if out and not out.endswith("-"):
            out += " "
        out += ln
    out = re.sub(r"\s+", " ", out).strip()
    return "" if out in ("-", "－") else out


def split_top(s, seps=","):
    """괄호 밖의 구분 글자로 나눈다."""
    parts, depth, cur = [], 0, ""
    for ch in s:
        if ch in "([（［":
            depth += 1
        elif ch in ")]）］":
            depth = max(0, depth - 1)
        if ch in seps and depth == 0:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    parts.append(cur)
    return [p.strip() for p in parts if p.strip()]


def parse_parts(text):
    """'뿌리줄기※(노근), 순' -> [{n:'뿌리줄기', mk:True, herb:'노근'}, {n:'순'}]. ※ 뒤의 (…)는 생약명이고, 그 밖의 (…)는 부위 설명('열매(씨 포함)')이다."""
    res = []
    for p in split_top(text, ","):
        if "※" in p:
            n, rest = p.split("※", 1)
            m = re.match(r"^\s*[\(（](.*)[\)）]\s*$", rest)
            res.append({"n": n.strip(), "mk": True, "herb": m.group(1).strip() if m else rest.strip()})
        else:
            res.append({"n": p, "mk": False, "herb": ""})
    return res


def parse_list(text, seps):
    return [s for s in split_top(text, seps) if s and s not in ("-", "－")]


def col_index(header):
    """표 머리글 -> {필드: 칸 번호}"""
    idx = {}
    for i, cell in enumerate(header):
        t = re.sub(r"\s+", "", " ".join(cell))
        if t.startswith("고유"):
            idx["no"] = i
        elif t.startswith("명칭"):
            idx["name"] = i
        elif t.startswith("기타명칭"):
            idx["alt"] = i
        elif t.startswith("학명"):
            idx["sci"] = i
        elif t.startswith("사용부위") or t.startswith("사용/부위"):
            idx["part"] = i
        elif "조건" in t:
            idx["cond"] = i
        elif t.startswith("비고"):
            idx["rem"] = i
    return idx


def ref6_names(path):
    """별표 6 아래의 '* 생약재(72종) : 갈근(The root of a kudzu), …' 에서 {한글 이름: 항목 전체}"""
    out = {}
    if not path:
        return out
    for k, v in read_items(path):
        if k == "p" and "생약재" in v and ":" in v:
            for p in split_top(v.split(":", 1)[1], ","):
                ko = re.split(r"[\(（]", p)[0]
                for alt in ko.split("/"):
                    a = re.sub(r"[\s※]", "", alt)
                    if a:
                        out.setdefault(a, p.strip())
    return out


def build(path5, path6=None):
    items = read_items(path5)
    ref6 = ref6_names(path6)
    records, notes = [], {}
    last_key = None
    for kind, val in items:
        if kind == "p":
            m = re.match(r"^\s*\*주\d+\.\s*(.*)", val.strip())
            if m and last_key is not None:
                notes.setdefault(last_key, []).append(m.group(1).strip())
            continue
        header = val[0]
        idx = col_index(header)
        prev = None
        for row in val[1:]:
            first = join_lines(row[0]) if row and row[0] else ""
            if len(row) >= 4 and ID_RE.match(first):
                bp = {"A": 1, "B": 2, "C": 3}[first[0]]
                grp = GRP.get(first[1], "") if bp != 3 else ""
                last_key = f"{bp}:{grp}"
                cell = lambda k: join_lines(row[idx[k]]) if k in idx and idx[k] < len(row) else ""
                name = cell("name")
                mk = "※" in name or "*주" in name
                nm = re.sub(r"\s*[※]|\*주\d+", "", name).strip()
                part_txt = cell("part")
                rec = {
                    "i": len(records), "no": first, "bp": bp, "grp": grp, "name": nm, "mk": "※" in name,
                    "alt": parse_list(cell("alt"), ",/"),
                    "sci": parse_list(" ".join(row[idx["sci"]]) if "sci" in idx else "", "/"),
                    "parts": parse_parts(part_txt) if part_txt else [],
                    "rem": cell("rem"), "cond": cell("cond"),
                }
                rec["sci"] = [re.sub(r"\s+", " ", s) for s in rec["sci"]]
                if "*주" in name:
                    rec["note3"] = True
                a = re.sub(r"[\s※]", "", nm)
                if a in ref6:
                    rec["ref6"] = ref6[a]
                records.append(rec)
                prev = rec
            elif prev is not None and len(row) == 1 and (not first.startswith("상기") and "※ 표시" not in first and "인정하는" not in first and "다만," not in first and "미생물 원료 이외" not in first):
                # 별표 3: 앞 원료의 조건 설명이 표 칸을 넘어 따로 한 줄이 된 경우
                prev["cond"] = (prev["cond"] + "\n" + join_lines(row[0])).strip()
            elif prev is not None and len(row) == 2 and not ID_RE.match(first):
                # 별표 3: 앞 원료의 사용부위·조건이 한 줄 더 이어진 경우(사용부위 + 조건)
                p = join_lines(row[0])
                if p:
                    prev["parts"].extend(parse_parts(p))
                prev["cond"] = (prev["cond"] + "\n" + (f"[{p}] " if p else "") + join_lines(row[1])).strip()
            elif len(row) == 1:
                # 표 맨 아래의 설명문(※ 표시 설명, 미생물 원료 안내 등)
                txt = join_lines(row[0])
                if txt:
                    notes.setdefault(last_key, []).append(txt)
    return {"records": records, "notes": notes, "bp": BP_TITLE}


def main():
    src5 = sys.argv[1] if len(sys.argv) > 1 else (glob.glob(str(HERE / "식품검색" / "5.*원료목록*.hwpx")) or [None])[0]
    src6 = sys.argv[2] if len(sys.argv) > 2 else (glob.glob(str(HERE / "식품검색" / "8.*설정이 필요없는 물질*.hwpx")) or [None])[0]
    if not src5:
        raise SystemExit("원료목록 hwpx 파일을 찾지 못했습니다.")
    data = build(src5, src6)
    data["source"] = Path(src5).name
    out = HERE / "foodmat.json"
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    from collections import Counter
    c = Counter((r["bp"], r["grp"]) for r in data["records"])
    print("원료 %d건 -> %s  %s" % (len(data["records"]), out.name, dict(c)))
    print("설명문:", {k: len(v) for k, v in data["notes"].items()})
    print("별표6 겹침:", [(r["name"], r["ref6"][:12]) for r in data["records"] if r.get("ref6")])


if __name__ == "__main__":
    main()
