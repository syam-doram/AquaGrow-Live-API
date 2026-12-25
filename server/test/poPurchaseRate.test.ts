import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPoPurchaseRatesReady, resolvePoPurchaseRate } from '../utils/poPurchaseRate.js';
import { computePurchaseLineCostPaise } from '../utils/money.js';

const master = { name: 'Mineral', purchaseRatePaise: 80000, mrpPaise: 140000, approvedSellingRatePaise: 120000,
  rateTaxBasis: 'exclusive', gstRate: 18, packageType: 'Bag', packSize: 10, unit: 'kg', baseStockUnit: 'kg' };

test('blank and zero rates default only to the master purchase rate, with matching GST and basis', () => {
  for (const item of [{}, { rate: '' }, { rate: 0 }, { rate: null, gstPercent: 0, taxBasis: 'inclusive' }]) {
    assert.deepEqual(resolvePoPurchaseRate(item, master), { ratePaise: 80000, gstPercent: 18, taxBasis: 'exclusive' });
  }
});
test('explicit rate and tax settings override the master; legacy rupees and per-base-unit values normalize', () => {
  assert.deepEqual(resolvePoPurchaseRate({ rate: 900, gstPercent: 5, taxBasis: 'inclusive' }, master),
    { ratePaise: 90000, gstPercent: 5, taxBasis: 'inclusive' });
  assert.equal(resolvePoPurchaseRate({}, { ...master, purchaseRatePaise: undefined, purchaseRate: 80, pricingBasis: 'per_base_unit' }).ratePaise, 80000);
});
test('nonfinancial edits retain the existing snapshot; new lines use master', () => {
  const previous = { ratePaise: 75000, gstPercent: 5, taxBasis: 'inclusive' };
  assert.deepEqual(resolvePoPurchaseRate({}, master, previous, true), { ratePaise: 75000, gstPercent: 5, taxBasis: 'inclusive' });
  assert.equal(resolvePoPurchaseRate({}, master, undefined, true).ratePaise, 80000);
});
test('missing master never defaults to MRP or selling rate; approval rejects missing paid rates', () => {
  assert.equal(resolvePoPurchaseRate({}, { ...master, purchaseRatePaise: 0 }).ratePaise, 0);
  assert.throws(() => assertPoPurchaseRatesReady([{ productName: 'Mineral', ratePaise: 0, freeQty: 3 }]), /Purchase rate missing for: Mineral/);
  assert.doesNotThrow(() => assertPoPurchaseRatesReady([{ productName: 'Mineral', ratePaise: 80000, freeQty: 3 }]));
  assert.throws(() => resolvePoPurchaseRate({ rate: -5 }, master), /valid non-negative amount/);
  assert.throws(() => resolvePoPurchaseRate({ rate: 'bad' }, master), /valid non-negative amount/);
});
test('paid quantity, free packages, discounts and GST produce correct total', () => {
  const r = resolvePoPurchaseRate({}, master);
  const result = computePurchaseLineCostPaise({ ratePaise: r.ratePaise, rateTaxBasis: r.taxBasis,
    gstPercent: r.gstPercent, billedQty: 5, freeQty: 2, discountPercent: 10 });
  assert.equal(result.discountPaise, 40000);
  assert.equal(result.gstPaise, 64800);
  assert.equal(result.totalPayablePaise, 424800);
});
