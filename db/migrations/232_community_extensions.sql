-- 拡張機能のコミュニティの配布元（仕様書 第54.7.2節、第 0.670.0 版、Q-454）
--
-- コミュニティの目録から入れた自社専用の拡張機能に、出どころ（目録の ID・版・読んだコミット・作った人・ライセンス）を残す。
-- 管理者ページで「コミュニティ」の印と新しい版を出し、目録から下げたものを切るのに使う。ファイルから取り込んだものは空。
-- 会社の境界（RLS）は tenant_extension_packages のいまの決まりに従う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら alter table tenant_extension_packages drop column source;

alter table tenant_extension_packages add column if not exists source jsonb;
