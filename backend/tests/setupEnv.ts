const DEFAULT_TEST_DB_URL =
  'postgresql://tomato:tomato123@localhost:5432/tomato_test?schema=public';
const DEFAULT_TEST_REDIS_URL = 'redis://localhost:6379/1';

const resolvedTestDbUrl = process.env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DB_URL;
if (!resolvedTestDbUrl.includes('tomato_test')) {
  throw new Error(
    'Refusing to run destructive test suite unless TEST_DATABASE_URL targets a database containing "tomato_test".',
  );
}

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = resolvedTestDbUrl;
process.env.REDIS_URL = process.env.TEST_REDIS_URL?.trim() || DEFAULT_TEST_REDIS_URL;
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test_jwt_secret_for_automated_suite';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN ?? '1d';
process.env.ENABLE_EVAL_ENDPOINTS = 'false';
process.env.ENABLE_MOCK_PAYMENTS = 'false';
process.env.DISPATCH_OFFER_TIMEOUT_MS = '30000';
process.env.DISPATCH_RADIUS_KM = '10';
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test';
