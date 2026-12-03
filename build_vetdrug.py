"""[별표 5] 식품 중 동물용의약품의 잔류허용기준과 [별표 6] 잔류허용기준 설정이 필요없는 물질(hwpx)을 읽어 JSON 으로 만든다.

    python build_vetdrug.py [별표 5 hwpx] [별표 6 hwpx]

hwpx 는 .gitignore 에 들어 있어 서버(PythonAnywhere)에는 올라가지 않으므로, 이 스크립트로 만든 vetdrug_mrl.json, exempt_list.json(커밋 대상)을 앱이 읽는다.
기준이 개정되면 새 hwpx 로 이 스크립트를 다시 실행하면 된다.

vetdrug_mrl.json 구조
  drugs: [{id, no, ko, en, extra, cat, defs[], rows[[식품명, 기준값(문자), 표시기호]], see, notes[]}]
      no 고시의 번호, cat 용도(항균제 등), extra 이름 뒤 보충 설명, see 다른 물질의 기준에 따른다는 문구
  notes: {'†': 설명}
exempt_list.json 구조
  groups: [{key, title, items[{ko, en}]}]   key: pest(농약 유효성분) / vet(동물용의약품) / herb(생약재)
"""
import glob
import json
import re
import sys
from pathlib import Path

from build_pesticide import read_items

HERE = Path(__file__).resolve().parent
HEAD_RE = re.compile(r"^\s*\((\d+)\)\s*(.+?)\s*:\s*(.*?)\s*$")
MARK_RE = re.compile(r"†")


def clean(s):
    return re.sub(r"\s+", " ", (s or "").replace("　", " ")).strip()


def split_name(text):
    """'가미스로마이신(Gamithromycin)' -> ('가미스로마이신', 'Gamithromycin', '')  괄호 뒤에 더 붙은 말은 extra 로"""
    text = clean(text)
    i = text.find("(")
    if i < 0:
        return text, "", ""
    depth, j = 0, -1
    for k in range(i, len(text)):
        if text[k] == "(":
            depth += 1
        elif text[k] == ")":
            depth -= 1
            if depth == 0:
                j = k
                break
    if j < 0:
        return text[:i].strip(), text[i + 1:].strip(), ""
    return text[:i].strip(), text[i + 1:j].strip(), text[j + 1:].strip()


def split_top(s, seps=","):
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


def split_value(v):
    """'0.002†' -> ('0.002', '†'), '불검출' -> ('불검출', '')"""
    v = clean(v)
    mark = "".join(MARK_RE.findall(v))
    return MARK_RE.sub("", v).strip(), mark


def build5(path):
    items = read_items(path)
    drugs, notes = [], {}
    cur = None
    warn = []
    for kind, val in items:
        if kind == "p":
            t = clean(val)
            if not t or t.startswith("[별표") or t.startswith("식품 중 동물용의약품의 잔류허용기준"):
                continue
            m = HEAD_RE.match(t)
            if m and re.match(r"^\s*\(\d+\)", t):
                ko, en, extra = split_name(m.group(2))
                cur = {"id": len(drugs), "no": int(m.group(1)), "ko": ko, "en": en, "extra": extra, "cat": m.group(3),
                       "defs": [], "rows": [], "see": "", "notes": []}
                drugs.append(cur)
            elif t.startswith("◎"):
                if cur:
                    cur["defs"].append(re.sub(r"^◎\s*잔류물의 정의\s*:\s*", "", t))
            elif re.match(r"^\*\s*주\s*\d+\.", t):
                notes["†"] = re.sub(r"^\*\s*주\s*\d+\.\s*", "", t)
            elif t.startswith("*"):
                if cur:
                    cur["notes"].append(t.lstrip("* ").strip())
            elif cur and "따른다" in t:
                cur["see"] = t
            elif cur:
                warn.append(("미분류 문단", cur["no"], t[:60]))
        else:
            if cur is None:
                continue  # 표 맨 위의 머리글 표(식품명 / ㎎/㎏)
            for row in val:
                for ci in range(0, len(row) - 1, 2):
                    names = [clean(x) for x in row[ci] if clean(x)]
                    vals = [clean(x) for x in row[ci + 1] if clean(x)]
                    if not names and not vals:
                        continue
                    if len(names) != len(vals):
                        # 한 칸에 '소근육 / 소지방' 처럼 슬래시로 이어 쓴 경우를 줄로 풀어 본다
                        nn = [x.strip() for n in names for x in n.split(" / ")] if len(names) == 1 else names
                        vv = [x.strip() for v in vals for x in v.split(" / ")] if len(vals) == 1 else vals
                        if len(nn) == len(vv):
                            names, vals = nn, vv
                        else:
                            warn.append(("칸 수 불일치", cur["no"], names, vals))
                            continue
                    for n, v in zip(names, vals):
                        value, mark = split_value(v)
                        cur["rows"].append([n, value, mark])
    return {"drugs": drugs, "notes": notes}, warn


def build6(path):
    items = read_items(path)
    groups = []
    title = "농약(유효성분)"
    tables = 0
    for kind, val in items:
        if kind == "p":
            t = clean(val)
            if t == "동물용의약품":
                title = "동물용의약품"
            elif t.startswith("* 생약재") or t.startswith("*생약재"):
                body = t.split(":", 1)[1] if ":" in t else ""
                lst = []
                for p in split_top(body, ","):
                    ko, en, extra = split_name(p)
                    lst.append({"ko": ko, "en": en, "extra": extra, "full": p})
                groups.append({"key": "herb", "title": "생약재", "items": lst})
        else:
            lst = []
            for row in val[1:]:  # 머리글(번호 / 유효성분) 건너뜀
                if len(row) < 2:
                    continue
                ko, en, extra = split_name(" ".join(row[1]))
                if ko or en:
                    lst.append({"ko": ko, "en": en, "extra": extra, "full": clean(" ".join(row[1]))})
            tables += 1
            groups.append({"key": "pest" if tables == 1 else "vet", "title": title if tables > 1 else "농약(유효성분)", "items": lst})
    order = {"pest": 0, "vet": 1, "herb": 2}
    groups.sort(key=lambda g: order[g["key"]])
    return {"groups": groups}


def main():
    src5 = sys.argv[1] if len(sys.argv) > 1 else (glob.glob(str(HERE / "식품검색" / "7.*동물용의약품*.hwpx")) or [None])[0]
    src6 = sys.argv[2] if len(sys.argv) > 2 else (glob.glob(str(HERE / "식품검색" / "8.*설정이 필요없는 물질*.hwpx")) or [None])[0]
    if not src5 or not src6:
        raise SystemExit("별표 5·6 hwpx 파일을 찾지 못했습니다.")
    d5, warn = build5(src5)
    d5["source"] = Path(src5).name
    (HERE / "vetdrug_mrl.json").write_text(json.dumps(d5, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    d6 = build6(src6)
    d6["source"] = Path(src6).name
    (HERE / "exempt_list.json").write_text(json.dumps(d6, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("동물용의약품 %d종, 식품별 기준 %d건" % (len(d5["drugs"]), sum(len(x["rows"]) for x in d5["drugs"])))
    print("설정 불필요:", {g["key"]: len(g["items"]) for g in d6["groups"]})
    for w in warn:
        print("경고:", w)


if __name__ == "__main__":
    main()
