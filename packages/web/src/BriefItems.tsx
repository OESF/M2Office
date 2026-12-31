/**
 * @file ブリーフに載せる項目を選ぶ欄（仕様書 第6.5.3.1節・第9.5.5.1.1節、ADR-0214）。
 *
 * 個人設定では朝と週次を並べて、ブリーフの画面ではそのブリーフの分だけを出す。押したらすぐ保存し、次のブリーフから変わる。
 */

import { useEffect, useRef, useState } from 'react';
import { BRIEF_SECTIONS, WEEKLY_SECTIONS, type BriefNeed, type BriefSettings } from '@m2office/shared';
import { api, describeError, type Me } from './api.js';

/** その業務を、本人が使えるか。使えない業務の項目は並べない。 */
function canUse(me: Me, need: BriefNeed | undefined): boolean {
  if (!need) return true;
  // 帳簿を見るだけの人には、税の期限を伝えない（第58.23.4節）
  if (need === 'accounting') return !!me.accounting && (me.accounting.officer || me.accounting.form === 'sole');
  // 会社の数字は、担当が帳簿を見ることを許した人にも伝える（第9.5.5.1.6節）
  if (need === 'books') return !!me.accounting && (me.accounting.officer || me.accounting.viewer);
  return me[need] === true;
}

/**
 * ブリーフの設定を、押した順に 1 つずつ保存する。
 *
 * @param onChange 画面の値を変える。保存を待たずに呼び、失敗したら元に戻す
 * @remarks 続けて押したときに、前の変更を古い値で上書きしないよう、いちばん新しい値を手元に持つ
 */
export function useBriefSave(brief: BriefSettings, onChange: (b: BriefSettings) => void) {
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const latest = useRef(brief);
  latest.current = brief;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const save = (change: (b: BriefSettings) => BriefSettings) => {
    const before = latest.current;
    const next = change(before);
    latest.current = next;
    onChange(next);
    setError(null);
    queue.current = queue.current.then(async () => {
      try {
        await api.saveMySettings('brief', next);
        setSaved(true);
      } catch (e) {
        setSaved(false);
        setError(describeError(e, '保存できませんでした'));
        // 続けて押した分があれば、そちらの保存がこの変更も含むので、画面を戻さない
        if (latest.current !== next) return;
        latest.current = before;
        onChange(before);
      }
    });
  };
  return { save, error, saved };
}

/** 付け外しした後の、外した項目。 */
const toggled = <T extends string>(omit: readonly T[], id: T, on: boolean): T[] => (on ? omit.filter((x) => x !== id) : [...new Set([...omit, id])]);

/**
 * 載せる項目の一覧。印の付いたものを載せる。
 *
 * @param only 朝か週次の片方だけを出すとき。省くと両方を表に並べる
 * @param save `useBriefSave` の保存
 */
export function BriefItems({ brief, me, only, save }: {
  brief: BriefSettings; me: Me; only?: 'morning' | 'weekly'; save: ReturnType<typeof useBriefSave>['save'];
}) {
  const weeklyOmit = brief.weeklyOmit ?? [];
  // 使えない業務の項目でも、外してあれば戻せるように出す
  const morning = BRIEF_SECTIONS.filter((s) => canUse(me, s.needs) || brief.omit.includes(s.id));
  const weekly = WEEKLY_SECTIONS.filter((s) => canUse(me, s.needs) || weeklyOmit.includes(s.id));
  const morningBox = (s: (typeof morning)[number]) => (
    <input type="checkbox" checked={!brief.omit.includes(s.id)} aria-label={`朝のブリーフに「${s.label}」を載せる`}
      onChange={(e) => { const on = e.target.checked; save((b) => ({ ...b, omit: toggled(b.omit, s.id, on) })); }} />
  );
  const weeklyBox = (s: (typeof weekly)[number]) => (
    <input type="checkbox" checked={!weeklyOmit.includes(s.id)} aria-label={`週次ブリーフに「${s.label}」を載せる`}
      onChange={(e) => { const on = e.target.checked; save((b) => ({ ...b, weeklyOmit: toggled(b.weeklyOmit ?? [], s.id, on) })); }} />
  );
  if (only) {
    return (
      <div className="brief-items">
        {only === 'morning'
          ? morning.map((s) => <label key={s.id}>{morningBox(s)}{s.label}</label>)
          : weekly.map((s) => <label key={s.id}>{weeklyBox(s)}{s.label}</label>)}
      </div>
    );
  }
  const rows = [
    ...morning.map((s) => ({ id: s.id as string, label: s.label })),
    ...weekly.filter((s) => !morning.some((m) => m.id === s.id)).map((s) => ({ id: s.id as string, label: s.label })),
  ];
  return (
    <table className="brief-items-table">
      <thead><tr><th scope="col">載せる項目</th><th scope="col">朝</th><th scope="col">週次</th></tr></thead>
      <tbody>
        {rows.map((r) => {
          const m = morning.find((s) => s.id === r.id);
          const w = weekly.find((s) => s.id === r.id);
          return <tr key={r.id}><th scope="row">{r.label}</th><td>{m ? morningBox(m) : null}</td><td>{w ? weeklyBox(w) : null}</td></tr>;
        })}
      </tbody>
    </table>
  );
}

/**
 * ブリーフの画面の「項目を選ぶ」で開く欄。
 *
 * @param kind 開いているブリーフ
 * @param onClose 閉じる
 */
export function BriefItemsPanel({ me, kind, onClose }: { me: Me; kind: 'morning' | 'weekly'; onClose: () => void }) {
  const [brief, setBrief] = useState<BriefSettings | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => { api.mySettings().then((s) => setBrief(s.brief)).catch((e) => setFailed(describeError(e, '読み込めませんでした'))); }, []);
  return (
    <section className="card brief-items-panel" aria-label="載せる項目">
      <div className="brief-items-head">
        <h2>載せる項目</h2>
        <button className="btn ghost small" type="button" onClick={onClose}>閉じる</button>
      </div>
      {failed && <p className="error">{failed}</p>}
      {brief ? <PanelBody me={me} kind={kind} brief={brief} onChange={setBrief} /> : !failed && <p className="muted">読み込み中…</p>}
    </section>
  );
}

function PanelBody({ me, kind, brief, onChange }: { me: Me; kind: 'morning' | 'weekly'; brief: BriefSettings; onChange: (b: BriefSettings) => void }) {
  const { save, error, saved } = useBriefSave(brief, onChange);
  return (
    <>
      <BriefItems brief={brief} me={me} only={kind} save={save} />
      {error && <p className="error">{error}</p>}
      {saved && !error && <p className="muted small" role="status">保存しました。次のブリーフから変わります</p>}
    </>
  );
}
