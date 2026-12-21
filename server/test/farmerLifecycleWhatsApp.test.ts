import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { decodeAgreementPdf, selectSignedCultureAgreement, storedAgreementBytes } from '../services/farmerAgreementDocument.js';
import { compatibleLifecycleTemplate, lifecycleDispatchId, dispatchLifecycleMessage } from '../services/farmerLifecycleWhatsApp.js';
import { ShopFarmer } from '../models/shopFarmer.js';
import { ShopCulture } from '../models/culture.js';
import { WhatsAppMessage } from '../models/whatsapp.js';
import { FarmerAgreementPdf } from '../models/farmerAgreementPdf.js';
import { WhatsAppService } from '../services/whatsappService.js';

const pdf = Buffer.from('%PDF-1.4\nmock document\n%%EOF\n');
const farmerId = new mongoose.Types.ObjectId();
const cultureId = new mongoose.Types.ObjectId();
const agreementId = new mongoose.Types.ObjectId();
const agreement = { _id: agreementId, cultureId, documentType:'credit_agreement', status:'verified', hasSignedPdf:true, documentNumber:'AGR-1', signedAt:'2025-01-01' };
const farmer = {_id:farmerId,isActive:true,name:'Fixture Farmer',farmerCode:'FRM-FIXTURE',whatsappNumber:'9000000001',whatsappLifecycleOptIn:true,agreementDocs:[agreement]};
const culture = {_id:cultureId,farmerId,status:'active',cultureId:'CULT-FIXTURE',startDate:'2025-01-01',cropType:'Vannamei'};
const template = (type:'account_welcome'|'culture_agreement') => {
  const doc = type==='culture_agreement';
  return { name: doc ? 'kakatiya_culture_agreement_utility' : 'kakatiya_welcome_utility', language:'en', status:'APPROVED',category:'UTILITY',
    components:[...(doc ? [{type:'HEADER',format:'DOCUMENT'}] : []),{type:'BODY',text: Array.from({length:doc?6:2},(_,i)=>'Field '+(i+1)+' {{'+(i+1)+'}}').join('. ')}] };
};

test('agreement accepts actual PDF bytes, rejects non-PDF and invalid base64 uploads', () => {
  assert.deepEqual(decodeAgreementPdf('data:application/pdf;base64,'+pdf.toString('base64')),pdf);
  assert.equal(decodeAgreementPdf(''),undefined);
  for (const x of ['https://example.com/file.pdf','data:text/html;base64,AAAA','data:application/pdf;base64,AAAA','data:application/pdf;base64,!!!']) assert.throws(()=>decodeAgreementPdf(x));
  assert.deepEqual(storedAgreementBytes({pdf:new mongoose.mongo.Binary(pdf),sizeBytes:pdf.length}),pdf);
  assert.equal(storedAgreementBytes({pdf,sizeBytes:999}),undefined);
});
test('require signed, verified, current agreement belonging to active farmer/culture', () => {
  assert.equal(selectSignedCultureAgreement(farmer,culture)?._id,agreementId);
  for (const replacement of [{status:'pending'},{hasSignedPdf:false},{documentType:'kyc_aadhaar'},{cultureId:new mongoose.Types.ObjectId()},{validUntil:'2020-01-01'},{signedAt:'2099-01-01'}]) {
    assert.equal(selectSignedCultureAgreement({...farmer,agreementDocs:[{...agreement,...replacement}]},culture),undefined);
  }
  assert.equal(selectSignedCultureAgreement(farmer,{...culture,status:'completed'}),undefined);
  assert.equal(selectSignedCultureAgreement({...farmer,isActive:false},culture),undefined);
});
test('Meta templates require verified utility, exact positional parameters and expected document header', () => {
  const t=template('culture_agreement');
  const expected={name:t.name,language:'en',count:6,header:'DOCUMENT'};
  assert.equal(compatibleLifecycleTemplate(t,expected),true);
  assert.equal(compatibleLifecycleTemplate({...t,status:'PENDING'},expected),false);
  assert.equal(compatibleLifecycleTemplate({...t,category:'MARKETING'},expected),false);
  assert.equal(compatibleLifecycleTemplate({...t,language:'en_US'},expected),false);
  assert.equal(compatibleLifecycleTemplate({...t,components:t.components.slice(1)},expected),false);
  assert.equal(compatibleLifecycleTemplate({...t,parameter_format:'NAMED'},expected),false);
  assert.equal(compatibleLifecycleTemplate(template('account_welcome'),{name:'kakatiya_welcome_utility',language:'en',count:2,header:'NONE'}),true);
  assert.equal(String(lifecycleDispatchId('x')),String(lifecycleDispatchId('x')));
  assert.notEqual(String(lifecycleDispatchId('x:farmer')),String(lifecycleDispatchId('x:office')));
});
test('mock Meta: send only opted-in welcome and verified signed PDF; retry/ambiguous guard prevents duplicate', async (t) => {
  // All persistence and network methods used by the dispatcher are replaced before enabling flags.
  const env = {...process.env};
  t.after(()=>{for(const key of Object.keys(process.env)) if(!(key in env)) delete process.env[key]; Object.assign(process.env,env);});
  let job:any;
  let currentFarmer:any=farmer;
  let sent:any[]=[];
  let outcome='ok';
  let uploaded=0;
  const query=(v:any)=>({lean:()=>Promise.resolve(v),select:()=>query(v)});
  t.mock.method(WhatsAppMessage,'findById',()=>query(job));
  t.mock.method(WhatsAppMessage,'findOneAndUpdate',async(filter:any)=>{
    if (!filter.status.$in.includes(job.status) || job.ambiguousFailure || job.canRetrySafely===false) return null;
    job.status='dispatching'; job.canRetrySafely=false; return {...job};
  });
  t.mock.method(WhatsAppMessage,'updateOne',async(_f:any,update:any)=>{Object.assign(job,update.$set);return {modifiedCount:1};});
  t.mock.method(ShopFarmer,'findById',()=>query(currentFarmer));
  t.mock.method(ShopCulture,'findById',()=>query(culture));
  t.mock.method(FarmerAgreementPdf,'findOne',()=>query({pdf,sizeBytes:pdf.length}));
  t.mock.method(WhatsAppService,'uploadPdfMedia',async()=>{uploaded++;return {ok:true,mediaId:'mock-media'};});
  t.mock.method(globalThis,'fetch',async(url:any,opts:any)=>{
    if(String(url).includes('/message_templates?')) return new Response(JSON.stringify({data:[template('account_welcome'),template('culture_agreement')]}));
    assert.match(String(url),/\/messages$/);
    sent.push(JSON.parse(opts.body));
    if(outcome==='timeout') throw new Error('mock timeout');
    return new Response(JSON.stringify({messages:[{id:'mock-wamid'}]}));
  });
  Object.assign(process.env,{NODE_ENV:'production',WHATSAPP_AUTO_WELCOME:'true',WHATSAPP_AUTO_CULTURE_AGREEMENT:'true',
    WHATSAPP_API_TOKEN:'mock-token',WHATSAPP_PHONE_NUMBER_ID:'00001',WHATSAPP_WABA_ID:'00002',WHATSAPP_OFFICE_RECIPIENT:'9000000002',
    WHATSAPP_WELCOME_TEMPLATE_NAME:'kakatiya_welcome_utility',WHATSAPP_CULTURE_TEMPLATE_NAME:'kakatiya_culture_agreement_utility',
    WHATSAPP_WELCOME_TEMPLATE_LANG:'en',WHATSAPP_CULTURE_TEMPLATE_LANG:'en'});
  const reset=(messageType:string,recipient='farmer')=>job={_id:new mongoose.Types.ObjectId(),farmerId,referenceId:cultureId,messageType,status:'queued',canRetrySafely:true,payload:{recipient,agreementId}};
  reset('account_welcome'); assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'sent');
  assert.equal(sent[0].template.components[0].parameters.length,2);
  assert.equal((await dispatchLifecycleMessage(String(job._id),true)).status,'duplicate_or_locked');
  reset('culture_agreement'); assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'sent');
  assert.equal(uploaded,1); assert.equal(sent[1].template.components[0].parameters[0].document.id,'mock-media');
  assert.equal(sent[1].template.components[1].parameters.length,6);
  reset('culture_agreement','office'); assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'sent');
  assert.equal(sent[2].to,'919000000002');
  currentFarmer={...farmer,whatsappLifecycleOptIn:false,whatsappOptIn:true};
  reset('account_welcome'); assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'skipped'); assert.equal(sent.length,3);
  currentFarmer=farmer; reset('account_welcome'); outcome='timeout';
  assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'ambiguous_review_required');
  assert.equal((await dispatchLifecycleMessage(String(job._id),true)).status,'duplicate_or_locked');
  assert.equal(sent.length,4);
  reset('account_welcome'); process.env.WHATSAPP_AUTO_WELCOME='false';
  assert.equal((await dispatchLifecycleMessage(String(job._id))).status,'disabled');
  assert.equal(sent.length,4);
});
