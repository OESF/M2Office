-- MCP に切り替えた会社の見回りの加減（仕様書 第14.3.6.7節・第14.3.6.8節、ADR-0199）
--
-- ① 1 日の上限と、人の頼みごとに残す分（運営の設定に 1 つずつ）。Google が数を変えたら、本体を直さずに動かす
-- ② 社外の人からのメールを読めないと知らせた時刻（本人と会社に 1 度だけ知らせる。読めたら消す）
-- ③ 上限に近い日が続いていると管理者に知らせた日
--
-- 巻き戻し: 列と関数を足すだけなので、前の版に戻しても動く。消すなら、足した 5 つの列と関数 m2o_google_mcp_limits を落とす。

alter table ops.platform_settings add column if not exists google_mcp_daily_limit integer not null default 5000;
alter table ops.platform_settings add column if not exists google_mcp_reserve integer not null default 1000;
alter table ops.platform_settings drop constraint if exists platform_settings_google_mcp_limits_check;
alter table ops.platform_settings add constraint platform_settings_google_mcp_limits_check
  check (google_mcp_daily_limit between 100 and 100000000 and google_mcp_reserve >= 0 and google_mcp_reserve < google_mcp_daily_limit);

alter table google_agent_grants add column if not exists read_blocked_at timestamptz;
alter table google_agent_links add column if not exists read_blocked_at timestamptz;
alter table google_agent_links add column if not exists usage_noticed_on date;

create or replace function m2o_google_mcp_limits()
  returns table (daily_limit integer, reserve integer)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select google_mcp_daily_limit, google_mcp_reserve from ops.platform_settings where id = 1;
$$;
revoke all on function m2o_google_mcp_limits() from public;
grant execute on function m2o_google_mcp_limits() to m2office_app;
