// 본문 링크에 마우스를 올리면 뜨는 미리 보기 팝업 (생약 검색·약전 검색 공용).
// 분류 이름표 + 제목 + 설명 + 아래 열기 버튼. 링크나 팝업 위에 마우스가 있는 동안 열려 있고, 벗어나면 잠깐 뒤 닫힌다(× 나 Esc 로도 닫는다).
// 마우스가 없는 터치 화면(아이폰·아이패드)에서는 만들지 않는다: 링크를 누르면 바로 그 링크의 동작이 일어난다.
//
// initRefPopup({
//   scope:     마우스를 올릴 링크의 CSS 선택자(예: '#detail .ref-link'),
//   load(link): 그 링크의 미리 보기 내용을 돌려준다. Promise<{ cat, title, html?, text? } | null> (html 이면 설명을 그대로 넣고, text 면 글자로 넣는다),
//   open(link): "열기" 버튼을 눌렀을 때 할 일,
//   openLabel: 버튼 글자(기본 "항목 열기"),
//   clickRoot: 링크를 누르면 팝업을 닫을 영역(보통 설명창 요소)
// })

// 약전 시약·시액 한 건(이름·설명)을 받아 둔다(같은 시약을 다시 올려도 다시 받지 않는다). 시약 링크: data-rg = 시약 번호
const _rgPopCache = new Map();
function fetchReagentJson(rid) {
  if (!_rgPopCache.has(rid)) {
    const p = fetch(`/kp/api/reagent/${rid}`).then(res => (res.ok ? res.json() : null)).catch(() => null);
    _rgPopCache.set(rid, p);
    p.then(t => { if (t === null) _rgPopCache.delete(rid); });
  }
  return _rgPopCache.get(rid);
}

function initRefPopup(cfg) {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const pop = document.createElement('div');
  pop.className = 'ref-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.innerHTML = '<div class="ref-pop-head"><span class="ref-pop-cat"></span><button type="button" class="ref-pop-close" aria-label="닫기" title="닫기">×</button></div>'
    + '<div class="ref-pop-title"></div><div class="ref-pop-text"></div>'
    + '<div class="ref-pop-foot"><button type="button" class="ref-pop-open"></button></div>';
  document.body.appendChild(pop);
  const popCat = pop.querySelector('.ref-pop-cat');
  const popTitle = pop.querySelector('.ref-pop-title');
  const popText = pop.querySelector('.ref-pop-text');
  const popOpen = pop.querySelector('.ref-pop-open');
  popOpen.textContent = cfg.openLabel || '항목 열기';
  let showTimer = null, hideTimer = null, token = 0, curLink = null, lastEv = null;

  function hide() {
    token++;
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    pop.hidden = true;
    curLink = null;
  }
  function scheduleHide() {
    clearTimeout(showTimer);
    token++;  // 아직 받는 중인 미리 보기는 버린다
    if (pop.hidden) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 250);
  }
  function place(link) {
    const rects = [...link.getClientRects()];
    let r = rects[0] || link.getBoundingClientRect();
    if (lastEv) r = rects.find(q => lastEv.clientY >= q.top - 2 && lastEv.clientY <= q.bottom + 2) || r;  // 줄바꿈된 링크는 마우스가 있는 줄 기준
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    pop.style.maxWidth = Math.min(400, vw - 24) + 'px';
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const left = Math.min(Math.max(12, r.left), Math.max(12, vw - w - 12));
    let top = r.bottom + 6;
    if (top + h > vh - 12 && r.top - h - 6 >= 12) top = r.top - h - 6;  // 아래에 자리가 모자라면 링크 위에
    pop.style.left = left + 'px';
    pop.style.top = Math.max(12, top) + 'px';
  }
  async function show(link) {
    const my = ++token;
    let info = null;
    try { info = await cfg.load(link); } catch (err) { info = null; }
    if (my !== token || !info) return;  // 그 사이 마우스가 다른 곳으로 옮겨 갔다
    popCat.textContent = info.cat || '';
    popCat.hidden = !info.cat;
    popTitle.textContent = info.title || '';
    if (info.html != null) {
      popText.innerHTML = info.html;
      popText.classList.add('ref-pop-rich');
    } else {
      popText.textContent = info.text || '';
      popText.classList.remove('ref-pop-rich');
    }
    popText.hidden = !popText.textContent.trim();
    curLink = link;
    pop.hidden = false;
    place(link);
  }

  document.addEventListener('mouseover', (ev) => {
    const t = ev.target;
    if (!t || !t.closest) return;
    lastEv = ev;
    const link = t.closest(cfg.scope);
    if (link) {
      clearTimeout(hideTimer);
      if (link === curLink && !pop.hidden) return;
      clearTimeout(showTimer);
      const my = ++token;
      showTimer = setTimeout(() => { if (my === token) show(link); }, 300);
    } else if (pop.contains(t)) {
      clearTimeout(hideTimer);
    } else {
      scheduleHide();
    }
  });
  document.documentElement.addEventListener('mouseleave', scheduleHide);
  popCat.parentElement.querySelector('.ref-pop-close').addEventListener('click', hide);
  popOpen.addEventListener('click', () => {
    const link = curLink;
    hide();
    if (link) cfg.open(link);
  });
  if (cfg.clickRoot) cfg.clickRoot.addEventListener('click', (ev) => { if (ev.target.closest(cfg.scope)) hide(); }, true);  // 링크를 누르면 팝업은 닫고 링크의 동작을 한다
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !pop.hidden) hide(); });
  window.addEventListener('scroll', () => { if (!pop.hidden) hide(); }, { passive: true });
  window.addEventListener('resize', hide);
  window.addEventListener('popstate', hide);
}
