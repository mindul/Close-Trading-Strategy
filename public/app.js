const $ = (id) => document.getElementById(id);
let meta;
const MARKET = document.body.dataset.market || 'KRX';
const NXT = MARKET === 'NXT';

const f = (n, d = 2) => (n == null ? '-' : Number(n).toLocaleString('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d }));
const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : ''); // 한국식: 상승=빨강
const date = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const naver = (code, name) =>
  `<a class="nm" href="https://stock.naver.com/domestic/stock/${encodeURIComponent(code)}/price" target="_blank" rel="noopener noreferrer" title="네이버 증권에서 열기">${esc(name)}</a>`;

function status(msg, err) { const s = $('status'); s.textContent = msg; s.className = 'status' + (err ? ' err' : ''); }

function renderParams() {
  const s = meta.strategies[$('strategy').value];
  $('desc').textContent = s.desc;
  $('params').innerHTML = Object.entries(s.params)
    .map(([k, o]) => `<label>${esc(o.label)}<input data-k="${k}" type="number" step="any" value="${NXT && s.nxt?.[k] != null ? s.nxt[k] : o.v}"></label>`)
    .join('');
}

const getParams = () => Object.fromEntries([...document.querySelectorAll('#params input')].map((i) => [i.dataset.k, +i.value]));
const getExtra = () => $('extra').value.split(/[\s,]+/).filter(Boolean);
const scope = () => (NXT ? { market: 'NXT', codes: [...nxt.sel] } : { extra: getExtra() });

let ctl = null;
function setBusy(b) {
  document.querySelectorAll('button.run').forEach((x) => (x.disabled = b));
  $('btnStop').disabled = !b;
}

async function call(path, body) {
  setBusy(true);
  ctl = new AbortController();
  status('KIS에서 일봉을 불러오는 중… (처음에는 종목당 몇 초 걸립니다)');
  $('out').innerHTML = '';
  try {
    const r = await fetch(path, { method: 'POST', body: JSON.stringify(body), signal: ctl.signal });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  } catch (e) {
    if (e.name === 'AbortError') status('중지했습니다.');
    else status(e.message, true);
    return null;
  } finally {
    ctl = null;
    setBusy(false);
  }
}

function srcLine(j) {
  const err = j.errors?.length ? ` · 조회 실패 ${j.errors.length}건` : '';
  return `유니버스 ${j.universeSize}종목 — ${j.source}${err}`;
}

async function recommend() {
  const j = await call('/api/recommend', { strategy: $('strategy').value, params: getParams(), ...scope(), flow: $('flow').checked, flowFilter: $('flowFilter').value });
  if (!j) return;
  status(`${srcLine(j)}${j.flowExcluded ? ` · 수급 조건으로 ${j.flowExcluded}종목 제외` : ''} · 기준일 ${j.asOf ? date(j.asOf) : '-'} (마감 전이면 잠정 종가 기준)`);
  if (!j.picks.length) { $('out').innerHTML = '<p>오늘 조건을 만족하는 종목이 없습니다. 조건을 완화해 보세요.</p>'; return; }
  const infoKeys = Object.keys(j.picks[0].info);
  const flow = j.picks.some((p) => p.flow !== undefined);
  $('out').innerHTML = `<h3>후보 ${j.picks.length}종목 (점수순)</h3><div class="tablewrap"><table>
    <tr><th>종목</th><th>코드</th><th>현재가</th><th>등락률</th><th>거래대금(억)</th>${infoKeys.map((k) => `<th>${k}</th>`).join('')}${flow ? '<th>외국인(억)</th><th>기관(억)</th><th>개인(억)</th>' : ''}</tr>
    ${j.picks.map((p) => `<tr><td>${naver(p.code, p.name)}</td><td>${p.code}</td><td>${f(p.close, 0)}</td>
      <td class="${cls(p.gain)}">${f(p.gain)}%</td><td>${f(p.value, 0)}</td>
      ${infoKeys.map((k) => `<td>${typeof p.info[k] === 'string' ? esc(p.info[k]) : f(p.info[k])}</td>`).join('')}
      ${flow ? ['frgn', 'orgn', 'prsn'].map((k) => (p.flow ? `<td class="${cls(p.flow[k])}">${f(p.flow[k], 1)}</td>` : '<td>-</td>')).join('') : ''}</tr>`).join('')}
  </table></div>`;
}

function curveSvg(curve) {
  if (curve.length < 2) return '';
  const W = 900, H = 240, P = 28;
  const ys = curve.map((c) => (c.e - 1) * 100);
  const lo = Math.min(0, ...ys), hi = Math.max(0, ...ys);
  const x = (i) => P + (i / (curve.length - 1)) * (W - 2 * P);
  const y = (v) => H - P - ((v - lo) / (hi - lo || 1)) * (H - 2 * P);
  const pts = ys.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="${P}" x2="${W - P}" y1="${y(0)}" y2="${y(0)}" stroke="#444" stroke-dasharray="4"/>
    <polyline points="${pts}" fill="none" stroke="#4f8cff" stroke-width="2" vector-effect="non-scaling-stroke"/>
    <text x="${P}" y="14" fill="#8b93a5" font-size="11">누적수익률 ${f(ys.at(-1))}% · ${date(curve[0].d)} ~ ${date(curve.at(-1).d)}</text>
  </svg>`;
}

async function runBacktest() {
  const j = await call('/api/backtest', {
    strategy: $('strategy').value, params: getParams(), ...scope(),
    opt: { exit: $('exit').value, tp: +$('tp').value, sl: +$('sl').value, cost: +$('cost').value, maxPos: +$('maxPos').value },
  });
  if (!j) return;
  const s = j.stats;
  status(srcLine(j));
  if (!s.trades) { $('out').innerHTML = '<p>해당 기간에 신호가 없었습니다. 조건을 완화해 보세요.</p>'; return; }
  const card = (l, v, c = '') => `<div class="card"><small>${l}</small><b class="${c}">${v}</b></div>`;
  $('out').innerHTML = `
    <div class="cards">
      ${card('총 거래', s.trades + '건')}${card('승률', f(s.winRate, 1) + '%')}
      ${card('평균 수익(비용 차감)', f(s.avgRet) + '%', cls(s.avgRet))}
      ${card('평균 이익 / 손실', f(s.avgWin, 1) + ' / ' + f(s.avgLoss, 1) + '%')}
      ${card('손익비(PF)', s.profitFactor == null ? '∞' : f(s.profitFactor))}
      ${card('누적 수익률', f(s.totalRet, 1) + '%', cls(s.totalRet))}
      ${card('최대 낙폭', f(s.mdd, 1) + '%', 'dn')}
    </div>
    ${curveSvg(j.curve)}
    <h3>최근 거래 (최대 300건)</h3><div class="tablewrap"><table>
      <tr><th>종목</th><th>진입일</th><th>청산일</th><th>매수가</th><th>청산가</th><th>수익률</th></tr>
      ${j.trades.map((t) => `<tr><td>${naver(t.code, t.name)}</td><td>${date(t.date)}</td><td>${date(t.exitDate)}</td>
        <td>${f(t.entry, 0)}</td><td>${f(t.exit, 0)}</td><td class="${cls(t.ret)}">${f(t.ret)}%</td></tr>`).join('')}
    </table></div>`;
}

(async () => {
  meta = await (await fetch('/api/meta')).json();
  const m = $('mode');
  m.textContent = meta.mode === 'real' ? 'KIS 실전 서버 (시세 조회)' : 'KIS 모의 서버';
  if (meta.mode === 'real') m.classList.add('warn');
  $('strategy').innerHTML = Object.entries(meta.strategies).map(([k, s]) => `<option value="${k}">${esc(s.name)}</option>`).join('');
  $('exit').innerHTML = Object.entries(meta.exits).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('strategy').onchange = renderParams;
  $('exit').onchange = () => ($('tpslRow').style.display = $('exit').value === 'tpsl' ? '' : 'none');
  $('exit').onchange();
  renderParams();
  $('btnRec').onclick = recommend;
  $('btnBt').onclick = runBacktest;
  $('btnStop').onclick = () => ctl?.abort();
  if (NXT) initNxt();
})();

// ── 넥스트레이드 종목 선택 ─────────────────────────────────────────────
const nxt = { pool: [], sel: new Set(), custom: [] };
const store = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const stored = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };

function nxtRender() {
  const q = $('nxtFilter').value.trim().toLowerCase();
  const all = [...nxt.custom, ...nxt.pool.filter((p) => !nxt.custom.some((c) => c.code === p.code))];
  $('nxtList').innerHTML = all
    .filter((p) => !q || p.name.toLowerCase().includes(q) || p.code.includes(q))
    .map((p) => `<label class="chk"><input type="checkbox" data-c="${p.code}" ${nxt.sel.has(p.code) ? 'checked' : ''}>
      <span>${esc(p.name)}</span><small>${p.code}</small></label>`).join('') || '<p class="desc">일치하는 종목이 없습니다.</p>';
  $('nxtCount').textContent = `${nxt.sel.size}종목 선택 · 풀 ${all.length}종목`;
}

async function initNxt() {
  nxt.custom = stored('nxtCustom', []);
  $('nxtList').onchange = (e) => {
    const c = e.target.dataset.c;
    if (!c) return;
    e.target.checked ? nxt.sel.add(c) : nxt.sel.delete(c);
    store('nxtSel', [...nxt.sel]); nxtRender();
  };
  $('nxtFilter').oninput = nxtRender;
  const visible = () => [...document.querySelectorAll('#nxtList input')].map((i) => i.dataset.c);
  $('nxtAll').onclick = () => { visible().forEach((c) => nxt.sel.add(c)); store('nxtSel', [...nxt.sel]); nxtRender(); };
  $('nxtNone').onclick = () => { visible().forEach((c) => nxt.sel.delete(c)); store('nxtSel', [...nxt.sel]); nxtRender(); };
  $('nxtRefresh').onclick = () => loadPool(true);
  $('nxtAddBtn').onclick = async () => {
    const code = $('nxtAdd').value.trim();
    $('nxtAddMsg').textContent = '확인 중…';
    try {
      const r = await (await fetch('/api/nxt/check', { method: 'POST', body: JSON.stringify({ code }) })).json();
      if (r.error) throw new Error(r.error);
      if (!r.ok) { $('nxtAddMsg').textContent = `${code}: 넥스트레이드 거래 내역이 없습니다 (미상장이거나 거래 제외)`; return; }
      if (!nxt.custom.some((c) => c.code === code)) nxt.custom.unshift({ code, name: r.name || code });
      nxt.sel.add(code); store('nxtCustom', nxt.custom); store('nxtSel', [...nxt.sel]);
      $('nxtAdd').value = ''; $('nxtAddMsg').textContent = `${r.name} 추가됨`; nxtRender();
    } catch (e) { $('nxtAddMsg').textContent = e.message; }
  };
  await loadPool(false);
  clock(); setInterval(clock, 15000);
}

async function loadPool(refresh) {
  $('nxtCount').textContent = '종목 풀을 불러오는 중…';
  try {
    const r = await (await fetch('/api/nxt/pool', { method: 'POST', body: JSON.stringify({ refresh }) })).json();
    if (r.error) throw new Error(r.error);
    nxt.pool = r.list;
    const saved = stored('nxtSel', null);
    nxt.sel = new Set(saved ?? r.list.slice(0, 30).map((p) => p.code));
    nxtRender();
  } catch (e) { $('nxtCount').textContent = e.message; }
}

// 넥스트레이드 세션 시계 (KST): 프리 08:00-08:50 / 메인 09:00-15:20 / 애프터 15:30-20:00
function clock() {
  const k = new Date(Date.now() + 9 * 3600e3);
  const day = k.getUTCDay(), m = k.getUTCHours() * 60 + k.getUTCMinutes();
  let t;
  if (day === 0 || day === 6) t = '주말 — 휴장';
  else if (m < 480) t = '개장 전 (프리마켓 08:00)';
  else if (m < 530) t = '프리마켓';
  else if (m < 540) t = '프리마켓 종료 후 대기';
  else if (m < 920) t = '메인마켓';
  else if (m < 930) t = '메인마켓 종료 후 대기';
  else if (m < 1200) t = `애프터마켓 — 마감(20:00)까지 ${1200 - m}분`;
  else t = '넥스트레이드 마감 (일봉 확정)';
  $('clock').textContent = `KST ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')} · ${t}`;
}
