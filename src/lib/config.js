const env = process.env;

export const config = {
  databaseUrl: env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/quickcommerce',
  databasePoolSize: Number(env.DATABASE_POOL_SIZE ?? 20),
  redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
  port: Number(env.PORT ?? 4000),
  gatewayPort: Number(env.GATEWAY_PORT ?? 4100),
  gatewayUrl: env.GATEWAY_URL ?? 'http://localhost:4100',
  publicApiUrl: env.PUBLIC_API_URL ?? 'http://localhost:4000',
  sessionSecret: env.SESSION_SECRET ?? 'dev-session-secret',
  webhookSecret: env.WEBHOOK_SECRET ?? 'dev-webhook-secret',
  reservationSeconds: Number(env.RESERVATION_SECONDS ?? 300),
  apiProcesses: Number(env.API_PROCESSES ?? 1),
  // How long the simulated rider spends in each stage.
  deliveryStepSeconds: Number(env.DELIVERY_STEP_SECONDS ?? 8),
  demoMode: (env.DEMO_MODE ?? 'true') === 'true',
};
