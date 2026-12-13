import { Card } from "@/components/Card";
import { buildExportItems, ExportSections } from "@/components/ExportCharts";
import { ExportPrelim } from "@/components/ExportPrelim";
import { SetupNotice } from "@/components/SetupNotice";
import { getExportPrelim, getExports } from "@/lib/queries";

export default async function ExportsPage() {
  const [rows, prelim] = await Promise.all([getExports(), getExportPrelim()]);
  const items = buildExportItems(rows);
  return (
    <>
      <SetupNotice />
      <Card title="이번 달 수출 잠정치 (관세청 10일 단위)">
        <ExportPrelim rows={prelim} priceItems={items} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          1~10일분은 11일, 1~20일분은 21일, 월 전체는 다음 달 1일에 나오는 관세청 잠정치(수출신고수리일 기준, 그 달 1일부터 누계). 10대 품목 단위라 반도체는 전체로만 나옴.
          조업일수 차이는 보정 안 함. 전월까지는 정정분이 반영돼 조금씩 바뀜.
        </p>
      </Card>
      <h2 className="text-sm font-medium text-zinc-500">품목별 월간 확정치 (HS코드)</h2>
      <ExportSections items={items} />
      <p className="text-xs leading-relaxed text-zinc-400">
        관세청 수출입무역통계(HSK 10단위) 월간 확정치. 매월 15일 전후 전월분이 올라옴(빨간 막대 = 가장 최근 달). 단가는 수출 금액 ÷ 순중량이라 제품 구성(고용량·고부가 비중)이 바뀌면
        같이 움직임. 2019-01부터.
      </p>
    </>
  );
}
