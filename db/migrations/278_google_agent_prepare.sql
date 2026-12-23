-- MCP への切り替えの準備の画面・期限の前の知らせ・切断のときの後始末（仕様書 第14.3.5.9節・第14.3.6.3節・第14.3.6.4節、ADR-0199）
--
-- ① 秘書の答えに、Google のつなぎで読んだメールや予定が入っているかの印。切断のとき、印の付いた答えだけを消す。
--    null は、印を付け始める前の答え（会話の記録の日数を過ぎれば無くなる）
-- ② 準備の確かめの結果（社外の人からのメールを、確かめなしで読めたか）と、知らせた日
-- ③ ローカルの形で、Google の社内の例外を届け出た日と、記録した人
-- ④ 運営が各社の準備の状態を見る関数。人の名前・アドレス・中身は返さない
--
-- 巻き戻し: 列と関数を足すだけなので、前の版に戻しても動く。消すなら、足した 6 つの列と関数 ops.google_agent_states を落とす。

alter table conversations add column if not exists google boolean;

alter table google_agent_links add column if not exists external_mail boolean;
-- 期限の前に知らせた段（「期限の日:残りの日数」）
alter table google_agent_links add column if not exists deadline_noticed text;
-- 利用者に、AI のための許可を頼んだ日
alter table google_agent_links add column if not exists people_asked_on date;
alter table google_agent_links add column if not exists exception_filed_at timestamptz;
alter table google_agent_links add column if not exists exception_filed_by text;

create or replace function ops.google_agent_states()
  returns table (tenant_id text, name text, state text, client boolean, connected integer, granted integer, checked_at timestamptz, external_mail boolean, busiest bigint)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select t.id, t.name, coalesce(l.state, 'rest'),
         exists (select 1 from tenant_credentials c where c.tenant_id = t.id and c.kind = 'google_oauth_agent'),
         (select count(*)::int from user_google_connections g join users u on u.id = g.user_id and u.tenant_id = g.tenant_id where g.tenant_id = t.id and u.status = 'active'),
         (select count(*)::int from google_agent_grants g join users u on u.id = g.user_id and u.tenant_id = g.tenant_id where g.tenant_id = t.id and u.status = 'active'),
         l.checked_at, l.external_mail,
         -- 直近 7 日で、いちばん多かった日の量（製品ごとに見る）
         coalesce((select max(m.units) from google_mcp_usage m where m.tenant_id = t.id and m.day >= current_date - 7), 0)
    from tenants t left join google_agent_links l on l.tenant_id = t.id
   where t.status in ('active', 'trial')
     and exists (select 1 from tenant_credentials c where c.tenant_id = t.id and c.kind = 'google_oauth')
   order by t.name;
$$;
revoke all on function ops.google_agent_states() from public;
grant execute on function ops.google_agent_states() to m2office_ops;
