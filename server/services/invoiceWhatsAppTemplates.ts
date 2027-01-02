/** Exact approved Meta Utility bodies for Kakatiya Aqua Needs (Telugu). */
export const CASH_INVOICE_TEMPLATE = 'kakatiya_invoice_pdf_utility';
export const CREDIT_INVOICE_TEMPLATE = 'kakatiya_credit_invoice_utility';
export const CASH_INVOICE_BODY_TE = `నమస్కారం {{1}} గారు,

కాకతీయ ఆక్వా నీడ్స్‌లో కొనుగోలు చేసినందుకు ధన్యవాదాలు.

బిల్లు సంఖ్య: {{2}}
బిల్లు తేదీ: {{3}}
మొత్తం బిల్లు: రూ. {{4}}
చెల్లింపు విధానం: {{5}}

మీ కొనుగోలు బిల్లు జతచేయబడింది.

ధన్యవాదాలు.`;
export const CREDIT_INVOICE_BODY_TE = `నమస్కారం {{1}} గారు,

కాకతీయ ఆక్వా నీడ్స్‌లో మీ కొనుగోలు వివరాలు:

బిల్లు రకం: అప్పు బిల్లు (Credit)
బిల్లు సంఖ్య: {{2}}
బిల్లు తేదీ: {{3}}
బిల్లు మొత్తం: రూ. {{4}}
చెల్లించాల్సిన బాకీ: రూ. {{5}}

మీ పూర్తి కొనుగోలు వివరాలు జతచేసిన బిల్లులో చూడగలరు.

ధన్యవాదాలు.`;

const normalize = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
export function dualInvoiceConfig(env = process.env) {
  const cashName = (env.WHATSAPP_INVOICE_TEMPLATE_NAME || CASH_INVOICE_TEMPLATE).trim();
  const cashLang = (env.WHATSAPP_INVOICE_TEMPLATE_LANG || 'en').trim();
  const creditName = (env.WHATSAPP_CREDIT_INVOICE_TEMPLATE_NAME || CREDIT_INVOICE_TEMPLATE).trim();
  const creditLang = (env.WHATSAPP_CREDIT_INVOICE_TEMPLATE_LANG || 'te').trim();
  return { enabled: cashLang === 'te' || !!env.WHATSAPP_CREDIT_INVOICE_TEMPLATE_NAME,
    cashName, cashLang, creditName, creditLang,
    valid: cashName === CASH_INVOICE_TEMPLATE && cashLang === 'te' && creditName === CREDIT_INVOICE_TEMPLATE && creditLang === 'te' };
}
export function isCreditInvoice(inv: any): boolean {
  return String(inv?.billingMode || '').toLowerCase() === 'credit' ||
    String(inv?.paymentMode || '').toLowerCase() === 'credit' ||
    Number(inv?.creditAmountPaise ?? Number(inv?.creditAmount || 0) * 100) > 0 ||
    Boolean(inv?.paymentDeferred && inv?.paymentStatus === 'unpaid');
}
export function teluguInvoiceKind(name: string, language: string): 'cash' | 'credit' | undefined {
  return language === 'te' ? name === CASH_INVOICE_TEMPLATE ? 'cash' : name === CREDIT_INVOICE_TEMPLATE ? 'credit' : undefined : undefined;
}
export function matchesTeluguInvoiceTemplate(tpl: any, name: string, language: string): boolean {
  const kind = teluguInvoiceKind(name, language);
  if (!kind || tpl?.name !== name || tpl.language !== language || tpl.category !== 'UTILITY' || tpl.status !== 'APPROVED') return false;
  const comps = Array.isArray(tpl.components) ? tpl.components : [];
  const header = comps.filter((c: any) => c.type === 'HEADER');
  const body = comps.filter((c: any) => c.type === 'BODY');
  return tpl.parameter_format !== 'NAMED' && header.length === 1 && header[0].format === 'DOCUMENT' &&
    body.length === 1 && normalize(body[0].text) === normalize(kind === 'cash' ? CASH_INVOICE_BODY_TE : CREDIT_INVOICE_BODY_TE) &&
    comps.every((c: any) => ['HEADER', 'BODY', 'FOOTER'].includes(c.type)) &&
    comps.filter((c: any) => c.type === 'FOOTER').length <= 1;
}
export function teluguPaymentMode(raw: string): string {
  const labels: Record<string, string> = { cash: 'నగదు', upi: 'యూపీఐ', bank: 'బ్యాంక్', mixed: 'మిశ్రమ చెల్లింపు', credit: 'అప్పు' };
  return labels[raw.trim().toLowerCase()] || raw || 'చెల్లింపు విధానం నమోదు కాలేదు';
}
export function buildTeluguInvoiceParams(kind: 'cash' | 'credit', p: {
  customerName: string; invoiceNumber: string; dateLabel: string; netPayable: string; paymentMode: string; accountOutstanding?: number;
}): string[] {
  if (kind === 'credit' && (p.accountOutstanding == null || !Number.isFinite(p.accountOutstanding))) throw new Error('Farmer account outstanding unavailable; invoice not sent.');
  const value = kind === 'credit' ? Math.max(0, p.accountOutstanding!).toFixed(2) : teluguPaymentMode(p.paymentMode);
  return [p.customerName, p.invoiceNumber, p.dateLabel.replace(/\//g, '-'), p.netPayable, value].map(s => String(s).replace(/\s+/g, ' ').trim() || '—');
}
