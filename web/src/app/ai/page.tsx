import { CapexCards, OpenRouterCards, RampCards, TsmcCard } from "@/components/AiCycle";
import { ArrSection } from "@/components/ArrSection";
import { Card } from "@/components/Card";
import { SetupNotice } from "@/components/SetupNotice";
import { getAi } from "@/lib/queries";

export default async function AiPage() {
  const rows = await getAi();
  return (
    <>
      <SetupNotice />
      <Card title="AI 수요: OpenRouter 토큰 사용량">
        <OpenRouterCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          여러 AI 모델을 한 API로 쓰게 해 주는 중개 서비스 OpenRouter의 공개 트래픽(상위 50개 모델+기타)을 날마다 최근 7일치로 합친 값(어제까지 매일 갱신, 7일 합이라 주말 감소 같은 요일 효과는 없음). 전체 AI 시장이 아니라 주로 개발자·코딩 도구 쪽
          수요를 보여주는 표본이고, 토큰 수는 모델마다 토크나이저가 달라 개발사 간 비교는 대략적임. 2025-01부터. Source: OpenRouter (openrouter.ai/rankings), CC BY 4.0.
        </p>
      </Card>
      <Card title="기업 AI 도입·지출: Ramp AI Index">
        <RampCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          법인카드·지출관리 회사 Ramp의 미국 고객사(8.5만여 곳, 주로 중소·중견기업) 카드·청구서 결제를 집계한 값. 도입률은 그달 AI 제품·서비스에 돈을 낸 기업 비율(무료 사용·개인 결제는
          안 잡혀 실제보다 낮게 나옴), 1인당 지출은 AI에 돈을 쓰는 기업만 대상. 토큰 지표는 기업이 OpenAI·Anthropic 등 API에 낸 사용량 기반 청구(2025-01~, 토~금 주간)로,
          위 OpenRouter(개발자 중개 트래픽)와 달리 기업 직접 계약 쪽을 보여줌. 토큰 지출·사용량은 Ramp가 정한 지수라 절대 금액·토큰 수가 아니라 흐름(증감)만 비교 가능함.
          단가는 입력·출력·캐시 토큰을 합친 평균(할인 반영). Source: Ramp Economics Lab (ramp.com/data/ai-index).
        </p>
      </Card>
      <Card title="AI 매출: 대표 AI 기업 5곳 ARR(연환산 매출)">
        <ArrSection />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          비상장사라 정기 공시가 없어 회사 발표·언론 보도의 ARR(현재 매출 속도를 1년으로 환산한 값)을 날짜별로 모아 이은 것. 회사마다 계산 방식이 달라(사용량 기반 매출 환산법,
          클라우드 파트너 판매분 총액·순액 등) 회사 간 비교는 대략적임. 모델 개발사 2곳(OpenAI·Anthropic)과 매출 공개가 잦은 앱 3곳(코딩 Cursor·Lovable, 검색 Perplexity).
          일부 값은 집계 사이트(Exploding Topics·Clinkbill·ARR Club·Okara) 정리를 따름. 값 추가는 web/src/lib/aiArr.ts에 한 줄 넣으면 됨.
        </p>
      </Card>
      <Card title="AI 투자: 빅테크 설비투자(CAPEX)">
        <CapexCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          마이크로소프트·알파벳·아마존·메타·오라클의 현금흐름표 &quot;유형자산 취득&quot;(SEC XBRL). 금융리스로 들여온 서버·데이터센터는 빠져 있어 회사 발표 CAPEX보다 작을 수 있음.
          회계연도가 달라(마소 6월, 오라클 5월 결산) 분기말이 속한 달력 분기로 묶음. YoY는 4분기 전 대비.
        </p>
      </Card>
      <Card title="AI 반도체: TSMC 월매출">
        <TsmcCard rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          매달 10일 전후 대만 공시(MOPS)로 나오는 TSMC 월매출. 엔비디아·브로드컴 등 AI 칩 생산이 몰려 있어 AI 반도체 수요를 가장 빨리 보여주는 월간 지표.
        </p>
      </Card>
    </>
  );
}
