import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCTION_DB, PRODUCTION_USER, validateProductionUri, assertProductionScope,
  validateAdmin, inspectFreshDb, loadSchemaPlan,
} from '../scripts/bootstrap-fresh-production.mjs';

const uri = 'mongodb+srv://aquagrow_live_user:example-only@cluster.example.net/aquagrow_live?authSource=admin';
test('production URI is dedicated, explicit and TLS-protected; staging/database fallbacks never accepted', () => {
  assert.equal(validateProductionUri(uri), uri);
  for (const invalid of [
    '', uri.replace('aquagrow_live?', 'aquagrow_staging?'),
    uri.replace('aquagrow_live_user:', 'aquagrow_staging_user:'),
    uri.replace('aquagrow_live?', 'aquagrow?'), uri.replace('aquagrow_live?', '?'),
    uri + '&tls=false', uri + '&tlsAllowInvalidCertificates=true',
    uri + '&tlsInsecure=true', uri + '&authSource=test',
    uri.replace('mongodb+srv:', 'mongodb:'), uri.replace('example-only', ''),
  ]) assert.throws(() => validateProductionUri(invalid));
});
const scoped = { authInfo: {
  authenticatedUsers: [{ user: PRODUCTION_USER, db: 'admin' }],
  authenticatedUserRoles: [{ role: 'readWrite', db: PRODUCTION_DB }],
  authenticatedUserPrivileges: [{ resource: { db: PRODUCTION_DB, collection: '' }, actions: ['find','insert','createIndex'] }],
}};
test('production privilege check rejects cluster-wide or other-DB authority', () => {
  assert.doesNotThrow(() => assertProductionScope(scoped));
  for (const alter of [
    (s) => { s.authInfo.authenticatedUsers = []; },
    (s) => { s.authInfo.authenticatedUserRoles[0].db = 'aquagrow_staging'; },
    (s) => { s.authInfo.authenticatedUserRoles[0].role = 'readWriteAnyDatabase'; },
    (s) => { s.authInfo.authenticatedUserPrivileges[0].resource.db = ''; },
    (s) => { s.authInfo.authenticatedUserPrivileges[0].resource.anyResource = true; },
    (s) => { s.authInfo.authenticatedUserPrivileges = []; },
  ]) { const s = structuredClone(scoped); alter(s); assert.throws(() => assertProductionScope(s)); }
});
test('initial admin requires real identity and a strong private password, not hardcoded defaults', () => {
  const env = { SEED_ADMIN_PHONE: '9000000000', SEED_ADMIN_NAME: 'Test fixture', SEED_ADMIN_EMAIL: 'example@example.invalid', SEED_ADMIN_PASSWORD: 'fixture-not-real-password' };
  assert.equal(validateAdmin(env).email, env.SEED_ADMIN_EMAIL);
  assert.throws(() => validateAdmin({ ...env, SEED_ADMIN_PASSWORD: '1234' }));
  assert.throws(() => validateAdmin({ ...env, SEED_ADMIN_PHONE: '' }));
  assert.throws(() => validateAdmin({ ...env, SEED_ADMIN_PASSWORD: 'a'.repeat(73) }));
});
const plan = { collections: [{ name: 'products' }, { name: 'shoproles' }], roles: [], categories: [] };
function memoryDb(rows: Record<string, object[]>, databaseName = PRODUCTION_DB) {
  return {
    databaseName,
    listCollections: () => ({ toArray: async () => Object.keys(rows).map(name => ({ name, type: 'collection' })) }),
    collection: (name: string) => ({
      findOne: async () => rows[name]?.[0] ?? null,
      find: () => ({ toArray: async () => rows[name] ?? [], limit: () => ({ toArray: async () => rows[name] ?? [] }) }),
    }),
  };
}
test('fresh-only inspection accepts empty DB but refuses data on either mobile or ERP collections', async () => {
  assert.equal((await inspectFreshDb(memoryDb({}), plan, null)).businessRecordsPresent,false);
  for (const name of ['products','users','ponds','batches','invoices','shopfarmers','ledgerentries','supplierpayments','espdevices']) {
    await assert.rejects(inspectFreshDb(memoryDb({ [name]: [{ _id: 1 }] }), plan, null), /refuses existing business/);
  }
  await assert.rejects(inspectFreshDb(memoryDb({}, 'aquagrow_staging'), plan, null), /not aquagrow_live/);
  await assert.rejects(inspectFreshDb(memoryDb({ shoproles: [{roleKey:'unknown'}] }), plan, null), /noncanonical/);
  await assert.rejects(inspectFreshDb(memoryDb({ adminusers: [{role:'admin'}] }), plan, null), /unexpected existing admin/);
});
test('offline manifest covers the unified API, all roles and unique sparse IoT box index', async () => {
  const actual = await loadSchemaPlan();
  for (const name of ['users','ponds','adminusers','staffusers','products','batches','invoices','shoproles','shopfarmers','shoporders','shoperporders','espdevices','financialtransactions','supplierpurchaseinvoices','culturestatementsnapshots']) {
    assert.ok(actual.collections.some(c => c.name === name), name);
  }
  assert.equal(actual.roles.length, 13);
  assert.ok(actual.categories.length >= 8);
  const box = actual.collections.find(c => c.name === 'espdevices')?.indexes.filter(i => i.options.name === 'boxId_1');
  assert.equal(box?.length, 1);
  assert.equal(box?.[0].options.unique, true);
  assert.equal(box?.[0].options.sparse, true);
});

test('production missing SMS credentials fails closed instead of logging a usable OTP', async () => {
  const previous = process.env.NODE_ENV;
  const previousKey = process.env.FAST2SMS_API_KEY;
  process.env.NODE_ENV = 'production';
  process.env.FAST2SMS_API_KEY = '';
  try {
    const { sendOtp } = await import('../utils/fast2sms.js');
    const result = await sendOtp('9000000000');
    assert.deepEqual(result, { success: false, error: 'SMS delivery is not configured.' });
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
    if (previousKey === undefined) delete process.env.FAST2SMS_API_KEY; else process.env.FAST2SMS_API_KEY = previousKey;
  }
});
