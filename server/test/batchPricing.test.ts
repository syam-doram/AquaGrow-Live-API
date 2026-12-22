import assert from 'node:assert/strict';
import test from 'node:test';
import { makeBatchSalePrice, productForBatch, receiptDefaultPrice, splitBatchPricedLine } from '../services/batchPricing.js';
import { calculateBillingTotalsAndDiscounts, computeDraftFingerprint } from '../services/billingPricingEngine.js';
import { planFefoBatchAllocations } from '../services/inventoryService.js';
import { resolveReturnInvoiceLine, returnLineKey } from '../services/invoiceReturnLine.js';
import { batchPriceListRow, renderBatchPriceList } from '../services/batchPriceList.js';

const product = {_id:'product1', name:'Feed A', code:'FEED-A', company:'Company', category:'Feed', packageType:'Bag', packSize:10, unit:'kg',baseStockUnit:'kg', pricingBasis:'per_package', allowLooseSale:false, batchTracking:true, mrpPaise:100000, cashSellingRatePaise:80000,creditSellingRatePaise:90000, gstRate:18, gstInclusive:true, hsnCode:'230990',taxClassificationStatus:'taxable',taxVerified:true, stockQuantity:100};
const mk=(mrp:number,cash:number,credit:number)=>makeBatchSalePrice({mrpPaise:mrp,cashPaise:cash,creditPaise:credit,approvedBy:'owner',reason:'test',source:'admin'});
const old = {_id:'old',batchNumber:'OLD',status:'active',quantity:20,availableQuantity:20,expiryDate:'2098-01-01',mrpPaise:100000,salePrice:mk(100000,80000,90000), purchaseRatePaise:6000,purchaseDiscountPercent:40};
const fresh = {_id:'new',batchNumber:'NEW',status:'active',quantity:50,availableQuantity:50,expiryDate:'2099-01-01',mrpPaise:120000,salePrice:mk(120000,95000,105000),purchaseRatePaise:7000};
function total(mode:'cash'|'credit', disc:any={}, p=product) {
 const plan=planFefoBatchAllocations([fresh,old],30);
 const split=splitBatchPricedLine(p,'Bag',3,30,{productId:'product1',quantity:3,...disc},plan.allocations,mode);
 return calculateBillingTotalsAndDiscounts({billingMode:mode,items:split});
}

test('FEFO splits one cart item into actual batch prices, cash and credit, and preserves old computed amounts',()=>{
 const posted=total('credit');
 assert.equal(posted.lines.length,2);
 assert.deepEqual(posted.lines.map(l=>l.totalPaise),[180000,105000]);
 assert.equal(posted.totalAmountPaise,285000);
 assert.equal(total('cash').totalAmountPaise,255000);
 const next=total('credit',{}, {...product,gstRate:5});
 assert.equal(next.totalAmountPaise,posted.totalAmountPaise);
 assert.notEqual(next.gstTotalPaise,posted.gstTotalPaise);
 assert.equal(posted.lines[0].gstPercent,18);
 assert.equal(next.lines[0].gstPercent,5);
 assert.equal(posted.lines[0].mrpPerPackagePaise,100000);
 assert.equal(posted.lines[1].mrpPerPackagePaise,120000);
 const fp=(s:any)=>computeDraftFingerprint({billingMode:'credit', customerType:'shop_farmer',farmerId:'farmer1',lines:s.lines,overallDiscountMode:s.overallDiscountMode,overallDiscountValue:s.overallDiscountValue,totalDiscountPaise:s.discountTotalPaise});
 assert.notEqual(fp(posted),fp(next));
});
test('fixed additional discount applied once across both batches',()=>{
 const s=total('cash',{discountMode:'amount',discountAmountPaise:10000});
 assert.equal(s.productDiscountTotalPaise,10000);
 assert.equal(s.totalAmountPaise,245000);
});
test('changed batch MRP requires explicit prices and rejects selling above MRP',()=>{
 assert.equal(receiptDefaultPrice(product,120000,'owner'),undefined);
 assert.equal(receiptDefaultPrice(product,undefined,'owner'),undefined);
 assert.throws(()=>productForBatch(product,{...fresh,salePrice:undefined}),/approval/);
 assert.throws(()=>mk(100,101,100),/MRP/);
 assert.throws(()=>productForBatch(product,{...old,mrpPaise:110000}),/MRP changed/);
});
test('return must use original unique invoice line, not current product rate',()=>{
 const invoice={items:[{productId:'product1',saleLineId:'L1',batchId:'old',unitPricePaise:90000},{productId:'product1',saleLineId:'L2',batchId:'new',unitPricePaise:105000}]};
 assert.throws(()=>resolveReturnInvoiceLine(invoice,{productId:'product1'}),/exact original/);
 assert.equal(resolveReturnInvoiceLine(invoice,{productId:'product1',saleLineId:'L1'}).unitPricePaise,90000);
 assert.throws(()=>resolveReturnInvoiceLine(invoice,{productId:'product1',saleLineId:'L1',batchId:'new'}),/does not match/);
 assert.notEqual(returnLineKey(invoice.items[0]),returnLineKey(invoice.items[1]));
});
test('staff catalogue row and generated PDF exclude purchase rate, discount and cost',async()=>{
 const row=batchPriceListRow(product,{...old,landedCostPaise:5678,notes:'secret cost'});
 assert.equal(row.cashSellingRatePaise,80000);
 const json=JSON.stringify(row);
 assert.doesNotMatch(json,/purchaseRate|purchaseDiscount|landedCost|secret cost|approvedBy/);
 const pdf=renderBatchPriceList([row],'Feed'); const chunks:Buffer[]=[];
 pdf.on('data', c=>chunks.push(c));
 const end=new Promise<void>(resolve=>pdf.on('end',resolve));pdf.end();await end;
 assert.ok(Buffer.concat(chunks).toString('ascii',0,5).startsWith('%PDF-'));
});
