-- 意思決定支援の報告を、別の AI が点検した記録と、朝のブリーフに出した印を持つ（仕様書 第43.20.2節・第43.20.3節）。
--
-- decision_sessions.review: 点検の結果（確かめた点・直した点・意見が分かれた点と、その引用）。点検する前の版でまとめた報告は null。
-- decision_sessions.reported_at: 報告を届けた日時。この移行より前の報告は null のままにし、朝のブリーフに古い相談をまとめて出さない。
-- decision_sessions.briefed_at: 朝のブリーフに出した日時。reported_at より古ければ、まだ出していない。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。

alter table decision_sessions add column if not exists review jsonb;
alter table decision_sessions add column if not exists reported_at timestamptz;
alter table decision_sessions add column if not exists briefed_at timestamptz;
