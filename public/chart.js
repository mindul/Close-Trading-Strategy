// 누적수익률 꺾은선 차트 (의존성 없음). 컨테이너 실제 폭에 맞춰 그려 글자가 늘어나지 않고, 눈금·날짜·호버 값을 제공한다.
// drawChart(el, dates, [{name, color, vals}], { fmtDate }) — vals 는 dates 와 같은 길이의 % 값
function drawChart(el, dates, series, { fmtDate = (d) => d, unit = '%' } = {}) {
  const H = 280, PL = 52, PR = 16, PT = 14, PB = 30;
  const num = (v) => Number(v).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const draw = () => {
    const W = Math.max(320, el.clientWidth);
    const all = [0, ...series.flatMap((s) => s.vals)];
    let lo = Math.min(...all), hi = Math.max(...all);
    if (hi === lo) { hi += 1; lo -= 1; }
    const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const y0 = Math.floor(lo / step) * step, y1 = Math.ceil(hi / step) * step;
    const x = (i) => PL + (i / (dates.length - 1)) * (W - PL - PR);
    const y = (v) => PT + (1 - (v - y0) / (y1 - y0)) * (H - PT - PB);
    const ticks = []; for (let v = y0; v <= y1 + step / 2; v += step) ticks.push(v);
    const nx = Math.min(5, dates.length), xi = Array.from({ length: nx }, (_, k) => Math.round((k * (dates.length - 1)) / (nx - 1)));
    const grid = ticks.map((v) => `<line x1="${PL}" x2="${W - PR}" y1="${y(v)}" y2="${y(v)}" class="grid${v === 0 ? ' zero' : ''}"/><text x="${PL - 8}" y="${y(v) + 4}" text-anchor="end" class="axis">${num(v)}${unit}</text>`).join('');
    const xl = xi.map((i, k) => `<text x="${x(i)}" y="${H - 9}" class="axis" text-anchor="${k === 0 ? 'start' : k === nx - 1 ? 'end' : 'middle'}">${fmtDate(dates[i])}</text>`).join('');
    const lines = series.map((s) => `<polyline points="${s.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round"/>`).join('');
    const ends = series.map((s) => `<circle cx="${x(dates.length - 1)}" cy="${y(s.vals.at(-1))}" r="3.5" fill="${s.color}"/>`).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="누적수익률 차트: ${series.map((s) => `${s.name} 최종 ${num(s.vals.at(-1))}${unit}`).join(', ')}">
      ${grid}${xl}${lines}${ends}<line class="cross" y1="${PT}" y2="${H - PB}" hidden/><g class="dots"></g></svg><div class="ctip" hidden></div>`;
    const svg = el.querySelector('svg'), cross = svg.querySelector('.cross'), dots = svg.querySelector('.dots'), tip = el.querySelector('.ctip');
    const move = (ev) => {
      const r = svg.getBoundingClientRect(), px = ((ev.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(dates.length - 1, Math.round(((px - PL) / (W - PL - PR)) * (dates.length - 1))));
      cross.removeAttribute('hidden'); cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
      dots.innerHTML = series.map((s) => `<circle cx="${x(i)}" cy="${y(s.vals[i])}" r="4" fill="#fff" stroke="${s.color}" stroke-width="2"/>`).join('');
      tip.innerHTML = `<b>${fmtDate(dates[i])}</b>${series.map((s) => `<div><i style="background:${s.color}"></i>${s.name} ${s.vals[i] > 0 ? '+' : ''}${num(s.vals[i])}${unit}</div>`).join('')}`;
      tip.hidden = false;
      const left = (x(i) / W) * r.width, w = tip.offsetWidth;
      tip.style.left = `${left + w + 14 > r.width ? left - w - 10 : left + 10}px`;
    };
    const leave = () => { cross.setAttribute('hidden', ''); dots.innerHTML = ''; tip.hidden = true; };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerleave', leave);
  };
  draw();
  let lastW = el.clientWidth;
  new ResizeObserver(() => { if (el.clientWidth !== lastW) { lastW = el.clientWidth; draw(); } }).observe(el);
}
