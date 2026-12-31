import PDFDocument from 'pdfkit';
import { registerFonts, drawMixedText } from './invoicePdfService.js';
import { safeBatchSellingDetails } from './batchPricing.js';
import { computeBaseUnitsPerPackage } from '../utils/packageConversion.js';

export function batchPriceListRow(p: any, b: any) {
  const factor = computeBaseUnitsPerPackage(p);
  const available = Number(b?.availableQuantity ?? b?.quantity ?? 0);
  return {
    productId: String(p._id), productName: p.name, code: p.code, company: p.company, brand: String(p.brand || "").trim() || String(p.company || "").trim(), category: p.category,
    productActive: p.isActive !== false,
    packageType: p.packageType, packSize: p.packSize, baseStockUnit: p.baseStockUnit, baseUnitsPerPackage: factor,
    batchId: b ? String(b._id) : null, batchNumber: b?.batchNumber ?? null, manufacturerBatchNumber: b?.manufacturerBatchNumber ?? null,
    receivedDate: b?.receivedDate ?? null, manufactureDate: b?.manufactureDate ?? null, expiryDate: b?.expiryDate ?? null,
    availableQuantity: available, receivedQuantity: b?.receivedQuantity ?? b?.purchasedQuantity ?? null,
    soldQuantity: b?.soldQuantity ?? 0, returnedQuantity: b?.returnedQuantity ?? 0,
    availablePackages: factor > 0 ? Math.round(available / factor * 1e6) / 1e6 : null,
    stockStatus: b?.expiryDate && new Date(b.expiryDate).getTime() <= Date.now() && b?.status === 'active' ? 'expired' : b?.status ?? 'no_batch', ownershipType: b?.ownershipType ?? null,
    usageInstructions: p.usageInstructions ? { purpose: p.usageInstructions.purpose, dosage: p.usageInstructions.dosage, applicationMethod: p.usageInstructions.applicationMethod, timing: p.usageInstructions.timing, mixingInstructions: p.usageInstructions.mixingInstructions, precautions: p.usageInstructions.precautions } : null,
    ...safeBatchSellingDetails(p, b),
  };
}

export function renderBatchPriceList(rows: ReturnType<typeof batchPriceListRow>[], category: string): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4', margin: 38, autoFirstPage: false });
  registerFonts(doc);
  const price = (v: any) => v == null ? '-' : 'Rs. ' + (v / 100).toFixed(2);
  const date = (v: any) => v ? new Date(v).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '-';
  const pct = (v: any) => v == null ? '-' : v + '%';
  const val = (v: any) => v == null || v === '' ? '-' : String(v);
  let n = 0;
  const page = () => {
    doc.addPage(); n++;
    doc.font('Helvetica-Bold').fontSize(17).fillColor('#173c60').text('KAKATIYA AQUA NEEDS');
    doc.font('Helvetica').fontSize(10).fillColor('#455468').text('Batch-wise selling price & stock list | ' + category);
    doc.text('Generated: ' + new Date().toLocaleString('en-IN', {timeZone:'Asia/Kolkata'}) + ' | Page ' + n);
    doc.fontSize(9).text('Selling rates include GST, per package. Review required = not approved for billing.');
    doc.moveDown(0.7);
  };
  page();
  if (!rows.length) doc.text('No matching products / batches.');
  for (const r of rows) {
    const head = [r.productName, r.code, r.company, r.category].filter(Boolean).join(' | ');
    const fields = [
      'Batch: ' + val(r.batchNumber) + ' | Mfg batch: ' + val(r.manufacturerBatchNumber) + ' | ' + val(r.stockStatus) + ' / ' + val(r.ownershipType),
      'Received: ' + date(r.receivedDate) + ' | Mfg: ' + date(r.manufactureDate) + ' | Expiry: ' + date(r.expiryDate),
      'Pack: ' + val(r.packageType) + ' (' + val(r.baseUnitsPerPackage) + ' ' + val(r.baseStockUnit) + ') | HSN: ' + val(r.hsnCode) + ' | Sales GST: ' + pct(r.saleGstRate),
      'Available: ' + val(r.availableQuantity) + ' ' + val(r.baseStockUnit) + ' / ' + val(r.availablePackages) + ' packs | Received: ' + val(r.receivedQuantity) + ' | Sold: ' + val(r.soldQuantity) + ' | Returned: ' + val(r.returnedQuantity),
      'MRP: ' + price(r.sellingMrpPaise) + ' | Cash: ' + price(r.cashSellingRatePaise) + ' (' + pct(r.cashSellingDiscountPercent) + ' off) | Credit: ' + price(r.creditSellingRatePaise) + ' (' + pct(r.creditSellingDiscountPercent) + ' off)',
      'Pricing: ' + val(r.pricingStatus) + ' | Source: ' + val(r.priceSource),
      ...Object.entries(r.usageInstructions ?? {}).filter(([,v])=>v).map(([k,v])=>k + ': ' + String(v)),
    ];
    const width = doc.page.width - 76;
    doc.font('Helvetica-Bold').fontSize(11);
    const height = doc.heightOfString(head,{width}) + 8 + fields.reduce((s,f)=>s+doc.font('Helvetica').fontSize(9).heightOfString(f,{width})+2,0);
    if (doc.y + Math.min(height, 640) > doc.page.height - 42) page();
    drawMixedText(doc, head, 38, doc.y, {width,bold:true,fontSize:11,color:'#173c60'});
    for (const f of fields) drawMixedText(doc, f, 38, doc.y, {width,fontSize:9,color:'#243447'});
    doc.moveDown(0.5);
    doc.strokeColor('#d4dce3').moveTo(38,doc.y).lineTo(doc.page.width-38,doc.y).stroke();
    doc.moveDown(0.6);
  }
  return doc;
}
