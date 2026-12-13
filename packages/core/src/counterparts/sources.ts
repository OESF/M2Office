/**
 * @file 知っている相手を集める元（仕様書 第53.5節）。会社の記録の置き場から、集めるのに要る形だけを読む。
 *
 * 使っていない業務の置き場は渡さなくてよい（その元からは集めない）。名刺は会社で共有のものだけを読む（「自分だけ」の名刺は使わない）。
 */

import type { ContactStore } from '../cards/store.js';
import type { ContractStore } from '../contracts/store.js';
import type { InquiryStore } from '../inquiries/store.js';
import type { SalesDocStore } from '../sales-docs/store.js';
import type { CounterpartSeed, CounterpartSources } from './counterparts.js';

/** 1 回に読む数の上限。 */
const READ_MAX = 5000;
/** 返事を見る問い合わせの数の上限（新しい順）。 */
const INQUIRY_MAX = 300;
/** 集める側として名刺を読むときの読み手（会社で共有の名刺だけを読むので、人には結ばない）。 */
const READER = 'system:counterparts';

/** 会社の記録の置き場から、知っている相手を集める元を作る。 */
export function counterpartSourcesFrom(stores: { contacts?: ContactStore; salesDocs?: SalesDocStore; inquiries?: InquiryStore; contracts?: ContractStore }): CounterpartSources {
  const out: CounterpartSources = {};
  const { contacts, salesDocs, inquiries, contracts } = stores;
  if (contacts) {
    out.contacts = async (tenantId) => {
      const list = await contacts.listContacts({ tenantId, userId: READER }, { scope: 'company', status: 'active', limit: READ_MAX });
      return list.filter((c) => c.scope === 'company').flatMap((c) => c.emails.map((email): CounterpartSeed => ({ email, name: c.name, company: c.company })));
    };
  }
  if (salesDocs) {
    out.salesParties = async (tenantId) => (await salesDocs.listDocs(tenantId, {}))
      .slice(0, READ_MAX).filter((d) => d.party.email).map((d) => ({ email: d.party.email, name: d.party.person, company: d.party.name }));
  }
  if (inquiries) {
    out.repliedInquiries = async (tenantId) => {
      const seeds: CounterpartSeed[] = [];
      for (const i of await inquiries.list(tenantId, { status: 'all', limit: INQUIRY_MAX })) {
        if (!i.from.email) continue;
        const sent = (await inquiries.replies(tenantId, i.id)).some((r) => r.channel === 'mail' && r.status === 'sent');
        if (sent) seeds.push({ email: i.from.email, name: i.from.name, company: i.from.company });
      }
      return seeds;
    };
  }
  if (contracts) {
    out.contractParties = async (tenantId) => [...new Set((await contracts.list(tenantId, { status: 'live', limit: READ_MAX })).map((c) => c.party).filter(Boolean))];
  }
  return out;
}
