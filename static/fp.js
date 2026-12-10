// 식품 검색(/fp) 화면: 탭 '식품원료 검색'("식품에 사용할 수 있는 원료 목록" [별표 1~3])과 탭 '식품중 농약잔류'([별표 4], pest.js).
// 이 파일은 화면 틀과 '식품원료 검색' 탭을 맡고, pest.js 는 이 파일의 detailBox, navSet, setupDropdownKeys 등을 그대로 쓴다.
// 생약 검색·약전 검색과 같은 틀(왼쪽 검색 패널, 오른쪽 설명창, 끌어서 너비 조절, 글자 크기)을 쓴다. 데이터는 서버(/fp/api/*)가 foodmat.json 에서 읽어 준다.
// (왼쪽 패널·설명창 크기 조절 코드는 kp.js 와 같은 동작이다.)
const FP = '/fp';
const input = document.getElementById('fpInput');
const toggle = document.getElementById('fpToggle');
const dropdown = document.getElementById('fpDropdown');
const resultsBox = document.getElementById('fpResults');
const bpEl = document.getElementById('fpBp');
const detailBox = document.getElementById('detail');
const detailPlaceholder = document.getElementById('detailPlaceholder');
const leftPanelEl = document.querySelector('.left-panel');

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
const esc = escapeHtml;

// ---- 왼쪽 패널 너비 / 접기 / 설명창 너비 ------------------------------------------------------------------
function measureTextWidth(text, font) {
  const canvas = measureTextWidth._canvas || (measureTextWidth._canvas = document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  ctx.font = font;
  return ctx.measureText(text).width;
}
// 처음 너비: 검색칸 안내 문구가 잘리지 않고 다 보이는 만큼, 그리고 거르기 줄(별표·분류)이 한 줄에 들어가는 만큼
function computeInitialLeftWidth(leftPanel) {
  const st = getComputedStyle(input);
  const font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
  const w = measureTextWidth(input.placeholder, font) * (parseFloat(st.fontSize) - 1.33) / parseFloat(st.fontSize);  // 안내 문구는 1pt 작게
  const inputNeeded = Math.ceil(w + parseFloat(st.paddingLeft) + parseFloat(st.paddingRight) + parseFloat(st.borderLeftWidth) + parseFloat(st.borderRightWidth) + 4);
  // (거르기 줄의 폭은 패널 폭에 맞춰 줄이므로 여기서 따지지 않는다: 그 줄 때문에 생약 검색 화면보다 패널이 넓어지지 않게)
  // 탭 이름(두 줄 중 긴 줄)이 잘리지 않을 폭
  let tabsNeeded = 0;
  const tabBar = leftPanel.querySelector('.tab-bar');
  if (tabBar) {
    const btns = [...tabBar.querySelectorAll('.tab-btn')];
    btns.forEach(b => {
      const bs = getComputedStyle(b);
      const lines = [...b.querySelectorAll('.tab-line')].map(l => l.textContent);
      const longest = Math.max(0, ...(lines.length ? lines : [b.textContent.trim()]).map(t => measureTextWidth(t, `${bs.fontWeight} ${bs.fontSize} ${bs.fontFamily}`)));
      tabsNeeded += longest + 4 + parseFloat(bs.borderLeftWidth) + parseFloat(bs.borderRightWidth) + 2;
    });
    const cb = tabBar.querySelector('.collapse-btn');
    tabsNeeded += 6 * btns.length + (cb ? cb.offsetWidth || 28 : 0) + 8;
  }
  // 생약 검색 화면의 왼쪽 패널 너비(369px)와 같게 맞춘다(검색칸·탭 이름이 이 너비 안에 들어간다. 더 넓어야 하면 그만큼)
  return Math.ceil(Math.max(inputNeeded, tabsNeeded, 369));
}

(function initPanelResizer() {
  const panelResizer = document.getElementById('panelResizer');
  const wrapEl = document.querySelector('.wrap');
  if (!leftPanelEl || !panelResizer || !wrapEl) return;
  const baseLeftWidth = computeInitialLeftWidth(leftPanelEl);
  leftPanelEl.style.width = baseLeftWidth + 'px';
  syncLeftWidthVar();
  let dragging = false, moved = false, startX = 0, startWidth = 0, lastEv = null;
  // 분할선을 누르면 "100%"(처음 너비 대비 지금 너비), 끄는 동안은 "90%"·"120%"처럼 바뀌는 수치 풍선을 마우스 옆에 보인다
  const widthTip = createPanelWidthTip();
  const pctOf = (w) => Math.round((w / baseLeftWidth) * 100);
  const minWidth = baseLeftWidth / 2;  // 왼쪽으로 줄일 수 있는 한계: 처음 너비의 50%
  const clampWidth = (w) => Math.min(Math.max(minWidth, wrapEl.clientWidth * 0.6), Math.max(minWidth, w));
  const detailWrapEl = document.getElementById('detailWrap');
  // 설명창이 오른쪽 화면 가득(최대 폭)일 때는 분할선을 끌어 오른쪽 화면 폭이 바뀌면 설명창 폭도 그에 맞춰 따라 바뀐다.
  const detailIsMax = () => {
    if (!detailWrapEl || !detailBox.classList.contains('show')) return false;
    const set = /px$/.test(detailBox.style.width) ? parseFloat(detailBox.style.width) : NaN;
    return Math.abs(set - detailWrapEl.getBoundingClientRect().width) <= 1;
  };
  const followDetailMax = () => { detailBox.style.width = '100%'; positionDetailResizer(); };
  const settleDetailMax = () => { detailBox.style.width = detailWrapEl.getBoundingClientRect().width + 'px'; positionDetailResizer(); };
  let followMax = false;
  panelResizer.addEventListener('mousedown', (e) => {
    dragging = true;
    moved = false;
    lastEv = e;
    startX = e.clientX;
    startWidth = parseFloat(leftPanelEl.style.width) || leftPanelEl.getBoundingClientRect().width;
    followMax = detailIsMax();
    panelResizer.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    widthTip.show(pctOf(startWidth), e);
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    moved = true;
    lastEv = e;
    const w = clampWidth(startWidth + (e.clientX - startX));
    leftPanelEl.style.width = w + 'px';
    syncLeftWidthVar();
    if (followMax) followDetailMax(); else positionDetailResizer();
    widthTip.show(pctOf(w), e);
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    panelResizer.classList.remove('dragging');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (moved) widthTip.hide();
    else if (lastEv) widthTip.flash(pctOf(startWidth), lastEv);
    fitAll();
    if (followMax) { settleDetailMax(); followMax = false; }
  });
  // 분할선 더블 클릭: 끌어서 바꾼 너비를 처음 크기(100%)로 되돌린다
  panelResizer.addEventListener('dblclick', (e) => {
    const wasMax = detailIsMax();
    leftPanelEl.style.width = baseLeftWidth + 'px';
    syncLeftWidthVar();
    if (wasMax) { followDetailMax(); settleDetailMax(); }
    fitAll();
    widthTip.flash(100, e);
    e.preventDefault();
  });
})();

(function initLeftPanelCollapse() {
  const panelResizer = document.getElementById('panelResizer');
  const collapseBtn = document.getElementById('leftPanelCollapseBtn');
  if (!leftPanelEl || !panelResizer || !collapseBtn) return;
  const COLLAPSED_WIDTH = 44 * 0.3;
  let savedWidth = null;
  let peekTimer = null;
  function openPeek() {
    if (!leftPanelEl.classList.contains('collapsed')) return;
    clearTimeout(peekTimer);
    leftPanelEl.style.setProperty('--peek-width', savedWidth || '400px');
    leftPanelEl.classList.add('peek');
  }
  function closePeek() {
    clearTimeout(peekTimer);
    leftPanelEl.classList.remove('peek');
    closeAllDropdowns();
  }
  collapseBtn.addEventListener('mouseenter', openPeek);
  leftPanelEl.addEventListener('mouseenter', () => clearTimeout(peekTimer));
  leftPanelEl.addEventListener('mouseleave', () => {
    if (leftPanelEl.classList.contains('peek')) peekTimer = setTimeout(closePeek, 120);
  });
  collapseBtn.addEventListener('click', () => {
    clearTimeout(peekTimer);
    leftPanelEl.classList.remove('peek');
    const collapsed = leftPanelEl.classList.toggle('collapsed');
    if (collapsed) {
      savedWidth = leftPanelEl.style.width;
      leftPanelEl.style.width = COLLAPSED_WIDTH + 'px';
      panelResizer.style.display = 'none';
      collapseBtn.textContent = '▶';
      collapseBtn.title = '왼쪽 화면 펼치기';
      collapseBtn.setAttribute('aria-label', '왼쪽 화면 펼치기');
    } else {
      if (savedWidth) { leftPanelEl.style.width = savedWidth; syncLeftWidthVar(); }
      panelResizer.style.display = '';
      collapseBtn.textContent = '◀';
      collapseBtn.title = '왼쪽 화면 접기';
      collapseBtn.setAttribute('aria-label', '왼쪽 화면 접기');
    }
    fitAll();
  });
})();

// 설명창(.detail)은 항상 오른쪽 화면 가운데에 두고, 왼쪽/오른쪽 모서리를 끌면 가운데를 기준으로 너비가 바뀐다.
// 모서리를 더블 클릭하면: 기본 너비(100%)이면 최대로, 아니면 100%로.
function positionDetailResizer() {
  const detailWrap = document.getElementById('detailWrap');
  const resizerLeft = document.getElementById('detailResizerLeft');
  const resizerRight = document.getElementById('detailResizerRight');
  if (!detailWrap || !resizerLeft || !resizerRight) return;
  const shown = detailBox.classList.contains('show');
  detailWrap.classList.toggle('show', shown);
  if (!shown) return;
  resizerLeft.style.left = detailBox.offsetLeft + 'px';
  resizerRight.style.left = (detailBox.offsetLeft + detailBox.offsetWidth) + 'px';
}

(function initDetailResizer() {
  const detailWrap = document.getElementById('detailWrap');
  const resizerLeft = document.getElementById('detailResizerLeft');
  const resizerRight = document.getElementById('detailResizerRight');
  if (!detailWrap || !resizerLeft || !resizerRight) return;
  let dragging = false, moved = false, centerX = 0, baseWidth = 900, dragSide = 'right', saved = null;
  const widthTip = document.createElement('div');
  widthTip.className = 'detail-width-tip';
  widthTip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(widthTip);

  function showWidthTip(width, e) {
    widthTip.textContent = `${Math.round((width / baseWidth) * 100)}%`;
    widthTip.style.display = 'block';
    const w = widthTip.offsetWidth, h = widthTip.offsetHeight;
    const wantLeft = dragSide === 'left' ? e.clientX - 14 - w : e.clientX + 14;
    widthTip.style.left = Math.min(window.innerWidth - w - 4, Math.max(4, wantLeft)) + 'px';
    widthTip.style.top = Math.min(window.innerHeight - h - 4, Math.max(4, e.clientY - h - 12)) + 'px';
  }
  let hintTimer = null, hintShown = false, lastMouse = null;
  function placeHint(side, e) {
    const w = widthTip.offsetWidth, h = widthTip.offsetHeight;
    const r = (side === 'left' ? resizerLeft : resizerRight).getBoundingClientRect();
    const edgeX = r.left + r.width / 2;
    const wantLeft = side === 'left' ? edgeX - 8 - w : edgeX + 8;
    widthTip.style.left = Math.min(window.innerWidth - w - 4, Math.max(4, wantLeft)) + 'px';
    widthTip.style.top = Math.min(window.innerHeight - h - 4, Math.max(4, e.clientY + 18)) + 'px';
  }
  function showHint(side) {
    if (dragging || !lastMouse) return;
    widthTip.textContent = '끌어서 너비 조절';
    widthTip.style.display = 'block';
    hintShown = true;
    placeHint(side, lastMouse);
  }
  function hideHint() {
    clearTimeout(hintTimer);
    if (hintShown && !dragging) widthTip.style.display = 'none';
    hintShown = false;
  }
  function bindHint(el, side) {
    el.addEventListener('mouseenter', (e) => {
      if (dragging) return;
      lastMouse = e;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => showHint(side), 250);
    });
    el.addEventListener('mousemove', (e) => {
      lastMouse = e;
      if (hintShown && !dragging) placeHint(side, e);
    });
    el.addEventListener('mouseleave', hideHint);
  }
  const clampWidth = (w) => {
    const min = 400;
    return Math.min(Math.max(min, detailWrap.getBoundingClientRect().width), Math.max(min, w));
  };
  function startDrag(resizerEl) {
    return (e) => {
      dragging = true;
      moved = false;
      const rect = detailBox.getBoundingClientRect();
      centerX = rect.left + rect.width / 2;
      saved = { width: detailBox.style.width, maxWidth: detailBox.style.maxWidth, marginLeft: detailBox.style.marginLeft, marginRight: detailBox.style.marginRight };
      detailBox.style.width = rect.width + 'px';
      detailBox.style.maxWidth = '100%';
      detailBox.style.marginLeft = 'auto';
      detailBox.style.marginRight = 'auto';
      baseWidth = Math.min(900, detailWrap.getBoundingClientRect().width);
      dragSide = resizerEl === resizerLeft ? 'left' : 'right';
      hideHint();
      showWidthTip(rect.width, e);
      resizerEl.classList.add('dragging');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'ew-resize';
      e.preventDefault();
    };
  }
  let resetTipTimer = null;
  function resetWidth(e) {
    clearTimeout(hintTimer);
    hintShown = false;
    const wrapW = detailWrap.getBoundingClientRect().width;
    const curW = detailBox.getBoundingClientRect().width;
    const isDefault = Math.abs(curW - Math.min(900, wrapW)) <= 1;
    if (!isDefault) {
      detailBox.style.width = '';
      detailBox.style.maxWidth = '';
      detailBox.style.marginLeft = '';
      detailBox.style.marginRight = '';
    } else {
      detailBox.style.width = wrapW + 'px';
      detailBox.style.maxWidth = '100%';
      detailBox.style.marginLeft = 'auto';
      detailBox.style.marginRight = 'auto';
    }
    positionDetailResizer();
    dragSide = e.currentTarget === resizerLeft ? 'left' : 'right';
    baseWidth = Math.min(900, wrapW);
    showWidthTip(detailBox.getBoundingClientRect().width, e);
    clearTimeout(resetTipTimer);
    resetTipTimer = setTimeout(() => { if (!dragging) widthTip.style.display = 'none'; }, 800);
    e.preventDefault();
  }
  bindHint(resizerLeft, 'left');
  bindHint(resizerRight, 'right');
  resizerLeft.addEventListener('dblclick', resetWidth);
  resizerRight.addEventListener('dblclick', resetWidth);
  resizerLeft.addEventListener('mousedown', startDrag(resizerLeft));
  resizerRight.addEventListener('mousedown', startDrag(resizerRight));
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    moved = true;
    const w = clampWidth(2 * Math.abs(e.clientX - centerX));
    detailBox.style.width = w + 'px';
    positionDetailResizer();
    showWidthTip(w, e);
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    widthTip.style.display = 'none';
    if (!moved && saved) {
      detailBox.style.width = saved.width;
      detailBox.style.maxWidth = saved.maxWidth;
      detailBox.style.marginLeft = saved.marginLeft;
      detailBox.style.marginRight = saved.marginRight;
      positionDetailResizer();
    }
    resizerLeft.classList.remove('dragging');
    resizerRight.classList.remove('dragging');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  });
  window.addEventListener('resize', positionDetailResizer);
})();

// 왼쪽 패널은 따라다니는(sticky) 상태라 내용이 길면 패널 안에서 스크롤되게 높이를 제한한다.
function fitLeftPanelHeight() {
  if (!leftPanelEl) return;
  if (window.matchMedia('(max-width: 860px)').matches || leftPanelEl.classList.contains('collapsed')) {
    leftPanelEl.style.maxHeight = '';
    return;
  }
  const top = Math.max(leftPanelEl.getBoundingClientRect().top, 24);
  leftPanelEl.style.maxHeight = Math.max(200, window.innerHeight - top - 15) + 'px';
  updateLeftPanelScrollGap();
}
function updateLeftPanelScrollGap() {
  leftPanelEl.classList.toggle('has-scroll', leftPanelEl.scrollHeight > leftPanelEl.clientHeight + 1);
  syncLeftWidthVar();
}
// 패널이 스크롤될 때 막대 자리(12px)만큼 상자를 넓히는 kp.css 규칙이 JS 가 정한 너비를 알도록 --lp-w 로 옮겨 둔다.
function syncLeftWidthVar() {
  if (leftPanelEl.style.width && leftPanelEl.style.getPropertyValue('--lp-w') !== leftPanelEl.style.width) {
    leftPanelEl.style.setProperty('--lp-w', leftPanelEl.style.width);
  }
}
window.addEventListener('resize', fitLeftPanelHeight);
window.addEventListener('scroll', fitLeftPanelHeight, { passive: true });
if (leftPanelEl && window.ResizeObserver) {
  const ro = new ResizeObserver(updateLeftPanelScrollGap);
  leftPanelEl.querySelectorAll('.tab-panel, .tab-bar').forEach(el => ro.observe(el));
}

function fitDetailPlaceholderHeight() {
  if (detailPlaceholder.classList.contains('hide')) return;
  const top = detailPlaceholder.getBoundingClientRect().top;
  detailPlaceholder.style.height = Math.max(200, window.innerHeight - top - 15) + 'px';
}
window.addEventListener('resize', fitDetailPlaceholderHeight);

// PC: 배경 그림의 가로 위치를 상단 제목처럼 왼쪽·오른쪽 패널 전체 가로폭의 가운데에 맞춘다.
function centerPlaceholderArt() {
  const ph = detailPlaceholder;
  const wrap = ph.closest('.wrap');
  if (!wrap || ph.classList.contains('hide') || window.matchMedia('(max-width: 860px)').matches) {
    ph.style.removeProperty('--art-shift');
    return;
  }
  const r = ph.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  const shift = Math.min(Math.max(r.left + r.width / 2 - (wr.left + wr.width / 2), 0), r.width * 0.325);
  ph.style.setProperty('--art-shift', shift.toFixed(1) + 'px');
}
window.addEventListener('resize', centerPlaceholderArt);
if (window.ResizeObserver) new ResizeObserver(centerPlaceholderArt).observe(detailPlaceholder);
centerPlaceholderArt();

// 검색 결과 카드는 목록이 길면 화면 아래끝(창 아래 24px 위)까지 늘어난다. 카드가 여럿이면 높이를 나눠 쓴다. 그 안에서 스크롤된다.
function fitResultsHeight() {
  const groups = [...resultsBox.querySelectorAll('.result-group')];
  if (!groups.length || resultsBox.style.display === 'none') return;
  if (window.matchMedia('(max-width: 860px)').matches) {  // 모바일은 페이지 전체가 스크롤되므로 기본 높이를 쓴다
    groups.forEach(g => { g.style.maxHeight = ''; });
    return;
  }
  const top = groups[0].getBoundingClientRect().top;
  if (top <= 0) return;
  const avail = window.innerHeight - top - 15 - 48 * (groups.length - 1);
  groups.forEach(g => { g.style.maxHeight = Math.max(160, avail / groups.length) + 'px'; });
}
window.addEventListener('resize', fitResultsHeight);

function fitDropdownHeight() {
  document.querySelectorAll('.combo-dropdown').forEach(dd => {
    if (dd.style.display !== 'block') return;
    const top = dd.getBoundingClientRect().top;
    dd.style.maxHeight = (mobileListMaxHeight() || Math.max(160, window.innerHeight - top - 15)) + 'px';  // 좁은 화면은 화면 세로의 절반
  });
}
window.addEventListener('resize', fitDropdownHeight);

function fitAll() {
  fitResultsHeight();
  fitDetailPlaceholderHeight();
  fitDropdownHeight();
  fitLeftPanelHeight();
  positionDetailResizer();
}
fitLeftPanelHeight();
fitDetailPlaceholderHeight();

// ---- 설명창 글자 크기(다른 화면과 같은 저장값 'detailZoom') -----------------------------------------------------
const DETAIL_ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
let detailZoomIdx = DETAIL_ZOOM_STEPS.indexOf(1);
try {
  const savedZoom = DETAIL_ZOOM_STEPS.indexOf(parseFloat(localStorage.getItem('detailZoom')));
  if (savedZoom >= 0) detailZoomIdx = savedZoom;
} catch (e) { /* 기본 크기 */ }
function refreshDetailZoomUi() {
  const z = DETAIL_ZOOM_STEPS[detailZoomIdx];
  detailBox.style.setProperty('--detail-zoom', z);
  detailBox.querySelectorAll('.detail-zoom-pct').forEach(s => { s.textContent = Math.round(z * 100) + '%'; s.title = z === 1 ? '' : '더블 클릭하면 100%로'; });
  detailBox.querySelectorAll('.detail-zoom-btn').forEach(b => {
    const dir = Number(b.dataset.dir);
    b.disabled = (dir < 0 && detailZoomIdx === 0) || (dir > 0 && detailZoomIdx === DETAIL_ZOOM_STEPS.length - 1);
    b.title = `${dir < 0 ? '글자 작게' : '글자 크게'} (현재 ${Math.round(z * 100)}%)`;
  });
}
detailBox.addEventListener('dblclick', (e) => {
  if (!e.target.closest('.detail-zoom-pct')) return;
  const base = DETAIL_ZOOM_STEPS.indexOf(1);
  if (detailZoomIdx === base) return;
  detailZoomIdx = base;
  try { localStorage.setItem('detailZoom', '1'); } catch (err) { /* 저장 실패는 무시 */ }
  refreshDetailZoomUi();
  window.getSelection && window.getSelection().removeAllRanges();
});
detailBox.addEventListener('click', (e) => {
  const btn = e.target.closest('.detail-zoom-btn');
  if (!btn || btn.disabled) return;
  detailZoomIdx = Math.min(DETAIL_ZOOM_STEPS.length - 1, Math.max(0, detailZoomIdx + Number(btn.dataset.dir)));
  try { localStorage.setItem('detailZoom', String(DETAIL_ZOOM_STEPS[detailZoomIdx])); } catch (err) { /* 저장 실패는 무시 */ }
  refreshDetailZoomUi();
});

// ---- 상태(브라우저 뒤로/앞으로) ---------------------------------------------------------------------------------
// tab: 보이는 탭, q·i: 식품원료 탭의 검색어와 설명창 원료 번호, pq·pv: 농약잔류 탭의 검색어와 설명창 항목('p:농약번호' / 'f:식품명' / 'r:폐지연번', pest.js 가 채우고 복원한다)
// 설명창에는 원료(i)나 농약 항목(pv) 중 하나만 열려 있다.
// vq·vv: 동물용의약품 탭(vet.js), eq·ev: 설정불필요 물질 탭(vet.js)
const DETAIL_KEYS = ['i', 'pv', 'vv', 'ev'];
let navState = { tab: 'fpTab', q: '', i: null, pq: '', pv: null, vq: '', vv: null, eq: '', ev: null, view: null };
let navLast = JSON.stringify(navState);
let navRestoring = false;
history.replaceState(JSON.parse(navLast), '');
history.scrollRestoration = 'manual';  // 뒤로/앞으로 가기에서 브라우저가 화면 전체를 움직이며 깜빡이지 않게
function navSet(patch, mode = 'push') {
  Object.assign(navState, patch);
  // 설명창에는 항목 하나만 열려 있다: 새 항목을 열면 다른 탭의 항목 표시는 지운다
  if (DETAIL_KEYS.some(k => patch[k] != null)) DETAIL_KEYS.forEach(k => { if (!(k in patch)) navState[k] = null; });
  if (navRestoring) return;
  const s = JSON.stringify(navState);
  if (s === navLast) return;
  navLast = s;
  if (mode === 'replace') history.replaceState(JSON.parse(s), '');
  else history.pushState(JSON.parse(s), '');
}

// ---- 조건(범위·별표·분류) -----------------------------------------------------------------------------------------
const checked = (el) => [...el.querySelectorAll('input:checked')].map(i => i.value);
const scopes = () => ['name', 'sci'];  // 검색 범위: 명칭(기타·시장명칭 포함)과 학명(범위 선택 줄은 없앴다)
const filterQS = () => `bp=${checked(bpEl).join(',') || '0'}`;  // 분류(grp)는 보내지 않으면 서버가 모두로 본다
const JAMO_ONLY = /^[ㄱ-ㆎ\s]+$/;  // 'ㄱ'·'ㅏ' 처럼 글자가 되다 만 자음·모음만 있으면(한글을 치는 도중) 찾지 않는다
const GRP_ORDER = ['식물성', '동물성', '미생물', '기타', ''];
const BP_SHORT = { 1: '별표 1', 2: '별표 2', 3: '별표 3' };
const BP_NAME = { 1: '사용가능 원료', 2: '제한적 사용 원료', 3: '한시적 기준·규격 전환 원료' };
const bpTitle = (bp) => `별표 ${bp}. ${BP_NAME[bp]}`;  // 예: 별표 1. 사용가능 원료
const groupName = (bp, grp) => (bp === 3 ? bpTitle(3) : `${bpTitle(bp)} > ${grp}`);
const tagText = (it) => (it.bp === 3 ? '별표 3' : `별표 ${it.bp} ${it.grp}`);

const cache = {};
async function getJson(url, keep = true) {
  if (keep && cache[url]) return cache[url];
  const res = await fetch(url);
  if (!res.ok) throw new Error(url);
  const data = await res.json();
  if (keep) cache[url] = data;
  return data;
}

// ---- 검색 결과·목록 줄 --------------------------------------------------------------------------------------------
// 찾은 글자에 노란 표시: 줄 글자 안에서 검색어(대소문자 구분 없이)가 그대로 들어 있는 곳만
function hl(text, q) {
  const t = String(text == null ? '' : text);
  const k = (q || '').trim().toLowerCase();
  const at = k ? t.toLowerCase().indexOf(k) : -1;
  if (at < 0) return esc(t);
  return esc(t.slice(0, at)) + '<mark>' + esc(t.slice(at, at + k.length)) + '</mark>' + esc(t.slice(at + k.length));
}
// 학명의 이탤릭체 표시: 원문(식품원료 목록 hwpx)에 이탤릭체로 쓴 글자 그대로 보인다. 어느 글자가 이탤릭체인지는 서버가 학명마다
// ranges(= [시작, 끝, 시작, 끝, …] 글자 위치)로 보내 준다(build_foodmat.py 가 hwpx 에서 읽어 foodmat.json 의 sci_i 에 넣는다).
// 학명 글자를 이탤릭체(<i>)와 검색어 노란 표시(<mark>)를 함께 넣어 HTML 로 만든다(q 가 없으면 이탤릭체만, ranges 가 없으면 보통 글씨)
function sciHtml(text, q, ranges) {
  const t = String(text == null ? '' : text);
  const k = (q || '').trim().toLowerCase();
  const at = k ? t.toLowerCase().indexOf(k) : -1;
  const ital = [];
  for (let n = 0; ranges && n + 1 < ranges.length; n += 2) ital.push([ranges[n], ranges[n + 1]]);
  const cuts = new Set([0, t.length]);
  ital.forEach(([a, b]) => { cuts.add(a); cuts.add(b); });
  if (at >= 0) { cuts.add(at); cuts.add(at + k.length); }
  const pts = [...cuts].filter(p => p >= 0 && p <= t.length).sort((a, b) => a - b);
  let out = '';
  for (let n = 0; n < pts.length - 1; n++) {
    const a = pts[n], b = pts[n + 1];
    if (a === b) continue;
    let s = esc(t.slice(a, b));
    if (ital.some(([x, y]) => a >= x && b <= y)) s = `<i>${s}</i>`;
    if (at >= 0 && a >= at && b <= at + k.length) s = `<mark>${s}</mark>`;
    out += s;
  }
  return out;
}
// 검색 결과 줄의 학명(여럿이면 " / "로 이은 한 줄): 학명마다 받은 이탤릭체 구간을 이은 글자 안의 위치로 옮긴다
function sciLineHtml(it, q) {
  const ranges = [];
  let off = 0;
  it.sci.forEach((s, n) => {
    ((it.sci_i && it.sci_i[n]) || []).forEach(v => ranges.push(v + off));
    off += s.length + 3;  // " / " 의 길이
  });
  return sciHtml(it.sci.join(' / '), q, ranges);
}
function rowHtml(it, q, withTag) {
  // 전체 목록(▾, withTag)은 5천여 줄이라 이름과 분류만 한 줄로 보인다. 기타명칭·학명은 검색 결과 줄에서 보인다
  const alt = !withTag && it.alt.length ? `<span class="ren fp-alt" title="${esc(it.alt.join(', '))}">${hl(it.alt.join(', '), q)}</span>` : '';
  const sci = !withTag && it.sci.length ? `<span class="fp-sci" title="${esc(it.sci.join(' / '))}">${sciLineHtml(it, q)}</span>` : '';
  const tag = withTag ? `<span class="fp-n">${esc(tagText(it))}</span>` : '';
  return `<div class="result-item fp-row" data-i="${it.i}" data-key="${it.i}">
      <span class="fp-main"><span class="rname">${hl(it.name, q)}${it.mk ? '<sup class="pm">※</sup>' : ''}</span>${alt}</span>${tag}${sci}</div>`;
}

let shownI = null;  // 지금 설명창에 보이는 원료(줄에 선택 표시)
function markSelected() {
  [resultsBox, dropdown].forEach(box => box.querySelectorAll('.result-item').forEach(el => el.classList.toggle('selected', shownI !== null && Number(el.dataset.i) === shownI)));
}

function renderResults(data) {
  resultsBox.style.display = 'flex';
  const NONE = '검색 결과가 없습니다.';
  if (!scopes().length) { resultsBox.innerHTML = '<div class="result-group"><div class="empty-msg">검색 범위를 선택하세요.</div></div>'; return; }
  const items = data.items || [];
  if (!items.length) { resultsBox.innerHTML = `<div class="result-group"><div class="empty-msg">${NONE}</div></div>`; return; }
  // 별표·분류별 카드
  const groups = new Map();
  items.forEach(it => {
    const key = `${it.bp}|${it.grp}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  });
  const keys = [...groups.keys()].sort((a, b) => {
    const [ab, ag] = a.split('|'), [bb, bg] = b.split('|');
    return (ab - bb) || (GRP_ORDER.indexOf(ag) - GRP_ORDER.indexOf(bg));
  });
  const q = data.q;
  let html = keys.map(k => {
    const [bp, grp] = k.split('|');
    const rows = groups.get(k);
    return `<div class="result-group"><div class="group-label">${esc(groupName(Number(bp), grp))} (${rows.length})</div>${rows.map(it => rowHtml(it, q, false)).join('')}</div>`;
  }).join('');
  if (data.truncated) html += `<div class="fp-more">검색 결과 ${data.total.toLocaleString()}건 중 앞의 ${items.length.toLocaleString()}건만 보입니다. 검색어를 더 자세히 입력하세요.</div>`;
  resultsBox.innerHTML = html;
  markSelected();
  fitResultsHeight();
}

let seq = 0, timer = null, done = false;
function clearResults() { resultsBox.style.display = 'none'; resultsBox.innerHTML = ''; }
async function doSearch(q) {
  const my = ++seq;
  if (!q || JAMO_ONLY.test(q)) { clearResults(); return null; }
  const sc = scopes();
  if (!sc.length) { renderResults({ q, items: [] }); return null; }
  const data = await getJson(`${FP}/api/search?scope=${sc.join(',')}&${filterQS()}&q=${encodeURIComponent(q)}`, false);
  if (my === seq) renderResults(data);
  return data;
}

// ---- ▾ 전체 목록 -----------------------------------------------------------------------------------------------
// 제목 가로폭을 반으로 나눈 목록(pest.js·vet.js 도 쓴다): a·b = [제목 글자, 줄 html 배열]. 왼쪽 제목에 마우스를 올리면 a 목록을, 오른쪽에 올리면 b 목록을 보여 준다.
// 처음에는 줄이 있는 쪽(둘 다 있으면 왼쪽)을 보인다. 터치 화면은 제목 반쪽을 누르면 바뀐다.
function splitListHtml(a, b) {
  const first = a[1].length || !b[1].length ? 0 : 1;
  const pane = (x, n) => `<div class="dd-pane" data-pane="${n}"${n === first ? '' : ' hidden'}>${x[1].length ? x[1].join('') : '<div class="empty-msg">해당하는 항목이 없습니다.</div>'}</div>`;
  const half = (x, n) => `<span class="dd-half${n === first ? ' on' : ''}" data-pane="${n}">${x[0]}</span>`;
  return `<div class="group-label dd-split">${half(a, 0)}${half(b, 1)}</div>${pane(a, 0)}${pane(b, 1)}`;
}
(function () {
  const go = (ev) => {
    const h = ev.target.closest && ev.target.closest('.dd-half');
    if (!h || h.classList.contains('on')) return;
    const dd = h.closest('.combo-dropdown');
    if (!dd) return;
    dd.querySelectorAll('.dd-half').forEach(x => x.classList.toggle('on', x === h));
    dd.querySelectorAll('.dd-pane').forEach(p => { p.hidden = p.dataset.pane !== h.dataset.pane; });
    dd.querySelectorAll('.kb-active').forEach(e => e.classList.remove('kb-active'));
    dd.scrollTop = 0;
  };
  document.addEventListener('mouseover', go);
  document.addEventListener('click', go);
})();
let openToken = 0;
const pointerPos = { x: -1, y: -1 };
document.addEventListener('mousemove', (ev) => { pointerPos.x = ev.clientX; pointerPos.y = ev.clientY; });
function syncDropdownOpenClass() {
  leftPanelEl.classList.toggle('dropdown-open', [...document.querySelectorAll('.combo-dropdown')].some(d => d.style.display === 'block' && !d.classList.contains('pinned-list')));  // (늘 펼쳐진 고정 카드 목록은 팝업이 아니므로 세지 않는다)
  document.querySelectorAll('.tab-panel').forEach(p => {  // 고정 카드 목록이 보이는 탭은 검색 결과 카드를 숨긴다
    const d = p.querySelector('.combo-dropdown');
    p.classList.toggle('list-card-on', !!d && d.classList.contains('pinned-list') && d.style.display === 'block');
  });
}

// ---- 검색 결과 카드의 닫기(x) 버튼(세 탭 공통: fp.js·pest.js·vet.js) ----------------------------------------------------------
// 결과 카드 제목 맨 오른쪽의 x 버튼: 검색칸을 비운 것과 같다(검색 결과 카드가 닫히고, 핀을 꽂은 목록 카드가 다시 보인다). 설명창은 그대로 둔다.
const CARD_CLOSE_BTN = '<button type="button" class="card-close" aria-label="검색 결과 닫기" title="검색 결과를 닫고 목록 보기"><svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 2 10 10M10 2 2 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>';
function setupCardClose(box, inp) {
  const add = () => box.querySelectorAll('.result-group > .group-label:not(.has-close)').forEach(l => { l.classList.add('has-close'); l.insertAdjacentHTML('beforeend', CARD_CLOSE_BTN); });
  new MutationObserver(add).observe(box, { childList: true });
  add();
  box.addEventListener('click', (ev) => {
    if (!ev.target.closest('.card-close')) return;
    ev.stopPropagation();
    inp.value = '';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }, true);
}

// ---- 목록 카드의 핀(세 탭 공통: fp.js·pest.js·vet.js) -------------------------------------------------------------------
// 카드 제목 맨 오른쪽의 핀 아이콘. 기본은 핀을 꽂은 상태(검색칸 아래에 늘 펼쳐진 고정 카드)이고, 핀을 누르면 카드가 없어지고 검색칸 오른쪽에 ▼ 가 생긴다(▼ 로 여는 팝업).
// 팝업 제목에도 핀이 있어 누르면 다시 고정 카드가 된다. 탭마다 따로 이 브라우저에 기억해 둔다. 고정 카드가 보이는 동안 그 탭의 검색 결과 카드는 숨고,
// 검색어를 입력하면 목록이 숨고 검색 결과가 나온다(검색칸을 비우면 다시 목록).
const ListPin = (function () {
  const KEY = 'fpListPin';
  const pins = (() => {
    const d = { fpTab: true, pestTab: true, vetTab: true };
    try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { return d; }
  })();
  const SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/></svg>';
  const title = (on) => on ? '고정 해제: 목록 카드를 없애고 검색칸 오른쪽 ▼ 로 엽니다' : '고정: 목록을 카드로 항상 보여 줍니다';
  const regs = {};  // 탭 id -> { dd, toggle, input, anchor, open(), hide() }
  const isPinned = (tabId) => !!regs[tabId] && regs[tabId].dd.classList.contains('pinned-list');
  // 목록 제목(첫 .group-label) 맨 오른쪽에 핀 단추를 단다(반으로 나눈 제목은 셋째 칸으로)
  function decorate(tabId) {
    const r = regs[tabId];
    if (!r) return;
    const label = r.dd.querySelector('.group-label');
    if (!label || label.querySelector('.pin-btn')) return;
    const on = !!pins[tabId];
    const btn = `<button type="button" class="pin-btn${on ? ' on' : ''}" aria-pressed="${on}" aria-label="목록 카드 고정" title="${title(on)}">${SVG}</button>`;
    if (label.classList.contains('dd-split')) { label.classList.add('has-pin'); label.insertAdjacentHTML('beforeend', btn); return; }
    label.classList.add('has-pin');
    label.innerHTML = `<span>${label.innerHTML}</span>${btn}`;
  }
  // 목록의 모양: 핀을 꽂았으면 검색 범위 줄 아래의 고정 카드(▼ 단추 없음), 아니면 ▼ 로 여는 팝업(검색칸 안)
  function applyShape(tabId) {
    const r = regs[tabId], tab = document.getElementById(tabId);
    const pinned = !!pins[tabId];
    if (pinned !== r.dd.classList.contains('pinned-list')) {
      r.dd.classList.toggle('pinned-list', pinned);
      tab.classList.toggle('pinned-on', pinned);
      if (pinned) r.anchor.after(r.dd); else r.toggle.after(r.dd);
      syncDropdownOpenClass();
    }
    r.dd.querySelectorAll('.pin-btn').forEach(b => { b.classList.toggle('on', pins[tabId]); b.setAttribute('aria-pressed', pins[tabId]); b.title = title(pins[tabId]); });
  }
  // 고정 카드 목록을 지금 상태(검색어가 비었는가)에 맞춘다: 비었으면 목록을 보이고, 검색어가 있으면 숨긴다
  function sync(tabId) {
    const r = regs[tabId];
    if (!r || !isPinned(tabId)) return;
    if (r.input.value.trim()) r.hide();
    else if (r.dd.style.display !== 'block') r.open();
  }
  function toggle(tabId) {
    pins[tabId] = !pins[tabId];
    try { localStorage.setItem(KEY, JSON.stringify(pins)); } catch (e) { /* 저장 못 해도 이번 화면에서는 그대로 쓴다 */ }
    const r = regs[tabId];
    r.hide();  // 모양이 바뀌면 목록을 새로 그린다(고정 카드로 바뀌면 아래 sync 가 다시 연다)
    applyShape(tabId);
    if (pins[tabId]) sync(tabId);
  }
  return {
    isPinned, decorate, sync, toggle,
    register(tabId, o) {
      regs[tabId] = o;
      applyShape(tabId);
      o.dd.addEventListener('click', (ev) => {
        if (!ev.target.closest('.pin-btn')) return;
        ev.stopPropagation();
        toggle(tabId);
      }, true);
    },
    syncActive() { const p = document.querySelector('.tab-panel.active'); if (p) sync(p.id); },
  };
})();
function closeAllDropdowns() {
  // (고정 카드 목록은 닫지 않는다: 다른 탭으로 갔다 와도 그대로 펼쳐져 있다)
  document.querySelectorAll('.combo-dropdown:not(.pinned-list)').forEach(d => { d.style.display = 'none'; });
  openToken += 1;
  syncDropdownOpenClass();
}
// force: 고정 카드 목록도 숨긴다(검색어를 입력해 검색 결과를 보일 때). 그렇지 않으면 고정 카드 목록은 그대로 둔다
function closeDropdown(force) {
  if (!force && ListPin.isPinned('fpTab')) return;
  openToken += 1;
  dropdown.style.display = 'none';
  syncDropdownOpenClass();
}
async function openDropdown() {
  const my = ++openToken;
  const items = await getJson(`${FP}/api/list?${filterQS()}`);
  if (my !== openToken) return;
  // 이름에 한글이 있으면 한글명 원료, 한글이 하나도 없으면(영문 이름만) 영문명 원료로 나눠, 제목 반쪽에 마우스를 올리면 그 목록을 보여 준다
  const ko = items.filter(it => /[가-힣]/.test(it.name)), en = items.filter(it => !/[가-힣]/.test(it.name));
  dropdown.innerHTML = items.length
    ? splitListHtml([`한글명 원료 목록 (${ko.length.toLocaleString()})`, ko.map(it => rowHtml(it, '', true))], [`영문명 원료 목록 (${en.length.toLocaleString()})`, en.map(it => rowHtml(it, '', true))])
    : '<div class="empty-msg">선택한 별표·분류에 원료가 없습니다.</div>';
  ListPin.decorate('fpTab');
  dropdown.scrollTop = 0;
  dropdown.style.display = 'block';
  syncDropdownOpenClass();
  markSelected();
  // 위아래로 쌓이는 좁은 화면: 검색칸을 화면 위쪽으로 올려 목록이 가려지지 않고 충분히 보이게 한다(고정 카드 목록은 늘 펼쳐져 있으므로 올리지 않는다)
  if (window.matchMedia('(max-width: 860px)').matches && !ListPin.isPinned('fpTab')) input.closest('.search-box').scrollIntoView({ block: 'start', behavior: 'instant' });
  fitDropdownHeight();
}
// 목록 키 조작: ↑↓ 로 고르고 PageUp/PageDown 으로 한 화면씩, Enter 로 열고 Esc 로 닫는다. 검색칸에서 ↓ 를 누르면 목록이 열린다.
// (탭마다 목록(dd)과 검색칸(inp)이 따로라서 탭마다 한 번씩 부른다. pest.js 도 쓴다)
function setupDropdownKeys(dd, inp, openFn, closeFn) {
  const rows = () => [...dd.querySelectorAll('.result-item')].filter(el => !el.closest('[hidden]'));  // 숨겨진 칸(농약/식품 반쪽 제목으로 가려진 목록)의 줄은 뺀다
  const isPinned = () => dd.classList.contains('pinned-list');  // 늘 펼쳐진 고정 카드 목록
  const setActive = (el) => {
    dd.querySelectorAll('.kb-active').forEach(e => e.classList.remove('kb-active'));
    el.classList.add('kb-active');
    el.scrollIntoView({ block: 'nearest' });
  };
  document.addEventListener('keydown', (ev) => {
    if (dd.style.display !== 'block') {
      if (!isPinned() && ev.key === 'ArrowDown' && document.activeElement === inp) { ev.preventDefault(); openFn(); }
      return;
    }
    if (isPinned()) {  // 고정 카드 목록은 키를 검색칸이나 목록에 포커스가 있을 때만 받는다(오른쪽 설명창을 키보드로 넘기는 데 방해하지 않는다). Esc 로 닫지 않는다
      if (ev.key === 'Escape' || !(document.activeElement === inp || dd.contains(document.activeElement))) return;
    } else if (ev.key === 'Escape') { ev.preventDefault(); closeFn(); return; }
    const list = rows();
    if (!list.length) return;
    const cur = list.findIndex(el => el.classList.contains('kb-active'));
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const next = ev.key === 'ArrowDown' ? Math.min(cur + 1, list.length - 1) : Math.max(cur - 1, 0);
      setActive(list[cur < 0 && ev.key === 'ArrowUp' ? 0 : next]);
    } else if (ev.key === 'PageDown' || ev.key === 'PageUp') {
      ev.preventDefault();
      const dir = ev.key === 'PageDown' ? 1 : -1;
      const box = dd.getBoundingClientRect();
      const offset = cur >= 0 ? list[cur].getBoundingClientRect().top - box.top : (dir > 0 ? 0 : dd.clientHeight - 30);
      dd.scrollTop += dir * Math.max(dd.clientHeight - 40, 40);
      const target = box.top + offset;
      let idx = list.findIndex(el => el.getBoundingClientRect().bottom > target + 1);
      if (idx < 0) idx = list.length - 1;
      setActive(list[idx]);
    } else if (ev.key === 'Enter' && cur >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      list[cur].click();
    }
  }, true);
  dd.addEventListener('mousemove', (ev) => {
    if (ev.clientX === pointerPos.x && ev.clientY === pointerPos.y) return;
    const row = ev.target.closest('.result-item');
    if (row && !row.classList.contains('kb-active')) setActive(row);
  });
  dd.addEventListener('mouseleave', () => dd.querySelectorAll('.kb-active').forEach(e => e.classList.remove('kb-active')));  // 마우스 포인터가 목록을 벗어나면 선택띠(반전)가 사라진다
}
setupDropdownKeys(dropdown, input, openDropdown, closeDropdown);
setupCardClose(resultsBox, input);
ListPin.register('fpTab', { dd: dropdown, toggle, input, anchor: bpEl, open: openDropdown, hide: () => closeDropdown(true) });

// ---- 설명창 ------------------------------------------------------------------------------------------------------
function showDetailBox() {
  detailBox.classList.add('show');
  detailPlaceholder.classList.add('hide');
  positionDetailResizer();
}
// 설명창을 연다: 좁은 화면은 설명창 위치로, PC 는 페이지가 아래로 내려가 있으면 맨 위로 부드럽게 스크롤한다(pest.js 도 쓴다)
function _showDetailBox() {
  showDetailBox();
  // (생약·약전 검색과 같게 설명창 바깥 틀(#detailWrap)을 맨 위로 올린다: 아이패드 세로에서는 #detailWrap 의 scroll-margin-top 만큼 위에 여백이 남는다)
  // 설명창이 화면 높이만큼 길면 맨 위로 끌어올리고, 그보다 짧으면 설명창 전체가 보이게 설명창 끝이 화면 아래에 닿도록만 올린다
  if (window.matchMedia('(max-width: 860px)').matches) {
    const behavior = _showDetailBox.instant ? 'instant' : 'smooth';
    // (표를 이어서 채우는 화면이 있어서 호출한 쪽이 내용을 다 채운 뒤에 길이를 재도록 한 틱 미룬다)
    Promise.resolve().then(() => {
      const wrap = document.getElementById('detailWrap') || detailBox;
      const long = wrap.getBoundingClientRect().height >= window.innerHeight - 13;
      wrap.scrollIntoView({ behavior, block: long ? 'start' : 'end' });
    });
  }
  else if (detailBox.getBoundingClientRect().top < 0) window.scrollTo({ top: 0, behavior: 'smooth' });
}
function hideDetail() {
  detailBox.classList.remove('show');
  detailBox.innerHTML = '';
  detailPlaceholder.classList.remove('hide');
  fitDetailPlaceholderHeight();
  shownI = null;
  markSelected();
  positionDetailResizer();
}

// 사용조건: 줄바꿈마다 문단, '<제조 조건>'·'<사용 조건>' 머리말은 새 문단으로 나눠 굵게, '[부위] …' 줄은 부위 이름표를 붙인다
function condHtml(cond) {
  const out = [];
  String(cond || '').split('\n').forEach(line => {
    let part = '';
    const m = line.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (m) { part = m[1]; line = m[2]; }
    const pieces = esc(line).split(/(?=&lt;(?:제조|사용) 조건&gt;)/).filter(s => s.trim());
    pieces.forEach((s, k) => {
      s = s.replace(/^&lt;((?:제조|사용) 조건)&gt;\s*/, '<b class="fp-ch">$1</b> ');
      out.push(`<p class="fp-cond">${k === 0 && part ? `<span class="fp-cp">${esc(part)}</span> ` : ''}${s}</p>`);
    });
  });
  return out.join('');
}
// 설명창 표의 식품 명칭: [별표 4] 농약 잔류허용기준에 같은 이름의 식품이 있으면 그 식품의 '농약 잔류허용기준' 탭 설명으로 가는 링크(pest.js 의 openPestFood)
let pestFoodSetCache = null;
async function getPestFoodSet() {
  if (pestFoodSetCache) return pestFoodSetCache;
  try {
    const list = await (await fetch('/api/pest_foods')).json();
    pestFoodSetCache = new Set(list.map(f => f.name));
  } catch (e) { return new Set(); }  // (못 받았으면 링크 없이 보이고, 다음에 다시 시도한다)
  return pestFoodSetCache;
}
// 사용부위 칸의 생약명(예: 줄기 (노근), 껍질 (진피, 청피)): 생약 검색의 생약명과 같은 이름은 그 생약의 설명으로 가는 링크(/?herb=이름, 같은 창에서 열린다)
let herbNameSetCache = null;
async function getHerbNameSet() {
  if (herbNameSetCache) return herbNameSetCache;
  try {
    const list = await (await fetch('/api/list')).json();
    herbNameSetCache = new Set(list.flatMap(e => String(e.name_only || '').split(/\s+/)).filter(Boolean));  // "스코폴리아근 낭탕근"처럼 이어진 이름은 낱말마다
  } catch (e) { herbNameSetCache = new Set(); }
  return herbNameSetCache;
}
const herbHtml = (herb, names) => herb.split(/\s*,\s*/).filter(Boolean).map(t => (names && names.has(t.replace(/\s+/g, ''))
  ? `<a class="fp-lnk herb-link" href="/?herb=${encodeURIComponent(t.replace(/\s+/g, ''))}" title="생약 검색에서 ${esc(t)} 보기">${esc(t)}</a>` : esc(t))).join(', ');
function partsHtml(parts, names) {
  return parts.map(p => `<span class="fp-part">${esc(p.n)}${p.mk ? '<sup class="pm">※</sup>' : ''}${p.herb ? `<span class="fp-herb">${herbHtml(p.herb, names)}</span>` : ''}</span>`).join('');
}
const infoRow = (label, html) => (html ? `<tr><th>${label}</th><td>${html}</td></tr>` : '');

async function showItem(i, opts = {}) {
  let d;
  try { d = await getJson(`${FP}/api/detail?i=${i}`); } catch (e) { return; }
  const r = d.rec;
  const partMk = r.parts.some(p => p.mk);
  const pestFoods = await getPestFoodSet();
  const pestLink = (name, inner) => `<a href="#" class="fp-lnk fp-pestlink" data-name="${esc(name)}" title="농약 잔류허용기준에서 ${esc(name)} 보기">${inner}</a>`;
  const nameHtml = pestFoods.has(r.name) ? pestLink(r.name, `<b>${esc(r.name)}</b>`) : `<b>${esc(r.name)}</b>`;
  const herbNames = r.parts.some(p => p.herb) ? await getHerbNameSet() : null;  // 생약명이 있는 원료만 생약명 목록을 받아 링크를 건다
  // 표 아래 설명문: '※ 표시' 설명은 ※ 가 붙은 원료에만, 그 밖의 안내(미생물 원료 안내·별표 3 주)는 해당 분류에 늘 붙인다
  const notes = (d.notes || []).filter(t => !/^상기의 ※/.test(t) || r.mk || partMk).filter(t => r.bp !== 3 || r.note3)
    .map(t => `<p class="pest-note">${esc(t)}</p>`).join('');
  const altLabel = r.bp === 3 || r.alt.some(a => /^[A-Za-z]/.test(a)) ? '기타명칭·시장명칭' : '기타명칭';
  const same = d.same.length
    ? `<div class="fp-same"><b>같은 이름의 다른 원료</b>${d.same.map(s => `<a href="#" class="fp-lnk fp-link" data-i="${s.i}">${esc(groupName(s.bp, s.grp))}</a>`).join('')}</div>` : '';
  const ref6 = r.ref6 ? `<div class="pest-see">별표 6(식품 중 농약 및 동물용의약품의 잔류허용기준 설정이 필요없는 물질)의 생약재 목록에 같은 이름의 항목 <b>${esc(r.ref6)}</b>이(가) 올라 있습니다.</div>` : '';
  const body = `
    <div class="fp-chips"><span class="fp-chip">${esc(groupName(r.bp, r.grp))}</span><span class="fp-chip no">고유번호 ${esc(r.no)}</span></div>
    <table class="fp-info"><tbody>
      ${infoRow('명칭', `${nameHtml}${r.mk ? '<sup class="pm">※</sup>' : ''}`)}
      ${infoRow(altLabel, r.alt.map(a => `<span class="fp-tok">${pestFoods.has(a) ? pestLink(a, esc(a)) : esc(a)}</span>`).join(''))}
      ${infoRow(r.grp === '미생물' || !r.sci.some(s => /[A-Za-z]/.test(s)) ? '학명·특성' : '학명', r.sci.map((s, n) => `<span class="fp-tok fp-latin">${sciHtml(s, '', r.sci_i && r.sci_i[n])}</span>`).join(''))}
      ${infoRow(partMk ? '사용부위(생약명)' : '사용부위', partsHtml(r.parts, herbNames))}
      ${infoRow(r.bp === 3 ? '제조·사용 조건' : '사용조건', condHtml(r.cond))}
      ${infoRow('비고', r.rem ? `<p class="fp-cond">${esc(r.rem)}</p>` : '')}
    </tbody></table>
    ${ref6}${same}${notes}`;
  detailBox.classList.remove('sensory-mode');
  detailBox.dataset.itemId = String(r.i);
  detailBox.innerHTML = `
    <div class="detail-header">
      <div class="detail-title-row">
        <div class="detail-name-line">
          <h2>${esc(r.name)}${r.mk ? '<sup class="pm">※</sup>' : ''}<span class="source-badge bp-under">${esc(bpTitle(r.bp))}</span></h2>
          <span class="detail-name-gap" aria-hidden="true"></span>
          <div class="detail-zoom" role="group" aria-label="글자 크기">
            <button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button>
            <span class="detail-zoom-pct" aria-live="polite">100%</span>
            <button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button>
          </div>
        </div>
      </div>
    </div>
    <div class="fp-doc">${body}</div>`;
  refreshDetailZoomUi();
  if (navRestoring) {
    // 뒤로/앞으로 가기로 다시 그릴 때는 화면을 위로 부드럽게 끌어올리지 않는다(화면 전체가 움직여 깜빡이는 것을 막는다)
    detailBox.classList.add('show');
    detailPlaceholder.classList.add('hide');
    positionDetailResizer();
  } else {
    _showDetailBox.instant = !!opts.instant;
    _showDetailBox();
    _showDetailBox.instant = false;
  }
  shownI = r.i;
  markSelected();
  navSet({ i: r.i, q: input.value.trim(), pv: null, view: null });
}

detailBox.addEventListener('click', (ev) => {
  const pl = ev.target.closest('.fp-pestlink');
  if (pl) {  // 식품 명칭: '농약 잔류허용기준' 탭으로 옮겨 검색칸에 이름을 채우고 그 식품의 설명창을 연다
    ev.preventDefault();
    if (window.openPestFood) window.openPestFood(pl.dataset.name);
    return;
  }
  const a = ev.target.closest('.fp-link');
  if (!a) return;
  ev.preventDefault();
  showItem(Number(a.dataset.i));
});
function openRow(row) { if (row) showItem(Number(row.dataset.i)); }
resultsBox.addEventListener('click', (ev) => openRow(ev.target.closest('.result-item')));
dropdown.addEventListener('click', (ev) => {
  const row = ev.target.closest('.result-item');
  if (!row) return;
  if (ListPin.isPinned('fpTab')) {  // 고정 카드 목록: 목록은 그대로 두고 설명창만 연다(검색 결과 카드는 만들지 않는다)
    openRow(row);
    return;
  }
  // 목록에서 고른 항목: 검색칸에 이름을 채우고, 그 이름이 든 결과 카드를 보여 준 뒤 설명창에 연다
  const name = row.querySelector('.rname').firstChild.textContent;
  closeDropdown();
  input.value = name;
  done = true;
  doSearch(name);
  openRow(row);
});

// ---- 검색칸·범위·거르기 -------------------------------------------------------------------------------------------
// 마지막 하나는 해제되지 않는다(아무것도 안 고른 상태를 막는다)
[bpEl].forEach(group => group.addEventListener('change', (ev) => {
  if (!group.querySelector('input:checked')) ev.target.checked = true;
  clearTimeout(timer);
  closeDropdown();
  const q = input.value.trim();
  if (q) doSearch(q);
  else if (ListPin.isPinned('fpTab')) openDropdown();  // 고정 카드 목록은 거른 별표에 맞춰 다시 그린다
}));
toggle.addEventListener('click', () => { if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });
input.addEventListener('click', () => { if (ListPin.isPinned('fpTab')) return; if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });  // 검색칸을 누르면 전체 목록을 펼친다(펼쳐져 있으면 닫는다). 고정 카드 목록은 늘 펼쳐져 있다
input.addEventListener('input', () => {
  done = false;
  clearTimeout(timer);
  closeDropdown(true);
  const q = input.value.trim();
  navSet({ q }, 'replace');  // 검색어는 글자마다 쌓지 않고 현재 기록만 고친다
  if (!q) { clearResults(); ListPin.sync('fpTab'); return; }  // 검색칸을 비우면 고정 카드 목록이 다시 보인다
  timer = setTimeout(() => doSearch(q), 200);
});
// 배타적 선택 칸(체크박스 모양): 하나를 고르면 나머지는 해제되고, 고른 것은 다른 것을 고르기 전에는 해제되지 않는다(pest.js, vet.js 도 쓴다)
function makeExclusive(group, target) {
  group.querySelectorAll('input').forEach(i => { if (i !== target) i.checked = false; });
  target.checked = true;
}
function dismissKeyboard(el) { if (window.matchMedia('(pointer: coarse)').matches) el.blur(); }
input.addEventListener('keydown', async (ev) => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  clearTimeout(timer);
  const q = input.value.trim();
  if (!q) return;
  closeDropdown(true);
  dismissKeyboard(input);
  const data = await doSearch(q);
  done = true;
  if (data && data.items && data.items[0]) showItem(data.items[0].i);
});
let selectAllOnMouseUp = false;
input.addEventListener('mousedown', () => { selectAllOnMouseUp = !!input.value && (done || document.activeElement !== input); });
input.addEventListener('mouseup', (ev) => {
  if (!selectAllOnMouseUp) return;
  selectAllOnMouseUp = false;
  ev.preventDefault();
  input.select();
});
document.addEventListener('click', (ev) => { if (!ev.target.closest('#fpTab .search-box')) closeDropdown(); });

// 뒤로/앞으로 가기: 그 시점의 탭·검색어·검색 결과·설명창을 다시 그린다
async function applyNav(st) {
  navRestoring = true;
  try {
    activateTab(st.tab || 'fpTab');
    const q = st.q || '';
    if (input.value.trim() !== q) {
      clearTimeout(timer);
      closeDropdown();
      input.value = q;
      if (q) await doSearch(q); else clearResults();
    }
    ListPin.syncActive();
    if (st.pv || st.vv || st.ev) { /* 다른 탭의 설명창은 아래 pestRestore·vetRestore·exRestore 가 다시 그린다 */ }
    else if (st.i === null || st.i === undefined) hideDetail();
    else if (st.i !== shownI || !detailBox.querySelector('.fp-doc')) await showItem(st.i);
    if (window.pestRestore) await window.pestRestore(st);
    if (window.vetRestore) await window.vetRestore(st);
    if (window.exRestore) await window.exRestore(st);
  } finally {
    navState = JSON.parse(JSON.stringify(st));
    navLast = JSON.stringify(navState);
    navRestoring = false;
  }
}
window.addEventListener('popstate', (ev) => {
  if (ev.state && ev.state.tab) applyNav(ev.state);
});

// ---- 탭 ------------------------------------------------------------------------------------------------------
const tabButtons = document.querySelectorAll('.tab-btn');
function activateTab(tabId) {
  tabButtons.forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === tabId));
  closeAllDropdowns();
  ListPin.syncActive();  // 고정 카드 목록이 있는 탭이면 목록을 펼친다
  fitAll();
}
tabButtons.forEach(btn => btn.addEventListener('click', () => {
  activateTab(btn.dataset.tab);
  navSet({ tab: btn.dataset.tab });
  const inp = document.querySelector('#' + btn.dataset.tab + ' .search-box input');
  if (inp) inp.focus({ preventScroll: true });
}));

// 다른 화면에서 이름으로 들어오는 주소(/fp/?q=인삼): 그 이름으로 찾아 첫 결과를 연다
(async function openFromUrl() {
  const q = (new URLSearchParams(location.search).get('q') || '').trim();
  if (!q) return;
  input.value = q;
  ListPin.sync('fpTab');  // (검색어가 있으니 고정 카드 목록은 숨는다)
  const data = await doSearch(q);
  done = true;
  history.replaceState(history.state, '', location.pathname);
  if (data && data.items && data.items[0]) await showItem(data.items[0].i, { instant: true });
})();

window.addEventListener('load', () => { fitAll(); input.focus({ preventScroll: true }); });
// 처음 크기(왼쪽 칸 너비, 배경 그림 칸 높이)가 모두 정해졌으니 숨겨 둔 본문을 보인다(templates 의 head 스크립트 참조)
fitAll();
ListPin.syncActive();  // 처음에도 고정 카드 목록(핀을 꽂은 탭)을 펼쳐 둔다
document.documentElement.classList.remove('ui-pending');

// ---- 카드·목록 제목이 길어도 다 보이게 ---------------------------------------------------------------------------
// 카드·목록 맨 위 제목(.group-label, 예: "잔류허용기준 설정이 필요없는 동물용의약품 전체 목록 (14)")은 한 줄로 두는데, 왼쪽 칸보다 길면 잘려 보인다.
// 그런 제목만 글자 크기를 칸에 맞게 줄인다(칸 너비를 바꾸거나 내용이 바뀔 때마다 다시 맞춘다). 칸에 들어가는 제목은 원래 크기 그대로다.
(function fitGroupLabels() {
  if (!leftPanelEl) return;
  let raf = 0;
  const fit = () => {
    raf = 0;
    leftPanelEl.querySelectorAll('.group-label').forEach((el) => {
      el.style.fontSize = '';
      if (el.classList.contains('dd-split')) {  // 반으로 나눈 제목: 글자 크기는 CSS 로 모든 탭이 같게 고정돼 있고(탭을 옮겨도 제목 높이가 안 변한다), 칸을 넘칠 때만 두 쪽을 같이 줄인다
        const halves = [...el.querySelectorAll('.dd-half')];
        halves.forEach(h => { h.style.fontSize = ''; h.style.paddingLeft = ''; h.style.paddingRight = ''; });
        let ratio = 1;
        halves.forEach(h => {
          const hs = getComputedStyle(h);
          const avail = h.clientWidth - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight);
          if (avail <= 0) return;
          const range = document.createRange();
          range.selectNodeContents(h);
          const need = range.getBoundingClientRect().width;
          if (need > avail) ratio = Math.min(ratio, avail / need);
        });
        if (ratio < 1) {
          const base = parseFloat(getComputedStyle(halves[0]).fontSize);
          halves.forEach(h => { h.style.fontSize = Math.max(9, Math.floor(base * ratio * 10) / 10) + 'px'; });
        }
        return;
      }
      const cs = getComputedStyle(el);
      const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (avail <= 0) return;  // 숨겨진 목록
      let need;
      const pinSpan = el.classList.contains('has-pin') ? el.querySelector(':scope > span') : null;
      if (pinSpan) {  // 핀이 달린 제목: 글자 칸(줄임표로 잘려 있을 수 있어 scrollWidth 로 잰다) + 간격 + 핀
        const pin = el.querySelector(':scope > .pin-btn');
        need = pinSpan.scrollWidth + (pin ? pin.offsetWidth + 8 : 0);
      } else {
        const range = document.createRange();
        const closeBtn = el.classList.contains('has-close') ? el.querySelector(':scope > .card-close') : null;
        range.selectNodeContents(el);
        if (closeBtn) range.setEndBefore(closeBtn);  // x 버튼이 있는 결과 카드 제목: 글자 폭만 재고(버튼은 오른쪽 끝에 떨어져 있어 같이 재면 늘 칸에 꽉 차 보여 글자가 줄어든다) 버튼 자리를 더한다
        need = range.getBoundingClientRect().width + (closeBtn ? closeBtn.offsetWidth + 8 : 0);
      }
      if (need > avail) el.style.fontSize = Math.max(9, Math.floor(parseFloat(cs.fontSize) * avail / need * 10) / 10) + 'px';
    });
    mo.takeRecords();  // 방금 바꾼 글자 크기는 다시 맞출 일이 아니다
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(fit); };
  const mo = new MutationObserver(schedule);
  mo.observe(leftPanelEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(leftPanelEl);
  window.addEventListener('resize', schedule);
  schedule();
})();