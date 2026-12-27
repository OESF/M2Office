-- 業務を同時に動かす（仕様書 第9.3節「同時に動かす数」、第17章、第 0.833.0 版、Q-694）。
-- 会社ごとに同時に動かす数の上限を受け取り、上限に達していない会社の、待っている実行を 1 件取り出す。
-- 動いている数の少ない会社を先にし、同じなら古い順にする。生きている印が切れた実行は、動いている数に入れない。
-- ワーカーが複数あっても上限を超えないよう、取り出しは 1 つずつ行う。
--
-- 巻き戻し: 前の版に戻しても動く（前の版は、引数の無い m2o_claim_next_run() を使い続ける。消さない）。
--           消すなら drop function m2o_claim_next_run(integer, interval);

create or replace function m2o_claim_next_run(p_per_tenant integer, p_fresh interval) returns setof runs
  language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform pg_advisory_xact_lock(hashtext('m2o_claim_next_run'));
  return query
  with busy as (
    select b.tenant_id, count(*) as n from runs b
     where b.status = 'running' and coalesce(b.heartbeat_at, b.started_at) > now() - p_fresh
     group by b.tenant_id
  )
  update runs u set status = 'running', heartbeat_at = now()
   where u.id = (
     select r.id from runs r
       join tenants t on t.id = r.tenant_id
       left join busy on busy.tenant_id = r.tenant_id
      where r.status = 'queued' and t.status in ('trial', 'active') and coalesce(busy.n, 0) < p_per_tenant
      order by coalesce(busy.n, 0) asc, r.started_at asc for update of r skip locked limit 1
   )
  returning u.*;
end $$;

revoke all on function m2o_claim_next_run(integer, interval) from public;
grant execute on function m2o_claim_next_run(integer, interval) to m2office_app;
