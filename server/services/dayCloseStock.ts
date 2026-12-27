import { createHash } from 'node:crypto';
import { computeBaseUnitsPerPackage, formatPackageLabel, isValidPackageType, validateProductUnitConfig } from '../utils/packageConversion.js';

export const stockRound = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export interface DayCloseStockRow {
  productId: string;
  productName: string;
  code: string;
  category: string;
  unit: string;
  // Frozen display metadata. All *Qty fields remain in stock base units.
  packageLabel?: string;
  baseUnitsPerPackage?: number;
  openingQty: number;
  receivedQty: number;
  soldQty: number;
  returnedQty: number;
  supplierReturnQty: number;
  damagedQty: number;
  adjustmentQty: number;
  expectedQty: number;
  actualQty?: number;
  variance?: number;
}

export function stockDateBounds(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid business date');
  const utc = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) throw new Error('Invalid business date');
  const start = new Date(utc.getTime() - 330 * 60_000);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

/**
 * Use the same package factor as billing and procurement.
 * Never assume that an old/misconfigured product's base unit is a package.
 */
export function dayClosePackageInfo(product: any): Pick<DayCloseStockRow, 'packageLabel' | 'baseUnitsPerPackage'> {
  const size = Number(product.packSize);
  if (!isValidPackageType(product.packageType) || !Number.isFinite(size) || size <= 0) return {};
  const info = validateProductUnitConfig(product);
  if (!info.valid || !info.effectiveBaseUnit || !info.effectivePackUnit) return {};
  const base = info.effectiveBaseUnit;
  const packUnit = info.effectivePackUnit;
  // The canonical conversion helper tolerates old malformed cross-unit data.
  // Do not present such quantities as a verified package count.
  const family = (u: string) => ['g', 'kg'].includes(u) ? 'mass' : ['L', 'ml'].includes(u) ? 'volume' : 'count';
  const custom = Array.isArray(product.unitConversions) && product.unitConversions.some((c: any) =>
    String(c.unit || '').trim().toLowerCase() === packUnit.toLowerCase() &&
    Number.isFinite(Number(c.factorToBase)) && Number(c.factorToBase) > 0);
  if (family(base) !== 'count' && family(base) !== family(packUnit) && !custom) return {};
  // A container-based stock ledger counts that container, not another container type.
  if (family(base) === 'count' && !['pcs', 'Piece', product.packageType].includes(base)) return {};
  const factor = computeBaseUnitsPerPackage(product);
  if (!Number.isFinite(factor) || factor <= 0) return {};
  return { packageLabel: formatPackageLabel(product), baseUnitsPerPackage: factor };
}

/** Quantities in canonical product base units. Only stock-ledger changes are counted. */
export function buildDayCloseStockRows(products: any[], movements: any[]): DayCloseStockRow[] {
  const grouped = new Map<string, any[]>();
  for (const m of movements) {
    const key = String(m.productId);
    const list = grouped.get(key) || [];
    list.push(m);
    grouped.set(key, list);
  }
  const rows: DayCloseStockRow[] = [];
  for (const p of products) {
    const productId = String(p._id);
    const list = grouped.get(productId) || [];
    const expectedQty = stockRound(Number(p.stockQuantity ?? 0));
    if (!Number.isFinite(expectedQty)) throw new Error('Invalid product stock quantity');
    if (p.isActive === false && expectedQty === 0 && !list.length) continue;
    const row: DayCloseStockRow = {
      productId, productName: String(p.name || productId), code: String(p.code || ''),
      category: String(p.category || ''), unit: String(p.baseStockUnit || p.unit || 'unit'),
      ...dayClosePackageInfo(p),
      openingQty: 0, receivedQty: 0, soldQty: 0, returnedQty: 0,
      supplierReturnQty: 0, damagedQty: 0, adjustmentQty: 0, expectedQty,
    };
    let net = 0;
    for (const m of list) {
      const delta = Number(m.quantity);
      if (!Number.isFinite(delta)) throw new Error('Invalid stock movement quantity');
      net += delta;
      if (delta > 0 && ['opening_stock', 'purchase_receipt', 'goods_receipt'].includes(m.reason)) row.receivedQty += delta;
      else if (delta < 0 && ['sale_invoice', 'order_delivery'].includes(m.reason)) row.soldQty -= delta;
      else if (delta > 0 && ['sale_return', 'sale_cancel'].includes(m.reason)) row.returnedQty += delta;
      else if (delta < 0 && m.reason === 'supplier_return') row.supplierReturnQty -= delta;
      else if (delta < 0 && ['expiry_writeoff', 'damage_writeoff', 'quarantine_in'].includes(m.reason)) row.damagedQty -= delta;
      else row.adjustmentQty += delta;
    }
    row.openingQty = stockRound(expectedQty - net);
    for (const key of ['receivedQty','soldQty','returnedQty','supplierReturnQty','damagedQty','adjustmentQty'] as const) row[key] = stockRound(row[key]);
    rows.push(row);
    grouped.delete(productId);
  }
  if (grouped.size) throw new Error('Stock movements reference missing products. Contact Admin to reconcile inventory.');
  return rows.sort((a,b) => a.productId.localeCompare(b.productId));
}

export function stockRevision(date: string, rows: DayCloseStockRow[]) {
  const basis = rows.map(({actualQty, variance, ...row}) => row);
  return createHash('sha256').update(JSON.stringify([date, basis])).digest('hex');
}

export function countDayCloseStock(rows: DayCloseStockRow[], raw: unknown, reason: string): DayCloseStockRow[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Physical stock counts are required.');
  const counts = raw as Record<string, unknown>;
  if (Object.keys(counts).length !== rows.length) throw new Error('Count every product explicitly, including zero stock.');
  const saved = rows.map(row => {
    const value = Object.hasOwn(counts, row.productId) ? counts[row.productId] : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Enter a valid physical count for ' + row.productName);
    const actualQty = stockRound(value);
    return { ...row, actualQty, variance: stockRound(actualQty - row.expectedQty) };
  });
  if (saved.some(r => r.variance !== 0) && !reason.trim()) throw new Error('Explain stock shortages or excess before closing.');
  return saved;
}
