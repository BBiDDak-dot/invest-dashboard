import { Card } from "@/components/Card";
import { MacroGrid } from "@/components/MacroGrid";
import { OilCurve } from "@/components/OilCurve";
import { SetupNotice } from "@/components/SetupNotice";
import { getMacro, isCurve, isHormuz, isOil, isShip } from "@/lib/queries";

export default async function EnergyPage() {
  const rows = await getMacro();
  return (
    <>
      <SetupNotice />
      <Card title="원유·석유제품 가격 (최근 3년)">
        <MacroGrid rows={rows.filter((r) => isOil(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          WTI·브렌트·휘발유(RBOB)·경유(ULSD)는 선물 근월물 일별 종가, 항공유는 EIA 미 걸프만 현물가(1주 정도 늦게 올라옴). 1배럴 = 42갤런.
        </p>
      </Card>
      <Card title="해운 운임 지수 (최근 3년)">
        <MacroGrid rows={rows.filter((r) => isShip(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          BDI·BCI·BDTI·BCTI는 발틱거래소 일별 지수(동방재부 경유), SCFI·CCFI는 상하이해운거래소 주간 지수(매주 금요일). BDI는 철광석·석탄·곡물 같은 벌크선,
          BCI는 그중 가장 큰 케이프사이즈선(주로 철광석), SCFI는 상하이발 컨테이너 현물 운임, CCFI는 중국발 계약 운임까지 포함해 SCFI보다 느리게 움직임.
          신조선가 지수(Clarksons)는 유료라 넣지 못함.
        </p>
      </Card>
      <Card title="호르무즈 해협 통과량·세계 석유 공급">
        <MacroGrid rows={rows.filter((r) => isHormuz(r.series_id))} />
        <div className="mt-3 space-y-1 text-xs text-zinc-400">
          <p>
            EIA 막대(분기): 미 에너지정보청 단기 전망(STEO)이 Vortexa 유조선 추적으로 낸 추정치. AIS를 끄고 지나는 배까지 추정에 넣어 실제 물동량에 가까움.
            매달 STEO 때 최근 6개 분기가 나오고, 사이트가 받아 쌓아 둠(2025년 2분기부터).
          </p>
          <p>
            AIS 선(일별): IMF PortWatch가 AIS 신호를 켠 배만 센 7일 평균. 2026년 3월 전쟁 이후 AIS를 끄거나 GPS 교란을 받는 배가 많아 실제보다 크게 적게 잡힘(하한으로 볼 것).
            세계 해상 원유 물동량의 약 4분의 1이 이 해협을 지남.
          </p>
        </div>
      </Card>
      <Card title="유가 선물 곡선 (콘탱고·백워데이션)">
        <OilCurve rows={rows.filter((r) => isCurve(r.series_id))} />
      </Card>
    </>
  );
}
