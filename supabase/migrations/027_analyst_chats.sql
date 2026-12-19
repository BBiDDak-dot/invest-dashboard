-- 대화형 AI 애널리스트(/analyst) 대화 기록. Supabase SQL Editor에서 한 번 실행함.
create table if not exists analyst_chats (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists analyst_messages (
  id          bigint generated always as identity primary key,
  chat_id     uuid not null references analyst_chats(id) on delete cascade,
  role        text not null check (role in ('user', 'assistant')),
  content     text not null,
  meta        jsonb,            -- 모델·사용한 도구·토큰·비용 추정
  created_at  timestamptz not null default now()
);
create index if not exists analyst_messages_chat_idx on analyst_messages (chat_id, id);

alter table analyst_chats enable row level security;
alter table analyst_messages enable row level security;
