// 본문 링크에 마우스를 올리면 뜨는 미리 보기 팝업 (생약 검색·약전 검색 공용).
// 분류 이름표 + 제목 + 설명. 링크나 팝업 위에 마우스가 있는 동안 열려 있고, 벗어나면 잠깐 뒤 닫힌다(× 나 Esc 로도 닫는다).
// 마우스가 없는 터치 화면(아이폰·아이패드)에서는 만들지 않는다: 링크를 누르면 바로 그 링크의 동작이 일어난다.
//
// initRefPopup({
//   scope:     마우스를 올릴 링크의 CSS 선택자(예: '#detail .ref-link'),
//   load(link): 그 링크의 미리 보기 내용을 돌려준다. Promise<{ cat, title, html?, text? } | null> (html 이면 설명을 그대로 넣고, text 면 글자로 넣는다),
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

// 시약·시액 팝업 내용(initRefPopup 의 load 가 돌려주는 값). 이름표는 "일반시험법 > 시약·시액", "일반시험법 > 표준액"처럼 분류 > 항목 이름으로 보인다.
async function reagentPopupInfo(rid) {
  const r = await fetchReagentJson(rid);
  return r && { cat: r.cat ? `${r.cat} > ${r.label}` : r.label, title: r.name, html: r.html };
}

// 일반시험법·일반정보·표준품·표준액 항목 링크(data-eid = 약전 항목 번호)의 팝업: 분류, 제목, 본문 앞부분
const _refPopCache = new Map();
async function refPopupInfo(eid) {
  if (!_refPopCache.has(eid)) {
    const p = fetch(`/kp/api/ref/${eid}`).then(res => (res.ok ? res.json() : null)).catch(() => null);
    _refPopCache.set(eid, p);
    p.then(t => { if (t === null) _refPopCache.delete(eid); });
  }
  const r = await _refPopCache.get(eid);
  return r && { cat: r.cat, title: r.title, text: r.text };
}

// 좌우 패널 분할선(#panelResizer)을 누르거나 끌 때 마우스 옆에 뜨는 "NNN%" 작은 풍선(생약 검색·약전 검색 공용).
// 100% = 처음 정해진 왼쪽 패널 너비. show(pct, ev): 계속 보임(끄는 동안), hide(): 숨김, flash(pct, ev): 잠깐(0.8초) 보였다가 사라짐(누르기만 했을 때·더블 클릭으로 되돌렸을 때).
// 모양은 설명창 너비 풍선(.detail-width-tip)과 같다.
function createPanelWidthTip() {
  const tip = document.createElement('div');
  tip.className = 'detail-width-tip';
  tip.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tip);
  let timer = null;
  function show(pct, ev) {
    clearTimeout(timer);
    tip.textContent = `${pct}%`;
    tip.style.display = 'block';
    const w = tip.offsetWidth, h = tip.offsetHeight;  // 포인터의 오른쪽 위에 띄운다(화면 밖으로는 나가지 않게)
    tip.style.left = Math.min(window.innerWidth - w - 4, Math.max(4, ev.clientX + 14)) + 'px';
    tip.style.top = Math.min(window.innerHeight - h - 4, Math.max(4, ev.clientY - h - 12)) + 'px';
  }
  function hide() { clearTimeout(timer); tip.style.display = 'none'; }
  function flash(pct, ev) { show(pct, ev); timer = setTimeout(hide, 800); }
  return { show, hide, flash };
}

function initRefPopup(cfg) {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const pop = document.createElement('div');
  pop.className = 'ref-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.innerHTML = '<div class="ref-pop-head"><span class="ref-pop-cat"></span><button type="button" class="ref-pop-close" aria-label="닫기" title="닫기">×</button></div>'
    + '<div class="ref-pop-title"></div><div class="ref-pop-text"></div>';
  document.body.appendChild(pop);
  const popCat = pop.querySelector('.ref-pop-cat');
  const popTitle = pop.querySelector('.ref-pop-title');
  const popText = pop.querySelector('.ref-pop-text');
  let swapGrace = false, graceTimer = null;  // 팝업 안 링크로 내용이 바뀐 직후, 마우스가 새 팝업 밖에 놓였을 때 잠깐 닫지 않는 표시
  let showTimer = null, hideTimer = null, token = 0, curLink = null, lastEv = null, curRect = null;  // curRect: 팝업을 처음 띄운 링크 줄(줄바꿈된 링크는 마우스가 있던 줄)

  function hide() {
    token++;
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    pop.hidden = true;
    curLink = null;
    curRect = null;
    swapGrace = false;
    clearTimeout(graceTimer);
  }
  function scheduleHide() {
    clearTimeout(showTimer);
    token++;  // 아직 받는 중인 미리 보기는 버린다
    if (pop.hidden) return;
    if (swapGrace) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 250);
  }
  function place(link) {
    const rects = [...link.getClientRects()];
    let r = rects[0] || link.getBoundingClientRect();
    if (lastEv) r = rects.find(q => lastEv.clientY >= q.top - 2 && lastEv.clientY <= q.bottom + 2) || r;  // 줄바꿈된 링크는 마우스가 있는 줄 기준
    curRect = r;
    placeAt(r);
  }
  function placeAt(r, keepTop) {
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    pop.style.maxWidth = Math.min(400, vw - 24) + 'px';
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const left = Math.min(Math.max(12, r.left), Math.max(12, vw - w - 12));
    let top = r.bottom + 6;
    if (keepTop != null) top = Math.min(keepTop, vh - 12 - h);  // 내용만 바뀔 때: 있던 자리 그대로(아래가 모자라면 그만큼만 위로)
    else if (top + h > vh - 12 && r.top - h - 6 >= 12) top = r.top - h - 6;  // 아래에 자리가 모자라면 링크 위에
    pop.style.left = left + 'px';
    pop.style.top = Math.max(12, top) + 'px';
  }
  function render(info) {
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
  }
  async function show(link) {
    const my = ++token;
    let info = null;
    try { info = await cfg.load(link); } catch (err) { info = null; }
    if (my !== token || !info) return;  // 그 사이 마우스가 다른 곳으로 옮겨 갔다
    render(info);
    curLink = link;
    pop.hidden = false;
    place(link);
  }
  // 팝업 설명 안의 링크("이온교환수지, 강산성 참조."의 이름): 누르면 팝업이 그 시약 설명으로 바뀐다(자리는 처음 링크 기준 그대로)
  pop.addEventListener('click', async (ev) => {
    const a = ev.target.closest('.ref-pop-text .rg-link');
    if (!a) return;
    ev.preventDefault();
    const my = ++token;
    let info = null;
    try { info = await cfg.load(a); } catch (err) { info = null; }
    if (my !== token || !info) return;
    const oldTop = pop.getBoundingClientRect().top;
    render(info);
    // 같은 자리에 다시 놓는다: 줄바꿈된 링크는 처음 띄운 줄 기준으로(place(curLink)를 쓰면 첫 줄로 옮겨져 마우스가 팝업 밖이 된다), 위치는 원래 위쪽을 지키고 아래가 모자랄 때만 올린다.
    if (curRect) placeAt(curRect, oldTop);
    // 내용 길이가 달라져 마우스가 새 팝업 밖에 놓이게 되면, 마우스가 팝업으로 돌아오거나 잠깐 지날 때까지 닫지 않는다
    const pr = pop.getBoundingClientRect();
    const inside = lastEv && lastEv.clientX >= pr.left && lastEv.clientX <= pr.right && lastEv.clientY >= pr.top && lastEv.clientY <= pr.bottom;
    swapGrace = !inside;
    clearTimeout(hideTimer);
    clearTimeout(graceTimer);
    if (swapGrace) graceTimer = setTimeout(() => { swapGrace = false; }, 2500);
  });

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
      swapGrace = false;  // 마우스가 팝업 안으로 돌아왔으니 이제부터는 평소처럼 벗어나면 닫는다
    } else {
      scheduleHide();
    }
  });
  document.documentElement.addEventListener('mouseleave', scheduleHide);
  popCat.parentElement.querySelector('.ref-pop-close').addEventListener('click', hide);
  if (cfg.clickRoot) cfg.clickRoot.addEventListener('click', (ev) => { if (ev.target.closest(cfg.scope)) hide(); }, true);  // 링크를 누르면 팝업은 닫고 링크의 동작을 한다
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !pop.hidden) hide(); });
  window.addEventListener('scroll', () => { if (!pop.hidden) hide(); }, { passive: true });
  window.addEventListener('resize', hide);
  window.addEventListener('popstate', hide);
}
