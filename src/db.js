import pg from 'pg';

let impl;

if (process.env.PGLITE_TEST) {
  // In-process Postgres, used by npm test. Never active in production.
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite();
  impl = { query: (t, p) => lite.query(t, p), exec: (t) => lite.exec(t), end: () => lite.close() };
} else {
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false }
  });
  // pg runs multi-statement SQL fine over the simple query protocol, so exec is
  // just query here. pglite needs its own entry point for it, hence the split.
  impl = { query: (t, p) => pool.query(t, p), exec: (t) => pool.query(t), end: () => pool.end() };
}

export const pool = impl;
export const query = impl.query;
export const exec = impl.exec;
