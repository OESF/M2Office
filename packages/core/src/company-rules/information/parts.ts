/**
 * @file 情報の扱いと AI の使い方の部品（仕様書 第63.19.5節）。文はすべて運営が書いた。
 *
 * - 守っていないことを、守っていると書かない。お客様に示す文の「守り方」は、会社の答えにあるものだけから作る
 * - 2026-12-23 に、e-Gov の個人情報保護法と施行規則、個人情報保護委員会の通則編のガイドラインで確かめた
 */

import { isSettled, picked } from '../answers.js';
import type { PartContext, RulePart } from '../parts.js';
import { NEVER, outsiders, PURPOSES, VENDORS } from './questions.js';

const LAW = '個人情報保護法';
const t = (c: PartContext, q: string, f: string) => c.a[q]?.texts[f] ?? '';
const settled = (c: PartContext, q: string) => isSettled(c.a, q);
const pick = (c: PartContext, q: string, ...ids: string[]) => picked(c.a, q, ...ids);
const omakase = (c: PartContext, q: string) => c.a[q]?.state === 'omakase';
const numbered = (list: string[]) => list.map((x, i) => `（${i + 1}）${x}`);

/** 選んだ答えを、書き方に直す（「ほか」は、本人の言葉のまま）。 */
const chosen = (c: PartContext, q: string, words: Record<string, string>): string[] => [
  ...Object.entries(words).filter(([id]) => pick(c, q, id)).map(([, w]) => w), ...(pick(c, q, 'other') ? [t(c, q, 'other')] : []),
];

/** 責任者（決めていなければ社長）。 */
const officer = (c: PartContext) => t(c, 'officer', 'person') || '社長';
const purposes = (c: PartContext) => (outsiders(c.a) ? chosen(c, 'purpose', PURPOSES) : []);
const place = (c: PartContext, id: string) => pick(c, 'places', id) || omakase(c, 'places');
const vendors = (c: PartContext) => chosen(c, 'vendors', VENDORS);
const heavy = (c: PartContext) => pick(c, 'scale', 'entrusted', 'over5000');
const onlyM2office = (c: PartContext) => pick(c, 'ai', 'm2o');
const never = (c: PartContext) => (onlyM2office(c) ? [] : omakase(c, 'aiNever') ? Object.values(NEVER) : chosen(c, 'aiNever', NEVER));
/** お客様に示す文を作るか（使い道を決めた会社だけ）。 */
const showsPrivacy = (c: PartContext) => purposes(c).length > 0;
/** お客様からの問い合わせ先。 */
export const contactOf = (c: Pick<PartContext, 'a' | 'facts'>): string => c.a['officer']?.texts['contact'] || c.facts.profile?.phone || '';

/** 情報の扱いと AI の使い方の部品。 */
export const INFORMATION_PARTS: RulePart[] = [
  {
    id: 'inf-purpose', version: 1, doc: 'main', heading: '目的', question: '', obligation: false, sources: ['appi', 'appiGuide'], law: `${LAW} 第23条`,
    text: (c) => [`この決まりは、${c.company || '会社'}が仕事で扱う個人の情報と、会社の大切な情報を守り、AI を安全に使うために定める。`],
  },
  {
    id: 'inf-scope', version: 1, doc: 'main', heading: '対象の人と情報', question: 'who', obligation: false, sources: ['appi', 'appiGuide'], law: `${LAW} 第2条・第24条`,
    text: (c) => {
      const who = ([['customers', 'お客様'], ['partners', '取引先の担当者'], ['applicants', '仕事に応募した人'], ['staff', '従業員']] as const).filter(([id]) => pick(c, 'who', id)).map(([, w]) => w);
      return [
        'この決まりは、役員、正社員、パート、アルバイト、派遣で来ている人のすべてに当てはまる。',
        `個人の情報とは、名前、住所、電話番号、メールアドレス、写真など、だれのことかが分かる情報をいう。${who.length ? `会社は、${who.join('、')}の情報を扱う。` : ''}`,
        'マイナンバーは、この決まりのほかに、マイナンバーの法律に従って扱う。',
      ];
    },
  },
  {
    id: 'inf-officer', version: 1, doc: 'main', heading: '責任者', question: 'officer', obligation: true, sources: ['appiGuide'], law: `${LAW} 第23条`,
    when: (c) => settled(c, 'officer'),
    text: (c) => [`情報の扱いの責任者は、${officer(c)}とする。`, '責任者は、この決まりのとおりに扱っているかを確かめ、従業員に教え、困ったときの相談と、漏れたときの知らせを受ける。'],
    promise: (c) => [`情報の扱いの責任者は、${officer(c)}です`],
  },
  {
    id: 'inf-use', version: 1, doc: 'main', heading: '情報の使い道', question: 'purpose', obligation: true, sources: ['appi', 'appiGuide'], law: `${LAW} 第17条・第18条・第21条`,
    text: (c) => {
      const p = purposes(c);
      return [
        ...(p.length ? ['お客様など、会社の外の人の情報は、次の使い道にだけ使う。', ...numbered(p)] : outsiders(c.a) ? ['お客様など、会社の外の人の情報は、集めるときに本人に知らせた使い道にだけ使う。'] : []),
        '従業員の情報は、給与の計算、税や社会保険の手続き、連絡など、雇うのに要ることにだけ使う。',
        'ほかのことに使うときは、先に本人の同意を得る。',
        '情報を集めるときは、使い道を前もって公表しておくか、すぐに本人に知らせる。うそを言って集めない。',
      ];
    },
    promise: (c) => [purposes(c).length ? `お客様などの情報は、決めた使い道（${purposes(c).join('、')}）にだけ使います` : '個人の情報は、本人に知らせた使い道にだけ使います'],
  },
  {
    id: 'inf-health', version: 1, doc: 'main', heading: '特に気を付ける情報', question: 'who', obligation: true, sources: ['appi'], law: `${LAW} 第2条・第20条`,
    when: (c) => pick(c, 'who', 'health'),
    text: () => ['健康や病気、障害、罪を犯した経歴、犯罪で受けた害など、特に気を付ける情報は、法律が認める場合のほかは、先に本人の同意を得てから集める。', 'この情報を見る人は、責任者が認めた人だけにする。'],
    promise: () => ['健康や病気のことなど、特に気を付ける情報は、先に本人の同意を得てから集めます'],
  },
  {
    id: 'inf-access', version: 1, doc: 'main', heading: '見る人と、入り方', question: '', obligation: true, sources: ['appiGuide'], law: `${LAW} 第23条・第24条`,
    text: () => [
      '個人の情報は、仕事に要る人だけが見る。仕事に要らないのに、調べたり、人に話したりしない。',
      'パソコンや仕事のサービスには、1 人ずつ別の ID とパスワードで入る。パスワードを人に教えず、ほかのサービスと同じものを使わない。',
      '会社は、辞めた人や、担当を離れた人の ID を、すぐに使えなくする。',
    ],
    promise: () => ['個人の情報は、仕事に要る人だけが見ます。1 人ずつ別の ID で入ります'],
  },
  {
    id: 'inf-places', version: 1, doc: 'main', heading: '置き場ごとの守り方', question: 'places', obligation: true, sources: ['appiGuide'], law: `${LAW} 第23条`,
    when: (c) => settled(c, 'places'),
    text: (c) => numbered([
      ...(place(c, 'paper') ? ['紙は、使わないときと帰るときに、鍵のかかる所に入れる'] : []),
      ...(place(c, 'pc') ? ['パソコンは、席を離れるときに画面をロックする。OS とソフトを最新にし、ウイルスを防ぐソフトを止めない'] : []),
      ...(place(c, 'phone') ? ['スマートフォンは、画面をロックする。OS とアプリを最新にする'] : []),
      ...(place(c, 'cloud') ? ['クラウドのサービスは、会社が決めたものだけを使う。だれでも開けるリンクで共有しない。人が替わったら、見られる人を見直す'] : []),
    ]),
    promise: (c) => [
      ...(place(c, 'paper') ? ['個人の情報の紙は、鍵のかかる所に置きます'] : []), ...(place(c, 'pc') || place(c, 'phone') ? ['機器の画面をロックし、OS とソフトを最新にします'] : []),
      ...(place(c, 'cloud') ? ['クラウドのサービスは、会社が決めたものだけを使います'] : []),
    ],
  },
  {
    id: 'inf-send', version: 1, doc: 'main', heading: '送るとき', question: '', obligation: false, sources: ['appiGuide'], law: `${LAW} 第23条`,
    text: () => [
      'メールやチャット、FAX は、送る前に、宛先と添えたものを確かめる。大勢に送るときは、ほかの人のアドレスが見えないようにする。',
      '個人の情報が入ったファイルは、パスワードを付けるか、見られる人を決めて共有する。パスワードは、別のやり方で伝える。',
    ],
  },
  {
    id: 'inf-outside', version: 1, doc: 'main', heading: '持ち出しと、自分の機器', question: 'outside', obligation: false, sources: ['appiGuide'], law: `${LAW} 第23条`,
    when: (c) => settled(c, 'outside'),
    text: (c) => {
      const out = pick(c, 'outside', 'takeout') || omakase(c, 'outside');
      const own = pick(c, 'outside', 'own') || omakase(c, 'outside');
      return [
        ...(out ? ['個人の情報を会社の外に持ち出すのは、仕事に要るときだけにし、要る分だけを持つ。紙は封筒に入れて鞄から出さず、機器はパスワードが無いと開けないようにする。車や店に置いたままにしない。', '家や外で仕事をするときは、ほかの人に画面を見られないようにする。']
          : ['個人の情報を、会社の外に持ち出さない。どうしても要るときは、先に責任者に認めてもらう。']),
        ...(own ? ['自分のスマートフォンやパソコンを仕事に使うときは、先に責任者に認めてもらう。画面をロックし、家族にも使わせない。会社の情報を、自分のためのアプリやクラウドに入れない。辞めるときは、会社の情報を消す。']
          : ['自分のスマートフォンやパソコンに、会社の情報を入れない。']),
      ];
    },
  },
  {
    id: 'inf-vendors', version: 1, doc: 'main', heading: '外の会社に頼むとき', question: 'vendors', obligation: true, sources: ['appi', 'appiGuide'], law: `${LAW} 第25条`,
    when: (c) => settled(c, 'vendors') && !pick(c, 'vendors', 'none'),
    text: (c) => [
      `${vendors(c).length ? `${vendors(c).join('、')}など、` : ''}情報を渡して外の会社に仕事を頼むときは、情報をきちんと守る会社を選び、仕事に要る分だけを渡す。`,
      '頼む会社には、頼んだ仕事のほかに使わないこと、ほかの会社にまた頼むときは先に知らせること、漏れたときはすぐに知らせること、終わったら返すか消すことを、契約などで約束してもらう。',
      '会社は、約束のとおりに扱われているかを、頼む前と、頼んでいるあいだに確かめる。',
    ],
    promise: () => ['情報を渡して仕事を頼む会社を選び、守ることを約束してもらい、守られているかを確かめます'],
  },
  {
    id: 'inf-third', version: 1, doc: 'main', heading: 'ほかの人に渡さない', question: '', obligation: true, sources: ['appi'], law: `${LAW} 第27条`,
    text: () => ['法律が認める場合のほかは、本人の同意を得ずに、個人の情報をほかの会社や人に渡さない。', '電話などで「この人のことを教えてほしい」と言われたら、家族や警察、役所を名乗る人でも、その場で答えず、責任者に伝える。'],
    promise: () => ['法律が認める場合のほかは、本人の同意を得ずに、個人の情報を渡しません'],
  },
  {
    id: 'inf-entrusted', version: 1, doc: 'main', heading: '預かった情報', question: 'scale', obligation: true, sources: ['appi', 'appiGuide'], law: `${LAW} 第23条`,
    when: (c) => pick(c, 'scale', 'entrusted'),
    text: () => ['よその会社から預かった情報は、頼まれた仕事にだけ使う。自分の会社の情報と分けて置き、仕事が終わったら、約束のとおりに返すか消す。', '預かった情報が漏れたかもしれないときは、頼んだ会社にも、すぐに知らせる。'],
    promise: () => ['よその会社から預かった情報は、頼まれた仕事にだけ使い、漏れたかもしれないときは、すぐに知らせます'],
  },
  {
    id: 'inf-records', version: 1, doc: 'main', heading: '記録と、年 1 回の点検', question: 'scale', obligation: true, sources: ['appiGuide'], law: `${LAW} 第23条`,
    when: heavy,
    text: () => [
      '責任者は、どんな情報を、どこに置き、だれが見られるかの一覧を作る。',
      '個人の情報を、だれが、いつ、何のために取り出し、持ち出し、消したかの記録を残す。',
      '責任者は、年に 1 回、この決まりのとおりに扱っているかを点検し、足りないところを直す。',
    ],
    promise: () => ['個人の情報を扱った記録を残し、年に 1 回、点検します'],
  },
  {
    id: 'inf-disposal', version: 1, doc: 'main', heading: '捨てるとき', question: 'disposal', obligation: true, sources: ['appi', 'appiGuide'], law: `${LAW} 第22条・第23条`,
    when: (c) => settled(c, 'disposal'),
    text: (c) => [
      pick(c, 'disposal', 'years') ? `個人の情報は、使い終わってから ${c.a['disposal']!.numbers['years']} 年残し、その後に捨てる。` : pick(c, 'disposal', 'yearly') ? '個人の情報は、年に 1 回見直し、要らなくなったものを捨てる。'
        : pick(c, 'disposal', 'soon') ? '個人の情報は、使い終わったら、すぐに捨てる。' : '個人の情報は、要らなくなったら、遅れずに捨てる。',
      '税の帳簿や働く人の名簿のように、残す年数が法律で決まっているものは、その年数を残す。',
      '紙は細かく切るか、溶かす業者に頼む。機器は、中身を元に戻せないように消してから、捨てるか返す。責任者は、捨てたことを確かめる。',
    ],
    promise: (c) => [pick(c, 'disposal', 'years') ? `個人の情報は、使い終わってから ${c.a['disposal']!.numbers['years']} 年で捨てます` : pick(c, 'disposal', 'yearly') ? '個人の情報を年に 1 回見直し、要らないものを捨てます' : '要らなくなった個人の情報は、遅れずに捨てます'],
  },
  {
    id: 'inf-request', version: 1, doc: 'main', heading: '本人から求められたとき', question: '', obligation: true, sources: ['appi'], law: `${LAW} 第33条〜第35条・第40条`,
    text: () => ['本人から、自分の情報を見せてほしい、直してほしい、使うのをやめてほしいと言われた人は、責任者に伝える。苦情も同じにする。', '会社は、本人かどうかを確かめ、法律のとおりに、遅れずに答える。手数料は取らない。'],
    promise: () => ['本人から、自分の情報を見たい、直したい、使うのをやめてほしいと言われたら、遅れずに答えます。手数料は取りません'],
  },
  {
    id: 'inf-ai-tools', version: 1, doc: 'main', heading: '仕事に使ってよい AI', question: 'ai', obligation: true, sources: ['ppcAi'], law: `${LAW} 第18条・第23条・第27条`,
    when: (c) => settled(c, 'ai'),
    text: (c) => [
      onlyM2office(c) ? '仕事に使ってよい AI は、M2Office だけとする。ほかの AI に、仕事の情報を入れない。'
        : pick(c, 'ai', 'listed') ? `仕事に使ってよい AI は、M2Office と、${t(c, 'ai', 'names')}とする。ほかの AI を使いたいときは、先に責任者に認めてもらう。` : 'M2Office のほかの AI を仕事に使うときは、先に責任者に認めてもらう。',
      ...(onlyM2office(c) ? [] : ['責任者は、AI の会社が、入れたものを AI の学習に使わない契約や設定になっていることを確かめてから、認める。']),
      c.facts.aiMode === 'local-only' ? '会社の M2Office の AI は、会社が用意した機械で動く。AI に答えさせるために、中身を社外の AI の会社に送ることはない。'
        : '会社の M2Office は、社外の AI の会社のサービスを使う。責任者は、その会社が、入れたものを AI の学習に使わない契約になっていることを確かめる。',
    ],
    promise: (c) => [onlyM2office(c) ? '仕事に使ってよい AI は、M2Office だけです' : pick(c, 'ai', 'listed') ? `仕事に使ってよい AI は、M2Office と ${t(c, 'ai', 'names')} です` : 'M2Office のほかの AI を仕事に使うには、責任者の許しが要ります',
      '使う AI が、入れたものを学習に使わないかを、責任者が確かめます'],
  },
  {
    id: 'inf-ai-input', version: 1, doc: 'main', heading: 'AI に入れるもの', question: 'aiNever', obligation: false, sources: ['ppcAi', 'aiGuide'], law: `${LAW} 第18条・第27条`,
    text: (c) => [
      '個人の情報を AI に入れるのは、決めた使い道に要るときだけにし、要らないところは消してから入れる。',
      ...(never(c).length ? ['M2Office のほかの AI には、次のものを入れない。', ...numbered(never(c))] : []),
    ],
  },
  {
    id: 'inf-ai-use', version: 1, doc: 'main', heading: 'AI の答えの使い方', question: '', obligation: true, sources: ['aiGuide'], law: '',
    text: () => [
      'AI の答えには、間違いや、古いことが混ざる。使う前に、人が確かめる。社外に出すもの、お金、契約、体や安全に関わることは、特にていねいに確かめる。',
      'AI が作った文や絵を社外に出すときは、ほかの人の作品に似すぎていないかも確かめる。',
      '人の評価、採用、処分を、AI だけで決めない。AI の答えを参考にするときは、前もって本人に知らせ、人が判断し、聞かれたらわけを説明する。',
    ],
    promise: () => ['人の評価、採用、処分を、AI だけで決めません。参考にするときは、前もって知らせ、人が判断します'],
  },
  {
    id: 'inf-leak', version: 1, doc: 'main', heading: '漏れたかもしれないとき', question: '', obligation: true, sources: ['appi', 'appiRule', 'appiGuide'], law: `${LAW} 第26条`,
    text: (c) => [
      `個人の情報や会社の大切な情報を、無くした、間違って送った、盗まれた、見られたかもしれないと気づいたら、すぐに${officer(c)}に伝える。はっきりしないときも、自分の失敗でも、夜や休みの日でも、待たずに伝える。`,
      '記録やメールを消さない。自分だけで直そうとしない。',
      '会社は、伝えたことを理由に、不利な扱いをしない。',
      '責任者は、「情報が漏れたときの手順」のとおりに動く。会社は、法律で決められた場合に、個人情報保護委員会に報告し、本人に知らせる。',
    ],
    promise: () => ['情報が漏れたかもしれないと伝えたことを理由に、不利な扱いをしません'],
    lawPromise: () => ['個人の情報が漏れ、法律で決められた場合に当たるときは、国に報告し、本人に知らせます'],
  },
  {
    id: 'inf-notice', version: 1, doc: 'main', heading: '知らせることと、秘密を守ること', question: '', obligation: false, sources: ['appiGuide'], law: `${LAW} 第24条`,
    text: () => ['会社は、この決まりを、働くすべての人に知らせる。新しく入った人には、入ったときに教える。', '仕事で知った個人の情報と、社外に出していないことは、辞めた後も、人に話さず、使わない。'],
  },
  // ── 貼り出す 1 枚 ──
  {
    id: 'inf-poster', version: 1, doc: 'poster', heading: '', question: 'ai', obligation: false, sources: ['ppcAi', 'aiGuide'], law: '',
    text: (c) => [
      ...(onlyM2office(c) ? ['・仕事に使ってよい AI は、M2Office だけ'] : pick(c, 'ai', 'listed') ? [`・仕事に使ってよい AI は、M2Office と ${t(c, 'ai', 'names')}。ほかは、先に${officer(c)}に聞く`] : settled(c, 'ai') ? [`・M2Office のほかの AI は、使う前に${officer(c)}に聞く`] : []),
      ...(never(c).length ? [`・M2Office のほかの AI に入れない: ${never(c).join('、')}`] : []),
      '・AI の答えは、間違うことがある。使う前に、人が確かめる', '・人の評価や採用を、AI だけで決めない', `・入れてはいけないものを入れてしまったら、すぐ${officer(c)}に言う。早く言った人を責めない`, '・迷ったら、入れる前に聞く',
    ],
  },
  // ── 漏れたときの手順 ──
  {
    id: 'inf-leak-stop', version: 1, doc: 'leak', heading: 'まず止めて、伝える（気づいたらすぐ）', question: '', obligation: false, sources: ['appiGuide'], law: `${LAW} 第26条`,
    text: (c) => [
      `（1）${officer(c)}に伝える。いつ、何を、だれの分、何人分くらいかを、分かるだけでよい`,
      '（2）広がるのを止める。無くした機器は、遠くからロックするか中身を消す。間違って送った相手には、開かずに消すよう頼む。だれでも開けるリンクは閉じる',
      '（3）ウイルスかもしれない機器は、ネットワークから外し、電源は切らずに置く。パスワードを変えるときは、別の機器で行う',
      '（4）記録、メール、画面を消さない。気づいたことと、したことを、時刻と一緒に書く',
    ],
  },
  {
    id: 'inf-leak-report', version: 1, doc: 'leak', heading: '国に報告する（3〜5 日のうち）', question: '', obligation: false, sources: ['appi', 'appiRule', 'appiGuide'], law: `${LAW} 第26条、${LAW}施行規則 第7条・第8条`,
    text: (c) => [
      '次のどれかに当たるか、当たるかもしれないときは、個人情報保護委員会に報告する。1 人の分でも、（1）から（3）は報告が要る。',
      '（1）健康や病気のことなど、特に気を付ける情報が入っている', '（2）カードの番号のように、使われるとお金の害が出るおそれがある', '（3）盗まれた、ウイルスや不正な侵入を受けた、従業員が持ち出したなど、悪い目的で行われたかもしれない', '（4）1,000 人を超える',
      '初めの報告は、気づいてから 3〜5 日のうちに、分かっていることだけで出す。くわしい報告は、30 日のうち（（3）は 60 日のうち）に出す。どちらも、個人情報保護委員会のサイトの「漏えい等の対応」から出せる。',
      ...(pick(c, 'scale', 'entrusted') ? ['預かった情報のときは、頼んだ会社にすぐ知らせ、だれが報告するかを決める。'] : []),
      'マイナンバーが入っているときは、別の決まりと報告の先がある。同じサイトで確かめる。',
    ],
  },
  {
    id: 'inf-leak-tell', version: 1, doc: 'leak', heading: '本人に知らせる（報告が要るとき）', question: '', obligation: false, sources: ['appi', 'appiGuide'], law: `${LAW} 第26条`,
    text: () => ['報告が要るときは、本人にも、様子に合わせて、すぐに知らせる。何が起きたか、どの情報か、なぜか、これから起きるかもしれないこと、問い合わせ先を伝える。', '連絡先が分からない人には、サイトに載せるなど、本人が知ることのできるやり方をとる。', '報告が要らないときも、本人が身を守るのに役立つなら、知らせる。'],
  },
  {
    id: 'inf-leak-after', version: 1, doc: 'leak', heading: '繰り返さない', question: '', obligation: false, sources: ['appiGuide'], law: `${LAW} 第23条`,
    text: () => ['なぜ起きたかを、人を責めずに調べ、同じことが起きないように変える。変えたことを、働く人に知らせる。', '盗まれたときは警察に、カードの情報ならカードの会社にも伝える。', '迷うときの相談先: 個人情報保護委員会の「個人情報保護法相談ダイヤル」'],
  },
  // ── お客様に示す文 ──
  {
    id: 'inf-pv-use', version: 1, doc: 'privacy', heading: '使い道', question: 'purpose', obligation: false, sources: ['appi'], law: `${LAW} 第21条・第32条`,
    when: showsPrivacy,
    text: (c) => [`${c.company || '当社'}は、お預かりした個人情報を、次のことに使います。`, ...numbered(purposes(c)), 'ほかのことに使うときは、先にご本人の同意をいただきます。'],
  },
  {
    id: 'inf-pv-give', version: 1, doc: 'privacy', heading: 'ほかの会社や人に渡すこと', question: 'vendors', obligation: false, sources: ['appi'], law: `${LAW} 第25条・第27条`,
    when: showsPrivacy,
    text: (c) => [
      '法律で認められている場合のほかは、ご本人の同意をいただかずに、ほかの会社や人に渡しません。',
      ...(vendors(c).filter((v) => v !== VENDORS['payroll']).length ? [`${vendors(c).filter((v) => v !== VENDORS['payroll']).join('、')}を外の会社に頼むときは、その仕事に要る分だけを渡し、きちんと守るように求めます。`] : []),
    ],
  },
  {
    id: 'inf-pv-keep', version: 1, doc: 'privacy', heading: '守り方', question: 'places', obligation: false, sources: ['appi', 'appiGuide'], law: `${LAW} 第23条・第32条、${LAW}施行令 第10条`,
    when: showsPrivacy,
    text: (c) => [
      '個人情報の扱い方の決まりを作り、働く人に教えています。', ...(settled(c, 'officer') ? ['扱いの責任者を置き、漏れたかもしれないときの連絡のしかたを決めています。'] : []), '仕事に要る人だけが見られるようにしています。',
      ...(place(c, 'paper') ? ['紙の書類は、鍵のかかる所に置いています。'] : []), ...(place(c, 'pc') || place(c, 'phone') ? ['機器の画面をロックし、OS とソフトを最新にしています。'] : []),
      ...(heavy(c) ? ['扱った記録を残し、年に 1 回、点検しています。'] : []), ...(settled(c, 'disposal') ? ['要らなくなった情報は、元に戻せないようにして捨てています。'] : []),
    ],
  },
  {
    id: 'inf-pv-rights', version: 1, doc: 'privacy', heading: 'ご自分の情報について', question: '', obligation: false, sources: ['appi'], law: `${LAW} 第32条〜第35条`,
    when: showsPrivacy,
    text: () => ['ご自分の情報を見たい、直してほしい、使うのをやめてほしい、消してほしいというときは、下の窓口にお申し出ください。何のために使っているかも、お答えします。', 'ご本人かどうかを確かめたうえで、法律のとおりに、遅れずにお答えします。手数料はいただきません。'],
  },
  {
    id: 'inf-pv-contact', version: 1, doc: 'privacy', heading: 'お問い合わせと苦情の窓口', question: 'officer', obligation: false, sources: ['appi'], law: `${LAW} 第32条・第40条`,
    when: showsPrivacy,
    text: (c) => {
      const p = c.facts.profile;
      const rep = t(c, 'officer', 'representative');
      return [
        c.company || '当社', ...(p?.address ? [p.address] : []), ...(rep ? [`代表者: ${rep}`] : []), contactOf(c) ? `個人情報の窓口: ${contactOf(c)}` : '個人情報のことは、担当の者にお申し付けください。',
        // 住所と代表者は、求められたらすぐ答えるやり方でもよい（個人情報保護法 第32条第1項）
        ...(!p?.address || (p.corporation && !rep) ? [`${[...(!p?.address ? ['住所'] : []), ...(p?.corporation !== false && !rep ? ['代表者の名前'] : [])].join('と')}は、窓口でお答えします。`] : []),
      ];
    },
  },
];
