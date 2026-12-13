import pg from 'pg';
import { env } from './config.js';

pg.types.setTypeParser(1700, parseFloat); // NUMERIC -> JS number
pg.types.setTypeParser(20, parseInt);     // BIGINT (e.g. COUNT) -> JS number

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
pool.on('error', err => console.error('Idle DB client error', err));

export const query = (text, params) => pool.query(text, params);

export async function withTx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}