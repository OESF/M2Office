-- 会社の行事を需要の予測に入れる（仕様書 第29.25.4節、ADR-0241）。
--
-- 1. 会社の行事。承認したお知らせ（期間のあるもの）と、秘書に話したものから入れる。人に一覧を作らせない
--    kind: event（催し・セール）/ closure（まるごと休む期間。使う量を 0 と数える）/ none（物の出方に関わらないお知らせ）
--    period_by: 人（秘書への話）が日にちを直したら、その人。お知らせを読み直しても、日にちを戻さない
--    status_by: 人（秘書への話）が中止・取り消しを決めたら、その人。空なら、お知らせの状態に合わせる
-- 2. 行事ごとの、品目の見立て（factor）と、終わった後の実際（actual）。ふだんの 1 日に対する倍率
--    basis: past（前の同じ行事の記録から計算）/ guess（初めての行事の見立て）/ told（人から聞いた）
--    excluded: 「この行事では関係ない」と人が言った品目
--
-- 巻き戻し: 前の版に戻しても動く（使われなくなるだけ）。消すなら drop table inventory_event_items; drop table inventory_events;

create table if not exists inventory_events (
  id               text primary key,
  tenant_id        text not null references tenants(id) on delete cascade,
  name             text not null,
  detail           text not null default '',
  start_date       date not null,
  end_date         date not null,
  period_by        text,
  kind             text not null check (kind in ('event', 'closure', 'none')),
  status           text not null default 'active' check (status in ('active', 'cancelled')),
  status_by        text,
  source           text not null check (source in ('announcement', 'secretary')),
  announcement_id  text,
  same_as          text,
  judged_at        timestamptz,
  judge_tries      integer not null default 0,
  tried_at         timestamptz,
  measured_at      timestamptz,
  created_by       text not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (end_date >= start_date),
  unique (tenant_id, announcement_id)
);
create index if not exists inventory_events_period_idx on inventory_events (tenant_id, end_date);

create table if not exists inventory_event_items (
  tenant_id  text not null references tenants(id) on delete cascade,
  event_id   text not null references inventory_events(id) on delete cascade,
  item_id    text not null references inventory_items(id) on delete cascade,
  factor     numeric,
  basis      text not null check (basis in ('past', 'guess', 'told')),
  excluded   boolean not null default false,
  actual     numeric,
  primary key (tenant_id, event_id, item_id)
);

alter table inventory_events enable row level security;
drop policy if exists tenant_isolation on inventory_events;
create policy tenant_isolation on inventory_events
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
alter table inventory_event_items enable row level security;
drop policy if exists tenant_isolation on inventory_event_items;
create policy tenant_isolation on inventory_event_items
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on inventory_events, inventory_event_items to m2office_app;
