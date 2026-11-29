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

// 각 전략: check(candles, i, p) → null | { score, info }
export const STRATEGIES = {
  breakout: {
    name: '강한 마감 돌파',
    desc: '20일 신고가를 거래대금 급증과 함께 돌파하고, 고가 근처에서 마감한 종목. 다음날 갭상승/연속 상승을 노리는 전형적인 종가베팅.',
    params: {
      minGain: { label: '최소 상승률(%)', v: 3 },
      maxGain: { label: '최대 상승률(%)', v: 15 },
      closeNearHigh: { label: '종가/고가 최소(%)', v: 98.5 },
      volMult: { label: '거래대금 배수(20일 평균 대비)', v: 1.5 },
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
  longbar: {
    name: '장대양봉 + 짧은 윗꼬리',
    desc: '몸통이 크고 윗꼬리가 짧은 장대양봉이 거래량 폭증과 함께 나온 종목. 매수세가 마감까지 유지됐다는 신호로 본다.',
    params: {
      minGain: { label: '최소 상승률(%)', v: 5 },
      bodyRatio: { label: '몸통/전체범위 최소(%)', v: 65 },
      upperWick: { label: '윗꼬리/전체범위 최대(%)', v: 10 },
      volMult: { label: '거래량 배수(20일 평균 대비)', v: 2 },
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
  const out = [];
  for (const u of universe) {
    const c = u.candles;
    if (!c || c.length < 30) continue;
    const i = c.length - 1;
    const r = s.check(c, i, params);
    if (!r) continue;
    const x = c[i];
    out.push({
      code: u.code, name: u.name, date: x.d, close: x.c,
      gain: (x.c / c[i - 1].c - 1) * 100,
      value: x.t / 1e8, score: r.score, info: r.info,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function backtest(key, params, universe, opt) {
  const s = STRATEGIES[key];
  const { exit = 'nextOpen', tp = 3, sl = 2, cost = 0.25, maxPos = 3, from = null } = opt;
  const byDay = new Map();
  for (const u of universe) {
    const c = u.candles;
    for (let i = 1; i < c.length - 1; i++) {
      if (from && c[i].d < from) continue;
      const r = s.check(c, i, params);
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
