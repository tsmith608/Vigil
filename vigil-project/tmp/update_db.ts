
import { pool } from '../lib/pg';

async function migrate() {
    console.log('Starting migration...');
    const client = await pool.connect();
    try {
        await client.query(`
      ALTER TABLE public.tles 
      ADD COLUMN IF NOT EXISTS "country" TEXT,
      ADD COLUMN IF NOT EXISTS "orbit_regime" TEXT,
      ADD COLUMN IF NOT EXISTS "payload_type" TEXT;
    `);
        console.log('Migration successful: Added country, orbit_regime, and payload_type columns.');
    } catch (err) {
        console.error('Migration failed:', err);
    } finally {
        client.release();
        pool.end();
    }
}

migrate();
