-- 会計の「科目の一覧の読み込み」（仕様書 第58.24節）。
--
-- bk_accounts.kin: 仲間の標準の科目の ID（例 entertainment）。会社の名前の科目でも、決算と申告で交際費や地代家賃として見分けるために持つ。無ければ名前で見分ける。
-- 読み込みを元に戻すときに、足したばかりでどこにも使われていない科目を消せるようにする（仕訳・口座・覚え・固定資産で使われている科目は、外部キーが消させない）。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれず、名前での見分けに戻る）。
--   消すなら alter table bk_accounts drop column kin; revoke delete on bk_accounts from m2office_app;

alter table bk_accounts add column if not exists kin text check (kin is null or char_length(kin) between 1 and 60);
grant delete on bk_accounts to m2office_app;
