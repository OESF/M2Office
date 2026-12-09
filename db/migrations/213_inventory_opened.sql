-- 開封すると期限が変わる品（仕様書 第29.8.1節、Q-391・Q-392）
--
-- 品目に「開封後の期限」（時間で持つ。画面は 24 の倍数なら日で出す）を持たせる。
-- 開けた 1 つ（1 バイアル・1 本）は、元のロットから分けた「開封品」のロットとして持ち、開けた日時と、時刻まで含めた期限を持つ。
-- 入出庫の記録の種類に「開封」（open）を足す。元のロットから引く記録と、開封品に足す記録の 2 つを同じ組で足す。
-- 巻き戻し: 前の版は新しい列を読まないため、列を残したままでも動く（開封品は、期限の日だけを持つ普通のロットに見える）。
-- 種類の決まりを戻すなら、先に開封の記録を消せないため（追記のみ）、決まりを外したままにする。

alter table inventory_items add column if not exists open_life_hours integer check (open_life_hours is null or open_life_hours between 1 and 87600);

alter table inventory_lots add column if not exists parent_lot_id text references inventory_lots(id);
alter table inventory_lots add column if not exists opened_at timestamptz;
alter table inventory_lots add column if not exists opened_by text;
-- 開封品の期限（時刻まで）。expires_on はこの日（日本時間）を入れ、日で見る処理と合わせる
alter table inventory_lots add column if not exists expires_at timestamptz;
alter table inventory_lots add column if not exists expiry_set_by text;
alter table inventory_lots add column if not exists expiry_set_at timestamptz;
create index if not exists inventory_lots_opened_idx on inventory_lots (tenant_id, item_id) where opened_at is not null;

-- 記録の種類に「開封」を足す。移行 038 の表の決まり（名前は自動の inventory_moves_kind_check）を置き換える
alter table inventory_moves drop constraint if exists inventory_moves_kind_check;
alter table inventory_moves add constraint inventory_moves_kind_check check (kind in ('in', 'out', 'transfer', 'adjust', 'open'));
