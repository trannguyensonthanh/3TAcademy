import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema/index.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    // Cổng 54320 khớp đúng với ánh xạ cổng PostgreSQL của Docker dev (`docker-compose.dev.yml`),
    // không phải cổng mặc định 5432 bên trong container.
    url: process.env.DATABASE_URL || 'postgres://edutech_user:edutech_secret_2026@localhost:54320/edutech_db',
  },
  verbose: true,
  strict: true,
});
