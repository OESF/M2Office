-- 説明の足りないクルーに、AI が中身から書いた使い方（仕様書 第6.10.5.2節、第 0.828.0 版、Q-688、ADR-0223）。
-- { version: 元にした版, madeAt: 書いた日時, text: 使い方（足りていれば空）, hidden: 管理者が出さないことにした }。
-- クルーのファイル（HELP.md）には書かない。会社の境界（RLS）は tenant_extensions のいまの決まりに従う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれず、作った人の説明だけが出る）。消すなら alter table tenant_extensions drop column guide;

alter table tenant_extensions add column if not exists guide jsonb;
