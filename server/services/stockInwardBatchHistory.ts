import mongoose from 'mongoose';
import { Batch } from '../db.js';
import { PurchaseOrder } from '../models/purchaseOrder.js';
import { ErpError } from './erpErrors.js';
import { normalizePoStatus } from './procurementService.js';

const receivableStatuses = new Set(['APPROVED', 'ORDERED', 'DISPATCHED', 'PARTIALLY_RECEIVED']);

function dateKey(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(value as string | number | Date);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

/** Rows are already sorted latest receipt first. The printed lot, not a receipt-specific internal ID,
 * is what staff read from the bag. Keep conflicting date variants visible for physical verification. */
export function toPreviousBatchChoices(rows: any[], now = new Date()) {
  const seen = new Set<string>();
  const today = dateKey(now)!;
  const choices: Array<{
    batchNumber: string; manufactureDate: string | null; expiryDate: string | null;
    status: string; expired: boolean;
  }> = [];
  for (const row of rows) {
    const batchNumber = String(row.manufacturerBatchNumber || '').trim() || String(row.batchNumber || '').trim();
    if (!batchNumber) continue;
    const manufactureDate = dateKey(row.manufactureDate);
    const expiryDate = dateKey(row.expiryDate);
    const key = JSON.stringify([batchNumber, manufactureDate, expiryDate]);
    if (seen.has(key)) continue;
    seen.add(key);
    const status = ['active', 'depleted', 'expired', 'quarantined'].includes(row.status) ? row.status : 'unknown';
    choices.push({
      batchNumber, manufactureDate, expiryDate, status,
      expired: status === 'expired' || Boolean(expiryDate && expiryDate <= today),
    });
  }
  return choices;
}

/** Read-only PO-scoped history. Includes zero-stock, expired and quarantined lots as references;
 * no purchase/sale rates, stock adjustments or old-batch IDs are included. */
export async function getPreviousReceivingBatches(tenantId: string, poId: string, productId: string) {
  if (!mongoose.isObjectIdOrHexString(poId) || !mongoose.isObjectIdOrHexString(productId)) {
    throw new ErpError(400, 'INVALID_ID', 'Invalid purchase order or product ID.');
  }
  const po = await PurchaseOrder.findOne({ _id: poId, tenantId })
    .select('status items.productId').lean();
  if (!po) throw new ErpError(404, 'PO_NOT_FOUND', 'Purchase order not found.');
  if (!receivableStatuses.has(normalizePoStatus(po.status))) {
    throw new ErpError(409, 'PO_NOT_RECEIVABLE', 'Only a current receiving purchase order supports batch selection.');
  }
  if (!(po.items || []).some((item: any) => String(item.productId) === productId)) {
    throw new ErpError(404, 'PO_PRODUCT_NOT_FOUND', 'Product is not part of this purchase order.');
  }
  const rows = await Batch.find({ tenantId, productId })
    .select('batchNumber manufacturerBatchNumber manufactureDate expiryDate status')
    .sort({ receivedDate: -1, createdAt: -1, _id: -1 })
    .lean();
  return toPreviousBatchChoices(rows);
}
