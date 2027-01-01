/**
 * @file 確定申告の「住宅ローン」（仕様書 第61.22.2節・第61.22.6節）。家・土地・ローンの答えの欄。2 年目からは、年末の残高だけが空く。
 */

import { useEffect, useState } from 'react';
import {
  BK_HOUSING_BLANK, BK_HOUSING_DEALS, BK_HOUSING_LOAN, BK_HOUSING_PART, BK_HOUSING_SCOPES, BK_HOUSING_TAXES, BK_HOUSING_TYPES, BK_INCOME_LIMITS, bkHousingAsksContract, bkHousingAsksTax, bkHousingAsksYoung,
  type BkHousingDeal, type BkHousingPart, type BkHousingScope, type BkHousingTax, type BkHousingType, type BkIncomeHousing,
} from '@m2office/shared';
import { Check, Day, Pick, Rows, Text, Yen } from './AccountingReturnParts.js';

/** 小数を書ける数の欄（広さなど）。入れている間の字を持つ。 */
function Num({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  const shown = value === 0 ? '' : String(value);
  const [text, setText] = useState(shown);
  const read = (s: string) => { const n = Number(s.normalize('NFKC').replace(/[,\s]/g, '')); return Number.isFinite(n) && n > 0 ? n : 0; };
  useEffect(() => setText((cur) => (read(cur) === value ? cur : shown)), [value, shown]);
  return <label>{label}<input inputMode="decimal" value={text} placeholder="0" onChange={(e) => { setText(e.target.value); onChange(read(e.target.value)); }} onBlur={() => setText(shown)} /></label>;
}

const Month = ({ label, value, onChange }: { label: string; value: string; onChange: (s: string) => void }) => <label>{label}<input type="month" value={value} placeholder="2023-05" onChange={(e) => onChange(e.target.value)} /></label>;

/** 家か土地の、代金と広さ。共有のときだけ、本人の持分を聞く。 */
function Part({ title, p, shared, set }: { title: string; p: BkHousingPart; shared: boolean; set: (x: Partial<BkHousingPart>) => void }) {
  return (
    <fieldset className="bk-options"><legend>{title}</legend>
      <div className="exp-grid">
        <Yen label="代金（円。補助金を引く前）" value={p.price} onChange={(price) => set({ price })} />
        <Yen label="受けた補助金（円）" value={p.subsidy} onChange={(subsidy) => set({ subsidy })} />
        <Yen label="贈与税の特例を受けた住宅資金（円）" value={p.gift} onChange={(gift) => set({ gift })} />
        <Num label="広さ（平方メートル）" value={p.area} onChange={(area) => set({ area })} />
        <Num label="そのうち住まいの広さ" value={p.living} onChange={(living) => set({ living })} />
        {shared && <Num label="あなたの持分（分子）" value={p.share[0]} onChange={(n) => set({ share: [n, p.share[1]] })} />}
        {shared && <Num label="あなたの持分（分母）" value={p.share[1]} onChange={(n) => set({ share: [p.share[0], n] })} />}
      </div>
    </fieldset>
  );
}

/** 住宅ローン控除の答え。 */
export function Housing({ h, year, set }: { h: BkIncomeHousing | null; year: number; set: (h: BkIncomeHousing | null) => void }) {
  const use = <Check label="住宅ローン控除を受ける（2 年目から）" value={!!h} onChange={(yes) => set(yes ? BK_HOUSING_BLANK : null)} />;
  if (!h) return use;
  const put = (p: Partial<BkIncomeHousing>) => set({ ...h, ...p });
  const shared = h.owners.length > 0;
  return (
    <>
      {use}
      <div className="exp-grid">
        <Day label="住み始めた日" value={h.movedIn} onChange={(s) => put({ movedIn: s || null })} />
        <Pick label="家の種類" value={h.type ?? ''} options={BK_HOUSING_TYPES} blank="選んでください" asIs onChange={(s) => put({ type: (s || null) as BkHousingType | null })} />
        <Pick label="家の買い方" value={h.deal ?? ''} options={BK_HOUSING_DEALS} blank="選んでください" asIs onChange={(s) => put({ deal: (s || null) as BkHousingDeal | null })} />
        {bkHousingAsksTax(h) && <Pick label="家の代金の消費税" value={h.tax ?? ''} options={BK_HOUSING_TAXES} blank="選んでください" asIs onChange={(s) => put({ tax: (s || null) as BkHousingTax | null })} />}
        {bkHousingAsksContract(h) && <Day label="契約の日" value={h.contractedOn} onChange={(s) => put({ contractedOn: s || null })} />}
      </div>
      {bkHousingAsksYoung(h) && <Check label="住み始めた年の年末に、夫婦のどちらかが 40 歳未満か、19 歳未満の子がいた" value={h.young} onChange={(young) => put({ young })} />}
      {(h.movedIn ?? '').startsWith('2021-') && <Check label="感染症の影響で住み始めるのが遅れ、控除の期間が 13 年になっている" value={h.delayed} onChange={(delayed) => put({ delayed })} />}
      <Part title="家" p={h.house} shared={shared} set={(p) => put({ house: { ...h.house, ...p } })} />
      <Check label="土地も一緒に買った" value={!!h.land} onChange={(yes) => put({ land: yes ? BK_HOUSING_PART : null })} />
      {h.land && <Part title="土地" p={h.land} shared={shared} set={(p) => put({ land: { ...h.land!, ...p } })} />}
      <Rows name="一緒に持っている人" rows={h.owners} max={BK_INCOME_LIMITS.owners} blank={() => ({ name: '', kana: '' })} onChange={(owners) => put(owners.length > 0 ? { owners } : { owners, house: { ...h.house, share: [1, 1] }, land: h.land && { ...h.land, share: [1, 1] } })}>
        {(r, one) => <><Text label="名前" value={r.name} max={30} onChange={(name) => one({ name })} /><Text label="フリガナ" value={r.kana} max={30} onChange={(kana) => one({ kana })} /></>}
      </Rows>
      <Rows name="ローン" rows={h.loans} max={BK_INCOME_LIMITS.loans} blank={() => BK_HOUSING_LOAN} onChange={(loans) => put({ loans })}>
        {(r, one) => (
          <>
            <Text label="借りた銀行" value={r.lender} max={30} onChange={(lender) => one({ lender })} />
            <Yen label={`${year} 年の年末の残高（円）`} value={r.balance ?? 0} onChange={(n) => one({ balance: n || null })} />
            <Pick label="買ったもの" value={r.scope} options={BK_HOUSING_SCOPES} asIs onChange={(s) => one({ scope: s as BkHousingScope })} />
            <Yen label="はじめに借りた額（円）" value={r.original} onChange={(original) => one({ original })} />
            <Day label="借りた日" value={r.borrowedOn} onChange={(s) => one({ borrowedOn: s || null })} />
            <Check label="残高の証明書が届かない（銀行が税務署に直接知らせる）" value={r.direct} onChange={(direct) => one({ direct })} />
            {!r.direct && <><Text label="銀行の所在地" value={r.address} max={60} wide onChange={(address) => one({ address })} /><Month label="返す期間の始まり" value={r.from} onChange={(from) => one({ from })} /><Month label="返す期間の終わり" value={r.to} onChange={(to) => one({ to })} /><Day label="残高の証明書の日付" value={r.certifiedOn} onChange={(s) => one({ certifiedOn: s || null })} /></>}
            <Check label="借り換えたローン" value={r.refinanced !== null} onChange={(yes) => one({ refinanced: yes ? 0 : null })} />
            {r.refinanced !== null && <Yen label="前のローンの、最後の残高（円）" value={r.refinanced} onChange={(refinanced) => one({ refinanced })} />}
          </>
        )}
      </Rows>
    </>
  );
}
