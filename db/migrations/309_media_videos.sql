-- 画像と動画の作成で、動画を作れるようにする（仕様書 第64.6節・第64.13節）
--
-- 動画の版は、ワーカーが後ろで作る。`state` が waiting の版を 1 つずつ受け持ち、作っている間は `claimed_at` を新しくし続ける。
-- 部品には、読み上げの音（speech）と、作る人のパソコンで描いた立体の文字の映像（clip）が増える。
-- 巻き戻し: 前の版は動画の行を画像として読もうとするので、戻す前に `delete from media_works where kind = 'video'` を行う。足した列は残っていてもよい。

alter table media_works drop constraint if exists media_works_kind_check;
alter table media_works add constraint media_works_kind_check check (kind in ('image', 'video'));

-- 310 で種類を足すので、流し直しても止まらないよう、いまある行は確かめない
alter table media_parts drop constraint if exists media_parts_kind_check;
alter table media_parts add constraint media_parts_kind_check check (kind in ('image', 'photo', 'speech', 'clip')) not valid;

alter table media_versions add column if not exists state text not null default 'ready' check (state in ('waiting', 'making', 'ready', 'failed'));
alter table media_versions add column if not exists claimed_at timestamptz;
-- 受け持った回数。途中で何度も止まる版を、いつまでも作り直さないため
alter table media_versions add column if not exists tries integer not null default 0;
create index if not exists media_versions_waiting on media_versions (tenant_id, created_at) where state in ('waiting', 'making');
