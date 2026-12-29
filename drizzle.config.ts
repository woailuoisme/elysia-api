import { defineConfig } from 'drizzle-kit';
import { loadDotenvFile } from './database/env';

loadDotenvFile();
const dbUrl = process.env.DB_URL?.trim();

export default defineConfig({
  schema: './src/db/schema/index.ts',
  out: './database/migrations',
  dialect: 'postgresql',
  ...(dbUrl ? { dbCredentials: { url: dbUrl } } : {}),
  schemaFilter: ['public'],
});
