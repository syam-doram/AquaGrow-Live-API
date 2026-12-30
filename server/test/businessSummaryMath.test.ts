import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBusinessSummaryPure } from '../services/businessSummaryMath.js';
const emptySources = () => ({ invoices: [], returns: [], grns: [], directReceipts: [], expenses: [], dayCloses: [], payroll: [], transactions: [] });
const now = new Date('2027-01-15T10:00:00Z');

test('business summary uses IST months, finalized sales, posted owned purchases and accrual profit without double-counting money', () => {
  const result = buildBusinessSummaryPure({
    ...emptySources(),
    invoices: [
      { status:'finalized',createdAt:'2026-12-31T18:29:59Z',totalAmountPaise:118000,gstTotalPaise:18000,items:[{ quantity:1,costExclGstSnapshotPaise:60000 }] },
      { status:'paid',createdAt:'2026-12-31T18:30:00Z',totalAmountPaise:236000,gstTotalPaise:36000,items:[{ quantity:2,costExclGstSnapshotPaise:120000 }] },
      { status:'draft',createdAt:'2027-01-01',totalAmountPaise:999999 },
      { status:'cancelled',createdAt:'2027-01-01',totalAmountPaise:999999 },
    ],
    grns: [
      { status:'POSTED',ownershipType:'owned',receiptDate:'2027-01-01',totalExpectedCostPaise:300000 },
      { status:'POSTED',ownershipType:'consignment',receiptDate:'2027-01-01',totalExpectedCostPaise:999999 },
      { status:'REVERSED',receiptDate:'2027-01-01',totalExpectedCostPaise:999999 },
    ],
    expenses:[{approvalStatus:'approved',dateKey:'2027-01-02',amountPaise:10000},{approvalStatus:'pending',dateKey:'2027-01-03',amountPaise:999999}],
    payroll:[{status:'paid',monthKey:'2027-01',grossCompensationPaise:20000},{status:'draft',monthKey:'2027-01',grossCompensationPaise:999999}],
    dayCloses:[{status:'approved',dateKey:'2027-01-02',dailyExpenses:[{amountPaise:2000},{source:'general_expense',amountPaise:10000},{source:'payroll',amountPaise:20000}]}],
    transactions:[{sourceModule:'SUPPLIER_PAYMENT',verificationStatus:'POSTED',direction:'MONEY_OUT',amountPaise:300000,transactionDateKey:'2027-01-02'},{sourceModule:'PROCUREMENT_EXPENSE',verificationStatus:'POSTED',direction:'MONEY_OUT',amountPaise:5000,transactionDateKey:'2027-01-02'}]
  }, now);
  assert.deepEqual(result.monthly.map(r=>r.periodKey), ['2026-12','2027-01']);
  assert.equal(result.total.billCount, 2); assert.equal(result.total.netBilledPaise,354000);
  assert.equal(result.total.productPurchasesPaise,300000); assert.equal(result.total.netRevenuePaise,300000);
  assert.equal(result.total.cogsPaise,180000); assert.equal(result.total.grossProfitPaise,120000);
  assert.equal(result.total.operatingExpensesPaise,32000); assert.equal(result.total.operatingProfitPaise,88000);
  assert.equal(result.total.supplierOutflowPaise,300000); assert.equal(result.total.procurementOutflowPaise,5000);
  assert.equal(result.yearly.reduce((s,r)=>s+r.operatingProfitPaise,0),result.total.operatingProfitPaise);
});

test('approved returns in a later month reconcile to lifetime; saleable restocks restore COGS, damaged stock does not', () => {
  const result = buildBusinessSummaryPure({
    ...emptySources(),
    invoices:[{status:'paid',createdAt:'2026-12-10',totalAmountPaise:118000,gstTotalPaise:18000,items:[{quantity:2,costExclGstSnapshotPaise:60000}]}],
    returns:[
      {approvalStatus:'APPROVED',refundStatus:'processed',returnDate:'2027-01-01',totalRefundPaise:59000,gstAdjustmentPaise:9000,items:[{quantity:1,stockDisposition:'RESTOCK_ORIGINAL_BATCH',returnedCostPaise:30000}]},
      {approvalStatus:'APPROVED',refundStatus:'processed',returnDate:'2027-01-02',totalRefundPaise:59000,gstAdjustmentPaise:9000,items:[{quantity:1,stockDisposition:'QUARANTINED_NON_SALEABLE',returnedCostPaise:30000}]},
      {approvalStatus:'PENDING_APPROVAL',refundStatus:'pending_approval',returnDate:'2027-01-02',totalRefundPaise:99999},
      {approvalStatus:'REVERSED',refundStatus:'rejected',returnDate:'2027-01-02',totalRefundPaise:99999},
    ],
    transactions:[
      {sourceModule:'SUPPLIER_PAYMENT',verificationStatus:'REVERSED',direction:'MONEY_OUT',amountPaise:100000,transactionDateKey:'2026-12-20'},
      {sourceModule:'SUPPLIER_PAYMENT',verificationStatus:'POSTED',direction:'MONEY_IN',amountPaise:100000,transactionDateKey:'2027-01-02'},
    ]
  },now);
  assert.equal(result.monthly[1].netRevenuePaise, -100000);
  assert.equal(result.monthly[1].cogsPaise,-30000);
  assert.equal(result.total.netRevenuePaise,0); assert.equal(result.total.grossProfitPaise,-30000);
  assert.equal(result.total.supplierOutflowPaise,0);
  assert.equal(result.monthly[1].supplierOutflowPaise,-100000);
});

test('missing historical costs and legacy direct receipt values are flagged; no invented master pricing', () => {
  const result=buildBusinessSummaryPure({
    ...emptySources(),
    invoices:[{status:'paid',createdAt:'2027-01-01',totalAmountPaise:90000,items:[{quantity:1,productId:{purchaseRatePaise:50000}}]},
      {status:'paid',createdAt:'2027-01-02',totalAmountPaise:100000,items:[{quantity:1,costSnapshotPaise:80000}]}],
    directReceipts:[{receiptDate:'2027-01-01',purchaseCostPending:false,purchaseCostDetails:{purchaseCostPaise:50000}},
      {receiptDate:'2027-01-02',purchaseCostPending:true,purchaseCostDetails:{purchaseCostPaise:90000}}],
  },now);
  assert.equal(result.total.incompleteCostCount,2);
  assert.equal(result.total.cogsPaise,80000);
  assert.equal(result.total.productPurchasesPaise,50000); assert.equal(result.total.incompletePurchaseCount,1);
  assert.equal(buildBusinessSummaryPure(emptySources(),now).total.netBilledPaise,0);
});
