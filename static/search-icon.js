// 검색칸 맨 앞의 돋보기 그림(입력칸의 배경 그림, app.css .search-box input)을 누르면 그 칸에서 Enter 를 누른 것과 같이 검색한다 (생약 검색·약전 검색 공용).
// Enter 처리는 각 페이지(app.js, kp.js)의 keydown 이 하므로, 여기서는 같은 Enter 키 이벤트를 칸에 보내 준다.
// 읽기 전용 칸(항목을 목록에서 고르는 칸)은 검색하지 않으므로 건드리지 않는다.
(function () {
  function searchInputOf(el) {
    return el instanceof HTMLInputElement && !el.readOnly && el.closest('.search-box') ? el : null;
  }
  // 마우스·손가락이 돋보기 그림 자리(칸 왼쪽 끝~왼쪽 안쪽 여백 끝)에 있는지
  function onIcon(input, ev) {
    const cs = getComputedStyle(input);
    const r = input.getBoundingClientRect();
    const x = ev.clientX - r.left;
    return x >= 0 && x <= (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.paddingLeft) || 0) - 2;
  }
  document.addEventListener('mousemove', (ev) => {
    const input = searchInputOf(ev.target);
    if (!input) return;
    input.style.cursor = onIcon(input, ev) ? 'pointer' : '';
  });
  document.addEventListener('click', (ev) => {
    const input = searchInputOf(ev.target);
    if (!input || !onIcon(input, ev)) return;
    if (!input.value.trim()) return;  // 빈 칸이면 Enter 와 같이 아무 일도 없다
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  });
})();
