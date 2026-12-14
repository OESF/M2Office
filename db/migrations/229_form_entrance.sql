-- Web のフォームの入口（仕様書 第54.5.5節、第 0.666.0 版、Q-472）
--
-- form_publications: 拡張機能のフォームの公開。管理者が承認したときの中身（項目・残し方・送った後の文）と公開の鍵を持つ。
--   宣言の項目が変わっても、承認し直すまでこの中身を出す。secret は開いた時刻の署名に使う（公開ごと）。
-- form_entrance_log: 受けた記録。値は持たない（値は問い合わせの記録と業務の入力に残る）。発信元の IP アドレスは持たない。90 日で消す。
-- m2o_form_publication: 公開のページは、ログインの無い人が鍵で開く。会社の境界を越えて鍵から会社を引くため、鍵で 1 行だけ返す関数にする。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれず、公開のページは無くなる）。
--   消すなら drop function m2o_form_publication(text); drop table form_entrance_log; drop table form_publications;

create table if not exists form_publications (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  trigger_key   text not null,
  public_key    text not null unique,
  status        text not null check (status in ('live', 'stopped')),
  approved      jsonb not null,
  secret        text not null,
  approved_by   text not null,
  approved_at   timestamptz not null,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, extension_id, trigger_key)
);

alter table form_publications enable row level security;
drop policy if exists tenant_isolation on form_publications;
create policy tenant_isolation on form_publications
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on form_publications to m2office_app;

create table if not exists form_entrance_log (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  trigger_key   text not null,
  outcome       text not null check (outcome in ('started', 'recorded', 'refused', 'limit')),
  reason        text not null default '',
  inquiry_id    text,
  run_id        text,
  created_at    timestamptz not null default now()
);
create index if not exists form_entrance_log_day on form_entrance_log (tenant_id, extension_id, trigger_key, created_at);

alter table form_entrance_log enable row level security;
drop policy if exists tenant_isolation on form_entrance_log;
create policy tenant_isolation on form_entrance_log
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, delete on form_entrance_log to m2office_app;

create or replace function m2o_form_publication(p_key text)
returns table (tenant_id text, extension_id text, trigger_key text, public_key text, status text, approved jsonb, secret text,
  approved_by text, approved_at timestamptz, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select tenant_id, extension_id, trigger_key, public_key, status, approved, secret, approved_by, approved_at, updated_at
    from form_publications where public_key = p_key
$$;
grant execute on function m2o_form_publication(text) to m2office_app;
