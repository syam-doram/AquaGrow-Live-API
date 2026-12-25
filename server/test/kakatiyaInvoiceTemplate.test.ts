import assert from 'node:assert/strict';
import test from 'node:test';
import { WhatsAppService } from '../services/whatsappService.js';
import { WhatsAppAlertSetting, WhatsAppTemplate } from '../models/whatsapp.js';

const body = `Dear {{1}},

Thank you for your purchase from KAKATIYA AQUA NEEDS.

Invoice Number: {{2}}
Invoice Date: {{3}}
Total Amount: Rs. {{4}}
Paid Amount: Rs. {{5}}
Balance Due: Rs. {{6}}
Payment Mode: {{7}}

Please find your invoice attached as a PDF.

For any invoice-related queries, please contact us.`;

test('new Kakatiya PDF template requires real DOCUMENT, exact body and language; sends correct financial values', async (t) => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  process.env.WHATSAPP_API_TOKEN = 'synthetic-test-only-token';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '11111';
  process.env.WHATSAPP_WABA_ID = '22222';

  const doc: any = {
    utilityTemplateName: 'kakatiya_invoice_pdf_utility',
    utilityTemplateLanguage: 'en',
    autoSendInvoiceOnBilling: true,
    requireCustomerConsent: true,
    metaTemplateVerifiedApproved: true, // old approval must be refreshed
    metaTemplateVerifiedName: 'kakatiya_invoice_pdf_utility',
    metaTemplateVerifiedLanguage: 'en',
  };
  t.mock.method(WhatsAppAlertSetting, 'findOne', (filter: any) => ({
    lean: async () => filter.alertType === 'whatsapp_global' ? doc : null,
  }));
  t.mock.method(WhatsAppAlertSetting, 'findOneAndUpdate', async (_filter: any, updates: any) => {
    Object.assign(doc, updates.$set);
    return doc;
  });
  t.mock.method(WhatsAppTemplate, 'findOneAndUpdate', async () => null);

  let format = 'TEXT';
  let actualBody = body;
  let language = 'en';
  t.mock.method(WhatsAppService as any, 'fetchMetaGraphGet', async (path: string) => {
    if (path.includes('message_templates')) {
      return { ok: true, data: { data: [
        { name: 'kakatiya_invoice_pdf_utility', status: 'APPROVED', category: 'UTILITY', language,
          components: [{ type: 'HEADER', format }, { type: 'BODY', text: actualBody }] },
        { name: 'hello_world', status: 'APPROVED', category: 'UTILITY', language: 'en_US',
          components: [{ type: 'BODY', text: 'Hello' }] },
      ] } };
    }
    return { ok: true, data: { id: 'mock', name: 'Mock' } };
  });

  assert.equal((await WhatsAppService.getGlobalAutomationSettings()).utilityTemplateApproved, false);
  let diag = await WhatsAppService.runMetaDiagnostics();
  assert.equal(diag.checks.template.approved, true);
  assert.equal(diag.checks.template.invoicePayloadCompatible, false);
  assert.equal((await WhatsAppService.getGlobalAutomationSettings()).utilityTemplateApproved, false);

  format = 'DOCUMENT';
  actualBody = body.replace('Invoice Number: {{2}}', 'Invoice Number: {{3}}');
  diag = await WhatsAppService.runMetaDiagnostics();
  assert.equal(diag.checks.template.invoicePayloadCompatible, false);
  actualBody = body;
  language = 'en_US';
  diag = await WhatsAppService.runMetaDiagnostics();
  assert.equal(diag.checks.template.invoicePayloadCompatible, false);
  language = 'en';
  diag = await WhatsAppService.runMetaDiagnostics();
  assert.equal(diag.checks.template.invoicePayloadCompatible, true);
  assert.equal((await WhatsAppService.getGlobalAutomationSettings()).utilityTemplateApproved, true);
  await WhatsAppService.runMetaDiagnostics({ templateName: 'hello_world' });
  assert.equal((await WhatsAppService.getGlobalAutomationSettings()).utilityTemplateApproved, true);

  const outbound: any[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: any) => {
    if (url.endsWith('/media')) return new Response(JSON.stringify({ id: 'test-media' }), { status: 200 });
    outbound.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ messages: [{ id: 'test-wamid' }] }), { status: 200 });
  });
  const params = {
    phoneNumber: '9876543210',
    pdfBuffer: Buffer.from('%PDF-1.4 test'),
    filename: 'INV-TEST.pdf',
    fallbackContent: '',
    templateParams: {
      customerName: 'Test Farmer', shopName: 'KAKATIYA AQUA NEEDS', documentTitle: 'TAX INVOICE',
      invoiceNumber: 'INV-TEST', dateLabel: '25-12-2026', netPayable: '5680.84',
      paidAmount: '2000.00', balanceDue: '3680.84', paymentMode: 'Mixed', paymentStatus: 'PARTIAL',
    },
    settings: await WhatsAppService.getGlobalAutomationSettings(),
  };
  const result = await (WhatsAppService as any).dispatchInvoiceOverCloudApi(params);
  assert.equal(result.ok, true);
  assert.equal(outbound[0].template.components[0].parameters[0].document.id, 'test-media');
  assert.deepEqual(outbound[0].template.components[1].parameters.map((p: any) => p.text), [
    'Test Farmer', 'INV-TEST', '25-12-2026', '5680.84', '2000.00', '3680.84', 'Mixed',
  ]);
  // Text header must not cause an outbound send pretending to have a PDF after verification refresh.
  format = 'TEXT';
  await WhatsAppService.runMetaDiagnostics();
  const blocked = await (WhatsAppService as any).dispatchInvoiceOverCloudApi({
    ...params, settings: await WhatsAppService.getGlobalAutomationSettings(),
  });
  assert.equal(blocked.ok, false);
  assert.equal(outbound.length, 1);
});
