import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPendingBatchPriceApprovals } from '../services/batchApprovalNotifications.js';
import { makeBatchSalePrice, receiptDefaultPrice } from '../services/batchPricing.js';

const now = new Date('2026-12-22T00:00:00Z');
const product = {_id:'p1',name:'Feed A',code:'FEED-A',company:'Company',category:'Feed',packageType:'Bag',packSize:10,unit:'kg',baseStockUnit:'kg',pricingBasis:'per_package',allowLooseSale:false,mrpPaise:100000,cashSellingRatePaise:80000,creditSellingRatePaise:90000,gstRate:18,gstInclusive:true,hsnCode:'230990',taxClassificationStatus:'taxable',taxVerified:true,isActive:true};
const base = {_id:'b1',productId:'p1',batchNumber:'B001',status:'active',availableQuantity:20,expiryDate:'2027-12-31',mrpPaise:100000};
const pending = {...base,salePricingRequired:true,mrpPaise:120000};
test('normal inherited batch produces no pending notification; changed MRP adds exactly one',()=>{
  const same = {...base,salePrice:receiptDefaultPrice(product,100000,'owner')};
  assert.ok(same.salePrice?.version);
  assert.equal(buildPendingBatchPriceApprovals([product],[same],now).length,0);
  const items=buildPendingBatchPriceApprovals([product],[same,{...pending,_id:'b2',batchNumber:'B002'}],now);
  assert.equal(items.length,1);
  assert.equal(items[0].batchId,'b2');
  assert.equal(items[0].productId,'p1');
  assert.equal(items[0].reasonCode,'BATCH_PRICE_APPROVAL_REQUIRED');
});
test('approval resolves the notification; changing printed MRP opens it again',()=>{
  const approved=makeBatchSalePrice({mrpPaise:120000,cashPaise:95000,creditPaise:105000,approvedBy:'owner',reason:'approval',source:'admin'});
  assert.equal(buildPendingBatchPriceApprovals([product],[{...pending,salePricingRequired:false,salePrice:approved}],now).length,0);
  assert.equal(buildPendingBatchPriceApprovals([product],[{...pending,salePrice:approved,mrpPaise:125000}],now).length,1);
});
test('no pending alerts for depleted, quarantined, expired, missing/inactive products',()=>{
  const batches=[{...pending,availableQuantity:0},{...pending,status:'quarantined'},{...pending,expiryDate:'2026-11-01'},{...pending,productId:'unknown'}];
  assert.deepEqual(buildPendingBatchPriceApprovals([product],batches,now),[]);
  assert.deepEqual(buildPendingBatchPriceApprovals([{...product,isActive:false}],[pending],now),[]);
});
test('missing MRP has an actionable reason and response excludes purchase data',()=>{
  const [item]=buildPendingBatchPriceApprovals([product],[{...pending,mrpPaise:undefined,purchaseRatePaise:999,notes:'private cost',purchaseDiscountPercent:50}],now);
  assert.equal(item.reasonCode,'MISSING_BATCH_MRP');
  assert.doesNotMatch(JSON.stringify(item),/purchaseRate|purchaseDiscount|private cost|landedCost/);
});
