import "server-only";
import { select, storage } from "@/lib/db";

// 주간 투자 노트 (024_weekly_notes.sql)
export type NoteBlock =
  | { id: string; type: "text"; text: string }
  | { id: string; type: "heading"; text: string }
  | { id: string; type: "image"; path: string; caption?: string };

export type NoteTarget = { ticker: string; name: string; market: "KR" | "US" | "CASH"; target: number | null; memo?: string };

export type NoteReview = {
  brief?: string; // 1단계: 자료 판독 (사진·사이트 데이터)
  ideas?: string; // 2단계: 신규 종목 발굴
  final?: string; // 3단계: 리뷰·최종 의견
  models?: Record<string, string>;
  errors?: Record<string, string>;
  at?: string;
};

export type WeeklyNote = {
  id: number;
  week_start: string;
  title: string | null;
  blocks: NoteBlock[];
  targets: NoteTarget[];
  review: NoteReview | null;
  updated_at: string;
};

// 날짜(YYYY-MM-DD)가 속한 주의 월요일
export function mondayOf(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export const blockId = () => Math.random().toString(36).slice(2, 10);

// 새 노트의 기본 틀
export function templateBlocks(): NoteBlock[] {
  return [
    { id: blockId(), type: "heading", text: "이번 주 시장 판단" },
    { id: blockId(), type: "text", text: "" },
    { id: blockId(), type: "heading", text: "주간 투자전략" },
    { id: blockId(), type: "text", text: "" },
    { id: blockId(), type: "heading", text: "리밸런싱 계획" },
    { id: blockId(), type: "text", text: "" },
  ];
}

// 테이블이 아직 없으면 missing=true
export async function getNotes(): Promise<{ rows: Pick<WeeklyNote, "id" | "week_start" | "title" | "review" | "updated_at">[]; missing: boolean }> {
  try {
    const rows = await select<WeeklyNote>("weekly_notes", "select=id,week_start,title,review,updated_at&order=week_start.desc&limit=200");
    return { rows, missing: false };
  } catch {
    return { rows: [], missing: true };
  }
}

export async function getNote(id: number): Promise<WeeklyNote | null> {
  const [row] = await select<WeeklyNote>("weekly_notes", `select=*&id=eq.${id}`);
  return row ?? null;
}

// 지난주 노트 (리뷰 때 비교용)
export async function getPrevNote(weekStart: string): Promise<WeeklyNote | null> {
  const [row] = await select<WeeklyNote>("weekly_notes", `select=*&week_start=lt.${weekStart}&order=week_start.desc&limit=1`);
  return row ?? null;
}

// 사진 블록의 열람 주소 (1일)
export async function imageUrls(blocks: NoteBlock[]): Promise<Record<string, string>> {
  const paths = blocks.flatMap((b) => (b.type === "image" ? [b.path] : []));
  const urls = await Promise.all(paths.map((p) => storage.signDownload("notes", p, 86400).catch(() => "")));
  return Object.fromEntries(paths.map((p, i) => [p, urls[i]]));
}

// 종목별 현재 비중(%) + 현금(CASH)
export function currentWeights(pf: { holdings: { ticker: string; weight: number | null }[]; cash: number; total: number }): Record<string, number | null> {
  return {
    ...Object.fromEntries(pf.holdings.map((h) => [h.ticker, h.weight])),
    CASH: pf.total ? (pf.cash / pf.total) * 100 : null,
  };
}
