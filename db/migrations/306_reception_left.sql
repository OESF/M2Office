-- お客様が帰った時刻（仕様書 第56.30.3節・第56.30.7節）。
--
-- reception_checkins.left_at: 帰るときの受付（QR・声・画面）で残した時刻。残していなければ空（推測で埋めない）。
-- 会社の設定（tenant_settings.reception）の language・farewell・guidance.extension は、行に無ければ既定になるので、ここでは何もしない。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら alter table reception_checkins drop column left_at;

alter table reception_checkins add column if not exists left_at timestamptz;
