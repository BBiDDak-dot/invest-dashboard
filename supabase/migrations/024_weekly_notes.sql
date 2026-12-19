-- 주간 투자 노트: 주말에 쓰는 노션식 노트(글·제목·사진 블록) + 목표 포트폴리오 비중 + AI 리뷰.
-- Supabase SQL Editor에 붙여넣고 한 번 실행함.
create table if not exists weekly_notes (
  id          bigint generated always as identity primary key,
  week_start  date not null unique,          -- 그 주 월요일 (KST)
  title       text,
  blocks      jsonb not null default '[]',   -- [{id, type: text|heading|image, text?, path?}]
  targets     jsonb not null default '[]',   -- [{ticker, name, market, target, memo?}], ticker='CASH'는 현금
  review      jsonb,                         -- AI 리뷰 결과 {brief, ideas, final, models, at}
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table weekly_notes enable row level security;

-- 노트 사진 저장소 (비공개)
insert into storage.buckets (id, name, public)
values ('notes', 'notes', false)
on conflict (id) do nothing;
