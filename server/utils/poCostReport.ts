import { ErpError } from '../services/erpErrors.js';

export const PO_COST_CATEGORIES = ['freight', 'own_vehicle_fuel', 'loading', 'unloading', 'other'] as const;
export type PoCostCategory = typeof PO_COST_CATEGORIES[number];
export type PoCostAmounts = Partial<Record<PoCostCategory, number>>;

// Accept integer paise only; never trust staff-supplied expense/ledger fields.
export function parsePoCostAmounts(raw: unknown): PoCostAmounts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ErpError(400, 'INVALID_COST_REPORT', 'Provide reported logistics amounts in integer paise.');
  }
  const amounts: PoCostAmounts = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!PO_COST_CATEGORIES.includes(key as PoCostCategory) || typeof value !== 'number' ||
        !Number.isSafeInteger(value) || value < 0 || value > 100_000_000_00) {
      throw new ErpError(400, 'INVALID_COST_REPORT', 'Invalid logistics category or amount.');
    }
    if (value > 0) amounts[key as PoCostCategory] = value;
  }
  if (!Object.keys(amounts).length) throw new ErpError(400, 'EMPTY_COST_REPORT', 'Enter at least one positive logistics amount.');
  return amounts;
}

export function canStaffUpdatePo(status: string) {
  return ['APPROVED', 'ORDERED', 'DISPATCHED', 'PARTIALLY_RECEIVED'].includes(status);
}
