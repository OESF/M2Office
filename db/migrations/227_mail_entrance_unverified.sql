-- 確かめが通らない社内の人のメール（仕様書 第54.5.2.1節、第 0.664.0 版、Q-470）
--
-- mail_entrance_log: 社内の人を名乗るのに送信元の確かめ（DMARC）が通らないメールを、結果「unverified」として残せるようにする。
--   理由（reason）に確かめの結果の種類（no_result・none・fail・mismatch）を書く。本文と確かめの見出しの全文は残さない。
--
-- 巻き戻し: 前の版に戻しても動く（unverified の行に返事は送らない。その日のうちは、前の版の 1 人 1 日の数に入ることがある）。
--   戻すなら、unverified の行を消してから、check を ('started', 'refused', 'limit') に戻す。

alter table mail_entrance_log drop constraint if exists mail_entrance_log_outcome_check;
alter table mail_entrance_log add constraint mail_entrance_log_outcome_check
  check (outcome in ('started', 'refused', 'limit', 'unverified'));
