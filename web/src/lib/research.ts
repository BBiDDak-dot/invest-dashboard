import "server-only";
import { select } from "@/lib/db";

// AI 리서치: 주간 종목 전수 스캔(stock_scan·scan_runs) + 이벤트 딥다이브(event_reports). 025 SQL
export type ScanRow = {
  id: string;
  week_start: string;
  market: "KR" | "US";
  ticker: string;
  name: string;
  facts: string | null;
  gemini_score: number | null;
  gemini_reason: string | null;
  finalist: boolean;
  rank: number | null;
  claude_score: number | null;
  verdict: string | null;
  line: string | null;
};
export type ScanRun = {
  week_start: string;
  ran_at: string;
  universe: number | null;
  scored: number | null;
  gemini_calls: number | null;
  models: string | null;
  cost_usd: number | null;
  report: string | null;
};
export type EventReport = {
  id: string;
  date: string;
  ticker: string;
  market: string;
  name: string;
  kind: string;
  trigger: string | null;
  headline: string | null;
  severity: number | null;
  impact: string | null;
  action: string | null;
  research: string | null;
  judgment: string | null;
  sources: { title: string; url: string }[];
  models: string | null;
  cost_usd: number | null;
  created_at: string;
};

// 테이블이 아직 없으면 missing=true
export async function getScan(week?: string): Promise<{ run: ScanRun | null; rows: ScanRow[]; weeks: string[]; missing: boolean }> {
  try {
    const runs = await select<ScanRun>("scan_runs", "select=*&order=week_start.desc&limit=12");
    const run = (week ? runs.find((r) => r.week_start === week) : runs[0]) ?? null;
    const rows = run ? await select<ScanRow>("stock_scan", `select=*&week_start=eq.${run.week_start}&order=gemini_score.desc.nullslast&limit=300`) : [];
    return { run, rows, weeks: runs.map((r) => r.week_start), missing: false };
  } catch {
    return { run: null, rows: [], weeks: [], missing: true };
  }
}

export async function getEvents(limit = 40): Promise<EventReport[]> {
  try {
    return await select<EventReport>("event_reports", `select=id,date,ticker,market,name,kind,trigger,headline,severity,impact,action,created_at&order=date.desc,created_at.desc&limit=${limit}`);
  } catch {
    return [];
  }
}

export async function getEvent(id: string): Promise<EventReport | null> {
  const [row] = await select<EventReport>("event_reports", `select=*&id=eq.${encodeURIComponent(id)}`);
  return row ?? null;
}
