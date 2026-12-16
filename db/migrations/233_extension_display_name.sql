-- クルーの会社の呼び名（仕様書 第54.8.2節「名前を変える」、第 0.691.0 版、Q-495、ADR-0166）
--
-- 入れたクルーの名前を、働きとは別に会社ごとに変える。クルーのファイルには触らず、導入の記録に呼び名として持つ。
-- 空（null）なら、クルーのファイルの名前をそのまま出す。新しい版を入れても（installExtension の上書き）呼び名は残る。
-- 会社の境界（RLS）は tenant_extensions のいまの決まりに従う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれず、元の名前が出る）。消すなら alter table tenant_extensions drop column display_name;

alter table tenant_extensions add column if not exists display_name text;
