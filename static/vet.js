// ---- 식품 검색(/fp)의 탭 '동물용의약품'([별표 5] 식품 중 동물용의약품의 잔류허용기준)과 '설정불필요 물질'([별표 6] 잔류허용기준 설정이 필요없는 물질) ----
// pest.js 와 같은 짜임: 검색칸 하나에서 이름을 찾고, 카드(또는 ▾ 목록)를 누르면 오른쪽 설명창에 내용을 보여 준다.
// fp.js 의 detailBox, _showDetailBox, setupDropdownKeys, escapeHtml, refreshDetailZoomUi, dismissKeyboard, navSet, navRestoring, positionDetailResizer 를 그대로 쓴다.
// 데이터는 서버(/api/vet_*, /api/exempt_*)가 vetdrug_mrl.json, exempt_list.json 에서 읽어 준다.
(function () {
  const esc = escapeHtml;
  const cache = {};
  const getJson = async (url, keep = true) => {
    if (keep && cache[url]) return cache[url];
    const res = await fetch(url);
    if (!res.ok) throw new Error(url);
    const data = await res.json();
    if (keep) cache[url] = data;
    return data;
  };
  const JAMO_ONLY = /^[ㄱ-ㆎ\s]+$/;  // 글자가 되다 만 자음·모음만 있으면(한글을 치는 도중) 거르지 않고 전체를 보여 준다
  const filterQuery = (value, norm) => (JAMO_ONLY.test(value) ? '' : norm(value));
  const norm = (s) => (s || '').replace(/[\s\-]+/g, '').toLowerCase();
  const MARK_RE = /†/g;

  // 기준 수치: 소수점 위치를 모든 값에서 같게(정수부는 오른쪽, 소수부는 왼쪽 맞춤), 표시 기호(†)는 수치 바로 뒤. '불검출' 같은 글자는 그대로
  function valueHtml(val, mark, marks) {
    const sup = (mark || '').match(MARK_RE) || [];
    const [ip, dp] = String(val).split('.');
    const mk = sup.length ? `<span class="pms">${sup.map(t => `<sup class="pm" title="${esc((marks && marks[t]) || '')}">${esc(t)}</sup>`).join('')}</span>` : '';
    return `<span class="pvw"><span class="pv"><span class="pvi"><span class="pvt">${esc(ip)}${dp ? '' : mk}</span></span><span class="pvd">${dp ? `<span class="pvt">.${esc(dp)}${mk}</span>` : ''}</span></span></span>`;
  }
  function legendHtml(marks) {
    const keys = Object.keys(marks || {});
    if (!keys.length) return '';
    const clean = (t) => (t || '').replace(/^상기\s*†\s*표시된 기준은\s*/, '');
    return `<div class="pest-legend"><b>표시 기호</b>${keys.map(k => `<p><span class="pm-key">${esc(k)}</span><span class="pm-txt">${esc(clean(marks[k]))}</span></p>`).join('')}</div>`;
  }

  // 설명창 그리기: 이름(제목), 오른쪽 위 배지, 본문. navKey 는 기록(navState)에 남길 항목
  function showDetailHtml(titleHtml, badge, bodyHtml, navPatch) {
    detailBox.classList.remove('sensory-mode');
    detailBox.dataset.itemId = '';
    detailBox.dataset.itemName = '';
    detailBox.innerHTML = `
      <div class="detail-header">
        <div class="detail-title-row">
          <div class="detail-name-line">
            <h2>${titleHtml}<span class="source-badge">${badge}</span></h2>
            <span class="detail-name-gap" aria-hidden="true"></span>
            <div class="detail-zoom" role="group" aria-label="글자 크기">
              <button type="button" class="detail-zoom-btn" data-dir="-1" aria-label="글자 작게">가−</button>
              <span class="detail-zoom-pct" aria-live="polite">100%</span>
              <button type="button" class="detail-zoom-btn" data-dir="1" aria-label="글자 크게">가+</button>
            </div>
          </div>
        </div>
      </div>
      <div class="pest-doc vet-doc">${bodyHtml}</div>`;
    refreshDetailZoomUi();
    if (navRestoring) {
      detailBox.classList.add('show');
      detailPlaceholder.classList.add('hide');
      positionDetailResizer();
    } else {
      _showDetailBox();
    }
    navSet(navPatch);
  }

  // ---- 탭 하나의 검색칸·▾ 목록·카드 틀(공통) ---------------------------------------------------------------------
  // cfg: { tab, key(navState 의 설명창 항목 이름: vv/ev), qkey(검색어 이름: vq/eq), searchUrl(q, sc), cards(data, sc) -> html,
  //        listHtml(sc) -> html, openRow(row), rowName(row), first(data) -> row 정보, emptyScope }
  function makeTab(cfg) {
    const root = document.getElementById(cfg.tab);
    const input = root.querySelector('.search-box input');
    const toggle = root.querySelector('.combo-toggle');
    const dropdown = root.querySelector('.combo-dropdown');
    const scopeEl = root.querySelector('.search-scope');
    const resultsBox = root.querySelector('.results');
    const T = { shownKey: '', input };
    let timer = null, seq = 0, done = false, selectAllOnMouseUp = false, openToken = 0;
    // 검색 범위(배타적 선택): 잔류허용 = 해당 별표(5)에서 찾는다 / 면제물질 = [별표 6]의 해당 목록에서만 찾는다
    const scopes = () => (scopeEl.querySelector('input[value=exempt]:checked') ? ['exempt'] : ['allow']);

    T.fitResultsHeight = function () {
      const groups = [...resultsBox.querySelectorAll('.result-group')];
      if (!groups.length || resultsBox.style.display === 'none') return;
      const top = groups[0].getBoundingClientRect().top;
      if (top <= 0) return;
      const avail = window.innerHeight - top - 24 - 48 * (groups.length - 1);
      groups.forEach(g => { g.style.maxHeight = Math.max(160, avail / groups.length) + 'px'; });
    };
    window.addEventListener('resize', T.fitResultsHeight);
    T.markSelected = function () {
      [resultsBox, dropdown].forEach(box => box.querySelectorAll('.result-item').forEach(el => el.classList.toggle('selected', !!T.shownKey && el.dataset.key === T.shownKey)));
    };
    const clearResults = () => { resultsBox.style.display = 'none'; resultsBox.innerHTML = ''; };
    T.doSearch = async function (q) {
      const my = ++seq;
      const sc = scopes();
      if (!sc.length) { resultsBox.style.display = 'flex'; resultsBox.innerHTML = `<div class="result-group"><div class="empty-msg">${cfg.emptyScope}</div></div>`; return null; }
      const data = await getJson(cfg.searchUrl(q, sc), false);
      if (my === seq) {
        resultsBox.style.display = 'flex';
        resultsBox.innerHTML = cfg.cards(data, sc);
        T.markSelected();
        T.fitResultsHeight();
      }
      return data;
    };
    function closeDropdown() {
      openToken += 1;
      dropdown.style.display = 'none';
      syncDropdownOpenClass();
    }
    async function openDropdown() {
      const my = ++openToken;
      const sc = scopes();
      const html = sc.length ? await cfg.listHtml(sc) : `<div class="empty-msg">${cfg.emptyScope}</div>`;
      if (my !== openToken) return;
      dropdown.innerHTML = html;
      dropdown.scrollTop = 0;
      dropdown.style.display = 'block';
      syncDropdownOpenClass();
      T.markSelected();
      if (window.matchMedia('(max-width: 860px)').matches) input.closest('.search-box').scrollIntoView({ block: 'start', behavior: 'instant' });
      fitDropdownHeight();
    }
    T.closeDropdown = closeDropdown;
    resultsBox.addEventListener('click', (ev) => { const row = ev.target.closest('.result-item'); if (row) cfg.openRow(row); });
    dropdown.addEventListener('click', (ev) => {
      const row = ev.target.closest('.result-item');
      if (!row) return;
      // 목록에서 고른 항목: 검색칸에 이름을 채우고, 그 이름이 든 결과 카드를 보여 준 뒤 설명창에 연다
      closeDropdown();
      input.value = cfg.rowName(row);
      done = true;
      T.doSearch(input.value);
      cfg.openRow(row);
    });
    scopeEl.addEventListener('change', (ev) => {
      makeExclusive(scopeEl, ev.target);
      clearTimeout(timer);
      closeDropdown();
      const q = input.value.trim();
      if (q && !JAMO_ONLY.test(q)) T.doSearch(q);
    });
    toggle.addEventListener('click', () => { if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });
    input.addEventListener('click', () => { if (dropdown.style.display === 'block') closeDropdown(); else openDropdown(); });
    input.addEventListener('input', () => {
      done = false;
      clearTimeout(timer);
      closeDropdown();
      const q = input.value.trim();
      navSet({ [cfg.qkey]: q }, 'replace');
      if (!q || JAMO_ONLY.test(q)) { clearResults(); return; }
      timer = setTimeout(() => T.doSearch(q), 200);
    });
    input.addEventListener('keydown', async (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      clearTimeout(timer);
      const q = input.value.trim();
      if (!q || JAMO_ONLY.test(q)) return;
      closeDropdown();
      dismissKeyboard(input);
      const data = await T.doSearch(q);
      done = true;
      if (data) { const first = cfg.first(data); if (first) cfg.openRow(first); }
    });
    input.addEventListener('mousedown', () => { selectAllOnMouseUp = !!input.value && (done || document.activeElement !== input); });
    input.addEventListener('mouseup', (ev) => {
      if (!selectAllOnMouseUp) return;
      selectAllOnMouseUp = false;
      ev.preventDefault();
      input.select();
    });
    document.addEventListener('click', (ev) => { if (!ev.target.closest('#' + cfg.tab + ' .search-box')) closeDropdown(); });
    setupDropdownKeys(dropdown, input, openDropdown, closeDropdown);
    document.querySelector('.tab-btn[data-tab="' + cfg.tab + '"]').addEventListener('click', T.fitResultsHeight);
    // 뒤로/앞으로 가기에서 부른다: 그 시점의 검색어·검색 결과를 다시 그린다
    T.restoreSearch = async function (q) {
      if (input.value.trim() === q) return;
      clearTimeout(timer);
      closeDropdown();
      input.value = q;
      if (q && !JAMO_ONLY.test(q)) await T.doSearch(q); else clearResults();
    };
    T.setDone = (v) => { done = v; };
    T.setMode = (m) => scopeEl.querySelectorAll('input').forEach(i => { i.checked = i.value === m; });
    return T;
  }

  // =========================================================================================================
  // 동물용의약품([별표 5])
  // =========================================================================================================
  const drugRow = (x) => `<div class="result-item pest-row" data-kind="drug" data-id="${x.id}" data-key="d:${x.id}">
      <span class="rname" title="${esc(x.ko)} ${esc(x.en)}">${esc(x.ko)}<span class="pest-en">${esc(x.en)}</span></span>
      <span class="pest-n">${esc(x.cat)}</span></div>`;
  const vfoodRow = (f) => `<div class="result-item pest-row" data-kind="food" data-name="${esc(f.name)}" data-key="f:${esc(f.name)}">
      <span class="rname">${esc(f.name)}</span><span class="pest-n">약품 ${f.n}</span></div>`;
  const card = (label, rows, empty) => `<div class="result-group">
      <div class="group-label">${label} (${rows.length})</div>
      ${rows.length ? rows.join('') : `<div class="empty-msg">${empty}</div>`}</div>`;
  const NONE = '검색 결과가 없습니다.';

  const exRow = (key, it) => `<div class="result-item pest-row" data-kind="ex" data-gkey="${key}" data-i="${it.i}" data-key="x:${key}:${it.i}">
      <span class="rname" title="${esc(it.ko)}${it.en ? ' ' + esc(it.en) : ''}">${esc(it.ko)}${it.en ? `<span class="pest-en">${esc(it.en)}</span>` : ''}</span><span class="pest-n">면제</span></div>`;
  const EX_TITLE = '잔류허용기준 설정이 필요없는 동물용의약품';

  const V = makeTab({
    tab: 'vetTab', key: 'vv', qkey: 'vq', emptyScope: '검색 범위를 선택하세요.',
    searchUrl: (q, sc) => (sc[0] === 'exempt' ? '/api/exempt_search?scope=vet&q=' : '/api/vet_search?scope=drug,food&q=') + encodeURIComponent(q),
    cards(data, sc) {
      if (sc[0] === 'exempt') {
        const items = data.groups && data.groups[0] ? data.groups[0].items : [];
        return card(EX_TITLE, items.map(it => exRow('vet', it)), NONE);
      }
      let html = '';
      if (data.drug.length) html += card('동물용의약품', data.drug.map(drugRow), NONE);
      if (data.food.length) html += card('식품', data.food.map(vfoodRow), NONE);
      if (!data.drug.length && !data.food.length) html = `<div class="result-group"><div class="empty-msg">${NONE}</div></div>`;
      return html;
    },
    async listHtml(sc) {
      if (sc[0] === 'exempt') {
        const g = (await getJson('/api/exempt_list')).find(x => x.key === 'vet');
        return `<div class="group-label">${EX_TITLE} 전체 목록 (${g.items.length})</div>${g.items.map(it => exRow('vet', it)).join('')}`;
      }
      const [drugs, foods] = await Promise.all([getJson('/api/vet_list'), getJson('/api/vet_foods')]);
      return `<div class="group-label">동물용의약품 전체 목록 (${drugs.length})</div>${drugs.map(drugRow).join('')}<div class="group-label">식품 전체 목록 (${foods.length})</div>${foods.map(vfoodRow).join('')}`;
    },
    openRow(row) {
      if (row.dataset.kind === 'drug') showDrug(Number(row.dataset.id));
      else if (row.dataset.kind === 'food') showVFood(row.dataset.name);
      else if (row.dataset.kind === 'ex') showExempt('vet', Number(row.dataset.i));
    },
    rowName: (row) => (row.dataset.kind === 'food' ? row.dataset.name : row.querySelector('.rname').childNodes[0].textContent),
    first: (data) => {
      if (data.groups) { const g = data.groups[0]; return g && g.items[0] ? { dataset: { kind: 'ex', i: g.items[0].i } } : null; }
      if (data.drug[0]) return { dataset: { kind: 'drug', id: data.drug[0].id } };
      if (data.food[0]) return { dataset: { kind: 'food', name: data.food[0].name } };
      return null;
    },
  });
  window.vetSetShown = (k) => { V.shownKey = k; V.markSelected(); };

  const SPECIES = ['소', '돼지', '말', '양', '염소', '사슴', '토끼', '가금', '닭', '오리', '칠면조'];
  const PARTS = ['근육', '지방', '간', '신장', '폐장'];
  const FOOD_RE = new RegExp('^(' + SPECIES.join('|') + ')(근육|지방/피부|지방|간|신장|폐장)$');

  // 동물 종류(행) x 부위(열) 표 + 그 밖의 식품(유·알·어류 …) 표
  function drugTables(rows, marks) {
    const grid = {}, other = [];
    rows.forEach(r => {
      const m = FOOD_RE.exec(r[0]);
      if (!m) { other.push(r); return; }
      const part = m[2] === '지방/피부' ? '지방' : m[2];
      (grid[m[1]] = grid[m[1]] || {})[part] = { name: r[0], val: r[1], mark: r[2], skin: m[2] === '지방/피부' };
    });
    const sp = SPECIES.filter(s => grid[s]);
    const parts = PARTS.filter(p => sp.some(s => grid[s][p]));
    let html = '';
    if (sp.length) {
      html += `<section class="pest-sec"><h3>식육·부산물</h3><span class="vet-unit">기준 mg/kg</span>
        <table class="pest-table vet-matrix"><thead><tr><th>동물</th>${parts.map(p => `<th class="num vhd"><span class="vh"><span class="vht">${p}</span></span></th>`).join('')}</tr></thead><tbody>
        ${sp.map(s => `<tr><td>${esc(s)}</td>${parts.map(p => {
          const c = grid[s][p];
          return c ? `<td class="num vet-cell" data-food="${esc(c.name)}" title="${esc(c.name)} — 이 식품의 다른 동물용의약품 보기">${valueHtml(c.val, c.mark, marks)}${c.skin ? '<small class="vet-skin">피부 포함</small>' : ''}</td>` : '<td class="num vet-none">-</td>';
        }).join('')}</tr>`).join('')}</tbody></table></section>`;
    }
    if (other.length) {
      html += `<section class="pest-sec"><h3>그 밖의 식품</h3><span class="pest-count">${other.length}</span>
        <table class="pest-table"><thead><tr><th>식품</th><th class="num vhd"><span class="vh"><span class="vht">기준(mg/kg)</span></span></th></tr></thead><tbody>
        ${other.map(r => `<tr><td><a href="#" class="fp-lnk vet-food-link" data-food="${esc(r[0])}">${esc(r[0])}</a></td><td class="num">${valueHtml(r[1], r[2], marks)}</td></tr>`).join('')}</tbody></table></section>`;
    }
    return html;
  }

  async function showDrug(id) {
    let d;
    try { d = await getJson('/api/vet_detail?id=' + id); } catch (e) { return; }
    const defs = d.defs.map(t => `<p>◎ 잔류물의 정의 : ${esc(t)}</p>`).join('');
    const see = d.see ? `<div class="pest-see">${d.see_id !== null ? `<a href="#" class="fp-lnk vet-drug-link" data-id="${d.see_id}">${esc(d.see.replace(/\s*잔류허용기준에 따른다\.?/, ''))}</a>` : esc(d.see.replace(/\s*잔류허용기준에 따른다\.?/, ''))}의 잔류허용기준에 따릅니다.</div>` : '';
    const notes = d.notes.map(t => `<p class="pest-note">* ${esc(t)}</p>`).join('');
    const body = `<div class="fp-chips"><span class="fp-chip">${esc(d.cat)}</span><span class="fp-chip no">번호 ${d.no}</span></div>
      <div class="pest-defs">${defs}${d.extra ? `<p>${esc(d.extra.replace(/^〔|〕$/g, ''))}</p>` : ''}</div>${see}${notes}
      ${drugTables(d.rows, d.marks)}
      ${!d.rows.length && !d.see ? '<div class="empty-msg">식품별 기준이 없습니다.</div>' : ''}${legendHtml(d.marks)}`;
    showDetailHtml(`${esc(d.ko)}<span class="notice-h2-sub">${esc(d.en)}</span>`, '별표 5', body, { vv: 'd:' + id, vq: V.input.value.trim(), view: null });
    V.shownKey = 'd:' + id;
    V.markSelected();
  }

  async function showVFood(name) {
    let d;
    try { d = await getJson('/api/vet_food?name=' + encodeURIComponent(name)); } catch (e) { return; }
    d.items.forEach((it, i) => { it.i = i; it.num = it.val === '불검출' ? -1 : parseFloat(it.val); });
    const th = (key, label, cls) => `<th${cls ? ` class="${cls}"` : ''}><span class="pest-th" data-sort="${key}"><span class="pest-thname" role="button" tabindex="0" title="누르면 정렬합니다">${label}</span><span class="pest-sortbtn" aria-hidden="true" hidden></span></span></th>`;
    const body = `<p class="pest-lead">이 식품에 잔류허용기준이 있는 동물용의약품 <b>${d.items.length}</b>종</p>
      <div class="pest-tools"><input type="search" class="pest-filter" placeholder="약품명 검색" aria-label="약품명 검색" autocomplete="off"></div>
      <table class="pest-table"><thead><tr>${th('ko', '약품명')}${th('en', '영문명')}${th('cat', '용도')}${th('num', '기준(mg/kg)', 'num')}</tr></thead><tbody></tbody></table>
      ${legendHtml(d.marks)}`;
    showDetailHtml(esc(d.name), '별표 5', body, { vv: 'f:' + name, vq: V.input.value.trim(), view: null });
    V.shownKey = 'f:' + name;
    V.markSelected();
    const tb = detailBox.querySelector('.pest-table tbody');
    let sort = { key: 'ko', dir: 1 };
    const filterEl = detailBox.querySelector('.pest-filter');
    function applyFilter() {
      const q = filterQuery(filterEl.value, norm);
      tb.querySelectorAll('tr').forEach(tr => { tr.hidden = !!q && !norm(tr.dataset.ko).includes(q) && !norm(tr.dataset.en).includes(q); });
      positionDetailResizer();
    }
    const draw = () => {
      const rows = d.items.slice();
      const k = sort.key;
      rows.sort((x, y) => sort.dir * (k === 'num' ? x.num - y.num : x[k].localeCompare(y[k], k === 'en' ? 'en' : 'ko')) || x.i - y.i);
      detailBox.querySelectorAll('.pest-th').forEach(h => {
        const btn = h.querySelector('.pest-sortbtn');
        const on = h.dataset.sort === k;
        btn.hidden = !on;
        btn.textContent = on && sort.dir < 0 ? '▼' : '▲';
      });
      tb.innerHTML = rows.map(it => `<tr data-ko="${esc(it.ko)}" data-en="${esc(it.en)}"><td><a href="#" class="fp-lnk vet-drug-link" data-id="${it.id}">${esc(it.ko)}</a></td><td class="en">${esc(it.en)}</td><td>${esc(it.cat)}</td><td class="num">${valueHtml(it.val, it.mark, d.marks)}</td></tr>`).join('');
      applyFilter();
    };
    filterEl.addEventListener('input', applyFilter);
    const head = detailBox.querySelector('.pest-table thead');
    const sortBy = (key) => { sort = key === sort.key ? { key, dir: -sort.dir } : { key, dir: 1 }; draw(); };
    head.addEventListener('click', (ev) => { const h = ev.target.closest('.pest-th'); if (h && ev.target.closest('.pest-thname')) sortBy(h.dataset.sort); });
    head.addEventListener('keydown', (ev) => {
      const name = ev.target.closest('.pest-thname');
      if (name && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); sortBy(name.closest('.pest-th').dataset.sort); }
    });
    draw();
  }

  // 설명창 안의 동작: 약품명 링크, 식품 이름(표의 칸·링크)
  detailBox.addEventListener('click', (ev) => {
    const a = ev.target.closest('.vet-drug-link');
    if (a) { ev.preventDefault(); showDrug(Number(a.dataset.id)); return; }
    const f = ev.target.closest('.vet-food-link, .vet-cell');
    if (f) { ev.preventDefault(); showVFood(f.dataset.food); }
  });

  window.vetRestore = async (st) => {
    const exv = st.ev && st.ev.startsWith('vet:') ? st.ev : '';
    if (exv) V.setMode('exempt'); else if (st.vv) V.setMode('allow');
    await V.restoreSearch(st.vq || '');
    if (st.vv && !(st.vv === V.shownKey && detailBox.querySelector('.vet-doc'))) {
      V.setDone(!!st.vq);
      const kind = st.vv.slice(0, 1), val = st.vv.slice(2);
      if (kind === 'd') await showDrug(Number(val));
      else if (kind === 'f') await showVFood(val);
    }
    if (exv && !(window.exShownKey === 'x:' + exv && detailBox.querySelector('.ex-link'))) {
      V.setDone(!!st.vq);
      await showExempt('vet', Number(exv.slice(4)));
    }
  };

  // =========================================================================================================
  // 설정이 필요없는 물질([별표 6]): '면제물질'을 고른 검색(농약 탭=농약 목록, 동물용의약품 탭=동물용의약품 목록)이 여는 설명창
  // =========================================================================================================
  const GROUP_LABEL = { pest: '농약(유효성분)', vet: '동물용의약품', herb: '생약재' };
  const bpName = (bp, grp) => (bp === 3 ? '별표 3' : `별표 ${bp} · ${grp}`);

  async function showExempt(key, i) {
    let d, all;
    try { [d, all] = await Promise.all([getJson(`/api/exempt_detail?key=${key}&i=${i}`), getJson('/api/exempt_list')]); } catch (e) { return; }
    const group = all.find(g => g.key === key);
    const name = d.en ? `${esc(d.ko)}<span class="notice-h2-sub">${esc(d.en)}</span>` : esc(d.ko);
    let rel = '';
    if (d.herbs) {  // '생약재*' 항목: 같은 별표 6 의 생약재 목록(72종)을 함께 보여 준다
      rel = `<section class="pest-sec"><h3>생약재 <span class="pest-count">${d.herbs.length}</span></h3>
        <div class="pest-grid">${d.herbs.map(h => `<div class="pest-cell"><span class="pn">${esc(h.ko)}${h.en ? `<small class="pest-en">${esc(h.en)}</small>` : ''}</span></div>`).join('')}</div></section>`;
    }
    const body = `<div class="fp-chips"><span class="fp-chip">면제물질</span><span class="fp-chip no">${esc(GROUP_LABEL[key])} ${d.i + 1} / ${d.total}</span></div>
      <div class="pest-see">이 물질은 <b>잔류허용기준 설정이 필요없는 물질</b>(별표 6)의 ${esc(GROUP_LABEL[key])} 목록에 올라 있습니다.</div>
      ${d.extra ? `<p class="pest-note">${esc(d.extra)}</p>` : ''}${rel}
      <section class="pest-sec"><h3>${esc(GROUP_LABEL[key])} 전체 <span class="pest-count">${group.items.length}</span></h3>
        <div class="pest-grid">${group.items.map(it => `<div class="pest-cell${it.i === d.i ? ' ex-cur' : ''}"><a href="#" class="fp-lnk ex-link" data-key="${key}" data-i="${it.i}">${esc(it.ko)}</a></div>`).join('')}</div></section>`;
    const qkey = key === 'pest' ? 'pq' : 'vq';
    const inp = key === 'pest' ? document.getElementById('pestInput') : V.input;
    showDetailHtml(name, '별표 6', body, { ev: `${key}:${i}`, [qkey]: inp.value.trim(), view: null });
    window.exShownKey = `x:${key}:${i}`;
    if (window.pestSetShown) window.pestSetShown(key === 'pest' ? window.exShownKey : '');
    window.vetSetShown(key === 'vet' ? window.exShownKey : '');
  }
  window.showExempt = showExempt;

  detailBox.addEventListener('click', (ev) => {
    const a = ev.target.closest('.ex-link');
    if (a) { ev.preventDefault(); showExempt(a.dataset.key, Number(a.dataset.i)); return; }
    const m = ev.target.closest('.ex-item-link');
    if (m) { ev.preventDefault(); showItem(Number(m.dataset.i)); }  // 식품원료 검색 탭의 원료로(fp.js)
  });
})();
