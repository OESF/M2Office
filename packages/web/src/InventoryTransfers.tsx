/**
 * @file 拠点の間の移動の案の欄（仕様書 第29.25.3節）。「発注の案」のタブの上に、渡す所と受け取る所の組ごとに出す。
 *
 * 受け取った側が「移した」を押すと、その組の分をまとめて移動として記録する（押すまで数は動かない）。数は直せて、その日のうちは取り消せる。
 * 案が無い会社（倉庫が 1 つ・移すものが無い）では何も出さない。説明文を常に出さない（原則 u11）。
 */

import { useCallback, useEffect, useState } from 'react';
import { api, describeError, type InventoryTransferGroup, type InventoryTransferPlan } from './api.js';
import { OutDoneLine, type OutDone } from './inventory-out.js';

const round = (n: number) => Math.round(n * 100) / 100;
const keyOf = (g: { from: string; to: string }) => JSON.stringify([g.from, g.to]);

/**
 * 移動の案。
 *
 * @param onOpenItem 品目の詳細を開く
 * @param onMoved 移動を記録した・取り消したとき（在庫の一覧を読み直す）
 */
export function TransferPlan({ onOpenItem, onMoved }: { onOpenItem: (id: string) => void; onMoved?: () => void }) {
  const [plan, setPlan] = useState<InventoryTransferPlan | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [done, setDone] = useState<OutDone | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.inventory.transfers().then((p) => { setPlan(p); setQty({}); }), []);
  useEffect(() => { load().catch((e) => setError(describeError(e, '移動の案を読み込めませんでした'))); }, [load]);

  const act = async (fn: () => Promise<void>, failed: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(describeError(e, failed));
    } finally {
      setBusy(false);
    }
  };
  const valueOf = (g: InventoryTransferGroup, itemId: string, n: number) => qty[`${keyOf(g)}:${itemId}`] ?? String(n);
  const record = (g: InventoryTransferGroup) => act(async () => {
    const lines = g.lines.map((l) => ({ itemId: l.itemId, qty: Number(valueOf(g, l.itemId, l.qty)) })).filter((l) => l.qty !== 0);
    const r = await api.inventory.recordTransfer({ from: g.from, to: g.to, lines, since: plan!.at });
    setDone({ text: `${g.from}から${g.to}へ ${lines.length} 品目を移しました`, moveId: r.moveId });
    onMoved?.();
  }, '記録できませんでした');
  const undo = () => act(async () => {
    await api.inventory.undo(done!.moveId!);
    setDone({ text: '取り消しました', moveId: null });
    onMoved?.();
  }, '取り消せませんでした');
  const skip = (g: { from: string; to: string }, on: boolean) => act(async () => { await api.inventory.skipTransfer(g.from, g.to, on); }, '変えられませんでした');

  if (!plan || (plan.groups.length === 0 && plan.skips.length === 0 && !done && !error)) return error ? <p className="error small">{error}</p> : null;
  return (
    <div className="transfer-plan">
      {done && <OutDoneLine done={done} onUndo={() => void undo()} />}
      {error && <p className="error small">{error}</p>}
      {plan.groups.map((g) => (
        <div key={keyOf(g)} className="order-group">
          <div className="order-head"><strong>{g.from} → {g.to}</strong></div>
          <table className="table">
            <tbody>
              {g.lines.map((l) => {
                const v = valueOf(g, l.itemId, l.qty);
                return (
                  <tr key={l.itemId}>
                    <td><button className="link" onClick={() => onOpenItem(l.itemId)}>{l.name}</button><div className="small muted">{l.reason}</div></td>
                    <td className="num order-qty">
                      <input type="number" min={0} className="num-input" value={v} onChange={(e) => setQty((m) => ({ ...m, [`${keyOf(g)}:${l.itemId}`]: e.target.value }))}
                        aria-label={`${l.name}の移す数`} /> {l.unit}
                      {l.packUnit && l.packSize ? <div className="small muted">{round(Number(v) / l.packSize)} {l.packUnit}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="transfer-actions">
            <button className="btn small" disabled={busy} onClick={() => void record(g)}>移した</button>
            <button className="btn small ghost" disabled={busy} onClick={() => void skip(g, true)}>この間では移さない</button>
          </div>
        </div>
      ))}
      {plan.skips.map((s) => (
        <p key={keyOf(s)} className="small muted transfer-actions">{s.from} → {s.to} は移さない <button className="btn small ghost" disabled={busy} onClick={() => void skip(s, false)}>戻す</button></p>
      ))}
    </div>
  );
}
