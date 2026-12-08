import { closeDb, resetDatabase } from './db.js';

/**
 * Wipes the local database and re-creates the schema with fresh demo data.
 * Usage: npm run db:reset   (alias: npm run seed). Refuses to touch Turso.
 */
export const seedDatabase = async () => {
  await resetDatabase();
  console.log('Database reset: schema created and demo data seeded (password: password123).');
};

if (process.argv[1] && process.argv[1].replace(/\/g, '/').endsWith('src/config/seed.js')) {
  await seedDatabase();
  await closeDb();
}
