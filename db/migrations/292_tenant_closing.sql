-- 会社の解約・90 日の持ち出し・その後の削除（仕様書 第23.3.3節、第 0.833.0 版、Q-695、ADR-0225）。
--
-- tenant_closings: 解約済みの会社の、解約した日時・解約した人・理由・解約する前の状態。
--   会社の状態が「解約済み」になったときに、どの経路（管理者・長く使われない会社の片付け）でも仕掛けが 1 行作り、取りやめると消える。
-- ops.closed_tenants: 消し終えた会社の名前（サブドメイン）と日付だけ。同じ名前を別の会社に渡さないために残す。会社名・人・中身は持たない。
--
-- 削除（m2o_tenant_purge）は、解約済みで 90 日を過ぎていることを、この関数の中でもう一度確かめる。取り消せない。
-- 運営が証拠保全したもの（evidence_*）は、決まりの期間（1 年）を守るため、ここでは消さない。
--
-- 巻き戻し: 前の版に戻しても動く（解約済みの会社は、前の版ではすべての操作を断る。ワーカーが前の版なら削除も行わない）。
--           消すなら drop trigger tenant_closing_track on tenants; drop trigger tenant_name_reuse on tenants; と、下の関数・表。

create table if not exists tenant_closings (
  tenant_id        text primary key references tenants(id) on delete cascade,
  cancelled_at     timestamptz not null default now(),
  -- 解約した管理者。長く使われずに解約済みになったときは無い
  cancelled_by     text,
  reason           text not null default '' check (char_length(reason) <= 1000),
  -- 取りやめたときに戻す状態（停止中の会社が、解約して取りやめても停止は解けない）
  previous_status  text not null check (previous_status in ('trial', 'active', 'suspended', 'locked'))
);
alter table tenant_closings enable row level security;
drop policy if exists tenant_isolation on tenant_closings;
create policy tenant_isolation on tenant_closings using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select on tenant_closings to m2office_app;

create table if not exists ops.closed_tenants (
  tenant_id     text primary key,
  subdomain     text not null,
  cancelled_at  timestamptz not null,
  purged_at     timestamptz not null default now(),
  -- admin = 管理者が解約した、idle = 長く使われなかった
  kind          text not null check (kind in ('admin', 'idle'))
);

-- 解約の後に持ち出せる日数
create or replace function m2o_closing_days() returns interval language sql immutable as $$ select interval '90 days' $$;

-- ---- 解約した日時を、どの経路でも残す ----

create or replace function m2o_tenant_closing_track() returns trigger
  language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    insert into tenant_closings (tenant_id, previous_status) values (new.id, old.status) on conflict (tenant_id) do nothing;
  elsif new.status <> 'cancelled' and old.status = 'cancelled' then
    delete from tenant_closings where tenant_id = new.id;
  end if;
  return new;
end $$;
revoke all on function m2o_tenant_closing_track() from public;
drop trigger if exists tenant_closing_track on tenants;
create trigger tenant_closing_track after update of status on tenants for each row when (new.kind = 'customer') execute function m2o_tenant_closing_track();

-- この移行より前に解約済みになっていた会社は、いまから 90 日とする
insert into tenant_closings (tenant_id, previous_status)
  select id, 'active' from tenants where status = 'cancelled' and kind = 'customer'
  on conflict (tenant_id) do nothing;

-- ---- 管理者の操作（会社は、接続に設定した会社に限る） ----

create or replace function m2o_tenant_cancel(p_user text, p_reason text) returns timestamptz
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_tenant text := m2o_current_tenant(); v_status text; v_kind text; v_at timestamptz;
begin
  select status, kind into v_status, v_kind from tenants where id = v_tenant for update;
  if v_status is null or v_kind <> 'customer' or v_status not in ('trial', 'active', 'suspended') then raise exception 'closing_status'; end if;
  if not exists (select 1 from users where id = p_user and tenant_id = v_tenant and status = 'active' and 'admin' = any (roles)) then raise exception 'closing_admin'; end if;
  update tenants set status = 'cancelled' where id = v_tenant;
  update tenant_closings set cancelled_by = p_user, reason = left(coalesce(p_reason, ''), 1000) where tenant_id = v_tenant returning cancelled_at into v_at;
  insert into audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id, detail, occurred_at)
    values (gen_random_uuid()::text, v_tenant, 'user', p_user, 'tenant.cancelled', 'tenant', v_tenant, jsonb_build_object('reason', left(coalesce(p_reason, ''), 1000), 'from', v_status), now());
  return v_at + m2o_closing_days();
end $$;

create or replace function m2o_tenant_uncancel(p_user text) returns text
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare v_tenant text := m2o_current_tenant(); v_status text; v_to text; v_at timestamptz;
begin
  select status into v_status from tenants where id = v_tenant for update;
  select previous_status, cancelled_at into v_to, v_at from tenant_closings where tenant_id = v_tenant;
  if v_status is distinct from 'cancelled' or v_to is null or v_at + m2o_closing_days() <= now() then raise exception 'closing_status'; end if;
  if not exists (select 1 from users where id = p_user and tenant_id = v_tenant and status = 'active' and 'admin' = any (roles)) then raise exception 'closing_admin'; end if;
  update tenants set status = v_to where id = v_tenant;
  update ops.signup_accounts set idle_notice_at = null, cancelled_at = null where signup_accounts.tenant_id = v_tenant;
  insert into audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id, detail, occurred_at)
    values (gen_random_uuid()::text, v_tenant, 'user', p_user, 'tenant.uncancelled', 'tenant', v_tenant, jsonb_build_object('to', v_to), now());
  return v_to;
end $$;

-- ---- ワーカー: 90 日を過ぎた会社を消す ----

create or replace function m2o_closing_due() returns table (tenant_id text)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select t.id from tenants t join tenant_closings x on x.tenant_id = t.id
   where t.status = 'cancelled' and t.kind = 'customer' and x.cancelled_at + m2o_closing_days() <= now() order by x.cancelled_at;
$$;

create or replace function m2o_tenant_purge(p_tenant text) returns boolean
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare r record; v_sub text; v_at timestamptz; v_by text;
begin
  select t.subdomain, x.cancelled_at, x.cancelled_by into v_sub, v_at, v_by
    from tenants t join tenant_closings x on x.tenant_id = t.id
   where t.id = p_tenant and t.status = 'cancelled' and t.kind = 'customer' and x.cancelled_at + m2o_closing_days() <= now()
   for update of t;
  if v_sub is null then return false; end if;
  insert into ops.closed_tenants (tenant_id, subdomain, cancelled_at, kind)
    values (p_tenant, v_sub, v_at, case when v_by is null then 'idle' else 'admin' end) on conflict (tenant_id) do nothing;
  delete from tenants where id = p_tenant;
  -- 会社の表とつながっていない表（鍵・システムログ・運営の側の集計など）も、tenant_id を持つものはすべて消す
  for r in
    select c.table_schema, c.table_name from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
     where c.column_name = 'tenant_id' and c.table_schema in ('public', 'ops')
       and c.table_name not like 'evidence%' and not (c.table_schema = 'ops' and c.table_name in ('demo_guests', 'closed_tenants'))
       and not exists (select 1 from pg_inherits i join pg_class k on k.oid = i.inhrelid join pg_namespace n on n.oid = k.relnamespace
                        where n.nspname = c.table_schema and k.relname = c.table_name)
  loop
    execute format('delete from %I.%I where tenant_id = $1', r.table_schema, r.table_name) using p_tenant;
  end loop;
  insert into ops.audit (id, operator_id, action, target_type, target_id, detail)
    values (gen_random_uuid()::text, 'closing', 'tenant.purged', 'tenant', p_tenant, jsonb_build_object('subdomain', v_sub, 'cancelledAt', v_at));
  return true;
end $$;

-- ---- 消した会社の名前を、別の会社に渡さない ----

create or replace function m2o_tenant_name_reuse() returns trigger
  language plpgsql security definer set search_path = pg_catalog, ops as $$
begin
  if exists (select 1 from ops.closed_tenants where subdomain = new.subdomain or tenant_id = new.id) then raise exception 'subdomain_taken'; end if;
  return new;
end $$;
revoke all on function m2o_tenant_name_reuse() from public;
drop trigger if exists tenant_name_reuse on tenants;
create trigger tenant_name_reuse before insert on tenants for each row execute function m2o_tenant_name_reuse();

create or replace function ops.signup_subdomain_free(p_subdomain text) returns boolean
  language sql stable security definer set search_path = pg_catalog, public, ops as $$
  select not exists (select 1 from tenants where subdomain = p_subdomain or id = 't-' || p_subdomain)
     and not exists (select 1 from ops.closed_tenants where subdomain = p_subdomain);
$$;

-- ---- 運営: 解約済みの会社の、解約した日時と消す日時 ----

create or replace function ops.closings() returns table (tenant_id text, cancelled_at timestamptz, purge_at timestamptz, by_admin boolean)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select x.tenant_id, x.cancelled_at, x.cancelled_at + m2o_closing_days(), x.cancelled_by is not null from tenant_closings x;
$$;

-- ---- 止まっている会社の一括のメールを、続きから送らない（移行 059 の関数に、会社の状態の確かめを足す） ----

create or replace function m2o_claim_bulk_recipient(gap_seconds integer) returns table (
  tenant_id text, owner_user_id text, bulk_mail_id text, recipient_id text
)
  language plpgsql security definer set search_path = public as $$
declare
  m bulk_mails%rowtype;
  rid text;
begin
  select b.* into m from bulk_mails b
   where b.status = 'sending' and (b.next_send_at is null or b.next_send_at <= now())
     and exists (select 1 from tenants t where t.id = b.tenant_id and t.status in ('trial', 'active'))
     and exists (select 1 from bulk_mail_recipients x where x.bulk_mail_id = b.id and x.status = 'pending')
   order by b.next_send_at nulls first
   limit 1
   for update skip locked;
  if not found then return; end if;
  select x.id into rid from bulk_mail_recipients x where x.bulk_mail_id = m.id and x.status = 'pending' order by x.seq limit 1;
  update bulk_mails set next_send_at = now() + make_interval(secs => gap_seconds), updated_at = now() where id = m.id;
  update bulk_mail_recipients set status = 'sending' where id = rid;
  tenant_id := m.tenant_id; owner_user_id := m.owner_user_id; bulk_mail_id := m.id; recipient_id := rid;
  return next;
end $$;

-- ---- ログインの無い口（サイトに貼る部品・外からの受け口）を、解約した会社と緊急停止の会社で止める ----
-- 鍵から会社を引く関数が、その会社を返さないようにする（鍵が無いときと同じ応答になる）。

create or replace function m2o_tenant_public(p_tenant text) returns boolean
  language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from tenants where id = p_tenant and status not in ('cancelled', 'locked'));
$$;

create or replace function m2o_call_url(p_key text)
  returns table (tenant_id text, extension_id text, trigger_key text, call_key text, created_by text, created_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select c.tenant_id, c.extension_id, c.trigger_key, c.call_key, c.created_by, c.created_at from call_urls c where c.call_key = p_key and m2o_tenant_public(c.tenant_id);
$$;

create or replace function m2o_column_page(p_key text) returns text
  language sql stable security definer set search_path = public as $$
  select s.tenant_id from tenant_settings s
   where s.web_columns->'pastePage'->>'key' = p_key and coalesce((s.web_columns->>'enabled')::boolean, false) and m2o_tenant_public(s.tenant_id)
   limit 1;
$$;

create or replace function m2o_form_publication(p_key text)
  returns table (tenant_id text, extension_id text, trigger_key text, public_key text, status text, approved jsonb, secret text, approved_by text, approved_at timestamptz, updated_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select f.tenant_id, f.extension_id, f.trigger_key, f.public_key, f.status, f.approved, f.secret, f.approved_by, f.approved_at, f.updated_at
    from form_publications f where f.public_key = p_key and m2o_tenant_public(f.tenant_id);
$$;

create or replace function m2o_inventory_booking_source(p_hash text) returns table (id text, tenant_id text, status text)
  language sql stable security definer set search_path = public as $$
  select b.id, b.tenant_id, b.status from inventory_booking_sources b where b.hook_hash = p_hash and m2o_tenant_public(b.tenant_id);
$$;

create or replace function m2o_inventory_publication(p_key text) returns table (tenant_id text, status text, snapshot jsonb, snapshot_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select i.tenant_id, i.status, i.snapshot, i.snapshot_at from inventory_publications i where i.public_key = p_key and m2o_tenant_public(i.tenant_id);
$$;

create or replace function m2o_signage_source(p_hash text) returns table (id text, tenant_id text, status text)
  language sql stable security definer set search_path = public as $$
  select g.id, g.tenant_id, g.status from signage_sources g where g.hook_hash = p_hash and m2o_tenant_public(g.tenant_id);
$$;

create or replace function m2o_site_chat_by_key(p_key text)
  returns table (tenant_id text, status text, version integer, config jsonb, public_key text, ip_secret text, started_by text, started_at timestamptz, updated_at timestamptz)
  language sql stable security definer set search_path = public as $$
  select c.tenant_id, c.status, c.version, c.config, c.public_key, c.ip_secret, c.started_by, c.started_at, c.updated_at
    from site_chat_settings c where c.public_key = p_key and m2o_tenant_public(c.tenant_id);
$$;

-- ---- 権限 ----

revoke all on function m2o_tenant_cancel(text, text) from public;
revoke all on function m2o_tenant_uncancel(text) from public;
revoke all on function m2o_closing_due() from public;
revoke all on function m2o_tenant_public(text) from public;
revoke all on function m2o_tenant_purge(text) from public;
revoke all on function ops.closings() from public;
grant execute on function m2o_tenant_cancel(text, text), m2o_tenant_uncancel(text), m2o_closing_due(), m2o_tenant_purge(text) to m2office_app;
grant execute on function ops.closings() to m2office_ops;
