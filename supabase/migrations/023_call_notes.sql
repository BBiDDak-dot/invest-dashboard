-- 컨콜 후기: 반도체·소부장 기업의 실적 컨퍼런스콜·주주총회·IR 후기(블로그·뉴스레터)와 컨콜 전사.
-- 수집기가 거른 글도 남겨 다시 판단하지 않음(selected=false). Supabase SQL Editor에 붙여넣고 한 번 실행함.
create table if not exists call_notes (
  id            text primary key,     -- 글 주소의 해시
  url           text not null,
  title         text not null,
  title_ko      text,                 -- 해외 글은 한국어 제목
  blog          text,                 -- 블로그·매체 이름
  source        text,                 -- 네이버 블로그 / Motley Fool 전사 / SemiAnalysis …
  lang          text,                 -- ko / en
  company       text,                 -- 글의 주인공 기업
  region        text,                 -- 국내 / 해외 (기업 기준)
  kind          text,                 -- 컨콜 / 주총 / IR / 실적발표 / 전사 / 기타
  season        text,                 -- 2026.3Q (글 쓴 달 기준)
  published_at  timestamptz,
  collected_at  timestamptz not null default now(),
  score         smallint,             -- 0~3
  points        text[],               -- 핵심 포인트
  tech          text[],               -- 기술 키워드
  selected      boolean not null default false,
  model         text
);
create index if not exists call_notes_season on call_notes (season, published_at desc) where selected;
alter table call_notes enable row level security;
