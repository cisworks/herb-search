# -*- coding: utf-8 -*-
"""
대한민국약전(KP 13, 제2026-44호) hwpx 6개를 읽어 "대한민국약전 검색"(/kp)에서 쓰는 항목 목록으로 만든다.

    [별표 1] 통칙            -> 번호 제목(1. 일반사항 ...)마다 한 항목
    [별표 2] 제제총칙        -> Ⅰ./Ⅱ., 1., 1.1. 제목마다 한 항목
    [별표 3] 의약품각조 제1부 -> 품목(한글명 + 영문명)마다 한 항목
    [별표 4] 의약품각조 제2부 -> 품목마다 한 항목(그룹: 생물학적제제 등, 방사성의약품, 첨가제, 의약외품 ...)
    [별표 5] 일반시험법      -> "N. 시험법 이름"마다 한 항목
    [별표 6] 일반정보        -> "N. 이름"마다 한 항목

문단은 hwpx 의 순서대로 HTML 로 바꾼다(굵게/기울임/위·아래첨자, 수식, 표, 그림). 의약품각조는 "성상/확인시험/순도시험..." 항목명
(문자 스타일 "항목명")으로 구간을 나눠 생약 검색 화면과 같은 접고 펴는 구간으로 보여 준다.
수식 변환은 parse_hwpx 의 변환기를 그대로 쓴다. 이 모듈은 항목의 본문(html)을 zlib 로 압축해 담는다(메모리를 아끼려고).
"""

import collections
import html
import re
import zipfile
import zlib
from xml.etree import ElementTree as ET

from parse_hwpx import (
    _EQ_SUB_MARKER_RE,
    _ITALIC_MARKER_RE,
    _apply_equation_markup,
    _convert_equation,
    _plain_markup,
    fix_private_use_chars,
)

HP = "{http://www.hancom.co.kr/hwpml/2011/paragraph}"
HH = "{http://www.hancom.co.kr/hwpml/2011/head}"
HC = "{http://www.hancom.co.kr/hwpml/2011/core}"

# 문서 번호 -> (파일명 머리, 화면 이름, 종류)
DOCS = {
    1: ("[별표 1]", "통칙", "ref"),
    2: ("[별표 2]", "제제총칙", "ref"),
    3: ("[별표 3]", "의약품각조 제1부", "drug"),
    4: ("[별표 4]", "의약품각조 제2부", "drug"),
    5: ("[별표 5]", "일반시험법", "ref"),
    6: ("[별표 6]", "일반정보", "ref"),
}

IMG_URL = "/kp/img/{doc}/{name}"
_TBL_HEAD_BG = "#ebebeb"  # 표 머리 행의 밝은 회색 배경
_TBL_TITLE_RE = re.compile(r"^(?:표|Table)\s*\d+")  # 표 안의 표 번호·설명 줄("표 1. ...")
# 열이 좁아 값이 두 줄로 꺾이는 표를 "첫 줄 글//둘째 줄 첫 칸 글"로 알아보고, 줄바꿈하지 않을 열(0부터)을 정한다(통칙 일반사항의 표들)
_NOWRAP_COLS = {
    "계량 항목/단위/기호//각도": {0, 1},  # 첫 표(계량 항목·단위·기호)
    # 둘째 표(SI 접두어): 넷째 열("마이크로")이 꺾이지 않게 넓히면 표 폭이 고정이라 나머지 열이 좁아져 꺾이므로, 모든 열을 줄바꿈하지 않게 해서 표 자체가 넓어지게 한다
    "이름/기호/인자/이름/기호/인자//기가": {0, 1, 2, 3, 4, 5},
}


def _is_neutral_gray(color):
    """"#EFEFEF" 같은 무채색(회색) 배경인가. 원문의 색 있는 칸(노랑 등)은 그대로 둔다."""
    m = re.fullmatch(r"#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})", color.strip())
    if not m:
        return False
    r, g, b = (int(x, 16) for x in m.groups())
    return max(r, g, b) - min(r, g, b) <= 6 and r >= 0xB0

_HANGUL_RE = re.compile(r"[가-힣]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_WS_RE = re.compile(r"\s+")

# 글자 서식 비트
B_BOLD, B_ITALIC, B_SUB, B_SUP, B_UNDER = 1, 2, 4, 8, 16

# 사용자 영역(한컴 기호 글꼴) 글자 -> 화면에 보이는 글자
_PUA_MAP = {
    "": "·",
    "": "•",
    "": "|",
    "\U000f070b": "蓖",
}
_PUA_LEFT_RE = re.compile("[-]")  # 위에서 바꾸지 못한 사용자 영역 글자(화면에 네모로 보인다)는 뺀다

_NAME_STYLES = {
    "* 의약품명",
    "* 의약품명 사본2",
    "* 의약외품명",
    "* 의약외품명 사본2",
    "* 생약제제명",
    "* 생물학적제제명",
}
# 굵은 제목처럼 보이게 할 문단 스타일(일반시험법/일반정보 본문의 소제목들)
_HEADING_STYLES = {"* 항목명", "* 소항목명", "* 표제목", "표제목", "* 부록제목", "* 그림제목", "그림제목", "소제목", "제목", "* 큰제목"}


def _local(tag):
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _fix_text(s):
    if not s:
        return s
    for bad, good in _PUA_MAP.items():
        if bad in s:
            s = s.replace(bad, good)
    return _PUA_LEFT_RE.sub("", fix_private_use_chars(s))


def equation_html(script):
    """hwpx 수식 스크립트 -> (HTML, 평문)."""
    try:
        marked = _convert_equation(script)
    except Exception:  # noqa: BLE001  변환 못 하는 수식은 원문 스크립트를 그대로 보여 준다
        return html.escape(script or ""), script or ""
    esc = html.escape(marked, quote=False)
    esc = _ITALIC_MARKER_RE.sub(r"<i>\1</i>", esc)
    esc = _EQ_SUB_MARKER_RE.sub(r"<sub>\1</sub>", esc)
    return _apply_equation_markup(esc), _plain_markup(marked)


class _Header:
    """header.xml 의 문자 모양/문단 모양/스타일/테두리 카탈로그."""

    def __init__(self, data):
        root = ET.fromstring(data)
        self.styles = {}  # id -> (type, name)
        for s in root.iter(HH + "style"):
            self.styles[s.get("id")] = (s.get("type"), (s.get("name") or "").strip())
        self.charpr = {}  # id -> 서식 비트
        for c in root.iter(HH + "charPr"):
            f = 0
            if c.find(HH + "bold") is not None:
                f |= B_BOLD
            if c.find(HH + "italic") is not None:
                f |= B_ITALIC
            if c.find(HH + "subscript") is not None:
                f |= B_SUB
            if c.find(HH + "supscript") is not None:
                f |= B_SUP
            u = c.find(HH + "underline")
            if u is not None and u.get("type") not in (None, "NONE"):
                f |= B_UNDER
            self.charpr[c.get("id")] = f
        self.parapr = {}  # id -> (정렬, 왼쪽 여백, 첫줄 들여쓰기)
        for p in root.iter(HH + "paraPr"):
            al = p.find(HH + "align")
            align = (al.get("horizontal") if al is not None else "JUSTIFY") or "JUSTIFY"
            marg = None
            for d in p.iter(HP + "default"):
                marg = d.find(HH + "margin")
            if marg is None:
                marg = p.find(".//" + HH + "margin")
            left = intent = 0
            if marg is not None:
                try:
                    left = int(marg.find(HC + "left").get("value") or 0)
                    intent = int(marg.find(HC + "intent").get("value") or 0)
                except (AttributeError, ValueError):
                    pass
            self.parapr[p.get("id")] = (align, left, intent)
        self.borders = {}  # id -> ((왼,오,위,아래 테두리 굵기 px 또는 0), 배경색 또는 "")
        for b in root.iter(HH + "borderFill"):
            sides = []
            for tag in ("leftBorder", "rightBorder", "topBorder", "bottomBorder"):
                e = b.find(HH + tag)
                w = 0
                if e is not None and e.get("type") not in (None, "NONE"):
                    m = re.match(r"([\d.]+)", e.get("width") or "0.1")
                    mm = float(m.group(1)) if m else 0.1
                    w = 2 if mm >= 0.3 else 1
                sides.append(w)
            fill = ""
            wb = b.find(".//" + HC + "winBrush")
            if wb is not None:
                face = wb.get("faceColor") or ""
                if face and face.lower() not in ("none", "#ffffff"):
                    fill = face
            self.borders[b.get("id")] = (tuple(sides), fill)

    def style_name(self, sid):
        return self.styles.get(sid, ("", ""))[1]


class _Ctx:
    def __init__(self, docno, header, manifest):
        self.docno = docno
        self.h = header
        self.manifest = manifest  # 그림 id -> 확장자
        self.col_w = 23668  # 한 단 폭(hwpunit): 표 폭 비율 계산용. parse_doc 이 문서에서 읽은 값으로 바꾼다
        self.drawn_skipped = 0  # 그리지 못한 도형 수(점검용)
        self.drug = DOCS[docno][2] == "drug"
        self.label_rx = None  # 항목명 서식이 빠진 문단을 알아보는 정규식(parse_doc 이 문서의 항목명 어휘로 만든다)
        self.label_words = set()  # 문서에서 배운 항목명 어휘(공백 뺀 글자)

    # ---- 글자 ---------------------------------------------------------
    def t_pieces(self, t):
        """<hp:t> 안의 글자와 탭/줄바꿈을 [문자열...] 로(탭 \\t, 줄바꿈 \\n)."""
        out = []
        if t.text:
            out.append(t.text)
        for ch in t:
            tag = _local(ch.tag)
            if tag == "tab":
                out.append("\t")
            elif tag == "lineBreak":
                out.append("\n")
            elif tag in ("nbSpace", "fwSpace"):
                out.append(" ")
            elif tag == "hyphen":
                out.append("-")
            if ch.tail:
                out.append(ch.tail)
        return _fix_text("".join(out))

    def flags_for(self, run_cp, t):
        f = self.h.charpr.get(run_cp, 0)
        sty = self.h.style_name(t.get("charStyleIDRef")).lstrip("* ").strip() if t.get("charStyleIDRef") else ""
        if sty.startswith("아래첨자"):
            f |= B_SUB
        elif sty.startswith("위첨자"):
            f |= B_SUP
        elif sty.startswith("학명"):
            f |= B_ITALIC
        return f, sty

    # ---- 문단 ---------------------------------------------------------
    def para(self, p):
        """최상위 문단 하나 -> 블록 목록. 블록: {"k":"p"|"tbl"|"img", "html", "plain", ...}"""
        blocks = []
        cur = {"html": [], "plain": [], "lab": None, "started": False}

        def flush():
            h = "".join(cur["html"])
            plain = _WS_RE.sub(" ", "".join(cur["plain"])).strip()
            if plain or "<img" in h or "kp-eq" in h:
                blk = self._p_block(p, h, plain, cur["lab"])
                blk["lead"] = cur.get("lead", 0)  # 문단 맨 앞의 공백 수(원문에서 들여 쓴 정도)
                blocks.append(blk)
            cur["html"], cur["plain"], cur["lab"], cur["started"], cur["lead"] = [], [], None, False, 0

        figs = []  # 이어서 나온 그림 개체들(같은 그림의 여러 장, 또는 설명이 달린 그림)
        floating = self._floating_items(p) if self.docno in (5, 6) else None  # 떠 있는 그림 + 글상자(알코올수측정법): 위치를 원문대로
        floating_done = False

        def emit_figs():
            """모인 그림들을 "그림(가운데 정렬) + 설명 줄" 블록으로 내보낸다. 글 한가운데에 얹힌 그림이 글과 한 문단으로 섞이지 않게 하고,
            그림 개체에 딸린 설명(caption: "그림 1. 브래그의 법칙 ...")이 빠지지 않게 한다."""
            if not figs:
                return
            fig = self._p_block(p, "".join(f["img"] for f in figs), "", None)
            fig.update(al="c", left=0, ind=0)
            caps = [f["cap"] for f in figs if f["cap"]]
            for c in [c for c in caps if c["top"]]:
                blocks.extend(dict(x) for x in c["blocks"])
            blocks.append(fig)
            for c in [c for c in caps if not c["top"]]:
                blocks.extend(dict(x) for x in c["blocks"])
            figs.clear()

        for run in p.findall(HP + "run"):
            cp = run.get("charPrIDRef")
            for ch in run:
                tag = _local(ch.tag)
                if floating and ch in floating[1]:
                    if not floating_done:
                        floating_done = True
                        emit_figs()
                        flush()
                        fl_html = self._figure_from_items(floating[0])
                        if fl_html:
                            blocks.append({"k": "fig", "html": fl_html[0], "plain": fl_html[1]})
                    continue
                if figs and tag != "pic":
                    emit_figs()
                if tag == "pic":
                    pos = ch.find(HP + "pos")
                    tac = pos.get("treatAsChar") if pos is not None else None
                    # 설명이 딸린 그림, 또는 글자처럼 놓이지 않고 떠 있는 그림(일반시험법/일반정보)은 글 사이에서 따로 한 줄로 놓는다
                    if ch.find(HP + "caption") is not None or (tac != "1" and self.docno in (5, 6)):
                        img = self._pic_img(ch)
                        if img:
                            flush()
                            figs.append({"img": img, "cap": self._pic_caption(ch)})
                            continue
                if tag == "container" and self.docno in (5, 6):
                    fig_html = self._container_figure(ch)
                    if fig_html:
                        flush()
                        fcap = self._pic_caption(ch) if ch.find(HP + "caption") is not None else None
                        if fcap and fcap["top"]:
                            blocks.extend(dict(x) for x in fcap["blocks"])
                        blocks.append({"k": "fig", "html": fig_html[0], "plain": fig_html[1]})  # 블록 HTML 을 그대로 쓰는 종류(<p> 안에 <div> 를 넣지 않는다)
                        if fcap and not fcap["top"]:
                            blocks.extend(dict(x) for x in fcap["blocks"])
                        continue
                if tag in ("container", "rect", "ellipse") and ch.find(HP + "caption") is not None:
                    tmp = {"html": [], "plain": [], "lab": None, "started": False}
                    self._shape(ch, tmp)  # 묶음 안의 그림/글을 같은 방식으로 꺼낸다
                    img = "".join(tmp["html"])
                    if img:
                        flush()
                        figs.append({"img": img, "cap": self._pic_caption(ch)})
                        continue
                if tag == "t":
                    self._text(ch, cp, cur)
                elif tag == "tbl":
                    flush()
                    self._hoist_lab = None
                    thtml, tplain = self.table(ch)
                    if thtml:
                        if self._hoist_lab:  # 표 맨 왼쪽 칸에 들어 있던 항목명("제법")은 표 앞의 항목명 줄이 된다(다른 항목의 제법과 같게 접고 펴는 구간으로)
                            lab_blk = self._p_block(p, "", self._hoist_lab, self._hoist_lab)
                            lab_blk["lead"] = 0
                            lab_blk["hoist"] = True  # 글이 없는 항목명 줄: 구간 머리 이름으로만 쓰고 빈 문단은 그리지 않는다
                            blocks.append(lab_blk)
                            self._hoist_lab = None
                        blocks.append({"k": "tbl", "html": thtml, "plain": tplain})
                elif tag == "pic":
                    self._pic(ch, cur)
                elif tag == "equation":
                    sc = ch.find(HP + "script")
                    if sc is not None and sc.text:
                        eh, ep = equation_html(sc.text)
                        cur["html"].append(f'<span class="kp-eq">{eh}</span>')
                        cur["plain"].append(ep)
                        cur["started"] = True
                elif tag == "ole" and not any(_local(x.tag) == "equation" for x in p.iter()):
                    self._ole_img(ch, cur)  # 수식이 따로 없는 OLE 개체(ChemDraw 구조식 등)는 마지막으로 그려 둔 그림(WMF)을 보인다
                elif tag in ("container", "rect", "ellipse", "line", "polygon", "curve", "arc", "connectLine", "textart", "ole", "compose", "dutmal"):
                    self._shape(ch, cur)
        emit_figs()
        flush()
        return blocks

    # ---- 그림 묶음(그림 + 글상자)을 원문 위치대로 ------------------------------------------------------
    @staticmethod
    def _mmul(a, b):
        return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]

    @classmethod
    def _obj_matrix(cls, el):
        """개체의 renderingInfo 에 차례로 적힌 변환 행렬(transMatrix, 그다음 scaMatrix/rotMatrix 쌍이 바깥 묶음부터 자기 자신까지)을 모두 곱한
        3x3 행렬. 바깥 묶음의 이동·크기가 이미 들어 있어서, 개체 자기 좌표(0..원래 크기)를 이 행렬로 옮기면 그림 묶음 맨 바깥 기준 위치와 크기가 된다."""
        m = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        ri = next((c for c in el if _local(c.tag) == "renderingInfo"), None)  # hc: 이름 공간이라 이름(local)으로 찾는다
        if ri is None:
            return m
        for mx in ri:
            try:
                e = [float(mx.get(k)) for k in ("e1", "e2", "e3", "e4", "e5", "e6")]
            except (TypeError, ValueError):
                continue
            m = cls._mmul(m, [[e[0], e[1], e[2]], [e[3], e[4], e[5]], [0.0, 0.0, 1.0]])
        return m

    def _pics_stacked(self, pics):
        """묶음 안의 그림들이 문서 순서대로 위에서 아래로 이어 붙은 것인가(가로 범위는 거의 같고 세로로는 겹치지 않음). 나란히 놓인 그림이면 False."""
        rects = []
        for pic in pics:
            org = pic.find(HP + "orgSz")
            if org is None:
                return False
            try:
                ow, oh = float(org.get("width")), float(org.get("height"))
            except (TypeError, ValueError):
                return False
            m = self._obj_matrix(pic)
            x, y, w, h = m[0][2], m[1][2], m[0][0] * ow, m[1][1] * oh  # 배율이 음수(뒤집힌 그림)면 x, y 가 그림의 반대쪽 끝이다
            if w == 0 or h == 0:
                return False
            rects.append((min(x, x + w), min(y, y + h), max(x, x + w), max(y, y + h)))
        for a, b in zip(rects, rects[1:]):
            tol = 0.05 * max(a[3] - a[1], b[3] - b[1])
            if b[1] < a[3] - tol:  # 다음 그림이 앞 그림 아래에서 시작해야 한다
                return False
            ov = min(a[2], b[2]) - max(a[0], b[0])
            if ov < 0.5 * min(a[2] - a[0], b[2] - b[0]):  # 가로로 거의 겹쳐야 한다
                return False
        return True

    def _fig_items(self, el, items):
        """그림 묶음(container) 안의 그림과 글상자를 (종류, x, y, 폭, 높이, 내용) 으로 모은다(좌표는 묶음 맨 바깥 기준)."""
        for ch in el:
            tag = _local(ch.tag)
            if tag == "container":
                self._fig_items(ch, items)
                continue
            org = ch.find(HP + "orgSz")
            if tag not in ("pic", "rect", "ellipse", "polygon", "textart") or org is None:
                continue
            m = self._obj_matrix(ch)
            try:
                ow, oh = float(org.get("width")), float(org.get("height"))
            except (TypeError, ValueError):
                continue
            x, y, w, h = m[0][2], m[1][2], abs(m[0][0] * ow), abs(m[1][1] * oh)
            if w <= 0 or h <= 0:
                continue
            if tag == "pic":
                img = self._pic_img(ch)
                if img:
                    items.append(("img", x, y, w, h, img))
                continue
            dt = ch.find(HP + "drawText")
            if dt is None:
                continue
            lines = self._textbox_lines(dt)
            if any(t[2].strip() for t in lines):
                items.append(("box", x, y, w, h, lines))

    def _textbox_lines(self, dt):
        """글상자(drawText)의 문단들 -> [(정렬, HTML, 평문, 앞 공백 수) ...]. 글상자 안에 든 한 줄짜리 표는 위 줄의 항목 아래에 이어 붙인다."""
        lines = []
        for dp in (dt.find(HP + "subList") if dt.find(HP + "subList") is not None else dt).findall(HP + "p"):
            allb = self.para(dp)
            bl = [b for b in allb if b["k"] == "p"]
            tb = [b for b in allb if b["k"] == "tbl"]
            if tb and lines and not any(b["plain"].strip() for b in bl):
                # 글상자 안에 든 한 줄짜리 표(점도측정법 그림 2: "그림 2a  그림 2b  그림 2c" 아래 "공축이중원통형회전점도계 | 단일원통형회전점도계 | ...")는 위 줄의 항목 수와 같으면
                # 칸마다 위 줄 항목 아래에 이어 붙여 같은 열에 놓는다. 맞지 않으면 표의 글만 가운데 줄로 덧붙인다.
                cells = [_WS_RE.sub(" ", re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", tb[0]["html"], re.S)]
                parts = [x for x in re.split(r"\s{2,}", lines[-1][2].strip()) if x]
                if len(parts) != len(cells):
                    parts = [x for x in re.split(r"\s+(?=그림\s*\d)", lines[-1][2].strip()) if x]  # 평문에서는 글자 사이 공백이 하나로 줄어 있다
                if len(cells) >= 2 and len(parts) == len(cells) and tb[0]["html"].count("<tr>") == 1:
                    colhtml = '<span style="display:flex;width:100%">' + "".join(f'<span style="flex:1;min-width:0;padding:0 0.9em;text-align:center;white-space:normal;word-break:break-all">{html.escape(p_, quote=False)}<br>{html.escape(c_, quote=False)}</span>' for p_, c_ in zip(parts, cells)) + "</span>"
                    lines[-1] = ("c", colhtml, " ".join(f"{p_} {c_}" for p_, c_ in zip(parts, cells)), 0)
                else:
                    lines.append(("c", html.escape(" ".join(c_ for c_ in cells if c_), quote=False), " ".join(cells), 0))
                continue
            raw = next(("".join(tt.itertext()) for tt in dp.iter(HP + "t") if "".join(tt.itertext()).strip()), "")
            lead = len(raw) - len(raw.lstrip(" \u3000"))
            lines.append((bl[0]["al"] if bl else "j", "".join(b["html"] for b in bl), " ".join(b["plain"] for b in bl), lead))
        return lines

    def _container_figure(self, cont):
        """그림과 글상자(범례, 치수, "그림 1. ..." 설명)가 같이 든 그림 묶음 -> (HTML, 평문). 글상자 위치를 원문대로 배치해, 설명이 그림 옆·아래의
        제자리에 오게 한다. 그림만 있거나 글상자만 있는 묶음은 None (기존 방식으로 그린다)."""
        items = []
        self._fig_items(cont, items)
        return self._figure_from_items(items)

    def _floating_items(self, p):
        """문단에 글자처럼 놓이지 않고 떠 있는(treatAsChar=0) 그림과 글상자가 같이 있으면(알코올수측정법의 장치 그림 + 범례 상자) 문단 기준 위치(pos)와
        크기(sz)로 항목을 모은다. (항목 목록, 쓴 요소 집합) 또는 None. 위치 기준이 서로 다르면 쓰지 않는다."""
        items, els, refs = [], set(), set()
        for run in p.findall(HP + "run"):
            for ch in run:
                tag = _local(ch.tag)
                if tag not in ("pic", "rect"):
                    continue
                pos, sz = ch.find(HP + "pos"), ch.find(HP + "sz")
                if pos is None or sz is None or pos.get("treatAsChar") == "1":
                    continue
                try:
                    def sg(v):
                        v = int(v)
                        return v - 2 ** 32 if v > 2 ** 31 else v
                    x, y, w, h = sg(pos.get("horzOffset") or 0), sg(pos.get("vertOffset") or 0), float(sz.get("width")), float(sz.get("height"))
                except (TypeError, ValueError):
                    continue
                if w <= 0 or h <= 0:
                    continue
                if tag == "pic":
                    img = self._pic_img(ch)
                    if img:
                        items.append(("img", x, y, w, h, img))
                        els.add(ch)
                        refs.add((pos.get("horzRelTo"), pos.get("vertRelTo")))
                    continue
                dt = ch.find(HP + "drawText")
                if dt is None:
                    continue
                lines = self._textbox_lines(dt)
                if any(t[2].strip() for t in lines):
                    items.append(("box", x, y, w, h, lines))
                    els.add(ch)
                    refs.add((pos.get("horzRelTo"), pos.get("vertRelTo")))
        if len(refs) != 1 or not any(i[0] == "img" for i in items) or not any(i[0] == "box" for i in items):
            return None
        return items, els

    def _figure_from_items(self, items):
        """(종류, x, y, 폭, 높이, 내용) 항목들 -> 그림 상자 (HTML, 평문). 위치와 크기는 상자 전체 크기에 대한 %."""
        if not any(i[0] == "img" for i in items) or not any(i[0] == "box" for i in items):
            return None
        x0 = min(i[1] for i in items)
        y0 = min(i[2] for i in items)
        x1 = max(i[1] + i[3] for i in items)
        y1 = max(i[2] + i[4] for i in items)
        W, H = x1 - x0, y1 - y0
        if W <= 0 or H <= 0:
            return None
        out, plains = [], []
        for kind, x, y, w, h, content in items:
            pos = f"left:{(x - x0) * 100 / W:.2f}%;top:{(y - y0) * 100 / H:.2f}%;width:{w * 100 / W:.2f}%;height:{h * 100 / H:.2f}%"
            if kind == "img":
                out.append(re.sub(r' style="[^"]*"', "", content).replace("<img ", f'<img style="{pos}" ', 1))
            else:
                lines = []
                for al, lh, lp, lead in content:
                    cls = "kp-fl" + (" kp-fc" if al == "c" else "")
                    pad = f' style="padding-left:{min(lead, 12) * 0.3:.1f}em"' if lead >= 2 and al != "c" else ""
                    if '<span class="kp-tab"></span>' in lh:  # 탭으로 벌린 "시험기 ... 보조판": 칸 양끝에 놓는다
                        segs = lh.split('<span class="kp-tab"></span>')
                        lines.append(f'<div class="{cls} kp-fsplit">' + "".join(f"<span>{sg}</span>" for sg in segs if sg.strip()) + "</div>")
                    else:
                        lines.append(f'<div class="{cls}"{pad}>{lh.strip() or "&nbsp;"}</div>')
                    if lp.strip():
                        plains.append(lp.strip())
                out.append(f'<div class="kp-fbox" style="{pos}">' + "".join(lines) + "</div>")
        html_ = f'<div class="kp-fig" style="width:min({W / 900:.2f}em,100%);aspect-ratio:{W:.0f}/{H:.0f}">' + "".join(out) + "</div>"
        return html_, _WS_RE.sub(" ", " ".join(plains)).strip()

    def _pic_caption(self, el):
        """그림(또는 그림 묶음) 개체에 딸린 설명(caption) -> {"blocks": [설명 블록 ...], "top": 그림 위인지} 또는 None.
        설명 안에 범례 표와 제목 줄이 같이 있어도(그림 3) 순서대로 모두 가져온다. 빈 줄은 버린다."""
        cap = el.find(HP + "caption")
        if cap is None:
            # 설명 개체는 없지만 그림 위에 얹힌 글상자 글자가 있으면 그것을 그림 아래 설명 줄로 쓴다
            dt = " ".join(_WS_RE.sub(" ", "".join(x.itertext())).strip() for x in el.iter(HP + "drawText")).strip()
            if not dt:
                return None
            txt = _fix_text(dt)
            return {"blocks": [{"k": "p", "html": html.escape(txt, quote=False), "plain": txt, "lab": None, "al": "c", "left": 0, "ind": 0}], "top": False}
        blocks_out = []
        for cp_ in (cap.find(HP + "subList") if cap.find(HP + "subList") is not None else cap).findall(HP + "p"):
            for cb in self.para(cp_):
                if cb["k"] == "p":
                    if cb["plain"].strip():
                        cb = dict(cb, al="c", left=0, ind=0, lab=None, html=re.sub(r"[  ]{2,}", " ", cb["html"]).strip())
                        blocks_out.append(cb)
                elif cb.get("html"):
                    blocks_out.append(cb)
        if not blocks_out:
            return None
        # 이어진 표(범례 표 둘 이상, 그림 3의 "A~E" 와 "F~K")는 원문처럼 한 줄에 나란히 놓는다
        merged = []
        for blk in blocks_out:
            if blk["k"] == "tbl" and merged and merged[-1]["k"] == "tbl":
                merged[-1] = {"k": "tbl", "html": merged[-1]["html"] + blk["html"], "plain": (merged[-1]["plain"] + " " + blk.get("plain", "")).strip(), "row": True}
            else:
                merged.append(dict(blk, row=False))
        blocks_out = [dict(x, html='<div class="kp-tblrow">' + x["html"] + "</div>") if x.get("row") else x for x in merged]
        return {"blocks": blocks_out, "top": (cap.get("side") or "BOTTOM").upper() == "TOP"}

    def _p_block(self, p, h, plain, lab):
        al, left, intent = self.h.parapr.get(p.get("paraPrIDRef"), ("JUSTIFY", 0, 0))
        b = {"k": "p", "html": h, "plain": plain, "lab": lab, "al": al[0].lower(), "left": left, "ind": intent}
        return b

    def _text(self, t, cp, cur):
        text = self.t_pieces(t)
        if text == "":
            return
        f, sty = self.flags_for(cp, t)
        is_label = sty in ("항목명", "통칙_항목명") and not cur["started"] and text.strip()
        if is_label and self.drug:
            lab = _WS_RE.sub("", text)
            tail = ""
            m = re.match(r"^(.*?[가-힣A-Za-z])(\d{1,2}\)?)$", lab)  # "확인시험1)" 처럼 번호가 항목명에 붙은 경우
            if m:
                lab, tail = m.group(1), m.group(2)
            words = self.label_words
            if re.match(r"^\d{1,2}[).]", lab) or re.fullmatch(r"\d{1,2}\)?", lab):
                lab = ""  # "3)비소" 처럼 번호로 시작하는 것은 항목명이 아니라 구간 안의 소항목이다(아래에서 굵은 글자로 그린다)
            elif words and lab not in words:
                # 항목명 서식이 뒤따르는 글까지 번졌으면("순도시험1)용해상태", "정량법이약 ...") 앞의 항목명 단어만 떼어 낸다
                w = next((x for x in sorted(words, key=len, reverse=True) if lab.startswith(x) and len(lab) > len(x)), None)
                if w and (len(lab) > 12 or re.match(r"^\d{1,2}\)", lab[len(w):])):
                    count, k = 0, 0
                    while k < len(text) and count < len(w):
                        if not text[k].isspace():
                            count += 1
                        k += 1
                    lab, tail = w, text[k:].lstrip()
            if lab:
                cur["lab"] = lab
                cur["plain"].append(lab + " ")
                cur["started"] = True
                if tail:
                    cur["plain"].append(tail)
                    cur["html"].append(html.escape(tail, quote=False))
                return
        if not cur["started"]:
            raw_text = text
            text = text.lstrip()  # 문단 맨 앞의 공백/탭(전각 공백 포함)은 내어쓰기로 대신하므로 버린다(버린 개수는 cur["lead"] 에 남긴다)
            cur["lead"] = cur.get("lead", 0) + len(raw_text) - len(text)
            if text == "":
                return
            # 항목명 문자 스타일이 빠진 문단("성 상", "확인시험  이 약은 ..."): 문서에서 배운 항목명 어휘로 알아본다
            if self.drug and self.label_rx is not None and not sty.startswith(("학명", "아래첨자", "위첨자")):
                m = self.label_rx.match(text)
                if m:
                    cur["lab"] = _WS_RE.sub("", m.group(1))
                    cur["plain"].append(cur["lab"] + " ")
                    cur["started"] = True
                    text = text[m.end():].lstrip(" \t")
                    if text == "":
                        return
        if text.strip():
            cur["started"] = True
        cur["plain"].append(text.replace("\t", " "))
        esc = html.escape(text, quote=False).replace("\t", '<span class="kp-tab"></span>').replace("\n", "<br>")
        if not esc:
            return
        if sty in ("항목명", "통칙_항목명", "소항목명", "소항목명 사본1"):
            f |= B_BOLD
        if f & B_SUB:
            esc = f"<sub>{esc}</sub>"
        if f & B_SUP:
            esc = f"<sup>{esc}</sup>"
        if f & B_ITALIC:
            esc = f"<i>{esc}</i>"
        if f & B_BOLD:
            esc = f"<b>{esc}</b>"
        if f & B_UNDER:
            esc = f"<u>{esc}</u>"
        cur["html"].append(esc)

    # ---- 그림 / 도형 ---------------------------------------------------
    def _pic_img(self, pic):
        """그림 개체 -> <img> HTML (이미지가 없으면 빈 문자열)."""
        tmp = {"html": [], "plain": [], "started": False}
        self._pic(pic, tmp, with_caption=False)
        return "".join(tmp["html"])

    def _pic(self, pic, cur, with_caption=True):
        img = pic.find(HC + "img")
        bid = img.get("binaryItemIDRef") if img is not None else None
        if not bid:
            return
        cs = pic.find(HP + "curSz")
        w = int(cs.get("width")) if cs is not None and cs.get("width") else 0
        if w <= 0:  # 현재 크기(curSz)가 0 으로 적힌 그림(화학구조식 등): 문서에 지정한 크기(sz) → 원래 크기(orgSz) 순으로 쓴다
            used = ""
            for tag in ("sz", "orgSz"):
                el = pic.find(HP + tag)
                if el is not None and (el.get("width") or "0").isdigit() and int(el.get("width")) > 0:
                    w = int(el.get("width"))
                    used = tag
                    break
            if used == "orgSz":
                # 그림 묶음(container) 안의 그림은 현재 크기·지정 크기가 없고 원래 크기(orgSz)는 묶음에 맞추기 전의 크기다(분말 X선 회절측정법 그림 1: 원래 274800, 묶음 폭 23576).
                # 묶음 안에서 줄인 비율이 마지막 배율(scaMatrix e1)에 있으므로 곱한다
                ri = pic.find(HP + "renderingInfo")
                scas = ri.findall(HC + "scaMatrix") if ri is not None else []
                try:
                    e1 = float(scas[-1].get("e1")) if scas else 1.0
                except (TypeError, ValueError):
                    e1 = 1.0
                if 0 < e1 < 0.98:
                    w = int(w * e1)
            if 0 < w < 100:  # 크기가 0 이고 원래 크기도 10x10 정도인 더미 그림(미분화에토돌락의 빈 그림 파일): 보이지 않는 그림이라 넣지 않는다. 넣으면 "그림을 표시하지 못했습니다"가 뜨고, 원문 PDF 의 그림 개수와 어긋나 구조식을 다시 그리지 못한다
                return
        crop = ""
        clip, dim = pic.find(HP + "imgClip"), pic.find(HP + "imgDim")
        if clip is not None and dim is not None:
            try:
                dw, dh = int(dim.get("dimwidth")), int(dim.get("dimheight"))
                l, r = int(clip.get("left")) / dw, int(clip.get("right")) / dw
                tp, bt = int(clip.get("top")) / dh, int(clip.get("bottom")) / dh
                if dw > 0 and dh > 0 and (r - l < 0.985 or bt - tp < 0.985):
                    crop = "?c=%.4f,%.4f,%.4f,%.4f" % (max(0, l), max(0, tp), min(1, r), min(1, bt))
            except (TypeError, ValueError, ZeroDivisionError):
                pass
        ext = self.manifest.get(bid, "")
        src = IMG_URL.format(doc=self.docno, name=bid) + crop
        style = f' style="width:{w / 900:.2f}em"' if w > 0 else ""
        cur["html"].append(f'<img class="kp-img" src="{src}"{style} alt="" loading="lazy" data-ext="{ext}">')
        cur["started"] = True
        # 그림 위에 얹힌 글상자 글자는 그림 아래 줄로 붙인다
        cap = " ".join(_WS_RE.sub(" ", "".join(x.itertext())).strip() for x in pic.iter(HP + "drawText")).strip() if with_caption else ""
        if cap:
            cur["html"].append(f'<br><span class="kp-cap">{html.escape(_fix_text(cap), quote=False)}</span>')
            cur["plain"].append(cap)

    def _ole_img(self, ole, cur):
        """OLE 개체(BinData/oleN.ole) -> <img>. 그림 주소는 일반 그림과 같고, 서버가 OLE 안의 메타파일을 꺼내 SVG 로 바꿔 준다(kp_ole.py)."""
        bid = ole.get("binaryItemIDRef")
        if not bid:
            return
        w = 0
        for tag in ("curSz", "sz", "orgSz"):
            el = ole.find(HP + tag)
            if el is not None and (el.get("width") or "0").isdigit() and int(el.get("width")) > 0:
                w = int(el.get("width"))
                break
        if self.manifest.get(bid) != "ole":
            return  # 안에 그림이 없는 빈 OLE 개체(깨진 그림 표시가 뜨지 않게 그리지 않는다)
        style = f' style="width:{w / 900:.2f}em"' if w > 0 else ""
        cur["html"].append(f'<img class="kp-img" src="{IMG_URL.format(doc=self.docno, name=bid)}"{style} alt="" loading="lazy" data-ext="ole">')
        cur["started"] = True

    def _shape(self, shp, cur):
        """컨테이너/도형 안의 그림·수식·글상자 글자만 꺼내 그린다(선·도형 자체는 그리지 못한다)."""
        tag = _local(shp.tag)
        if tag == "ole":
            return  # 수식 개체(OLE): 같은 자리에 수식(<hp:equation>)이 따로 있다
        found = False
        pics = list(shp.iter(HP + "pic"))
        stacked = tag == "container" and len(pics) >= 2 and self._pics_stacked(pics)
        if stacked:
            cur["html"].append('<span class="kp-imgstack">')  # 위아래로 이어 붙인 그림들(분말 X선 회절측정법 그림 1): 화면 폭이 넓어도 한 줄에 나란히 놓이지 않고 위아래로 붙는다
        for pic in pics:
            self._pic(pic, cur)
            found = True
        if stacked:
            cur["html"].append("</span>")
        for eq in shp.iter(HP + "equation"):
            sc = eq.find(HP + "script")
            if sc is not None and sc.text:
                eh, ep = equation_html(sc.text)
                cur["html"].append(f'<span class="kp-eq">{eh}</span>')
                cur["plain"].append(ep)
                found = True
        texts = []
        for dt in shp.iter(HP + "drawText"):
            for p in dt.iter(HP + "p"):
                s = _WS_RE.sub(" ", _fix_text("".join("".join(t.itertext()) for t in p.iter(HP + "t")))).strip()
                if s:
                    texts.append(s)
        if texts:
            cur["html"].append('<span class="kp-cap">' + "<br>".join(html.escape(s, quote=False) for s in texts) + "</span>")
            cur["plain"].append(" ".join(texts))
            cur["started"] = True
            found = True
        if not found and tag in ("container", "polygon", "curve", "connectLine"):
            self.drawn_skipped += 1
            cur["html"].append('<span class="kp-cap kp-missing">[도형 그림은 표시하지 못했습니다]</span>')
            cur["started"] = True

    # ---- 표 -----------------------------------------------------------
    def table(self, tbl):
        rows = []
        plain_parts = []
        ncols = int(tbl.get("colCnt") or 0)
        widths = {}  # 열 -> 폭(hwpunit)
        for tr in tbl.findall(HP + "tr"):
            cells = []
            for tc in tr.findall(HP + "tc"):
                addr = tc.find(HP + "cellAddr")
                span = tc.find(HP + "cellSpan")
                sz = tc.find(HP + "cellSz")
                col = int(addr.get("colAddr")) if addr is not None else len(cells)
                cs = int(span.get("colSpan") or 1) if span is not None else 1
                rs = int(span.get("rowSpan") or 1) if span is not None else 1
                if sz is not None and cs == 1:
                    widths[col] = max(widths.get(col, 0), int(sz.get("width") or 0))
                sub = tc.find(HP + "subList")
                va = (sub.get("vertAlign") if sub is not None else "CENTER") or "CENTER"
                inner_html, inner_plain = self._cell_content(sub)
                sides, fill = self.h.borders.get(tc.get("borderFillIDRef"), ((1, 1, 1, 1), ""))
                cells.append((col, cs, rs, inner_html, va, sides, fill, tc.get("header") == "1", inner_plain))
                if inner_plain:
                    plain_parts.append(inner_plain)
            rows.append(cells)
        if not rows:
            return "", ""
        # 의약품각조 "제법" 표(에페드린염산염 10 배산 등): "제 법" 항목명이 표 맨 왼쪽 칸(모든 줄에 걸친 칸)에 들어 있다. 그 칸은 빼고 항목명으로 따로 돌려준다.
        tot_before = sum(widths.values())
        hoisted = None
        c0 = rows[0][0]
        if (
            self.drug and c0[0] == 0 and c0[8].strip() == "제법" and c0[2] == len(rows) and not re.sub(r"<[^>]+>|&nbsp;|\s", "", c0[3])
            and all(all(c[0] != 0 for c in r_) for r_ in rows[1:])
        ):
            hoisted = c0[8].strip()
            self._hoist_lab = hoisted
            widths.pop(0, None)
            widths = {k - 1: v for k, v in widths.items()}
            rows = [[(c[0] - 1,) + c[1:] for c in r_] for r_ in [rows[0][1:]] + rows[1:]]
            plain_parts.remove(hoisted)
        # 머리 행: 원문에서 머리 칸(header)으로 지정한 행. 지정이 없으면, 테두리가 있는 2열 이상 표의 첫 행(칸마다 글이 있을 때)을 머리 행으로 본다.
        hdr_rows = {i for i, cs_ in enumerate(rows) if any(c[7] for c in cs_)}
        if not hdr_rows and len(rows) >= 2 and len(rows[0]) >= 2:
            first = rows[0]
            # 칸의 절반 이상에 글이 있으면 머리 행으로 본다(왼쪽 위 귀퉁이 칸이 비어 있는 표가 많다). 테두리 없는 표(처방 배치 등)는 제외된다.
            # 다만 2열 표에서 첫 칸이 아래로 합쳐져(rowspan) 묶음 이름 구실을 하는 표("고체-고체 전이 | 동소체-결정다형 / 탈용매화 / 무정형-결정형", 열분석법 표 1)는 머리 행이 없는 표다
            group_label = len(first) == 2 and first[0][2] > 1 and first[0][8].strip() and any(len(r_) == 2 and r_[0][2] > 1 for r_ in rows[first[0][2]:])
            if not group_label and any(sum(c[5]) > 0 for c in first) and sum(1 for c in first if c[8].strip()) * 2 >= len(first):
                hdr_rows = {0}
        # 맨 윗줄이 표 제목 칸 하나(표 전체 폭으로 합친 칸, "표 1. ...", "완충액의 조성 (g)")인 표: 제목 줄과 그 아래 열 머리 줄(들)을 머리 행으로 본다.
        # (원문에 머리 칸 표시가 없고 첫 행이 한 칸뿐이라 위의 규칙에서는 머리 행을 못 찾는 표들이다.)
        if not hdr_rows and len(rows) >= 2 and len(rows[0]) == 1 and any(sum(c[5]) > 0 for r_ in rows for c in r_):
            hdr_rows = {0}
            # 둘째 줄은 열 이름처럼 짧은 칸들일 때만 머리로 본다("종류/절단제/특이성", "A B C D"). 긴 글이 든 줄은 자료 줄이다(무균시험법의 균주 표 등)
            if len(rows[1]) >= 2 and all(len(c[8].strip()) <= 16 or c[1] > 1 for c in rows[1]):
                hdr_rows.add(1)
                if len(rows) > 2 and any(c[1] > 1 for c in rows[1]) and len(rows[2]) >= 2:  # 위 칸을 묶은 머리(겔 형성틀의 부피 ...) 아래의 열 머리도
                    hdr_rows.add(2)
        # 머리가 두 줄 이상인 표: 원문은 맨 윗줄에만 머리 표시를 하고, 그 줄 머리 칸이 아래로 합쳐(rowspan) 두 번째 줄 이하까지 덮는다
        # ("제제구분/미생물"이 두 줄에 걸치고 "판정기준" 밑에 "14 일 후 | 28 일 후"가 놓인 표). 그 덮인 줄들도 머리 행으로 본다.
        # 왼쪽 위 빈 칸이 아래로 합쳐진 처방 배합표("덱스트란 40 ... / 전체량")나 왼쪽 이름칸 하나가 합쳐진 목록은 머리가 아니므로, 글이 있는 합친 칸이 둘 이상이거나
        # 글이 있는 가로로 합친 칸(판정기준)이 같이 있는 머리 줄에서만, 그리고 테두리가 있는 표에서만 넓힌다.
        if hdr_rows and any(sum(c[5]) > 0 for r_ in rows for c in r_):
            extra = set()
            for r_i in sorted(hdr_rows):
                spans = [c for c in rows[r_i] if c[2] > 1 and c[8].strip()]
                if any(c[8].strip().endswith("=") or c[8].strip().startswith("×") for c in rows[r_i]):
                    continue  # "과산화물가 = / 분자 / × 10" 처럼 표로 그린 분수식은 머리가 아니다(황납)
                if spans and (len(spans) >= 2 or any(c[1] > 1 and c[8].strip() for c in rows[r_i])):
                    for k in range(r_i + 1, min(len(rows), r_i + max(c[2] for c in spans))):
                        extra.add(k)
            # 머리 줄이 "① ② ③ ..." 번호뿐이면 그 아래 줄(항목 이름)도 머리다
            last_h = max(hdr_rows)
            if last_h + 1 < len(rows) and last_h + 1 not in hdr_rows:
                texts = [c[8].strip() for c in rows[last_h] if c[8].strip()]
                if len(texts) >= 3 and sum(1 for t_ in texts if re.fullmatch(r"[①-⑳㉑-㉟]", t_)) >= len(texts) - 1:
                    extra.add(last_h + 1)
            hdr_rows |= extra
        if hoisted:
            hdr_rows = set()  # 제법 표는 머리 행(회색 칸)이 없다
        total = sum(widths.values())
        tw = 0
        szt = tbl.find(HP + "sz")
        if szt is not None and szt.get("width"):
            tw = int(szt.get("width"))
        pct = min(100.0, tw * 100.0 / self.col_w) if tw and self.col_w else 100.0
        if hoisted and tot_before:
            pct *= total / tot_before  # 뺀 왼쪽 칸만큼 표 폭도 줄인다
        nowrap_cols = _NOWRAP_COLS.get("/".join(c[8].strip() for c in rows[0]) + "//" + (rows[1][0][8].strip() if len(rows) > 1 and rows[1] else ""), ())
        out = [f'<div class="kp-tblwrap"><table class="kp-tbl{" kp-hoisted" if hoisted else ""}" style="width:{pct:.1f}%">']
        if widths and total:
            out.append("<colgroup>" + "".join(f'<col style="width:{widths.get(c, 0) * 100.0 / total:.1f}%">' for c in range(max(widths) + 1)) + "</colgroup>")
        img_tbl = any("<img" in c[3] for r_ in rows for c in r_) and any(c[8].strip() for r_ in rows for c in r_)
        multi_col = any(len(r_) > 1 for r_ in rows)  # 1열 표(장치 그림 + "그림 N" + 범례 줄들)의 글 줄은 원문 줄 그대로 둔다. 줄 잇기는 여러 열인 구조식 표에만
        for ri, cells in enumerate(rows):
            out.append("<tr>")
            for col, cs, rs, inner, va, sides, fill, _hd, _pl in cells:
                is_head = ri in hdr_rows
                # 표 안의 첫 줄이 "표 1. 절단제의 예시" 같은 표 번호·설명 한 칸이면 그 줄은 표 이름이지 열 머리가 아니므로 배경색을 칠하지 않는다(글자는 굵게 그대로)
                title_row = len(cells) == 1 and bool(_TBL_TITLE_RE.match(_pl.strip()))
                if title_row:
                    fill = ""
                elif fill and _is_neutral_gray(fill):
                    fill = f"var(--kp-tbl-head,{fill})"  # 원문의 회색 배경칸(머리 칸 등)도 테마색(옅은 파랑)으로
                if is_head and not fill and not title_row:
                    fill = f"var(--kp-tbl-head,{_TBL_HEAD_BG})"  # 머리 행 배경: 테마색(kp.css 의 --kp-tbl-head), 없으면 밝은 회색
                attrs = ""
                if cs > 1:
                    attrs += f' colspan="{cs}"'
                if rs > 1:
                    attrs += f' rowspan="{rs}"'
                st = []
                for nm, w in zip(("left", "right", "top", "bottom"), sides):
                    st.append(f"border-{nm}:{w}px solid var(--kp-tbl-line,#555)" if w else f"border-{nm}:none")  # 테두리 색: 테마색(kp.css 의 --kp-tbl-line)
                if fill:
                    st.append(f"background:{fill}")
                if va in ("TOP", "BOTTOM"):
                    st.append(f"vertical-align:{va.lower()}")
                # 통칙 일반사항의 표들: 지정한 열의 값이 두 줄로 꺾이지 않게 해서 열 너비가 글자 폭만큼 늘어나게 한다
                if cs == 1 and col in nowrap_cols:
                    st.append("white-space:nowrap")
                # 화학구조식 그림이 든 표(상대유지시간 및 구조 표 등): 그림 칸은 그림을 칸 가운데에 놓고, 글 칸은 좁은 폭 때문에 원문이 억지로 나눈 줄
                # ("상대/유지시간", "락톤/가수/분해물")을 한 줄로 잇고 줄바꿈하지 않아 열 너비가 글자 폭만큼 늘어나게 한다
                if img_tbl:
                    if "<img" in inner:
                        # 1열 표(장치 그림 + 범례 줄들 + "그림")는 그림과 "그림"만 가운데에 두고, 사이의 범례 줄들은 한 덩어리로 묶어 덩어리만 가운데에 놓고 줄은 왼쪽 정렬(원문 그대로)
                        inner = _center_img_cell(inner) if not multi_col else inner.replace('<div class="kp-cp">', '<div class="kp-cp" style="text-align:center">')
                    elif cs == 1 and multi_col:
                        inner = re.sub(r'(?<=[가-힣])(?:</div><div class="kp-cp"[^>]*>|<br>)(?=[가-힣])', "", inner)
                        inner = re.sub(r'</div><div class="kp-cp"[^>]*>|<br>', " ", inner)
                        st.append("white-space:nowrap")
                if not multi_col:
                    # 1열 표 칸의 범례 줄("A : 설명 …")은 줄이 넘어가면 이어지는 줄을 "A : " 뒤 설명이 시작하는 자리에 맞춘다(원문의 내어쓰기)
                    inner = re.sub(r'<div class="kp-cp">(?=(?:<[^>]+>)*[A-Za-z0-9가-하]{1,3}\)? ?[:：])', '<div class="kp-cp kp-legln">', inner)
                out.append(f'<td{attrs}{" class=kp-th" if is_head else ""} style="{";".join(st)}">{inner}</td>')
            out.append("</tr>")
        out.append("</table></div>")
        # 표 개체에 딸린 설명(caption: "표 1  배지성능시험 ... 시험용 균주")은 표 칸이 아니라 표 개체의 별도 요소라서 위 줄들에는 안 들어온다.
        # 원문의 위치(위/아래)대로 표 위/아래에 가운데 정렬한 줄로 보인다(위쪽은 "표 1. ..." 줄처럼 굵게).
        cap = tbl.find(HP + "caption")
        if cap is not None:
            ph, pp = [], []
            for cp_ in (cap.find(HP + "subList") if cap.find(HP + "subList") is not None else cap).findall(HP + "p"):
                for cb in self.para(cp_):
                    if cb["k"] == "p" and cb["plain"].strip():
                        ph.append(re.sub(r"[  ]{2,}", " ", cb["html"]).strip())
                        pp.append(_WS_RE.sub(" ", cb["plain"]).strip())
            if ph:
                top = (cap.get("side") or "TOP").upper() != "BOTTOM"
                cap_html = f'<p class="kp-p kp-c{" kp-h" if top else ""}">{"<br>".join(ph)}</p>'
                out = [cap_html] + out if top else out + [cap_html]
                plain_parts.insert(0 if top else len(plain_parts), " ".join(pp))
        return "".join(out), _WS_RE.sub(" ", " ".join(plain_parts)).strip()

    @staticmethod
    def _tab_items(pp):
        """글만 있는 문단이 탭으로 항목을 늘어놓은 줄이면 [(항목 글, 그 뒤 탭 폭), ...], 아니면 None.
        그림/수식/도형이 든 문단, 탭이 없는 문단, 항목이 하나뿐인 문단은 제외한다."""
        if any(_local(e.tag) in ("pic", "container", "rect", "ellipse", "polygon", "tbl", "equation", "ole") for e in pp.iter()):
            return None
        items, cur, ntab = [], "", 0
        for run in pp.findall(HP + "run"):
            for t in run.findall(HP + "t"):
                if t.text:
                    cur += t.text
                for ch in t:
                    if _local(ch.tag) == "tab":
                        items.append((cur, int(ch.get("width") or 0)))
                        cur, ntab = "", ntab + 1
                    if ch.tail:
                        cur += ch.tail
        items.append((cur, 0))
        if ntab < 1 or sum(1 for x in items if x[0].strip()) < 2 or len(items) > 10:
            return None
        return items

    @staticmethod
    def _tab_grid_html(rows):
        """탭으로 늘어놓은 줄들(여러 줄 [(글, 탭 폭)...])을 항목 시작 위치대로 열을 맞춘 표 HTML 로. 탭 칸은 원문이 탭마다 적어 둔 폭(hp:tab width)으로 계산한다:
        항목 시작 = 앞 항목의 (글자 폭 추정 + 탭 폭). 글자 폭은 정확하지 않아도, 줄마다 같은 열의 시작 위치는 가까워서(열 사이는 훨씬 벌어진다)
        가까운 것끼리 한 열로 묶으면 A, B, C 가 세로로 맞는다. 글이 없는 항목(연속한 탭 사이)은 위치 계산에만 쓰고 칸은 만들지 않는다."""
        def tw(text):  # 글자 폭 추정(hwpunit, 10 pt 기준)
            w = 0
            for c in text:
                w += 1000 if ord(c) > 0x2E80 else (300 if c == " " else 330 if c in ":,.;()" else 600)
            return w

        grid = []
        for items in rows:
            x, cells = 0, []
            for text, tabw in items:
                text = _fix_text(text).strip()
                if text:
                    cells.append((x, text))
                x += tw(text) + 300 + tabw
            grid.append(cells)
        starts = sorted(c[0] for cells in grid for c in cells)
        centers = []
        for v in starts:
            if centers and v - centers[-1][-1] < 2500:
                centers[-1].append(v)
            else:
                centers.append([v])
        bounds = [sum(c) / len(c) for c in centers]
        ordinal = len(bounds) > max((len(cells) for cells in grid), default=0)  # 위치 추정이 어긋나 열이 가장 긴 줄의 항목 수보다 많아지면 차례(1열, 2열 ...)로 맞춘다
        if ordinal:
            bounds = list(range(max(len(cells) for cells in grid)))
        out = []
        for cells in grid:
            row = [""] * len(bounds)
            for n, (x, text) in enumerate(cells):
                k = n if ordinal else min(range(len(bounds)), key=lambda q: abs(bounds[q] - x))
                row[k] = (row[k] + " " + html.escape(text, quote=False)).strip()
            out.append("<tr>" + "".join(f"<td>{c}</td>" for c in row) + "</tr>")
        return '<table class="kp-aligntbl kp-legend">' + "".join(out) + "</table>"

    def _cell_content(self, sub):
        if sub is None:
            return "", ""
        paras = sub.findall(HP + "p")
        tabbed = [self._tab_items(pp) for pp in paras]
        if any(t is not None for t in tabbed):
            # 표 칸 안에 탭으로 항목을 늘어놓은 범례 줄이 있으면(장치 그림 아래 "A : 모터통 ⇥ B : 안기둥 ⇥ C : 바깥기둥") 이어진 줄끼리 열을 맞추고,
            # 나머지 문단(그림, 긴 설명, 그림 이름)은 원래대로 둔다
            parts, plains, group = [], [], []
            legend = []  # 이어진 범례 줄들(왼쪽 정렬 한 줄 문단 + 열 맞춤 격자)

            def flush_legend():
                nonlocal legend
                if legend:
                    parts.append('<div class="kp-legendblk">' + "".join(legend) + "</div>" if len(legend) >= 2 else legend[0])
                    legend = []

            def flush_group():
                nonlocal group
                if group:
                    legend.append(self._tab_grid_html(group))
                    group = []

            for pp, items in zip(paras, tabbed):
                if items is not None:
                    group.append(items)
                    plains.append(" ".join(x[0].strip() for x in items if x[0].strip()))
                    continue
                flush_group()
                for b in self.para(pp):
                    if b["k"] == "p":
                        al = {"c": "center", "r": "right"}.get(b["al"], "")
                        line = f'<div class="kp-cp"{f" style=text-align:{al}" if al else ""}>{b["html"]}</div>'
                        if al or "<img" in b["html"]:
                            flush_legend()
                            parts.append(line)
                        else:
                            legend.append(line)
                    else:
                        flush_legend()
                        parts.append(b["html"])
                    if b["plain"]:
                        plains.append(b["plain"])
            flush_group()
            flush_legend()
            return "".join(parts), _WS_RE.sub(" ", " ".join(plains)).strip()
        parts, plains = [], []
        prev_leg = False  # 바로 앞 줄이 범례 줄("G : 메스실린더 (25 mL, 0.1 mL")이면, 그 뒤에 앞 공백을 두고 이어 쓴 줄("   눈금이 있는 것)")은 앞 줄에 붙여 한 줄로 잇는다
        for p in sub.findall(HP + "p"):
            for b in self.para(p):
                if b["k"] == "p":
                    al = {"c": "center", "r": "right"}.get(b["al"], "")
                    st = f"text-align:{al}" if al else ""
                    is_leg = bool(_LEG_LINE_RE.match(b["plain"]))
                    if not al and prev_leg and not is_leg and b.get("lead", 0) >= 2 and parts and parts[-1].endswith("</div>"):
                        parts[-1] = parts[-1][:-6] + " " + b["html"] + "</div>"
                        if b["plain"]:
                            plains.append(b["plain"])
                        continue
                    if not al and b.get("lead", 0) >= 2 and b["plain"].startswith("* "):
                        st = f"padding-left:{b['lead'] * 0.4:.1f}em"  # 그림 아래 "* 숫자는 mm를 표시" 주석은 원문이 앞 공백으로 들여 쓴 만큼 들인다(공백은 HTML 에서 접히므로)
                    prev_leg = is_leg
                    parts.append(f'<div class="kp-cp"{f" style={st}" if st else ""}>{b["html"]}</div>')
                else:
                    parts.append(b["html"])
                if b["plain"]:
                    plains.append(b["plain"])
        return "".join(parts), " ".join(plains)


_LEG_LINE_RE = re.compile(r"^\(?[A-Za-z0-9가-하]{1,3}\)?\s?[:：]")  # 범례 줄("A : …", "H 및 I : …" 는 제외)
_FLAT_CP_RE = re.compile(r'<div class="kp-cp"([^>]*)>((?:(?!<div).)*?)</div>', re.S)


def _center_img_cell(inner):
    """그림이 든 1열 표 칸의 줄들: 그림 줄과 가운데 정렬로 지정된 줄("그림")은 가운데, 그 사이의 정렬 지정 없는 글 줄들(범례 "A : …")은 한 덩어리(kp-legendblk kp-legctr)로 묶는다.
    덩어리는 칸 가운데에 놓이고 줄은 덩어리 안에서 왼쪽 정렬이다. 칸이 <div class="kp-cp"> 줄들로만 이루어지지 않았으면(안쪽에 다른 상자가 있으면) 예전처럼 모든 줄을 가운데로 둔다."""
    segs = list(_FLAT_CP_RE.finditer(inner))
    if not segs or "".join(m.group(0) for m in segs) != inner:
        return inner.replace('<div class="kp-cp">', '<div class="kp-cp" style="text-align:center">')
    out, run = [], []

    def flush():
        if run:
            out.append('<div class="kp-legendblk kp-legctr">' + "".join(run) + "</div>")
            run.clear()

    for m in segs:
        if (not m.group(1) or "padding-left" in m.group(1)) and "<img" not in m.group(2):  # 정렬 지정 없는 글 줄(들여쓴 이어쓴 줄 포함)
            run.append(m.group(0))
            continue
        flush()
        out.append(m.group(0) if m.group(1) else m.group(0).replace('<div class="kp-cp">', '<div class="kp-cp" style="text-align:center">', 1))
    flush()
    return "".join(out)


# ---- 블록 -> HTML --------------------------------------------------------------------------
# 문단 맨 앞의 번호 기호: "1)", "1.", "(1)", "가)", "①", "(제 1 법)", "○" ...
_MARK_RE = re.compile(r"^(\(?\d{1,2}[.)]|\([가-힣\d]\)|[가-힣]\)|[①-⑳㉮-㉻]|\(제\s*\d+\s*법\)|[○◦•※]|[-·ㆍ]\s)")


def block_html(b, heading=False):
    if b["k"] != "p":
        return b["html"]
    style = []
    left, ind = b["left"], b["ind"]
    plain = b["plain"]
    if b.get("lab") and plain.startswith(b["lab"]):
        plain = plain[len(b["lab"]):]
    hi = b.get("hi")
    if hi is not None:
        # 번호/가나다 계층에 맞춘 들여쓰기(_apply_hierarchy): 깊이마다 한 단계 안쪽, 기호 줄은 기호 폭만큼 내어쓰기
        depth, hang, marked, *more = hi
        ml, ti = depth * _HI_STEP + hang + (more[0] if more else 0.0), (-hang if marked else 0.0)  # more[0]: 한 줄에 겹쳐 쓴 앞 기호("1) 가) ...")의 폭만큼 더 안쪽
    elif b.get("term_hang") is not None:
        hang = b["term_hang"]  # 용어 묶음(92-x): 첫 줄은 왼쪽 끝, 이어지는 줄은 딸린 단락(융점, 비선광도 ...)의 들여쓰기와 같은 위치
        ml, ti = left / 900.0 + hang, -hang
    elif ind < 0:
        # 내어쓰기(첫 줄만 왼쪽, 나머지 줄은 안쪽)는 번호 기호로 시작하는 문단에만 적용한다. 항목명 뒤나 일반 문장에 쓰면 줄마다 들쑥날쑥해 보인다.
        if _MARK_RE.match(plain.strip()) and b["al"] != "c":
            hang = min(-ind / 900.0, 3.0)
            mk = re.match(r'\s*(?:<[^>]+>)*<span class="kp-mk" style="min-width:([\d.]+)em"', b["html"]) if b.get("hang_text") else None
            if mk:
                hang = float(mk.group(1))  # 이어지는 줄을 기호 뒤 본문이 시작하는 위치(기호 칸 폭)에 맞춘다
            ml, ti = left / 900.0 + hang, -hang
        else:
            ml, ti = left / 900.0, 0.0
    else:
        ml, ti = left / 900.0, ind / 900.0
    if b.get("hang_sym"):
        ml, ti = ml + ti + b["hang_sym"], -b["hang_sym"]  # "M : 설명" 줄: 첫 줄은 그대로, 이어지는 줄은 설명이 시작하는 위치(기호 칸 폭)
    if b["al"] == "c":  # 가운데 정렬 문단은 들여쓰기를 쓰지 않는다
        ml, ti = 0.0, 0.0
    ml = min(max(ml, 0), 9)
    if b.get("term_tight"):
        style.append("margin-bottom:0.1em")  # 같은 용어 묶음 안의 줄 사이는 좁게
    if b.get("term_ind"):
        style.append(f"padding-left:{b['term_ind']:.1f}em")  # 앞 용어에 딸린 단락의 들여쓰기(원문의 맨 앞 공백)
    if b.get("term_top"):
        style.append("margin-top:0.9em")  # 용어 단락(92-x 표준품·시약 등) 위 간격
    if b.get("term_bot"):
        style.append("margin-bottom:0.9em")  # 용어 단락 묶음 아래 간격
    if b.get("fm_top") or b.get("gap_top"):
        style.append("margin-top:1.75em")  # 계산식 위, 또는 일반시험법 최상위 항목 위의 빈 줄 한 줄(본문 줄 높이)
    if b.get("cap_gap"):
        style.append("margin-top:1.5em")  # 그림 설명 줄 바로 아래 그림과의 간격(용출시험법)
    if b.get("fm_bot"):
        style.append("margin-bottom:1.75em")  # 계산식 아래 빈 줄 한 줄
    if b.get("fs_top") and not b.get("fm_top") and not b.get("gap_top"):
        style.append("margin-top:1.225em")  # "=" 가 든 가운데 줄(대응량 등) 위: 빈 줄 0.7줄
    if b.get("fs_bot") and not b.get("fm_bot"):
        style.append("margin-bottom:1.225em")  # 같은 줄 아래 0.7줄
    if ml:
        # 밑줄이 있는 소제목(1.1. 정제 ...)은 들여쓰기를 바깥 여백이 아니라 안쪽 여백(padding)으로 둔다. 그러면 첫 줄 맨 앞(번호 "1.1.")이 상자의
        # 왼쪽 끝이 되어, 밑줄(상자 아래 테두리)이 번호 밑에서부터 이어진다. 바깥 여백이면 밑줄이 번호 뒤 글자 위치에서 시작한다.
        style.append(f"{'padding-left' if b.get('h2') else 'margin-left'}:{ml:.2f}em")
    if ti:
        style.append(f"text-indent:{max(min(ti, 6), -6):.2f}em")
    cls = "kp-p"
    if b["al"] == "c":
        cls += " kp-c"
    elif b["al"] == "r":
        cls += " kp-r"
    if heading or b.get("cap_b"):
        cls += " kp-h"
    if b.get("h2"):
        cls += " kp-h2"
    if b.get("h3"):
        cls += " kp-h3"
    if b.get("blue"):
        cls += " kp-top-blue"  # 테마색(파랑) 글자 (static/kp.css)
    st =f' style="{";".join(style)}"' if style else ""
    if b.get("legc") and not b["plain"].lstrip().startswith("("):
        cls += " kp-legc"  # 범례 설명을 괄호로 이어 쓴 줄(첫 줄 "(…" 다음 줄들)은 조금 안쪽에서 시작한다
    leg = b.get("leg") or ""  # 범례 덩어리(_legend_blocks): 첫 줄 앞에 상자를 열고 마지막 줄 뒤에 닫는다
    return ('<div class="kp-legend">' if leg.startswith("first") else "") + f'<p class="{cls}"{st}>{b["html"]}</p>' + ("</div>" if leg.endswith("last") else "")


# ---- 번호/가나다 계층 들여쓰기 -----------------------------------------------------------------
# 문단 맨 앞 기호의 종류(1., 1.1., 1), (1), 가), (가), 가., ①, ㉮, (제 1 법), ○)별 (종류, 기호 폭 em).
_HI_KINDS = [
    ("beop", re.compile(r"^\(제\s*\d+\s*법\)"), 4.6),
    ("dec", re.compile(r"^\d{1,2}(\.\d{1,2})+\.(?=\s|[가-힣])"), 2.9),  # "1.1. 본문"과 "1.2.본문"(띄어 쓰지 않은 경우)
    ("num.", re.compile(r"^\d{1,2}\.\s"), 1.9),
    ("num)", re.compile(r"^\d{1,2}\)"), 1.7),
    ("(num)", re.compile(r"^\(\d{1,2}\)"), 2.1),
    ("kor)", re.compile(r"^[가-하]\)"), 1.7),
    ("(kor)", re.compile(r"^\([가-하]\)"), 2.1),
    ("kor.", re.compile(r"^[가-하]\.\s"), 1.7),
    ("circ", re.compile(r"^[①-⑳]"), 1.5),
    ("circkor", re.compile(r"^[㉮-㉻]"), 1.5),
    ("bul", re.compile(r"^[○◦•]\s?"), 1.3),
]
_HI_STEP = 1.9  # 한 층 들어가는 폭(em)
_COND_PARENTS_HI = ("조작조건", "시스템적합성")
_HEAD_KINDS = ["kor.", "(num)", "(kor)"]  # 굵은 번호 소제목 단계(가. > (1) > (가)): _fix_glyco_entry


def _apply_hierarchy(blocks, allow_left=False):
    """한 구간(항목명 아래, 또는 일반시험법 한 항목)의 문단들에 번호 계층에 맞는 들여쓰기(hi = (깊이, 내어쓰기 폭, 기호 줄 여부))를 붙인다.
    기호 종류가 나온 순서대로 층을 정한다(처음 나온 종류가 맨 바깥, 그 안에서 처음 나온 종류가 한 층 안쪽 ...). 이미 나온 종류가 다시 나오면
    그 층으로 돌아간다. 기호 없는 문단(설명, 조건 줄)은 바로 앞 기호 줄의 본문과 같은 위치에 맞춘다. 소제목(hd)이 나오면 처음부터 다시 센다."""
    left_ok_ids = set()  # allow_left: 원문에서 이미 들여 쓴(left > 0) 번호 항목과, 그 바로 뒤에 이어지는 들여 쓴 설명 문단도 번호 계층에 맞춘다

    def eligible(b):
        return b["k"] == "p" and b.get("al") != "c" and (b.get("left", 0) <= 0 or id(b) in left_ok_ids)

    def marker_of(b):
        """(종류, 기호 글자) 또는 None"""
        if b.get("no_marker"):
            return None  # 줄머리의 "가)"가 번호 항목이 아니라 다른 절을 가리키는 말인 줄("가)(2)(나)②㉮의 시험균이식용한천배지에 ...")
        plain = b["plain"].strip()
        if b.get("lab") and plain.startswith(b["lab"]):
            plain = plain[len(b["lab"]):].strip()
        for k, rx, _w in _HI_KINDS:
            m = rx.match(plain)
            if m:
                return k, m.group(0)
        return None

    if allow_left:
        # 의약품각조 항목: 원문 들여쓰기(left)가 있든 없든 모든 문단을 같은 규칙으로 맞춘다(번호 항목과 조작조건·시스템적합성 소제목의 들여쓰기가 항목마다 달라지지 않게)
        for b in blocks:
            if b["k"] == "p" and b.get("al") != "c" and b.get("left", 0) > 0:
                left_ok_ids.add(id(b))

    # 1차: 종류마다 가장 넓은 기호 폭을 구한다(1) ... 10) 처럼 자릿수가 늘어도 같은 종류는 본문 시작 위치가 같아야 한다)
    width = {}
    for b in blocks:
        if eligible(b) and not b.get("hd"):
            mk = marker_of(b)
            if mk:
                width[mk[0]] = max(width.get(mk[0], 0), _marker_width(mk[1]))
    # 2차: 층과 들여쓰기를 붙이고, 기호 뒤의 공백은 지워 기호를 고정 폭 칸에 넣는다
    def base(s):  # 층 이름에서 기호 종류만: "num)#3" -> "num)", "kor)@" -> "kor)"
        return re.split(r"[#@]", s)[0]

    def geom(stack):
        """(보이는 깊이, 맨 위 층의 내어쓰기 폭, 안쪽으로 더 들일 폭). 한 줄에 겹쳐 쓴 둘째 기호("1) 가) ...")의 층("@")은 깊이를 차지하지 않고, 앞 기호 폭만큼 더 들인다."""
        vis = [x for x in stack if "@" not in x]
        top = stack[-1]
        if "@" in top:
            prev = stack[-2] if len(stack) > 1 else None
            return len(vis) - 1, width.get(base(top), 1.7), (width.get(base(prev), 0.0) if prev else 0.0)
        return len(vis) - 1, width.get(base(top), 0.0), 0.0

    nest_ind = False
    nest_sub = False
    stack = []  # 바깥 -> 안쪽 기호 종류 (같은 종류가 두 층에 놓이면 안쪽 층은 "종류#번호", 한 줄에 겹쳐 쓴 둘째 기호의 층은 "종류@")
    lastnum = {}  # 층 -> 그 층에서 마지막으로 나온 번호
    prev_short = None  # 바로 앞 문단이 짧은 제목뿐인 기호 항목이면 그 층
    head_stack = []  # 바로 앞 소제목(hl)의 층(제목 단계를 따로 지정한 항목에서만 쓴다)
    out = []
    for b in blocks:
        if not eligible(b):
            out.append(b)
            continue
        if b.get("lv") is not None:
            # 단계를 직접 지정한 줄(주사제용고무마개시험법): 번호 계층(stack)은 바꾸지 않고 지정한 단계(깊이)에 놓는다. 기호 줄이면 기호 칸 폭만큼 내어쓴다
            depth, marked, *lv_more = b["lv"]
            mk = marker_of(b) if marked else None
            if mk:
                fw = width[mk[0]]
                nb = dict(b, hi=(depth, fw, True, 0.0))
                nb["html"] = _wrap_marker(b["html"], mk[1], fw)
                out.append(nb)
            else:
                out.append(dict(b, hi=(depth, lv_more[0] if lv_more else 0.0, False, 0.0)))  # lv_more[0]: 기호 없는 줄을 더 들일 폭(em)
            continue
        if b.get("hd") or b.get("top"):  # 소제목, 또는 지정한 상위 항목(_TOP_HEADINGS): 맨 바깥에 놓고 번호 계층을 처음부터 센다
            stack = ["_top"] if b.get("nest") else []
            nest_ind = bool(b.get("nest_ind"))  # 상위 항목 바로 아래의 번호 없는 항목("검액의 조제" ...)도 한 층 안쪽에 놓는다
            nest_sub = bool(b.get("nest_sub"))
            head_stack = list(stack)  # nest: 상위 항목 아래 번호 항목들을 한 층 안쪽에 놓는다("1. 확인시험" 아래 "1)" 와 같은 위치)
            if not (b.get("top_num") and marker_of(b)):
                out.append(b)
                continue
            lastnum.clear()  # 번호가 붙은 최상위 항목("1. 함량균일성시험")은 번호 계층의 맨 바깥 층으로 놓는다(아래 번호 처리로 이어진다)
            prev_short = None
        if b.get("sub_head") and stack and stack[0] == "_top":
            # 상위 항목(nest) 아래의 소제목: 1단계(장치, 시약, 조작법 ...) 또는 2단계(조제법 1 ...) 제목. 그 아래 번호 항목은 한 층 더 안쪽에 놓고 번호를 새로 센다
            stack = ["_top", "_sub", "_sub2"][: b["sub_head"] + 1]
            lastnum.clear()
            prev_short = None
            g = geom(stack)
            out.append(dict(b, hi=(g[0], g[1], False, g[2])))
            continue
        if b.get("pop_stack") is not None and stack:
            del stack[b["pop_stack"]:]  # 지정한 줄은 번호 계층을 바깥 단계(앞에서 몇 개만 남김)로 되돌린 위치에 놓는다(0이면 맨 바깥, 들여쓰기 없음)
            out.append(dict(b, hi=(geom(stack)[0], geom(stack)[1], False, geom(stack)[2])) if stack else b)
            continue
        mk = marker_of(b)
        if b.get("foot") and mk and stack:
            # 표 아래 각주 번호("1) ...")는 번호 계층(stack)을 바꾸지 않고, 지금 항목의 본문 시작 위치 아래에 한 층 안쪽 번호 줄로 놓는다
            fw = width[mk[0]]
            d = sum(1 for x in stack if "@" not in x)
            nb = dict(b, hi=(d, fw, True, 0.0))
            nb["html"] = _wrap_marker(b["html"], mk[1], fw)
            out.append(nb)
            continue
        if b.get("hh"):
            # 제목 단계를 따로 지정한 항목(굵은 번호 소제목의 단계 hl): 소제목은 그 단계의 층에 놓고, 굵지 않은 목록 번호는 바로 앞 소제목 아래 한 층 더 안쪽에,
            # 기호 없는 일반 문단은 바로 앞 소제목의 본문 위치에 둔다(목록 뒤에 와도 목록 안으로 들어가지 않는다)
            if b.get("hl"):
                stack = _HEAD_KINDS[: b["hl"] - 1]
            elif mk:
                stack = list(head_stack)
            else:
                stack = list(head_stack)
        if mk:
            k = mk[0]
            num = _marker_num(k, mk[1])
            same = [s for s in stack if base(s) == k]  # 같은 종류의 기호가 이미 놓인 층들(바깥 -> 안쪽)
            if not same:
                key = k
                stack.append(key)
            else:
                # 이어지는 번호(앞 번호 + 1)가 있는 층으로 돌아간다. 짧은 제목뿐인 바로 앞 항목("3) 겐타마이신황산염") 아래에서 같은 종류가 1부터 다시 시작하면
                # ("1) 가) 원통평판법 …") 그 항목의 하위로 한 층 더 안쪽에 놓는다
                key = next((s for s in reversed(same) if num is not None and lastnum.get(s) is not None and num == lastnum[s] + 1), None)
                if key is None and num == 1 and prev_short in same:
                    del stack[stack.index(prev_short) + 1 :]
                    key = "%s#%d" % (k, len(stack))
                    stack.append(key)
                else:
                    if key is None:
                        key = same[0]
                    del stack[stack.index(key) + 1 :]
            for gone in [s for s in lastnum if s not in stack]:
                del lastnum[gone]
            lastnum[key] = num
            prev_short = key if len(b["plain"].strip()) <= 30 else None
            w = width[k]
            # 한 줄에 겹쳐 쓴 둘째 기호("1) 가) 원통평판법"): 둘째 기호는 깊이를 차지하지 않는 층("@")으로 놓아, 이어지는 "(1)"은 둘째 기호 바로 아래에,
            # "나)"는 둘째 기호와 같은 위치에 오게 한다
            rest = b["plain"].strip()
            if b.get("lab") and rest.startswith(b["lab"]):
                rest = rest[len(b["lab"]):].strip()
            rest = rest[len(mk[1]):].lstrip()
            m2 = re.match(r"[가-하]\)(?=\s|$)", rest) if k == "num)" else None
            if m2:
                key2 = "kor)@"
                w2 = width.get("kor)") or _marker_width(m2.group(0))
                width.setdefault("kor)", w2)
                del stack[stack.index(key) + 1 :]
                stack.append(key2)
                lastnum[key2] = _marker_num("kor)", m2.group(0))
                nb = dict(b, hi=(sum(1 for x in stack if "@" not in x) - 1, w + w2, True))
                nb["html"] = _wrap_marker2(_wrap_marker(b["html"], mk[1], w), m2.group(0), w2)
            else:
                d, _w, shift = geom(stack)
                nb = dict(b, hi=(d, w, True, shift))
                nb["html"] = _wrap_marker(b["html"], mk[1], w)
            out.append(nb)
            if b.get("hl"):
                head_stack = list(stack)
        elif stack and not b.get("lab"):
            prev_short = None
            if _WS_RE.sub("", b["plain"]) in _COND_PARENTS_HI:
                # "조작조건"/"시스템적합성" 소제목은 바로 앞 불릿 항목("◦ 내부표준액 : …")의 하위가 아니라 그 불릿이 딸린 항목과 같은 층에 놓는다
                while len(stack) > 1 and base(stack[-1]) == "bul":
                    stack.pop()
                for gone in [s for s in lastnum if s not in stack]:
                    del lastnum[gone]
            g = (1, 0.0, 0.0) if (nest_ind and stack == ["_top"]) else geom(stack)
            if nest_sub and stack and stack[0] == "_top":
                mb = re.match(r"\s*<b>(.*?)</b>", b["html"], re.S)
                if mb and 0 < len(re.sub(r"<[^>]+>", "", mb.group(1)).strip()) <= 20:
                    stack = ["_top"]  # 굵은 소제목: 번호 항목 뒤에 와도 상위 항목 바로 아래 층으로 되돌아가 번호를 새로 센다
                    lastnum.clear()
                    g = (1, 0.0, 0.0)
            out.append(dict(b, hi=(g[0], g[1], False, g[2])))
        else:
            prev_short = None
            if b.get("lab"):
                stack = []  # 새 항목명 구간은 처음부터
                lastnum.clear()
            out.append(b)
    return out


def _wrap_marker2(h, marker, width_em):
    """_wrap_marker 로 첫 기호를 감싼 문단에서, 바로 뒤에 겹쳐 쓴 둘째 기호("가)")도 고정 폭 칸에 넣고 그 뒤 공백을 지운다. 못 찾으면 그대로 둔다."""
    new, n = re.subn(
        r"(</span>)(?:\s|&nbsp;)*(" + re.escape(marker) + r")(?:\s|&nbsp;)*",
        lambda m: m.group(1) + '<span class="kp-mk" style="min-width:%.2fem">%s</span>' % (width_em, m.group(2)),
        h,
        count=1,
    )
    return new if n else h


_KOR_SEQ = "가나다라마바사아자차카타파하"


def _marker_num(kind, marker):
    """기호의 차례 번호: "3)" -> 3, "(나)" -> 2. 번호로 셀 수 없으면 None."""
    m = re.search(r"\d+", marker)
    if m:
        return int(m.group(0))
    m = re.search(r"[가-하]", marker)
    if m and m.group(0) in _KOR_SEQ:
        return _KOR_SEQ.index(m.group(0)) + 1
    return None


def _marker_width(marker):
    """기호 글자를 그릴 때의 대략적인 폭(em) + 본문과의 간격. 숫자 .55, 한글/동그라미 숫자 1, 문장부호 .3, 공백 .28, 영문 .6."""
    w = 0.0
    for ch in marker:
        if ch.isdigit():
            w += 0.55
        elif ch.isspace():
            w += 0.28
        elif ch in ".)(·":
            w += 0.3
        elif ch.isascii():
            w += 0.6
        else:
            w += 1.0
    return max(1.5, round(w + 0.6, 2))


def _wrap_marker(h, marker, width_em):
    """문단 HTML 맨 앞의 기호(marker 글자)를 고정 폭 <span class="kp-mk"> 칸에 넣고, 기호 뒤의 공백/탭은 지운다. 그러면 원문에서 기호 뒤를
    한 칸 띄웠든 두 칸이든 붙였든 본문이 같은 위치에서 시작한다. 기호가 굵은 글자 등 여러 태그에 걸쳐 있어도 태그 짝이 맞게 닫고 다시 연다."""
    toks = re.split(r"(<[^>]+>)", h)
    vis = "".join(t for t in toks if not t.startswith("<")).lstrip()
    if not vis.startswith(marker):
        return h
    need = len(marker)
    out = ['<span class="kp-mk" style="min-width:%.2fem">' % width_em]
    stack = []  # 기호 칸 안에서 열려 있는 태그
    phase = 1  # 1: 기호 안, 2: 기호 뒤 공백 지우는 중, 3: 본문
    used = 0
    skipped_lead = False
    skip_close = False
    for t in toks:
        if t.startswith("<"):
            if skip_close and t == "</span>" and phase == 1:
                skip_close = False  # 기호 앞 탭을 닫는 태그
                continue
            if phase == 1 and used == 0 and not skipped_lead and t == '<span class="kp-tab">':
                skip_close = True  # 기호 앞의 탭("<탭>1)이 약 ...")은 기호 칸에 넣지 않고 지운다(넣으면 첫 항목만 안쪽에서 시작한다)
                continue
            if phase == 1:
                out.append(t)
                nm = re.match(r"</?(\w+)", t)
                if nm and nm.group(1) not in ("br", "img"):
                    if t.startswith("</"):
                        if stack:
                            stack.pop()
                    elif not t.endswith("/>"):
                        stack.append(t)
            elif phase == 2 and t == '<span class="kp-tab">':
                skip_close = True  # 기호 뒤 탭(<span class="kp-tab"></span>)은 지운다
            elif phase == 2 and skip_close and t == "</span>":
                skip_close = False
            else:
                out.append(t)
            continue
        # 글자 조각
        if phase == 1:
            s = t
            if not skipped_lead:
                lead = len(s) - len(s.lstrip())
                s = s[lead:]
                if s:
                    skipped_lead = True
            take = min(need - used, len(s))
            out.append(s[:take])
            used += take
            if used >= need:
                out.append("".join("</%s>" % re.match(r"<(\w+)", x).group(1) for x in reversed(stack)))
                out.append("</span>")
                out.append("".join(stack))
                rest = s[take:].lstrip()
                phase = 3 if rest else 2
                if rest:
                    out.append(rest)
        elif phase == 2:
            s = t.lstrip()
            if s:
                out.append(s)
                phase = 3
        else:
            out.append(t)
    return "".join(out)


_DEF_START_RE = re.compile(r"^(이\s*약|이것|본\s*품|이\s*제제|이\s*[가-힣]+(은|는)\s)")


def _is_definition_block(b):
    """"이 약은 ..." 처럼 정의문으로 시작하는 문단. 스타일 이름("정의")은 구조식 그림 줄과 화학명 줄에도 붙어 있어 쓸 수 없다."""
    return bool(_DEF_START_RE.match(b["plain"].strip()))


# 그림/표 설명 줄: 문단 스타일이 그림제목·표제목·캡션이거나, "그림 1. 용적계", "표 3 ..." 처럼 그림/표 번호로 시작하는 짧은 줄(문장이 아닌 것)
_CAPTION_STYLE_RE = re.compile(r"그림제목|표제목|캡션")
_CAPTION_TEXT_RE = re.compile(r"^(그림|표)\s*\d+(?:\.\d+)?(?:\s*[.:)]|\s{1,3}(?=\S)|$)")


def _is_caption(b):
    sty = (b.get("sty") or "").lstrip("* ")
    if _CAPTION_STYLE_RE.search(sty):
        return True
    pl = b["plain"].strip()
    return bool(pl) and len(pl) <= 150 and bool(_CAPTION_TEXT_RE.match(pl)) and not pl.endswith(("다.", "한다", "된다"))


def _move_captions_up(blocks):
    """그림만 있는 문단 바로 아래에 설명이 없고, 바로 뒤 세 블록 안에 "그림 N. ..." 설명 줄이 따로 나오면(그림과 설명 사이에 본문이 끼어 있는 경우)
    그 설명 줄을 그림 바로 아래로 옮긴다."""
    def figure_only(b):
        return b["k"] == "p" and "<img" in b["html"] and not b["plain"].strip()

    def fig_caption(b):
        return b["k"] == "p" and bool(re.match(r"^그림\s*\d", b["plain"].strip())) and len(b["plain"].strip()) <= 160 and "<img" not in b["html"]

    out = list(blocks)
    i = 0
    while i < len(out):
        if figure_only(out[i]) and not (i + 1 < len(out) and fig_caption(out[i + 1])):
            for j in range(i + 1, min(len(out), i + 4)):
                if figure_only(out[j]) or out[j]["k"] != "p":
                    break  # 다른 그림이나 표(그림 설명에 딸린 범례 표 등)를 만나면 거기까지만 본다
                if fig_caption(out[j]) and not out[j].get("lab"):
                    out.insert(i + 1, out.pop(j))
                    break
        i += 1
    return out


_FORMULA_SENT_RE = re.compile(r"(?:다|이고|이며|하여|으로|고|며)(?:[.,]|\s|$)|[.]\s*$")
_FORMULA_LIST_RE = re.compile(r"^\s*(?:[◦○•·▪■□\-–]|\(?\d{1,2}\)|\(?[가-하]\)|[①-⑳])")


def _is_formula_line(b, prev=None):
    """원문에서 가운데 정렬이 빠진 독립 계산식 줄인가: 분수(eq-frac)·수식 개체(kp-eq)가 든 "…= …" 줄(문장·목록 항목·범례 줄은 제외).
    prev: 바로 앞 블록(앞 줄이 "…=" / "… ×" 로 끝난 가운데 정렬 식이면 이 줄은 그 식의 이어지는 부분)."""
    if b["k"] != "p" or b.get("al") == "c" or b.get("lab") or "kp-mk" in b["html"] or "<img" in b["html"]:
        return False
    pl = b["plain"].strip()
    if not pl or len(pl) > 260 or _FORMULA_LIST_RE.match(pl):
        return False
    if _LEGEND_SYM_RE.match(pl):
        return False  # "W_S : ~의 양" 같은 범례 줄
    if "eq-frac" not in b["html"] and "kp-eq" not in b["html"]:
        # 수식 개체 없이 글자로만 쓴 한 줄 식("Y = Y1² + Y2² + …", "유연물질의 양(%) = (A_T / A_S) × (C_S / C_T) × 100"):
        # "=" 오른쪽에 한글이 없고 연산자가 있는 짧은 줄만(정의 줄 "F2 = 검액의 …", 규격 줄 "A250/A260 = 0.45 ± 0.04" 는 제외)
        m = re.match(r"^(.{1,40}?)\s*[=＝]\s*(\S.*)$", pl)
        if not m or len(pl) > 90 or _HANGUL_RE.search(m.group(2)) or len(_HANGUL_RE.findall(m.group(1))) > 15:
            return False
        return re.search(r"[×÷＋－+−*/(]", m.group(2)) is not None and not pl.endswith((".", "다"))
    cont = prev is not None and prev["k"] == "p" and prev.get("al") == "c" and prev["plain"].strip()[-1:] in "=＝×÷+-−/·"
    if cont or pl.startswith(("×", "÷")):
        return True
    if not re.search(r"[=＝]", pl):
        return False
    # 수식 개체 밖의 글(한글 설명)이 문장이면 식 줄이 아니다("다음 식에서 C = ... 이고 V = ... 이다.")
    outside = re.sub(r'<span class="kp-eq">.*?</span>(?=\s*(?:</|<|$))', " ", b["html"], flags=re.S)
    outside = re.sub(r"<[^>]+>", "", outside)
    if _FORMULA_SENT_RE.search(re.sub(r"\s+", " ", outside).strip()) and len(_HANGUL_RE.findall(outside)) > 6:
        return False
    return True


def _center_figures_captions(blocks):
    """그림(그림만 있는 문단)과 그림 설명, 표 설명 줄을 가운데 정렬로 바꾼다(표 자체는 CSS 로 가운데에 놓는다).
    원문에서 가운데 정렬이 빠진 독립 계산식 줄(분수가 든 "… = …")도 가운데 정렬로 바꾼다."""
    blocks = _move_captions_up(blocks)
    out = []
    for b in blocks:
        if b["k"] == "p" and b.get("al") != "c":
            figure_only = "<img" in b["html"] and not b["plain"].strip()
            if figure_only or _is_caption(b) or _is_formula_line(b, out[-1] if out else None):
                b = dict(b, al="c")
        out.append(b)
    return out


_FORMULA_MERGE_MAX = 10 ** 9  # 합친 줄의 글자 수 상한: 두지 않는다(모든 수식줄을 길이와 상관없이 한 줄로 합친다. 화면에서는 폭에 맞춰 줄바꿈된다)


_VOID_HTML = {"br", "img", "hr", "wbr"}


def _wrap_eq_rhs(h):
    """합친 계산식 줄의 첫 "=" 부터 끝까지를 한 덩어리(inline-block)로 감싼다. 줄이 화면 폭보다 길면 "=" 앞에서 줄이 바뀌고, "=" 오른쪽은 한 덩어리로 다음 줄에 놓인다.
    "=" 가 수식 개체(kp-eq/eq-frac) 안에 있거나 다른 태그 안에 있으면(감싸면 태그가 어긋난다) 그대로 둔다."""
    if "kp-eqrhs" in h:
        return h
    stack = []
    pos = 0
    for m in re.finditer(r"<(/?)([a-zA-Z0-9]+)([^>]*?)(/?)>|[^<]+", h):
        if m.group(2) is None:  # 글자
            text = m.group(0)
            k = next((i for i, c in enumerate(text) if c in "=＝"), -1)
            if k >= 0:
                if stack:
                    # "=" 가 수식 개체(kp-eq)나 <sub>·<i>·<b> 안에 있어도, 그 태그 안에서 "=" 앞에 글이 없으면(태그가 "=" 로 시작) 그 태그 맨 앞부터 감싼다
                    at = stack[0][1]
                    if re.sub(r"<[^>]+>", "", h[at : m.start() + k]).strip():
                        # 식 전체가 수식 개체 하나(<span class="kp-eq">라벨 = 우변</span>)로 들어 있는 경우: "=" 앞에서 개체를 둘로 나눈다
                        eq = m.start() + k
                        if len(stack) == 1 and stack[0][0] == "span" and 'class="kp-eq"' in h[stack[0][1] : stack[0][1] + 40]:
                            lab = h[:eq].rstrip() + "</span> "
                            rest = re.sub(r"\s*<br\s*/?>\s*", " ", h[eq:])
                            nw2 = " kp-eqnw" if len(re.findall(r"[=＝]", re.sub(r"<[^>]+>", "", rest))) >= 2 else ""
                            return lab + f'<span class="kp-eqrhs{nw2}"><span class="kp-eq">' + rest + "</span>"
                        return h
                else:
                    at = m.start() + k
                # 원문이 긴 식을 두 줄로 나눠 쓴 줄바꿈("... ] - <br>[ ... ]")은 없애 식 전체를 한 줄로 잇는다(화면 폭에 맞춰 알아서 줄이 바뀐다)
                rhs = re.sub(r"\s*<br\s*/?>\s*", " ", h[at:])
                # "= 식 = 식"처럼 "=" 가 둘 이상 든 식은 중간에서 줄이 바뀌지 않게 한 줄로 둔다(줄이 모자라면 "=" 부터 통째로 다음 줄로 내려간다)
                nw = " kp-eqnw" if len(re.findall(r"[=＝]", re.sub(r"<[^>]+>", "", rhs))) >= 2 else ""
                lhs = h[:at]
                if re.search(r"<br\s*/?>", lhs):
                    # 원문이 좌변(라벨)을 두 줄로 나눠 쓴 경우("…표시량에 대한 <br>용출률 (%) = …"): 라벨은 한 줄로 잇고, 줄바꿈은 "=" 앞에 둔다
                    lhs = re.sub(r"\s*<br\s*/?>\s*", " ", lhs).rstrip() + "<br>"
                return lhs + f'<span class="kp-eqrhs{nw}">' + rhs + "</span>"
            continue
        closing, name, attrs, selfclose = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        if name in _VOID_HTML or selfclose:
            continue
        if closing:
            if stack:
                stack.pop()
        else:
            stack.append((name, m.start()))
    return h


def _merge_formula_lines(blocks):
    """정량법 계산식을 한 줄로 합친다(생약 검색의 정량법과 같다):
       "가벡세이트메실산염 (...)의 양 (mg)"            "X의 양 (mg) = 표준품의 양 (mg) × Q_T/Q_S"
       "= 표준품의 양 (mg) × Q_T/Q_S"           ->   (가운데 정렬 한 줄)
    앞 줄이 "=" 로 끝나고 다음 줄이 수식뿐인 경우("아니시딘가 =" / 수식)도 합친다."""
    out = []
    for bi, b in enumerate(blocks):
        nxt_pl = blocks[bi + 1]["plain"].strip() if bi + 1 < len(blocks) and blocks[bi + 1]["k"] == "p" else ""
        # 가운데 정렬 식 줄 안에서 수식 개체(분수 등) 뒤에 줄바꿈(<br>)을 두고 "× ..." / "÷ ..." 로 이어 쓴 것은 한 줄로 잇는다(줄이 길면 화면 너비에서 저절로 바뀐다)
        if b["k"] == "p" and b.get("al") == "c" and "<br" in b["html"]:
            m_br = re.search(r'(?<=</span>)(?:\s|&nbsp;)*<br\s*/?>(?:\s|&nbsp;)*(?=(?:<span class="kp-eq">\s*)?[×÷])', b["html"])
            if m_br:
                # "× …" 이하는 한 덩어리(kp-eqtail)로 묶는다: 앞 줄에 이어 한 줄에 들어가면 한 줄로, 넘치면 원문처럼 아랫줄로 내려간다
                tail = b["html"][m_br.end():]
                if "<br" in tail:
                    b = dict(b, html=b["html"][:m_br.start()] + " " + tail)
                else:
                    b = dict(b, html=b["html"][:m_br.start()] + ' <span class="kp-eqtail">' + tail + "</span>")
        # 한 문단 안에서 줄바꿈(<br>) 뒤에 "= ..." 가 이어지는 가운데 정렬 계산식("유리알칼리의 양(%) <br>= 분수 × 100")도 한 줄로 합친다
        if b["k"] == "p" and b.get("al") == "c" and re.search(r"<br\s*/?>\s*[=＝]", b["html"]):  # ("0.1 mol/L 질산은액 1 mL <br>= 5.844 mg NaCl" 같은 대응량 줄도 한 줄로 합친다)
            b = dict(b, html=re.sub(r"(?:\s|&nbsp;)*<br\s*/?>(?:\s|&nbsp;)*(?=[=＝])", " ", b["html"]), merged=True)
        prev = out[-1] if out else None
        if (
            prev is not None
            and b["k"] == "p"
            and prev["k"] == "p"
            and not prev.get("lab")
            and not b.get("lab")
        ):
            a_pl, b_pl = prev["plain"].strip(), b["plain"].strip()
            # 이미 한 번 합친 줄에는 "= ..." 줄을 또 붙이지 않는다(연산자로 끝난 줄에 이어지는 식만 붙인다)
            eq_first = b_pl.startswith(("=", "＝")) and not a_pl.startswith(("=", "＝")) and (not prev.get("merged") or prev.get("lblm"))  # lblm: 이름 줄과 "(분자식)의 양 (mg)" 줄만 합친 줄에는 "= …" 줄이 이어진다
            eq_tail = a_pl.endswith("=") and "kp-eq" in b["html"] and not b_pl[:1].isalpha() and not prev.get("merged")
            # 우변이 글자로 시작하는 식("보존제의 양(mg) =" / "표준액의 농도(mg/mL) × 10(mL) × 분수"): 둘 다 가운데 정렬이고 다음 줄에 수식 개체와 × ÷ 가 있으며 문장이 아니면 이어 붙인다
            eq_tail = eq_tail or (
                a_pl.endswith(("=", "＝")) and prev.get("al") == "c" and b.get("al") == "c" and not prev.get("merged")
                and "kp-eq" in b["html"] and re.search(r"[×÷]", b_pl) is not None
                and not b_pl.endswith(("다.", "다")) and len(b_pl) <= 150
            )
            centered = prev.get("al") == "c" or (prev.get("sty") or "").lstrip("* ").startswith("대응량")
            # 원문에서 "…의 양 (mg)" 줄이 가운데 정렬이 아니라 양쪽/왼쪽 정렬로 되어 있는 경우도 있다. 다음 줄이 "=" 로 시작하면 그 줄은
            # 앞 줄(식의 왼쪽)에 이어지는 식이므로, 앞 줄이 문장이 아닌 짧은 줄(마침표/"다"/":" 로 끝나지 않음)이면 가운데 정렬로 보고 합친다.
            if not centered and eq_first and 0 < len(a_pl) <= 110 and "=" not in a_pl and not a_pl.endswith((".", "다", ":", ";")):
                centered = True
            # 앞 줄이 "... (mg) = ... 의 양 (mg) ×" 처럼 연산자로 끝나고 다음 줄이 수식(분수)뿐인 경우도 이어 붙인다
            eq_only = bool(re.fullmatch(r'\s*<span class="kp-eq">.*</span>\s*', b["html"], re.S))
            # 수식 개체가 아니라 "(A_T / A_S)" 처럼 아래첨자 글자로 쓴 짧은 식 줄(한글 없음)도 같다
            eq_text = bool(b_pl) and len(b_pl) <= 40 and not _HANGUL_RE.search(b_pl) and b.get("al") == "c"
            eq_cont = (eq_only or eq_text) and centered and a_pl[-1:] in "×=+-−÷/·"
            # 적정 대응량: 가운데 정렬 문단 두 개("0.05 mol/L 에틸렌디아민테트라아세트산이나트륨액" / "1 mL = 2.5490 mg Al2O3")는 한 줄로 합친다
            titr = (
                prev.get("al") == "c" and b.get("al") == "c" and not prev.get("merged") and not b.get("merged")
                and a_pl.endswith("액") and "=" not in a_pl and len(a_pl) <= 80
                and re.match(r"^1\s*mL\s*[=＝]", b_pl) is not None
            )
            # 좌변(라벨)을 두 줄로 나눠 쓴 식: 앞 줄이 "…의" 로 끝나고(= 없음) 다음 줄이 "양 (mg) = …" 처럼 짧은 라벨 끝말로 시작해 "=" 가 이어지는 경우
            label_cont = (
                prev.get("al") == "c" and b.get("al") == "c" and not prev.get("merged") and not b.get("merged")
                and a_pl.endswith("의") and not re.search(r"[=＝]", a_pl) and len(a_pl) <= 110
                and re.match(r"^[가-힣][가-힣A-Za-z0-9 ()%μ/.\-]{0,24}?\s*[=＝]", b_pl) is not None
            )
            # 좌변(라벨)의 이름과 분자식이 두 줄로 나뉜 식: 앞 줄이 약 이름뿐("덱사메타손프로피오네이트")이고 다음 줄이 "(분자식)의 양 (mg) = …" 로 시작하는 경우
            name_cont = (
                prev.get("al") == "c" and b.get("al") == "c" and not prev.get("merged") and not b.get("merged")
                and "kp-eq" not in prev["html"] and "<br" not in prev["html"]
                and not re.search(r"[=＝×÷:：;；.。]", a_pl) and _HANGUL_RE.search(a_pl) is not None and len(a_pl) <= 60
                and not a_pl.endswith(("다", "액", "의"))
                and re.match(r"^\([^=＝()]{1,60}\)\s*의\s*[^=＝]{0,24}?(?:[=＝]|$)", b_pl) is not None
                and ("=" in b_pl or "＝" in b_pl or nxt_pl.startswith(("=", "＝")))  # "(분자식)의 양 (mg)" 만 있으면 다음 줄이 "= …" 일 때
            )
            # 우변의 설명글이 두 줄로 나뉜 식: 이미 합친 식 줄이 "…표준품의" 로 끝나고 다음 줄이 "양 (mg) × …" 처럼 설명 끝말로 시작하는 경우
            desc_cont = (
                prev.get("al") == "c" and b.get("al") == "c" and prev.get("merged") and not b.get("merged")
                and a_pl.endswith("의") and re.search(r"[=＝]", a_pl) is not None
                and re.match(r"^[가-힣][가-힣A-Za-z0-9 ()%μ/.\-]{0,24}?\s*(?:[×÷]|$)", b_pl) is not None
            )
            if a_pl and (eq_first and centered or eq_tail or eq_cont or titr or label_cont or name_cont or desc_cont) and len(a_pl) + len(b_pl) <= _FORMULA_MERGE_MAX:
                out[-1] = dict(prev, html=prev["html"] + " " + b["html"], plain=a_pl + " " + b_pl, al="c", merged=True, lblm=bool(name_cont and not re.search(r"[=＝]", b_pl)))
                continue
        out.append(b)
    # 합친 줄이 줄바꿈될 때는 "=" 앞에서 바꾼다
    res = []
    for b in out:
        if b["k"] == "p" and (b.get("merged") or _desc_break_formula(b) or _centered_eq_line(b)):
            b = dict(b, html=_nowrap_desc(_wrap_eq_rhs(_space_times(b["html"]))))
        elif b["k"] == "p" and b.get("al") == "c" and not b.get("lab") and "kp-eq" in b["html"] and "×" in b["html"]:
            b = dict(b, html=_space_times(b["html"]))  # 수식 개체가 든 가운데 정렬 줄(식의 이어지는 줄)
        res.append(b)
    return res


def _space_times(h):
    """계산식 줄의 "×" 앞뒤에 공백이 없으면("(mg)×", "×1.0266") 한 칸씩 둔다(앞뒤에 공백이 있는 "× 71.68" 꼴로 통일).
    공백은 태그 바깥에 둔다: "×" 앞은 바로 앞 여는 태그들(<span class="kp-eq">) 앞에, 뒤는 바로 뒤 닫는 태그들(</span>) 뒤에."""
    if "×" not in h:
        return h
    items = []
    for tok in re.split(r"(<[^>]*>)", h):
        if tok.startswith("<") and tok.endswith(">") and len(tok) > 1:
            items.append(tok)
        else:
            items.extend(tok)
    n = len(items)
    is_tag = lambda x: len(x) > 1
    is_close = lambda x: is_tag(x) and x.startswith("</")
    is_open = lambda x: is_tag(x) and not x.startswith("</") and not x.endswith("/>") and not re.match(r"<(?:br|img|hr|wbr)\b", x, re.I)

    def vis_before(i):
        while i >= 0 and is_tag(items[i]):
            if re.match(r"<br\b", items[i], re.I):
                return ""
            i -= 1
        return items[i] if i >= 0 else ""

    def vis_after(i):
        while i < n and is_tag(items[i]):
            if re.match(r"<br\b", items[i], re.I):
                return ""
            i += 1
        return items[i] if i < n else ""

    ins = set()
    for idx, x in enumerate(items):
        if x != "×":
            continue
        j = idx
        while j - 1 >= 0 and is_open(items[j - 1]):
            j -= 1
        pv = vis_before(j - 1)
        if pv and not pv.isspace() and pv not in "([{=×＝":
            ins.add(j)
        j2 = idx + 1
        while j2 < n and is_close(items[j2]):
            j2 += 1
        nv = vis_after(j2)
        if j2 < n and nv and not nv.isspace() and nv not in ")]}×" and not (is_tag(items[j2]) and re.match(r"<br\b", items[j2], re.I)):
            ins.add(j2)
    if not ins:
        return h
    out = []
    for i, x in enumerate(items):
        if i in ins:
            out.append(" ")
        out.append(x)
    return "".join(out)


def _centered_eq_line(b):
    """한 문단으로 쓴 가운데 정렬 "라벨 = 우변" 식 줄: 줄이 길어 두 줄이 되면 "=" 앞에서 줄이 바뀌게 "=" 부터 오른쪽을 한 덩어리로 감싼다(_wrap_eq_rhs)."""
    if b["k"] != "p" or b.get("al") != "c" or b.get("lab") or "kp-eqrhs" in b["html"]:
        return False
    pl = b["plain"].strip()
    m = re.search(r"[=＝]", pl)
    return m is not None and pl[: m.start()].strip() != ""


def _nowrap_desc(h):
    """합친 식 줄에서 "=" 앞(라벨)·뒤(설명)의 설명글은 줄이 바뀌지 않게 한다: 연산기호(× ÷ =)로 나뉜 글 덩어리(40자 이하) 안의 공백을 줄바꿈 없는 공백으로 바꾼다.
    줄이 모자라면 "=" 앞이나 연산기호 앞뒤에서만 바뀐다. 수식 개체(kp-eq: 분수 등) 안의 글은 건드리지 않는다."""
    out, depth, stack = [], 0, []
    for m in re.finditer(r"<(/?)([a-zA-Z0-9]+)([^>]*?)(/?)>|[^<]+", h):
        if m.group(2) is None:
            t = m.group(0)
            if depth == 0:
                parts = re.split(r"(\s*[×÷=＝]\s*)", t)
                for i in range(0, len(parts), 2):
                    if len(parts[i]) <= 40:
                        parts[i] = re.sub(r"(?<=\S) (?=\S)", "\u00a0", parts[i])
                t = "".join(parts)
            out.append(t)
            continue
        closing, name, attrs, selfclose = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        out.append(m.group(0))
        if name in _VOID_HTML or selfclose:
            continue
        if closing:
            if stack and stack.pop():
                depth -= 1
        else:
            is_eq = name == "span" and "kp-eq" in attrs and "kp-eqrhs" not in attrs and "kp-eqtail" not in attrs
            stack.append(is_eq)
            if is_eq:
                depth += 1
    return "".join(out)


_EQ_OPS = "=＝×÷+−-–/·*("


def _desc_break_formula(b):
    """원문이 한 문단으로 쓴 가운데 정렬 식 줄에서 "=" 오른쪽의 설명글 한가운데(연산기호 앞뒤가 아닌 곳)에 줄바꿈이 있는 경우인가
    ("… = 건조물로 환산한 …표준품의<br> 양 (mg) × …"). 이런 줄은 "=" 앞에서 줄이 바뀌게 한다(_wrap_eq_rhs)."""
    h = b["html"]
    if b["k"] != "p" or b.get("al") != "c" or "<br" not in h or "kp-eqrhs" in h:
        return False
    parts = re.split(r"<br\s*/?>", h)
    plains = [re.sub(r"<[^>]+>", "", p).replace("\u00a0", " ").strip() for p in parts]
    if not re.search(r"[=＝]", plains[0]):
        return False  # "=" 앞(좌변)에서 줄이 나뉜 것은 건드리지 않는다
    for before, after in zip(plains, plains[1:]):
        if not before or not after or before[-1] in _EQ_OPS or after[0] in _EQ_OPS:
            return False  # 연산기호 바로 앞뒤의 줄바꿈이 있으면 그대로 둔다
    return True


def _space_formula_lines(blocks):
    """계산식 줄(가운데 정렬 문단 중 수식이나 "="가 있는 줄, 그 앞의 "…의 양" 줄 포함)이 이어진 덩어리의 위아래에 빈 줄 한 줄씩 띄운다."""
    def centered(b):
        return b["k"] == "p" and b.get("al") == "c" and not b.get("lab") and b["plain"].strip() != ""

    def has_obj(b):  # 수식 개체(kp-eq)가 든 줄. 합치지 않은 줄에서는 "=" 앞 줄바꿈용 감싸개(kp-eqrhs)를 수식 개체로 세지 않는다
        return ("kp-eq" in b["html"]) if b.get("merged") else ('class="kp-eq"' in b["html"])

    def corr(b):  # 적정 대응량 줄("0.1 mol/L 질산은액 1 mL = 5.844 mg NaCl"): 수식 개체 없이 글자뿐인 "…mL = …"
        return not has_obj(b) and re.search(r"mL\s*[=＝]", b["plain"]) is not None

    def formulaish(b):
        pl = b["plain"].strip()
        return (b.get("merged") and not corr(b)) or has_obj(b) or pl.startswith("=") or pl.endswith("=")

    def has_eq(b):
        return re.search(r"[=＝]", b["plain"]) is not None

    out = list(blocks)
    i, n = 0, len(out)
    while i < n:
        if not centered(out[i]):
            i += 1
            continue
        j = i
        while j < n and centered(out[j]):
            j += 1
        if any(formulaish(out[k]) for k in range(i, j)):
            out[i] = dict(out[i], fm_top=True)
            out[j - 1] = dict(out[j - 1], fm_bot=True)
        elif any(has_eq(out[k]) for k in range(i, j)):
            # 계산식은 아니지만 "=" 가 든 가운데 정렬 줄(적정 대응량 등): 빈 줄 한 줄(1.75em)보다 좁은 0.7줄(1.225em)
            out[i] = dict(out[i], fs_top=True)
            out[j - 1] = dict(out[j - 1], fs_bot=True)
        i = j
    return out


# 범례 줄: 계산식 바로 아래의 "W_S : 표준품의 양 (mg)", "C : 1정 중 ... 표시량 (mg)" 처럼 기호 + ":" + 설명인 줄들
_LEGEND_SYM_RE = re.compile(r"^\s*[A-Za-zΑ-Ωα-ω⍴][A-Za-z0-9Α-Ωα-ω'′ ,·.%\-]{0,18}?(?: 및 [A-Za-zΑ-Ωα-ω][A-Za-z0-9.]{0,6})?\s*(?::(?=\s|$)|：)")  # 범례 줄 앞머리(글자 기준): "W_S :", "C :", "A_T, A_S :", "Fr :" (기울임·아래첨자 표시와 상관없이 기호가 영문자/숫자 10자 이내)


_LEGEND_EQ_RE = re.compile(r"^\s*[A-Za-zΑ-Ωα-ω][A-Za-z0-9Α-Ωα-ω'′./]{0,5}(?:\s*,\s*[A-Za-zΑ-Ωα-ω][A-Za-z0-9Α-Ωα-ω'′./]{0,5})*\s*[=＝]\s*(?=\S)")  # 등호로 쓴 범례 줄 앞머리("κ ＝", "C_i =", "λ_i ＝", "h/2 ＝", "W0.05 =", "R_F1, R_F2 =")
_LEGEND_KOR_RE = re.compile(r"^\s*[가-힣]{0,4}(?:배수|계수|배율|비율|질량|부피|용량|농도|상수|값)\s*:(?=\s)")  # 한글 이름이 기호인 범례 줄 앞머리("희석배수 :"). 양을 나타내는 말로 끝나는 것만(조작조건 줄 "내부표준액 :", "시스템적합성 :", "사용기체 :" 는 제외)
_LEGEND_NUM_RE = re.compile(r"^\s*\d[\d.,]{0,9}(?:/\d[\d.,]{0,9})?\s*:(?=\s)")  # 수치로 시작하는 범례 줄("654.59 : ...의 분자량", "10 : 희석배수", 분수 "3/200 : 희석배수")


def _join_name_lines(blocks):
    """구조식 아래 가운데 정렬 화학명: 원문은 줄마다 강제 줄바꿈(<br>)을 넣고 뒷부분을 다른 문단으로 나눴다. 가로폭이 허용하면 줄이 이어지도록
    <br> 를 줄바꿈 가능 위치(<wbr>)로 바꾸고, 뒤 문단("pentanoate [CAS]")을 같은 문단으로 합친다. 펩타이드 서열(대문자 덩어리를 줄로 나눈 것)은 그대로 둔다."""

    def name_para(b):
        if b["k"] != "p" or b.get("al") != "c" or b.get("lab"):
            return False
        pl = b["plain"].strip()
        if not re.search(r"<br\s*/?>", b["html"]):
            if re.match(r"[A-Za-z\[(\d]", pl) is None or re.search(r"[가-힣]|:\s", pl):
                return False
            if pl.endswith("-"):
                return True  # 줄바꿈 없이 하이픈으로 끝나는 영문 화학명 줄("…-9-Fluoro-11,17-" 다음 문단이 "dihydroxy-…")
            # 화학명이 한 줄로 끝나지 않고 다음 문단으로 이어지는 경우("(E)-4-Hydroxy-N'-((5-nitrofuran-2-yl)methylene)" 다음 문단이 "benzohydrazide [CAS]"):
            # 영문 이름(하이픈·괄호가 있는 것)이 CAS 번호로 끝나지 않으면 뒤 문단이 소문자·숫자·CAS 번호로 시작할 때 이어 붙인다
            return len(pl) >= 12 and re.search(r"[-(,]", pl) is not None and re.search(r"\[\s*\d[\d\-]*\d\s*\]$", pl) is None
        segs = [re.sub(r"<[^>]+>", "", s).strip() for s in re.split(r"<br\s*/?>", b["html"])]
        return not all(re.fullmatch(r"[A-Z ]+", s) for s in segs if s) and bool(re.search(r"[a-z]", "".join(segs)))

    def to_wbr(h):
        h = re.sub(r"<br\s*/?>", "<wbr>", h)
        return re.sub(r"(<[^>]+>)|(?<![\d])-(?=\d)", lambda m: m.group(1) or "-<wbr>", h)  # 하이픈 뒤에 숫자가 오면 브라우저가 줄을 바꾸지 못해 바꿀 자리를 넣는다(CAS 번호 "378-44-9" 처럼 숫자 사이의 하이픈은 제외)

    out = []
    i, n = 0, len(blocks)
    while i < n:
        b = blocks[i]
        if not name_para(b):
            out.append(b)
            i += 1
            continue
        html_, plain = to_wbr(b["html"]), b["plain"]
        cur = b
        j = i + 1
        strict = not re.search(r"<br\s*/?>", b["html"]) and not b["plain"].rstrip().endswith("-")  # 이름이 끝나지 않았다는 표시가 없는 줄: 뒤 문단이 이어지는 글자로 시작할 때만
        while j < n:
            nb = blocks[j]
            if nb["k"] != "p" or nb.get("al") != "c" or nb.get("lab") or not re.match(r"[A-Za-z\[(\d]", nb["plain"].lstrip()) or re.search(r":\s", nb["plain"]):
                break
            if strict and j == i + 1 and re.match(r"(?:[a-z\d(]|\[\s*\d)", nb["plain"].lstrip()) is None:
                break
            sep = "" if re.search(r"(?:-|\s|<wbr>)$", html_) else " "
            html_ += sep + to_wbr(nb["html"].lstrip())
            plain += sep + nb["plain"].lstrip()
            j += 1
            if not re.search(r"<br\s*/?>", nb["html"]) and not nb["plain"].rstrip().endswith("-"):
                break  # 줄바꿈도 없고 하이픈으로 끝나지도 않는 문단이 이름의 끝
        out.append(dict(cur, html=html_, plain=plain))
        i = j
    return out


def _subst_norm(h):
    """한 줄 HTML 의 탭·연속 공백을 공백 하나로 하고 닫는 태그 앞 공백을 없앤다("CH<sub>3<탭></sub>   CH" -> "CH<sub>3</sub> CH")."""
    h = h.replace('<span class="kp-tab"></span>', " ")
    h = re.sub(r"[\s ]+", " ", h).strip()
    return re.sub(r"\s+(</\w+>)", r"\1", h)


def _stack_methyl(blocks):
    """"CH3 / R = …S+〈 ·X- / CH3" 처럼 위·아래 줄에 따로 쓴 메틸기를 가운데 줄의 "〈" 위치에 올린다(원문은 공백으로 위치를 맞췄다).
    위·아래 줄(가운데 정렬로 "CH3" 만 든 문단)은 지우고, 가운데 줄의 "〈" 에 위 CH3·아래 CH3 를 붙인다."""
    out = []
    i, n = 0, len(blocks)
    while i < n:
        if i + 2 < n:
            a, b, c = blocks[i], blocks[i + 1], blocks[i + 2]
            if (
                all(x["k"] == "p" and x.get("al") == "c" and not x.get("lab") for x in (a, b, c))
                and re.fullmatch(r"CH3", a["plain"].strip()) and re.fullmatch(r"CH3", c["plain"].strip())
                and b["html"].count("〈") == 1
            ):
                ch3 = _subst_norm(a["html"])
                up, dn = ch3, _subst_norm(c["html"])
                nb = b["html"].replace("〈", f'<span class="kp-brk"><span class="kp-brk-up">{up}</span>〈<span class="kp-brk-dn">{dn}</span></span>')
                out.append(dict(b, html=nb, plain=b["plain"]))
                i += 3
                continue
        out.append(blocks[i])
        i += 1
    return out


_SUBST_EQ_RE = re.compile(r"R<sub>(\d)</sub>\s*[=＝]\s*")


def _substituent_eq_tables(blocks):
    """"겐타마이신 C1: R1 = CH3 (탭) R2 = CH3 R3 = H" 처럼 이름 뒤에 "R1 = 값 R2 = 값 R3 = 값"이 이어진 가운데 정렬 줄이 둘 이상 이어지면,
    이름·R·"="·값을 열이 맞는 표로 바꾼다(원문은 탭과 공백으로 맞춰 화면에서는 줄마다 어긋난다)."""
    out = []
    i, n = 0, len(blocks)

    def parse(b):
        if b["k"] != "p" or b.get("al") != "c" or b.get("lab"):
            return None
        hn = _subst_norm(b["html"])
        ms = list(_SUBST_EQ_RE.finditer(hn))
        if len(ms) < 2:
            return None
        name = hn[: ms[0].start()].strip()
        if not name.endswith(":") or not _tags_balanced(name):
            return None
        cells = []
        for k, m in enumerate(ms):
            val = hn[m.end() : (ms[k + 1].start() if k + 1 < len(ms) else len(hn))].strip()
            if not val or not _tags_balanced(val):
                return None
            cells.append((m.group(1), val))
        return name[:-1].strip(), cells

    while i < n:
        row = parse(blocks[i])
        if row is None:
            out.append(blocks[i])
            i += 1
            continue
        rows = [row]
        j = i + 1
        while j < n:
            r2 = parse(blocks[j])
            if r2 is None or [c[0] for c in r2[1]] != [c[0] for c in row[1]]:
                break
            rows.append(r2)
            j += 1
        if len(rows) < 2:
            out.append(blocks[i])
            i += 1
            continue
        trs = []
        for name, cells in rows:
            tds = f"<td>{name}</td><td>:</td>" + "".join(f'<td class="t">R<sub>{g}</sub></td><td class="t">=</td><td>{v}</td>' for g, v in cells)
            trs.append("<tr>" + tds + "</tr>")
        plain = " ".join(blocks[k]["plain"].strip() for k in range(i, j))
        out.append({"k": "tbl", "html": '<table class="kp-aligntbl kp-subst">' + "".join(trs) + "</table>", "plain": plain})
        i = j
    return out


def _substituent_tables(blocks):
    """구조식 아래에 가운데 정렬로 쓴 치환기 표를 열이 맞는 표로 바꾼다. 원문은 탭 위치로 열을 맞췄지만 화면에서는 탭이 고정 폭이라 어긋난다:
       R1   R2   R3                  이름 ·  R1    R2    R3
       바시트라신 A : CH3 CH3 CH3    ->  바시트라신 A : CH3   CH3   CH3 (이름, ":", 값 칸마다 열을 맞춘다. 값은 머리(R1 R2 R3) 칸 가운데)
    머리 줄(R, R1, R2 ... 만 둘 이상)과 그 아래 "이름 : 값 값 ..."(값 개수가 머리와 같은) 줄이 둘 이상 이어질 때만 바꾼다."""
    blocks = _stack_methyl(_substituent_eq_tables(blocks))
    out = []
    i, n = 0, len(blocks)
    while i < n:
        b = blocks[i]
        head = None
        if b["k"] == "p" and b.get("al") == "c" and not b.get("lab"):
            hn = _subst_norm(b["html"])
            toks = hn.split(" ")
            if len(toks) >= 2 and all(re.fullmatch(r"R(?:<sub>\d+</sub>|\d*)", t) for t in toks):
                head = toks
        rows = []
        if head:
            j = i + 1
            while j < n and blocks[j]["k"] == "p" and blocks[j].get("al") == "c" and not blocks[j].get("lab"):
                m = re.match(r"^(.*?)\s*[:：]\s*(.+)$", _subst_norm(blocks[j]["html"]))
                vals = m.group(2).split(" ") if m else []
                if not m or not m.group(1).strip() or len(vals) != len(head) or not all(_tags_balanced(v) for v in vals) or not _tags_balanced(m.group(1)):
                    break
                rows.append((m.group(1).strip(), vals))
                j += 1
            if len(rows) >= 2:
                trs = ['<tr><td></td><td></td>' + "".join(f'<td class="c">{t}</td>' for t in head) + "</tr>"]
                trs += [f'<tr><td>{lab}</td><td>:</td>' + "".join(f'<td class="c">{v}</td>' for v in vals) + "</tr>" for lab, vals in rows]
                plain = " ".join(blocks[k]["plain"].strip() for k in range(i, j))
                out.append({"k": "tbl", "html": '<table class="kp-aligntbl kp-subst">' + "".join(trs) + "</table>", "plain": plain})
                i = j
                continue
        out.append(b)
        i += 1
    return out


_CALC_TAIL_RE = re.compile(r"^[A-Za-zΑ-Ωα-ω][A-Za-z0-9]{0,4}\s*\([^()]{1,12}\)의 계산\s*$")  # "C1 (kg/m3)의 계산"


def _join_calc_title(blocks):
    """원문이 줄을 나눠 쓴 계산 제목을 한 줄로 합친다: "농도의 계산 : 검액 (1) 중 히알루론산나트륨의 농도" + "C1 (kg/m3)의 계산"
    (앞 줄이 문장으로 끝나지 않고, 다음 줄이 "기호 (단위)의 계산" 한 줄뿐인 경우)."""
    out = []
    for b in blocks:
        prev = out[-1] if out else None
        if (prev is not None and prev["k"] == "p" and b["k"] == "p" and prev.get("al") != "c" and b.get("al") != "c" and not prev.get("lab") and not b.get("lab")
                and "의 계산" in prev["plain"][:12] and _CALC_TAIL_RE.match(b["plain"]) and not prev["plain"].rstrip().endswith((".", "다", ")"))):
            out[-1] = dict(prev, html=prev["html"].rstrip() + " " + b["html"].lstrip(), plain=prev["plain"].rstrip() + " " + b["plain"].lstrip())
            continue
        out.append(b)
    return out


_CALC_HEAD_RE = re.compile(r"^(\s*)((?:기타 )?[가-힣]{2,12}의 계산)(?=\s*(?::|$))")  # 문단 맨 앞의 "농도의 계산 : ...", "기타 농도의 계산"


def _bold_calc_heads(blocks):
    """문단 맨 앞의 "OO의 계산"(상대점도의 계산, 농도의 계산, 기타 농도의 계산, 극한점도의 계산)을 굵게 쓴다."""
    out = []
    for b in blocks:
        if b["k"] == "p" and not b.get("lab") and b.get("al") != "c" and "<b>" not in b["html"][:40]:
            m = _CALC_HEAD_RE.match(b["html"])
            if m:
                b = dict(b, html=m.group(1) + "<b>" + m.group(2) + "</b>" + b["html"][m.end():])
        out.append(b)
    return out


def _join_open_paren_legend(blocks):
    """범례 줄("0.667 : …디아세트산(C16H20N2")이 괄호가 열린 채 끊겨 다음 문단("·2CH3COOH)로부터 … 환산계수")으로 이어지면 한 줄로 합친다."""
    out = []
    for b in blocks:
        prev = out[-1] if out else None
        if (
            prev is not None and prev["k"] == "p" and b["k"] == "p"
            and prev.get("al") != "c" and b.get("al") != "c" and not prev.get("lab") and not b.get("lab")
            and not (prev.get("hi") is not None and prev["hi"][2]) and not (b.get("hi") is not None and b["hi"][2])
            and "kp-mk" not in b["html"][:200]
            and (_LEGEND_SYM_RE.match(prev["plain"]) or _LEGEND_NUM_RE.match(prev["plain"]))
            and prev["plain"].count("(") > prev["plain"].count(")")
            and prev["plain"].count("(") + b["plain"].count("(") <= prev["plain"].count(")") + b["plain"].count(")")
            and len(b["plain"]) <= 200
        ):
            sep = "" if re.match(r"^[·,.)\]\-]", b["plain"].lstrip()) else " "
            h = prev["html"].rstrip() + sep + b["html"].lstrip()
            # 기호 ":" 설명 으로 나눠, 설명이 줄바꿈돼도(그리고 "~로부터" 다음에서 끊어도) 둘째 줄이 설명 시작 위치에 맞게 한다
            mm = re.match(r"^((?:<[^>]*>|[^:<]){1,60}?(?::|：))\s*(.*)$", h, re.S)
            if mm:
                desc = re.sub(r"(로부터)\s+", r"\1<br>", mm.group(2), count=1)
                h = f'<span class="kp-legrow"><span class="kp-legsym">{mm.group(1)}</span><span class="kp-legdesc">{desc}</span></span>'
            out[-1] = dict(prev, html=h, plain=prev["plain"].rstrip() + sep + b["plain"].lstrip())
            continue
        out.append(b)
    return out


def _split_br_legend(blocks):
    """도형 상자 안에 쓴 범례("1: …<br>2: …<br>3: …")는 문단 하나에 줄바꿈(<br>)으로 이어져 있다. 범례 줄의 내어쓰기(첫 줄만 바깥으로)가 첫 줄에만 먹어
    번호 위치가 어긋나므로, 줄마다 범례 문단으로 나눈다(모든 줄이 "번호 : 설명" 모양일 때만)."""
    out = []
    for b in blocks:
        if b["k"] == "p" and b.get("al") != "c" and not b.get("lab") and "<br" in b["html"]:
            m = re.fullmatch(r'<span class="kp-cap">(.*)</span>', b["html"], re.S)
            segs = re.split(r"<br\s*/?>", m.group(1) if m else b["html"])
            plains = [html.unescape(re.sub(r"<[^>]+>", "", s)).strip() for s in segs]
            if len(segs) >= 2 and all(_LEGEND_NUM_RE.match(p) or _LEGEND_SYM_RE.match(p) for p in plains):
                for s, p in zip(segs, plains):
                    out.append(dict(b, html=(f'<span class="kp-cap">{s}</span>' if m else s), plain=p))
                continue
        out.append(b)
    return out


def _legend_blocks(blocks):
    """계산식(가운데 정렬 수식줄) 바로 아래에 이어진 범례 줄들을 한 덩어리로 묶는다. 덩어리는 가장 긴 줄의 너비로 가운데에 놓고(가운데 정렬 수식 아래),
    나머지 줄은 가장 긴 줄의 시작 위치에 맞춰 왼쪽 정렬한다(덩어리 안의 줄은 들여쓰기를 쓰지 않는다)."""
    out = _join_open_paren_legend(_split_br_legend(blocks))
    n = len(out)
    i = 1
    while i < n:
        prev = out[i - 1]
        # 범례가 따라 나오는 앞 줄: 가운데 정렬 줄(계산식, 그림 이름), 그림, 또는 "=" 가 든 짧은 식 줄("유연물질의 양 (%) = (A_T/A_S) × 100")
        pp = prev.get("plain", "")
        is_formula = prev["k"] == "fig" or (
            prev["k"] == "p" and (prev.get("al") == "c" or ("=" in pp or "＝" in pp) and len(pp) <= 250 and not pp.rstrip().endswith(("다.", "다")))
        )

        def cont_line(b):  # 괄호로 이어 쓴 설명 줄: 가운데 정렬이 아닌 일반 문단(번호 항목·항목명 줄·다른 범례 줄이 아닌 것)
            return b["k"] == "p" and b.get("al") != "c" and not b.get("lab") and not (b.get("hi") is not None and b["hi"][2]) and not legend(b) and "kp-mk" not in b["html"][:200]

        def legend(b):
            if b["k"] != "p" or b.get("al") == "c" or b.get("lab") or (b.get("hi") is not None and b["hi"][2]):
                return False
            m = _LEGEND_SYM_RE.match(b["plain"]) or _LEGEND_NUM_RE.match(b["plain"])  # "654.59 : 브로모크립틴의 분자량" 같은 수치 기호 줄도 범례
            return m is not None and len(re.findall(r"[가-힣]", b["plain"][m.end() :])) >= 3  # 설명에 한글이 있어야 한다("nD20 : 1.449 ~ 1.454", "C3H8O2 : 76.09" 같은 성상·분자량 줄은 제외)

        def legend_c(b):  # 범례 줄들 사이에 낀, 가운데 정렬로 쓴 "수치 : 설명 = 식" 줄("2.28 : 분자량 비 = 401.30/176.12"): 이어진 범례의 한 줄로 본다
            if b["k"] != "p" or b.get("al") != "c" or b.get("lab"):
                return False
            m = _LEGEND_NUM_RE.match(b["plain"])
            return m is not None and len(re.findall(r"[가-힣]", b["plain"][m.end() :])) >= 3

        def legend_k(b):  # 영문 기호 범례 줄들 바로 뒤에 이어진, 한글 이름이 기호인 범례 줄("희석배수 : 검체 취한 양에 대한 검액 원액의 부피비"). 굵은 글씨로 시작하는 줄(항목명)은 제외
            if b["k"] != "p" or b.get("al") == "c" or b.get("lab") or (b.get("hi") is not None and b["hi"][2]) or b["html"].lstrip().startswith("<b>"):
                return False
            m = _LEGEND_KOR_RE.match(b["plain"])
            return m is not None and len(re.findall(r"[가-힣]", b["plain"][m.end() :])) >= 3

        def legend_eq(b):  # 등호로 쓴 범례 줄("κ ＝전도율(S/cm)", "C_i ＝ 화학 이온 i의 농도(mol/L)"): 가운데 정렬 수식 바로 아래에서만 쓴다
            if b["k"] != "p" or b.get("al") == "c" or b.get("lab") or (b.get("hi") is not None and b["hi"][2]):
                return False
            m = _LEGEND_EQ_RE.match(b["plain"])
            return m is not None and len(re.findall(r"[가-힣]", b["plain"][m.end() :])) >= 3

        def legend_eq_loose(b):  # 설명이 짧아도("tD = t0.5 − 0.5tG (분)") 등호 범례 모양이면 된다: 같은 모양의 줄이 이어지다가 설명이 한글인 줄이 하나라도 있을 때만 쓴다
            if b["k"] != "p" or b.get("al") == "c" or b.get("lab") or (b.get("hi") is not None and b["hi"][2]):
                return False
            return _LEGEND_EQ_RE.match(b["plain"]) is not None

        eq_mode = is_formula and prev["k"] == "p" and prev.get("al") == "c" and not legend(out[i]) and (
            legend_eq(out[i]) or (legend_eq_loose(out[i]) and any(legend_eq(out[q]) for q in range(i + 1, min(n, i + 6)) if all(legend_eq_loose(out[r]) for r in range(i, q + 1))))
        )
        if legend(out[i]) or eq_mode:
            j = i
            cont = set()  # 범례 설명이 괄호로 이어 쓴 줄들("F : 상대보정인자" 아래 "(상대유지시간이 0.73인 유연물질은 0.12," ... "…0.91이다.)")
            while j < n:
                if legend(out[j]) or (eq_mode and legend_eq_loose(out[j])) or (j > i and (legend_c(out[j]) or legend_k(out[j]))):
                    j += 1
                    continue
                k, bal = j, 0
                while k < n and k - j < 12 and (k == j or cont_line(out[k])):
                    if k == j and not (cont_line(out[k]) and out[k]["plain"].lstrip().startswith("(")):
                        break
                    bal += out[k]["plain"].count("(") - out[k]["plain"].count(")")
                    k += 1
                    if bal <= 0:
                        break
                if k > j and bal <= 0:
                    cont.update(range(j, k))
                    j = k
                    continue
                break
            # 계산식·그림 바로 아래의 범례는 한 줄이어도, 그 밖의 자리(식이 문장 속에 있거나 그림 이름이 따로 있는 경우)는 "기호 : 설명" 줄이 둘 이상 이어질 때만 범례로 본다
            if is_formula or j - i >= 2:
                for k in range(i, j):
                    out[k] = dict(out[k], **({"al": "j", "fm_top": False, "fm_bot": False, "merged": False} if out[k].get("al") == "c" else {}), left=0, ind=0, hi=None, leg=("first" if k == i else "") + ("last" if k == j - 1 else ""), **({"legc": True} if k in cont else {}))
            i = j
        else:
            i += 1
    return out


# ---- 탭/공백으로 열을 맞춰 쓴 줄(표는 아니지만 표처럼 보이는 것) ---------------------------------------------------
# 원문은 "L-시스틴 <탭> 0.5 <탭> g" 처럼 탭(또는 긴 공백)으로 이름·숫자·단위를 맞춰 썼는데, 화면에서는 탭이 고정 폭(2em)이라 이름 길이에 따라
# 숫자와 단위의 가로 위치가 줄마다 어긋난다. 이런 줄이 이어지면 테두리 없는 표로 바꿔, 열(숫자, 단위)이 가장 긴 왼쪽 항목 기준으로 세로로 맞게 한다.
_COL_SEP_RE = re.compile(r'<span class="kp-tab"></span>|(?<=\S)[ \u00a0]{5,}(?=\S)')
_P_PART_RE = re.compile(r'^<p class="(kp-p[^"]*)"(?: style="([^"]*)")?>(.*)</p>$', re.S)
_VOID_TAGS = {"br", "img", "hr"}
_UNIT_PAT = r"(?:[kmμµ]?[gL]|mL|μL|mol|mmol|mol/L|mg/mL|μg/mL|%|vol％|vol%|℃|ppm|cm|mm|nm|IU|단위)"
_NUM_RE = re.compile(r"^[\d.,]+(?:\s*[~∼\-–]\s*[\d.,]+)?$")  # 수치("0.5") 또는 범위("13.0 ~ 20.0")
_UNIT_RE = re.compile(rf"^{_UNIT_PAT}$")
_NUM_UNIT_GAP_RE = re.compile(rf"(\d)(?:[  ]|&nbsp;){{2,}}(?={_UNIT_PAT}(?![A-Za-z가-힣]))")  # "5.0  g" 처럼 수치와 단위 사이의 공백이 둘 이상


def _tags_balanced(frag):
    stack = []
    for m in re.finditer(r"<(/?)(\w+)[^>]*?(/?)>", frag):
        closing, name, selfclose = m.group(1), m.group(2).lower(), m.group(3)
        if name in _VOID_TAGS or selfclose:
            continue
        if closing:
            if not stack or stack.pop() != name:
                return False
        else:
            stack.append(name)
    return not stack


_LEAD_MK_RE = re.compile(r'^(<span class="kp-mk" style="min-width:([\d.]+)em">)(.*?</span>)', re.S)


def _column_row(part, lead_ok=False, mk_ok=False):
    """문단 HTML 한 줄이 "이름 <탭> 값 <탭> 단위" 같은 열 맞춤 줄이면 (왼쪽 여백 em, [칸 HTML ...]), 아니면 None.
    lead_ok: 줄이 탭으로 시작해도(첫 칸이 비어도) 열 맞춤 줄로 본다(제법 표의 첫 줄)."""
    m = _P_PART_RE.match(part)
    if not m:
        return None
    cls, style, inner = m.groups()
    lead_mk = ""
    if mk_ok:  # "㉮ 펩톤 <탭> 5.0 g" 처럼 번호 기호(㉮)가 앞에 붙은 줄: 기호는 떼어 두었다가 첫 칸 앞에 왼쪽으로 내어 달아(원래 문단처럼) 표에 넣는다
        mm = _LEAD_MK_RE.match(inner)
        if mm:
            lead_mk = f'{mm.group(1)[:-2]};margin-left:-{mm.group(2)}em">{mm.group(3)}'
            inner = inner[mm.end():]
    if {"kp-c", "kp-h", "kp-r", "kp-h2", "kp-h3"} & set(cls.split()) or "kp-mk" in inner:
        return None  # 가운데/오른쪽 정렬 줄, 제목, 번호 기호가 붙은 줄은 제외
    cells = _COL_SEP_RE.split(inner)
    # "고기엑스 <탭> 1.5 <탭> g   한천 <탭> 15.0 g" 처럼 앞 칸의 단위("g") 뒤에 공백 몇 개만 두고 다음 칸 이름("한천")을 이어 쓴 줄: 단위와 다음 칸을 나눠 다른 줄과 같은 4칸으로 맞춘다
    split_cells = []
    for c in cells:
        mu = re.match(rf"^([\d.,]+(?:[  ]|&nbsp;)*{_UNIT_PAT})(?![A-Za-z가-힣])(?:[  ]|&nbsp;){{2,}}(?=[가-힣A-Za-z])(.+)$", c, re.S)  # "1.5 g   한천"
        if mu:
            split_cells += [mu.group(1), mu.group(2)]
            continue
        mu = re.match(rf"^([가-힣A-Za-z\-]{{1,14}})(?:[  ]|&nbsp;){{2,}}([\d.,]+(?:[  ]|&nbsp;)*{_UNIT_PAT})(?:[  ]|&nbsp;)*$", c) if len(cells) >= 3 else None  # "효모엑스   3.0 g" (이름과 수치가 한 칸에 공백으로만 이어진 칸)
        if mu:
            split_cells += [mu.group(1), mu.group(2)]
            continue
        mu = re.match(rf"^({_UNIT_PAT})(?![A-Za-z가-힣])(?:[  ]|&nbsp;){{2,}}(?=[가-힣A-Za-z])(.+)$", c, re.S)  # 수치 칸 다음 칸이 "g   한천"
        if mu and split_cells and _NUM_RE.match(re.sub(r"<[^>]+>", "", html.unescape(split_cells[-1])).replace(" ", " ").strip()):
            split_cells += [mu.group(1), mu.group(2)]
        else:
            split_cells.append(c)
    cells = split_cells
    if len(cells) > 12 or not all(_tags_balanced(c) for c in cells):
        return None
    plain = [re.sub(r"<[^>]+>", "", html.unescape(c)).replace("\u00a0", " ").strip() for c in cells]
    # \ud0ed\uc744 \uba87 \ubc88 \ub20c\ub800\ub294\uc9c0\ub294 \uc55e \uae00\uc790 \uae38\uc774\uc5d0 \ub530\ub77c \ub2ec\ub77c\uc9c0\ubbc0\ub85c(\ud0ed \uc704\uce58\uc5d0 \ub9de\ucd94\ub824\uace0 \uae38\uc774\uc5d0 \ub530\ub77c 1~3\ubc88) \uc5f0\uc18d\ud55c \uad6c\ubd84(\ube48 \uce78)\uc740 \ud55c \uad6c\ubd84\uc73c\ub85c \ubcf4\uace0,
    # \uae00\uc774 \uc788\ub294 \uce78\ub9cc \ucc28\ub840\ub300\ub85c 1\uc5f4, 2\uc5f4, ... \ub85c \uc13c\ub2e4
    kept = [(c, p_) for c, p_ in zip(cells, plain) if p_]
    if len(kept) < 2 or (not plain[0] and not lead_ok) or len(kept) > 8:
        return None
    cells, plain = [c for c, _ in kept], [p_ for _, p_ in kept]
    # 수치와 단위는 별도 열로 떼지 않고 공백 하나만 두고 붙여 한 칸으로 쓴다("0.5", "g" -> "0.5 g", "5.0  g" -> "5.0 g")
    merged_cells, merged_plain = [], []
    for c, p_ in zip(cells, plain):
        c = _NUM_UNIT_GAP_RE.sub(lambda m: m.group(1) + " ", c)
        if merged_cells and _NUM_RE.match(merged_plain[-1]) and _UNIT_RE.match(p_):
            merged_cells[-1] = merged_cells[-1].rstrip() + " " + c.lstrip()
            merged_plain[-1] = merged_plain[-1] + " " + p_
        else:
            merged_cells.append(c)
            merged_plain.append(p_)
    cells, plain = merged_cells, merged_plain
    if len(cells) < 2:
        return None
    if len(plain[0]) > 70 or any(len(x) > 30 for x in plain[1:]):
        return None  # 긴 글은 열이 아니라 문장이다
    if any(re.search(r"다\.(\s|$)", x) for x in plain):
        return None  # 문장
    if len(plain[0]) >= 25 and re.match(r"[가-힣]", plain[1]) and len(plain[1]) >= 8:
        return None  # 긴 줄이 탭에서 끊겨 이어지는 글(줄바꿈 대신 쓴 탭)
    ml = re.search(r"margin-left:([\d.]+)em", style or "")
    if lead_mk:
        cells = [lead_mk + cells[0].lstrip()] + cells[1:]
    return (ml.group(1) if ml else "0"), cells


_RULE_PART_RE = re.compile(r'^<p class="kp-p[^"]*"[^>]*>\s*[─━―\-]{5,}\s*</p>$')  # 가로선만 있는 줄(제법 표의 "전체량" 위)
_RANGE_TAIL_RE = re.compile(r"^[~∼]\s*(?P<i>\d[\d,]*)(?P<f>\.\d+)?(?:[  ]*(?P<u>.+))?$")
_NUM_PARSE_RE = re.compile(r"^(?P<i>\d[\d,]*)(?P<f>\.\d+)?(?:[  ]*(?P<u>.+))?$")


def _aligned_rows_html(rows, recipe=False):
    """열 맞춤 표의 줄들(칸 HTML 목록)을 <tr> HTML 로 바꾼다. 수치가 든 열은 소수점이 세로로 맞게 "정수부(오른쪽 정렬) | 소수부(왼쪽 정렬) | 단위(왼쪽 정렬)" 세 칸으로
    나눈다. 그러면 소수점과 단위의 가로 위치가 모든 줄에서 같고, 수치와 단위 사이의 간격은 열 사이 여백이 정한다(공백 하나로 한정하지 않는다)."""
    real = [r for r in rows if r is not None]  # None 은 가로선 줄(제법 표)
    ncol = max(len(r) for r in real)
    numeric = []
    for k in range(ncol):
        vals = [r[k] for r in real if len(r) > k]
        ok = sum(1 for c in vals if "<" not in c and _NUM_PARSE_RE.match(html.unescape(c).replace(" ", " ").strip()))
        # 제법 표는 "적당량" 같은 글이 섞여도(절반 가까이 되어도) 수치가 하나라도 있으면 수치 열로 본다
        numeric.append(len(vals) >= 1 and ok >= 1 and (ok / len(vals) > 0.6 or (recipe and k == ncol - 1)))
    # 열마다 소수부가 있는 값이 있는지: 있으면 정수만 있는 값("30", "1000")의 끝자리를 소수부의 끝자리에 맞춘다(제법 표는 소수점 정렬 그대로)
    has_frac = []
    for k in range(ncol):
        found = False
        if numeric[k] and not recipe:
            for r in real:
                if len(r) > k and "<" not in r[k]:
                    mf = _NUM_PARSE_RE.match(html.unescape(r[k]).replace(" ", " ").strip())
                    if mf and mf.group("f") and not _RANGE_TAIL_RE.match(mf.group("u") or ""):
                        found = True
                        break
        has_frac.append(found)
    out = []
    span = sum(3 if num else 1 for num in numeric)
    for r in rows:
        if r is None:
            out.append(f'<tr class="rule"><td colspan="{span}"></td></tr>')
            continue
        tds = []
        notes = []
        for k, c in enumerate(r):
            # "7.2 g <br>(인산염 0.067 mol/L에 상당한다)": 수치·단위는 다른 줄과 같은 열에 놓고, 설명은 그 물질 바로 아래 줄로 내린다
            if numeric[k] and "<" in c:
                mb = re.match(r"^([^<]*?)\s*<br\s*/?>\s*(.+)$", c, re.S)
                if mb and _NUM_PARSE_RE.match(html.unescape(mb.group(1)).replace(" ", " ").strip()):
                    c = mb.group(1)
                    notes.append(mb.group(2).strip())
            m = None
            if numeric[k] and "<" not in c:
                m = _NUM_PARSE_RE.match(html.unescape(c).replace(" ", " ").strip())
            if numeric[k] and m:
                ip, fp, un = m.group("i"), m.group("f") or "", m.group("u") or ""
                # "13.0 ~ 20.0 g": 범위는 뒤 수치(20.0)와 단위(g)를 다른 줄의 수치·단위 자리에 맞추고, 앞 수치와 "~"는 정수부 칸 안에서 왼쪽으로 늘어놓는다
                mr = _RANGE_TAIL_RE.match(un)
                if mr:
                    ip = f"{ip}{fp} ~ {mr.group('i')}"
                    fp, un = mr.group("f") or "", mr.group("u") or ""
                if has_frac[k] and not fp and not mr:
                    tds.append(f'<td class="ni nint" colspan="2">{ip}</td><td class="nu">{html.escape(un, quote=False)}</td>')  # 정수만 있는 값: 정수부+소수부 두 칸에 걸쳐 오른쪽 끝(끝자리)에 맞춘다
                else:
                    tds.append(f'<td class="ni">{ip}</td><td class="nf">{fp}</td><td class="nu">{html.escape(un, quote=False)}</td>')
            elif numeric[k]:
                tds.append(f'<td colspan="3">{c}</td>')  # 수치 열 안의 글("적당량" 등)은 세 칸에 걸쳐 왼쪽에 놓는다
            else:
                tds.append(f"<td>{c}</td>")
        out.append("<tr>" + "".join(tds) + "</tr>")
        for note in notes:
            out.append(f'<tr class="tnote"><td>{note}</td></tr>')  # 이름 열의 칸 하나: 설명이 이름보다 길면 이름 열이 넓어져 수치·단위 열이 오른쪽으로 밀린다
    return "".join(out)


def _align_tab_columns(parts):
    """블록 HTML 조각 목록에서, 같은 왼쪽 여백으로 이어지는 열 맞춤 줄 둘 이상을 테두리 없는 표 하나로 바꾼다."""
    out, run = [], []

    def flush():
        nonlocal run
        if len(run) >= 2:
            ml = run[0][1][0]
            recipe = any(r[1][1] is None for r in run)
            cells_rows = [r[1][1] for r in run]
            if recipe:  # 제법 표는 "이름 | 값" 두 칸: 이름 안에 탭이 있으면("파라옥시벤조산에틸 또는 ⇥ 파라옥시벤조산메틸") 이름 한 칸으로 합친다
                cells_rows = [r if (r is None or len(r) <= 2) else [" ".join(c.strip() for c in r[:-1]), r[-1]] for r in cells_rows]
                # 이름 안의 줄바꿈("파라옥시벤조산에틸 또는 <br> 파라옥시벤조산메틸")도 없애 한 줄로 합친다
                cells_rows = [r if r is None else [re.sub(r"\s*<br\s*/?>\s*", " ", r[0])] + list(r[1:]) for r in cells_rows]
                # 넓은 화면에서는 한 줄이지만 좁은 화면(아이폰)에서는 "또는" 바로 뒤에서만 줄을 바꾼다(kp-or 는 좁은 화면에서만 보이는 줄바꿈)
                cells_rows = [r if r is None else [re.sub(r"\s+또는\s+", '&nbsp;또는<br class="kp-or"> ', r[0])] + list(r[1:]) for r in cells_rows]
            rows = _aligned_rows_html(cells_rows, recipe=recipe)
            cls = "kp-aligntbl kp-recipe" if recipe else "kp-aligntbl"
            out.append(f'<table class="{cls}"{f" style=margin-left:{ml}em" if ml != "0" else ""}>{rows}</table>')
        else:
            out.extend(r[0] for r in run)
        run = []

    # 제법 표: 가로선 줄(───)의 위쪽 줄들(첫 줄은 탭으로 시작하기도 한다)과 아래쪽 줄(전체량)은 가로선과 함께 표 하나로 묶는다
    lead_rows = [_column_row(p, lead_ok=True) if p.startswith("<p ") else None for p in parts]
    rule = [bool(_RULE_PART_RE.match(p)) for p in parts]
    recipe = set()
    for i, is_rule in enumerate(rule):
        if not is_rule or i == 0 or lead_rows[i - 1] is None:
            continue
        recipe.add(i)
        j = i - 1
        while j >= 0 and lead_rows[j] is not None:
            recipe.add(j)
            j -= 1
        k = i + 1
        while k < len(parts) and lead_rows[k] is not None:
            recipe.add(k)
            k += 1

    for idx, part in enumerate(parts):
        if idx in recipe:
            row = ((run[0][1][0] if run else "0"), None) if rule[idx] else lead_rows[idx]
        else:
            row = _column_row(part, mk_ok=True) if part.startswith("<p ") else None
        if row is not None and row[1] and isinstance(row[1][0], str) and row[1][0].startswith('<span class="kp-mk"'):
            flush()  # 번호 기호가 붙은 줄은 새 표의 첫 줄
        if row is None:
            flush()
            out.append(part)
            continue
        if run and run[0][1][0] != row[0] and not rule[idx]:
            flush()
        run.append((part, row))
    flush()
    return out


def _join_blocks_html(blocks, flat=False):
    parts = [block_html(b, heading=bool(b.get("hd")) if flat else False) for b in blocks]
    return "".join(_align_tab_columns(parts))


# 문단 안에서 개요 기호("1)", "가)", "(1)", "(가)")가 시작되는 자리: 공백/태그 바로 뒤, 기호 뒤에 공백·태그·끝이 오는 것만("가)(2)(나)" 같은 참조는 제외)
_OUTLINE_MARK_AT = re.compile(r"(?:(?<=[  >])|(?<=&nbsp;))(?=(?:\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))(?:[  ]|&nbsp;|<|$))")
_OUTLINE_FIRST = ("1)", "(1)", "가)", "(가)")  # 이어 쓴 개요는 첫 번호부터 시작한다


def _split_inline_outline(blocks):
    """한 줄에 이어 쓴 개요를 줄마다 나눈다: "원통평판법  (1) 배지  (가) 종층용 및 기층용한천배지" -> "원통평판법" / "(1) 배지" / "(가) 종층용 및 기층용한천배지",
    "겐타마이신황산염  1) 가) 원통평판법 (1) 배지 (가) 종층용…" -> "겐타마이신황산염" / "1)" / "가) 원통평판법" / "(1) 배지" / "(가) 종층용…".
    나눈 뒤에는 번호 계층(_apply_hierarchy)이 1) > 가) > (1) > (가) 순서로 들여쓴다. 문단 맨 앞의 짧은 이름(30자 이하) 뒤에서 처음 번호(1) 가) …)로 시작해
    짧은(30자 이하) 조각이 이어지는 만큼만 나누고, 긴 글이 나오면 그 뒤는 나누지 않는다. 기호가 둘 이상 이어진 문단에만 적용한다."""
    def txt(p):
        return _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", p))).strip()

    out = []
    for b in blocks:
        if b["k"] != "p" or b.get("al") == "c" or b.get("left", 0) > 0:
            out.append(b)
            continue
        h = b["html"]
        cuts = [m.start() for m in _OUTLINE_MARK_AT.finditer(h) if m.start() > 0]
        if not cuts:
            out.append(b)
            continue
        head = h[: cuts[0]]
        first_mark = re.match(r"\s*(\S+?)(?:\s|<|$)", re.sub(r"^(?:<[^>]+>)+", "", h[cuts[0]:]).replace("&nbsp;", " "))
        head_t = txt(head)
        # 앞 이름이 이미 번호로 시작하면("나) 표준곡선법  (1) 배지 …") 기호가 하나만 이어져도, 번호 없는 이름이면("원통평판법  (1) 배지  (가) …") 둘 이상 이어져야 나눈다
        head_marked = bool(re.match(r"(?:\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))", head_t))
        # 앞 이름은 글자뿐인 짧은 제목이어야 한다(숫자·괄호·쌍점이 든 문장 조각 "표준액 (1) 0.5 mL 및 …", "물·2-프로판올혼합액(1 : 1) …" 은 제외)
        head_body = re.sub(r"^(?:\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))\s*", "", head_t)
        if (
            not head_body or len(head_t) > 30 or not re.fullmatch(r"[가-힣A-Za-z·\- ]+", head_body) or re.search(r"[의은는을를에로]$", head_body)
            or not first_mark or first_mark.group(1) not in _OUTLINE_FIRST or not _tags_balanced(head)
            or re.match(r"\s*\S+?\s*(?:또는|및|과|와)\s", txt(h[cuts[0]:]) + " ")
            or len(cuts) < (1 if head_marked else 2)
            # 다른 시험법의 개요를 인용하는 글("다) 조작법 소화력시험법 중 전분소화력시험법 1) 전분당화력시험법에 따라 조작한다.")은 나누지 않는다
            or re.search(r"\s중(?:\s|$)|조작법|(?:시험법|측정법|시험)의(?:\s|$)", head_body)
            or re.search(r"(?:시험법|측정법)에 따(?:라|른다)", txt(h[cuts[0]:]))
        ):
            out.append(b)
            continue
        pieces, start = [head], cuts[0]

        def piece_ok(p):  # 가운데 조각: "(1) 배지", "가) 원통평판법", "1)" 처럼 기호 뒤에 글자뿐인 짧은 이름
            body = re.sub(r"^(?:\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))\s*", "", txt(p))
            return len(body) <= 20 and re.fullmatch(r"[가-힣A-Za-z·\- ]*", body) is not None and _tags_balanced(p)

        for i, c in enumerate(cuts):
            nxt = cuts[i + 1] if i + 1 < len(cuts) else len(h)
            if i + 1 < len(cuts) and piece_ok(h[c:nxt]):
                pieces.append(h[c:nxt])
                start = nxt
            else:
                break
        pieces.append(h[start:])
        # 기호만 있는 조각("1)")은 설명이 없으므로 다음 조각("가) 원통평판법")과 한 줄로 합친다 -> "1) 가) 원통평판법"
        merged = []
        for i, p in enumerate(pieces):
            if merged and i > 0 and re.fullmatch(r"\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\)", txt(merged[-1])) and len(merged) > 1:
                merged[-1] = merged[-1] + p
            else:
                merged.append(p)
        pieces = merged
        if len(pieces) < (2 if head_marked else 3) or not all(txt(p) for p in pieces) or not _tags_balanced(pieces[-1]):
            out.append(b)
            continue
        for i, p in enumerate(pieces):
            p = re.sub(r"^(?:[  ]|&nbsp;)+|(?:[  ]|&nbsp;)+$", "", p)
            t = txt(p)
            if i == 0:
                out.append(dict(b, html=p, plain=(b["lab"] + " " + t) if b.get("lab") else t))
            else:
                nb = dict(b, html=p, plain=t, lab=None)
                nb.pop("top", None)
                nb.pop("hd", None)
                out.append(nb)
    return out


def _split_html(h, cuts):
    """HTML 문자열 h 를 글자 위치 cuts 에서 자른다. 자르는 자리에 열려 있던 태그(<b> 등)는 앞 조각 끝에서 닫고 다음 조각 머리에서 다시 연다."""
    tags = list(re.finditer(r"<(/?)(\w+)[^>]*?(/?)>", h))
    opened, ti, pieces, start, prefix = [], 0, [], 0, ""
    for c in cuts:
        while ti < len(tags) and tags[ti].end() <= c:
            m = tags[ti]
            ti += 1
            name = m.group(2).lower()
            if name in _VOID_TAGS or m.group(3):
                continue
            if m.group(1):
                if opened:
                    opened.pop()
            else:
                opened.append((name, m.group(0)))
        pieces.append(prefix + h[start:c] + "".join("</%s>" % n for n, _t in reversed(opened)))
        prefix = "".join(t for _n, t in opened)
        start = c
    pieces.append(prefix + h[start:])
    return pieces


_MARK_REF_RE = re.compile(r"\s*(?:의|을|를|와|과|에|로|은|는|또는|및)(?:\s|$)")  # "1) 의 검액", "가) 또는 나)의 방법": 번호가 아니라 앞 항목을 가리키는 말
_MK_KIND_RE = re.compile(r"(\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))")
_MK_RANK = {"num)": 0, "kor)": 1, "(num)": 2, "(kor)": 3}


def _mk_kind(m):
    """개요 기호 글자("1)", "가)", "(1)", "(가)") -> 종류. 높은 단계일수록 숫자가 작다: 1) > 가) > (1) > (가)"""
    if m.startswith("("):
        return "(num)" if m[1].isdigit() else "(kor)"
    return "num)" if m[0].isdigit() else "kor)"


def _split_sub_marker(blocks):
    """상위 개요 줄에 이어 같은 줄에 바로 하위 개요가 나오면 하위 개요부터 줄을 바꾼다:
    "1) 전분당화력  가) 검액 이 약을 …" -> "1) 전분당화력" / "가) 검액 이 약을 …" (하위 개요는 들여쓰기된다).
    앞의 개요 줄은 번호 + 짧은 이름뿐이어야 하고, 이어지는 기호가 그보다 한 단계 아래의 첫 번호("1)" 뒤의 "가)", "가)" 뒤의 "(1)", "(1)" 뒤의 "(가)")일 때만 나눈다.
    다른 개요를 인용하는 글("다) 조작법 소화력시험법 중 전분소화력시험법  1) 전분당화력시험법에 따라 조작한다.")은 위 단계가 거꾸로라서 나누지 않는다."""

    def txt(p):
        return _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", p))).strip()

    out = []
    for b in blocks:
        cur = b
        while True:
            if cur["k"] != "p" or cur.get("al") == "c":
                out.append(cur)
                break
            h = cur["html"].replace("</b><b>", "")  # 굵은 글씨가 조각조각 이어진 "<b>(</b><b>1</b><b>) 원통</b>" 도 한 기호로 읽는다
            cuts = [m.start() for m in _OUTLINE_MARK_AT.finditer(h) if txt(h[: m.start()])]  # 앞에 글이 있는 기호만(문단 맨 앞의 번호 자체는 제외)
            if not cuts:
                out.append(cur)
                break
            head, rest = _split_html(h, [cuts[0]])  # 굵은 글씨 안에서 이어진 경우("<b>1) 전분당화력  가) 검액</b>")도 태그를 닫고 다시 열어 나눈다
            head_t, rest_t = txt(head), txt(rest)
            hm = re.match(_MK_KIND_RE.pattern + r"\s*", head_t)
            rm = _MK_KIND_RE.match(rest_t)
            if not (hm and rm and rm.group(0) in _OUTLINE_FIRST):
                out.append(cur)
                break
            head_body = head_t[hm.end() :]
            # 하위 기호는 상위 기호보다 낮은 단계이면서 첫 번호여야 하고, 앞 줄은 번호 + 짧은 이름뿐이다. "가) 또는 나)", "1) 의 검액" 같은 참조는 제외
            if (
                _MK_RANK[_mk_kind(rm.group(0))] <= _MK_RANK[_mk_kind(hm.group(1))]
                or not head_body
                or len(head_body) > 20  # 짧은 이름만("이다루비신은 다우노루비신의 유도체로서 (1) …" 같은 문장 속 나열은 제외)
                or re.search(r"[은는]\s", head_body + " ")
                or re.fullmatch(r"[가-힣A-Za-z0-9·\- ]+", head_body) is None
                or re.search(r"[의은는을를에로]$", head_body)
                or re.search(r"\s중(?:\s|$)|(?:시험법|측정법|시험)의(?:\s|$)", head_body)
                or _MARK_REF_RE.match(rest_t[rm.end() :])
            ):
                out.append(cur)
                break
            first = dict(cur, html=re.sub(r"(?:[  ]|&nbsp;)+$", "", head), plain=(cur["lab"] + " " + head_t) if cur.get("lab") else head_t)
            out.append(first)
            nxt = dict(cur, html=re.sub(r"^(?:[  ]|&nbsp;)+", "", rest), plain=rest_t, lab=None)
            nxt.pop("top", None)
            nxt.pop("hd", None)
            cur = nxt
    return out


_FIRST_ITEM_AT = re.compile(r"(?:(?<=[  >])|(?<=&nbsp;))(?=(?:1\)|\(1\)|가\)|\(가\))(?:[  ]|&nbsp;|<|$|[가-힣A-Za-z]))")
_SIBLING_MARK = {"1)": "2)", "(1)": "(2)", "가)": "나)", "(가)": "(나)"}  # 첫 번호 -> 바로 다음 번호


def _split_title_first_item(blocks):
    """제목 뒤에 첫 번호 항목을 이어 쓴 줄을 나눈다: "원통평판법  (1) 시험용균 Bacillus subtilis …" -> "원통평판법" / "(1) 시험용균 Bacillus subtilis …".
    바로 다음 문단이 같은 층의 다음 번호("(2) 배지 …")로 시작할 때만 나눈다(그 번호들과 한 묶음의 항목이기 때문).
    앞 이름은 글자뿐인 짧은(30자 이하) 제목이어야 하고, "표준액 (1) 및 표준액 (2)" 같은 참조는 나누지 않는다."""

    def txt(p):
        return _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", p))).strip()

    out = []
    for i, b in enumerate(blocks):
        nb = blocks[i + 1] if i + 1 < len(blocks) else None
        if b["k"] != "p" or b.get("al") == "c" or nb is None or nb["k"] != "p":
            out.append(b)
            continue
        h = b["html"].replace("</b><b>", "")
        cuts = [m.start() for m in _FIRST_ITEM_AT.finditer(h) if txt(h[: m.start()])]  # 기호 뒤 띄어쓰기가 빠진 "(1)배지"도 첫 항목으로 본다
        if not cuts:
            out.append(b)
            continue
        head, rest = _split_html(h, [cuts[0]])
        head_t, rest_t = txt(head), txt(rest)
        rm = _MK_KIND_RE.match(rest_t)
        sib = _SIBLING_MARK.get(rm.group(0)) if rm else None
        if (
            not sib
            or not head_t
            or len(head_t) > 30
            or re.fullmatch(r"[가-힣A-Za-z·\- ]+", head_t) is None
            or re.search(r"[의은는을를에로]$", head_t)
            or _MARK_REF_RE.match(rest_t[rm.end():])
            or not txt(rest_t[rm.end():])
            or not re.match(r"\s*" + re.escape(sib) + r"(?:\s|$|[가-힣A-Za-z<])", nb["plain"])
        ):
            out.append(b)
            continue
        out.append(dict(b, html=re.sub(r"(?:[  ]|&nbsp;)+$", "", head), plain=(b["lab"] + " " + head_t) if b.get("lab") else head_t))
        nxt = dict(b, html=re.sub(r"^(?:[  ]|&nbsp;)+", "", rest), plain=rest_t, lab=None)
        nxt.pop("top", None)
        nxt.pop("hd", None)
        out.append(nxt)
    return out


_OUTLINE_MK_TEXT = re.compile(r"(?:\d{1,2}\)|[가-하]\)|\(\d{1,2}\)|\([가-하]\))")
_MK_PARA_RE = re.compile(r'(<p class="kp-p[^"]*"[^>]*>)(<span class="kp-mk"[^>]*>)(.*?)(</span>)(.*?)(</p>)', re.S)
_LEAD_BOLD_RE = re.compile(r"^\s*<b>((?:(?!</b>).){1,60}?)</b>", re.S)


def _marker_bold(h):
    """개요 번호("1)", "가)", "(1)", "(가)") 글자의 굵기를 맞춘다: 번호 바로 뒤에 짧은(30자 이하) 머리글 용어가 굵게 나오면 번호도 굵게, 그런 용어가 없으면 번호는 보통 글자로.
    (원문은 번호만 굵거나 굵지 않게 섞어 써서 같은 개요 안에서도 들쭉날쭉했다.) 번호가 둘 겹친 줄과 "1.1." 같은 조항 번호는 건드리지 않는다."""

    def fix(m):
        pre, sp_open, inner, sp_close, rest, end = m.groups()
        mark = re.sub(r"<[^>]+>", "", inner).strip()
        if not _OUTLINE_MK_TEXT.fullmatch(mark) or rest.lstrip().startswith('<span class="kp-mk"'):
            return m.group(0)
        rest_n = re.sub(r"<b>\s*</b>", "", rest).replace("</b><b>", "")  # 굵은 글자가 빈 <b></b> 나 글자별 <b>로 쪼개져 있어도 한 용어로 본다("<b></b><b>유</b><b>리암피실린 </b>")
        tm = _LEAD_BOLD_RE.match(rest_n)
        term = bool(tm) and 0 < len(re.sub(r"<[^>]+>", "", tm.group(1)).strip()) <= 30
        plain_inner = re.sub(r"</?b>", "", inner)
        if re.search(r"<(?!/?b>)", plain_inner):
            return m.group(0)  # 번호 칸 안에 다른 태그가 있으면 그대로
        return pre + sp_open + ("<b>" + plain_inner + "</b>" if term else plain_inner) + sp_close + rest + end

    return _MK_PARA_RE.sub(fix, h)


_BOLD_MK_RE = re.compile(r"^\s*<b>(\d{1,2})(?:</b>\s*<b>)?\)")
_PLAIN_MK_RE = re.compile(r"^(\s*)(\d{1,2})\)(?=\s|<|&nbsp;|[가-힣])")


def _bold_sibling_markers(blocks):
    """굵은 번호("1)", "2)")로 이어지던 항목 사이에서 다음 번호("3)")만 굵지 않게 쓰인 경우(원문 서식 누락) 같은 항목 번호이므로 굵게 한다."""
    out, last, last_pos = [], None, None
    for b in blocks:
        if b["k"] == "p" and b.get("al") != "c":
            h = b["html"]
            m = _BOLD_MK_RE.match(h)
            if m:
                last, last_pos = int(m.group(1)), (b.get("left", 0), b.get("ind", 0))
            else:
                m = _PLAIN_MK_RE.match(h)
                # 앞 굵은 번호와 원문 들여쓰기가 같을 때만(같은 층의 형제 항목)
                if m and last is not None and int(m.group(2)) == last + 1 and (b.get("left", 0), b.get("ind", 0)) == last_pos:
                    b = dict(b, html=m.group(1) + "<b>" + m.group(2) + ")</b>" + h[m.end():])
                    last = int(m.group(2))
        out.append(b)
    return out


_GENTA_SUB_RE = re.compile(r"(겐타마이신 ?C)(1a?|2a?)(?=[ ,.)·]|등|및|<|$)")
_AMOUNT_RE = re.compile(r"^\d[\d.,]*(?:\s*[∼~\-]\s*\d[\d.,]*)?\s*(?:g|mL|mg|μg|L)$")


def _recipe_table_html(h):
    """배지 구성표(펩톤 6.0 g | 포도당 1.0 g 처럼 "이름 | 양 | 이름 | 양"이 이어진 테두리 없는 표)를 내용 폭에 맞춰 왼쪽에 붙인다.
    이름과 양 사이는 좁게, 앞 양과 다음 이름 사이는 넓게 둔다. 해당하는 표가 아니면 None."""
    if "kp-th" in h or "<table" not in h:
        return None
    rows = re.findall(r"<tr>(.*?)</tr>", h, flags=re.S)
    if len(rows) < 2:
        return None
    parsed = []
    for r in rows:
        cells = re.findall(r"<td([^>]*)>(.*?)</td>", r, flags=re.S)
        texts = [_WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", c[1]))).strip() for c in cells]
        if len(cells) != 4:
            return None
        if not (_AMOUNT_RE.match(texts[1]) and _AMOUNT_RE.match(texts[3]) and texts[0] and texts[2] and not _AMOUNT_RE.match(texts[0]) and not _AMOUNT_RE.match(texts[2])):
            return None
        parsed.append(cells)
    out = []
    for cells in parsed:
        tds = []
        for i, (attrs, inner) in enumerate(cells):
            attrs = re.sub(r'\s*colspan="\d+"', "", attrs)
            extra = "white-space:nowrap;" + ("padding-left:2.6em;" if i == 2 else "padding-left:0;" if i == 0 else "")
            attrs = re.sub(r'style="', 'style="' + extra, attrs, count=1) if 'style="' in attrs else attrs + ' style="%s"' % extra
            tds.append("<td%s>%s</td>" % (attrs, inner))
        out.append("<tr>" + "".join(tds) + "</tr>")
    return '<table class="kp-tbl" style="width:auto;margin-left:0">' + "".join(out) + "</table>"


def _indent_recipe_tables(blocks):
    """배지 구성표를 바로 앞 번호 항목("(가) 종층용 및 기층용한천배지")의 본문 위치에 맞춰 들여 놓는다."""
    out = []
    for i, b in enumerate(blocks):
        if b["k"] == "tbl" and i > 0 and blocks[i - 1]["k"] == "p" and blocks[i - 1].get("hi"):
            tbl = _recipe_table_html(b["html"])
            if tbl:
                hi = blocks[i - 1]["hi"]
                ml = hi[0] * _HI_STEP + hi[1] + (hi[3] if len(hi) > 3 else 0.0)
                b = dict(b, html='<div class="kp-tblwrap" style="margin-left:%.2fem">%s</div>' % (ml, tbl))
        out.append(b)
    return out


_COND_PARENTS = ("조작조건", "시스템적합성")  # 아래에 "검출기 : …" 같은 조건 줄이 딸리는 소제목
_COND_ITEM_RE = re.compile(r"^(?![^:：;；]*다[ )]*[:：;；])[^:：;；.。]{1,24}?[:：;；]\s*\S")  # "검출기 : …", "검출기：…"(공백 없음), "검출의 확인 ; …", "주사범위(회절각 2θ) : …"(괄호·그리스 문자가 든 이름)
_COND_STEP = _HI_STEP * 0.5  # 조작조건/시스템적합성 아래 조건 줄의 한 층 들여쓰기 폭(em): 번호 개요 한 층(_HI_STEP)의 절반


def _indent_condition_items(blocks):
    """"조작조건", "시스템적합성" 소제목 바로 아래의 "검출기 : …", "칼 럼 : …", "시스템의 성능 : …" 같은 조건 줄들을 한 층 안쪽으로 들여 쓴다.
    조건 줄이 아닌 문단(표, 그림, 다른 문단)이 나오면 거기서 끝난다."""
    out = []
    parent = None
    just = False  # 방금 소제목이 나왔다(바로 아래 첫 줄이 인용 문장이면 조건 줄처럼 들여 쓴다)
    for b in blocks:
        if b["k"] == "p" and b.get("al") != "c":
            plain = b["plain"]
            if b.get("lab") and plain.startswith(b["lab"]):
                plain = plain[len(b["lab"]):]
            key = _WS_RE.sub("", plain)
            if key in _COND_PARENTS:
                hi = b.get("hi")
                parent = (hi[0], hi[1]) if hi else (None, 0.0)  # 시스템적합성도 조작조건과 같은 층(소제목 모두 같은 위치), 그 아래 조건 줄만 한 층 안쪽
                just = True
                out.append(b)
                continue
            txt_ = _WS_RE.sub(" ", plain).strip()
            if parent is not None and not b.get("lab") and (_COND_ITEM_RE.match(txt_) or (just and not (b.get("hi") and b["hi"][2]))):  # 소제목 바로 아래 첫 줄은 번호 항목이 아니면 조건 줄이다("검출기, 칼럼 … 은 정량법의 조작조건에 따른다.", "X-선관 : …")
                just = False
                d, w = parent
                out.append(dict(b, hi=(0, _COND_STEP, False)) if d is None else dict(b, hi=(d, w + _COND_STEP, False)))
                continue
        elif b["k"] != "p":
            out.append(b)  # 표·그림은 조건 줄 묶음을 끊지 않는다(이동상 A 표 뒤의 "이동상 B", "유량"도 같은 조건 줄)
            continue
        parent = None
        just = False
        out.append(b)
    return out


_FIRST_P_RE = re.compile(r'^<p class="(kp-p[^"]*)"(?: style="([^"]*)")?>(.*?)</p>', re.S)
_LEAD_WS_RE = re.compile(r'^((?:<(?!span class="kp-tab")[^>]+>)*)(?:<span class="kp-tab"></span>|[\s　 ]+|&nbsp;)')


def _unindent_first_line(body):
    """항목명 버튼 바로 아래 첫 줄은 들여쓰지 않는다. 원문은 첫 문단 앞에 공백/탭을 넣거나 작은 왼쪽 여백·첫 줄 들여쓰기를 줬는데(성상 "  이 약은 ..."),
    화면에서는 첫 줄만 안쪽에서 시작해 보인다. 앞 공백·탭과 양(+)의 첫 줄 들여쓰기/왼쪽 여백(번호·내어쓰기 문단이 아닌 경우)을 없앤다."""
    m = _FIRST_P_RE.match(body)
    if not m:
        return body
    cls, style, inner = m.groups()
    if "kp-c" in cls.split() or "kp-r" in cls.split():
        return body
    new = inner
    while True:
        nxt = _LEAD_WS_RE.sub(r"\1", new, count=1)
        if nxt == new:
            break
        new = nxt
    st = style or ""
    if "kp-mk" not in new[:200] and "text-indent:-" not in st:
        st = re.sub(r"(?:^|;)(?:margin-left|padding-left):[\d.]+em", "", st)
        st = re.sub(r"(?:^|;)text-indent:[\d.]+em", "", st).lstrip(";")
    if new == inner and st == (style or ""):
        return body
    return f'<p class="{cls}"' + (f' style="{st}"' if st else "") + f">{new}</p>" + body[m.end():]


_IMG_NOTE_RE = re.compile(r'(<p class="kp-p kp-c"[^>]*>)(<img [^>]*>(?:[^<]{0,6}<img [^>]*>)*)\s*</p><p class="kp-p kp-c"[^>]*>(및\s*[^<]{1,30}?(?:이성질체|이성체|에피머))\s*</p>')  # 구조식이 둘("A 와 B")이어도 둘째 구조식 오른쪽에 붙는다


def _sections_html(blocks):
    """의약품각조 본문: 항목명 앞 글(별명/분자식/정의)은 머리 상자에, 이후는 항목명별 접고 펴는 구간으로."""
    blocks = _split_title_first_item(_split_sub_marker(_split_inline_outline(blocks)))
    head, secs = [], []
    for b in blocks:
        if b["k"] == "p" and b.get("lab"):
            secs.append([b["lab"], [b]])
        elif secs:
            secs[-1][1].append(b)
        else:
            head.append(b)
    out = []
    head = _center_figures_captions(head)
    if head:
        # 구조식 그림과 정의문("이 약은 ...") 사이의 줄들(별명, 분자식, 화학명, CAS 번호)은 가운데 정렬한다
        first_def = next((k for k, b in enumerate(head) if b["k"] == "p" and _is_definition_block(b)), None)
        # 정의문("이 약은 ...")부터는 첫 줄 들여쓰기(원문의 앞 공백)를 없애 모든 줄이 왼쪽 끝에서 시작한다
        if first_def is not None:
            head = [
                dict(b, al="c") if (k < first_def and b["k"] == "p")
                else (dict(b, ind=0, left=0) if (k >= first_def and b["k"] == "p") else b)
                for k, b in enumerate(head)
            ]
        elif any(b["k"] == "p" and "<img" in b["html"] for b in head):
            # 정의문이 없고 구조식 그림이 있는 머리 글(콜레스테롤·프로필렌글리콜 등 첨가제): 그림 아래 분자식·화학명 줄도 가운데 정렬한다
            head = [dict(b, al="c") if (b["k"] == "p" and len(re.findall(r"[가-힣]", b["plain"])) < 30) else b for b in head]  # 한글 설명 문장(아목시실린·클라불란산칼륨의 정의문)은 그대로
        head = _substituent_tables(_join_name_lines(head))  # 화학명 줄 이어 붙이기, 구조식 아래 R1 R2 R3 치환기 표
        head_html = "".join(block_html(b) for b in head)
        # 한글에 걸린 기울임은 원문 서식 오류이므로 없앤다(히드록시프로필셀룰로오스: "<i>이 약은 부분적으로 </i>"). 영문 학명·"O-2" 등과 CAS 번호의 기울임은 그대로 둔다
        head_html = re.sub(r"<i>([^<]*[가-힣][^<]*)</i>", r"\1", head_html)
        head_html = head_html.replace("<i>[</i>", "[")
        # 구조식 바로 아래의 "및 거울상이성질체" 줄은 구조식 오른쪽 가운데에 붙인다
        head_html = _IMG_NOTE_RE.sub(r'\1<span class="kp-imgwrap">\2<span class="kp-imgnote">\3</span></span></p>', head_html, count=1)
        out.append('<div class="definition kp-definition">' + head_html + "</div>")
    for lab, bs in secs:
        bs = [b for b in bs if not b.get("hoist")]
        if lab == "엔도톡신" and bs and bs[0]["k"] == "p":
            # 엔도톡신 설명문은 첫 줄을 들여 쓰지 않는다(항목명 바로 뒤의 탭 글자가 들여쓰기로 보이던 것을 뺀다: 무균시험 설명문과 같게)
            bs[0] = dict(bs[0], html=re.sub(r'^\s*(?:<span class="kp-tab"></span>\s*)+', "", bs[0]["html"]))
        bs = [dict(b, html=_GENTA_SUB_RE.sub(r"\1<sub>\2</sub>", b["html"])) if b["k"] == "p" and "겐타마이신" in b["html"] else b for b in bs]  # 겐타마이신C1 -> C(아래첨자 1)
        bs = [dict(b, html=b["html"].replace("프랄릴기", "프탈릴기"), plain=b.get("plain", "").replace("프랄릴기", "프탈릴기")) if b["k"] == "p" and "프랄릴기" in b["html"] else b for b in bs]  # 원문 오타(히프로멜로오스프탈레이트 정량법): 프랄릴기 -> 프탈릴기
        bs = _bold_calc_heads(_join_calc_title(bs))
        bs = _bold_sibling_markers(bs)
        body = _join_blocks_html(_legend_blocks(_space_formula_lines(_indent_condition_items(_indent_recipe_tables(_apply_hierarchy(_merge_formula_lines(_substituent_tables(_center_figures_captions(bs))), allow_left=True))))))
        body = _unindent_first_line(body)
        out.append(
            f'<div class="section"><div class="section-header"><div class="label">{html.escape(lab)}</div>'
            f'<span class="toggle-icon">−</span></div><div class="section-content">{body}</div></div>'
        )
    return "".join(out)


def _split_heading_marker(blocks):
    """굵은 상위 항목 이름 바로 뒤에 같은 줄로 하위 번호 항목("1) 제 1 액 ...")이 이어진 문단을 둘로 나눈다: "시 험 액 ⇥ 1) 제 1 액 염화나트륨 ..." ->
    "시 험 액" / "1) 제 1 액 염화나트륨 ...". 번호 항목은 나눈 뒤에 번호 계층(들여쓰기) 규칙을 그대로 받는다."""
    def has_marker(text):
        return any(rx.match(text) for _k, rx, _w in _HI_KINDS)

    out = []
    for b in blocks:
        if b["k"] != "p" or b.get("lab") or b.get("al") == "c" or b.get("nosplit"):
            out.append(b)
            continue
        m = re.match(r'^\s*(<b>(.*?)</b>)((?:<span class="kp-tab"></span>|[\s\u00a0]|&nbsp;)*)(.*)$', b["html"], re.S)
        if m:
            title = _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", m.group(2)))).strip()
            rest_html = m.group(4)
            rest_plain = _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", rest_html))).strip()
            if (
                title and re.search(r"[가-힣A-Za-z]", title) and len(title) <= 25 and not has_marker(title)
                and rest_plain and has_marker(rest_plain) and _tags_balanced(rest_html)
            ):
                out.append(dict(b, html=m.group(1), plain=title))
                nb = dict(b, html=rest_html, plain=rest_plain)
                nb.pop("top", None)
                out.append(nb)
                continue
        out.append(b)
    return out


def _mark_top_gaps(blocks, explicit=False):
    """일반시험법 항목 안의 최상위 항목 바로 위에 빈 줄 한 줄을 넣도록 표시한다(항목 맨 처음 문단은 제외).
    최상위 항목: 상위 항목 이름을 지정한 항목(_TOP_HEADINGS)은 지정한 이름들만, 지정하지 않은 항목은 소제목(hd)과 굵은 글씨로 시작하는 번호 없는
    바깥 문단("조 작 법", "시 험 액", "장치" ...)."""
    out, seen = [], False
    for b in blocks:
        top = False
        if b["k"] == "p" and b.get("al") != "c" and not b.get("lab"):
            if b.get("top") or b.get("sub_head") == 1:
                top = True
            elif not explicit:
                if b.get("hd"):
                    top = True
                elif b.get("hi") is None and b.get("left", 0) <= 0:
                    m = re.match(r"^\s*<b>(.*?)</b>", b["html"], re.S)
                    if m:
                        lead = _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))).strip()
                        top = bool(lead) and len(lead) <= 25 and bool(re.search(r"[가-힣A-Za-z]", lead)) and not any(rx.match(lead) for _k, rx, _w in _HI_KINDS)
        if top and seen:
            b = dict(b, gap_top=True)
        if b["k"] in ("p", "tbl", "fig"):
            seen = True
        out.append(b)
    return out


_TERM_GAP = "&nbsp;" * 3  # 용어(굵은 글씨)와 설명문 사이의 공백 세 개


def _term_gap(h):
    """이미 앞부분이 굵게 적힌 용어 단락(굵은 글씨 바로 뒤에 공백이 있는 것)의 용어-설명 사이 공백을 다섯 개로. 공백이 없거나 굵은 글씨가 전부이면 그대로."""
    m = re.match(r"^(\s*(?:<b>.*?</b>)+)[ \u00a0]+(?=\S)", h, re.S)
    return m.group(1) + _TERM_GAP + h[m.end():] if m else h


def _split_open_tags(frag):
    """frag 끝에 열려 있는 태그를 닫는 글자열과 다시 여는 글자열. 태그 짝이 맞지 않으면 (None, None)."""
    stack = []
    for m in re.finditer(r"<(/?)(\w+)([^>]*?)(/?)>", frag):
        closing, name, attrs, selfclose = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        if name in _VOID_TAGS or selfclose:
            continue
        if closing:
            if not stack or stack.pop()[0] != name:
                return None, None
        else:
            stack.append((name, "<" + m.group(2) + attrs + ">"))
    return "".join("</%s>" % n for n, _o in reversed(stack)), "".join(o for _n, o in stack)


def _bold_term(h):
    """단락 HTML 맨 앞에서 공백 둘 이상으로 갈라지는 앞부분("가용성전분시액, 0.5 %  가용성전분을 ...")을 굵게 감싼 HTML. 앞부분이 없거나 너무 길거나(100자 넘음),
    쉼표 따위로 끝나(목록의 한 항목) 용어가 아니거나, 태그 짝이 맞지 않으면 None. 공백 둘 뒤에 바로 태그(<i> 등)가 오는 경우와, 공백만 굵게 쓴 경우도 찾는다."""
    h = re.sub(r"<b>([  ]+)</b>", lambda m: m.group(1), h)  # 공백만 굵게 쓴 것("용어<b>  </b>설명")은 그냥 공백으로
    text_len = 0
    for m in re.finditer(r"<[^>]+>|[^<]+", h):
        tok = m.group(0)
        if tok.startswith("<"):
            continue
        mm = re.search(r"(?<=\S)[  ]{2,}(?=\S|$)", tok)
        if mm is None and text_len > 0:
            mm = re.match(r"[ \u00a0]{2,}(?=\S|$)", tok)  # 앞 태그(</sub> 등) 바로 뒤에서 시작하는 공백 둘
        if mm:
            cut = m.start() + mm.start()
            front, rest = h[:cut], h[cut:]
            plain_front = html.unescape(re.sub(r"<[^>]+>", "", front)).strip()
            if not re.sub(r"<[^>]+>", "", rest).strip("  "):
                return None  # 뒤에 설명이 없다
            if 1 <= len(plain_front) <= 100 and plain_front[-1] not in ",;、" and "<b>" not in front:
                close, reopen = _split_open_tags(front)
                if close is None:
                    return None
                out = "<b>" + front + close + "</b>" + _TERM_GAP + reopen + rest.lstrip(" " + chr(0xa0))
                return re.sub(r"<(i|sub|sup)></" + chr(92) + "1>", "", out)  # 공백만 들어 있던 태그는 지운다
            return None
        text_len += len(tok)
        if text_len > 140:
            return None
    return None


_RELATED_INDENT_EM = 1.0  # 용어에 딸린 단락의 들여쓰기(맨 앞 공백 두 개). 용어 단락의 내어쓰기(이어지는 줄의 들여쓰기)도 같은 크기로 한다


_FORMULA_RE = re.compile(r"(?:[A-Z][a-z]?\d*|\d+|[()\[\]\u00b7.+\-,])+")  # 원소기호/화학식: Ag, NaCl, H2NC6H4N(C2H5)2\u00b7H2SO4\u00b7H2O


def _bold_formula(h):
    """단락(앞 공백 둘 이상으로 들여 쓴 줄) 맨 앞이 "원소기호 또는 화학식 + 공백 둘 + 설명"이면, 처음 나오는 공백 둘(맨 앞 공백은 이미 빠져 있다)을 용어와 설명의
    구분점으로 보고 화학식을 굵게 한 HTML. 아니면 None."""
    nh = _bold_term(h)
    if not nh:
        return None
    m = re.match(r"^<b>(.*?)</b>", nh, re.S)
    front = html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip() if m else ""
    if front and _FORMULA_RE.fullmatch(front) and re.search(r"[A-Z]", front):
        return nh
    return None


def _bold_name_formula(h):
    """"용어 + 공백 하나 + 화학식" 모양의 단락("파라톨루엔설폰클로라미드나트륨삼수화물 C7H7ClNNaO2S·3H2O", "인산테트라부틸암모늄 (C4H9)4NH2PO4 흰색의 가루로 ...")의
    용어를 굵게 한 HTML. 공백 둘이 없어 _bold_term이 못 찾는 경우다. 앞부분은 한글이 있는 한 단어(또는 화학식 전체가 뒤따르는 짧은 이름), 뒷부분은 화학식(뒤에 설명이
    이어져도 된다)일 때만. 아니면 None."""
    for m in re.finditer(r"(?<=\S)[ \u00a0](?=\S)", h):
        front, rest = h[:m.start()], h[m.end():]
        if "<" in front and not _tags_balanced(front):
            continue
        plain_rest = html.unescape(re.sub(r"<[^>]+>", "", rest)).strip()
        plain_front = html.unescape(re.sub(r"<[^>]+>", "", front)).strip()
        if not (re.search(r"[가-힣]", plain_front) and len(plain_front) <= 100 and "<b>" not in front
                and "=" not in plain_front and not plain_front[0].isdigit()):
            continue
        if _FORMULA_RE.fullmatch(plain_rest) and re.search(r"[A-Z]", plain_rest):
            return "<b>" + front + "</b>" + _TERM_GAP + rest
        if re.match(r"[\[〔](의약품각조|최순품|용량분석용|시약)", plain_rest):
            return "<b>" + front + "</b>" + _TERM_GAP + rest  # "이름 [의약품각조, 제 2 부]"
        # 화학식 뒤에 설명이 바로 이어지는 줄: "이름 화학식 설명 ..."
        mm = re.match(r"(\S+) (?=[가-힣])", plain_rest)
        mb = None if mm else re.match(r"(\S+)(?= \[)", plain_rest)  # 화학식 뒤에 [최순품] 따위가 오는 줄
        if mm and _FORMULA_RE.fullmatch(mm.group(1)) and re.search(r"[A-Z]", mm.group(1)) and re.search(r"[0-9()]", mm.group(1)) and " " not in plain_front:
            k = _formula_end(rest, len(mm.group(1)))
            if k is not None:
                return "<b>" + front + "</b>" + _TERM_GAP + rest[:k] + _TERM_GAP + rest[k:].lstrip(" \u00a0")
        if mb and _FORMULA_RE.fullmatch(mb.group(1)) and re.search(r"[A-Z]", mb.group(1)) and " " not in plain_front:
            return "<b>" + front + "</b>" + _TERM_GAP + rest
    return None


_REAGENT_NAME_RE = re.compile(
    r"(?:[^\s,\d]+ ){0,3}?[^\s,]*?(?:시액|완충액|용액|[가-힣]{2,}액)(?:\([^)]*\))?"  # 이름: 아세트산염완충액, 아이코노겐 (Eikonogene) 시액
    r"(?:, (?:pH [\d.]+|[\d.]+ ?(?:mol/L|mmol/L|mg/mL|g/L|%|vol%)|[가-힣]+용))*"  # 뒤에 붙는 조건: , pH 4.7  , 0.1 mol/L  , 전분소화력시험용
    r"(?=\s|$)"
)


def _bold_reagent_name(h):
    """원문에 용어와 설명 사이에 공백이 하나뿐인 시약·시액 줄("아세트산염완충액, pH 3.9 묽은아세트산 60 mL에 ...")에서, "...시액/완충액/용액"(뒤에 ", pH 3.9",
    ", 0.1 mol/L" 따위 조건이 붙어도 됨)까지를 용어로 보아 굵게 한 HTML. 아니면 None."""
    vis = html.unescape(re.sub(r"<[^>]+>", "", h)).replace(chr(0xa0), " ")
    m = _REAGENT_NAME_RE.match(vis.lstrip())
    if not m or len(m.group(0)) > 70:
        return None
    k = _formula_end(h, len(m.group(0)))
    if k is None or html.unescape(re.sub(r"<[^>]+>", "", h[:k])).replace(chr(0xa0), " ").strip() != m.group(0):
        return None
    rest = h[k:]
    if rest.strip() and not rest[0] in " " + chr(0xa0):
        return None
    return "<b>" + h[:k] + "</b>" + (_TERM_GAP + rest.lstrip(" " + chr(0xa0)) if rest.strip() else "")


def _bold_first_gap(h):
    """다른 규칙으로 용어를 찾지 못한 줄: 처음 나오는 공백 둘(없으면 처음 나오는 공백 하나) 앞을 용어로 보아 굵게 한 HTML. 쉼표로 끝나도 된다. 공백이 없으면 None."""
    for pat in (r"(?<=\S)[ \u00a0]{2,}(?=\S|$)", r"(?<=\S)[ \u00a0](?=\S|$)"):
        for m in re.finditer(r"<[^>]+>|[^<]+", h):
            tok = m.group(0)
            if tok.startswith("<"):
                continue
            mm = re.search(pat, tok)
            if mm is None and m.start() > 0 and re.match(r"[ \u00a0]+(?=\S|$)", tok) and re.sub(r"<[^>]+>", "", h[:m.start()]).strip():
                mm = re.match(r"[ \u00a0]{2,}(?=\S|$)" if "{2,}" in pat else r"[ \u00a0](?=\S|$)", tok)
            if mm is None:
                continue
            cut = m.start() + mm.start()
            front, rest = h[:cut], h[cut:]
            plain_front = html.unescape(re.sub(r"<[^>]+>", "", front)).strip()
            if not re.sub(r"<[^>]+>", "", rest).strip(" \u00a0") or not (1 <= len(plain_front) <= 100) or "<b>" in front:
                break
            close, reopen = _split_open_tags(front)
            if close is None:
                break
            out = "<b>" + front + close + "</b>" + _TERM_GAP + reopen + rest.lstrip(" \u00a0")
            return re.sub(r"<(i|sub|sup)></" + chr(92) + "1>", "", out)
    return None


def _formula_end(h, nchars):
    """HTML h 맨 앞에서 보이는 글자 nchars개가 끝나는 자리(태그는 글자로 세지 않는다). 태그 안에서 끝나면 None."""
    seen = 0
    for m in re.finditer(r"<[^>]+>|[^<]", h):
        tok = m.group(0)
        if tok.startswith("<"):
            continue
        seen += 1
        if seen == nchars:
            e = m.end()
            c = re.match(r"(?:</[^>]+>)+", h[e:])  # 바로 뒤의 닫는 태그(</sub> 등)까지
            if c:
                e += c.end()
            return e if _tags_balanced(h[:e]) else None
    return None



def _is_indented(b):
    """앞 용어 단락의 글자 시작 위치보다 들어가 시작하는 단락인가: 맨 앞에 공백이 둘 이상 있거나, 왼쪽 여백이 있거나, 첫 줄 들여쓰기(양수)가 있다."""
    return b.get("lead", 0) >= 2 or b.get("left", 0) >= 500 or b.get("ind", 0) > 0


def _style_terms(blocks):
    """일반시험법 92-x(표준품, 시약·시액, 용량분석용표준액 ...)의 용어 단락. 용어 단락은 용어(굵은 글씨, 또는 공백 둘 앞의 앞부분)로 시작하며 맨 왼쪽에서 시작한다.
    그 아래에서 용어 글자의 시작 위치보다 들어가 시작하는 단락(맨 앞 공백 둘 이상, 들여쓰기, 왼쪽 여백)은 앞 용어와 관련된 단락이다("  융점 : 180 ℃" 등).
    용어 단락과 그에 관련된 단락들을 한 묶음으로 보아, 용어를 굵게 하고 묶음의 위아래에 간격을 둔다. 설명 없이 용어만 적힌 줄(끝이 공백 둘)은 바로 다음
    줄이 들여 쓴 줄이면 용어 단락으로 본다. 들여 쓴 줄이 "화학식 + 공백 둘 + 설명"이면 그 공백 둘이 용어(화학식)와 설명의 구분점이다."""
    out = []
    in_group = False
    for n, b in enumerate(blocks):
        term = None
        if b["k"] == "p" and b.get("al") != "c" and not b.get("lab") and not _is_indented(b):
            if re.match(r"\s*<b>", b["html"]):
                term = dict(b, html=_term_gap(b["html"]), term_top=True)  # 원문이 이미 앞부분을 굵게 쓴 용어 단락("조    제", "표    정" ...)
            else:
                nh = _bold_term(b["html"])
                if nh:
                    term = dict(b, html=nh, term_top=True)
                elif _bold_name_formula(b["html"]) or (b.get("ind", 0) < 0 and _bold_reagent_name(b["html"])):
                    term = dict(b, html=_bold_name_formula(b["html"]) or _bold_reagent_name(b["html"]), term_top=True)  # "용어 화학식"(공백 하나)만 있는 줄
                elif (
                    b.get("ind", 0) < 0 and not any(rx.match(b["plain"].strip()) for _k, rx, _w in _HI_KINDS)
                    and not re.match(r"\d+\)", b["plain"].strip()) and not b["plain"].strip()[0].isdigit() and " : " not in b["plain"][:40]
                    and not (n + 1 < len(blocks) and (blocks[n + 1]["k"] == "tbl" or (blocks[n + 1]["k"] == "p" and (_is_indented(blocks[n + 1]) or blocks[n + 1].get("lead", 0) >= 1))))
                    and _bold_first_gap(b["html"]) and not re.match(r"[:：]", re.sub(r"<[^>]+>", "", _bold_first_gap(b["html"]).split("</b>", 1)[1]).replace("&nbsp;", "").strip())
                ):
                    term = dict(b, html=_bold_first_gap(b["html"]), term_top=True)  # 그 밖의 내어쓰기 단락: 처음 나오는 공백 둘(없으면 공백 하나)까지가 용어
                else:
                    nxt = blocks[n + 1] if n + 1 < len(blocks) else None
                    plain_h = html.unescape(re.sub(r"<[^>]+>", "", b["html"]))
                    if (
                        nxt is not None and ((nxt["k"] == "p" and (_is_indented(nxt) or nxt.get("lead", 0) >= 1)) or nxt["k"] == "tbl")
                        and (re.search(r"\S[ \u00a0]+$", plain_h) or (b.get("lead", 0) == 0 and len(plain_h.strip()) <= 40 and plain_h.strip()[-1] not in ".다:)")) and 1 <= len(plain_h.strip()) <= 100 and _tags_balanced(b["html"])
                    ):
                        term = dict(b, html="<b>" + b["html"].rstrip(" \u00a0") + "</b>", term_top=True)  # 용어만 있는 줄
        if term is not None:
            if in_group:
                _close_term_group(out)
            term["hi"] = None  # 번호 계층(_apply_hierarchy)이 앞 번호 항목의 내용으로 잘못 붙인 깊은 들여쓰기는 쓰지 않는다
            if term.get("ind", 0) < 0:
                term["term_hang"] = _RELATED_INDENT_EM  # 내어쓰기: 첫 줄은 왼쪽 끝, 이어지는 줄은 딸린 단락과 같은 들여쓰기 위치
            out.append(term)
            in_group = True
        elif in_group and b["k"] == "p" and (_is_indented(b) or b.get("lead", 0) >= 1):
            # 앞 용어와 관련된(들어간) 단락: 같은 묶음. 원문처럼 들여 쓰고(맨 앞 공백 개수만큼), 앞 줄과의 간격은 좁힌다
            if out and out[-1]["k"] == "p":
                out[-1] = dict(out[-1], term_tight=True)
            lead = b.get("lead", 0)
            rel = dict(b, term_ind=min(max(lead, 2), 6) * (_RELATED_INDENT_EM / 2)) if lead >= 2 else dict(b)
            rel["hi"] = None
            if rel.get("ind", 0) < 0 and not any(rx.match(rel["plain"].strip()) for _k, rx, _w in _HI_KINDS):
                rel["ind"] = 0  # "0.1mol/L ..." 따위를 번호 기호로 오인해 깊게 내어쓰지 않는다
            fh = _bold_formula(rel["html"])
            if fh:
                rel["html"] = fh  # "  화학식  설명": 화학식이 용어, 공백 둘이 용어와 설명의 구분점
            out.append(rel)  # 딸린 단락은 첫 줄도 이어지는 줄도 같은 들여쓰기(내어쓰기 없음)
        elif b["k"] == "p" and b.get("al") == "c" and out and _is_bold_title(b):
            # 가운데 정렬한 굵은 제목("0.1 mol/L 과염소산" ...): 앞 묶음을 닫고, 제목 위에 빈 줄 한 줄
            if in_group:
                _close_term_group(out)
            in_group = False
            out.append(dict(b, gap_top=True, fm_top=False, fm_bot=False, fs_bot=False))  # 제목 아래에는 빈 줄을 두지 않는다(앞 계산식 때문에 붙은 아래 간격도 뺀다)
        elif in_group and (b["k"] != "p" or b.get("al") == "c"):
            out.append(b)  # 묶음 안의 계산식(가운데 줄)·표·그림은 묶음을 끊지 않는다. 그 뒤에 들여 쓴 줄이 이어지면 같은 묶음
        else:
            if in_group:
                _close_term_group(out)
            in_group = False
            out.append(b)
    if in_group:
        _close_term_group(out)
    return out


def _is_bold_title(b):
    """전체가 굵은 글씨인 짧은 단락(가운데 정렬 제목)."""
    h = b["html"].strip()
    if not (h.startswith("<b>") and h.endswith("</b>")) or len(b["plain"].strip()) > 80:
        return False
    rest = re.sub(r"<b>.*?</b>", "", h, flags=re.S)  # 굵은 글씨가 여러 조각(<b>..</b><b>..</b>)으로 나뉘어 있어도 전체가 굵으면 제목
    return not re.sub(r"<[^>]+>|&nbsp;|\s", "", rest)


def _close_term_group(out):
    """용어 묶음의 마지막 본문 단락(뒤의 계산식·표·그림은 건너뛴다) 아래에 묶음 간격을 준다."""
    for n in range(len(out) - 1, -1, -1):
        if out[n]["k"] == "p" and out[n].get("al") != "c":
            out[n] = dict(out[n], term_bot=True)
            return


_SYM_LINE_RE = re.compile(r"^\s*((?:<i>[^<]*</i>(?:<sub>[^<]*</sub>)?)+)[  ]*:[  ]*(?=\S)")


def _hang_symbol_lines(bs):
    """일반시험법 92-3(용량분석용표준액) 전용 정리.
    1) 용어 줄(조제 및 표정, 조제, 표정 ...)의 내어쓰기를 없앤다.
    2) "M : 표준액조제에 ..." 처럼 기호(기울임 글자) + " : " + 설명인 줄은, 이어지는 줄을 설명이 시작하는 위치에 맞춘다(같은 묶음은 같은 위치).
    3) 그 밖의 들여 쓴 일반 문단("1000 mL 중 ... 함유한다." 등)은 왼쪽 끝에서 시작한다."""
    out = []
    for b in bs:
        if b["k"] != "p" or b.get("al") == "c":
            out.append(b)
            continue
        if b.get("term_hang"):
            out.append(dict(b, term_hang=0))
            continue
        m = _SYM_LINE_RE.match(b["html"]) if (b.get("left", 0) > 0 or b.get("ind", 0) > 0) and b.get("hi") is None and not b.get("term_hang") else None
        if m and len(re.sub(r"<[^>]+>", "", m.group(1)).strip()) <= 6:
            sym = m.group(1)
            w = 0.58 + 0.3  # 콜론 + 공백, 기호와 설명 사이 간격
            for ch in html.unescape(re.sub(r"<[^>]+>", "", sym)).strip():  # 기호 글자의 대략적인 폭(em)
                w += 0.72 if ch.isupper() else 0.82 if ch in "mw" else 0.4 if ch.isdigit() else 0.5
            out.append(dict(b, sym=(sym, b["html"][m.end():], w)))
            continue
        hi = b.get("hi")
        if hi is not None and not hi[2] and not b.get("term_ind"):
            b = dict(b, hi=None, left=0, ind=0)  # 번호 항목 바로 뒤에 붙은 기호 없는 문단("1000 mL 중 ... 함유한다.")은 들여 쓰지 않는다
        elif b.get("left", 0) > 0 and hi is None and not b.get("term_ind") and b.get("ind", 0) >= 0 and not _MARK_RE.match(b["plain"].strip()):
            b = dict(b, left=0)
        out.append(b)
    # 기호 줄 묶음(바로 이어진 줄들)은 가장 넓은 기호 폭에 맞춘다
    res, i = [], 0
    while i < len(out):
        if out[i].get("sym"):
            j = i
            while j < len(out) and out[j].get("sym"):
                j += 1
            w = max(x["sym"][2] for x in out[i:j])
            for x in out[i:j]:
                sym, rest, _w = x["sym"]
                nb = dict(x, html=f'<span class="kp-mk" style="min-width:{w:.2f}em">{sym.rstrip()} :</span>{rest}', hang_sym=w)
                nb.pop("sym")
                res.append(nb)
            i = j
        else:
            res.append(out[i])
            i += 1
    return res


def _flat_html(blocks, top_gaps=False, explicit_tops=False, terms=False, no_first_indent=False, hang_to_text=False, no_indent=False):
    blocks = _split_heading_marker(blocks)
    if not terms and not no_indent:
        blocks = _split_title_first_item(_split_sub_marker(blocks))  # 제목 뒤에 이어 쓴 첫 항목 "(1) …"도 줄을 바꾼다. 상위 개요 줄에 이어 쓴 하위 개요("1) 예비시험 가) 라이세이트…")는 줄을 바꾼다(의약품각조와 같은 규칙)
    # 일반시험법/일반정보 등 본문도 의약품각조와 같이 수식줄을 한 줄로 합치고, 계산식 덩어리의 위아래에 빈 줄 한 줄씩 띄운다
    bs = _legend_blocks(_space_formula_lines(_apply_hierarchy(_merge_formula_lines(_center_figures_captions(blocks)))))
    if terms:
        bs = _style_terms(bs)
    if top_gaps and not terms:  # 92-x(표준품, 시약·시액 ...)는 용어 묶음 간격(_style_terms)을 쓰고, 최상위 항목 빈 줄은 쓰지 않는다
        bs = _mark_top_gaps(bs, explicit_tops)
    if no_indent:
        # 모든 들여쓰기(왼쪽 여백, 첫 줄 들여쓰기, 내어쓰기, 용어 묶음의 안쪽 여백)를 없앤다
        bs = [dict(b, left=0, ind=0, term_ind=0, hi=None, **({"term_hang": 0} if b.get("term_hang") is not None else {})) if b["k"] == "p" else b for b in bs]
    if hang_to_text:
        # 번호·기호가 있는 줄의 이어지는 줄은 기호 뒤 본문이 시작하는 위치에 맞춘다(기호 칸 폭만큼만 내어쓴다)
        bs = [dict(b, hang_text=True) if b["k"] == "p" else b for b in bs]
        bs = _hang_symbol_lines(bs)
    if no_first_indent:
        # 일반시험법: 원문이 문단 첫 줄을 들여 쓴 곳(첫 줄 들여쓰기 > 0)도 모두 왼쪽 끝에서 시작한다(내어쓰기·번호 계층·왼쪽 여백은 그대로)
        bs = [dict(b, ind=0) if (b["k"] == "p" and b.get("ind", 0) > 0) else b for b in bs]
    return _join_blocks_html(bs, flat=True)


# ---- 항목 나누기 ------------------------------------------------------------------------------
def _split_ko_en(text):
    """"정제 Tablets" -> ("정제", "Tablets"). 영문이 따로 없으면 영문은 빈 문자열."""
    text = _WS_RE.sub(" ", text).strip()
    m = re.match(r"^(.*?[가-힣\)\]])\s+([A-Za-z][^가-힣]*)$", text)
    if m:
        return m.group(1).strip(), m.group(2).strip()
    return text, ""


def _new_entry(docno, ko, en="", no="", group="", part=""):
    return {"doc": docno, "no": no, "ko": ko, "en": en, "group": group, "part": part, "blocks": []}


def _split_drug_names(names):
    """제목 줄들 -> (한글명, 영문명). 한글이 있는 첫 줄이 한글명, 나머지 한글 없는 줄을 이어 영문명."""
    ko = next((n for n in names if _HANGUL_RE.search(n)), "")
    rest = [n for n in names if n is not ko and not _HANGUL_RE.search(n) and _LATIN_RE.search(n)]
    return _WS_RE.sub(" ", ko).strip(), _WS_RE.sub(" ", " ".join(rest)).strip()


def _segment_drugs(docno, blocks, part):
    entries, cur = [], None
    group = "의약품"
    i, n = 0, len(blocks)
    while i < n:
        b = blocks[i]
        sty = b.get("sty", "")
        if sty in _NAME_STYLES:
            start, j, names = i, i, []
            while j < n and blocks[j].get("sty", "") in _NAME_STYLES:
                if blocks[j]["plain"].strip():
                    names.append(blocks[j]["plain"].strip())
                j += 1
            i = j
            if not names:
                continue
            # 한글이 없는 제목 스타일 줄이 아직 항목명(성상 ...)이 나오기 전의 품목 머리에 끼어 있으면(예: 화학명 줄에 제목 스타일이 잘못
            # 붙은 경우) 새 품목이 아니라 앞 품목의 머리 글이다.
            if cur is not None and not any(_HANGUL_RE.search(x) for x in names) and not any(b.get("lab") for b in cur["blocks"]):
                if not cur["en"]:  # 한글 제목만 있던 품목의 영문 제목 줄이 떨어져 있는 경우
                    cur["en"] = _WS_RE.sub(" ", " ".join(names)).strip()
                else:
                    cur["blocks"].extend(blocks[start:j])
                continue
            ko, en = _split_drug_names(names)
            if not ko and cur is not None:
                # 한글 제목이 다른 스타일로 앞 항목 끝에 붙어 있는 경우: 짧은 한글 줄을 가져온다
                for k in range(len(cur["blocks"]) - 1, max(-1, len(cur["blocks"]) - 4), -1):
                    cb = cur["blocks"][k]
                    pl = cb["plain"].strip()
                    if cb["k"] == "p" and not cb.get("lab") and 0 < len(pl) < 40 and _HANGUL_RE.search(pl) and "다." not in pl and not _LATIN_RE.search(pl[:1]):
                        ko = pl
                        del cur["blocks"][k:]
                        break
            if not ko:
                ko = en
            if not en and ko != en and j < n:
                # 영문 제목이 제목 스타일이 아닌 큰 글자 줄("바탕글", "본문")로 바로 다음에 오는 경우
                nb = blocks[j]
                pl = nb["plain"].strip()
                if nb["k"] == "p" and nb.get("vs", 0) >= 1100 and pl and len(pl) < 120 and _LATIN_RE.search(pl) and not _HANGUL_RE.search(pl):
                    en = _WS_RE.sub(" ", pl)
                    i = j + 1
            cur = _new_entry(docno, ko, en, group=group, part=part)
            entries.append(cur)
            continue
        if sty == "* 큰제목":
            # 분류 이름은 번호까지 그대로 둔다("2) 생물학적제제 등"): 목록의 품목 이름 아래 줄에 이 분류가 나온다
            title = _WS_RE.sub(" ", b["plain"]).strip()
            if title and docno == 4:
                group = title
                cur = None
            i += 1
            continue
        # 제목 스타일이 "바탕글"/"의약품명"(별표 없음)/"항목"/"머리말" 등으로 달라 위에서 못 알아본 새 품목: 앞 품목의 항목명(성상, 저장법 ...)이
        # 이미 나온 뒤에, 큰 글자(1050~1300)의 가운데 정렬 한글 제목 한 줄 + 바로 다음 같은 모양의 영문 제목 한 줄이 오면 새 품목이다.
        # (수식 줄은 글자가 더 크고 "=" 가 있어 걸리지 않는다.)
        if cur is not None and i + 1 < n and _is_title_pair(blocks[i], blocks[i + 1]) and any(x.get("lab") for x in cur["blocks"]):
            ko, en = _WS_RE.sub(" ", b["plain"]).strip(), _WS_RE.sub(" ", blocks[i + 1]["plain"]).strip()
            cur = _new_entry(docno, ko, en, group=group, part=part)
            entries.append(cur)
            i += 2
            continue
        if cur is not None:
            cur["blocks"].append(b)
        i += 1
    return entries


def _is_title_pair(b, nb):
    """큰 글자(1050~1300) 가운데 정렬 한글 제목 줄(b) + 바로 다음 같은 모양의 영문 제목 줄(nb)인가."""
    def big_center(x):
        return x["k"] == "p" and 1050 <= x.get("vs", 0) < 1300 and x.get("al") == "c" and not x.get("lab")
    if not (big_center(b) and big_center(nb)):
        return False
    ko, en = b["plain"].strip(), nb["plain"].strip()
    return (
        bool(ko) and bool(en) and len(ko) < 80 and len(en) < 160
        and bool(_HANGUL_RE.search(ko)) and not _LATIN_RE.match(ko[:1]) and "=" not in ko
        and bool(_LATIN_RE.search(en)) and not _HANGUL_RE.search(en) and "=" not in en
    )


def _segment_numbered(docno, blocks, start_after_style=None, min_vs=1050):
    """"N. 이름"(N=1,2,3...) 순서대로 나오는 큰 글자 제목으로 항목을 나눈다."""
    entries, cur = [], None
    started = start_after_style is None
    exp = 1
    for b in blocks:
        if not started:
            if b.get("sty") == start_after_style:
                started = True
            continue
        pl = b["plain"].strip()
        if b["k"] == "p" and b.get("vs", 0) >= min_vs and len(pl) < 160:
            m = re.match(rf"^{exp}\.\s*(\S.*)$", pl)
            if m:
                ko, en = _split_ko_en(m.group(1))
                cur = _new_entry(docno, ko, en, no=str(exp))
                entries.append(cur)
                exp += 1
                continue
        if cur is not None:
            cur["blocks"].append(b)
    return entries


def _split_reagent_entry(entries):
    """일반시험법 마지막 항목 "92. 표준품, 시약·시액, ..."(전체의 절반이 넘는 긴 항목)을 1)~8) 하위 항목으로 나눈다.
    앞머리 목록("1) 표준품 ... 8) 멸균법 및 무균조작법")의 이름대로 뒤쪽 본문의 같은 제목 문단을 찾아 자른다. 못 찾으면 그대로 둔다."""
    if not entries or entries[-1]["no"] != "92":
        return
    big = entries[-1]
    bs = big["blocks"]
    names = []
    for b in bs:
        m = re.match(r"^(\d)\)\s*(\S.*)$", b["plain"].strip())
        if b["k"] == "p" and b.get("sty") == "항목" and m and int(m.group(1)) == len(names) + 1 and len(b["plain"]) < 60:
            names.append(_WS_RE.sub(" ", m.group(2)).strip())
    if len(names) < 3:
        return
    squash = lambda s: _WS_RE.sub("", s)
    cuts, pos = [], 0
    for k, name in enumerate(names, 1):
        want = f"{k}){squash(name)}"
        hit = next((i for i in range(pos, len(bs)) if bs[i]["k"] == "p" and bs[i].get("sty") != "항목" and squash(bs[i]["plain"]) == want), None)
        if hit is None:
            return
        cuts.append(hit)
        pos = hit + 1
    group = "92. 표준품, 시약·시액 등"
    subs = []
    for k, (name, start) in enumerate(zip(names, cuts)):
        end = cuts[k + 1] if k + 1 < len(cuts) else len(bs)
        e = _new_entry(big["doc"], name, no=f"92-{k + 1}", group=group)
        e["blocks"] = bs[start + 1 : end]
        subs.append(e)
    big["blocks"] = bs[: cuts[0]]
    big["ko"] = "표준품, 시약·시액 등 (개요)"
    big["group"] = group
    entries.extend(subs)


def _segment_general(docno, blocks):
    """통칙: "1. 일반사항" 같은 번호 제목(짧은 줄)으로 나눈다."""
    entries, cur = [], None
    started = False
    exp = 1
    for b in blocks:
        if not started:
            if b.get("sty") == "* 큰제목":
                started = True
            continue
        pl = b["plain"].strip()
        if b["k"] == "p" and len(pl) < 40:
            m = re.match(rf"^{exp}\.\s*(\S.*)$", pl)
            if m:
                cur = _new_entry(docno, _WS_RE.sub(" ", m.group(1)).strip(), no=str(exp))
                entries.append(cur)
                exp += 1
                continue
        if cur is not None:
            cur["blocks"].append(b)
    return entries


def _segment_preparations(docno, blocks):
    """제제총칙: Ⅰ.(일반사항)과 "1."~"11."(투여 경로)마다 한 항목. 투여 경로 아래의 제형("1.1. 정제" 등)은 따로 항목으로 나누지 않고 그 투여 경로
    항목의 본문 안에 소제목(h2)으로 넣는다. 내용이 없는 "Ⅱ. 제제 각조"(제목뿐)는 항목으로 두지 않는다."""
    entries, cur = [], None
    group = ""
    l1_no = ""
    for b in blocks:
        sty = b.get("sty", "")
        pl = b["plain"].strip()
        if b["k"] == "p" and pl:
            # 제형 제목("2.1. 구강용 정제")은 문단 스타일이 제각각이라(* 제제_1.1, * 제제_1.1.1, * 제제_가., 바탕글) 스타일이 아니라 글 꼴로 알아본다:
            # 지금 투여 경로 묶음 번호(l1_no)로 시작하고, 번호 뒤에 한글 제목이 오는 짧은 줄. (3단계 번호 "1.6.1."은 번호 뒤에 숫자가 와서 걸리지 않는다.)
            m2 = re.match(r"^(\d{1,2})\.(\d{1,2})\.\s*([가-힣].{0,70})$", pl)
            kind = None
            if sty == "* 제제_Ⅰ.":
                kind = "roman"
            elif sty == "* 제제_1.":
                kind = "l1"
            elif m2 and len(pl) < 90 and m2.group(1) == l1_no:
                kind = "l2"
            if kind == "l2" and cur is not None:
                cur["blocks"].append(dict(b, hd=True, h2=True))  # 제형 제목은 투여 경로 항목 안의 소제목
                continue
            if kind in ("roman", "l1"):
                if kind == "roman":
                    m = re.match(r"^([ⅠⅡⅢⅣⅤ]+)\.\s*(.*)$", pl)
                    no, name = (m.group(1), m.group(2)) if m else ("", pl)
                    l1_no = ""
                else:
                    m = re.match(r"^(\d{1,2})\.\s*(.*)$", pl)
                    no, name = (m.group(1), m.group(2)) if m else ("", pl)
                    l1_no = no
                ko, en = _split_ko_en(name)
                cur = _new_entry(docno, ko, en, no=no, group=group)
                entries.append(cur)
                continue
        if b["k"] == "p" and len(pl) < 90 and re.match(r"^\d{1,2}\.\d{1,2}\.\d{1,2}\.\s*[가-힣]", pl):
            # "1.1.1. 트로키제" 같은 3단계 제목줄: 왼쪽 정렬 소제목(원문에서 가운데 정렬이거나 들여써 있어도)
            b = dict(b, hd=True, h3=True, al="l", left=0, ind=0)
        if cur is not None:
            cur["blocks"].append(b)
    return entries  # 내용이 없는 "Ⅱ. 제제 각조"도 목록에는 남긴다(parse_doc 이 nolink 로 표시해 화면에서 누를 수 없는 줄로 보인다)


# ---- 문서 하나 읽기 -------------------------------------------------------------------------------
# "항목명" 문자 스타일 없이 굵은 글씨(직접 서식)로만 쓰여 어휘 학습에서 빠지지만 시험항목 버튼으로 보여야 하는 항목명(간유의 아니시딘가)
_EXTRA_LABEL_WORDS = {"아니시딘가", "참고"}


def _label_regex(z, secs, header):
    """문서에서 "항목명" 문자 스타일이 붙은 글자(성상, 확인시험, 저장법 ...)를 세어, 서식이 빠진 문단에서도 그 단어로
    시작하면 항목으로 알아보는 정규식을 만든다. 글자 사이 공백("성    상")은 건너뛰고, 뒤에는 공백 두 칸 이상/탭/끝/번호("1)")가 와야 한다."""
    counts = collections.Counter()
    for sec in secs:
        with z.open(sec) as fh:
            for ev, el in ET.iterparse(fh, events=("end",)):
                if el.tag == HP + "t" and el.get("charStyleIDRef"):
                    nm = header.style_name(el.get("charStyleIDRef")).lstrip("* ").strip()
                    if nm == "항목명":
                        txt = _WS_RE.sub("", "".join(el.itertext()))
                        txt = re.sub(r"\d{1,2}\)?$", "", txt)
                        if 2 <= len(txt) <= 14:
                            counts[txt] += 1
                el.clear() if el.tag in (HP + "t", HP + "run") else None
    words = sorted(set(w for w, c in counts.items() if c >= 2 and not re.match(r"\d", w)) | _EXTRA_LABEL_WORDS, key=len, reverse=True)
    if not words:
        return None, set()
    alt = "|".join(r"\s*".join(re.escape(ch) for ch in w) for w in words)
    return re.compile(rf"^(?:({alt}))(?=\s{{2,}}|\t|\s*$|\d{{1,2}}\))"), set(words)



def _manifest(z):
    out = {}
    try:
        root = ET.fromstring(z.read("Contents/content.hpf"))
    except (KeyError, ET.ParseError):
        return out
    for it in root.iter():
        if _local(it.tag) == "item" and it.get("id") and it.get("href", "").startswith("BinData/"):
            ext = it.get("href").rsplit(".", 1)[-1].lower()
            if ext == "ole":  # 그림(메타파일)이 들어 있는 OLE 개체만 "ole", 빈 개체는 "ole0"(그리지 않는다)
                try:
                    import kp_ole

                    ext = "ole" if kp_ole.presentation_metafile(z.read(it.get("href"))) else "ole0"
                except Exception:  # noqa: BLE001
                    ext = "ole0"
            out[it.get("id")] = ext
    return out


# 번호 없이 굵은 글씨로만 적힌 상위 항목이 바로 앞 "N)" 번호 항목의 내용으로 잘못 들어가(들여쓰기가 깊어져) 하위 항목처럼 보이는 일반시험법 항목:
# 항목별로 상위 항목 이름을 지정하면 그 문단은 맨 바깥(깊이 0)에 놓이고, 그 아래 번호 계층은 새로 시작한다.
# 장치 그림과 범례(표 칸 안의 그림, 범례 줄)를 가운데 정렬해 보일 일반시험법 항목: 항목 본문 전체를 kp-center-figs 로 감싼다(CSS 가 그림과 범례 덩어리를 가운데에 둔다).
_CENTER_FIGURE_ENTRIES = {(5, "암모늄시험법")}

_TOP_HEADINGS = {
    (5, "무균시험법"): [
        "미생물오염에 대한 예방조치", "배지와 배양온도", "배지의 적합성", "측정법의 적합성시험", "검체의 무균시험", "관찰과 결과의 판정",
        "무균시험 적합이 요구되는 주사제, 안연고제, 점안제 및 다른 비주사제에 대한 시험 적용",
    ],
    (5, "생약시험법"): ["검체 채취", "분석용 검체 조제", "현미경 시험", "순도시험"],
    (5, "소화력시험법"): ["전분소화력시험법", "단백소화력시험법", "지방소화력시험법"],
    (5, "금속(원소)불순물시험법"): ["검체의 전처리", "시험법", "시험법의 밸리데이션 요건", "용어"],  # 원문에서 "시 험 법"처럼 글자 사이를 띄운 것도 공백을 뺀 이름으로 맞춘다
    (5, "미생물한도시험법"): ["Ⅰ.", "Ⅱ.", "Ⅲ. 비무균 의약품의 미생물학적 품질 특성"],  # "Ⅰ. 비무균제품의 미생물학적시험 : 생균수시험", "Ⅱ. ... : 특정미생물시험", "Ⅲ. 비무균 의약품의 미생물학적 품질 특성" (굵은 글씨가 "Ⅰ. " 와 제목으로 나뉘어 있어 앞 조각으로 알아본다)
    (6, "효소 결합 면역흡착 분석법(ELISA)"): ["분석법 개발 및 밸리데이션 계획"],  # 일반정보 43: 9. 절차 아래에 들어가 있던 굵은 제목을 최상위로
    (6, "유세포 분석법"): ["작동원리, 방법, 품질 및 표준화", "세포 시료 및 세포치료제의 유세포분석 적용", "유세포 분석법 문제 해결"],
    (6, "면역 블롯 분석법"): ["분석법 선정", "시험법 개발", "절차", "면역 블롯법의 데이터 분석", "시험법 밸리데이션"],
    (6, "등전점 전기영동법"): ["기타 특정 변경", "주의", "시약·시액"],
    (6, "당단백질의 당사슬분석법"): ["서론", "당단백질 생물의약품에서 당사슬분석과 분석법 선택", "당사슬분석법", "자료의 평가와 분석", "표준품", "분석법 개발 시 고려사항", "용어"],
    (5, "비점측정법 및 증류시험법"): ["제 1 법 규정온도의 범위가 5 ℃ 미만일 때", "제 2 법 규정온도의 범위가 5 ℃ 이상일 때"],  # "제 2 법 ..." 이 앞 "2) 조작법" 문단 아래로 들어가 들여쓰기가 되던 것을 제 1 법처럼 맨 왼쪽에
    (5, "산소플라스크연소법"): ["장치", "검액 및 공시험액의 조제법", "정량조작법"],  # "정량조작법" 이 앞 "2) 연소법" 아래로 들어가 들여쓰기가 되던 것을 "장치", "검액 및 공시험액의 조제법"처럼 맨 왼쪽에 놓고 그 아래 "1) 염소 또는 브롬 ..." 번호를 새로 센다
    (5, "수분측정법 (칼피셔법)"): ["용량적정법", "전량적정법"],  # 전량적정법이 "나) 역적정" 아래로 들어가 있던 것을 용량적정법과 같은 최상위로(하위 단계는 _fix_kf_entry)
    (5, "아미노산시험법"): ["시액"],  # "2. 정량법" 아래 번호 항목 뒤에 나와 안쪽으로 들어가 있던 "시액"을 "1. 확인시험", "2. 정량법"과 같은 최상위로(그 아래 "1) ~ 6)"은 한 층 안쪽)
    (5, "알코올수측정법"): ["제 1 법 증류법", "제 2 법 기체크로마토그래프법"],  # "제 2 법" 이 "3) 조작법 라) 기타 물질" 아래로 들어가 있던 것을 "제 1 법"과 같은 최상위로(그 아래 "1) ~ 3)", "가. / 나."는 한 층 안쪽)
    (5, "무기질시험법"): ["시액"],  # "1. 확인시험", "2. 정량법"과 같은 맨 바깥 항목(원문은 13) 크롬 아래의 안쪽 여백으로 적혀 있다)
    (5, "총단백질정량법"): ["자외선 흡광도법", "로리법", "브래드포드법", "비신코닌산법(BCA법)", "뷰렛법"],  # 방법 이름이 "조작법"과 같은 층의 굵은 글씨로 들어가 있던 것을 최상위로(그 아래 조작법·검액·계산법은 한 층 안쪽)
    (5, "플라스틱제의약품용기시험법"): [
        "회화시험", "용출물시험", "미립자시험", "투명성시험", "수증기투과성시험", "누설시험", "세포독성시험", "플라스틱제수성주사제용기",
    ],  # "1) ~ 5)" 번호 항목 뒤에 나온 시험 이름들이 번호 항목 안으로 들어가 있던 것을 최상위로(그 아래 번호·소제목은 한 층 안쪽)
}

# 최상위 항목을 지정하되 "소제목/굵은 바깥 문단은 모두 최상위" 규칙(_mark_top_gaps 의 기본 규칙)은 그대로 둘 항목(_TOP_HEADINGS 에 넣으면 지정한 항목만 최상위가 된다)
_TOP_EXTRA = {
    (5, "점안제의 불용성미립자시험법"): ["장치", "시약", "조작법", "판정"],  # 번호 항목("1) ~ 3)") 뒤의 "시약", "조작법", "판정"이 번호 항목의 하위로 들어가 있던 것을 "장치"와 같은 최상위로
    (5, "주사제의 불용성미립자시험법"): ["제 2 법 현미경입자계수법"],  # "제 1 법 광차폐입자계수법"과 같은 최상위로
    (5, "직장 및 질에 적용하는 고형제제의 붕해시험법"): ["판정"],  # "조 작 법" 아래 "1) 2)" 뒤에 나온 "판정"
}
# 번호 없는 짧은 굵은 글씨로 시작하는 문단은 모두 최상위로 볼 항목(정성반응: 이온/원소 이름 "과산화물", "나트륨염" ... 아래에 "1) 2) 3)" 시험이 달린다)
_TOP_BOLD_ALL = {(5, "정성반응")}
# 상위 항목 아래 번호 항목 뒤에 나오는 번호 없는 굵은 소제목("광산란", "계산법" ...)을 번호 항목의 본문 위치가 아니라 "조작법"과 같은 한 층 안쪽 위치에 놓을 항목
_NEST_SUB_BOLD = {(5, "총단백질정량법")}
# 지정한 상위 항목 이름이 문단 전체(뒤에 설명이 이어지지 않는 줄)일 때만 최상위로 볼 항목(같은 이름의 하위 항목 "세포독성시험  세포부유액을 ..."이 따로 있다)
_TOP_ALONE = {(5, "플라스틱제의약품용기시험법")}
# 번호가 붙은 최상위 항목("1. 함량균일성시험"): 앞에 나온 "(1) ~ (4)" 때문에 한 층 안쪽으로 들어가던 것을 맨 바깥으로
_TOP_NUM = {(5, "제제균일성시험법"): ["함량균일성시험", "질량편차시험", "판정기준"]}


# 상위 항목 아래의 번호 항목("1)" ...)을 맨 바깥이 아니라 한 층 안쪽에 놓을 항목(다른 최상위 항목 "1. 확인시험" 아래와 같은 모양)
_NEST_UNDER_TOP = {(5, "무기질시험법"), (5, "아미노산시험법"), (5, "알코올수측정법")}
# 상위 항목 아래의 번호 항목뿐 아니라 번호 없는 항목("검액의 조제", "조작법" ...)도 한 층 안쪽에 놓을 항목(소화력시험법: 전분/단백/지방소화력시험법 아래)
_NEST_INDENT_UNDER_TOP = {(5, "소화력시험법"), (5, "수분측정법 (칼피셔법)"), (5, "총단백질정량법"), (5, "플라스틱제의약품용기시험법")}


_NO_FIRST_INDENT = {(6, "유세포 분석법"), (6, "등전점 전기영동법")}  # 문단 첫 줄 들여쓰기(양수)를 없애는 일반정보 항목(일반시험법은 모두 없앤다)
_BLUE_TOP = {(5, "미생물한도시험법"), (6, "유세포 분석법")}  # 최상위 항목 줄(Ⅰ. Ⅱ. Ⅲ.)을 파란색으로 칠할 항목


_METAL_ENTRY = (6, "완제의약품 중 금속(원소)불순물 평가 및 관리")
_EQ2_HTML = (  # 공식 (2): PDE(μg/day) ≥ Σ(k=1..N) Ck · Mk, 오른쪽 끝에 (2)
    '<span class="kp-eqrow"><span class="kp-eq">PDE(μg/day) ≥ '
    '<span class="eq-sum"><span class="eq-sup"><i>N</i></span><span class="eq-sig">∑</span><span class="eq-lim"><i>k</i>=1</span></span>'
    ' C<sub><i>k</i></sub> · M<sub><i>k</i></sub></span><span class="kp-eqno">(2)</span></span>'
)


_FIG_CAP_RE = re.compile(r"^\s*그림(\s*\d+[A-Za-z]?\b|\s*$|\s*\d+[A-Za-z]?\.)")


def _fix_figure_captions(entries):
    """그림 이름줄("그림", "그림 1. ...")은 그림 바로 밑에 둔다. 떠 있는 그림은 글 문단에 매여 있어서 그림이 앞쪽에 먼저 나오고 이름줄이 보통 문단 몇 개 뒤에 남는 경우
    (일반시험법 42 알코올수측정법: 그림 -> "1) 장치 ..." -> "그림")가 있다. 그림과 이름줄 사이에 가운데 정렬 아닌 보통 문단만 있으면(범례·주 같은 가운데 줄이 끼어 있으면 그림에 딸린
    것이므로 그대로) 이름줄을 그림 바로 밑으로 올린다. 이름줄 바로 다음이 다른 그림이면(이름줄이 그 그림 위에 놓이는 경우) 건드리지 않는다."""
    for e in entries:
        bl = e["blocks"]
        i = 0
        while i < len(bl):
            b = bl[i]
            if b["k"] == "p" and b.get("al") == "c" and len(b["plain"].strip()) <= 70 and _FIG_CAP_RE.match(b["plain"]):
                j = i - 1
                while j >= 0 and bl[j]["k"] == "p" and bl[j].get("al") != "c" and i - j <= 5:
                    j -= 1
                nxt = bl[i + 1] if i + 1 < len(bl) else None
                if j >= 0 and j < i - 1 and bl[j]["k"] == "fig" and not (nxt is not None and nxt["k"] == "fig"):
                    bl.insert(j + 1, bl.pop(i))
            i += 1


def _fix_metal_entry(entries):
    """일반정보 26(완제의약품 중 금속(원소)불순물 평가 및 관리) 정리:
    1) "4.2 금속불순물의 잠재적 기원", "4.3 ..." 소제목은 "4.1.", "4.4." 와 같이 마침표가 있는 번호로 보고 같은 계층(번호 칸 + 내어쓰기)에 둔다.
    2) 공식 (2)의 그림(WMF)은 HTML 수식으로 바꾸고, "(2)" 를 번호 기호로 오인해 뒤 문단들(방법 3 ...)이 깊게 들어가지 않게 가운데 줄(수식)로 둔다."""
    for e in entries:
        if (6, e["ko"]) != _METAL_ENTRY:
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] != "p":
                continue
            if re.match(r"^\s*4\.[23]\s+[가-힣]", b["plain"]) and re.match(r"\s*<b>\s*4\.[23]\s", b["html"]):
                e["blocks"][n] = dict(b, html=re.sub(r"(<b>\s*4\.[23])\s+", r"\1.", b["html"], count=1), plain=re.sub(r"^(\s*4\.[23])\s+", r"\1.", b["plain"]))
            elif "image52" in b["html"] and b["plain"].strip() in ("(2)", ""):
                e["blocks"][n] = dict(b, html=_EQ2_HTML, plain="PDE(μg/day) ≥ ∑ Ck · Mk (2)", al="c", left=0, ind=0, hi=None)


_ALKYL_ENTRY = (6, "알킬설폰산에스테르류 분석법")


def _fix_alkyl_entry(entries):
    """일반정보 24(알킬설폰산에스테르류 분석법): 번호 제목줄 바로 밑 본문줄("메탄설폰산 중 알킬(메틸, 에틸, 이소프로필) 메탄설포네이트류 분석법은 ...")에서
    제목을 되풀이해 굵게 쓴 글자를 보통 굵기로 바꾼다."""
    for e in entries:
        if (6, e["ko"]) != _ALKYL_ENTRY:
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] == "p" and re.match(r"^\s*(?:원료의약품|메탄설폰산)\s*중\s*알킬.*분석법은", b["plain"]) and "<b>" in b["html"]:
                e["blocks"][n] = dict(b, html=re.sub(r"</?b>", "", b["html"]))


def _fix_disinfect_entry(entries):
    """일반정보 22(소독법 및 멸균법): "1.1 화학적 소독법" 아래의 번호 목록(1) ~ 12)) 뒤에 나오는 "1.2 물리적 소독법"이 목록의 안쪽 단계를 이어받아
    깊게 들어가 보이므로, "1.1 ..." 과 같은 단계("1." 아래)로 되돌린다. 그 아래 (ⅰ) ~ (ⅳ) 줄도 같은 단계를 따른다."""
    for e in entries:
        if (6, e["ko"]) != (6, "소독법 및 멸균법"):
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] == "p" and re.match(r"^\s*1\.2\s+물리적\s*소독법", b["plain"]):
                e["blocks"][n] = dict(b, pop_stack=1)


def _fix_endotoxin_entry(entries):
    """일반시험법 45(엔도톡신시험법): 표 2, 표 3 바로 밑의 각주("1) 한도시험을 위한 검액 ... 4) 음성대조")가 본문 번호 항목처럼 번호 계층을 바꿔,
    그 뒤의 "나) 판정"이 한 층 더 안쪽으로 들어갔다. 표 바로 뒤에 1부터 이어지는 번호 줄은 각주(foot)로 표시해서 계층 계산에서 빼고,
    지금 항목(가) 조작법) 본문 시작 위치 아래에 놓는다."""
    for e in entries:
        if (5, e["ko"]) != (5, "엔도톡신시험법"):
            continue
        bl = e["blocks"]
        after_tbl, expect = False, 1
        for n, b in enumerate(bl):
            if b["k"] == "tbl":
                after_tbl, expect = True, 1
                continue
            if b["k"] != "p":
                continue
            m = re.match(r"^\s*(\d{1,2})\)", b["plain"])
            if after_tbl and m and int(m.group(1)) == expect:
                bl[n] = dict(b, foot=True)
                expect += 1
            else:
                after_tbl = False


_RUBBER_L2 = {"시험법", "시험대조재료", "세포배양액의조제", "추출용매", "장치", "장치의준비", "검체", "공시험액", "음성대조"}
_RUBBER_MARK_RE = re.compile(r"^\s*(?:\(\d+\)|\d+\))")
_RUBBER_XREF_RE = re.compile(r"^\s*[가-하]\)\s*(?:의\s|생체 내 시험의 조작법에 따른다)")


def _fix_rubber_stopper_entry(entries):
    """일반시험법 68(주사제용고무마개시험법) "2) 생물학적반응시험"의 개요. 원문은 들여쓰기 없이 굵은 소제목을 줄줄이 이어 쓴 평평한 구조라, 번호 계층 계산에 맡기면
    "(2)" 뒤의 소제목들이 "(2)" 본문 위치로 밀려 들어가고, 줄 중간의 "가)의 ..."·"나) 생체 내 시험의 조작법에 따른다."가 번호 항목으로 읽혀 계층이 어긋났다.
    - "고압증기멸균기" + "가)의 고압증기멸균기를 쓴다.", "추출용 검체의 조제" + "나) 생체 내 시험의 조작법에 따른다."는 원문처럼 한 문단으로 합친다.
    - 가)/나) 아래 소제목은 뜻으로 단계(lv)를 정한다: 시험법·시험대조재료·장치·조작법(제 N 법 앞)·제 N 법 = 2단계(가) 본문 위치), 그 아래(고압증기멸균기, 추출액의 조제,
      검체 조제, 결과의 판정, 시험동물 ...) = 3단계. 소제목 아래 본문·번호 줄·표 아래 각주는 바로 앞 소제목의 단계를 따른다."""
    for e in entries:
        if (5, e["ko"]) != (5, "주사제용고무마개시험법"):
            continue
        bl = e["blocks"]
        # 1) 줄 중간의 번호처럼 보이는 상호참조 줄을 앞 소제목 문단에 합친다
        merged = []
        for b in bl:
            prev = merged[-1] if merged else None
            if (prev is not None and prev["k"] == "p" and b["k"] == "p" and _RUBBER_XREF_RE.match(b["plain"])
                    and prev["html"].lstrip().startswith("<b>") and len(prev["plain"].strip()) <= 30 and not _RUBBER_MARK_RE.match(prev["plain"])):
                merged[-1] = dict(prev, html=prev["html"].rstrip() + " " + b["html"].lstrip(), plain=prev["plain"].rstrip() + " " + b["plain"].lstrip())
                continue
            merged.append(b)
        # 소제목과 첫 번호 항목이 한 줄에 붙은 문단("시험대조재료  (1) 음성대조재료  고밀도 ...")은 소제목 / 번호 항목으로 나눈다
        split = []
        for b in merged:
            m = re.match(r"^(\s*)<b>([^<]{1,25}?)(?:\s|&nbsp;){2,}(\(\d+\)[^<]*)</b>(.*)$", b["html"], re.S) if b["k"] == "p" else None
            if m:
                head, item = m.group(2).strip(), m.group(3).strip()
                split.append(dict(b, html="<b>%s</b>" % head, plain=head))
                split.append(dict(b, html="<b>%s</b>%s" % (item, m.group(4)), plain=_WS_RE.sub(" ", item + " " + html.unescape(re.sub(r"<[^>]+>", "", m.group(4)))).strip()))
                continue
            split.append(b)
        bl[:] = split
        # 2) "2) 생물학적반응시험" ~ "3) 기능시험" 사이의 단계 지정
        inside, cur, in_method = False, 2, False
        for n, b in enumerate(bl):
            if b["k"] != "p":
                continue
            pl = b["plain"].strip()
            if re.match(r"^2\)\s*생물학적반응시험", pl):
                inside = True
                continue
            if inside and re.match(r"^3\)\s*기능시험", pl):
                break
            if not inside or b.get("al") == "c":
                continue
            if re.match(r"^[가-하]\)\s*(?:시험관 내 시험|생체 내 시험)", pl):  # 가) 시험관 내 시험 / 나) 생체 내 시험: 번호 계층에 맡긴다
                cur, in_method = 2, False
                continue
            if _RUBBER_MARK_RE.match(pl):  # "(1) 음성대조재료", 표 아래 각주 "1) ...": 바로 앞 소제목의 단계에 놓는다
                bl[n] = dict(b, lv=(cur, True), left=0)
                continue
            m = re.match(r"\s*<b>(.*?)</b>", b["html"], re.S)
            lead = _WS_RE.sub("", html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))) if m else ""
            if lead:
                if re.match(r"\s*<b>[^<]*</b>(?:\s|&nbsp;)*[가-하]\)\s*의\s", b["html"]):
                    b = dict(b, nosplit=True)  # "고압증기멸균기  가)의 고압증기멸균기를 쓴다.": "가)"는 번호 항목이 아니라 앞 절(가)을 가리키는 말이다
                if re.match(r"제[123]법", lead):
                    depth, in_method = 2, True
                elif lead in _RUBBER_L2 or (lead == "조작법" and not in_method):
                    depth = 2
                else:
                    depth = 3
                cur = depth
            bl[n] = dict(b, lv=(cur, False), left=0)


def _fix_antibiotic_entry(entries):
    """일반시험법 84(항생물질의 미생물학적 역가시험법): "(마) 시험포자액의 조제" 아래 문단이 "가)(2)(나)②㉮의 시험균이식용한천배지에 ..."로 시작한다.
    이 "가)(2)(나)②㉮"는 앞에서 정한 배지(가) 원통평판법 (2) (나) ② ㉮)를 가리키는 말인데, 번호 항목 "가)"로 읽혀 한 층 바깥에 놓였다. 번호 항목에서 뺀다."""
    for e in entries:
        if (5, e["ko"]) != (5, "항생물질의 미생물학적 역가시험법"):
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] == "p" and re.match(r"^\s*[가-하]\)\s*\(\d+\)", b["plain"]):
                e["blocks"][n] = dict(b, no_marker=True)


def _fix_page_entry(entries):
    """일반시험법 81(폴리아크릴아미드겔 전기영동법): 원문은 "1.", "1.1.", "2.1", "4.2.1" ... 소제목이 모두 같은 위치(들여쓰기 없음)인데, 끝에 점이 있는 "1.1."만 번호 항목으로 읽혀
    "1." 아래 한 층 안쪽에 놓였다. 다른 소제목("2.1 환원 조건" 등)과 같은 위치(번호 항목 "2." 본문 시작 위치)에 맞춘다."""
    # 89(흡입제 공기역학적 입자크기측정법)도 같다: "1.1", "2.1" 은 같은 위치인데 "1.4.", "2.3." 만 안쪽으로 들어갔다
    heads = {"폴리아크릴아미드겔 전기영동법": r"^\s*1\.1\.\s", "흡입제 공기역학적 입자크기측정법": r"^\s*(?:1\.4|2\.3)\.\s"}
    for e in entries:
        rx = heads.get(e["ko"]) if e.get("doc", 5) == 5 else None
        if not rx:
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] == "p" and re.match(rx, b["plain"]):
                e["blocks"][n] = dict(b, lv=(0, False, 1.73), left=0)


_DISS_CAP_RE = re.compile(r"^\s*그림\s*\d+[a-z]?\s*[.:]")


def _fix_dissolution_entry(entries):
    """일반시험법 49(용출시험법): 그림 번호와 설명("그림 2. 장치 2, 회전축 및 패들의 교반날개 부분")을 모두 굵게 하고, 설명 줄 바로 아래 그림과의 간격을 둔다.
    그림 1은 그림과 설명이 한 문단에 있으므로 설명 글만 굵게 한다."""
    for e in entries:
        if (5, e["ko"]) != (5, "용출시험법"):
            continue
        bl = e["blocks"]
        for n, b in enumerate(bl):
            if b["k"] != "p" or not _DISS_CAP_RE.match(b["plain"]) or len(b["plain"]) > 70:
                continue
            if "<img" in b["html"]:  # 그림과 설명이 한 문단("그림 1"): 설명 글만 굵게
                m = re.search(r"(그림\s*\d+[a-z]?\s*[.:][^<]*?)\s*$", b["html"])
                if m:
                    bl[n] = dict(b, html=b["html"][: m.start()] + "<b>" + m.group(1).rstrip() + "</b>")
                continue
            bl[n] = dict(b, cap_b=True)
            nx = bl[n + 1] if n + 1 < len(bl) else None
            if nx is not None and nx["k"] == "p" and "<img" in nx["html"] and not nx["plain"].strip():
                bl[n + 1] = dict(nx, cap_gap=True)  # 설명 줄 아래 그림(그림만 든 문단)과의 간격


_KF_ENTRY = (5, "수분측정법 (칼피셔법)")
_KF_SUB1_RE = re.compile(r"^(?:장\s*치|시\s*약|시액 및 표준액의 조제법|조\s*작\s*법|수분측정용양극액 및 수분측정용음극액의 조제법)(?:\s|$)")


def _fix_kf_entry(entries):
    """일반시험법 38(수분측정법 (칼피셔법)) 개요 정리. 원문은 들여쓰기가 거의 없는 평평한 구조라 번호/제목의 뜻으로 단계를 정한다:
    용량적정법·전량적정법(최상위) > 장치, 시약, 시액 및 표준액의 조제법, 조작법 ...(1단계, sub_head=1) > 가)~사), 조제법 N(2단계) > ①, ②.
    제목과 번호가 한 문단에 붙은 줄("시액 및 표준액의 조제법  가) 수분측정용시액", "조제법 1  ① 수분측정용양극액", "나) ...보존한다.① 조제")은 나눈다."""
    def pl(h):
        return _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", "", h))).strip()

    for e in entries:
        if (5, e["ko"]) != _KF_ENTRY:
            continue
        out = []
        for b in e["blocks"]:
            if b["k"] != "p":
                out.append(b)
                continue
            h = b["html"]
            m = re.match(r"^\s*<b>(시액 및 표준액의 조제법)(?:[\s ]|&nbsp;)*(가\).*)$", h, re.S)
            if m:
                out.append(dict(b, html="<b>" + m.group(1) + "</b>", plain=m.group(1)))
                rest = "<b>" + m.group(2)
                out.append(dict(b, html=rest, plain=pl(rest)))
                continue
            m = re.match(r'^\s*<b>(시\s*약)</b>(?:<span class="kp-tab"></span>|[\s ]|&nbsp;)*(<b>가\).*)$', h, re.S)
            if m:
                out.append(dict(b, html="<b>" + m.group(1) + "</b>", plain=pl(m.group(1))))
                out.append(dict(b, html=m.group(2), plain=pl(m.group(2))))
                continue
            m = re.match(r"^\s*<b>(조제법 \d)(?:[\s ]|&nbsp;)+(①.*?)</b>(.*)$", h, re.S)
            if m:
                out.append(dict(b, html="<b>" + m.group(1) + "</b>", plain=m.group(1)))
                rest = "<b>" + m.group(2) + "</b>" + m.group(3)
                out.append(dict(b, html=rest, plain=pl(rest)))
                continue
            m = re.search(r"<b>① 조제</b>", h)
            if m and b["plain"].lstrip().startswith("나)"):
                first, second = h[: m.start()], h[m.start():]
                out.append(dict(b, html=first, plain=pl(first)))
                out.append(dict(b, html=second, plain=pl(second)))
                continue
            out.append(b)
        for n, b in enumerate(out):
            if b["k"] != "p" or not b["html"].lstrip().startswith("<b>"):
                continue
            p_ = b["plain"].strip()
            if _KF_SUB1_RE.match(p_):
                out[n] = dict(b, sub_head=1)
            elif re.fullmatch(r"조제법 \d", p_):
                out[n] = dict(b, sub_head=2)
        e["blocks"] = out


_VIRUS_ENTRY = (6, "세포주로부터 생산된 생물의약품의 바이러스 안전성 평가")


def _fix_virus_entry(entries):
    """일반정보 21(세포주로부터 생산된 생물의약품의 바이러스 안전성 평가) 계층 정리:
    - "Ⅰ.서론", "Ⅱ. ...", ..., "Ⅶ. 결론", "용어설명" 은 최상위 항목(_ROMAN_TOP, 파란색은 쓰지 않는다)
    - Ⅰ 의 (1)~(3) 목록 뒤의 일반 본문 두 단락은 목록에 딸리지 않으므로 들여쓰지 않는다
    - 표 1·3 아래 각주 번호 "4.", "5." 는 왼쪽 여백 때문에 번호 계층에서 빠져 있었으므로 다른 각주 번호와 같이 계층에 넣는다"""
    for e in entries:
        if (6, e["ko"]) != _VIRUS_ENTRY:
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] != "p":
                continue
            if re.match(r"^\s*(?:바이러스의 정량적 분석법은 한계|이 문서는 불활화 백신)", b["plain"]):
                e["blocks"][n] = dict(b, pop_stack=0)
            elif re.match(r"^\s*\d\.\s", b["plain"]) and b.get("left", 0) > 0:
                e["blocks"][n] = dict(b, left=0)


def _fix_ief_entry(entries):
    """일반정보 9(등전점 전기영동법): "(1) ...", "(5) ..." 번호 줄 중 일부만 왼쪽 여백(5.22em)을 가져 번호 계층에서 빠져 있었다. 다른 "(2)", "(3)" 줄과
    같이 계층에 넣는다(왼쪽 여백 0)."""
    for e in entries:
        if (6, e["ko"]) != (6, "등전점 전기영동법"):
            continue
        for n, b in enumerate(e["blocks"]):
            if b["k"] == "p" and re.match(r"^\s*\(\d{1,2}\)\s", b["plain"]) and b.get("left", 0) > 0:
                e["blocks"][n] = dict(b, left=0)


_GLYCO_ENTRY = (6, "당단백질의 당사슬분석법")
_GLYCO_LEVEL = {"kor.": 1, "(num)": 2, "(kor)": 3}  # 굵은 번호 소제목의 단계: 가. > (1) > (가)


def _fix_glyco_entry(entries):
    """일반정보 7(당단백질의 당사슬분석법) 제목글 계층 다시 세우기. 원문(hwpx)에는 문단 스타일 구분이 없고 모두 "바탕글"이라 굵은 글씨와 번호 모양으로 읽는다:
    - 굵은 글씨의 줄 맨 앞 글자가 안쪽 여백 없이 시작하는 큰 제목(서론, 당단백질 생물의약품에서 ..., 당사슬분석법, 자료의 평가와 분석, 표준품, 분석법 개발 시
      고려사항, 용어)이 최상위(_TOP_HEADINGS)
    - 굵은 번호 소제목은 "가." (1단계) > "(1)" (2단계) > "(가)" (3단계). 굵지 않은 "1) 2) 3)"은 목록이라 제목 단계를 바꾸지 않는다
    - 굵지 않은 일반 문단은 바로 앞 소제목의 본문 위치에 둔다(목록 뒤에 와도 목록 안으로 들어가지 않는다)
    - 한 줄에 합쳐 있는 "다. ... 확인 (1) 분석물 수준의 ..." 은 두 소제목으로 나눈다"""
    for e in entries:
        if (6, e["ko"]) != _GLYCO_ENTRY:
            continue
        out = []
        for b in e["blocks"]:
            if b["k"] != "p":
                out.append(b)
                continue
            m = re.match(r"^(.*?)[\s ]{2,}(\(1\)\s*[^<]*)(</b>.*)$", b["html"], re.S) if b["plain"].startswith("다.") else None
            if m:
                pm = re.match(r"^(.*?)[\s ]+(\(1\)\s.*)$", b["plain"], re.S)  # plain 은 공백이 하나로 합쳐져 있다
                out.append(dict(b, html=m.group(1) + "</b>", plain=pm.group(1).strip() if pm else b["plain"]))
                out.append(dict(b, html="<b>" + m.group(2).strip() + "</b>", plain=pm.group(2).strip() if pm else b["plain"]))
                continue
            out.append(b)
        blocks = []
        for b in out:
            if b["k"] == "p":
                b = dict(b, hh=True)
                if b.get("left", 0) > 0:
                    b["left"] = 0
                if re.match(r"\s*<b>", b["html"]):
                    for kind, rx, _w in _HI_KINDS:
                        if kind in _GLYCO_LEVEL and rx.match(b["plain"].strip()):
                            b["hl"] = _GLYCO_LEVEL[kind]
                            break
            blocks.append(b)
        e["blocks"] = blocks


def _number_glyco_heads(entries):
    """일반정보 7의 최상위 제목 일곱 줄에 "1. ", "2. " ... 번호를 매긴다(_mark_top_headings 가 top 으로 표시한 뒤에 한다).
    다른 번호 제목과 같이 번호는 고정 폭 칸에 넣고, 제목이 길어 줄이 바뀌면 번호 뒤 글자 위치에 맞춰 내어쓴다."""
    for e in entries:
        if (6, e["ko"]) != _GLYCO_ENTRY:
            continue
        n = 0
        for i, b in enumerate(e["blocks"]):
            if b["k"] == "p" and b.get("top"):
                n += 1
                e["blocks"][i] = dict(
                    b,
                    html=f'<span class="kp-mk" style="min-width:1.73em"><b>{n}. </b></span>' + b["html"],
                    plain=f"{n}. " + b["plain"],
                    ind=-1557,
                )


_ROMAN_RE = re.compile(r"^\s*(?:[IVX]{1,5}\.\s|[Ⅰ-Ⅻ]{1,2}\.\s*)")  # 영문 I, V, X 로 쓴 로마 숫자와 한 글자 로마 숫자(Ⅰ ~ Ⅻ)
_NUM_TOP_RE = re.compile(r"^\s*\d{1,2}\s+[가-힣]")  # "1 개요", "2 시험방법 ..." (번호 뒤에 점이 없는 큰 항목)
# 항목별로 최상위 항목(앞에 빈 줄, 파란색)으로 볼 줄의 모양. "I. 글리코펩타이드계 ...", "Ⅱ. ...", "1 개요" 따위
_ROMAN_TOP = {
    (6, "항생물질의 계와 류 분류"): _ROMAN_RE,
    (6, "첨단바이오의약품 미생물 신속검출법"): _ROMAN_RE,
    (6, "의약품등 시험방법 밸리데이션 가이드라인"): _NUM_TOP_RE,
    (6, "근적외부스펙트럼(NIR:Near Infrared Spectrosropy) 측정법을 이용한 의약품 품질 관리 지침"): _ROMAN_RE,
    _VIRUS_ENTRY: re.compile(r"^\s*(?:[Ⅰ-Ⅻ]{1,2}\.\s*|용어설명\s*$)"),
}
_ROMAN_NO_BLUE = {_VIRUS_ENTRY}  # 최상위로만 올리고 파란색은 칠하지 않는 항목


def _mark_top_headings(docno, entries):
    for e in entries:
        top_rx = _ROMAN_TOP.get((docno, e["ko"]))
        if top_rx:
            for b in e["blocks"]:
                if b["k"] == "p" and top_rx.match(b["plain"]) and len(b["plain"]) <= 100 and not b["plain"].rstrip().endswith("."):
                    b["top"] = True
                    if (docno, e["ko"]) not in _ROMAN_NO_BLUE:
                        b["blue"] = True
                    if b.get("left", 0) > 0:
                        b["left"] = 0  # 안쪽 여백을 두어 적은 줄도 맨 왼쪽에 놓는다
        key_ = (docno, e["ko"])
        extra = {re.sub(r"\s+", "", h) for h in _TOP_EXTRA.get(key_, [])}
        numtop = {re.sub(r"\s+", "", h) for h in _TOP_NUM.get(key_, [])}
        if extra or numtop or key_ in _TOP_BOLD_ALL:
            for b in e["blocks"]:
                if b["k"] != "p":
                    continue
                m = re.match(r"\s*<b>(.*?)</b>", b["html"], re.S)
                lead = re.sub(r"\s+", "", html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))) if m else ""
                pl = b["plain"].strip()
                if lead and lead in extra:
                    ok = True
                elif key_ in _TOP_BOLD_ALL and m and 0 < len(lead) <= 14 and not any(rx.match(pl) for _k, rx, _w in _HI_KINDS):
                    ok = True
                elif numtop and len(pl) <= 24 and re.match(r"^\d+\.\s*", pl) and re.sub(r"\s+", "", re.sub(r"^\d+\.", "", pl)) in numtop:
                    ok = True
                    b["top_num"] = True
                else:
                    ok = False
                if ok:
                    b["top"] = True
                    if b.get("left", 0) > 0:
                        b["left"] = 0
        heads = _TOP_HEADINGS.get((docno, e["ko"]))
        if not heads:
            continue
        want = {re.sub(r"\s+", "", h) for h in heads}
        for b in e["blocks"]:
            if b["k"] != "p":
                continue
            m = re.match(r"\s*<b>(.*?)</b>", b["html"], re.S)  # 문단 맨 앞의 굵은 글씨가 상위 항목 이름이어야 한다(본문 속 같은 말은 제외)
            lead = re.sub(r"\s+", "", html.unescape(re.sub(r"<[^>]+>", "", m.group(1)))) if m else ""
            if lead in want and ((docno, e["ko"]) not in _TOP_ALONE or re.sub(r"\s+", "", b["plain"]) == lead):
                b["top"] = True
                if (docno, e["ko"]) in _NEST_UNDER_TOP or (docno, e["ko"]) in _NEST_INDENT_UNDER_TOP:
                    b["nest"] = True
                if (docno, e["ko"]) in _NEST_INDENT_UNDER_TOP:
                    b["nest_ind"] = True
                if (docno, e["ko"]) in _NEST_SUB_BOLD:
                    b["nest_sub"] = True
                if (docno, e["ko"]) in _BLUE_TOP:
                    b["blue"] = True
                if b.get("left", 0) > 0:
                    b["left"] = 0  # 원문이 안쪽 여백을 두어 적은 상위 항목도 맨 왼쪽(깊이 0)에 놓는다


# 일반시험법: 굵은 항목 이름("조 작 법", "장    치" ...)과 같은 줄에 이어지는 설명 사이의 탭(너비 2em)은 너무 넓어 보통 간격(_TERM_GAP)으로 바꾼다.
# 탭 뒤에 글자가 이어질 때만(탭이 문단 끝이면 그대로 둔다).
_HEAD_TAB_RE = re.compile(r'(?:<span class="kp-tab"></span></b>|</b><span class="kp-tab"></span>)(?!\s*(?:</|<p[ >]|<div|<table|<br|$))')

_ELEMENTS = set("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu".split())
_CHEM_RE = re.compile(r"(?<![A-Za-z0-9])((?:[A-Z][a-z]?\d*|[()]\d*)+(?:·(?:\d+(?:/\d+)?)?(?:[A-Z][a-z]?\d*|[()]\d*)+)*)(?![A-Za-z0-9])")
_CHEM_TOK_RE = re.compile(r"([A-Z][a-z]?)(\d*)|([()])(\d*)|(·)(\d+(?:/\d+)?)?")
_CHEM_SKIP = {"SUS316", "ISO24", "CIP4", "PKH26"}  # 원소기호 조합처럼 보이지만 화학식이 아닌 말(강종, 규격, 균주 번호, 염료 이름)
_CHEM_SINGLE = {"H2", "N2", "O2", "Cl2", "Br2"}  # 원소기호 하나뿐이어도 화학식으로 보는 것(기체 분자)


def _chem_sub(m):
    s = m.group(1)
    if s.strip("()") in _CHEM_SKIP or "<" in s:
        return s
    parts, nel, hasdig, depth = [], 0, False, 0
    for t in _CHEM_TOK_RE.finditer(s):
        if t.group(1):
            if t.group(1) not in _ELEMENTS:
                return s
            nel += 1
            d = t.group(2)
            if d == "1" or d.startswith("0"):
                return s  # 화학식에는 1을 쓰지 않는다("C1N", "CC1" 같은 오타 표기)
            parts.append(t.group(1) + (f"<sub>{d}</sub>" if d else ""))
            hasdig = hasdig or bool(d)
        elif t.group(3):
            if t.group(3) == "(":
                depth += 1
                parts.append("(" + t.group(4))
            else:
                d = t.group(4)
                if d == "1" or d.startswith("0"):
                    return s
                if depth > 0:
                    depth -= 1
                    parts.append(")" + (f"<sub>{d}</sub>" if d else ""))
                    hasdig = hasdig or bool(d)
                else:
                    parts.append(")" + d)  # 짝이 없는 닫는 괄호(앞 글자가 다른 태그 안에 있다) 뒤의 숫자는 그대로 둔다
        else:
            parts.append("·" + (t.group(6) or ""))  # 결정수 앞의 계수(4H2O 의 4, 1/2H2O)는 아래첨자가 아니다
    if not hasdig or (nel < 2 and s.strip("()") not in _CHEM_SINGLE):
        return s
    return "".join(parts)


def _subscript_formulas(h):
    """원문에 아래첨자 글꼴이 입혀지지 않은 화학식(C10H15NO·HCl, SiO2, TiCl3 ...)의 원소기호 오른쪽 숫자를 아래첨자로 바꾼다.
    태그 밖 글자에서만 찾고(이미 <sub>/<sup> 안인 것은 그대로), 모든 글자가 실제 원소기호이고 숫자가 붙어 있는 덩어리만 바꾼다."""
    out, hold = [], 0
    for piece in re.split(r"(<[^>]+>)", h):
        if piece.startswith("<"):
            low = piece.lower()
            if low.startswith(("<sub", "<sup")):
                hold += 1
            elif low.startswith(("</sub", "</sup")):
                hold = max(0, hold - 1)
            out.append(piece)
        else:
            out.append(piece if hold else _CHEM_RE.sub(_chem_sub, piece))
    return "".join(out)


def parse_doc(path, docno):
    """hwpx 한 파일 -> 항목 목록(딕셔너리). 항목: doc, no, ko, en, group, part, html_z(압축된 본문 HTML), text(검색용 평문),
    head(머리 글: 별명/분자식 등, 검색용), skipped(그리지 못한 도형 수)."""
    _, title, kind = DOCS[docno]
    with zipfile.ZipFile(path) as z:
        header = _Header(z.read("Contents/header.xml"))
        ctx = _Ctx(docno, header, _manifest(z))
        secs = sorted((n for n in z.namelist() if re.fullmatch(r"Contents/section\d+\.xml", n)), key=lambda s: int(re.search(r"(\d+)\.xml", s).group(1)))
        if kind == "drug":
            ctx.label_rx, ctx.label_words = _label_regex(z, secs, header)
        blocks = []
        widths = collections.Counter()
        for sec in secs:
            depth = 0
            with z.open(sec) as fh:
                for ev, el in ET.iterparse(fh, events=("start", "end")):
                    if ev == "start":
                        depth += 1
                        continue
                    depth -= 1
                    if el.tag == HP + "p" and depth == 1:
                        sty = header.style_name(el.get("styleIDRef"))
                        ls = el.find(f"{HP}linesegarray/{HP}lineseg")
                        vs = int(ls.get("vertsize")) if ls is not None and ls.get("vertsize", "").isdigit() else 0
                        if ls is not None and ls.get("horzsize", "").isdigit():
                            widths[int(ls.get("horzsize"))] += 1
                        for k, b in enumerate(ctx.para(el)):
                            b["sty"], b["vs"] = sty, vs
                            if sty in _HEADING_STYLES and b["k"] == "p":
                                b["hd"] = True
                            blocks.append(b)
                        el.clear()
            if widths:
                ctx.col_w = widths.most_common(1)[0][0]

    if docno in (3, 4):
        part = "각조 제1부" if docno == 3 else "각조 제2부"
        entries = _segment_drugs(docno, blocks, part)
    elif docno == 1:
        entries = _segment_general(docno, blocks)
    elif docno == 2:
        entries = _segment_preparations(docno, blocks)
    elif docno == 5:
        entries = _segment_numbered(docno, blocks, start_after_style="* 큰제목")
        _split_reagent_entry(entries)
    else:
        entries = _segment_numbered(docno, blocks)

    if docno in (5, 6):
        _fix_figure_captions(entries)
    _fix_metal_entry(entries)
    _fix_alkyl_entry(entries)
    _fix_disinfect_entry(entries)
    _fix_kf_entry(entries)
    _fix_endotoxin_entry(entries)
    _fix_dissolution_entry(entries)
    _fix_rubber_stopper_entry(entries)
    _fix_page_entry(entries)
    _fix_antibiotic_entry(entries)
    _fix_virus_entry(entries)
    _fix_ief_entry(entries)
    _fix_glyco_entry(entries)
    _mark_top_headings(docno, entries)
    _number_glyco_heads(entries)
    out = []
    for e in entries:
        bs = e.pop("blocks")
        body_html = _sections_html(bs) if kind == "drug" else _flat_html(bs, top_gaps=(docno == 5 or (docno, e["ko"]) in _TOP_HEADINGS or (docno, e["ko"]) in _ROMAN_TOP), explicit_tops=((docno, e["ko"]) in _TOP_HEADINGS or (docno, e["ko"]) in _ROMAN_TOP), terms=(docno == 5 and e["no"].startswith("92-")), no_first_indent=((docno == 5 and not e["no"].startswith("92-")) or (docno, e["ko"]) in _NO_FIRST_INDENT), hang_to_text=(docno == 5 and e["no"] == "92-3"), no_indent=(docno == 5 and e["no"] in ("92", "92-8")))  # 92-x(용어 묶음)는 딸린 단락의 들여쓰기가 뜻이 있어 그대로 둔다
        if (docno, e["ko"]) in _CENTER_FIGURE_ENTRIES:
            body_html = '<div class="kp-center-figs">' + body_html + "</div>"
        body_html = _subscript_formulas(body_html)
        body_html = _marker_bold(body_html)
        if docno == 5:
            body_html = _HEAD_TAB_RE.sub(lambda m: "</b>" + _TERM_GAP, body_html)
            if e["no"] == "92-3":
                body_html = body_html.replace("</b>" + _TERM_GAP, "</b> ")  # 용량분석용표준액: 머리글·용어와 설명 사이는 공백 하나
        e["html_z"] = zlib.compress(body_html.encode("utf-8"), 6)
        text = "\n".join(b["plain"] for b in bs if b["plain"])
        e["text"] = text
        # 머리 글: 첫 항목명 앞의 문단들(별명, 분자식, IUPAC 이름, 정의)
        head = []
        for b in bs:
            if b["k"] == "p" and b.get("lab"):
                break
            if b["plain"]:
                head.append(b["plain"])
        e["head"] = " ".join(head)[:600]
        e["skipped"] = 0
        e["nolink"] = not bs  # 본문이 하나도 없는 제목뿐인 항목(예: "Ⅱ. 제제 각조"): 목록에는 보이지만 링크(열기)는 없다
        out.append(e)
    if out:
        out[0]["skipped"] = ctx.drawn_skipped
    return out
