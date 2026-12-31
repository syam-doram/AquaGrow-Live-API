import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchPriceListRow } from '../services/batchPriceList.js';

test('staff price catalogue exposes brand and product activation, never purchase rates', () => {
  const product = { _id: 'p1', name: 'Product', company: 'Manufacturer', brand: ' Brand A ', isActive: false,
    packageType: 'Bag', packSize: 25, baseStockUnit: 'kg', unit: 'kg',
    mrpPaise: 100000, cashSellingRatePaise: 80000, creditSellingRatePaise: 90000,
    gstRate: 18, hsnCode: '1234', purchaseRatePaise: 12345, purchaseDiscountPercent: 12, stockQuantity: 25 };
  const batch = { _id: 'b1', batchNumber: 'B-001', status: 'active', availableQuantity: 25,
    purchaseRatePaise: 12345, landedCostPaise: 34567 };
  const row = batchPriceListRow(product, batch);
  assert.equal(row.brand, 'Brand A');
  assert.equal(row.productActive, false);
  assert.equal(batchPriceListRow({ ...product, brand: ' ', isActive: undefined }, batch).brand, 'Manufacturer');
  assert.equal(batchPriceListRow({ ...product, isActive: true }, batch).productActive, true);
  assert.equal(batchPriceListRow({ ...product, isActive: undefined }, batch).productActive, true);
  for (const field of ['purchaseRatePaise','purchaseDiscountPercent','landedCostPaise']) assert.equal(field in row, false);
});
