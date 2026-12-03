/* 헤더 오른쪽 위 '다른 검색 사이트' 목록(▾ 버튼): 누르면 펼쳐지고, 바깥을 누르거나 Esc 를 누르면 닫힌다 */
(function () {
  var menu = document.getElementById('siteMenu'), btn = document.getElementById('siteMenuBtn'), list = document.getElementById('siteMenuList');
  if (!menu || !btn || !list) return;
  function set(open) { list.hidden = !open; btn.setAttribute('aria-expanded', open ? 'true' : 'false'); menu.classList.toggle('open', open); }
  btn.addEventListener('click', function (e) { e.stopPropagation(); set(list.hidden); });
  document.addEventListener('click', function (e) { if (!menu.contains(e.target)) set(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
})();
