import type { MacroObservation } from "./db";

// 지표 추세 해석: 지표마다 오를 때·내릴 때 투자적 의미를 적어 두고,
// 최근 3개월 변화로 지금 방향을 판단해 해당 해석을 강조함
type Meaning = {
  up: string;
  down: string;
  // 이 정도 넘게 움직여야 상승/하락으로 봄 (abs=같은 단위 차이, pct=변화율 %)
  threshold: { abs: number } | { pct: number };
  // 수준 자체가 의미 있는 지표 (예: PMI 50, 공포탐욕 25/75)
  level?: (v: number, history: MacroObservation[]) => string | null;
};

const fearGreedLevel = (v: number) =>
  v <= 25 ? "극단적 공포 구간: 역사적으로 분할 매수 기회였던 경우가 많음" :
  v >= 75 ? "극단적 탐욕 구간: 과열, 신규 매수는 신중히" :
  null;

const fearGreed: Meaning = {
  up: "투자심리 개선, 위험자산 선호 회복. 너무 높아지면 과열 신호",
  down: "투자심리 위축, 위험 회피. 너무 낮아지면 역발상 매수 구간",
  threshold: { abs: 10 },
  level: fearGreedLevel,
};

const credit: Meaning = {
  up: "빚내서 투자하는 개인 증가. 상승장 연료지만 급락 시 반대매매로 낙폭이 커질 수 있음",
  down: "레버리지 축소, 과열 해소. 급감은 반대매매·투매가 지나간 흔적일 수 있음",
  threshold: { pct: 5 },
};

const fper: Meaning = {
  up: "이익 전망 대비 주가가 더 오름 → 비싸짐(기대 선반영). 이익 하향이 겹치면 위험",
  down: "주가 하락 또는 이익 전망 상향 → 싸짐. 이익 전망이 유지되면 매력 증가",
  threshold: { pct: 3 },
};

const fpbr: Meaning = {
  up: "순자산 대비 주가 상승 → 밸류 부담 증가",
  down: "순자산 대비 주가 하락 → 저평가 매력 증가 (1배 근처는 역사적 바닥권)",
  threshold: { pct: 3 },
};

const tper: Meaning = {
  up: "확정 이익 대비 주가가 더 오름 → 비싸짐. Fwd PER보다 많이 높으면 시장이 이익 급증을 기대하는 중",
  down: "주가 하락 또는 실적 증가 → 싸짐. 이익이 꺾이는 중이면 낮아 보여도 함정일 수 있음",
  threshold: { pct: 3 },
};

const tpbr: Meaning = {
  up: "장부 순자산 대비 주가 상승 → 밸류 부담 증가",
  down: "장부 순자산 대비 주가 하락 → 저평가 매력 증가 (국내는 1배 근처가 역사적 바닥권)",
  threshold: { pct: 3 },
};

// 장기 평균·표준편차. 3년 이전은 주별, 최근은 일별로 저장돼 있어 주마다 한 값만 써서 최근에 치우치지 않게 함
export function weeklyStats(history: MacroObservation[]): { avg: number; sd: number; n: number } | null {
  const byWeek = new Map<number, number>();
  for (const h of history) if (h.value !== null) byWeek.set(Math.floor(new Date(h.date).getTime() / (7 * 86400_000)), h.value);
  const vals = [...byWeek.values()];
  if (vals.length < 50) return null;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  const sd = Math.sqrt(vals.reduce((a, b) => a + (b - avg) ** 2, 0) / vals.length);
  return { avg, sd, n: vals.length };
}

// 버핏지수: 지금 값이 그 나라 자체 장기 평균에서 얼마나 떨어졌는지로 수준 판단 (나라마다 평균 수준이 크게 달라 고정 기준값을 안 씀)
const buffettLevel = (v: number, history: MacroObservation[]) => {
  const st = weeklyStats(history);
  if (!st) return null;
  const z = (v - st.avg) / st.sd;
  const base = `${history[0].date.slice(0, 4)}년 이후 평균 ${st.avg.toFixed(0)}% 대비 ${z >= 0 ? "+" : ""}${z.toFixed(1)}σ`;
  return z >= 2 ? `${base}: 역사적 고평가 구간` : z >= 1 ? `${base}: 평균보다 비싼 편` : z <= -1 ? `${base}: 평균보다 싼 편, 장기 매수 매력` : `${base}: 평균 부근`;
};

const buffett: Meaning = {
  up: "경제 규모(GDP)보다 주식시장이 빨리 커짐 → 전체 시장이 비싸짐. 단 기업 해외 매출·이익률이 커지면 구조적으로 높아질 수 있음",
  down: "주가 하락 또는 GDP 성장 → 시장 전체가 싸짐. 장기 평균 아래로 내려가면 역사적으로 좋은 매수 시점이었던 경우가 많음",
  threshold: { pct: 5 },
  level: buffettLevel,
};

const dryBulk: Meaning = {
  up: "철광석·석탄·곡물 물동량 증가 또는 선복 부족 → 벌크 해운주 유리, 중국 원자재 수요 회복 신호로 읽히기도 함",
  down: "원자재 물동량 둔화 또는 선박 공급 과잉 → 벌크 해운주 부담. 급락은 중국 경기 둔화 신호일 수 있음",
  threshold: { pct: 15 },
};

const container: Meaning = {
  up: "컨테이너 수요 증가·항로 차질(홍해 우회 등) → 컨테이너 선사 이익 증가, 수출 기업 물류비·수입 물가 부담",
  down: "수요 둔화 또는 신조선 인도로 선복 과잉 → 선사 이익 감소, 화주(수출 기업) 물류비 절감",
  threshold: { pct: 10 },
};

const air: Meaning = {
  up: "항공화물 수요 증가(반도체·전자상거래·AI 서버 급송) 또는 해운 차질로 항공 전환 → 항공사 화물 이익 증가, 화주 물류비 부담",
  down: "급송 수요 둔화 또는 여객기 하부 화물칸 공급 증가 → 항공 화물 이익 감소. IT 수출 경기 둔화 신호일 수 있음",
  threshold: { pct: 10 },
};

const tanker: Meaning = {
  up: "원유·석유제품 해상 물동량 증가 또는 운항 거리 증가(제재·우회) → 유조선사 유리, 정유사 원가 부담",
  down: "물동량 감소 또는 선박 공급 증가 → 유조선사 이익 둔화",
  threshold: { pct: 15 },
};

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

const hormuz: Meaning = {
  up: "중동산 원유·LNG 수출 흐름 정상화 또는 증산 → 공급 불안 완화, 유가 하방 압력",
  down: "통항 감소 → 중동 공급 차질(분쟁·봉쇄 위협·감산) 신호일 수 있음. 급감이면 유가·유조선 운임 급등 위험, 정유·항공·화학 원가 부담",
  threshold: { pct: 10 },
};

// 샴 룰: 실업률 3개월 평균이 직전 12개월 중 3개월 평균 최저치보다 0.5%p 이상 높으면 침체 초입 신호
function sahm(history: MacroObservation[]): number | null {
  const v = history.map((h) => h.value).filter((x): x is number => x != null);
  if (v.length < 15) return null;
  const ma = v.map((_, i) => (i >= 2 ? avg(v.slice(i - 2, i + 1)) : null));
  const now = ma.at(-1)!;
  const prior = ma.slice(-13, -1).filter((x): x is number => x != null);
  return now - Math.min(...prior);
}

const MEANINGS: Record<string, Meaning> = {
  "FRED:UNRATE": {
    up: "고용 둔화 → 소비 약화·경기 둔화 우려, 연준 금리 인하 기대 강화(채권 우호). 빠르게 오르면 침체 신호",
    down: "고용 탄탄 → 소비·경기 양호. 너무 낮으면 임금 상승으로 물가 압력, 금리 인하 여지 축소",
    threshold: { abs: 0.2 },
    level: (_, h) => {
      const s = sahm(h);
      if (s == null) return null;
      const t = `샴 룰 ${s >= 0 ? "+" : ""}${s.toFixed(2)}%p`;
      return s >= 0.5 ? `${t}: 0.5 이상, 과거엔 경기 침체 초입이었음` : s >= 0.3 ? `${t}: 침체 신호(0.5)에 가까워지는 중` : `${t}: 침체 신호(0.5) 아래`;
    },
  },
  "FRED:PAYEMS": {
    up: "월간 고용 증가 폭 확대 → 경기 재가속, 금리 인하 기대 후퇴",
    down: "월간 고용 증가 폭 축소 → 경기 둔화, 금리 인하 기대 강화. 마이너스가 이어지면 침체 신호",
    threshold: { abs: 50 },
    level: (_, h) => {
      const v = h.map((x) => x.value).filter((x): x is number => x != null).slice(-3);
      if (v.length < 3) return null;
      const a = avg(v);
      const t = `최근 3개월 평균 ${a >= 0 ? "+" : ""}${Math.round(a)}천 명`;
      return a < 0 ? `${t}: 고용 감소, 침체 신호` : a < 50 ? `${t}: 둔화 (인구 증가를 겨우 따라가는 수준 이하)` : a < 150 ? `${t}: 완만한 증가` : `${t}: 강한 고용`;
    },
  },
  "FRED:ICSA": {
    up: "해고 증가 → 고용 둔화가 시작되는 선행 신호. 주간 지표라 가장 빨리 반응함",
    down: "해고 감소 → 고용 시장 탄탄",
    threshold: { pct: 10 },
    level: (v) => (v >= 300 ? "30만 건 이상: 과거 경기 둔화기 수준" : v < 250 ? "25만 건 미만: 해고가 적은 안정 구간" : null),
  },
  "SHIP:BDI": dryBulk,
  "SHIP:BCI": dryBulk,
  "SHIP:SCFI": container,
  "SHIP:CCFI": container,
  "SHIP:KCCI": container,
  "SHIP:KCCI_USW": container,
  "SHIP:KCCI_NEU": container,
  "SHIP:KCCI_SEA": container,
  "SHIP:FAX": air,
  "SHIP:AIR_ASIA_US": air,
  "SHIP:BDTI": tanker,
  "SHIP:BCTI": tanker,
  "HORMUZ:EIA_CRUDE": hormuz,
  "HORMUZ:EIA_PRODUCTS": hormuz,
  "HORMUZ:EIA_LNG": {
    up: "카타르·UAE LNG 수출 정상화 → 아시아·유럽 가스값 하방 압력",
    down: "중동 LNG 공급 차질 → 아시아 LNG 현물가(JKM)·유럽 가스값 상승, 한국 발전·도시가스 원가 부담",
    threshold: { pct: 10 },
  },
  "HORMUZ:EIA_WORLD": {
    up: "세계 석유 공급 증가 → 수요가 받쳐주지 않으면 재고 증가·유가 하방 압력",
    down: "공급 감소(감산·분쟁·차질) → 재고 감소·유가 상방 압력",
    threshold: { pct: 1 },
  },
  "YF:^TNX": {
    up: "할인율 상승 → 성장주·장기채에 부담, 대출·주택 위축. 경기 호조나 물가 우려가 원인",
    down: "할인율 하락 → 성장주·채권에 우호적. 경기 둔화 우려로 내리는 경우도 있어 원인 확인 필요",
    threshold: { abs: 0.2 },
  },
  // 장단기 금리차(10Y−2Y). 화면에서 10년물·2년물로 계산한 값
  "SPREAD:10Y2Y": {
    up: "금리차 확대(스티프닝): 경기 회복 기대로 장기금리가 오르거나, 경기 둔화로 연준 인하 기대가 커져 2년물이 빠르게 내리는 경우. 역전 해소 직후의 급한 확대는 침체 직전에 자주 나타났음",
    down: "금리차 축소(플래트닝): 연준 긴축으로 2년물이 오르거나 장기 성장 기대가 꺾임. 0 아래(역전)로 가면 경기 침체 선행 신호",
    threshold: { abs: 0.15 },
  },
  "FRED:DFEDTARU": {
    up: "긴축(금리 인상): 물가 잡기 우선, 유동성 축소 → 주식·채권 밸류에 부담",
    down: "완화(금리 인하): 유동성 확대 → 위험자산 우호적. 경기 침체 대응 인하면 주의",
    threshold: { abs: 0.01 },
  },
  "FRED:T10YIE": {
    up: "시장이 물가 재상승을 예상 → 금리 인하 여지 축소, 실물자산·원자재 강세 경향",
    down: "물가 둔화 기대 → 금리 인하 여지 확대. 너무 빠른 하락은 경기 둔화 신호",
    threshold: { abs: 0.1 },
  },
  "FRED:CPIAUCSL": {
    up: "전체 물가 재상승(에너지·식품 포함) → 실질소득 압박, 금리 인하 기대 후퇴. Core보다 크게 오르면 유가 영향",
    down: "전체 물가 둔화 → 소비 여력 개선, 금리 인하 기대 강화. Core보다 크게 내리면 유가 하락 영향",
    threshold: { abs: 0.2 },
  },
  "FRED:CPILFESL": {
    up: "기조 물가 재가속 → 연준 긴축 장기화 우려, 금리 상승 압력",
    down: "기조 물가 둔화 → 금리 인하 명분 강화, 주식·채권에 우호적",
    threshold: { abs: 0.2 },
  },
  "ISM:MANUFACTURING_PMI": {
    up: "제조업 경기 개선 → 경기민감주·원자재 유리. 50 위면 확장",
    down: "제조업 경기 둔화 → 방어주·채권 선호. 50 아래면 위축",
    threshold: { abs: 1.5 },
    level: (v) => (v >= 50 ? "50 이상: 제조업 확장 국면" : "50 미만: 제조업 위축 국면"),
  },
  "YF:CL=F": {
    up: "수요 강세 또는 공급 차질 → 에너지주 유리, 물가 상승 압력(금리에 부담)",
    down: "수요 둔화 또는 공급 증가 → 물가 부담 완화, 정유·항공 등 원가 개선. 급락은 경기 둔화 신호",
    threshold: { pct: 7 },
  },
  "YF:KRW=X": {
    up: "원화 약세(달러 강세) → 수출주 환율 효과, 외국인 자금 이탈 압력, 해외 자산 원화 평가액 증가",
    down: "원화 강세 → 외국인 자금 유입 우호, 수입 물가 안정, 해외 자산 원화 환산액 감소",
    threshold: { pct: 2 },
  },
  "CNN:FEAR_GREED": fearGreed,
  "FG:NASDAQ": fearGreed,
  "FG:KOSPI": fearGreed,
  "FG:KOSDAQ": fearGreed,
  "KOFIA:CREDIT_KOSPI": credit,
  "KOFIA:CREDIT_KOSDAQ": credit,
  "VAL:KOSPI_FPER": fper,
  "VAL:KOSDAQ_FPER": fper,
  "VAL:SPX_FPER": fper,
  "VAL:NDX_FPER": fper,
  "VAL:KOSPI_FPBR": fpbr,
  "VAL:KOSDAQ_FPBR": fpbr,
  "VAL:KOSPI_TPER": tper,
  "VAL:KOSDAQ_TPER": tper,
  "VAL:SPX_TPER": tper,
  "VAL:NDX_TPER": tper,
  "VAL:KOSPI_TPBR": tpbr,
  "VAL:KOSDAQ_TPBR": tpbr,
  "VAL:SPX_TPBR": tpbr,
  "VAL:BUFFETT_US": buffett,
  "VAL:BUFFETT_KR": buffett,
};

export type Trend = {
  dir: "up" | "down" | "flat";
  since: string; // 비교 기준 날짜
  change: number; // abs면 같은 단위 차이, pct면 변화율 %
  isPct: boolean;
  up: string;
  down: string;
  level: string | null;
};

const LOOKBACK_DAYS = 90;
const MIN_DAYS = 21; // 이력이 이보다 짧으면 판단하지 않음

export function getTrend(seriesId: string, history: MacroObservation[]): Trend | null {
  const m = MEANINGS[seriesId];
  const last = history.at(-1);
  if (!m || !last || last.value === null) return null;
  const level = m.level ? m.level(last.value, history) : null;
  const t = new Date(last.date).getTime();
  const days = (d: string) => (t - new Date(d).getTime()) / 86400_000;
  // 3개월 전 이전의 가장 가까운 값. 이력이 짧으면 가장 오래된 값
  let base = [...history].reverse().find((h) => h.value !== null && days(h.date) >= LOOKBACK_DAYS);
  if (!base) base = history.find((h) => h.value !== null);
  const isPct = "pct" in m.threshold;
  if (!base || base.value === null || days(base.date) < MIN_DAYS) {
    return { dir: "flat", since: "", change: 0, isPct, up: m.up, down: m.down, level };
  }
  const change = isPct ? ((last.value - base.value) / Math.abs(base.value)) * 100 : last.value - base.value;
  const limit = "pct" in m.threshold ? m.threshold.pct : m.threshold.abs;
  const dir = change >= limit ? "up" : change <= -limit ? "down" : "flat";
  return { dir, since: base.date, change, isPct, up: m.up, down: m.down, level };
}
