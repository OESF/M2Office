-- Chat の窓口（仕様書 第54.5.4節、第 0.665.0 版、Q-471）
--
-- chat_window_bindings: スペースと Chat の窓口（拡張機能の入口）の結びつけ。1 つのスペースに 1 つの窓口。
--   管理者が、使いたいスペースで Chat アプリに言及して頼んだ場所を結びつける。スペースの名前は持たない（ID だけ）。
-- chat_last_mentions: 会社の利用者がスペースで Chat アプリに言及した場所の、直近の 1 つ（結びつけの頼みに使う）。発言の文は持たない。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれず、スペースでの言及はこれまでどおり秘書が受ける）。
--   消すなら drop table chat_window_bindings; drop table chat_last_mentions;

create table if not exists chat_window_bindings (
  tenant_id     text not null references tenants(id) on delete cascade,
  space         text not null,
  extension_id  text not null,
  trigger_key   text not null,
  bound_by      text not null,
  bound_at      timestamptz not null default now(),
  primary key (tenant_id, space)
);

alter table chat_window_bindings enable row level security;
drop policy if exists tenant_isolation on chat_window_bindings;
create policy tenant_isolation on chat_window_bindings
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on chat_window_bindings to m2office_app;

create table if not exists chat_last_mentions (
  tenant_id  text not null references tenants(id) on delete cascade,
  user_id    text not null,
  space      text not null,
  at         timestamptz not null,
  primary key (tenant_id, user_id)
);

alter table chat_last_mentions enable row level security;
drop policy if exists tenant_isolation on chat_last_mentions;
create policy tenant_isolation on chat_last_mentions
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on chat_last_mentions to m2office_app;
