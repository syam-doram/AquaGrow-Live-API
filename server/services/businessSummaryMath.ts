// Shop-wide accrual and recorded cash activity. All amounts are integer paise.
// Only immutable sale-time cost snapshots are accepted as confirmed COGS.
export const BUSINESS_SUMMARY_FIELDS = [
  'billCount', 'grossBilledPaise', 'returnsPaise', 'outputGstPaise', 'cogsPaise',
  'productPurchasesPaise', 'purchaseReceiptCount', 'supplierOutflowPaise', 'procurementOutflowPaise',
  'operatingExpensesPaise', 'incompleteCostCount', 'incompletePurchaseCount',
] as const;
type Field = typeof BUSINESS_SUMMARY_FIELDS[number];
export type BusinessSummaryAmounts = Record<Field, number>;
export type BusinessSummaryRow = BusinessSummaryAmounts & {
  periodKey: string; netBilledPaise: number; netRevenuePaise: number;
  grossProfitPaise: number; operatingProfitPaise: number;
};
type Source = Record<string, any>;
type Sources = {
  invoices: Source[]; returns: Source[]; grns: Source[]; directReceipts: Source[];
  expenses: Source[]; dayCloses: Source[]; payroll: Source[]; transactions: Source[];
};

const paise = (value: any): number => Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0;
const money = (integer: any, rupees: any) => integer == null ? paise(Number(rupees || 0) * 100) : paise(integer);
const dateKey = (value: any): string => {
  if (value == null || value === '') return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? new Date(d.getTime() + 19800000).toISOString().slice(0, 10) : '';
};
const empty = (): BusinessSummaryAmounts => Object.fromEntries(BUSINESS_SUMMARY_FIELDS.map(k => [k, 0])) as BusinessSummaryAmounts;
const finish = (periodKey: string, a: BusinessSummaryAmounts): BusinessSummaryRow => {
  const netBilledPaise = a.grossBilledPaise - a.returnsPaise;
  const netRevenuePaise = netBilledPaise - a.outputGstPaise;
  const grossProfitPaise = netRevenuePaise - a.cogsPaise;
  return { ...a, periodKey, netBilledPaise, netRevenuePaise, grossProfitPaise,
    operatingProfitPaise: grossProfitPaise - a.operatingExpensesPaise };
};

export function buildBusinessSummaryPure(sources: Sources, now = new Date()) {
  const today = dateKey(now);
  const monthly = new Map<string, BusinessSummaryAmounts>();
  const forDate = (value: any) => {
    const key = dateKey(value);
    if (!key || key > today) return undefined;
    const month = key.slice(0, 7);
    if (!monthly.has(month)) monthly.set(month, empty());
    return monthly.get(month)!;
  };

  for (const inv of sources.invoices) {
    if (!['finalized', 'paid'].includes(inv.status)) continue;
    const row = forDate(inv.createdAt);
    if (!row) continue;
    row.billCount++;
    row.grossBilledPaise += money(inv.totalAmountPaise, inv.totalAmount);
    row.outputGstPaise += paise(inv.gstTotalPaise);
    let incomplete = Boolean(inv.hasMissingCostBatches);
    const items = inv.items || [];
    if (!items.length && money(inv.totalAmountPaise, inv.totalAmount) > 0) incomplete = true;
    for (const item of items) {
      const cost = item.costExclGstSnapshotPaise;
      const hasConfirmedCost = cost != null && Number.isSafeInteger(Number(cost)) && Number(cost) >= 0;
      // Legacy GST-inclusive snapshots are only an estimate. Never substitute today's master rate.
      const historicalCost = hasConfirmedCost ? paise(cost) : paise(item.costSnapshotPaise);
      row.cogsPaise += historicalCost;
      if (item.hasMissingCostSnapshot || !hasConfirmedCost || (Number(item.baseQuantity ?? item.quantity ?? 0) > 0 && historicalCost <= 0)) incomplete = true;
    }
    if (incomplete) row.incompleteCostCount++;
  }

  for (const ret of sources.returns) {
    if (ret.approvalStatus != null && ret.approvalStatus !== 'APPROVED') continue;
    if (ret.refundStatus != null && ret.refundStatus !== 'processed') continue;
    const row = forDate(ret.returnDate ?? ret.createdAt);
    if (!row) continue;
    row.returnsPaise += money(ret.totalRefundPaise, ret.totalRefund);
    row.outputGstPaise -= paise(ret.gstAdjustmentPaise);
    let incomplete = false;
    for (const item of ret.items || []) {
      // Only saleable restocks restore COGS. Damaged/expired returns retain the cost.
      if (item.stockDisposition && item.stockDisposition !== 'RESTOCK_ORIGINAL_BATCH') continue;
      if (item.condition && item.condition !== 'resalable') continue;
      const cost = paise(item.returnedCostPaise);
      row.cogsPaise -= cost;
      if (cost <= 0 && Number(item.baseQuantity ?? item.quantity ?? 0) > 0) incomplete = true;
    }
    if (incomplete) row.incompleteCostCount++;
  }

  // GRNs book actual received owned product value (GST-inclusive), not PO orders or supplier invoice duplicates.
  for (const grn of sources.grns) {
    if ((grn.status != null && grn.status !== 'POSTED') || grn.ownershipType === 'consignment') continue;
    const row = forDate(grn.receiptDate ?? grn.createdAt);
    if (!row) continue;
    row.purchaseReceiptCount++;
    row.productPurchasesPaise += paise(grn.totalExpectedCostPaise);
    if (grn.totalExpectedCostPaise == null || (Number(grn.totalAcceptedQty || 0) > 0 && paise(grn.totalExpectedCostPaise) <= 0)) row.incompletePurchaseCount++;
  }

  // Legacy direct inward uses the standalone Receipt collection, separate from PO/GRN.
  for (const rec of sources.directReceipts) {
    const row = forDate(rec.receiptDate ?? rec.createdAt);
    if (!row) continue;
    row.purchaseReceiptCount++;
    const d = rec.purchaseCostDetails || {};
    const value = money(d.purchaseCostPaise, d.purchaseCost);
    if (rec.purchaseCostPending || value <= 0) row.incompletePurchaseCount++;
    else row.productPurchasesPaise += value;
  }
  for (const exp of sources.expenses) {
    if (exp.approvalStatus !== 'approved') continue;
    const row = forDate(exp.dateKey || exp.expenseDate);
    if (row) row.operatingExpensesPaise += money(exp.amountPaise, exp.amount);
  }
  for (const close of sources.dayCloses) {
    if (close.isRejected || !(close.status === 'approved' || (close.status == null && close.isApproved))) continue;
    const row = forDate(close.dateKey || close.createdAt);
    if (!row) continue;
    for (const exp of close.dailyExpenses || []) {
      if (['general_expense', 'payroll'].includes(exp.source)) continue;
      row.operatingExpensesPaise += money(exp.amountPaise, exp.amount);
    }
  }
  for (const payroll of sources.payroll) {
    if (!['approved', 'partially_paid', 'paid'].includes(payroll.status)) continue;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(payroll.monthKey))) continue;
    const row = forDate(payroll.monthKey + '-01');
    if (row) row.operatingExpensesPaise += paise(payroll.grossCompensationPaise ?? payroll.netPayablePaise);
  }
  for (const tx of sources.transactions) {
    if (!['POSTED', 'REVERSED'].includes(tx.verificationStatus) || !['MONEY_IN', 'MONEY_OUT'].includes(tx.direction)) continue;
    // Register is append-only: the original REVERSED entry and its opposite posted counter-entry
    // both belong to their own transaction dates, so they cancel across lifetime.
    const row = forDate(tx.transactionDateKey);
    if (!row) continue;
    const signedOut = (tx.direction === 'MONEY_OUT' ? 1 : -1) * paise(tx.amountPaise);
    if (['SUPPLIER_PAYMENT', 'SUPPLIER_ADVANCE', 'SUPPLIER_REFUND', 'CONSIGNMENT_SETTLEMENT'].includes(tx.sourceModule)) row.supplierOutflowPaise += signedOut;
    else if (tx.sourceModule === 'PROCUREMENT_EXPENSE') row.procurementOutflowPaise += signedOut;
  }

  // Do not clamp returns or COGS. A return in a later month may legitimately be negative,
  // and annual/lifetime sums must reconcile exactly to their constituent months.
  const total = empty();
  const annual = new Map<string, BusinessSummaryAmounts>();
  const months = [...monthly.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, amounts]) => {
    const year = key.slice(0, 4);
    if (!annual.has(year)) annual.set(year, empty());
    for (const field of BUSINESS_SUMMARY_FIELDS) {
      total[field] += amounts[field];
      annual.get(year)![field] += amounts[field];
    }
    return finish(key, amounts);
  });
  return {
    asOfDate: today, total: finish('All time', total), monthly: months,
    yearly: [...annual.entries()].map(([key, amounts]) => finish(key, amounts)),
  };
}
