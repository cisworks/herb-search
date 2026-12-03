// 대한민국약전 검색(/kp) 화면. 생약 검색(app.js)과 같은 틀(왼쪽 검색 패널, 오른쪽 설명창, 끌어서 너비 조절, 글자 크기)을 쓴다.
const KP = '/kp';
const drugInput = document.getElementById('drugInput');
const drugToggle = document.getElementById('drugToggle');
const drugDropdown = document.getElementById('drugDropdown');
const drugResultsBox = document.getElementById('drugResults');
const refInput = document.getElementById('refInput');
const refToggle = document.getElementById('refToggle');
const refDropdown = document.getElementById('refDropdown');
const refResultsBox = document.getElementById('refResults');
const methodInput = document.getElementById('methodInput');
const methodToggle = document.getElementById('methodToggle');
const methodDropdown = document.getElementById('methodDropdown');
const methodResultsBox = document.getElementById('methodResults');
const textResultsBox = document.getElementById('textResults');  // 본문 검색 결과(의약품 등 탭 안, 검색 범위를 '본문'으로 바꿨을 때 drugResults 대신 보인다)
const drugScopeEl = document.getElementById('drugScope');
const textInput = drugInput;  // 본문 검색도 의약품 등 탭의 검색칸을 쓴다
const bodyMode = () => !!drugScopeEl.querySelector('input[value=body]').checked;
const methodScopeEl = document.getElementById('methodScope');
const methodBody = () => !!methodScopeEl.querySelector('input[value=body]').checked;
// 본문까지 찾는 검색인가: 의약품 등 탭(범위 '본문'), 일반시험법 탭(범위 '본문'), 통칙·제제총칙·일반정보 탭(늘 제목+본문)
const isTextSearch = (tab) => (tab === 'drug' && bodyMode()) || (tab === 'method' && methodBody()) || tab === 'ref';
// 전체 목록(▾)이 없는 검색: 의약품 등·일반시험법 탭의 '본문' 범위
const noListMode = (tab) => (tab === 'drug' && bodyMode()) || (tab === 'method' && methodBody());
const detailBox = document.getElementById('detail');
const detailPlaceholder = document.getElementById('detailPlaceholder');
const leftPanelEl = document.querySelector('.left-panel');

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

// ---- 왼쪽 패널 너비 / 접기 / 설명창 너비 (생약 검색과 같은 동작) ------------------------------------------
function measureTextWidth(text, font) {
  const canvas = measureTextWidth._canvas || (measureTextWidth._canvas = document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  ctx.font = font;
  return ctx.measureText(text).width;
}

// 탭 이름: 폭에 따라 보이는 이름이 다르다(.tab-long / .tab-short 중 display 가 none 이 아닌 쪽). 시작할 때는 본문이 visibility:hidden 이라 innerText 가 비어 있으니 쓰지 않는다
function tabLabelText(btn) {
  const spans = [...btn.children].filter(el => getComputedStyle(el).display !== 'none');
  return (spans.length ? spans.map(el => el.textContent).join('') : btn.textContent).trim();
}
// 처음 너비: 검색칸 안내 문구가 잘리지 않고 다 보이는 만큼(가장 긴 안내 문구 기준)
function computeInitialLeftWidth(leftPanel) {
  let inputNeeded = 0;
  [drugInput, refInput, methodInput].forEach(inp => {
    const st = getComputedStyle(inp);
    const font = `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`;
    const w = measureTextWidth(inp.placeholder, font) * (parseFloat(st.fontSize) - 1.33) / parseFloat(st.fontSize);  // 안내 문구는 1pt 작게
    inputNeeded = Math.max(inputNeeded, Math.ceil(w + parseFloat(st.paddingLeft) + parseFloat(st.paddingRight) + parseFloat(st.borderLeftWidth) + parseFloat(st.borderRightWidth) + 4));
  });
  const tabBar = leftPanel.querySelector('.tab-bar');
  // 탭 버튼은 칸이 모자라면 줄어들 수 있어서(scrollWidth 로는 모른다) 탭 이름이 한 줄에 다 들어가는 폭을 직접 잰다
  let tabsNeeded = 0;
  if (tabBar) {
    const btns = [...tabBar.querySelectorAll('.tab-btn')];
    btns.forEach(b => {
      const st = getComputedStyle(b);
      tabsNeeded += measureTextWidth(tabLabelText(b), `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`)
        + parseFloat(st.paddingLeft) + parseFloat(st.paddingRight) + parseFloat(st.borderLeftWidth) + parseFloat(st.borderRightWidth) + 2;
    });
    tabsNeeded += 6 * btns.length + 16;  // 버튼 사이 간격 + 접기 버튼(◀)
  }
  // 생약 검색 화면의 왼쪽 패널 너비(369px)와 같게 맞춘다(안내 문구·탭 이름이 더 넓어야 하면 그만큼)
  return Math.ceil(Math.max(inputNeeded, tabBar ? tabBar.scrollWidth : 0, tabsNeeded, 369));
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
  // 왼쪽으로 줄일 수 있는 한계: 처음 너비의 50%, 그리고 탭 칸들이 제목 글자 폭보다 좁아지지 않는 폭(둘 중 큰 쪽).
  // 탭 폭의 한계는 패널을 아주 좁게 만들어 놓고 탭 줄이 차지하는 폭을 재서 구한다(같은 작업 안에서 되돌리므로 화면이 깜빡이지 않는다).
  let minWidth = baseLeftWidth / 2;
  const measureMinWidth = () => {
    const tabBar = leftPanelEl.querySelector('.tab-bar');
    let tabMin = 0;
    if (tabBar) {
      // 검색 결과 등으로 패널이 스크롤될 때(.has-scroll)는 css 가 폭을 인라인 width 가 아니라 --lp-w 로 정하므로, 그것도 같이 좁혔다 되돌린다
      const saved = leftPanelEl.style.width;
      const savedVar = leftPanelEl.style.getPropertyValue('--lp-w');
      leftPanelEl.style.width = '1px';
      leftPanelEl.style.setProperty('--lp-w', '1px');
      tabMin = Math.ceil(tabBar.scrollWidth);
      leftPanelEl.style.width = saved;
      if (savedVar) leftPanelEl.style.setProperty('--lp-w', savedVar); else leftPanelEl.style.removeProperty('--lp-w');
    }
    minWidth = Math.min(baseLeftWidth, Math.max(baseLeftWidth / 2, tabMin));
  };
  const clampWidth = (w) => {
    const min = minWidth;
    return Math.min(Math.max(min, wrapEl.clientWidth * 0.6), Math.max(min, w));
  };
  panelResizer.addEventListener('mousedown', (e) => {
    dragging = true;
    moved = false;
    lastEv = e;
    startX = e.clientX;
    startWidth = parseFloat(leftPanelEl.style.width) || leftPanelEl.getBoundingClientRect().width;  // 패널 상자는 스크롤 막대 자리(kp.css)만큼 넓어서 getBoundingClientRect 대신 정한 너비를 쓴다
    measureMinWidth();
    followMax = detailIsMax();
    panelResizer.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    widthTip.show(pctOf(startWidth), e);
    e.preventDefault();
  });
  // 설명창이 오른쪽 화면 가득(최대 폭)일 때는 분할선을 끌어 오른쪽 화면 폭이 바뀌면 설명창 폭도 그에 맞춰 따라 바뀐다.
  // (끌어서 정한 설명창 폭은 px 로 고정돼 있어서, 그대로 두면 오른쪽 화면이 좁아질 때 넘치고 넓어질 때 비기 때문.)
  const detailWrapEl = document.getElementById('detailWrap');
  const detailIsMax = () => {
    if (!detailWrapEl || !detailBox.classList.contains('show')) return false;
    // 정해 둔 폭(인라인 px)이 오른쪽 화면 폭과 같을 때만 "최대". 실제로 보이는 폭이 아니라 정해 둔 폭으로 따진다:
    // 오른쪽 화면이 좁아져 설명창이 줄어든 상태(정해 둔 폭 > 보이는 폭)는 최대가 아니므로, 분할선을 되돌리거나 더블클릭하면 정해 둔 폭을 회복한다.
    const set = /px$/.test(detailBox.style.width) ? parseFloat(detailBox.style.width) : NaN;
    return Math.abs(set - detailWrapEl.getBoundingClientRect().width) <= 1;
  };
  const followDetailMax = () => {  // 끄는 동안: 오른쪽 화면 폭 그대로(100%)
    detailBox.style.width = '100%';
    positionDetailResizer();
  };
  const settleDetailMax = () => {  // 끝난 뒤: 다른 기능이 읽는 px 값으로 확정
    detailBox.style.width = detailWrapEl.getBoundingClientRect().width + 'px';
    positionDetailResizer();
  };
  let followMax = false;
  document.addEventListener('mousemove', (e) => {
    if (dragging) {
      moved = true;
      lastEv = e;
      const w = clampWidth(startWidth + (e.clientX - startX));
      leftPanelEl.style.width = w + 'px';
      syncLeftWidthVar();
      if (followMax) followDetailMax();
      else positionDetailResizer();  // 설명창 폭이 오른쪽 화면에 맞춰 줄거나 되돌아오면 모서리 끌개 위치도 따라간다
      widthTip.show(pctOf(w), e);
    }
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    panelResizer.classList.remove('dragging');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (moved) widthTip.hide();
    else if (lastEv) widthTip.flash(pctOf(startWidth), lastEv);  // 끌지 않고 눌렀다 놓기만 하면 잠깐 더 보여 준다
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
      detailBox.style.maxWidth = '100%';  // 'none' 이 아니라 100%: 분할선을 오른쪽으로 끌어 오른쪽 화면이 설명창보다 좁아지면, 오른쪽 끝은 그대로 두고 왼쪽 끝이 밀려와 설명창이 줄어든다(다시 넓어지면 원래 폭으로 돌아온다)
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
  leftPanelEl.style.maxHeight = Math.max(200, window.innerHeight - top - 24) + 'px';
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
  detailPlaceholder.style.height = Math.max(200, window.innerHeight - top - 24) + 'px';
}
window.addEventListener('resize', fitDetailPlaceholderHeight);

// PC: 배경 그림의 가로 위치를 상단 제목처럼 왼쪽·오른쪽 패널 전체 가로폭의 가운데에 맞춘다(그림은 오른쪽 칸 안에 있으므로 그 차이만큼 왼쪽으로 옮긴다).
// 칸이 왼쪽 패널 너비 조절·접기·창 크기 변화로 달라질 때마다 다시 잰다. 그림이 칸 밖으로 나가지 않게 최대 이동량을 둔다. 폰·태블릿 세로 배치(860px 이하)는 옮기지 않는다.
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

// 의약품등 검색 결과 카드는 목록이 길면 화면 아래끝(창 아래 24px 위)까지 늘어난다(통칙·제제·시험법·정보 탭의 카드와 같다). 그 안에서 스크롤된다.
function fitDrugResultsHeight() {
  [drugResultsBox, methodResultsBox].forEach((box) => {  // 의약품 등 탭과 일반시험법 탭의 검색 결과 카드
    const g = box.querySelector('.result-group');
    if (!g || box.style.display === 'none') return;
    if (window.matchMedia('(max-width: 860px)').matches) {  // 모바일은 페이지 전체가 스크롤되므로 기본 높이를 쓴다
      g.style.maxHeight = '';
      return;
    }
    const top = g.getBoundingClientRect().top;
    if (top <= 0) return;  // 숨겨진 탭 등 위치를 잴 수 없을 때
    g.style.maxHeight = Math.max(160, window.innerHeight - top - 24) + 'px';
  });
}
window.addEventListener('resize', fitDrugResultsHeight);

function fitAll() {
  fitDrugResultsHeight();
  if (typeof fitRefResultsHeight === 'function') fitRefResultsHeight();
  fitDetailPlaceholderHeight();
  fitDropdownHeights();
  fitLeftPanelHeight();
  positionDetailResizer();
}
fitLeftPanelHeight();
fitDetailPlaceholderHeight();

// ---- 목록(드롭다운) ------------------------------------------------------------------------------
let requestSeq = 0;
const listCache = {};
async function getList(tab) {
  if (!listCache[tab]) {
    const res = await fetch(`${KP}/api/list?tab=${tab}`);
    listCache[tab] = await res.json();
  }
  return listCache[tab];
}

// 오른쪽 설명창 이름 오른쪽의 파일 구분: 각조 제2부는 분류까지 "각조 제2부 · 5) 첨가제" 처럼 보인다. 글자 크기 버튼이 이 글자 끝에 이어진다.
function detailPartHtml(it) {
  if (it.kind === 'drug') {
    const text = it.doc === 4 && it.group ? `${it.part} ${it.group}` : it.part;
    return `<span class="source-part">${escapeHtml(text)}</span>`;
  }
  return `<span class="source-part">${escapeHtml(it.cat)}</span>`;
}

function sourceBadge(it) {
  // "KP" 배지는 두지 않는다(약전 검색 화면은 전부 KP 라서 구분할 필요가 없다). 파일 구분 글자만 보인다.
  if (it.kind === 'drug') return `<span class="source-part">${escapeHtml(it.part)}</span>`;
  return `<span class="source-part">${escapeHtml(it.cat)}</span>`;
}

// 별표 4(의약품각조 제2부) 품목의 분류("2) 생물학적제제 등" 등): 목록의 이름 아래 줄에 보인다. 별표 3 품목("의약품")은 분류줄이 없다.
// 이름 줄 안의 '각조 제2부' 배지 바로 뒤에 이어서 붙는다.
function groupLineHtml(it) {
  return it.kind === 'drug' && it.doc === 4 && it.group ? `<span class="rgrp">${escapeHtml(it.group)}</span>` : '';
}

// 목록/결과 한 줄: 한글명(+ 번호). 영문명은 목록에 보이지 않는다(상세 화면에서만 보인다)
const isSubNo = (no) => /^\d+-\d+$/.test(no || '');  // "92-1" 처럼 상위 번호에 딸린 번호
// 상위 항목에 딸린 하위 항목인가: 일반시험법 92-1. ~ 92-8.(92. 의 하위), 제제총칙 1. ~ 11.(Ⅱ. 제제 각조의 하위)
const isSubItem = (it) => it.kind === 'ref' && (isSubNo(it.no) || (it.doc === 2 && /^\d+$/.test(it.no || '')));
function rowHtml(it, withBadge) {
  const en = '';
  if (it.kind === 'ref') {
    // 통칙·제제총칙·일반시험법·일반정보 항목: 번호는 따로 두고 이름(+영문명)은 한 덩어리로 흘러, 두 줄 이상이면 단어 단위로 줄바꿈되고
    // 둘째 줄부터 번호 뒤 첫 글자 위치에 맞춰 들여 쓴다(번호/이름 칸 구조는 CSS .ref-row)
    const no = it.no ? `<span class="rno">${escapeHtml(it.no)}.</span>` : '';
    // 본문이 없는 제목뿐인 항목(Ⅱ. 제제 각조)은 줄만 보이고 누를 수 없다(링크 없음)
    const sub = isSubItem(it) ? ' ref-sub' : '';  // 92-1. ~ 92-8. 은 92. 의 하위 항목(글자 조금 작게, 들여쓰기)
    if (it.nolink) return `<div class="result-item ref-row${sub} no-link">${no}<span class="rtext"><span class="rname">${escapeHtml(it.ko)}</span>${en}</span></div>`;
    return `<div class="result-item ref-row${sub}" data-id="${it.id}">${no}<span class="rtext"><span class="rname">${escapeHtml(it.ko)}</span>${en}</span></div>`;
  }
  const no = '';
  return `<div class="result-item" data-id="${it.id}"><span class="rname">${no}${escapeHtml(it.ko)}${withBadge ? sourceBadge(it) : ''}${groupLineHtml(it)}</span></div>`;
}

// 전체 목록의 '분류별' 보기: 켜면 "의약품 각조 제1부"와 "의약품 각조 제2부"(그 안은 2) 생물학적제제 등 ... 6) 의약외품 분류별)만 + 로 접혀 보이고,
// + 를 누르면 그 아래 품목이 펼쳐진다. 선택은 이 브라우저에 기억해 둔다.
const CLS_KEY = 'kpClsMode';
function loadClsMode() { try { return localStorage.getItem(CLS_KEY) === '1'; } catch (e) { return false; } }
function saveClsMode(on) { try { localStorage.setItem(CLS_KEY, on ? '1' : '0'); } catch (e) { /* 저장 못 해도 이번 화면에서는 그대로 쓴다 */ } }
let clsMode = loadClsMode();
function clsNode(title, count, inner, open, headAttrs = '') {
  return `<div class="cls-node"><div class="cls-head"${headAttrs} role="button" tabindex="0" aria-expanded="${open ? 'true' : 'false'}"><span class="cls-sign">${open ? '−' : '+'}</span><span class="cls-name">${escapeHtml(title)}</span><span class="cls-count">(${count})</span></div><div class="cls-body"${open ? '' : ' hidden'}>${inner}</div></div>`;
}
function groupedDrugHtml(items) {
  const part1 = items.filter(it => it.doc === 3);
  const part2 = items.filter(it => it.doc === 4);
  const groups = [];
  part2.forEach(it => {
    let g = groups.find(x => x.name === it.group);
    if (!g) groups.push(g = { name: it.group, items: [] });
    g.items.push(it);
  });
  groups.sort((a, b) => a.name.localeCompare(b.name, 'ko'));  // "2) ...", "3) ..." 번호 순
  const inner2 = groups.map(g => clsNode(g.name, g.items.length, g.items.map(it => rowHtml(it, false)).join(''), false)).join('');
  // 제2부는 분류별 보기를 켤 때마다 항상 펼쳐져 나온다(그 안의 2)~6) 분류는 접힌 채)
  return clsNode('의약품 각조 제1부', part1.length, part1.map(it => rowHtml(it, false)).join(''), false)
    + clsNode('의약품 각조 제2부', part2.length, inner2, true);
}

function dropdownHtml(tab, items) {
  if (tab === 'drug') {
    const label = `<div class="group-label"><span>의약품각조 전체 목록 (${items.length})</span><label class="cls-check"><input type="checkbox" id="clsCheck"${clsMode ? ' checked' : ''}> 분류별</label></div>`;
    return label + (clsMode ? groupedDrugHtml(items) : items.map(it => rowHtml(it, true)).join(''));
  }
  if (tab === 'method') {  // 일반시험법 탭: 시험법 전체 목록(번호·이름 줄)
    return `<div class="group-label"><span>일반시험법 전체 목록 (${items.length})</span></div>` + refRowsHtml(items, false, true);
  }
  // 목록에는 문서 셋("[별표 1] 통칙", "[별표 2] 제제총칙", "[별표 6] 일반정보")이 +/− 기호 없이 한 줄씩 나온다.
  // 문서 이름 줄을 누르면 그 문서를 고른다(검색칸에 문서 이름, 아래 카드에 그 문서의 항목들). 항목은 카드에서 고른다.
  const cats = [];
  items.forEach(it => {
    if (!cats.some(x => x.cat === it.cat)) cats.push({ cat: it.cat, doc: it.doc });
  });
  return cats.map(c => `<div class="result-item" data-cat="${escapeHtml(c.cat)}"><span class="rname">[별표 ${c.doc}] ${escapeHtml(c.cat)}</span></div>`).join('');
}

// 통칙/제제총칙/일반시험법/일반정보 항목 줄들(제제총칙은 투여 경로별 소제목 포함). showCat: 문서 이름 구분줄을 넣을지
// 일반시험법 목록의 '생약시험법' 아래 하위 항목(검체 채취 ~ 순도시험, 순도시험 아래 가. 이물 ~ 사. 색소). 항목(entry)이 아니라 같은 문서(생약시험법)의 한 자리를 가리키는 줄이다:
// 누르면 설명창에 생약시험법을 열고 그 항목 제목이 맨 위에 오게 한다(본문의 번호표 id="sub-키", 서버 kp_site._tm_anchors 와 짝).
const METHOD_SUBS = [
  { key: 'sample', name: '검체 채취', level: 1 },
  { key: 'prep', name: '분석용 검체 조제', level: 1 },
  { key: 'micro', name: '현미경 시험', level: 1 },
  { key: 'purity', name: '순도시험', level: 1 },
  { key: 'ibmul', mk: '가.', name: '이물', level: 2 },
  { key: 'heavy', mk: '나.', name: '중금속', level: 2 },
  { key: 'pesticide', mk: '다.', name: '잔류농약', level: 2 },
  { key: 'so2', mk: '라.', name: '이산화황', level: 2 },
  { key: 'mycotoxin', mk: '마.', name: '곰팡이독소', level: 2 },
  { key: 'bap', mk: '바.', name: '벤조피렌', level: 2 },
  { key: 'dye', mk: '사.', name: '색소', level: 2 },
];
// 목록(▾)에서 '생약시험법'과 '순도시험' 줄 오른쪽의 +/− 버튼: 그 아래 하위 항목 줄을 접고 편다(true = 펼침). 목록을 다시 열어도 유지한다
const methodFold = { tm: true, purity: true };
function foldSignHtml(key, open = methodFold[key]) {
  return `<span class="cls-sign fold-sign" data-fold="${key}" role="button" aria-label="${open ? '하위 항목 접기' : '하위 항목 펼치기'}" title="${open ? '하위 항목 접기' : '하위 항목 펼치기'}">${open ? '−' : '+'}</span>`;
}
function methodSubRowHtml(s, withSign) {
  return `<div class="result-item ref-row ref-sub tm-sub${s.level === 2 ? ' ref-sub2 tm-sub2' : ' tm-sub1'}${withSign && s.key === 'purity' ? ' has-fold' : ''}" data-sub="${s.key}">${s.mk ? `<span class="rno">${s.mk}</span>` : ''}<span class="rtext"><span class="rname">${escapeHtml(s.name)}</span></span>${withSign && s.key === 'purity' ? foldSignHtml('purity') : ''}</div>`;
}
function methodSubRowsHtml() {
  return METHOD_SUBS.map(s => methodSubRowHtml(s, true)).join('');
}
// 접힌 상태에 맞춰 하위 항목 줄을 숨기고 +/− 표시를 고친다(목록 root 안에서)
function applyMethodFold(root, state = methodFold) {
  root.querySelectorAll('.result-item[data-sub]').forEach((r) => {
    const s = METHOD_SUBS.find(x => x.key === r.dataset.sub);
    r.hidden = !state.tm || (s && s.level === 2 && !state.purity);
  });
  root.querySelectorAll('.fold-sign').forEach((sg) => {
    const open = state[sg.dataset.fold];
    sg.textContent = open ? '−' : '+';
    const t = open ? '하위 항목 접기' : '하위 항목 펼치기';
    sg.title = t;
    sg.setAttribute('aria-label', t);
  });
}
// 하위 항목을 골랐을 때 카드(검색 결과)에 "생약시험법" 줄 아래로 그 항목까지의 계층(순도시험 > 가. 이물 ...)을 보인다. 고른 줄은 .sub-picked
// anchor 가 'all' 이면(목록에서 '생약시험법' 자체를 고른 경우) 모든 하위 항목(검체 채취 ~ 순도시험, 가. 이물 ~ 사. 색소)을 펼쳐 보인다
function renderMethodPath(anchor, entryId) {
  const row = methodResultsBox.querySelector(`.result-item[data-id="${entryId}"]`);
  if (!row || row.classList.contains('text-hit')) return;  // (본문 검색 결과 카드에는 붙이지 않는다)
  const key = String(anchor || '').replace(/^sub-/, '');
  const all = key === 'all';
  if (!all && methodResultsBox.querySelectorAll('.result-item[data-sub]').length === METHOD_SUBS.length) {
    // 카드에 모든 하위 항목이 이미 펼쳐져 있으면(생약시험법을 고른 경우) 줄을 다시 그리지 않고 고른 줄 표시만 옮긴다(목록이 줄어들지 않는다)
    methodResultsBox.querySelectorAll('.sub-picked').forEach(r => r.classList.remove('sub-picked'));
    const p = methodResultsBox.querySelector(`.result-item[data-sub="${key}"]`);
    if (p) p.classList.add('sub-picked');
    return;
  }
  methodResultsBox.querySelectorAll('.result-item[data-sub]').forEach(r => r.remove());
  const s = all ? null : METHOD_SUBS.find(x => x.key === key);
  if (!all && !s) return;
  const path = all ? METHOD_SUBS : (s.level === 2 ? [METHOD_SUBS.find(x => x.key === 'purity'), s] : [s]);
  // '순도시험'을 고른 경우에는 그 아래 가. 이물 ~ 사. 색소도 줄로 두되 접어 둔다(순도시험 줄의 + 를 누르면 펴진다)
  const kids = !all && s.key === 'purity' ? METHOD_SUBS.filter(x => x.level === 2) : [];
  row.insertAdjacentHTML('afterend', path.concat(kids).map(p => methodSubRowHtml(p, false)).join(''));
  const picked = all ? null : methodResultsBox.querySelector(`.result-item[data-sub="${key}"]`);
  if (picked) picked.classList.add('sub-picked');
  // 카드에도 +/− 버튼: '생약시험법' 줄(아래에 하위 항목이 있으니)과, 계층에 '순도시험'이 있으면 그 줄. 카드를 새로 그릴 때마다 펼친 상태로 시작한다
  methodResultsBox.querySelectorAll('.fold-sign').forEach(sg => sg.remove());
  const cardFold = { tm: true, purity: all || s.key !== 'purity' };  // (순도시험을 고른 경우 그 하위 항목은 접힌 채 시작)
  const addSign = (r, k) => {
    if (!r) return;
    r.classList.add('has-fold');
    r.insertAdjacentHTML('beforeend', foldSignHtml(k, cardFold[k]));
    r.querySelector('.fold-sign').addEventListener('click', (ev) => {
      ev.stopPropagation();  // (줄을 고른 것으로 처리하지 않는다)
      cardFold[k] = !cardFold[k];
      applyMethodFold(methodResultsBox, cardFold);
    });
  };
  addSign(row, 'tm');
  if (all || s.level === 2 || s.key === 'purity') addSign(methodResultsBox.querySelector('.result-item[data-sub="purity"]'), 'purity');
  applyMethodFold(methodResultsBox, cardFold);
}
methodResultsBox.addEventListener('click', (ev) => {  // 카드의 하위 항목 줄을 누르면 그 항목 제목이 설명창 맨 위로
  const r = ev.target.closest('.result-item[data-sub]');
  if (!r) return;
  const id = methodResultsBox.querySelector('.result-item[data-id]')?.dataset.id;
  if (id) showEntry(Number(id), { anchor: 'sub-' + r.dataset.sub });
});
function refRowsHtml(items, showCat, withMethodSubs) {
  let html = '';
  let lastCat = '', lastGroup = '';
  items.forEach(it => {
    if (it.cat !== lastCat) {
      if (showCat) html += `<div class="case-category-label">${escapeHtml(it.cat)}</div>`;
      lastCat = it.cat;
      lastGroup = '';
    }
    // 투여 경로 묶음("1. 경구투여 하는 제제")은 그 자신이 첫 줄이라 소제목을 따로 달지 않는다
    const isGroupHead = it.no && /^\d+$/.test(it.no) && it.group && it.group.startsWith(it.no + '.');
    if (it.group && it.group !== lastGroup && !isGroupHead) {
      html += `<div class="case-subgroup-label">${escapeHtml(it.group)}</div>`;
    }
    lastGroup = it.group;
    if (withMethodSubs && it.doc === 5 && it.ko === '생약시험법') {  // 일반시험법 목록: 생약시험법 줄 오른쪽에 +/− 버튼, 바로 아래에 하위 항목
      html += rowHtml(it, false).replace('class="result-item ref-row"', 'class="result-item ref-row has-fold"').replace(/<\/div>\s*$/, foldSignHtml('tm') + '</div>') + methodSubRowsHtml();
    } else {
      html += rowHtml(it, false);
    }
  });
  return html;
}

const combos = {
  drug: { tab: 'drug', input: drugInput, toggle: drugToggle, dropdown: drugDropdown, items: null, token: 0 },
  ref: { tab: 'ref', input: refInput, toggle: refToggle, dropdown: refDropdown, items: null, token: 0 },
  method: { tab: 'method', input: methodInput, toggle: methodToggle, dropdown: methodDropdown, items: null, token: 0 },
};

const suggests = [];  // 검색칸 추천 문구 팝업들(makeSuggest 가 채운다)
function closeSuggests() { suggests.forEach(s => s.close()); }
function syncDropdownOpenClass() {
  const open = Object.values(combos).some(c => c.dropdown.style.display === 'block') || suggests.some(s => s.isOpen());
  leftPanelEl.classList.toggle('dropdown-open', open);
}
function fitDropdownHeights() {
  Object.values(combos).forEach(c => {
    if (c.dropdown.style.display !== 'block') return;
    const top = c.dropdown.getBoundingClientRect().top;
    c.dropdown.style.maxHeight = Math.max(160, window.innerHeight - top - 24) + 'px';
  });
}
window.addEventListener('resize', fitDropdownHeights);
// 아이폰·아이패드(터치 화면): 의약품등 검색칸의 전체 목록은 품목을 누르는 등으로 닫혔다가 다시 열 때 닫히기 전 상태(스크롤 위치, 펼쳐 둔 분류)로 보인다.
// 닫을 때 스크롤 위치를 적어 두고, 다시 열 때 목록을 새로 그리지 않고 그대로 보여 준다. PC 는 예전처럼 열 때마다 처음부터 보인다.
const isTouchScreen = () => window.matchMedia('(pointer: coarse), (hover: none), (max-width: 860px)').matches;  // 아이패드에 키보드·트랙패드가 붙어 있어도(pointer: fine) 좁은 화면이면 터치 화면으로 본다
function closeDropdown(c) {
  c.token += 1;  // 목록을 받아 오는 중에 닫으면 그 열기를 취소한다
  c.dropdown.style.display = 'none';  // 스크롤 위치는 목록이 보이는 동안 scroll 이벤트로 계속 적어 둔다(닫힌 뒤에는 읽을 수 없다)
  syncDropdownOpenClass();
}
function closeAllDropdowns() { Object.values(combos).forEach(closeDropdown); closeSuggests(); }
combos.drug.dropdown.addEventListener('scroll', () => { if (combos.drug.dropdown.style.display === 'block') combos.drug.savedScroll = combos.drug.dropdown.scrollTop; }, { passive: true });
async function openDropdown(c) {
  if (noListMode(c.tab)) return;  // 본문 검색 중에는 전체 목록(▾)을 열지 않는다
  closeSuggests();  // 추천 문구 팝업이 열려 있으면 닫고 전체 목록을 보여 준다
  const token = ++c.token;
  const items = await getList(c.tab);
  if (token !== c.token) return;
  c.items = items;
  const keep = c.tab === 'drug' && isTouchScreen() && c.kept && c.dropdown.firstChild;  // 닫히기 전 상태 그대로 다시 보이기
  if (!keep) {
    c.dropdown.innerHTML = dropdownHtml(c.tab, items);
    c.dropdown.scrollTop = 0;
    c.savedScroll = 0;
    c.kept = true;
    markPicked(c, detailBox.dataset.itemId, true);  // 지금 오른쪽 화면에 보이는 품목이 목록에 있으면 선택 표시(접힌 분류 안이면 펼쳐서)
  }
  if (c.tab === 'method') applyMethodFold(c.dropdown);  // (접어 둔 하위 항목은 숨긴 채로)
  c.dropdown.style.display = 'block';
  syncDropdownOpenClass();
  fitDropdownHeights();
  if (keep) c.dropdown.scrollTop = c.savedScroll || 0;  // 보이게 된 뒤에야 스크롤 위치를 되돌릴 수 있다
}

function toggleClsNode(head) {
  const open = head.getAttribute('aria-expanded') !== 'true';
  head.setAttribute('aria-expanded', open ? 'true' : 'false');
  head.querySelector('.cls-sign').textContent = open ? '−' : '+';
  head.nextElementSibling.hidden = !open;
}
combos.drug.dropdown.addEventListener('change', (ev) => {
  if (ev.target.id !== 'clsCheck') return;
  clsMode = ev.target.checked;
  saveClsMode(clsMode);
  const dd = combos.drug.dropdown;
  dd.innerHTML = dropdownHtml('drug', combos.drug.items);
  markPicked(combos.drug, detailBox.dataset.itemId, true);
  combos.drug.kept = true;
  dd.scrollTop = 0;
  fitDropdownHeights();
});
combos.drug.dropdown.addEventListener('keydown', (ev) => {
  const head = ev.target.closest && ev.target.closest('.cls-head');
  if (head && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); toggleClsNode(head); }
});

Object.values(combos).forEach(c => {
  c.dropdown.addEventListener('click', (ev) => {
    const fold = ev.target.closest('.fold-sign');
    if (fold) {  // '생약시험법'/'순도시험' 줄의 +/− 버튼: 하위 항목을 접고 편다(줄을 고른 것은 아니다)
      ev.stopPropagation();
      methodFold[fold.dataset.fold] = !methodFold[fold.dataset.fold];
      applyMethodFold(c.dropdown);
      return;
    }
    const subRow = ev.target.closest('.result-item[data-sub]');
    if (subRow) {  // 일반시험법 목록의 생약시험법 하위 항목: 생약시험법을 열고 그 항목 제목을 설명창 맨 위로
      closeDropdown(c);
      selectMethodSub(subRow.dataset.sub);
      return;
    }
    const head = ev.target.closest('.cls-head');
    if (head && head.dataset.cat && !ev.target.closest('.cls-sign')) {  // 통칙 탭 목록의 문서 이름 줄(+/− 기호가 아닌 곳): 그 문서를 고른다
      closeDropdown(c);
      refSelectedId = null;
      selectRefCat(head.dataset.cat);
      return;
    }
    if (head) { toggleClsNode(head); return; }
    const row = ev.target.closest('.result-item');
    if (row && row.dataset.cat) {  // 문서 이름(통칙/제제총칙/일반시험법/일반정보)을 고르면 검색칸에 표시하고 카드에는 그 문서의 항목만 나온다
      closeDropdown(c);
      refSelectedId = null;
      selectRefCat(row.dataset.cat);
      return;
    }
    if (!row || !c.items) return;
    const it = c.items.find(x => String(x.id) === row.dataset.id);
    if (it) selectFromCombo(c, it);
  });
  c.toggle.addEventListener('click', () => {
    if (c.dropdown.style.display === 'block') closeDropdown(c);
    else openDropdown(c);
  });
});

// 검색(Enter, 목록에서 고름)을 마친 뒤 검색칸을 다시 누르면 검색어 전체를 블록 선택한다. 입력 중에는 false.
const searchDone = { drug: false, ref: false, method: false };

// 통칙·제제·시험법·정보 탭: 입력칸은 읽기 전용이고, 목록에서 항목을 고르면 그 항목이 속한 문서(통칙/제제총칙/일반시험법/일반정보)의
// 항목들이 아래 카드에 나오고(고른 항목 표시) 오른쪽에 내용이 열린다.
// 문서(통칙 등)를 고르면 검색칸에 그 문서 이름이, 카드에는 그 문서의 항목들이 나온다. 묶음 머리 항목("1. 경구투여 하는 제제")을 고르면
// 카드에는 그 묶음의 하위 항목만 나온다. 하위 항목이 없는 항목(일반시험법 한 개 등)을 고르면 같은 묶음(또는 문서)의 항목들이 나오고 고른 항목이 표시된다.
// 검색칸에는 "상위 항목"(문서 이름 또는 묶음 머리 항목)만 나온다. 카드에서 하위 항목을 눌러도 검색칸은 그대로이고, 카드는 다시 그려지지 않아
// 스크롤 위치가 유지되며 눌린 줄에만 선택 표시가 붙는다. 목록(▾)에서 하위 항목을 직접 고르면 그 상위 항목이 검색칸에 나오고 카드에서 그 줄이 보이게 한다.
let refParentKey = '';   // 'cat:문서이름' 또는 묶음 머리 항목의 id(문자열)
let refSearchMode = false;  // 검색어를 입력해 찾은 결과를 보이는 중(카드가 문서/묶음 하위 항목이 아니라 검색 결과)
let refSelectedId = null;  // 마지막으로 연 항목(목록을 다시 열 때 그 자리를 펼쳐 두는 데 쓴다)
function refTitle(it) { return `${it.no && it.kind === 'ref' ? it.no + '. ' : ''}${it.ko}`; }
const refIsGroupHead = (it) => it.no && /^\d+$/.test(it.no) && it.group && it.group.startsWith(it.no + '.');
function refStateKey() { return refParentKey; }
// 하위 항목 카드는 목록이 길면 화면 아래끝(창 아래 24px 위)까지 늘어난다(생약 검색의 총칙·포제법·생약시험법·표준품등 탭 결과 카드와 같다). 그 안에서 스크롤된다.
function fitRefResultsHeight() {
  const g = refResultsBox.querySelector('.result-group');
  if (!g || refResultsBox.style.display === 'none') return;
  if (window.matchMedia('(max-width: 860px)').matches) {  // 모바일은 페이지 전체가 스크롤되므로 기본 높이를 쓴다
    g.style.maxHeight = '';
    return;
  }
  const top = g.getBoundingClientRect().top;
  g.style.maxHeight = Math.max(160, window.innerHeight - top - 24) + 'px';
}
window.addEventListener('resize', fitRefResultsHeight);
function showRefCard(titleHtml, itemsHtml, items) {
  refResultsBox.style.display = 'flex';
  refResultsBox.innerHTML = `<div class="result-group"><div class="group-label">${titleHtml}</div>${itemsHtml}</div>`;
  fitRefResultsHeight();
  refResultsBox.querySelectorAll('.result-item[data-id]').forEach(el => el.addEventListener('click', () => {
    const t = items.find(x => String(x.id) === el.dataset.id);
    if (t) { refSelectedId = t.id; showEntry(t.id); }  // 검색칸·카드는 그대로 두고 내용만 연다
  }));
  applyShownHighlight();
}
// 상위 항목 하나를 검색칸에 표시하고, 카드에 그 하위 항목들을 그린다
async function renderRefParent(key) {
  const all = await getList('ref');
  refParentKey = key;
  refSearchMode = false;
  delete refResultsBox.dataset.q;
  if (key.startsWith('cat:')) {
    const cat = key.slice(4);
    const same = all.filter(x => x.cat === cat);
    refInput.value = cat;
    showRefCard(`[별표 ${same[0] ? same[0].doc : ''}] ${escapeHtml(cat)} (${same.length})`, refRowsHtml(same, false), same);
  } else {
    const head = all.find(x => String(x.id) === key);
    if (!head) return;
    const kids = all.filter(x => x.cat === head.cat && x.group === head.group && x.id !== head.id);
    refInput.value = refTitle(head);
    showRefCard(`${escapeHtml(refTitle(head))} (${kids.length})`, kids.map(k => rowHtml(k, false)).join(''), kids);
  }
  setQuery('ref', key);
}
// 문서(통칙 등)를 고르면 카드에 그 항목들을 그리고, 첫 번째 하위 항목(누를 수 있는 첫 줄)을 자동으로 골라 오른쪽 설명창에 연다
async function selectRefCat(cat) {
  await renderRefParent('cat:' + cat);
  const first = (await getList('ref')).find(x => x.cat === cat && !x.nolink);
  if (!first) return;
  refSelectedId = first.id;
  await showEntry(first.id);  // 선택 표시는 showEntry 가 붙인다
}
// 항목 it 의 상위 항목: 하위 항목이 딸린 묶음 머리이면 자기 자신, 묶음 안의 항목이면 그 묶음 머리, 그 밖에는 문서 이름
async function refParentKeyFor(it) {
  const all = await getList('ref');
  if (refIsGroupHead(it) && all.some(x => x.cat === it.cat && x.group === it.group && x.id !== it.id)) return String(it.id);
  if (it.group) {
    const head = all.find(x => x.cat === it.cat && x.group === it.group && refIsGroupHead(x));
    if (head) return String(head.id);
  }
  return 'cat:' + it.cat;
}
// 목록(▾)에서 항목을 고른 경우: 그 항목의 상위 항목을 검색칸에 표시하고, 카드에서 고른 줄이 보이게 한다
async function renderRefSelection(it) {
  refSelectedId = it.id;
  await renderRefParent(await refParentKeyFor(it));
}
// 목록 밖을 누르면 목록을 닫는다
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('.search-box')) closeAllDropdowns();
});

// 의약품등 검색칸 전체 목록에서 고른 품목 줄에 선택 표시(.picked)를 단다(분류별이든 아니든). id 가 없거나 목록에 없으면 표시를 지운다
function markPicked(c, id, reveal) {
  if (c.tab !== 'drug' && c.tab !== 'ref') return;
  c.dropdown.querySelectorAll('.result-item.picked').forEach(el => el.classList.remove('picked'));
  if (id == null || id === '') return;
  let row = c.dropdown.querySelector(`.result-item[data-id="${id}"]`);
  if (!row && c.tab === 'ref' && c.items) {  // 통칙 탭 목록은 문서 이름 줄만 있다: 지금 보이는 항목이 속한 문서 줄에 표시한다
    const it = c.items.find(x => String(x.id) === String(id));
    if (it) row = [...c.dropdown.querySelectorAll('.result-item[data-cat]')].find(el => el.dataset.cat === it.cat);
  }
  if (!row) return;
  row.classList.add('picked');
  if (reveal && c.tab === 'drug') {  // 목록을 새로 그린 경우: 접힌 분류 안에 있으면 그 분류를 펼쳐 선택 표시가 보이게 한다(통칙 탭 목록은 +/− 기호를 눌러야만 펼쳐진다)
    for (let body = row.closest('.cls-body'); body; body = body.parentElement && body.parentElement.closest('.cls-body')) {
      if (body.hidden) toggleClsNode(body.previousElementSibling);
    }
  }
}

async function selectMethodSub(key) {
  const it = (await getList('method')).find(x => x.ko === '생약시험법');
  if (!it) return;
  methodInput.value = it.ko;
  await runNameSearch('method', it.ko, true);
  searchDone.method = true;
  await showEntry(it.id, { anchor: 'sub-' + key });
}

async function selectFromCombo(c, it) {
  if (c.tab === 'drug') {
    // 의약품등 검색칸의 전체 목록은(분류별이든 아니든) 품목을 눌러도 닫지 않는다(펼쳐 둔 분류와 스크롤 위치가 그대로 유지된다). 고른 줄만 표시한다
    markPicked(c, it.id);
    if (isTouchScreen()) closeDropdown(c);  // 아이폰·아이패드: 품목을 고르면 목록이 닫힌다. 다시 열면 닫히기 전 상태(스크롤 위치, 펼친 분류)로 보인다
  } else {
    closeDropdown(c);
  }
  if (c.tab === 'ref') {
    await renderRefSelection(it);
    await showEntry(it.id);
    const sel = refResultsBox.querySelector('.result-item.selected');  // 카드가 길면 고른 줄이 보이게(맨 위로 돌아가지 않는다)
    if (sel) sel.scrollIntoView({ block: 'nearest' });
    return;
  }
  c.input.value = it.ko;
  await runNameSearch(c.tab, it.ko, true);
  searchDone[c.tab] = true;
  showEntry(it.id);
}

// ---- 탭 ---------------------------------------------------------------------------------------
const tabButtons = document.querySelectorAll('.tab-btn');
function activateTab(tabId) {
  tabButtons.forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === tabId));
  closeAllDropdowns();
  fitRefResultsHeight();
  fitDrugResultsHeight();
}
function focusTabInput(tabId) {
  const box = { drugTab: drugInput, refTab: refInput, methodTab: methodInput }[tabId];
  if (box) box.focus({ preventScroll: true });
}
tabButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    activateTab(btn.dataset.tab);
    navSet({ tab: btn.dataset.tab });
    focusTabInput(btn.dataset.tab);
  });
});

// ---- 브라우저 뒤로/앞으로 ------------------------------------------------------------------------
let navState = { tab: 'drugTab', q: { drug: '', dm: 'title', ref: '', rm: 'k', method: '', mm: 'title' }, view: null };
let navLast = JSON.stringify(navState);
let navRestoring = false;
history.replaceState(JSON.parse(navLast), '');
function navSet(patch, mode = 'push') {
  Object.assign(navState, patch);
  if (navRestoring) return;
  const s = JSON.stringify(navState);
  if (s === navLast) return;
  navLast = s;
  if (mode === 'replace') history.replaceState(JSON.parse(s), '');
  else history.pushState(JSON.parse(s), '');
}
function setQuery(tab, q) {
  const patch = { [tab]: q };
  if (tab === 'drug') patch.dm = bodyMode() ? 'body' : 'title';  // 의약품 등 탭의 검색 범위(제목/본문)도 같이 적어 둔다
  if (tab === 'method') patch.mm = methodBody() ? 'body' : 'title';  // 일반시험법 탭의 검색 범위
  if (tab === 'ref') patch.rm = refSearchMode ? 'q' : 'k';  // 통칙·제제총칙·일반정보 탭: q = 입력해 찾은 검색어, k = 목록에서 고른 문서/묶음
  navSet({ q: { ...navState.q, ...patch } }, 'replace');
}
// 일반시험법 탭 검색 범위(제목/본문)를 바꾼다(체크 표시, 검색칸 안내 문구, 전체 목록(▾) 단추)
function setMethodScope(mode) {
  methodScopeEl.querySelectorAll('input').forEach(i => { i.checked = i.value === mode; });
  methodInput.placeholder = mode === 'body' ? '본문에서 찾을 말을 입력하세요. (2글자 이상)' : '시험법 이름을 입력하거나 목록에서 선택하세요.';
  methodToggle.hidden = mode === 'body';
}
// 검색 범위(제목/본문)를 바꾼다(체크 표시와 검색칸 안내 문구)
function setDrugScope(mode) {
  drugScopeEl.querySelectorAll('input').forEach(i => { i.checked = i.value === mode; });
  drugInput.placeholder = mode === 'body' ? '본문에서 찾을 말을 입력하세요. (2글자 이상)' : '의약품명을 입력하거나 목록에서 선택하세요.';
  document.getElementById('drugTab').classList.toggle('body-mode', mode === 'body');
  document.getElementById('drugToggle').hidden = mode === 'body';  // 본문 검색에는 전체 목록(▾)이 없다
}
function hideDetail() {
  detailBox.classList.remove('show');
  detailBox.innerHTML = '';
  detailPlaceholder.classList.remove('hide');
  fitDetailPlaceholderHeight();
  setShownKey('');
  positionDetailResizer();
}
const INPUTS = { drug: drugInput, ref: refInput, method: methodInput };
async function applyNav(st) {
  navRestoring = true;
  try {
    activateTab(st.tab);
    {  // 의약품 등 탭: 검색 범위(제목/본문)와 검색어
      const q = (st.q && st.q.drug) || '';
      const dm = (st.q && st.q.dm) === 'body' ? 'body' : 'title';
      const modeChanged = dm !== (bodyMode() ? 'body' : 'title');
      if (modeChanged) setDrugScope(dm);
      if (modeChanged || drugInput.value.trim() !== q) {
        drugInput.value = q;
        if (q) await (dm === 'body' ? runTextSearch(q) : runNameSearch('drug', q));
        else { clearResults('drug'); clearResults('text'); }
      }
    }
    {  // 일반시험법 탭
      const q = (st.q && st.q.method) || '';
      const mm = (st.q && st.q.mm) === 'body' ? 'body' : 'title';
      const mChanged = mm !== (methodBody() ? 'body' : 'title');
      if (mChanged) setMethodScope(mm);
      if (mChanged || methodInput.value.trim() !== q) {
        methodInput.value = q;
        if (q) await (mm === 'body' ? runMethodSearch(q) : runNameSearch('method', q));
        else clearResults('method');
      }
    }
    const refQ = (st.q && st.q.ref) || '';
    if (st.q && st.q.rm === 'q' && refQ) {  // 입력해 찾은 검색어
      if (!refSearchMode || refInput.value.trim() !== refQ) {
        refInput.value = refQ;
        await runRefSearch(refQ);
      }
    } else if (refSearchMode || refStateKey() !== refQ) {
      if (refQ) {
        await renderRefParent(refQ);
      } else {
        refSelectedId = null;
        refParentKey = '';
        refSearchMode = false;
        refInput.value = '';
        clearResults('ref');
      }
    }
    if (!st.view) hideDetail();
    else await showEntry(st.view.id, { hl: st.view.hl || '', back: !!st.view.back, backName: st.view.backName || '', rg: st.view.rg || '', anchor: st.view.anchor || '' });
  } finally {
    navState = JSON.parse(JSON.stringify(st));
    navLast = JSON.stringify(navState);
    navRestoring = false;
  }
  focusTabInput(st.tab);
}
window.addEventListener('popstate', (ev) => {
  if (ev.state && ev.state.tab) applyNav(ev.state);
});

// ---- 검색 ---------------------------------------------------------------------------------------
const RESULT_BOX = { drug: drugResultsBox, ref: refResultsBox, method: methodResultsBox, text: textResultsBox };
function clearResults(tab) {
  RESULT_BOX[tab].style.display = 'none';
  RESULT_BOX[tab].innerHTML = '';
}

let shownKey = '';
function applyShownHighlight() {
  [drugResultsBox, refResultsBox, methodResultsBox, textResultsBox].forEach(box => {
    box.querySelectorAll('.result-item').forEach(el => {
      el.classList.toggle('selected', !!shownKey && `id:${el.dataset.id}` === shownKey);
    });
  });
}
function setShownKey(key) {
  shownKey = key;
  applyShownHighlight();
}

function groupByCat(items) {
  const out = [];
  items.forEach(it => {
    let g = out.find(x => x.cat === it.cat);
    if (!g) out.push(g = { cat: it.cat, items: [] });
    g.items.push(it);
  });
  return out;
}

function renderNameResults(tab, items, q) {
  const box = RESULT_BOX[tab];
  box.style.display = 'flex';
  if (!items.length) {
    box.innerHTML = `<div class="empty-msg">"${escapeHtml(q)}"에 대한 검색 결과가 없습니다.</div>`;
    return;
  }
  if (tab === 'drug') {
    box.innerHTML = `<div class="result-group"><div class="group-label">의약품각조 (${items.length})</div>${items.map(it => rowHtml(it, true)).join('')}</div>`;
  } else {
    box.innerHTML = groupByCat(items).map(g => `<div class="result-group"><div class="group-label">${escapeHtml(g.cat)} (${g.items.length})</div>${g.items.map(it => rowHtml(it, false)).join('')}</div>`).join('');
  }
  box.querySelectorAll('.result-item').forEach(el => el.addEventListener('click', () => showEntry(Number(el.dataset.id))));
  applyShownHighlight();
  if (tab === 'drug') fitDrugResultsHeight();
}

async function runNameSearch(tab, q, quiet) {
  const seq = ++requestSeq;
  const res = await fetch(`${KP}/api/search?tab=${tab}&q=${encodeURIComponent(q)}`);
  const data = await res.json();
  if (seq === requestSeq) {
    if (tab === 'drug') clearResults('text');  // (본문 검색 결과는 걷는다)
    renderNameResults(tab, data.items, q);
    setQuery(tab, q);
    if (!quiet && data.items.length === 1 && !navRestoring) showEntry(data.items[0].id, { replace: true });
  }
  return data;
}

function textRowHtml(it) {
  return `
    <div class="result-item text-hit${isSubItem(it) ? ' ref-sub' : ''}" data-id="${it.id}">
      <span class="rname">${it.no && it.kind === 'ref' ? `<span class="rno">${escapeHtml(it.no)}.</span>` : ''}${escapeHtml(it.ko)}${sourceBadge(it)}<span class="rcount">${it.count ? it.count + '곳' : '이름'}</span></span>
      ${it.snippet ? `<span class="rsnip">${it.snippet}</span>` : ''}
    </div>`;
}

// 본문 검색 결과: [별표 1] 통칙, [별표 2] 제제총칙, ... hwpx 파일 순서대로 카드를 나누고, 카드 안에서는 문서에 나오는 순서대로 보인다.
// 파일마다 처음 100개만 보이고 "더 보기"로 이어서 받는다.
function renderTextResults(data, q, box = textResultsBox) {
  box.style.display = 'flex';
  const groups = data.groups || [];
  if (!groups.length) {
    box.innerHTML = q.replace(/\s+/g, '').length < 2
      ? `<div class="empty-msg">2글자 이상 입력하세요.</div>`
      : `<div class="empty-msg">"${escapeHtml(q)}"이(가) 들어 있는 항목이 없습니다.</div>`;
    return;
  }
  const total = groups.reduce((s, g) => s + g.total, 0);
  box.innerHTML = `<div class="text-summary">"${escapeHtml(q)}" 검색 결과 ${total}항목</div>` + groups.map(g => `
    <div class="result-group" data-doc="${g.doc}" data-shown="${g.items.length}" data-total="${g.total}">
      <div class="group-label">${escapeHtml(g.label)} (${g.total})</div>
      ${g.items.map(textRowHtml).join('')}
      ${g.total > g.items.length ? `<button type="button" class="text-more">더 보기 (남은 ${g.total - g.items.length}개)</button>` : ''}
    </div>`).join('');
  box.dataset.q = q;
  applyShownHighlight();
  if (box === methodResultsBox) fitDrugResultsHeight();
  if (box === refResultsBox) fitRefResultsHeight();
}
// 본문 검색 결과 카드(의약품 등 탭의 본문 검색, 일반시험법 탭의 제목+본문 검색)의 "더 보기"와 항목 누르기
[textResultsBox, methodResultsBox, refResultsBox].forEach(box => box.addEventListener('click', async (ev) => {
  const q = box.dataset.q || '';
  if (box === refResultsBox && !q) return;  // (문서/묶음의 하위 항목 카드는 자기 클릭 처리가 따로 있다)
  const more = ev.target.closest('.text-more');
  if (more) {
    const group = more.closest('.result-group');
    more.disabled = true;
    const shown = Number(group.dataset.shown);
    const res = await fetch(`${KP}/api/text?q=${encodeURIComponent(q)}&doc=${group.dataset.doc}&offset=${shown}`);
    const data = await res.json();
    more.insertAdjacentHTML('beforebegin', data.items.map(textRowHtml).join(''));
    group.dataset.shown = shown + data.items.length;
    const left = Number(group.dataset.total) - Number(group.dataset.shown);
    if (left > 0) { more.disabled = false; more.textContent = `더 보기 (남은 ${left}개)`; } else more.remove();
    applyShownHighlight();
    return;
  }
  const row = ev.target.closest('.result-item[data-id]');
  if (row) showEntry(Number(row.dataset.id), { hl: q });
}));
// 일반시험법 탭의 '본문' 범위 검색: 일반시험법(별표 5)의 본문에서 찾는다(번호 순서). 한 글자는 본문 검색이 안 되므로 제목만 찾는다
async function runMethodSearch(q) {
  if (q.replace(/\s+/g, '').length < 2) return runNameSearch('method', q, true);
  const seq = ++requestSeq;
  const res = await fetch(`${KP}/api/text?q=${encodeURIComponent(q)}&docs=5`);
  const data = await res.json();
  if (seq === requestSeq) {
    renderTextResults(data, q, methodResultsBox);
    setQuery('method', q);
  }
  return data;
}
// 통칙·제제총칙·일반정보 탭 검색: 이 세 문서(별표 1, 2, 6)의 제목과 본문에서 찾는다
async function runRefSearch(q) {
  refSearchMode = true;
  refParentKey = '';
  refSelectedId = null;
  if (q.replace(/\s+/g, '').length < 2) return runNameSearch('ref', q, true);
  const seq = ++requestSeq;
  const res = await fetch(`${KP}/api/text?q=${encodeURIComponent(q)}&docs=1,2,6`);
  const data = await res.json();
  if (seq === requestSeq) {
    renderTextResults(data, q, refResultsBox);
    setQuery('ref', q);
  }
  return data;
}
// 탭별 검색(범위에 맞는 방식으로)
function runSearch(tab, q, quiet) {
  if (!isTextSearch(tab)) return runNameSearch(tab, q, quiet);
  return tab === 'drug' ? runTextSearch(q) : tab === 'method' ? runMethodSearch(q) : runRefSearch(q);
}
async function runTextSearch(q) {
  const seq = ++requestSeq;
  const res = await fetch(`${KP}/api/text?q=${encodeURIComponent(q)}&docs=3,4`);  // 의약품 등 탭: 의약품각조 제1부·제2부 본문
  const data = await res.json();
  if (seq === requestSeq) {
    clearResults('drug');  // (제목 검색 결과는 걷는다)
    renderTextResults(data, q);
    setQuery('drug', q);
  }
  return data;
}

// 검색칸: 입력 중에는 200ms 뒤 검색(본문 검색은 400ms), Enter 는 바로 검색해 첫 결과를 연다.
function dismissKeyboard(input) {
  if (window.matchMedia('(pointer: coarse)').matches) input.blur();
}
const timers = {};
function setupSearchInput(tab) {
  const input = INPUTS[tab];
  const c = combos[tab];
  let selectAllOnMouseUp = false, wasFocused = false;
  input.addEventListener('mousedown', () => {
    selectAllOnMouseUp = !!input.value && (searchDone[tab] || document.activeElement !== input);
    wasFocused = document.activeElement === input;
  });
  input.addEventListener('mouseup', (ev) => {
    if (!selectAllOnMouseUp) return;
    selectAllOnMouseUp = false;
    ev.preventDefault();
    input.select();
  });
  if (c) {
    input.addEventListener('click', () => {
      if (noListMode(tab)) return;  // 본문 검색에는 전체 목록(▾)이 없다
      if (c.dropdown.style.display === 'block') closeDropdown(c);
      else if (wasFocused) openDropdown(c);
    });
  }
  if (tab === 'drug') {
    // 본문 검색: 검색(Enter, 목록에서 고름)을 마친 뒤 검색칸을 다시 누르면, 칸에 든 검색어에 해당하는 추천 문구를 다시 보여 준다
    input.addEventListener('click', () => {
      if (!bodyMode()) return;
      const q = input.value.trim();
      if (q.replace(/\s+/g, '').length < 2 || textSuggest.isOpen()) return;
      suggestText(q);
    });
  }
  input.addEventListener('input', () => {
    searchDone[tab] = false;
    clearTimeout(timers[tab]);
    if (c) closeDropdown(c);  // 검색어를 치면 펼쳐 둔 전체 목록은 닫고 검색 결과를 보여 준다
    const text = isTextSearch(tab);
    const q = input.value.trim();
    if (!q) {
      if (tab === 'drug') { textSuggest.close(); clearResults('text'); }
      if (tab === 'ref') { refSearchMode = false; refParentKey = ''; refSelectedId = null; }
      clearResults(tab);
      setQuery(tab, '');
      return;
    }
    if (text && tab === 'drug' && q.replace(/\s+/g, '').length < 2) { textSuggest.close(); clearResults('text'); return; }
    if (text && tab === 'drug') suggestText(q);  // 본문 검색칸 추천 문구(검색 결과와 별개로 더 빨리 뜬다)
    timers[tab] = setTimeout(() => runSearch(tab, q), text ? 400 : 200);
  });
  input.addEventListener('keydown', async (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    clearTimeout(timers[tab]);
    clearTimeout(textSuggestTimer);  // 글자를 치고 바로 Enter 를 눌렀을 때, 아직 요청 전인 추천 문구가 Enter 뒤에 다시 뜨지 않게 한다
    const q = input.value.trim();
    if (!q) return;
    if (c) closeDropdown(c);
    closeSuggests();
    dismissKeyboard(input);
    if (isTextSearch(tab)) {
      const data = await runSearch(tab, q, true);
      searchDone[tab] = true;
      const first = data.groups ? data.groups[0] && data.groups[0].items[0] : data.items && data.items[0];  // (한 글자는 제목 검색 결과가 온다)
      if (first) showEntry(first.id, data.groups ? { hl: q } : {});
    } else {
      const data = await runNameSearch(tab, q, true);
      searchDone[tab] = true;
      if (data.items[0]) showEntry(data.items[0].id);
    }
  });
}
['drug', 'method', 'ref'].forEach(setupSearchInput);
// 검색 범위(제목/본문): 둘은 서로 배타적이고 늘 하나가 선택되어 있다(선택된 칸을 다시 눌러도 해제되지 않는다). 바꾸면 검색칸의 검색어를 새 범위로 다시 찾는다
drugScopeEl.addEventListener('change', async (ev) => {
  if (!ev.target.checked) { ev.target.checked = true; return; }
  setDrugScope(ev.target.value);
  clearTimeout(timers.drug);
  closeAllDropdowns();
  searchDone.drug = false;
  clearResults('drug');
  clearResults('text');
  const q = drugInput.value.trim();
  if (!q) { setQuery('drug', ''); return; }
  if (bodyMode()) {
    if (q.replace(/\s+/g, '').length < 2) { setQuery('drug', q); return; }
    await runTextSearch(q);
  } else {
    await runNameSearch('drug', q, true);
  }
});

// 일반시험법 탭의 검색 범위(제목/본문): 의약품 등 탭과 같다
methodScopeEl.addEventListener('change', async (ev) => {
  if (!ev.target.checked) { ev.target.checked = true; return; }
  setMethodScope(ev.target.value);
  clearTimeout(timers.method);
  closeAllDropdowns();
  searchDone.method = false;
  clearResults('method');
  const q = methodInput.value.trim();
  if (!q) { setQuery('method', ''); return; }
  await runSearch('method', q, true);
});

// ---- 목록 방향키 이동 (생약 검색과 같다) ---------------------------------------------------------------
const pointerPos = { x: -1, y: -1 };
document.addEventListener('mousemove', (ev) => { pointerPos.x = ev.clientX; pointerPos.y = ev.clientY; });
function releaseToggleFocus() {
  const el = document.activeElement;
  if (el && el.classList && el.classList.contains('combo-toggle')) el.blur();
}
// PageDown/PageUp: 열린 목록을 한 화면만큼 넘긴다. 반전된 항목이 있으면 화면 안의 같은 높이 항목으로, 없으면 맨 위(아래) 항목으로 옮긴다.
function pageScrollDropdown(dropdown, list, cur, dir, setActive) {
  const box = dropdown.getBoundingClientRect();
  const step = Math.max(dropdown.clientHeight - 40, 40);
  const offset = cur >= 0 ? list[cur].getBoundingClientRect().top - box.top : 0;
  const before = dropdown.scrollTop;
  dropdown.scrollTop = before + dir * step;
  const moved = dropdown.scrollTop !== before;
  let idx;
  if (!moved) {
    idx = dir > 0 ? list.length - 1 : 0;  // 이미 끝이면 끝 항목으로
  } else {
    const target = box.top + (cur >= 0 ? offset : (dir > 0 ? 0 : dropdown.clientHeight - 30));
    idx = list.findIndex(el => el.getBoundingClientRect().bottom > target + 1);
    if (idx < 0) idx = list.length - 1;
    if (dir < 0 && cur < 0) idx = Math.max(list.findIndex(el => el.getBoundingClientRect().top >= box.top), 0);
  }
  setActive(list[idx]);
}

function setupDropdownKeys(c, openFn = openDropdown, closeFn = closeDropdown) {
  const { dropdown, input } = c;
  // 분류별 보기의 분류 머리(.cls-head)도 방향키로 오간다. 접혀 있는 줄은 건너뛴다
  const rows = () => [...dropdown.querySelectorAll('.result-item:not(.no-link), .cls-head')].filter(el => el.offsetParent !== null);
  const clearActive = () => dropdown.querySelectorAll('.kb-active').forEach(el => el.classList.remove('kb-active'));
  const setActive = (el) => {
    clearActive();
    el.classList.add('kb-active');
    el.scrollIntoView({ block: 'nearest' });
  };
  document.addEventListener('keydown', (ev) => {
    if (dropdown.style.display !== 'block') {
      // (추천 문구 팝업이 열려 있으면 아래 방향키는 그 팝업의 몫이다)
      if (ev.key === 'ArrowDown' && document.activeElement === input && !suggests.some(s => s.isOpen())) {
        ev.preventDefault();
        openFn(c);
      }
      return;
    }
    if (ev.key === 'Escape') {
      ev.preventDefault();
      closeFn(c);
      return;
    }
    const list = rows();
    if (!list.length) return;
    const cur = list.findIndex(el => el.classList.contains('kb-active'));
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const next = ev.key === 'ArrowDown' ? Math.min(cur + 1, list.length - 1) : Math.max(cur - 1, 0);
      setActive(list[cur < 0 && ev.key === 'ArrowUp' ? 0 : next]);
    } else if (ev.key === 'PageDown' || ev.key === 'PageUp') {
      // 한 화면(목록 높이)만큼 스크롤하고, 반전 표시도 화면 안의 같은 위치 항목으로 옮긴다
      ev.preventDefault();
      pageScrollDropdown(dropdown, list, cur, ev.key === 'PageDown' ? 1 : -1, setActive);
    } else if ((ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') && cur >= 0 && list[cur].closest('.cls-node')) {
      // 분류별 보기: → 접힌 분류는 펼치고(이미 펼쳐져 있으면 첫 항목으로), ← 펼친 분류는 접고(접혀 있거나 품목이면 그 분류 머리로)
      ev.preventDefault();
      const el = list[cur];
      const isHead = el.classList.contains('cls-head');
      const open = isHead && el.getAttribute('aria-expanded') === 'true';
      if (ev.key === 'ArrowRight') {
        if (isHead && !open) toggleClsNode(el);
        else if (isHead && list[cur + 1] && el.nextElementSibling.contains(list[cur + 1])) setActive(list[cur + 1]);
      } else if (open) {
        toggleClsNode(el);
      } else {
        const node = isHead ? el.parentElement.parentElement.closest('.cls-node') : el.closest('.cls-node');
        const head = node && node.querySelector(':scope > .cls-head');
        if (head) setActive(head);
      }
    } else if (ev.key === 'Enter' && cur >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      list[cur].click();
      releaseToggleFocus();
    }
  }, true);
  dropdown.addEventListener('click', releaseToggleFocus);
  dropdown.addEventListener('mousemove', (ev) => {
    if (ev.clientX === pointerPos.x && ev.clientY === pointerPos.y) return;
    const row = ev.target.closest('.result-item, .cls-head');
    if (row && !row.classList.contains('kb-active')) setActive(row);
  });
}
Object.values(combos).forEach(c => setupDropdownKeys(c));

// ---- 추천 문구 팝업 (본문 검색 탭) ------------------------------------------------------------------------------------
// 글자를 치면 검색칸 아래 팝업으로 후보를 추천한다. 항목을 누르거나 ↑↓ 로 고르고 Enter 를 누르면 그 후보를 고르고,
// 후보를 고르지 않고 Enter 를 누르면 예전처럼 입력한 글자로 찾는다. Esc·바깥 클릭·Enter·탭 전환으로 닫힌다.
// 방향키 이동은 ▾ 목록과 같은 setupDropdownKeys 를 쓴다.
// rowHtmlFn(item): 후보 한 줄(.result-item 하나) HTML. pick(item): 후보를 골랐을 때
function makeSuggest(input, rowHtmlFn, pick) {
  const dd = document.createElement('div');
  dd.className = 'combo-dropdown suggest-dropdown';
  dd.style.display = 'none';
  input.closest('.search-box').appendChild(dd);
  let items = [];
  let token = 0;  // 닫거나 새 요청을 시작할 때마다 올려서, 늦게 도착한 옛 응답으로 팝업이 다시 열리지 않게 한다
  const s = {
    isOpen: () => dd.style.display === 'block',
    close() {
      token += 1;
      dd.style.display = 'none';
      syncDropdownOpenClass();
    },
    begin: () => ++token,
    show(tok, q, list) {
      if (tok !== token || input.value.trim() !== q || document.activeElement !== input) return;
      items = list;
      if (!items.length) { dd.style.display = 'none'; syncDropdownOpenClass(); return; }
      dd.innerHTML = items.map(rowHtmlFn).join('');
      dd.querySelectorAll('.result-item').forEach((el, i) => { el.dataset.si = i; });
      dd.scrollTop = 0;
      dd.style.display = 'block';
      syncDropdownOpenClass();
    },
  };
  dd.addEventListener('click', (ev) => {
    const row = ev.target.closest('.result-item');
    const it = row && items[Number(row.dataset.si)];
    if (!it) return;
    s.close();
    dismissKeyboard(input);
    pick(it);
  });
  setupDropdownKeys({ dropdown: dd, input }, () => {}, () => s.close());
  suggests.push(s);
  return s;
}

// 본문 검색 탭: 입력한 글자로 시작하는 본문 낱말을 많이 나오는 순으로 추천한다(서버 /kp/api/suggest). 고르면 그 낱말로 본문을 찾는다
const textSuggest = makeSuggest(drugInput, it => `<div class="result-item"><span class="rname">${escapeHtml(it.w)}<span class="rcount" title="본문에서 이 낱말로 쓰인 횟수">본문 ${it.n.toLocaleString()}회</span></span></div>`, async (it) => {
  clearTimeout(timers.drug);
  drugInput.value = it.w;
  const data = await runTextSearch(it.w);
  searchDone.drug = true;
  const first = data.groups && data.groups[0] && data.groups[0].items[0];
  if (first) showEntry(first.id, { hl: it.w });
});
let textSuggestTimer = null;
function suggestText(q) {
  clearTimeout(textSuggestTimer);
  textSuggestTimer = setTimeout(async () => {
    const tok = textSuggest.begin();
    try {
      const res = await fetch(`${KP}/api/suggest?q=${encodeURIComponent(q)}`);
      textSuggest.show(tok, q, (await res.json()).words);
    } catch (e) { /* 추천을 못 받아도 검색은 그대로 된다 */ }
  }, 150);
}

// ---- 설명창 ------------------------------------------------------------------------------------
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

// 그림을 못 불러오면(원본 파일이 비어 있는 그림 등) 깨진 그림 아이콘 대신 안내 문구를 보인다.
detailBox.addEventListener('error', (ev) => {
  const img = ev.target;
  if (!img || img.tagName !== 'IMG' || !img.classList.contains('kp-img')) return;
  const note = document.createElement('span');
  note.className = 'kp-cap kp-missing';
  note.textContent = '[그림을 표시하지 못했습니다]';
  img.replaceWith(note);
}, true);

// 구간 머리(항목명 배지 + 네모 +/-)를 누르면 그 구간만 접고 편다.
detailBox.addEventListener('click', (e) => {
  const header = e.target.closest('.section > .section-header');
  if (!header) return;
  const section = header.parentElement;
  const icon = header.querySelector('.toggle-icon');
  section.classList.toggle('collapsed');
  if (icon) icon.textContent = section.classList.contains('collapsed') ? '+' : '−';
});
// '← 돌아가기': 링크를 누르기 전 항목으로 돌아간다(링크를 누를 때 history 에 쌓였으므로 브라우저 뒤로 가기와 같고, 앞으로 가기도 된다)
detailBox.addEventListener('click', (e) => {
  if (!e.target.closest('.detail-back-btn')) return;
  e.preventDefault();
  history.back();
});
// 본문 안의 일반시험법/품목 링크
detailBox.addEventListener('click', (e) => {
  const link = e.target.closest('.ref-link');
  if (!link) return;
  e.preventDefault();
  // 본문의 링크로 연 항목에는 이름 앞에 "돌아가기" 버튼이 붙는다(누르면 링크를 누르기 전 항목으로 돌아간다)
  // 시약·시액 이름(data-rg)이면 시약·시액 항목을 열고 그 시약 자리로 바로 간다
  showEntry(Number(link.dataset.id), { back: true, backName: detailBox.dataset.itemName || '', rg: link.dataset.rg || '' });
});

// 본문 링크(.ref-link: 표준품, 시약·시액, 박층크로마토그래프법 ...)에 마우스를 올리면 그 항목의 미리 보기 팝업이 자동으로 뜬다(공용 코드: ref-popup.js).
// 시약·시액 이름(data-rg)은 그 시약 한 건의 설명을, 그 밖의 링크는 항목의 분류·제목·본문 앞부분을 보여 준다. "항목 열기"는 링크를 누른 것과 같다.
// 본문 앞부분: 한두 문장 길이로(표·그림·번호 표시는 빼고 글자만)
function entrySnippet(html) {
  const box = document.createElement('div');
  box.innerHTML = html;
  box.querySelectorAll('.kp-mk, table, img, script, style').forEach(el => el.remove());
  const text = (box.textContent || '').replace(/\s+/g, ' ').trim();
  return text.length > 130 ? text.slice(0, 130).trim() + '…' : text;
}
initRefPopup({
  scope: '#detail .ref-link',
  clickRoot: detailBox,
  async load(link) {
    if (link.dataset.rg) return reagentPopupInfo(link.dataset.rg);
    const text = await fetchEntry(Number(link.dataset.id));
    if (!text) return null;
    const e = JSON.parse(text);
    return { cat: e.cat, title: e.ko, text: entrySnippet(e.html || '') };
  },
});

const entryCache = new Map();
function fetchEntry(id) {
  if (entryCache.has(id)) return entryCache.get(id);
  const p = fetch(`${KP}/api/entry/${id}`).then(res => (res.ok ? res.text() : null)).catch(() => null);
  entryCache.set(id, p);
  if (entryCache.size > 30) entryCache.delete(entryCache.keys().next().value);
  p.then(t => { if (t === null) entryCache.delete(id); });
  return p;
}
// 목록 줄에 마우스를 잠깐 올리면 그 항목을 미리 받아 둔다
let prefetchTimer = null;
document.addEventListener('mouseover', (ev) => {
  clearTimeout(prefetchTimer);
  const row = ev.target.closest ? ev.target.closest('.result-item[data-id]') : null;
  if (row) prefetchTimer = setTimeout(() => fetchEntry(Number(row.dataset.id)), 60);
});
document.addEventListener('touchstart', (ev) => {
  const row = ev.target.closest ? ev.target.closest('.result-item[data-id]') : null;
  if (row) fetchEntry(Number(row.dataset.id));
}, { passive: true });

// 본문 검색으로 열었을 때 검색어를 노란색으로 표시한다(공백이 달라도 찾는다).
function highlightIn(root, query) {
  const chars = [...query].filter(c => !/[\s·ㆍ・․•]/.test(c));  // 공백·가운뎃점은 검색어에서 빼고, 본문에서는 글자 사이에 있어도 찾는다
  if (chars.length < 2) return null;
  const rx = new RegExp(chars.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s·ㆍ・․•]*'), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let first = null;
  nodes.forEach(node => {
    const text = node.nodeValue;
    rx.lastIndex = 0;
    let m, last = 0, frag = null;
    while ((m = rx.exec(text)) && m[0]) {
      frag = frag || document.createDocumentFragment();
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mark = document.createElement('mark');
      mark.textContent = m[0];
      frag.appendChild(mark);
      first = first || mark;
      last = m.index + m[0].length;
    }
    if (frag) {
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  });
  return first;
}

function showDetailBox() {
  detailBox.classList.add('show');
  detailPlaceholder.classList.add('hide');
  positionDetailResizer();
}

async function showEntry(id, opts = {}) {
  const text = await fetchEntry(id);
  if (text === null) return;
  const it = JSON.parse(text);
  setShownKey(`id:${it.id}`);
  // 링크로 연 경우(opts.back)에는 상태에도 기록해 두어, 뒤로/앞으로 가기로 이 화면이 복원돼도 '돌아가기' 버튼이 그대로 보이게 한다
  const back = opts.back ? { back: true, backName: opts.backName || '' } : {};
  if (opts.rg) back.rg = opts.rg;  // 시약·시액 항목에서 열 시약 번호(뒤로/앞으로 가기로 복원돼도 그 자리로)
  if (opts.anchor) back.anchor = opts.anchor;  // 생약시험법 하위 항목의 자리표(뒤로/앞으로 가기로 복원돼도 그 자리로)
  navSet({ view: { id: it.id, hl: opts.hl || '', ...back } }, opts.replace ? 'replace' : 'push');
  const title = `${it.no && it.kind === 'ref' ? it.no + '. ' : ''}${it.ko}`;
  detailBox.dataset.itemId = it.id;
  detailBox.dataset.itemName = title;
  const backTitle = opts.backName ? `${escapeHtml(opts.backName)}(으)로 돌아가기` : '돌아가기';
  const backHtml = opts.back
    ? `<button type="button" class="detail-back-btn" title="${backTitle}" aria-label="${backTitle}"><svg viewBox="0 0 12 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.2 4H10.8M4.8 .9 1.2 4 4.8 7.1"/></svg></button>`
    : '';
  detailBox.innerHTML = `
    <div class="detail-header">
      <div class="detail-title-row">
        <div class="detail-name-line">
          ${backHtml}
          <h2>${escapeHtml(title)}${detailPartHtml(it)}${it.orig ? `<a class="detail-orig-btn" href="${KP}/api/orig/${it.id}?v=${it.orig}#page=1" target="_blank" rel="noopener" title="약전 원문 PDF에서 이 항목 부분만 보기">원문</a>` : ''}<span class="detail-zoom" role="group" aria-label="글자 크기"><button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button><span class="detail-zoom-pct" aria-live="polite">100%</span><button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button></span></h2>
        </div>
      </div>
      ${it.en ? `<p class="en">${escapeHtml(it.en)}</p>` : ''}
    </div>
    <div class="kp-body">${it.html || '<p class="kp-p">(내용이 없습니다)</p>'}</div>
  `;
  refreshDetailZoomUi();
  showDetailBox();
  let target = null;
  if (opts.hl) target = highlightIn(detailBox.querySelector('.kp-body'), opts.hl);
  let jumped = false;
  if (opts.anchor) {  // 생약시험법 하위 항목: 그 항목 제목이 설명창 맨 위(화면 맨 위)에 오게 한다
    const el = detailBox.querySelector(`#${CSS.escape(opts.anchor)}`);
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
      jumped = true;
    }
    renderMethodPath(opts.anchor, it.id);  // 카드에는 그 항목까지의 계층을 보인다
  } else if (it.doc === 5 && it.ko === '생약시험법') {
    renderMethodPath('all', it.id);  // 생약시험법 자체를 고른 경우: 카드에 모든 하위 항목을 보인다
  }
  if (opts.rg) {  // 시약 이름 링크로 연 경우: 그 시약 문단을 강조하고, 위에서부터 스크롤해 내려가지 않고 처음부터 화면 가운데에 보이게 한다
    const row = detailBox.querySelector(`#rg-${CSS.escape(String(opts.rg))}`);
    if (row) {
      row.classList.add('rg-flash');
      row.scrollIntoView({ behavior: 'instant', block: 'center' });
      jumped = true;
    }
  }
  if (jumped) {
    // 이미 가운데로 옮겼으니 아래의 맨 위로 스크롤/부드러운 스크롤은 하지 않는다
  } else if (window.matchMedia('(max-width: 860px)').matches) {
    document.getElementById('detailWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
}

window.addEventListener('load', () => { fitAll(); focusTabInput('drugTab'); });
// 없어진 최근 본 항목 기능이 이 브라우저에 남겨 둔 기록을 지운다.
try { localStorage.removeItem('kpRecent'); } catch (e) { /* 저장소를 못 쓰면 지울 것도 없다 */ }
// 처음 크기(왼쪽 칸 너비, 배경 그림 칸 높이)가 모두 정해졌으니 숨겨 둔 본문을 보인다(templates 의 head 스크립트 참조)
fitAll();
document.documentElement.classList.remove('ui-pending');
// 생약 검색 화면의 시약·시액 링크가 여는 주소(/kp/?rg=시약번호): 시약·시액 항목을 열고 그 시약 문단으로 간다
(async function openReagentFromUrl() {
  const qs = new URLSearchParams(location.search);
  const rg = qs.get('rg'), eid = qs.get('id');
  try {
    if (eid && /^\d+$/.test(eid)) {  // 일반시험법·일반정보·표준품·표준액 항목 링크(?id=항목번호)
      await showEntry(Number(eid), { replace: true });
      history.replaceState(history.state, '', location.pathname);
      return;
    }
    if (!rg || !/^\d+$/.test(rg)) return;
    const r = await fetchReagentJson(rg);
    if (!r) return;
    await showEntry(r.eid, { rg, replace: true });
    history.replaceState(history.state, '', location.pathname);  // 새로 고침해도 같은 자리로 다시 가지 않도록 주소의 ?rg= 는 지운다
  } finally {
    document.documentElement.classList.remove('rg-pending');  // 항목이 열렸으니(또는 못 열었으니) 숨겨 둔 배경 그림을 되돌린다(항목이 열리면 배경 그림은 어차피 숨겨진다)
  }
})();

// 검색 결과·목록에서 이름이 두 줄 이상으로 줄바꿈된 줄은 위아래 여백을 줄여(CSS .result-item.wrap2) 한 줄짜리 줄과 높이 차이를 줄인다.
// 줄바꿈 여부는 화면 폭·분할선 위치에 따라 달라지므로, 목록이 바뀌거나 화면 크기가 바뀔 때마다 다시 잰다.
(function () {
  let raf = 0;
  function fitWrappedRows() {
    raf = 0;
    leftPanelEl.querySelectorAll('.result-item:not(.text-hit)').forEach((el) => {
      const t = el.querySelector('.rname, .rtext');
      const h = t ? t.getBoundingClientRect().height : 0;
      if (h) el.classList.toggle('wrap2', h > 30);  // 한 줄은 약 21px, 두 줄은 약 42px (숨겨져 있어 0이면 그대로 둔다)
    });
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(fitWrappedRows); }
  new MutationObserver((muts) => {
    if (muts.some(m => !(m.target instanceof Element && m.target.classList.contains('result-item')))) schedule();  // 줄 자신의 class 바뀜은 무시(되먹임 방지)
  }).observe(leftPanelEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden'] });
  window.addEventListener('resize', schedule);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(leftPanelEl);
  schedule();
})();
