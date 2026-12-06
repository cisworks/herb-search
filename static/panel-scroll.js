// 폰·태블릿 세로 배치(폭 860px 이하): 목록·카드(스크롤되는 부분)의 최대 높이는 화면 세로의 절반으로 고정한다. 페이지가 스크롤되어 목록 위치(top)가 바뀌거나 주소창이 접혀 창 높이가 바뀌어도 목록이 '화면 아래끝까지'로 다시 계산되어 늘어나지 않는다.
// PC 배치에서는 0 을 돌려주므로 mobileListMaxHeight() || (기존 계산) 으로 쓴다.
window.mobileListMaxHeight = function () {
  return window.matchMedia('(max-width: 860px)').matches ? Math.max(160, Math.round(window.innerHeight * 0.5)) : 0;
};

// 왼쪽 검색 패널과 오른쪽 설명 패널(PC 배치): 마우스 포인터가 있는 패널에서 휠을 돌리면 그 패널의 화면만 스크롤된다.
// 오른쪽 설명 패널은 페이지 스크롤로 움직이고 왼쪽 패널은 제자리(sticky)라서, 설명 패널 위의 휠은 왼쪽을 건드리지 않는다.
// 반대로 왼쪽 패널(또는 그 안의 목록·카드) 위에서 휠을 돌릴 때, 안쪽 스크롤이 끝(맨 위/맨 아래)에 닿거나 스크롤할 것이 없으면
// 브라우저가 그 휠을 페이지로 넘겨(스크롤 연쇄) 오른쪽 설명 화면이 움직이는데, 그것을 막는다.
// 다만 페이지가 아래로 스크롤되어 상단 표시부(제목 줄)가 가려져 있을 때는, 왼쪽 목록 맨 위에서 휠을 계속 위로 굴리면 페이지를 위로 올려 상단 표시부가 보이게 한다.
// 또 화면 분할선을 기준으로, 분할선 왼쪽 어디에서든 휠은 왼쪽 패널을, 오른쪽에서는 오른쪽 패널(페이지)을 스크롤한다(아래 두 번째 처리).
// (폰·태블릿 세로 배치(폭 860px 이하)는 페이지 전체가 한 화면으로 스크롤되므로 건드리지 않는다.)
(function () {
  const left = document.querySelector('.left-panel');
  if (!left) return;
  const narrow = window.matchMedia('(max-width: 860px)');

  // 휠이 가리킨 자리에서 왼쪽 패널까지 올라가며, 그 방향으로 더 스크롤할 수 있는 안쪽 스크롤 영역이 있는지 본다
  function canScrollInside(target, dy) {
    for (let el = target; el && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1) {
        const atTop = el.scrollTop <= 0;
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if ((dy < 0 && !atTop) || (dy > 0 && !atBottom)) return true;
      }
      if (el === left) break;
    }
    return false;
  }

  left.addEventListener('wheel', (ev) => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.shiftKey || narrow.matches) return;  // Ctrl+휠(확대·축소)과 좁은 화면은 그대로
    const dy = ev.deltaY;
    if (!dy || Math.abs(ev.deltaX) > Math.abs(dy)) return;  // 가로 스크롤은 그대로
    if (canScrollInside(ev.target, dy)) return;  // 목록·카드가 그 방향으로 더 스크롤되면 그 안에서 스크롤된다
    ev.preventDefault();  // 더 스크롤할 곳이 없으면 오른쪽 화면으로 번지지 않게 막는다
    // 페이지 상단 표시부(제목 줄)가 위로 스크롤되어 가려져 있으면, 목록 맨 위에서 계속 휠을 위로 굴릴 때 페이지를 위로 올려 상단 표시부가 보이게 한다
    if (dy < 0 && window.scrollY > 0) window.scrollBy(0, dy);
  }, { passive: false });

  // 화면 분할선(#panelResizer)을 기준으로: 포인터가 분할선의 왼쪽에 있으면 왼쪽 패널이, 오른쪽에 있으면 오른쪽 패널(페이지)이 스크롤된다.
  // 오른쪽은 평소처럼 페이지가 스크롤되면 되고, 왼쪽 패널 상자 바깥이지만 분할선 왼쪽인 자리(왼쪽 여백, 목록이 짧아 비어 있는 아래쪽, 패널과 분할선 사이)에서
  // 돌린 휠은 왼쪽 패널을 스크롤한다(페이지가 같이 움직여 오른쪽 화면이 스크롤되지 않게 한다).
  document.addEventListener('wheel', (ev) => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.shiftKey || narrow.matches) return;
    const dy = ev.deltaY;
    if (!dy || Math.abs(ev.deltaX) > Math.abs(dy)) return;
    const t = ev.target;
    if (!t || !t.closest || left.contains(t)) return;  // 왼쪽 패널 안은 위의 처리가 맡는다
    if (t.closest('header, .detail-wrap, .right-panel, [role="dialog"], .ref-pop, .modal, .tm-modal, .fam-modal') || left.classList.contains('collapsed')) return;
    const bar = document.getElementById('panelResizer');
    const r = bar && bar.getBoundingClientRect();
    if (!r || !r.width || ev.clientX >= r.left + r.width / 2) return;  // 분할선 오른쪽(또는 분할선이 없을 때)은 평소대로 페이지가 스크롤된다
    ev.preventDefault();
    const px = ev.deltaMode === 1 ? dy * 16 : ev.deltaMode === 2 ? dy * left.clientHeight : dy;
    const before = left.scrollTop;
    left.scrollTop = before + px;
    // 왼쪽 패널이 맨 위에서 더 올라갈 수 없는데 페이지가 아래로 스크롤되어 상단 표시부가 가려져 있으면 페이지를 올린다(위의 처리와 같다)
    if (left.scrollTop === before && dy < 0 && window.scrollY > 0) window.scrollBy(0, dy);
  }, { passive: false });
})();
