/**
 * @file 法令の表: 届出と申告の期限と、要る会社の境目（仕様書 第58.23.2節、ADR-0189）。
 *
 * 2026-12-20 に、国税庁「法人税のあらましと申告の手引」（令和8年11月）・タックスアンサー No.6609・No.6629・No.5211、法人税法 71 条・73 条・122 条、国税通則法 10 条、
 * 総務省「固定資産税の概要」、東京都主税局「令和9年度 固定資産税（償却資産）申告の手引き」で確かめた。
 */

import type { BkDeadlineKind } from '@m2office/shared';
import { RULE_QUOTES } from './small-taxes.js';

const NTA = 'https://www.nta.go.jp/taxes/';
/** 国税庁「飲食料品に係る 2 年間の消費税率引下げに関するＱ＆Ａ」 */
const FOOD_QA = 'https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/zeiritsuhikisage.htm';

/** 法人税の中間申告: 前の年度の法人税額を 6 か月分にならした額が、これを超えると要る（法人税法 71 条）。 */
export const CORPORATE_INTERIM = { months: 6, line: 100_000, /** 防衛特別法人税の中間申告が始まる年度 */ defenseFrom: '2027-04', checkedOn: '2026-12-20' } as const;

/** 消費税の中間申告: 前の年度の国の消費税額（年の額にならしたもの）がこれを超えたときの、1 年の回数（No.6609）。多い順。 */
export const CONSUMPTION_INTERIM = { steps: [[48_000_000, 11], [4_000_000, 3], [480_000, 1]], checkedOn: '2026-12-20' } as const;

/**
 * 個人事業主の所得税の期限（2026-12-24 に、国税庁タックスアンサー No.2024・No.2040・No.2070・No.2072・No.2075・No.2090・No.6609 で確かめた）。
 * `prepayLine` は予定納税が要る申告納税額、`openingFrom` より前の開業は、確かめた決まりの前なので開業届を出さない、`newFrom` はこの日から後の開業なら申請が 2 か月以内になる日
 */
export const SOLE_DEADLINES = { returnOn: '03-15', noticeOn: '03-15', newFrom: '01-16', newMonths: 2, prepayLine: 150_000, prepayOn: [['07', '07-31'], ['11', '11-30']], openingFrom: '2026-01-01', checkedOn: '2026-12-24' } as const;

/**
 * 個人事業主の確定申告の答えを残す期間（2026-12-24 に、所得税法施行規則 63 条・102 条〈帳簿は翌年 3 月 15 日の翌日から 7 年〉と、国税通則法 70 条〈税額を直せるのは最長で申告の期限から 7 年〉で確かめた。ADR-0208）。
 * `lastOn` は残す最後の日（3 月 15 日が休みの日で期限が延びる年があるので、月の終わりまで待つ）、`noticeDays` は消す前に知らせる日数。
 * **変えるときは、データベースの関数 `m2o_income_kept_until`（移行 283）も同じに変える**
 */
export const INCOME_KEEP = { years: 7, lastOn: '03-31', noticeDays: 30, checkedOn: '2026-12-24' } as const;

/**
 * 食料品の消費税が 1% になる間の特例（令和 8 年法律第 102 号 第 3 条・第 5 条。国税庁の Q&A 問 3-2・3-5・3-8 で確かめた）。
 * `from` は 1% になる月で、この月を含む年度だけ、年度の終わりの日までの届出で初めから計算のしかたを変えられる。`back` は 8% に戻る月
 */
export const FOOD_CUT = { from: '2027-04', back: '2029-04', word: '飲食料品特例', checkedOn: '2026-12-24' } as const;

/** 償却資産の免税点（地方税法 351 条）。年度（申告する年）で変わる。 */
export const PROPERTY_FREE = { before: 1_500_000, after: 1_800_000, from: 2027, checkedOn: '2026-12-20' } as const;

/**
 * 期限ごとの決まり。
 *
 * @remarks `rolls` は、土日・祝日・年末年始に当たると次の平日に延びるか。**元の文で確かめられたものだけ `true` にする。** 消費税の届出は延びないと No.6629 にある。
 * ほかの届出は、国税通則法 10 条で延びるはずだが、届出ごとのページで確かめられていないので、延びないものとして早めに知らせる
 */
export const DEADLINE_RULES: Record<BkDeadlineKind, { duty: boolean; rolls: boolean; managers: boolean; miss: string; /** 過ぎたときに、次にすること。空なら、次の年度の期限を書く */ late: string; where: string; url: string }> = {
  'corporate-return': { duty: true, rolls: true, managers: false, miss: '加算税と延滞税がかかります。2 年続けて遅れると、青色申告を取り消されることがあります', late: 'すぐに申告書を出して納めてください', where: 'e-Tax か、税務署', url: `${NTA}tetsuzuki/shinsei/annai/hojin/shinkoku/01.htm` },
  'consumption-return': { duty: true, rolls: true, managers: false, miss: '加算税と延滞税がかかります', late: 'すぐに申告書を出して納めてください', where: 'e-Tax か、税務署', url: '' },
  'corporate-interim': { duty: true, rolls: true, managers: false, miss: '前の年度の額で申告したことになり、納めるのが遅れた分の延滞税がかかります', late: '前の年度の額で、早めに納めてください。延滞税は、日がたつほど増えます', where: '税務署と、都道府県・市区町村（e-Tax・eLTAX）', url: 'https://www.nta.go.jp/publication/pamph/hojin/aramashi2026/pdf/01.pdf' },
  'consumption-interim': { duty: true, rolls: true, managers: false, miss: '前の年度の額で申告したことになり、納めるのが遅れた分の延滞税がかかります', late: '前の年度の額で、早めに納めてください。延滞税は、日がたつほど増えます', where: 'e-Tax か、税務署', url: `${NTA}shiraberu/taxanswer/shohi/6609.htm` },
  property: { duty: true, rolls: true, managers: false, miss: '市区町村が調べて、前の年の分までさかのぼって課税することがあります', late: '早めに出してください。遅れても受け付けられます', where: '資産のある市区町村（東京 23 区は都税事務所）か、eLTAX', url: 'https://www.soumu.go.jp/main_sosiki/jichi_zeisei/czaisei/czaisei_seido/149767_08.html' },
  simple: { duty: false, rolls: false, managers: true, miss: '来年度は、原則の計算のままです', late: '', where: 'e-Tax か、税務署', url: RULE_QUOTES.simple.url },
  'simple-off': { duty: false, rolls: false, managers: true, miss: '来年度も、簡易課税のままです。大きな買い物をしても、払った消費税を引けません', late: '', where: 'e-Tax か、税務署', url: RULE_QUOTES.simpleOff.url },
  'food-general': { duty: false, rolls: false, managers: true, miss: 'この年度は、簡易課税のままです。払った消費税のほうが多くても、戻りません', late: '', where: 'e-Tax か、税務署', url: FOOD_QA },
  'food-taxable': { duty: false, rolls: false, managers: true, miss: 'この年度は、免税のままです', late: '', where: 'e-Tax か、税務署', url: FOOD_QA },
  bonus: { duty: false, rolls: false, managers: true, miss: 'その賞与は、費用になりません', late: '', where: 'e-Tax か、税務署', url: RULE_QUOTES.bonusNotice.url },
  blue: { duty: false, rolls: false, managers: false, miss: '来年度も白色申告のままで、赤字の繰り越しや少額の特例を使えません', late: '', where: 'e-Tax か、税務署', url: RULE_QUOTES.blue.url },
  extend: { duty: false, rolls: false, managers: false, miss: 'この年度の申告の期限は延びません', late: '', where: 'e-Tax か、税務署。都道府県にも出します', url: RULE_QUOTES.extend.url },
  officer: { duty: false, rolls: false, managers: true, miss: '次の年度まで、変えた分が費用になりません', late: '', where: '株主総会で決めて、議事録を残します。税務署への届出は要りません', url: RULE_QUOTES.bonusNotice.url },
  measure: { duty: false, rolls: false, managers: true, miss: 'この年度には使えません', late: '', where: '', url: '' },
  // 個人事業主の所得税（第61.12節）。申告と納付は国税通則法 10 条、予定納税は No.2040 で延びる。申請と届出は、延びると書かれていないので延ばさない
  'income-return': { duty: true, rolls: true, managers: false, miss: '加算税と延滞税がかかります', late: 'すぐに申告書を出して納めてください。遅れるほど、延滞税が増えます', where: 'e-Tax か、税務署', url: `${NTA}shiraberu/taxanswer/shotoku/2024.htm` },
  prepay: { duty: true, rolls: true, managers: false, miss: '延滞税がかかります', late: '早めに納めてください。延滞税は、日がたつほど増えます', where: '通知書にある納め方（振替納税・e-Tax・金融機関など）', url: `${NTA}shiraberu/taxanswer/shotoku/2040.htm` },
  family: { duty: false, rolls: false, managers: false, miss: '届け出ていない分は、その年の経費になりません', late: '', where: 'e-Tax か、税務署', url: `${NTA}shiraberu/taxanswer/shotoku/2075.htm` },
  opening: { duty: true, rolls: true, managers: false, miss: '法律で出すことになっている届出が、出ていないままになります', late: '遅れても、早めに出してください', where: 'e-Tax か、税務署', url: `${NTA}shiraberu/taxanswer/shotoku/2090.htm` },
};
