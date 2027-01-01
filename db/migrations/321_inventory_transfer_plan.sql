-- 拠点の間の移動の案（仕様書 第29.25.3節、ADR-0241）。
--
-- 1. 入出庫の記録に「場所をどう決めたか」を残す。倉庫ごとの使う速さは、場所の分かる出庫だけを信じて数えるため。
--    chosen（人・スマホで開いた棚・アプリの設定で選んだ）/ last（その人が前に選んだ倉庫）/ only（倉庫が 1 つの会社）/ guessed（推し量った）
--    空は、この版より前の記録（場所を選んだかどうかが分からない）
-- 2. 「この間では移さない」と決めた倉庫の組
--
-- 巻き戻し: 前の版に戻しても動く（使われなくなるだけ）。消すなら drop table inventory_transfer_skips; alter table inventory_moves drop column place_by;

alter table inventory_moves add column if not exists place_by text check (place_by in ('chosen', 'last', 'only', 'guessed'));
-- その人が前に選んだ倉庫を引くための索引
create index if not exists inventory_moves_chosen_idx on inventory_moves (tenant_id, created_by, created_at desc) where place_by = 'chosen';

create table if not exists inventory_transfer_skips (
  tenant_id       text not null references tenants(id) on delete cascade,
  from_warehouse  text not null,
  to_warehouse    text not null,
  created_by      text not null,
  created_at      timestamptz not null default now(),
  primary key (tenant_id, from_warehouse, to_warehouse)
);

alter table inventory_transfer_skips enable row level security;
drop policy if exists tenant_isolation on inventory_transfer_skips;
create policy tenant_isolation on inventory_transfer_skips
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on inventory_transfer_skips to m2office_app;
