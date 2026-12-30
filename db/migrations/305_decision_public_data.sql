-- 意思決定支援の材料に、国の統計と、示された公開のページを足す（仕様書 第43.20.9節）。
--
-- decision_materials.kind: 「統計」（statistics）と「ページ」（page）を足す。
-- 会社の設定（tenant_settings.decisions）の publicData は、行に無ければ既定（使う）になるので、ここでは何もしない。
--
-- 巻き戻し: 前の版に戻しても動く。前の版は足した種類の名前を出せないが、中身は残る。

alter table decision_materials drop constraint if exists decision_materials_kind_check;
alter table decision_materials add constraint decision_materials_kind_check check (kind in ('attachment', 'company', 'knowledge', 'data', 'drive', 'human', 'books', 'sales', 'previous', 'statistics', 'page'));
