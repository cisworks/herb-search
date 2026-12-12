# -*- coding: utf-8 -*-
"""
대한민국약전 검색(/kp): "[별표 N] ... (제2026-44호).hwpx" 6개 파일을 읽어 약전 항목을 검색·열람하게 해 주는 화면과 API.
생약 검색(app.py)에 블루프린트로 붙는다(app.register_blueprint(kp)). 주소가 /kp 로 시작한다.

- 데이터는 처음 /kp 에 들어올 때(또는 서버를 켠 직후 백그라운드에서) 읽는다. 파싱 결과는 .parse_cache 에 저장되어 다음부터는 몇 초 안에 읽힌다.
  미리 만들어 두려면 `python build_kp_cache.py` (그림 변환까지 한 번에).
- 항목 본문은 압축한 HTML 로 들고 있다가 열 때 풀어서 보낸다(메모리를 아끼려고).
"""

import hashlib
import io
import os
import pickle
import re
import sys
import threading
import zipfile
import zlib
from pathlib import Path

from flask import Blueprint, Response, abort, jsonify, render_template, request

import parse_kp

BASE_DIR = Path(__file__).resolve().parent
KP_DIR = BASE_DIR / "약전검색"  # 약전 검색에 쓰는 원본 파일([별표 1] ~ [별표 6] 의 hwpx 와 같은 이름의 PDF 12개)을 두는 폴더
CACHE_DIR = BASE_DIR / ".parse_cache"
IMG_CACHE_DIR = CACHE_DIR / "kp_img"
IMG_PIPE_VER = 7# 그림 변환 방식을 바꾸면 올린다(저장된 변환 그림이 새로 만들어진다)

kp = Blueprint("kp", __name__, url_prefix="/kp")

DOC_LABEL = {n: v[1] for n, v in parse_kp.DOCS.items()}


def _normalize(s):
    return re.sub(r"\s+", "", s or "").lower()


# ---- 파싱 결과 캐시 -----------------------------------------------------------------------
def _signature():
    h = hashlib.sha1()
    h.update(f"py{sys.version_info[:2]}".encode())
    for name in ("parse_kp.py", "parse_hwpx.py"):
        try:
            h.update((BASE_DIR / name).read_bytes())
        except OSError:
            h.update(name.encode())
    return h.hexdigest()


# 캐시 이름에 들어가는 코드 값은 이 모듈을 불러올 때(웹앱이 시작해 parse_kp.py 를 메모리에 올리는 순간) 한 번만 정하고 계속 쓴다.
# 데이터를 읽을 때마다 디스크의 파일을 다시 읽어 정하면, git pull 뒤 Reload 전에 /kp 를 처음 연 경우 "옛 코드로 파싱한 결과"가 "새 코드의
# 이름"으로 저장돼 Reload 후에도 옛 결과가 쓰인다. 시작 때 정해 두면 옛 코드는 옛 이름으로만 저장해 새 코드와 섞이지 않는다.
_SIG = _signature()


_FIRST_HANGUL_RE = re.compile(r"[가-힣]")


def _drug_sort_key(e):
    """의약품등 검색칸 목록의 가나다 순서. 이름 앞의 "(", "-", 숫자, "%", 영문 같은 글자는 건너뛰고, 제일 먼저 나오는 한글부터의 글자로 정렬한다
    ("(-)에버나모닌" -> "에버나모닌", "10% 염화나트륨 주사액" -> "염화나트륨 주사액", "2-데옥시-... 주사액" -> "데옥시-... 주사액").
    한글이 하나도 없는 이름은 맨 뒤에 둔다. 같으면 원래 이름, 영문명 순."""
    m = _FIRST_HANGUL_RE.search(e["ko"])
    return (0, e["ko"][m.start():]) if m else (1, e["ko"]), e["ko"], e["en"]


def hwpx_path(docno):
    head = parse_kp.DOCS[docno][0]
    for p in sorted(KP_DIR.glob("*.hwpx")):
        if p.name.startswith(head):
            return p
    return None


def _parse_cached(path, docno, sig):
    st = path.stat()
    key = hashlib.sha1(f"{st.st_size}|{st.st_mtime_ns}|{sig}".encode()).hexdigest()[:16]
    cache_file = CACHE_DIR / f"kp{docno}-{key}.pkl"
    if cache_file.is_file():
        try:
            with open(cache_file, "rb") as f:
                return pickle.load(f)
        except Exception:  # noqa: BLE001  깨진 캐시는 무시하고 다시 파싱한다
            pass
    ents = parse_kp.parse_doc(path, docno)
    try:
        CACHE_DIR.mkdir(exist_ok=True)
        tmp = cache_file.with_suffix(".tmp")
        with open(tmp, "wb") as f:
            pickle.dump(ents, f, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(tmp, cache_file)
        for old in CACHE_DIR.glob(f"kp{docno}-*.pkl"):
            if old != cache_file:
                old.unlink(missing_ok=True)
    except Exception as exc:  # noqa: BLE001
        print(f"[알림] 약전 파싱 캐시를 저장하지 못했습니다({path.name}): {exc}")
    return ents


# ---- 데이터 ------------------------------------------------------------------------------
class _Data:
    pass


_lock = threading.Lock()
_data = None


def get_data():
    """약전 데이터를 (처음 한 번) 읽어 돌려준다."""
    global _data
    if _data is not None:
        return _data
    with _lock:
        if _data is not None:
            return _data
        d = _Data()
        d.entries = []
        d.files = {}
        sig = _SIG
        for docno in sorted(parse_kp.DOCS):
            path = hwpx_path(docno)
            if path is None:
                print(f"[경고] 약전 파일이 없습니다: {parse_kp.DOCS[docno][0]} ... .hwpx")
                continue
            try:
                ents = _parse_cached(path, docno, sig)
            except Exception as exc:  # noqa: BLE001
                print(f"[경고] {path.name} 파싱 실패: {exc}")
                continue
            d.files[docno] = path.name
            for e in ents:
                e["id"] = len(d.entries)
                e["cat"] = DOC_LABEL[docno]
                e["kind"] = parse_kp.DOCS[docno][2]
                e["n_ko"] = _normalize(e["ko"])
                e["n_en"] = _normalize(e["en"])
                e["n_head"] = _normalize(e.get("head", ""))
                # 별표 4(의약품각조 제2부) 품목은 분류 제목("2) 생물학적제제 등", "5) 첨가제" ...)으로도 찾는다. 별표 3 품목의 "의약품"은 제외
                e["n_group"] = _normalize(e.get("group", "")) if e["doc"] == 4 else ""
                d.entries.append(e)  # n_text(본문 검색용 정규화 본문)는 본문 검색을 처음 쓸 때 만든다(ensure_text_index)
        d.text_ready = False
        d.by_id = d.entries
        d.drug = [e for e in d.entries if e["kind"] == "drug"]
        d.ref = [e for e in d.entries if e["kind"] == "ref"]
        d.drug_sorted = sorted(d.drug, key=_drug_sort_key)
        # 본문 안에서 링크를 걸 일반시험법/일반정보 이름(긴 이름 먼저)
        targets = {}
        for e in d.ref:
            if e["doc"] in (5, 6) and len(e["n_ko"]) >= 4 and "개요" not in e["ko"]:
                targets.setdefault(e["n_ko"], e["id"])
        d.link_ids = targets
        if targets:
            names = sorted(targets, key=len, reverse=True)
            # 원문 이름의 글자 사이 공백을 건너뛰고 찾는다("박층 크로마토그래프법")
            d.link_re = re.compile("|".join(r"\s*".join(re.escape(c) for c in n) for n in names), re.IGNORECASE)
        else:
            d.link_re = None
        d.drug_by_name = {}
        for e in d.drug:
            d.drug_by_name.setdefault(_normalize(re.sub(r"\(.*?\)", "", e["ko"])), e["id"])
        _data = d
        return d


_text_lock = threading.Lock()


def ensure_text_index(d):
    """본문 검색에 쓰는 정규화 본문(공백 제거·소문자, 약 500만 글자)을 처음 한 번만 만든다. 서버를 켤 때나 약전 첫 화면을 열 때는 만들지 않는다."""
    if d.text_ready:
        return
    with _text_lock:
        if d.text_ready:
            return
        for e in d.entries:
            e["n_text"] = _nodot(_normalize(e["text"]))  # 가운뎃점은 있어도 없어도 같게 찾도록 뺀다
        d.text_ready = True


_WORD_RE = re.compile(r"[가-힣]{2,}|[A-Za-z][A-Za-z0-9\-]{2,}")
# 낱말 끝의 조사·어미("시험액으로", "시험한다" ...)를 떼어 같은 말로 센다. 모호한 한 글자(은·는·이·가·의·도 ...)는 건드리지 않는다("흡광도"가 "흡광"이 되지 않게)
_JOSA_RE = re.compile(r"^([가-힣]{2,}?)(?:에서는|으로써|으로서|으로|에서|에는|이며|으며|이다|이고|이면|한다|하여|하는|하고|하기|하며|되는|된다|할|한|된|를|을|에)$")
_JOSA1 = ("로부터", "보다", "부터", "까지", "이라", "은", "는", "이", "가", "의", "도", "로", "과", "와", "만")


# 입력한 글자 뒤에 붙은 조사·어미("감초로서", "감초에서", "감초가", "감초도" ...): 추천에서 뺀다. 한 글자 조사(은·는·이·가·을·를·의·도·로·과·와·만·에·께)도 뺀다
# (그래서 "흡광"을 치면 "흡광도"처럼 조사와 같은 글자로 끝나는 낱말도 추천에서 빠진다)
_JOSA_TAIL_RE = re.compile(
    r"^(?:으로부터|으로서|으로써|으로|로부터|로서|로써|에서는|에서도|에서의|에서|에게|에는|에도|에만|이라고|이라|라고|까지|부터|보다|처럼|마다|"
    r"이며|으며|이고|이면|이다|이나|이란|한다|하여|하는|하고|하기|하며|되는|된다|입니다|"
    r"은|는|이|가|을|를|의|도|로|과|와|만|에|께|들|서)의?$"  # 끝의 "의?": 조사 뒤에 "의"가 더 붙은 것("과의", "으로부터의", "들의", "서의")도
)


# 낱말 맨 끝에 조사·어미가 붙은 것("에페드린의", "크로마토그램상의", "파장에서의", "검액으로부터"). 입력값이 아니라 낱말 자체에 조사가 붙은 것도 추천에서 뺀다.
# "의"와 여러 글자 조사·어미는 낱말이 그렇게 끝나면 바로 뺀다(어간이 2글자 이상일 때). 다른 한 글자 조사(은·는·이·가·도 ...)는 "농도", "결과", "높이"처럼
# 낱말의 일부일 수 있어, 그것을 뗀 어간(2글자 이상)이 본문에 낱말로 따로 나올 때만 뺀다.
_JOSA_END_RE = re.compile(
    r"(?:으로부터|으로서|으로써|로부터|로서|로써|에서는|에서도|에서의|에서|에게|에는|에도|에만|이라고|라고|까지|부터|보다|처럼|마다|"
    r"이며|으며|이고|이면|입니다|한다|하여|하는|하고|하기|하며|되는|된다)의?$"
)


def _josa_attached(w, counts):
    if len(w) >= 3 and w.endswith("의"):
        return True
    m = _JOSA_END_RE.search(w)
    if m and m.start() >= 2:
        return True
    return len(w) >= 3 and _JOSA_TAIL_RE.match(w[-1:]) is not None and w[:-1] in counts


def ensure_word_index(d):
    """본문 검색칸 추천 문구용 낱말 색인: 본문에 나오는 한글(2글자 이상)·영문 낱말을 세어 정렬해 둔다. 처음 쓸 때 한 번만 만든다."""
    if getattr(d, "words", None) is not None:
        return
    with _text_lock:
        if getattr(d, "words", None) is not None:
            return
        counts = {}
        for e in d.entries:
            if e.get("nolink"):
                continue
            for w in _WORD_RE.findall(e["text"]):
                w = w.lower()
                m = _JOSA_RE.match(w)
                if m:
                    w = m.group(1)
                counts[w] = counts.get(w, 0) + 1
        # 모호한 조사(은·는·이·가·의·도 ...)는, 그것을 뗀 낱말이 본문에 그만큼 이상 나올 때만 떼어 합친다("시험은"→"시험", 그러나 "흡광도"는 그대로)
        for w, c in list(counts.items()):
            for suf in _JOSA1:
                if w.endswith(suf) and len(w) - len(suf) >= 2:
                    stem = w[: -len(suf)]
                    if counts.get(stem, 0) >= c:
                        counts[stem] += c
                        del counts[w]
                        break
        d.word_count = counts
        d.words = sorted(counts)
        # 본문 검색은 항목 제목(한글명·영문명)에서도 찾으므로, 제목에 든 낱말은 추천에서 뺀다(추천 횟수가 본문 횟수뿐이라 검색 결과와 어긋난다)
        d.title_blob = "\n".join(f"{e['n_ko']}\n{e['n_en']}" for e in d.entries if not e.get("nolink"))


@kp.route("/api/suggest")
def api_suggest():
    """본문 검색칸 추천 문구: 입력한 글자로 시작하는 본문 낱말을 많이 나오는 순으로 돌려준다(최대 8개)."""
    import bisect

    d = get_data()
    q = _normalize(request.args.get("q", ""))
    if len(q) < 2:
        return jsonify({"words": []})
    ensure_word_index(d)
    words, counts = d.words, d.word_count
    i = bisect.bisect_left(words, q)
    found = []
    while i < len(words) and words[i].startswith(q) and len(found) < 5000:
        w = words[i]
        # 입력값에 조사·어미만 붙은 것("감초로서")과, 항목 제목에 든 낱말(제목으로도 찾아져 횟수가 어긋난다)은 추천하지 않는다
        if w != q and not _JOSA_TAIL_RE.match(w[len(q):]) and not _josa_attached(w, counts) and w not in d.title_blob:
            found.append(w)
        i += 1
    found.sort(key=lambda w: (-counts[w], len(w), w))
    return jsonify({"words": [{"w": w, "n": counts[w]} for w in found[:8]]})


def warm():
    """서버를 켠 직후 백그라운드에서 데이터를 읽어 둔다(첫 접속자가 기다리지 않게)."""
    try:
        get_data()
    except Exception as exc:  # noqa: BLE001
        print(f"[경고] 약전 데이터를 미리 읽지 못했습니다: {exc}")


def summary(e):
    return {
        "id": e["id"],
        "ko": e["ko"],
        "en": e["en"],
        "no": e["no"],
        "doc": e["doc"],
        "cat": e["cat"],
        "group": e["group"],
        "part": e["part"],
        "kind": e["kind"],
        "nolink": bool(e.get("nolink")),
    }


# ---- 화면 / API ---------------------------------------------------------------------------
@kp.route("/")
def index():
    d = get_data()
    return render_template(
        "kp.html",
        drug_count=len(d.drug),
        ref_count=len(d.ref),
        loaded=sorted(d.files),
        missing=[n for n in parse_kp.DOCS if n not in d.files],
    )


def _json(payload, max_age=0):
    """큰 목록 응답: 브라우저가 매번 ETag 로 '안 바뀜(304)'만 확인한다. 항목 번호(id)가 데이터 파일/파서가 바뀔 때마다 달라질 수 있어서,
    목록을 몇 분씩 그냥 쓰면 이름과 본문이 어긋난다(옛 목록의 번호로 새 항목을 연다). 그래서 기본은 캐시하지 않고 확인만 한다."""
    resp = jsonify(payload)
    resp.headers["Cache-Control"] = f"public, max-age={max_age}" if max_age else "no-cache"
    resp.add_etag()
    return resp.make_conditional(request)


@kp.route("/api/list")
def api_list():
    d = get_data()
    tab = request.args.get("tab", "drug")
    return _json([summary(e) for e in _tab_entries(d, tab)])


def _tab_entries(d, tab, sorted_drug=True):
    """검색 탭별 항목: drug 의약품각조, method 일반시험법(별표 5), ref 통칙·제제총칙·일반정보(일반시험법 제외)."""
    if tab == "drug":
        return d.drug_sorted if sorted_drug else d.drug
    if tab == "method":
        return [e for e in d.ref if e["doc"] == 5]
    return [e for e in d.ref if e["doc"] != 5]


_DOT_RE = re.compile(r"[·ㆍ・․•]")


def _nodot(s):
    return _DOT_RE.sub("", s)


def _name_search(entries, q, limit=100):
    exact, starts, name_in, group_in = [], [], [], []  # (제목에서만 찾는다: 본문 앞부분(head)은 보지 않는다)
    q = _nodot(q)  # 가운뎃점은 있어도 없어도 같다("시약시액" = "시약·시액")
    for e in entries:
        if e.get("nolink"):
            continue
        nk, ne = _nodot(e["n_ko"]), _nodot(e["n_en"])
        no = e["no"]
        if q == nk or q == ne or (no and q == _nodot(_normalize(f"{no}.{e['ko']}"))):
            exact.append(e)
        elif nk.startswith(q) or ne.startswith(q):
            starts.append(e)
        elif q in nk or q in ne:
            name_in.append(e)
        elif q in _nodot(e.get("n_group", "")):
            group_in.append(e)
    # 분류 제목으로 찾은 품목은 한 분류가 통째로 나오도록(예: 첨가제 174개) 개수 제한 없이 이름순으로 뒤에 붙인다
    group_in.sort(key=lambda e: (e["ko"], e["en"]))
    return (exact + starts + name_in)[:limit] + group_in


@kp.route("/api/search")
def api_search():
    d = get_data()
    q = _normalize(request.args.get("q", ""))
    tab = request.args.get("tab", "drug")
    if not q:
        return jsonify({"items": []})
    items = _name_search(_tab_entries(d, tab, False), q)
    if tab == "drug":  # 의약품등 검색 결과는 전체 목록과 같이, 이름 맨 앞의 한글(괄호·숫자·영문은 건너뜀) 가나다 순으로 보여 준다
        items = sorted(items, key=_drug_sort_key)
    elif tab == "method":  # 일반시험법 검색 결과는 번호 순서(약전 차례)대로: 92. 가 92-2. 보다 앞에 온다
        items = sorted(items, key=lambda e: e["id"])
    return jsonify({"items": [summary(e) for e in items]})


def _snippet(e, q_raw, q_norm, width=46):
    """본문에서 검색어 주변 글을 잘라 <mark> 로 강조한 HTML 로 돌려준다(공백이 달라도 찾는다)."""
    chars = [c for c in q_raw if not c.isspace() and not _DOT_RE.match(c)]
    if not chars:
        return ""
    rx = re.compile(r"[\s·ㆍ・․•]*".join(re.escape(c) for c in chars), re.IGNORECASE)  # 공백·가운뎃점이 사이에 있어도 찾는다
    text = e["text"]
    m = rx.search(text)
    if not m:
        return ""
    s, t = max(0, m.start() - width), min(len(text), m.end() + width)
    esc = lambda x: x.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    pre = "…" if s > 0 else ""
    post = "…" if t < len(text) else ""
    return f"{pre}{esc(text[s:m.start()])}<mark>{esc(m.group(0))}</mark>{esc(text[m.end():t])}{post}".replace("\n", " ")


TEXT_PAGE = 100  # 본문 검색 결과를 한 번에 보내는 개수(파일별)


@kp.route("/api/text")
def api_text():
    """본문 검색: 모든 약전 항목의 본문에서 검색어를 찾는다. 결과는 [별표 1], [별표 2], ... 파일 순서로 묶고, 파일 안에서는 문서에 나오는
    순서대로 보낸다. 파일마다 처음 TEXT_PAGE 개만 보내고, doc/offset 을 주면 그 파일의 다음 결과를 이어서 보낸다."""
    d = get_data()
    q_raw = request.args.get("q", "").strip()
    q = _nodot(_normalize(q_raw))
    if len(q) < 2:
        return jsonify({"groups": []})
    ensure_text_index(d)
    only_doc = request.args.get("doc", type=int)
    docs = {int(x) for x in request.args.get("docs", "").split(",") if x.strip().isdigit()}  # 찾을 파일(별표) 번호들(없으면 전부). 예: 의약품 등 탭은 3,4(의약품각조 제1부·제2부)
    offset = max(0, request.args.get("offset", 0, type=int))
    by_doc = {}
    for e in d.entries:  # d.entries 는 파일 순서, 파일 안에서는 문서 순서다
        if (only_doc is not None and e["doc"] != only_doc) or (docs and e["doc"] not in docs) or e.get("nolink"):
            continue
        c = e["n_text"].count(q)
        if c or q in _nodot(e["n_ko"]) or q in _nodot(e["n_en"]):
            by_doc.setdefault(e["doc"], []).append((e["id"], c))

    def build(doc, hits, start):
        items = []
        for eid, c in hits[start : start + TEXT_PAGE]:
            e = d.entries[eid]
            s = summary(e)
            s["count"] = c
            s["snippet"] = _snippet(e, q_raw, q)
            items.append(s)
        return items

    if only_doc is not None and not request.args.get("groups"):  # groups=1 이면 그 파일 하나만 카드(전체 개수 포함) 모양으로 보낸다(일반시험법 탭 검색)
        return jsonify({"doc": only_doc, "items": build(only_doc, by_doc.get(only_doc, []), offset)})
    groups = []
    for doc in sorted(by_doc):
        hits = by_doc[doc]
        groups.append(
            {
                "doc": doc,
                "label": f"{parse_kp.DOCS[doc][0]} {DOC_LABEL[doc]}",
                "total": len(hits),
                "items": build(doc, hits, 0),
            }
        )
    return jsonify({"groups": groups})


# 하위 시험법 링크: 소화력시험법 안의 "전분소화력시험법", "단백소화력시험법" ... (문단 맨 앞 굵은 이름)은 본문 어디서 인용하든 그 이름 전체가 한 링크가 되고,
# 누르면 소화력시험법을 열어 그 자리로 간다. "소화력시험법의 단백소화력시험법"에서 뒤쪽의 "소화력시험법"만 따로 링크되지 않도록,
# 하위 시험법 이름을 일반 이름 링크 정규식과 한 정규식으로 묶어 긴 이름이 먼저 잡히게 한다.
_SUB_HEAD_RE = re.compile(r'<p class="kp-p"([^>]*)>((?:<span class="kp-mk"[^>]*>(?:(?!</span>).)*</span>)?)<b>([가-힣]+시험법)\s*</b>')


def _sub_methods(d):
    """{정규화한 하위 시험법 이름: (항목 번호, 자리표 id)}. 처음 한 번만 만들고, 하위 이름 + 일반 이름 링크 정규식(d.link_re_all)도 함께 만든다."""
    sm = getattr(d, "sub_methods", None)
    if sm is not None:
        return sm
    sm = {}
    for e in d.ref:
        if e["doc"] == 5 and e["ko"] == "소화력시험법":
            body = zlib.decompress(e["html_z"]).decode("utf-8")
            for m in _SUB_HEAD_RE.finditer(body):
                sm.setdefault(_normalize(m.group(3)), (e["id"], "sm-" + m.group(3)))
    pat = d.link_re.pattern
    if sm:
        pat = "(?<![가-힣])(?:" + "|".join(re.escape(n) for n in sorted(sm, key=len, reverse=True)) + ")|" + pat
    d.link_re_all = re.compile(pat, re.IGNORECASE)
    d.sub_methods = sm
    return sm


def _sub_anchors(body):
    """소화력시험법 본문의 하위 시험법 이름 문단에 자리표(id="sm-이름")를 단다."""
    return _SUB_HEAD_RE.sub(lambda m: m.group(0).replace('<p class="kp-p"', f'<p id="sm-{m.group(3)}" class="kp-p"', 1), body)


def _linkify(d, html_text, self_id):
    """본문 안의 일반시험법/일반정보 이름과 「품목명」에 눌러서 그 항목으로 가는 링크를 단다(태그 안쪽은 건드리지 않는다)."""
    if d.link_re is None:
        return html_text
    sub = _sub_methods(d)
    link_re = d.link_re_all
    parts = re.split(r"(<[^>]*>)", html_text)
    depth_a = 0
    for i, part in enumerate(parts):
        if part.startswith("<"):
            low = part[:3].lower()
            if low == "<a ":
                depth_a += 1
            elif part.lower().startswith("</a"):
                depth_a = max(0, depth_a - 1)
            continue
        if depth_a or not part.strip():
            continue

        def repl(m):
            key = _normalize(m.group(0))
            if key in sub:  # 하위 시험법 이름 전체를 한 링크로: 눌러서 그 하위 항목 자리로 간다
                tid, anchor = sub[key]
                if tid == self_id:
                    return m.group(0)
                return f'<a href="#" class="ref-link" data-id="{tid}" data-anchor="{anchor}">{m.group(0)}</a>'
            tid = d.link_ids.get(key)
            if tid is None or tid == self_id:
                return m.group(0)
            return f'<a href="#" class="ref-link" data-id="{tid}">{m.group(0)}</a>'

        part = link_re.sub(repl, part)

        def drug_repl(m):
            tid = d.drug_by_name.get(_normalize(m.group(2)))
            if tid is None or tid == self_id:
                return m.group(0)
            return f'{m.group(1)}<a href="#" class="ref-link" data-id="{tid}">{m.group(2)}</a>{m.group(3)}'

        parts[i] = re.sub(r"([「｢])([^」｣<>]{1,40})([」｣])", drug_repl, part)
    return "".join(parts)


def _link_words(html_text, words):
    """본문 글(태그·기존 링크 안쪽 제외)에서 앞뒤가 한글이 아닌 낱말 words({낱말: 항목 번호})에 링크를 단다. 이름이 세 글자라 일반 링크(_linkify)에서
    빠진 "표준품", "표준액"을 92번(개요) 항목 안에서만 걸 때 쓴다."""
    # 뒤에는 한글이 바로 이어지지 않거나, 조사("표준품은", "표준액을" ...)만 이어질 때 건다
    rx = re.compile("(?<![가-힣])(" + "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True)) + ")(?=(?:은|는|이|가|을|를|의|와|과|도|에|으로|로)(?![가-힣])|(?![가-힣]))")
    parts = re.split(r"(<[^>]*>)", html_text)
    depth_a = 0
    in_title = False  # 생규집 문서의 소제목("1) 표준품", "2) 시약·시액": span.khp-title)은 링크를 걸지 않는다
    for i, part in enumerate(parts):
        if part.startswith("<"):
            if part[:3].lower() == "<a ":
                depth_a += 1
            elif part.lower().startswith("</a"):
                depth_a = max(0, depth_a - 1)
            elif part.startswith('<span class="khp-title"'):
                in_title = True
            elif in_title and part.lower() == "</span>":
                in_title = False
            continue
        if depth_a or in_title or not part.strip():
            continue
        parts[i] = rx.sub(lambda m: f'<a href="#" class="ref-link" data-id="{words[m.group(1)]}">{m.group(1)}</a>', part)
    return "".join(parts)


# ---- 시약·시액 / 표준액: 한 항목씩 나누어 읽기 --------------------------------------------------
# 92-2 시약·시액, 92-4 표준액 항목은 "이름(굵게) + 설명" 문단이 줄줄이 이어진 한 덩어리다. 이름 문단(내어쓰기 1em, 굵은 이름)마다 한 시약으로 보고
# 이름·설명을 따로 들고 있다가, (1) 본문 속 시약 이름에 마우스를 올리면 그 시약 설명을 팝업으로(/api/reagent/<번호>), (2) 시약 항목에서 그 자리로 바로 가게 한다.
_RG_ENTRIES = {"92-2", "92-3", "92-4"}
# 생약 검색 본문에서 낱말만으로도 링크를 거는 항목(이름이 세 글자라 일반 이름 링크에서는 빠지는 것): 92-1 표준품.
# 표준액은 낱말만으로는 걸지 않는다(92-4 표준액의 개별 용어, 예: "구리표준액"만 시약 링크로 건다)
_RG_WORD_ENTRIES = {"92-1": "표준품"}
# 92-3 용량분석용표준액은 한 표준액이 "가운데 정렬 굵은 이름(0.1 mol/L 수산화나트륨액) + 조제·표정 ..." 문단 묶음이다(위 여백 1.75em). 이름 문단마다 한 항목으로 본다
_RG_START_TITR = re.compile(r'<p class="kp-p kp-c"[^>]*margin-top:1\.75em[^>]*><b>((?:(?!</p>).)*?)</b></p>', re.S)
# 용량분석용표준액 이름: "0.1 mol/L 수산화나트륨액", "1/60 mol/L 브롬산칼륨액", "0.1 mol/L 과염소산"(끝이 액이 아니어도 농도가 앞에 있어 본문에서 틀릴 일이 적다)
_RG_TITR_NAME_RE = re.compile(r"^[\d./]+ ?mol/L \S")


def _rg_start(no):
    return _RG_START_TITR if no == "92-3" else _RG_START
# 한 시약의 시작 문단: 위 여백(margin-top 0.9em)이 있고 굵은 이름으로 시작하는 문단(대부분 첫 줄 내어쓰기가 있지만 없는 것도 있다). 설명이 이어지는 문단(융점 ..., 조작조건 ...)은 위 여백이 없다
_RG_START = re.compile(r'<p class="kp-p[^"]*"[^>]*margin-top:0\.9em[^>]*><b>((?:(?!</p>).)*?)</b>', re.S)
# 본문에서 링크를 걸 이름: 이런 말로 끝나는 시약(용액류)만. "에탄올(95)", "염산" 같은 순수 시약 이름은 본문에 너무 자주 나와 걸지 않는다
_RG_SUFFIXES = ("시액", "시약", "표준액", "표준원액", "완충액", "용액", "지시약")
# 이름 뒤 ", 분무용" 처럼 붙은 말을 본문에서 쓰는 순서("분무용황산시액", "묽은염산시액", "0.1 mol/L 염산시액", "pH 7.0 인산염완충액")로 바꾼 이름도 건다
_RG_ADJ = {"묽은", "무수", "알칼리성", "분무용", "산성", "진한", "강", "정제", "보통", "희석한"}
_RG_NUMQ_RE = re.compile(r"^(?:pH \d+(?:\.\d+)?|[\d.]+ ?(?:mol/L|%))$")
_rg_lock = threading.Lock()


def _rg_plain(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", s).replace("\xa0", " ")).strip()


def _rg_key(name):
    """시약 이름을 견주기 쉽게: 공백 제거, 소문자, 가운뎃점 모양 통일(ㆍ ・ -> ·), 끝의 쉼표·마침표 제거."""
    k = re.sub(r"\s", "", name.replace("&nbsp;", " ")).lower().replace("ㆍ", "·").replace("・", "·")
    return k.rstrip(",.")


def _rg_alias_key(name):
    """본문 이름을 시약에 잇는 열쇠: 공백과 가운뎃점(· ㆍ ・ ․), 가운뎃점 대신 쓴 마침표(.)를 모두 뺀다. 본문에서 "바닐린황산시액", "바닐린 황산시액", "바닐린.황산시액"으로 써도
    "바닐린·황산시액"과 같은 시약으로 본다. 숫자 사이의 소수점("0.1 mol/L")은 그대로 둔다."""
    return re.sub(r"[\s·ㆍ・․]|(?<=\D)\.|\.(?=\D)", "", name)


def _rg_alias_pat(name):
    """시약 이름을 본문에서 찾는 정규식 조각: 공백은 있어도 없어도 되고, 가운뎃점은 (앞뒤 공백을 두고) 있어도, 마침표(.)로 바뀌어도, 없어도 된다."""
    out = []
    for ch in name:
        if ch.isspace():
            out.append(r"\s?")
        elif ch in "·ㆍ・․":
            out.append(r"(?:\s?[·ㆍ・․]\s?|\.|\s?)")
        else:
            out.append(re.escape(ch))
    return "".join(out)


def _rg_popup_html(body):
    """한 시약의 설명(이름 뒤 부분)을 팝업에 넣을 짧은 HTML 로: 표·그림은 빼고, 문단은 div 로."""
    # 복잡한 표(kp-tbl)와 그림은 빼고, 성분 분량을 줄 맞춰 적은 간단한 표(kp-aligntbl)는 둔다
    body = re.sub(r"<div class=\"kp-tblwrap\">.*?</div>|<table(?![^>]*kp-aligntbl).*?</table>|<img[^>]*>", "", body, flags=re.S)
    body = re.sub(r"<p[^>]*>", '<div class="rp">', body)
    body = body.replace("</p>", "</div>")
    body = re.sub(r'<div class="rp">(?:\s|&nbsp;)*</div>', "", body)
    body = re.sub(r"^(?:\s|&nbsp;)+", "", body)
    body = '<div class="rp">' + body if not body.startswith('<div class="rp">') else body
    return re.sub(r'<div class="rp">(?:\s|&nbsp;)*</div>', "", body)


class _Reagents:
    pass


_rg = None


def _rg_cache_file():
    """시약 목록 캐시 파일(.parse_cache). 이름에 코드·약전 hwpx 파일들의 크기/수정 시각이 들어가서 파일이나 코드가 바뀌면 새로 만든다(항목 번호가 달라질 수 있으므로)."""
    h = hashlib.sha1(_SIG.encode())
    h.update(b"rg5" + Path(__file__).read_bytes())
    for docno in sorted(parse_kp.DOCS):
        p = hwpx_path(docno)
        try:
            st = p.stat() if p is not None else None
        except OSError:
            st = None
        h.update(f"{docno}:{st.st_size if st else 0}:{int(st.st_mtime) if st else 0}".encode())
    return CACHE_DIR / f"kp_reagents-{h.hexdigest()[:16]}.pkl"


def _build_reagent_data(d):
    reagents, alias, first = [], {}, {}
    for e in d.ref:
        if e["doc"] != 5 or e["no"] not in _RG_ENTRIES:
            continue
        h = zlib.decompress(e["html_z"]).decode("utf-8")
        starts = list(_rg_start(e["no"]).finditer(h))
        first[e["id"]] = len(reagents)
        for i, m in enumerate(starts):
            end = starts[i + 1].start() if i + 1 < len(starts) else len(h)
            name = _rg_plain(m.group(1))
            rid = len(reagents)
            reagents.append({"eid": e["id"], "label": e["ko"], "name": name, "body": h[m.end():end]})
            base, _, qual = name.partition(", ")
            if not (base.endswith(_RG_SUFFIXES) or (e["no"] == "92-3" and _RG_TITR_NAME_RE.match(base))):
                continue
            if not qual:
                forms = [name]
            elif qual in _RG_ADJ:
                forms = [qual + base]
            elif _RG_NUMQ_RE.match(qual):
                forms = [qual + " " + base]
            else:
                forms = []
            for f in forms:
                if len(f) >= 4:
                    alias.setdefault(f, rid)
    # 생약 검색 본문에서 링크를 걸 일반시험법·일반정보 이름(긴 이름 먼저)과 "표준품"·"표준액" 낱말, 그 항목들의 팝업용 정보(분류, 제목, 본문 앞부분)
    refs = {}
    for e in d.ref:
        if e["doc"] in (5, 6) and len(e["n_ko"]) >= 4 and "개요" not in e["ko"]:
            refs.setdefault(e["n_ko"], e["id"])
    words = {}
    for e in d.ref:
        if e["doc"] == 5 and e["no"] in _RG_WORD_ENTRIES:
            words[_RG_WORD_ENTRIES[e["no"]]] = e["id"]
    refinfo = {}
    for eid in set(refs.values()) | set(words.values()):
        e = d.entries[eid]
        text = re.sub(r"\s+", " ", e.get("text", "")).strip()
        refinfo[eid] = {"cat": e["cat"], "ko": e["ko"], "no": e.get("no", ""), "text": text[:130].strip() + ("…" if len(text) > 130 else "")}
    return {"reagents": reagents, "alias": alias, "first": first, "refs": refs, "words": words, "refinfo": refinfo}


def get_reagents(allow_load=True):
    """시약·시액 목록(한 항목씩 나눈 것)과 본문에서 이름을 찾는 정규식. 약전 전체 데이터를 읽지 않아도 쓸 수 있게 자기 캐시 파일(.parse_cache/kp_reagents-*.pkl)을 둔다:
    캐시가 있으면 그것만 읽고(생약 검색 화면이 약전 데이터를 읽지 않고도 시약 링크를 달 수 있다), 없으면 약전 데이터를 읽어 만들어 저장한다.
    allow_load=False 면 이미 메모리에 있는 것만 돌려주고, 없으면 None(캐시 파일 읽기도 하지 않는다)."""
    global _rg
    if _rg is not None or not allow_load:
        return _rg
    with _rg_lock:
        if _rg is not None:
            return _rg
        path = _rg_cache_file()
        data = None
        try:
            with open(path, "rb") as f:
                data = pickle.load(f)
        except Exception:  # noqa: BLE001  (캐시가 없거나 깨짐 -> 새로 만든다)
            data = None
        if data is None:
            data = _build_reagent_data(get_data())
            try:
                CACHE_DIR.mkdir(exist_ok=True)
                tmp = path.with_suffix(".tmp")
                with open(tmp, "wb") as f:
                    pickle.dump(data, f, protocol=pickle.HIGHEST_PROTOCOL)
                os.replace(tmp, path)
                for old in CACHE_DIR.glob("kp_reagents-*.pkl"):  # 옛 캐시 정리
                    if old != path:
                        old.unlink(missing_ok=True)
            except OSError:
                pass
        r = _Reagents()
        r.reagents = data["reagents"]
        r.first = data["first"]
        # 본문에서 쓰는 이름 -> 시약 번호(공백 없이 찾는다: "0.1 mol/L 염산시액" = "0.1mol/L염산시액")
        r.byname = {}  # 시약 이름(공백 없이, 소문자) -> 시약 번호: "... 참조" 항목의 참조 이름을 그 시약으로 잇는 데 쓴다
        for n, it in enumerate(r.reagents):
            r.byname.setdefault(_rg_key(it["name"]), n)
        r.refinfo = data.get("refinfo", {})
        r.ref_ids = data.get("refs", {})  # 정규화한 이름(공백 없이, 소문자) -> 항목 번호
        r.word_ids = data.get("words", {})
        pats = [r"\s*".join(re.escape(c) for c in n) for n in sorted(r.ref_ids, key=len, reverse=True)]
        # 앞에 한글이 붙어 있으면(다른 이름의 일부) 걸지 않는다. 낱말("표준품", "표준액")은 뒤에 조사만 이어질 때 건다
        josa = r"(?=(?:은|는|이|가|을|를|의|와|과|도|에|으로|로)(?![가-힣])|(?![가-힣]))"
        wpats = [re.escape(w) + josa for w in sorted(r.word_ids, key=len, reverse=True)]
        allp = pats + wpats
        r.ref_rx = re.compile("(?<![가-힣])(" + "|".join(allp) + ")", re.IGNORECASE) if allp else None
        r.alias = {_rg_alias_key(a): n for a, n in data["alias"].items()}
        if data["alias"]:
            pats = [_rg_alias_pat(a) for a in sorted(data["alias"], key=len, reverse=True)]
            r.rx = re.compile("(?<![가-힣])(" + "|".join(pats) + ")(?=(?:은|는|이|가|을|를|의|와|과|도|에|으로|로)(?![가-힣])|(?![가-힣]))")
        else:
            r.rx = None
        _rg = r
        return r


# "이온교환수지, 강산성 참조." 처럼 설명이 "... 참조"로만 끝나는 시약: 머리글(굵은 이름)과 "참조" 사이의 이름에 그 시약으로 가는 링크를 단다
_RG_REF_RE = re.compile(r'(<p id="rg-(\d+)"[^>]*><b>(?:(?!</p>).)*?</b>(?:&nbsp;|\s)*)([^<]+?)(\s*참조\.?\s*)(</p>)', re.S)


def _ref_target(r, name):
    """"... 참조"의 이름(예: "이온교환수지, 강산성")이 가리키는 시약 번호. 없으면 None."""
    name = name.replace("&nbsp;", " ").strip()
    target = r.byname.get(_rg_key(name))
    if target is None:  # 본문 어순으로 쓴 이름("알칼리성구리시액" = "구리시액, 알칼리성"), "박층크로마토그래프용 X" = "X, 박층크로마토그래프용"
        target = r.alias.get(_rg_alias_key(name))
    if target is None and " " in name:
        head, _, rest = name.partition(" ")
        target = r.byname.get(_rg_key(f"{rest}, {head}"))
    return target


# 팝업 설명(_rg_popup_html 결과)에서 "이온교환수지, 강산성 참조." 한 문단만 있는 경우
_RG_POPUP_REF_RE = re.compile(r'(<div class="rp">(?:&nbsp;|\s)*)([^<]+?)(\s*참조\.?\s*)(</div>)')


def _link_popup_refs(r, popup_html, rid):
    """시약 팝업 설명이 "X 참조"이면 X 에 그 시약으로 가는 링크(.rg-link, data-rg)를 단다. 팝업 안에서 누르면 그 시약 설명으로 바뀐다(ref-popup.js)."""
    def repl(m):
        target = _ref_target(r, m.group(2))
        if target is None or target == rid:
            return m.group(0)
        eid = r.reagents[target]["eid"]
        return f'{m.group(1)}<a href="#" class="ref-link rg-link" data-id="{eid}" data-rg="{target}">{m.group(2)}</a>{m.group(3)}{m.group(4)}'

    return _RG_POPUP_REF_RE.sub(repl, popup_html)


# 92-3 용량분석용표준액의 "0.1 mol/L 나트륨메톡시드·1,4-디옥산액 참조." 처럼 굵은 이름 없이 "X 참조." 한 줄만 있는 문단
_RG_REF_PLAIN_RE = re.compile(r'(<p class="kp-p"[^>]*>(?:&nbsp;|\s)*)([^<]+?)(\s*참조\.?\s*)(</p>)')


def _link_reagent_refs(r, html_text):
    def repl(m):
        target = _ref_target(r, m.group(3))
        if target is None or target == int(m.group(2)):
            return m.group(0)
        eid = r.reagents[target]["eid"]
        return f'{m.group(1)}<a href="#" class="ref-link rg-link" data-id="{eid}" data-rg="{target}">{m.group(3)}</a>{m.group(4)}{m.group(5)}'

    def repl_plain(m):
        target = _ref_target(r, m.group(2))
        if target is None:
            return m.group(0)
        eid = r.reagents[target]["eid"]
        return f'{m.group(1)}<a href="#" class="ref-link rg-link" data-id="{eid}" data-rg="{target}">{m.group(2)}</a>{m.group(3)}{m.group(4)}'

    return _RG_REF_PLAIN_RE.sub(repl_plain, _RG_REF_RE.sub(repl, html_text))


def link_reagents_outside(html_text):
    """(생약 검색 쪽에서 쓴다) 생약 본문 HTML 속 시약·시액 이름에 링크를 단다. 이 링크는 ref-link 가 아니라 rg-link 로, 마우스를 올리면 약전의 그 시약 설명 팝업이 뜨고
    누르면 현재 창이 약전 검색 화면(/kp/?rg=번호)의 그 시약 자리로 바로 이동한다."""
    if not html_text:
        return html_text
    r = get_reagents()
    return _link_refs_outside(r, _link_reagents(r, html_text, kp_page=False))


def _link_refs_outside(r, html_text):
    """(생약 검색 쪽) 본문 속 일반시험법·일반정보 이름("박층크로마토그래프법"), 용량분석용표준액, 표준품·표준액 낱말에 링크를 단다. 시약 링크와 같은 rg-link 모양이지만 data-eid(항목 번호)를 가지며,
    마우스를 올리면 그 항목의 분류·제목·본문 앞부분 팝업이 뜨고 누르면 약전 검색 화면(/kp/?id=번호)의 그 항목으로 이동한다."""
    rx = r.ref_rx
    if rx is None or not html_text:
        return html_text
    parts = re.split(r"(<[^>]*>)", html_text)
    depth_a = 0
    in_title = False  # 생규집 문서의 소제목("1) 표준품", "2) 시약·시액": span.khp-title)은 링크를 걸지 않는다
    for i, part in enumerate(parts):
        if part.startswith("<"):
            if part[:3].lower() == "<a ":
                depth_a += 1
            elif part.lower().startswith("</a"):
                depth_a = max(0, depth_a - 1)
            elif part.startswith('<span class="khp-title"'):
                in_title = True
            elif in_title and part.lower() == "</span>":
                in_title = False
            continue
        if depth_a or in_title or not part.strip():
            continue

        def repl(m):
            w = m.group(1)
            eid = r.word_ids.get(w)
            if eid is None:
                eid = r.ref_ids.get(_normalize(w))
            if eid is None:
                return w
            return f'<a href="/kp/?id={eid}" class="rg-link" data-eid="{eid}">{w}</a>'

        parts[i] = rx.sub(repl, part)
    return "".join(parts)


@kp.route("/api/ref/<int:eid>")
def api_ref(eid):
    """생약 검색 본문의 일반시험법·일반정보·표준품·표준액 링크 팝업용: 분류, 제목, 본문 앞부분(약전 전체를 읽지 않고 시약 캐시에서 준다)."""
    r = get_reagents()
    it = r.refinfo.get(eid)
    if it is None:
        abort(404)
    resp = jsonify({"cat": it["cat"], "title": it["ko"], "text": it["text"]})
    resp.headers["Cache-Control"] = "private, no-cache"
    resp.add_etag()
    return resp.make_conditional(request)


def _link_reagents(r, html_text, kp_page=True):
    """본문 글(태그·기존 링크 안쪽 제외)에서 시약·시액 이름에 링크(마우스를 올리면 그 시약 설명 팝업)를 단다."""
    rx = r.rx
    if rx is None:
        return html_text
    parts = re.split(r"(<[^>]*>)", html_text)
    depth_a = 0
    in_title = False  # 생규집 문서의 소제목("1) 표준품", "2) 시약·시액": span.khp-title)은 링크를 걸지 않는다
    for i, part in enumerate(parts):
        if part.startswith("<"):
            if part[:3].lower() == "<a ":
                depth_a += 1
            elif part.lower().startswith("</a"):
                depth_a = max(0, depth_a - 1)
            elif part.startswith('<span class="khp-title"'):
                in_title = True
            elif in_title and part.lower() == "</span>":
                in_title = False
            continue
        if depth_a or in_title or not part.strip():
            continue

        def repl(m):
            rid = r.alias[_rg_alias_key(m.group(1))]
            if not kp_page:
                return f'<a href="/kp/?rg={rid}" class="rg-link" data-rg="{rid}">{m.group(1)}</a>'
            return f'<a href="#" class="ref-link rg-link" data-id="{r.reagents[rid]["eid"]}" data-rg="{rid}">{m.group(1)}</a>'

        parts[i] = rx.sub(repl, part)
    return "".join(parts)


@kp.route("/api/reagent/<int:rid>")
def api_reagent(rid):
    r = get_reagents()
    if not (0 <= rid < len(r.reagents)):
        abort(404)
    it = r.reagents[rid]
    # cat: 시약·시액/표준액 항목이 속한 큰 분류(doc 5 = 일반시험법). 팝업 이름표를 "일반시험법 > 시약·시액"으로 보이는 데 쓴다
    resp = jsonify({"rg": rid, "eid": it["eid"], "cat": DOC_LABEL.get(5, ""), "label": it["label"], "name": it["name"], "html": _link_popup_refs(r, _rg_popup_html(it["body"]), rid)})
    resp.headers["Cache-Control"] = "private, no-cache"
    resp.add_etag()
    return resp.make_conditional(request)


# ---- 92. 표준품, 시약·시액 등 (개요) ------------------------------------------------------------
# 1) ~ 4) 항목 오른쪽에 그 항목의 개수를 괄호로 보이고, 그 아래 "표준품은 ...", "시약은 ..." 같은 문장의 맨 앞 용어(표준품, 시약, 시액 ...)만 굵게 한다.
_OV_TERMS = ("표준품", "시약", "시액", "용량분석용표준액", "표준액", "색의 비교액", "계량기", "용기")
_OV_ITEM_RE = re.compile(r'(<p class="kp-p"><span class="kp-mk"[^>]*>(\d)\)</span>.*?)(</p>)', re.S)
_OV_DESC_RE = re.compile(r'(<p class="kp-p">)(' + "|".join(sorted(map(re.escape, _OV_TERMS), key=len, reverse=True)) + r')((?:은|는)\s)')
_ov_counts = None


def _count_names(html_or_text):
    """쉼표로 이어 쓴 이름 목록의 이름 수. 중괄호({ }) 안의 쉼표는 이름 안의 쉼표라 세지 않는다("... {2,6-디메틸, 글리시돌}")."""
    t = re.sub(r"<[^>]+>", "", html_or_text)
    depth = 0
    segs, cur = [], []
    for i, c in enumerate(t):
        if c == "{":
            depth += 1
        elif c == "}":
            depth = max(0, depth - 1)
        if c == "," and depth == 0 and i + 1 < len(t) and t[i + 1].isspace():
            segs.append("".join(cur))
            cur = []
        else:
            cur.append(c)
    segs.append("".join(cur))
    return len([x for x in segs if x.strip()])


def _overview_counts(d):
    """92번 개요의 1) ~ 4) 항목별 개수: 표준품(이름 수), 시약·시액/용량분석용표준액/표준액(시약 목록 항목 수)."""
    global _ov_counts
    if _ov_counts is not None:
        return _ov_counts
    sub = {x["no"]: x for x in d.ref if x["doc"] == 5 and x["no"].startswith("92-")}
    c = {1: sum(_count_names(p) for p in re.findall(r'<p class="kp-p">(.*?)</p>', zlib.decompress(sub["92-1"]["html_z"]).decode("utf-8"), re.S))}
    r = get_reagents()
    for n, no in ((2, "92-2"), (3, "92-3"), (4, "92-4")):
        c[n] = sum(1 for it in r.reagents if it["eid"] == sub[no]["id"])
    _ov_counts = c
    return c


def _overview_restructure(d, body):
    counts = _overview_counts(d)

    def item(m):
        n = int(m.group(2))
        return f'{m.group(1)} <span class="kp-cnt">({counts[n]:,})</span>{m.group(3)}' if n in counts else m.group(0)

    body = _OV_ITEM_RE.sub(item, body)
    return _OV_DESC_RE.sub(lambda m: f"{m.group(1)}<b>{m.group(2)}</b>{m.group(3)}", body)


# 92-1 표준품: 소제목("표준생약", "유연물질표준품") 오른쪽에 바로 아래 목록의 이름 수를 괄호로 보인다
_STD_HEAD_RE = re.compile(r'(<p class="kp-p"[^>]*><b>[^<]+</b>)(</p>)(<p class="kp-p">(?:(?!</p>).)*</p>)', re.S)


def _std_counts(body):
    return _STD_HEAD_RE.sub(lambda m: f'{m.group(1)} <span class="kp-cnt">({_count_names(m.group(3)):,})</span>{m.group(2)}{m.group(3)}', body)


# ---- 35. 생약시험법의 하위 항목 자리표 -------------------------------------------------------------
# 일반시험법 목록의 '생약시험법' 아래 하위 항목(검체 채취, 분석용 검체 조제, 현미경 시험, 순도시험, 그 아래 가. 이물 ~ 사. 색소)을 누르면, 설명창에서 그 항목 제목이
# 맨 위에 오도록 본문의 그 제목 문단에 번호표(id="sub-...")를 달아 둔다(kp.js 의 METHOD_SUBS 와 짝).
_TM_TOP = (("sample", "검체 채취"), ("prep", "분석용 검체 조제"), ("micro", "현미경 시험"), ("purity", "순도시험"))
_TM_PURITY = (("ibmul", "가"), ("heavy", "나"), ("pesticide", "다"), ("so2", "라"), ("mycotoxin", "마"), ("bap", "바"), ("dye", "사"))


def _tm_anchors(body):
    for key, name in _TM_TOP:
        body = re.sub(r'<p class="kp-p"( style="margin-top:1\.75em"><b>' + re.escape(name) + r'</b>)', rf'<p id="sub-{key}" class="kp-p"\1', body, count=1)
    pos = body.find('id="sub-purity"')
    if pos < 0:
        return body
    for key, letter in _TM_PURITY:  # 순도시험 아래 가. ~ 사. 항목: 차례대로 처음 나오는 머리 문단
        m = re.compile(r'<p class="kp-p"( style="margin-left:2\.18em;text-indent:-2\.18em">\s*<span class="kp-mk"[^>]*>\s*(?:<b>)?\s*' + letter + r'\.)').search(body, pos)
        if not m:
            break
        body = body[:m.start()] + f'<p id="sub-{key}" class="kp-p"' + m.group(1) + body[m.end():]
        pos = m.start() + 10
    return body


_rg_entry_json = {}  # 시약·시액/표준액 항목(약 1MB)의 완성된 응답 글: 열 때마다 본문을 다시 처리하지 않도록(시약 링크로 들어올 때 빨리 열린다) 처음 한 번만 만든다


@kp.route("/api/entry/<int:entry_id>")
def api_entry(entry_id):
    d = get_data()
    if not (0 <= entry_id < len(d.entries)):
        abort(404)
    e = d.entries[entry_id]
    if e.get("nolink"):  # 제목뿐인 항목은 열 내용이 없다
        abort(404)
    cached = _rg_entry_json.get(entry_id)
    if cached is not None:
        resp = Response(cached, mimetype="application/json")
        resp.headers["Cache-Control"] = "private, no-cache"
        resp.add_etag()
        return resp.make_conditional(request)
    body = zlib.decompress(e["html_z"]).decode("utf-8")
    rgs = get_reagents()
    if e["doc"] == 5 and e["no"] in _RG_ENTRIES:
        # 시약마다 첫 문단에 번호표(id)를 달아 둔다(본문 링크의 "항목 열기"가 그 자리로 바로 가도록). 이 항목들 안에서는 시약 링크를 달지 않는다
        counter = [rgs.first[e["id"]]]

        def _tag(m):
            rid = counter[0]
            counter[0] += 1
            return m.group(0).replace("<p ", f'<p id="rg-{rid}" ', 1)

        body = _rg_start(e["no"]).sub(_tag, body)
        body = _link_reagent_refs(rgs, body)
        body = _linkify(d, body, e["id"])
    else:
        if e["doc"] == 5 and e["no"] == "92":
            body = _overview_restructure(d, body)
        elif e["doc"] == 5 and e["no"] == "92-1":
            body = _std_counts(body)
        elif e["doc"] == 5 and e["ko"] == "생약시험법":
            body = _tm_anchors(body)
        elif e["doc"] == 5 and e["ko"] == "소화력시험법":
            body = _sub_anchors(body)
        body = _linkify(d, body, e["id"])
        body = _link_reagents(rgs, body)
    if e["doc"] == 5 and e["no"] == "92":  # 92. 표준품, 시약·시액 등 (개요): 하위 항목 92-1 표준품, 92-4 표준액으로도 링크를 건다
        words = {x["ko"]: x["id"] for x in d.ref if x["doc"] == 5 and x["no"] in ("92-1", "92-4")}
        if words:
            body = _link_words(body, words)
    # 그림 주소 끝에 변환 방식 번호(v)를 붙인다: 변환 방식을 고치면(IMG_PIPE_VER 올림) 브라우저가 하루 동안 보관한 옛 그림(결합선이 빠진 구조식 등)을 쓰지 않고 새로 받는다
    body = re.sub(r'src="(/kp/img/\d+/[A-Za-z0-9_\-]+)(\?[^"]*)?"', lambda m: f'src="{m.group(1)}{m.group(2) + "&amp;" if m.group(2) else "?"}v={IMG_PIPE_VER}"', body)
    out = summary(e)
    out["html"] = body
    # '원문' 버튼을 보일지(원문 PDF 와 위치표가 있는 항목만): 0 이면 없음, 아니면 자르는 방식 번호(주소 끝에 붙여, 방식이 바뀌면 브라우저가 옛 PDF 를 다시 쓰지 않게 한다)
    out["orig"] = ORIG_VER if orig_range(d, e) is not None else 0
    resp = jsonify(out)
    if e["doc"] == 5 and e["no"] in _RG_ENTRIES:
        _rg_entry_json[entry_id] = resp.get_data()
    # 데이터 파일이나 파서가 바뀌면 바로 새 내용이 보이도록, 매번 서버에 "안 바뀜(304)"만 확인한다(ETag)
    resp.headers["Cache-Control"] = "private, no-cache"
    resp.add_etag()
    return resp.make_conditional(request)


# ---- 그림 ---------------------------------------------------------------------------------
def _white_bg_rgb(im):
    """네 모서리가 흰색(이미 투명한 그림이면 투명하지 않은 흰색)인 그림이면 흰 바탕에 얹은 RGB 그림을, 아니면 None 을 돌려준다."""
    from PIL import Image

    w, h = im.size
    pts = ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))
    if im.mode in ("RGBA", "LA"):  # 이미 투명한 부분이 있는 그림: 네 모서리가 투명이면 손댈 것이 없다
        a_band = im.getchannel("A")
        if any(a_band.getpixel(p) < 250 for p in pts):
            return None
        base = Image.new("RGB", im.size, (255, 255, 255))
        base.paste(im.convert("RGBA"), mask=a_band)
        rgb = base
    else:
        rgb = im.convert("RGB")
    if any(min(rgb.getpixel(p)) < 240 for p in pts):
        return None
    return rgb


def _white_to_alpha(im):
    """흰 배경 그림(BMP 구조식)의 흰색을 투명하게 한다. 가장자리 네 모서리가 흰색일 때만 바꾼다(사진 등은 그대로).
    각 점을 "흰 바탕 위에 색을 얹은 것"으로 보고 투명도(=255-가장 어두운 채널)와 원래 색을 되살려, 선 가장자리의 회색이 상자 색과 어우러지게 한다."""
    from PIL import Image

    rgb = _white_bg_rgb(im)
    if rgb is None:
        return im
    w, h = rgb.size
    px = list(rgb.getdata())
    out = []
    append = out.append
    for r, g, b in px:
        m = min(r, g, b)
        if m >= 250:
            append((255, 255, 255, 0))
            continue
        a = 255 - m
        # 흰색(255) 바탕 위에서 알파 a 로 얹은 색: c = (p - 255 * (1 - a/255)) / (a/255) = 255 - (255 - p) * 255 / a
        append((255 - (255 - r) * 255 // a, 255 - (255 - g) * 255 // a, 255 - (255 - b) * 255 // a, a))
    res = Image.new("RGBA", (w, h))
    res.putdata(out)
    return res


def _convert_image(data, ext, crop):
    """BinData 그림 -> (바이트, MIME). 못 바꾸면 None."""
    if ext in ("wmf", "emf"):
        try:
            import kp_wmf

            svg = kp_wmf.to_svg(data, ext)
        except Exception as exc:  # noqa: BLE001
            print(f"[알림] {ext} 그림 변환 실패: {exc}")
            svg = None
        return (svg.encode("utf-8"), "image/svg+xml") if svg else None
    if ext == "ole":  # OLE 개체(ChemDraw 구조식 등): 안에 마지막으로 그려 둔 메타파일을 꺼내 SVG 로
        try:
            import kp_ole
            import kp_wmf

            mf = kp_ole.presentation_metafile(data)
            svg = kp_wmf.to_svg(mf[0], mf[1]) if mf else None
        except Exception as exc:  # noqa: BLE001
            print(f"[알림] OLE 그림 변환 실패: {exc}")
            svg = None
        return (svg.encode("utf-8"), "image/svg+xml") if svg else None
    if ext not in ("png", "jpg", "jpeg", "gif", "bmp"):
        return None
    from PIL import Image

    im = Image.open(io.BytesIO(data))
    im.load()
    if not crop and ext in ("png", "jpg", "jpeg", "gif"):
        # 흰 바탕 그림(구조식·그래프)은 BMP 와 같이 바탕을 투명하게 한다(상자 안 구조식이 흰 사각형으로 보이지 않게). 흰 바탕이 아니면 원본 그대로.
        if im.mode not in ("RGB", "RGBA", "L", "LA"):
            im = im.convert("RGBA" if "transparency" in im.info else "RGB")
        if _white_bg_rgb(im) is None:
            return data, {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif"}[ext]
    if crop:
        l, t, r, b = crop
        w, h = im.size
        box = (int(l * w), int(t * h), max(int(l * w) + 1, int(r * w)), max(int(t * h) + 1, int(b * h)))
        im = im.crop(box)
    if im.mode not in ("RGB", "RGBA", "L", "LA"):
        im = im.convert("RGBA" if "transparency" in im.info else "RGB")
    if im.width > 1600:
        im.thumbnail((1600, 4000))
    im = _white_to_alpha(im)  # 크기를 줄인 다음에 바꾼다(큰 그림은 점 수가 많아 느리다)
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue(), "image/png"


def image_bytes(doc, name, crop_str=""):
    """한 그림을 (바이트, MIME)으로. 변환한 결과는 .parse_cache/kp_img 에 저장해 다음부터 바로 쓴다."""
    crop = None
    if crop_str:
        try:
            crop = tuple(max(0.0, min(1.0, float(x))) for x in crop_str.split(","))
            if len(crop) != 4:
                crop = None
        except ValueError:
            crop = None
    key = f"{doc}-{name}-{(crop_str or 'full').replace(',', '_')}-v{IMG_PIPE_VER}"
    for ext, mime in (("png", "image/png"), ("jpg", "image/jpeg"), ("gif", "image/gif"), ("svg", "image/svg+xml")):
        f = IMG_CACHE_DIR / f"{key}.{ext}"
        if f.is_file():
            return f.read_bytes(), mime
    path = hwpx_path(doc)
    if path is None:
        return None
    with zipfile.ZipFile(path) as z:
        member = next((n for n in z.namelist() if n.startswith(f"BinData/{name}.")), None)
        if member is None:
            return None
        data = z.read(member)
    ext = member.rsplit(".", 1)[-1].lower()
    res = _convert_image(data, ext, crop)
    if res is None:
        return None
    out, mime = res
    try:
        IMG_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        suffix = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/svg+xml": "svg"}[mime]
        (IMG_CACHE_DIR / f"{key}.{suffix}").write_bytes(out)
    except OSError:
        pass
    return out, mime


# ---- 원문(PDF) ----------------------------------------------------------------------------
# "[별표 N] ... (제2026-44호).pdf"(hwpx 를 한글에서 PDF 로 바꾼 것, 이 폴더에 둔다)에서 한 항목의 부분만 보이게 한 PDF 를 만들어 준다.
# 항목 제목이 놓인 자리(쪽, 세로 위치)는 build_kp_orig.py 가 kp_orig_pos.json 에 적어 둔다(PDF 는 1단 쓰기). 한 항목은 자기 제목 자리부터
# 다음 항목(또는 분류 제목) 자리 앞까지이고, 그 범위 밖의 글은 지운다(흰색으로 덮고 글자 제거).
ORIG_POS_FILE = BASE_DIR / "kp_orig_pos.json"
ORIG_CACHE_DIR = CACHE_DIR / "kp_orig"
from orig_pdf import ORIG_TOP, ORIG_VER, cut_pdf as _cut_orig_pdf, svg_clip_to_viewbox as _svg_clip_to_viewbox  # PDF 자르기는 orig_pdf.py (생약 검색과 함께 쓴다)


def entry_keys(ents):
    """항목마다 ('번호|이름', 같은 키가 또 나오면 #번호) 키. build_kp_orig.py 가 위치표를 만들 때와 같은 방식이다."""
    seen = {}
    keys = []
    for e in ents:
        k = f"{e.get('no') or ''}|{e['ko']}"
        seen[k] = seen.get(k, 0) + 1
        keys.append(k if seen[k] == 1 else f"{k}#{seen[k]}")
    return keys


_orig_lock = threading.Lock()
_orig = None


def _orig_index(d):
    """{문서번호: {pdf: 경로, start: {항목 id: 위치}, order: [모든 위치(정렬)]}}. 위치표나 PDF 가 없는 문서는 빠진다."""
    global _orig
    if _orig is not None:
        return _orig
    with _orig_lock:
        if _orig is not None:
            return _orig
        idx = {}
        try:
            import json

            data = json.loads(ORIG_POS_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {"docs": {}}
        for docno_s, info in data.get("docs", {}).items():
            docno = int(docno_s)
            pdf = KP_DIR / info["pdf"]
            if not pdf.is_file():
                continue
            try:
                import pymupdf

                with pymupdf.open(str(pdf)) as doc:
                    if len(doc) != info["pages"]:  # PDF 를 다시 만들어 쪽 수가 달라졌으면(위치표가 낡았다) 쓰지 않는다
                        print(f"[알림] 별표 {docno} PDF 쪽 수가 위치표와 다릅니다. build_kp_orig.py 를 다시 실행하세요.")
                        continue
            except Exception as exc:  # noqa: BLE001
                print(f"[알림] 별표 {docno} PDF 를 열지 못했습니다: {exc}")
                continue
            ents = [e for e in d.entries if e["doc"] == docno]
            by_key = {k: (e["id"]) for k, e in zip(entry_keys(ents), ents)}
            start = {}
            for key, page, y in info["entries"]:
                if key in by_key:
                    start[by_key[key]] = (page, y)
            order = sorted(set(start.values()) | {tuple(m) for m in info.get("marks", [])})
            idx[docno] = {"pdf": pdf, "start": start, "order": order, "pages": info["pages"]}
        _orig = idx
        return idx


def orig_range(d, e):
    """항목 e 의 원문 범위 (시작 위치, 끝 위치 또는 None, 문서 정보). 원문을 보여 줄 수 없으면 None."""
    info = _orig_index(d).get(e["doc"])
    if info is None or e["id"] not in info["start"]:
        return None
    s = info["start"][e["id"]]
    end = next((p for p in info["order"] if p > s), None)
    return s, end, info


def _orig_image_fixes(e):
    """항목 본문의 그림(<img>)을 차례로 훑어, WMF/EMF 그림은 웹 화면에서 쓰는 SVG 바이트를, 그 밖의 그림은 None 을 담은 목록.
    한글이 WMF/EMF 그림을 PDF 로 바꿀 때 그림이 잘려서 들어가는 경우가 있어(예: 슈도에페드린염산염의 화학식), 원문 PDF 의 그 자리에 SVG 를 다시 그린다."""
    import html as _html

    body = zlib.decompress(e["html_z"]).decode("utf-8")
    fixes = []
    for m in re.finditer(r"<img\b[^>]*>", body):
        tag = m.group(0)
        ext = re.search(r'data-ext="(\w+)"', tag)
        src = re.search(r'src="/kp/img/(\d+)/([A-Za-z0-9_\-]+)(?:\?c=([^"]*))?"', tag)
        fix = None
        if ext and ext.group(1) in ("wmf", "emf") and src:
            res = image_bytes(int(src.group(1)), src.group(2), _html.unescape(src.group(3) or ""))
            if res and res[1] == "image/svg+xml":
                fix = res[0]
        fixes.append(fix)
    return fixes if any(fixes) else None


@kp.route("/api/orig/<int:entry_id>")
def api_orig(entry_id):
    """'원문' 버튼: 그 항목 부분만 보이는 약전 원문 PDF."""
    d = get_data()
    if not (0 <= entry_id < len(d.entries)):
        abort(404)
    e = d.entries[entry_id]
    rng = orig_range(d, e)
    if rng is None or e.get("nolink"):
        abort(404)
    start, end, info = rng
    st = info["pdf"].stat()
    fixes = _orig_image_fixes(e)
    fix_sig = hashlib.sha1(b"|".join(f or b"-" for f in fixes)).hexdigest()[:8] if fixes else ""
    key = hashlib.sha1(f"{ORIG_VER}|{info['pdf'].name}|{st.st_size}|{st.st_mtime_ns}|{start}|{end}|{fix_sig}".encode()).hexdigest()[:24]
    # 브라우저는 저장해 두되 열 때마다 서버에 "안 바뀜(304)"만 확인한다(PDF 나 자르는 방식이 바뀌면 바로 새것이 보인다)
    headers = {"Cache-Control": "no-cache", "Content-Disposition": "inline"}

    def respond(data):
        resp = Response(data, mimetype="application/pdf", headers=headers)
        resp.set_etag(key)
        return resp.make_conditional(request)

    cache_file = ORIG_CACHE_DIR / f"{key}.pdf"
    if cache_file.is_file():
        try:
            return respond(cache_file.read_bytes())
        except OSError:
            pass
    title = f"{(e['no'] + '. ') if e.get('no') and e['kind'] == 'ref' else ''}{e['ko']} (대한민국약전 원문)"
    data = _cut_orig_pdf(info["pdf"], start, end, title, fixes)
    try:  # 저장 실패(읽기 전용 폴더 등)는 캐시 없이 계속한다
        ORIG_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = ORIG_CACHE_DIR / f"{key}.{os.getpid()}.{threading.get_ident()}.tmp"
        tmp.write_bytes(data)
        os.replace(tmp, cache_file)
    except OSError as exc:
        print(f"[알림] 원문 pdf 를 저장하지 못했습니다: {exc}")
    return respond(data)


@kp.route("/api/orig_status")
def api_orig_status():
    """'원문' 버튼이 왜 안 보이는지 확인하는 진단: 문서(별표)마다 PDF 파일이 있는지, 쪽수가 위치표와 같은지, 위치표의 항목이 몇 개나 맞는지."""
    import json

    out = {"folder": str(KP_DIR.name), "folder_exists": KP_DIR.is_dir(), "pdf_files": sorted(p.name for p in KP_DIR.glob("*.pdf")) if KP_DIR.is_dir() else []}
    try:
        import pymupdf

        out["pymupdf"] = getattr(pymupdf, "__version__", "ok")
    except Exception as exc:  # noqa: BLE001
        out["pymupdf"] = f"불러오기 실패: {exc}"
    try:
        data = json.loads(ORIG_POS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        out["pos_file"] = f"읽지 못함: {exc}"
        return jsonify(out)
    d = get_data()
    docs = {}
    for docno_s, info in data.get("docs", {}).items():
        docno = int(docno_s)
        pdf = KP_DIR / info["pdf"]
        row = {"pdf": info["pdf"], "exists": pdf.is_file(), "expected_pages": info["pages"]}
        if row["exists"]:
            try:
                import pymupdf

                with pymupdf.open(str(pdf)) as doc:
                    row["actual_pages"] = len(doc)
            except Exception as exc:  # noqa: BLE001
                row["open_error"] = str(exc)
        ents = [e for e in d.entries if e["doc"] == docno]
        keys = set(entry_keys(ents))
        row["entries"] = len(ents)
        row["pos_entries"] = len(info["entries"])
        row["matched"] = sum(1 for k, _p, _y in info["entries"] if k in keys)
        docs[docno_s] = row
    out["docs"] = docs
    out["in_use"] = {str(k): len(v["start"]) for k, v in _orig_index(d).items()}
    return jsonify(out)


@kp.route("/img/<int:doc>/<name>")
def api_image(doc, name):
    if doc not in parse_kp.DOCS or not re.fullmatch(r"[A-Za-z0-9_\-]{1,40}", name):
        abort(404)
    res = image_bytes(doc, name, request.args.get("c", ""))
    if res is None:
        abort(404)
    data, mime = res
    # 그림 변환 방식을 고쳤을 때(예: 구조식 EMF 좌표 변환) 브라우저가 하루 동안 옛 그림을 쓰지 않도록, 매번 서버에 "안 바뀜(304)"만 확인한다(ETag)
    resp = Response(data, mimetype=mime, headers={"Cache-Control": "public, no-cache"})
    resp.add_etag()
    return resp.make_conditional(request)
