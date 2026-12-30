/**
 * Stock Inward & Reconciliation Route
 * ─────────────────────────────────────────────────────────────────────────────
 * Supports PO-first staff receiving with present/history and operational logistics.
 * Multi-product, multi-batch Supplier Invoice submission FOR REVIEW (no stock change),
 * PO-vs-Invoice reconciliation, Admin discrepancy resolution, and Atomic GRN Posting.
 *
 * Mounted at /api/shop/stock-inward, /api/stock-inward, /api/v1/shop/stock-inward
 */
import express from 'express';
import mongoose from 'mongoose';
import { PurchaseOrder } from '../models/purchaseOrder.js';
import { PurchaseShipment } from '../models/purchaseShipment.js';
import { PurchaseExpense } from '../models/purchaseExpense.js';
import { upsertPurchaseShipmentLogistics } from '../services/procurementService.js';
import { parsePoCostAmounts } from '../utils/poCostReport.js';
import { parseReceivingVehicle } from '../utils/poReceivingVehicle.js';
import { SupplierPurchaseInvoice } from '../models/supplierPurchaseInvoice.js';
import {
  authenticate,
  requireAnyAdmin,
  requireFinancialAccess,
  requirePermission,
} from '../middleware/auth.js';
import {
  isFinancialAuthorized,
  serializePurchaseOrder,
  serializePurchaseShipment,
  serializeSupplierPurchaseInvoice,
  serializeSupplierPurchaseInvoices,
} from '../utils/serializer.js';
import {
  getPendingPurchaseOrdersForInward,
  getStockInwardBootstrap,
  postSupplierInvoiceGrn,
  rejectSupplierInvoice,
  resolveSupplierInvoiceDiscrepancies,
  submitSupplierPurchaseInvoice,
} from '../services/stockInwardService.js';
import { sendErpError } from '../services/erpErrors.js';
import { getPreviousReceivingBatches } from '../services/stockInwardBatchHistory.js';

const router = express.Router();
router.use(authenticate);

// ── GET /bootstrap — active Suppliers, CompanyMaster brands, Product Master ─
router.get('/bootstrap', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    const data = await getStockInwardBootstrap({ userRole: req.user?.role });
    res.json(data);
  } catch (err) {
    sendErpError(res, err, '[stock-inward bootstrap GET]');
  }
});

// ── GET /pending-pos — pending POs filtered optionally by supplierId ──────────
router.get('/pending-pos', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    const pos = await getPendingPurchaseOrdersForInward({
      supplierId: req.query.supplierId ? String(req.query.supplierId) : undefined,
      userRole: req.user?.role, tenantId: req.user?.tenantId || 'shop',
    });
    res.json(pos);
  } catch (err) {
    sendErpError(res, err, '[stock-inward pending-pos GET]');
  }
});

// Terminal POs remain inspectable even if no supplier invoice was submitted.
router.get('/history-pos', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    res.json(await getPendingPurchaseOrdersForInward({ history: true, tenantId: req.user?.tenantId || 'shop', userRole: req.user?.role }));
  } catch (err) { sendErpError(res, err, '[stock-inward history-pos GET]'); }
});

// Prior printed batches for the selected PO product, including depleted history.
router.get('/pos/:id/products/:productId/previous-batches',
  requirePermission('purchases:view', 'purchases:receive'), async (req: any, res) => {
    try {
      const rows = await getPreviousReceivingBatches(req.user?.tenantId || 'shop', req.params.id, req.params.productId);
      res.set('Cache-Control', 'no-store');
      res.json(rows);
    } catch (err) {
      sendErpError(res, err, '[stock-inward previous-batches GET]');
    }
  });

// Staff-only receiving workspace: operational shipment details and reported costs.
// Never call financial logistics expense/payment handlers from these routes.
router.get('/pos/:id/logistics', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid PO ID.' });
    const tenantId = req.user?.tenantId || 'shop';
    const po: any = await PurchaseOrder.findOne({ _id: req.params.id, tenantId }).lean();
    if (!po) return res.status(404).json({ error: 'Purchase order not found.' });
    const [shipments, costs] = await Promise.all([
      PurchaseShipment.find({ purchaseOrderId: po._id, tenantId }).sort({ createdAt: -1 }).lean(),
      PurchaseExpense.find({
        purchaseOrderId: po._id, tenantId, status: { $ne: 'REVERSED' },
        category: { $in: ['freight', 'transport', 'truck_rent', 'own_vehicle_fuel', 'vehicle_rental', 'loading', 'unloading', 'labour'] },
      }).select('shipmentId category amountPaise expenseDate').sort({ expenseDate: -1 }).lean(),
    ]);
    res.json({
      logisticsStatus: po.logisticsStatus, vehicleDetails: po.vehicleDetails,
      supplierLoadingLocation: po.supplierLoadingLocation, shopUnloadingLocation: po.shopUnloadingLocation,
      shipments: shipments.map(serializePurchaseShipment),
      // Return only operational transport amounts, never wholesale rates, payment accounts or supplier balances.
      recordedTransportCosts: costs.map((cost: any) => ({
        _id: cost._id, shipmentId: cost.shipmentId, category: cost.category,
        amountPaise: cost.amountPaise, expenseDate: cost.expenseDate,
      })),
    });
  } catch (err) { sendErpError(res, err, '[stock-inward logistics GET]'); }
});

// Receiving-only permission: fill a missing vehicle without granting logistics,
// stage control, cost reporting, payments, or the right to replace an existing vehicle.
router.put('/pos/:id/vehicle', requirePermission('purchases:view', 'purchases:receive'), async (req: any, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid PO ID.' });
    }
    const vehicle = parseReceivingVehicle(req.body);
    const { shipment } = await upsertPurchaseShipmentLogistics({
      tenantId: req.user?.tenantId || 'shop', purchaseOrderId: req.params.id,
      ...vehicle, actedBy: req.user.id, staffReceiving: true, staffAddMissingVehicle: true,
    });
    res.json({ shipment: serializePurchaseShipment(shipment) });
  } catch (err) { sendErpError(res, err, '[stock-inward vehicle PUT]'); }
});

router.put('/pos/:id/logistics', requirePermission('purchases:view', 'purchases:logistics:manage'), async (req: any, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id) || (req.body?.shipmentId && !mongoose.Types.ObjectId.isValid(req.body.shipmentId))) {
      return res.status(400).json({ error: 'Invalid PO or shipment ID.' });
    }
    const body = req.body || {};
    const string = (v: unknown, max = 160) => typeof v === 'string' ? v.trim().slice(0, max) : undefined;
    if ((body.ownership !== undefined && !['own', 'hired'].includes(body.ownership)) ||
        (body.vehicleType !== undefined && !['auto', 'mini_lorry', 'lorry', 'truck', 'pickup', 'other'].includes(body.vehicleType)) ||
        (body.logisticsStatus !== undefined && !['awaiting_loading', 'loaded_at_supplier', 'dispatched', 'arrived_at_shop', 'unloaded'].includes(body.logisticsStatus))) {
      return res.status(400).json({ error: 'Invalid vehicle or logistics status.' });
    }
    const staffCostAmounts = body.reportedCostsPaise === undefined ? undefined : parsePoCostAmounts(body.reportedCostsPaise);
    const { shipment } = await upsertPurchaseShipmentLogistics({
      tenantId: req.user?.tenantId || 'shop', purchaseOrderId: req.params.id, shipmentId: body.shipmentId,
      ownership: body.ownership, vehicleType: body.vehicleType, logisticsStatus: body.logisticsStatus,
      vehicleNumber: string(body.vehicleNumber), driverName: string(body.driverName), driverPhone: string(body.driverPhone, 30),
      supplierLoadingLocation: string(body.supplierLoadingLocation), shopUnloadingLocation: string(body.shopUnloadingLocation),
      notes: string(body.notes, 500), actedBy: req.user.id,
      staffReceiving: true, staffCostAmounts, staffCostNotes: string(body.costNotes, 500),
      expectedCostRevision: string(body.expectedCostRevision, 80),
    });
    res.json({ shipment: serializePurchaseShipment(shipment) });
  } catch (err) { sendErpError(res, err, '[stock-inward logistics PUT]'); }
});

// ── GET /invoices — list submitted supplier invoices with reconciliation ──────
router.get('/invoices', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    const filter: any = { tenantId: req.user?.tenantId || 'shop' };
    if (req.query.purchaseOrderId) filter.purchaseOrderId = req.query.purchaseOrderId;
    if (req.query.supplierId) filter.supplierId = req.query.supplierId;
    if (req.query.reviewStatus) filter.reviewStatus = req.query.reviewStatus;
    if (req.query.reconciliationStatus) filter.reconciliationStatus = req.query.reconciliationStatus;
    if (req.query.from || req.query.to) {
      filter.invoiceDate = {};
      if (req.query.from) filter.invoiceDate.$gte = new Date(`${String(req.query.from).slice(0, 10)}T00:00:00.000Z`);
      if (req.query.to) filter.invoiceDate.$lte = new Date(`${String(req.query.to).slice(0, 10)}T23:59:59.999Z`);
    }

    const invoices = await SupplierPurchaseInvoice.find(filter)
      .sort({ createdAt: -1 })
      .limit(Math.min(500, Math.max(1, Number(req.query.limit) || 200)));

    res.json(serializeSupplierPurchaseInvoices(invoices, req.user?.role));
  } catch (err) {
    sendErpError(res, err, '[stock-inward invoices GET]');
  }
});

// ── GET /invoices/:id — detailed invoice reconciliation breakdown ─────────────
router.get('/invoices/:id', requirePermission('purchases:view'), async (req: any, res) => {
  try {
    const invoice = await SupplierPurchaseInvoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ error: 'Supplier invoice not found' });
    res.json(serializeSupplierPurchaseInvoice(invoice, req.user?.role));
  } catch (err) {
    sendErpError(res, err, '[stock-inward invoices GET/:id]');
  }
});

// ── POST /invoices — Staff submits multi-product, multi-batch invoice FOR REVIEW
router.post('/invoices', requirePermission('purchases:receive'), async (req: any, res) => {
  try {
    const {
      supplierId,
      purchaseOrderId,
      invoiceNumber,
      invoiceDate,
      receivedDate,
      attachmentUrl,
      attachmentName,
      invoiceNotes,
      staffFlaggedCommercialIssue,
      staffCommercialIssueNote,
      items,
      idempotencyKey,
    } = req.body;

    const { invoice, _idempotent } = await submitSupplierPurchaseInvoice({
      tenantId: req.user.tenantId || 'shop',
      supplierId,
      purchaseOrderId,
      invoiceNumber,
      invoiceDate,
      receivedDate,
      attachmentUrl,
      attachmentName,
      invoiceNotes,
      staffFlaggedCommercialIssue,
      staffCommercialIssueNote,
      items,
      idempotencyKey: idempotencyKey || req.headers['idempotency-key'],
      submittedBy: req.user.id,
      userRole: req.user?.role,
    });

    const payload = serializeSupplierPurchaseInvoice(invoice, req.user?.role);
    res.status(_idempotent ? 200 : 201).json(_idempotent ? { ...payload, _idempotent: true } : payload);
  } catch (err) {
    sendErpError(res, err, '[stock-inward invoices POST]');
  }
});

// ── POST /invoices/:id/resolve — authorized Admin resolves discrepancies ──────
router.post(
  '/invoices/:id/resolve',
  requireAnyAdmin,
  requireFinancialAccess,
  requirePermission('purchases:rates:view'),
  async (req: any, res) => {
    try {
      const updated = await resolveSupplierInvoiceDiscrepancies({
        tenantId: req.user.tenantId || 'shop',
        invoiceId: req.params.id,
        resolutions: req.body?.resolutions || [],
        adminResolutionNotes: req.body?.adminResolutionNotes,
        resolvedBy: req.user.id,
      });
      res.json(serializeSupplierPurchaseInvoice(updated, req.user?.role));
    } catch (err) {
      sendErpError(res, err, '[stock-inward invoices resolve POST]');
    }
  }
);

// ── POST /invoices/:id/post-grn — authorized Admin posts GRN & increases stock ─
router.post(
  '/invoices/:id/post-grn',
  requireAnyAdmin,
  requirePermission('purchases:receive'),
  async (req: any, res) => {
    try {
      const { goodsReceipt, invoice, purchaseOrder } = await postSupplierInvoiceGrn({
        tenantId: req.user.tenantId || 'shop',
        invoiceId: req.params.id,
        notes: req.body?.notes,
        postedBy: req.user.id,
        isFinancialUser: isFinancialAuthorized(req.user?.role),
      });
      res.status(201).json({
        goodsReceipt,
        invoice: serializeSupplierPurchaseInvoice(invoice, req.user?.role),
        purchaseOrder: serializePurchaseOrder(purchaseOrder, req.user?.role),
      });
    } catch (err) {
      sendErpError(res, err, '[stock-inward invoices post-grn POST]');
    }
  }
);

// ── POST /invoices/:id/reject — authorized Admin rejects submitted invoice ────
router.post(
  '/invoices/:id/reject',
  requireAnyAdmin,
  requirePermission('purchases:receive'),
  async (req: any, res) => {
    try {
      const rejected = await rejectSupplierInvoice({
        tenantId: req.user.tenantId || 'shop',
        invoiceId: req.params.id,
        reason: req.body?.reason,
        rejectedBy: req.user.id,
      });
      res.json(rejected);
    } catch (err) {
      sendErpError(res, err, '[stock-inward invoices reject POST]');
    }
  }
);

export default router;
