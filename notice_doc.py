"""고시·예규 hwpx(고시검색 폴더) -> 설명창에 보일 HTML.

약전·생규집 hwpx 와 달리 규정 문서(제1장 총칙, 제1조(목적) ...)라서, 문단 글과 표만 차례로 읽어 HTML 로 만든다.
  - 문단: 비어 있지 않은 것만. 첫 문단은 문서 제목, "제N장"·"부 칙"은 장 제목, "제N조(제목)"의 앞부분은 굵게, 번호(1. 가. 1) 가) ①)는 단계별로 들여 쓴다.
    "제정/개정/일부개정 2014. 2.17 ..." 같은 개정 이력 줄은 오른쪽 정렬·작은 글자로 한다.
  - [별표 N] 은 제목 블록(번호, 제목, "(제4조 제1항 관련)")으로 묶고 그 아래 항목을 계층으로 둔다.
    별표 안에서 "1. 처방이름" 다음에 【출 전】 줄이 오는 항목은 처방 제목 + 항목(【출 전】【조 성】【용 법】...) 묶음으로 계층화한다.
  - 표: hp:tbl 을 <table>(칸 합치기 colSpan/rowSpan 포함)로. 같은 머리 행으로 이어지는 연속 표는 한 표로 합치고 머리 행은 <th> 로 한다.
    "연번 처방명 출전 | 연번 처방명 출전"처럼 같은 칸 묶음이 좌우로 나란한 표는 묶음마다 떼어 세로로 이어(1~25 아래에 26~50, 이어서 51~100) 연번·처방명·출전만 있는 한 표로 만든다.
    그 목록 표의 처방명·출전 오른쪽에 처방 본문에서 찾은 한자를 괄호로 붙이고, 처방명은 그 처방 본문으로 가는 링크로 한다.
    【조 성】 아래 약재·분량 표는 약재마다 한 줄로 풀고 분량은 정수/소수/단위를 칸으로 나눠 세로로 맞춘다. 그림은 넣지 않는다.
"""

import re
import zipfile
from html import escape
from pathlib import Path
from xml.etree import ElementTree as ET

HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"

_CHAPTER_RE = re.compile(r"^(?:제\s*\d+\s*(?:장|절|편)(?:\s|$)|부\s*칙$)")
_ARTICLE_RE = re.compile(r"^(제\s*\d+\s*조(?:의\s*\d+)?\s*\([^)]*\))")
_REV_RE = re.compile(r"^(?:제정|개정|일부개정|전부개정|전문개정)\s*\d{4}\s*\.")
_ANNEX_RE = re.compile(r"^\[별표\s*(\d+)\]$")
_ANNEX_REF_RE = re.compile(r"\(([^()]*관련)\)\s*$")
_RX_TITLE_RE = re.compile(r"^(\d+)\.\s*(\S.{0,40})$")
_FIELD_RE = re.compile(r"^(【[^】]*】)\s*(.*)$", re.S)
_LEVEL_RES = (
    (re.compile(r"^(\d+\.|[①-⑳]|\(\d+\))\s*"), 1),
    (re.compile(r"^([가-힣]\.|\d+\))\s*"), 2),
    (re.compile(r"^([가-힣]\)|\([가-힣]\))\s*"), 3),
)
_DOSE_RE = re.compile(r"^\s*(\d+(?:\.\d+)?(?:\s*[～~∼]\s*\d+(?:\.\d+)?)?)\s*([A-Za-z]+|[가-힣]+)?\s*$")
_NUM_RE = re.compile(r"^(\d+)(\.\d+)?$")

_cache = {}  # (경로, 크기, 수정 시각) -> html
_hangul = None  # 한자 -> 한글 읽기(예: "羌活" -> "강활") 함수. app.py 가 정해 준다(set_hangul_reader). 못 읽으면 None 을 돌려준다


def set_hangul_reader(fn):
    """한약처방의 약재 이름(한자) 앞에 붙일 한글 이름을 읽는 함수를 정한다."""
    global _hangul
    _hangul = fn


# ---- 읽기 -----------------------------------------------------------------------------------------
_DOTS = str.maketrans({"․": "·", "‧": "·", "⋅": "·", "･": "·", "ㆍ": "·"})  # 한글이 가운뎃점으로 쓰는 글자들(․ ‧ ⋅ ･ ㆍ): 웹 글꼴에서 마침표처럼 찍히거나 점이 떠 보이므로 보통 가운뎃점(·)으로


def _text_of(el):
    """hp:t 한 개의 글(탭·줄바꿈·고정폭 공백 표시 포함)."""
    return _text_raw(el).translate(_DOTS)


def _text_raw(el):
    out = []
    if el.text:
        out.append(el.text)
    for ch in el:
        tag = ch.tag.replace(HP, "")
        if tag == "tab":
            out.append("\t")
        elif tag == "lineBreak":
            out.append("\n")
        elif tag in ("fwSpace", "nbSpace"):
            out.append(" ")
        else:
            out.append(_text_raw(ch))
        if ch.tail:
            out.append(ch.tail)
    return "".join(out)


def _table_data(tbl):
    """표 -> [[{"lines": [칸 안의 문단 글...], "cs": 가로로 합친 칸 수, "rs": 세로로 합친 칸 수}, ...], ...]"""
    rows = []
    for tr in tbl.findall(f"{HP}tr"):
        cells = []
        for tc in tr.findall(f"{HP}tc"):
            span = tc.find(f"{HP}cellSpan")
            cs = int(span.get("colSpan", "1")) if span is not None else 1
            rs = int(span.get("rowSpan", "1")) if span is not None else 1
            lines = []
            for sub in tc.iter(f"{HP}p"):
                t = "".join(_text_of(x) for x in sub.iter(f"{HP}t")).strip()
                if t:
                    lines.append(t)
            cells.append({"lines": lines, "cs": cs, "rs": rs})
        rows.append(cells)
    return rows


def _norm_cell(c):
    return re.sub(r"\s+", "", "".join(c["lines"]))


# ---- 표 그리기 --------------------------------------------------------------------------------------
def _table_html(rows, header=True):
    """보통 표. header 이면 첫 행을 머리 행(<th>)으로."""
    out = []
    for ri, cells in enumerate(rows):
        tag = "th" if header and ri == 0 else "td"
        tds = []
        for c in cells:
            attrs = (f' colspan="{c["cs"]}"' if c["cs"] > 1 else "") + (f' rowspan="{c["rs"]}"' if c["rs"] > 1 else "")
            tds.append(f"<{tag}{attrs}>{'<br>'.join(escape(x) for x in c['lines'])}</{tag}>")
        out.append("<tr>" + "".join(tds) + "</tr>")
    return '<div class="nd-tblwrap"><table class="nd-tbl">' + "".join(out) + "</table></div>"


def _dose_html(text):
    """분량("3g", "1.5g", "3～5g")을 정수/소수/단위 칸으로 나눠, 줄마다 소수점과 단위가 세로로 맞게 한다."""
    m = _DOSE_RE.match(text)
    if not m:
        return f'<td class="nd-dose nd-dose-text">{escape(text)}</td>'
    num, unit = m.group(1).replace(" ", ""), m.group(2) or ""
    nm = _NUM_RE.match(num)
    if nm:
        integer, frac = nm.group(1), nm.group(2) or ""
        return f'<td class="nd-dose"><span class="nd-int">{integer}</span><span class="nd-frac">{frac}</span><span class="nd-unit">{escape(unit)}</span></td>'
    return f'<td class="nd-dose"><span class="nd-int nd-range">{escape(num)}</span><span class="nd-unit">{escape(unit)}</span></td>'


def _herb_html(name):
    """약재 이름 칸: 한자 원문 오른쪽에 한글 이름(읽을 수 있으면). "半 夏(薑制)" -> 원문 + "반하(강제)"."""
    if _hangul:
        compact = re.sub(r"\s+", "", name)
        m = re.match(r"^([^(（]+)(.*)$", compact)
        if m:
            kr = _hangul(m.group(1))
            if kr:
                suffix = m.group(2)
                if suffix:  # "(薑制)", "(去皮,薑酒炒)" 같은 법제 표시도 쉼표 단위로 읽을 수 있는 것은 한글로("(강제)"), 못 읽는 것은 한자 그대로
                    inner = suffix.strip("()（）")
                    kr += "(" + ",".join(_hangul(t) or t for t in inner.split(",")) + ")" if inner else suffix
                return f'<td class="nd-herb"><span class="nd-hj">{escape(name)}</span><span class="nd-hg">{escape(kr)}</span></td>'
    return f'<td class="nd-herb"><span class="nd-hj">{escape(name)}</span></td>'


def _comp_table_html(rows):
    """【조 성】 아래 약재·분량 표(한 행에 약재 이름 칸, 분량 칸이 줄줄이 쌓인 모양)를 약재마다 한 줄로 푼다. 모양이 다르면 None(보통 표로)."""
    if len(rows) != 1:
        return None
    cells = [c for c in rows[0] if c["lines"]]
    if len(cells) < 2 or len(cells) % 2:
        return None
    pairs = []
    for i in range(0, len(cells), 2):
        names, doses = cells[i], cells[i + 1]
        tokens = list(doses["lines"])
        if len(tokens) != len(names["lines"]):  # 한 줄에 분량이 둘 이상("2.1g 1.5g") 적힌 경우: 공백으로 나눠 약재 수와 맞춘다
            tokens = [t for line in doses["lines"] for t in line.split()]
        if len(tokens) != len(names["lines"]):
            return None
        if not any(_DOSE_RE.match(x) for x in tokens) and any(len(x) > 4 for x in tokens):  # 분량이 아닌 긴 글이면 보통 표로
            return None
        pairs.append((names, {"lines": tokens}))
    n = max(len(p[0]["lines"]) for p in pairs)
    out = []
    for i in range(n):
        tds = []
        for pi, (names, doses) in enumerate(pairs):
            if pi:
                tds.append('<td class="nd-gap"></td>')
            if i < len(names["lines"]):
                tds.append(_herb_html(names["lines"][i]) + _dose_html(doses["lines"][i]))
            else:
                tds.append('<td class="nd-herb"></td><td class="nd-dose"></td>')
        out.append("<tr>" + "".join(tds) + "</tr>")
    return '<div class="nd-tblwrap"><table class="nd-comp">' + "".join(out) + "</table></div>"


def _list_table_html(rows, rx):
    """목록 표(연번 처방명 출전)의 한 묶음: 머리 행 <th>, 처방명은 처방 본문으로 가는 링크 + 한자(괄호), 출전에도 한자(괄호)."""
    head = [_norm_cell(c) for c in rows[0]]
    out = []
    for ri, cells in enumerate(rows):
        if ri == 0:
            out.append("<tr>" + "".join(f"<th>{escape(' '.join(c['lines']))}</th>" for c in cells) + "</tr>")
            continue
        num = "".join(cells[0]["lines"]).strip() if cells else ""
        info = rx.get(int(num)) if num.isdigit() else None
        tds = []
        for ci, c in enumerate(cells):
            text = " ".join(c["lines"])
            if info and ci < len(head) and head[ci] == "처방명" and text:
                tds.append(
                    f'<td class="nd-rxname"><a class="nd-rx-link" href="#nd-rx-{num}" data-rx="{num}" title="{num}번 처방으로 이동">{escape(text)}</a>'
                    + (f'<span class="nd-hanja">({escape(info[0])})</span>' if info[0] else "") + "</td>"
                )
            elif info and ci < len(head) and head[ci] == "출전" and text:
                tds.append(f'<td>{escape(text)}' + (f'<span class="nd-hanja">({escape(info[1])})</span>' if info[1] else "") + "</td>")
            else:
                tds.append(f"<td>{escape(text)}</td>")
        out.append("<tr>" + "".join(tds) + "</tr>")
    return '<div class="nd-tblwrap"><table class="nd-tbl nd-list">' + "".join(out) + "</table></div>"


def _list_ko(blocks):
    """목록 표(연번 처방명 출전)에서 처방 번호 -> (한글 처방명, 한글 출전). 처방 본문 제목·출전 오른쪽에 한글로 붙인다."""
    ko = {}
    for b in blocks:
        if b["kind"] != "tbl" or not b.get("side") or not b["rows"]:
            continue
        head = [_norm_cell(c) for c in b["rows"][0]]
        if "처방명" not in head or "출전" not in head:
            continue
        ni, si = head.index("처방명"), head.index("출전")
        for r in b["rows"][1:]:
            num = "".join(r[0]["lines"]).strip() if r and r[0]["lines"] else ""
            if num.isdigit() and len(r) > max(ni, si):
                ko[int(num)] = (" ".join(r[ni]["lines"]).strip(), " ".join(r[si]["lines"]).strip())
    return ko


def _rx_info(blocks):
    """처방 번호 -> (한자 처방명, 한자 출전). "1. 加味溫膽湯" 다음 줄들에서 【출 전】 값을 찾는다."""
    info = {}
    n = len(blocks)
    for i, b in enumerate(blocks):
        if b["kind"] != "p":
            continue
        m = _RX_TITLE_RE.match(b["text"])
        nxt = blocks[i + 1] if i + 1 < n else None
        if not (m and nxt and nxt["kind"] == "p" and nxt["text"].startswith("【")):
            continue
        source = ""
        for j in range(i + 1, min(i + 6, n)):
            if blocks[j]["kind"] == "p":
                fm = _FIELD_RE.match(blocks[j]["text"])
                if fm and re.sub(r"\s+", "", fm.group(1)) == "【출전】":
                    source = fm.group(2).strip()
                    break
        info[int(m.group(1))] = (m.group(2).strip(), source)
    return info


# ---- 문단 그리기 --------------------------------------------------------------------------------------
def _clean(text):
    return re.sub(r"[ \t]+", " ", text.replace("\xa0", " ")).strip()


def _para_html(text):
    t = escape(text)
    if _REV_RE.match(text):
        return f'<p class="nd-rev">{t}</p>'
    if _CHAPTER_RE.match(text):
        return f'<p class="nd-chap">{t}</p>'
    m = _ARTICLE_RE.match(text)
    if m:
        return f'<p class="nd-p"><b>{escape(m.group(1))}</b>{escape(text[m.end():])}</p>'
    m = _FIELD_RE.match(text)
    if m:
        return f'<p class="nd-p nd-field"><b>{escape(m.group(1))}</b> {escape(m.group(2))}</p>'
    for rx, level in _LEVEL_RES:
        lm = rx.match(text)
        if lm:  # 번호(머리글)와 설명글을 칸으로 나눠, 설명글이 여러 줄이어도 다음 줄이 첫 줄 설명글과 같은 세로선에서 시작하게 한다
            mk = lm.group(1)
            # 번호와 본문 사이 간격을 9px 로 같게 하려고(css) 번호 모양별로 칸 폭을 달리한다: ① 같은 동그라미 숫자(nd-mk-c), "10." 처럼 긴 번호(nd-mk-w: 칸보다 넓어 본문에 붙으므로 왼쪽으로 내민다)
            wide = " nd-mk-c" if re.fullmatch(r"[①-⑳]", mk) else " nd-mk-w" if len(mk) >= 3 else ""
            return f'<p class="nd-p nd-i{level}"><span class="nd-mk{wide}">{escape(mk)}</span><span class="nd-tx">{escape(text[lm.end():])}</span></p>'
    return f'<p class="nd-p">{t}</p>'


def _blocks(path):
    """문서의 문단·표를 차례로 {"kind": "p"/"tbl", ...} 로."""
    blocks = []
    with zipfile.ZipFile(path, "r") as zf:
        names = sorted(n for n in zf.namelist() if re.match(r"Contents/section\d+\.xml$", n))
        for name in names:
            root = ET.fromstring(zf.read(name))
            for p in root.findall(f"{HP}p"):
                texts, tables = [], []
                for run in p.findall(f"{HP}run"):  # 문단 바로 아래의 글줄만(표 칸 안의 글은 _table_data 가 읽는다)
                    for ch in run:
                        tag = ch.tag.replace(HP, "")
                        if tag == "t":
                            texts.append(_text_of(ch))
                        elif tag == "tbl":
                            tables.append(_table_data(ch))
                text = _clean("".join(texts))
                if text:
                    blocks.append({"kind": "p", "text": text})
                for rows in tables:
                    blocks.append({"kind": "tbl", "rows": rows})
    return blocks


def _unpair(rows):
    """"연번 처방명 출전 | 연번 처방명 출전"처럼 같은 칸 묶음이 좌우로 나란한 표를 묶음마다 떼어 세로로 잇는다(왼쪽 묶음의 줄들 아래에 오른쪽 묶음의 줄들). 그런 표가 아니면 None."""
    if len(rows) < 2 or len(rows[0]) < 4 or len(rows[0]) % 2:
        return None
    k = len(rows[0]) // 2
    head = [_norm_cell(c) for c in rows[0]]
    if head[:k] != head[k:] or any(len(r) != 2 * k for r in rows):
        return None
    data = rows[1:]
    return [rows[0][:k]] + [r[:k] for r in data] + [r[k:] for r in data]


def _merge_tables(blocks):
    """바로 이어지는 표가 같은 머리 행으로 시작하면(쪽이 넘어가며 머리 행을 되풀이한 표) 한 표로 합친다.
    다만 좌우 묶음 표(_unpair)는 묶음을 떼어 side 표시를 하고, 이어지는 side 표들은 렌더링에서 머리 행 하나의 한 표로 잇는다."""
    out = []
    for b in blocks:
        if b["kind"] == "tbl":
            un = _unpair(b["rows"])
            if un is not None:
                b = {"kind": "tbl", "rows": un, "side": True}
                out.append(b)
                continue
        prev = out[-1] if out else None
        if (
            b["kind"] == "tbl" and prev and prev["kind"] == "tbl" and not prev.get("side") and prev["rows"] and b["rows"]
            and [_norm_cell(c) for c in prev["rows"][0]] == [_norm_cell(c) for c in b["rows"][0]]
        ):
            prev["rows"] = prev["rows"] + b["rows"][1:]
            continue
        out.append(b)
    return out


def hwpx_to_html(path):
    """hwpx 한 개를 HTML 조각(<div class="notice-doc">...)으로 읽는다. 같은 파일(크기·수정 시각 같음)은 한 번만 읽는다."""
    path = Path(path)
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns, _hangul is not None)
    if key in _cache:
        return _cache[key]
    blocks = _merge_tables(_blocks(path))
    rx_info = _rx_info(blocks)
    list_ko = _list_ko(blocks)
    out = []
    state = {"annex": False, "rx": False, "rxn": 0}

    def close_rx():
        if state["rx"]:
            out.append("</div>")
            state["rx"] = False

    def close_annex():
        close_rx()
        if state["annex"]:
            out.append("</section>")
            state["annex"] = False

    first_text = True
    i, n = 0, len(blocks)
    after_comp = False  # 바로 앞 문단이 【조 성】 인가
    while i < n:
        b = blocks[i]
        if b["kind"] == "tbl":
            if b.get("side"):  # 좌우 묶음 표에서 떼어 낸 표들: 이어지는 것을 머리 행 하나의 한 표(연번 1~100)로 잇는다
                rows = [b["rows"][0]]
                while i < n and blocks[i]["kind"] == "tbl" and blocks[i].get("side"):
                    rows += blocks[i]["rows"][1:]
                    i += 1
                out.append(_list_table_html(rows, rx_info))
                after_comp = False
                continue
            html = _comp_table_html(b["rows"]) if after_comp else None
            out.append(html or _table_html(b["rows"]))
            after_comp = False
            i += 1
            continue
        text = b["text"]
        after_comp = text.startswith("【조") and "성" in text[:6]
        if first_text:
            out.append(f'<p class="nd-title">{escape(text)}</p>')
            first_text = False
            i += 1
            continue
        m = _ANNEX_RE.match(text)
        if m:  # [별표 N] + 제목 줄(들) + "(... 관련)" 을 한 제목 블록으로
            close_annex()
            lines = []
            j = i + 1
            while j < n and blocks[j]["kind"] == "p" and len(lines) < 3 and not _LEVEL_RES[0][0].match(blocks[j]["text"]):
                lines.append(blocks[j]["text"])
                if _ANNEX_REF_RE.search(blocks[j]["text"]):
                    j += 1
                    break
                j += 1
            joined = " ".join(lines)
            ref_m = _ANNEX_REF_RE.search(joined)
            ref = f"({ref_m.group(1)})" if ref_m else ""
            title = joined[: ref_m.start()].strip() if ref_m else joined.strip()
            out.append(
                f'<section class="nd-annex"><h3 class="nd-annex-head"><span class="nd-annex-no">{escape(text)}</span>'
                f'<span class="nd-annex-title">{escape(title)}</span><span class="nd-annex-ref">{escape(ref)}</span></h3>'
            )
            state["annex"] = True
            i = j
            continue
        if state["annex"]:
            tm = _RX_TITLE_RE.match(text)
            nxt = blocks[i + 1] if i + 1 < n else None
            if tm and nxt and nxt["kind"] == "p" and nxt["text"].startswith("【"):  # 처방 제목: "1. 加味溫膽湯" + 다음 줄 【출 전】
                close_rx()
                name_ko = list_ko.get(int(tm.group(1)), ("", ""))[0]  # 제목 한자 오른쪽에 한글 처방명(목록 표의 처방명)
                out.append(
                    f'<div class="nd-rx" id="nd-rx-{tm.group(1)}"><p class="nd-rx-title"><span class="nd-rx-no">{tm.group(1)}.</span>'
                    f'<span class="nd-rx-name">{escape(tm.group(2))}</span>'
                    + (f'<span class="nd-rx-ko">{escape(name_ko)}</span>' if name_ko else "") + "</p>"
                )
                state["rx"] = True
                state["rxn"] = int(tm.group(1))
                i += 1
                continue
        if state["rx"]:
            fm = _FIELD_RE.match(text)
            if fm and re.sub(r"\s+", "", fm.group(1)) == "【출전】":  # 출전 한자 오른쪽에 한글 출전(목록 표의 출전)
                src_ko = list_ko.get(state["rxn"], ("", ""))[1]
                out.append(
                    f'<p class="nd-p nd-field"><b>{escape(fm.group(1))}</b> {escape(fm.group(2))}'
                    + (f'<span class="nd-ko">{escape(src_ko)}</span>' if src_ko else "") + "</p>"
                )
                i += 1
                continue
        if _CHAPTER_RE.match(text):
            close_annex()
        out.append(_para_html(text))
        i += 1
    close_annex()
    result = '<div class="notice-doc">' + "".join(out) + "</div>"
    _cache.clear()  # 한 번에 한 파일만 들고 있는다(고시 문서 몇 개뿐이라 충분)
    _cache[key] = result
    return result


if __name__ == "__main__":
    import sys

    print(hwpx_to_html(sys.argv[1])[:3000])
