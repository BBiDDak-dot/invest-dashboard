import { CapexCards, CashFlowCards, FwdEpsCards, OpenRouterCards, RampCards, SemiSpotCards, TsmcCard } from "@/components/AiCycle";
import { BondYieldCards, CdsNewsSection, ContractCards, CreditRiskCards, MemoryRevCards } from "@/components/AiCredit";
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
      <Card title="기업 AI 토큰: Ramp AI Index">
        <RampCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          법인카드·지출관리 회사 Ramp의 미국 고객사가 OpenAI·Anthropic 등 API에 직접 낸 사용량 기반 청구를 집계한 값(2025-01~). 위 OpenRouter(개발자 중개 트래픽)와 달리 기업
          직접 계약 쪽을 보여줌. 모델별 사용량은 Ramp가 정한 지수(토~금 주간)라 실제 토큰 수가 아니라 흐름(증감)과 모델 간 비중만 비교 가능하고, 위쪽 버튼으로 점유율로 바꿔 볼 수
          있음. 단가는 입력·출력·캐시 토큰을 합친 일별 평균(할인 반영). Source: Ramp Economics Lab (ramp.com/data/ai-index).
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
      <Card title="AI 투자 여력: 영업현금흐름(OCF) vs CAPEX·FCF">
        <CashFlowCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          영업현금흐름=현금흐름표 &quot;영업활동으로 인한 현금흐름&quot;(SEC XBRL), FCF=영업현금흐름−CAPEX(위 카드와 같은 유형자산 취득). 회사 발표 FCF와 다를 수 있음
          (예: 아마존은 금융리스 원금 상환까지 빼서 발표). CAPEX÷OCF가 오르면 AI 투자가 번 돈을 더 많이 쓰고 있다는 뜻이라, 100%에 가까워지면 차입·자사주 축소 등으로 이어질 수 있음.
        </p>
      </Card>
      <Card title="메모리 실적 기대: 삼성전자·SK하이닉스 12M Fwd EPS">
        <FwdEpsCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          증권사 컨센서스(와이즈리포트) 연간 EPS 추정치를 앞으로 12개월로 가중한 값(올해 결산 추정치×남은 기간 비율 + 내년 결산 추정치×나머지). 애널리스트들이 이익 전망을
          올리는 중인지(실적 상향 사이클) 내리는 중인지 보는 용도이고, 주가÷이 값이 12M Fwd PER. 과거분은 와이즈리포트 컨센서스 추이의 월말 평균으로 다시 계산한 값(무료로는 최근 1년치만 공개돼 2025-12부터),
          기록 시작 뒤로는 수집 때마다 그날 값을 쌓음(지배주주 기준, 원). Source: 와이즈리포트(네이버 증권 기업정보).
        </p>
      </Card>
      <Card title="AI 메모리: DRAM·NAND 현물가">
        <SemiSpotCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          대만 TrendForce의 DRAMeXchange 첫 화면에 공개되는 현물(스팟) 시장 세션 평균가(달러). 현물가는 유통 시장 거래라 대형 고객 계약가보다 먼저 움직여 메모리 업황의 선행 지표로 봄.
          DRAM 칩은 매일, 모듈·GDDR·NAND 웨이퍼는 주 1회 갱신. 과거 차트는 유료 회원 전용이라 이력은 매 수집 때 쌓은 값(과거분은 인터넷 아카이브 저장본, 저장본이 없는 날은 빔).
          eTT는 검증 안 된 등급 칩이라 뺌. Source: DRAMeXchange (dramexchange.com).
        </p>
      </Card>
      <Card title="AI 메모리: DRAM·NAND 고정거래가(계약가)">
        <ContractCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          메모리 업체가 PC·서버 제조사 같은 대형 고객과 맺는 월 단위 계약 가격(세션 평균, 달러). 메모리 업체 매출에 직접 반영되는 가격이라 실적과 가장 가깝고, 현물가는 이보다 먼저 움직임.
          무료 공개는 한 달 늦음(최신 달은 유료 회원 전용). 과거분은 인터넷 아카이브 저장본·국내 기사로 채운 값. Source: DRAMeXchange (dramexchange.com).
        </p>
      </Card>
      <Card title="메모리 실적 속보: 난야·윈본드 월매출">
        <MemoryRevCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          대만 메모리 업체는 매달 10일 전후 월매출을 공시(MOPS)해, 분기 실적을 기다리지 않고 메모리 가격·출하 흐름을 확인할 수 있음. 난야는 범용 D램 비중이 커 D램 고정거래가와 거의 같이 움직임.
        </p>
      </Card>
      <Card title="AI 신용: 하이퍼스케일러·네오클라우드 부도 위험(주가 기반)">
        <CreditRiskCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          CDS는 무료 출처가 없어 주가로 계산한 부도거리(Merton 모형, Bharath·Shumway 2008 단순화 공식)를 씀. 시가총액·주가 변동성·차입금(SEC 공시, 단기 차입+장기 차입×½, 금융리스 포함)으로
          자산가치가 부채 아래로 떨어지기까지 표준편차 몇 개만큼 남았는지 계산. 2 아래면 위험, 1 아래면 매우 위험으로 봄. 1년 부도확률은 실제 확률이 아니라 위험 순위·추세용이고, 환산 스프레드는
          부도확률×(1−회수율 40%)로 CDS와 단위만 맞춘 참고값. 운용리스(데이터센터 임차)는 빠져 있어 네오클라우드 위험은 실제보다 낮게 나올 수 있음. Source: SEC XBRL, Yahoo Finance.
        </p>
      </Card>
      <Card title="AI 신용: 코어위브·오라클 회사채 수익률">
        <BondYieldCards rows={rows} />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          같은 채권이 상장된 프랑크푸르트 거래소 시세(마지막 가격 기준 만기수익률)를 하루 두 번 기록. 미국 장외 체결가(FINRA TRACE)와 조금 다를 수 있고, 무료 과거 이력이 없어 2026-12부터 쌓임.
          스프레드=수익률−만기가 가장 가까운 미 국채 금리(FRED). CDS가 오르면 보통 회사채 스프레드도 같이 벌어져, CDS를 대신해 매일 볼 수 있는 시장 가격임. Source: Deutsche Börse, FRED.
        </p>
      </Card>
      <Card title="AI 신용: 보도된 CDS 프리미엄">
        <CdsNewsSection />
        <p className="mt-3 text-xs leading-relaxed text-zinc-400">
          CDS(신용부도스와프)는 회사채 부도에 대비한 보험료로, 5년 만기 연 bp(100bp=1%). 시세는 유료라 Reuters·Bloomberg 등 기사에 나온 값만 날짜별로 모음(점 사이는 보도가 없는 구간).
          값 추가는 web/src/lib/cdsNews.ts에 한 줄 넣으면 됨.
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
