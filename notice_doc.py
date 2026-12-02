"""고시·예규 hwpx(고시검색 폴더) -> 설명창에 보일 HTML.

약전·생규집 hwpx 와 달리 규정 문서(제1장 총칙, 제1조(목적) ...)라서, 문단 글과 표만 차례로 읽어 간단한 HTML 로 만든다.
  - 문단: 비어 있지 않은 것만 <p>. 첫 문단은 문서 제목, "제N장"은 장 제목, "제N조(제목)"의 앞부분은 굵게, 번호(1. 가. 1) 가) ①)는 단계별로 들여 쓴다.
  - 표: hp:tbl 을 <table>(칸 합치기 colSpan/rowSpan 포함)로. 그림은 넣지 않는다.
"""

import re
import zipfile
from html import escape
from pathlib import Path
from xml.etree import ElementTree as ET

HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"

_CHAPTER_RE = re.compile(r"^제\s*\d+\s*(?:장|절|편)(?:\s|$)")
_ARTICLE_RE = re.compile(r"^(제\s*\d+\s*조(?:의\s*\d+)?\s*\([^)]*\))")
_LEVEL_RES = (
    (re.compile(r"^(?:\d+\.|[①-⑳]|\(\d+\))\s*"), 1),
    (re.compile(r"^(?:[가-힣]\.|\d+\))\s*"), 2),
    (re.compile(r"^(?:[가-힣]\)|\([가-힣]\))\s*"), 3),
)

_cache = {}  # (경로, 크기, 수정 시각) -> html


def _text_of(el):
    """hp:t 한 개의 글(탭·줄바꿈·고정폭 공백 표시 포함)."""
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
            out.append(_text_of(ch))
        if ch.tail:
            out.append(ch.tail)
    return "".join(out)


def _table_html(tbl):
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
                    lines.append(escape(t))
            attrs = (f' colspan="{cs}"' if cs > 1 else "") + (f' rowspan="{rs}"' if rs > 1 else "")
            cells.append(f"<td{attrs}>{'<br>'.join(lines)}</td>")
        rows.append("<tr>" + "".join(cells) + "</tr>")
    return '<div class="nd-tblwrap"><table class="nd-tbl">' + "".join(rows) + "</table></div>"


def _para_html(text, is_title):
    text = re.sub(r"[ \t]+", " ", text.replace("\xa0", " ")).strip()
    if not text:
        return ""
    t = escape(text)
    if is_title:
        return f'<p class="nd-title">{t}</p>'
    if _CHAPTER_RE.match(text):
        return f'<p class="nd-chap">{t}</p>'
    m = _ARTICLE_RE.match(text)
    if m:
        head = escape(m.group(1))
        return f'<p class="nd-p"><b>{head}</b>{escape(text[m.end():])}</p>'
    for rx, level in _LEVEL_RES:
        if rx.match(text):
            return f'<p class="nd-p nd-i{level}">{t}</p>'
    return f'<p class="nd-p">{t}</p>'


def hwpx_to_html(path):
    """hwpx 한 개를 HTML 조각(<div class="notice-doc">...)으로 읽는다. 같은 파일(크기·수정 시각 같음)은 한 번만 읽는다."""
    path = Path(path)
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key in _cache:
        return _cache[key]
    parts = []
    first = True
    with zipfile.ZipFile(path, "r") as zf:
        names = sorted(n for n in zf.namelist() if re.match(r"Contents/section\d+\.xml$", n))
        for name in names:
            root = ET.fromstring(zf.read(name))
            for p in root.findall(f"{HP}p"):
                texts, tables = [], []
                for run in p.iter(f"{HP}run"):
                    for ch in run:
                        tag = ch.tag.replace(HP, "")
                        if tag == "t":
                            texts.append(_text_of(ch))
                        elif tag == "tbl":
                            tables.append(_table_html(ch))
                text = "".join(texts)
                html = _para_html(text, first and bool(text.strip()))
                if html:
                    first = False
                    parts.append(html)
                parts.extend(tables)
    out = '<div class="notice-doc">' + "".join(parts) + "</div>"
    _cache.clear()  # 한 번에 한 파일만 들고 있는다(고시 문서 몇 개뿐이라 충분)
    _cache[key] = out
    return out


if __name__ == "__main__":
    import sys

    print(hwpx_to_html(sys.argv[1])[:3000])
