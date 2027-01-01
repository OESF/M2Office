-- 個人事業主の「年度の見込み」への答え（仕様書 第61.22.6節、ADR-0240）。
--
-- 業種・国民健康保険の通知書から読んだ率と額・生活費・選んだ手・手の質問への答えを、年ごとに残す。
-- **税と保険料が分かるので、確定申告の答えと同じ区画に置く。** 事業主本人と、本人が許した人だけが読み書きできる（移行 281 と同じ決まり）。
--
-- 巻き戻し: 前の版に戻しても動く（使われなくなるだけ）。消すなら drop table bk_owner_outlooks; と、移行 283 の m2o_purge_income の作り直し

create table if not exists bk_owner_outlooks (
  tenant_id      text not null references tenants(id) on delete cascade,
  owner_user_id  text not null,
  year           integer not null check (year between 2000 and 2200),
  answers        jsonb not null default '{}',
  updated_by     text not null,
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, owner_user_id, year)
);

alter table bk_owner_outlooks enable row level security;
drop policy if exists tenant_isolation on bk_owner_outlooks;
create policy tenant_isolation on bk_owner_outlooks
  using (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_owner_outlooks.tenant_id and o.owner_user_id = bk_owner_outlooks.owner_user_id and m2o_current_user() = any(o.allowed))))
  with check (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_owner_outlooks.tenant_id and o.owner_user_id = bk_owner_outlooks.owner_user_id and m2o_current_user() = any(o.allowed))));
grant select, insert, update on bk_owner_outlooks to m2office_app;

-- 確定申告の答えを消すときに、同じ年の見込みも消す（移行 283 の作り直し。ほかは同じ）
create or replace function m2o_purge_income()
  returns setof integer
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  t text := m2o_current_tenant();
  today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if coalesce(t, '') = '' then return; end if;
  return query delete from bk_income_returns r where r.tenant_id = t and m2o_income_kept_until(r.year, r.filed->>'on') < today returning r.year;
  -- 期限の記録（出した日・知らせた印）と見込みの答えは、同じ年の答えが残っている間は残す
  delete from bk_income_deadlines d
   where d.tenant_id = t and d.key ~ '^[a-z-]+:\d{4}-\d{2}$'
     and m2o_income_kept_until(split_part(split_part(d.key, ':', 2), '-', 1)::integer, null) < today
     and not exists (select 1 from bk_income_returns r where r.tenant_id = t and r.owner_user_id = d.owner_user_id and r.year = split_part(split_part(d.key, ':', 2), '-', 1)::integer);
  delete from bk_owner_outlooks o
   where o.tenant_id = t and m2o_income_kept_until(o.year, null) < today
     and not exists (select 1 from bk_income_returns r where r.tenant_id = t and r.owner_user_id = o.owner_user_id and r.year = o.year);
end;
$$;
revoke all on function m2o_purge_income() from public;
grant execute on function m2o_purge_income() to m2office_app;
