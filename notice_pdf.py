"""고시·예규 PDF 한 개를 설명창에 보일 HTML 로 바꾼다 (pymupdf).

PDF 보기(브라우저 PDF 뷰어) 대신 웹 페이지로 보이게 하려는 문서용이다. 글줄은 문단으로 묶고, 표는 쪽을 넘어 이어지면 한 표로 합치고,
수식·순서도처럼 글로 옮기기 어려운 부분은 그 자리를 그림(PNG)으로 잘라 넣는다. 결과는 notice_doc.py 가 만드는 hwpx 문서와 같은 .notice-doc 꾸밈을 쓴다.
쪽마다 어디를 그림으로 넣고 어디를 상자로 묶을지는 문서마다 달라서 DOCS 에 문서 파일 이름별로 적어 둔다(여기 없는 PDF 는 기존 PDF 보기로 연다).
"""
import base64
import re
import unicodedata
from collections import Counter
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
# 한글(HWP) 문서가 가운뎃점으로 쓰는 글자들(․ ‧ ⋅ ･): 웹 글꼴에서는 마침표처럼 아래에 찍히거나 모양이 달라서 보통 가운뎃점(·)으로 바꾼다
_DOTS = str.maketrans({"․": "·", "‧": "·", "⋅": "·", "･": "·", "ㆍ": "·"})  # (ㆍ 도 글자 폭이 넓어 점이 떠 보이므로 같이 바꾼다)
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
    """웹 페이지로 보일 수 있는 PDF 인가: DOCS 에 적어 둔 문서는 그 설정으로, 나머지 PDF(일반 고시·예규)는 법령 글 변환(_legal_html)으로 바꾼다."""
    return unicodedata.normalize("NFC", filename or "").lower().endswith(".pdf")


def _bold(span):
    f = span["font"].lower()
    return bool(span["flags"] & 16) or "bold" in f or f.endswith("-bd") or "heavy" in f


def _style(span):
    """글자 꾸밈 하나로: 맨 아래 비트 = 굵게, 그 위 = 글자색(0xRRGGBB, 검정이면 0). 조각 (글, 꾸밈) 의 꾸밈 자리에 쓴다."""
    c = span.get("color", 0) or 0
    if (c >> 16 & 255) < 0x30 and (c >> 8 & 255) < 0x30 and (c & 255) < 0x30:
        c = 0  # 검정에 가까운 색은 본문색
    return (c << 1) | int(_bold(span))


def _line_obj(line):
    segs = []
    for s in line["spans"]:
        t = _PUA.sub("", s["text"]).translate(_DOTS)
        if t:
            segs.append((t, _style(s)))
    text = "".join(t for t, _ in segs)
    if not text.strip():
        return None
    x0, y0, x1, y1 = line["bbox"]
    size = max(s["size"] for s in line["spans"])
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "size": size, "segs": segs, "text": text, "lead": len(text) - len(text.lstrip(" "))}


def _segs_html(segs):
    """(글, 꾸밈) 조각들 -> html. 겹친 공백은 하나로, 앞뒤 공백은 뗀다. 꾸밈이 같은 이웃 조각은 하나로 묶는다."""
    parts = []
    for t, b in _coalesce(segs):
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
            h = escape(t)
            if b & 1:
                h = "<b>" + h + "</b>"
            if b >> 1 and t.strip():
                h = '<span style="color:#%06x">%s</span>' % (b >> 1, h)  # 원문에서 색을 칠한 글자
            out.append(h)
    return "".join(out)


def _red_gaps(segs):
    """빨간 글씨로 늘어놓은 목록(예: 독성주의 한약재) 사이에 끼어 검게 남은 짧은 낱말(6글자 이하)은 앞 글자와 같은 색으로 칠한다."""
    runs = _coalesce(segs)
    out = []
    for i, (t, b) in enumerate(runs):
        w = t.strip()
        if not (b >> 1) and w and len(w) <= 6:
            before = [r for r in runs[:i] if r[0].strip()]
            after = [r for r in runs[i + 1:] if r[0].strip()]
            if before and after and (before[-1][1] >> 1) and (after[0][1] >> 1):
                b = (before[-1][1] & ~1) | (b & 1)
        out.append((t, b))
    return out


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
    c = _PUA.sub("", str(c)).translate(_DOTS).strip()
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


def _table_html(rows, header, cls, hfill=None):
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
            return ('<th style="background:%s">' % hfill if hfill else "<th>") + h + "</th>"  # (머리행 바탕색: 원문 표의 머리행 색)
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
            out.append((cur["y0"], '<p class="nd-p nd-i%d"><span class="nd-mk%s">%s</span><span class="nd-tx">%s</span></p>' % (lvl, " nd-mk-c" if re.fullmatch(r"[①-⑳]", mk) else "", escape(mk), body)))  # (nd-mk-c: ① 같은 동그라미 숫자 - 번호-본문 간격을 가) 와 같게 하려고 css 에서 칸 폭을 줄인다)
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


def _page_shift(doc):
    """설정(DOCS)의 쪽 번호는 표지·목차 쪽이 있는 원문 기준(본문 첫 쪽 "- 1 -" 이 3쪽)이다. 표지·목차 쪽을 뺀 PDF 면 앞으로 당겨진 쪽 수."""
    for i, pg in enumerate(doc, 1):
        if re.search(r"-\s*1\s*-", " ".join(pg.get_text().split("\n")[:3])):
            return max(3 - i, 0)
        if i >= 4:
            break
    return 0


def _shifted_cfg(cfg, shift):
    """쪽 번호를 shift 만큼 당긴 설정(표지·목차 쪽이 없어지면 해당 설정을 뺀다)."""
    if not shift:
        return cfg
    out = dict(cfg)
    for k in ("figures", "formulas"):
        out[k] = {p - shift: v for p, v in cfg.get(k, {}).items() if p - shift >= 1}
    out["boxes"] = [(b[0] - shift, b[1], b[2] - shift, b[3]) + tuple(b[4:]) for b in cfg.get("boxes", []) if b[0] - shift >= 1]
    for k in ("plain_tables", "no_tables"):
        out[k] = {p - shift for p in cfg.get(k, ()) if p - shift >= 1}
    for k in ("toc_page", "cover_page"):
        out[k] = cfg[k] - shift if cfg.get(k) and cfg[k] - shift >= 1 else None
    return out


def toc(path):
    """고시예규 목록의 하위 목록(목차)으로 보일 항목들. 설정이 없는 문서는 빈 목록. 목차 쪽이 없는 PDF 는 본문 제목(큰 글씨 번호 줄)으로 만든다."""
    import pymupdf

    cfg = _cfg_for(path.name)
    if not cfg:
        return []
    st = path.stat()
    key = ("toc", str(path), st.st_size, st.st_mtime_ns)
    if key not in _cache:
        with pymupdf.open(path) as doc:
            cfg = _shifted_cfg(cfg, _page_shift(doc))
            tp = cfg.get("toc_page")
            lines = []
            for pno in ([tp] if tp else range(1, len(doc) + 1)):
                for blk in doc[pno - 1].get_text("dict")["blocks"]:
                    for l in blk.get("lines", []):
                        o = _line_obj(l)
                        if o and o["y0"] <= 780 and (tp or o["size"] >= 15):
                            lines.append(o)
        if tp:
            lines.sort(key=lambda o: (round(o["y0"] / 3), o["x0"]))
        _cache[key] = _toc_entries(lines)
    return _cache[key]

def _header_fill(pg, bbox):
    """표 맨 위 행(머리행) 뒤에 깔린 바탕색(원문의 머리행 색) "#rrggbb". 없거나 흰색·노란 상자색이면 None."""
    cnt = {}
    for dr in pg.get_drawings():
        fl = dr.get("fill")
        r = dr["rect"]
        if not fl or r.width < 20 or not (6 < r.height < 45):
            continue
        if abs(r.y0 - bbox[1]) > 4 or r.x0 < bbox[0] - 3 or r.x1 > bbox[2] + 3:
            continue
        col = tuple(round(c * 255) for c in fl)
        if min(col) >= 250 or col == (255, 255, 213):
            continue
        cnt[col] = cnt.get(col, 0) + 1
    if not cnt:
        return None
    return "#%02x%02x%02x" % max(cnt, key=cnt.get)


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
            tables.append({"bbox": b, "rows": [[_clean_cell(c) for c in r] for r in t.extract()], "hfill": _header_fill(pg, b)})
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
            result.append((page, y, "table", {"rows": list(part), "header": has_head, "ncol": ncol, "y0": val["bbox"][1], "bottom": val["bbox"][3], "page": page, "hfill": val.get("hfill")}))
    result.extend(held)
    return result


def pdf_to_html(path):
    import pymupdf

    if _cfg_for(path.name) is None:
        return _legal_html(path)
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
        cfg = _shifted_cfg(cfg, _page_shift(doc))  # 표지·목차 쪽을 뺀 PDF 면 설정의 쪽 번호를 당긴다
        for pno in range(1, len(doc) + 1):
            for y, kind, val in _page_items(doc, cfg, pno):
                seq.append((pno, y, kind, val))
    entries = []
    for page, y, kind, val in _merge_tables(seq, cfg):
        if kind == "table":
            cls = "nd-tbl" if page in cfg["plain_tables"] or val["ncol"] <= 2 else "nd-tbl nd-list"
            m_unit = re.fullmatch(r'<p class="nd-rev">\(단위: (\w+)\)</p>', entries[-1][2]) if entries else None
            if m_unit and val["header"] and val["rows"][0][-1] == "일일 복용량":
                # 표 위의 "(단위: g)" 줄은 없애고 머리글을 "일일 복용량(g)" 으로 한다
                entries.pop()
                val["rows"][0][-1] = "일일 복용량(%s)" % m_unit.group(1)
            h = _table_html(val["rows"], val["header"], cls, val.get("hfill"))
            if entries and entries[-1][2] == '<p class="nd-p">예)</p>':  # "예)" 는 바로 뒤의 표 왼쪽에 붙인다
                page, y = entries.pop()[:2]
                h = '<div class="nd-eg"><span class="nd-eg-l">예)</span>' + h + "</div>"
        else:
            h = val
        entries.append((page, y, h))
    out = []
    open_box = None
    after_circle = False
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
        if h.startswith('<p class="nd-p nd-i1"><span class="nd-mk">○</span>'):
            after_circle = True  # ○ 항목 바로 아래에 이어지는 1) 2) 3) 항목은 한 단계 들여 쓴다
        elif after_circle and re.match(r'<p class="nd-p nd-i1"><span class="nd-mk">\d+\)</span>', h):
            h = h.replace("nd-i1", "nd-i2", 1)
        elif after_circle and re.match(r'<p class="nd-p nd-(?:i[2-9]|c\d)', h):
            if h.startswith('<p class="nd-p nd-i2"><span class="nd-mk">-</span>'):
                h = h.replace("nd-i2", "nd-i3", 1)  # 1) 4) 아래의 "-" 항목은 한 단계 더 들여 쓴다
            pass  # 1) 4) 사이의 "-" 항목·이어지는 문단은 ○ 묶음이 계속되는 것: 뒤의 5) 도 들여 쓴다
        else:
            after_circle = False
        out.append(h)
    if open_box:
        out.append("</div>")
    html = '<div class="notice-doc nd-pdf">' + "".join(out) + "</div>"
    # 계산식 아래 범례(ADI / M / MDD 설명 세 줄)는 한 묶음으로: 가장 긴 줄(ADI:)이 가운데 오고 나머지 줄은 그 줄의 시작점에 맞춘다(css)
    html = re.sub(r'((?:<p class="nd-p(?: nd-ind)?">(?:ADI|M|MDD): [^<]*</p>){3})', r'<div class="nd-legend">\1</div>', html)
    if len(_cache) > 8:
        _cache.clear()
    _cache[key] = html
    return html


# ---- 일반 고시·예규 PDF(DOCS 에 없는 문서) -> 법령 글 -------------------------------------------------------
# 한글(HWP)에서 만든 고시·예규 PDF 는 글줄이 글자 단위로 줄바꿈되고 단어 사이 띄어쓰기가 글에 빠진 것이 많아서, 글자 사이 간격이 벌어진 자리에 띄어쓰기를 되살린다.
# 조·항·호·목 줄은 문단으로 묶고, 서식(표·그림 틀이 있는 쪽)은 그 쪽을 그림으로 넣는다.
_ART = re.compile(r"^제\s*\d+\s*조(?:의\s*\d+)?\s*(?:\([^)]*\)|삭제)")  # "제4조(목적)" (괄호 제목이 없는 "제51조 및 …"는 앞 문장의 이어지는 줄일 수 있어 조 제목으로 보지 않는다)
_CHAP = re.compile(r"^(제\s*\d+\s*(장|절|편)\b|부\s*칙|\[별(표|지)\b|<별(표|지)\b)")
_LMARK = re.compile(r"^\s*(○|※|ㆍ(?=\s)|·(?=\s)|․(?=\s)|\(\d+\)(?=\s)|\([가-하]\)(?=\s)|\d+\)(?=\s)|\d{1,2}(?:-\d{1,2})*\.(?=[\s「“\"(<가-힣A-Za-z])|[가-하]\.(?=[\s「“\"(<])|[가-하]\)(?=\s)|[①-⑳]|-(?=\s))\s*")


def _mtype(mk):
    """개요 번호 모양의 종류: 1. / 가. / 1) / 가) / (1) / (가) (그 밖의 글머리표는 None)."""
    if re.fullmatch(r"\d+(?:-\d+)*\.", mk):
        return "n."
    if re.fullmatch(r"[가-하]\.", mk):
        return "k."
    if re.fullmatch(r"\d+\)", mk):
        return "n)"
    if re.fullmatch(r"[가-하]\)", mk):
        return "k)"
    if re.fullmatch(r"\(\d+\)", mk):
        return "(n)"
    if re.fullmatch(r"\([가-하]\)", mk):
        return "(k)"
    return None
_FORM_HEAD = re.compile(r"\[별지")
_ANNEX_HEAD = re.compile(r"\[별표")


def _chars_line(line):
    """rawdict 의 글줄 -> 글줄 객체. 글자 사이가 글자 크기의 0.22배 넘게 벌어진 자리에는 띄어쓰기를 넣는다."""
    segs = []
    prev_x1 = None
    prev_c = ""
    size = max((s["size"] for s in line["spans"]), default=10)
    for s in line["spans"]:
        bold = _style(s)  # (굵게 + 글자색: _style)
        for ch in s["chars"]:
            c = _PUA.sub("", ch["c"]).translate(_DOTS)
            if not c:
                continue
            x0, x1 = ch["bbox"][0], ch["bbox"][2]
            if prev_x1 is not None and c != " " and prev_c != " " and x0 - prev_x1 > 0.22 * size:
                segs.append((" ", bold))
            segs.append((c, bold))
            prev_x1, prev_c = x1, c
    text = "".join(t for t, _ in segs)
    if not text.strip():
        return None
    x0, y0, x1, y1 = line["bbox"]
    return {"x0": x0, "y0": y0, "x1": x1, "y1": y1, "size": size, "segs": segs, "text": text}


def _legal_lines(pg):
    """한 쪽의 글줄(위에서 아래 순서). 같은 줄에 따로 놓인 조각은 하나로 잇고, 쪽 번호 줄은 뺀다."""
    frags = []
    for blk in pg.get_text("rawdict")["blocks"]:
        if blk.get("type") != 0:
            continue
        for l in blk["lines"]:
            o = _chars_line(l)
            if o:
                frags.append(o)
    frags.sort(key=lambda o: (o["y0"], o["x0"]))
    rows = []
    for o in frags:
        yc = (o["y0"] + o["y1"]) / 2
        if rows and abs(yc - rows[-1]["yc"]) < 0.4 * o["size"]:
            rows[-1]["items"].append(o)
        else:
            rows.append({"yc": yc, "items": [o]})
    out = []
    for r in rows:
        items = sorted(r["items"], key=lambda o: o["x0"])
        segs = list(items[0]["segs"])
        for a, b in zip(items, items[1:]):
            if b["x0"] - a["x1"] > 0.22 * b["size"] and not (a["text"].endswith(" ") or b["text"].startswith(" ")):
                segs.append((" ", False))
            segs += b["segs"]
        o = {"x0": items[0]["x0"], "y0": min(i["y0"] for i in items), "x1": items[-1]["x1"], "y1": max(i["y1"] for i in items),
             "size": max(i["size"] for i in items), "segs": segs}
        o["text"] = _WS.sub(" ", "".join(t for t, _ in segs)).strip()
        o["pw"] = pg.rect.width
        if o["y0"] > pg.rect.height * 0.9 and re.fullmatch(r"[-–‒\s\d]+", o["text"]):
            continue  # 쪽 번호("- 2 -")
        out.append(o)
    return out


def _dotted_boxes(pg):
    """쪽에 점선(아주 짧은 선 조각을 이어 그린 것)으로 그려진 사각형 테두리 자리 [(x0, y0, x1, y1)]. 가로·세로 점선이 네 변을 이룰 때만 상자로 본다."""
    vs, hs = {}, {}
    for dr in pg.get_drawings():
        if dr["type"] != "s" or len(dr["items"]) != 1 or dr["items"][0][0] != "l":
            continue
        r = dr["rect"]
        if r.width <= 0.3 and 0.2 <= r.height <= 2.5:
            vs.setdefault(round(r.x0), []).append((r.y0, r.y1))
        elif r.height <= 0.3 and 0.2 <= r.width <= 2.5:
            hs.setdefault(round(r.y0), []).append((r.x0, r.x1))
    vcl = {x: (min(a for a, _ in s), max(b for _, b in s)) for x, s in vs.items() if len(s) >= 12}  # 세로 점선: x -> (위, 아래)
    hcl = {y: (min(a for a, _ in s), max(b for _, b in s)) for y, s in hs.items() if len(s) >= 12}
    out = []
    for xl in sorted(vcl):
        for xr in sorted(vcl):
            if xr - xl < 80:
                continue
            for yt in sorted(hcl):
                for yb in sorted(hcl):
                    if yb - yt < 20:
                        continue
                    if (all(vcl[x][0] <= yt + 3 and vcl[x][1] >= yb - 3 for x in (xl, xr))
                            and all(hcl[y][0] <= xl + 3 and hcl[y][1] >= xr - 3 for y in (yt, yb))):
                        out.append((xl, yt, xr, yb))
    return out


_ART_OPEN = re.compile(r"^제\s*\d+\s*조(?:의\s*\d+)?\s*\([^)]*$")  # "제2조(한약재 … 적용" (제목의 괄호가 줄 끝에서 안 닫힌 조 줄)


def _join_art_titles(lines):
    """괄호 제목이 줄바꿈으로 갈라진 조 제목("제2조(… 적용" / "례) 본문…")은 닫는 괄호까지를 제목 줄에 붙여, 제목(굵게)과 본문이 나뉘게 한다."""
    for i in range(len(lines) - 1):
        a, b = lines[i], lines[i + 1]
        if not _ART_OPEN.match(a["text"]):
            continue
        k = b["text"].find(")")
        if not 0 <= k <= 12:
            continue
        n = k + 1 + (len(b["segs"][0][0]) - len(b["segs"][0][0].lstrip()) if b["segs"] else 0)  # (앞 공백은 머리말에 들어가지 않는다)
        head, rest, left = [], [], n
        for t, st in b["segs"]:
            if left >= len(t):
                head.append((t, st))
                left -= len(t)
            elif left > 0:
                head.append((t[:left], st))
                rest.append((t[left:], st))
                left = 0
            else:
                rest.append((t, st))
        a["segs"] = a["segs"] + head
        a["text"] = _WS.sub(" ", "".join(t for t, _ in a["segs"])).strip()
        b["segs"] = rest
        b["text"] = _WS.sub(" ", "".join(t for t, _ in rest)).strip()
        if not b["text"]:
            b["text"] = ""
    return [l for l in lines if l["text"]]


def _picture_rects(pg):
    """쪽에 들어 있는 그림(래스터 이미지) 자리. 글자를 그림으로 넣은 작은 조각은 빼고, 세로로 겹치는 그림은 하나로 묶는다. [(x0, y0, x1, y1)]"""
    boxes = []
    for i in pg.get_image_info():
        x0, y0, x1, y1 = i["bbox"]
        if x1 - x0 >= 100 and y1 - y0 >= 60:
            boxes.append([x0, y0, x1, y1])
    boxes.sort(key=lambda b: b[1])
    merged = []
    for b in boxes:
        if merged and b[1] < merged[-1][3]:
            m = merged[-1]
            m[0], m[1], m[2], m[3] = min(m[0], b[0]), min(m[1], b[1]), max(m[2], b[2]), max(m[3], b[3])
        else:
            merged.append(b)
    return [(m[0] - 3, m[1] - 3, m[2] + 3, m[3] + 3) for m in merged]


def _is_form_page(pg):
    """두 줄 이상인 표가 있는 쪽 = 서식 쪽. (글줄에 밑줄·테두리가 있는 쪽은 선 그림이 많아도 글 쪽이다. 한 줄짜리 '표'는 글줄을 잘못 잡은 것)"""
    try:
        return any(t.row_count >= 2 for t in pg.find_tables().tables)
    except Exception:  # noqa: BLE001
        return False


def _page_image_html(pg, dpi=120):
    pix = pg.get_pixmap(dpi=dpi)
    try:
        data, mime = pix.tobytes("jpeg", jpg_quality=82), "jpeg"
    except Exception:  # noqa: BLE001
        data, mime = pix.tobytes("png"), "png"
    land = ' nd-fig-land' if pg.rect.width > pg.rect.height else ""
    return '<div class="nd-figwrap nd-formpage"><img class="nd-fig%s" alt="서식" src="data:image/%s;base64,%s"></div>' % (land, mime, base64.b64encode(data).decode("ascii"))


def _coalesce(segs):
    """굵기가 같은 이웃 조각을 하나로 합친다."""
    out = []
    for t, b in segs:
        if out and out[-1][1] == b:
            out[-1] = (out[-1][0] + t, b)
        else:
            out.append((t, b))
    return out


def _split_segs(segs, n):
    """segs 를 앞 n 글자(굵게)와 나머지로 나눈다."""
    head, rest = [], []
    for t, b in segs:
        if n >= len(t):
            head.append((t, b | 1))
            n -= len(t)
        elif n > 0:
            head.append((t[:n], b | 1))
            rest.append((t[n:], b))
            n = 0
        else:
            rest.append((t, b))
    return head, rest


def _legal_html(path):
    import pymupdf

    st = path.stat()
    key = ("legal", str(path), st.st_size, st.st_mtime_ns)
    if key in _cache:
        return _cache[key]
    pages = []  # [(쪽 번호, 서식 쪽이면 그림 html, 글줄들)]
    figs_by_page = {}  # 쪽 번호 -> [(그림 위 y, 그림 html)]
    boxes_by_page = {}  # 쪽 번호 -> [점선 사각형 (x0, y0, x1, y1)]
    with pymupdf.open(path) as doc:
        form_run = False
        for pno, pg in enumerate(doc, 1):
            lines = _legal_lines(pg)
            top = " ".join(l["text"] for l in lines[:3])
            if _FORM_HEAD.search(top):
                form_run = True  # [별지 제N호 서식] 에서 시작해 다음 [별지]·[별표] 쪽 앞까지는 서식
            elif _ANNEX_HEAD.search(top):
                form_run = False
            if form_run or _is_form_page(pg):
                pages.append((pno, _page_image_html(pg), []))
            else:
                rects = _picture_rects(pg)  # 쪽에 들어 있는 그림(도안·도장 등): 그 자리를 그림으로 잘라 글 사이에 넣는다
                if rects:
                    lines = [l for l in lines if not any(_in(r, (l["x0"] + l["x1"]) / 2, (l["y0"] + l["y1"]) / 2, 1) for r in rects)]
                    figs_by_page[pno] = [(r[1], _figure_html(pg, r, dpi=170).replace('<img class="nd-fig"', '<img class="nd-fig" data-w="%.1f"' % (r[2] - r[0]), 1)) for r in rects]  # (그림 너비 pt 는 나중에 본문 글자 크기에 맞춰 em 으로 바꾼다)
                lines = _join_art_titles(lines)
                boxes_by_page[pno] = _dotted_boxes(pg)  # 점선 사각형 테두리 안의 글(예: 개정 전 부칙)은 상자로 묶는다
                pages.append((pno, None, lines))
    stats = []
    for _, img, ls in pages:  # 쪽마다 글줄이 가득 찼을 때의 오른쪽 끝(쪽마다 글 폭이 다른 문서가 있다)
        if img is None:
            long_ = [l for l in ls if len(l["text"]) >= 10]
            m = max((l["x1"] for l in long_), default=520)
            # 오른쪽이 가지런한(양쪽 맞춤) 쪽이면 줄 끝이 글자 중간에서 바뀌는 글이라 줄을 이을 때 띄어쓰기를 넣지 않는다. 가지런하지 않으면 어절 끝에서 줄이 바뀐 것이라 띄어쓰기를 넣는다
            ratio = sum(1 for l in long_ if l["x1"] >= m - 6) / len(long_) if long_ else 1
            stats.append((len(long_), ratio, ls, m))
    tot = sum(n for n, _, _, _ in stats)
    doc_just = (sum(n * r for n, r, _, _ in stats) / tot >= 0.4) if tot else True
    for n, r, ls, m in stats:
        just = (r >= 0.25) if n >= 8 else doc_just  # (글줄이 적은 쪽은 문서 전체의 모양을 따른다)
        for l in ls:
            l["margin"], l["just"] = m, just
    outline = []  # 개요 번호 모양을 처음 나온 순서대로
    for _, img, ls in pages:
        if img is None:
            for l in ls:
                m = _LMARK.match(l["text"])
                t = _mtype(m.group(1)) if m else None
                if t and t not in outline:
                    outline.append(t)
    out = []
    cur = None  # 문단을 모으는 중: {"segs", "kind", "mk", "last"}

    last_item = None  # 방금 낸 개요 항목 (단계, 왼쪽 x, 그때까지 낸 덩어리 수): 바로 뒤에 들여 쓴 문단이 오면 그 항목의 글 자리에 맞춘다

    def flush():
        nonlocal cur, last_item
        if cur is None:
            return
        segs = cur["segs"]
        if cur["kind"] == "art":
            full_text = "".join(t for t, _ in segs)
            lead = len(full_text) - len(full_text.lstrip())
            m = _ART.match(full_text.lstrip())
            head, rest = _split_segs(segs, lead + m.end() if m else 0)
            out.append('<p class="nd-p nd-art">%s</p>' % _segs_html(_coalesce(head + [(" ", False)] + rest if rest else head)))
        elif cur["kind"] == "mk":
            text = "".join(t for t, _ in segs)
            m = _LMARK.match(text)
            body = _red_gaps(_strip_marker(segs, m.end()))
            mk = m.group(1)
            t = _mtype(mk)
            lvl = (outline.index(t) + 1 if t in outline else 1) if t else 2 if mk == "-" else 1  # 개요 번호는 문서에서 처음 나온 순서가 단계(예: 1. > 가. > (1) > (가) > 1))
            if re.fullmatch(r"[①-⑳]", mk):
                out.append('<p class="nd-p">%s</p>' % _segs_html(segs))
            else:
                out.append('<p class="nd-p nd-i%d"><span class="nd-mk">%s</span><span class="nd-tx">%s</span></p>' % (lvl, escape(mk), _segs_html(body)))
                last_item = (lvl, cur["first"]["x0"], len(out))
        else:
            if cur.get("cont"):
                out.append('<p class="nd-p nd-c%d">%s</p>' % (cur["cont"], _segs_html(segs)))
                last_item = (cur["cont"], last_item[1], len(out))  # (이어 오는 들여 쓴 문단도 같은 자리)
            else:
                out.append('<p class="nd-p">%s</p>' % _segs_html(segs))
        cur = None

    body_started = False  # 첫 쪽의 제목·제정개정 이력 다음부터 본문
    title_done = False
    annex_sub = -1  # [별표] 제목줄 바로 아래의 가운데 맞춤 제목줄 수(-1: 해당 없음)
    open_box = None  # 점선 상자 안의 글을 모으는 중이면 그 상자의 번호

    def close_box():
        nonlocal open_box
        if open_box is not None:
            flush()
            out.append("</div>")
            open_box = None

    for pno, img, lines in pages:
        if img is not None:
            flush()
            close_box()
            out.append(img)
            body_started = True
            continue
        close_box()  # 상자는 쪽을 넘지 않는다
        boxes = boxes_by_page.get(pno, [])
        flow = [(l["y0"], 0, l) for l in lines] + [(y, 1, h) for y, h in figs_by_page.get(pno, [])]
        flow.sort(key=lambda it: (it[0], it[1]))
        for _y, is_fig, ln in flow:
            if is_fig:
                flush()
                close_box()
                out.append(ln)
                body_started = True
                annex_sub = 0
                continue
            bi = next((i for i, b in enumerate(boxes) if _in(b, (ln["x0"] + ln["x1"]) / 2, (ln["y0"] + ln["y1"]) / 2, 2)), None)
            if bi != open_box:
                flush()
                close_box()
                if bi is not None:
                    out.append('<div class="nd-box nd-box-d">')
                    open_box = bi
            text = ln["text"]
            if annex_sub >= 0 and annex_sub < 3 and ln["x0"] > 100 and len(text) <= 60 and abs((ln["x0"] + ln["x1"]) / 2 - ln["pw"] / 2) < 25 and not _LMARK.match(text):
                flush()  # 별표 제목줄 바로 아래의 가운데 맞춤 줄: 가운데 정렬(첫 줄은 굵게)
                out.append('<p class="nd-chap nd-annex-%s">%s</p>' % ("title" if annex_sub == 0 else "sub", escape(text)))
                annex_sub += 1
                continue
            annex_sub = -1
            is_head = bool(_CHAP.match(text) or _ART.match(text) or _LMARK.match(text))
            if not body_started and not is_head:
                flush()
                if not out and not title_done:
                    title_done = True  # 문서 제목(첫 줄)은 설명창 제목줄에 이미 있으므로 본문에는 싣지 않는다
                elif ln["x0"] > 180:
                    out.append('<p class="nd-rev">%s</p>' % escape(text))  # 제정·개정 이력(오른쪽에 모여 있다)
                else:
                    body_started = True
                    cur = {"segs": list(ln["segs"]), "kind": "p", "last": ln, "first": ln}
                continue
            body_started = True
            if _CHAP.match(text) and len(text) <= 40:
                flush()
                if re.match(r"^[\[<]별", text):  # [별표 N] 제목은 왼쪽 끝에 맞추고, 그 아래 가운데 맞춤 제목줄(위)이 이어질 수 있다
                    out.append('<p class="nd-chap nd-annex">%s</p>' % escape(text))
                    annex_sub = 0
                else:
                    out.append('<p class="nd-chap">%s</p>' % escape(text))
                continue
            kind = "art" if _ART.match(text) else "mk" if _LMARK.match(ln["text"]) and not re.fullmatch(r"-", text) else None
            full = cur is not None and cur["last"]["x1"] >= cur["last"]["margin"] - 1.6 * cur["last"]["size"]
            glue = False
            if kind == "mk" and full and re.match(r"^\s*다\.(?=\s|$)", text) and re.search(r"[가-힣]$", cur["last"]["text"]):
                kind, glue = None, True  # 줄 끝까지 찬 줄의 "…한" + "다." 가 줄바꿈으로 갈라진 것(가나다 개요가 아니다): 앞 줄에 붙인다. 앞 줄이 중간에서 끝났으면 "다." 는 개요 번호
            hanging = (cur is not None and ln["x0"] > cur["first"]["x0"] + 3 and ln["y0"] - cur["last"]["y1"] < 1.2 * ln["size"]
                       and not cur["last"]["text"].endswith(".")  # 둘째 줄부터 들여 쓴 문단(오른쪽이 가지런하지 않은 글). 문장이 끝난 줄 다음은 새 문단
                       and not (cur["kind"] == "mk" and cur["last"]["x1"] + (ln["x1"] - ln["x0"]) * len(text.split(" ")[0]) / max(len(text), 1) + 0.3 * ln["size"] <= cur["last"]["margin"]))  # 개요 항목 줄이 중간에서 끝났고 다음 줄의 첫 낱말이 그 남은 자리에 들어가는데도 줄을 바꿨으면 일부러 바꾼 줄(새 문단)
            if kind is None and cur is not None and (full or hanging or glue):
                cur["segs"] = cur["segs"] + ([] if cur["last"]["just"] or glue else [(" ", False)]) + ln["segs"]
                cur["last"] = ln
                continue
            flush()
            cur = {"segs": list(ln["segs"]), "kind": kind or "p", "last": ln, "first": ln}
            if kind is None and last_item and last_item[2] == len(out) and ln["x0"] > last_item[1] + 3:
                cur["cont"] = last_item[0]  # 개요 항목 바로 뒤에 들여 쓰기로 시작하는 문단: 그 항목의 글(번호 뒤)에 맞춘다
    flush()
    close_box()
    html = '<div class="notice-doc nd-pdf nd-legal">' + "".join(out) + "</div>"
    sizes = Counter(round(l["size"]) for _, img, ls in pages if img is None for l in ls if len(l["text"]) >= 10)
    body_pt = sizes.most_common(1)[0][0] if sizes else 12
    # 쪽 안의 그림은 원문의 비율대로: 그림 너비(pt) ÷ 본문 글자 크기(pt) em (좁은 화면에서는 화면 너비까지만)
    html = re.sub(r'data-w="([\d.]+)"', lambda m: 'style="width:%.2fem"' % (float(m.group(1)) / body_pt), html)
    if len(_cache) > 8:
        _cache.clear()
    _cache[key] = html
    return html
