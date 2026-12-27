import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDayCloseStockRows, countDayCloseStock, stockDateBounds, stockRevision } from '../services/dayCloseStock.js';

const product = {_id:'p1',name:'Feed',baseStockUnit:'kg',stockQuantity:105};
const movement = (quantity: number, reason: string) => ({productId:'p1',quantity,reason});
const movements = [movement(25,'goods_receipt'),movement(-20,'sale_invoice'),movement(2,'sale_return'),movement(-1,'supplier_return'),movement(-2,'expiry_writeoff'),movement(1,'manual_adjustment')];
test('IST boundaries use the local business date and reject malformed dates', () => {
  const {start,end} = stockDateBounds('2026-12-27');
  assert.equal(start.toISOString(),'2026-12-26T18:30:00.000Z');
  assert.equal(end.toISOString(),'2026-12-27T18:30:00.000Z');
  assert.throws(()=>stockDateBounds('2026-02-30'));
});
test('daily opening and remaining reconcile signed stock movements in base units', () => {
  const [r] = buildDayCloseStockRows([product],movements);
  assert.equal(r.openingQty,100);
  assert.equal(r.receivedQty,25); assert.equal(r.soldQty,20);
  assert.equal(r.returnedQty,2); assert.equal(r.supplierReturnQty,1);
  assert.equal(r.damagedQty,2); assert.equal(r.adjustmentQty,1); assert.equal(r.expectedQty,105);
  assert.equal(r.openingQty+r.receivedQty-r.soldQty+r.returnedQty-r.supplierReturnQty-r.damagedQty+r.adjustmentQty,r.expectedQty);
});
test('zero counts must be explicit and invalid counts or missing reason are rejected', () => {
  const rows = buildDayCloseStockRows([product,{_id:'empty',name:'Mineral',stockQuantity:0}],movements);
  assert.throws(()=>countDayCloseStock(rows,{p1:105},''));
  assert.throws(()=>countDayCloseStock(rows,{p1:105,empty:''},''));
  assert.throws(()=>countDayCloseStock(rows,{p1:105,empty:-1},''));
  assert.throws(()=>countDayCloseStock(rows,{p1:104,empty:0},''));
  const saved = countDayCloseStock(rows,{p1:104,empty:0},'One kg missing');
  assert.equal(saved.find(r=>r.productId==='p1')?.variance,-1);
  assert.equal(saved.find(r=>r.productId==='empty')?.actualQty,0);
});
test('revision changes if product stock or movement totals change, but not on entering actual counts', () => {
  const r = buildDayCloseStockRows([product],movements);
  const rev = stockRevision('2026-12-27',r);
  assert.equal(rev,stockRevision('2026-12-27',countDayCloseStock(r,{p1:105},'')));
  assert.notEqual(rev,stockRevision('2026-12-27',buildDayCloseStockRows([{...product,stockQuantity:104}],[...movements,movement(-1,'sale_invoice')])));
});
test('inactive products with stock or movements are counted, missing product movement fails closed',()=>{
  const rows=buildDayCloseStockRows([{...product,isActive:false},{_id:'gone',isActive:false,stockQuantity:0}],movements);
  assert.equal(rows.length,1);
  assert.throws(()=>buildDayCloseStockRows([],movements));
});
