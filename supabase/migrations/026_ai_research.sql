-- AI 리서치: 주간 종목 전수 스캔 + 이벤트 딥다이브. Supabase SQL Editor에 붙여넣고 한 번 실행함.

-- 주간 전수 스캔 종목별 점수 (Gemini 1차 상위 300 + Claude 최종 순위)
create table if not exists stock_scan (
  id             text primary key,     -- 주 시작일|시장|티커
  week_start     date not null,
  market         text not null,        -- KR / US
  ticker         text not null,
  name           text not null,
  facts          text,                 -- 모델에 준 사실 한 줄
  gemini_score   int,
  gemini_reason  text,
  finalist       boolean not null default false,  -- Claude 검토 대상(상위 30)
  rank           int,                  -- 최종 상위 20 순위
  claude_score   int,
  verdict        text,                 -- 채택 후보 / 관찰 / 보류
  line           text,                 -- 한 줄 요약
  created_at     timestamptz not null default now()
);
create index if not exists stock_scan_week on stock_scan (week_start desc, rank);
alter table stock_scan enable row level security;

-- 주간 스캔 실행 기록과 Claude 보고서
create table if not exists scan_runs (
  week_start    date primary key,
  ran_at        timestamptz not null default now(),
  universe      int,                   -- 대상 종목 수
  scored        int,                   -- Gemini가 채점한 종목 수
  gemini_calls  int,
  models        text,
  cost_usd      numeric,               -- Claude 비용(달러)
  report        text                   -- Claude 최종 보고서(마크다운)
);
alter table scan_runs enable row level security;

-- 이벤트 딥다이브 보고서 (보유·관심종목 실적·큰 공시·급등락)
create table if not exists event_reports (
  id          text primary key,        -- 티커:날짜
  date        date not null,
  ticker      text not null,
  market      text not null,
  name        text not null,
  kind        text not null,           -- 실적·공시·급등락 (여럿이면 ·로)
  trigger     text,                    -- 무슨 일이 잡혔는지
  headline    text,
  severity    int,                     -- 1~5 (Claude)
  impact      text,                    -- 긍정 / 부정 / 중립
  action      text,                    -- 유지 / 비중 확대 검토 / 비중 축소 검토 / 관찰
  research    text,                    -- Gemini 조사 (마크다운)
  judgment    text,                    -- Claude 판단 (마크다운)
  sources     jsonb not null default '[]',
  models      text,
  cost_usd    numeric,
  created_at  timestamptz not null default now()
);
create index if not exists event_reports_date on event_reports (date desc);
alter table event_reports enable row level security;
