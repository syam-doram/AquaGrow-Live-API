import { ErpError } from './erpErrors.js';
export const MAX_AGREEMENT_PDF_BYTES = 2 * 1024 * 1024;
/** Accept actual PDF uploads only. Never fetch arbitrary document URLs server-side. */
export function decodeAgreementPdf(input: unknown): Buffer | undefined {
  if (input == null || input === '') return undefined;
  if (typeof input !== 'string' || input.length > Math.ceil(MAX_AGREEMENT_PDF_BYTES / 3) * 4 + 64) {
    throw new ErpError(400, 'INVALID_AGREEMENT_PDF', 'Signed agreement PDF must be 2 MB or smaller.');
  }
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input);
  if (!match) throw new ErpError(400, 'INVALID_AGREEMENT_PDF', 'Upload a signed PDF document.');
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length > MAX_AGREEMENT_PDF_BYTES || bytes.toString('ascii', 0, 5) !== '%PDF-' || !bytes.subarray(-2048).includes(Buffer.from('%%EOF'))) {
    throw new ErpError(400, 'INVALID_AGREEMENT_PDF', 'Invalid or oversized PDF document.');
  }
  return bytes;
}
export function selectSignedCultureAgreement(farmer: any, culture: any, now = new Date()) {
  if (!farmer?.isActive || culture?.status !== 'active' || String(culture.farmerId) !== String(farmer._id)) return undefined;
  const valid = (farmer.agreementDocs || []).filter((d: any) =>
    d.documentType === 'credit_agreement' && d.status === 'verified' && d.hasSignedPdf === true &&
    d.documentNumber && d.signedAt && Number.isFinite(new Date(d.signedAt).getTime()) && new Date(d.signedAt) <= now &&
    (!d.validUntil || new Date(d.validUntil) >= now) && (!d.cultureId || String(d.cultureId) === String(culture._id)));
  return valid.sort((a: any, b: any) => Number(Boolean(b.cultureId)) - Number(Boolean(a.cultureId)) || new Date(b.signedAt).getTime() - new Date(a.signedAt).getTime())[0];
}

/** Preserve the exact upload bytes when MongoDB returns BSON Binary instead of a Node Buffer. */
export function storedAgreementBytes(doc: any): Buffer | undefined {
  if (!doc?.pdf || !Number.isSafeInteger(doc.sizeBytes) || doc.sizeBytes <= 0 || doc.sizeBytes > MAX_AGREEMENT_PDF_BYTES) return undefined;
  const raw = Buffer.isBuffer(doc.pdf) ? doc.pdf : Buffer.from(typeof doc.pdf.value === 'function' ? doc.pdf.value() : doc.pdf.buffer || doc.pdf);
  if (raw.length < doc.sizeBytes) return undefined;
  const bytes = raw.subarray(0, doc.sizeBytes);
  if (bytes.toString('ascii', 0, 5) !== '%PDF-' || !bytes.subarray(-2048).includes(Buffer.from('%%EOF'))) return undefined;
  return bytes;
}
