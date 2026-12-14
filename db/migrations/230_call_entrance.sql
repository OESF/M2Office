-- 外からの呼び出しの入口（仕様書 第54.5.6節、第 0.667.0 版、Q-473）
--
-- call_urls: 入口ごとの URL の鍵（/v1/hooks/calls/<鍵>）。管理者が秘書に頼んで作る・作り直す・消す。
-- call_entrance_log: 受けた記録。中身は持たない（中身は業務の入力に残る）。発信元の IP アドレスは持たない。90 日で消す。
--   dedupe は二重の呼び出しを見分ける印（Idempotency-Key か eventId のハッシュ）。
-- m2o_call_url: 呼び出しはログインの無いまま届く。会社の境界を越えて鍵から会社を引くため、鍵で 1 行だけ返す関数にする。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれず、呼び出しの URL は 404 になる）。
--   消すなら drop function m2o_call_url(text); drop table call_entrance_log; drop table call_urls;

create table if not exists call_urls (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  trigger_key   text not null,
  call_key      text not null unique,
  created_by    text not null,
  created_at    timestamptz not null default now(),
  primary key (tenant_id, extension_id, trigger_key)
);

alter table call_urls enable row level security;
drop policy if exists tenant_isolation on call_urls;
create policy tenant_isolation on call_urls
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on call_urls to m2office_app;

create table if not exists call_entrance_log (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  trigger_key   text not null,
  outcome       text not null check (outcome in ('started', 'duplicate', 'refused', 'limit')),
  reason        text not null default '',
  run_id        text,
  dedupe        text,
  created_at    timestamptz not null default now()
);
create index if not exists call_entrance_log_day on call_entrance_log (tenant_id, extension_id, trigger_key, created_at);
create index if not exists call_entrance_log_dedupe on call_entrance_log (tenant_id, extension_id, trigger_key, dedupe) where dedupe is not null;

alter table call_entrance_log enable row level security;
drop policy if exists tenant_isolation on call_entrance_log;
create policy tenant_isolation on call_entrance_log
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, delete on call_entrance_log to m2office_app;

create or replace function m2o_call_url(p_key text)
returns table (tenant_id text, extension_id text, trigger_key text, call_key text, created_by text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select tenant_id, extension_id, trigger_key, call_key, created_by, created_at from call_urls where call_key = p_key
$$;
grant execute on function m2o_call_url(text) to m2office_app;
