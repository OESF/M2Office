-- メールの窓口の入口（仕様書 第54.5.2節、第 0.662.0 版）
--
-- 拡張機能が triggers/*.json に "kind": "mail" で書いた窓口のアドレスに、社内の人から届いたメールで業務を始める。
-- mail_entrance_log: 受けたメール 1 通ごとの記録（メールの ID・窓口・差出人・結果）。本文は持たない（第33.6節と同じ）。
--   始めた業務の結果を本人に返すまで、返す先（差出人のアドレス・窓口のアドレス・件名・スレッド）を持つ。90 日で消す。
-- mail_window_names: 会社で変えた窓口のアドレスの名前（管理者が秘書に頼んで変える。Q-438）。変えていなければ行は無い。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table mail_entrance_log; drop table mail_window_names;

create table if not exists mail_entrance_log (
  tenant_id          text not null references tenants(id) on delete cascade,
  message_id         text not null,
  thread_id          text not null default '',
  extension_id       text not null,
  trigger_key        text not null,
  window_address     text not null,
  user_id            text,
  outcome            text not null check (outcome in ('started', 'refused', 'limit')),
  reason             text not null default '',
  run_id             text,
  reply_to           text not null default '',
  subject            text not null default '',
  message_id_header  text not null default '',
  mail_references    text not null default '',
  approval_told      boolean not null default false,
  replied_at         timestamptz,
  created_at         timestamptz not null default now(),
  primary key (tenant_id, message_id)
);
create index if not exists mail_entrance_log_pending on mail_entrance_log (tenant_id) where run_id is not null and replied_at is null;
create index if not exists mail_entrance_log_user_day on mail_entrance_log (tenant_id, user_id, created_at);

alter table mail_entrance_log enable row level security;
drop policy if exists tenant_isolation on mail_entrance_log;
create policy tenant_isolation on mail_entrance_log
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on mail_entrance_log to m2office_app;

create table if not exists mail_window_names (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  trigger_key   text not null,
  address       text not null check (address ~ '^[a-z][a-z0-9-]{1,29}$'),
  updated_by    text not null,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, extension_id, trigger_key)
);

alter table mail_window_names enable row level security;
drop policy if exists tenant_isolation on mail_window_names;
create policy tenant_isolation on mail_window_names
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on mail_window_names to m2office_app;
