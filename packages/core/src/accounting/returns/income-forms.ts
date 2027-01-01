/**
 * @file 所得税の確定申告のデータに入れる様式の形（仕様書 第61.11節、ADR-0203）。`etax.ts` の短い書き方で持つ。値は `income-xtx.ts` が作る。
 *
 * 版は、令和 8 年分の申告（手続 RKO0010 の 26.0.0）で使うもの。国税庁の仕様で 2026-12-24 に確かめた。
 * 様式の行より多いものは、同じ様式の次のページに続ける（`*一覧` で、ページごとに 1 件を渡す）。
 */

import { BLUE_PROPERTY_FORM, WHITE_PROPERTY_FORM } from './property-xtx.js';

/** 手続（令和 8 年分）。 */
export const INCOME_PROCEDURE = { procedure: 'RKO0010', version: '26.0.0', name: '所得税及び復興特別所得税申告' } as const;

const t5 = (n: number) => String(n).padStart(5, '0');
/** 番号が決まった間隔で進む欄に、名前を順に当てる。 */
const steps = (head: string, from: number, names: readonly string[], step = 10) => names.map((x, i) => `${head}${t5(from + step * i)}=${x}`).join(' ');
const nos = (list: string) => [...list].map((x) => `s:${x}`);

/** 申告書の第一表。`b:` は欄の番号、`h:` は区分など。事業・給与・年金のほかの収入（イ・ウ・エ・キ〜サ）は書かず、前の年の申告書を読むときだけに使う。 */
const FIRST = `KOA020-1(
  ABA00000(ABA00010=@NENBUN ABA00020=@SHINKOKU_KBN ABA00030=@ZEIMUSHO ABA00040=@TEISYUTSU_DAY
    ABA00050(ABA00060(ABA00080=@NOZEISHA_ZIP ABA00090=@NOZEISHA_ADR) ABA00100(ABA00110=h:nextYear ABA00120=@ICHIGATSUIPPI_ADR) ABA00125=@NOZEISHA_BANGO ABA00130=@NOZEISHA_NM_KN ABA00140=@NOZEISHA_NM
      ABA00160=@SHOKUGYO ABA00170=@NOZEISHA_YAGO ABA00200=@BIRTHDAY ABA00220=@NOZEISHA_TEL ABA00230(ABA00240=h:blue ABA00253=h:loss)))
  ABB00000(
    ABB00010(ABB00020(ABB00025=h:books ABB00030=b:ア ABB00040=b:イ) ABB00046=h:rentBooks ABB00050=b:ウ ABB00070=b:エ ABB00075=h:adjusted ABB00080=b:オ ABB00090(ABB00100=b:カ ABB00105=b:キ ABB00110=b:ク) ABB00120(ABB00130=b:ケ ABB00180=b:コ) ABB00230=b:サ)
    ABB00270(ABB00280(ABB00300=b:1) ABB00340=b:3 ABB00370=b:6 ABB01050(ABB01060=b:7 ABB01130=b:10) ABB00410=b:12)
    ABB00420(ABB00435=h:self ABB00440=b:28 ABB00450=b:13 ABB00460=b:14 ABB00470=b:15 ABB00480=b:16 ABB00490=b:29 ABB00495=h:single ABB00500=b:17 ABB00510=b:19 ABB00515=h:spouseSpecial ABB00520=b:21 ABB00540=b:23
      ABB00542(ABB00546=h:specificCount ABB00548=b:24) ABB00550=b:25 ABB00555=b:26 ABB00560=b:30)
    ABB00570(ABB00580=b:31 ABB00590=b:32 ABB00647=h:yearEnd ABB00650=b:35 ABB00660=b:36 ABB00670=b:42 ABB01010=b:44 ABB01020=b:45 ABB01030=b:46 ABB00710=b:49 ABB00720=b:50 ABB00730=b:51 ABB00740(ABB00750=b:52 ABB00760=b:53))
    ABB00770(ABB00775=b:56 ABB00780=b:57 ABB00790=b:58 ABB00800=b:59 ABB00810=b:60 ABB00830=b:62)
    ABB00940(ABB00950=@KANPU_KINYUKIKAN)))`;

/** 申告書の第二表。 */
const SECOND = `KOA020-2*second(
  ABC00000(ABC00010=@NENBUN ABC00015=@SHINKOKU_KBN ABC00020(ABC00040=@NOZEISHA_ADR ABC00050=@NOZEISHA_YAGO ABC00060=@NOZEISHA_NM_KN ABC00070=@NOZEISHA_NM))
  ABD00000(ABD00010*.incomes(ABD00020=.kind ABD00025=.item ABD00030=.address ABD00040=.name ABD00050=.pay ABD00060=.tax) ABD00062(ABD00064=.restName ABD00066=.restTax) ABD00070=.withheld)
  ABE00000(ABE00010*.workers(ABE00020=.name ABE00025=.number ABE00030=.birth ABE00040=.relation ABE00060=.months ABE00070=.amount))
  ABF00000=.clause
  ABH00000(ABH00110(ABH00120*.social(ABH00130=.name ABH00140=.amount ABH00580=.own))
    ABH00210(ABH00215=.newGeneral ABH00217=.newGeneralOwn ABH00220=.oldGeneral ABH00222=.oldGeneralOwn ABH00225=.newPension ABH00227=.newPensionOwn ABH00230=.oldPension ABH00232=.oldPensionOwn ABH00235=.care ABH00237=.careOwn)
    ABH00240(ABH00250=.quake ABH00255=.quakeOwn ABH00260=.oldLong ABH00265=.oldLongOwn)
    ABH00270(ABH00280=.giftAddress ABH00290=.giftName ABH00300=.gifts)
    ABH00320(ABH00340(ABH00350=.widow ABH00360=.widowBy) ABH00365=.singleParent ABH00370(ABH00380=.student) ABH00610=.disabled ABH00620=.special))
  ABY00000(ABY00010(ABY00020=.spouse ABY00030=.spouseNumber ABY00040=.spouseBirth ABY00050(ABY00060=.spouseDisabled ABY00070=.spouseSpecial) ABY00110(ABY00120=.spouseSame ABY00130=.spouseApart))
    ABY00150*.relatives(ABY00160=.name ABY00170=.number ABY00180=.relation ABY00190=.birth ABY00200(ABY00210=.disabled ABY00220=.special) ABY00253=.specific ABY00260(ABY00270=.under16 ABY00280=.apart)))
  ABI00000(ABI00010=.resident ABI00020*.aparts(ABI00030=.name ABI00040=.address) ABI00080(ABI00230(ABI00240=.furusato ABI00250=.relief) ABI00260(ABI00270=.prefecture ABI00280=.city))
    ABI00110(ABI00150=.rentBefore ABI00170=.rentDeduction ABI00190*.moves(ABI00200=.kind ABI00210=.on ABI00220=.office))))`;

/** 申告書の第四表（一）と（二）。赤字の年と、繰り越した赤字で所得が残らない年だけに書く。事業のほかの赤字の欄は使わない。 */
const FOURTH = `KOA020-4*fourth(
  ABM00000(ABM00010=@NENBUN ABM00020=@SHINKOKU_KBN ABM00030(ABM00040(ABM00060=@NOZEISHA_ADR) ABM00070=@NOZEISHA_NM_KN ABM00080=@NOZEISHA_NM))
  ABN00000(ABN00010(ABN00020(ABN00030=.ordinary))
    ABN00780(ABN00790(ABN00800(ABN00810=.ordinary)) ABN00910(ABN00920(ABN00930=.ordinary)) ABN01050(ABN01060(ABN01070=.ordinary)) ABN01210(ABN01220(ABN01230=.ordinary)) ABN01370(ABN01380(ABN01390=.ordinary)) ABN01520=.total)))
KOA020-5*fourth(ABO00000(ABO00010=@NENBUN ABO00020=@SHINKOKU_KBN)
  ABP00000(ABP00010(ABP00020=.blueLoss)
    ABP00310(ABP00320=.year3 ABP00330(ABP00340=.blue3) ABP00360=.year2 ABP00370(ABP00380=.blue2) ABP00400=.year1 ABP00410(ABP00420=.blue1)
      ABP00460(ABP00470(ABP00480(ABP00490(ABP00500=.loss3))) ABP00590(ABP00600(ABP00610(ABP00620=.loss2))) ABP00710(ABP00720(ABP00730(ABP00740=.loss1))))
      ABP00830(ABP00840(ABP00850(ABP00860(ABP00870=.used3))) ABP00960(ABP00970(ABP00980(ABP00990=.used2))) ABP01080(ABP01090(ABP01100(ABP01110=.used1))))
      ABP01200(ABP01210(ABP01220(ABP01230(ABP01240=.next2))) ABP01330(ABP01340(ABP01350(ABP01360=.next1))) ABP01445=.after))))`;

const APPLICATION = `KOA020/24.0(${FIRST} ${SECOND} ${FOURTH})`;

/** 住宅借入金等特別控除額の計算明細書の、控除額を書く欄の入れ物（二面。住み始めた年と家の種類ごとに 1 つ）。 */
const HOUSING_BOXES: [string, [string, string][]][] = [
  ['HAQ00000', [['HAQ00330', 'HAQ00340'], ['HAQ00343', 'HAQ00346'], ['HAQ00350', 'HAQ00360'], ['HAQ00370', 'HAQ00380'], ['HAQ00290', 'HAQ00300'], ['HAQ00310', 'HAQ00320']]],
  ['HAS00000', [['HAS00120', 'HAS00130'], ['HAS00133', 'HAS00136'], ['HAS00140', 'HAS00150'], ['HAS00180', 'HAS00190'], ['HAS00160', 'HAS00170'], ['HAS00080', 'HAS00090'], ['HAS00100', 'HAS00110']]],
  ['HAS10000', [['HAS10003', 'HAS10006'], ['HAS10010', 'HAS10020'], ['HAS10050', 'HAS10060'], ['HAS10030', 'HAS10040']]],
  ['HAS20000', [['HAS20003', 'HAS20006'], ['HAS20010', 'HAS20020'], ['HAS20090', 'HAS20100'], ['HAS20030', 'HAS20040']]],
];
const loan = (group: string, from: number, name: string) => `${group}(${steps('HAG', from, ['Balance', 'Duty', 'Mine', 'Lower', 'Living', 'Amount'].map((x) => `.${name}${x}`))})`;
/** 住宅借入金等特別控除額の計算明細書。 */
const HOUSING = `KOB130*housing/22.0(
  KOB130-1(HAA00000=@NENBUN HAB00000(HAB00010(HAB00020=@NOZEISHA_ZIP HAB00030=@NOZEISHA_ADR HAB00040=@NOZEISHA_TEL) HAB00050=@NOZEISHA_NM_KN HAB00060=@NOZEISHA_NM)
    HAC00000(HAC00010=.kana1 HAC00020=.owner1 HAC00030=.kana2 HAC00040=.owner2)
    HAD00000(HAD00010(HAD00020=.movedIn HAD00110(HAD00115=.deal HAD00130=.contractedOn) HAD00023=.price HAD00027=.subsidy HAD00030=.net HAD00040=.area HAD00050=.living)
      HAD00060(HAD00070=.landMovedIn HAD00073=.landPrice HAD00077=.landSubsidy HAD00080=.landNet HAD00090=.landArea HAD00100=.landLiving))
    HAE20000(HAE20010(HAE20013=.taxNone HAE20016=.taxEight HAE20019=.taxTen))
    HAF00000(HAF00010(HAF00020(HAF00030=.top HAF00040=.bottom) HAF00043=.mine HAF00047=.gift HAF00050=.own) HAF00060(HAF00070(HAF00080=.landTop HAF00090=.landBottom) HAF00093=.landMine HAF00097=.landGift HAF00100=.landOwn) HAF00110(HAF00113=.allMine HAF00117=.allGift HAF00120=.allOwn))
    HAG00000(HAG00005=.direct ${loan('HAG00010', 20, 'house')} ${loan('HAG00080', 90, 'land')} ${loan('HAG00150', 160, 'both')} HAG00355=.balance)
    HAM00000(HAM00015=.no HAM00020=.amount))
  KOB130-2(HAN00000=@NENBUN HAO00000=@NOZEISHA_NM HAP00000(HAP00010=.balance) ${HOUSING_BOXES.map(([g, l]) => `${g}(${l.map(([p, x]) => `${p}(${x}=.${x})`).join(' ')})`).join(' ')}))`;

/** 住宅ローンの年末の残高の証明書に書いてあること（1 枚ずつ）。中身を送れば、証明書を付けなくてよい。 */
const LOANS = `KOE080*loans/3.0(IHA00000=@NENBUN IHB00000=@NOZEISHA_NM IHD00000(IHD00010=.house IHD00020=.land IHD00030=.both) IHE00000(IHE00010=.balance IHE00020(IHE00030=.borrowedOn IHE00040=.original))
  IHF00000(IHF00010=.from IHF00020=.to IHF00030(IHF00040=.years IHF00050=.months)) IHG00000=.certifiedOn IHH00000=.address IHI00000=.lender)`;

/** 政党等寄附金・認定 NPO 法人等寄附金・公益社団法人等寄附金の特別控除額の計算明細書（3 件ずつ）。 */
const PARTY = `KOB200*party/18.0(BTA00000=@NENBUN BTB00000(BTB00005=@NOZEISHA_ADR BTB00010=@NOZEISHA_NM)
  BTC00000(BTC00010(BTC00020=.own BTC00030=.other BTC00040=.both) BTC00050=.income BTC00060=.limit BTC00070*.gifts(BTC00080=.name BTC00090=.on BTC00100=.amount))
  BTD00000(BTD00010=.room BTD00020=.usable BTD00030=.floor BTD00040=.before BTD00045=@NENBUN BTD00050=.tax BTD00060=.quarter BTD00070=.credit))`;
const credit = (form: string, h: string, [d, e]: [string, string], tail: string) => `${form}(${h}A00000=@NENBUN ${h}B00000=@NOZEISHA_NM ${h}B00010=@NOZEISHA_ADR
  ${d}00000(${d}00010(${d}00020=.own ${d}00030=.other ${d}00040=.both) ${d}00050=.income ${d}00060=.limit ${d}00070*.gifts(${d}00080=.name ${d}00090=.on ${d}00100=.amount))
  ${e}00000(${e}00010=.room ${e}00020=.usable ${e}00030=.floor ${e}00040=.before ${e}00050=@NENBUN ${e}00060=.tax ${e}00070=.quarter ${tail}))`;
const NPO = credit('KOB920*npo/10.0', 'IP', ['IPD', 'IPE'], 'IPE00080=.rest IPE00090=.credit');
const PUBLIC = credit('KOB930*public/11.0', 'IQ', ['IQD', 'IQE'], 'IQE00080=.credit');

/** 決算書の頭（青色と白色で、タグの頭の 3 文字だけが違う）。 */
const filer = (p: string) => `${p}00000(${p}00010=s:address ${p}00020(${p}00030=@NOZEISHA_NM_KN ${p}00040=@NOZEISHA_NM) ${p}00050=s:place ${p}00060(${p}00080=s:phone) ${p}00090=@SHOKUGYO ${p}00100=@NOZEISHA_YAGO)`;

/** 青色申告決算書（一般用）。`s:` は決算書の欄の番号。 */
export const BLUE_FORM = `KOA210/12.0(
  KOA210-1(AMA00000=@NENBUN ${filer('AMB')} AME00000=@TEISYUTSU_DAY
    AMF00000(AMF00010(AMF00020(AMF00030=s:from AMF00040=s:to)
      AMF00090(AMF00100=s:① AMF00110(${steps('AMF', 120, nos('②③④⑤⑥'))}) AMF00170=s:⑦
        AMF00180(${steps('AMF', 190, nos('⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔'))} AMF00355*free(AMF00060=.name AMF00360=.amount) AMF00370=s:㉛ AMF00380=s:㉜) AMF00390=s:㉝
        AMF00400(AMF00410(AMF00440=s:㊲) AMF00450(AMF00460=s:㊳ AMF00490=s:㊷)) AMF00500=s:㊸ AMF00510=s:㊹ AMF00530=s:㊺))))
  KOA210-2*blue2(
    AMF00580(${Array.from({ length: 12 }, (_, m) => `AMF${t5(590 + 30 * m)}(AMF${t5(600 + 30 * m)}=.sales${m + 1} AMF${t5(610 + 30 * m)}=.purchase${m + 1})`).join(' ')} AMF00950=.home AMF00960=.misc AMF00970(AMF00980=.sales AMF00990=.purchase))
    AMF01070(AMF01170(AMF01200(AMF01210=.salary AMF01220=.bonus AMF01230=.wages) AMF01240=.wageTax) AMF01250(AMF01270(AMF01280=.salary AMF01290=.bonus AMF01300=.wages) AMF01310=.wageTax))
    AMF01320(AMF01330*.family(AMF01340=.name AMF01350=.relation AMF01360=.age AMF01370=.months AMF01380(AMF01410=.total)) AMF01421(AMF01422=.familyRest AMF01423=.familyRestMonths AMF01424(AMF01427=.familyRestTotal)) AMF01430(AMF01440=.familyMonths AMF01450(AMF01480=.familyTotal)))
    AMF02120*.rents(AMF02130(AMF02140=.address AMF02150=.name) AMF02160=.item AMF02170(AMF02200=.rent) AMF02210=.necessary)
    AMF01500(AMF01510=.rentBefore AMF01520=.before AMF01530(AMF01540=.rent65 AMF01550=.deduction65) AMF01560(AMF01570=.rent10 AMF01580=.deduction10)))
  KOA210-3*blue3(AMK00000=@NENBUN AML00000(AML00010=@NOZEISHA_NM_KN AML00020=@NOZEISHA_NM)
    AMF02220(AMF02230*.salesTo(AMF02240=.name AMF02250=.address AMF02260(AMF02270=.number) AMF02290=.amount) AMF02300=.salesOther AMF02310=.salesTotal)
    AMF02320(AMF02330*.buyFrom(AMF02340=.name AMF02350=.address AMF02360(AMF02370=.number) AMF02390=.amount) AMF02400=.buyOther AMF02410=.buyTotal)
    AMF01590(AMF01600*.assets(AMF01610=.name AMF01630=.acquired AMF01640=.cost AMF01650=.base AMF01660=.method AMF01670=.life AMF01680(AMF01690=.rate) AMF01720=.months AMF01730=.normal AMF01740=.extra AMF01750=.total AMF01760=.pct AMF01770=.necessary AMF01780=.left AMF01790=.note)
      AMF01791(AMF01792=.assetRest AMF01793=.restNormal AMF01795=.restTotal AMF01796=.restNecessary AMF01797=.restLeft) AMF01800(AMF01810=.normal AMF01830=.total AMF01840=.necessary AMF01850=.left))
    AMF01870*.interests(AMF01880(AMF01890=.address AMF01900=.name) AMF01920=.amount AMF01930=.necessary)
    AMF02040*.fees(AMF02050(AMF02060=.address AMF02070=.name) AMF02080=.amount AMF02090=.necessary AMF02100=.tax)
    AMF02110=.notes)
  KOA210-4(AMG00000(AMG00010=s:end
    AMG00020(AMG00025*moreAssets(AMG00030=.name AMG00220=.open AMG00420=.close) AMG00040(AMG00050=s:from ${steps('AMG', 60, Array.from({ length: 16 }, (_, n) => `s:ao${n}`))} AMG00230=s:aoSum)
      AMG00240(AMG00250=s:to ${steps('AMG', 260, Array.from({ length: 16 }, (_, n) => `s:ac${n}`))} AMG00430=s:draw AMG00440=s:acSum))
    AMG00450(AMG00460(AMG00465*moreDebts1(AMG00470=.name AMG00570=.open AMG00700=.close) AMG00475*moreDebts2(AMG00480=.name AMG00590=.open AMG00720=.close))
      AMG00490(AMG00500=s:from ${steps('AMG', 510, Array.from({ length: 6 }, (_, n) => `s:do${n}`))} AMG00580=s:allowOpen AMG00600=s:capitalOpen AMG00610=s:doSum)
      AMG00620(AMG00630=s:to ${steps('AMG', 640, Array.from({ length: 6 }, (_, n) => `s:dc${n}`))} AMG00710=s:allow AMG00730=s:loan AMG00740=s:capital AMG00750=s:before AMG00760=s:dcSum)))))`;

/** 収支内訳書（一般用）。 */
export const WHITE_FORM = `KOA110/13.0(
  KOA110-1*white1(AIA00000=@NENBUN ${filer('AIB').replaceAll('=s:', '=.')} AIE00000=@TEISYUTSU_DAY AIR00000=.business AIF00000(AIF00010=.from AIF00020=.to)
    AIG00000(AIG00020(AIG00030=.① AIG00040=.② AIG00050=.③ AIG00060=.④) AIG00070(${steps('AIG', 80, [...'⑤⑥⑦⑧⑨'].map((x) => `.${x}`))}) AIG00130=.⑩
      AIG00140(${steps('AIG', 150, [...'⑪⑫⑬⑭⑮⑯'].map((x) => `.${x}`))} AIG00210(${steps('AIG', 220, [...'㋑㋺㋩㋥㋭㋬㋣㋠㋷㋦㋸'].map((x) => `.${x}`))} AIG00325*.free(AIG00010=.name AIG00330=.amount) AIG00340=.㋹ AIG00350=.⑰) AIG00360=.⑱)
      AIG00370=.⑲ AIG00380=.⑳ AIG00400=.㉑)
    AIH00000(AIH00090(AIH00120=.salary AIH00130=.bonus AIH00140=.wages AIH00150=.wageTax) AIH00160(AIH00180=.salary AIH00190=.bonus AIH00200=.wages AIH00210=.wageTax))
    AII00000*.fees(AII00010(AII00020=.address AII00030=.name) AII00040=.amount AII00050=.necessary AII00060=.tax)
    AIJ00000(AIJ00010*.family(AIJ00020=.name AIJ00030=.age AIJ00040=.relation AIJ00050=.months) AIJ00052(AIJ00054=.familyRest AIJ00056=.familyRestMonths) AIJ00060=.familyMonths))
  KOA110-2*white2(
    AIK00000(AIK00010*.salesTo(AIK00020=.name AIK00030=.address AIK00070(AIK00080=.number) AIK00040=.amount) AIK00050=.salesOther AIK00060=.salesTotal)
    AIL00000(AIL00010*.buyFrom(AIL00020=.name AIL00030=.address AIL00070(AIL00080=.number) AIL00040=.amount) AIL00050=.buyOther AIL00060=.buyTotal)
    AIM00000(AIM00010*.assets(AIM00020=.name AIM00050=.acquired AIM00060=.cost AIM00070=.base AIM00080=.method AIM00090=.life AIM00100(AIM00110=.rate) AIM00140=.months AIM00150=.normal AIM00160=.extra AIM00170=.total AIM00180=.pct AIM00190=.necessary AIM00200=.left AIM00210=.note)
      AIM00211(AIM00212=.assetRest AIM00213=.restNormal AIM00215=.restTotal AIM00216=.restNecessary AIM00217=.restLeft) AIM00220(AIM00230=.normal AIM00250=.total AIM00260=.necessary AIM00270=.left))
    AIN00000*.rents(AIN00010(AIN00020=.address AIN00030=.name) AIN00040=.item AIN00050(AIN00080=.rent) AIN00090=.necessary)
    AIO00000*.interests(AIO00010(AIO00020=.address AIO00030=.name) AIO00050=.amount AIO00060=.necessary) AIP00000=.notes))`;

/** 医療費控除の明細書（16 行）と、その続き（25 行ずつ）。 */
const MEDICAL = `KOB560*medical/18.0(DHA00000=@NENBUN DHB00000(DHB00015=@NOZEISHA_ADR DHB00020=@NOZEISHA_NM) DHE00000(DHE00010=.listed DHE00020=.noticePaid DHE00030=.noticeCovered)
  DHC00000(DHC00010*.bills(DHC00020=.person DHC00050=.payee DHC00220(DHC00230=.care DHC00240=.drug DHC00250=.nursing DHC00260=.other) DHC00060(DHC00080=.paid) DHC00090=.covered)
    DHC00140(DHC00150(DHC00160(DHC00170=.restName DHC00180=.restPaid)) DHC00190(DHC00200=.restName DHC00210=.restCovered)) DHC00100(DHC00110(DHC00120=.billsPaid) DHC00130=.billsCovered) DHC00270(DHC00280=.paid DHC00290=.covered))
  DHD00000(DHD00010=.paid DHD00020=.covered DHD00030=.net DHD00040=.income DHD00050=.five DHD00060=.floor DHD00070=.deduction))
KOB565*medicalMore/18.0(KLA00000=@NENBUN KLD00000=@NOZEISHA_ADR KLB00000=@NOZEISHA_NM
  KLC00000(KLC00010*.bills(KLC00020=.person KLC00030=.payee KLC00040(KLC00050=.care KLC00060=.drug KLC00070=.nursing KLC00080=.other) KLC00090=.paid KLC00100=.covered) KLC00110(KLC00120=.billsPaid KLC00130=.billsCovered)))`;

/** セルフメディケーション税制の明細書（18 行）と、その続き（25 行ずつ）。 */
const SELF_MEDICATION = `KOB570*self/6.0(KMA00000=@NENBUN KMF00000=@NOZEISHA_ADR KMB00000=@NOZEISHA_NM KMC00000(KMC00010(KMC00020=.checkup KMC00030=.vaccine KMC00040=.workplace KMC00050=.specific KMC00060=.cancer) KMC00100=.effortBy)
  KMD00000(KMD00010*.bills(KMD00020=.payee KMD00030=.item KMD00040=.paid KMD00050=.covered) KMD00060(KMD00070(KMD00080(KMD00090=.restName KMD00100=.restPaid) KMD00110=.paid) KMD00120(KMD00130(KMD00140=.restName KMD00150=.restCovered) KMD00160=.covered)))
  KME00000(KME00010=.paid KME00020=.covered KME00030=.net KME00040=.deduction))
KOB575*selfMore/6.0(KNA00000=@NENBUN KND00000=@NOZEISHA_ADR KNB00000=@NOZEISHA_NM KNC00000(KNC00010*.bills(KNC00020=.payee KNC00030=.item KNC00040=.paid KNC00050=.covered) KNC00060(KNC00070=.billsPaid KNC00080=.billsCovered)))`;

/** 保険料の種類ごとの、会社の一覧・次のページの合計・合計。 */
const policies = (h: string, list: number, more: number, sum: number, name: string) => `${h}${t5(list)}*.${name}(${h}${t5(list + 10)}=.company ${h}${t5(list + 20)}=.amount) ${h}${t5(more)}(${h}${t5(more + 10)}=.${name}Rest ${h}${t5(more + 20)}=.${name}RestSum) ${h}${t5(sum)}=.${name}Sum`;
/** 社会保険料控除等の明細。 */
const INSURANCE = `KOE040*insurance/3.0(IDA00000=@NENBUN IDB00000=@NOZEISHA_NM IDC00000*.social(IDC00010=.name IDC00020=.amount) IDD00000(IDD00010=.socialRest IDD00020=.socialRestSum) IDE00000=.socialSum
  IDF00000(IDF00010=.mutual IDF00020=.ideco IDF00030=.disabled IDF00040=.smallSum)
  IDG00000(${policies('IDG', 150, 180, 210, 'newGeneral')} ${policies('IDG', 10, 40, 70, 'oldGeneral')} ${policies('IDG', 220, 250, 280, 'newPension')} ${policies('IDG', 80, 110, 140, 'oldPension')} ${policies('IDG', 290, 320, 350, 'care')})
  IDH00000(${policies('IDH', 10, 40, 70, 'quake')} ${policies('IDH', 80, 110, 140, 'oldLong')}))`;

/** 寄附金の明細（3 件ずつ）。 */
const GIFTS = 'KOE070*gifts/5.0(IGA00000=@NENBUN IGB00000=@NOZEISHA_NM IGC00000*.gifts(IGC00010=.on IGC00020=.address IGC00030=.name IGC00040=.amount) IGD00000(IGD00010=.rest IGD00020=.restSum) IGE00000(IGE00010=.sum))';

/** 前の年の申告のデータを読むときの様式（第61.22.4節）。青色と白色の決算書を、どちらも読めるようにする。 */
export const PRIOR_FORMS = [APPLICATION, BLUE_FORM, WHITE_FORM, HOUSING, PARTY, NPO, PUBLIC, INSURANCE, GIFTS, LOANS].join('\n');
/** 決算書の様式だけ（帳簿の担当が渡したとき）。 */
export const PRIOR_STATEMENT = [BLUE_FORM, WHITE_FORM].join('\n');
/**
 * 読める、いちばん古い版（令和 6 年分）。2027-01-01 に、国税庁のスキーマの版どうしを見比べ、ここで使う欄の場所と意味が変わっていないことを確かめた。
 * 紙の上の番号は年でずれるが、欄の記号は変わらない。
 */
export const PRIOR_OLDEST: Record<string, number> = { KOA020: 22, KOA210: 11, KOA110: 12, KOB130: 20, KOB200: 16, KOB920: 8, KOB930: 9, KOE040: 3, KOE070: 5, KOE080: 3 };

/**
 * 所得税の申告に入れる様式を、手続で決まった順に並べる。値の無い様式は書かれない。
 *
 * @param has 事業の決算書と、不動産用の決算書があるか（会社の情報を指す欄だけでも様式が書かれるので、無いものは並べない）
 */
export const incomeForms = (blue: boolean, has: { business: boolean; property: boolean }): string => [APPLICATION, ...(has.business ? [blue ? BLUE_FORM : WHITE_FORM] : []), ...(has.property ? [blue ? BLUE_PROPERTY_FORM : WHITE_PROPERTY_FORM] : []), HOUSING, PARTY, MEDICAL, SELF_MEDICATION, NPO, PUBLIC, INSURANCE, GIFTS, LOANS].join('\n');
