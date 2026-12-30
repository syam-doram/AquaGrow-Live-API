import { DayClose, Invoice, Receipt } from '../db.js';
import { GoodsReceipt } from '../models/goodsReceipt.js';
import { SaleReturn } from '../models/saleReturn.js';
import { ShopGeneralExpense } from '../models/shopGeneralExpense.js';
import { ShopPayrollRecord } from '../models/shopPayroll.js';
import { FinancialTransaction } from '../models/financialTransaction.js';
import { buildBusinessSummaryPure } from './businessSummaryMath.js';

/** Same shop-wide scope as the existing confidential Operating Profit report.
 * Use projected fields only; no personal data, document payloads or mutable product pricing.
 */
export async function buildBusinessSummary() {
  const [invoices, returns, grns, directReceipts, expenses, dayCloses, payroll, transactions] = await Promise.all([
    Invoice.find({ status: { $in: ['finalized', 'paid'] } }).select('status createdAt totalAmount totalAmountPaise gstTotalPaise hasMissingCostBatches items.quantity items.baseQuantity items.costExclGstSnapshotPaise items.costSnapshotPaise items.hasMissingCostSnapshot').lean(),
    SaleReturn.find({ approvalStatus: { $nin: ['PENDING_APPROVAL', 'REJECTED', 'REVERSED'] }, refundStatus: { $nin: ['pending_approval', 'rejected'] } }).select('approvalStatus refundStatus returnDate createdAt totalRefund totalRefundPaise gstAdjustmentPaise items.quantity items.baseQuantity items.condition items.stockDisposition items.returnedCostPaise').lean(),
    GoodsReceipt.find({ status: { $nin: ['VOIDED', 'REVERSED'] }, ownershipType: { $ne: 'consignment' } }).select('status ownershipType receiptDate createdAt totalAcceptedQty totalExpectedCostPaise').lean(),
    Receipt.find({}).select('receiptDate createdAt purchaseCostPending purchaseCostDetails.purchaseCost purchaseCostDetails.purchaseCostPaise').lean(),
    ShopGeneralExpense.find({ approvalStatus: 'approved' }).select('approvalStatus dateKey expenseDate amount amountPaise').lean(),
    DayClose.find({ $or: [{ status: 'approved' }, { status: { $exists: false }, isApproved: true }], isRejected: { $ne: true } }).select('status isApproved isRejected dateKey createdAt dailyExpenses').lean(),
    ShopPayrollRecord.find({ status: { $in: ['approved', 'partially_paid', 'paid'] } }).select('status monthKey grossCompensationPaise netPayablePaise').lean(),
    FinancialTransaction.find({ sourceModule: { $in: ['SUPPLIER_PAYMENT', 'SUPPLIER_ADVANCE', 'SUPPLIER_REFUND', 'CONSIGNMENT_SETTLEMENT', 'PROCUREMENT_EXPENSE'] }, verificationStatus: { $in: ['POSTED', 'REVERSED'] } }).select('sourceModule verificationStatus direction amountPaise transactionDateKey').lean(),
  ]);
  return buildBusinessSummaryPure({ invoices, returns, grns, directReceipts, expenses, dayCloses, payroll, transactions });
}
