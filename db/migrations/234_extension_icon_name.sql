-- クルーの会社のアイコン（仕様書 第54.8.3節「クルーのアイコン」、第 0.696.0 版、Q-497、ADR-0167）
--
-- 入れたクルーのアイコンを、会社ごとに選んで持つ。頼まれて変えたものと、アイコンの無いクルーに AI が選んだものを置く。
-- クルーのファイル（ROLE.md の m2office-icon・icon.png）には触らない。値は画面の線のアイコンの名前（CREW_ICONS）。
-- 空（null）なら、クルーのファイルのアイコン（無ければ写しの元のもの、それも無ければ名前の頭の 1 文字）を出す。
-- 会社の境界（RLS）は tenant_extensions のいまの決まりに従う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれず、クルーのファイルのアイコンが出る）。消すなら alter table tenant_extensions drop column icon_name;

alter table tenant_extensions add column if not exists icon_name text;
