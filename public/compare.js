// KRX vs NXT 비교 화면: 같은 종목·전략·파라미터를 두 시장의 일봉으로 각각 백테스트
const $ = (id) => document.getElementById(id);
const f = (n, d = 2) => (n == null ? '-' : Number(n).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : '');
const date = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COLOR = { krx: '#4f8cff', nxt: '#ffb35c' };
let meta, codes = [];

const naver = (code, name) =>
  `<a class="nm" href="https://stock.naver.com/domestic/stock/${encodeURIComponent(code)}/price" target="_blank" rel="noopener noreferrer" title="네이버 증권에서 열기">${esc(name)}</a>`;
let ctl = null;
const status = (m, err) => { $('status').textContent = m; $('status').className = 'status' + (err ? ' err' : ''); };
const getParams = () => Object.fromEntries([...document.querySelectorAll('#params input')].map((i) => [i.dataset.k, +i.value]));

function renderParams() {
  const s = meta.strategies[$('strategy').value];
  $('desc').textContent = s.desc;
  // 비교는 NXT 거래대금 규모에 맞춰 NXT 기본값을 쓴다 (양쪽에 동일하게 적용)
  $('params').innerHTML = Object.entries(s.params)
    .map(([k, o]) => `<label>${esc(o.label)}<input data-k="${k}" type="number" step="any" value="${s.nxt?.[k] ?? o.v}"></label>`)
    .join('');
}

function curveSvg(krx, nxt) {
  const dates = [...new Set([...krx, ...nxt].map((c) => c.d))].sort();
  if (dates.length < 2) return '';
  const series = (curve) => {
    const m = new Map(curve.map((c) => [c.d, (c.e - 1) * 100]));
    let last = 0;
    return dates.map((d) => (last = m.has(d) ? m.get(d) : last)); // 신호 없는 날은 직전 값 유지(현금)
  };
  const a = series(krx), b = series(nxt);
  const W = 900, H = 260, P = 30;
  const all = [0, ...a, ...b];
  const lo = Math.min(...all), hi = Math.max(...all);
  const x = (i) => P + (i / (dates.length - 1)) * (W - 2 * P);
  const y = (v) => H - P - ((v - lo) / (hi - lo || 1)) * (H - 2 * P);
  const line = (arr, c) => `<polyline points="${arr.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" stroke="#444" stroke-dasharray="4"/>
    ${line(a, COLOR.krx)}${line(b, COLOR.nxt)}
    <text x="${P}" y="14" fill="#a3abbd" font-size="11">누적수익률(%) · ${date(dates[0])} ~ ${date(dates.at(-1))}</text>
    <text x="${W - P}" y="${y(a.at(-1)) - 4}" fill="${COLOR.krx}" font-size="11" text-anchor="end">KRX ${f(a.at(-1), 1)}%</text>
    <text x="${W - P}" y="${y(b.at(-1)) + 12}" fill="${COLOR.nxt}" font-size="11" text-anchor="end">NXT ${f(b.at(-1), 1)}%</text>
  </svg>
  <div class="legend"><span><i style="background:${COLOR.krx}"></i>KRX (15:30 종가 → 09:00 시가)</span><span><i style="background:${COLOR.nxt}"></i>NXT (20:00 종가 → 08:00 시가)</span></div>`;
}

// 지표별 행: [라벨, 값 추출, 표시 포맷, 높을수록 좋은가]
const ROWS = [
  ['총 거래', (s) => s.trades, (v) => v + '건', null],
  ['승률', (s) => s.winRate, (v) => f(v, 1) + '%', true],
  ['평균 수익(비용 차감)', (s) => s.avgRet, (v) => f(v) + '%', true],
  ['평균 이익', (s) => s.avgWin, (v) => f(v, 1) + '%', true],
  ['평균 손실', (s) => s.avgLoss, (v) => f(v, 1) + '%', true],
  ['손익비(PF)', (s) => s.profitFactor, (v) => (v == null ? '∞' : f(v)), true],
  ['누적 수익률', (s) => s.totalRet, (v) => f(v, 1) + '%', true],
  ['최대 낙폭', (s) => s.mdd, (v) => f(v, 1) + '%', true],
];

function summaryTable(k, n) {
  const body = ROWS.map(([label, get, fmt, hiGood]) => {
    const a = get(k.stats), b = get(n.stats);
    const diff = a != null && b != null ? b - a : null;
    const better = hiGood == null || a == null || b == null || a === b ? '' : (b > a) === hiGood ? 'nxt' : 'krx';
    const valCls = (v) => (['누적 수익률', '평균 수익(비용 차감)'].includes(label) ? cls(v) : '');
    return `<tr><td>${label}</td>
      <td class="${valCls(a)} ${better === 'krx' ? 'best' : ''}">${fmt(a)}</td>
      <td class="${valCls(b)} ${better === 'nxt' ? 'best' : ''}">${fmt(b)}</td>
      <td class="${hiGood ? cls(diff) : ''}">${diff == null ? '-' : (diff > 0 ? '+' : '') + f(diff, label === '총 거래' ? 0 : 2)}</td></tr>`;
  }).join('');
  return `<h3>성과 요약</h3><div class="tablewrap"><table>
    <tr><th>지표</th><th style="color:${COLOR.krx}">KRX</th><th style="color:${COLOR.nxt}">NXT</th><th>NXT − KRX</th></tr>${body}</table></div>`;
}

function perStockTable(k, n) {
  const m = new Map();
  for (const r of k.byCode) m.set(r.code, { name: r.name, k: r });
  for (const r of n.byCode) m.set(r.code, { ...(m.get(r.code) || { name: r.name }), n: r });
  const rows = [...m.entries()].map(([code, v]) => ({ code, name: v.name, k: v.k, n: v.n, d: v.k && v.n ? v.n.avg - v.k.avg : null }));
  rows.sort((a, b) => (b.d ?? -1e9) - (a.d ?? -1e9));
  const cell = (r) => (r ? `${f(r.avg)}% <span class="tag">${r.n}건</span>` : '-');
  return `<h3>종목별 평균 수익률 (신호가 있었던 종목, NXT−KRX 차이순)</h3><div class="tablewrap"><table>
    <tr><th>종목</th><th>코드</th><th style="color:${COLOR.krx}">KRX</th><th style="color:${COLOR.nxt}">NXT</th><th>차이</th></tr>
    ${rows.map((r) => `<tr><td>${naver(r.code, r.name)}</td><td>${r.code}</td>
      <td class="${cls(r.k?.avg)}">${cell(r.k)}</td><td class="${cls(r.n?.avg)}">${cell(r.n)}</td>
      <td class="${cls(r.d)}">${r.d == null ? '-' : (r.d > 0 ? '+' : '') + f(r.d)}</td></tr>`).join('')}
  </table></div>`;
}

function picksBlock(p) {
  const kc = new Set(p.krx.map((x) => x.code)), nc = new Set(p.nxt.map((x) => x.code));
  const list = (arr, other) => (arr.length
    ? arr.map((x) => `<div>${naver(x.code, x.name)} <span class="${cls(x.gain)}">${f(x.gain)}%</span>${other.has(x.code) ? '<span class="tag">양쪽</span>' : ''}</div>`).join('')
    : '<span class="desc">없음</span>');
  return `<h3>최신 봉 기준 후보 비교</h3><div class="two">
    <div class="card"><small>KRX 후보 (기준일 ${p.krxAsOf ? date(p.krxAsOf) : '-'})</small>${list(p.krx, nc)}</div>
    <div class="card"><small>NXT 후보 (기준일 ${p.nxtAsOf ? date(p.nxtAsOf) : '-'})</small>${list(p.nxt, kc)}</div></div>`;
}

async function run() {
  if (!codes.length) { status('비교할 종목이 없습니다. 넥스트레이드 페이지에서 종목을 선택하세요.', true); return; }
  $('btnCmp').disabled = true;
  $('btnStop').disabled = false;
  ctl = new AbortController();
  status('KRX·NXT 일봉을 불러와 비교 중… (처음에는 종목당 몇 초 걸립니다)');
  $('out').innerHTML = '';
  try {
    const r = await fetch('/api/compare', {
      method: 'POST',
      body: JSON.stringify({
        strategy: $('strategy').value, params: getParams(), codes,
        opt: { exit: $('exit').value, tp: +$('tp').value, sl: +$('sl').value, cost: +$('cost').value, maxPos: +$('maxPos').value },
      }),
      signal: ctl.signal,
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    status(`${j.universeSize}종목 · 비교 기간 ${date(j.from)} 이후 신호${j.errors.length ? ` · 조회 실패 ${j.errors.length}건` : ''}`);
    if (!j.krx.stats.trades && !j.nxt.stats.trades) { $('out').innerHTML = '<p>양쪽 모두 신호가 없었습니다. 조건을 완화해 보세요.</p>'; return; }
    $('out').innerHTML = curveSvg(j.krx.curve, j.nxt.curve) + summaryTable(j.krx, j.nxt) + picksBlock(j.picks) + perStockTable(j.krx, j.nxt);
  } catch (e) {
    if (e.name === 'AbortError') status('중지했습니다.');
    else status(e.message, true);
  } finally {
    ctl = null;
    $('btnCmp').disabled = false;
    $('btnStop').disabled = true;
  }
}

(async () => {
  meta = await (await fetch('/api/meta')).json();
  $('mode').textContent = meta.mode === 'real' ? 'KIS 실전 서버 (시세 조회)' : 'KIS 모의 서버';
  if (meta.mode === 'real') $('mode').classList.add('warn');
  $('strategy').innerHTML = Object.entries(meta.strategies).map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('');
  $('exit').innerHTML = Object.entries(meta.exits).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('strategy').onchange = renderParams;
  $('exit').onchange = () => ($('tpslRow').style.display = $('exit').value === 'tpsl' ? '' : 'none');
  $('exit').onchange();
  renderParams();
  try { codes = JSON.parse(localStorage.getItem('nxtSel')) || []; } catch { codes = []; }
  if (!codes.length) { // 아직 NXT 페이지에서 선택한 적이 없으면 풀 상위 30종목을 기본값으로 사용
    try {
      const p = await (await fetch('/api/nxt/pool', { method: 'POST', body: '{}' })).json();
      codes = (p.list || []).slice(0, 30).map((x) => x.code);
    } catch {}
  }
  $('selInfo').textContent = `선택된 종목 ${codes.length}개`;
  $('btnCmp').onclick = run;
  $('btnStop').onclick = () => ctl?.abort();
})();
