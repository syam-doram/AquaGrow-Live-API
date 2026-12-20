// Unit/HTTP tests run isolated: never use a real database or messaging credentials.
process.env.NODE_ENV = 'test';
process.env.ENABLE_BACKGROUND_JOBS = 'false';
process.env.ENABLE_TEST_AUTH_BYPASS = 'false';
for (const key of ['MONGODB_URI','STAGING_MONGODB_URI','PRODUCTION_MONGODB_URI',
  'FIREBASE_SERVICE_ACCOUNT_KEY','FAST2SMS_API_KEY','WHATSAPP_API_TOKEN','GEMINI_API_KEY']) {
  process.env[key] = '';
}
