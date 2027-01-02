import assert from 'node:assert/strict';
import test from 'node:test';
import { CASH_INVOICE_BODY_TE, CREDIT_INVOICE_BODY_TE, CASH_INVOICE_TEMPLATE, CREDIT_INVOICE_TEMPLATE, buildTeluguInvoiceParams, dualInvoiceConfig, isCreditInvoice, matchesTeluguInvoiceTemplate } from '../services/invoiceWhatsAppTemplates.js';
import { WhatsAppService } from '../services/whatsappService.js';
const metaTemplate = (name: string, text: string) => ({ name, language: 'te', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'HEADER', format: 'DOCUMENT' }, { type: 'BODY', text }] });
const env = { WHATSAPP_INVOICE_TEMPLATE_NAME: CASH_INVOICE_TEMPLATE, WHATSAPP_INVOICE_TEMPLATE_LANG: 'te', WHATSAPP_CREDIT_INVOICE_TEMPLATE_NAME: CREDIT_INVOICE_TEMPLATE, WHATSAPP_CREDIT_INVOICE_TEMPLATE_LANG: 'te' };
const values = { customerName: 'సురేంద్ర', invoiceNumber: 'INV-20270102-0002', dateLabel: '02/01/2027', netPayable: '5680.84', paymentMode: 'UPI', accountOutstanding: 15680.84 };

test('routing is based on original billing type or credit component, never paid status alone', () => {
  assert.equal(dualInvoiceConfig(env).valid, true);
  assert.equal(isCreditInvoice({ billingMode: 'cash', paymentMode: 'UPI', creditAmountPaise: 0 }), false);
  assert.equal(isCreditInvoice({ billingMode: 'credit', paymentStatus: 'paid', creditAmountPaise: 0 }), true);
  assert.equal(isCreditInvoice({ billingMode: 'cash', paymentMode: 'Mixed', creditAmountPaise: 30000 }), true);
  assert.equal(isCreditInvoice({ billingMode: 'cash', paymentMode: 'Mixed', creditAmountPaise: 0 }), false);
  assert.equal(isCreditInvoice({ paymentDeferred: true, paymentStatus: 'unpaid' }), true);
});

test('exact 5 fields: no paid total; credit uses full current account outstanding', () => {
  assert.deepEqual(buildTeluguInvoiceParams('cash', values), ['సురేంద్ర', 'INV-20270102-0002', '02-01-2027', '5680.84', 'యూపీఐ']);
  assert.deepEqual(buildTeluguInvoiceParams('credit', values), ['సురేంద్ర', 'INV-20270102-0002', '02-01-2027', '5680.84', '15680.84']);
  assert.throws(() => buildTeluguInvoiceParams('credit', { ...values, accountOutstanding: undefined }), /outstanding unavailable/);
});

test('strict Meta verification rejects swapped body, missing DOCUMENT, wrong language, and unapproved template', () => {
  const cash = metaTemplate(CASH_INVOICE_TEMPLATE, CASH_INVOICE_BODY_TE);
  const credit = metaTemplate(CREDIT_INVOICE_TEMPLATE, CREDIT_INVOICE_BODY_TE);
  assert.ok(matchesTeluguInvoiceTemplate(cash, CASH_INVOICE_TEMPLATE, 'te'));
  assert.ok(matchesTeluguInvoiceTemplate(credit, CREDIT_INVOICE_TEMPLATE, 'te'));
  assert.equal(matchesTeluguInvoiceTemplate({ ...credit, status: 'PENDING' }, CREDIT_INVOICE_TEMPLATE, 'te'), false);
  assert.equal(matchesTeluguInvoiceTemplate({ ...cash, components: credit.components }, CASH_INVOICE_TEMPLATE, 'te'), false);
  assert.equal(matchesTeluguInvoiceTemplate({ ...credit, components: [{ type: 'HEADER', format: 'TEXT' }, credit.components[1]] }, CREDIT_INVOICE_TEMPLATE, 'te'), false);
  assert.equal(matchesTeluguInvoiceTemplate({ ...credit, language: 'tel' }, CREDIT_INVOICE_TEMPLATE, 'te'), false);
});

test('real dispatcher selects matching Telugu PDF template; rejects unapproved, no upload or send', async t => {
  t.mock.method(WhatsAppService as any, 'fetchMetaGraphGet', async (route: string) => {
    assert.match(route, /message_templates\?name=/);
    return { ok: true, data: { data: [
      metaTemplate(CASH_INVOICE_TEMPLATE, CASH_INVOICE_BODY_TE),
      metaTemplate(CREDIT_INVOICE_TEMPLATE, CREDIT_INVOICE_BODY_TE),
    ] } };
  });
  const upload = t.mock.method(WhatsAppService, 'uploadPdfMedia', async () => ({ ok: true as const, mediaId: 'test-media' }));
  const messages: any[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, req: any) => {
    messages.push(JSON.parse(req.body));
    return new Response(JSON.stringify({ messages: [{ id: 'mock-wamid' }] }), {status: 200, headers: { 'Content-Type': 'application/json' }});
  });
  const backup = { ...process.env };
  try {
    Object.assign(process.env, env, { WHATSAPP_API_TOKEN: 'mock-token', WHATSAPP_PHONE_NUMBER_ID: '123456789', WHATSAPP_WABA_ID: '987654321' });
    const base = { phoneNumber: '919876543210', pdfBuffer: Buffer.from('%PDF'), filename: 'invoice.pdf', fallbackContent: 'fallback', settings: { utilityTemplateApproved: false, useDocumentCswFallback: true }, templateParams: { ...values, shopName: 'Kakatiya Aqua Needs', documentTitle: 'Bill', paymentStatus: 'PAID', paidAmount: '0.00', balanceDue: '5680.84' } };
    const cash = await (WhatsAppService as any).dispatchInvoiceOverCloudApi({ ...base, templateParams: { ...base.templateParams, creditInvoice: false } });
    const credit = await (WhatsAppService as any).dispatchInvoiceOverCloudApi({ ...base, templateParams: { ...base.templateParams, creditInvoice: true } });
    assert.equal(cash.ok, true);
    assert.equal(credit.ok, true);
    assert.equal(messages[0].template.name, CASH_INVOICE_TEMPLATE);
    assert.equal(messages[1].template.name, CREDIT_INVOICE_TEMPLATE);
    assert.equal(messages[1].template.components[0].parameters[0].document.id, 'test-media');
    assert.deepEqual(messages[1].template.components[1].parameters.map((p: any) => p.text), buildTeluguInvoiceParams('credit', values));
    t.mock.method(WhatsAppService as any, 'fetchMetaGraphGet', async () => ({ ok: true, data: { data: [] } }));
    const failed = await (WhatsAppService as any).dispatchInvoiceOverCloudApi({ ...base, templateParams: { ...base.templateParams, creditInvoice: true } });
    assert.equal(failed.ok, false);
    assert.equal(upload.mock.callCount(), 2);
    assert.equal(messages.length, 2);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in backup)) delete process.env[key];
    Object.assign(process.env, backup);
  }
});

test('post-commit auto trigger dispatches exactly once per invoice key, only when consent and admin enabled', async t => {
  let consent = true, auto = true;
  t.mock.method(WhatsAppService as any, 'prepareInvoiceContext', async () => ({consent, manualShareText: 'offline', waMeUrl: 'https://wa.me/'}));
  t.mock.method(WhatsAppService, 'getGlobalAutomationSettings', async () => ({
    autoSendInvoiceOnBilling: auto, requireCustomerConsent: false,
    utilityTemplateApproved: false, dualInvoiceTemplates: true,
  } as any));
  const sent = t.mock.method(WhatsAppService, 'sendInvoiceById', async (_id: string, opts: any) => {
    assert.equal(opts.dispatchKey, 'invoice_auto:bill-id');
    assert.equal(opts.autoTriggered, true);
    return { status: 'sent' } as any;
  });
  assert.equal((await WhatsAppService.triggerAutoInvoiceIfEligible('bill-id')).status, 'sent');
  consent = false;
  assert.equal((await WhatsAppService.triggerAutoInvoiceIfEligible('bill-id')).status, 'skipped_not_opted_in');
  consent = true; auto = false;
  assert.equal((await WhatsAppService.triggerAutoInvoiceIfEligible('bill-id')).status, 'disabled_by_admin');
  assert.equal(sent.mock.callCount(), 1);
});
