-- 022: 수집 예약을 Supabase pg_cron이 맡음 (선택 사항이지만 권장)
--
-- GitHub Actions 예약(schedule)은 무료 러너가 붐비면 몇 시간씩 밀리거나 빠짐
-- (예: 30분마다인 alerts가 하루 1~3번만 돈 날이 많음). workflow_dispatch는 바로 실행되므로
-- Supabase가 정해진 시각에 GitHub API로 워크플로를 부르게 함. GitHub 예약은 예비로 남겨 둠
-- (같은 워크플로가 겹치면 concurrency로 차례대로 돌고, 저장은 upsert라 중복 행이 안 생김).
--
-- 준비: GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token
--   Repository access: Only select repositories → invest-dashboard
--   Permissions: Actions = Read and write
-- 아래 '여기에_토큰' 자리에 토큰을 넣고 SQL Editor에서 전체 실행. (토큰은 Vault에 암호화 저장됨)
-- 토큰을 바꿀 때: select vault.update_secret((select id from vault.secrets where name = 'github_pat'), '새_토큰');
-- 모두 끄기: select cron.unschedule(jobname) from cron.job where jobname like 'gh-%';

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select vault.create_secret('여기에_토큰', 'github_pat')
where not exists (select 1 from vault.secrets where name = 'github_pat');

create or replace function public.gh_dispatch(workflow text)
returns void
language sql
security definer
set search_path = ''
as $$
  select net.http_post(
    url := 'https://api.github.com/repos/BBiDDak-dot/invest-dashboard/actions/workflows/' || workflow || '/dispatches',
    body := '{"ref":"main"}'::jsonb,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'github_pat'),
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'invest-dashboard-cron'
    )
  );
$$;
revoke all on function public.gh_dispatch(text) from public, anon, authenticated;

-- 시각은 UTC (KST = UTC+9)
select cron.schedule('gh-collect-full-pm', '43 7 * * 1-5', $$select public.gh_dispatch('collect.yml')$$);        -- 16:43 KST
select cron.schedule('gh-collect-full-am', '33 21 * * 1-5', $$select public.gh_dispatch('collect.yml')$$);       -- 06:33 KST
select cron.schedule('gh-collect-fast-0800', '17 23 * * 0-4', $$select public.gh_dispatch('collect-fast.yml')$$);  -- 08:17 KST 월~금
select cron.schedule('gh-collect-fast', '17 0-14 * * 1-5', $$select public.gh_dispatch('collect-fast.yml')$$);     -- 09:17~23:17 KST 매시
select cron.schedule('gh-collect-fast-weekend', '17 0-14/3 * * 0,6', $$select public.gh_dispatch('collect-fast.yml')$$);
select cron.schedule('gh-alerts-kr', '4,19,34,49 0-6 * * 1-5', $$select public.gh_dispatch('alerts.yml')$$);     -- 국내장 15분마다
select cron.schedule('gh-alerts-us', '4,19,34,49 13-20 * * 1-5', $$select public.gh_dispatch('alerts.yml')$$);   -- 미국장 15분마다

-- pg_cron 실행 기록이 쌓이지 않게 7일 지난 것은 매일 지움 (DB 용량 보호)
select cron.schedule('gh-cron-log-cleanup', '0 18 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);

-- 확인: select jobname, schedule from cron.job;
--       select status_code, created from net._http_response order by created desc limit 5;  -- 204면 정상
