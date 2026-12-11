import Link from "next/link";
import { Card } from "@/components/Card";
import { MacroGrid } from "@/components/MacroGrid";
import { MddChart } from "@/components/MddChart";
import { SentimentNote } from "@/components/SentimentNote";
import { SetupNotice } from "@/components/SetupNotice";
import { getMdd, getSentiment, sliceHistory } from "@/lib/queries";

const RANGES = { "1y": ["1년", 1], "3y": ["3년", 3], "10y": ["10년", 10], "20y": ["20년", 20] } as const;
type Range = keyof typeof RANGES;

export default async function SentimentPage({ searchParams }: PageProps<"/sentiment">) {
  const sp = await searchParams;
  const range: Range = typeof sp.range === "string" && sp.range in RANGES ? (sp.range as Range) : "10y";
  const [label, years] = RANGES[range];
  const [rows, mdd] = await Promise.all([getSentiment(), getMdd()]);
  return (
    <>
      <SetupNotice />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">심리 지표</h1>
        <div className="flex flex-wrap gap-1 text-sm">
          {(Object.keys(RANGES) as Range[]).map((k) => (
            <Link
              key={k}
              href={`/sentiment?range=${k}`}
              className={`rounded-md px-2.5 py-1 ${k === range ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900"}`}
            >
              {RANGES[k][0]}
            </Link>
          ))}
        </div>
      </div>
      <Card title={`4대 지수 고점 대비 하락률 (MDD, 최근 ${label})`}>
        <MddChart rows={sliceHistory(mdd, years)} />
      </Card>
      <Card title={`심리 지표 (최근 ${label}${years > 3 ? ", 주별" : ""})`}>
        <MacroGrid rows={sliceHistory(rows, years)} />
        <SentimentNote />
      </Card>
    </>
  );
}
