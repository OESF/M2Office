-- 閉じた箱の計算の見本を通した結果（仕様書 第50.19.8節、ADR-0154 の追記、Q-396・Q-412）
--
-- 計算は使う人のブラウザーの囲いの中だけで動く（不変則 I-7）。サーバーは計算を動かさず、ブラウザーが見本を通した結果を受け取って残す。
-- 版ごと・計算ごとに、中身（計算・宣言・使う基準のデータ）の指紋が同じ間は、最初の結果だけを残し、書き直さない。
-- 見本が合わず AI が自動で直したら auto_revised を立てる（直すのは、通るまでの流れの中で 2 回まで）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table extension_calc_checks;

create table if not exists extension_calc_checks (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  version       text not null,
  calc_key      text not null,
  -- 計算・宣言・使う基準のデータの指紋（SHA-256）
  hash          text not null,
  passed        boolean not null,
  -- 合わなかった見本（番号・期待した値・受け取った値・止まった理由）
  failures      jsonb not null default '[]'::jsonb,
  checked_by    text not null,
  checked_at    timestamptz not null default now(),
  auto_revised  boolean not null default false,
  primary key (tenant_id, extension_id, calc_key, hash)
);

create index if not exists extension_calc_checks_recent on extension_calc_checks (tenant_id, extension_id, calc_key, checked_at desc);

alter table extension_calc_checks enable row level security;
drop policy if exists tenant_isolation on extension_calc_checks;
create policy tenant_isolation on extension_calc_checks using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on extension_calc_checks to m2office_app;
