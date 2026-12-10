-- 宣言で作る拡張機能を使った日と、片付けたもの（仕様書 第50.19.6節、ADR-0154 の追記、Q-407・Q-408）
--
-- 使った日は、拡張機能ごとに 1 日 1 行だけ残す（日付だけ。誰が・何をしたか・記録の中身は残さない）。400 日で消す。
-- 使ったとするのは人の操作（画面・スマホ・秘書や業務の表の道具）で、決まりが動いたことは数えない。
-- 片付けたもの（その場限りで 30 日使っていない AI が作った拡張機能）は、左のメニューから外すだけ。使えば行を消して戻す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれず、片付けたものもメニューに戻る）。
-- 消すなら drop table extension_use_days; drop table extension_tidied;

create table if not exists extension_use_days (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  -- 日本時間の日付
  day           date not null,
  primary key (tenant_id, extension_id, day)
);

alter table extension_use_days enable row level security;
drop policy if exists tenant_isolation on extension_use_days;
create policy tenant_isolation on extension_use_days using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on extension_use_days to m2office_app;

create table if not exists extension_tidied (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  tidied_at     timestamptz not null default now(),
  primary key (tenant_id, extension_id)
);

alter table extension_tidied enable row level security;
drop policy if exists tenant_isolation on extension_tidied;
create policy tenant_isolation on extension_tidied using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on extension_tidied to m2office_app;
