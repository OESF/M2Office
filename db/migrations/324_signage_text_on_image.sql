-- サイネージの割り込みで、会社の画像の上に文や番号をのせる（仕様書 第31.19.2節、ADR-0244）。
--
-- 1. signage_assets.text_place: 字を置く所。決めていなければ null（画面では下に出す）
-- 2. signage_assets.is_call_back: 文字の割り込みの背景に使う画像か。会社に、横と縦で 1 枚ずつ
--
-- signage_interrupts は変えない。文と素材の両方を持つ行が入るようになる（kind は text のまま。前の版の画面は文だけを出す）。
-- 巻き戻し: 前の版に戻しても動く（使われなくなるだけ）。消すなら索引 signage_assets_call_back と、列 2 つを消す

alter table signage_assets add column if not exists text_place text;
alter table signage_assets drop constraint if exists signage_assets_text_place_check;
alter table signage_assets add constraint signage_assets_text_place_check check (text_place is null or text_place in ('top', 'bottom', 'left', 'right', 'center'));

alter table signage_assets add column if not exists is_call_back boolean not null default false;
create unique index if not exists signage_assets_call_back on signage_assets (tenant_id, (width >= height)) where is_call_back;
