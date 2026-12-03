"""[별표 4] 식품 중 농약 잔류허용기준(hwpx)을 읽어 pesticide_mrl.json 으로 만든다.

    python build_pesticide.py [hwpx 파일 경로]

hwpx 는 .gitignore 에 들어 있어 서버(PythonAnywhere)에는 올라가지 않으므로, 이 스크립트로 만든 pesticide_mrl.json(커밋 대상)을 앱이 읽는다.
기준이 개정되면 새 hwpx 로 이 스크립트를 다시 실행하면 된다.

pesticide_mrl.json 구조
  pesticides: [{id, ko, en, defs[], foods[[식품명, 기준값(문자), 표시기호]], animals[[식품명, 값, 표시기호]], see, notes[]}]
  revoked:    기준이 폐지된 농약 [{no, ko, en, def, date}]
  notes:      표시 기호 뜻 {'†': ..., 'T': ...}
"""
import glob
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"
ANIMAL_RE = re.compile(r"^(?:(?:가금류|포유류|소|돼지|양|염소|말|닭|사슴)(?:고기|부산물|지방|간|신장|피부)|알|유|달걀|우유|유가공품)(?:\(.*\))?$|부산물")
VAL_RE = re.compile(r"^(.*?)\s*(\d+(?:\.\d+)?)\s*(.*)$")


IT_ON, IT_OFF = "", ""  # 이탤릭체 글자 앞뒤에 넣는 표시 글자(read_items(italic=True))


def italic_char_ids(z):
    """header.xml 에서 이탤릭체인 글자 모양(hh:charPr)의 번호 집합"""
    h = z.read("Contents/header.xml").decode("utf-8")
    return {m.group(1) for m in re.finditer(r'<hh:charPr [^>]*?\bid="(\d+)"[^>]*>(.*?)</hh:charPr>', h, re.S) if "<hh:italic" in m.group(2)}


def ptext(p, ital=None):
    """문단 하나의 글자. 글자 사이의 탭(hp:tab)은 \\t 로 바꾼다(탭 뒤의 값은 hp:tab 의 tail 에 들어 있다).
    ital(이탤릭체 글자 모양 번호 집합)을 주면 이탤릭체인 글자 덩어리를 IT_ON … IT_OFF 로 감싼다."""
    out = []
    for run in p.findall(HP + "run"):
        seg = []
        for ch in run:
            if ch.tag == HP + "t":
                seg.append(ch.text or "")
                for sub in ch:
                    if sub.tag == HP + "tab":
                        seg.append("\t")
                    seg.append(sub.tail or "")
        s = "".join(seg)
        if ital is not None and s and run.get("charPrIDRef") in ital:
            s = IT_ON + s + IT_OFF
        out.append(s)
    return "".join(out)


def cell_lines(tc, ital=None):
    res = []
    for p in tc.iter(HP + "p"):
        s = ptext(p, ital)
        if s.replace(IT_ON, "").replace(IT_OFF, "").strip():
            res.append(s)
    return res


def read_items(path, italic=False):
    z = zipfile.ZipFile(path)
    root = ET.fromstring(z.read("Contents/section0.xml"))
    ital = italic_char_ids(z) if italic else None
    items = []
    for p in root.findall(HP + "p"):
        tbls = list(p.iter(HP + "tbl"))
        if tbls:
            for t in tbls:
                items.append(("tbl", [[cell_lines(c, ital) for c in r.findall(HP + "tc")] for r in t.findall(HP + "tr")]))
        else:
            s = ptext(p, ital)
            if s.replace(IT_ON, "").replace(IT_OFF, "").strip():
                items.append(("p", s))
    return items


def split_title(title):
    """'글루포시네이트[Glufosinate(ammonium)]' -> ('글루포시네이트', 'Glufosinate(ammonium)')"""
    m = re.match(r"^(.*?)\s*[\(\[](.*)$", title)
    if not m:
        return title.strip(), ""
    en = m.group(2).strip()
    en = en[:-1] if en.endswith((")", "]")) else en
    return m.group(1).strip(), en.strip()


def parse_entry(line):
    """'가지\\t\\t0.3†' -> ('가지', '0.3', '†'). 값이 없으면 None."""
    s = line.replace("\t", " ").strip()
    m = VAL_RE.match(s)
    if not m or not m.group(1).strip():
        return None
    name, num, mark = m.group(1).strip(), m.group(2), m.group(3).strip()
    return name, num, mark


def build(path):
    items = read_items(path)
    recs, cur = [], None
    for k, v in items:
        if k == "p":
            m = re.match(r"\s*\((\d+)\)\s*(.*)", v)
            if m:
                cur = {"no": int(m.group(1)), "title": m.group(2).strip(), "defs": [], "tbls": []}
                recs.append(cur)
            elif cur is not None:
                cur["defs"].append(v.strip())
        elif cur is not None:
            cur["tbls"].append(v)

    notes = {}
    revoked = []
    pesticides = []
    for r in recs:
        ko, en = split_title(r["title"])
        defs, notes_r = [], []
        for d in r["defs"]:
            if d.startswith("주") or d.startswith("*주") or d.startswith("※"):
                # 마지막 농약 뒤에 붙은 표시 기호 설명(주1~주6)
                mm = re.match(r"\*?주\d\.\s*(?:상기\s*)?(.+)", d)
                if mm:
                    txt = mm.group(1)
                    key = re.match(r"(†|T|\([EFfR]\))", txt)
                    if key:
                        notes[key.group(1)] = re.sub(r"^(†|T|\([EFfR]\))\s*(?:표시된 기준은|：)?\s*", "", txt) if key.group(1) in ("†", "T") else txt
                continue
            defs.append(d)
        foods, animals, see, extra = [], [], None, []
        for t in r["tbls"]:
            is_revoked = bool(t and t[0] and t[0][0] and t[0][0][0].strip() == "연번")
            if is_revoked:
                for row in t[1:]:
                    cells = [" ".join(c).strip() for c in row]
                    if len(cells) >= 5 and cells[0].isdigit():
                        revoked.append({"no": int(cells[0]), "ko": cells[1], "en": cells[2].strip("()"), "def": cells[3], "date": cells[4]})
                continue
            for row in t:
                for cell in row:
                    for ln in cell:
                        if ln.strip() in ("식품명", "식품명 mg/kg"):
                            continue
                        e = parse_entry(ln)
                        s = ln.strip()
                        if e is None:
                            m2 = re.match(r"^\((.+) 제외\)$", s)
                            if m2 and (animals or foods):  # '(돼지부산물 제외)' 같은 덧말은 앞 항목 이름 뒤에 붙인다
                                tgt = animals[-1] if animals else foods[-1]
                                tgt[0] += " " + s
                            elif s and not s.isdigit() and s not in ("(", ")"):
                                extra.append(s)
                            continue
                        name, num, mark = e
                        if name.startswith("<") or "고시" in name:  # 개정 예고 문구는 값이 아니라 덧말
                            extra.append(s)
                            continue
                        (animals if ANIMAL_RE.search(name) else foods).append([name, num, mark])
        # '카보퓨란(Carbofuran)의 개별 ... 기준에 따른다' -> see
        for d in list(defs):
            m = re.match(r"^(.+?\))\s*의\s*개별.*(?:기준에\s*따른다)\.?$", d)
            if m:
                see = m.group(1).strip()
                defs.remove(d)
        pesticides.append({"id": r["no"], "ko": ko, "en": en, "defs": defs, "foods": foods, "animals": animals, "see": see, "notes": extra + notes_r})
    return {"pesticides": pesticides, "revoked": revoked, "notes": notes}


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else (glob.glob(str(HERE / "식품검색" / "6.*농약잔류허용기준*.hwpx")) or [None])[0]
    if not src:
        raise SystemExit("hwpx 파일을 찾지 못했습니다.")
    data = build(src)
    data["source"] = Path(src).name
    out = HERE / "pesticide_mrl.json"
    out.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    n = sum(len(p["foods"]) + len(p["animals"]) for p in data["pesticides"])
    print("농약 %d, 기준 %d건, 폐지 %d -> %s" % (len(data["pesticides"]), n, len(data["revoked"]), out.name))


if __name__ == "__main__":
    main()
