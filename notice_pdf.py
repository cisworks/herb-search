"""고시·예규 PDF 한 개를 설명창에 보일 HTML 로 바꾼다 (pymupdf).

PDF 보기(브라우저 PDF 뷰어) 대신 웹 페이지로 보이게 하려는 문서용이다. 글줄은 문단으로 묶고, 표는 쪽을 넘어 이어지면 한 표로 합치고,
수식·순서도처럼 글로 옮기기 어려운 부분은 그 자리를 그림(PNG)으로 잘라 넣는다. 결과는 notice_doc.py 가 만드는 hwpx 문서와 같은 .notice-doc 꾸밈을 쓴다.
쪽마다 어디를 그림으로 넣고 어디를 상자로 묶을지는 문서마다 달라서 DOCS 에 문서 파일 이름별로 적어 둔다(여기 없는 PDF 는 기존 PDF 보기로 연다).
"""
import base64
import re
import unicodedata
from html import escape

# 문서 파일 이름 -> 설정.
#   figures: {쪽: [(x0, y0, x1, y1[, 글자 pt]), ...]} 그림으로 잘라 넣을 자리(pt, 쪽 왼쪽 위 기준). 그 안의 글과 표는 버린다.
#     글자 pt 를 적으면 그림 속 글자가 본문 글자(1em)와 같은 크기가 되게 그림 너비를 정한다(순서도 등).
#   formulas: {쪽: [((x0, y0, x1, y1), html), ...]} 그림 대신 html 로 직접 쓴 수식. 그 자리의 글은 버린다.
#   boxes: [(시작 쪽, 시작 y, 끝 쪽, 끝 y, css 클래스)] 그 사이의 문단·표·그림을 상자로 묶는다.
#   plain_tables: 첫 줄을 머리글로 보지 않는 쪽.   no_tables: 표 찾기를 하지 않는 쪽.
#   toc_page: 목차 쪽(점선과 쪽 번호를 떼고 제목 링크로 바꾼다).   cover_page: 표지 쪽.
FORMULA = (
    '<div class="nd-formula"><span class="nd-fx"><span class="nd-fn"><i>ADI</i> × <i>M</i></span>'
    '<span class="nd-fd"><i>MDD</i> × 100</span></span></div>'
)
DOCS = {
    "한약(생약)의 기준 미설정 잔류농약 적부판정 해설서": {  # 파일 이름이 이 글로 시작하는 PDF (뒤의 "(식약처, 2023.04.05)" 등은 달라도 된다)
        "figures": {
            1: [(188, 666, 406, 718, 13)],  # 표지 아래 기관 로고(원문 비율: 본문 13pt 에 대해 너비 218pt)
            5: [(58, 108, 538, 456, 12)],  # 적부판정 순서도(글자 12pt = 본문 글자 크기에 맞춘다)
        },
        "formulas": {
            4: [((250, 419, 340, 457), FORMULA)],  # 위해평가 계산식 ADI×M / MDD×100
            5: [((66, 488, 142, 532), FORMULA)],
        },
        "boxes": [(4, 193, 4, 706, "nd-box"), (5, 458, 6, 292, "nd-box nd-box-y")],
        "plain_tables": {3},
        "no_tables": {1, 2, 4},
        "toc_page": 2,
        "cover_page": 1,
    },
}

_MARK = re.compile(r"^\s*(○|※|-|·|․|\d+\)|\d{1,2}\.(?=\s)|[가-하]\)|[①-⑳])\s*")  # (참고문헌의 "7. ..." 도 번호 줄: 둘째 줄부터 글자에 맞춰 들여 쓴다)
_PUA = re.compile("[-]")
_WS = re.compile(r"\s+")
_cache = {}


def _cfg_for(filename):
    """파일 이름에 맞는 설정(없으면 None). 이름이 DOCS 의 키로 시작하는 PDF 면 된다(유니코드 정규화·대소문자 차이는 무시)."""
    n = unicodedata.normalize("NFC", filename or "")
    if not n.lower().endswith(".pdf"):
        return None
    for key, cfg in DOCS.items():
        if n.startswith(unicodedata.normalize("NFC", key)):
            return cfg
    return None


def supports(filename):
    return _cfg_for(filename) is not None


def _bold(span):
    f = span["font"].lower()
    return bool(span["flags"] & 16) or "bold" in f or f.endswith("-bd") or "heavy" in f


def _line_obj(line):
    segs = []
    for s in line["spans"]:
        t = _PUA.sub("", s["text"])
        if t:
            segs.append((t, _bold(s)))
    text = "".join(t for t, _ in segs)
    if not text.strip():
        return None
    x0, y0, x1, y1 = line["bbox"]
    size = max(s["size"] for s in line["spans"])
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "size": size, "segs": segs, "text": text, "lead": len(text) - len(text.lstrip(" "))}


def _segs_html(segs):
    """(글, 굵게) 조각들 -> html. 겹친 공백은 하나로, 앞뒤 공백은 뗀다."""
    parts = []
    for t, b in segs:
        t = re.sub(r"[ \t　]+", " ", t)
        if parts and parts[-1][0].endswith(" ") and t.startswith(" "):
            t = t[1:]
        if t:
            parts.append([t, b])
    if parts:
        parts[0][0] = parts[0][0].lstrip()
        parts[-1][0] = parts[-1][0].rstrip()
    out = []
    for t, b in parts:
        if t:
            out.append("<b>" + escape(t) + "</b>" if b else escape(t))
    return "".join(out)


def _strip_marker(segs, n):
    out = []
    for t, b in segs:
        if n >= len(t):
            n -= len(t)
            continue
        out.append((t[n:], b))
        n = 0
    return out


def _clean_cell(c):
    if c is None:
        return ""
    c = _PUA.sub("", str(c)).strip()
    if "\n" in c:
        parts = [p.strip() for p in c.split("\n")]
        out = parts[0]
        for p in parts[1:]:
            if re.match(r"^[가-힣]{1,2}$", p) and re.search(r"[가-힣]$", out):
                out += p  # 글자 중간에서 줄이 바뀐 이름("디기탈리/스")은 붙인다
            elif re.match(r"^[․·○※-]", p):
                out += "\n" + p  # 글머리표로 시작하는 줄은 줄을 바꿔 둔다
            else:
                out += " " + p
        c = out
    return re.sub(r"[ \t]+", " ", c)


def _split_wide(rows):
    """생약 일일복용량표처럼 '번호·이름·규격·양' 묶음이 빈 칸을 사이에 두고 옆으로 놓인 표를 묶음마다 따로 떼어 낸다."""
    n = max(len(r) for r in rows)
    if n >= 9 and (n + 1) % 5 == 0:
        return [[r[i:i + 4] for r in rows] for i in range(0, n, 5)]
    return [rows]


def _numlike(s):
    return bool(re.fullmatch(r"[\d.,\s]*", s or ""))


def _table_html(rows, header, cls):
    rows = [r for r in rows if any(c for c in r)]
    if not rows:
        return ""
    ncol = max(len(r) for r in rows)
    rows = [r + [""] * (ncol - len(r)) for r in rows]
    head = rows[0] if header else None
    body = rows[1:] if header else rows
    if head and not head[0]:
        head = ["연번"] + head[1:]
    nowrap = {i for i, c in enumerate(head or []) if c in ("연번", "비고")}  # 이 머리글의 칸(머리글·내용)은 줄바꿈하지 않는다
    strict = re.compile(r"\d+(\.\d+)?")
    numcols = {i for i in range(ncol) if body and all(not r[i] or strict.fullmatch(r[i]) for r in body) and any(r[i] for r in body)}
    seqcol = {i for i in numcols if head and head[i] == "연번"}  # 연번 칸은 가운데 맞춤
    # 수치 칸은 소수점 자리를 맞춰 보인다: 정수부는 오른쪽 맞춤, 소수부는 왼쪽 맞춤으로 칸마다 같은 너비를 준다
    decw = {}
    for i in numcols - seqcol:
        parts = [strict.fullmatch(r[i]) and r[i].partition(".") for r in body if r[i]]
        decw[i] = (max(len(p[0]) for p in parts), max(len(p[1] + p[2]) for p in parts))
    out = []
    if head:
        def th(i, c):
            h = re.sub(r"^ADI ", "ADI<br>", escape(c))  # 'ADI mg/kg b.w./day' 는 ADI 에서 줄을 바꾼다
            return "<th>" + h + "</th>"
        out.append("<tr>" + "".join(th(i, c) for i, c in enumerate(head)) + "</tr>")

    def td(i, c):
        if i in decw and c:
            whole, dot, frac = c.partition(".")
            return ('<td class="nd-dec"><span class="nd-di" style="min-width:%dch">%s</span><span class="nd-df" style="min-width:%dch">%s</span></td>'
                    % (decw[i][0], whole, decw[i][1], dot + frac))
        cls = "nd-num" if i in seqcol else "nd-nw" if i in nowrap else ""
        return ("<td%s>" % (' class="%s"' % cls if cls else "")) + escape(c).replace("\n", "<br>") + "</td>"

    for r in body:
        out.append("<tr>" + "".join(td(i, c) for i, c in enumerate(r)) + "</tr>")
    tbl = '<div class="nd-tblwrap"><table class="' + cls + '">' + "".join(out) + "</table></div>"
    if head and "nd-list" in cls and len(body) > 30 and ncol >= 3:
        # 긴 표(연번·이름·값…)는 위에 이름 검색칸을 둔다(설명창 안에서 이름으로 줄을 거른다: static/app.js)
        what = "생약명" if head[1] == "생약명" else "농약명"
        return ('<input type="search" class="nd-filter" placeholder="%s 검색" aria-label="%s 검색" autocomplete="off">' % (what, what)
                + tbl + '<p class="nd-filter-empty" hidden>일치하는 항목이 없습니다.</p>')
    return tbl


def _figure_html(pg, rect, dpi=170, text_pt=None):
    import pymupdf

    pix = pg.get_pixmap(clip=pymupdf.Rect(rect), dpi=dpi)
    b64 = base64.b64encode(pix.tobytes("png")).decode("ascii")
    # 글자 pt 가 있으면 그림 너비를 (그림 너비 pt ÷ 글자 pt)em 으로 해서 그림 속 글자가 본문 글자와 같은 크기가 되게 한다(좁은 화면에서는 줄어든다)
    style = ' style="width:%.2fem"' % ((rect[2] - rect[0]) / text_pt) if text_pt else ""
    return '<div class="nd-figwrap"><img class="nd-fig" alt=""%s src="data:image/png;base64,%s"></div>' % (style, b64)

def _in(rect, cx, cy, pad=0.0):
    return rect[0] - pad <= cx <= rect[2] + pad and rect[1] - pad <= cy <= rect[3] + pad


def _paragraphs(lines, page, cfg):
    """한 쪽의 글줄(위에서 아래 순)을 문단 html 목록 [(y0, html)] 로 묶는다."""
    out = []
    cur = None  # 문단을 모으는 중

    def flush():
        nonlocal cur
        if cur is None:
            return
        segs = cur["segs"]
        text = "".join(t for t, _ in segs)
        m = _MARK.match(text)
        first = cur["first"]
        if m and m.end() < len(text.rstrip()):
            mk = m.group(1)
            body = _segs_html(_strip_marker(segs, m.end()))
            lvl = 2 if re.fullmatch(r"[①-⑳]|-", mk) else 1
            out.append((cur["y0"], '<p class="nd-p nd-i%d"><span class="nd-mk">%s</span><span class="nd-tx">%s</span></p>' % (lvl, escape(mk), body)))
        else:
            cls = "nd-p nd-ind" if first["lead"] >= 6 and not m else "nd-p"
            out.append((cur["y0"], '<p class="%s">%s</p>' % (cls, _segs_html(segs))))
        cur = None

    for ln in lines:
        text = _WS.sub(" ", ln["text"]).strip()
        if page == cfg.get("cover_page"):
            flush()
            cls = "nd-title nd-cover-title" if ln["size"] >= 20 else "nd-p nd-cover-sub"
            style = "" if ln["size"] >= 20 else ' style="font-size:%.2fem"' % (ln["size"] / 13)  # 기관명 등은 원문 글자 크기 비율(본문 13pt 기준)로
            out.append((ln["y0"], '<p class="%s"%s>%s</p>' % (cls, style, _segs_html(ln["segs"]))))
            continue
        if ln["size"] >= 15:
            flush()
            m = re.match(r"^(\d+(?:\.\d+)*)\.?\s", text + " ")
            sid = ' id="nd-sec-%s"' % m.group(1).replace(".", "-") if m else ""
            cls = "nd-sec nd-sec1" if ln["size"] >= 15.5 else "nd-sec nd-sec2"
            out.append((ln["y0"], '<h3 class="%s"%s>%s</h3>' % (cls, sid, escape(text))))
            continue
        if re.fullmatch(r"\(단위[^)]*\)", text):
            flush()
            out.append((ln["y0"], '<p class="nd-rev">%s</p>' % escape(text)))
            continue
        marked = bool(_MARK.match(ln["text"])) and not re.fullmatch(r"-", text)
        cur_text = _WS.sub(" ", "".join(t for t, _ in cur["segs"])).strip() if cur else ""
        cont = (
            cur is not None
            and not marked
            and text != "예)"
            and cur_text != "예)"
            and (ln["x0"] > cur["first"]["x0"] + 3 or ln["lead"] > cur["first"]["lead"])
            and ln["y0"] - cur["last_y1"] < 12
        )
        if cont:
            cur["segs"] = cur["segs"] + ln["segs"]
            cur["last_y1"] = ln["y1"]
        else:
            flush()
            cur = {"first": ln, "segs": list(ln["segs"]), "y0": ln["y0"], "last_y1": ln["y1"]}
    flush()
    return out


def _toc_entries(lines):
    """목차 쪽의 줄 -> [{"sec": 제목 id, "text": "1.1. 목적", "level": 1|2}] (점선과 쪽 번호는 뗀다)."""
    out = []
    for ln in lines:
        if ln["size"] >= 17:
            continue  # "목 차" 제목
        t = re.sub(r"[·․.…\s]+\d*\s*$", "", _WS.sub(" ", ln["text"]).strip())
        m = re.match(r"^(\d+(?:\.\d+)*)\.?\s", t + " ")
        if not t or not m:
            continue
        out.append({"sec": "nd-sec-" + m.group(1).replace(".", "-"), "text": t, "level": 2 if "." in m.group(1) else 1})
    return out


def toc(path):
    """고시예규 목록의 하위 목록(목차)으로 보일 항목들. 목차 쪽이 없는 문서는 빈 목록."""
    import pymupdf

    cfg = _cfg_for(path.name)
    if not cfg or not cfg.get("toc_page"):
        return []
    st = path.stat()
    key = ("toc", str(path), st.st_size, st.st_mtime_ns)
    if key not in _cache:
        with pymupdf.open(path) as doc:
            lines = []
            for blk in doc[cfg["toc_page"] - 1].get_text("dict")["blocks"]:
                for l in blk.get("lines", []):
                    o = _line_obj(l)
                    if o and o["y0"] <= 780:
                        lines.append(o)
        lines.sort(key=lambda o: (round(o["y0"] / 3), o["x0"]))
        _cache[key] = _toc_entries(lines)
    return _cache[key]

def _page_items(doc, cfg, pno):
    """한 쪽의 내용을 [(y0, 종류, 값)] 으로 (위에서 아래 순서)."""
    pg = doc[pno - 1]
    figs = [f[:4] for f in cfg["figures"].get(pno, [])] + [f[0] for f in cfg["formulas"].get(pno, [])]
    tables = []
    if pno not in cfg["no_tables"]:
        try:
            found = pg.find_tables().tables
        except Exception:  # noqa: BLE001
            found = []
        boxes = [tuple(t.bbox) for t in found]
        for t in found:
            b = tuple(t.bbox)
            if any(o != b and b[0] <= o[0] + 1 and b[1] <= o[1] + 1 and b[2] >= o[2] - 1 and b[3] >= o[3] - 1 for o in boxes):
                continue  # 다른 표를 감싸는 큰 틀(상자)은 표로 보지 않는다
            if any(_in(f, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2) for f in figs):
                continue
            tables.append({"bbox": b, "rows": [[_clean_cell(c) for c in r] for r in t.extract()]})
    lines = []
    for blk in pg.get_text("dict")["blocks"]:
        if blk.get("type") != 0:
            continue
        for l in blk["lines"]:
            o = _line_obj(l)
            if not o or o["y0"] > 780:  # 쪽 번호
                continue
            cx, cy = (o["x0"] + o["x1"]) / 2, (o["y0"] + o["y1"]) / 2
            if any(_in(f, cx, cy, 1) for f in figs) or any(_in(t["bbox"], cx, cy, 1.5) for t in tables):
                continue
            lines.append(o)
    lines.sort(key=lambda o: (round(o["y0"] / 3), o["x0"]))
    if pno == cfg.get("toc_page"):
        items = []  # 목차는 본문에 싣지 않는다(고시예규 목록의 하위 목록으로 보인다: toc())
    else:
        items = [(y, "html", h) for y, h in _paragraphs(lines, pno, cfg)]
    for t in tables:
        items.append((t["bbox"][1] + 4, "table", t))
    for f in cfg["figures"].get(pno, []):
        items.append((f[1], "html", _figure_html(pg, f[:4], text_pt=f[4] if len(f) > 4 else None)))
    for f, h in cfg["formulas"].get(pno, []):
        items.append((f[1], "html", h))
    items.sort(key=lambda it: it[0])
    return items


def _merge_tables(seq, cfg):
    """seq: [(쪽, y, 종류, 값)] 에서 연달아 놓인 표 조각(옆으로 나란히 / 다음 쪽으로 이어짐)을 한 표로 합친다."""
    result = []
    held = []  # 이어지는 표의 쪽 위에 되풀이된 '(단위: g)' 같은 줄(표가 이어지면 버린다)
    for page, y, kind, val in seq:
        if kind != "table":
            prev = result[-1] if result else None
            if 'class="nd-rev"' in val and prev and prev[2] == "table" and page == prev[3]["page"] + 1 and y < 130:
                held.append((page, y, kind, val))
                continue
            result.extend(held)
            held = []
            result.append((page, y, kind, val))
            continue
        for part in _split_wide(val["rows"]):
            part = [r for r in part if any(c for c in r)]
            if not part:
                continue
            ncol = max(len(r) for r in part)
            has_head = page not in cfg["plain_tables"] and not re.fullmatch(r"\d+", part[0][0])
            prev = result[-1] if result else None
            if prev and prev[2] == "table" and prev[3]["ncol"] == ncol:
                p = prev[3]
                same_row = p["page"] == page and abs(p["y0"] - val["bbox"][1]) < 6
                next_page = page == p["page"] + 1 and p["bottom"] > 700 and val["bbox"][1] < 130
                if same_row or next_page:
                    held = []
                    body = part[1:] if has_head else part
                    p["rows"] += body
                    if next_page:
                        p["page"], p["y0"], p["bottom"] = page, val["bbox"][1], val["bbox"][3]
                    else:
                        p["bottom"] = max(p["bottom"], val["bbox"][3])
                    continue
            result.extend(held)
            held = []
            result.append((page, y, "table", {"rows": list(part), "header": has_head, "ncol": ncol, "y0": val["bbox"][1], "bottom": val["bbox"][3], "page": page}))
    result.extend(held)
    return result


def pdf_to_html(path):
    import pymupdf

    cfg = dict(_cfg_for(path.name) or {})
    cfg.setdefault("figures", {})
    cfg.setdefault("formulas", {})
    cfg.setdefault("boxes", [])
    cfg.setdefault("plain_tables", set())
    cfg.setdefault("no_tables", set())
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key in _cache:
        return _cache[key]
    seq = []
    with pymupdf.open(path) as doc:
        for pno in range(1, len(doc) + 1):
            for y, kind, val in _page_items(doc, cfg, pno):
                seq.append((pno, y, kind, val))
    entries = []
    for page, y, kind, val in _merge_tables(seq, cfg):
        if kind == "table":
            cls = "nd-tbl" if page in cfg["plain_tables"] or val["ncol"] <= 2 else "nd-tbl nd-list"
            h = _table_html(val["rows"], val["header"], cls)
            if entries and entries[-1][2] == '<p class="nd-p">예)</p>':  # "예)" 는 바로 뒤의 표 왼쪽에 붙인다
                page, y = entries.pop()[:2]
                h = '<div class="nd-eg"><span class="nd-eg-l">예)</span>' + h + "</div>"
        else:
            h = val
        entries.append((page, y, h))
    out = []
    open_box = None
    for page, y, h in entries:
        want = None
        for box in cfg["boxes"]:
            if (box[0], box[1] - 2) <= (page, y) < (box[2], box[3]):
                want = box
                break
        if open_box != want:
            if open_box:
                out.append("</div>")
            if want:
                out.append('<div class="%s">' % want[4])
            open_box = want
        out.append(h)
    if open_box:
        out.append("</div>")
    html = '<div class="notice-doc nd-pdf">' + "".join(out) + "</div>"
    if len(_cache) > 8:
        _cache.clear()
    _cache[key] = html
    return html
