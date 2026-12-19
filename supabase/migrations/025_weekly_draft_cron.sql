-- 025 (선택): 토요일 07:00 KST 주간 노트 자동 초안을 Supabase pg_cron이 부르게 함.
-- 022_cron_dispatch.sql(gh_dispatch 함수·GitHub 토큰)을 이미 실행했을 때만 의미 있음. GitHub 예약은 예비로 남아 있음
-- (둘 다 돌아도 6시간 안에 채운 초안은 다시 만들지 않음).
select cron.schedule('gh-weekly-draft', '7 22 * * 5', $$select public.gh_dispatch('weekly_draft.yml')$$);  -- 토 07:07 KST
