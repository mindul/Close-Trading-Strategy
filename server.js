import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Kis, loadEnv } from './lib/kis.js';
import { STRATEGIES, EXITS, defaultParams, recommend, backtest } from './lib/strategies.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const env = loadEnv(path.join(root, '.env'));
const cacheDir = path.join(root, '.cache');
const kis = new Kis(env, cacheDir);
const PORT = +process.env.PORT || 5173;

// 모의서버 등 순위 API 불가 시 사용할 대형주 기본 목록
const FALLBACK = [
  ['005930', '삼성전자'], ['000660', 'SK하이닉스'], ['373220', 'LG에너지솔루션'], ['207940', '삼성바이오로직스'],
  ['005380', '현대차'], ['000270', '기아'], ['035420', 'NAVER'], ['035720', '카카오'], ['051910', 'LG화학'],
  ['006400', '삼성SDI'], ['068270', '셀트리온'], ['105560', 'KB금융'], ['055550', '신한지주'], ['012330', '현대모비스'],
  ['028260', '삼성물산'], ['034020', '두산에너빌리티'], ['042660', '한화오션'], ['329180', 'HD현대중공업'],
  ['247540', '에코프로비엠'], ['086520', '에코프로'], ['196170', '알테오젠'], ['263750', '펄어비스'],
  ['011200', 'HMM'], ['009150', '삼성전기'], ['066570', 'LG전자'], ['003670', '포스코퓨처엠'],
  ['010130', '고려아연'], ['017670', 'SK텔레콤'], ['015760', '한국전력'], ['096770', 'SK이노베이션'],
].map(([code, name]) => ({ code, name }));

const kstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

// 일봉은 디스크 캐시 (장중에는 당일 봉이 변하므로 10분 TTL)
// mkt: 'J'=KRX, 'NX'=넥스트레이드. 반환: { name, rows }
async function candles(code, mkt = 'J') {
  const f = path.join(cacheDir, `daily-${mkt}-${code}.json`);
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (c.day === kstDay() && Date.now() - c.at < 10 * 60e3) return c;
  } catch {}
  const { name, rows } = await kis.daily(code, 320, mkt);
  const c = { day: kstDay(), at: Date.now(), name, rows };
  fs.writeFileSync(f, JSON.stringify(c));
  return c;
}

// 코스피200 지수가 20일 이동평균선 아래인지 (10분 메모리 캐시). 실패해도 추천은 계속되도록 null 반환
let k200Memo = { at: 0, v: null };
async function kospi200Trend() {
  if (Date.now() - k200Memo.at < 10 * 60e3) return k200Memo.v;
  let v = null;
  try {
    const rows = await kis.indexDaily('2001');
    if (rows.length >= 20) {
      const last = rows.at(-1);
      const ma20 = rows.slice(-20).reduce((s, r) => s + r.c, 0) / 20;
      v = { asOf: last.d, close: last.c, ma20, below: last.c < ma20, pct: (last.c / ma20 - 1) * 100 };
    }
  } catch {}
  k200Memo = { at: Date.now(), v };
  return v;
}

// ── 넥스트레이드(NXT) 종목 풀 ─────────────────────────────────────────
// 공식 전체 목록 API가 없어, NX 순위(코스피/코스닥 × 거래대금/거래량)를 합쳐 풀을 만든다.
// 목록에 없는 종목은 /api/nxt/check 로 코드 검증 후 직접 추가한다.
const NXT_EXCL = '0110111101'; // 관리·정리매매·우선주·거래정지·ETF·ETN·스팩 제외
let nxtMemo = null;
async function nxtPool(refresh) {
  const f = path.join(cacheDir, 'nxt-pool.json');
  if (!refresh) {
    if (nxtMemo && Date.now() - nxtMemo.at < 30 * 60e3) return nxtMemo;
    try {
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (c.day === kstDay()) return (nxtMemo = c);
    } catch {}
  }
  const map = new Map();
  for (const [iscd, blng] of [['0000', '3'], ['0001', '3'], ['1001', '3'], ['0001', '0'], ['1001', '0']]) {
    try {
      for (const r of await kis.topByValue('NX', iscd, blng, NXT_EXCL)) if (!map.has(r.code)) map.set(r.code, r.name);
    } catch {}
  }
  if (!map.size) throw new Error('NXT 순위를 불러오지 못했습니다 (모의투자 서버는 미지원일 수 있음)');
  nxtMemo = { day: kstDay(), at: Date.now(), list: [...map].map(([code, name]) => ({ code, name })) };
  fs.writeFileSync(f, JSON.stringify(nxtMemo));
  return nxtMemo;
}

// 최근 2주 NX 일봉이 있으면 넥스트레이드 거래 종목으로 본다
async function nxtCheck(code) {
  if (!/^\d{6}$/.test(code)) throw new Error('종목코드는 6자리 숫자입니다');
  const now = new Date(Date.now() + 9 * 3600e3);
  const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
  const j = await kis.get('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
    FID_COND_MRKT_DIV_CODE: 'NX', FID_INPUT_ISCD: code,
    FID_INPUT_DATE_1: ymd(new Date(now - 14 * 86400e3)), FID_INPUT_DATE_2: ymd(now),
    FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '0',
  });
  const ok = (j.output2 || []).some((r) => r.stck_bsop_date);
  return { code, ok, name: j.output1?.hts_kor_isnm || '' };
}

let universeMemo = { at: 0, list: null, source: '' };
async function universe(extra) {
  let base;
  if (universeMemo.list && Date.now() - universeMemo.at < 30 * 60e3) base = universeMemo;
  else {
    try {
      const list = await kis.topByValue();
      if (list.length < 5) throw new Error('결과 없음');
      base = { at: Date.now(), list, source: '거래대금 상위(KIS 순위 API)' };
    } catch (e) {
      base = { at: Date.now(), list: FALLBACK, source: `기본 대형주 목록 (순위 API 사용 불가: ${e.message})` };
    }
    universeMemo = base;
  }
  const seen = new Set(base.list.map((x) => x.code));
  const add = (extra || []).filter((c) => /^\d{6}$/.test(c) && !seen.has(c)).map((c) => ({ code: c, name: c }));
  return { list: [...base.list, ...add], source: base.source };
}

// market 'NXT': 사용자가 고른 codes만 NX 일봉으로 로드. 그 외: KRX 순위 유니버스 + extra
async function load(body, signal) {
  // codes가 있으면 지정 종목 모드. 시장은 market으로 구분 ('NXT'→NX 일봉, 그 외→KRX 일봉)
  const nxt = body.market === 'NXT';
  const custom = nxt || (body.market === 'KRX' && Array.isArray(body.codes));
  let u;
  if (custom) {
    const codes = [...new Set((body.codes || []).filter((c) => /^\d{6}$/.test(c)))].slice(0, 150);
    if (!codes.length) throw new Error('종목을 1개 이상 선택하세요');
    u = { list: codes.map((code) => ({ code, name: code })), source: `선택한 ${nxt ? 'NXT' : 'KRX'} 종목 ${codes.length}개` };
  } else u = await universe(body.extra);
  const out = [];
  const errors = [];
  for (const s of u.list) {
    if (signal?.aborted) throw new Error('중지됨');
    try {
      const c = await candles(s.code, nxt ? 'NX' : 'J');
      out.push({ code: s.code, name: s.name === s.code && c.name ? c.name : s.name, candles: c.rows });
    } catch (e) {
      errors.push(`${s.name}: ${e.message}`);
    }
  }
  if (!out.length) throw new Error(errors[0] || '종목 데이터를 불러오지 못했습니다');
  return { out, errors, source: u.source };
}

async function handleApi(url, body, signal) {
  if (url === '/api/meta') {
    return {
      mode: kis.mode,
      strategies: Object.fromEntries(
        Object.entries(STRATEGIES).map(([k, s]) => [k, { name: s.name, desc: s.desc, params: s.params, nxt: s.nxt || {} }]),
      ),
      exits: EXITS,
    };
  }
  if (url === '/api/nxt/pool') return { ...(await nxtPool(body.refresh)), source: 'NX 거래대금·거래량 순위(코스피/코스닥) 합집합' };
  if (url === '/api/nxt/check') return nxtCheck(String(body.code || '').trim());
  if (url === '/api/compare') {
    if (!STRATEGIES[body.strategy]) throw new Error('알 수 없는 전략');
    const params = { ...defaultParams(body.strategy), ...body.params };
    const nx = await load({ market: 'NXT', codes: body.codes }, signal);
    const kr = await load({ market: 'KRX', codes: nx.out.map((u) => u.code) }, signal); // NXT에 데이터가 있는 종목만 동일하게 비교
    // 공정 비교: NXT 데이터가 충분히 쌓인(22번째 거래일 이후) 날짜부터 양쪽 모두 평가
    const dates = [...new Set(nx.out.flatMap((u) => u.candles.map((c) => c.d)))].sort();
    const from = dates[22] || dates[0];
    const opt = { ...(body.opt || {}), from };
    const btN = backtest(body.strategy, params, nx.out, opt);
    const btK = backtest(body.strategy, params, kr.out, opt);
    const pk = recommend(body.strategy, params, kr.out);
    const pn = recommend(body.strategy, params, nx.out);
    const slim = ({ trades, ...r }) => r;
    return {
      universeSize: nx.out.length, from, errors: [...nx.errors, ...kr.errors],
      krx: slim(btK), nxt: slim(btN),
      picks: { krx: pk.map((p) => ({ code: p.code, name: p.name, gain: p.gain })), nxt: pn.map((p) => ({ code: p.code, name: p.name, gain: p.gain })),
        krxAsOf: kr.out.map((u) => u.candles.at(-1)?.d).sort().at(-1), nxtAsOf: nx.out.map((u) => u.candles.at(-1)?.d).sort().at(-1) },
    };
  }
  if (url === '/api/recommend' || url === '/api/backtest') {
    if (!STRATEGIES[body.strategy]) throw new Error('알 수 없는 전략');
    const { out, errors, source } = await load(body, signal);
    const params = { ...defaultParams(body.strategy), ...body.params };
    if (url === '/api/recommend') {
      const asOf = out.map((u) => u.candles.at(-1)?.d).sort().at(-1);
      let picks = recommend(body.strategy, params, out);
      let flowExcluded = 0;
      if (body.flow) {
        // 수급(투자자별 순매수, 억원): 후보 상위 20종목만 조회. 최근 약 30거래일만 제공되므로 추천 전용
        for (const p of picks.slice(0, 20)) {
          if (signal?.aborted) throw new Error('중지됨');
          try {
            const r = (await kis.investor(p.code)).find((x) => x.d === p.date);
            p.flow = r ? { frgn: r.frgn, orgn: r.orgn, prsn: r.prsn } : null;
          } catch { p.flow = null; }
        }
        picks = picks.slice(0, 20);
        const mode = body.flowFilter || 'none';
        if (mode !== 'none') {
          const before = picks.length;
          picks = picks.filter((p) => p.flow && (mode === 'both' ? p.flow.frgn > 0 && p.flow.orgn > 0 : p.flow.frgn > 0 || p.flow.orgn > 0));
          flowExcluded = before - picks.length;
        }
      }
      return { source, errors, universeSize: out.length, asOf, picks, flowExcluded, kospi200: await kospi200Trend() };
    }
    return { source, errors, universeSize: out.length, ...backtest(body.strategy, params, out, body.opt || {}) };
  }
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

http
  .createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    try {
      if (url.startsWith('/api/')) {
        let body = {};
        if (req.method === 'POST') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        }
        // 클라이언트가 응답 전에 연결을 끊으면(중지 버튼) 남은 KIS 조회를 중단한다
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        const r = await handleApi(url, body, ac.signal);
        res.writeHead(r ? 200 : 404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(r ?? { error: 'not found' }));
      }
      const pub = path.join(root, 'public');
      const file = path.join(pub, url === '/' ? 'index.html' : url.slice(1));
      if (!file.startsWith(pub + path.sep) || !fs.existsSync(file)) {
        res.writeHead(404);
        return res.end('not found');
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
  })
  .listen(PORT, '127.0.0.1', () => console.log(`종가매매 연구 앱: http://127.0.0.1:${PORT}  (KIS ${kis.mode}, 조회 전용)`));
