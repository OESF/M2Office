-- マスター管理画面から会社を作るとき、運営者のドメイン（OPS_GOOGLE_DOMAIN）だけは、ほかの会社と同じドメインでも作れるようにする
-- （仕様書 第23.8.15節「会社を作る」。第 0.608.0 版）。見せる用の会社がそのドメインを使っていると、運営が試しの会社を作れなかった。
--
-- どのドメインが運営者のものかは配備の設定で決まり、データベースは知らない。重ねてよいかはマスター管理画面の API が決めて、
-- 引数 p_shared で渡す。申し込みの口（ops.signup_provision）は 6 つの引数の関数を呼ぶので、いままでどおり 1 つのドメインに 1 社。
--
-- 移行のファイルは毎回すべて当て直される。移行 172 が 6 つの引数の関数を元の中身で作り直しても、ここでもう一度
-- 7 つの引数の関数へ渡す形に戻す（どちらの中身でも、6 つの引数ではドメインの重なりを断る）。
--
-- 巻き戻し: 前の版に戻しても動く（前の版は 6 つの引数の関数だけを呼ぶ）。消すなら
--   drop function if exists ops.create_tenant(text, text, text, text, text, text, boolean);
--   そのあと移行 172 を当て直す

create or replace function ops.create_tenant(p_subdomain text, p_name text, p_domain text, p_admin text, p_status text, p_operator text, p_shared boolean)
  returns text
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_tenant text := 't-' || p_subdomain;
  v_user text := 'u-' || p_subdomain || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 8);
begin
  if p_subdomain !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' or p_subdomain = any (array['www','api','app','admin','ops','signup','demo','mail','docs','status','help','localhost']) then
    raise exception 'subdomain_invalid';
  end if;
  if p_status not in ('trial', 'active') then raise exception 'status_invalid'; end if;
  if split_part(p_admin, '@', 2) <> p_domain then raise exception 'admin_domain'; end if;
  if exists (select 1 from tenants where subdomain = p_subdomain or id = v_tenant) then raise exception 'subdomain_taken'; end if;
  if not coalesce(p_shared, false) and exists (select 1 from tenants where workspace_domain = p_domain) then raise exception 'domain_taken'; end if;
  insert into tenants (id, subdomain, name, workspace_domain, status) values (v_tenant, p_subdomain, p_name, p_domain, p_status);
  insert into users (id, tenant_id, email, display_name, roles)
    values (v_user, v_tenant, p_admin, split_part(p_admin, '@', 1), array['admin', 'approver', 'member']);
  insert into audit_events (id, tenant_id, actor_type, actor_id, action, target_type, target_id, detail, occurred_at)
    values (gen_random_uuid()::text, v_tenant, 'system', 'ops:' || p_operator, 'tenant.create', 'tenant', v_tenant,
            jsonb_build_object('subdomain', p_subdomain, 'domain', p_domain, 'admin', p_admin, 'status', p_status, 'sharedDomain', coalesce(p_shared, false)), now());
  return v_tenant;
end;
$$;

-- 6 つの引数の形は、重なりを断る形として残す（申し込みの口と、前の版の API が呼ぶ）
create or replace function ops.create_tenant(p_subdomain text, p_name text, p_domain text, p_admin text, p_status text, p_operator text)
  returns text
  language sql security definer set search_path = pg_catalog, public as $$
  select ops.create_tenant(p_subdomain, p_name, p_domain, p_admin, p_status, p_operator, false);
$$;

revoke all on function ops.create_tenant(text, text, text, text, text, text, boolean) from public;
grant execute on function ops.create_tenant(text, text, text, text, text, text, boolean) to m2office_ops;
