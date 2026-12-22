import { batchMrp, productForBatch, safeBatchSellingDetails } from './batchPricing.js';
import { evaluateProductBillingReadiness } from '../utils/productReadiness.js';

/** Pending work, not an append-only inbox. A resolved or unavailable batch disappears automatically. */
export function buildPendingBatchPriceApprovals(products: any[], batches: any[], now = new Date()) {
  const productById = new Map(products.filter(p => p.isActive !== false).map(p => [String(p._id), p]));
  return batches.flatMap(b => {
    const p = productById.get(String(b.productId));
    const available = Number(b.availableQuantity ?? b.quantity ?? 0);
    const expiry = b.expiryDate ? new Date(b.expiryDate).getTime() : null;
    if (!p || b.status !== 'active' || !Number.isFinite(available) || available <= 0 ||
        (expiry !== null && (!Number.isFinite(expiry) || expiry <= now.getTime()))) return [];
    const pricing = safeBatchSellingDetails(p, b);
    if (pricing.pricingStatus === 'approved') return [];
    let reason = 'Batch selling rates require approval.';
    let reasonCode = 'BATCH_PRICE_APPROVAL_REQUIRED';
    if (!batchMrp(b)) {
      reason = 'Record the printed batch MRP before approving rates.';
      reasonCode = 'MISSING_BATCH_MRP';
    } else {
      try {
        const config = evaluateProductBillingReadiness(productForBatch(p,b));
        if (!config.billingEligible) {
          reason = config.primaryErrorMessage || 'Product configuration requires review.';
          reasonCode = config.primaryErrorCode || 'PRODUCT_CONFIGURATION_REQUIRED';
        }
      } catch {
        reason = b.salePrice?.version ? 'Printed MRP has changed. Review and approve batch rates again.' : 'New or changed batch prices require approval.';
      }
    }
    // Explicit fields only: never return a product/batch document or confidential cost details.
    return [{
      batchId: String(b._id), batchNumber: b.batchNumber, productId: String(p._id),
      productName: p.name, productCode: p.code, company: p.company,
      mrpPaise: batchMrp(b) ?? null, availableQuantity: available,
      baseStockUnit: p.baseStockUnit, receivedAt: b.receivedDate || b.createdAt || null,
      reason, reasonCode,
    }];
  }).sort((a,b) => new Date(b.receivedAt || 0).getTime() - new Date(a.receivedAt || 0).getTime() ||
    a.productName.localeCompare(b.productName) || a.batchNumber.localeCompare(b.batchNumber));
}
