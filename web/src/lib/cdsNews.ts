// 언론에 보도된 5년 만기 CDS 프리미엄(bp) 기록.
// CDS 시세는 Bloomberg·ICE·S&P(Markit) 유료라 자동 수집이 안 됨 → 기사에 나온 값을 날짜별로 모음.
// 갱신: points에 { date, bp, src, url } 한 줄 추가 → main에 커밋하면 Vercel이 다시 배포함.
//   date = 그 값의 시점(YYYY-MM-DD), bp = 베이시스포인트(1% = 100bp), note = (선택) 장중 고점 등 주의 사항

export type CdsPoint = { date: string; bp: number; src: string; url: string; note?: string };
export type CdsCompany = { id: string; name: string; desc: string; color: string; points: CdsPoint[] };

const REUTERS_OCT15 = "https://www.businessday.co.za/world/international-companies/2026-10-15-ai-credit-fears-push-tech-default-insurance-to-record-highs/";
const MEGAWATT_NOV26 = "https://everymegawatt.com/thanksgiving-ai-cds-nvidia-record-coreweave-1450";

export const CDS_NEWS: CdsCompany[] = [
  {
    id: "crwv",
    name: "코어위브",
    desc: "네오클라우드",
    color: "var(--series-2)",
    points: [
      { date: "2026-07-28", bp: 855, src: "24/7 Wall St.", url: "https://247wallst.com/investing/2026/07/29/nebius-drops-10-coreweave-sinks-9-as-rising-credit-swap-costs-hit-the-ai-cloud-trade/" },
      { date: "2026-10-15", bp: 1194.5, src: "Bloomberg (ICE Data Services)", url: "https://news.bloombergtax.com/bankruptcy-law/coreweave-risk-gauge-hits-record-pricing-60-odds-of-default", note: "장중 고점" },
      { date: "2026-11-25", bp: 1314, src: "Reuters (S&P Global)", url: MEGAWATT_NOV26 },
      { date: "2026-11-26", bp: 1452.94, src: "ZeroHedge 차트 인용", url: MEGAWATT_NOV26, note: "장중" },
    ],
  },
  {
    id: "orcl",
    name: "오라클",
    desc: "하이퍼스케일러(OpenAI 데이터센터)",
    color: "var(--series-1)",
    points: [
      { date: "2025-12-11", bp: 139, src: "ROIC.ai", url: "https://www.roic.ai/news/oracles-5-year-cds-surges-to-139-bps-signaling-heightened-credit-risk-perception-amid-strong-fundamentals-12-11-2025" },
      { date: "2025-12-31", bp: 145, src: "24/7 Wall St. (연말 약 145bp)", url: "https://247wallst.com/investing/2026/07/29/nebius-drops-10-coreweave-sinks-9-as-rising-credit-swap-costs-hit-the-ai-cloud-trade/", note: "기사에 '작년 말 약 145'로만 나옴" },
      { date: "2026-07-29", bp: 215, src: "24/7 Wall St.", url: "https://247wallst.com/investing/2026/07/29/nebius-drops-10-coreweave-sinks-9-as-rising-credit-swap-costs-hit-the-ai-cloud-trade/", note: "'215bp 이상'" },
      { date: "2026-10-08", bp: 260, src: "Reuters", url: REUTERS_OCT15 },
      { date: "2026-10-15", bp: 288, src: "Reuters", url: REUTERS_OCT15 },
      { date: "2026-11-25", bp: 356, src: "Reuters (S&P Global)", url: MEGAWATT_NOV26 },
      { date: "2026-11-26", bp: 371.03, src: "ZeroHedge 차트 인용", url: MEGAWATT_NOV26 },
      { date: "2026-12-04", bp: 384.87, src: "Reuters (S&P Global Markit)", url: "https://www.thestar.com.my/tech/tech-news/2026/12/05/oracle039s-five-year-cds-widens-to-new-peak-bond-yield-hits-record-high" },
    ],
  },
  {
    id: "softbank",
    name: "소프트뱅크",
    desc: "OpenAI 최대 투자자",
    color: "var(--series-4)",
    points: [{ date: "2026-10-15", bp: 424, src: "Reuters", url: REUTERS_OCT15 }],
  },
  {
    id: "nvda",
    name: "엔비디아",
    desc: "AI 칩",
    color: "var(--series-3)",
    points: [
      { date: "2026-11-25", bp: 147.27, src: "Investing.com", url: MEGAWATT_NOV26, note: "장중 고점" },
      { date: "2026-11-26", bp: 144.98, src: "ZeroHedge 차트 인용", url: MEGAWATT_NOV26 },
    ],
  },
];
