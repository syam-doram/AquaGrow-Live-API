import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { Batch } from '../db.js';
import { PurchaseOrder } from '../models/purchaseOrder.js';
import { ROLES } from '../constants/roles.js';
import { signAccess } from '../utils/auth.js';
import { toPreviousBatchChoices } from '../services/stockInwardBatchHistory.js';

const poId = new mongoose.Types.ObjectId().toString();
const productId = new mongoose.Types.ObjectId().toString();
const otherProduct = new mongoose.Types.ObjectId().toString();
const userId = '507f1f77bcf86cd799439032';
let server: Server;
let base: string;
before(async () => {
  const { default: app } = await import('../index.js');
  server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shop/stock-inward`;
});
after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
});

test('printed batch history deduplicates receipt suffixes, retains date variants and omits cost data', () => {
  const data = toPreviousBatchChoices([
    { batchNumber: 'A1 [XYZ]', manufacturerBatchNumber: 'A1', manufactureDate: '2026-01-01', expiryDate: '2027-01-01', status: 'depleted', purchaseRatePaise: 80000 },
    { batchNumber: 'A1', manufactureDate: '2026-01-01', expiryDate: '2027-01-01', status: 'active' },
    { batchNumber: 'A1 [OLD]', manufacturerBatchNumber: 'A1', expiryDate: '2026-01-01', status: 'expired' },
    { batchNumber: 'LEGACY2', status: 'quarantined' },
    { batchNumber: '  ' },
  ], new Date('2026-12-25T08:00:00Z'));
  assert.equal(data.length, 3);
  assert.deepEqual(data[0], { batchNumber: 'A1', manufactureDate: '2026-01-01', expiryDate: '2027-01-01', status: 'depleted', expired: false });
  assert.equal(data[1].batchNumber, 'A1');
  assert.equal(data[1].expired, true);
  assert.equal(data[2].batchNumber, 'LEGACY2');
  assert.equal('purchaseRatePaise' in data[0], false);
});

test('staff endpoint applies tenant and PO/product scope and includes all historical statuses, without prices', async t => {
  let queryCount = 0;
  let status = 'ORDERED';
  const q = (value: any) => {
    const query: any = Promise.resolve(value);
    query.select = () => query;
    query.sort = () => query;
    query.lean = () => query;
    return query;
  };
  t.mock.method(PurchaseOrder, 'findOne', (filter: any) => {
    assert.deepEqual(filter, { _id: poId, tenantId: 'shop' });
    return q({ status, items: [{ productId }] });
  });
  t.mock.method(Batch, 'find', (filter: any) => {
    queryCount++;
    assert.deepEqual(filter, { tenantId: 'shop', productId });
    return q([
      { batchNumber: 'ABC [123]', manufacturerBatchNumber: 'ABC', status: 'depleted', expiryDate: '2099-01-01', purchaseRate: 150, purchaseRatePaise: 15000 },
      { batchNumber: 'DEF', status: 'active', expiryDate: '2020-01-01', landedCostPaise: 16000 },
      { batchNumber: 'GHI', status: 'quarantined', sellingRatePaise: 30000 },
    ]);
  });
  const token = signAccess({ id: userId, role: ROLES.STOCK_STAFF, col: 'staff' });
  const farmer = signAccess({ id: userId, role: ROLES.FARMER, col: 'user' });
  const path = (id: string) => `${base}/pos/${poId}/products/${id}/previous-batches`;
  const request = (id: string, auth = token) => fetch(path(id), { headers: { Authorization: `Bearer ${auth}` } });
  const res = await request(productId);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const rows: any[] = await res.json();
  assert.deepEqual(rows.map(r => r.batchNumber), ['ABC', 'DEF', 'GHI']);
  assert.equal(rows[1].expired, true);
  assert.ok(rows.every(row => Object.keys(row).every(k => ['batchNumber', 'manufactureDate', 'expiryDate', 'status', 'expired'].includes(k))));
  assert.equal((await request(otherProduct)).status, 404);
  assert.equal((await request('invalid')).status, 400);
  assert.equal((await request(productId, farmer)).status, 403);
  status = 'CLOSED';
  assert.equal((await request(productId)).status, 409);
  assert.equal(queryCount, 1);
});
