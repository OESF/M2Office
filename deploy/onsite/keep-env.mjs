/**
 * @file 設定のファイル（m2office.env）に手で足した行を、ひな形から作り直した新しいファイルに写す（仕様書 第8.6.1節・第20.4.6節）。
 *
 * 2 つの形（deploy/onsite・deploy/vps）の setup.sh から呼ぶ。setup.sh はファイルをひな形から作り直すので、尋ねない設定
 * （コミュニティの目録・地図の位置を引く道具・前の鍵など）は、写さないと走らせ直すたびに消える。
 * 前の鍵（M2OFFICE_SECRET_KEY_OLD）が消えると、まだ入れ替えていない預かった鍵を開けなくなる。
 *
 * 使い方: node keep-env.mjs <前のファイル> <新しいファイル>
 *
 * 新しいファイルにある名前は写さない（ひな形と答えが正）。写した行の名前だけを 1 行で出す（値は秘密のことがあるので出さない）。
 */

import { appendFileSync, readFileSync } from 'node:fs';

/** 前のひな形にあり、今は使わない名前。手で足したものではないので写さない（ローカルの形の、取り下げた遠隔の保守）。 */
const RETIRED = new Set(['M2O_HEARTBEAT_URL', 'M2O_HEARTBEAT_TOKEN', 'M2O_MACHINE_ID']);

const [, , before, after] = process.argv;
if (!before || !after) {
  console.error('使い方: node keep-env.mjs <前のファイル> <新しいファイル>');
  process.exit(2);
}

/** 効いている行を名前ごとに読む。同じ名前が 2 つあれば後の行（読む側も後の行を使う）。 */
const read = (file) => {
  const rows = new Map();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (m) rows.set(m[1], line);
  }
  return rows;
};

const now = read(after);
// _SAVED は、setup.sh が次のために自分で書く控え。書かなかったものは、要らなくなったもの
const kept = [...read(before)].filter(([name]) => !now.has(name) && !RETIRED.has(name) && !name.endsWith('_SAVED'));
if (kept.length) {
  appendFileSync(after, `\n# 手で足した行（setup.sh を走らせ直しても残る。要らなくなったら行を消す）\n${kept.map(([, line]) => line).join('\n')}\n`);
  console.log(kept.map(([name]) => name).join('・'));
}
