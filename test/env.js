// Imported first, so these settings are in place before config.js reads them.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL
  ?? 'postgres://postgres:postgres@localhost:5432/quickcommerce_test';
process.env.GATEWAY_URL = 'http://localhost:4199';
process.env.PUBLIC_API_URL = 'http://localhost:4099';
if (!/test/.test(process.env.DATABASE_URL)) throw new Error('Tests wipe the database, so its name must contain "test".');
