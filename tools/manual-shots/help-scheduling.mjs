/**
 * @file ヘルプの記事「日程調整の使い方」（docs/help/start-scheduling.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社の予定だけを渡して撮る。API・データベース・AI には届かない。使い方は help-mail.mjs と同じ。
 */

import { AG03_SCHEDULING as DEF } from '../../packages/core/src/agents/index.ts';
import { SCHEDULING_CONFIRM as CONFIRM } from '../../packages/core/src/agents/scheduling-confirm.ts';
import { approvalOf, json, marks, takeHelpShots } from './help.mjs';
import { mount } from './shots.mjs';

// ---- 架空のデータ ----------------------------------------------------------------------------------

const SUZUKI = 'suzuki@mihon-shoji.example';
const YAMAMOTO = 'yamamoto@kobo.example';
const TITLE = '新しい看板の打ち合わせ';
const SLOTS = ['1/12（火）14:00〜15:00', '1/13（水）10:00〜11:00', '1/14（木）15:00〜16:00'];
const LIST = SLOTS.map((s, i) => `${i + 1}. ${s}`).join('\n');

const BODY = `山本様\n\nお世話になっております。見本商事の田中です。\n新しい看板の打ち合わせの日程をご相談させてください。\n次の 3 つのうち、ご都合のよい日時をお知らせいただけますか。\n\n${LIST}`;

const SEND = approvalOf({
  def: DEF, gate: 'gate-invite',
  texts: { propose: `田中さんと鈴木さんの空いている時間から、候補を 3 つ選びました。\n\n${LIST}\n\n**山本様へのメール**\n\n${BODY}` },
  calls: [{ name: 'schedule.send_candidates', args: { title: TITLE, attendees: [SUZUKI, YAMAMOTO], subject: '新しい看板の打ち合わせの日程のご相談', body: BODY }, shown: `宛先: ${YAMAMOTO}\n件名: 新しい看板の打ち合わせの日程のご相談\n候補: ${SLOTS.map((s, i) => `${i + 1}. ${s}`).join(' / ')}\n\n${BODY}`, notes: ['送ったあと、候補の時間をあなたのカレンダーに「仮押さえ」として入れ、相手の返事を 7 日待ちます'] }],
});
const INVITE = approvalOf({
  def: CONFIRM, gate: 'gate-invite', texts: { check: `山本様が **${SLOTS[1]}** を選びました。\n\n招く人: 鈴木 美咲さん、山本様（見本工房）` },
  calls: [{ name: 'schedule.invite', args: { requestId: 'sr-1' }, shown: `予定: ${TITLE}\n日時: ${SLOTS[1]}\n招く人: ${SUZUKI}、${YAMAMOTO}` }],
});

// ---- 撮る ------------------------------------------------------------------------------------------

const answer = ({ path, method }) => json({ error: `見本の答えがありません: ${method} ${path}` }, 404);
const FILE = '/src/components.tsx';
const row = (approval) => mount('承認の画面', FILE, 'ApprovalRow', '', { approval, busy: false, defaultOpen: true });

await takeHelpShots(answer, [
  ['scheduling-form', mount('日程調整', FILE, 'AgentForm', '', { agent: { id: DEF.id, name: DEF.name, inputs: DEF.inputs }, fill: { title: TITLE, attendees: `${SUZUKI}, ${YAMAMOTO}`, durationMin: '60', period: '1 月 12 日からの週' } }),
    [marks([['1', '#title'], ['2', '#attendees'], ['3', '#durationMin'], ['4', '#period'], ['5', '#room']])]],
  ['scheduling-approval', row(SEND), [marks([['1', '.reply h2, .reply h3', '判断するもの'], ['2', '.reply h2, .reply h3', '承認すると'], ['3', '.btn', '承認する']])]],
  ['scheduling-invite', row(INVITE), []],
]);
