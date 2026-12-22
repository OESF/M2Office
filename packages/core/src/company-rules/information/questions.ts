/**
 * @file 情報の扱いと AI の使い方で聞くこと（仕様書 第63.19.5節）。10 問まで。
 */

import { picked, type QuestionDef, type RuleAnswers } from '../answers.js';

/** 会社の外の人の情報を扱うか（従業員の情報だけの会社では、使い道を聞かず、お客様に示す文も作らない）。 */
export const outsiders = (a: RuleAnswers): boolean => a['who']?.state !== 'answered' || picked(a, 'who', 'customers', 'partners', 'applicants');

/** 使い道の書き方。 */
export const PURPOSES: Record<string, string> = {
  order: '注文を受けて、商品やサービスを届けること', booking: '予約を受けることと、その連絡', reply: '問い合わせに答えること', billing: '代金の請求と支払い',
  after: '修理や、買った後の手伝い', news: '商品や催しなどのお知らせを送ること', recruit: '採用の選考と、その連絡',
};
/** 外の会社に頼む仕事の書き方。 */
export const VENDORS: Record<string, string> = { delivery: '配達や発送', payroll: '給与の計算', it: 'システムやサイトの管理' };
/** AI に入れてはいけないものの書き方。 */
export const NEVER: Record<string, string> = {
  names: 'お客様や取引先の人の名前、連絡先', health: '健康や病気のこと', contract: '契約や見積の中身', pay: '給与や、人の評価', secrets: '社外に出していない技術や売上',
};

const list = (o: Record<string, string>) => Object.entries(o).map(([id, label]) => ({ id, label }));

/** 問い。 */
export const INFORMATION_DEFS: QuestionDef[] = [
  {
    id: 'who', topic: '扱う情報', text: '仕事で、だれの名前や連絡先を扱いますか。', multiple: true, own: true,
    choices: [
      { id: 'customers', label: 'お客様' }, { id: 'partners', label: '取引先の担当者' }, { id: 'applicants', label: '仕事に応募した人' }, { id: 'staff', label: '従業員' },
      { id: 'health', label: '健康や病気のことなど、特に気を付ける情報もある' },
    ],
  },
  {
    id: 'purpose', topic: '情報の使い道', text: 'お客様などの情報を、何のために使いますか。', multiple: true, own: true, when: outsiders,
    choices: [
      { id: 'order', label: '注文と、商品やサービスを届けること' }, { id: 'booking', label: '予約' }, { id: 'reply', label: '問い合わせの返事' }, { id: 'billing', label: '請求と支払い' },
      { id: 'after', label: '修理や、買った後の手伝い' }, { id: 'news', label: 'お知らせや案内' }, { id: 'recruit', label: '採用の選考' }, { id: 'other', label: 'ほかのこと', fields: ['other'] },
    ],
    defs: [{ id: 'other', label: '使い道', type: 'text', placeholder: '例: 会員証を作ること' }],
    hint: 'お客様に示す文にも書きます。あとから、かけ離れた使い道を足すときは、本人の同意が要ります。',
  },
  {
    id: 'officer', topic: '責任者', text: '情報の扱いの責任者は、だれですか。社長でもかまいません。', fields: ['person', 'representative', 'contact'],
    defs: [
      { id: 'person', label: '責任者', type: 'text', placeholder: '例: 社長' },
      { id: 'representative', label: '代表者の名前（お客様に示す文に書きます）', type: 'text', optional: true },
      { id: 'contact', label: 'お客様からの問い合わせ先（電話かメール）', type: 'text', placeholder: '空なら、会社の設定の電話番号', optional: true },
    ],
  },
  {
    id: 'places', topic: '情報の置き場', text: 'その情報は、どこに置いていますか。', multiple: true,
    choices: [{ id: 'paper', label: '紙' }, { id: 'pc', label: 'パソコン' }, { id: 'phone', label: 'スマートフォン' }, { id: 'cloud', label: 'クラウドのサービス（M2Office など）' }],
  },
  {
    id: 'outside', topic: '持ち出しと、自分の機器', text: '情報を家や外に持ち出したり、自分のスマートフォンやパソコンを仕事に使ったりしますか。', multiple: true,
    choices: [{ id: 'takeout', label: '家や外に持ち出す' }, { id: 'own', label: '自分のスマートフォンやパソコンを使う' }, { id: 'none', label: 'どちらも無い' }],
  },
  {
    id: 'vendors', topic: '外の会社に頼んでいる仕事', text: '情報を渡して、外の会社に頼んでいる仕事はありますか。', multiple: true,
    choices: [...list(VENDORS), { id: 'other', label: 'ほかの仕事', fields: ['other'] }, { id: 'none', label: '無い' }],
    defs: [{ id: 'other', label: '頼んでいる仕事', type: 'text', placeholder: '例: はがきの印刷' }],
  },
  {
    id: 'scale', topic: '預かった情報と、人の数', text: '次に当てはまるものはありますか。', multiple: true,
    choices: [{ id: 'entrusted', label: 'よその会社から、情報を預かって仕事をしている' }, { id: 'over5000', label: '5,000 人を超える人の情報を扱う' }, { id: 'none', label: 'どちらも無い' }],
    hint: 'どちらかに当てはまると、扱った記録と年 1 回の点検の決まりを足します。',
  },
  {
    id: 'disposal', topic: '情報を捨てる時', text: '要らなくなった情報は、いつ捨てますか。',
    choices: [{ id: 'soon', label: '使い終わったら、すぐ' }, { id: 'years', label: '年数を決めて残す', fields: ['years'] }, { id: 'yearly', label: '年に 1 回、まとめて見直す' }],
    defs: [{ id: 'years', label: '残す年数', type: 'number', unit: '年', min: 1, max: 30 }],
    hint: '税の帳簿や働く人の名簿のように、残す年数が法律で決まっているものは、その年数を残します。',
  },
  {
    id: 'ai', topic: '仕事に使ってよい AI', text: '仕事で使ってよい AI は、どれですか。',
    choices: [{ id: 'm2o', label: 'M2Office だけ' }, { id: 'listed', label: 'M2Office と、会社が決めたもの', fields: ['names'] }, { id: 'ask', label: 'そのつど、責任者に聞く' }],
    defs: [{ id: 'names', label: '使ってよい AI の名前', type: 'text' }],
  },
  {
    id: 'aiNever', topic: 'AI に入れてはいけないもの', text: 'M2Office のほかの AI に、入れてはいけないものはどれですか。', multiple: true, when: (a) => !picked(a, 'ai', 'm2o'),
    choices: [...list(NEVER), { id: 'other', label: 'ほかのもの', fields: ['other'] }],
    defs: [{ id: 'other', label: '入れてはいけないもの', type: 'text' }],
    hint: '「おまかせ」では、ここに並ぶもののすべてを、入れてはいけないものにします。',
  },
];
