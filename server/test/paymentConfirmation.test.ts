import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { ShopFarmer } from '../models/shopFarmer.js';
import { WhatsAppMessage } from '../models/whatsapp.js';
import { WhatsAppService, matchesPaymentConfirmationTemplate, PAYMENT_CONFIRMATION_TEMPLATE, PAYMENT_CONFIRMATION_BODY } from '../services/whatsappService.js';

const template = { name: PAYMENT_CONFIRMATION_TEMPLATE, language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{type:'HEADER',format:'TEXT',text:'Payment Received'},{type:'BODY',text:PAYMENT_CONFIRMATION_BODY}] };
test('only approved exact six-parameter payment template is accepted', () => {
  assert.equal(matchesPaymentConfirmationTemplate(template), true);
  assert.equal(matchesPaymentConfirmationTemplate({...template,status:'PENDING'}),false);
  assert.equal(matchesPaymentConfirmationTemplate({...template,language:'en_US'}),false);
  assert.equal(matchesPaymentConfirmationTemplate({...template,components:[{type:'HEADER',format:'DOCUMENT'}, template.components[1]]}),false);
  assert.equal(matchesPaymentConfirmationTemplate({...template,components:[{type:'BODY',text:PAYMENT_CONFIRMATION_BODY.replace('{{3}}','{{6}}')}]}),false);
});
test('post-commit notification uses final allocated amount, not whole invoice; replay and partial do not send',async t => {
  const prev={...process.env}; t.after(()=>{process.env=prev});
  Object.assign(process.env,{WHATSAPP_API_TOKEN:'test-token',WHATSAPP_PHONE_NUMBER_ID:'111',WHATSAPP_WABA_ID:'222'});
  const invoiceId=new mongoose.Types.ObjectId().toString();
  const payment={_id:new mongoose.Types.ObjectId(),createdAt:new Date('2026-12-25T12:00:00Z'),method:'UPI',invoiceAllocations:[{invoiceId,allocatedAmountPaise:30000}]};
  let consent=true;
  let payStatus='paid';
  t.mock.method(ShopFarmer,'findById',()=>({select:()=>({lean:async()=>({whatsappOptIn:consent})})}));
  t.mock.method(WhatsAppService,'getGlobalAutomationSettings',async()=>({sendPaymentConfirmation:true}));
  t.mock.method(WhatsAppService as any,'prepareInvoiceContext',async()=>({
    invoice:{_id:invoiceId,farmerId:new mongoose.Types.ObjectId(),invoiceNumber:'INV-001',status:payStatus,paymentStatus:payStatus},
    customerName:'Farmer',phoneNumber:'9876543210',consent:true,creditRupees:payStatus==='paid'?0:1,totalRupees:800,
  }));
  t.mock.method(WhatsAppService as any,'fetchMetaGraphGet',async()=>({ok:true,data:{data:[template]}}));
  const jobs=new Map<string,any>(); const outbound:any[]=[];
  t.mock.method(WhatsAppMessage,'create',async(doc:any)=>{
    const key=String(doc._id); if(jobs.has(key)) throw Object.assign(new Error('duplicate'),{code:11000});
    const job={...doc,save:async function(){jobs.set(key,this)}};jobs.set(key,job);return job;
  });
  t.mock.method(WhatsAppMessage,'findById',(id:any)=>({lean:async()=>jobs.get(String(id))}));
  t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{outbound.push(JSON.parse(init.body));return new Response(JSON.stringify({messages:[{id:'wamid.test'}]}),{status:200})});
  assert.deepEqual(await WhatsAppService.notifyFullyPaidInvoices({fullyPaidInvoiceIds:[],payment}),[]);
  payStatus='partial';assert.equal((await WhatsAppService.notifyFullyPaidInvoices({fullyPaidInvoiceIds:[invoiceId],payment}))[0].status,'skipped_not_paid');
  payStatus='paid';consent=false;assert.equal((await WhatsAppService.notifyFullyPaidInvoices({fullyPaidInvoiceIds:[invoiceId],payment}))[0].status,'skipped_not_opted_in');
  consent=true;
  const result={fullyPaidInvoiceIds:[invoiceId],payment};
  assert.equal((await WhatsAppService.notifyFullyPaidInvoices(result))[0].status,'sent');
  assert.equal(outbound.length,1);
  assert.deepEqual(outbound[0].template.components[0].parameters.map((p:any)=>p.text),['Farmer','INV-001','300.00','25/12/2026','UPI','800.00']);
  assert.deepEqual(await WhatsAppService.notifyFullyPaidInvoices({...result,_idempotent:true}),[]);
  await WhatsAppService.notifyFullyPaidInvoices(result);
  assert.equal(outbound.length,1);
});
