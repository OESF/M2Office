/**
 * @file マスター管理画面の「会社に知らせる文」（仕様書 第59.12.7節、ADR-0201）。「制度の見張り」の枠の中に出す。
 *
 * AI の下書きを、公式のページと見比べて直し、「知らせる」を押したものだけが会社に届く。
 * どの会社に出すかは会社の側のプログラムが決めるので、ここには会社の名前も数も出ない。
 */

import { useEffect, useState } from 'react';
import { LAW_AREA_LABELS, LAW_FACTS, lawBulletinUrgent, type LawArea, type LawBulletin, type LawBulletinText, type LawFact } from '@m2office/shared';
import { opsApi } from './ops-api.js';

/** 押したときの動き（失敗は枠の上に出る）。 */
type Act = (fn: () => Promise<string | null>, fallback: string) => Promise<void>;

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const AREAS = Object.entries(LAW_AREA_LABELS) as [LawArea, string][];
const FACTS = Object.entries(LAW_FACTS) as [LawFact, (typeof LAW_FACTS)[LawFact]][];
const textOf = ({ title, what, todo, from, to, boundaryOn, areas, facts }: LawBulletin): LawBulletinText => ({ title, what, todo, from, to, boundaryOn, areas, facts });
const Out = ({ url, children }: { url: string; children: React.ReactNode }) => <a href={url} target="_blank" rel="noreferrer">{children}</a>;

/**
 * 会社に知らせる文の一覧。案を先に、知らせたものはたたんで並べる。
 *
 * @param waits 会社の画面に出る、対応待ちの変更があるか（書き出すファイルに入る。第59.7.1節）
 * @param edit 直す・知らせることができるか（運営管理者）
 */
export function LawBulletins({ rows, waits, edit, act }: { rows: LawBulletin[]; waits: boolean; edit: boolean; act: Act }) {
  const day = today();
  const drafts = rows.filter((b) => b.state === 'draft').sort((a, b) => Number(lawBulletinUrgent(b, day)) - Number(lawBulletinUrgent(a, day)) || (a.from ?? '9').localeCompare(b.from ?? '9'));
  const sent = rows.filter((b) => b.state === 'sent' || b.state === 'withdrawn');
  const dropped = rows.filter((b) => b.state === 'dismissed');
  if (rows.length === 0 && !waits) return null;
  const save = async () => {
    const f = await opsApi.exportLawBulletins();
    const url = URL.createObjectURL(new Blob([f.text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = f.name; a.click();
    URL.revokeObjectURL(url);
    return null;
  };
  return (
    <>
      {drafts.length > 0 && <strong>会社に知らせる文 {drafts.length} 件</strong>}
      {drafts.map((b) => <Draft key={b.id} b={b} urgent={lawBulletinUrgent(b, day)} edit={edit} act={act} />)}
      {sent.length > 0 && (
        <details>
          <summary>会社に知らせたもの {sent.length} 件</summary>
          {sent.map((b) => <Sent key={b.id} b={b} edit={edit} act={act} />)}
        </details>
      )}
      {dropped.length > 0 && (
        <details>
          <summary>知らせないことにした文 {dropped.length} 件</summary>
          <ul>{dropped.map((b) => (
            <li key={b.id}>
              <Out url={b.source.url}>{b.title}</Out><span className="small muted">（{b.closedBy}・{when(b.closedAt)}）</span>
              {edit && <> <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.reopenLawBulletin(b.id); return null; }, '戻せませんでした')}>戻す</button></>}
            </li>
          ))}</ul>
        </details>
      )}
      {edit && (sent.length > 0 || waits) && <div className="row wrap"><button className="btn ghost small" onClick={() => void act(save, '書き出せませんでした')}>次のリリースに入れるファイルを書き出す</button></div>}
    </>
  );
}

/** 案 1 つ。直したら保存し、突き合わせの結果を見てから知らせる。 */
function Draft({ b, urgent, edit, act }: { b: LawBulletin; urgent: boolean; edit: boolean; act: Act }) {
  const [t, setT] = useState<LawBulletinText>(() => textOf(b));
  const [checked, setChecked] = useState(false);
  // 文が変わったら、見比べた印を外す
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setT(textOf(b)); setChecked(false); }, [b.id, b.updatedAt]);
  const dirty = JSON.stringify(t) !== JSON.stringify(textOf(b));
  const put = (p: Partial<LawBulletinText>) => setT((cur) => ({ ...cur, ...p }));
  const flip = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const day = (label: string, key: 'from' | 'to' | 'boundaryOn') => (
    <label className="small">{label} <input type="date" disabled={!edit} value={t[key] ?? ''} onChange={(e) => put({ [key]: e.target.value || null })} /></label>
  );
  return (
    <div className="law-change law-bulletin">
      {urgent && <div className="law-meta small"><span className="badge danger">急ぎ</span></div>}
      <div className="field"><label>題名</label><input aria-label="題名" value={t.title} disabled={!edit} onChange={(e) => put({ title: e.target.value })} /></div>
      <div className="field"><label>何が変わるか</label><textarea aria-label="何が変わるか" rows={4} value={t.what} disabled={!edit} onChange={(e) => put({ what: e.target.value })} /></div>
      <div className="field"><label>確かめてほしいこと</label><textarea aria-label="確かめてほしいこと" rows={3} value={t.todo} disabled={!edit} onChange={(e) => put({ todo: e.target.value })} /></div>
      <div className="row wrap">{day('いつから', 'from')}{day('いつまで', 'to')}{day('境の日', 'boundaryOn')}</div>
      <fieldset className="law-eyes small" disabled={!edit}>
        <legend>関わるところ</legend>
        {AREAS.map(([id, label]) => <label key={id} className="check"><input type="checkbox" checked={t.areas.includes(id)} onChange={() => put({ areas: flip(t.areas, id) })} /> {label}</label>)}
      </fieldset>
      <fieldset className="law-eyes small" disabled={!edit}>
        <legend>会社ごとに数えて添えるもの</legend>
        {FACTS.map(([id, f]) => <label key={id} className="check"><input type="checkbox" checked={t.facts.includes(id)} onChange={() => put({ facts: flip(t.facts, id) })} /> {f.label}</label>)}
      </fieldset>
      {b.ours && <p className="small">M2Office では: {b.ours}</p>}
      {b.source.quote && <blockquote className="small">{b.source.quote}</blockquote>}
      {!dirty && b.unverified.length > 0 && <p className="small"><span className="badge warn">元の文で確かめられなかったところ</span> {b.unverified.join('・')}</p>}
      <p className="small"><Out url={b.source.url}>公式のページを開く（{b.source.title}）</Out></p>
      {edit && dirty && (
        <div className="row wrap">
          <button className="btn small" onClick={() => void act(async () => { await opsApi.saveLawBulletin(b.id, b.updatedAt, t); return null; }, '保存できませんでした')}>保存</button>
          <button className="btn ghost small" onClick={() => setT(textOf(b))}>キャンセル</button>
        </div>
      )}
      {edit && !dirty && (
        <div className="row wrap">
          <label className="check small"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> 公式のページを開いて、文と日付を見比べました</label>
          <button className="btn small" disabled={!checked} onClick={() => void act(async () => {
            await opsApi.sendLawBulletin(b.id, b.updatedAt);
            return urgent ? '知らせました。関わる会社に、まもなく届きます（夜中と早朝は、朝 9 時を過ぎてから）' : '知らせました。関わる会社に、次のまとめ（毎月の最初の月曜）で届きます';
          }, '知らせられませんでした')}>知らせる</button>
          <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.dismissLawBulletin(b.id); return null; }, '変えられませんでした')}>知らせない</button>
        </div>
      )}
    </div>
  );
}

/** 知らせたもの 1 つ。 */
function Sent({ b, edit, act }: { b: LawBulletin; edit: boolean; act: Act }) {
  const [why, setWhy] = useState<string | null>(null);
  return (
    <div className="law-change">
      <p><Out url={b.source.url}>{b.title}</Out> <span className={`badge ${b.state === 'sent' ? 'ok' : ''}`}>{b.state === 'sent' ? '知らせた' : '取り下げ'}</span></p>
      <p className="small">{b.what}</p>
      {b.todo && <p className="small">確かめてほしいこと: {b.todo}</p>}
      {b.ours && <p className="small">M2Office では: {b.ours}</p>}
      <p className="small muted">{b.sentBy}が {when(b.sentAt)} に知らせました{b.state === 'withdrawn' && `・${b.closedBy}が ${when(b.closedAt)} に取り下げました（${b.note}）`}</p>
      {edit && b.state === 'sent' && (why === null ? (
        <div className="row wrap"><button className="btn ghost small" onClick={() => setWhy('')}>取り下げる</button></div>
      ) : (
        <div className="row wrap">
          <input value={why} placeholder="取り下げるわけ（会社に届きます）" aria-label="取り下げるわけ" onChange={(e) => setWhy(e.target.value)} />
          <button className="btn danger small" disabled={!why.trim()} onClick={() => void act(async () => { await opsApi.withdrawLawBulletin(b.id, why); return '取り下げました。もう届いた会社には、取り消しを知らせます'; }, '取り下げられませんでした')}>取り下げる</button>
          <button className="btn ghost small" onClick={() => setWhy(null)}>キャンセル</button>
        </div>
      ))}
    </div>
  );
}
