import crypto from 'node:crypto';
import { allocateProRataPaise, toPaiseOptional } from '../utils/money.js';
import { computeNormalizedProductPricing, evaluateProductBillingReadiness } from '../utils/productReadiness.js';
import { computeBaseUnitsPerPackage } from '../utils/packageConversion.js';
import { ErpError } from './erpErrors.js';
import { parseLineDiscountInput, resolveProductRateForLine, type BillingLineDiscountInput } from './billingPricingEngine.js';

export interface BatchSalePrice {
  version: string;
  mrpPaise: number;
  cashPaise: number;
  creditPaise: number;
  effectiveAt: Date;
  approvedBy: string;
  reason: string;
  source: 'receipt_default' | 'admin';
}
export const batchMrp = (batch: any) => batch?.mrpPaise ?? toPaiseOptional(batch?.mrp);

export function makeBatchSalePrice(input: {
  mrpPaise: number; cashPaise: number; creditPaise: number; approvedBy: string; reason: string;
  source: BatchSalePrice['source'];
}): BatchSalePrice {
  for (const n of [input.mrpPaise, input.cashPaise, input.creditPaise]) {
    if (!Number.isSafeInteger(n) || n <= 0) throw new ErpError(422, 'INVALID_BATCH_PRICE', 'MRP and both selling rates must be positive.');
  }
  if (input.cashPaise > input.mrpPaise || input.creditPaise > input.mrpPaise) {
    throw new ErpError(422, 'SELLING_RATE_EXCEEDS_MRP', 'GST-inclusive selling price cannot exceed the printed batch MRP.');
  }
  return { ...input, version: crypto.randomUUID(), effectiveAt: new Date() };
}

/** New receipts inherit previously approved package prices only when the recorded MRP matches.
 * Missing receipt MRP is not filled with an invented purchase value. Changed MRP requires review.
 */
export function receiptDefaultPrice(product: any, receivedMrp: number | undefined, actor: string, packageCostInclGstPaise?: number): BatchSalePrice | undefined {
  const p = computeNormalizedProductPricing(product);
  if (!evaluateProductBillingReadiness(product).billingEligible || !p.mrpPerPackagePaise ||
      (receivedMrp == null || receivedMrp !== p.mrpPerPackagePaise)) return undefined;
  // Preserve the existing exclusive-price semantics for legacy products: those require explicit batch approval.
  if (p.sellingTaxBasis !== 'inclusive') return undefined;
  const cash = p.cashSellingRateInclGstPerPackagePaise ?? p.sellingRateInclGstPerPackagePaise;
  const credit = p.creditSellingRateInclGstPerPackagePaise ?? p.sellingRateInclGstPerPackagePaise;
  if (!cash || !credit || cash > p.mrpPerPackagePaise || credit > p.mrpPerPackagePaise || (packageCostInclGstPaise != null && Math.min(cash,credit) < packageCostInclGstPaise)) return undefined;
  return makeBatchSalePrice({ mrpPaise: p.mrpPerPackagePaise, cashPaise: cash, creditPaise: credit,
    approvedBy: actor, reason: 'Inherited existing approved selling prices at receipt', source: 'receipt_default' });
}

export function productForBatch(product: any, batch: any): any {
  const base = typeof product.toObject === 'function' ? product.toObject() : product;
  if (!batch) return base;
  const price = batch.salePrice;
  const printedMrp = batchMrp(batch);
  if (!price?.version) {
    const currentMrp = computeNormalizedProductPricing(base).mrpPerPackagePaise;
    if (batch.salePricingRequired === true || (printedMrp != null && printedMrp !== currentMrp)) {
      throw new ErpError(409, 'BATCH_PRICE_APPROVAL_REQUIRED', `Batch ${batch.batchNumber} for "${base.name}" requires owner selling price approval.`);
    }
    return { ...base, pricingBatchId: String(batch.batchId ?? batch._id), pricingBatchNumber: batch.batchNumber, pricingVersion: 'legacy-product-default' };
  }
  if (printedMrp != null && printedMrp !== price.mrpPaise) throw new ErpError(409, 'BATCH_PRICE_APPROVAL_REQUIRED', `Batch ${batch.batchNumber} MRP changed; review price again.`);
  return {
    ...base, mrpPaise: price.mrpPaise, mrp: price.mrpPaise / 100,
    approvedSellingRatePaise: price.cashPaise, approvedSellingRate: price.cashPaise / 100,
    cashSellingRatePaise: price.cashPaise, cashSellingRate: price.cashPaise / 100,
    creditSellingRatePaise: price.creditPaise, creditSellingRate: price.creditPaise / 100,
    gstInclusive: true, pricingBasis: 'per_package',
    pricingBatchId: String(batch.batchId ?? batch._id), pricingBatchNumber: batch.batchNumber, pricingVersion: price.version,
  };
}

/** Staff-safe explicit allowlist; sales tax is today's verified product tax, not purchase GST. */
export function safeBatchSellingDetails(product: any, batch: any) {
  try {
    const p = productForBatch(product, batch);
    const n = computeNormalizedProductPricing(p);
    const mrp = n.mrpPerPackagePaise;
    const cash = n.cashSellingRateInclGstPerPackagePaise ?? n.sellingRateInclGstPerPackagePaise;
    const credit = n.creditSellingRateInclGstPerPackagePaise ?? n.sellingRateInclGstPerPackagePaise;
    const disc = (rate: number | null) => mrp && rate != null ? Math.round((1 - rate / mrp) * 10000) / 100 : null;
    return { pricingStatus: evaluateProductBillingReadiness(p).billingEligible ? 'approved' : 'review_required',
      priceSource: batch?.salePrice?.source || 'legacy-product-default', priceVersion: p.pricingVersion || null,
      sellingMrpPaise: mrp, cashSellingRatePaise: cash, creditSellingRatePaise: credit,
      cashSellingDiscountPercent: disc(cash), creditSellingDiscountPercent: disc(credit),
      saleGstRate: p.gstRate, taxClassificationStatus: p.taxClassificationStatus, hsnCode: p.hsnCode };
  } catch {
    return { pricingStatus: 'review_required', priceSource: 'pending', sellingMrpPaise: batchMrp(batch) ?? null,
      cashSellingRatePaise: null, creditSellingRatePaise: null, cashSellingDiscountPercent: null,
      creditSellingDiscountPercent: null, saleGstRate: product.gstRate, taxClassificationStatus: product.taxClassificationStatus, hsnCode: product.hsnCode };
  }
}

/** Both preview and posting use the same split and distribute a fixed product discount exactly once. */
export function splitBatchPricedLine(product: any, unit: string, quantity: number, baseQuantity: number,
  discount: BillingLineDiscountInput, allocations: any[], mode: 'cash' | 'credit') {
  if (!allocations.length) return [{ product: productForBatch(product, null), unit, quantity, baseQuantity, discount, allocations }];
  const lines = allocations.map(a => {
    const qty = Math.round(quantity * a.quantity / baseQuantity * 1e6) / 1e6;
    if (!product.allowLooseSale && Math.abs(a.quantity / computeBaseUnitsPerPackage(product) - Math.round(a.quantity / computeBaseUnitsPerPackage(product))) > 1e-6) {
      throw new ErpError(409, 'PARTIAL_PACKAGE_BATCH', 'A sealed package cannot be assembled from different batches. Review batch stock.');
    }
    return { product: productForBatch(product, a), unit, quantity: qty, baseQuantity: a.quantity, discount: { ...discount }, allocations: [a] };
  });
  const disc = parseLineDiscountInput(discount);
  if (disc.mode === 'amount' && lines.length > 1) {
    const weights = lines.map(l => {
      const rate = resolveProductRateForLine({product:l.product,billedUnit:unit,billingMode:mode,quantity:l.quantity,baseQuantity:l.baseQuantity});
      return Math.round(rate.pricingRatePaise * rate.pricingQty);
    });
    const parts = allocateProRataPaise(disc.amountPaise, weights);
    lines.forEach((l,i)=>{ l.discount = { ...discount, discountMode:'amount', discountAmount:undefined, discountAmountPaise:parts[i], discountPercent:undefined }; });
  }
  return lines;
}
