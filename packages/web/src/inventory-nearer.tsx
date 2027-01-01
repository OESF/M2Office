/**
 * @file 「数を直す」（仕様書 第29.25.2節）。先に使うはずのロットが、帳簿には残っているのに棚に無いとき、その場で数を合わせる。
 *
 * 出庫の結果の横に出す。スマホの出庫と、パソコンの品目の詳細で使う。
 */

import { useState } from 'react';
import { api, describeError, type InventoryNearerLot } from './api.js';

/**
 * 残っているロットの数を、いまの数に直す（調整として記録する）。
 *
 * @param onDone 直したあとに、結果の文で呼ぶ
 */
export function NearerFix({ itemId, unit, nearer, onDone }: { itemId: string; unit: string; nearer: InventoryNearerLot; onDone: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(nearer.qty));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = Number(value);
  const valid = value.trim() !== '' && Number.isFinite(count) && count >= 0;

  const save = async () => {
    if (!valid) return;
    if (count === nearer.qty) { setOpen(false); return; }
    setBusy(true);
    try {
      await api.inventory.move({
        kind: 'adjust', itemId, qty: Math.round((count - nearer.qty) * 1000) / 1000, unit: 'unit', locationId: nearer.locationId, lot: nearer.lot, reason: '数え直し',
      });
      onDone(`ロット ${nearer.lot} の数を ${count} ${unit} に直しました`);
    } catch (e) {
      setError(describeError(e, '直せませんでした'));
      setBusy(false);
    }
  };

  if (!open) return <button type="button" className="link nearer-link" onClick={() => setOpen(true)}>数を直す</button>;
  return (
    <span className="nearer-fix">
      <span>ロット {nearer.lot} の残り</span>
      <input type="number" inputMode="decimal" min={0} value={value} autoFocus aria-label={`ロット ${nearer.lot} の残りの数`}
        onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void save(); }} />
      <span>{unit}</span>
      <button type="button" className="link nearer-link" disabled={busy || !valid} onClick={() => void save()}>保存</button>
      <button type="button" className="link nearer-link" onClick={() => setOpen(false)}>キャンセル</button>
      {error && <span className="error">{error}</span>}
    </span>
  );
}
