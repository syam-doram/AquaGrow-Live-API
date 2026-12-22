import { ErpError } from './erpErrors.js';
const pid = (item: any) => String(item.productId?._id ?? item.productId);
export const returnLineKey = (item: any): string => item.saleLineId ? `line:${item.saleLineId}` : `product:${pid(item)}`;
/** For legacy receipts without a line ID, only an unambiguous product match is safe. */
export function resolveReturnInvoiceLine(invoice: any, request: any): any {
  const candidates = (invoice.items || []).filter((it: any) => pid(it) === pid(request));
  const matching = request.saleLineId ? candidates.filter((it: any) => String(it.saleLineId) === String(request.saleLineId)) : candidates;
  if (matching.length !== 1) throw new ErpError(409, 'RETURN_LINE_REQUIRED', 'Select the exact original invoice line and batch. Ambiguous historical lines require reconciliation.');
  const item = matching[0];
  if (request.batchId && item.saleLineId && String(request.batchId) !== String(item.batchId || '')) {
    throw new ErpError(409, 'RETURN_BATCH_MISMATCH', 'Return batch does not match the original invoice line.');
  }
  return item;
}
