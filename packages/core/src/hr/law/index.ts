/**
 * @file 法令の表のひとそろい（仕様書 第30.10.2節）。版を足すときは、ここの並びに足す（古い版も残す。確定した回は使った版を記録している）。
 */

import type { LawBook } from './types.js';
import { CARE_R8, CHILD_SUPPORT_R8, GRADES_R8, HEALTH_R8, PENSION } from './social-2026.js';
import { EMPLOYMENT_R7, EMPLOYMENT_R8, MINIMUM_WAGE, WITHHOLDING_R8 } from './tax-2026.js';
import { WITHHOLDING_R9 } from './tax-2027.js';
import { WORKERS_COMP_R6 } from './workers-comp-2024.js';
import { BONUS_R8 } from './bonus-2026.js';
import { BONUS_R9 } from './bonus-2027.js';
import { YEA_R8 } from './yea-2026.js';
import { INSURANCE_RULES } from './insurance-2026.js';

/** いま本体が持つ法令の表。 */
export const LAW_BOOK: LawBook = {
  health: [HEALTH_R8],
  care: [CARE_R8],
  childSupport: [CHILD_SUPPORT_R8],
  pension: [PENSION],
  grades: [GRADES_R8],
  employment: [EMPLOYMENT_R7, EMPLOYMENT_R8],
  withholding: [WITHHOLDING_R8, WITHHOLDING_R9],
  bonus: [BONUS_R8, BONUS_R9],
  minimumWage: [MINIMUM_WAGE],
  yea: [YEA_R8],
  insurance: INSURANCE_RULES,
  workersComp: [WORKERS_COMP_R6],
};

export type * from './types.js';
export { Law, type LawHit } from './lookup.js';
