-- クラウド版の申し込み（仕様書 第23.3.1節・第23.3節、ADR-0157。第 0.630.0 版で、料金と請求を取り除いた）
--
-- ファイル名は前の版（料金と申し込み。第 0.525.0 版）のまま残す。移行のファイルは毎回すべて当て直されるため、名前を変えると
-- 当て直しの順番が変わるからである。第 0.630.0 版で、すべて無償にしたので（ADR-0157）、請求・人数の数え方・1 人の制限・
-- カードの登録をここから外した。前の版で作った表と仕掛けは、移行 220 が消す。
--
-- ロールごとに決めた関数だけを使う。
--   m2office_app    … ワーカー（長く使われない会社の片付け。m2o_signup_idle）
--   m2office_ops    … マスター管理画面（申し込みの設定を読み書きする）
--   m2office_signup … 申し込みの口（ops.signup_*）。業務の表も運営の表も直接は読めない
--
-- ロールは NOLOGIN で作る。ログインと合言葉は scripts/migrate.mjs が SIGNUP_DATABASE_URL から付ける。
--
-- 巻き戻し: 前の版（第 0.629.0 版まで）に戻すときは、前の版の移行 182 を当て直す（課金の表は空で作り直される）。
--   ここで足した ops.signup_settings と ops.signup_accounts は、前の版では読まれない。

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'm2office_signup') then
    create role m2office_signup nologin nosuperuser nobypassrls;
  end if;
end $$;
grant usage on schema ops to m2office_signup;

-- ---- 表 ----

-- 申し込みの設定（配備ごとに 1 つ）。受付は既定で閉じる（第23.3.1節「受け付けるかどうか」）
-- 利用規約の本文は運営主体の名前を含むので、リポジトリに置かず、運営者がマスター管理画面で版と一緒に入れる（Markdown）
create table if not exists ops.signup_settings (
  id             integer primary key default 1 check (id = 1),
  signup_open    boolean not null default false,
  -- 受け付ける会社の数の上限（第 0.630.0 版）。0 は上限なし
  max_tenants    integer not null default 50 check (max_tenants >= 0),
  terms_version  text not null default '',
  terms_text     text not null default '',
  updated_by     text not null default '',
  updated_at     timestamptz not null default now()
);
insert into ops.signup_settings (id) values (1) on conflict (id) do nothing;

-- 申し込みで作った会社と、規約に同意した版・日時・人。長く使われない会社の片付けの印もここに持つ
create table if not exists ops.signup_accounts (
  tenant_id          text primary key,
  terms_version      text,
  terms_accepted_at  timestamptz,
  terms_accepted_by  text,
  idle_notice_at     timestamptz,
  cancelled_at       timestamptz,
  created_at         timestamptz not null default now()
);

grant select, update on ops.signup_settings to m2office_ops;
grant select on ops.signup_accounts to m2office_ops;

-- いま数える会社の数（申し込みで作り、解約済みでも削除済みでもない会社）
create or replace function ops.signup_count() returns integer
  language sql stable security definer set search_path = pg_catalog, public, ops as $$
  select count(*)::int from ops.signup_accounts a join tenants t on t.id = a.tenant_id where t.status <> 'cancelled';
$$;

-- ---- 申し込みの口（m2office_signup） ----

-- 受け付けているか（公開してよいものだけ）。is_full は上限に達して止めているとき
drop function if exists ops.signup_status();
create function ops.signup_status()
  returns table (open boolean, is_full boolean, terms_version text)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select s.signup_open and s.terms_version <> '' and s.terms_text <> ''
           and (s.max_tenants = 0 or ops.signup_count() < s.max_tenants),
         s.max_tenants > 0 and ops.signup_count() >= s.max_tenants,
         s.terms_version
    from ops.signup_settings s where s.id = 1;
$$;

-- 申し込みのページが見せる利用規約（版と本文）
create or replace function ops.signup_terms()
  returns table (version text, body text)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select terms_version, terms_text from ops.signup_settings where id = 1;
$$;

-- そのサブドメインの空き。解約した会社のものも再利用しない
create or replace function ops.signup_subdomain_free(p_subdomain text) returns boolean
  language sql stable security definer set search_path = pg_catalog, public as $$
  select not exists (select 1 from tenants where subdomain = p_subdomain or id = 't-' || p_subdomain);
$$;

-- そのドメインの会社のサブドメイン（1 つのドメインに 1 社。無ければ null）
create or replace function ops.signup_domain_tenant(p_domain text) returns text
  language sql stable security definer set search_path = pg_catalog, public as $$
  select subdomain from tenants where workspace_domain = p_domain limit 1;
$$;

-- 会社を稼働中で作る（運営者が作るときと同じ関数を通す）。同時の申し込みで上限を越えないよう、設定の行で順番にする
create or replace function ops.signup_provision(p_subdomain text, p_name text, p_domain text, p_admin text, p_terms text)
  returns text
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v_tenant text;
  s ops.signup_settings;
begin
  select * into s from ops.signup_settings where id = 1 for update;
  if not s.signup_open or s.terms_version = '' or s.terms_text = '' then raise exception 'signup_closed'; end if;
  if p_terms is distinct from s.terms_version then raise exception 'terms_changed'; end if;
  if s.max_tenants > 0 and ops.signup_count() >= s.max_tenants then raise exception 'signup_full'; end if;
  v_tenant := ops.create_tenant(p_subdomain, p_name, p_domain, p_admin, 'active', 'signup');
  insert into ops.signup_accounts (tenant_id, terms_version, terms_accepted_at, terms_accepted_by)
    values (v_tenant, p_terms, now(), p_admin);
  insert into ops.audit (id, operator_id, action, target_type, target_id, detail)
    values (gen_random_uuid()::text, 'signup', 'tenant.signup', 'tenant', v_tenant,
            jsonb_build_object('subdomain', p_subdomain, 'domain', p_domain));
  return v_tenant;
end $$;

-- ---- ワーカー（m2office_app） ----

-- 長く使われない会社: 最後のログインから 180 日で知らせ、さらに 30 日使われなければ解約済みにする（第23.3節。Q-302 を無償のすべての会社に当てる）
create or replace function m2o_signup_idle()
  returns table (tenant_id text, action text)
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare r record; v_last timestamptz;
begin
  for r in
    select a.tenant_id, a.idle_notice_at, t.created_at from ops.signup_accounts a join tenants t on t.id = a.tenant_id
     where t.status in ('trial', 'active')
  loop
    select coalesce(max(s.last_seen_at), r.created_at) into v_last from sessions s where s.tenant_id = r.tenant_id;
    if r.idle_notice_at is not null and v_last > r.idle_notice_at then
      update ops.signup_accounts set idle_notice_at = null where signup_accounts.tenant_id = r.tenant_id;
    elsif r.idle_notice_at is not null and r.idle_notice_at < now() - interval '30 days' then
      update tenants set status = 'cancelled' where id = r.tenant_id;
      update ops.signup_accounts set cancelled_at = now() where signup_accounts.tenant_id = r.tenant_id;
      insert into audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id, detail, occurred_at)
        values (gen_random_uuid()::text, r.tenant_id, 'system', 'signup', 'tenant.cancelled', 'tenant', r.tenant_id, jsonb_build_object('reason', 'idle'), now());
      tenant_id := r.tenant_id; action := 'cancelled'; return next;
    elsif r.idle_notice_at is null and v_last < now() - interval '180 days' then
      update ops.signup_accounts set idle_notice_at = now() where signup_accounts.tenant_id = r.tenant_id;
      tenant_id := r.tenant_id; action := 'notice'; return next;
    end if;
  end loop;
end $$;

-- ---- 権限 ----

do $$
declare f text;
begin
  foreach f in array array[
    'ops.signup_status()', 'ops.signup_terms()', 'ops.signup_subdomain_free(text)', 'ops.signup_domain_tenant(text)',
    'ops.signup_provision(text, text, text, text, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to m2office_signup', f);
  end loop;
  execute 'revoke all on function ops.signup_count() from public';
  execute 'grant execute on function ops.signup_count() to m2office_ops';
  execute 'revoke all on function m2o_signup_idle() from public';
  execute 'grant execute on function m2o_signup_idle() to m2office_app';
end $$;
