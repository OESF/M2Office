-- AI の受付（内蔵の拡張。仕様書 第56章、第 0.711.0 版で確定、Q-507〜Q-518、ADR-0170）。段 1 の前半。
--
-- tenant_settings.reception: 受付の会社の設定（入り切り・代わりの人・受付係が話してよい案内・記録を残す日数）。
-- reception_visits: 来訪の予定。QR の印は暗号にして持ち（画面と招待のメールに出し直すため）、探すときは印のハッシュで引く。
--   受付の番号（6 桁）も暗号にして持つ。同じ日の予定の中で重ならないことは処理で確かめる。
--   カレンダーから来た予定は、相手 1 人と予定の ID で 1 つにする（見回りで入れ直しても増えない）。
-- reception_checkins: 来訪の記録（1 人・1 組の受付）。担当者の返事と、代わりの人に知らせた時刻を持つ。
--   記録を残す日数（既定 365 日）を過ぎたら消す。
-- QR の印から予定を引く口も、会社はアドレスで決まるので、会社の境界の中で印のハッシュで引く（境界を越える関数は要らない）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table reception_checkins; drop table reception_visits; alter table tenant_settings drop column reception;

alter table tenant_settings add column if not exists reception jsonb;

create table if not exists reception_visits (
  id                 text primary key,
  tenant_id          text not null references tenants(id) on delete cascade,
  start_at           timestamptz not null,
  visitor_company    text not null default '' check (char_length(visitor_company) <= 100),
  visitor_name       text not null default '' check (char_length(visitor_name) <= 60),
  visitor_reading    text not null default '' check (char_length(visitor_reading) <= 80),
  visitor_email      text not null default '' check (char_length(visitor_email) <= 254),
  party_size         integer not null default 1 check (party_size between 1 and 50),
  host_user_ids      text[] not null,
  instruction        text not null default '' check (char_length(instruction) <= 200),
  source             text not null check (source in ('calendar', 'secretary', 'screen')),
  calendar_event_id  text,
  note               text not null default '' check (char_length(note) <= 200),
  token_hash         text not null unique,
  token_enc          text not null,
  code_enc           text not null,
  status             text not null default 'expected' check (status in ('expected', 'arrived', 'cancelled')),
  arrived_at         timestamptz,
  created_by         text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (cardinality(host_user_ids) between 1 and 5)
);
create index if not exists reception_visits_day on reception_visits (tenant_id, start_at);
create unique index if not exists reception_visits_calendar on reception_visits (tenant_id, calendar_event_id, (host_user_ids[1]))
  where calendar_event_id is not null;

create table if not exists reception_checkins (
  id                 text primary key,
  tenant_id          text not null references tenants(id) on delete cascade,
  visit_id           text references reception_visits(id) on delete set null,
  arrived_at         timestamptz not null default now(),
  visitor_company    text not null default '' check (char_length(visitor_company) <= 100),
  visitor_name       text not null default '' check (char_length(visitor_name) <= 60),
  party_size         integer not null default 1 check (party_size between 1 and 50),
  host_user_ids      text[] not null default '{}',
  purpose            text not null check (purpose in ('appointment', 'noAppointment', 'delivery', 'other')),
  summary            text not null default '' check (char_length(summary) <= 400),
  via                text not null check (via in ('kiosk', 'staff')),
  outcome            text not null default 'pending' check (outcome in ('pending', 'handled', 'waiting', 'declined', 'noResponse', 'abandoned')),
  response           jsonb,
  notified_user_ids  text[] not null default '{}',
  escalated_at       timestamptz,
  created_by         text,
  updated_at         timestamptz not null default now()
);
create index if not exists reception_checkins_time on reception_checkins (tenant_id, arrived_at desc);
create index if not exists reception_checkins_open on reception_checkins (tenant_id, arrived_at) where outcome = 'pending';

alter table reception_visits enable row level security;
drop policy if exists tenant_isolation on reception_visits;
create policy tenant_isolation on reception_visits
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on reception_visits to m2office_app;

alter table reception_checkins enable row level security;
drop policy if exists tenant_isolation on reception_checkins;
create policy tenant_isolation on reception_checkins
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on reception_checkins to m2office_app;
