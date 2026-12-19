const IMPACT: Record<string, string> = {
  긍정: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  부정: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300",
  중립: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
};
const SEVERITY = ["", "낮음", "보통", "주의", "높음", "매우 높음"];

export function ImpactBadge({ impact, severity }: { impact: string | null; severity: number | null }) {
  if (!impact && !severity) return <span className="text-xs text-zinc-400">판단 전</span>;
  return (
    <span className={`inline-block shrink-0 rounded px-1.5 py-0.5 text-xs ${IMPACT[impact ?? ""] ?? IMPACT["중립"]}`}>
      {impact ?? "-"}
      {severity ? ` · 중요도 ${SEVERITY[severity] ?? severity}` : ""}
    </span>
  );
}

export function VerdictBadge({ verdict }: { verdict: string | null }) {
  if (!verdict) return null;
  const cls = verdict.startsWith("채택") ? IMPACT["긍정"] : verdict === "보류" ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" : IMPACT["중립"];
  return <span className={`inline-block shrink-0 rounded px-1.5 py-0.5 text-xs ${cls}`}>{verdict}</span>;
}
