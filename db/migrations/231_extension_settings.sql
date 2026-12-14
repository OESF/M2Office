-- 拡張機能の会社ごとの設定（仕様書 第54.7.1節、第 0.669.0 版、Q-453）
--
-- 拡張機能が settings.json で宣言した項目の値を、会社の設定の 1 区分（extension_settings）に持つ。
-- 形は {拡張機能の ID: {項目の鍵: 値}}。値は確かめて整えたもの（人は利用者 ID、グループは ID、フォルダはドライブのフォルダの ID）。
-- 会社の設定の表なので、会社の境界（RLS）はいまの tenant_settings の決まりに従う。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら alter table tenant_settings drop column extension_settings;

alter table tenant_settings add column if not exists extension_settings jsonb;
