import { Card } from "@/components/Card";
import { GasCharts } from "@/components/GasCharts";
import { MacroGrid } from "@/components/MacroGrid";
import { OilCurve } from "@/components/OilCurve";
import { SetupNotice } from "@/components/SetupNotice";
import { getGas, getMacro, isAirFreight, isCurve, isHormuz, isOil, isShip } from "@/lib/queries";

export default async function EnergyPage() {
  const [rows, gas] = await Promise.all([getMacro(), getGas()]);
  return (
    <>
      <SetupNotice />
      <Card title="원유·석유제품 가격 (최근 3년)">
        <MacroGrid rows={rows.filter((r) => isOil(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          WTI·브렌트·휘발유(RBOB)·경유(ULSD)는 선물 근월물 일별 종가, 항공유는 EIA 미 걸프만 현물가(1주 정도 늦게 올라옴). 1배럴 = 42갤런.
        </p>
      </Card>
      <Card title="미국 천연가스·리그 수·셰일오일 (EIA, 2015~)">
        <GasCharts rows={gas} />
        <p className="mt-3 text-xs text-zinc-400">
          모두 미 에너지정보청(EIA) 공개 통계. 수평·수직·방향별 리그 수(Baker Hughes 주간)는 Baker Hughes 사이트가 수집 서버 접속을 막아 넣지 못함.
          일본 원유 도입가격은 무료로 받을 수 있는 정기 데이터가 없어 뺌.
        </p>
      </Card>
      <Card title="해운 운임 지수 (최근 3년)">
        <MacroGrid rows={rows.filter((r) => isShip(r.series_id) && !isAirFreight(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          BDI·BCI·BDTI·BCTI는 발틱거래소 일별 지수(동방재부 경유), SCFI·CCFI는 상하이해운거래소 주간 지수(매주 금요일). BDI는 철광석·석탄·곡물 같은 벌크선,
          BCI는 그중 가장 큰 케이프사이즈선(주로 철광석), SCFI는 상하이발 컨테이너 현물 운임, CCFI는 중국발 계약 운임까지 포함해 SCFI보다 느리게 움직임.
          KCCI는 한국해양진흥공사가 매주 월요일 내는 부산발 13개 항로 컨테이너 운임(공표 운임 25%+화주 계약 운임 75%, 2022-11부터)으로, 한국 수출 기업이 실제로 내는 운임에 가까움.
          신조선가 지수(Clarksons)는 유료라 넣지 못함.
        </p>
      </Card>
      <Card title="항공 운임 지수">
        <MacroGrid rows={rows.filter((r) => isAirFreight(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          FAX는 Freightos가 실제 예약 운임으로 매주 내는 글로벌 항공 운임(1kg당 달러). 공개 화면에 최근 7주만 나와서 2026-11부터 사이트가 매주 받아 쌓는 중.
          긴 흐름은 미 노동통계국(BLS)의 아시아→미국 항공화물 가격지수(월간, 2000년=100)로 봄. 업계 대표 지수인 발틱 항공 운임 지수(BAI, TAC Index)는 유료라 넣지 못함.
        </p>
      </Card>
      <Card title="호르무즈 해협 통과량·세계 석유 공급">
        <MacroGrid rows={rows.filter((r) => isHormuz(r.series_id))} />
        <p className="mt-3 text-xs text-zinc-400">
          미 에너지정보청(EIA) 단기 전망(STEO)이 Vortexa 유조선 추적으로 낸 분기 추정치. AIS를 끄고 지나는 배까지 추정에 넣어 실제 물동량에 가까움.
          매달 STEO 때 최근 6개 분기가 나오고, 사이트가 받아 쌓아 둠(2025년 2분기부터). 평소 세계 해상 원유 물동량의 약 4분의 1이 이 해협을 지남.
        </p>
      </Card>
      <Card title="유가 선물 곡선 (콘탱고·백워데이션)">
        <OilCurve rows={rows.filter((r) => isCurve(r.series_id))} />
      </Card>
    </>
  );
}
