/**
 * @file 制度の見張りの見る先（仕様書 第59.3節）。公式の発表だけを、決めた住所から読む。
 *
 * 住所は画面から足せない（運営が決めた住所だけに出ていくため。第16.9節）。足すときはここに書き、更新で配る。
 */

/** 見方。`egov` 法令の版の印（AI を使わない）・`page` ページの変わった行・`feed` 新着の RSS。 */
export type LawSourceMode = 'egov' | 'page' | 'feed';

/** 見る先 1 つ。 */
export interface LawSource {
  id: string;
  mode: LawSourceMode;
  /** 分野（法律と政令・国税・税制の予定・社会保険・労務・地方税・個人情報）。 */
  field: string;
  label: string;
  /** 読む住所。 */
  url: string;
  /** 人が開く住所（無ければ `url`）。 */
  open?: string;
  /** 新着のうち、AI に見せる前に絞る言葉（分野の広い新着だけ）。 */
  words?: RegExp;
}

/** 見張る法令（e-Gov の法令 ID と名前）。法律と、その施行令・施行規則。 */
const LAWS: [string, string][] = [
  ['363AC0000000108', '消費税法'], ['363CO0000000360', '消費税法施行令'], ['363M50000040053', '消費税法施行規則'],
  ['340AC0000000033', '所得税法'], ['340CO0000000096', '所得税法施行令'], ['340M50000040011', '所得税法施行規則'],
  ['340AC0000000034', '法人税法'], ['340CO0000000097', '法人税法施行令'], ['340M50000040012', '法人税法施行規則'],
  ['332AC0000000026', '租税特別措置法'], ['332CO0000000043', '租税特別措置法施行令'], ['332M50000040015', '租税特別措置法施行規則'],
  ['337AC0000000066', '国税通則法'], ['337CO0000000135', '国税通則法施行令'], ['337M50000040028', '国税通則法施行規則'],
  ['410AC0000000025', '電子帳簿保存法'], ['503CO0000000128', '電子帳簿保存法施行令'], ['410M50000040043', '電子帳簿保存法施行規則'],
  ['325AC0000000226', '地方税法'], ['325CO0000000245', '地方税法施行令'], ['329M50000002023', '地方税法施行規則'],
  ['211AC0000000070', '健康保険法'], ['215IO0000000243', '健康保険法施行令'], ['215M10000008036', '健康保険法施行規則'],
  ['329AC0000000115', '厚生年金保険法'], ['329CO0000000110', '厚生年金保険法施行令'], ['329M50000100037', '厚生年金保険法施行規則'],
  ['349AC0000000116', '雇用保険法'], ['350CO0000000025', '雇用保険法施行令'], ['350M50002000003', '雇用保険法施行規則'],
  ['344AC0000000084', '労働保険徴収法'],
  ['322AC0000000049', '労働基準法'], ['322M40000100023', '労働基準法施行規則'],
  ['334AC0000000137', '最低賃金法'], ['334M50002000016', '最低賃金法施行規則'],
  ['403AC0000000076', '育児・介護休業法'], ['403M50002000025', '育児・介護休業法施行規則'],
  // 会社を作るときにかかるお金（第61.22.8節）
  ['342AC0000000035', '登録免許税法'], ['405CO0000000224', '公証人手数料令'],
  // 会社の決まりの部品が挙げる法律（第63.18.9節）
  ['419AC0000000128', '労働契約法'], ['346AC0000000068', '高年齢者雇用安定法'], ['405AC0000000076', 'パートタイム・有期雇用労働法'], ['347AC0000000113', '男女雇用機会均等法'],
  ['341AC0000000132', '労働施策総合推進法'], ['347AC0000000057', '労働安全衛生法'], ['343AC1000000089', '社会保険労務士法'], ['330AC0000000097', '自動車損害賠償保障法'],
  ['415AC0000000057', '個人情報保護法'], ['415CO0000000507', '個人情報保護法施行令'], ['428M60020000003', '個人情報保護法施行規則'],
];

/** 制度の言葉（分野の広い新着を絞る）。 */
const WORK_WORDS = /雇用保険|労災保険|労働保険|社会保険|健康保険|介護保険|厚生年金|年金制度|標準報酬|保険料|最低賃金|労働基準|労働時間|時間外|有給|育児|介護休業|就業規則|賃金|給与|助成金|就業者負担|短時間労働|労働者派遣|同一労働|施行|改正/;
const LOCAL_TAX_WORDS = /地方税|住民税|市町村民税|道府県民税|特別徴収|事業税|事業所税|固定資産税|償却資産|地方消費税/;

/** 見る先のひとそろい。 */
export const LAW_SOURCES: LawSource[] = [
  ...LAWS.map(([id, name]): LawSource => ({
    id: `egov:${id}`, mode: 'egov', field: '法律と政令', label: name,
    url: `https://laws.e-gov.go.jp/api/2/law_revisions/${id}?response_format=json`, open: `https://laws.e-gov.go.jp/law/${id}`,
  })),
  { id: 'nta-topics', mode: 'page', field: '国税', label: '国税庁 トピックス', url: 'https://www.nta.go.jp/information/news/index.htm' },
  { id: 'nta-news', mode: 'page', field: '国税', label: '国税庁 新着情報', url: 'https://www.nta.go.jp/information/news/news.htm' },
  { id: 'nta-ctax', mode: 'page', field: '国税', label: '国税庁 消費税率引下げ特設サイト', url: 'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/zeiritsuhikisage.htm' },
  { id: 'nta-invoice', mode: 'page', field: '国税', label: '国税庁 インボイス制度特設サイト', url: 'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/invoice.htm' },
  { id: 'nta-nencho', mode: 'page', field: '国税', label: '国税庁 年末調整がよくわかるページ', url: 'https://www.nta.go.jp/users/gensen/nencho/index.htm' },
  { id: 'mof-tax', mode: 'page', field: '税制の予定', label: '財務省 税制', url: 'https://www.mof.go.jp/tax_policy/' },
  { id: 'mof-reform', mode: 'page', field: '税制の予定', label: '財務省 税制改正の概要', url: 'https://www.mof.go.jp/tax_policy/tax_reform/outline/index.html' },
  { id: 'kenpo-rate', mode: 'page', field: '社会保険', label: '協会けんぽ 保険料率', url: 'https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/' },
  { id: 'kenpo-pref', mode: 'page', field: '社会保険', label: '協会けんぽ 都道府県ごとの保険料率', url: 'https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/rate_prefectures' },
  { id: 'kenpo-news', mode: 'page', field: '社会保険', label: '協会けんぽ お知らせ', url: 'https://www.kyoukaikenpo.or.jp/news/' },
  { id: 'nenkin-topics', mode: 'page', field: '社会保険', label: '日本年金機構 トピックス', url: 'https://www.nenkin.go.jp/oshirase/topics/index.html' },
  { id: 'mhlw-news', mode: 'feed', field: '労務', label: '厚生労働省 新着', url: 'https://www.mhlw.go.jp/stf/news.rdf', open: 'https://www.mhlw.go.jp/stf/new-info/index.html', words: WORK_WORDS },
  { id: 'mhlw-koyou', mode: 'page', field: '労務', label: '厚生労働省 雇用保険料率', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000108634.html' },
  { id: 'mhlw-wage', mode: 'page', field: '労務', label: '厚生労働省 地域別最低賃金', url: 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/roudoukijun/minimumichiran/index.html' },
  { id: 'soumu-news', mode: 'feed', field: '地方税', label: '総務省 新着', url: 'https://www.soumu.go.jp/news.rdf', open: 'https://www.soumu.go.jp/menu_news/', words: LOCAL_TAX_WORDS },
  { id: 'ppc-news', mode: 'page', field: '個人情報', label: '個人情報保護委員会 新着情報', url: 'https://www.ppc.go.jp/information/' },
  { id: 'lta-news', mode: 'page', field: '地方税', label: '地方税共同機構（eLTAX）お知らせ', url: 'https://www.lta.go.jp/news/' },
];

/** 見出しのリンクをたどってよい先か（国の機関と、協会けんぽ・地方税共同機構だけ）。 */
export function isOfficialUrl(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && /(^|\.)(go\.jp|kyoukaikenpo\.or\.jp|lta\.go\.jp)$/.test(u.hostname);
}
