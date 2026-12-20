-- 受付の端末が 3D の受付係を描けず、写真の人物に切り替えたわけ（仕様書 第56.26節、ADR-0171）。
--
-- reception_devices.drawing_issue: webgl（3D の描画が使えない）・model（モデルを読めない）・slow（描くのが遅い）。描けているか、写真の人物なら空。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら alter table reception_devices drop column drawing_issue;

alter table reception_devices add column if not exists drawing_issue text;
alter table reception_devices drop constraint if exists reception_devices_drawing_issue;
alter table reception_devices add constraint reception_devices_drawing_issue check (drawing_issue in ('webgl', 'model', 'slow'));
