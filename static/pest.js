// ---- 식품중 농약잔류 탭([별표 4] 식품 중 농약 잔류허용기준, 식품 검색 /fp 안의 탭) -------------------------------------------
// 검색칸 하나에서 농약명(한글·영문)과 식품명을 함께(또는 하나만) 찾는다. 농약 카드를 누르면 그 농약의 식품별 기준을, 식품 카드를 누르면 그 식품에
// 기준이 있는 농약들을 오른쪽 설명창에 보여 준다. 데이터는 서버(/api/pest_*)가 pesticide_mrl.json 에서 읽어 준다.
// fp.js 의 detailBox, _showDetailBox, setupDropdownKeys, escapeHtml, refreshDetailZoomUi, dismissKeyboard, navSet 등을 그대로 쓴다.
(function () {
  const input = document.getElementById('pestInput');
  const toggle = document.getElementById('pestToggle');
  const dropdown = document.getElementById('pestDropdown');
  const scopeEl = document.getElementById('pestScope');
  const resultsBox = document.getElementById('pestResults');
  if (!input) return;

  let timer = null;
  let seq = 0;
  let done = false;           // 검색을 마친 뒤: 검색칸을 누르면 글자 전체를 선택
  let selectAllOnMouseUp = false;
  let openToken = 0;
  let shownKey = '';          // 지금 설명창에 보이는 항목(카드 줄에 선택 표시)
  const cache = {};

  const esc = escapeHtml;
  // 검색 범위(배타적 선택): 잔류허용 = [별표 4]에서 농약명·식품명을 함께 찾는다 / 면제물질 = [별표 6]의 농약(유효성분) 목록에서만 찾는다
  const isExempt = () => !!scopeEl.querySelector('input[value=exempt]:checked');
  const scopes = () => (isExempt() ? ['exempt'] : ['pest', 'food']);
  const getJson = async (url) => {
    if (cache[url]) return cache[url];
    const res = await fetch(url);
    if (!res.ok) throw new Error(url);
    const data = await res.json();
    if (!url.startsWith('/api/pest_search')) cache[url] = data;  // (검색 결과 말고는 바뀌지 않는 자료라 다시 받지 않는다: 뒤로/앞으로 가기에서 바로 그려진다)
    return data;
  };

  // ---- 목록 줄 --------------------------------------------------------------
  const pestRow = (p) => `<div class="result-item pest-row" data-kind="pest" data-id="${p.id}" data-key="p:${p.id}">
      <span class="rname" title="${esc(p.ko)} ${esc(p.en)}">${esc(p.ko)}<span class="pest-en">${esc(p.en)}</span></span>
      <span class="pest-n">${p.n ? `식품 ${p.n}` : '다른 농약 기준 적용'}</span></div>`;
  const foodRow = (f) => `<div class="result-item pest-row" data-kind="food" data-name="${esc(f.name)}" data-key="f:${esc(f.name)}">
      <span class="rname">${esc(f.name)}</span><span class="pest-n">농약 ${f.n}</span></div>`;
  const exRow = (it) => `<div class="result-item pest-row" data-kind="ex" data-i="${it.i}" data-key="x:pest:${it.i}">
      <span class="rname" title="${esc(it.ko)}${it.en ? ' ' + esc(it.en) : ''}">${esc(it.ko)}${it.en ? `<span class="pest-en">${esc(it.en)}</span>` : ''}</span><span class="pest-n">면제</span></div>`;
  const revokedRow = (r) => `<div class="result-item pest-row" data-kind="revoked" data-no="${r.no}" data-key="r:${r.no}">
      <span class="rname" title="${esc(r.ko)} ${esc(r.en)}">${esc(r.ko)}<span class="pest-en">${esc(r.en)}</span></span><span class="pest-n">폐지</span></div>`;

  // ---- 검색 결과 카드 ---------------------------------------------------------
  function fitResultsHeight() {
    const groups = [...resultsBox.querySelectorAll('.result-group')];
    if (!groups.length) return;
    if (window.matchMedia('(max-width: 860px)').matches) {  // 모바일은 페이지 전체가 스크롤되므로 기본 높이를 쓴다(식품 원료 탭과 같다)
      groups.forEach(g => { g.style.maxHeight = ''; });
      return;
    }
    const top = groups[0].getBoundingClientRect().top;
    const avail = window.innerHeight - top - 15 - 48 * (groups.length - 1);
    groups.forEach(g => { g.style.maxHeight = Math.max(160, avail / groups.length) + 'px'; });
  }
  window.addEventListener('resize', fitResultsHeight);

  function markSelected() {
    resultsBox.querySelectorAll('.result-item').forEach(el => el.classList.toggle('selected', !!shownKey && el.dataset.key === shownKey));
    dropdown.querySelectorAll('.result-item').forEach(el => el.classList.toggle('selected', !!shownKey && el.dataset.key === shownKey));
  }

  function renderResults(data, sc) {
    resultsBox.style.display = 'flex';
    if (sc[0] === 'exempt') {  // 면제물질: [별표 6] 농약 목록에서 찾은 것
      const items = (data.groups && data.groups[0] ? data.groups[0].items : []);
      resultsBox.innerHTML = `<div class="result-group"><div class="group-label">잔류허용기준 설정이 필요없는 농약 (${items.length})</div>${items.length ? items.map(exRow).join('') : '<div class="empty-msg">검색 결과가 없습니다.</div>'}</div>`;
      markSelected();
      fitResultsHeight();
      return;
    }
    const q = data.q;
    const card = (label, rows, empty) => `<div class="result-group">
        <div class="group-label">${label} (${rows.length})</div>
        ${rows.length ? rows.join('') : `<div class="empty-msg">${empty}</div>`}</div>`;
    const NONE = '검색 결과가 없습니다.';
    const both = sc.includes('pest') && sc.includes('food');
    const revoked = (data.revoked || []);
    let html = '';
    // 농약명·식품명을 둘 다 고른 경우: 결과가 없는 카드는 보이지 않는다(모두 없으면 안내 한 줄만)
    if (sc.includes('pest') && !(both && !data.pest.length)) html += card('농약', data.pest.map(pestRow), NONE);
    if (sc.includes('pest') && revoked.length) html += card('기준이 폐지된 농약', revoked.map(revokedRow), '');
    if (sc.includes('food') && !(both && !data.food.length)) html += card('식품', data.food.map(foodRow), NONE);
    if (both && !data.pest.length && !revoked.length && !data.food.length) html = `<div class="result-group"><div class="empty-msg">${NONE}</div></div>`;
    if (!sc.length) html = '<div class="result-group"><div class="empty-msg">검색 범위(농약명·식품명)를 선택하세요.</div></div>';
    resultsBox.innerHTML = html;
    markSelected();
    fitResultsHeight();
  }

  async function doSearch(q) {
    const my = ++seq;
    const sc = scopes();
    if (!sc.length) { renderResults({ q, pest: [], food: [], revoked: [] }, sc); return null; }
    const data = await getJson(sc[0] === 'exempt' ? '/api/exempt_search?scope=pest&q=' + encodeURIComponent(q) : '/api/pest_search?scope=' + sc.join(',') + '&q=' + encodeURIComponent(q));
    if (my === seq) renderResults(data, sc);
    return data;
  }

  // ---- ▾ 전체 목록 -----------------------------------------------------------
  // force: 고정 카드 목록도 숨긴다(검색어를 입력해 검색 결과를 보일 때). 그렇지 않으면 고정 카드 목록은 그대로 둔다
  function closeDropdown(force) {
    if (!force && ListPin.isPinned('pestTab')) return;
    openToken += 1;
    dropdown.style.display = 'none';
    syncDropdownOpenClass();
  }
  function fitDropdownHeight() {
    if (dropdown.style.display !== 'block') return;
    const top = dropdown.getBoundingClientRect().top;
    dropdown.style.maxHeight = (mobileListMaxHeight() || Math.max(160, window.innerHeight - top - 15)) + 'px';  // 좁은 화면은 화면 세로의 절반
  }
  window.addEventListener('resize', fitDropdownHeight);
  async function openDropdown() {
    const my = ++openToken;
    const sc = scopes();
    if (sc[0] === 'exempt') {
      const all = await getJson('/api/exempt_list');
      if (my !== openToken) return;
      const g = all.find(x => x.key === 'pest');
      dropdown.innerHTML = `<div class="group-label">잔류허용기준 설정이 필요없는 농약 전체 목록 (${g.items.length})</div>${g.items.map(exRow).join('')}`;
      ListPin.decorate('pestTab');
      dropdown.scrollTop = 0;
      dropdown.style.display = 'block';
      syncDropdownOpenClass();
      markSelected();
      if (window.matchMedia('(max-width: 860px)').matches && !ListPin.isPinned('pestTab')) input.closest('.search-box').scrollIntoView({ block: 'start', behavior: 'instant' });
      fitDropdownHeight();
      return;
    }
    const [pests, foods] = await Promise.all([
      sc.includes('pest') ? getJson('/api/pest_list') : [],
      sc.includes('food') ? getJson('/api/pest_foods') : [],
    ]);
    if (my !== openToken) return;
    let html = '';
    if (sc.includes('pest') && sc.includes('food')) {
      // 제목 가로폭을 반으로 나눠, 왼쪽(농약)에 마우스를 올리면 농약 목록을, 오른쪽(식품)에 올리면 식품 목록을 보여 준다(fp.js 의 splitListHtml)
      html = splitListHtml([`농약 목록 (${pests.length})`, pests.map(pestRow)], [`식품 목록 (${foods.length})`, foods.map(foodRow)]);
    } else {
      if (sc.includes('pest')) html += `<div class="group-label">농약 목록 (${pests.length})</div>${pests.map(pestRow).join('')}`;
      if (sc.includes('food')) html += `<div class="group-label">식품 목록 (${foods.length})</div>${foods.map(foodRow).join('')}`;
    }
    if (!sc.length) html = '<div class="empty-msg">검색 범위(농약명·식품명)를 선택하세요.</div>';
    dropdown.innerHTML = html;
    ListPin.decorate('pestTab');
    dropdown.scrollTop = 0;
    dropdown.style.display = 'block';
    syncDropdownOpenClass();
    markSelected();
    // 위아래로 쌓이는 좁은 화면: 검색칸을 화면 위쪽으로 올려 목록이 가려지지 않고 충분히 보이게 한다(고정 카드 목록은 늘 펼쳐져 있으므로 올리지 않는다)
    if (window.matchMedia('(max-width: 860px)').matches && !ListPin.isPinned('pestTab')) input.closest('.search-box').scrollIntoView({ block: 'start', behavior: 'instant' });
    fitDropdownHeight();
  }

  // ---- 설명창 ----------------------------------------------------------------
  const MARK_RE = /†|T|\([EFfR]\)/g;
  function valueHtml(val, mark, marks) {
    const sup = (mark || '').match(MARK_RE) || [];
    // 소수점 위치를 모든 값에서 같게(정수부는 오른쪽, 소수부는 왼쪽 맞춤). 표시 기호는 수치 글자 바로 뒤에 붙이되(소수부가 없으면 정수 바로 뒤),
    // 자리를 차지하지 않게(absolute) 해서 기호가 있어도 수치 위치는 그대로다
    const [ip, dp] = String(val).split('.');
    const mk = sup.length ? `<span class="pms">${sup.map(t => `<sup class="pm" title="${esc((marks && marks[t]) || '')}">${esc(t)}</sup>`).join('')}</span>` : '';
    return `<span class="pvw"><span class="pv"><span class="pvi"><span class="pvt">${esc(ip)}${dp ? '' : mk}</span></span><span class="pvd">${dp ? `<span class="pvt">.${esc(dp)}${mk}</span>` : ''}</span></span></span>`;
  }
  // 쓰인 표시 기호 설명(고시 주1~주6). 기호별로 앞의 "(E) 표시된 기준은"/"(f)：" 같은 머리말은 떼고 기호를 따로 보여 준다
  function legendHtml(marks) {
    const keys = Object.keys(marks || {});
    if (!keys.length) return '';
    const clean = (t) => (t || '').replace(/^\([EFRf]\)\s*표시된 기준은\s*/, '').replace(/^\([EFRf]\)\s*[：:]\s*/, '');
    return `<div class="pest-legend"><b>표시 기호</b>${keys.map(k => `<p><span class="pm-key">${esc(k)}</span><span class="pm-txt">${esc(clean(marks[k]))}</span></p>`).join('')}</div>`;
  }

  // 식품별 표(.pest-food)의 기준 열: 표시 기호(†·T·(E)·(F)·(f)·(R))가 있는 표는 가장 넓은 기호만큼(--mkw)만 오른쪽 안쪽 여백으로 비워 두어 기호가 잘리지 않게 하고, 기호가 없는 표는 수치가 오른쪽 끝에 붙게 한다(폰 CSS: fp.css)
  window.fitFoodMarks = (table) => {
    let w = 0;
    table.querySelectorAll('.pms').forEach((m) => { w = Math.max(w, m.getBoundingClientRect().width); });
    table.style.setProperty('--mkw', Math.ceil(w) + 'px');
    // PC: "기준(mg/kg)" 제목을 가장 긴 수치(.pv, '불검출' 같은 글은 제외)의 가운데에 놓는다: 제목 칸 폭(--pvmax)을 그 수치 폭으로 하고 오른쪽 끝에 맞춘다(fp.css)
    let pw = 0;
    table.querySelectorAll('.pvw .pv').forEach((pv) => { if (!/[가-힣]/.test(pv.textContent)) pw = Math.max(pw, pv.offsetWidth); });
    if (pw) table.style.setProperty('--pvmax', pw + 'px'); else table.style.removeProperty('--pvmax');
    // 제목이 수치 폭보다 넓으면 양쪽으로 삐져나오고 정렬 화살표(▲▼, 흰색)는 제목 오른쪽 바깥에 붙는다. 화살표가 갈색 머리글 칸 밖(흰 바탕)으로 나가 가려지지 않게, 삐져나온 만큼과 화살표 폭(18px)이 칸 오른쪽 여백(24px)을 넘는 만큼 머리글·수치 칸의 오른쪽 여백을 똑같이 늘린다(--thx, fp.css)
    const nm = table.querySelector('th.num .pest-thname');
    const over = pw && nm ? Math.max(0, Math.ceil((nm.offsetWidth - pw) / 2 + 18 - 24)) : 0;
    table.style.setProperty('--thx', over + 'px');
  };

  // 거르기 칸의 검색어: 'ㄱ'·'ㅏ' 처럼 글자가 되다 만 자음·모음만 있으면(한글을 치는 도중) 거르지 않고 전체를 보여 준다
  const JAMO_ONLY = /^[ㄱ-ㆎ\s]+$/;
  const filterQuery = (value, norm) => (JAMO_ONLY.test(value) ? '' : norm(value));

  function showDetailHtml(titleHtml, bodyHtml, key) {
    detailBox.classList.remove('sensory-mode');
    detailBox.dataset.itemId = '';
    detailBox.dataset.itemName = '';
    detailBox.innerHTML = `
      <div class="detail-header">
        <div class="detail-title-row">
          <div class="detail-name-line">
            <h2>${titleHtml}<span class="source-badge bp-under">별표 4. 식품 중 농약 잔류허용기준</span></h2>
            <span class="detail-name-gap" aria-hidden="true"></span>
            <div class="detail-zoom" role="group" aria-label="글자 크기">
              <button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button>
              <span class="detail-zoom-pct" aria-live="polite">100%</span>
              <button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button>
            </div>
          </div>
        </div>
      </div>
      <div class="pest-doc">${bodyHtml}</div>`;
    refreshDetailZoomUi();
    if (navRestoring) {
      // 뒤로/앞으로 가기로 다시 그릴 때는 화면을 위로 부드럽게 끌어올리지 않는다(화면 전체가 움직여 깜빡이는 것을 막는다)
      detailBox.classList.add('show');
      detailPlaceholder.classList.add('hide');
      positionDetailResizer();
    } else {
      _showDetailBox();
    }
    shownKey = key;
    markSelected();
    navSet({ pv: key, pq: input.value.trim(), i: null, view: null });  // 브라우저 뒤로/앞으로(Alt+←/→)로 돌아올 수 있게 기록한다(링크·카드·목록으로 화면이 바뀔 때마다)
  }

  const cellHtml = (r, marks) => `<div class="pest-cell" data-n="${esc(r[0])}"><a href="#" class="pn fp-lnk pest-foodlink" data-name="${esc(r[0])}" title="이 식품으로 검색">${esc(r[0])}</a>${valueHtml(r[1], r[2], marks)}</div>`;
  function sectionHtml(label, rows, marks, id) {
    if (!rows.length) return '';
    rows = rows.slice().sort((a, b) => a[0].localeCompare(b[0], 'ko'));  // 가나다 순(고시 표는 열마다 따로 정렬돼 있어 '차' 같은 항목이 끝에 따로 붙어 있다)
    return `<section class="pest-sec" data-sec="${id}">
      <h3>${label}</h3><span class="pest-count">${rows.length}</span>
      <div class="pest-head" aria-hidden="true"></div>
      <div class="pest-grid">${rows.map(r => cellHtml(r, marks)).join('')}</div></section>`;
  }

  // 농·임산물·축·수산물 버튼 아래 목록 위의 헤더행("식품명 | mg/kg"). 목록은 CSS 칸 나누기(column-width)로 여러 열이 되므로,
  // 헤더도 같은 열 수·열 너비로 만들어 각 열 맨 위에 하나씩 놓는다(식품이 적어 채워지는 열이 적으면 그 열까지만). 설명창 너비·거르기에 따라 다시 맞춘다.
  function layoutPestHeads() {
    detailBox.querySelectorAll('.pest-sec').forEach((sec) => {
      const grid = sec.querySelector('.pest-grid'), head = sec.querySelector('.pest-head');
      if (!grid || !head || sec.hidden) return;
      const W = grid.clientWidth;
      if (!W) return;
      const cs = getComputedStyle(grid);
      const gap = parseFloat(cs.columnGap) || 20;
      const colw = parseFloat(cs.columnWidth) || 190;
      const n = Math.max(1, Math.floor((W + gap) / (colw + gap)));  // 열 수(CSS 칸 나누기 규칙)
      const visible = grid.querySelectorAll('.pest-cell:not([hidden])').length;
      if (!visible) { head.hidden = true; return; }
      const filled = Math.ceil(visible / Math.ceil(visible / n));  // 식품이 채워지는 열 수
      const cw = (W - (n - 1) * gap) / n;
      head.hidden = false;
      head.style.width = (filled * cw + (filled - 1) * gap) + 'px';
      head.style.columnGap = gap + 'px';
      head.style.gridTemplateColumns = `repeat(${filled}, minmax(0, 1fr))`;
      if (head.childElementCount !== filled) head.innerHTML = '<span class="pest-hc"><span>식품명</span><span class="pest-hu"><span>mg/kg</span></span></span>'.repeat(filled);
      // 수치(와 머리글 mg/kg)를 오른쪽으로 가려지지 않는 한계까지 옮긴다: 오른쪽 어긋남(--pvm)을 0 으로 두고, 수치 글자(소수부)·표시 기호(†·T·(E)·(F) …)·머리글 mg/kg 의
      // 오른쪽 끝이 칸(머리글은 머리글 칸) 안쪽 오른쪽 끝(글자 영역)에서 얼마나 떨어져 있는지 재서, 가장 오른쪽에 오는 글자가 칸 오른쪽 끝에서 2px 떨어지는 곳까지만(칸 사이 줄·옆 칸에 닿지 않게,
      // 완전히 밀착하지 않게) 그만큼 오른쪽으로 옮긴다. 소수점 자리 맞춤은 그대로이고, 기호가 넘치는 드문 값이 있으면(--pvm 이 양수) 그만큼 왼쪽으로 물린다.
      sec.style.setProperty('--pvm', '0px');
      let over = -Infinity;
      const rg = document.createRange();
      const rightOf = (el) => { rg.selectNodeContents(el); return rg.getBoundingClientRect().right; };
      const contentRight = (box) => box.getBoundingClientRect().right - parseFloat(getComputedStyle(box).paddingRight);  // 글자 영역의 오른쪽 끝
      grid.querySelectorAll('.pest-cell:not([hidden])').forEach((cell) => {
        const limit = contentRight(cell);
        cell.querySelectorAll('.pvd .pvt, .pvi .pvt').forEach((p) => { over = Math.max(over, rightOf(p) - limit); });
        cell.querySelectorAll('.pms').forEach((m) => { over = Math.max(over, m.getBoundingClientRect().right - limit); });
      });
      head.querySelectorAll('.pest-hc').forEach((hc) => { over = Math.max(over, rightOf(hc.querySelector('.pest-hu > span')) - contentRight(hc)); });
      if (!isFinite(over)) over = 0;
      sec.style.setProperty('--pvm', Math.floor(over * 10) / 10 + 'px');  // 칸 안쪽 여백 2px 는 그대로 비워 둔다: 가장 오른쪽 글자가 칸 오른쪽 끝에서 2px 떨어지게
    });
  }
  if (window.ResizeObserver) new ResizeObserver(layoutPestHeads).observe(detailBox);

  async function showPest(id) {
    let d;
    try { d = await getJson('/api/pest_detail?id=' + id); } catch (e) { return; }
    const defs = d.defs.map(t => `<p${/^[-‐‑–]/.test(t.trim()) ? ' class="pest-def-sub"' : ''}>${esc(t)}</p>`).join('');  // "- 농산물 : …" 같은 하위 항목은 들여쓴다
    const see = d.see ? `<div class="pest-see">이 농약은 ${d.see.id ? `<a href="#" class="pest-link" data-id="${d.see.id}">${esc(d.see.title)}</a>` : `<b>${esc(d.see.title)}</b>`}의 기준(개별 농산물·축·수산물의 잔류허용기준)에 따릅니다.</div>` : '';
    const notes = (d.notes || []).map(t => `<p class="pest-note">${esc(t)}</p>`).join('');
    const total = d.foods.length + d.animals.length;
    const filter = total > 12 ? `<input type="search" class="pest-filter" placeholder="식품명 검색" aria-label="식품명 검색" autocomplete="off">` : '';
    const body = `<div class="pest-defs">${defs}</div>${see}${notes}${filter}
      ${sectionHtml('농·임산물', d.foods, d.marks, 'plant')}${sectionHtml('축·수산물', d.animals, d.marks, 'animal')}
      ${!total && !d.see ? '<div class="empty-msg">식품별 기준이 없습니다.</div>' : ''}${legendHtml(d.marks)}`;
    showDetailHtml(`${esc(d.ko)}<span class="notice-h2-sub">${esc(d.en)}</span>`, body, 'p:' + id);
    layoutPestHeads();
  }

  async function showFood(name) {
    let d;
    try { d = await getJson('/api/pest_food?name=' + encodeURIComponent(name)); } catch (e) { return; }
    d.items.forEach((it, i) => { it.i = i; it.num = parseFloat(it.val); });
    // 열 제목을 누르면 그 열로 정렬한다(처음 누르면 오름차순, 같은 제목을 다시 누르면 내림차순). 정렬 중인 열의 제목 오른쪽에만 정렬 방향 화살표(▲ 오름차순 / ▼ 내림차순)가 보인다(화살표는 표시일 뿐 눌러도 아무 일이 없다)
    const th = (key, label, cls) => `<th${cls ? ` class="${cls}"` : ''}><span class="pest-th" data-sort="${key}"><span class="pest-thname" role="button" tabindex="0" title="누르면 정렬합니다">${label}</span><span class="pest-sortbtn" aria-hidden="true" hidden></span></span></th>`;
    const body = `<p class="pest-lead">이 식품에 잔류허용기준이 있는 농약 <b>${d.items.length}</b>종</p>
      <div class="pest-tools">
        <input type="search" class="pest-filter" placeholder="농약명 검색" aria-label="농약명 검색" autocomplete="off">
      </div>
      <table class="pest-table pest-food"><thead><tr>${th('ko', '농약명')}${th('en', '영문명')}${th('num', '기준<span class="thbr"></span>(mg/kg)', 'num')}</tr></thead><tbody></tbody></table>
      ${legendHtml(d.marks)}`;
    showDetailHtml(esc(d.name), body, 'f:' + name);
    const tb = detailBox.querySelector('.pest-table tbody');
    let sort = { key: 'ko', dir: 1 };  // 처음에는 농약명 오름차순
    const draw = () => {
      const rows = d.items.slice();
      const k = sort.key;
      rows.sort((x, y) => sort.dir * (k === 'num' ? x.num - y.num : (k === 'en' ? x.en.localeCompare(y.en, 'en') : x.ko.localeCompare(y.ko, 'ko'))) || x.i - y.i);
      detailBox.querySelectorAll('.pest-th').forEach(h => {
        const btn = h.querySelector('.pest-sortbtn');
        const on = h.dataset.sort === k;
        btn.hidden = !on;
        btn.textContent = on && sort.dir < 0 ? '▼' : '▲';  // (보이지 않는 열에도 글자를 넣어 두어 같은 자리를 차지하게 한다)
      });
      tb.innerHTML = rows.map(it => `<tr data-ko="${esc(it.ko)}" data-en="${esc(it.en)}"><td${it.ko.length >= 11 ? ' class="kobrk"' : ''}><a href="#" class="pest-link" data-id="${it.id}">${esc(it.ko)}</a></td><td class="en${/[^\s-]{13,}/.test(it.en) ? ' enbrk' : ''}">${esc(it.en)}</td><td class="num">${valueHtml(it.val, it.mark, d.marks)}</td></tr>`).join('');
      window.fitFoodMarks(tb.closest('table'));
      applyFilter();
      positionDetailResizer();  // 표를 채운 뒤 설명창 너비가 달라지므로 너비 조절선(양쪽 모서리) 위치를 다시 맞춘다
    };
    const filterEl = detailBox.querySelector('.pest-filter');
    const norm = (s) => (s || '').replace(/[\s\-]+/g, '').toLowerCase();
    function applyFilter() {
      const q = filterQuery(filterEl.value, norm);
      tb.querySelectorAll('tr').forEach(tr => { tr.hidden = !!q && !norm(tr.dataset.ko).includes(q) && !norm(tr.dataset.en).includes(q); });
      positionDetailResizer();  // 거른 결과에 따라 설명창 높이가 달라지므로 너비 조절선을 다시 맞춘다
    }
    filterEl.addEventListener('input', applyFilter);
    const head = detailBox.querySelector('.pest-table thead');
    const sortBy = (key) => {
      sort = key === sort.key ? { key, dir: -sort.dir } : { key, dir: 1 };
      draw();
    };
    head.addEventListener('click', (ev) => {
      const h = ev.target.closest('.pest-th');
      if (h && ev.target.closest('.pest-thname')) sortBy(h.dataset.sort);
    });
    head.addEventListener('keydown', (ev) => {
      const name = ev.target.closest('.pest-thname');
      if (name && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); sortBy(name.closest('.pest-th').dataset.sort); }
    });
    draw();
  }

  async function showRevoked(no) {
    let d;
    try { d = await getJson('/api/pest_revoked?no=' + no); } catch (e) { return; }
    showDetailHtml(`${esc(d.ko)}<span class="notice-h2-sub">${esc(d.en)}</span>`,
      `<div class="pest-defs"><p>◎ 잔류물의 정의 : ${esc(d.def)}</p></div><div class="pest-see">이 농약의 잔류허용기준은 <b>${esc(d.date)}</b> 폐지되었습니다.</div>`, 'r:' + no);
  }

  // 설명창 안의 동작: 농약명 링크, 식품명 거르기
  detailBox.addEventListener('click', (ev) => {
    const fl = ev.target.closest('.pest-foodlink');  // 농·임산물/축·수산물 이름: 검색칸에 넣어 검색하고 첫 결과(그 식품)의 설명창을 연다
    if (fl) {
      ev.preventDefault();
      const name = fl.dataset.name;
      closeDropdown();
      setMode('allow');
      input.value = name;
      ListPin.sync('pestTab');
      done = true;
      doSearch(name).then((data) => {
        if (!data) return;
        const f = data.food.find(x => x.name === name) || data.food[0];
        if (f) showFood(f.name);
        else if (data.pest[0]) showPest(data.pest[0].id);
      });
      return;
    }
    const a = ev.target.closest('.pest-link');
    if (!a) return;
    ev.preventDefault();
    showPest(Number(a.dataset.id));
  });
  detailBox.addEventListener('input', (ev) => {
    const f = ev.target.closest('.pest-filter');
    if (!f || !f.closest('.pest-doc').querySelector('.pest-grid')) return;
    const norm = (s) => (s || '').replace(/[\s\-]+/g, '').toLowerCase();
    const q = filterQuery(f.value, norm);
    detailBox.querySelectorAll('.pest-sec').forEach(sec => {
      let shown = 0;
      sec.querySelectorAll('.pest-cell').forEach(c => { const hit = !q || norm(c.dataset.n).includes(q); c.hidden = !hit; if (hit) shown += 1; });
      sec.querySelector('.pest-count').textContent = shown + (q ? ' / ' + sec.querySelectorAll('.pest-cell').length : '');
      sec.hidden = !shown;
    });
    layoutPestHeads();  // 거르면 열마다 채워지는 식품 수가 달라지므로 헤더행도 다시 맞춘다
    positionDetailResizer();  // 거른 결과에 따라 설명창 높이가 달라지므로 너비 조절선을 다시 맞춘다
  });

  function openRow(row) {
    if (!row) return;
    const k = row.dataset.kind;
    if (k === 'pest') showPest(Number(row.dataset.id));
    else if (k === 'food') showFood(row.dataset.name);
    else if (k === 'revoked') showRevoked(Number(row.dataset.no));
    else if (k === 'ex') window.showExempt('pest', Number(row.dataset.i));  // 면제물질: [별표 6] 설명(vet.js)
  }
  resultsBox.addEventListener('click', (ev) => openRow(ev.target.closest('.result-item')));
  dropdown.addEventListener('click', (ev) => {
    const row = ev.target.closest('.result-item');
    if (!row) return;
    // 목록에서 고른 항목: 검색칸에 이름을 채우고, 그 이름이 든 결과 카드를 보여 준 뒤 설명창에 연다
    if (ListPin.isPinned('pestTab')) {  // 고정 카드 목록: 목록은 그대로 두고 설명창만 연다(검색 결과 카드는 만들지 않는다)
      openRow(row);
      return;
    }
    const name = row.dataset.kind === 'food' ? row.dataset.name : row.querySelector('.rname').childNodes[0].textContent;
    closeDropdown();
    input.value = name;
    done = true;
    // 결과 카드가 먼저 자리를 잡은 뒤에 설명창을 연다(설명창이 먼저 열려 스크롤한 뒤 카드가 위에 끼어들면 설명창이 밀려 내려가 중간에 멈춰 보인다)
    Promise.resolve(doSearch(name)).catch(() => {}).then(() => openRow(row));
  });

  // ---- 검색칸·범위·▾ ------------------------------------------------------------
  scopeEl.addEventListener('change', (ev) => {
    makeExclusive(scopeEl, ev.target);
    clearTimeout(timer);
    closeDropdown();
    const q = input.value.trim();
    if (q) doSearch(q);
    else if (ListPin.isPinned('pestTab')) openDropdown();  // 고정 카드 목록은 고른 범위에 맞춰 다시 그린다
  });
  toggle.addEventListener('click', () => { if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });
  input.addEventListener('click', () => { if (ListPin.isPinned('pestTab')) return; if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });  // 검색칸을 누르면 전체 목록을 펼친다(펼쳐져 있으면 닫는다)
  input.addEventListener('input', () => {
    done = false;
    clearTimeout(timer);
    closeDropdown(true);
    const q = input.value.trim();
    navSet({ pq: q }, 'replace');  // 검색어는 글자마다 쌓지 않고 현재 기록만 고친다
    if (!q) { resultsBox.style.display = 'none'; resultsBox.innerHTML = ''; ListPin.sync('pestTab'); return; }  // 검색칸을 비우면 고정 카드 목록이 다시 보인다
    timer = setTimeout(() => doSearch(q), 200);
  });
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
    if (!data) return;
    if (isExempt()) {
      const first = data.groups && data.groups[0] && data.groups[0].items[0];
      if (first) window.showExempt('pest', first.i);
      return;
    }
    if (data.pest[0]) showPest(data.pest[0].id);
    else if (data.food[0]) showFood(data.food[0].name);
    else if (data.revoked && data.revoked[0]) showRevoked(data.revoked[0].no);
  });
  input.addEventListener('mousedown', () => { selectAllOnMouseUp = !!input.value && (done || document.activeElement !== input); });
  input.addEventListener('mouseup', (ev) => {
    if (!selectAllOnMouseUp) return;
    selectAllOnMouseUp = false;
    ev.preventDefault();
    input.select();
  });
  document.addEventListener('click', (ev) => { if (!ev.target.closest('#pestTab .search-box')) closeDropdown(); });
  setupDropdownKeys(dropdown, input, openDropdown, closeDropdown);
  setupCardClose(resultsBox, input);
  ListPin.register('pestTab', { dd: dropdown, toggle, input, anchor: scopeEl, open: openDropdown, hide: () => closeDropdown(true) });

  // 뒤로/앞으로 가기(app.js applyNav)에서 부른다: 그 시점의 검색어·검색 결과·설명창을 다시 그린다
  const setMode = (m) => scopeEl.querySelectorAll('input').forEach(i => { i.checked = i.value === m; });
  // 식품 원료 탭 설명창의 식품 명칭(fp.js)에서 부른다: 이 탭으로 옮기고 검색칸에 식품명을 채운 뒤, 결과 카드를 보여 주고 그 식품의 설명창을 연다
  window.openPestFood = async (name) => {
    activateTab('pestTab');
    setMode('allow');
    clearTimeout(timer);
    closeDropdown(true);
    input.value = name;
    done = true;
    Object.assign(navState, { tab: 'pestTab', pq: name });  // (탭을 옮긴 것만으로는 기록을 쌓지 않는다: 아래 showFood 가 쌓는 한 칸에 탭까지 담아, 뒤로 가기 한 번에 식품 원료 설명으로 돌아온다)
    ListPin.sync('pestTab');
    await Promise.resolve(doSearch(name)).catch(() => {});
    fitResultsHeight();
    showFood(name);
  };
  window.pestSetShown = (k) => { shownKey = k; markSelected(); };  // vet.js 의 면제물질 설명(showExempt)이 열릴 때 카드 줄 선택 표시를 맞춘다
  window.pestRestore = async (st) => {
    const exv = st.ev && st.ev.startsWith('pest:') ? st.ev : '';
    if (exv) setMode('exempt'); else if (st.pv) setMode('allow');
    const q = st.pq || '';
    if (input.value.trim() !== q) {
      clearTimeout(timer);
      closeDropdown();
      input.value = q;
      if (q) await doSearch(q);
      else { resultsBox.style.display = 'none'; resultsBox.innerHTML = ''; }
    }
    ListPin.sync('pestTab');
    if (st.pv && !st.view && !(st.pv === shownKey && detailBox.querySelector('.pest-doc'))) {  // (이미 같은 화면이면 다시 그리지 않는다)
      done = !!q;
      const kind = st.pv.slice(0, 1), val = st.pv.slice(2);
      if (kind === 'p') await showPest(Number(val));
      else if (kind === 'f') await showFood(val);
      else if (kind === 'r') await showRevoked(Number(val));
    }
    if (exv && !(window.exShownKey === 'x:' + exv && detailBox.querySelector('.ex-link'))) {
      done = !!q;
      await window.showExempt('pest', Number(exv.slice(5)));
    }
  };

  // 탭을 누르면 결과 카드 높이를 맞춘다(검색칸에 커서를 놓는 것은 fp.js 의 탭 처리가 한다)
  document.getElementById('pestTabBtn').addEventListener('click', fitResultsHeight);
})();
