import { computeNormalizedProductPricing } from './productReadiness.js';
import { ErpError } from '../services/erpErrors.js';

type TaxBasis = 'inclusive' | 'exclusive';

/** A blank or zero paid-package rate requests the product master purchase rate. */
function explicitRatePaise(line: any): number | null {
  for (const [field, multiplier] of [
    ['ratePerPackagePaise', 1], ['ratePerPackage', 100], ['ratePaise', 1], ['rate', 100],
  ] as const) {
    const value = line?.[field];
    if (value == null || (typeof value === 'string' && !value.trim())) continue;
    const n = Number(value);
    const paise = Math.round(n * multiplier);
    if (typeof value === 'boolean' || !Number.isFinite(n) || n < 0 || !Number.isSafeInteger(paise)) {
      throw new ErpError(400, 'INVALID_RATE', 'Purchase rate must be a valid non-negative amount.');
    }
    return paise > 0 ? paise : null;
  }
  return null;
}

function savedRatePaise(line: any): number | null {
  try { return explicitRatePaise(line); } catch { return null; }
}

export function resolvePoPurchaseRate(
  item: any, product: any, previous?: any, preserveExistingFinancials = false,
): { ratePaise: number; taxBasis: TaxBasis; gstPercent: number } {
  const master = computeNormalizedProductPricing(product);
  const masterRate = master.purchaseRatePerPackagePaise;
  const defaultBasis = master.purchaseTaxBasis;
  const defaultGst = Number(product.gstRate ?? 0);
  const existingRate = preserveExistingFinancials ? savedRatePaise(previous) : null;
  const manualRate = preserveExistingFinancials ? null : explicitRatePaise(item);

  if (existingRate != null) {
    return {
      ratePaise: existingRate,
      taxBasis: previous.taxBasis ?? defaultBasis,
      gstPercent: Number(previous.gstPercent ?? defaultGst),
    };
  }
  if (manualRate != null) {
    return {
      ratePaise: manualRate,
      taxBasis: item.taxBasis ?? defaultBasis,
      gstPercent: Number(item.gstPercent ?? defaultGst),
    };
  }
  return {
    ratePaise: masterRate != null && Number.isSafeInteger(masterRate) && masterRate > 0 ? masterRate : 0,
    taxBasis: defaultBasis,
    gstPercent: defaultGst,
  };
}

/** Approval locks the saved snapshot. Never silently reprice an existing draft during approval. */
export function assertPoPurchaseRatesReady(items: any[]): void {
  if (!items.length) throw new ErpError(400, 'ITEMS_REQUIRED', 'Add at least one product before approval.');
  const missing = items.filter((line) => savedRatePaise(line) == null);
  if (missing.length) {
    const names = missing.map((line) => line.productName || line.productCode || 'Product').join(', ');
    throw new ErpError(400, 'PO_PURCHASE_RATE_REQUIRED',
      `Purchase rate missing for: ${names}. Edit the draft and save a positive purchase rate (or set it in Product Master) before approval. Use Free Pkgs for bonus packages.`);
  }
}
