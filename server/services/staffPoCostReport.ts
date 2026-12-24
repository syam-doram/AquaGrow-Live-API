import mongoose from 'mongoose';
import { PurchaseOrder } from '../models/purchaseOrder.js';
import { PurchaseShipment } from '../models/purchaseShipment.js';
import { PurchaseExpense } from '../models/purchaseExpense.js';
import { withTransaction } from '../utils/transaction.js';
import { logAudit } from '../utils/auditLog.js';
import { ErpError } from './erpErrors.js';
import { addPurchaseOrderExpense, normalizePoStatus } from './procurementService.js';
import { parsePoCostAmounts, PO_COST_CATEGORIES } from '../utils/poCostReport.js';

export async function reviewStaffPoCostReport(params: {
  tenantId: string; purchaseOrderId: string; shipmentId: string; revision: string;
  action: 'record' | 'reject'; reason?: string; reviewedBy: string;
}) {
  if (!mongoose.Types.ObjectId.isValid(params.purchaseOrderId) || !mongoose.Types.ObjectId.isValid(params.shipmentId)) {
    throw new ErpError(400, 'INVALID_PO_SHIPMENT', 'Invalid PO or shipment ID.');
  }
  if (!params.revision || !['record', 'reject'].includes(params.action) ||
      (params.action === 'reject' && !params.reason?.trim())) {
    throw new ErpError(400, 'INVALID_COST_REVIEW', 'Select a report revision and provide a rejection reason if applicable.');
  }
  return withTransaction(async session => {
    const po: any = await PurchaseOrder.findOne({ _id: params.purchaseOrderId, tenantId: params.tenantId }).session(session);
    if (!po) throw new ErpError(404, 'PO_NOT_FOUND', 'Purchase order not found.');
    const shipment: any = await PurchaseShipment.findOne({
      _id: params.shipmentId, purchaseOrderId: po._id, tenantId: params.tenantId,
    }).session(session);
    const report = shipment?.staffCostReport;
    if (!report || report.revision !== params.revision) throw new ErpError(409, 'STALE_COST_REPORT', 'Refresh the report before review.');
    if (report.status === 'RECORDED' && params.action === 'record') return shipment;
    if (report.status !== 'PENDING_REVIEW') throw new ErpError(409, 'COST_REPORT_NOT_PENDING', 'This report has already been reviewed.');
    const before = shipment.toObject();
    if (params.action === 'record') {
      if (normalizePoStatus(po.status) === 'CANCELLED') throw new ErpError(409, 'PO_CANCELLED', 'Cannot record expenses on a cancelled PO.');
      const amounts = parsePoCostAmounts(Object.fromEntries(PO_COST_CATEGORIES.filter(key => (report.amountsPaise?.[key] ?? 0) > 0).map(key => [key, report.amountsPaise[key]])));
      // Existing manual entries for the same shipment/category must be reconciled by Admin first.
      const equivalentCategories = new Set<string>(Object.keys(amounts));
      if (amounts.freight || amounts.own_vehicle_fuel) {
        ['freight', 'transport', 'truck_rent', 'vehicle_rental', 'own_vehicle_fuel'].forEach(key => equivalentCategories.add(key));
      }
      if (amounts.loading || amounts.unloading) equivalentCategories.add('labour');
      const existing = await PurchaseExpense.findOne({
        tenantId: params.tenantId, purchaseOrderId: po._id, shipmentId: shipment._id, category: { $in: [...equivalentCategories] }, status: { $ne: 'REVERSED' },
      }).session(session);
      if (existing) throw new ErpError(409, 'LOGISTICS_EXPENSE_EXISTS', 'An expense already exists for this shipment/category. Reconcile it before recording the report.');
      const expenseIds: string[] = [];
      for (const category of PO_COST_CATEGORIES) {
        const amountPaise = amounts[category];
        if (!amountPaise) continue;
        const { expense } = await addPurchaseOrderExpense({
          tenantId: params.tenantId, purchaseOrderId: String(po._id), shipmentId: String(shipment._id),
          category, amount: amountPaise / 100, paymentStatus: 'unpaid', paymentMethod: 'Credit',
          expenseDate: report.reportedAt,
          notes: ('Staff logistics report: ' + (report.notes || '')).trim(),
          vehicleDetails: { ownership: shipment.ownership, vehicleType: shipment.vehicleType, vehicleNumber: shipment.vehicleNumber, driverName: shipment.driverName, driverPhone: shipment.driverPhone, from: shipment.supplierLoadingLocation, to: shipment.shopUnloadingLocation },
          idempotencyKey: 'staff-po-cost:' + report.revision + ':' + category, createdBy: params.reviewedBy,
        }, session);
        expenseIds.push(String(expense._id));
      }
      report.expenseIds = expenseIds;
      report.status = 'RECORDED';
    } else {
      report.status = 'REJECTED';
      report.reviewReason = params.reason?.trim().slice(0, 500);
    }
    report.reviewedBy = params.reviewedBy;
    report.reviewedAt = new Date();
    await shipment.save({ session });
    await logAudit({ tenantId: params.tenantId, action: 'STAFF_PO_COST_' + params.action.toUpperCase(), userId: params.reviewedBy, collection: 'purchaseshipments', documentId: shipment._id, before, after: shipment.toObject(), session });
    return shipment;
  });
}
