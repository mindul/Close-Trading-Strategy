// 종가 매매 전략 정의와 백테스트 엔진
// 공통 규칙: 신호는 당일 종가(또는 마감 직전 잠정가) 기준으로 판단 → 당일 종가에 매수 → 다음 거래일에 청산

const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;

function sma(candles, i, n, key = 'c') {
  if (i + 1 < n) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) s += candles[k][key];
  return s / n;
}

function rsi(candles, i, n) {
  if (i < n) return null;
  let g = 0, l = 0;
  for (let k = i - n + 1; k <= i; k++) {
    const d = candles[k].c - candles[k - 1].c;
    if (d > 0) g += d; else l -= d;
  }
  if (g + l === 0) return 50;
  return (100 * g) / (g + l);
}

// OBV가 직전 N일 최고인가 (= i일 OBV가 k일(i-N..i-1) 각각보다 큼 ⇔ k+1..i 부호거래량 누적합이 항상 양수)
function obvHigh(c, i, n) {
  if (i < n) return false;
  let s = 0;
  for (let j = i; j > i - n; j--) {
    s += c[j].c > c[j - 1].c ? c[j].v : c[j].c < c[j - 1].c ? -c[j].v : 0;
    if (s <= 0) return false;
  }
  return true;
}

// CVD 근사(일봉 A/D): 최근 N일 Σ 거래량×(2C−H−L)/(H−L) ÷ Σ 거래량 × 100. 체결 단위 CVD가 아닌 근사치
function cvdApprox(c, i, n) {
  if (i + 1 < n) return null;
  let d = 0, v = 0;
  for (let k = i - n + 1; k <= i; k++) {
    const r = c[k].h - c[k].l;
    if (r > 0) d += c[k].v * ((2 * c[k].c - c[k].h - c[k].l) / r);
    v += c[k].v;
  }
  return v ? (d / v) * 100 : null;
}

// 유니버스의 날짜별 등락률 중앙값 = '시장 대비 상승' 판단용 대용 지표 (지수가 아니라 조회 종목 기준)
function marketCtx(universe) {
  const by = new Map();
  for (const u of universe) {
    const c = u.candles || [];
    for (let i = 1; i < c.length; i++) {
      const g = (c[i].c / c[i - 1].c - 1) * 100;
      if (!by.has(c[i].d)) by.set(c[i].d, []);
      by.get(c[i].d).push(g);
    }
  }
  const mkt = new Map();
  for (const [d, a] of by) {
    a.sort((x, y) => x - y);
    mkt.set(d, a.length >= 5 ? a[a.length >> 1] : 0); // 종목이 너무 적은 날은 시장 0%로 취급
  }
  return { mkt };
}

// 각 전략: check(candles, i, params, ctx) → null | { score, info }
export const STRATEGIES = {
  breakout: {
    name: '강한 마감 돌파',
    desc: '20일 신고가를 거래대금 급증과 함께 돌파하고, 고가 근처에서 마감한 종목. 다음날 갭상승/연속 상승을 노리는 전형적인 종가베팅.',
    params: {
      minGain: { label: '최소 상승률(%)', v: 3 },
      maxGain: { label: '최대 상승률(%)', v: 15 },
      closeNearHigh: { label: '종가/고가 최소(%)', v: 98.5 },
      volMult: { label: '거래대금 배수(20일 평균 대비)', v: 1.5 },
      obvDays: { label: 'OBV N일 신고가 필수 (0=사용 안 함)', v: 0 },
    },
    check(c, i, p) {
      if (i < 21) return null;
      const x = c[i], prev = c[i - 1];
      const gain = (x.c / prev.c - 1) * 100;
      if (gain < p.minGain || gain > p.maxGain) return null;
      let hh = 0;
      for (let k = i - 20; k < i; k++) hh = Math.max(hh, c[k].c);
      if (x.c <= hh) return null;
      if ((x.c / x.h) * 100 < p.closeNearHigh) return null;
      const avgT = sma(c, i - 1, 20, 't');
      const mult = avgT ? x.t / avgT : 0;
      if (mult < p.volMult) return null;
      if (p.obvDays > 0 && !obvHigh(c, i, p.obvDays)) return null;
      return { score: mult * (x.c / x.h), info: { 상승률: gain, 거래대금배수: mult } };
    },
  },
  pullback: {
    name: '상승추세 과매도 반등',
    desc: '장기 상승추세(종가>100일선) 속에서 RSI(2)가 극단적으로 낮아진 종목을 종가에 매수. 단기 평균회귀를 노리고 다음날 청산(Connors RSI2 계열).',
    params: {
      rsiMax: { label: 'RSI(2) 최대', v: 10 },
      trendMA: { label: '추세 이평(일)', v: 100 },
      minValue: { label: '최소 거래대금(억)', v: 30 },
    },
    nxt: { minValue: 5 }, // NXT는 거래대금 규모가 작아 절대 기준을 낮춤

    check(c, i, p) {
      if (i < p.trendMA + 1) return null;
      const x = c[i];
      const ma = sma(c, i, p.trendMA);
      if (x.c <= ma) return null;
      if (x.t < p.minValue * 1e8) return null;
      const r = rsi(c, i, 2);
      if (r === null || r > p.rsiMax) return null;
      return { score: 100 - r, info: { RSI2: r, 이평이격: (x.c / ma - 1) * 100 } };
    },
  },
  composite: {
    name: '종가베팅 종합 (상승·거래량·종가위치·돌파)',
    desc: '시장 대비 강한 상승, 거래량 급증, 충분한 거래대금, 고가 근접 마감, 전고점 또는 박스권 돌파를 모두 만족하는 종목. 수급(기관·외국인)은 후보 추천의 "수급 확인" 옵션으로 별도 확인합니다(최근 30거래일만 제공되어 백테스트 제외).',
    params: {
      minGain: { label: '최소 상승률(%)', v: 3 },
      relGain: { label: '시장 대비 초과상승(%p, 조회 종목 중앙값 기준)', v: 2 },
      volMult: { label: '거래량 배수(20일 평균 대비)', v: 2 },
      minValue: { label: '최소 거래대금(억)', v: 30 },
      closeNearHigh: { label: '종가/고가 최소(%)', v: 98 },
      highDays: { label: '전고점 기간(일, 종가 기준)', v: 60 },
      boxDays: { label: '박스권 기간(일)', v: 20 },
      boxRange: { label: '박스권 최대 폭(%)', v: 15 },
      obvDays: { label: 'OBV N일 신고가 필수 (0=사용 안 함)', v: 0 },
    },
    nxt: { minValue: 5 },
    check(c, i, p, ctx) {
      if (i < Math.max(p.highDays, p.boxDays, 21) + 1) return null;
      const x = c[i], prev = c[i - 1];
      const gain = (x.c / prev.c - 1) * 100;
      if (gain < p.minGain || gain >= 29) return null; // 상한가 근처는 종가 매수 불가에 가까움
      const rel = gain - (ctx?.mkt.get(x.d) ?? 0);
      if (rel < p.relGain) return null;
      const av = sma(c, i - 1, 20, 'v');
      const vm = av ? x.v / av : 0;
      if (vm < p.volMult) return null;
      if (x.t < p.minValue * 1e8) return null;
      const near = (x.c / x.h) * 100;
      if (near < p.closeNearHigh) return null;
      // 차트: 전고점(직전 N일 최고 종가) 돌파 또는 박스권(직전 N일 폭이 좁은 횡보) 상단 돌파
      let hh = 0;
      for (let k = i - p.highDays; k < i; k++) hh = Math.max(hh, c[k].c);
      const breakHigh = x.c > hh;
      let bh = 0, bl = Infinity;
      for (let k = i - p.boxDays; k < i; k++) { bh = Math.max(bh, c[k].h); bl = Math.min(bl, c[k].l); }
      const boxBreak = (bh / bl - 1) * 100 <= p.boxRange && x.c > bh;
      if (!breakHigh && !boxBreak) return null;
      if (p.obvDays > 0 && !obvHigh(c, i, p.obvDays)) return null;
      const type = breakHigh && boxBreak ? '전고점+박스권' : boxBreak ? '박스권' : '전고점';
      return { score: vm + rel / 2 + (near - p.closeNearHigh), info: { 상승률: gain, 시장대비: rel, 거래량배수: vm, 돌파유형: type } };
    },
  },
  longbar: {
    name: '장대양봉 + 짧은 윗꼬리',
    desc: '몸통이 크고 윗꼬리가 짧은 장대양봉이 거래량 폭증과 함께 나온 종목. 매수세가 마감까지 유지됐다는 신호로 본다.',
    params: {
      minGain: { label: '최소 상승률(%)', v: 5 },
      bodyRatio: { label: '몸통/전체범위 최소(%)', v: 65 },
      upperWick: { label: '윗꼬리/전체범위 최대(%)', v: 10 },
      volMult: { label: '거래량 배수(20일 평균 대비)', v: 2 },
      obvDays: { label: 'OBV N일 신고가 필수 (0=사용 안 함)', v: 0 },
    },
    check(c, i, p) {
      if (i < 21) return null;
      const x = c[i], prev = c[i - 1];
      const gain = (x.c / prev.c - 1) * 100;
      if (gain < p.minGain || gain >= 29) return null; // 상한가 근처는 종가 매수 불가에 가까움
      const range = x.h - x.l;
      if (range <= 0 || x.c <= x.o) return null;
      if (((x.c - x.o) / range) * 100 < p.bodyRatio) return null;
      if (((x.h - x.c) / range) * 100 > p.upperWick) return null;
      const av = sma(c, i - 1, 20, 'v');
      const mult = av ? x.v / av : 0;
      if (mult < p.volMult) return null;
      if (p.obvDays > 0 && !obvHigh(c, i, p.obvDays)) return null;
      return { score: mult * gain, info: { 상승률: gain, 거래량배수: mult } };
    },
  },
};

export const EXITS = {
  nextOpen: '다음날 시가 청산',
  nextClose: '다음날 종가 청산',
  tpsl: '다음날 익절/손절 (미달 시 종가)',
};

export function defaultParams(key) {
  return Object.fromEntries(Object.entries(STRATEGIES[key].params).map(([k, o]) => [k, o.v]));
}

// 최신 봉에서 신호가 나온 종목 추천
export function recommend(key, params, universe) {
  const s = STRATEGIES[key];
  const ctx = marketCtx(universe);
  const out = [];
  for (const u of universe) {
    const c = u.candles;
    if (!c || c.length < 30) continue;
    const i = c.length - 1;
    const r = s.check(c, i, params, ctx);
    if (!r) continue;
    const x = c[i];
    out.push({
      code: u.code, name: u.name, date: x.d, close: x.c,
      gain: (x.c / c[i - 1].c - 1) * 100,
      value: x.t / 1e8, score: r.score,
      // 참고 지표(조건 아님): OBV 20일 신고가 여부, 일봉 CVD 근사(20일 매수우위 %)
      info: { ...r.info, OBV: obvHigh(c, i, 20) ? '20일 신고가' : '-', 'CVD근사20일(%)': cvdApprox(c, i, 20) },
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function backtest(key, params, universe, opt) {
  const s = STRATEGIES[key];
  const { exit = 'nextOpen', tp = 3, sl = 2, cost = 0.25, maxPos = 3, from = null } = opt;
  const ctx = marketCtx(universe);
  const byDay = new Map();
  for (const u of universe) {
    const c = u.candles;
    for (let i = 1; i < c.length - 1; i++) {
      if (from && c[i].d < from) continue;
      const r = s.check(c, i, params, ctx);
      if (!r) continue;
      const n = c[i + 1], e = c[i].c;
      let px;
      if (exit === 'nextOpen') px = n.o;
      else if (exit === 'nextClose') px = n.c;
      else {
        const stop = e * (1 - sl / 100), take = e * (1 + tp / 100);
        // 시가가 이미 범위를 벗어난 갭은 시가로 체결, 같은 날 둘 다 닿으면 보수적으로 손절 우선
        if (n.o <= stop) px = n.o;
        else if (n.o >= take) px = n.o;
        else if (n.l <= stop) px = stop;
        else if (n.h >= take) px = take;
        else px = n.c;
      }
      const ret = (px / e - 1) * 100 - cost;
      if (!byDay.has(c[i].d)) byDay.set(c[i].d, []);
      byDay.get(c[i].d).push({ date: c[i].d, exitDate: n.d, code: u.code, name: u.name, entry: e, exit: px, ret, score: r.score });
    }
  }
  const days = [...byDay.keys()].sort();
  const trades = [];
  let equity = 1, peak = 1, mdd = 0;
  const curve = [];
  for (const d of days) {
    const picks = byDay.get(d).sort((a, b) => b.score - a.score).slice(0, maxPos);
    trades.push(...picks);
    // 하루 자본을 선정 종목에 균등 배분. 신호 없는 날은 현금.
    equity *= 1 + avg(picks.map((t) => t.ret)) / 100;
    peak = Math.max(peak, equity);
    mdd = Math.min(mdd, (equity / peak - 1) * 100);
    curve.push({ d, e: equity });
  }
  // 종목별 집계 (표시용으로 trades를 자르기 전에 계산)
  const per = new Map();
  for (const t of trades) {
    const e = per.get(t.code) || { code: t.code, name: t.name, n: 0, sum: 0 };
    e.n++; e.sum += t.ret; per.set(t.code, e);
  }
  const byCode = [...per.values()].map((e) => ({ code: e.code, name: e.name, n: e.n, avg: e.sum / e.n }));
  const wins = trades.filter((t) => t.ret > 0);
  const gp = wins.reduce((a, t) => a + t.ret, 0);
  const gl = trades.filter((t) => t.ret <= 0).reduce((a, t) => a - t.ret, 0);
  return {
    stats: {
      trades: trades.length,
      activeDays: days.length,
      winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
      avgRet: trades.length ? avg(trades.map((t) => t.ret)) : 0,
      avgWin: wins.length ? avg(wins.map((t) => t.ret)) : 0,
      avgLoss: trades.length > wins.length ? avg(trades.filter((t) => t.ret <= 0).map((t) => t.ret)) : 0,
      profitFactor: gl ? gp / gl : null,
      totalRet: (equity - 1) * 100,
      mdd,
    },
    curve,
    byCode,
    trades: trades.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 300),
  };
}
