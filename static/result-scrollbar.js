// 검색 결과 카드(.results .result-group)의 제목 오른쪽 x 버튼(.card-close)이 스크롤바 유무와 상관없이 늘 같은 가로 위치에 있게 한다 (생약·약전·식품 검색 공용).
// 카드가 길어 세로 스크롤바가 생기면 제목 줄이 스크롤바만큼 좁아지고, 스크롤바가 없으면 카드 끝까지 넓어진다. 그래서 스크롤바가 없는 카드(.no-sb)는
// 제목 줄 오른쪽 여백을 스크롤바 너비(--rsbw)만큼 더 두어 x 버튼 자리를 맞춘다(카드 줄 내용은 스크롤바 자리까지 꽉 채운다. CSS: app.css, fp.css).
(function () {
  const left = document.querySelector('.left-panel');
  if (!left) return;
  // 이 브라우저의 스크롤바 너비(꽉 찬 스크롤바 17px 안팎, 겹쳐 보이는 스크롤바는 0)
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:60px;height:60px;overflow:scroll;top:-999px';
  document.body.appendChild(probe);
  const sbw = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  document.documentElement.style.setProperty('--rsbw', sbw + 'px');

  // (카드가 바뀐 바로 그 순간에 맞추려고 변화 감지 안에서 곧바로 처리한다: 카드가 그려진 뒤 x 버튼이 잠깐 다른 자리에 보이지 않게)
  const run = () => {
    left.querySelectorAll('.results .result-group').forEach((g) => {
      if (!g.clientHeight) return;  // 숨겨진 카드
      const none = g.scrollHeight <= g.clientHeight + 1;
      if (g.classList.contains('no-sb') !== none) g.classList.toggle('no-sb', none);
    });
    mo.takeRecords();  // 방금 바꾼 class 는 다시 맞출 일이 아니다
  };
  const schedule = run;
  const mo = new MutationObserver(run);
  mo.observe(left, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(left);
  window.addEventListener('resize', schedule);
  schedule();
})();
