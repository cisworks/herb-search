const searchInput = document.getElementById('searchInput');
// 검색(Enter, 목록에서 선택)을 마친 뒤 검색칸을 다시 누르면 검색어 전체를 블록 선택한다. 입력 중에는 false.
let searchDone = false;
let selectAllOnMouseUp = false;
const prepInput = document.getElementById('prepInput');
const prepToggle = document.getElementById('prepToggle');
const prepDropdown = document.getElementById('prepDropdown');
const prepResultsBox = document.getElementById('prepResults');
const comboToggle = document.getElementById('comboToggle');
const comboDropdown = document.getElementById('comboDropdown');
const originDropdown = document.getElementById('originDropdown');
let originTimer = null, originSeq = 0, originItems = [];  // 기원 추천 목록(아래 '기원 추천 목록' 참고)
// 목록 카드의 핀(생약·생약규격집·시험항목·생약제제 탭 공통): 핀을 꽂았는지를 탭마다 따로 이 브라우저에 기억한다(기본은 꽂음)
const ListPins = (function () {
  const KEY = 'hpListPin';
  let d = { name: true, test: true, prep: true };
  try { d = { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) { /* 못 읽으면 기본값 */ }
  return {
    get: (k) => d[k] !== false,
    set(k, v) { d[k] = v; try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { /* 저장 못 해도 이번 화면에서는 그대로 쓴다 */ } },
  };
})();
let namePin = null, prepPin = null;  // 생약·생약제제 탭 목록 카드의 핀(createTabPin 으로 아래에서 만든다)
const resultsBox = document.getElementById('results');
const detailBox = document.getElementById('detail');
const detailPlaceholder = document.getElementById('detailPlaceholder');

// 좌우 패널 사이의 핸들을 마우스로 끌어 왼쪽 패널 너비를 조절한다.
// 초기 너비는 검색창 안내 문구("생약명을 입력하거나 목록에서
// 선택하세요")가 잘리지 않고 다 보이는 만큼으로 고정해서 시작하고,
// 리사이저로는 그 초기 너비의 절반까지만 줄일 수 있게 한다.
function measureTextWidth(text, font) {
  const canvas = measureTextWidth._canvas || (measureTextWidth._canvas = document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  ctx.font = font;
  return ctx.measureText(text).width;
}

function computeInitialLeftWidth(leftPanel) {
  const inputStyle = getComputedStyle(searchInput);
  const font = `${inputStyle.fontWeight} ${inputStyle.fontSize} ${inputStyle.fontFamily}`;
  // 왼쪽 패널 너비는 대한민국약전 검색 페이지(kp.js 의 computeInitialLeftWidth)와 같게 맞춘다: 그 페이지의 가장 긴 안내 문구("의약품명을 입력하거나 목록에서 선택하세요.")를
  // 같은 방식(안내 문구는 글자 1pt 작게 + 안쪽 여백 + 테두리 + 여유 4px)으로 잰 폭. 이 페이지의 안내 문구가 더 길면 그에 맞춘다.
  const KP_REF_PLACEHOLDER = '의약품명을 입력하거나 목록에서 선택하세요.';
  const fs = parseFloat(inputStyle.fontSize);
  const textWidth = Math.max(measureTextWidth(KP_REF_PLACEHOLDER, font) * (fs - 1.33) / fs,
                             measureTextWidth(searchInput.placeholder, font) * (fs - 1.33) / fs);
  const horizontalPadding = parseFloat(inputStyle.paddingLeft) + parseFloat(inputStyle.paddingRight);
  const horizontalBorder = parseFloat(inputStyle.borderLeftWidth) + parseFloat(inputStyle.borderRightWidth);
  const slack = 4; // 안내 문구 끝이 테두리에 바짝 붙지 않도록 여유를 조금 둔다.
  const inputNeeded = Math.ceil(textWidth + horizontalPadding + horizontalBorder + slack);
  const tabBar = leftPanel.querySelector('.tab-bar');
  const tabBarNeeded = tabBar ? tabBar.scrollWidth : 0;
  return Math.max(inputNeeded, tabBarNeeded, 200);
}

(function initPanelResizer() {
  const leftPanel = document.querySelector('.left-panel');
  const panelResizer = document.getElementById('panelResizer');
  const wrapEl = document.querySelector('.wrap');
  if (!leftPanel || !panelResizer || !wrapEl) return;

  const baseLeftWidth = computeInitialLeftWidth(leftPanel);
  leftPanel.style.width = baseLeftWidth + 'px';
  syncLeftWidthVar();

  let dragging = false;
  let moved = false;
  let startX = 0;
  let startWidth = 0;
  let lastEv = null;
  // 분할선을 누르면 "100%"(처음 너비 대비 지금 너비), 끄는 동안은 "90%"·"120%"처럼 바뀌는 수치 풍선을 마우스 옆에 보인다
  const widthTip = createPanelWidthTip();
  const pctOf = (w) => Math.round((w / baseLeftWidth) * 100);

  // 왼쪽으로 줄일 수 있는 한계: 처음 너비의 50%, 그리고 탭 칸들이 제목 글자 폭보다 좁아지지 않는 폭(둘 중 큰 쪽).
  // 탭 폭의 한계는 패널을 아주 좁게 만들어 놓고 탭 줄이 차지하는 폭을 재서 구한다(같은 작업 안에서 되돌리므로 화면이 깜빡이지 않는다).
  let minWidth = baseLeftWidth / 2;
  function measureMinWidth() {
    const tabBar = leftPanel.querySelector('.tab-bar');
    let tabMin = 0;
    if (tabBar) {
      // 검색 결과 등으로 패널이 스크롤될 때(.has-scroll)는 css 가 폭을 인라인 width 가 아니라 --lp-w 로 정하므로, 그것도 같이 좁혔다 되돌린다
      const saved = leftPanel.style.width;
      const savedVar = leftPanel.style.getPropertyValue('--lp-w');
      leftPanel.style.width = '1px';
      leftPanel.style.setProperty('--lp-w', '1px');
      tabMin = Math.ceil(tabBar.scrollWidth);
      leftPanel.style.width = saved;
      if (savedVar) leftPanel.style.setProperty('--lp-w', savedVar); else leftPanel.style.removeProperty('--lp-w');
    }
    minWidth = Math.min(baseLeftWidth, Math.max(baseLeftWidth / 2, tabMin));
  }
  function clampWidth(w) {
    const min = minWidth;
    const max = Math.max(min, wrapEl.clientWidth * 0.6);
    return Math.min(max, Math.max(min, w));
  }

  // 왼쪽 패널 너비가 바뀌면 줄바꿈 때문에 오른쪽 배경/목록창의 세로
  // 위치도 바뀔 수 있어, 기존 창 크기 변경 때 쓰던 높이 재계산 함수들을
  // 그대로 다시 불러 맞춘다.
  function afterWidthChange() {
    fitDetailPlaceholderHeight();
    fitComboDropdownHeight();
    fitTestItemDropdownHeight();
    fitTestResultsHeight();
    positionDetailResizer();
  }

  // 설명창이 오른쪽 화면 가득(최대 폭)일 때는 분할선을 끌어 오른쪽 화면 폭이 바뀌면 설명창 폭도 그에 맞춰 따라 바뀐다.
  // (끌어서 정한 설명창 폭은 px 로 고정돼 있어서, 그대로 두면 오른쪽 화면이 좁아질 때 넘치고 넓어질 때 비기 때문.)
  const detailWrapEl = document.getElementById('detailWrap');
  function detailIsMax() {
    if (!detailWrapEl || !detailBox.classList.contains('show')) return false;
    // 정해 둔 폭(인라인 px)이 오른쪽 화면 폭과 같을 때만 "최대". 실제로 보이는 폭이 아니라 정해 둔 폭으로 따진다:
    // 오른쪽 화면이 좁아져 설명창이 줄어든 상태(정해 둔 폭 > 보이는 폭)는 최대가 아니므로, 분할선을 되돌리거나 더블클릭하면 정해 둔 폭을 회복한다.
    const set = /px$/.test(detailBox.style.width) ? parseFloat(detailBox.style.width) : NaN;
    return Math.abs(set - detailWrapEl.getBoundingClientRect().width) <= 1;
  }
  function followDetailMax() {  // 끄는 동안: 오른쪽 화면 폭 그대로(100%)
    detailBox.style.width = '100%';
    positionDetailResizer();
  }
  function settleDetailMax() {  // 끝난 뒤: 다른 기능이 읽는 px 값으로 확정
    detailBox.style.width = detailWrapEl.getBoundingClientRect().width + 'px';
    positionDetailResizer();
  }
  let followMax = false;

  function onMouseMove(e) {
    if (!dragging) return;
    moved = true;
    lastEv = e;
    const w = clampWidth(startWidth + (e.clientX - startX));
    leftPanel.style.width = w + 'px';
    syncLeftWidthVar();
    if (followMax) followDetailMax();
    else positionDetailResizer();  // 설명창 폭이 오른쪽 화면에 맞춰 줄거나 되돌아오면 모서리 끌개 위치도 따라간다
    widthTip.show(pctOf(w), e);
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    panelResizer.classList.remove('dragging');
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    if (moved) widthTip.hide();
    else if (lastEv) widthTip.flash(pctOf(startWidth), lastEv);  // 끌지 않고 눌렀다 놓기만 하면 잠깐 더 보여 준다
    afterWidthChange();
    if (followMax) { settleDetailMax(); followMax = false; }
  }

  // 분할선 더블 클릭: 끌어서 바꾼 너비를 처음 크기(100%)로 되돌린다
  panelResizer.addEventListener('dblclick', (e) => {
    const wasMax = detailIsMax();
    leftPanel.style.width = baseLeftWidth + 'px';
    syncLeftWidthVar();
    if (wasMax) { followDetailMax(); settleDetailMax(); }
    afterWidthChange();
    widthTip.flash(100, e);
    e.preventDefault();
  });

  panelResizer.addEventListener('mousedown', (e) => {
    dragging = true;
    moved = false;
    lastEv = e;
    startX = e.clientX;
    startWidth = parseFloat(leftPanel.style.width) || leftPanel.getBoundingClientRect().width;  // 패널 상자는 스크롤 막대 자리(app.css)만큼 넓어서 getBoundingClientRect 대신 정한 너비를 쓴다
    measureMinWidth();
    followMax = detailIsMax();
    panelResizer.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    widthTip.show(pctOf(startWidth), e);
    e.preventDefault();
  });
  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseup', onMouseUp);
})();

// 탭 버튼 오른쪽의 ◀ 버튼을 누르면 왼쪽 화면 전체를 좁은
// 띠(원래 접힘 너비였던 44px의 30% = 약 13px)로 접고, 오른쪽 화면(배경
// 그림/상세 내용)이 남은 폭을 채운다. 다시 누르면 접기 전 너비로
// 되돌아온다.
(function initLeftPanelCollapse() {
  const leftPanel = document.querySelector('.left-panel');
  const panelResizer = document.getElementById('panelResizer');
  const collapseBtn = document.getElementById('leftPanelCollapseBtn');
  if (!leftPanel || !panelResizer || !collapseBtn) return;

  const COLLAPSED_WIDTH = 44 * 0.3;
  let savedWidth = null;

  // 접힌 상태에서 ▶ 에 마우스를 올리면 왼쪽 화면을 임시로 펼치고(peek), 마우스가 왼쪽 화면 밖으로 나가면 다시 접는다.
  let peekTimer = null;
  function openPeek() {
    if (!leftPanel.classList.contains('collapsed')) return;
    clearTimeout(peekTimer);
    leftPanel.style.setProperty('--peek-width', savedWidth || '400px');
    leftPanel.classList.add('peek');
  }
  function closePeek() {
    clearTimeout(peekTimer);
    leftPanel.classList.remove('peek');
    closeComboDropdown();
    closeTestItemDropdown();
    closePrepDropdown();
  }
  collapseBtn.addEventListener('mouseenter', openPeek);
  leftPanel.addEventListener('mouseenter', () => clearTimeout(peekTimer));
  leftPanel.addEventListener('mouseleave', () => {
    if (!leftPanel.classList.contains('peek')) return;
    peekTimer = setTimeout(closePeek, 120);  // 잠깐 경계를 스쳐도 바로 닫히지 않게
  });

  collapseBtn.addEventListener('click', () => {
    clearTimeout(peekTimer);
    leftPanel.classList.remove('peek');
    const collapsed = leftPanel.classList.toggle('collapsed');
    if (collapsed) {
      savedWidth = leftPanel.style.width;
      leftPanel.style.width = COLLAPSED_WIDTH + 'px';
      panelResizer.style.display = 'none';
      collapseBtn.textContent = '▶';
      collapseBtn.title = '왼쪽 화면 펼치기';
      collapseBtn.setAttribute('aria-label', '왼쪽 화면 펼치기');
    } else {
      if (savedWidth) { leftPanel.style.width = savedWidth; syncLeftWidthVar(); }
      panelResizer.style.display = '';
      collapseBtn.textContent = '◀';
      collapseBtn.title = '왼쪽 화면 접기';
      collapseBtn.setAttribute('aria-label', '왼쪽 화면 접기');
    }
    fitDetailPlaceholderHeight();
    fitComboDropdownHeight();
    fitTestItemDropdownHeight();
    fitTestResultsHeight();
    fitLeftPanelHeight();
    positionDetailResizer();
  });
})();

// 생약 내용을 보여주는 .detail 박스는 항상 오른쪽 화면(.detail-wrap)
// 가운데 정렬을 유지한다(margin:0 auto). 왼쪽/오른쪽 모서리 중 어느 쪽을
// 끌어도 고정된 중심점(centerX)을 기준으로 "중심에서 마우스까지 거리 ×
// 2"를 새 너비로 계산해 넣기만 하면, margin:auto가 알아서 다시 가운데로
// 맞춰준다 - 그래서 결과 너비는 항상 가운데 정렬된 채로 끝난다. 핸들
// 위치는 .detail의 실제 좌우 끝에 맞춰 positionDetailResizer가 다시
// 계산해 넣는다(패널 폭이 바뀌는 다른 조작들에서도 호출된다).
function positionDetailResizer() {
  const detailWrap = document.getElementById('detailWrap');
  const resizerLeft = document.getElementById('detailResizerLeft');
  const resizerRight = document.getElementById('detailResizerRight');
  if (!detailWrap || !resizerLeft || !resizerRight) return;
  // 관능검사해설서(PDF) 화면은 원래 전체 폭 고정이라 너비 조절 핸들이
  // 필요 없다.
  const shown = detailBox.classList.contains('show') && !detailBox.classList.contains('sensory-mode');
  detailWrap.classList.toggle('show', shown);
  if (!shown) return;
  resizerLeft.style.left = detailBox.offsetLeft + 'px';
  resizerRight.style.left = (detailBox.offsetLeft + detailBox.offsetWidth) + 'px';
}

(function initDetailResizer() {
  const detailWrap = document.getElementById('detailWrap');
  const resizerLeft = document.getElementById('detailResizerLeft');
  const resizerRight = document.getElementById('detailResizerRight');
  if (!detailWrap || !resizerLeft || !resizerRight || !detailBox) return;

  let dragging = false;
  let moved = false;
  let centerX = 0;
  let baseWidth = 900;  // 100%로 보는 기본 너비(끌기 시작할 때 계산)
  let dragSide = 'right';  // 지금 잡은 모서리('left' | 'right'): 퍼센트 풍선을 모서리 바깥쪽에 띄우는 데 쓴다
  let saved = null;  // 누르기 전 인라인 스타일(움직이지 않고 놓으면 원래대로 되돌린다)

  // 끄는 동안 마우스 옆에 기본 너비(100%) 대비 지금 너비를 퍼센트 숫자만 보여 주는 작은 풍선.
  // 눌렀을 때 "100%", 기본보다 넓히면 "120%"처럼 숫자가 커지고, 좁히면 "90%"처럼 숫자가 작아진다(+/- 부호 없이 숫자만).
  // 모서리에 마우스를 올리면 뜨는 안내("끌어서 너비 조절") 풍선과 비슷한 크기로 보이게 한다.
  const widthTip = document.createElement('div');
  widthTip.className = 'detail-width-tip';
  widthTip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(widthTip);

  function showWidthTip(width, e) {
    const pct = Math.round((width / baseWidth) * 100);
    widthTip.textContent = `${pct}%`;
    widthTip.style.display = 'block';
    // 잡은 모서리 바깥쪽, 포인터 위에 띄운다: 왼쪽 모서리면 포인터의 왼쪽 위, 오른쪽 모서리면 포인터의 오른쪽 위.
    // 화면 밖으로 나가지 않게 한다
    const w = widthTip.offsetWidth, h = widthTip.offsetHeight;
    const wantLeft = dragSide === 'left' ? e.clientX - 14 - w : e.clientX + 14;
    const left = Math.min(window.innerWidth - w - 4, Math.max(4, wantLeft));
    const top = Math.min(window.innerHeight - h - 4, Math.max(4, e.clientY - h - 12));
    widthTip.style.left = left + 'px';
    widthTip.style.top = top + 'px';
  }

  // 모서리에 마우스를 올리면 "끌어서 너비 조절" 안내를 모서리 바깥쪽에 띄운다(왼쪽 모서리는 모서리 왼쪽, 오른쪽 모서리는 오른쪽).
  // 브라우저 기본 title 풍선은 위치를 정할 수 없어서 같은 모양의 풍선(widthTip)을 쓴다.
  let hintTimer = null;
  let hintShown = false;
  let lastMouse = null;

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
      hintTimer = setTimeout(() => showHint(side), 250);  // 기본 안내 풍선처럼 잠깐 머문 뒤에 뜬다
    });
    el.addEventListener('mousemove', (e) => {
      lastMouse = e;
      if (hintShown && !dragging) placeHint(side, e);
    });
    el.addEventListener('mouseleave', hideHint);
  }

  function clampWidth(w) {
    const min = 400;
    const max = Math.max(min, detailWrap.getBoundingClientRect().width);
    return Math.min(max, Math.max(min, w));
  }

  function onMouseMove(e) {
    if (!dragging) return;
    moved = true;
    const w = clampWidth(2 * Math.abs(e.clientX - centerX));
    detailBox.style.width = w + 'px';
    positionDetailResizer();
    showWidthTip(w, e);
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    widthTip.style.display = 'none';
    if (!moved && saved) {
      // 끌지 않고 놓았으면 누르기 전 상태로 되돌린다(폭이 고정값으로 남지 않게)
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
  }

  function startDrag(resizerEl) {
    return (e) => {
      dragging = true;
      moved = false;
      const rect = detailBox.getBoundingClientRect();
      centerX = rect.left + rect.width / 2;
      saved = {
        width: detailBox.style.width,
        maxWidth: detailBox.style.maxWidth,
        marginLeft: detailBox.style.marginLeft,
        marginRight: detailBox.style.marginRight,
      };
      // max-width(900px)를 풀기 전에 지금 폭을 먼저 고정한다. 그러지 않으면 최대 폭에 걸려 있던 설명창이 오른쪽
      // 화면 전체 폭으로 순간 넓어졌다가 첫 마우스 이동에서 되돌아와 화면이 깜빡인다.
      detailBox.style.width = rect.width + 'px';
      detailBox.style.maxWidth = '100%';  // 'none' 이 아니라 100%: 분할선을 오른쪽으로 끌어 오른쪽 화면이 설명창보다 좁아지면, 오른쪽 끝은 그대로 두고 왼쪽 끝이 밀려와 설명창이 줄어든다(다시 넓어지면 원래 폭으로 돌아온다)
      detailBox.style.marginLeft = 'auto';
      detailBox.style.marginRight = 'auto';
      // 100% = 기본 너비: CSS 의 max-width(900px) 와 오른쪽 화면 폭 중 작은 쪽(손으로 조절하기 전 설명창 너비)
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

  // 양쪽 모서리 더블 클릭: 가로폭이 100%(기본 폭)이면 오른쪽 화면 가득(최대)으로 넓히고, 100%가 아니거나 이미 최대 폭이면
  // 100%로 되돌린다(끌어서 넣어 둔 인라인 너비/여백을 지우면 CSS 기본값 max-width 900px, 가운데 정렬이 다시 적용된다).
  // 바뀐 폭은 "NNN%" 풍선으로 잠깐 보여 준다.
  let resetTipTimer = null;
  function resetWidth(e) {
    clearTimeout(hintTimer);
    hintShown = false;
    const wrapW = detailWrap.getBoundingClientRect().width;
    const curW = detailBox.getBoundingClientRect().width;
    // 지금 폭이 100%(기본 폭)일 때만 최대화하고, 100%가 아니거나 이미 최대 폭이면 100%로 되돌린다.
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
  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseup', onMouseUp);
  window.addEventListener('resize', positionDetailResizer);
})();

// 성상/확인시험/순도시험/정량법 등 각 섹션의 헤더(라벨 + 네모 안의 +/-
// 표시)를 클릭하면 그 섹션만 접고 펼친다. detailBox.innerHTML이 매번
// 통째로 새로 그려지므로, 개별 헤더마다 리스너를 다시 달지 않고 detailBox
// 하나에 위임해서 처리한다. 단, 순도시험 안의 특정 시험항목만 골라 보여주는
// "purity-toggle" 섹션은 접고 펼치는 대신 "해당 시험항목만" ↔ "순도시험
// 전체"를 번갈아 보여준다(purityToggleSectionHtml 참조).
detailBox.addEventListener('click', (e) => {
  if (e.target.closest('.tm-btn')) return;  // "생약시험법" 버튼은 접기/펴기가 아니다
  const header = e.target.closest('.section > .section-header');
  if (!header) return;
  const section = header.parentElement;
  const icon = header.querySelector('.toggle-icon');
  if (section.classList.contains('purity-toggle')) {
    const showingFull = section.dataset.state === 'full';
    const tpl = section.querySelector(showingFull ? '.narrowed-content-template' : '.full-content-template');
    const content = section.querySelector('.section-content');
    if (tpl && content) {
      content.innerHTML = tpl.innerHTML;
      section.dataset.state = showingFull ? 'narrowed' : 'full';
      if (icon) icon.textContent = showingFull ? '+' : '−';
    }
    return;
  }
  section.classList.toggle('collapsed');
  if (icon) icon.textContent = section.classList.contains('collapsed') ? '+' : '−';
});

// 왼쪽 패널은 화면에 붙어 따라다니는(sticky) 상태라, 내용이 길면 창 아래로 넘쳐
// 보이지 않게 된다. 패널의 현재 위치(top)에서 창 아래끝(24px 여백)까지만 높이를
// 허용하고 넘치는 내용은 패널 안에서 세로 스크롤되게 한다. 페이지를 스크롤하면
// 패널의 top이 바뀌므로(위쪽 24px에서 붙을 때까지) 스크롤/창 크기 변경마다 다시 계산한다.
const leftPanelEl = document.querySelector('.left-panel');
// 과명 검색·기원 검색 결과 카드(카드 하나가 길게 이어지는 목록)는 시험항목·생약제제 검색 결과처럼 창 아래끝 - 24px 까지 늘어나고 그 안에서 스크롤된다.
// 공정서/관능검사 해설서/사례집 카드가 함께 나오는 생약명 검색 결과는 원래 높이 그대로 둔다. 위아래로 쌓이는 좁은 화면은 페이지 전체가 스크롤되므로 늘리지 않는다.
function fitNameResultsHeight() {
  const all = [...resultsBox.querySelectorAll(':scope > .result-group')];
  const groups = all.filter(g => g.classList.contains('family-group') || g.classList.contains('origin-group'));
  if (!groups.length || groups.length !== all.length || resultsBox.style.display === 'none') { resultsBox.style.marginBottom = ''; return; }
  if (window.matchMedia('(max-width: 860px)').matches) {
    groups.forEach(g => { g.style.maxHeight = ''; });
    resultsBox.style.marginBottom = '';
    return;
  }
  // 카드 아래 끝을 창 아래끝에서 24px 위에 맞춘다. 이때 결과 영역의 아래 여백(margin-bottom 24px)이 카드 밑에 더 있으면 왼쪽 패널(아래끝이 같은 자리)보다
  // 내용이 넘쳐 패널 세로 스크롤바가 생기므로, 이 여백은 없앤다(카드 끝이 곧 패널 끝)
  resultsBox.style.marginBottom = '0px';
  const top = groups[0].getBoundingClientRect().top;
  const avail = window.innerHeight - top - 15 - 48 * (groups.length - 1);  // 카드 사이 간격 48px
  groups.forEach(g => { g.style.maxHeight = Math.max(160, avail / groups.length) + 'px'; });
  groups.forEach(g => { if (g.classList.contains('flag-group')) snapListRows(g); });  // 식약공용·독성주의 카드: 생약명 목록처럼 맨 아래 줄이 반쯤 잘리지 않고 온전한 줄로 끝나게
}
// 결과 카드가 새로 그려지거나 비워질 때마다(어떤 검색이든) 맞춘다: 과명·기원 카드가 아니면 늘린 높이와 없앤 아래 여백을 되돌린다
new MutationObserver(() => fitNameResultsHeight()).observe(resultsBox, { childList: true });
// 생약제제 검색 결과 카드(fitPrepResultsHeight)와 같다: 카드를 그릴 때 한 번, 그리고 창 크기가 바뀔 때만 높이를 맞춘다(페이지를 스크롤할 때마다 다시 늘리거나 줄이지 않는다)
window.addEventListener('resize', fitNameResultsHeight);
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
// 스크롤바가 생겼을 때만 검색창/카드 오른쪽 끝과 스크롤바 사이에 5px 간격을 둔다
// (스크롤바가 없을 땐 원래 폭 그대로 쓴다).
function updateLeftPanelScrollGap() {
  const scrollable = leftPanelEl.scrollHeight > leftPanelEl.clientHeight + 1;
  leftPanelEl.classList.toggle('has-scroll', scrollable);
  syncLeftWidthVar();
}
// 패널이 스크롤될 때 막대 자리(12px)만큼 상자를 넓히는 app.css 규칙이 JS 가 정한 너비를 알도록 --lp-w 로 옮겨 둔다.
function syncLeftWidthVar() {
  const el = document.querySelector('.left-panel');
  if (el && el.style.width && el.style.getPropertyValue('--lp-w') !== el.style.width) {
    el.style.setProperty('--lp-w', el.style.width);
  }
}
window.addEventListener('resize', fitLeftPanelHeight);
window.addEventListener('scroll', fitLeftPanelHeight, { passive: true });
if (leftPanelEl && window.ResizeObserver) {
  const ro = new ResizeObserver(updateLeftPanelScrollGap);
  leftPanelEl.querySelectorAll('.tab-panel, .tab-bar').forEach(el => ro.observe(el));
}
fitLeftPanelHeight();

// 시작화면 오른쪽 배경 영역은 창 높이에 맞춰 아래끝까지 채운다(고정
// calc(100vh - Npx) 값은 헤더 줄 수가 바뀌면 실제 높이와 어긋나 아래에
//빈 공간이 남거나 반대로 넘칠 수 있어, 실제 위치를 측정해서 맞춘다).
function fitDetailPlaceholderHeight() {
  if (detailPlaceholder.classList.contains('hide')) return;
  const top = detailPlaceholder.getBoundingClientRect().top;
  const bottomGap = 15;
  const height = window.innerHeight - top - bottomGap;
  detailPlaceholder.style.height = Math.max(200, height) + 'px';
}
window.addEventListener('resize', fitDetailPlaceholderHeight);
fitDetailPlaceholderHeight();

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

let debounceTimer = null;
let officialListCache = null;
// 전체 목록 fetch(599건, 느림)와 타이핑에 의한 검색 fetch(적음, 빠름)가
// 겹치면 늦게 끝난 쪽이 화면을 덮어써 버릴 수 있다. 매 요청마다 번호를
// 매겨, 그 사이 더 최신 요청이 시작됐으면 응답이 와도 그리지 않도록 막는다.
let requestSeq = 0;

async function getOfficialList() {
  if (!officialListCache) {
    const res = await fetch('/api/list');
    officialListCache = await res.json();
  }
  return officialListCache;
}

// 콤보박스 전체 목록에는 국문명만 보여준다(이명, 영문명, 라틴 학명은 뺀다).
// korean_name에는 "갈화(葛花) 갈조화(葛條花), Pueraria Flower"처럼 이명이
// 이미 이어붙어 있는 경우가 있어, 이명이 빠진 name_primary를 우선 쓴다.
function comboRowHtml(it) {
  const primary = it.name_primary || it.korean_name;
  return `
    <div class="result-item" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
    </div>
  `;
}

// 화살표로 여는 전체 목록 팝업(comboDropdown)은 검색 결과(#results)와
// 완전히 분리된 레이어다. 그래서 팝업을 열고 닫아도 이미 표시된 검색
// 결과 카드는 절대 사라지지 않는다.
// 전체 목록이 펼쳐진 상태에서 검색칸에 검색어를 치면 목록이 닫히고, 검색 결과 카드가 보인다(생약제제 검색칸도 같다).
function dropdownListHtml(title, items, rowHtml) {
  return `<div class="group-label">${title} 전체 목록 (${items.length})</div>${items.map(rowHtml || comboRowHtml).join('')}`;
}

// 생약제제 이름: "%" 뒤의 나머지 부분과 괄호로 둘러싼 부분(괄호 포함)은 글자를 10% 줄여 보인다(.nm-sm).
// 예: "골든로드50%에탄올건조엑스(5.5→1)" → 골든로드50% + (에탄올건조엑스(5.5→1) 전체 작게). 생약 탭 이름에는 쓰지 않는다
function prepNameHtml(name) {
  // '연.건조엑스' 등 구분 기호(마침표·․·‧)는 가운뎃점(·)으로 통일
  const s = String(name || '').replace(/연\s*[.․‧·∙]\s*건조/g, '연·건조');
  const pct = s.indexOf('%');
  // '과립', '건조엑스'(연·건조엑스 포함), '주사액', '캡슐', '공백+산/정/액'은 글자 크기를 줄인다
  const dosage = new Array(s.length).fill(false);
  for (const m of s.matchAll(/과립|(?:연·)?건조\s*엑스|\s?주사액|\s?캡슐|\s[산정액](?![가-힣])/g)) {
    for (let k = m.index; k < m.index + m[0].length; k++) dosage[k] = true;
  }
  let depth = 0, small = false, out = '', run = '';
  const flush = () => { if (run) out += small ? `<span class="nm-sm">${escapeHtml(run)}</span>` : escapeHtml(run); run = ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    let sm = dosage[i] || (pct >= 0 && i > pct);
    if (c === '(') { depth++; sm = true; }
    else if (c === ')') { sm = true; if (depth > 0) depth--; }
    else if (depth > 0) sm = true;
    if (sm !== small) { flush(); small = sm; }
    run += c;
  }
  flush();
  return out;
}
function prepRowHtml(it) {
  const primary = it.name_primary || it.korean_name;
  return `
    <div class="result-item" data-id="${it.id}">
      <span class="rname">${prepNameHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
    </div>
  `;
}

let comboItemsAll = null;  // 전체 목록

async function showAllOfficial(q) {
  const seq = ++requestSeq;
  if (isFamilyOnly()) {  // 과명만 선택했으면 과명 목록만(검색어를 입력 중이면 그 말이 이름에 든 과명만 = 추천 목록)
    const data = await fetchFamilies(q || '');
    if (seq !== requestSeq) return;
    comboItemsAll = null;
    const fams = data ? data.items : [];
    const label = !q ? `과명 전체 목록 (${fams.length})`
      : fams.length ? `과명 "${escapeHtml(q)}" 포함 (${fams.length})` : `"${escapeHtml(q)}"이(가) 들어 있는 과명이 없습니다.`;
    comboDropdown.innerHTML = `<div class="group-label">${label}</div>${fams.map(famRowHtml).join('')}`;
    comboDropdown.scrollTop = 0;
    syncFamFold();
    fitComboDropdownHeight();  // (줄이 그려진 뒤에 줄 높이를 맞춘다)
    return;
  }
  const items = await getOfficialList();
  if (seq !== requestSeq) return;
  comboItemsAll = items;
  comboDropdown.innerHTML = dropdownListHtml('공정서', items);
  comboDropdown.scrollTop = 0;
  fitComboDropdownHeight();  // (줄이 그려진 뒤에 줄 높이를 맞춘다)
}

// 목록 항목을 누르면 그 생약을 고른다
comboDropdown.addEventListener('click', (ev) => {
  const sign = ev.target.closest('.fold-sign');
  if (sign) {  // 과명 줄의 +/− 버튼: 그 과의 생약 줄만 접고 편다(과명을 고르는 것은 아니다)
    ev.stopPropagation();
    const name = sign.closest('.fam-row').dataset.fam;
    toggleFam(name);
    syncFamFold();
    return;
  }
  const herb = ev.target.closest('.fam-herb');
  if (herb) {  // 과의 생약 줄: 그 생약을 오른쪽 설명창에 연다(목록은 그대로)
    closeComboDropdown();
    showDetail(herb.dataset.id);
    return;
  }
  const row = ev.target.closest('.result-item');
  if (!row || !comboItemsAll) return;
  const it = comboItemsAll.find(x => String(x.id) === row.dataset.id);
  if (it) selectComboItem(it);
});

function openComboDropdown(q) {
  closeOriginSuggest();
  showAllOfficial(typeof q === 'string' ? q : '');
  comboDropdown.style.display = 'block';
  syncDropdownOpenClass();
  fitComboDropdownHeight();
}

function closeComboDropdown(force) {
  if (!force && namePin && namePin.pinned) return;  // (고정 카드 목록은 force 일 때만 숨긴다: 항목을 골라도, 밖을 눌러도 그대로)
  comboDropdown.style.display = 'none';
  syncDropdownOpenClass();
}

// 왼쪽 패널은 세로 스크롤(overflow:auto)이라, 검색창 아래로 펼쳐지는 목록 팝업(절대
// 위치)이 패널 자기 높이보다 크면 패널 안에서 잘려 안 보인다(초기 화면처럼 패널이
// 짧을 때). 팝업이 열려 있는 동안만 패널의 overflow를 풀어 팝업이 패널 밖으로
// 그대로 펼쳐지게 한다.
function syncDropdownOpenClass() {
  const shown = (dd) => dd.style.display === 'block';
  const pinnedShown = (dd) => shown(dd) && dd.classList.contains('pinned-list');  // (늘 펼쳐진 고정 카드 목록은 팝업이 아니므로 세지 않는다)
  const open = [comboDropdown, testItemDropdown, prepDropdown].some(dd => shown(dd) && !pinnedShown(dd)) || shown(originDropdown);
  document.querySelector('.left-panel').classList.toggle('dropdown-open', open);
  // 고정 목록 카드가 보이는 동안 그 탭의 검색 결과 카드는 숨는다(CSS)
  document.getElementById('nameTab').classList.toggle('list-card-on', pinnedShown(comboDropdown));
  document.getElementById('testTab').classList.toggle('list-card-on', pinnedShown(testItemDropdown));
  document.getElementById('prepTab').classList.toggle('list-card-on', pinnedShown(prepDropdown));
}

// 배경 그림(detailPlaceholder)의 아래끝은 항상 "창 아래끝 - 24px"에
// 온다(fitDetailPlaceholderHeight 참조: 높이 = innerHeight - top - 15 이므로
// top이 얼마든 아래끝은 innerHeight - 24로 고정된다). 팝업도 같은 24px
// 간격을 그대로 써서 같은 계산식으로 아래끝을 맞추면, DOM 위치를 직접
// 읽지 않고도 창 크기가 바뀔 때마다 배경 그림과 같은 높이로 따라온다.
function fitComboDropdownHeight() {
  if (comboDropdown.style.display !== 'block') return;
  const top = comboDropdown.getBoundingClientRect().top;
  const bottomGap = 15;
  const height = window.innerHeight - top - bottomGap;
  comboDropdown.style.maxHeight = (mobileListMaxHeight() || Math.max(160, height)) + 'px';  // 좁은 화면은 화면 세로의 절반
  if (!mobileListMaxHeight()) snapListRows(comboDropdown);
}

// 목록 아래끝에서 줄이 반쯤 잘려 보이지 않게: 목록 높이는 창 아래 15px 에 맞춘 채로, 줄 위아래 여백을 모든 줄에 같은 만큼(줄마다 1~2px 안팎) 줄이거나 늘여서
// 맨 위에서부터 마지막으로 보이는 줄이 목록 아래끝에 딱 맞게(온전히 들어가게) 한다.
function snapListRows(dd) {
  const rows = [...dd.querySelectorAll('.result-item')].filter(r => r.offsetHeight > 0);
  rows.forEach(r => { r.style.paddingTop = ''; r.style.paddingBottom = ''; });
  if (rows.length < 3 || dd.scrollHeight <= dd.clientHeight + 1) return;  // 목록이 짧아 다 보이면 그대로
  const box = dd.getBoundingClientRect();
  const V = dd.clientHeight;
  const bottoms = rows.map(r => r.getBoundingClientRect().bottom - box.top - dd.clientTop + dd.scrollTop);
  let k = 0;
  while (k < rows.length && bottoms[k] <= V + 0.5) k++;
  if (k === 0 || k === rows.length) return;
  const down = V - bottoms[k - 1], up = bottoms[k] - V;  // down: 마지막 온전한 줄 아래 남는 빈 곳 / up: 잘린 줄을 온전히 넣으려면 모자라는 높이
  // 잘려 보이던 줄도 온전히 보이게(줄을 줄여서 넣기) 하는 쪽을 먼저 쓴다. 줄마다 줄여야 하는 양이 3px 를 넘으면 반대로(빈 곳을 줄에 나눠 늘이기)
  const shrink = up / (2 * (k + 1));
  const delta = shrink <= 3 ? -shrink : down / (2 * k);
  if (Math.abs(delta) < 0.05) return;
  const base = rows.map(r => ({ t: parseFloat(getComputedStyle(r).paddingTop), b: parseFloat(getComputedStyle(r).paddingBottom) }));
  rows.forEach((r, i) => { r.style.paddingTop = (base[i].t + delta) + 'px'; r.style.paddingBottom = (base[i].b + delta) + 'px'; });
}

window.addEventListener('resize', fitComboDropdownHeight);

// 콤보박스에서 품목을 고르면: 드롭다운 목록을 닫고, 검색칸에 한글
// 생약명만(한자 없이) 채운 다음, 그 이름으로 실제 검색을 실행해
// 공정서/관능검사해설서 카드에 결과를 보여주고, 고른 품목의 상세를
// 오른쪽 화면에 표시한다(동명이품목이 있어도 고른 id를 그대로 보여주기
// 위해 검색 결과와 무관하게 마지막에 다시 확정한다).
async function selectComboItem(it) {
  namePin.setTyped(true);  // 목록에서 고르면 카드 목록은 닫히고 검색 결과 카드가 보인다(결과 카드를 닫으면 카드 목록이 다시 나타난다)
  closeComboDropdown(true);
  const nameOnly = it.name_only || it.name_primary || it.korean_name;
  searchInput.value = nameOnly;
  await doNameSearch(nameOnly, it);  // (목록에서 고른 생약은 검색 범위와 상관없이 이름으로 보여 준다)
  searchDone = true;
  showDetail(it.id);
}

comboToggle.addEventListener('click', () => {
  if (comboDropdown.style.display === 'block') {
    closeComboDropdown();
  } else {
    openComboDropdown();
  }
});

// ---- 탭 전환 ----------------------------------------------------------
const tabButtons = document.querySelectorAll('.tab-btn');
function activateTab(tabId) {
  tabButtons.forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === tabId));
  closeComboDropdown();
  closeOriginSuggest();
  closeTestItemDropdown();
  closePrepDropdown();
  if (tabId === 'testTab') { fitTestResultsHeight(); showDefaultTestList(); }  // 생약규격집·시험항목 탭은 목록이 고정 카드로 늘 보인다
  if (tabId === 'prepTab') fitPrepResultsHeight();
  if (namePin && tabId === 'nameTab') namePin.sync();  // 생약·생약제제 탭도 목록이 고정 카드로 늘 보인다
  if (prepPin && tabId === 'prepTab') prepPin.sync();
  if (tabId === 'prepTab') fitPrepDropdownHeight();  // (목록 카드는 숨은 탭에서 먼저 그려져 그때 윗면을 0 으로 읽고 화면 높이만큼 늘어나 있을 수 있어, 탭이 보일 때 다시 맞춘다)
}
// 그 탭의 검색칸에 커서를 놓아 바로 입력할 수 있게 한다: 탭을 누를 때, 처음 열 때, 뒤로/앞으로 가기로 상태가 복원될 때.
// 생약규격집·시험항목 탭의 칸은 직접 치는 칸이 아니라(읽기 전용, 목록에서 고름) 제외한다. preventScroll: 포커스가 화면을 움직여서
// 방금 열린 상세 화면의 스크롤 위치를 흐트러뜨리지 않게 한다.
function focusTabInput(tabId) {
  const box = { nameTab: searchInput, prepTab: prepInput, testTab: document.getElementById('testItemInput') }[tabId];
  if (box && box.readOnly) return;  // (시험항목 범위의 검색칸은 읽기 전용이라 커서를 놓지 않는다)
  if (box) box.focus({ preventScroll: true });
}
tabButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    activateTab(btn.dataset.tab);
    navSet({ tab: btn.dataset.tab });
    focusTabInput(btn.dataset.tab);
  });
});

// ---- 브라우저 뒤로/앞으로(Alt+←/→ 포함) ------------------------------------
// 화면은 한 페이지(SPA)라 그대로 두면 뒤로가기가 사이트를 벗어나 버린다. 탭, 검색어,
// 시험항목, 오른쪽에 보이는 내용(상세/PDF)을 navState 하나로 모아 두고, 사용자가 고른
// 동작(탭 전환, 시험항목 선택, 상세 열기)마다 history에 쌓는다. 검색어는 글자를 칠
// 때마다 바뀌므로 쌓지 않고 현재 항목만 갱신(replace)한다. 뒤로/앞으로를 누르면
// popstate에서 그 시점의 상태를 화면에 다시 그린다(복원 중에는 새로 쌓지 않는다).
let navState = { tab: 'nameTab', q: '', testMode: 'doc', testIdx: -1, testSub: '', testQ: '', view: null };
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

function hideDetail() {
  detailBox.classList.remove('show', 'sensory-mode');
  detailBox.innerHTML = '';
  detailPlaceholder.classList.remove('hide');
  fitDetailPlaceholderHeight();
  setShownKey('');
  positionDetailResizer();
}

async function applyNav(st) {
  navRestoring = true;
  try {
    activateTab(st.tab);
    if (searchInput.value.trim() !== st.q) {
      searchInput.value = st.q;
      if (namePin) namePin.setTyped(!!st.q);
      if (st.q) {
        await doSearch(st.q);
      } else {
        resultsBox.style.display = 'none';
        resultsBox.innerHTML = '';
      }
    }
    if (st.testMode !== navState.testMode) setTestMode(st.testMode);
    if (st.testIdx !== navState.testIdx || (st.testSub || '') !== (navState.testSub || '')) {
      if (st.testIdx >= 0) {
        await selectTestEntry(st.testIdx, st.testSub || '');
      } else {
        testItemInput.value = '';
        testResultsBox.style.display = 'none';
        testResultsBox.innerHTML = '';
        testTypedSearch = false;
        markTestPicked();
        showDefaultTestList();
      }
    }
    if ((st.testMode === 'doc' || st.testMode === 'notice' || st.testMode === 'item') && st.testIdx < 0 && (st.testQ || '') !== (navState.testQ || '')) {  // 시험항목·생약규격집·고시예규 검색어
      testItemInput.value = st.testQ || '';
      if (st.testQ) await (st.testMode === 'notice' ? doNoticeSearch(st.testQ) : st.testMode === 'item' ? doItemSearch(st.testQ) : doKhpSearch(st.testQ));
      else { testResultsBox.style.display = 'none'; testResultsBox.innerHTML = ''; }
    }
    if (!st.view) {
      hideDetail();
    } else if (st.view.type === 'item') {
      await showDetail(
        st.view.id,
        st.view.filterIdx >= 0 ? TEST_ITEMS[st.view.filterIdx] : undefined,
        { ...(st.view.backId ? { backId: st.view.backId, backName: st.view.backName } : {}), hl: st.view.hl || '' },
      );
    } else if (st.view.type === 'notice') {
      await showNotice(st.view.item, { hl: st.view.item.hl || '' });
    } else if (st.view.type === 'pdf') {
      setShownKey(st.view.key || '');
      showSensoryDetail(st.view.item);
    }
  } finally {
    navState = JSON.parse(JSON.stringify(st));
    navLast = JSON.stringify(navState);
    navRestoring = false;
  }
  focusTabInput(st.tab);  // 복원이 끝난 뒤(상세 화면 등을 다시 그린 다음) 현재 탭의 검색칸에 커서를 놓는다
}

window.addEventListener('popstate', (ev) => {
  if (ev.state && ev.state.tab) applyNav(ev.state);
});

focusTabInput(navState.tab);  // 처음 열 때도 현재 탭(기본: 생약 검색)의 검색칸에 커서를 놓는다

// ---- 생약규격집·시험항목 검색 탭 ---------------------------------------------------
// 검색칸 밑의 □ 생약규격집 □ 시험항목 중 하나를 고른다(서로 배타적, 기본은 생약규격집). 검색칸(읽기 전용)의 목록은 고른 범위에 따라 다르다.
//  - 생약규격집: "1. 총칙, 2. 포제법, 3. 생약시험법, 4. 표준품·시약·시액"(/api/khp_docs). 총칙·포제법·표준품은 그 문서 전체를 오른쪽 설명창에 보여 주고
//    (왼쪽 카드는 그 문서 하나), 생약시험법은 확인시험법·함량시험법의 생약(생약제제) 이름별 카드 목록을 보여 주고 첫 번째 항목을 설명창에 연다.
//  - 시험항목: 확인시험과 순도시험의 하위 항목들을 골라, 그 항목이 있는 공정서 품목을 /api/test_item_search 로 찾아 공정서 카드에 표시한다.
// label은 목록에 보이는 이름, keywords는 실제 검색에 쓰는 낱말(들)이다
// (예: 목록엔 "이물시험"으로 보이지만, 원문 순도시험 항목에는 "이물" 외에도
// "줄기"/"꽃대"처럼 이물질의 구체적인 종류로 적혀 있는 경우가 있어, 그런
// 낱말들도 함께 검색어로 쓴다 - 이 중 하나라도 있으면 그 시험항목으로 본다).
const KHP_TABS = [
  { key: 'general', label: '1. 총칙' },
  { key: 'prep', label: '2. 포제법' },
  { key: 'method', label: '3. 생약시험법' },
  { key: 'standard', label: '4. 표준품·시약·시액' },
];
const TEST_ITEMS = [
  { label: '확인시험', keywords: ['확인시험'] },
  { label: '이물시험', keywords: ['이물', '줄기', '꽃대', '꽃받침', '가지', '열매꼭지', '포엽', '엽초', '아코니툼속 식물', '유삼', '유사동물'] },
  { label: '변패, 산패', keywords: ['변패', '산패'] },
  { label: '납', keywords: ['납'] },
  { label: '비소', keywords: ['비소'] },
  { label: '수은', keywords: ['수은'] },
  { label: '카드뮴', keywords: ['카드뮴'] },
  { label: '잔류농약', keywords: ['잔류농약'] },
  { label: '이산화황', keywords: ['이산화황'] },
  { label: '곰팡이독소', keywords: ['곰팡이독소'] },
  { label: '벤조피렌', keywords: ['벤조피렌'] },
  { label: '유전자검사', keywords: ['유전자'] },
  { label: '정량법', keywords: ['정량법'] },
  { label: '정유함량', keywords: ['정유함량'] },
  { label: '엑스함량', keywords: ['엑스함량'] },
];

const testItemInput = document.getElementById('testItemInput');
const testItemToggle = document.getElementById('testItemToggle');
const testItemDropdown = document.getElementById('testItemDropdown');
const testResultsBox = document.getElementById('testResults');

// 검색 범위: 'doc' = 생약규격집(기본), 'item' = 시험항목
const testScopeEl = document.getElementById('testScope');
const testScopeItemEl = testScopeEl.querySelector('input[value=item]');
const testScopeNoticeEl = testScopeEl.querySelector('input[value=notice]');
const testMode = () => (testScopeItemEl.checked ? 'item' : testScopeNoticeEl.checked ? 'notice' : 'doc');  // 'notice' = 고시예규(고시검색 폴더의 파일 이름 목록)
const testList = () => (testMode() === 'item' ? TEST_ITEMS : KHP_TABS);
function syncTestPlaceholder() {
  // 세 범위 모두 검색어를 입력할 수 있다(시험항목: 항목 이름에서, 생약규격집: 1.~4. 본문에서, 고시예규: 이름·본문에서 찾는다)
  testItemInput.readOnly = false;
  testItemInput.placeholder = testMode() === 'item' ? '시험항목을 입력하거나 선택하세요.' : '검색어를 입력하거나 목록에서 선택하세요.';
}
syncTestPlaceholder();
// 범위 칸 표시를 mode 에 맞춘다(뒤로/앞으로 가기로 화면을 복원할 때도 쓴다)
function setTestMode(mode) {
  noticeEnterQ = '';
  testScopeEl.querySelectorAll('input').forEach(i => { i.checked = i.value === mode; });
  syncTestPlaceholder();
  closeTestItemDropdown();
  testItemInput.value = '';
  testResultsBox.style.display = 'none';
  testResultsBox.innerHTML = '';
  testTypedSearch = false;
  showDefaultTestList();  // 새 범위의 목록 카드
}
testScopeEl.addEventListener('change', (ev) => {
  // 둘은 서로 배타적이고 늘 하나가 선택되어 있다(선택된 칸을 다른 칸을 고르지 않은 채 다시 눌러도 해제되지 않는다)
  if (!ev.target.checked) { ev.target.checked = true; return; }
  setTestMode(ev.target.value);
  navSet({ testMode: ev.target.value, testIdx: -1, testSub: '', testQ: '' });
});

let khpDocsCache = null;
async function getKhpDocs() {
  if (!khpDocsCache) {
    const res = await fetch('/api/khp_docs');
    khpDocsCache = await res.json();
  }
  return khpDocsCache;
}

// 시험항목 검색결과 카드에는 이명/영문명/학명 등은 빼고 국문명만 보여준다.
function testResultRowHtml(it) {
  const primary = it.name_primary || it.korean_name;
  return `
    <div class="result-item" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
    </div>
  `;
}

// 생약규격집 결과 카드에는 이름만 보여 준다(모두 생약규격집이라 출처 배지는 붙이지 않는다).
function khpResultRowHtml(it) {
  const primary = it.name_primary || it.korean_name;
  return `
    <div class="result-item" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}</span>
    </div>
  `;
}

// 고시예규 목록: 고시검색 폴더의 파일 이름(서버 /api/notices). 열 때마다 새로 읽는다(폴더에 파일을 넣거나 빼면 바로 반영)
let noticeList = [];
async function fetchNotices() {
  try { noticeList = await (await fetch('/api/notices')).json(); } catch (e) { /* 못 받으면 이전 목록 그대로 */ }
  return noticeList;
}
// 설명창 제목 옆의 PDF 단추(PDF 원문 파일이 있는 문서만): 누르면 PDF 원문을 뷰어로 보인다. 목록 줄 이름에는 파일 종류(pdf·hwpx)를 적지 않는다
function noticeBadgeHtml(n, hl) {
  if (!n.pdf) return '';
  return `<span class="source-badge notice-pdf-btn" role="button" tabindex="0" data-file="${escapeHtml(n.file)}" data-hl="${escapeHtml(hl || '')}" title="PDF 원문을 뷰어로 보기">PDF</span>`;
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('.notice-pdf-btn');
  if (!b) return;
  ev.preventDefault();
  ev.stopPropagation();
  const idx = noticeList.findIndex(x => x.file === b.dataset.file);
  if (b.closest('#testItemDropdown') && idx >= 0) { selectNotice(idx, { pdf: true }); return; }  // 목록의 줄: 그 줄을 고르고 PDF 원문을 연다
  const n = noticeList[idx];
  if (n) showNotice(n, { viewPdf: true, hl: b.dataset.hl || '', force: true });
}, true);
function noticeNameHtml(n) {
  // 이름 끝의 "(" 로 시작하는 부분("(식약처 고시 제2019-21호, 2019.03.18)")은 글자를 줄여 다음 줄에 보인다(이름 가운데의 "한약(생약)의 ..."는 이름의 일부라 나누지 않는다)
  const m = /^(.*?)\s*(\([^()]*\))$/.exec(n.name);
  const main = m ? m[1] : n.name;
  const sub = m ? `<span class="notice-sub">${escapeHtml(m[2])}</span>` : '';
  return `<span class="rname"><span class="notice-line"><span class="notice-main" title="${escapeHtml(n.name)}">${escapeHtml(main)}</span></span>${sub}</span>`;
}
// 목차(n.toc)가 있는 문서는 줄 왼쪽에 +/− 버튼이 있고, 그 아래에 목차 줄(장 제목 / 그 아래 절 제목)이 하위 목록으로 이어진다(처음에는 접혀 있다)
function noticeRowHtml(n, idx, selected) {
  const toc = n.toc || [];
  const key = 'nt' + idx;
  let grp = '';  // 지금 이어지는 장(1단계) 줄의 접기 키: 그 아래 절(2단계) 줄은 장 줄의 +/− 버튼으로도 접고 편다
  return `<div class="result-item notice-row${toc.length ? ' has-fold-lead' : ''}${selected ? ' notice-picked' : ''}" data-idx="${idx}">${toc.length ? testFoldSignHtml(key) : ''}${noticeNameHtml(n)}${noticeBadgeHtml(n)}</div>`  // (줄 오른쪽 끝의 PDF 단추: 누르면 PDF 원문을 연다)
    + toc.map((s, j) => {
      const lead = s.level <= 1;
      const kids = lead && toc[j + 1] && toc[j + 1].level > 1;  // 아래에 절 줄이 이어지는 장 줄만 +/− 버튼이 있다
      if (lead) grp = kids ? key + 's' + j : '';
      const par = !lead && grp ? grp : key;
      const hide = !testFold[key] || (par !== key && !testFold[par]);
      return `<div class="result-item notice-sec l${s.level}${kids ? ' has-fold-lead' : ''}" data-nidx="${idx}" data-par="${par}" data-sec="${s.sec}"${hide ? ' hidden' : ''}>${kids ? testFoldSignHtml(grp) : ''}<span class="rname">${escapeHtml(s.text)}</span></div>`;
    }).join('');
}
// 목차 줄을 누르면: 그 문서를 설명창에 열고 그 제목이 설명창 맨 위에 오게 한다
async function openNoticeSection(idx, sec, el) {
  await selectNotice(idx);
  testItemDropdown.querySelectorAll('.notice-sec.sec-on').forEach(x => x.classList.remove('sec-on'));
  if (el) el.classList.add('sec-on');
  // (설명창을 여는 부드러운 스크롤이 끝난 뒤에도 한 번 더 맞춘다)
  const go = () => { const h = detailBox.querySelector('#' + CSS.escape(sec)); if (h) h.scrollIntoView({ block: 'start', behavior: 'instant' }); };
  go();
  setTimeout(go, 80);
  setTimeout(go, 700);
}
// 이름이 한 줄에 다 안 들어가면 글자 크기는 그대로 두고 이름을 줄바꿈한다. 그때 뒤의 "(식약처, 2023.04.05)" 는 이름 마지막 줄 끝에 이어 붙여(notice-wrap) 줄 높이가 다른 줄과 같게(2줄) 한다
function fitNoticeNames(root) {
  root.querySelectorAll('.notice-row').forEach((row) => {
    row.classList.remove('notice-wrap');
    const el = row.querySelector('.notice-main');
    if (el && el.clientWidth && el.scrollWidth > el.clientWidth + 1) row.classList.add('notice-wrap');
  });
}
window.addEventListener('resize', () => { fitNoticeNames(testItemDropdown); fitNoticeNames(testResultsBox); });
// 목록 카드의 핀(약전 검색과 같다): 기본은 핀을 꽂은 상태(검색 범위 줄 아래의 고정 카드)이고, 핀을 누르면 카드가 없어지고 검색칸 오른쪽에 ▾ 가 생긴다(▾ 로 여는 팝업).
// 팝업의 제목에도 핀이 있어 누르면 다시 고정 카드가 된다. 이 브라우저에 기억해 둔다.
let testPinned = ListPins.get('test');
let testTypedSearch = false;  // true: 검색칸에 입력해 찾은 검색 결과를 보이는 중(고정 목록 카드는 숨는다). false: 목록 카드가 보인다
let testOpenToken = 0;        // 목록을 받아 오는 동안 닫기/검색어 입력이 있으면 그 열기를 취소하려고
const TEST_PIN_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/></svg>';
const testPinTitle = (on) => on ? '고정 해제: 목록 카드를 없애고 검색칸 오른쪽 ▾ 로 엽니다' : '고정: 목록을 카드로 항상 보여 줍니다';
function testPinBtnHtml() {
  return `<button type="button" class="pin-btn${testPinned ? ' on' : ''}" aria-pressed="${testPinned}" aria-label="목록 카드 고정" title="${testPinTitle(testPinned)}">${TEST_PIN_SVG}</button>`;
}
function syncTestPinned() {
  const testTabEl = document.getElementById('testTab');
  if (testPinned !== testItemDropdown.classList.contains('pinned-list')) {
    testItemDropdown.classList.toggle('pinned-list', testPinned);
    testTabEl.classList.toggle('pinned-on', testPinned);
    if (testPinned) testScopeEl.after(testItemDropdown);  // 검색 범위 줄 아래, 결과 카드 위
    else testItemToggle.after(testItemDropdown);          // 검색칸 안(팝업)
    syncDropdownOpenClass();
  }
  testItemDropdown.querySelectorAll('.pin-btn').forEach(b => { b.classList.toggle('on', testPinned); b.setAttribute('aria-pressed', testPinned); b.title = testPinTitle(testPinned); });
}
function toggleTestPin() {
  const wasOpen = testItemDropdown.style.display === 'block';
  testPinned = !testPinned;
  ListPins.set('test', testPinned);
  syncTestPinned();
  if (!testPinned) closeTestItemDropdown();  // 핀을 풀면 카드가 없어지고 ▾ 만 남는다
  else if (!wasOpen) showDefaultTestList();
  fitTestItemDropdownHeight();
}
// 목록에서 고른 항목을 표시한다(고른 항목은 navState.testIdx)
function markTestPicked() {
  testItemDropdown.querySelectorAll('.result-item.picked').forEach(el => el.classList.remove('picked'));
  if (navState.testMode !== testMode() || navState.testIdx < 0) return;
  if (testItemDropdown.querySelector('.result-item.test-herb.selected:not([hidden])')) return;  // 설명창에 연 생약 줄이 보이면 세로띠는 그 줄에만(고른 줄이 하나만 표시된다)
  const sub = testMode() === 'doc' ? (navState.testSub || '') : '';  // 생약시험법의 하위 항목(확인시험법·함량시험법)을 골랐으면 그 줄을 표시한다
  const row = [...testItemDropdown.querySelectorAll(`.result-item[data-idx="${navState.testIdx}"]`)].find(el => (el.dataset.sub || '') === sub);
  if (row) row.classList.add('picked');
}
// 생약규격집 목록의 +/− 버튼(약전 검색의 일반시험법 목록과 같다): '3. 생약시험법' 줄은 하위 항목(확인시험법, 함량시험법)을, 그 하위 항목 줄은 그 시험법이 적용되는 생약(공정서 품목) 줄들을 접고 편다.
// 처음에는 모두 + (접힌 상태)이고, 목록을 다시 열어도 유지한다. 카드(검색 결과)로는 보이지 않고, 목록 안에서 펼쳐 본다
const testFold = { tm: false, '확인시험법': false, '함량시험법': false };
const TEST_METHOD_SUBS = ['확인시험법', '함량시험법'];
function testFoldSignHtml(key) {
  const t = testFold[key] ? '하위 항목 접기' : '하위 항목 펼치기';
  return `<span class="fold-sign" data-fold="${key}" role="button" aria-label="${t}" title="${t}">${testFold[key] ? '−' : '+'}</span>`;
}
function applyTestFold() {
  testItemDropdown.querySelectorAll('.result-item[data-sub]').forEach(r => { r.hidden = !testFold.tm; });
  testItemDropdown.querySelectorAll('.result-item[data-par]').forEach(r => {
    const p = r.dataset.par;
    if (/^nt\d+s\d+$/.test(p)) r.hidden = !(testFold[p.split('s')[0]] && testFold[p]);  // (고시예규 목차의 절 줄: 문서 줄과 장 줄이 모두 펼쳐져야 보인다)
    else r.hidden = /^(it|nt)\d/.test(p) ? !testFold[p] : !(testFold.tm && testFold[p]);  // (시험항목 목록의 'it0'… 은 시험항목 줄 하나가 펼침 기준이다)
  });
  testItemDropdown.querySelectorAll('.fold-sign').forEach(sg => {
    const open = testFold[sg.dataset.fold];
    const t = open ? '하위 항목 접기' : '하위 항목 펼치기';
    sg.textContent = open ? '−' : '+';
    sg.title = t;
    sg.setAttribute('aria-label', t);
  });
  fitTestLeaves();
}
// 시험항목 목록은 하나만 펼쳐진다: idx 번 시험항목을 펼칠 때 나머지 시험항목은 접고 기준 값 거르기도 푼다
function closeOtherTestItems(idx) {
  Object.keys(testFold).filter(k => /^it\d+$/.test(k) && k !== 'it' + idx && testFold[k]).forEach(k => {
    testFold[k] = false;
    const i = Number(k.slice(2));
    if (testLimitFilter[i] != null) { delete testLimitFilter[i]; applyLimitFilter(i); }
  });
}
function toggleTestFold(key) {
  testFold[key] = !testFold[key];
  if (testFold[key] && /^it\d+$/.test(key)) closeOtherTestItems(Number(key.slice(2)));
  if (testFold[key] && TEST_METHOD_SUBS.includes(key)) TEST_METHOD_SUBS.forEach(s => { if (s !== key) testFold[s] = false; });  // 확인시험법·함량시험법은 둘 중 하나만 펼쳐진다
  if (testFold[key] && key.startsWith('it')) loadTestItemHerbs(Number(key.slice(2)));
  if (!testFold[key] && key.startsWith('it') && testLimitFilter[Number(key.slice(2))] != null) { delete testLimitFilter[Number(key.slice(2))]; applyLimitFilter(Number(key.slice(2))); }  // 항목을 접으면 기준 값 거르기도 푼다
  applyTestFold();
}
// 시험항목 목록의 +/− 버튼: 시험항목 줄 아래에 그 시험항목이 있는 생약(공정서 품목) 줄들을 접고 편다. 처음 펼칠 때 한 번 받아 둔다(/api/test_item_search)
const testItemHerbs = {};  // 시험항목 번호 -> 생약 목록
// 시험항목 목록 줄 오른쪽에 보이는 "(생약명 개수)": 항목마다 /api/test_item_search 가 돌려줄 생약 수를 한 번에 받아 둔다(실패하면 개수는 표시하지 않는다)
let testItemCounts = null;
let testItemLimitDist = {};  // 이산화황·납·비소·수은·카드뮴: 기준 값이 여러 개일 때 [["0.3", 418], ["0.7", 15], …] (줄 오른쪽 끝에 "0.3(418), 0.7(15)" 로 보인다)
async function getTestItemCounts() {
  if (testItemCounts) return testItemCounts;
  try {
    const [res, res2] = await Promise.all([
      fetch('/api/test_item_counts?' + TEST_ITEMS.map(t => 'item=' + encodeURIComponent(t.keywords.join(','))).join('&')),
      fetch('/api/test_item_limit_dist'),
    ]);
    const list = res.ok ? await res.json() : null;
    if (Array.isArray(list) && list.length === TEST_ITEMS.length) testItemCounts = list;
    if (res2.ok) testItemLimitDist = await res2.json();
  } catch (e) { /* 개수 없이 목록만 보인다 */ }
  return testItemCounts;
}
// 값마다 링크: 누르면 그 시험항목 줄 아래에 그 기준 값의 생약만 펼친다(testLimitFilter, 같은 값을 다시 누르면 모두 보인다)
const testLimitFilter = {};  // 시험항목 번호 -> 거르는 기준 값(문자열)
const limNum = (v) => parseFloat(String(v).replace(/,/g, ''));
const limHtml = (v) => escapeHtml(v).replace(/\bB1\b/g, 'B<sub>1</sub>');  // 곰팡이독소 "15.0 (B1 10.0) ppb 이하" 의 B1 은 1 을 아래첨자로
const testLimitDistHtml = (label, idx) => {
  const d = testItemLimitDist[label];
  if (!d || d.length < 2) return '';
  const txt = d.map(([v, n]) => `${v}(${n})`).join(', ');
  const link = ([v, n]) => `<a href="#" class="test-dist-v${testLimitFilter[idx] === v ? ' on' : ''}" data-idx="${idx}" data-val="${escapeHtml(v)}">${escapeHtml(v)}(${n})</a>`;
  // 값이 많으면(비소 등 5개 이상) 두 줄로 나눈다: 앞쪽 절반(올림)이 윗줄
  const cut = d.length > 4 ? Math.ceil(d.length / 2) : d.length;
  const lines = d.length > 4 ? [d.slice(0, cut), d.slice(cut)] : [d];
  const body = lines.map((ln, i) => `<span class="test-dist-ln">${ln.map(link).join(', ')}${i < lines.length - 1 ? ',' : ''}</span>`).join('');
  return `<span class="test-dist${lines.length > 1 ? ' two' : ''}" title="기준 값별 생약 수 - 값을 누르면 그 값의 생약만 보입니다: ${escapeHtml(txt)}">${body}</span>`;
};
// 거른 값이 아닌 생약 줄은 숨기고(.lim-off), 값 링크의 선택 표시를 맞춘다
function applyLimitFilter(idx) {
  const v = testLimitFilter[idx];
  testItemDropdown.querySelectorAll(`.result-item.test-herb[data-par="it${idx}"]`).forEach(r => {
    r.classList.toggle('lim-off', v != null && !(r.dataset.lim !== '' && limNum(r.dataset.lim) === limNum(v)));
  });
  testItemDropdown.querySelectorAll(`.test-dist-v[data-idx="${idx}"]`).forEach(a => a.classList.toggle('on', v != null && limNum(a.dataset.val) === limNum(v)));
  fitTestLeaves();
}
async function toggleLimitFilter(idx, val) {
  if (testLimitFilter[idx] != null && limNum(testLimitFilter[idx]) === limNum(val)) delete testLimitFilter[idx];  // 같은 값을 다시 누르면 모두 보인다
  else testLimitFilter[idx] = val;
  testFold['it' + idx] = true;
  closeOtherTestItems(idx);
  applyTestFold();
  await loadTestItemHerbs(idx);
  applyLimitFilter(idx);
}
async function loadTestItemHerbs(idx) {
  const row = testItemDropdown.querySelector(`.result-item[data-idx="${idx}"]:not([data-par])`);
  if (!row || testItemDropdown.querySelector(`.result-item[data-par="it${idx}"]`)) return;  // 이미 그려져 있다
  if (!testItemHerbs[idx]) {
    // (빈 응답·오류는 저장해 두지 않는다: 저장하면 이 항목은 다시 열어도 생약 줄이 비어 보인다)
    try {
      const res = await fetch('/api/test_item_search?item=' + encodeURIComponent(TEST_ITEMS[idx].keywords.join(',')));
      const list = res.ok ? await res.json() : null;
      if (!Array.isArray(list) || !list.length) return;
      testItemHerbs[idx] = list;
    } catch (e) { return; }
  }
  const row2 = testItemDropdown.querySelector(`.result-item[data-idx="${idx}"]:not([data-par])`);  // (기다리는 사이 목록을 다시 그렸을 수 있다)
  if (!row2 || testItemDropdown.querySelector(`.result-item[data-par="it${idx}"]`)) return;
  row2.insertAdjacentHTML('afterend', '<div class="test-leaf">' + testItemHerbs[idx].map(it => `<div class="result-item test-herb" data-id="${it.id}" data-par="it${idx}" data-lim="${it.limit ? (limNum(it.limit) || '') : ''}"${testFold['it' + idx] ? '' : ' hidden'}><span class="rname">${escapeHtml(it.name_primary || it.korean_name)}</span>${it.limit ? `<span class="test-lim" title="${escapeHtml(it.limit)}">${limHtml(it.limit)}</span>` : ''}</div>`).join('') + '</div>');
  applyShownHighlight();
  if (testLimitFilter[idx] != null) applyLimitFilter(idx); else fitTestLeaves();
}// 고정 카드 목록은 검색어를 입력해 찾는 중이 아닐 때 늘 보인다
function showDefaultTestList() {
  if (testPinned && !testTypedSearch) openTestItemDropdown();
}
async function openTestItemDropdown() {
  const token = ++testOpenToken;
  const pin = testPinBtnHtml();
  if (testMode() === 'notice') {
    const list = await fetchNotices();
    if (token !== testOpenToken || testMode() !== 'notice') return;  // 기다리는 사이 닫았거나 범위를 바꿨다
    testItemDropdown.dataset.mode = 'notice';
    testItemDropdown.classList.remove('test-acc');
    testItemDropdown.innerHTML = `<div class="group-label has-pin"><span>고시·예규 전체 목록 (${list.length})</span>${pin}</div>`
      + (list.length ? list.map((n, i) => noticeRowHtml(n, i, n.name === testItemInput.value)).join('') : '<div class="empty-msg">고시검색 폴더에 파일이 없습니다.</div>');
    testItemDropdown.querySelectorAll('.result-item[data-idx], .result-item[data-nidx]').forEach(el => {
      el.addEventListener('click', (ev) => {
        const sign = ev.target.closest('.fold-sign');
        if (sign) { toggleTestFold(sign.dataset.fold); return; }  // +/− 버튼: 목차만 접고 편다(고르는 것은 아니다)
        if (el.dataset.sec) {
          const own = el.querySelector(':scope > .fold-sign');
          if (own) toggleTestFold(own.dataset.fold);  // 절 줄이 이어지는 장 줄은 누를 때마다 절 줄이 열렸다 닫힌다(+/− 버튼과 같고, 그 제목으로 이동하는 것도 그대로)
          openNoticeSection(Number(el.dataset.nidx), el.dataset.sec, el);
          return;
        }
        if (el.classList.contains('has-fold-lead')) toggleTestFold('nt' + el.dataset.idx);  // 목차가 있는 문서 줄을 누를 때마다 목차가 열렸다 닫힌다(+/− 버튼과 같고, 문서를 여는 것도 그대로)
        selectTestEntry(Number(el.dataset.idx));
      });
    });
    testItemDropdown.style.display = 'block';
    markTestPicked();
    syncDropdownOpenClass();
    fitTestItemDropdownHeight();
    fitNoticeNames(testItemDropdown);
    return;
  }
  const list = testList();
  const isDoc = testMode() === 'doc';
  const docs = isDoc ? await getKhpDocs() : null;
  const counts = isDoc ? null : await getTestItemCounts();  // 시험항목 목록 줄 오른쪽 "(생약명 개수)"
  if (token !== testOpenToken || testMode() !== (isDoc ? 'doc' : 'item')) return;  // 기다리는 사이 닫았거나 범위를 바꿨다
  const mdoc = isDoc ? docs.find(d => d.key === 'method') : null;
  testItemDropdown.dataset.mode = testMode();
  // 생약규격집 목록: '3. 생약시험법' 줄은 왼쪽 +/− 버튼으로 하위 항목(확인시험법, 함량시험법)을 접고 편다. 하위 항목 줄도 +/− 버튼으로 그 시험법의 생약 줄들을 접고 편다
  testItemDropdown.innerHTML = `<div class="group-label has-pin"><span>${testMode() === 'item' ? '시험항목' : '생약규격집'} 전체 목록 (${list.length})</span>${pin}</div>`
    + list.map((t, i) => {
      const fold = isDoc && t.key === 'method';
      const itemFold = !isDoc;  // 시험항목 목록은 모든 줄에 +/− 버튼(그 시험항목이 있는 생약 줄을 접고 편다)
      return (fold && mdoc ? '<div class="test-tm-grp">' : itemFold ? '<div class="test-it-grp">' : '') + `
    <div class="result-item${fold || itemFold ? ' has-fold-lead' : ''}" data-idx="${i}">${fold ? testFoldSignHtml('tm') : itemFold ? testFoldSignHtml('it' + i) : ''}
      <span class="rname">${escapeHtml(t.label)}</span>${counts && counts[i] != null ? `<span class="test-cnt">(${counts[i]})</span>${testLimitDistHtml(t.label, i)}` : ''}
    </div>
  ` + (fold && mdoc ? TEST_METHOD_SUBS.map(s => {
        const g = (mdoc.groups || []).find(x => x.label === s);
        // 하위 항목 줄과 그 아래 생약 줄을 한 묶음(.test-sub-grp)으로 싸 둔다: 펼친 하위 항목 줄이 그 묶음 안에서만 위에 고정(sticky)되려고
        return `<div class="test-sub-grp" data-grp="${s}"><div class="result-item test-sub has-fold-lead" data-idx="${i}" data-sub="${s}"${testFold.tm ? '' : ' hidden'}>${testFoldSignHtml(s)}<span class="rname">${s}</span>${g ? `<span class="test-cnt">(${g.items.length})</span>` : ''}</div>`
          + '<div class="test-leaf">' + (g ? g.items.map(it => `<div class="result-item test-herb" data-id="${it.id}" data-par="${s}"${testFold.tm && testFold[s] ? '' : ' hidden'}><span class="rname">${escapeHtml(it.name_primary || it.korean_name)}</span></div>`).join('') : '') + '</div></div>';
      }).join('') + '</div>' : itemFold ? '</div>' : '');  // (시험항목 줄은 그 줄과 아래 생약 줄을 한 묶음(.test-it-grp)으로 싼다: 펼친 시험항목 줄이 그 묶음 안에서만 위에 고정되려고)
    }).join('');
  testItemDropdown.querySelectorAll('.result-item').forEach(el => {
    el.addEventListener('click', (ev) => {
      const dv = ev.target.closest('.test-dist-v');
      if (dv) { ev.preventDefault(); ev.stopPropagation(); toggleLimitFilter(Number(dv.dataset.idx), dv.dataset.val); return; }  // 기준 값 링크: 그 값의 생약만 펼친다
      const sign = ev.target.closest('.fold-sign');
      if (sign) { toggleTestFold(sign.dataset.fold); return; }  // +/− 버튼: 하위 항목만 접고 편다(고르는 것은 아니다)
      if (el.dataset.par) {  // 시험법에 적용되는 생약 줄: 그 생약을 오른쪽 설명창에 연다(목록은 그대로)
        closeTestItemDropdown(true);
        showDetail(el.dataset.id);
        return;
      }
      if (el.dataset.sub) { toggleTestFold(el.dataset.sub); selectKhpTab(Number(el.dataset.idx), el.dataset.sub); return; }  // 하위 항목 줄: 누를 때마다 열렸다 닫히고(+/− 버튼과 같다), 그 시험법의 첫 생약을 설명창에 연다
      if (el.classList.contains('has-fold-lead')) toggleTestFold(isDoc ? 'tm' : 'it' + el.dataset.idx);  // 생약시험법(시험항목) 줄을 누를 때마다 하위 항목이 열렸다 닫힌다(+/− 버튼과 같고, 그 항목을 고르는 것도 그대로)
      selectTestEntry(Number(el.dataset.idx));
    });
  });
  testItemDropdown.style.display = 'block';
  setTestLabelHeight();
  testItemDropdown.classList.toggle('test-acc', isDoc);  // (생약규격집 목록만 이 방식. 시험항목 목록은 줄이 많아 목록 칸 전체가 스크롤된다)
  if (!isDoc) Object.keys(testFold).filter(k => k.startsWith('it') && testFold[k]).forEach(k => loadTestItemHerbs(Number(k.slice(2))));  // (펼쳐 둔 시험항목은 생약 줄까지 다시 그린다)
  markTestPicked();
  syncDropdownOpenClass();
  fitTestItemDropdownHeight();
  applyShownHighlight();
}
// 목록 맨 위 제목 줄(sticky)의 높이: 시험항목 목록의 펼친 시험항목 줄이 그 바로 아래에 고정되도록 CSS 변수로 알려 준다
function setTestLabelHeight() {
  const l = testItemDropdown.querySelector('.group-label');
  const h = l ? l.getBoundingClientRect().height : 0;
  if (h) testItemDropdown.style.setProperty('--tl-h', h + 'px');
}
if (window.ResizeObserver) new ResizeObserver(setTestLabelHeight).observe(testItemDropdown);
if (window.ResizeObserver) new ResizeObserver(() => { const l = comboDropdown.querySelector('.group-label'); const h = l ? l.getBoundingClientRect().height : 0; if (h) comboDropdown.style.setProperty('--tl-h', h + 'px'); }).observe(comboDropdown);  // (과명 목록: 펼친 과명 줄이 제목 줄 바로 아래에 고정되도록 제목 줄 높이를 알려 준다)
// 생약규격집·시험항목 목록(약전 검색의 분류별 목록과 같은 방식): 목록 칸 자체는 스크롤하지 않는다. 제목 줄과 총칙·생약시험법·확인시험법·함량시험법 등 줄은 제자리에 고정하고,
// 펼친 줄 아래의 생약 줄 묶음(.test-leaf)만 그 안에서 스크롤한다. 펼친 묶음들이 남는 높이를 나눠 갖게 max-height 를 정한다(짧은 묶음의 남는 몫은 긴 묶음에 준다)
function fitTestLeaves() {
  const dd = testItemDropdown;
  if (dd.style.display !== 'block' || !dd.classList.contains('test-acc')) return;
  const all = [...dd.querySelectorAll('.test-leaf')];
  all.forEach(b => { b.style.maxHeight = ''; });
  const leaves = all.filter(b => b.offsetHeight > 0);
  if (!leaves.length) return;
  const nat = leaves.map(b => b.scrollHeight);
  const fixed = dd.scrollHeight - leaves.reduce((s, b) => s + b.offsetHeight, 0);
  let budget = Math.max(dd.clientHeight - fixed, 0);
  const minH = 72;  // 펼친 묶음은 적어도 두어 줄은 보이게
  const order = leaves.map((_, i) => i).sort((a, b) => nat[a] - nat[b]);
  const give = new Array(leaves.length).fill(0);
  order.forEach((i, k) => {
    const share = budget / (order.length - k);
    give[i] = Math.max(Math.min(nat[i], share), Math.min(nat[i], minH));
    budget -= give[i];
  });
  leaves.forEach((b, i) => { b.style.maxHeight = give[i] >= nat[i] ? '' : Math.floor(give[i]) + 'px'; });
}
// keepPinned: 항목을 고르는 등으로 불릴 때, 고정 카드 목록은 닫지 않는다(팝업만 닫힌다)
function closeTestItemDropdown(keepPinned) {
  if (keepPinned && testItemDropdown.classList.contains('pinned-list')) return;
  testOpenToken += 1;
  testItemDropdown.style.display = 'none';
  syncDropdownOpenClass();
}
// 시험항목 목록의 생약 줄(+ 로 펼친 뒤 나중에 그려진 줄): 그 생약을 오른쪽 설명창에 연다(그 시험항목이 강조되어 보인다. 목록은 그대로)
testItemDropdown.addEventListener('click', (ev) => {
  const herb = ev.target.closest('.result-item.test-herb[data-par^="it"]');
  if (!herb) return;
  closeTestItemDropdown(true);
  showDetail(herb.dataset.id, TEST_ITEMS[Number(herb.dataset.par.slice(2))]);
});
testItemDropdown.addEventListener('click', (ev) => {
  if (!ev.target.closest('.pin-btn')) return;
  ev.stopPropagation();
  toggleTestPin();
});

// 목록은 css의 기본 max-height(60vh)만 쓰면 창이 넓어도
// 그 비율에 갇혀 불필요하게 스크롤이 생길 수 있다. 생약 검색 탭의
// comboDropdown과 같은 "창 아래끝 - 24px" 식으로 실제 남은 공간을 다시
// 계산해 넣어, 공간이 넉넉하면(목록 전체 높이보다 크면) 스크롤 없이
// 전체 목록이 그대로 다 보이게 한다.
function fitTestItemDropdownHeight() {
  if (testItemDropdown.style.display !== 'block') return;
  const top = testItemDropdown.getBoundingClientRect().top;
  const bottomGap = 15;
  const height = window.innerHeight - top - bottomGap;
  testItemDropdown.style.maxHeight = (mobileListMaxHeight() || Math.max(160, height)) + 'px';  // (고정 카드 목록이 보이는 동안 검색 결과 카드는 숨는다. 약전 검색의 고정 카드와 같다)
  fitTestLeaves();
}
// 결과 카드가 나타나거나 사라지면 목록 카드와 결과 카드의 높이를 다시 맞춘다
new MutationObserver(() => requestAnimationFrame(() => { fitTestItemDropdownHeight(); fitTestResultsHeight(); }))
  .observe(testResultsBox, { childList: true, attributes: true, attributeFilter: ['style'] });
window.addEventListener('resize', fitTestItemDropdownHeight);

function selectTestEntry(idx, sub) {
  if (testMode() === 'notice') return selectNotice(idx);
  return testMode() === 'item' ? selectTestItem(TEST_ITEMS[idx]) : selectKhpTab(idx, sub);
}

// 고시예규 고르기: 검색칸에 그 파일 이름을 넣고, 아래 카드에 고시·예규 목록(고른 것을 표시)을 보인다
async function selectNotice(idx, opt = {}) {
  closeTestItemDropdown(true);
  const list = noticeList.length ? noticeList : await fetchNotices();
  const n = list[idx];
  if (!n) return;
  testItemInput.value = n.name;
  khpSearchSeq++;
  khpSearchDone = true;  // (고른 뒤 칸을 누르면 이름 전체를 블록 선택한다)
  testTypedSearch = false;
  navSet({ testMode: 'notice', testIdx: idx, testQ: '' });
  markTestPicked();
  testItemDropdown.querySelectorAll('.notice-row').forEach(el => el.classList.toggle('notice-picked', Number(el.dataset.idx) === idx));
  // 목록에서 고른 항목은 검색 결과 카드를 만들지 않는다(목록 카드가 고른 항목을 표시한다)
  testResultsBox.style.display = 'none';
  testResultsBox.innerHTML = '';
  testItemDropdown.querySelectorAll('.notice-sec.sec-on').forEach(x => x.classList.remove('sec-on'));
  if (!navRestoring) await showNotice(n, opt.pdf ? { viewPdf: true, force: true } : {});  // 오른쪽 설명창에 그 고시·예규의 내용을 연다(뒤로/앞으로 가기로 복원하는 중에는 설명창 복원이 따로 한다)
}

// 고시예규 검색(검색칸에 입력): 문서 이름과 본문에서 찾는다(서버 /api/notice_search). 결과는 생약규격집 검색과 같은 모양(요약 줄, 카드, 줄마다 일치 쪽·횟수와 둘레의 글)이다.
// 줄을 누르면 그 문서가 설명창에 열리고, PDF 는 처음 일치한 쪽이 열린다.
// 검색 결과 줄에서 PDF 검색어 위치(쪽 위에서의 pt, 쪽 크기)를 꺼낸다(없으면 null)
const noticeGeo = (it) => (it && it.y != null && it.ph ? { y: it.y, pw: it.pw, ph: it.ph } : null);
async function doNoticeSearch(q) {
  const seq = ++khpSearchSeq;
  testTypedSearch = true;
  closeTestItemDropdown();
  let data = null;
  try { data = await (await fetch('/api/notice_search?q=' + encodeURIComponent(q))).json(); } catch (e) { data = null; }
  if (seq !== khpSearchSeq) return data;
  const items = data ? data.items : [];
  testResultsBox.style.display = 'flex';
  if (!items.length) {
    testResultsBox.innerHTML = `<div class="empty-msg">${data ? `고시·예규의 이름이나 본문에 "${escapeHtml(q)}"이(가) 들어 있는 문서가 없습니다.` : '검색 결과를 받지 못했습니다.'}</div>`;
  } else {
    testResultsBox.innerHTML = `<div class="khp-hit-summary">"${escapeHtml(q)}" 검색 결과 ${items.length}건</div>`
      + `<div class="result-group"><div class="group-label">고시·예규 (${items.length})</div>${items.map((it, i) => {
        const sn = it.snippet;
        const where = it.count ? `${it.page ? `${it.page}쪽 · ` : ''}${it.count}곳` : '이름';
        return `<div class="result-item khp-hit notice-row notice-hit" data-i="${i}">${noticeNameHtml(it)}`
          + `<span class="khp-hit-snip"><span class="khp-hit-count">${where}</span>${sn ? ` ${escapeHtml(sn[0])}<mark>${escapeHtml(sn[1])}</mark>${escapeHtml(sn[2])}` : ''}</span></div>`;
      }).join('')}</div>`;
    testResultsBox.querySelectorAll('.notice-pdf-btn').forEach(b => { b.dataset.hl = q; });  // (PDF 배지를 눌러 연 PDF 원문에도 검색어 형광펜)
    testResultsBox.onclick = (ev) => {
      const row = ev.target.closest('.notice-hit');
      const it = row && items[Number(row.dataset.i)];
      if (it) showNotice({ name: it.name, ext: it.ext, file: it.file, html: !!it.html }, { page: it.page, hl: q, geo: noticeGeo(it) });
    };
    fitTestResultsHeight();
    fitNoticeNames(testResultsBox);
  }
  navSet({ testMode: 'notice', testIdx: -1, testSub: '', testQ: q }, 'replace');
  khpSearchDone = true;
  return data;
}

// 한약처방 목록 표의 처방명(링크)을 누르면 설명창의 그 처방(제목줄)으로 이동한다(제목줄이 화면 맨 위로)
detailBox.addEventListener('click', (ev) => {
  const a = ev.target.closest('.nd-rx-link');
  if (!a) return;
  ev.preventDefault();
  const target = detailBox.querySelector('#nd-rx-' + CSS.escape(a.dataset.rx));
  if (target) target.scrollIntoView({ block: 'start', behavior: 'instant' });
});
// PDF 를 웹 페이지로 바꾼 고시예규의 긴 표 위 검색칸(.nd-filter): 입력한 말이 이름 칸(둘째 칸)에 들어 있는 줄만 보인다(공백·하이픈·대소문자는 무시)
detailBox.addEventListener('input', (ev) => {
  const f = ev.target.closest('.nd-filter');
  if (!f) return;
  const norm = (s) => (s || '').replace(/[\s\-]+/g, '').toLowerCase();
  const q = norm(f.value);
  const wrap = f.nextElementSibling;
  const table = wrap && wrap.querySelector('table');
  if (!table) return;
  let shown = 0;
  [...table.rows].slice(1).forEach(tr => {
    const hit = !q || norm(tr.cells[1] ? tr.cells[1].textContent : tr.textContent).includes(q);
    tr.hidden = !hit;
    if (hit) shown += 1;
  });
  table.hidden = !shown;
  const empty = wrap.nextElementSibling;
  if (empty && empty.classList.contains('nd-filter-empty')) empty.hidden = !!shown;
});
// 긴 표(.nd-filter 아래의 표, 한약처방 목록 표 .nd-list)를 위로 스크롤해 머리행이 화면 위로 지나가면 머리행을 화면 맨 위에 고정해 보인다.
// (표 상자가 가로 스크롤 칸이라 CSS sticky 는 쓸 수 없어 복사한 머리행을 position:fixed 로 띄운다. 가로로 밀어 보면 같이 밀린다)
function ndStickyHead() {
  const wraps = new Set(detailBox.querySelectorAll('.nd-filter + .nd-tblwrap'));
  detailBox.querySelectorAll('.nd-tblwrap > .nd-list').forEach(t => wraps.add(t.parentElement));
  wraps.forEach(wrap => {
    const table = wrap.querySelector('table');
    const head = table && table.rows[0];
    let fh = wrap._ndFh;
    const r = table && !table.hidden ? table.getBoundingClientRect() : null;
    const hh = head ? head.getBoundingClientRect().height : 0;
    const show = !!(r && head && r.top < 0 && r.bottom > hh + 4);
    if (!show) { if (fh) fh.hidden = true; return; }
    if (!fh) {
      fh = document.createElement('div');
      fh.className = 'nd-floathead';
      fh.setAttribute('aria-hidden', 'true');
      fh.innerHTML = '<table class="' + table.className + '"></table>';
      fh.firstChild.appendChild(head.cloneNode(true));
      wrap.closest('.notice-doc').appendChild(fh);
      wrap._ndFh = fh;
    }
    const wr = wrap.getBoundingClientRect();
    const ft = fh.firstChild;
    ft.style.width = table.offsetWidth + 'px';
    [...head.cells].forEach((c, i) => { if (ft.rows[0].cells[i]) ft.rows[0].cells[i].style.width = c.getBoundingClientRect().width + 'px'; });
    ft.style.transform = 'translateX(' + (-wrap.scrollLeft) + 'px)';
    fh.style.left = wr.left + 'px';
    fh.style.width = wrap.clientWidth + 'px';
    fh.hidden = false;
  });
}
window.addEventListener('scroll', ndStickyHead, { passive: true });
window.addEventListener('resize', ndStickyHead);
detailBox.addEventListener('scroll', ndStickyHead, true);

// 고시·예규 내용 보기: PDF 는 PDF 보기(관능검사해설서와 같은 방식), hwpx 는 글과 표를 읽어 설명창에 보인다(서버 /api/notice_doc)
async function showNotice(n, opts = {}) {
  if (!n) return;
  if (n.pdf === undefined || (n.ext === 'pdf' && n.html === undefined)) {
    // (검색 결과·기록에서 온 항목에는 표시 방식·PDF 원문 파일이 없다 -> 고시예규 목록에서 찾아 붙인다)
    const list = noticeList.length ? noticeList : await fetchNotices();
    const f = list.find(x => x.file === n.file);
    n = { ...n, html: n.html === undefined ? !!(f && f.html) : n.html, pdf: f ? f.pdf : '' };
  }
  // 지금 설명창에 같은 문서가 같은 검색어·같은 보기(웹 페이지 / PDF 원문)로 이미 열려 있으면 다시 읽지 않는다(카드 목록의 같은 줄을 다시 눌러도 PDF·문서를 새로 받지 않는다)
  const asPdf = !!opts.viewPdf || (n.ext === 'pdf' && !n.html);  // PDF 단추로 연 것(또는 웹 페이지로 바꿀 수 없는 PDF)은 PDF 원문 뷰어로
  const sig = `${n.file}|${opts.hl || ''}|${asPdf ? 'pdf' : 'doc'}`;
  if (!opts.force && detailBox.classList.contains('show') && [...detailBox.querySelectorAll('[data-notice]')].some(el => el.dataset.notice === sig)) return;
  if (asPdf) {
    const pdfFile = n.pdf || n.file;
    // 검색해서 연 경우(opts.hl)에는 서버가 검색어 자리에 노란 형광펜을 넣은 PDF 를 보낸다
    showSensoryDetail({ pdf_url: `/api/notice_pdf?file=${encodeURIComponent(pdfFile)}${opts.hl ? `&hl=${encodeURIComponent(opts.hl)}` : ''}`, korean_name: n.name, source_file: pdfFile, page_start: 0, page_end: 0, page: opts.page || 1, geo: opts.geo || null }, opts);
    const frame = detailBox.querySelector('.sensory-frame');
    if (frame) frame.dataset.notice = sig;
    return;
  }
  let data = null;
  try {
    const res = await fetch('/api/notice_doc?file=' + encodeURIComponent(n.file));
    if (res.ok) data = await res.json();
  } catch (e) { data = null; }
  navSet({ view: { type: 'notice', item: { name: n.name, ext: n.ext, file: n.file, hl: opts.hl || '' } } }, opts.replace ? 'replace' : 'push');
  // 제목 끝의 "(복지부 고시 제2025-241호, 2025.12.30)"는 글자를 줄여 보인다
  const nm = /^(.*?)\s*(\([^()]*\))$/.exec(n.name);
  const nameMain = escapeHtml(nm ? nm[1] : n.name);
  const nameSub = nm ? `<span class="notice-h2-sub">${escapeHtml(nm[2])}</span>` : '';
  detailBox.classList.remove('sensory-mode');
  detailBox.dataset.itemId = '';
  detailBox.dataset.itemName = n.name;
  detailBox.innerHTML = `
    <div class="detail-header">
      <div class="detail-title-row">
        <div class="detail-name-line">
          <h2>${nameMain}${nameSub}${noticeBadgeHtml(n, opts.hl)}</h2>
          <span class="detail-name-gap" aria-hidden="true"></span>
          <div class="detail-zoom" role="group" aria-label="글자 크기">
            <button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button>
            <span class="detail-zoom-pct" aria-live="polite">100%</span>
            <button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button>
          </div>
        </div>
      </div>
    </div>
    ${data ? data.html : '<div class="empty-msg">문서를 읽지 못했습니다.</div>'}
  `;
  refreshDetailZoomUi();
  _showDetailBox();
  const doc = detailBox.querySelector('.notice-doc');
  if (doc) doc.dataset.notice = sig;
  // 검색해서 연 경우: 본문의 검색어를 노랗게 칠하고, 처음 나오는 곳이 화면 가운데에 오게 한다(PDF 는 서버가 형광펜을 넣어 보낸다).
  // 설명창을 여는 부드러운 스크롤(_showDetailBox)이 끝난 뒤에 한 번, 레이아웃이 자리를 잡은 뒤 한 번 더 바로(애니메이션 없이) 맞춘다
  if (opts.hl && data) {
    const first = highlightIn(doc, opts.hl);
    if (first) {
      const center = () => first.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
      setTimeout(center, 80);
      setTimeout(center, 700);
    }
  }
}

async function selectTestItem(testItem) {
  closeTestItemDropdown(true);
  testItemInput.value = testItem.label;
  testTypedSearch = false;
  navSet({ testMode: 'item', testIdx: TEST_ITEMS.indexOf(testItem), testQ: '' });
  markTestPicked();
  // 목록에서 고른 항목은 검색 결과 카드를 만들지 않는다(목록 카드가 고른 항목을 표시한다)
  testResultsBox.style.display = 'none';
  testResultsBox.innerHTML = '';
  if (testItemDropdown.style.display !== 'block') showDefaultTestList();  // (이름을 입력해 찾은 결과에서 골랐으면 숨어 있던 목록 카드가 다시 보인다)
  // (시험항목을 골라도 첫 번째 생약을 저절로 설명창에 열지 않는다. 생약 줄을 눌러야 열린다)
}

// sub: 생약시험법의 하위 항목('확인시험법' 또는 '함량시험법')을 골랐을 때 그 이름. 그 묶음의 카드만 보인다
async function selectKhpTab(idx, sub = '') {
  closeTestItemDropdown(true);
  const tab = KHP_TABS[idx];
  if (tab.key !== 'method' || !TEST_METHOD_SUBS.includes(sub)) sub = '';
  testItemInput.value = sub ? `${tab.label} > ${sub}` : tab.label;
  khpSearchSeq++;  // (입력해서 찾는 중이던 검색은 버린다)
  khpSearchDone = true;  // (목록에서 고른 뒤에도 칸을 누르면 이름 전체를 블록 선택한다)
  testTypedSearch = false;
  navSet({ testMode: 'doc', testIdx: idx, testSub: sub, testQ: '' });
  if (sub && navRestoring) { testFold.tm = true; TEST_METHOD_SUBS.forEach(s => { testFold[s] = s === sub; }); applyTestFold(); }  // 뒤로/앞으로 가기로 하위 항목 선택을 복원하면 그 줄이 보이게 펼친다
  markTestPicked();
  const doc = (await getKhpDocs()).find(d => d.key === tab.key);
  if (!doc) return;
  // 목록에서 고른 항목은 검색 결과 카드를 만들지 않는다. 생약시험법의 확인시험법/함량시험법과 그 아래 생약 줄은 목록 카드 안에서 +/− 로 펼쳐 본다
  const groups = doc.groups ? doc.groups.filter(g => !sub || g.label === sub) : [{ label: '생규집', items: [{ id: doc.id, korean_name: tab.label.replace(/^\d+\.\s*/, '') }] }];
  testResultsBox.style.display = 'none';
  testResultsBox.innerHTML = '';
  applyShownHighlight();
  // 항목을 고르면 그 목록의 첫 번째 항목(문서 하나면 그 문서)을 오른쪽 설명창에 연다. 뒤로/앞으로 가기로 화면을 복원하는 중에는 열지 않는다
  const first = groups.flatMap(g => g.items)[0];
  if (first && !sub && !doc.groups && !navRestoring) {  // (생약시험법·확인시험법·함량시험법 줄을 골랐을 때는 첫 생약을 저절로 열지 않는다)
    await showDetail(first.id);
    applyShownHighlight();
  }
}

// 생약규격집 범위의 본문 검색(검색칸에 입력): 1. 총칙, 2. 포제법, 3. 생약시험법(확인시험법·함량시험법), 4. 표준품·시약·시액의 본문에서만 찾는다(/api/khp_search).
// 결과는 약전 검색 화면의 통칙·제제총칙·일반정보 탭 검색 결과와 같은 모양이다: 맨 위에 '"검색어" 검색 결과 N항목' 줄, 묶음마다 카드 하나(제목 오른쪽에 개수),
// 줄마다 이름과 일치한 횟수("N곳"), 그 아래 처음 일치한 부분 둘레의 글(검색어는 노랗게). 한 카드에 처음 100개만 보이고 "더 보기"로 이어서 본다.
// 줄을 누르면 그 항목이 오른쪽 설명창에 열리고 본문의 검색어가 노랗게 표시된다.
let khpSearchSeq = 0;
let khpSearchTimer = null;
let noticeEnterQ = '';  // 고시예규: Enter 로 첫 문서를 연 검색어. 같은 검색어로 Enter 를 또 누르면 목록만 새로 고치고 설명창(보던 문서)은 그대로 둔다. 검색어를 고치거나 범위를 바꾸면 비운다
let khpSearchDone = false;  // 검색을 마친 상태(입력하면 false). 이때 검색칸을 다시 누르면 검색어 전체를 블록 선택한다
let khpSelectAllOnMouseUp = false;
const KHP_HIT_PAGE = 100;
function khpHitRowHtml(it) {
  const sn = it.snippet;
  return `
    <div class="result-item khp-hit" data-id="${it.id}">
      <span class="rname">${escapeHtml(it.korean_name)}<span class="khp-hit-count" title="본문에서 일치한 곳">${it.count}곳</span></span>
      ${sn ? `<span class="khp-hit-snip">${escapeHtml(sn[0])}<mark>${escapeHtml(sn[1])}</mark>${escapeHtml(sn[2])}</span>` : ''}
    </div>`;
}
async function doKhpSearch(q) {
  const seq = ++khpSearchSeq;
  testTypedSearch = true;
  closeTestItemDropdown();
  let data = null;
  if (q.replace(/\s+/g, '').length >= 2) {
    try { data = await (await fetch('/api/khp_search?q=' + encodeURIComponent(q))).json(); } catch (e) { data = null; }
  }
  if (seq !== khpSearchSeq) return data;
  const groups = data ? data.groups : [];
  testResultsBox.style.display = 'flex';
  if (!groups.length) {
    testResultsBox.innerHTML = `<div class="empty-msg">${data ? `생약규격집(총칙·포제법·생약시험법·표준품·시약·시액) 본문에 "${escapeHtml(q)}"이(가) 들어 있는 항목이 없습니다.` : '본문 검색은 2글자 이상 입력하세요.'}</div>`;
  } else {
    const total = groups.reduce((s, g) => s + g.items.length, 0);
    testResultsBox.innerHTML = `<div class="khp-hit-summary">"${escapeHtml(q)}" 검색 결과 ${total}항목</div>` + groups.map((g, gi) => `
      <div class="result-group" data-g="${gi}" data-shown="${Math.min(g.items.length, KHP_HIT_PAGE)}">
        <div class="group-label">${escapeHtml(g.label)} (${g.items.length})</div>
        ${g.items.slice(0, KHP_HIT_PAGE).map(khpHitRowHtml).join('')}
        ${g.items.length > KHP_HIT_PAGE ? `<button type="button" class="khp-hit-more">더 보기 (남은 ${g.items.length - KHP_HIT_PAGE}개)</button>` : ''}
      </div>`).join('');
    testResultsBox.onclick = (ev) => {  // (한 번 그린 결과마다 새로 건다)
      const more = ev.target.closest('.khp-hit-more');
      if (more) {
        const group = more.closest('.result-group');
        const items = groups[Number(group.dataset.g)].items;
        const shown = Number(group.dataset.shown);
        const next = items.slice(shown, shown + KHP_HIT_PAGE);
        more.insertAdjacentHTML('beforebegin', next.map(khpHitRowHtml).join(''));
        group.dataset.shown = shown + next.length;
        const left = items.length - Number(group.dataset.shown);
        if (left > 0) more.textContent = `더 보기 (남은 ${left}개)`; else more.remove();
        applyShownHighlight();
        return;
      }
      const row = ev.target.closest('.khp-hit');
      if (row) showDetail(row.dataset.id, undefined, { hl: q });
    };
    applyShownHighlight();
    fitTestResultsHeight();
  }
  navSet({ testMode: 'doc', testIdx: -1, testSub: '', testQ: q }, 'replace');
  khpSearchDone = true;
  return data;
}
// 시험항목 범위의 이름 찾기(검색칸에 입력): 시험항목 이름의 '처음부터' 같은 글자로 시작할 때만 맞는다('변패, 산패'는 '변패'·'산패' 각각이 이름). 시험·함량처럼 이름 중간·끝 글자는 맞지 않는다.
// 맞는 항목이 하나로 정해질 때만 연다: 정 → 정량법·정유함량 둘 다 시작되므로 열지 않고, 정량 / 정유 처럼 하나로 구분되면 연다(doItemSearch).
const normItemQ = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
function matchTestItems(q) {
  const k = normItemQ(q);
  if (!k) return [];
  const hits = TEST_ITEMS.map((t, i) => (t.label.split(',').some(n => normItemQ(n).startsWith(k)) ? i : -1)).filter(i => i >= 0);
  return hits.length === 1 ? hits : [];
}
const testSearchOpened = new Set();  // 검색어를 입력해서 펼친 시험항목 번호(검색어를 지우면 다시 접는다)
async function doItemSearch(q) {
  const seq = ++khpSearchSeq;
  const hits = matchTestItems(q);
  if (hits.length) {
    // 찾은 시험항목은 목록 카드에서 '그 자리에서' 펼친다(목록에서 줄을 누를 때와 같다. 맨 위로 옮기지 않는다). 가려져서 안 보일 때만 보이는 곳까지 최소한 스크롤한다.
    // 이전 검색으로 펼친 다른 항목은 접고, 이미 열려 있는 목록은 다시 그리지 않는다(다시 그리면 스크롤 위치가 흐트러진다)
    const idx = hits[0];
    testTypedSearch = false;
    testResultsBox.style.display = 'none';
    testResultsBox.innerHTML = '';
    const had = testSearchOpened.has(idx), wasOpen = !!testFold['it' + idx];
    testSearchOpened.forEach(k => { if (k !== idx) testFold['it' + k] = false; });
    testSearchOpened.clear();
    testFold['it' + idx] = true;
    if (had || !wasOpen) testSearchOpened.add(idx);
    if (testItemDropdown.style.display === 'block' && testItemDropdown.dataset.mode === 'item' && testItemDropdown.querySelector('.result-item[data-idx]')) applyTestFold();
    else await openTestItemDropdown();
    await loadTestItemHerbs(idx);  // (생약 줄까지 그려져야 보이는지 알 수 있다)
    if (seq === khpSearchSeq) ensureTestItemVisible(idx);
  } else {
    // 시험항목 이름이 아니면 생약명으로 찾는다: 이름이 맞는 생약마다 그 생약이 들어 있는 시험항목만 검색 결과 카드에 보인다
    await doHerbTestSearch(q, seq);
  }
  navSet({ testMode: 'item', testIdx: -1, testSub: '', testQ: q }, 'replace');
  khpSearchDone = true;
  return hits;
}
// 시험항목 범위에서 생약명 검색(/api/herb_test_items; 생약명 전체가 일치할 때만): 생약마다 카드 하나(제목 = 생약명), 줄 = 그 생약이 들어 있는 시험항목(납·비소 등은 오른쪽 끝에 기준 수치).
// 줄을 누르면 그 생약이 오른쪽 설명창에 열리고 그 시험항목 부분이 표시된다(목록에서 시험항목 아래 생약 줄을 누를 때와 같다)
let testHitPicked = null;  // 생약명 검색 결과 카드에서 누른 시험항목 줄 {id, idx}
async function doHerbTestSearch(q, seq) {
  let data = null;
  try {
    const res = await fetch('/api/herb_test_items?q=' + encodeURIComponent(q) + '&' + TEST_ITEMS.map(t => 'item=' + encodeURIComponent(t.keywords.join(','))).join('&'));
    data = res.ok ? await res.json() : null;
  } catch (e) { data = null; }
  if (seq !== khpSearchSeq) return;
  if (!data || !data.length) {  // 생약명 전체가 일치하지 않으면(입력하는 도중 포함) 아무 반응도 하지 않는다: 결과 문구 없이 목록 카드는 그대로
    testTypedSearch = false;
    testResultsBox.style.display = 'none';
    testResultsBox.innerHTML = '';
    testResultsBox.onclick = null;
    if (testItemDropdown.style.display !== 'block') showDefaultTestList();
    return;
  }
  testTypedSearch = true;  // 검색 결과를 보이는 동안 고정 목록 카드는 숨는다
  closeTestItemDropdown();
  testResultsBox.style.display = 'flex';
  testResultsBox.innerHTML = `<div class="khp-hit-summary">"${escapeHtml(q)}" 검색 결과 ${data.length}생약</div>` + data.map(h => `
    <div class="result-group">
      <div class="group-label">${escapeHtml(h.herb.name_primary || h.herb.korean_name)} (${h.items.length})</div>
      ${h.items.map(it => `<div class="result-item test-hit" data-id="${h.herb.id}" data-idx="${it.idx}"><span class="rname">${escapeHtml(TEST_ITEMS[it.idx].label)}</span>${it.limit ? `<span class="test-lim">${limHtml(it.limit)}</span>` : ''}</div>`).join('')}
    </div>`).join('');
  testResultsBox.onclick = (ev) => {
    const row = ev.target.closest('.test-hit');
    if (row) { testHitPicked = { id: row.dataset.id, idx: row.dataset.idx }; showDetail(row.dataset.id, TEST_ITEMS[Number(row.dataset.idx)]); }
  };
  testHitPicked = null;
  applyShownHighlight();
  fitTestResultsHeight();
}
// 펼친 시험항목 줄(과 그 아래 생약 줄 두어 개)이 목록 칸 안에 보이는지 보고, 가려졌을 때만 보이는 곳까지 최소한 스크롤한다
function ensureTestItemVisible(idx) {
  const dd = testItemDropdown;
  if (dd.style.display !== 'block') return;
  const row = dd.querySelector(`.result-item[data-idx="${idx}"]:not([data-par])`);
  if (!row) return;
  const label = dd.querySelector('.group-label');
  const box = dd.getBoundingClientRect();
  const top = box.top + (label ? label.offsetHeight : 0);
  const g = (row.closest('.test-it-grp') || row).getBoundingClientRect();  // (줄은 위에 고정(sticky)되므로 줄 묶음의 자리로 잰다)
  let d = 0;
  if (g.top < top) d = g.top - top;  // 위쪽에 가려졌다
  else {
    const need = row.offsetHeight + 72;  // 줄 + 생약 줄 두어 개
    if (g.top + need > box.bottom) d = Math.min(g.top + need - box.bottom, g.top - top);  // 아래쪽에 가려졌다(줄이 제목 줄 아래를 넘어 올라가지 않게)
  }
  if (d) dd.scrollTop += d;
}// 생약규격집 범위: 검색을 마친 뒤(또는 칸에 커서가 없을 때) 검색칸을 누르면 검색어 전체를 블록 선택한다(약전 검색 화면의 검색칸과 같다)
// 이미 전체 선택된 상태에서 다시 누르면 목록(▾)을 펼치고, 또 누르면 닫는다(아래 click 처리). 이때도 전체 선택은 그대로 둔다.
let khpWasAllSelected = false;  // 이번 누름 직전에 검색어 전체가 선택되어 있었는가
let khpJustSelected = false;    // 이번 누름이 검색어 전체를 선택했는가(이 누름으로는 목록을 열지 않는다)
testItemInput.addEventListener('mousedown', () => {
  const v = testItemInput.value;
  const typable = true;  // (세 범위 모두 검색어를 입력할 수 있다)
  khpWasAllSelected = typable && !!v && document.activeElement === testItemInput && testItemInput.selectionStart === 0 && testItemInput.selectionEnd === v.length;
  khpSelectAllOnMouseUp = typable && !!v && (khpSearchDone || document.activeElement !== testItemInput);
});
testItemInput.addEventListener('mouseup', (ev) => {
  const select = khpSelectAllOnMouseUp || khpWasAllSelected;
  khpJustSelected = khpSelectAllOnMouseUp && !khpWasAllSelected;
  khpSelectAllOnMouseUp = false;
  if (!select) return;
  ev.preventDefault();
  testItemInput.select();
});
testItemInput.addEventListener('input', () => {
  khpSearchDone = false;
  noticeEnterQ = '';
  const item = testMode() === 'item';
  const run = item ? doItemSearch : testMode() === 'notice' ? doNoticeSearch : doKhpSearch;
  clearTimeout(khpSearchTimer);
  if (!item) closeTestItemDropdown();  // (시험항목 목록은 글자마다 닫았다 열지 않는다: 그러면 펼친 목록의 스크롤 위치가 글자마다 흐트러진다)
  const q = testItemInput.value.trim();
  testTypedSearch = !!q;  // 검색어를 입력하는 동안은 고정 목록 카드가 숨고 검색 결과가 보인다
  if (!q) {
    khpSearchSeq++;
    testResultsBox.style.display = 'none';
    testResultsBox.innerHTML = '';
    navSet({ testIdx: -1, testSub: '', testQ: '' }, 'replace');
    markTestPicked();
    if (item) {  // 시험항목: 검색어를 지우면 검색으로 펼친 항목은 접고, 팝업 목록은 닫는다(고정 카드 목록은 그대로 보인다)
      testSearchOpened.forEach(k => { testFold['it' + k] = false; });
      testSearchOpened.clear();
      if (testItemDropdown.style.display === 'block') applyTestFold();
      closeTestItemDropdown(true);
    }
    showDefaultTestList();  // 칸을 비우면 (고정한) 목록 카드가 다시 보인다
    return;
  }
  if (item) { run(q); return; }  // 시험항목 이름 찾기는 한 글자(납·비소 …)도 바로 찾는다
  if (q.replace(/\s+/g, '').length < 2) { khpSearchSeq++; testResultsBox.style.display = 'none'; testResultsBox.innerHTML = ''; return; }
  khpSearchTimer = setTimeout(() => run(q), 400);
});
testItemInput.addEventListener('keydown', async (ev) => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  clearTimeout(khpSearchTimer);
  const q = testItemInput.value.trim();
  if (!q) return;
  if (testMode() === 'item') {  // 시험항목: 입력 중에 보이던 것과 같은 결과를 다시 보인다(찾은 항목만 펼치고 맨 위로 스크롤. 목록 카드는 닫지 않는다)
    if (window.matchMedia('(pointer: coarse)').matches) testItemInput.blur();
    doItemSearch(q);
    return;
  }
  closeTestItemDropdown();
  if (window.matchMedia('(pointer: coarse)').matches) testItemInput.blur();
  if (testMode() === 'notice') {
    const again = q === noticeEnterQ;  // 같은 검색어로 Enter 를 또 눌렀다
    const nd = await doNoticeSearch(q);  // (목록은 늘 새로 받아 다시 그린다)
    if (again) return;  // 같은 검색어: 목록만 새로 고치고, 설명창에 보던 문서는 그대로 둔다
    const f = nd && nd.items && nd.items[0];
    if (f && !navRestoring) {  // 새 검색어: 첫 결과 문서를 설명창에 연다
      noticeEnterQ = q;
      showNotice({ name: f.name, ext: f.ext, file: f.file }, { page: f.page, hl: q, geo: noticeGeo(f) });
    }
    return;
  }
  const data = await doKhpSearch(q);
  const first = data && data.groups && data.groups[0] && data.groups[0].items[0];
  if (first && !navRestoring) {  // 첫 결과를 오른쪽 설명창에 연다
    await showDetail(first.id, undefined, { hl: q });
    applyShownHighlight();
  }
});

// ---- 생약제제 검색 탭 ----------------------------------------------------
// 생약 검색 탭과 같은 방식이다: 이름을 치면(200ms 뒤) 검색해서 아래에 목록을 보여 주고, 목록의 항목을 누르면 오른쪽에
// 상세를 보여 준다. ▾ 를 누르면 전체 목록(생약제제 hwpx 3개 파일의 품목)이 펼쳐진다.
let prepListCache = null;
let prepSeq = 0;
let prepTimer = null;
let prepDone = false;
let prepSelectAllOnMouseUp = false;

async function getPrepList() {
  if (!prepListCache) {
    const res = await fetch('/api/prep_list');
    prepListCache = await res.json();
  }
  return prepListCache;
}

let prepItemsAll = null;  // 생약제제 전체 목록
let prepOpenToken = 0;    // 목록을 받아 오는 동안 닫기/검색어 입력이 있으면 그 열기를 취소하려고

function closePrepDropdown(force) {
  if (!force && prepPin && prepPin.pinned) return;
  prepOpenToken += 1;
  prepDropdown.style.display = 'none';
  syncDropdownOpenClass();
}

function fitPrepDropdownHeight() {
  if (prepDropdown.style.display !== 'block') return;
  const top = prepDropdown.getBoundingClientRect().top;
  prepDropdown.style.maxHeight = (mobileListMaxHeight() || Math.max(160, window.innerHeight - top - 15)) + 'px';
}
window.addEventListener('resize', fitPrepDropdownHeight);

// 검색 결과 카드는 창 아래끝 - 24px 까지 늘어나고 그 안에서 스크롤된다(시험항목 검색 탭과 같다).
function fitPrepResultsHeight() {
  const groups = [...prepResultsBox.querySelectorAll('.result-group')];
  if (!groups.length) return;
  const top = groups[0].getBoundingClientRect().top;
  // 카드가 둘이면(이름으로 찾은 것 + 제법에 든 것) 남은 높이를 나눠 쓰고, 카드 사이 간격(48px)을 뺀다
  const avail = window.innerHeight - top - 15 - 48 * (groups.length - 1);
  groups.forEach(g => { g.style.maxHeight = (mobileListMaxHeight() || Math.max(160, avail / groups.length)) + 'px'; });
}
window.addEventListener('resize', fitPrepResultsHeight);

// 생약제제 탭 목록(전체 목록·검색 결과)에서 이름이 줄바꿈된 줄도 줄바꿈되지 않은 줄과 세로폭(높이)이 같도록, 줄바꿈된 줄은 글이 늘어난 만큼 위아래 여백을 줄인다.
// (줄바꿈 여부는 칸 너비에 따라 달라지므로 목록이 바뀌거나 너비가 바뀔 때마다 다시 잰다. 한 줄짜리 줄의 여백은 전체 목록 카드에서는 생약 탭 목록 줄과 같다.)
(function fitPrepWrappedRows() {
  const boxes = [prepDropdown, prepResultsBox];
  let raf = 0;
  function fit() {
    raf = 0;
    boxes.forEach((box) => {
      const rows = [...box.querySelectorAll('.result-item')].filter(r => r.offsetParent !== null);
      if (!rows.length) return;
      // 이름 글자(.rname)의 높이는 위아래 여백과 상관없으므로, 여백을 되돌리지 않고 읽기만 먼저 모두 한 다음(레이아웃을 한 번만 계산) 바뀌는 줄만 고친다.
      // 한 줄 높이: 이 목록에서 가장 낮은 이름 높이(한 줄짜리 줄). 그보다 높은 줄이 줄바꿈된 줄이다.
      const hs = rows.map(r => { const n = r.querySelector('.rname'); return n ? n.getBoundingClientRect().height : 0; });
      const lineH = Math.min(...hs.filter(h => h > 0));
      if (!isFinite(lineH)) return;
      // 전체 목록 카드(prepDropdown)의 줄은 생약 탭 목록 줄과 세로폭이 같게: 생약 목록 줄의 위아래 여백(맨 아래 줄이 잘리지 않게 줄마다 조금 줄인 값, snapListRows)을 그대로 쓴다
      let shared = NaN;
      if (box === prepDropdown) {
        const ref = comboDropdown.querySelector('.result-item');
        if (ref) shared = parseFloat(getComputedStyle(ref).paddingTop);
      }
      const plan = rows.map((r, i) => {
        if (r.dataset.pad0 === undefined) r.dataset.pad0 = String(parseFloat(getComputedStyle(r).paddingTop) || 0);  // 원래 위아래 여백(처음 한 번만 적어 둔다)
        const pad0 = isFinite(shared) ? shared : parseFloat(r.dataset.pad0);
        // 한 줄이면 원래(생약 목록 줄) 여백, 줄이 넘치면(이름 줄바꿈·"각조 제n부" 표시가 다음 줄로) 여백을 줄여 전체 높이를 한 줄일 때와 같게.
        // 여백이 모자라 0 아래로 내려가는 줄은 글자 줄 위아래 바깥 여백을 음수로 둬서(최대 5px) 줄인다.
        const np = hs[i] <= lineH + 0.5 ? (isFinite(shared) ? pad0 : null) : Math.max(-5, pad0 - (hs[i] - lineH) / 2);
        return [r, np];
      });
      plan.forEach(([r, np]) => {
        const want = np === null ? '' : Math.max(0, np) + 'px';
        const mg = np !== null && np < 0 ? np + 'px' : '';
        if (r.style.paddingTop !== want) { r.style.paddingTop = want; r.style.paddingBottom = want; }
        const name = r.querySelector('.rname');
        if (name && name.style.marginTop !== mg) { name.style.marginTop = mg; name.style.marginBottom = mg; }
      });
    });
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(fit); }
  const tab = document.getElementById('prepTab');
  new MutationObserver((muts) => {
    if (muts.some(m => !(m.target instanceof Element && m.target.classList.contains('result-item')))) schedule();  // 줄 자신의 style 바뀜은 무시(되먹임 방지)
  }).observe(tab, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
  window.addEventListener('resize', schedule);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(tab);
  schedule();
})();

async function openPrepDropdown() {
  const token = ++prepOpenToken;
  const items = await getPrepList();
  if (token !== prepOpenToken) return;  // 기다리는 사이에 닫았거나 검색어를 쳤다
  prepItemsAll = items;
  prepDropdown.innerHTML = dropdownListHtml('생약제제', items, prepRowHtml);
  prepDropdown.scrollTop = 0;
  prepDropdown.style.display = 'block';
  syncDropdownOpenClass();
  fitPrepDropdownHeight();
}

prepDropdown.addEventListener('click', (ev) => {
  const row = ev.target.closest('.result-item');
  if (!row || !prepItemsAll) return;
  const it = prepItemsAll.find(x => String(x.id) === row.dataset.id);
  if (it) selectPrepItem(it);
});

// 검색 범위(검색칸 밑 □ 생약제제명 □ 제법 생약명): 하나만 선택한다. name = 생약제제 이름으로(기본), recipe = 제법에 든 생약명으로
const prepScopeEl = document.getElementById('prepScope');
const prepScopeRecipeEl = prepScopeEl.querySelector('input[value=recipe]');
const prepInputPlaceholder = prepInput.placeholder;
const prepScope = () => (prepScopeRecipeEl.checked ? 'recipe' : 'name');
function syncPrepPlaceholder() {
  prepInput.placeholder = prepScope() === 'recipe' ? '제법에 들어 있는 생약명을 입력하세요.' : prepInputPlaceholder;
}
prepScopeEl.addEventListener('change', async (ev) => {
  // 둘은 서로 배타적이고 늘 하나가 선택되어 있다(선택된 칸을 다른 칸을 고르지 않은 채 다시 눌러도 해제되지 않는다)
  if (!ev.target.checked) { ev.target.checked = true; return; }
  prepScopeEl.querySelectorAll('input').forEach(i => { if (i !== ev.target) i.checked = false; });
  syncPrepPlaceholder();
  clearTimeout(prepTimer);
  const q = prepInput.value.trim();
  prepPin.setTyped(!!q);
  closePrepDropdown(true);
  if (q) await doPrepSearch(q);  // 검색칸에 든 검색어를 새 범위로 다시 찾는다
});

// data: { items: 이름으로 찾은 생약제제, recipe: 검색어(생약명)가 제법에 들어 있는 생약제제 }. scope 가 name 이면 이름 카드만, recipe 면 제법 카드만 보여 준다
function renderPrepResults(data, q, scope) {
  prepResultsBox.style.display = 'flex';
  const items = data.items || [], recipe = data.recipe || [];
  const nameCard = scope === 'recipe' ? '' : `
    <div class="result-group">
      <div class="group-label">생약제제 (${items.length})</div>
      ${items.length ? items.map(prepRowHtml).join('') : `<div class="empty-msg">"${escapeHtml(q)}"에 대한 검색 결과가 없습니다.</div>`}
    </div>`;
  const recipeCard = scope === 'name' ? '' : `
    <div class="result-group recipe-group">
      <div class="group-label">제법에 "${escapeHtml(q)}" 포함 (${recipe.length})</div>
      ${recipe.length ? recipe.map(prepRowHtml).join('') : `<div class="empty-msg">${q.replace(/\s+/g, '').length < 2 ? '제법 생약명 검색은 2글자 이상 입력하세요.' : `제법에 "${escapeHtml(q)}"이(가) 들어 있는 생약제제가 없습니다.`}</div>`}
    </div>`;
  prepResultsBox.innerHTML = nameCard + recipeCard;
  prepResultsBox.querySelectorAll('.result-item').forEach(el => {
    el.addEventListener('click', () => showDetail(el.dataset.id));
  });
  applyShownHighlight();
  fitPrepResultsHeight();
}

async function doPrepSearch(q, scope = prepScope()) {
  const seq = ++prepSeq;
  const res = await fetch('/api/prep_search?scope=' + scope + '&q=' + encodeURIComponent(q));
  const data = await res.json();
  if (seq === prepSeq) renderPrepResults(data, q, scope);
  return data;
}

async function selectPrepItem(it) {
  const fromList = !!(prepPin && prepPin.pinned && prepDropdown.style.display === 'block');  // 고정 카드 목록에서 골랐다: 목록은 그대로 두고 검색 결과 카드는 보이지 않는다
  closePrepDropdown();
  if (prepPin) prepPin.typed = !fromList && prepPin.pinned;
  const name = it.name_primary || it.korean_name;
  prepInput.value = name;
  await doPrepSearch(name, 'name');  // (목록에서 고른 생약제제는 검색 범위와 상관없이 이름으로 보여 준다)
  prepDone = true;
  showDetail(it.id);
}

prepToggle.addEventListener('click', () => {
  if (prepDropdown.style.display === 'block') closePrepDropdown();
  else openPrepDropdown();
});

prepInput.addEventListener('input', () => {
  prepDone = false;
  clearTimeout(prepTimer);
  closePrepDropdown(true);  // 검색어를 치면 펼쳐 둔 전체 목록은 닫고 검색 결과를 보여 준다(목록을 받아 오는 중이었다면 그 열기도 취소)
  const q = prepInput.value.trim();
  if (!q) {
    prepResultsBox.style.display = 'none';
    prepResultsBox.innerHTML = '';
    prepPin.setTyped(false);  // 칸을 비우면 목록 카드가 다시 보인다
    return;
  }
  prepPin.typed = true;
  prepTimer = setTimeout(() => doPrepSearch(q), 200);
});

prepInput.addEventListener('keydown', async (ev) => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  clearTimeout(prepTimer);
  const q = prepInput.value.trim();
  if (!q) return;
  prepPin.setTyped(true);
  closePrepDropdown(true);  // 펼쳐 둔 전체 목록은 닫고 검색 결과를 보여 준다
  dismissKeyboard(prepInput);
  const data = await doPrepSearch(q);
  prepDone = true;
  const first = data.items[0] || data.recipe[0];
  if (first) showDetail(first.id);
});

// 생약 검색칸과 같다: 검색을 마친 뒤(또는 다른 곳에 있다가 들어올 때) 누르면 검색어 전체를 선택한다.
prepInput.addEventListener('mousedown', () => {
  prepSelectAllOnMouseUp = !!prepInput.value && (prepDone || document.activeElement !== prepInput);
});
prepInput.addEventListener('mouseup', (ev) => {
  if (!prepSelectAllOnMouseUp) return;
  prepSelectAllOnMouseUp = false;
  ev.preventDefault();
  prepInput.select();
});

// "text" 하나(예: "납  5 ppm 이하.")가 keywords 중 하나라도 담고 있는지
// 정규화해서 검사한다. 계층형 항목의 "자기 자신" 텍스트만 보고(자식 항목
// 내용은 제외) 판단해야, "1) 중금속"처럼 여러 하위 항목을 감싸는 상위
// 노드가 아니라 실제로 일치하는 "가) 납" 같은 가장 구체적인 노드를
// 찾아낼 수 있다.
function _normJs(s) {
  return (s || '').replace(/\s+/g, '').toLowerCase();
}

function _nodeOwnText(it) {
  if (it.bold !== undefined) return (it.bold || '') + (it.rest || '');
  return it.text || '';
}

// "가지"는 "가지고"(조사가 아니라 "가지다"의 활용형, 예: "~을 가지고
// ~")에 흔히 우연히 포함되므로, 그 경우만 제외하고 찾는다.
function _textHasKeyword(normText, rawKeyword) {
  const kw = _normJs(rawKeyword);
  if (kw === '가지') {
    return /가지(?!고)/.test(normText);
  }
  return normText.includes(kw);
}

function _nodeMatchesAny(it, keywords) {
  const t = _normJs(_nodeOwnText(it));
  return keywords.some(k => _textHasKeyword(t, k));
}

// 계층형 항목 목록에서 keywords(이물시험처럼 "이물"/"줄기"/"꽃대" 등 여러
// 낱말 중 하나라도 해당하면 되는 경우가 있어 배열로 받는다) 중 하나와
// 일치하는 노드를 찾되, 그 노드가 속한 바로 위 계층까지 함께 보여준다.
// 어떤 노드 자신이 일치하면 그 노드(와 하위 항목 전체)를 결과에 넣고 더
// 깊이 들어가지 않는다("4) 벤조피렌"처럼 그 자체가 일치하면 (제1법)/(제2법)
// 등 하위 구조를 그대로 통째로 보여준다). 자신은 일치하지 않지만 바로 아래
// 자식들 중 일부가 일치하면("1) 중금속"의 자식인 "가) 납"처럼), 부모
// 노드("중금속")는 계층(라벨)만 그대로 두고 그 자식은 실제로 일치하는
// 것만 남겨서("나) 비소"/"다) 수은"/"라) 카드뮴"은 빼고) 순도시험 > 중금속
// > 납 처럼 딱 그 항목까지만 계층적으로 보이게 한다. 그 조건에도 안 맞으면
// 더 깊은 하위 항목에서 계속 찾는다.
function findMatchingNodes(items, keywords) {
  let out = [];
  for (const it of (items || [])) {
    const children = it.children || [];
    if (_nodeMatchesAny(it, keywords)) {
      out.push(it);
      continue;
    }
    const matchedChildren = children.filter(c => _nodeMatchesAny(c, keywords));
    if (matchedChildren.length) {
      out.push(Object.assign({}, it, { children: matchedChildren }));
    } else if (children.length) {
      out = out.concat(findMatchingNodes(children, keywords));
    }
  }
  return out;
}

// 시험항목 검색 결과 카드는 생약 검색 탭의 comboDropdown과 같은 방식
// (창 아래끝 - 24px)으로 창 크기에 맞춰 세로로 늘어나고, 그 안에서 카드
// 자체가 스크롤되게 한다.
function fitTestResultsHeight() {
  const groups = [...testResultsBox.querySelectorAll('.result-group')];
  if (!groups.length) return;
  if (testResultsBox.querySelector('.khp-hit-summary')) {
    // 생약규격집 본문 검색 결과: 카드가 여럿이어도 카드마다 화면 아래끝(창 아래 24px 위)까지 늘어난다(아래 카드는 스크롤해서 본다)
    const top0 = groups[0].getBoundingClientRect().top;
    groups.forEach(g => { g.style.maxHeight = (mobileListMaxHeight() || Math.max(160, window.innerHeight - top0 - 15)) + 'px'; });
    return;
  }
  // 확인시험/정량법은 "공정서"와 "생약제제에 적용" 두 카드가 위아래로 놓이므로 남은 높이를 나눠 쓴다(카드 사이 간격 48px).
  const top = groups[0].getBoundingClientRect().top;
  const bottomGap = 15;
  const rowGap = 48;
  const height = (window.innerHeight - top - bottomGap - rowGap * (groups.length - 1)) / groups.length;
  groups.forEach(g => { g.style.maxHeight = (mobileListMaxHeight() || Math.max(160, height)) + 'px'; });
}

window.addEventListener('resize', fitTestResultsHeight);

testItemToggle.addEventListener('click', () => {
  if (testItemDropdown.style.display === 'block') {
    closeTestItemDropdown();
  } else {
    openTestItemDropdown();
  }
});

testItemInput.addEventListener('click', () => {
  if (testItemDropdown.classList.contains('pinned-list')) return;  // 고정 카드 목록은 검색칸을 눌러도 여닫지 않는다
  // 세 범위 모두 검색어를 입력할 수 있다: 이번 누름이 검색어 전체를 선택한 것이면 목록은 열지 않는다. 이미 전체 선택된 상태에서 다시 누르면 목록을 펼치고, 또 누르면 닫는다.
  // 검색어를 고치는 중(일부만 선택·커서만 있을 때)에는 목록이 결과를 가리지 않게 열지 않는다. 칸이 비어 있거나 목록에서 고른 이름이 들어 있을 때는 누르면 목록이 열린다.
  if (khpJustSelected) { khpJustSelected = false; return; }
  const v = testItemInput.value.trim();
  const isPickedName = testMode() === 'notice' ? noticeList.some(n => n.name === v) : testMode() === 'item' ? TEST_ITEMS.some(t => t.label === v) : KHP_TABS.some(t => t.label === v || v.startsWith(t.label + ' > '));
  if (v && !khpWasAllSelected && !isPickedName) return;
  if (testItemDropdown.style.display === 'block') closeTestItemDropdown(); else openTestItemDropdown();
});

document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#nameTab .search-box')) { closeComboDropdown(); closeOriginSuggest(); }
  if (!ev.target.closest('#testTab .search-box') && !testItemDropdown.classList.contains('pinned-list')) closeTestItemDropdown();  // (고정 카드 목록은 밖을 눌러도 닫히지 않는다)
  if (!ev.target.closest('#prepTab .search-box')) closePrepDropdown();
});

// ---- 목록(드롭다운) 방향키 이동 -------------------------------------------
// 목록이 열려 있을 때 위/아래 방향키로 마우스를 올렸을 때와 같은 옅은 색 반전(kb-active)을 옮기고, Enter 를 누르면
// 반전된 항목을 눌렀을 때와 똑같이 선택(검색)한다. 마우스를 움직여 다른 항목에 올리면 반전도 그 항목으로 옮겨 간다.
// 마지막으로 본 마우스 좌표(문서 전체). 드롭다운의 mousemove 처리가 먼저 돌고 그 다음에 갱신되므로 "직전 좌표"가 된다.
const pointerPos = { x: -1, y: -1 };
document.addEventListener('mousemove', (ev) => { pointerPos.x = ev.clientX; pointerPos.y = ev.clientY; });

// 터치 화면(모바일)에서 검색칸에서 Enter 로 검색하면 화면 키보드가 내려가도록 입력칸의 포커스를 푼다.
function dismissKeyboard(input) {
  if (window.matchMedia('(pointer: coarse)').matches) input.blur();
}

// 항목을 고르면 목록을 열었던 ▾ 버튼이 선택(포커스) 표시로 남지 않게 한다.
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

function setupDropdownKeys(dropdown, input, openFn, closeFn, onActive) {
  const rows = () => [...dropdown.querySelectorAll('.result-item')].filter(el => el.offsetParent !== null);  // (접힌 줄은 뺀다)
  const isPinned = () => dropdown.classList.contains('pinned-list');  // 늘 펼쳐진 고정 카드 목록
  const clearActive = () => dropdown.querySelectorAll('.result-item.kb-active').forEach(el => el.classList.remove('kb-active'));
  let activeByMouse = false;  // 지금의 반전 표시가 마우스 포인터를 올려서 생긴 것인가(포인터가 목록을 벗어나면 지운다. 방향키로 옮긴 표시는 그대로 둔다)
  const setActive = (el, byMouse) => {
    clearActive();
    activeByMouse = byMouse === true;
    el.classList.add('kb-active');
    el.scrollIntoView({ block: 'nearest' });
    if (onActive) onActive(el, byMouse === true);  // 선택 띠가 가리키는 항목을 알린다(과명 추천 목록은 검색칸에 그 과명을 보여 준다)
  };
  // 목록을 ▾ 버튼으로 열면 포커스가 버튼에 있으므로, 입력칸이 아니라 문서 전체에서 키를 받는다(열려 있는 목록에만 적용).
  document.addEventListener('keydown', (ev) => {
    if (dropdown.style.display !== 'block') {
      // 입력칸에 커서가 있을 때 아래 방향키를 누르면 목록을 연다
      if (!isPinned() && ev.key === 'ArrowDown' && document.activeElement === input && originDropdown.style.display !== 'block') {
        ev.preventDefault();
        openFn();
      }
      return;
    }
    if (isPinned()) {  // 고정 카드 목록은 키를 검색칸이나 목록에 포커스가 있을 때만 받는다(오른쪽 설명창을 키보드로 넘기는 데 방해하지 않는다). Esc 로 닫지 않는다
      const a = document.activeElement;
      if (a !== input && !dropdown.contains(a)) return;
      if (ev.key === 'Escape') return;
    }
    if (ev.key === 'Escape') {  // 목록이 열려 있을 때 Esc 로 닫는다
      ev.preventDefault();
      closeFn();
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
    } else if (ev.key === 'Enter' && cur >= 0) {
      ev.preventDefault();
      ev.stopImmediatePropagation();  // 입력칸의 기본 Enter 검색보다 먼저 처리한다
      list[cur].click();
      releaseToggleFocus();
    }
  }, true);
  dropdown.addEventListener('click', releaseToggleFocus);  // 마우스로 항목을 골랐을 때도 ▾ 버튼의 포커스 표시를 푼다
  dropdown.addEventListener('mousemove', (ev) => {
    // 목록이 열리거나 방향키로 스크롤될 때 브라우저가 보내는 가짜 mousemove(좌표가 직전과 같음)는 무시한다
    if (ev.clientX === pointerPos.x && ev.clientY === pointerPos.y) return;
    const row = ev.target.closest('.result-item');
    if (row && !row.classList.contains('kb-active')) setActive(row, true);
  });
  dropdown.addEventListener('mouseleave', () => { if (activeByMouse) { clearActive(); activeByMouse = false; } });  // 마우스 포인터가 목록을 벗어나면 포인터가 있던 줄의 배경색도 사라진다
}
// 과명 추천 목록의 선택 띠가 한 과명을 가리키면 검색칸에 그 완성된 과명을 보여 준다(입력한 일부 글자는 famTyped 에 두었다가, Esc 로 닫으면 되돌린다)
let famTyped = '', famPreview = false;
setupDropdownKeys(comboDropdown, searchInput, openComboDropdown, closeComboDropdown, (el, byMouse) => {
  if (byMouse || !el.dataset.fam || !isFamilyOnly()) return;  // (마우스를 올리기만 해서는 검색칸이 바뀌지 않는다. 방향키로 옮길 때만 미리 보여 주고, 클릭해야 입력된다)
  if (!famPreview) famTyped = searchInput.value;
  famPreview = true;
  searchInput.value = el.dataset.fam;
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && famPreview) { searchInput.value = famTyped; famPreview = false; }
});
setupDropdownKeys(originDropdown, searchInput, () => {}, closeOriginSuggest);  // 기원 추천 목록: 열려 있을 때만 방향키·Enter·Esc 가 듣는다
setupDropdownKeys(testItemDropdown, testItemInput, openTestItemDropdown, closeTestItemDropdown);
setupDropdownKeys(prepDropdown, prepInput, openPrepDropdown, closePrepDropdown);

// ---- 검색 결과 카드 방향키 이동 --------------------------------------------------------------------------------------
// 검색어를 입력하거나(일부·전체) Enter 로 검색해 결과 카드가 생긴 뒤 검색칸에서 ↓ 를 누르면, 전체 목록(▾)을 여는 대신 결과 카드의 항목에 선택 띠(kb-active)가 생겨
// 아래로 한 줄씩 내려가며(카드가 길면 스크롤된다) ↑ 로 올라가고, PageDown/PageUp 은 카드를 한 화면씩 넘기며, Enter 는 띠가 있는 항목을 연다. Esc 는 띠를 지운다.
// 전체 목록이나 추천 목록이 열려 있으면 그쪽이 방향키를 받는다. 결과 카드가 없으면 ↓ 는 예전처럼 전체 목록을 연다.
const RESULT_NAV = {
  name: { input: searchInput, boxes: () => [resultsBox], lists: () => [comboDropdown, originDropdown] },
  prep: { input: prepInput, boxes: () => [prepResultsBox], lists: () => [prepDropdown] },
  test: { input: testItemInput, boxes: () => [testResultsBox], lists: () => [testItemDropdown] },
};
const resultNavDirty = {};  // 막 입력(Enter)한 검색어의 결과가 아직 안 그려진 동안의 시각(옛 결과에 띠를 만들면 새 결과가 그려지며 지워지므로, 이때 ↓ 는 새 결과를 기다린다)
const resultNavWant = {};
function resultNavRows(nav) {
  const rows = [];
  nav.boxes().forEach(box => {
    if (getComputedStyle(box).display === 'none') return;
    box.querySelectorAll('.result-item').forEach(el => { if (el.offsetParent !== null) rows.push(el); });
  });
  return rows;
}
function resultNavSet(nav, el) {
  nav.boxes().forEach(box => box.querySelectorAll('.result-item.kb-active').forEach(x => x.classList.remove('kb-active')));
  if (!el) return;
  el.classList.add('kb-active');
  // 카드 제목줄(.group-label)은 스크롤해도 위에 붙어 있으므로, 그 높이만큼 비켜서 멈춰야 맨 위 항목이 제목줄에 가려지지 않는다
  const lab = el.closest('.result-group') && el.closest('.result-group').querySelector(':scope > .group-label');
  el.style.scrollMarginTop = (lab ? lab.offsetHeight : 0) + 'px';
  el.scrollIntoView({ block: 'nearest' });
}
Object.entries(RESULT_NAV).forEach(([key, nav]) => {
  nav.input.addEventListener('input', () => { resultNavDirty[key] = Date.now(); });
  new MutationObserver(() => {
    resultNavDirty[key] = 0;  // 결과 카드가 새로 그려졌다
    if (!resultNavWant[key] || Date.now() - resultNavWant[key] > 3000) return;
    resultNavWant[key] = 0;
    const rows = resultNavRows(nav);
    if (rows.length && document.activeElement === nav.input) resultNavSet(nav, rows[0]);
  }).observe(nav.boxes()[0], { childList: true });
});
window.addEventListener('keydown', (ev) => {  // (window 캡처: 입력칸·문서의 다른 키 처리보다 먼저)
  const key = Object.keys(RESULT_NAV).find(k => RESULT_NAV[k].input === document.activeElement);
  if (!key) return;
  const nav = RESULT_NAV[key];
  if (ev.key === 'Escape') { resultNavSet(nav, null); return; }
  if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Enter'].includes(ev.key) || ev.isComposing) return;
  if (nav.lists().some(l => l.style.display === 'block')) return;  // 전체 목록·추천 목록이 열려 있으면 그쪽이 받는다
  if (ev.key === 'Enter') resultNavDirty[key] = Date.now();
  const rows = resultNavRows(nav);
  const cur = rows.findIndex(el => el.classList.contains('kb-active'));
  if (ev.key === 'ArrowDown' && cur < 0 && nav.input.value.trim() && Date.now() - (resultNavDirty[key] || 0) < 1500) {
    // 입력(Enter) 직후라 새 결과가 아직 안 그려졌다: ↓ 는 새 결과가 그려지면 그 첫 항목에 띠를 만든다
    ev.preventDefault();
    ev.stopImmediatePropagation();
    resultNavWant[key] = Date.now();
    return;
  }
  if (ev.key === 'Enter') {
    if (cur < 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();  // 검색칸의 Enter 검색보다 먼저: 띠가 있는 항목을 연다
    rows[cur].click();
    return;
  }
  if (ev.key === 'PageDown' || ev.key === 'PageUp') {
    if (cur < 0 || !rows.length) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    let box = rows[cur].parentElement;  // 실제로 스크롤되는 가장 가까운 조상(결과 카드 칸)
    while (box && box !== document.body && !(box.scrollHeight > box.clientHeight && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    pageScrollDropdown(box && box !== document.body ? box : rows[cur].parentElement, rows, cur, ev.key === 'PageDown' ? 1 : -1, (el) => resultNavSet(nav, el));
    return;
  }
  if (!rows.length || (ev.key === 'ArrowUp' && cur < 0)) return;
  ev.preventDefault();
  ev.stopImmediatePropagation();  // (전체 목록을 여는 ↓ 처리보다 먼저)
  const next = ev.key === 'ArrowDown' ? Math.min(cur + 1, rows.length - 1) : Math.max(cur - 1, 0);
  resultNavSet(nav, rows[next]);
}, true);

// 검색 결과 카드 제목 맨 오른쪽의 x 버튼: 결과 카드를 닫고(검색칸을 비운다) 처음 상태로 돌아간다. 생약규격집·시험항목 탭은 고정 목록 카드가 다시 보인다.
// 결과 카드는 여러 곳에서 그려지므로, 결과 칸의 내용이 바뀔 때마다 카드 제목에 x 를 달아 준다.
const CARD_CLOSE_BTN = '<button type="button" class="card-close" aria-label="검색 결과 닫기" title="검색 결과 닫기"><svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M2 2 10 10M10 2 2 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>';
function addCardClose(box) {
  box.querySelectorAll('.result-group > .group-label:not(.has-close)').forEach(l => { l.classList.add('has-close'); l.insertAdjacentHTML('beforeend', CARD_CLOSE_BTN); });
}
function closeTestResults() {
  clearTimeout(khpSearchTimer);
  khpSearchSeq++;
  noticeEnterQ = '';
  khpSearchDone = false;
  testItemInput.value = '';
  testTypedSearch = false;
  testResultsBox.style.display = 'none';
  testResultsBox.innerHTML = '';
  navSet({ testIdx: -1, testSub: '', testQ: '' }, 'replace');
  markTestPicked();
  showDefaultTestList();
}
[[resultsBox, () => { searchInput.value = ''; searchInput.dispatchEvent(new Event('input', { bubbles: true })); }],
 [prepResultsBox, () => { prepInput.value = ''; prepInput.dispatchEvent(new Event('input', { bubbles: true })); }],
 [testResultsBox, closeTestResults]].forEach(([box, close]) => {
  new MutationObserver(() => addCardClose(box)).observe(box, { childList: true });
  box.addEventListener('click', (ev) => {
    if (!ev.target.closest('.card-close')) return;
    ev.stopPropagation();
    close();
  });
});
syncTestPinned();  // 핀을 풀어 둔 상태로 저장돼 있으면 목록을 검색칸 안의 팝업으로 둔다

// 생약·생약제제 탭의 목록 카드 핀(생약규격집·시험항목 탭과 같다): 기본은 핀을 꽂은 상태(검색 범위 줄 아래에 늘 펼쳐진 고정 카드, ▾ 단추 없음)이고,
// 핀을 누르면 카드가 없어지고 검색칸 오른쪽에 ▾ 가 생긴다(▾ 로 여는 팝업). 고정 카드가 보이는 동안 그 탭의 검색 결과 카드는 숨고(CSS .list-card-on),
// 검색어를 입력하면 목록이 숨고 검색 결과가 나온다(검색칸을 비우면 다시 목록). 목록에서 항목을 골라도 목록은 그대로다.
const PIN_SVG = TEST_PIN_SVG;
function createTabPin(o) {  // o: { key, tabId, dd, toggle, anchor, input, open(), hide(force) }
  const tab = document.getElementById(o.tabId);
  const s = { pinned: ListPins.get(o.key), typed: false };  // typed: 검색칸에 입력해(또는 Enter 로) 찾은 검색 결과를 보이는 중(고정 목록 카드는 숨는다)
  const btnHtml = () => `<button type="button" class="pin-btn${s.pinned ? ' on' : ''}" aria-pressed="${s.pinned}" aria-label="목록 카드 고정" title="${testPinTitle(s.pinned)}">${PIN_SVG}</button>`;
  // 목록 제목(첫 .group-label) 맨 오른쪽에 핀 단추를 단다(목록을 새로 그릴 때마다)
  function decorate() {
    const label = o.dd.querySelector('.group-label');
    if (!label || label.querySelector('.pin-btn')) return;
    label.classList.add('has-pin');
    label.innerHTML = `<span>${label.innerHTML}</span>${btnHtml()}`;
  }
  function applyShape() {
    if (s.pinned !== o.dd.classList.contains('pinned-list')) {
      o.dd.classList.toggle('pinned-list', s.pinned);
      tab.classList.toggle('pinned-on', s.pinned);
      if (s.pinned) o.anchor.after(o.dd); else o.toggle.after(o.dd);  // 검색 범위 줄 아래(결과 카드 위) / 검색칸 안(팝업)
      syncDropdownOpenClass();
    }
    o.dd.querySelectorAll('.pin-btn').forEach(b => { b.classList.toggle('on', s.pinned); b.setAttribute('aria-pressed', s.pinned); b.title = testPinTitle(s.pinned); });
  }
  // 고정 카드 목록을 지금 상태에 맞춘다: 검색 결과를 보이는 중이면 숨기고, 아니면 보인다
  function sync() {
    if (!s.pinned) return;
    if (s.typed || (o.off && o.off())) o.hide(true);  // (검색 결과를 보이는 중이거나, 목록 카드를 보이지 않는 범위면 숨긴다)
    else if (o.dd.style.display !== 'block') o.open();
  }
  const api = {
    get pinned() { return s.pinned; },
    set typed(v) { s.typed = !!v; },
    setTyped(v) { s.typed = !!v; sync(); },
    sync,
    toggle() {
      s.pinned = !s.pinned;
      ListPins.set(o.key, s.pinned);
      o.hide(true);
      applyShape();
      if (s.pinned) sync();
      else o.dd.dispatchEvent(new Event('pinchange'));
    },
  };
  const mo = new MutationObserver(() => { decorate(); mo.takeRecords(); applyShownHighlight(); });  // (목록을 새로 그리면 핀 단추를 달고, 지금 설명창에 열린 항목을 표시한다)
  mo.observe(o.dd, { childList: true });
  o.dd.addEventListener('click', (ev) => {
    if (!ev.target.closest('.pin-btn')) return;
    ev.stopPropagation();
    api.toggle();
  }, true);
  applyShape();
  return api;
}
namePin = createTabPin({ key: 'name', tabId: 'nameTab', dd: comboDropdown, toggle: comboToggle, anchor: document.getElementById('searchScope'), input: searchInput,
  open: () => openComboDropdown(), hide: (force) => closeComboDropdown(force),
  off: () => scopeOriginEl.checked || scopeBodyEl.checked });  // 기원·본문 범위에서는 목록 카드를 보이지 않는다
prepPin = createTabPin({ key: 'prep', tabId: 'prepTab', dd: prepDropdown, toggle: prepToggle, anchor: document.getElementById('prepScope'), input: prepInput,
  open: () => openPrepDropdown(), hide: (force) => closePrepDropdown(force) });

detailBox.addEventListener('click', (ev) => {
  // '← 돌아가기': 생약제제 제법 표의 생약명 링크로 열린 생약 화면에서, 링크를 누르기 전 화면(그 생약제제)으로 돌아간다.
  // 링크를 누를 때 history 에 쌓였으므로 브라우저 뒤로 가기와 같다(그래서 앞으로 가기도 된다).
  if (ev.target.closest('.detail-back-btn')) {
    ev.preventDefault();
    history.back();
    return;
  }
  const pj = ev.target.closest('.pj-link');
  if (pj) {
    ev.preventDefault();
    openPojeTerm(pj.dataset.pj);
    return;
  }
  const fam = ev.target.closest('.fam-link');
  if (fam) {
    ev.preventDefault();
    searchFamilyFromLink(fam.dataset.fam);
    return;
  }
  const link = ev.target.closest('.ref-link');
  if (!link) return;
  ev.preventDefault();
  if (link.closest('.recipe-table') && detailBox.dataset.itemId) {
    showDetail(link.dataset.id, undefined, { backId: Number(detailBox.dataset.itemId), backName: detailBox.dataset.itemName });
  } else {
    showDetail(link.dataset.id);
  }
});

// 검색칸을 누르면(검색을 마친 뒤이거나, 다른 곳에 있다가 들어올 때) 검색어 전체를 선택한다. 입력 중에 누르면 평소처럼
// 누른 자리에 커서만 놓는다. mouseup 에서 막지 않으면 브라우저가 선택을 풀고 커서를 놓아 버린다.
searchInput.addEventListener('mousedown', () => {
  selectAllOnMouseUp = !!searchInput.value && (searchDone || document.activeElement !== searchInput);
});
searchInput.addEventListener('mouseup', (ev) => {
  if (!selectAllOnMouseUp) return;
  selectAllOnMouseUp = false;
  ev.preventDefault();
  searchInput.select();
});

// 전체 목록이 펼쳐진 상태에서 검색칸을 누르면 목록을 닫는다(생약제제 검색칸도 같다).
// 반대로 목록이 닫혀 있을 때는, 이미 커서가 있는 입력칸을 한 번 더 누르면 목록을 연다(처음 눌러 커서를 놓을 때는 열지 않는다).
let searchWasFocused = false, prepWasFocused = false;
searchInput.addEventListener('mousedown', () => { searchWasFocused = document.activeElement === searchInput; });
prepInput.addEventListener('mousedown', () => { prepWasFocused = document.activeElement === prepInput; });
searchInput.addEventListener('click', () => {
  if (namePin.pinned) return;  // (고정 카드 목록은 검색칸을 눌러도 열고 닫지 않는다)
  if (comboDropdown.style.display === 'block') closeComboDropdown();
  else if (searchWasFocused || (isFamilyOnly() && !searchInput.value)) openComboDropdown();  // (과명 선택 중 빈 칸은 처음 눌러도 과명 전체 목록을 연다)
});
prepInput.addEventListener('click', () => {
  if (prepPin.pinned) return;  // (고정 카드 목록은 검색칸을 눌러도 열고 닫지 않는다)
  if (prepDropdown.style.display === 'block') closePrepDropdown();
  else if (prepWasFocused) openPrepDropdown();
});

searchInput.addEventListener('input', () => {
  famPicked = '';
  searchDone = false;
  famPreview = false;
  clearTimeout(debounceTimer);
  const famMode = isFamilyOnly();
  if (!famMode) closeComboDropdown(true);  // 검색어를 치면 펼쳐 둔 전체 목록은 닫고 검색 결과를 보여 준다
  closeOriginSuggest();
  const q = searchInput.value.trim();
  if (!q) {
    closeComboDropdown(true);
    resultsBox.style.display = 'none';
    resultsBox.innerHTML = '';
    navSet({ q: '' }, 'replace');
    namePin.setTyped(false);  // 칸을 비우면 목록 카드가 다시 보인다
    return;
  }
  namePin.typed = !famMode;  // (과명은 입력 중 그 말이 든 과명이 목록 카드에 추천으로 보인다)
  if (famMode) {  // 과명: 입력 중에는 그 말이 이름에 든 과명을 추천 목록으로 보여 주고, 고르거나 Enter 를 누르면 그 과의 생약명 카드를 보여 준다
    debounceTimer = setTimeout(() => famOrHerbSearch(q), 120);
    return;
  }
  debounceTimer = setTimeout(() => doSearch(q), 200);
  { const f = scopeFlags(); if (f.t && f.o && q.replace(/\s+/g, '').length >= 2) originTimer = setTimeout(() => suggestOrigin(q), 250); }  // 기원 추천 목록은 '생약명+기원'일 때만(기원만이면 검색 결과 카드에 나온다)
});

// 과명 범위에서 입력 중: 그 말이 이름에 든 과명이 있으면 목록 카드에 추천으로 보이고, 과명이 아니면 생약명으로 찾아 과명 전체 목록 카드에서
// 그 생약이 속한 과를 펼쳐 맨 위에 두고(그 과의 전체 생약명이 보인다) 그 생약을 선택해 설명창에 보여 준다. 줄을 누르면 그 생약이 설명창에 열린다.
async function famOrHerbSearch(q) {
  const data = await fetchFamilies(q);
  if (searchInput.value.trim() !== q || !isFamilyOnly()) return;  // 그새 검색어나 범위가 바뀌었다
  if (data && data.items.length) { await showFamilyForName(q, data.items[0].name, data.items[0].hit); return; }
  let hd = null;
  try { hd = await (await fetch('/api/family_herbs?q=' + encodeURIComponent(q))).json(); } catch (e) { hd = null; }
  if (searchInput.value.trim() !== q || !isFamilyOnly()) return;
  showFamilyForHerb(q, hd ? hd.groups : []);
}
// 과명을 입력했을 때: 그 말이 이름에 든 첫 과를 펼쳐 목록 맨 위에 두고, 그 과의 첫 생약(hit 가 있으면 그 생약)을 선택해 설명창에 보여 준다
async function showFamilyForName(q, fam, hit) {
  await loadFamHerbs(fam);
  if (searchInput.value.trim() !== q || !isFamilyOnly()) return;
  const id = hit != null ? hit : ((famHerbs[fam] || [])[0] || {}).id;
  await showFamilyForHerb(q, [{ name: fam, matched: id != null ? [id] : [] }]);
}
async function showFamilyForHerb(q, groups) {
  requestSeq++;  // (늦게 도착한 옛 목록이 이 목록을 덮어쓰지 않게)
  closeOriginSuggest();
  namePin.typed = false;
  comboItemsAll = null;
  if (!groups.length) {  // 찾는 것이 없다
    comboDropdown.innerHTML = `<div class="group-label">"${escapeHtml(q)}"이(가) 들어 있는 과명·생약명이 없습니다.</div>`;
    comboDropdown.style.display = 'block';
    syncDropdownOpenClass();
    fitComboDropdownHeight();
    return;
  }
  const fam = groups[0].name, hit = groups[0].matched[0];  // (hit: 설명창에 열 생약)
  Object.keys(famFold).forEach(k => { famFold[k] = false; });
  famFold[fam] = true;  // 그 과만 펼친다
  famPicked = '';
  await showAllOfficial('');  // 과명 전체 목록(펼친 과는 syncFamFold 가 생약 줄을 그린다)
  if (searchInput.value.trim() !== q || !isFamilyOnly()) return;
  comboDropdown.style.display = 'block';
  syncDropdownOpenClass();
  fitComboDropdownHeight();
  await loadFamHerbs(fam);
  syncFamFold();
  if (hit != null && String(detailBox.dataset.itemId) !== String(hit)) await showDetail(hit);  // 이름에 그 말이 든 첫 생약을 설명창에 연다(이미 열려 있으면 그대로)
  applyShownHighlight();
  // 그 과를 목록 맨 위에 두고, 선택된 생약 줄이 안 보이면 그 줄이 보이게 더 내린다(펼친 과명 줄은 위에 고정되어 있다)
  const row = [...comboDropdown.querySelectorAll('.fam-row')].find(r => r.dataset.fam === fam);
  const lab = comboDropdown.querySelector('.group-label');
  if (row) comboDropdown.scrollTop += row.getBoundingClientRect().top - comboDropdown.getBoundingClientRect().top - (lab ? lab.getBoundingClientRect().height : 0);
  const sel = comboDropdown.querySelector('.fam-herb.selected');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}

// ---- 기원 추천 목록 ----
// 검색칸에 2글자 이상 치면, 이름으로 검색되는 생약(검색 결과 카드)과 별도로 '기원' 문장(예: "콩과", "귤나무", "뿌리")에
// 그 말이 들어 있는 생약을 서버에서 찾아 검색칸 아래 추천 목록으로 보여 준다. 항목을 고르면 그 생약을 연다.
function closeOriginSuggest() {
  originSeq++;
  clearTimeout(originTimer);
  originItems = [];
  originDropdown.style.display = 'none';
  originDropdown.innerHTML = '';
  syncDropdownOpenClass();
}
function originRowHtml(it, idx) {
  const primary = it.name_primary || it.korean_name;
  const sn = it.snippet, sh = it.snippet_html;  // snippet_html: 서버가 이스케이프하고 학명을 <i> 로 감싼 같은 조각
  const snip = sh ? `<span class="origin-snip">${sh[0]}<mark>${sh[1]}</mark>${sh[2]}</span>` : sn ? `<span class="origin-snip">${escapeHtml(sn[0])}<mark>${escapeHtml(sn[1])}</mark>${escapeHtml(sn[2])}</span>` : '';
  return `
    <div class="result-item origin-item" data-idx="${idx}" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
      ${snip}
    </div>
  `;
}
async function suggestOrigin(q) {
  const seq = ++originSeq;
  let data;
  try {
    data = await (await fetch('/api/origin_search?q=' + encodeURIComponent(q))).json();
  } catch (e) { return; }
  // 그새 검색어가 바뀌었거나 다른 목록이 열렸거나 검색을 마쳤으면 버린다
  if (seq !== originSeq || searchInput.value.trim() !== q || searchDone || comboDropdown.style.display === 'block') return;
  if (!data.items.length) { closeOriginSuggest(); return; }
  originItems = data.items;
  const more = data.total > data.items.length ? ` · 상위 ${data.items.length}개` : '';
  originDropdown.innerHTML = `<div class="group-label">기원에 "${escapeHtml(q)}" 포함 (${data.total})${more}</div>`
    + data.items.map(originRowHtml).join('');
  originDropdown.scrollTop = 0;
  originDropdown.style.display = 'block';
  syncDropdownOpenClass();
  originDropdown.style.maxHeight = (mobileListMaxHeight() || Math.max(160, window.innerHeight - originDropdown.getBoundingClientRect().top - 15)) + 'px';
}
originDropdown.addEventListener('click', (ev) => {
  const row = ev.target.closest('.origin-item');
  if (!row) return;
  const it = originItems[Number(row.dataset.idx)];
  closeOriginSuggest();
  if (it) selectComboItem(it);
});

searchInput.addEventListener('keydown', async (ev) => {
  if (ev.key !== 'Enter') return;
  ev.preventDefault();
  clearTimeout(debounceTimer);
  const q = searchInput.value.trim();
  if (!q) return;
  namePin.setTyped(true);
  closeComboDropdown(true);  // 펼쳐 둔 전체 목록은 닫고 검색 결과를 보여 준다
  closeOriginSuggest();
  dismissKeyboard(searchInput);
  const f = scopeFlags();
  const [data, origin] = await Promise.all([doSearch(q), f.t && f.o ? fetchOriginAll(q) : null]);
  searchDone = true;
  addOriginGroup(origin, q);
  const first = data.official[0] || data.sensory[0];
  if (first) {
    showDetail(first.id);
  }
});

// Enter 로 검색하면 검색 결과 카드(공정서 다음)에 '기원에 검색어가 들어 있는 생약' 카드를 한 장 더 보여 준다(입력 중
// 추천 목록과 달리 전부). 이름으로 찾은 생약은 위 공정서 카드에 있으므로 이 카드에서는 빠진다.
async function fetchOriginAll(q) {
  if (q.replace(/\s+/g, '').length < 2) return null;
  try {
    return await (await fetch('/api/origin_search?limit=all&q=' + encodeURIComponent(q))).json();
  } catch (e) { return null; }
}
function addOriginGroup(origin, q) {
  if (!origin || !origin.items.length || searchInput.value.trim() !== q || resultsBox.style.display === 'none') return;
  const group = document.createElement('div');
  group.className = 'result-group origin-group';
  group.innerHTML = `<div class="group-label">기원에 "${escapeHtml(q)}" 포함 (${origin.total})</div>`
    + origin.items.map(originRowHtml).join('');
  group.querySelectorAll('.origin-item').forEach(el => el.addEventListener('click', () => showDetail(el.dataset.id)));
  const official = resultsBox.querySelector('.result-group');
  if (official) official.after(group);
  else resultsBox.innerHTML = '', resultsBox.appendChild(group);  // 이름으로는 하나도 안 나온 경우(안내 문구를 대체)
  applyShownHighlight();
}

// 지금 오른쪽 화면에 보이는 항목의 검색 결과 행에 selected 표시를 한다. 공정서/
// 관능검사해설서 행은 data-id, 관능검사 사례집 행은 파일+시작쪽으로 같은 항목인지
// 판단한다. 검색을 다시 해서 결과 카드가 새로 그려져도 같은 항목이 있으면 다시 표시한다.
let shownKey = '';
let prevShownKey = '';  // 바로 앞에 보이던 항목(터치 기기에서 PDF 로 넘어갈 때 화면을 그대로 두려고 되돌리는 데 쓴다)
function applyShownHighlight() {
  [resultsBox, testResultsBox, prepResultsBox, testItemDropdown, comboDropdown, prepDropdown].forEach(box => {
    box.querySelectorAll('.result-item').forEach(el => {
      const key = el.classList.contains('case-item')
        ? `case:${el.dataset.file}:${el.dataset.start}`
        : (el.dataset.id !== undefined ? `id:${el.dataset.id}` : '');
      // 시험항목 범위의 생약명 검색 결과 카드(.test-hit): 한 생약의 줄이 모두 같은 생약이므로, 눌러서 연 시험항목 줄 하나만 선택띠로 표시한다
      if (el.classList.contains('test-hit')) { el.classList.toggle('selected', !!shownKey && key === shownKey && !!testHitPicked && testHitPicked.id === el.dataset.id && testHitPicked.idx === el.dataset.idx); return; }
      el.classList.toggle('selected', !!shownKey && key === shownKey);
    });
  });
  markTestPicked();  // (설명창에 연 생약 줄이 바뀌면 목록의 세로띠 줄도 그에 맞춘다)
  markFamPicked();
}
function setShownKey(key) {
  prevShownKey = shownKey;
  shownKey = key;
  applyShownHighlight();
}

// 검색 범위(검색칸 밑 □ 생약명 □ 기원 □ 과명): 각각 선택·해제한다(기본은 생약명). 여럿 선택하면 모두에서 찾고, 하나도 선택하지 않으면 찾지 않는다.
// 기원 검색은 기원 문장 속 과명("뽕나무과")은 찾지 않는다(과명은 '과명' 검색으로 찾는다). 과명만 선택하면 검색칸 목록(▾)에 과명 목록이 나온다.
const searchScopeEl = document.getElementById('searchScope');
const scopeTitleEl = searchScopeEl.querySelector('input[value=title]');
const scopeOriginEl = searchScopeEl.querySelector('input[value=origin]');
const scopeFamilyEl = searchScopeEl.querySelector('input[value=family]');
const scopeBodyEl = searchScopeEl.querySelector('input[value=body]');
const searchInputPlaceholder = searchInput.placeholder;
function scopeFlags() {
  return { t: scopeTitleEl.checked, o: scopeOriginEl.checked, f: scopeFamilyEl.checked, b: scopeBodyEl.checked };
}
const isFamilyOnly = () => { const f = scopeFlags(); return f.f && !f.t && !f.o && !f.b; };
function syncScopePlaceholder() {
  const f = scopeFlags();
  const famOnly = isFamilyOnly();
  searchInput.placeholder = famOnly ? '과명 또는 생약명을 입력하거나 선택하세요.'
    : (f.b && !f.t && !f.o && !f.f) ? '본문에서 찾을 말을 입력하세요.'
    : (f.o && !f.t && !f.f && !f.b) ? '기원에서 찾을 말을 입력하세요.' : searchInputPlaceholder;
}
// 검색칸 안내문(placeholder)이 칸보다 길면 잘리지 않게 안내문 글자만 칸 폭에 맞춰 줄인다(칸이 넉넉하면 원래 크기)
function fitPlaceholder(input) {
  if (!input.offsetWidth) return;  // (안 보이는 탭의 칸은 폭을 잴 수 없다)
  const st = getComputedStyle(input);
  const fs = parseFloat(st.fontSize);
  const base = fs - 1.33;  // 안내문은 1pt 작게
  const avail = input.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight) - 2;
  const w = measureTextWidth(input.placeholder, `${st.fontWeight} ${st.fontSize} ${st.fontFamily}`) * base / fs;
  input.style.setProperty('--ph-fs', (w > avail && avail > 0 ? Math.max(base * 0.7, base * avail / w) : base).toFixed(2) + 'px');
}
[searchInput, testItemInput, prepInput].forEach(input => {
  fitPlaceholder(input);
  new MutationObserver(() => fitPlaceholder(input)).observe(input, { attributes: true, attributeFilter: ['placeholder'] });
  new ResizeObserver(() => fitPlaceholder(input)).observe(input);  // (왼쪽 패널 폭을 끌어 바꾸거나 탭을 바꿔 칸이 보일 때도)
});
let searchToken = 0;  // 검색마다 올려서, 늦게 도착한 옛 검색의 과명 카드가 새 결과에 끼어들지 않게 한다

// 생약명(제목)으로 찾아 공정서/관능검사해설서/관능검사 사례집 카드로 보여 준다
// pick: 목록에서 고른 생약(있으면). 이름은 같고 한자만 다른 생약(진피 陳皮/秦皮)은 고른 것만 카드에 남긴다(관능검사해설서 카드는 한자로 맞춘다)
async function doNameSearch(q, pick) {
  const seq = ++requestSeq;
  const res = await fetch('/api/search?q=' + encodeURIComponent(q));
  const data = await res.json();
  if (pick) {
    data.official = (data.official || []).filter(x => !(x.name_only === pick.name_only && x.id !== pick.id));
    data.sensory = (data.sensory || []).filter(x => !(x.name_only === pick.name_only && x.hanja !== pick.hanja));
  }
  if (seq === requestSeq) {
    renderResults(data, q);
    navSet({ q }, 'replace');
  }
  return data;
}

// 기원 문장에서만 찾아 '기원에 "검색어" 포함' 카드 한 장으로 보여 준다(이름이 일치해도 포함). 돌려주는 모양은 이름 검색과 맞춘다(official 에 결과)
async function doOriginSearch(q) {
  const seq = ++requestSeq;
  let origin = null;
  if (q.replace(/\s+/g, '').length >= 1) {  // 기원만 검색할 때는 한 글자도 찾는다
    try { origin = await (await fetch('/api/origin_search?limit=all&names=1&q=' + encodeURIComponent(q))).json(); } catch (e) { origin = null; }
  }
  const items = origin ? origin.items : [];
  if (seq === requestSeq) {
    resultsBox.style.display = 'flex';
    if (!items.length) {
      resultsBox.innerHTML = `<div class="empty-msg">${origin ? `기원에 "${escapeHtml(q)}"이(가) 들어 있는 생약이 없습니다.` : '기원 검색 결과를 받지 못했습니다.'}</div>`;
    } else {
      resultsBox.innerHTML = `<div class="result-group origin-group"><div class="group-label">기원에 "${escapeHtml(q)}" 포함 (${origin.total})</div>`
        + items.map(originRowHtml).join('') + '</div>';
      resultsBox.querySelectorAll('.origin-item').forEach(el => el.addEventListener('click', () => showDetail(el.dataset.id)));
      if (items.length === 1 && !navRestoring) showDetail(items[0].id, undefined, { replace: true });
      applyShownHighlight();
      fitNameResultsHeight();
    }
    navSet({ q }, 'replace');
  }
  return { official: items, sensory: [], case: [] };
}

// 본문 검색: 생약명·기원을 뺀 본문(성상, 확인시험, 순도시험, 제법 등)에서만 찾아 '본문에 "검색어" 포함' 카드 한 장으로 보여 준다.
// 줄마다 처음 일치한 항목 이름([확인시험])과 일치한 부분 둘레의 글을 붙인다. 돌려주는 모양은 이름 검색과 맞춘다(official 에 결과)
function bodyRowHtml(it, idx) {
  const primary = it.name_primary || it.korean_name;
  const sn = it.snippet;
  const snip = sn ? `<span class="origin-snip"><span class="body-label">${escapeHtml(it.label || '')}</span> ${escapeHtml(sn[0])}<mark>${escapeHtml(sn[1])}</mark>${escapeHtml(sn[2])}</span>` : '';
  return `
    <div class="result-item origin-item" data-idx="${idx}" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
      ${snip}
    </div>
  `;
}
async function doBodySearch(q) {
  const seq = ++requestSeq;
  let body = null;
  if (q.replace(/\s+/g, '').length >= 2) {
    try { body = await (await fetch('/api/body_search?q=' + encodeURIComponent(q))).json(); } catch (e) { body = null; }
  }
  const items = body ? body.items : [];
  if (seq === requestSeq) {
    resultsBox.style.display = 'flex';
    if (!items.length) {
      resultsBox.innerHTML = `<div class="empty-msg">${body ? `본문에 "${escapeHtml(q)}"이(가) 들어 있는 생약이 없습니다.` : '본문 검색은 2글자 이상 입력하세요.'}</div>`;
    } else {
      resultsBox.innerHTML = `<div class="result-group origin-group"><div class="group-label">본문에 "${escapeHtml(q)}" 포함 (${body.total})</div>`
        + items.map(bodyRowHtml).join('') + '</div>';
      resultsBox.querySelectorAll('.origin-item').forEach(el => el.addEventListener('click', () => showDetail(el.dataset.id, undefined, { hl: q })));
      if (items.length === 1 && !navRestoring) showDetail(items[0].id, undefined, { replace: true, hl: q });
      applyShownHighlight();
      fitNameResultsHeight();
    }
    navSet({ q }, 'replace');
  }
  return { official: items, sensory: [], case: [] };
}

// 하나도 선택하지 않았으면 찾지 않고 선택을 안내한다
function showNoScope() {
  requestSeq++;
  resultsBox.style.display = 'flex';
  resultsBox.innerHTML = '<div class="empty-msg">검색 범위(생약명, 기원, 과명, 본문)를 선택하세요.</div>';
  return { official: [], sensory: [], case: [] };
}

// 과명 한 줄: 과명 + 그 과의 생약 수(검색칸 목록(▾)의 과명 목록에 쓴다). 누르면 검색칸에 그 과명을 넣고 그 과의 생약명 카드를 보여 준다
function famRowHtml(f) {
  const open = !!famFold[f.name];
  return `<div class="fam-grp"><div class="result-item fam-row has-fold-lead" data-fam="${escapeHtml(f.name)}">${famSignHtml(f.name)}<span class="rname">${escapeHtml(f.name)}${f.latin ? `<span class="fam-latin">(${escapeHtml(f.latin)})</span>` : ''}</span><span class="rcount">(${f.count})</span></div><div class="fam-leaf"${open ? '' : ' hidden'}></div></div>`;
}
// 과명 목록(과명만 선택했을 때)의 +/− 버튼: 과명 줄 아래에 그 과의 생약 줄들을 접고 편다(처음 펼칠 때 한 번 받아 둔다). 펼친 과명 줄은 스크롤해도 제목 줄 바로 아래에 고정된다(그 과의 마지막 생약 줄까지)
const famFold = {};   // 과명 -> 펼쳤는가
const famHerbs = {};  // 과명 -> 그 과의 생약 목록
function famSignHtml(name) {
  const open = !!famFold[name], t = open ? '하위 항목 접기' : '하위 항목 펼치기';
  return `<span class="fold-sign" role="button" aria-label="${t}" title="${t}">${open ? '−' : '+'}</span>`;
}
function famHerbHtml(it, flat) {
  return `<div class="result-item fam-herb${flat ? ' fam-flat' : ''}" data-id="${it.id}"><span class="rname">${escapeHtml(it.name_primary || it.korean_name)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span></div>`;
}
// 과명 줄을 펼치거나 접는다. 과명 목록은 한 번에 하나만 펼쳐진다(다른 과를 펼치면 먼저 펼친 과는 접힌다)
function toggleFam(name) {
  const open = !famFold[name];
  Object.keys(famFold).forEach(k => { famFold[k] = false; });
  famFold[name] = open;
}
async function loadFamHerbs(name) {
  if (famHerbs[name]) return;
  try { famHerbs[name] = (await (await fetch('/api/family/' + encodeURIComponent(name))).json()).items || []; } catch (e) { famHerbs[name] = []; }
}
// 목록의 과명 줄들을 펼침 상태(famFold)에 맞춘다: 버튼 모양, 생약 줄 묶음의 보임, 아직 안 그린 생약 줄
function syncFamFold() {
  comboDropdown.querySelectorAll('.fam-grp').forEach(g => {
    const row = g.firstElementChild, name = row.dataset.fam, open = !!famFold[name];
    const sign = row.querySelector('.fold-sign'), leaf = g.querySelector('.fam-leaf');
    const t = open ? '하위 항목 접기' : '하위 항목 펼치기';
    sign.textContent = open ? '−' : '+'; sign.title = t; sign.setAttribute('aria-label', t);
    leaf.hidden = !open;
    if (open && !leaf.children.length) {
      if (famHerbs[name]) { leaf.innerHTML = famHerbs[name].map(it => famHerbHtml(it)).join(''); applyShownHighlight(); }
      else loadFamHerbs(name).then(syncFamFold);
    }
  });
  markFamPicked();
}
async function fetchFamilies(q, withHerbs) {
  try { return await (await fetch('/api/family_search?' + (withHerbs ? 'herbs=1&' : '') + 'q=' + encodeURIComponent(q))).json(); } catch (e) { return null; }
}
// 과명 검색 결과: 검색어가 이름에 들어 있는 과마다 카드 한 장을 '과명 - 콩과 (29)' 제목으로 보여 주고, 그 아래에 그 과의 생약명을 늘어놓는다. 생약명을 누르면 그 생약이 열린다.
async function showFamilyCards(q, token) {
  const data = await fetchFamilies(q, true);
  if (token !== searchToken) return [];
  const fams = data ? data.items : [];
  resultsBox.style.display = 'flex';
  if (!fams.length) {
    resultsBox.innerHTML = `<div class="empty-msg">"${escapeHtml(q)}"이(가) 들어 있는 과명이 없습니다.</div>`;
  } else {
    const more = data.total > fams.length ? `<div class="empty-msg">그 밖에 ${data.total - fams.length}개 과가 더 있습니다. 검색어를 더 입력하세요.</div>` : '';
    resultsBox.innerHTML = fams.map(f => `<div class="result-group family-group"><div class="group-label">과명 - ${escapeHtml(f.name)} (${f.count})</div>${f.herbs.map(resultRowHtml).join('')}</div>`).join('') + more;
    resultsBox.querySelectorAll('.family-group .result-item').forEach(el => el.addEventListener('click', () => showDetail(el.dataset.id)));
    applyShownHighlight();
    fitNameResultsHeight();
  }
  navSet({ q }, 'replace');
  return fams;
}
// 과명 목록의 과명 줄을 누르면(생약규격집·시험항목 탭의 시험항목 줄과 같다): 검색칸에 과명을 채우고, 그 줄의 생약 줄을 접었다 폈다 하며(+/− 버튼과 같다) 고른 줄로 표시한다.
// 검색 결과 카드는 만들지 않고, 첫 생약을 저절로 설명창에 열지도 않는다. 생약 줄을 눌러야 열린다
let famPicked = '';  // 고른 과명(목록 줄 맨 앞에 세로띠)
function markFamPicked() {
  comboDropdown.querySelectorAll('.fam-row.picked').forEach(el => el.classList.remove('picked'));
  if (!famPicked || comboDropdown.querySelector('.fam-leaf:not([hidden]) .fam-herb.selected')) return;  // 설명창에 연 생약 줄이 보이면 세로띠는 그 줄에만
  const row = [...comboDropdown.querySelectorAll('.fam-row')].find(el => el.dataset.fam === famPicked);
  if (row) row.classList.add('picked');
}
document.addEventListener('click', (ev) => {
  const row = ev.target.closest && ev.target.closest('.fam-row');
  if (!row || !comboDropdown.contains(row)) return;
  famPreview = false;
  const name = row.dataset.fam;
  toggleFam(name);
  famPicked = name;
  searchInput.value = name;
  searchDone = true;
  namePin.typed = false;  // (고정 카드 목록은 그대로 보인다)
  closeComboDropdown();  // (팝업이면 닫힌다)
  syncFamFold();
  markFamPicked();
});
// 설명창 기원 문장의 과명 링크를 누르면: 왼쪽 검색 패널의 '과명'을 선택하고, 검색칸에 그 과명을 넣어, 검색 결과 카드에 그 과의 생약명 목록을 보여 준다
async function searchFamilyFromLink(name) {
  const lp = document.querySelector('.left-panel');
  if (lp.classList.contains('collapsed')) document.getElementById('leftPanelCollapseBtn').click();  // 접혀 있던 왼쪽 패널은 펼친다
  activateTab('nameTab');
  navSet({ tab: 'nameTab' });
  searchScopeEl.querySelectorAll('input').forEach(i => { i.checked = i === scopeFamilyEl; });
  syncScopePlaceholder();
  closeOriginSuggest();
  namePin.setTyped(true);
  closeComboDropdown(true);
  searchInput.value = name;
  searchDone = true;
  await doSearch(name);
  if (window.matchMedia('(max-width: 860px)').matches) resultsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });  // 위아래로 쌓이는 좁은 화면에서는 결과 카드로 올라가 보여 준다
}

async function doSearch(q) {
  const f = scopeFlags();
  if (!f.t && !f.o && !f.f && !f.b) return showNoScope();
  const token = ++searchToken;
  let data = { official: [], sensory: [], case: [] };
  if (f.t) data = await doNameSearch(q);          // 생약명(+ 기원을 같이 고르면 입력 중 추천 목록/Enter 기원 카드는 아래에서 따로)
  else if (f.o) data = await doOriginSearch(q);   // 기원만
  else if (f.b) data = await doBodySearch(q);     // 본문만
  if (f.f) {
    if (isFamilyOnly()) {  // 과명만 선택했을 때: 과명이 아니면 생약명으로 찾는다
      const fd = await fetchFamilies(q);
      if (token !== searchToken) return data;
      if (fd && fd.items.length) { await showFamilyForName(q, fd.items[0].name, fd.items[0].hit); return data; }  // 과명이면 그 과를 목록 맨 위에 두고 첫 생약을 설명창에 연다
      if (!(fd && fd.items.length)) {  // 과명이 아니면 생약명으로 찾아 목록 카드에 그 과의 전체 생약명을 보여 주고 해당 생약을 설명창에 연다(입력 중 검색과 같다)
        let hd = null;
        try { hd = await (await fetch('/api/family_herbs?q=' + encodeURIComponent(q))).json(); } catch (e) { hd = null; }
        if (token !== searchToken) return data;
        await showFamilyForHerb(q, hd ? hd.groups : []);
        return data;
      }
    }
    data.families = await showFamilyCards(q, token);
  }
  return data;
}

// 검색 범위를 바꾸면, 검색칸에 든 검색어를 새 범위로 다시 찾는다(하나도 선택하지 않으면 안내만 보인다)
searchScopeEl.addEventListener('change', async (ev) => {
  // 세 칸은 서로 배타적이고 늘 하나가 선택되어 있다: 하나를 선택하면 나머지는 해제되고, 선택된 칸을 다른 칸을 고르지 않은 채 다시 눌러도 해제되지 않는다
  if (!ev.target.checked) { ev.target.checked = true; return; }
  const fromFamily = scopeFamilyEl.checked && ev.target !== scopeFamilyEl;  // 과명에서 다른 범위로 바꾸는가
  searchScopeEl.querySelectorAll('input').forEach(i => { if (i !== ev.target) i.checked = false; });
  clearTimeout(debounceTimer);
  if (fromFamily && searchInput.value) {  // 과명 범위에서 입력해 둔 검색어는 생약명·기원·본문 범위로 바꾸면 지운다(검색칸 초기화)
    searchInput.value = '';
    searchDone = false;
    famPreview = false;
    famPicked = '';
    requestSeq++;
    resultsBox.style.display = 'none';
    resultsBox.innerHTML = '';
    navSet({ q: '' }, 'replace');
  }
  closeOriginSuggest();
  closeComboDropdown(true);  // 열려 있던 목록(▾)은 닫는다(범위에 따라 내용이 다르다)
  syncScopePlaceholder();
  const q = searchInput.value.trim();
  namePin.setTyped(!!q);  // (고정 카드 목록은 검색어가 없으면 새 범위의 목록으로 다시 열린다)
  if (!q) return;
  const f = scopeFlags();
  const both = f.t && f.o;
  const [, origin] = await Promise.all([doSearch(q), searchDone && both ? fetchOriginAll(q) : null]);
  if (searchDone) addOriginGroup(origin, q);  // 검색을 마친 상태(Enter)였으면 '기원' 카드도 같이
  else if (both && q.replace(/\s+/g, '').length >= 2) originTimer = setTimeout(() => suggestOrigin(q), 0);  // 입력 중이었으면 추천 목록
});

// 없어진 즐겨찾기/최근 본 생약 기능이 이 브라우저에 남겨 둔 기록을 지운다.
try { localStorage.removeItem('herbFavorites'); localStorage.removeItem('herbRecent'); } catch (e) { /* 저장소를 못 쓰면 지울 것도 없다 */ }

// 검색 결과 카드에는 이명, 영문명, 라틴 학명은 빼고 국문명만 보여준다.
function resultRowHtml(it) {
  const primary = it.name_primary || it.korean_name;
  return `
    <div class="result-item" data-id="${it.id}">
      <span class="rname">${escapeHtml(primary)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</span>
    </div>
  `;
}

// 관능검사 사례집 카드는 카테고리(1~4)별로 묶여서 온다(/api/search의
// case 필드). 카테고리 라벨 아래에 그 카테고리에서 검색된 생약명을
// 나열하고, 클릭하면 showSensoryDetail을 그대로 재사용해 PDF 해당
// 페이지 구간을 오른쪽 화면에 보여준다(공정서/관능검사해설서의 일반
// result-item과 섞이지 않도록 case-item 클래스로 구분한다).
function caseGroupHtml(group) {
  const rows = group.items.map(it => `
    <div class="result-item case-item" data-file="${escapeHtml(it.source_file)}" data-start="${it.page_start}" data-end="${it.page_end}" data-name="${escapeHtml(it.herb_name)}">
      <span class="rname">${escapeHtml(it.herb_name)}</span>
    </div>
  `).join('');
  return `
    <div class="case-category-label">${escapeHtml(group.label)}</div>
    ${rows}
  `;
}

function selectCaseItem(data) {
  setShownKey(`case:${data.file}:${data.start}`);
  showSensoryDetail({
    source_file: data.file,
    page_start: Number(data.start),
    page_end: Number(data.end),
    korean_name: `${data.name} - 관능검사 사례집`,
  });
}

function renderResults(data, q) {
  resultsBox.style.display = 'flex';
  const official = data.official || [];
  const sensory = data.sensory || [];
  const caseGroups = data.case || [];
  if (official.length === 0 && sensory.length === 0 && caseGroups.length === 0) {
    resultsBox.innerHTML = `<div class="empty-msg">"${escapeHtml(q)}"에 대한 검색 결과가 없습니다.</div>`;
    return;
  }
  if ((/^\s*(식약\s*공용|독성\s*주의)\s*$/.test(q) || data.group_label) && official.length) {  // 식약공용·독성주의를 입력하면 그 표시가 붙은 공정서 생약만 모아 보인다('수급조절'은 수급조절대상한약재 품목)
    resultsBox.innerHTML = `<div class="result-group origin-group flag-group"><div class="group-label">공정서 ·${escapeHtml(data.group_label || q.replace(/\s+/g, ''))} (${official.length})</div>${official.map(resultRowHtml).join('')}</div>`;  // (origin-group: 기원·본문 카드처럼 창 아래끝까지 늘어난다)
    resultsBox.querySelectorAll('.result-item').forEach(el => el.addEventListener('click', () => showDetail(el.dataset.id)));
    applyShownHighlight();
    fitNameResultsHeight();
    return;
  }
  const officialRows = official.length
    ? official.map(resultRowHtml).join('')
    : `<div class="empty-msg">검색 결과가 없습니다.</div>`;
  const sensoryRows = sensory.length
    ? sensory.map(resultRowHtml).join('')
    : `<div class="empty-msg left">검색 결과가 없습니다.</div>`;
  const caseRows = caseGroups.length
    ? caseGroups.map(caseGroupHtml).join('')
    : `<div class="empty-msg left">검색 결과가 없습니다.</div>`;
  resultsBox.innerHTML = `
    <div class="result-group">
      <div class="group-label">공정서</div>
      ${officialRows}
    </div>
    <div class="result-group">
      <div class="group-label">관능검사 해설서</div>
      ${sensoryRows}
    </div>
    <div class="result-group">
      <div class="group-label">관능검사 사례집</div>
      ${caseRows}
    </div>
  `;
  resultsBox.querySelectorAll('.result-item:not(.case-item)').forEach(el => {
    el.addEventListener('click', () => showDetail(el.dataset.id));
  });
  resultsBox.querySelectorAll('.case-item').forEach(el => {
    el.addEventListener('click', () => selectCaseItem(el.dataset));
  });

  if (official.length === 1 && sensory.length === 0 && !navRestoring) {
    showDetail(official[0].id, undefined, { replace: true });
  }
  applyShownHighlight();
}

// 섹션 하나를 label(초록 배지) + 그 오른쪽에 분리된 네모 안의 +/- 표시로
// 렌더링한다. expanded가 false면 처음부터 접힌 상태(collapsed)로 그려지고,
// 헤더를 클릭하면 펼치고 접을 수 있다(클릭 처리는 detailBox의 위임 리스너
// 참조).
function sectionHtml(label, bodyHtml, expanded, note = '') {
  return `
    <div class="section${expanded ? '' : ' collapsed'}">
      <div class="section-header">
        <div class="label">${escapeHtml(label)}</div>
        <span class="toggle-icon">${expanded ? '−' : '+'}</span>
        ${note ? `<span class="section-note">${escapeHtml(note)}</span>` : ''}
        ${tmButton(TM_SECTION_KEYS[label])}
      </div>
      <div class="section-content">${bodyHtml}</div>
    </div>
  `;
}

// 섹션 하나를 항상 통째로(하위 항목 전부) 보여줄 때 쓰는 기본 렌더링.
function fullSectionHtml(sec, expanded = true) {
  const body = sec.items && sec.items.length ? renderItemListIn(sec.label, sec.items) : `<div class="body">${renderSectionBody(sec)}</div>`;
  return sectionHtml(sec.label, body, expanded, sec.note || '');
}

// ---- 생약시험법(3. 생약시험법.hwpx) 연결 ----
// 순도시험의 이물(마우스를 올리면 팝업), 중금속/잔류농약/이산화황(옆의 "생약시험법"
// 버튼), 곰팡이독소(단어 링크)와 건조감량/회분/산불용성회분(제목 옆 버튼)이
// 생약시험법 문서의 해당 항목을 보여 준다. 서버에서 해당 항목을 뽑아 두지 못한
// 경우(문서가 없을 때 등)에는 버튼/링크를 만들지 않는다.
const TM_SECTION_KEYS = {
  '건조감량': 'loss', '회분': 'ash', '산불용성회분': 'acid_ash', '엑스함량': 'extract', '정유함량': 'oil',
};
const TM_PARENT = {
  ibmul: '순도시험', heavy: '순도시험', pesticide: '순도시험', so2: '순도시험', mycotoxin: '순도시험',
};
let tmAvailable = new Set();   // 지금 보이는 생약 응답의 test_methods
let renderSectionLabel = '';   // renderItemText가 지금 어느 섹션을 그리는 중인지

function tmButton(key) {
  if (!key || !tmAvailable.has(key)) return '';
  return `<button type="button" class="tm-btn" data-tm="${key}" title="생약시험법의 해당 시험법 보기">생약시험법</button>`;
}

function renderItemListIn(sectionLabel, items) {
  renderSectionLabel = sectionLabel;
  try {
    return renderItemList(items);
  } finally {
    renderSectionLabel = '';
  }
}

// 항목 맨 앞 이름 끝의 "이물"(그 밖의 이물 포함)을 링크로 바꾼다. 누르면 생약시험법의
// 순도시험 가. 이물 항목이 창으로 열린다.
const TM_IBMUL_RE = /^((?:[^<>:：]*?\s)?)이물(?=\s*[:：]|\s{2}|\s*$)/;
function tmLinkIbmul(html) {
  if (!tmAvailable.has('ibmul')) return html;
  return html.replace(TM_IBMUL_RE, (m, pre) => `${pre}<a href="#" class="tm-link" data-tm="ibmul" title="생약시험법 이물 시험법 보기">이물</a>`);
}

// filterItem이 있으면(시험항목 검색에서 넘어온 경우) 성상/확인시험/순도시험/
// 정량법 등 모든 항목을 그대로 다 보여주되, 그 시험항목에 해당하는 섹션만
// 펼친 상태로, 나머지는 접힌 상태로 시작한다. "확인시험"/"정량법"/"순도시험"
// 처럼 항목명 자체가 keyword면 그 섹션 전체를 펼치고, 그 외(납/이산화황/
// 유전자검사 등)는 순도시험 계층 안에서 실제로 일치하는 하위 항목만 찾아
// 그 부분만 펼쳐서 보여준다(나머지 순도시험 항목은 제외). 일치하는 게 없으면
// (예상 밖의 경우를 대비해) 전체를 다 펼쳐서 보여준다.
function buildSectionsHtml(item, filterItem) {
  if (!filterItem) {
    return item.sections.map(sec => fullSectionHtml(sec, true)).join('');
  }
  if (filterItem.keywords.length === 1 && ['확인시험', '정량법', '순도시험', '엑스함량', '정유함량'].includes(filterItem.keywords[0])) {
    const targetLabel = filterItem.keywords[0];
    const found = item.sections.some(s => s.label === targetLabel);
    if (!found) return item.sections.map(sec => fullSectionHtml(sec, true)).join('');
    return item.sections.map(sec => fullSectionHtml(sec, sec.label === targetLabel)).join('');
  }
  const puritySec = item.sections.find(s => s.label === '순도시험');
  if (puritySec && puritySec.items && puritySec.items.length) {
    const matched = findMatchingNodes(puritySec.items, filterItem.keywords);
    if (matched.length) {
      return item.sections.map(sec => {
        if (sec === puritySec) {
          return purityToggleSectionHtml(sec.label, renderItemListIn(sec.label, matched), renderItemListIn(sec.label, sec.items));
        }
        return fullSectionHtml(sec, false);
      }).join('');
    }
  }
  return item.sections.map(sec => fullSectionHtml(sec, true)).join('');
}

// 순도시험 안의 특정 시험항목(납/비소/이산화황 등)만 걸러서 보여주는
// 섹션은 일반 섹션과 달리 접었다 펼쳤다 하는 게 아니라, 헤더를 클릭할
// 때마다 "해당 시험항목만" ↔ "순도시험 전체"를 번갈아 보여준다. 두
// 내용을 각각 <template>에 미리 담아두면(템플릿 안 내용은 렌더링되지
// 않고 그대로 보관됨) 클릭 시 innerHTML만 바꿔치기하면 된다(클릭 처리는
// detailBox의 위임 리스너 참조).
function purityToggleSectionHtml(label, narrowedBody, fullBody) {
  return `
    <div class="section purity-toggle" data-state="narrowed">
      <div class="section-header">
        <div class="label">${escapeHtml(label)}</div>
        <span class="toggle-icon">+</span>
      </div>
      <div class="section-content">${narrowedBody}</div>
      <template class="narrowed-content-template">${narrowedBody}</template>
      <template class="full-content-template">${fullBody}</template>
    </div>
  `;
}

// 설명창 글자 크기: '가−' '가+' 버튼으로 헤더 아래 내용의 글자 크기(배율)를 단계별로 조절한다. 고른 단계는 다음에 열 때도 유지한다.
const DETAIL_ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
let detailZoomIdx = DETAIL_ZOOM_STEPS.indexOf(1);
try {
  const saved = DETAIL_ZOOM_STEPS.indexOf(parseFloat(localStorage.getItem('detailZoom')));
  if (saved >= 0) detailZoomIdx = saved;
} catch (e) { /* 저장소를 못 쓰면 기본 크기 */ }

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
// 글자 크기 표시부(%)를 더블 클릭하면 100%가 아닐 때 기본 크기(100%)로 되돌린다
detailBox.addEventListener('dblclick', (e) => {
  if (!e.target.closest('.detail-zoom-pct')) return;
  const base = DETAIL_ZOOM_STEPS.indexOf(1);
  if (detailZoomIdx === base) return;
  detailZoomIdx = base;
  try { localStorage.setItem('detailZoom', '1'); } catch (err) { /* 저장 실패는 무시 */ }
  refreshDetailZoomUi();
  window.getSelection && window.getSelection().removeAllRanges();  // 더블 클릭으로 글자가 선택되어 파랗게 보이는 것을 막는다
});
detailBox.addEventListener('click', (e) => {
  const btn = e.target.closest('.detail-zoom-btn');
  if (!btn || btn.disabled) return;
  detailZoomIdx = Math.min(DETAIL_ZOOM_STEPS.length - 1, Math.max(0, detailZoomIdx + Number(btn.dataset.dir)));
  try { localStorage.setItem('detailZoom', String(DETAIL_ZOOM_STEPS[detailZoomIdx])); } catch (err) { /* 저장 실패는 무시 */ }
  refreshDetailZoomUi();
});
refreshDetailZoomUi();

// ---- 설명 내용 미리 받기 ----
// 목록의 생약 줄에 마우스를 올리거나(잠깐 머물 때) 손가락을 대는 순간 그 생약의 설명 내용을 미리 받아 둔다. 눌렀을 때는 이미
// 받아져 있어 바로 뜨고, 서버와의 왕복 시간(PythonAnywhere 에서는 특히 큼)이 가려진다. 한 번 받은 것은 5분 동안 다시 받지 않는다.
// 글자(JSON 문자열)로 보관하고 쓸 때마다 새로 해석한다(showDetail 이 받은 객체를 고치기 때문에 같은 객체를 돌려쓰면 안 된다).
const ITEM_PREFETCH_TTL = 5 * 60 * 1000, ITEM_PREFETCH_MAX = 40;
const itemPrefetch = new Map();  // id -> { t: 받기 시작한 시각, p: Promise<문자열 | null> }
function fetchItemText(id) {
  const key = String(id);
  const hit = itemPrefetch.get(key);
  if (hit && Date.now() - hit.t < ITEM_PREFETCH_TTL) return hit.p;
  const p = fetch('/api/item/' + key).then(res => (res.ok ? res.text() : null)).catch(() => null);
  const entry = { t: Date.now(), p };
  itemPrefetch.delete(key);
  itemPrefetch.set(key, entry);
  if (itemPrefetch.size > ITEM_PREFETCH_MAX) itemPrefetch.delete(itemPrefetch.keys().next().value);
  p.then(text => { if (text === null && itemPrefetch.get(key) === entry) itemPrefetch.delete(key); });  // 실패는 보관하지 않는다
  return p;
}
// "사진정보" 버튼에 마우스를 올리거나 손가락을 대면, 새 창이 열리기 전에 사진 화면을 한 번 불러 서버가 사진 정보를 준비하게 하고
// 목록 맨 위 사진 두 장을 미리 받아 브라우저 저장소(하루 보관)에 넣어 둔다. 눌러서 열리는 새 창은 같은 주소의 그림을 거기서 바로 쓴다.
// 사진을 그리는 데는 서버가 1초 가까이 쓰므로 두 장으로 제한하고, 같은 버튼은 한 번만 한다.
const PHOTO_BTN = 'a.link-btn[href^="/photo_info"]';
const photoWarmed = new Set();
function warmPhotoInfo(href) {
  if (photoWarmed.has(href)) return;
  photoWarmed.add(href);
  fetch(href).then(res => (res.ok ? res.text() : '')).then(html => {
    const re = /src="(\/sensory_photos\/[^"]+)"/g;
    let m, n = 0;
    while ((m = re.exec(html)) && n < 2) {
      const img = new Image();
      img.src = m[1].replace(/&amp;/g, '&');
      n += 1;
    }
  }).catch(() => {});
}
const PREFETCH_ROW = '.result-item[data-id], .fam-item[data-id]';
let prefetchTimer = null;
document.addEventListener('mouseover', (ev) => {
  clearTimeout(prefetchTimer);
  const t = ev.target.closest ? ev.target : null;
  if (!t) return;
  const row = t.closest(PREFETCH_ROW);
  if (row) { prefetchTimer = setTimeout(() => fetchItemText(row.dataset.id), 60); return; }  // 줄 위를 스쳐 지나가기만 할 때는 받지 않는다
  const btn = t.closest(PHOTO_BTN);
  if (btn) prefetchTimer = setTimeout(() => warmPhotoInfo(btn.getAttribute('href')), 60);
});
document.addEventListener('touchstart', (ev) => {
  const t = ev.target.closest ? ev.target : null;
  if (!t) return;
  const row = t.closest(PREFETCH_ROW);
  if (row) { fetchItemText(row.dataset.id); return; }
  const btn = t.closest(PHOTO_BTN);
  if (btn) warmPhotoInfo(btn.getAttribute('href'));
}, { passive: true });

async function showDetail(id, filterItem, opts = {}) {
  const text = await fetchItemText(id);
  if (text === null) return;
  const item = JSON.parse(text);
  setShownKey(`id:${item.id}`);

  if (item.kind === 'sensory') {
    showSensoryDetail(item, opts);
    return;
  }
  // 생약제제 제법 표의 생약명 링크로 연 경우(opts.backId = 그 생약제제 id)에는 상태에도 기록해 두어, 뒤로/앞으로 가기로 이 화면이
  // 복원돼도 '← 돌아가기' 버튼이 그대로 보이게 한다.
  const back = opts.backId ? { backId: opts.backId, backName: opts.backName || '' } : {};
  navSet(
    { view: { type: 'item', id: item.id, filterIdx: filterItem ? TEST_ITEMS.indexOf(filterItem) : -1, ...back, ...(opts.hl ? { hl: opts.hl } : {}) } },
    opts.replace ? 'replace' : 'push',
  );

  tmAvailable = new Set(item.test_methods || []);
  // "확인시험 (생약제제에 적용)", "정량법 (생규집 생약시험법)" 항목(6. [별표 6] 생규집_Ⅵ. 생약시험법.hwpx 에서 온 것)은 생약 상세에 보이지 않는다
  // (그 시험법은 3. 생약시험법의 확인시험법·함량시험법 목록에서만 본다).
  if (item.kind === 'official') item.sections = item.sections.filter(sec => !sec.note);
  // 기원 문장이나 제법 항목에 포제법 용어가 있으면 링크를 걸 용어 색인(없으면 null)
  const poje = ((item.definition || '').includes('포제법') || item.sections.some(s => s.label === '제법' && POJE_TERM_RE.test(s.text || ''))) ? await getPoje() : null;
  currentPoje = poje;
  const sectionsHtml = buildSectionsHtml(item, filterItem);

  const definitionHtml = (item.definition_parts && item.definition_parts.length)
    ? item.definition_parts.map(p => `<p class="${p.small ? 'quantitative' : ''}">${pojeLinkify(familyLinkify(p.html), poje)}</p>`).join('')
    : (item.definition ? `<p>${pojeLinkify(familyLinkify(escapeHtml(item.definition)), poje)}</p>` : '');

  detailBox.classList.remove('sensory-mode');
  // 이 화면이 어떤 항목인지 기억해 둔다: 생약제제 제법 표의 생약명 링크를 누를 때 "돌아갈 곳"(이 항목)으로 쓴다
  detailBox.dataset.itemId = item.id;
  detailBox.dataset.itemName = item.name_only || item.korean_name || '';
  const backTitle = opts.backName ? `${escapeHtml(opts.backName)}(으)로 돌아가기` : '돌아가기';
  const backHtml = opts.backId
    ? `<button type="button" class="detail-back-btn" title="${backTitle}" aria-label="${backTitle}"><svg viewBox="0 0 12 8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.2 4H10.8M4.8 .9 1.2 4 4.8 7.1"/></svg></button>`
    : '';
  // 제목 줄에는 생약명(한자)까지만 두고, 그 아래 둘째 줄에는 원문에서 생약명 아래에 나오는 이름(식물명)을, 셋째 줄에는 이명 등 나머지를 쉼표로 이어 보인다.
  //  - 약전(KP) 원문: 생약명 바로 아래 줄(영문명이 있으면 영문명) 다음에 라틴명, 이명이 온다.
  //  - 생약규격집(KHP) 원문: 생약명(과 한자) 아래 둘째 줄(라틴명) 다음에 영문명, 이명이 온다.
  const en = item.english_name || '', la = item.latin_name || '';
  const [nameTop, nameNext] = item.source_tag === 'KP' ? [en || la, en ? la : ''] : [la || en, la ? en : ''];
  const nameTopHtml = escapeHtml(nameTop);
  const nameRestHtml = [escapeHtml(nameNext), item.synonym_html || escapeHtml(item.synonym_name || '')]
    .map(x => x.replace(/[,\s]+$/, '')).filter(Boolean).join(', ');  // 이명 끝에 남은 쉼표("Strychni Semen,")는 뗀다
  detailBox.innerHTML = `
    <div class="detail-header">
      <div class="detail-title-row">
        <div class="detail-name-line">
          ${backHtml}
          <h2>${escapeHtml(item.name_primary || item.korean_name)}${sourceBadge(item.source_tag, item.part)}${flagBadge(item.flag)}</h2>
          ${item.orig ? `<a class="detail-orig-btn" href="/api/herb_orig/${item.id}?v=${item.orig}#page=1" target="_blank" rel="noopener" title="공정서 원문 PDF에서 이 부분만 보기">원문</a>` : ''}
          <span class="detail-name-gap" aria-hidden="true"></span>
          <div class="detail-zoom" role="group" aria-label="글자 크기">
            <button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button>
            <span class="detail-zoom-pct" aria-live="polite">100%</span>
            <button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button>
          </div>
        </div>
        <div class="detail-title-actions">
          ${linkButtonHtml('사진정보', item.photo_links, '국가생약정보 사진(왼쪽)과 관능검사해설서 사진(오른쪽) 보기')}
          ${linkButtonHtml('적응증', item.indication_links, '국가생약정보의 채취 및 가공, 적응증(효능/효과), 용법용량, 저장 보기')}
          ${linkButtonHtml('확인시험사례', item.exam_case_links)}
          ${linkButtonHtml('HPTLC', item.hptlc_links)}
          ${linkButtonHtml('HPLC', item.hplc_links)}
          ${linkButtonHtml('성분정보', item.ingredient_links)}
          ${item.gene_case ? '<button type="button" class="link-btn link-btn-long gene-case-btn" title="유전자 기원 감별 정보자료집의 해당 생약 사례 보기">유전자감별사례</button>' : ''}
          ${linkButtonHtml('생약감별자료집', item.dscrm_links)}
          ${linkButtonHtml('표본정보', item.specimen_links)}
          ${linkButtonHtml('품질표준화연구', item.crshm_links)}
        </div>
      </div>
      <p class="en">${nameTopHtml}</p>
      <p class="latin">${nameRestHtml}</p>
    </div>
    ${definitionHtml ? `<div class="definition">${definitionHtml}</div>` : ''}
    ${sectionsHtml}
  `;
  refreshDetailZoomUi();
  detailBox.querySelectorAll('.link-menu > .link-btn').forEach(btn => {
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const menu = btn.parentElement;
      const willOpen = !menu.classList.contains('open');
      closeLinkMenus();
      if (willOpen) {
        menu.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });
  // "유전자감별사례": 유전자 기원 감별 정보자료집 4장 품목별 감별사례 중 이 생약
  // 구간만 오른쪽 화면에 PDF로 보여 준다(관능검사 사례집과 같은 방식).
  const geneBtn = detailBox.querySelector('.gene-case-btn');
  if (geneBtn) {
    geneBtn.addEventListener('click', () => showSensoryDetail({
      ...item.gene_case,
      korean_name: `${item.name_only} - 유전자 기원 감별 사례`,
    }));
  }
  _showDetailBox();
  if (typeof famRefreshCurrent === 'function') famRefreshCurrent();
  // 본문 검색으로 연 경우: 설명창 본문에서도 검색어를 노란색으로 칠하고, 처음 나오는 곳으로 가서 보여 준다
  if (opts.hl) {
    const first = highlightIn(detailBox, opts.hl);
    if (first) setTimeout(() => first.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  }
}

// 설명창 본문(항목 이름 줄·버튼 제외)에서 검색어를 찾아 <mark> 로 칠한다(공백이 달라도 찾는다, 대소문자 무시). 처음 칠한 곳(<mark>)을 돌려준다. 2글자 미만이면 칠하지 않는다.
function highlightIn(root, query) {
  const chars = [...query].filter(c => !/[\s·ㆍ・․•]/.test(c));  // 공백·가운뎃점은 검색어에서 빼고, 본문에서는 글자 사이에 있어도 찾는다
  if (chars.length < 2) return null;
  const rx = new RegExp(chars.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s·ㆍ・․•]*'), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      const el = n.parentElement;
      if (!el || el.closest('.section-header, .detail-header, button, script, style')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let first = null, firstAny = null;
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
      firstAny = firstAny || mark;
      if (!first && !mark.closest('.nd-toc-link')) first = mark;  // (목차 줄에 나온 것은 처음 자리로 치지 않는다: 본문에서 처음 나오는 곳이 가운데에 오게)
      last = m.index + m[0].length;
    }
    if (frag) {
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  });
  return first || firstAny;
}

// 국가생약정보(nifds.go.kr)의 해당 생약 페이지를 새 창으로 여는 버튼("사진정보",
// "HPTLC"). 그 사이트는 다른 사이트 화면 안에 끼워 넣는 것(iframe)을 막고 있어
// 새 창으로 연다. "사진정보"는 생약 상세 페이지이고, 그 안의 "사진정보" 탭은
// 주소만으로는 바로 열리지 않아서(탭 전환이 페이지 안 클릭으로만 동작) 열린
// 페이지에서 그 탭을 한 번 눌러야 한다. "HPTLC"는 해당 생약의 HPTLC 조회
// 페이지가 바로 열린다. 기원종이 여러 개인 생약은 기원종마다 페이지가 따로 있어,
// 버튼을 누르면 기원종을 고르는 목록을 보여준다.
function linkButtonHtml(label, links, title = '국가생약정보 사이트에서 열기') {
  if (!links || !links.length) return '';
  const attrs = 'target="_blank" rel="noopener noreferrer"';
  const long = label.length >= 7 ? ' link-btn-long' : '';  // 모바일에서 글자 크기를 키우지 않는 7글자 라벨
  if (links.length === 1) {
    return `<a class="link-btn${long}" href="${escapeHtml(links[0].url)}" ${attrs} title="${escapeHtml(title)}">${escapeHtml(label)}</a>`;
  }
  // 기원종 이름이 비었거나("-" 포함) 같은 이름이 여러 번 나오면 번호를 붙여 구분한다.
  const names = links.map((l, i) => (l.origin && l.origin !== '-' ? l.origin : `기원종 ${i + 1}`));
  const items = links.map((l, i) => {
    const dup = names.filter(n => n === names[i]).length > 1;
    return `<a href="${escapeHtml(l.url)}" ${attrs}>${escapeHtml(dup ? `${names[i]} (${i + 1})` : names[i])}</a>`;
  }).join('');
  return `
    <div class="link-menu">
      <button type="button" class="link-btn${long}" aria-haspopup="true" aria-expanded="false" title="기원종을 고르면 국가생약정보 사이트가 열립니다">${escapeHtml(label)} ▾</button>
      <div class="link-menu-list">${items}</div>
    </div>
  `;
}

function closeLinkMenus() {
  document.querySelectorAll('.link-menu.open').forEach(m => {
    m.classList.remove('open');
    m.querySelector('.link-btn').setAttribute('aria-expanded', 'false');
  });
}

document.addEventListener('click', closeLinkMenus);

// 검색어가 처음 나오는 자리(item.geo: 쪽 위에서 글줄 가운데까지 pt, 쪽 너비·높이 pt)가 PDF 보기 창의 가운데에 오도록 열 위치를 계산한다.
// PDF 열기 변수 "#page=쪽&zoom=배율(%),왼쪽,위쪽"을 쓴다(이 보기 창에서는 위쪽 값이 쪽 위에서 창 맨 위까지의 pt 로 먹는 것을 재서 맞췄다).
// 배율은 쪽 너비가 창에 맞는 크기(썸네일 칸이 열린 넓은 창이면 그 폭을 뺀다)로 어림해 글자가 읽을 만하게 하고,
// 도구 막대와 쪽 위 여백으로 가려지는 높이(약 175px)는 재서 얻은 어림값이다.
function pdfCenterHash(page, geo, frame, fixedZoom) {
  const w = frame.clientWidth, h = frame.clientHeight;
  if (!geo || !geo.ph || !w || !h) return `#page=${page || 1}`;
  const sidebar = w > 700 ? 175 : 0;
  // fixedZoom(고시예규 PDF: 100)이 있으면 그 배율로 열고, 없으면 쪽 너비가 창에 맞는 배율로 어림한다
  const perPt = fixedZoom ? fixedZoom / 100 * 1.3333 : Math.max(40, w - sidebar - 15) / geo.pw;  // 1pt 가 차지하는 화면 px
  const zoom = fixedZoom || Math.min(160, Math.max(40, Math.round(perPt / 1.3333 * 100)));  // 100% = 1pt 당 약 1.333px
  const top = Math.max(0, geo.y - Math.max(0, h / 2 - 175) / perPt);  // 쪽 위에서 창 맨 위까지(pt)
  return `#page=${page || 1}&zoom=${zoom},0,${Math.round(top)}`;
}

function showSensoryDetail(item, opts = {}) {
  // 아이폰·아이패드 같은 터치 기기: 사파리는 iframe 안의 PDF를 첫 쪽만 보여 주므로, 오른쪽 설명 화면은 건드리지 않고 같은 탭에서
  // 바로 사파리의 PDF 보기로 넘어간다. 화면 상태(기록)도 바꾸지 않아서, 사파리 뒤로 가기로 돌아오면 넘어가기 전 설명 화면 그대로다.
  // 새 창(window.open)은 목록을 누른 뒤 내용을 받아 오는 사이에 사용자 동작으로 인정되지 않아 막힐 수 있어 같은 탭에서 이동한다.
  // 뒤로 가기·새로고침으로 화면을 복원하는 중(navRestoring)에는 이동하지 않는다.
  if (!navRestoring && window.matchMedia('(pointer: coarse), (hover: none)').matches) {
    setShownKey(prevShownKey);  // 목록의 선택 표시도 설명 화면에 남아 있는 항목 그대로 둔다
    const pdfUrl = item.pdf_url ? `${item.pdf_url}#page=${item.page || 1}` : `/api/sensory_pdf?file=${encodeURIComponent(item.source_file)}&start=${item.page_start}&end=${item.page_end}#page=1`;
    showPdfLoading();
    location.href = pdfUrl;
    return;
  }
  navSet(
    {
      view: {
        type: 'pdf',
        key: shownKey,
        item: {
          source_file: item.source_file,
          page_start: item.page_start,
          page_end: item.page_end,
          korean_name: item.korean_name,
          pdf_url: item.pdf_url || '',
          page: item.page || 0,
          geo: item.geo || null,
        },
      },
    },
    opts.replace ? 'replace' : 'push',
  );
  // 끝에 붙인 "#page=1"은 PDF 뷰어 공통 오픈 파라미터로, 브라우저 내장
  // 뷰어가 같은 PDF를 이전에 열었을 때의 스크롤 위치를 기억해뒀다가
  // 복원하는 것을 막고 항상 문서 맨 위(1쪽)부터 보이게 한다.
  // 고시예규 PDF(/api/notice_pdf)는 설명창에 배율 100%로 연다(그 밖의 PDF 는 뷰어 기본 배율 그대로)
  const noticeZoom = (item.pdf_url || '').startsWith('/api/notice_pdf') ? 100 : 0;
  const pdfUrl = item.pdf_url ? `${item.pdf_url}#page=${item.page || 1}${noticeZoom ? `&zoom=${noticeZoom}` : ''}` : `/api/sensory_pdf?file=${encodeURIComponent(item.source_file)}&start=${item.page_start}&end=${item.page_end}#page=1`;
  // 생약 내용(.detail) 쪽에서 좌우 모서리 드래그로 width/max-width/margin에
  // 인라인 스타일이 남아있을 수 있다. 관능검사해설서 화면은 원래부터 항상
  // 전체 폭을 꽉 채우는 고정 레이아웃(.sensory-mode)이라 그 설정과
  // 무관해야 하므로, 전환할 때마다 인라인 스타일을 지워 원래 설정대로
  // 돌아가게 한다.
  detailBox.style.width = '';
  detailBox.style.maxWidth = '';
  detailBox.style.marginLeft = '';
  detailBox.style.marginRight = '';
  detailBox.classList.add('sensory-mode');
  // 검색어 위치(item.geo)를 알면, 창 크기를 잰 뒤에 열 위치를 계산해 src 를 정한다(검색어가 창 가운데에 오게). 모르면 그냥 그 쪽 맨 위부터.
  detailBox.innerHTML = `
    <a class="pdf-open-link" href="${pdfUrl}" target="_blank" rel="noopener">PDF 새 창으로 열기</a>
    <iframe class="sensory-frame"${item.geo ? '' : ` src="${pdfUrl}"`} title="${escapeHtml(item.korean_name)} 원본 페이지"></iframe>
  `;
  _showDetailBox();
  if (item.geo && item.pdf_url) {
    const frame = detailBox.querySelector('.sensory-frame');
    frame.src = item.pdf_url + pdfCenterHash(item.page, item.geo, frame, noticeZoom);
  }
}

// 터치 기기에서 PDF 로 넘어가는 동안(서버가 해당 쪽을 잘라 보내는 데 시간이 걸린다) 보여 주는 "여는 중" 안내.
// 사파리 뒤로 가기로 돌아오면(페이지 캐시 복원) 지운다.
function showPdfLoading() {
  let box = document.getElementById('pdfLoading');
  if (!box) {
    box = document.createElement('div');
    box.id = 'pdfLoading';
    box.className = 'pdf-loading';
    box.setAttribute('role', 'status');
    box.textContent = 'PDF를 여는 중입니다…';
    document.body.appendChild(box);
  }
  box.hidden = false;
}
window.addEventListener('pageshow', () => {
  const box = document.getElementById('pdfLoading');
  if (box) box.hidden = true;
});

function _showDetailBox() {
  detailBox.classList.add('show');
  detailPlaceholder.classList.add('hide');
  if (window.matchMedia('(max-width: 860px)').matches) {
    // 모바일(세로 배치)에서는 내용이 검색칸/목록 아래에 있으므로 내용이 시작되는 곳으로 스크롤한다
    document.getElementById('detailWrap').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  positionDetailResizer();
}

// html 인자는 이미 이스케이프(및 <sub>/<table> 표시 처리)까지 끝난 문자열이어야 한다.
function linkifyRef(html, refId) {
  const m = html.match(/([「｢])([^」｣]+)([」｣])/);
  if (!m) return html;
  const before = html.slice(0, m.index);
  const [full, openBracket, name, closeBracket] = m;
  const after = html.slice(m.index + full.length);
  return `${before}${openBracket}<a href="#" class="ref-link" data-id="${refId}">${name}</a>${closeBracket}${after}`;
}

// 확인시험/정량법의 「생약명」: 서버가 문장 안의 「 」 중 실제 품목 이름과 일치하는 것을
// refs({이름: id})로 내려 주면, 그 이름마다 링크를 걸어 누르면 그 생약을 보여 준다.
function linkifyRefs(html, refs) {
  if (!refs) return html;
  return html.replace(/([「｢])([^」｣<]+)([」｣])/g, (m, open, name, close) => {
    const id = refs[name.trim()];
    return id === undefined ? m : `${open}<a href="#" class="ref-link" data-id="${id}">${name}</a>${close}`;
  });
}

function renderSectionBody(sec) {
  let html = sec.html !== undefined ? sec.html : escapeHtml(sec.text);
  html = linkifyRefs(html, sec.refs);
  if (sec.label === '제법') html = pojeLinkify(html, currentPoje, true);  // 제법의 포제법 용어("자법(煮法)")
  return (sec.ref_id !== undefined && sec.ref_id !== null) ? linkifyRef(html, sec.ref_id) : html;
}

// 이 항목 맨 앞 이름이 "이물"(그 밖의 이물 포함)인가: 최상단 "1) 이물" 아래 하위 항목(예: "다) 그 밖의 이물")에는 링크를 걸지 않으려고, 하위 항목이 위쪽에 이물 항목이 있는지 알아본다
const isIbmulItem = (it) => TM_IBMUL_RE.test((it.bold !== undefined ? it.bold : it.text) || '');

// ibmulAbove: 이 항목의 윗 계층에 이미 "이물" 항목(링크가 걸리는)이 있는가. 있으면 이 항목의 "이물"에는 링크를 걸지 않는다
function renderItemText(it, depth = 0, ibmulAbove = false) {
  const refId = (it.ref_id !== undefined && it.ref_id !== null) ? it.ref_id : null;
  const purity = renderSectionLabel === '순도시험';
  if (it.bold !== undefined) {
    const boldHtml = linkifyRefs(it.bold_html !== undefined ? it.bold_html : escapeHtml(it.bold), it.refs);
    const restHtml = linkifyRefs(it.rest_html !== undefined ? it.rest_html : escapeHtml(it.rest), it.refs);
    let boldInner = it.bold ? (refId ? linkifyRef(boldHtml, refId) : boldHtml) : '';
    let afterBold = '';
    let atEnd = '';
    if (purity && it.bold) {
      const name = it.bold.trim().replace(/\s*[:：]$/, '');
      // "생약시험법" 버튼은 최상위 항목(1) 중금속)에만 붙인다. 그 아래 하위 항목(나) 중금속)에는 붙이지 않는다.
      if (depth === 0 && name === '곰팡이독소') {
        afterBold = tmButton('mycotoxin');
      } else if (depth === 0 && name === '중금속') {
        afterBold = tmButton('heavy');
      } else if (depth === 0 && name === '잔류농약') {
        afterBold = tmButton('pesticide');
      } else if (depth === 0 && name === '이산화황') {
        afterBold = tmButton('so2');
      } else if (!['곰팡이독소', '중금속', '잔류농약', '이산화황'].includes(name)) {
        if (!ibmulAbove) boldInner = tmLinkIbmul(boldInner);
      }
    }
    const boldPart = it.bold ? `<strong>${boldInner}</strong>` : '';
    const restPart = it.rest ? ` ${refId ? linkifyRef(restHtml, refId) : restHtml}` : '';
    return `${boldPart}${afterBold}${restPart}${atEnd}`;
  }
  let textHtml = linkifyRefs(it.text_html !== undefined ? it.text_html : escapeHtml(it.text), it.refs);
  if (purity && !ibmulAbove) textHtml = tmLinkIbmul(textHtml);
  return refId ? linkifyRef(textHtml, refId) : textHtml;
}

function renderItemList(items, depth = 0, ibmulAbove = false) {
  const lis = items.map(it => `
    <li>
      ${it.marker ? `<span class="item-marker">${it.marker_html !== undefined ? it.marker_html : escapeHtml(it.marker)}</span>` : ''}
      <span class="item-text">${renderItemText(it, depth, ibmulAbove)}</span>
      ${it.children && it.children.length ? renderItemList(it.children, depth + 1, ibmulAbove || isIbmulItem(it)) : ''}
    </li>
  `).join('');
  return `<ol class="item-list">${lis}</ol>`;
}

// 포제법 용어 색인(/api/poje: {doc: 포제법 문서 항목 id, terms: {한자 이름: {anchor, name, html}}})을 한 번만 받는다.
let pojeCache = null;
function getPoje() {
  if (!pojeCache) {
    pojeCache = fetch('/api/poje').then(r => (r.ok ? r.json() : null)).catch(() => null);
    pojeCache.then(p => { if (!p) pojeCache = null; });
  }
  return pojeCache;
}
async function pojePopupInfo(hanja) {
  const p = await getPoje();
  const t = p && p.terms[hanja];
  return t && { cat: '생약규격집 > 포제법', title: t.name, html: t.html };
}
// 기원 문장의 포제법 용어("포제법의 밀자법(蜜炙法)에 따라", "자법(煮法) 또는 증법(蒸法)")를 링크로 바꾼다. 포제법 문서에 없는 용어는 그대로 둔다.
const POJE_TERM_RE = /[가-힣]+법\([一-鿿]+法\)/;
let currentPoje = null;  // 지금 그리는 생약 화면에서 쓸 포제법 용어 색인(없으면 null)
// inContext: 제법 항목처럼 포제법 얘기인 줄 이미 아는 글이면 true("포제법"이라는 말이 글에 없어도 링크를 건다)
function pojeLinkify(html, poje, inContext) {
  if (!poje || (!inContext && !html.includes('포제법'))) return html;
  return html.replace(/([가-힣]+법\(([一-鿿]+)法\))/g, (m, whole, hanja) => (poje.terms[hanja]
    ? `<a href="#" class="pj-link" data-pj="${hanja}" title="포제법 항목으로 이동">${whole}</a>` : m));
}
// 포제법 문서를 열고 그 용어의 항목으로 간다(원래 보던 생약으로 '← 돌아가기' 가 된다)
async function openPojeTerm(hanja) {
  const poje = await getPoje();
  const t = poje && poje.terms[hanja];
  if (!t) return;
  await showDetail(poje.doc, undefined, { backId: Number(detailBox.dataset.itemId) || undefined, backName: detailBox.dataset.itemName });
  const el = document.getElementById(t.anchor);
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('pj-flash');
  setTimeout(() => el.classList.remove('pj-flash'), 2200);
}

// 기원 문장의 "콩과 Leguminosae"에서 한글 과 이름("콩과")을 누를 수 있는 링크로 바꾼다(서버의 FAMILY_RE 와 같은 규칙).
function familyLinkify(html) {
  return html.replace(/([가-힣]+과)(\s+[A-Z][a-z]+(?:aceae|idae|ae))/g,
    (m, fam, latin) => `<span class="fam-link" role="button" tabindex="0" data-fam="${fam}" title="같은 과 생약 목록 보기">${fam}</span>${latin}`);
}

function renderName(it) {
  const primary = it.name_primary || it.korean_name;
  const synonym = it.synonym_name || '';
  // 이명에 화학식("Na2SO4․10H2O")이 있으면 서버가 아래첨자를 적용해 둔 synonym_html 을 쓴다.
  const synonymHtml = it.synonym_html || escapeHtml(synonym);
  return `${escapeHtml(primary)}${synonym ? ` <span class="synonym">${synonymHtml}</span>` : ''}`;
}

function sourceBadge(tag, part) {
  if (!tag) return '';
  return `<span class="source-badge">${escapeHtml(tag)}</span>` + (part ? `<span class="source-part">${escapeHtml(part)}</span>` : '');
}

// 식약공용/독성주의 표시(식약공용독성주의.xlsx 기준, 서버가 flag 로 내려 준다).
function flagBadge(flag) {
  if (flag === '식약공용') return '<span class="flag-badge flag-common">식약공용</span>';
  if (flag === '독성주의') return '<span class="flag-badge flag-toxic">독성주의</span>';
  return '';
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ---- 생약시험법 항목 보기 ----
// "생약시험법" 버튼과 이물/곰팡이독소 링크를 누르면 해당 항목을 창으로 띄운다.
// 항목 내용은 처음 쓸 때 서버에서 한 번만 받아 와 보관한다.
const tmCache = new Map();
const tmModal = document.getElementById('tmModal');
const tmTitle = document.getElementById('tmTitle');
const tmBody = document.getElementById('tmBody');

async function loadTestMethod(key) {
  if (!tmCache.has(key)) {
    try {
      const res = await fetch('/api/test_method/' + encodeURIComponent(key));
      if (!res.ok) return null;
      tmCache.set(key, await res.json());
    } catch (err) {
      return null;
    }
  }
  return tmCache.get(key);
}

function tmFullTitle(key, data) {
  const parent = TM_PARENT[key];
  return ['생약시험법', parent, data.title].filter(Boolean).join(' › ');
}

async function openTestMethod(key) {
  const data = await loadTestMethod(key);
  if (!data) return;
  tmTitle.textContent = tmFullTitle(key, data);
  tmBody.innerHTML = `<div class="tm-content">${data.html}</div>`;  // 내용 래퍼: 끝에서 더 쓸 때 출렁이는 효과를 이 래퍼에 준다
  tmBody.scrollTop = 0;
  tmSetPull(0, false);
  setTmOffset(0, 0);  // 지난번에 옮겼더라도 열 때는 가운데에서 시작
  tmModal.hidden = false;
  document.documentElement.classList.add('tm-open');
}

function closeTestMethod() {
  tmModal.hidden = true;
  tmBody.innerHTML = '';
  document.documentElement.classList.remove('tm-open');
}

// 모바일: 생약시험법 창 안쪽에서만 스크롤되게 한다. 창 바깥이나 제목줄을 문지르는 터치, 그리고 창 내용이
// 맨 위/맨 아래에 닿은 뒤에도 계속 미는 터치는 막아서 뒤 화면으로 스크롤이 넘어가지 않게 한다.
// 스크롤이 끝(맨 위/맨 아래)에 닿은 뒤에도 계속 쓸면 내용이 손가락을 따라 조금(저항을 받으며) 밀려났다가,
// 손을 떼면 출렁이며 제자리로 돌아온다(고무줄 효과).
let tmTouch = { x: 0, y: 0 };
let tmRaw = 0;  // 끝에서 더 민 손가락 이동량 합(위로 끌려가면 음수, 아래로 끌려가면 양수). 화면에는 저항을 적용한 값으로 보인다.
const TM_PULL_MAX = 70;  // 내용이 밀려나는 최대 거리(px)

function tmSetPull(px, animate) {
  const c = tmBody.firstElementChild;
  tmRaw = px === 0 ? 0 : tmRaw;
  if (!c) return;
  c.style.transition = animate ? 'transform 0.45s cubic-bezier(0.25, 1.5, 0.5, 1)' : 'none';  // 1보다 큰 값으로 살짝 지나쳤다 돌아온다
  c.style.transform = px ? `translateY(${px.toFixed(1)}px)` : '';
}

function tmPullShown(raw) {
  return Math.sign(raw) * TM_PULL_MAX * (1 - Math.exp(-Math.abs(raw) / (TM_PULL_MAX * 1.6)));
}

tmModal.addEventListener('touchstart', (ev) => {
  if (ev.touches.length !== 1) return;
  tmTouch = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
  tmRaw = 0;
  tmSetPull(0, false);
}, { passive: true });
tmModal.addEventListener('touchmove', (ev) => {
  if (ev.touches.length !== 1) return;
  const t = ev.touches[0];
  const dx = t.clientX - tmTouch.x, dy = t.clientY - tmTouch.y;
  tmTouch = { x: t.clientX, y: t.clientY };
  if (!ev.target.closest('#tmBody')) { ev.preventDefault(); return; }
  if (tmRaw === 0 && Math.abs(dy) <= Math.abs(dx)) return;  // 표를 옆으로 미는 터치는 그대로 둔다
  const atTop = tmBody.scrollTop <= 0;
  const atBottom = tmBody.scrollTop + tmBody.clientHeight >= tmBody.scrollHeight - 1;
  if (tmRaw !== 0) {
    // 이미 끝에서 밀려난 상태: 손가락을 되돌리면 같이 되돌아오고, 제자리에 오면 그때부터 평소처럼 스크롤된다
    ev.preventDefault();
    const next = tmRaw + dy;
    tmRaw = (tmRaw > 0 && next <= 0) || (tmRaw < 0 && next >= 0) ? 0 : next;
    tmSetPull(tmPullShown(tmRaw), false);
  } else if ((dy > 0 && atTop) || (dy < 0 && atBottom)) {
    ev.preventDefault();
    tmRaw = dy;
    tmSetPull(tmPullShown(tmRaw), false);
  }
}, { passive: false });
['touchend', 'touchcancel'].forEach(type => {
  tmModal.addEventListener(type, () => {
    if (tmRaw !== 0 || (tmBody.firstElementChild && tmBody.firstElementChild.style.transform)) {
      tmRaw = 0;
      tmSetPull(0, true);
    }
  }, { passive: true });
});

// 제목줄을 마우스(또는 터치)로 끌어 창을 옮긴다. 창 위치는 transform 으로 옮기고, 창이 화면
// 밖으로 완전히 나가 제목줄을 잡을 수 없게 되지 않도록 화면 안에 가둔다. 새로 열 때마다
// 가운데로 되돌린다.
const tmDialog = tmModal.querySelector('.tm-dialog');
const tmDialogHead = tmModal.querySelector('.tm-dialog-head');
let tmOffset = { x: 0, y: 0 };
let tmDrag = null;

function setTmOffset(x, y) {
  tmOffset = { x, y };
  tmDialog.style.transform = `translate(${x}px, ${y}px)`;
}

tmDialogHead.addEventListener('pointerdown', (ev) => {
  if (ev.target.closest('button') || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
  const r = tmDialog.getBoundingClientRect();
  tmDrag = {
    startX: ev.clientX, startY: ev.clientY, baseX: tmOffset.x, baseY: tmOffset.y,
    // 창이 움직일 수 있는 범위: 창의 일부(40px)와 제목줄이 항상 화면 안에 남도록
    minDx: -(r.left + r.width) + 40, maxDx: window.innerWidth - r.left - 40,
    minDy: -r.top, maxDy: window.innerHeight - r.top - 40,
  };
  tmDialogHead.setPointerCapture(ev.pointerId);
  ev.preventDefault();
});
tmDialogHead.addEventListener('pointermove', (ev) => {
  if (!tmDrag) return;
  const dx = Math.min(Math.max(ev.clientX - tmDrag.startX, tmDrag.minDx), tmDrag.maxDx);
  const dy = Math.min(Math.max(ev.clientY - tmDrag.startY, tmDrag.minDy), tmDrag.maxDy);
  setTmOffset(tmDrag.baseX + dx, tmDrag.baseY + dy);
});
['pointerup', 'pointercancel'].forEach(type => {
  tmDialogHead.addEventListener(type, () => { tmDrag = null; });
});


detailBox.addEventListener('click', (ev) => {
  const opener = ev.target.closest('.tm-btn, .tm-link');
  if (opener) {
    ev.preventDefault();
    openTestMethod(opener.dataset.tm);
  }
});
// 닫기 버튼(×)이나 Esc 로 닫힌다. 창 바깥을 눌러도 닫히지 않는다.
document.getElementById('tmClose').addEventListener('click', closeTestMethod);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !tmModal.hidden) closeTestMethod();
});

// ---- 같은 과 생약 목록 ----
// 기원 문장의 과 이름(예: "콩과")을 누르면 같은 과에 속한 공정서 생약 이름 목록이 팝업으로 뜬다. 목록에서 이름을 누르면 그 생약의
// 설명창으로 이동하고, 이동한 설명창에는 생약명 앞에 '돌아가기' 화살표가 붙어 지금 보던 생약으로 돌아올 수 있다.
const famModal = document.getElementById('famModal');
const famTitle = document.getElementById('famTitle');
const famMenu = document.getElementById('famMenu');
const famBody = document.getElementById('famBody');
let famFamilies = [];   // 고를 수 있는 전체 과 [[과 이름, 생약 수], ...]
let famCurName = '';    // 지금 목록에 나온 과

// 제목줄을 누르면 제목줄 바로 아래에 전체 과 목록이 펼쳐지고, 하나를 고르면 그 과의 생약 목록으로 바뀐다.
function openFamMenu() {
  famMenu.style.top = famDialogHead.offsetHeight + 'px';
  famMenu.hidden = false;
  famTitle.setAttribute('aria-expanded', 'true');
  const sel = famMenu.querySelector('.selected');
  if (sel) famMenu.scrollTop = Math.max(0, sel.offsetTop - famMenu.clientHeight / 2 + sel.offsetHeight / 2);  // 지금 과가 가운데쯤 보이게
}
function closeFamMenu() {
  famMenu.hidden = true;
  famTitle.setAttribute('aria-expanded', 'false');
}

// 처음 열릴 때 팝업을 눌린 과 이름(anchor) 오른쪽에, 제목줄 세로 가운데를 과 이름 높이에 맞춰 놓는다. 오른쪽에 자리가 없으면 왼쪽에,
// 양쪽 다 없으면(좁은 화면) 화면 안으로 가둔다. 아래로 넘치면 팝업 높이를 줄여(목록은 안에서 스크롤) 제목줄 높이를 유지하되,
// 너무 아래라서 목록이 240px 도 안 남으면 그만큼만 위로 올린다. 이후 과를 바꿔도 이 자리는 마우스로 옮기기 전까지 그대로다.
function placeFamilyNear(anchor) {
  setFamOffset(0, 0);
  famDialog.style.maxHeight = '';
  if (!anchor || !anchor.isConnected) return;
  const a = anchor.getClientRects()[0];
  if (!a) return;
  const r0 = famDialog.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight, gap = 8, m = 8, minH = 240;
  let left = a.right + gap;
  if (left + r0.width > vw - m) {
    const l2 = a.left - gap - r0.width;
    left = l2 >= m ? l2 : Math.max(m, vw - m - r0.width);
  }
  let top = a.top + a.height / 2 - famDialogHead.offsetHeight / 2;
  top = Math.max(m, Math.min(top, vh - m - minH));
  famDialog.style.maxHeight = (vh - m - top) + 'px';
  setFamOffset(left - r0.left, top - r0.top);
}

async function openFamily(name, anchor) {
  let data;
  try {
    const res = await fetch('/api/family/' + encodeURIComponent(name));
    if (!res.ok) return;
    data = await res.json();
  } catch (err) {
    return;
  }
  const cur = Number(detailBox.dataset.itemId) || 0;
  // 제목줄: 지금 과를 "173. 콩과 생약 (29)"로 보여 주고, 누르면 펼쳐지는 과 목록(순번 + 과 이름 + 생약 수)을 채운다
  famFamilies = data.families || [[name, data.items.length]];
  famCurName = name;
  const fi = famFamilies.findIndex(([f]) => f === name);
  famTitle.textContent = `${fi + 1}. ${name} 생약 (${data.items.length})`;
  famMenu.innerHTML = famFamilies.map(([f, n], i) =>
    `<button type="button" class="fam-menu-item${f === name ? ' selected' : ''}" role="option" aria-selected="${f === name}" data-fam="${escapeHtml(f)}"><span class="fam-menu-no">${i + 1}.</span>${escapeHtml(f)} 생약 (${n})</button>`).join('');
  closeFamMenu();
  famBody.innerHTML = data.items.length
    ? `<ul class="fam-list">${data.items.map((it, i) =>
        `<li><button type="button" class="fam-item${it.id === cur ? ' current' : ''}" data-id="${it.id}"><span class="fam-no" style="min-width:${String(data.items.length).length + 1}ch">${i + 1}.</span>${renderName(it)}${sourceBadge(it.source_tag, it.part)}${flagBadge(it.flag)}</button></li>`
      ).join('')}</ul>`
    : '<p class="fam-empty">같은 과의 생약이 없습니다.</p>';
  famBody.scrollTop = 0;
  const fresh = famModal.hidden;
  famModal.hidden = false;
  if (fresh) placeFamilyNear(anchor);  // 새로 열 때만 자리를 잡는다(고정되어 이미 떠 있던 팝업은 옮겨 둔 자리 그대로)
  setFamPinned(famPinned);  // 뒤 화면 고정(fam-open) 여부를 고정 상태에 맞춘다
  // 지금 보고 있는 생약이 목록 아래쪽이면 보이게 한다. scrollIntoView 는 바깥 화면까지 움직여 제목줄이 밀릴 수 있어서
  // 목록(famBody) 안에서만 직접 스크롤한다.
  const curBtn = famBody.querySelector('.fam-item.current');
  if (curBtn) {
    const off = curBtn.getBoundingClientRect().top - famBody.getBoundingClientRect().top;
    famBody.scrollTop = Math.max(0, off - famBody.clientHeight / 2 + curBtn.offsetHeight / 2);
  }
}

function closeFamily() {
  closeFamMenu();
  famModal.hidden = true;
  famBody.innerHTML = '';
  setFamPinned(false);  // 닫으면 고정도 풀린다(다음에 열 때는 고정 안 된 상태)
  document.documentElement.classList.remove('fam-open');
}

// 핀(고정): 고정하면 팝업 바깥을 누르거나 목록에서 생약을 골라 설명창이 바뀌어도 팝업이 닫히지 않고, 팝업 바깥 화면도 그대로
// 쓸 수 있다(바깥 덮개가 입력을 막지 않는다). ×나 Esc 로는 닫힌다.
let famPinned = false;
const famPinBtn = document.getElementById('famPin');
function setFamPinned(on) {
  famPinned = on;
  famModal.classList.toggle('pinned', on);
  famPinBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  famPinBtn.setAttribute('aria-label', on ? '고정 풀기' : '고정');
  // 터치 화면에서 뒤 화면을 고정하는 것은 고정이 아닐 때, 팝업이 열려 있는 동안만이다
  document.documentElement.classList.toggle('fam-open', !on && !famModal.hidden);
}

// 설명창이 바뀌면(목록에서 골랐거나 다른 방법으로 열었을 때) 목록에서 지금 보고 있는 생약 표시를 옮긴다
function famRefreshCurrent() {
  if (famModal.hidden) return;
  const cur = Number(detailBox.dataset.itemId) || 0;
  famBody.querySelectorAll('.fam-item').forEach(b => b.classList.toggle('current', Number(b.dataset.id) === cur));
}

famBody.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('.fam-item');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const curId = Number(detailBox.dataset.itemId) || 0;
  const curName = detailBox.dataset.itemName || '';
  if (!famPinned) closeFamily();
  if (id === curId) return;  // 지금 보고 있는 생약이면 (고정이 아닐 때) 팝업만 닫는다
  await showDetail(id, undefined, curId ? { backId: curId, backName: curName } : undefined);
  famRefreshCurrent();
});
// 제목줄을 잡고 끌면 팝업을 옮긴다(생약시험법 창과 같은 방식: 제목줄이 화면 밖으로 나가지 않게 가둔다).
const famDialog = famModal.querySelector('.fam-dialog');
const famDialogHead = famModal.querySelector('.fam-dialog-head');
let famOffset = { x: 0, y: 0 };
let famDrag = null;
function setFamOffset(x, y) {
  famOffset = { x, y };
  famDialog.style.transform = x || y ? `translate(${x}px, ${y}px)` : '';
}
famDialogHead.addEventListener('pointerdown', (ev) => {
  if (ev.target.closest('button, select') || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
  const r = famDialog.getBoundingClientRect();
  famDrag = {
    startX: ev.clientX, startY: ev.clientY, baseX: famOffset.x, baseY: famOffset.y,
    minDx: -(r.left + r.width) + 40, maxDx: window.innerWidth - r.left - 40,
    minDy: -r.top, maxDy: window.innerHeight - r.top - 40,
  };
  famDialogHead.setPointerCapture(ev.pointerId);
  ev.preventDefault();
});
famDialogHead.addEventListener('pointermove', (ev) => {
  if (!famDrag) return;
  const dx = Math.min(Math.max(ev.clientX - famDrag.startX, famDrag.minDx), famDrag.maxDx);
  const dy = Math.min(Math.max(ev.clientY - famDrag.startY, famDrag.minDy), famDrag.maxDy);
  setFamOffset(famDrag.baseX + dx, famDrag.baseY + dy);
});
['pointerup', 'pointercancel'].forEach(type => {
  famDialogHead.addEventListener(type, () => { famDrag = null; });
});
document.getElementById('famClose').addEventListener('click', closeFamily);
famModal.querySelector('.fam-backdrop').addEventListener('click', () => { if (!famPinned) closeFamily(); });
famPinBtn.addEventListener('click', () => setFamPinned(!famPinned));
famTitle.addEventListener('click', () => { if (famMenu.hidden) openFamMenu(); else closeFamMenu(); });
famMenu.addEventListener('click', (ev) => {
  const it = ev.target.closest('.fam-menu-item');
  if (!it) return;
  closeFamMenu();
  if (it.dataset.fam !== famCurName) openFamily(it.dataset.fam);  // 다른 과를 고르면 그 과의 생약 목록으로 바꾼다
});
// 과 목록이 펼쳐진 상태에서 목록·제목 바깥을 누르면 목록만 접는다(팝업은 그대로)
document.addEventListener('pointerdown', (ev) => {
  if (!famMenu.hidden && !ev.target.closest('#famMenu, #famTitle')) closeFamMenu();
}, true);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !famModal.hidden) {
    if (!famMenu.hidden) closeFamMenu();  // 과 목록이 펼쳐져 있으면 목록만 접는다
    else closeFamily();
  }
});

// 처음 크기(왼쪽 칸 너비, 배경 그림 칸 높이)가 모두 정해졌으니 숨겨 둔 본문을 보인다(templates 의 head 스크립트 참조)
fitLeftPanelHeight();
fitDetailPlaceholderHeight();
document.documentElement.classList.remove('ui-pending');

// 다른 화면(식품 검색의 면제물질 생약재 목록 등)에서 생약 이름으로 들어오는 주소(/?herb=갈근): 그 이름으로 찾고, 이름이 같은 생약의 설명을 바로 연다
(async function openHerbFromUrl() {
  const name = (new URLSearchParams(location.search).get('herb') || '').trim();
  if (!name) return;
  searchInput.value = name;
  let data = null;
  try { data = await doNameSearch(name); } catch (e) { data = null; }
  history.replaceState(history.state, '', location.pathname);  // 주소에서 ?herb=… 를 지운다(새로고침해도 같은 화면)
  const list = (data && data.official) || [];
  const want = name.replace(/\s+/g, '');
  const same = (e) => String(e.name_only || '').split(/\s+/).includes(want);  // "스코폴리아근 낭탕근"처럼 이름이 여럿 이어진 항목도 낱말로 따진다
  const hit = list.find(same) || list[0];
  if (hit) await showDetail(hit.id, undefined, { replace: true });
})();

// 본문(설명창, 생약시험법 창) 속 시약·시액 이름(.rg-link)에 마우스를 올리면 약전의 그 시약 설명이 팝업으로 뜬다(공용 코드: ref-popup.js).
// 링크를 누르거나 팝업의 "약전에서 열기"를 누르면 현재 창이 약전 검색 화면의 그 시약 자리로 바로 이동한다(링크 자체가 그 주소의 일반 링크).
// 기원 문장의 포제법 용어(.pj-link, 예: "밀자법(蜜炙法)")도 같다: 팝업에는 포제법 문서의 그 항목이 뜨고, 누르면 포제법 문서의 그 항목으로 간다.
initRefPopup({
  scope: '#detail .rg-link, #tmModal .rg-link, #detail .pj-link',
  load(link) {
    if (link.dataset.pj) return pojePopupInfo(link.dataset.pj);
    if (link.dataset.eid) return refPopupInfo(link.dataset.eid);  // 일반시험법·일반정보·표준품·표준액 항목
    return reagentPopupInfo(link.dataset.rg);
  },
  clickRoot: detailBox,
});

// 처음 화면(생약 탭)과 생약제제 탭의 목록 카드(위에서 만든 핀 모듈이 쓰는 함수·상수가 모두 정의된 뒤에 연다)
namePin.sync(); prepPin.sync();
