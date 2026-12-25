-- メールの届いた宛先（仕様書 第9.5.1.1.3節、ADR-0215、第 0.811.0 版）
--
-- 別名（inquiry@ など）や会社の Google グループに届いたメールの、届いた宛先。本人の本来のアドレスに届いたものは空のまま。
-- メールの一覧と同じく、片付いてから 7 日で消し、Google の連携の解除・データの削除の求め・退会ですぐ消す（行ごと消える）。
-- 宛先ごとの直しは mail_lessons の key_type = 'to' に入る（列は増えない）。
--
-- 巻き戻し: 列を足すだけ。前の版に戻しても動く。消すなら alter table mail_threads drop column arrived_to;

alter table mail_threads add column if not exists arrived_to text not null default '';
