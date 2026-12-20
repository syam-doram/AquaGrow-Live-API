/**
 * Fresh, unified AquaGrow + Kakatiya production initialization.
 * No migration from staging, no business/demo data, no drop/delete/update of existing rows.
 *   node --import tsx scripts/bootstrap-fresh-production.mjs --plan
 *   node --import tsx scripts/bootstrap-fresh-production.mjs --dry-run
 *   node --import tsx scripts/bootstrap-fresh-production.mjs --execute --confirm-fresh-production YES
 * The last two modes read ONLY PRODUCTION_MONGODB_URI from the process environment.
 */
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const PRODUCTION_DB = 'aquagrow_live';
export const PRODUCTION_USER = 'aquagrow_live_user';

export function validateProductionUri(raw) {
  let uri;
  try {
    uri = new URL(typeof raw === 'string' ? raw.trim() : '');
  } catch {
    throw new Error('Set a valid PRODUCTION_MONGODB_URI (Atlas SRV URL).');
  }
  if (uri.protocol !== 'mongodb+srv:' || !uri.hostname || uri.port ||
      uri.username !== PRODUCTION_USER || !uri.password ||
      uri.pathname !== '/' + PRODUCTION_DB || uri.hash) {
    throw new Error('Refusing connection: expected dedicated Atlas SRV user aquagrow_live_user and /aquagrow_live only.');
  }
  const allowed = new Set(['appname', 'authsource', 'retrywrites', 'w', 'readpreference', 'authmechanism', 'tls', 'ssl']);
  for (const [key, value] of uri.searchParams.entries()) {
    const k = key.toLowerCase();
    if (!allowed.has(k) ||
        (['tls', 'ssl'].includes(k) && value.toLowerCase() !== 'true') ||
        (k === 'authsource' && value !== 'admin') ||
        (k === 'readpreference' && value !== 'primary')) {
      throw new Error('Refusing connection: unsupported or unsafe production URI option.');
    }
  }
  return raw.trim();
}

export function assertProductionScope(status) {
  const a = status?.authInfo ?? {};
  const users = a.authenticatedUsers ?? [];
  const roles = a.authenticatedUserRoles ?? [];
  const privileges = a.authenticatedUserPrivileges ?? [];
  if (users.length !== 1 || users[0].user !== PRODUCTION_USER ||
      roles.length !== 1 || roles[0].db !== PRODUCTION_DB ||
      roles[0].role !== 'readWrite' || !privileges.length ||
      privileges.some(p => p.resource?.db !== PRODUCTION_DB ||
        p.resource.anyResource || p.resource.cluster ||
        (p.actions ?? []).some(x => ['anyAction','createUser','createRole','grantRole','revokeRole','dropDatabase'].includes(x)))) {
    throw new Error('Production user must be isolated: exactly readWrite on aquagrow_live and no cross-database or admin privileges.');
  }
}

export function validateAdmin(env) {
  const phone = String(env.SEED_ADMIN_PHONE ?? '').trim();
  const password = env.SEED_ADMIN_PASSWORD ?? '';
  const name = String(env.SEED_ADMIN_NAME ?? '').trim();
  const email = String(env.SEED_ADMIN_EMAIL ?? '').trim().toLowerCase();
  if (!/^[6-9]\d{9}$/.test(phone) || !name ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('Set SEED_ADMIN_PHONE (10 digits), SEED_ADMIN_NAME, SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (12+ characters, maximum 72 UTF-8 bytes).');
  }
  return { phone, password, name, email };
}

// Register the exact models used by the unified API; never start the server or connect
// mongoose's default connection. Ignore local .env files and prevent messaging setup.
export async function loadSchemaPlan() {
  process.env.NODE_ENV = 'test';
  process.env.ENABLE_BACKGROUND_JOBS = 'false';
  process.env.ENABLE_TEST_AUTH_BYPASS = 'false';
  process.env.DOTENV_CONFIG_PATH = path.join(tmpdir(), 'aquagrow-bootstrap-no-dotenv-' + randomUUID());
  process.env.DOTENV_CONFIG_QUIET = 'true';
  process.env.FIREBASE_SERVICE_ACCOUNT_KEY = '';
  const { default: mongoose } = await import('mongoose');
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
  await import('../index.ts');
  const { getCanonicalStagingRoleDefinitions } = await import('./seed-shop-roles-staging.mjs');
  const { DEFAULT_ROLE_PERMISSIONS } = await import('../models/role.ts');
  const { DEFAULT_SHOP_EXPENSE_CATEGORIES } = await import('../models/shopExpenseCategory.ts');

  const collections = [];
  const seen = new Set();
  for (const model of Object.values(mongoose.models)) {
    const name = model.collection.name;
    if (seen.has(name)) throw new Error('More than one model for collection ' + name);
    seen.add(name);
    const indexNames = new Set();
    const indexes = model.schema.indexes().map(([key, options]) => {
      // _autoIndex is Mongoose metadata; background is obsolete in modern MongoDB.
      const { _autoIndex, background, ...opts } = options;
      const indexName = opts.name ?? Object.entries(key).map(([k,v]) => k + '_' + v).join('_');
      if (indexNames.has(indexName)) throw new Error('Duplicate index declaration: ' + name + '.' + indexName);
      indexNames.add(indexName);
      return { key, options: { ...opts, name: indexName } };
    });
    collections.push({ name, indexes });
  }
  const roles = getCanonicalStagingRoleDefinitions();
  for (const role of roles) {
    const defaults = DEFAULT_ROLE_PERMISSIONS[role.roleKey] ?? [];
    if (JSON.stringify([...defaults].sort()) !== JSON.stringify([...role.permissions].sort())) {
      throw new Error('Canonical role permissions mismatch: ' + role.roleKey);
    }
  }
  const categories = DEFAULT_SHOP_EXPENSE_CATEGORIES;
  return { mongoose, collections, roles, categories };
}

const SYSTEM_COLLECTIONS = new Set(['shoproles','shopexpensecategories','adminusers']);
export async function inspectFreshDb(db, plan, admin) {
  if (db.databaseName !== PRODUCTION_DB) throw new Error('Connected database is not aquagrow_live.');
  const observed = await db.listCollections({}, { nameOnly: false }).toArray();
  const names = new Set(observed.map(c => c.name));
  for (const c of observed) {
    if (c.name.startsWith('system.')) continue;
    if (c.type === 'view') throw new Error('Fresh setup refuses existing views: ' + c.name);
    if (!SYSTEM_COLLECTIONS.has(c.name) && await db.collection(c.name).findOne({}, { projection: { _id: 1 } })) {
      throw new Error('Fresh setup refuses existing business or other data: ' + c.name);
    }
  }
  const roles = await db.collection('shoproles').find({}).toArray();
  const roleMap = new Map(plan.roles.map(r => [r.roleKey,r]));
  const roleKeys = new Set();
  for (const row of roles) {
    const desired = roleMap.get(row.roleKey);
    if (!desired || roleKeys.has(row.roleKey) || row.isSystem !== true || row.isActive !== true ||
        row.name !== desired.name ||
        JSON.stringify([...(row.permissions ?? [])].sort()) !== JSON.stringify([...desired.permissions].sort())) {
      throw new Error('Fresh setup refuses noncanonical existing roles.');
    }
    roleKeys.add(row.roleKey);
  }
  const categories = await db.collection('shopexpensecategories').find({}).toArray();
  const categoryMap = new Map(plan.categories.map(c => [c.key,c]));
  const categoryKeys = new Set();
  for (const row of categories) {
    const desired = categoryMap.get(row.key);
    if (!desired || categoryKeys.has(row.key) || row.tenantId !== 'shop' ||
        row.isSystem !== true || row.isActive !== true || row.label !== desired.label) {
      throw new Error('Fresh setup refuses noncanonical existing expense categories.');
    }
    categoryKeys.add(row.key);
  }
  const admins = await db.collection('adminusers').find({}, {
    projection: { phoneNumber: 1, email: 1, role: 1, isActive: 1 },
  }).limit(2).toArray();
  if (admins.length > 1 || admins.some(a => a.role !== 'super_admin' || a.isActive !== true) ||
      (admin && admins.some(a => a.phoneNumber !== admin.phone || a.email !== admin.email))) {
    throw new Error('Fresh setup refuses unexpected existing admin account(s).');
  }

  return {
    existingCollections: [...names].filter(n => !n.startsWith('system.')).length,
    missingCollections: plan.collections.filter(c => !names.has(c.name)).map(c => c.name),
    existingCanonicalRoles: roles.length,
    existingCanonicalExpenseCategories: categories.length,
    existingAdminCount: admins.length,
    businessRecordsPresent: false,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--execute') ? 'execute' : args.includes('--plan') ? 'plan' : 'dry-run';
  const validArgs = mode === 'execute'
    ? ['--execute','--confirm-fresh-production','YES']
    : mode === 'plan' ? ['--plan'] : args.length ? ['--dry-run'] : [];
  if (JSON.stringify(args) !== JSON.stringify(validArgs)) {
    throw new Error('Use --plan, --dry-run, or --execute --confirm-fresh-production YES.');
  }
  const uri = mode === 'plan' ? null : validateProductionUri(process.env.PRODUCTION_MONGODB_URI);
  const admin = mode === 'execute' ? validateAdmin(process.env) : null;
  const plan = await loadSchemaPlan();
  const summary = {
    mode,
    database: PRODUCTION_DB,
    collections: plan.collections.length,
    declaredIndexes: plan.collections.reduce((n,c) => n+c.indexes.length,0),
    canonicalRoles: plan.roles.length,
    expenseCategories: plan.categories.length,
    businessSeedRecords: 0,
  };
  if (mode === 'plan') { console.log(JSON.stringify(summary,null,2)); return; }
  // Raw client: no automatic create/index sync or other mongoose connection side effects.
  const client = new plan.mongoose.mongo.MongoClient(uri, {
    serverSelectionTimeoutMS: 20000, readPreference: 'primary',
  });
  try {
    await client.connect();
    const db = client.db();
    assertProductionScope(await db.command({ connectionStatus: 1, showPrivileges: true }));
    const before = await inspectFreshDb(db, plan, admin);
    console.log(JSON.stringify({ ...summary, before, executed: false },null,2));
    if (mode !== 'execute') return;

    // Initialize before the production API starts accepting traffic. Additive only.
    for (const c of plan.collections) {
      if (before.missingCollections.includes(c.name)) await db.createCollection(c.name);
      for (const { key, options } of c.indexes) await db.collection(c.name).createIndex(key, options);
    }
    const now = new Date();
    for (const r of plan.roles) {
      await db.collection('shoproles').updateOne({ roleKey: r.roleKey },
        { $setOnInsert: { ...r, createdAt: now, updatedAt: now } }, { upsert: true });
    }
    for (const c of plan.categories) {
      await db.collection('shopexpensecategories').updateOne({ tenantId: 'shop', key: c.key },
        { $setOnInsert: { ...c, tenantId: 'shop', isActive: true, createdAt: now, updatedAt: now } }, { upsert: true });
    }
    if (!before.existingAdminCount) {
      const { default: bcrypt } = await import('bcryptjs');
      const password = await bcrypt.hash(admin.password, 12);
      await db.collection('adminusers').insertOne({
        name: admin.name, phoneNumber: admin.phone, email: admin.email,
        password, role: 'super_admin', isActive: true, createdAt: now, updatedAt: now,
      });
    }
    console.log(JSON.stringify({ ...summary, after: await inspectFreshDb(db, plan, admin), executed: true },null,2));
  } finally { await client.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    // Do not disclose URI, password, server replies containing submitted data, or stack traces.
    const safe = err instanceof Error && /^(Set |Refusing connection:|Production user must|Fresh setup refuses|Connected database|Canonical role|Duplicate index|More than one model|Use )/.test(err.message);
    console.error(safe ? err.message : 'Initialization failed (' + (typeof err?.code === 'number' ? 'MongoDB code ' + err.code : err?.name ?? 'Error') + '). No existing business records were intentionally modified. Inspect locally before retrying.');
    process.exitCode = 1;
  });
}
