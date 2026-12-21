-- プロジェクト管理の段 2 の始め（仕様書 第62.18節、第 0.768.0 版）。週の報告・Chat のスペースへの報告・終わったときの振り返り。
--
-- projects に足す列:
--   weekly_off: 週の報告を止めたか（責任者が「要らない」と話したとき。第62.18.1節）
--   weekly_on: 週の報告を送った日（同じ週に 2 度送らない）。weekly_progress: そのときの進んだ割合（次の報告で差を出す）
--   chat_space: 週の報告も流す Chat のスペース（空なら流さない。流すのは責任者の承認の後。第62.18.2節）
--   retro_at: 振り返りを書いた時刻（完了にし直しても 2 度書かない）。lesson_id: 進め方の学びを入れた会社の知識の ID（第62.18.3節）
-- project_events.kind に 2 つ足す: weekly（週の報告）と retro（振り返り）。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない。weekly・retro の記録は前の版の画面では種類の名前が出ないだけ）。
--   消すなら alter table projects drop column weekly_off, drop column weekly_on, drop column weekly_progress, drop column chat_space,
--   drop column retro_at, drop column lesson_id; と、project_events の weekly・retro の行を消してから kind の制約を移行 265 の形に戻す。

alter table projects add column if not exists weekly_off boolean not null default false;
alter table projects add column if not exists weekly_on date;
alter table projects add column if not exists weekly_progress integer;
alter table projects add column if not exists chat_space text not null default '' check (char_length(chat_space) <= 300);
alter table projects add column if not exists retro_at timestamptz;
alter table projects add column if not exists lesson_id text;

alter table project_events drop constraint if exists project_events_kind_check;
alter table project_events add constraint project_events_kind_check
  check (kind in ('report', 'comment', 'change', 'check', 'meeting', 'delay', 'plan', 'away', 'linked', 'weekly', 'retro')) not valid;
-- 「not valid」: 移行は毎回すべて流し直すので、後の移行（267 で consult を足す）の記録があっても止まらないようにする
