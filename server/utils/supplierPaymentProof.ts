import { ErpError } from '../services/erpErrors.js';

// This is an evidence classification, not a payment verification or cheque clearance state.
export const SUPPLIER_PAYMENT_PROOF_TYPES = [
  'BANK_STATEMENT',
  'UPI_RECEIPT',
  'CASH_RECEIPT',
  'CLEARED_CHEQUE',
  'SCREENSHOT',
  'CHEQUE_COPY',
  'UTR',
  'OTHER',
] as const;

export type SupplierPaymentProofType = (typeof SUPPLIER_PAYMENT_PROOF_TYPES)[number];
export type SupplierPaymentProofInput = SupplierPaymentProofType | 'NONE' | 'RECEIPT' | 'UPI_SCREENSHOT';

export function normalizeSupplierPaymentProofType(value: unknown): SupplierPaymentProofType | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') {
    const type = value.trim();
    if (type === '' || type === 'NONE') return undefined;
    // Older ERP clients still send these names. Keep the actual evidence type.
    if (type === 'UPI_SCREENSHOT') return 'SCREENSHOT';
    if (type === 'RECEIPT') return 'CASH_RECEIPT';
    if (SUPPLIER_PAYMENT_PROOF_TYPES.includes(type as SupplierPaymentProofType)) {
      return type as SupplierPaymentProofType;
    }
  }
  throw new ErpError(400, 'INVALID_SUPPLIER_PAYMENT_PROOF_TYPE', 'Invalid supplier payment proof type. Select a supported proof type or None.');
}
