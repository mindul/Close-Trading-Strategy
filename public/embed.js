// 메인 앱(KIS Trading App)의 iframe 안에서 열렸을 때(?embed=1)만 동작한다.
//  - 바깥 앱과 겹치는 제목·메뉴를 숨기고(.embed), 내용 높이를 부모에 알려 이중 스크롤을 없앤다
//  - 앱 안 링크(/nxt.html 등)는 iframe 안에서 이동하지 않고 부모의 탭 전환을 요청한다
//  - 조회·백테스트가 진행 중인지 부모에 알려 메뉴에 표시하게 한다
(() => {
  if (!location.search.includes('embed=1')) return;
  document.documentElement.classList.add('embed');
  const send = (m) => parent.postMessage({ ct: true, ...m }, '*'); // 높이·경로·진행 여부뿐이라 민감 정보 없음

  document.addEventListener('DOMContentLoaded', () => {
    let last = 0;
    const height = () => {
      const h = Math.ceil(document.body.getBoundingClientRect().height);
      if (h > 0 && h !== last) { last = h; send({ type: 'height', h }); }
    };
    new ResizeObserver(height).observe(document.body);
    height();

    const stop = document.getElementById('btnStop');
    if (stop) {
      const busy = () => send({ type: 'busy', busy: !stop.disabled });
      new MutationObserver(busy).observe(stop, { attributes: true, attributeFilter: ['disabled'] });
    }
  });

  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="/"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    send({ type: 'nav', path: a.getAttribute('href').split('?')[0] });
  });
})();
