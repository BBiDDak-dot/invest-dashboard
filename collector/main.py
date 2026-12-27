"""수집 진입점. 사용법: python main.py [--days N]"""

import argparse
import datetime as dt
import os
import sys

import ai_cycle
import bond_yields
import calendar_events
import call_notes
import cleanup
import db
import disclosures
import earnings
import exports
import exports_prelim
import financials
import flows
import freight
import gemini_probe
import eia_probe
import gas
import hormuz
import stock_flows
import us_earnings
import cpi_consensus
import deepdive
import stock_scan
import credit_risk
import macro
import macro_check
import news_clips
import oil_curve
import pbr_band
import prices
import semi_eps
import semi_contract
import semi_spot
import valuation
import buffett
import sentiment
import snapshot

# DB 미연결(dry run) 시 사용할 예시 종목
SAMPLE_WATCHLIST = [
    {"ticker": "005930", "market": "KR", "corp_code": "00126380"},
    {"ticker": "AAPL", "market": "US", "corp_code": None},
]


ON_DEMAND = {"지표 점검", "공포탐욕 비교", "수출 품목 점검", "수출 잠정치 점검", "반도체 현물가 백필", "심리 지표", "반도체 EPS 점검", "컨콜 후기 점검", "빅테크 현금흐름", "Gemini 영상 점검", "반도체 계약가 백필", "반도체 계약가 점검", "종목 전수 스캔", "EIA 점검"}  # 정기 수집에선 빼고 only로 부를 때만 실행
# 자주 도는 가벼운 수집(--group fast, 1시간마다): 장중에 새로 생기는 것만. 나머지는 하루 두 번 전체 수집 때
FAST = {"시세", "공시", "실적 스크리닝", "순자산 기록", "산업 클리핑", "OpenRouter 토큰", "반도체 현물가", "반도체 Fwd EPS", "이벤트 딥다이브"}
# 수급은 장 마감 뒤(16시 KST~) 빠른 수집에도 넣음: 전체 수집 예약이 GitHub에서 빠져도 그날 수급이 들어오게
FAST_AFTER_CLOSE = {"수급", "종목 수급"}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--days", type=int, default=10, help="며칠 전부터 수집할지 (처음엔 크게, 예: 1000)")
    parser.add_argument("--only", default="", help="이 이름의 수집기만 실행 (쉼표로 여러 개, 시험용)")
    parser.add_argument("--group", default="full", choices=["full", "fast"], help="fast: 자주 도는 가벼운 수집만")
    args = parser.parse_args()
    only = {s.strip() for s in args.only.split(",") if s.strip()}
    start = dt.date.today() - dt.timedelta(days=args.days)

    if os.environ.get("GITHUB_ACTIONS") and not db.URL:
        sys.exit("SUPABASE_URL이 비어 있음. GitHub Secrets 이름을 확인할 것.")

    watchlist = db.select("watchlist", "select=ticker,market,corp_code") if db.URL else SAMPLE_WATCHLIST

    failed = []
    for name, job in [
        ("시세", lambda: prices.collect(start, watchlist)),
        ("공시", lambda: disclosures.collect(start, watchlist)),
        # 빠른 수집에선 잠정실적만 (정기보고서 다중회사 조회는 최대 15분이라 전체 수집 때만)
        ("실적 스크리닝", lambda: earnings.collect(start, periodic_reports=args.group == "full")),
        ("미국 실적", us_earnings.collect),
        ("투자지표", lambda: macro.collect(start)),
        ("CPI 예상치", cpi_consensus.collect),  # 투자지표(실제 CPI) 다음에
        ("CPI 전망", cpi_consensus.collect_forecast),
        ("유가 곡선", lambda: oil_curve.collect(start)),
        ("해운 운임", freight.collect),
        ("호르무즈 EIA", hormuz.collect),
        ("천연가스·셰일", gas.collect),  # EIA 가스 재고·수요·생산, 원유·가스 리그 수, 셰일 지역별 원유 생산  # EIA STEO 분기 호르무즈 통과량·세계 석유 공급량
        ("순자산 기록", snapshot.collect),  # 시세·환율 다음에
        ("재무", lambda: financials.collect(watchlist)),
        ("수급", lambda: flows.collect(start)),
        ("종목 수급", stock_flows.collect),
        ("지수 밸류에이션", valuation.collect),
        ("버핏지수", buffett.collect),  # 시총/GDP (미국 Wilshire 5000, 한국 KOSPI+KOSDAQ)
        ("AI 지표", ai_cycle.collect),
        ("OpenRouter 토큰", ai_cycle.collect_openrouter_if_new),
        ("빅테크 현금흐름", ai_cycle.collect_capex),  # 시험용: CAPEX·OCF만 (정기 수집은 AI 지표에 포함)  # 빠른 수집 때만 (전체 수집은 AI 지표에 포함)
        ("반도체 현물가", semi_spot.collect),  # DRAMeXchange 첫 화면(빠른 수집에도: DRAM 칩은 하루 두 번 갱신)
        ("반도체 현물가 백필", semi_spot.backfill),  # 처음 한 번: 인터넷 아카이브 저장본으로 이력 채움
        ("반도체 계약가", semi_contract.collect),  # DRAMeXchange 고정거래가(무료 공개는 한 달 늦음, 전체 수집 때만)
        ("반도체 계약가 백필", semi_contract.backfill),  # 처음 한 번: 아카이브 저장본으로 이력 채움
        ("반도체 계약가 점검", semi_contract.probe),  # 시험용: JSON 응답·아카이브 저장본 수 출력
        ("부도 위험", credit_risk.collect),
        ("회사채 수익률", bond_yields.collect),  # 코어위브·오라클 회사채(프랑크푸르트 시세) 수익률·국채 대비 스프레드  # 하이퍼스케일러·네오클라우드 Merton 부도거리(주가·SEC 차입금)
        ("반도체 Fwd EPS", semi_eps.collect),  # 삼성전자·SK하이닉스 컨센서스(빠른 수집에도: 하루 중 바뀐 값으로 덮어씀)
        ("반도체 EPS 점검", semi_eps.probe),  # 시험용: 컨센서스 추이 공개 범위 출력
        ("수출 데이터", exports.collect),
        ("수출 잠정치", exports_prelim.collect),
        ("PBR 밴드", pbr_band.collect),  # 시세 다음에(주가 보충)
        ("산업 클리핑", news_clips.collect),
        ("일정", calendar_events.collect),
        ("컨콜 후기", lambda: call_notes.collect(force=bool(only))),  # 반도체·소부장 컨콜·주총 후기(전체 수집 때만)
        ("이벤트 딥다이브", deepdive.collect),  # 시세·공시 다음에: 보유·관심종목 실적·큰 공시·급등락 원인 조사(Gemini)+판단(Claude)
        ("종목 전수 스캔", stock_scan.collect),  # 주 1회(scan.yml): 전 종목 Gemini 채점 → 상위 30 Claude 최종 평가
        ("PDF 정리", cleanup.collect),
        ("지표 점검", macro_check.collect),  # 시험용: only="지표 점검"으로 실행
        ("Gemini 영상 점검", gemini_probe.collect),
        ("EIA 점검", eia_probe.collect),  # 시험용: EIA 호스트·헤더별 접속 상태  # 시험용: 키로 쓸 수 있는 모델·유튜브 읽기 점검
        ("공포탐욕 비교", sentiment.compare),
        ("심리 지표", lambda: sentiment.collect(start)),  # only="심리 지표"로 심리 탭만 다시 수집 (정기 수집은 투자지표 안에서)
        ("수출 잠정치 점검", exports_prelim.probe),  # 시험용: 10일 잠정치 API 응답 원문
        ("컨콜 후기 점검", call_notes.probe),  # 시험용: 몇 곳만 찾아 판단 결과를 출력(저장 안 함)
        ("수출 품목 점검", exports.check),  # 시험용: HS코드 아래 품목명 출력  # 시험용: 예전·새 공포탐욕 계산을 출력만 함
    ]:
        if (only and name not in only) or (not only and name in ON_DEMAND):
            continue
        if not only and args.group == "fast" and name not in FAST:
            kst_hour = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=9)).hour
            if not (name in FAST_AFTER_CLOSE and kst_hour >= 16):
                continue
        try:
            job()
        except Exception as e:  # 한 수집기가 실패해도 나머지는 진행
            print(f"[{name}] 실패: {e}")
            failed.append(name)
    if failed:
        sys.exit(f"실패한 수집기: {', '.join(failed)}")


if __name__ == "__main__":
    main()
