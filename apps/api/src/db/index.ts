import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import * as schema from './schema/index.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 24,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 25000,
  keepAlive: true,
});

let hasLoggedInitialPgConnect = false;
pool.on('connect', () => {
  if (!hasLoggedInitialPgConnect) {
    hasLoggedInitialPgConnect = true;
    logger.info('Connected to PostgreSQL pool (pgvector enabled)');
  }
});

pool.on('error', (err) => {
  logger.error({ err }, 'Unexpected error on idle PostgreSQL client');
});

export const db = drizzle(pool, { schema });
