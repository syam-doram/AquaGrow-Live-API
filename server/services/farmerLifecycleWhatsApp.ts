/** Shop-only transactional notification delivery. No mobile accounts, no invoice settings changes. */
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ShopFarmer } from '../models/shopFarmer.js';
import { ShopCulture } from '../models/culture.js';
import { FarmerAgreementPdf } from '../models/farmerAgreementPdf.js';
import { WhatsAppMessage } from '../models/whatsapp.js';
import { selectSignedCultureAgreement, storedAgreementBytes } from './farmerAgreementDocument.js';
import { formatWaPhone, getWhatsAppRuntimeConfig, SANDBOX_TEST_PHONE_NUMBER_ID, WhatsAppService } from './whatsappService.js';

export type LifecycleMessageType = 'account_welcome' | 'culture_agreement';
export const isLifecycleType = (v: unknown): v is LifecycleMessageType => v === 'account_welcome' || v === 'culture_agreement';
const RECIPIENT_ROLES = ['farmer', 'office'] as const;
type Recipient = typeof RECIPIENT_ROLES[number];
const flag = (name: string) => process.env[name] === 'true' && process.env.NODE_ENV !== 'test';
const enabled = (type: LifecycleMessageType) => flag(type === 'account_welcome' ? 'WHATSAPP_AUTO_WELCOME' : 'WHATSAPP_AUTO_CULTURE_AGREEMENT');
export const lifecycleDispatchId = (key: string) => new mongoose.Types.ObjectId(crypto.createHash('sha256').update(key).digest('hex').slice(0, 24));
const phone = (raw?: string) => { const n = formatWaPhone(raw); return /^91[6-9]\d{9}$/.test(n) ? n : ''; };
const clean = (raw: unknown) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 220) || 'Not specified';
const date = (raw: unknown) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(raw as any));
const template = (type: LifecycleMessageType) => ({
  name: (type === 'account_welcome' ? process.env.WHATSAPP_WELCOME_TEMPLATE_NAME : process.env.WHATSAPP_CULTURE_TEMPLATE_NAME) || (type === 'account_welcome' ? 'kakatiya_welcome_utility' : 'kakatiya_culture_agreement_utility'),
  language: (type === 'account_welcome' ? process.env.WHATSAPP_WELCOME_TEMPLATE_LANG : process.env.WHATSAPP_CULTURE_TEMPLATE_LANG) || 'en',
  count: type === 'account_welcome' ? 2 : 6,
  header: type === 'account_welcome' ? 'NONE' : 'DOCUMENT',
});

export function compatibleLifecycleTemplate(t: any, expected: {name: string; language: string; count: number; header: string}) {
  const comps = Array.isArray(t?.components) ? t.components : [];
  const header = comps.find((c: any) => c.type === 'HEADER');
  const body = comps.find((c: any) => c.type === 'BODY');
  const placeholders = [...String(body?.text || '').matchAll(/\{\{([^{}]+)\}\}/g)].map(m => m[1].trim());
  if (t?.parameter_format === 'NAMED' || placeholders.some(p => !/^\d+$/.test(p))) return false;
  const vars = placeholders.map(Number);
  const unique = [...new Set(vars)].sort((a,b)=>a-b);
  return t?.name === expected.name && t?.language === expected.language && t?.status === 'APPROVED' && t?.category === 'UTILITY' &&
    (header?.format || 'NONE') === expected.header && !comps.some((c: any) => c.type === 'BUTTONS') &&
    unique.length === expected.count && unique.every((n,i)=>n===i+1);
}

async function enqueue(type: LifecycleMessageType, farmer: any, culture?: any, agreement?: any, recipient: Recipient = 'farmer') {
  const reference = type === 'account_welcome' ? farmer._id : culture._id;
  const key = `${type}:${reference}:${recipient}`;
  const id = lifecycleDispatchId(key);
  const recipientPhone = recipient === 'office' ? phone(process.env.WHATSAPP_OFFICE_RECIPIENT) : phone(farmer.whatsappNumber || farmer.phoneNumber);
  const isSkipped = recipient === 'farmer' && farmer.whatsappLifecycleOptIn !== true;
  const tpl = template(type);
  try {
    await WhatsAppMessage.create({ _id: id, dispatchKey: key, referenceId: reference,
      farmerId: String(farmer._id), farmerName: farmer.name, phoneNumber: recipientPhone || undefined,
      messageType: type, direction: 'outbound', autoTriggered: true, consentVerified: recipient === 'office' || !isSkipped,
      templateName: tpl.name, templateLanguage: tpl.language, templateCategory: 'UTILITY',
      status: isSkipped ? 'skipped' : 'queued', canRetrySafely: !isSkipped,
      failureReason: isSkipped ? 'Customer has not opted in to WhatsApp account and culture updates.' : undefined,
      payload: { recipient, agreementId: agreement ? String(agreement._id) : undefined, cultureCode: culture?.cultureId },
      statusTimeline: [{status: isSkipped ? 'skipped' : 'queued', at: new Date(), source: 'system'}] });
  } catch (e: any) {
    if (e?.code !== 11000) throw e;
    return; // deterministic _id also prevents races even before optional indexes are installed
  }
  if (!isSkipped) void dispatchLifecycleMessage(String(id)).catch(() => console.warn('[Farmer lifecycle WhatsApp] dispatch interrupted; check delivery log'));
}

export async function queueFarmerWelcome(farmer: any) {
  if (!enabled('account_welcome')) return;
  try { if (farmer?.isActive) await enqueue('account_welcome', farmer); }
  catch { console.warn('[Farmer lifecycle WhatsApp] welcome queue failed'); }
}

export async function queueCultureAgreement(cultureId: string) {
  if (!enabled('culture_agreement')) return;
  try {
    const culture: any = await ShopCulture.findById(cultureId).lean();
    if (!culture) return;
    const farmer: any = await ShopFarmer.findById(culture.farmerId).lean();
    const agreement = selectSignedCultureAgreement(farmer, culture);
    if (!agreement || String(agreement.cultureId) !== String(culture._id)) return;
    await Promise.all(RECIPIENT_ROLES.map(recipient => enqueue('culture_agreement', farmer, culture, agreement, recipient)));
  } catch { console.warn('[Farmer lifecycle WhatsApp] agreement queue failed'); }
}

export async function queueCultureAfterAgreement(farmer: any) {
  if (!enabled('culture_agreement')) return;
  try {
    const last = farmer.agreementDocs?.[farmer.agreementDocs.length - 1];
    if (!last?.hasSignedPdf || last.status !== 'verified' || !last.cultureId) return;
    await queueCultureAgreement(String(last.cultureId));
  } catch { console.warn('[Farmer lifecycle WhatsApp] agreement queue failed'); }
}

/** Atomic claim, validate consent/recipient/doc again, never resend an ambiguous result. */
export async function dispatchLifecycleMessage(id: string, retry = false) {
  const current: any = await WhatsAppMessage.findById(id).lean();
  if (!current || !isLifecycleType(current.messageType) || !enabled(current.messageType)) return { status: 'disabled' };
  const allowed = retry ? ['queued','failed'] : ['queued'];
  const job: any = await WhatsAppMessage.findOneAndUpdate({ _id: id, status: { $in: allowed }, ambiguousFailure: { $ne: true }, canRetrySafely: { $ne: false } },
    { $set: {status:'dispatching', canRetrySafely:false}, $push: {statusTimeline:{status:'dispatching', at:new Date(),source:'system'}}, ...(retry ? {$inc:{retryCount:1}} : {}) }, {new:true});
  if (!job) return {status: 'duplicate_or_locked'};
  let sendStarted = false;
  const update = async (status: string, reason?: string, fields: Record<string,any> = {}) => {
    const now = new Date();
    await WhatsAppMessage.updateOne({_id:job._id, status:'dispatching'}, {$set:{status, canRetrySafely:status==='failed', ambiguousFailure:status==='ambiguous_review_required', failureReason:reason || null, ...fields}, $push:{statusTimeline:{status, at:now, source:'api', note:reason}}});
    return {status};
  };
  try {
    const cfg = getWhatsAppRuntimeConfig();
    const type: LifecycleMessageType = job.messageType;
    const recipient: Recipient = job.payload?.recipient;
    if (!RECIPIENT_ROLES.includes(recipient) || (type==='account_welcome' && recipient!=='farmer')) return update('skipped','Invalid recipient role');
    const farmer: any = await ShopFarmer.findById(job.farmerId).lean();
    if (!farmer?.isActive || (recipient==='farmer' && farmer.whatsappLifecycleOptIn!==true)) return update('skipped','Customer inactive or WhatsApp consent withdrawn');
    const to = recipient==='office' ? phone(process.env.WHATSAPP_OFFICE_RECIPIENT) : phone(farmer.whatsappNumber || farmer.phoneNumber);
    if (!to) return update('failed', 'Recipient number missing or invalid');
    if (job.phoneNumber && job.phoneNumber!==to) return update('skipped','Recipient number changed; no automatic resend to a different phone');
    if (recipient==='office' && to===phone(farmer.whatsappNumber || farmer.phoneNumber)) return update('skipped','Office copy would duplicate the farmer recipient');
    if (!cfg.configured || !cfg.wabaId || cfg.phoneNumberId===SANDBOX_TEST_PHONE_NUMBER_ID) return update('failed','Production WhatsApp configuration required; sandbox is blocked');
    const tpl = template(type);
    const vars = [clean(farmer.name), clean(farmer.farmerCode)];
    let pdf: Buffer | undefined;
    let filename: string | undefined;
    if (type==='culture_agreement') {
      const culture: any = await ShopCulture.findById(job.referenceId).lean();
      const agreement = culture && selectSignedCultureAgreement(farmer, culture);
      if (!agreement || String(agreement.cultureId)!==String(culture._id) || String(agreement._id)!==String(job.payload?.agreementId)) return update('skipped','Signed agreement is no longer eligible or has changed');
      const doc: any = await FarmerAgreementPdf.findOne({_id:agreement._id,farmerId:farmer._id}).select('+pdf').lean();
      pdf = storedAgreementBytes(doc);
      if (!pdf) return update('failed','Signed PDF missing or invalid');
      filename = `${String(culture.cultureId).replace(/[^a-zA-Z0-9_-]/g,'_')}-signed-agreement.pdf`;
      vars.push(clean(culture.cultureId),date(culture.startDate),clean(culture.cropType),clean(agreement.documentNumber));
    }
    // Verify the exact live Meta template before sending. Do not trust local approval flags.
    const query = new URLSearchParams({name:tpl.name,fields:'name,language,status,category,components',limit:'100'});
    const check = await fetch(`https://graph.facebook.com/${cfg.graphVersion}/${encodeURIComponent(cfg.wabaId)}/message_templates?${query}`, {headers:{Authorization:`Bearer ${cfg.token}`},signal:AbortSignal.timeout(10000)});
    const checked: any = await check.json().catch(()=>null);
    if (!check.ok || !checked?.data?.some((t:any)=>compatibleLifecycleTemplate(t,tpl))) return update('failed','Meta utility template is not approved or does not match the required document/parameters', {metaErrorCode:String(checked?.error?.code || check.status)});
    const components: any[] = [];
    let mediaId: string | undefined;
    if (pdf && filename) {
      const upload = await WhatsAppService.uploadPdfMedia({pdfBuffer:pdf,filename,token:cfg.token,phoneNumberId:cfg.phoneNumberId,graphVersion:cfg.graphVersion});
      if (!upload.ok) return update('failed','Signed PDF upload failed', {metaErrorCode:upload.metaErrorCode});
      mediaId=upload.mediaId;
      components.push({type:'header',parameters:[{type:'document',document:{id:mediaId,filename}}]});
    }
    components.push({type:'body',parameters:vars.map(text=>({type:'text',text}))});
    // No arbitrary user-supplied template or recipient; send only the verified canonical payload.
    sendStarted=true;
    const res = await fetch(`https://graph.facebook.com/${cfg.graphVersion}/${cfg.phoneNumberId}/messages`, {method:'POST',headers:{Authorization:`Bearer ${cfg.token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to,type:'template',template:{name:tpl.name,language:{code:tpl.language},components}}),signal:AbortSignal.timeout(15000)});
    const result:any=await res.json().catch(()=>null);
    if (res.ok && result?.messages?.[0]?.id) return update('sent',undefined,{phoneNumber:to,providerMessageId:String(result.messages[0].id),sentAt:new Date(),pdfIncluded:Boolean(pdf),pdfGenerated:Boolean(pdf),pdfSizeBytes:pdf?.length || 0,mediaId:mediaId || null,templateName:tpl.name,templateLanguage:tpl.language});
    if (res.status>=400 && res.status<500 && result?.error) return update('failed','Meta rejected the notification',{metaErrorCode:String(result.error.code || res.status),failedAt:new Date()});
    return update('ambiguous_review_required','Meta outcome uncertain; verify delivery before any manual action');
  } catch { return update(sendStarted ? 'ambiguous_review_required' : 'failed',sendStarted ? 'Meta outcome uncertain; do not resend automatically' : 'Notification preparation failed'); }
}

/** Queued jobs survive a restart; dispatching jobs are never blindly resent. */
export async function drainLifecycleNotifications() {
  const types: LifecycleMessageType[] = ['account_welcome','culture_agreement'];
  const active = types.filter(enabled);
  if (!active.length) return;
  // A worker crash after claim may have sent a message. Mark it for review, never reset to queued.
  await WhatsAppMessage.updateMany({messageType:{$in:active},status:'dispatching',updatedAt:{$lt:new Date(Date.now()-5*60_000)}},{$set:{status:'ambiguous_review_required',ambiguousFailure:true,canRetrySafely:false,failureReason:'Interrupted dispatch; verify delivery in WhatsApp before manual action'}});
  const jobs:any[]=await WhatsAppMessage.find({messageType:{$in:active},status:'queued'}).sort({createdAt:1}).limit(20).select('_id').lean();
  for (const job of jobs) await dispatchLifecycleMessage(String(job._id));
}
