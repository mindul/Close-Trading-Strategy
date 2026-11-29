// 한국투자증권 OpenAPI 시세 조회 전용 클라이언트 (주문 API는 의도적으로 구현하지 않음)
import fs from 'node:fs';
import path from 'node:path';

export function loadEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2].replace(/\s+#.*$/, '');
    v = v.replace(/^["']|["']$/g, '');
    env[m[1]] = v;
  }
  return env;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Kis {
  constructor(env, cacheDir) {
    this.mode = env.KIS_ENV === 'mock' ? 'mock' : 'real';
    this.base =
      this.mode === 'mock'
        ? 'https://openapivts.koreainvestment.com:29443'
        : 'https://openapi.koreainvestment.com:9443';
    this.appKey = this.mode === 'mock' ? env.KIS_MOCK_APP_KEY : env.KIS_APP_KEY;
    this.appSecret = this.mode === 'mock' ? env.KIS_MOCK_APP_SECRET : env.KIS_APP_SECRET;
    if (!this.appKey || !this.appSecret) throw new Error(`.env에 ${this.mode} 앱키/시크릿이 없습니다`);
    this.cacheDir = cacheDir;
    fs.mkdirSync(cacheDir, { recursive: true });
    this.tokenFile = path.join(cacheDir, `token-${this.mode}.json`);
    // 호출 간격: 실전 초당 20건, 모의 초당 2건 제한 → 여유를 둔다
    this.gap = this.mode === 'mock' ? 600 : 90;
    this.last = 0;
    this.queue = Promise.resolve();
  }

  async token() {
    try {
      const t = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8'));
      if (t.expires > Date.now() + 60_000) return t.token;
    } catch {}
    const res = await fetch(`${this.base}/oauth2/tokenP`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', appkey: this.appKey, appsecret: this.appSecret }),
    });
    const j = await res.json().catch(() => ({}));
    if (!j.access_token) throw new Error(`토큰 발급 실패: ${j.error_description || j.msg1 || res.status}`);
    const expires = Date.now() + (j.expires_in ? j.expires_in * 1000 : 23 * 3600e3) - 120_000;
    fs.writeFileSync(this.tokenFile, JSON.stringify({ token: j.access_token, expires }), { mode: 0o600 });
    return j.access_token;
  }

  // 직렬 큐 + 최소 간격으로 레이트리밋 준수
  get(pathname, trId, params) {
    const run = async () => {
      const wait = this.last + this.gap - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      const tk = await this.token();
      const url = `${this.base}${pathname}?${new URLSearchParams(params)}`;
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch(url, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            authorization: `Bearer ${tk}`,
            appkey: this.appKey,
            appsecret: this.appSecret,
            tr_id: trId,
            custtype: 'P',
          },
        });
        const j = await res.json().catch(() => ({}));
        if (j.rt_cd === '0') return j;
        // 초당 거래건수 초과 → 잠시 후 재시도
        if (j.msg_cd === 'EGW00201' || res.status === 429) {
          await sleep(1100);
          continue;
        }
        throw new Error(`KIS 오류(${trId}): ${j.msg1 || res.status}`);
      }
      throw new Error(`KIS 오류(${trId}): 재시도 초과`);
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  // 일봉 조회 (1회 최대 100개 → 날짜 구간을 당겨가며 페이지네이션)
  // mkt: 'J'=KRX, 'NX'=넥스트레이드. 반환: { name, rows }
  async daily(code, days = 320, mkt = 'J') {
    const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
    const kst = new Date(Date.now() + 9 * 3600e3);
    let end = new Date(kst);
    const byDate = new Map();
    let name = '';
    const startLimit = new Date(kst.getTime() - days * 1.5 * 86400e3);
    for (let page = 0; page < 8; page++) {
      const start = new Date(end.getTime() - 140 * 86400e3);
      const j = await this.get('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
        FID_COND_MRKT_DIV_CODE: mkt,
        FID_INPUT_ISCD: code,
        FID_INPUT_DATE_1: ymd(start),
        FID_INPUT_DATE_2: ymd(end),
        FID_PERIOD_DIV_CODE: 'D',
        FID_ORG_ADJ_PRC: '0', // 수정주가
      });
      name = name || j.output1?.hts_kor_isnm || '';
      const rows = (j.output2 || []).filter((r) => r.stck_bsop_date);
      for (const r of rows) {
        byDate.set(r.stck_bsop_date, {
          d: r.stck_bsop_date,
          o: +r.stck_oprc,
          h: +r.stck_hgpr,
          l: +r.stck_lwpr,
          c: +r.stck_clpr,
          v: +r.acml_vol,
          t: +r.acml_tr_pbmn,
        });
      }
      if (start <= startLimit || byDate.size >= days) break;
      end = new Date(start.getTime() - 86400e3);
    }
    const rows = [...byDate.values()]
      .filter((x) => x.c > 0 && x.o > 0)
      .sort((a, b) => (a.d < b.d ? -1 : 1))
      .slice(-days);
    return { name, rows };
  }

  // 업종/지수 일봉 (iscd: 0001 코스피, 1001 코스닥, 2001 코스피200). 최근 약 100일, 날짜 오름차순
  async indexDaily(iscd = '2001') {
    const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
    const kst = new Date(Date.now() + 9 * 3600e3);
    const j = await this.get('/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice', 'FHKUP03500100', {
      FID_COND_MRKT_DIV_CODE: 'U',
      FID_INPUT_ISCD: iscd,
      FID_INPUT_DATE_1: ymd(new Date(kst.getTime() - 100 * 86400e3)),
      FID_INPUT_DATE_2: ymd(kst),
      FID_PERIOD_DIV_CODE: 'D',
    });
    return (j.output2 || [])
      .filter((r) => r.stck_bsop_date && +r.bstp_nmix_prpr > 0)
      .map((r) => ({ d: r.stck_bsop_date, c: +r.bstp_nmix_prpr }))
      .sort((a, b) => (a.d < b.d ? -1 : 1));
  }

  // 거래대금(blng=3)/거래량(blng=0) 상위 30종목. iscd: 0000 전체, 0001 코스피, 1001 코스닥
  // (모의투자 서버는 미지원일 수 있음). excl: 제외 구분(관리·정리매매·우선주·거래정지·ETF/ETN·스팩 등)
  async topByValue(mkt = 'J', iscd = '0000', blng = '3', excl = '0000000000') {
    const j = await this.get('/uapi/domestic-stock/v1/quotations/volume-rank', 'FHPST01710000', {
      FID_COND_MRKT_DIV_CODE: mkt,
      FID_COND_SCR_DIV_CODE: '20171',
      FID_INPUT_ISCD: iscd,
      FID_DIV_CLS_CODE: '0',
      FID_BLNG_CLS_CODE: blng,
      FID_TRGT_CLS_CODE: '111111111',
      FID_TRGT_EXLS_CLS_CODE: excl,
      FID_INPUT_PRICE_1: '',
      FID_INPUT_PRICE_2: '',
      FID_VOL_CNT: '',
      FID_INPUT_DATE_1: '',
    });
    return (j.output || []).map((r) => ({ code: r.mksc_shrn_iscd, name: r.hts_kor_isnm }));
  }

  // 투자자별 순매수 (최근 약 30거래일, 시장 합산). 거래대금은 백만원 → 억원으로 환산해 반환
  async investor(code) {
    const j = await this.get('/uapi/domestic-stock/v1/quotations/inquire-investor', 'FHKST01010900', {
      FID_COND_MRKT_DIV_CODE: 'J',
      FID_INPUT_ISCD: code,
    });
    return (j.output || []).map((r) => ({
      d: r.stck_bsop_date,
      prsn: +r.prsn_ntby_tr_pbmn / 100,
      frgn: +r.frgn_ntby_tr_pbmn / 100,
      orgn: +r.orgn_ntby_tr_pbmn / 100,
    }));
  }
}
