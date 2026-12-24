import { AsyncLocalStorage } from 'async_hooks';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { warnIfEphemeralReceiptStorage } from './receipt-storage';
import { warnIfR2Misconfigured } from './r2';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { assignLegacyDocumentNumbers } from './record-numbering-core';

type Queryable = Pool | PoolClient;

const txStorage = new AsyncLocalStorage<PoolClient>();
/** True only for nested ensureSchema calls that run inside the boot promise. */
const schemaBootAls = new AsyncLocalStorage<boolean>();

let pool: Pool | null = null;
let schemaReady: Promise<void> | null = null;

function databaseUrl(): string {
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    // Build must not require a live database.
    return process.env.DATABASE_URL || 'postgresql://127.0.0.1:5432/invoiceflow_build';
  }
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      'DATABASE_URL is required. Start Postgres (see docker-compose.yml) and set DATABASE_URL in .env.local.'
    );
  }
  return url;
}

function getPool(): Pool {
  if (!pool) {
    const max = Number(process.env.PG_POOL_MAX || 10);
    pool = new Pool({
      connectionString: databaseUrl(),
      max,
      // pg-pool 3.14 (package-lock) keeps at least `min` idle clients instead of reaping them
      // all (it does not pre-open them). Avoids a fresh TCP+auth handshake after quiet periods.
      min: Math.min(2, max),
      // Default is 10s: idle connections were closed and the next page load paid a reconnect.
      idleTimeoutMillis: 300_000,
      // TCP keepalive so long-idle pooled connections are not silently dropped by proxies/NAT.
      keepAlive: true,
      // NOTE: both branches are `undefined`, so this line is currently a no-op — SSL behaviour
      // comes from DATABASE_URL (e.g. `?sslmode=...`) / PG* env vars. Left as-is on purpose.
      ssl: process.env.PGSSLMODE === 'disable' ? undefined : undefined,
    });
    pool.on('error', (err) => {
      console.error('[InvoiceFlow] Postgres pool error:', err);
    });
  }
  return pool;
}

function client(): Queryable {
  return txStorage.getStore() ?? getPool();
}

/** Convert SQLite `?` placeholders to Postgres `$1…$n`. */
export function convertPlaceholders(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

/** Light dialect fixes for SQL written for SQLite. */
export function adaptSql(sql: string): string {
  let out = sql;
  out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO');
  // Append ON CONFLICT DO NOTHING only when not already present and it's INSERT OR IGNORE style —
  // handled at call sites / via insertIgnore helper. For raw adapted strings that still say OR IGNORE:
  out = out.replace(/\bdatetime\s*\(\s*'now'\s*\)/gi, "to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')");
  out = out.replace(/\bexcluded\./gi, 'EXCLUDED.');
  out = out.replace(/\s+COLLATE\s+NOCASE\b/gi, '');
  // SQLite IFNULL → Postgres COALESCE
  out = out.replace(/\bIFNULL\s*\(/gi, 'COALESCE(');
  // SQLite allows MAX(a,b); Postgres needs GREATEST for scalar max.
  out = out.replace(/\bMAX\s*\(\s*0\s*,/gi, 'GREATEST(0,');
  return out;
}

function needsConflictDoNothing(originalSql: string): boolean {
  return /INSERT\s+OR\s+IGNORE\s+INTO/i.test(originalSql);
}

export interface RunResult {
  lastInsertRowid: number | bigint;
  changes: number;
}

const NO_RETURNING_TABLES = new Set([
  'expense_option_settings',
  'expense_report_sequence',
  'global_record_sequences',
  'rental_debit_note_seq',
  'rental_debit_note_styles',
  'integration_tokens',
  'hub_order_sequences',
  'integration_sync_state',
  'integration_settings',
  'app_migrations',
  'role_permissions',
  'kitchen_settings',
  'payment_ledger_tasks',
]);

function insertTableName(sql: string): string | null {
  const m = sql.match(/INSERT\s+INTO\s+([a-zA-Z_][a-zA-Z0-9_]*)/i);
  return m ? m[1].toLowerCase() : null;
}

export class PgStatement {
  constructor(private readonly originalSql: string) {}

  private prepared(): { text: string; returningId: boolean } {
    let sql = adaptSql(this.originalSql);
    const insertIgnore = needsConflictDoNothing(this.originalSql);
    if (insertIgnore && !/ON\s+CONFLICT/i.test(sql)) {
      sql = sql.replace(/;?\s*$/, '') + ' ON CONFLICT DO NOTHING';
    }
    const isInsert = /^\s*INSERT\b/i.test(sql);
    const hasReturning = /\bRETURNING\b/i.test(sql);
    const table = insertTableName(sql);
    let returningId = false;
    if (
      isInsert &&
      !hasReturning &&
      !insertIgnore &&
      table &&
      !NO_RETURNING_TABLES.has(table)
    ) {
      sql = sql.replace(/;?\s*$/, '') + ' RETURNING id';
      returningId = true;
    }
    return { text: convertPlaceholders(sql), returningId };
  }

  async get<T extends QueryResultRow = QueryResultRow>(
    ...params: unknown[]
  ): Promise<T | undefined> {
    await ensureSchema();
    const { text } = this.prepared();
    const res = await client().query<T>(text, params);
    return res.rows[0];
  }

  async all<T extends QueryResultRow = QueryResultRow>(...params: unknown[]): Promise<T[]> {
    await ensureSchema();
    const { text } = this.prepared();
    const res = await client().query<T>(text, params);
    return res.rows;
  }

  async run(...params: unknown[]): Promise<RunResult> {
    await ensureSchema();
    const { text, returningId } = this.prepared();
    const res = await client().query(text, params);
    const id = returningId && res.rows[0] && 'id' in res.rows[0] ? Number(res.rows[0].id) : 0;
    return {
      lastInsertRowid: id,
      changes: res.rowCount ?? 0,
    };
  }
}

async function loadSchemaSql(): Promise<string> {
  const schemaPath = path.join(process.cwd(), 'src', 'lib', 'pg-schema.sql');
  return fs.readFileSync(schemaPath, 'utf8');
}

/**
 * Split a SQL script into statements so each can autocommit separately.
 * Running the whole pg-schema.sql as one Query holds AccessExclusiveLock across
 * many tables until the end — concurrent SELECTs that join those tables deadlock
 * (e.g. invoices ↔ reconciliation_records).
 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      buf += c;
      if (c === '\n') inLineComment = false;
      i += 1;
      continue;
    }
    if (inBlockComment) {
      buf += c;
      if (c === '*' && next === '/') {
        buf += '/';
        i += 2;
        inBlockComment = false;
        continue;
      }
      i += 1;
      continue;
    }
    if (dollarTag !== null) {
      if (c === '$' && sql.startsWith(dollarTag, i)) {
        buf += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      buf += c;
      i += 1;
      continue;
    }
    if (inSingle) {
      buf += c;
      if (c === "'" && next === "'") {
        buf += next;
        i += 2;
        continue;
      }
      if (c === "'") inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      buf += c;
      if (c === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (c === '-' && next === '-') {
      buf += c + next;
      i += 2;
      inLineComment = true;
      continue;
    }
    if (c === '/' && next === '*') {
      buf += c + next;
      i += 2;
      inBlockComment = true;
      continue;
    }
    if (c === "'") {
      buf += c;
      inSingle = true;
      i += 1;
      continue;
    }
    if (c === '"') {
      buf += c;
      inDouble = true;
      i += 1;
      continue;
    }
    if (c === '$') {
      const rest = sql.slice(i);
      const m = rest.match(/^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/);
      if (m) {
        dollarTag = m[0];
        buf += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }
    if (c === ';') {
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = '';
      i += 1;
      continue;
    }
    buf += c;
    i += 1;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

async function tableNumbersAlreadyNormalized(
  conn: PoolClient,
  sql: string,
): Promise<boolean> {
  const row = (await conn.query<{ total: number; valid: number; distinct: number }>(sql)).rows[0];
  const total = Number(row?.total || 0);
  const valid = Number(row?.valid || 0);
  const distinct = Number(row?.distinct || 0);
  return total === valid && total === distinct;
}

async function applyUnifiedNumberingConstraints(conn: PoolClient): Promise<void> {
  await conn.query(`ALTER TABLE orders ALTER COLUMN reference_number SET NOT NULL`);
  await conn.query(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_reference_number_format`);
  await conn.query(`
    ALTER TABLE orders
    ADD CONSTRAINT orders_reference_number_format CHECK (reference_number ~ '^ORD-[0-9]{7}$')
  `);
  await conn.query(`ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_number_format`);
  await conn.query(`
    ALTER TABLE invoices
    ADD CONSTRAINT invoices_number_format CHECK (invoice_number ~ '^[0-9]{8}$')
  `);
  await conn.query(`ALTER TABLE quotations DROP CONSTRAINT IF EXISTS quotations_number_format`);
  await conn.query(`
    ALTER TABLE quotations
    ADD CONSTRAINT quotations_number_format CHECK (quote_number ~ '^[0-9]{8}$')
  `);
  await conn.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_reference_number ON orders(reference_number)`);
  await conn.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_number_global ON invoices(invoice_number)`);
  await conn.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_quotations_number_global ON quotations(quote_number)`);
}

async function migrateUnifiedRecordNumberingOnce(): Promise<void> {
  const conn = await getPool().connect();
  try {
    await conn.query('BEGIN');
    await conn.query(`SELECT pg_advisory_xact_lock(72910421)`);
    const done = await conn.query<{ key: string }>(
      `SELECT key FROM app_migrations WHERE key = 'unified_global_record_numbering_v1'`,
    );
    if (done.rows.length) {
      await conn.query('COMMIT');
      return;
    }

    const ordersNormalized = await tableNumbersAlreadyNormalized(
      conn,
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE reference_number ~ '^ORD-[0-9]{7}$')::int AS valid,
              COUNT(DISTINCT reference_number)::int AS distinct
       FROM orders`,
    );
    const invoicesNormalized = await tableNumbersAlreadyNormalized(
      conn,
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE invoice_number ~ '^[0-9]{8}$')::int AS valid,
              COUNT(DISTINCT invoice_number)::int AS distinct
       FROM invoices`,
    );
    const quotesNormalized = await tableNumbersAlreadyNormalized(
      conn,
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE quote_number ~ '^[0-9]{8}$')::int AS valid,
              COUNT(DISTINCT quote_number)::int AS distinct
       FROM quotations`,
    );

    let maxInvoice = 0;
    let maxQuote = 0;
    let orderSerial = 1;

    if (invoicesNormalized) {
      const maxRow = await conn.query<{ m: string | null }>(
        `SELECT MAX(CAST(invoice_number AS INTEGER)) AS m FROM invoices WHERE invoice_number ~ '^[0-9]{8}$'`,
      );
      maxInvoice = Number(maxRow.rows[0]?.m || 0);
    }
    if (quotesNormalized) {
      const maxRow = await conn.query<{ m: string | null }>(
        `SELECT MAX(CAST(quote_number AS INTEGER)) AS m FROM quotations WHERE quote_number ~ '^[0-9]{8}$'`,
      );
      maxQuote = Number(maxRow.rows[0]?.m || 0);
    }
    if (ordersNormalized) {
      const maxRow = await conn.query<{ m: string | null }>(
        `SELECT MAX(CAST(SUBSTR(reference_number, 5) AS INTEGER)) AS m
         FROM orders WHERE reference_number ~ '^ORD-[0-9]{7}$'`,
      );
      orderSerial = Number(maxRow.rows[0]?.m || 0) + 1;
    }

    // Numbers already unique and in the office format: do not re-stamp ORD-0000001…
    // (that UPDATE collides with live rows when the migration key is missing).
    if (!invoicesNormalized || !quotesNormalized || !ordersNormalized) {
    await conn.query(`
      UPDATE invoices
      SET external_invoice_number = invoice_number
      WHERE external_invoice_number IS NULL
        AND (source_platform <> 'manual' OR invoice_number !~ '^[0-9]+$')
    `);

    if (!invoicesNormalized) {
    const invoiceRows = await conn.query<{
      id: number;
      invoice_number: string;
      created_at: string;
    }>(`SELECT id, invoice_number, created_at FROM invoices ORDER BY created_at, id`);
    const invoiceNumbers = assignLegacyDocumentNumbers(
      invoiceRows.rows.map((row) => ({ id: row.id, value: row.invoice_number, created_at: row.created_at })),
    );
    await conn.query(`UPDATE invoices SET invoice_number = '__legacy_invoice_' || id`);
    for (const [id, serial] of Array.from(invoiceNumbers.entries())) {
      maxInvoice = Math.max(maxInvoice, serial);
      await conn.query(`UPDATE invoices SET invoice_number = $1 WHERE id = $2`, [
        String(serial).padStart(8, '0'),
        id,
      ]);
    }
    }

    if (!quotesNormalized) {
    const quoteRows = await conn.query<{
      id: number;
      quote_number: string;
      created_at: string;
    }>(`SELECT id, quote_number, created_at FROM quotations ORDER BY created_at, id`);
    const quoteNumbers = assignLegacyDocumentNumbers(
      quoteRows.rows.map((row) => ({ id: row.id, value: row.quote_number, created_at: row.created_at })),
    );
    await conn.query(`UPDATE quotations SET quote_number = '__legacy_quote_' || id`);
    for (const [id, serial] of Array.from(quoteNumbers.entries())) {
      maxQuote = Math.max(maxQuote, serial);
      await conn.query(`UPDATE quotations SET quote_number = $1 WHERE id = $2`, [
        String(serial).padStart(8, '0'),
        id,
      ]);
    }
    }

    if (!ordersNormalized) {
    const orderRows = await conn.query<{ id: number }>(
      `SELECT id FROM orders ORDER BY created_at, id`,
    );
    orderSerial = 1;
    for (const row of orderRows.rows) {
      await conn.query(`UPDATE orders SET reference_number = $1 WHERE id = $2`, [
        `ORD-${String(orderSerial).padStart(7, '0')}`,
        row.id,
      ]);
      orderSerial += 1;
    }
    }
    }

    const linkedQuotes = await conn.query<{
      id: number;
      fields_json: string | null;
      quote_number: string;
    }>(
      `SELECT o.id, o.fields_json, q.quote_number
       FROM orders o
       JOIN quotations q ON q.id = o.quotation_id`,
    );
    for (const row of linkedQuotes.rows) {
      let fields: Record<string, unknown> = {};
      try {
        fields = row.fields_json ? JSON.parse(row.fields_json) : {};
      } catch {
        fields = {};
      }
      fields.quotation_no = row.quote_number;
      await conn.query(`UPDATE orders SET fields_json = $1 WHERE id = $2`, [
        JSON.stringify(fields),
        row.id,
      ]);
    }

    await conn.query(`
      INSERT INTO global_record_sequences (record_type, next_serial)
      VALUES ('order', $1), ('quotation', $2), ('invoice', $3)
      ON CONFLICT (record_type) DO UPDATE
      SET next_serial = GREATEST(global_record_sequences.next_serial, EXCLUDED.next_serial)
    `, [orderSerial, maxQuote + 1, maxInvoice + 1]);

    await applyUnifiedNumberingConstraints(conn);
    await conn.query(
      `INSERT INTO app_migrations (key) VALUES ('unified_global_record_numbering_v1') ON CONFLICT DO NOTHING`,
    );
    await conn.query('COMMIT');
  } catch (error) {
    await conn.query('ROLLBACK');
    throw error;
  } finally {
    conn.release();
  }
}

async function migrateOrderStatusesV2Once(): Promise<void> {
  const conn = await getPool().connect();
  try {
    await conn.query('BEGIN');
    await conn.query(`SELECT pg_advisory_xact_lock(72910422)`);
    const done = await conn.query<{ key: string }>(
      `SELECT key FROM app_migrations WHERE key = 'order_status_workflow_v2'`,
    );
    if (done.rows.length) {
      await conn.query('COMMIT');
      return;
    }

    // Product decision: reset every existing order into the new workflow at OPEN.
    await conn.query(`UPDATE orders SET status = 'OPEN'`);
    await conn.query(`ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'OPEN'`);
    await conn.query(
      `INSERT INTO app_migrations (key) VALUES ('order_status_workflow_v2') ON CONFLICT DO NOTHING`,
    );
    await conn.query('COMMIT');
  } catch (error) {
    await conn.query('ROLLBACK');
    throw error;
  } finally {
    conn.release();
  }
}

async function syncGlobalRecordSequences(): Promise<void> {
  // Align counters to the highest issued number in each table. Using GREATEST()
  // only (never lowering) let Vitest fixtures (ORD-99999xx) inflate next_serial
  // permanently after the fixture rows were deleted.
  await getPool().query(`
    INSERT INTO global_record_sequences (record_type, next_serial)
    VALUES
      ('order', COALESCE((SELECT MAX(CAST(SUBSTR(reference_number, 5) AS INTEGER)) + 1 FROM orders WHERE reference_number ~ '^ORD-[0-9]{7}$'), 1)),
      ('quotation', COALESCE((SELECT MAX(CAST(quote_number AS INTEGER)) + 1 FROM quotations WHERE quote_number ~ '^[0-9]{8}$'), 1)),
      ('invoice', COALESCE((SELECT MAX(CAST(invoice_number AS INTEGER)) + 1 FROM invoices WHERE invoice_number ~ '^[0-9]{8}$'), 1))
    ON CONFLICT (record_type) DO UPDATE
    SET next_serial = EXCLUDED.next_serial
  `);
}

async function runBootDataFixes(): Promise<void> {
  await migrateUnifiedRecordNumberingOnce();
  await migrateOrderStatusesV2Once();
  // Keep counters aligned with live max on boot (also heals inflated test counters).
  await syncGlobalRecordSequences();

  // Sequence MAX scans once per DB (not every process cold start).
  const migSeq = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'boot_sequence_sync_once_v1'`
  );
  if (!migSeq.rows.length) {
    await syncGlobalRecordSequences();
    await client().query(`
      INSERT INTO expense_report_sequence (id, next_serial) VALUES (1, 1)
      ON CONFLICT (id) DO NOTHING
    `);
    const maxRow = await client().query<{ m: string | null }>(`
      SELECT MAX(CAST(SUBSTR(batch_id, 5) AS INTEGER)) AS m
      FROM expenses
      WHERE batch_id IS NOT NULL AND batch_id LIKE 'EXP-%' AND LENGTH(batch_id) >= 5
    `);
    const maxSerial = Number(maxRow.rows[0]?.m || 0);
    if (maxSerial > 0) {
      await client().query(
        `UPDATE expense_report_sequence SET next_serial = GREATEST(next_serial, $1) WHERE id = 1`,
        [maxSerial + 1]
      );
    }
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('boot_sequence_sync_once_v1') ON CONFLICT DO NOTHING`
    );
  } else {
    await client().query(`
      INSERT INTO expense_report_sequence (id, next_serial) VALUES (1, 1)
      ON CONFLICT (id) DO NOTHING
    `);
  }

  // Normalize utility billing mode labels (idempotent).
  await client().query(`
    UPDATE rental_units SET utility_billing_mode = 'company_shared_meter'
    WHERE utility_billing_mode = 'company_proxy'
  `);
  await client().query(`
    UPDATE rental_tenants SET utility_billing_mode = 'company_shared_meter'
    WHERE utility_billing_mode = 'company_proxy'
  `);

  // Purge expired trash.
  await client().query(`DELETE FROM deleted_records WHERE expires_at < to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')`);

  // Fix legacy permission section key (hyphen → underscore).
  await client().query(`
    UPDATE role_permissions SET section = 'kitchen_prep'
    WHERE section = 'kitchen-prep'
  `);
  // Drop obsolete role seeds (staff/viewer) and unused admin rows from the old boot path.
  await client().query(`DELETE FROM role_permissions WHERE role IN ('staff', 'viewer', 'admin')`);

  // Column must exist before any role_permissions insert/select uses access_level.
  await client().query(
    `ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS access_level TEXT NOT NULL DEFAULT 'none'`,
  );

  // One-time backfill from legacy allowed flag.
  const migAccessLevel = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'role_permissions_access_level_v1'`,
  );
  if (!migAccessLevel.rows.length) {
    await client().query(`UPDATE role_permissions SET access_level = 'none' WHERE allowed = 0`);
    await client().query(
      `UPDATE role_permissions SET access_level = 'read'
       WHERE allowed = 1 AND role = 'operator' AND section IN ('invoices', 'quotations')`,
    );
    await client().query(
      `UPDATE role_permissions SET access_level = 'write'
       WHERE allowed = 1 AND access_level = 'none'`,
    );
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('role_permissions_access_level_v1')`,
    );
  }

  // Role permissions: seed missing rows only; runtime access always reads role_permissions table.
  const { ensureRolePermissionRows } = await import('./permissions-server');
  await ensureRolePermissionRows();

  // Store wall-clock timestamps in Asia/Hong_Kong (existing DBs still had UTC column defaults).
  const migHkt = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'timestamp_defaults_asia_hong_kong_v1'`
  );
  if (!migHkt.rows.length) {
    const hktDefault = `(to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'))`;
    const alters: [string, string][] = [
      ['kitchen_movements', 'created_at'],
      ['kitchen_prep_orders', 'created_at'],
      ['kitchen_prep_orders', 'updated_at'],
      ['kitchen_settings', 'updated_at'],
      ['kitchen_order_fulfillments', 'updated_at'],
      ['activity_logs', 'created_at'],
    ];
    for (const [table, col] of alters) {
      await client().query(
        `ALTER TABLE ${table} ALTER COLUMN ${col} SET DEFAULT ${hktDefault}`
      );
    }
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('timestamp_defaults_asia_hong_kong_v1') ON CONFLICT DO NOTHING`
    );
  }

  // Allow kitchen_prep_orders.status = inactive (one-time constraint refresh).
  const mig = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'kitchen_prep_status_inactive'`
  );
  if (!mig.rows.length) {
    await client().query(`
      ALTER TABLE kitchen_prep_orders DROP CONSTRAINT IF EXISTS kitchen_prep_orders_status_check
    `);
    await client().query(`
      ALTER TABLE kitchen_prep_orders
        ADD CONSTRAINT kitchen_prep_orders_status_check
        CHECK (status IN ('inactive', 'scheduled', 'in_prep', 'completed'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('kitchen_prep_status_inactive') ON CONFLICT DO NOTHING`
    );
  }

  // Kitchen prep status v2: not_started / scheduled / prepped / stewing / completed.
  const migPrepStatusV2 = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'kitchen_prep_status_v2'`
  );
  if (!migPrepStatusV2.rows.length) {
    await client().query(`
      ALTER TABLE kitchen_prep_orders DROP CONSTRAINT IF EXISTS kitchen_prep_orders_status_check
    `);
    await client().query(`
      UPDATE kitchen_prep_orders SET status = 'not_started' WHERE status = 'inactive'
    `);
    await client().query(`
      UPDATE kitchen_prep_orders SET status = 'stewing' WHERE status = 'in_prep'
    `);
    await client().query(`
      ALTER TABLE kitchen_prep_orders
        ADD CONSTRAINT kitchen_prep_orders_status_check
        CHECK (status IN ('not_started', 'scheduled', 'prepped', 'stewing', 'completed'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('kitchen_prep_status_v2') ON CONFLICT DO NOTHING`
    );
  }

  // Allow kitchen_prep_orders.order_type = restock (補充存貨).
  const migType = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'kitchen_prep_order_type_restock'`
  );
  if (!migType.rows.length) {
    await client().query(`
      ALTER TABLE kitchen_prep_orders DROP CONSTRAINT IF EXISTS kitchen_prep_orders_order_type_check
    `);
    await client().query(`
      ALTER TABLE kitchen_prep_orders
        ADD CONSTRAINT kitchen_prep_orders_order_type_check
        CHECK (order_type IN ('daily', 'wedding', 'restock'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('kitchen_prep_order_type_restock') ON CONFLICT DO NOTHING`
    );
  }

  // Reconciliation approval workflow: Pending Approval + confidence / suggestion columns.
  const migRecon = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'reconciliation_approval_workflow_v1'`
  );
  if (!migRecon.rows.length) {
    await client().query(`
      ALTER TABLE reconciliation_records DROP CONSTRAINT IF EXISTS reconciliation_records_status_check
    `);
    await client().query(`
      ALTER TABLE reconciliation_records
        ADD CONSTRAINT reconciliation_records_status_check
        CHECK (status IN ('Unmatched', 'Pending Approval', 'Matched', 'Discrepancy'))
    `);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS confidence TEXT`);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS suggested_order_id INTEGER`);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS suggested_invoice_id INTEGER`);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS candidate_order_ids_json TEXT`);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS approved_by TEXT`);
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS approved_at TEXT`);
    await client().query(`
      ALTER TABLE reconciliation_records DROP CONSTRAINT IF EXISTS reconciliation_records_confidence_check
    `);
    await client().query(`
      ALTER TABLE reconciliation_records
        ADD CONSTRAINT reconciliation_records_confidence_check
        CHECK (confidence IS NULL OR confidence IN ('high', 'medium'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('reconciliation_approval_workflow_v1') ON CONFLICT DO NOTHING`
    );
  }

  // Manual payment entry: source=manual + receipt_path.
  const migReconManual = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'reconciliation_manual_entry_v1'`
  );
  if (!migReconManual.rows.length) {
    await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS receipt_path TEXT`);
    await client().query(`
      ALTER TABLE reconciliation_records DROP CONSTRAINT IF EXISTS reconciliation_records_source_check
    `);
    await client().query(`
      ALTER TABLE reconciliation_records
        ADD CONSTRAINT reconciliation_records_source_check
        CHECK (source IN ('yedpay', 'bank_upload', 'manual'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('reconciliation_manual_entry_v1') ON CONFLICT DO NOTHING`
    );
  }

  await client().query(`ALTER TABLE reconciliation_records ADD COLUMN IF NOT EXISTS created_by TEXT`);

  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS actual_qty_osmanthus INTEGER`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS actual_qty_red_date INTEGER`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS actual_qty_rock_sugar INTEGER`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS stewing_started_at TEXT`);

  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS bird_nest_osmanthus TEXT DEFAULT 'large'`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS bird_nest_red_date TEXT DEFAULT 'large'`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS bird_nest_rock_sugar TEXT DEFAULT 'large'`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS lines_json TEXT`);
  await client().query(`ALTER TABLE kitchen_prep_orders ADD COLUMN IF NOT EXISTS schedule_slot TEXT`);
  await client().query(
    `ALTER TABLE kitchen_prep_orders DROP CONSTRAINT IF EXISTS kitchen_prep_orders_schedule_slot_check`,
  );
  await client().query(`
    ALTER TABLE kitchen_prep_orders
      ADD CONSTRAINT kitchen_prep_orders_schedule_slot_check
      CHECK (schedule_slot IS NULL OR schedule_slot IN ('AM', 'PM'))
  `);

  // Extra manual payment methods: 現金 / 支票 / 銀行轉帳.
  const migReconMethods = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'reconciliation_payment_methods_v2'`
  );
  if (!migReconMethods.rows.length) {
    await client().query(`
      ALTER TABLE reconciliation_records DROP CONSTRAINT IF EXISTS reconciliation_records_payment_method_check
    `);
    await client().query(`
      ALTER TABLE reconciliation_records
        ADD CONSTRAINT reconciliation_records_payment_method_check
        CHECK (payment_method IN ('Yedpay', 'FPS', 'Payme', '現金', '支票', '銀行轉帳'))
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('reconciliation_payment_methods_v2') ON CONFLICT DO NOTHING`
    );
  }

  // Drop unused legacy kitchen/order activity tables (replaced by gift-box movements + activity_logs).
  const migDropLegacy = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'drop_legacy_kitchen_and_order_activities_v1'`
  );
  if (!migDropLegacy.rows.length) {
    await client().query(`DROP TABLE IF EXISTS order_activities CASCADE`);
    await client().query(`DROP TABLE IF EXISTS kitchen_daily_orders CASCADE`);
    await client().query(`DROP TABLE IF EXISTS kitchen_batches CASCADE`);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('drop_legacy_kitchen_and_order_activities_v1') ON CONFLICT DO NOTHING`
    );
  }

  // Needed for rental charge upsert ON CONFLICT; ignore if duplicate rows already exist.
  const migChargeUnique = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'rental_charge_items_upsert_unique_v1'`
  );
  if (!migChargeUnique.rows.length) {
    try {
      await client().query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_rental_charge_items_upsert
        ON rental_charge_items(user_id, unit_id, billing_period, charge_type)
      `);
    } catch (err) {
      console.error('[InvoiceFlow] Could not create rental_charge_items unique index:', err);
    }
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('rental_charge_items_upsert_unique_v1') ON CONFLICT DO NOTHING`
    );
  }

  const migCustomersSchema = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'customers_simplified_schema_v1'`
  );

  // Idempotent every boot — columns must exist before API queries / filtered index.
  await client().query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS company_name TEXT`);
  await client().query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS ordered TEXT`);
  await client().query(`ALTER TABLE rental_tenants ADD COLUMN IF NOT EXISTS company_name TEXT`);
  await client().query(`ALTER TABLE rental_tenants ADD COLUMN IF NOT EXISTS contact_name TEXT`);
  await client().query(`ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS tenant_contact_name TEXT`);
  await client().query(`ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS tenant_company_name TEXT`);
  await client().query(`ALTER TABLE rental_tenants ADD COLUMN IF NOT EXISTS address TEXT`);
  await client().query(`ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS tenant_address TEXT`);
  await client().query(`ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS tenant_notes TEXT`);
  await client().query(
    `CREATE INDEX IF NOT EXISTS idx_customers_user_ordered ON customers(user_id, ordered)`
  );

  if (!migCustomersSchema.rows.length) {
    const cityCol = await client().query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'city'`
    );
    if (cityCol.rows.length) {
      await client().query(`
        UPDATE customers SET address = trim(both from concat_ws(', ',
          nullif(trim(address), ''), nullif(trim(city), ''),
          nullif(trim(state), ''), nullif(trim(zip), '')))
        WHERE city IS NOT NULL OR state IS NOT NULL OR zip IS NOT NULL
      `);
    }
    await client().query(`ALTER TABLE customers DROP COLUMN IF EXISTS city`);
    await client().query(`ALTER TABLE customers DROP COLUMN IF EXISTS state`);
    await client().query(`ALTER TABLE customers DROP COLUMN IF EXISTS zip`);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('customers_simplified_schema_v1') ON CONFLICT DO NOTHING`
    );
  }

  const migDropLineItemServiceDate = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'drop_line_item_service_date_v1'`
  );
  if (!migDropLineItemServiceDate.rows.length) {
    await client().query(`ALTER TABLE invoice_items DROP COLUMN IF EXISTS service_date`);
    await client().query(`ALTER TABLE quotation_items DROP COLUMN IF EXISTS service_date`);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('drop_line_item_service_date_v1') ON CONFLICT DO NOTHING`
    );
  }

  await client().query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS quotation_id INTEGER`);
  await client().query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS deposit_amount DOUBLE PRECISION`);
  await client().query(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS thumbnail_file_id INTEGER`);
  await client().query(`ALTER TABLE quotations ADD COLUMN IF NOT EXISTS thumbnail_file_id INTEGER`);
  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_invoices_quotation ON invoices(quotation_id)
    WHERE quotation_id IS NOT NULL
  `);

  const { migrateCustomerDedupOnce } = await import('./customer-server');
  await migrateCustomerDedupOnce();

  await client().query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_type TEXT`);
  await client().query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS due_date TEXT`);
  await client().query(`ALTER TABLE kitchen_settings ADD COLUMN IF NOT EXISTS catalog_merge_version TEXT`);
  await client().query(
    `ALTER TABLE kitchen_finished ADD COLUMN IF NOT EXISTS wedding_quantity INTEGER NOT NULL DEFAULT 0`,
  );
  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_orders_user_kitchen_type ON orders(user_id, order_type)
    WHERE order_type IS NOT NULL
  `);

  const migOrderType = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'orders_order_type_column_v1'`
  );
  if (!migOrderType.rows.length) {
    await client().query(`
      UPDATE orders
      SET order_type = NULLIF(TRIM(fields_json::jsonb->>'order_type'), '')
      WHERE order_type IS NULL
        AND fields_json IS NOT NULL
        AND btrim(fields_json) <> ''
        AND fields_json::jsonb ? 'order_type'
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('orders_order_type_column_v1') ON CONFLICT DO NOTHING`
    );
  }

  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_orders_user_due_date ON orders(user_id, due_date)
    WHERE due_date IS NOT NULL AND btrim(due_date) <> ''
  `);
  const migDueDate = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'orders_due_date_column_v1'`
  );
  if (!migDueDate.rows.length) {
    await client().query(`
      UPDATE orders
      SET due_date = NULLIF(TRIM(fields_json::jsonb->>'due_date'), '')
      WHERE due_date IS NULL
        AND fields_json IS NOT NULL
        AND btrim(fields_json) <> ''
        AND fields_json::jsonb ? 'due_date'
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('orders_due_date_column_v1') ON CONFLICT DO NOTHING`
    );
  }

  await client().query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS attended_at TEXT`);
  await client().query(`ALTER TABLE part_time_staff ADD COLUMN IF NOT EXISTS scheduled_hours DOUBLE PRECISION NOT NULL DEFAULT 0`);
  await client().query(`ALTER TABLE part_time_staff ADD COLUMN IF NOT EXISTS shift_hours DOUBLE PRECISION`);
  await client().query(`ALTER TABLE part_time_staff ADD COLUMN IF NOT EXISTS shift_rate DOUBLE PRECISION`);
  await client().query(`ALTER TABLE part_time_staff ADD COLUMN IF NOT EXISTS scheduled_minutes INTEGER NOT NULL DEFAULT 0`);
  await client().query(`ALTER TABLE part_time_staff ADD COLUMN IF NOT EXISTS shift_minutes INTEGER`);
  const migPartTimeMinutes = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'part_time_scheduled_minutes_v1'`
  );
  if (!migPartTimeMinutes.rows.length) {
    // Whole hours already stored (4 → 240) stay the same length. Fractional hours
    // such as 4.5 become 270 minutes. Rows already on minutes are left alone.
    await client().query(`
      UPDATE part_time_staff
      SET scheduled_minutes = ROUND((scheduled_hours * 60)::numeric)::integer
      WHERE scheduled_minutes = 0
        AND scheduled_hours > 0
    `);
    await client().query(`
      UPDATE part_time_staff
      SET shift_minutes = ROUND((shift_hours * 60)::numeric)::integer
      WHERE shift_minutes IS NULL
        AND shift_hours IS NOT NULL
        AND shift_hours > 0
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('part_time_scheduled_minutes_v1') ON CONFLICT DO NOTHING`
    );
  }
  const migAttended = await client().query<{ key: string }>(
    `SELECT key FROM app_migrations WHERE key = 'orders_attended_at_backfill_v1'`
  );
  if (!migAttended.rows.length) {
    await client().query(`
      UPDATE orders
      SET attended_at = COALESCE(NULLIF(TRIM(created_at), ''), to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'))
      WHERE attended_at IS NULL
        AND source_platform IS NOT NULL
        AND source_platform <> 'manual'
    `);
    await client().query(
      `INSERT INTO app_migrations (key) VALUES ('orders_attended_at_backfill_v1') ON CONFLICT DO NOTHING`
    );
  }

  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_activity_logs_entity_created ON activity_logs(entity_type, entity_id, created_at DESC, id DESC)
  `);
  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_kitchen_prep_active_date ON kitchen_prep_orders(user_id, stewing_date ASC, id ASC)
      WHERE status != 'completed'
  `);
  await client().query(`
    CREATE INDEX IF NOT EXISTS idx_kitchen_prep_unfinished ON kitchen_prep_orders(user_id)
      WHERE status != 'completed'
  `);

  const { migrateNestieeGiftBoxQtysOnce } = await import('./nestiee-gift-box-server');
  await migrateNestieeGiftBoxQtysOnce();

  // One-shot backfill of the 20 Nov–4 Dec 2026 wedding-gift feed. Inserts only; app_migrations records it.
  const { backfillCindyGiftUpdatesOnce } = await import('./ops-gift-cindy-backfill');
  await backfillCindyGiftUpdatesOnce();

  // One-shot 改收貨日期 for Nestiee #12455. Inserts one feed row; does not update the order.
  const { backfillWooShipOrder12455ReceiptDateOnce } = await import('./woo-ship-12455-backfill');
  await backfillWooShipOrder12455ReceiptDateOnce();

  // First boot of 婚禮回禮 deduction: mark orders already packed so go-live stock is not reduced.
  const { ensureWeddingPackedGoLiveBaseline } = await import('./kitchen-server');
  await ensureWeddingPackedGoLiveBaseline();
}

/**
 * Bump when runBootDataFixes() (or a helper it calls) gains a step that must run again on
 * databases that were already migrated. As a safety net the source of db.ts and of the
 * permission / boot-helper modules is hashed too (see BOOT_FINGERPRINT_FILES), so most edits
 * already force one full boot on the next deploy.
 */
const BOOT_FIXES_VERSION = '2026-10-13.1';
const SCHEMA_BOOT_KEY_PREFIX = 'schema_boot:';
/** Files (under src/lib) whose content affects what the full boot does. Missing files are skipped. */
const BOOT_FINGERPRINT_FILES = [
  'db.ts',
  'permissions.ts',
  'permissions-server.ts',
  'customer-server.ts',
  'nestiee-gift-box-server.ts',
  'record-numbering-core.ts',
];

/** Hash of pg-schema.sql + boot-fix version + boot helper sources. Changes ⇒ full boot runs again. */
export function schemaBootFingerprint(schemaSql: string): string {
  const h = crypto.createHash('sha256');
  h.update(`boot-fixes:${BOOT_FIXES_VERSION}\n`);
  h.update(schemaSql);
  for (const file of BOOT_FINGERPRINT_FILES) {
    h.update(`\n-- file:${file}\n`);
    try {
      h.update(fs.readFileSync(path.join(process.cwd(), 'src', 'lib', file)));
    } catch {
      h.update('<missing>');
    }
  }
  return h.digest('hex').slice(0, 32);
}

/** One query: has this exact schema + boot-fix fingerprint already been applied to this DB? */
async function schemaBootAlreadyApplied(key: string): Promise<boolean> {
  if (process.env.SCHEMA_BOOT_FORCE === '1') return false;
  try {
    const res = await getPool().query(`SELECT 1 FROM app_migrations WHERE key = $1`, [key]);
    return res.rows.length > 0;
  } catch (err) {
    // 42P01 undefined_table: fresh database, app_migrations not created yet.
    if ((err as { code?: string } | null)?.code === '42P01') return false;
    throw err;
  }
}

async function markSchemaBootApplied(key: string): Promise<void> {
  await getPool().query(`INSERT INTO app_migrations (key) VALUES ($1) ON CONFLICT DO NOTHING`, [key]);
  await getPool().query(
    `DELETE FROM app_migrations WHERE key LIKE '${SCHEMA_BOOT_KEY_PREFIX}%' AND key <> $1`,
    [key],
  );
}

export async function ensureSchema(): Promise<void> {
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  // Nested call from boot helpers (e.g. seedRolePermissionsIfEmpty → db.prepare) must not
  // await the in-flight schemaReady promise — that deadlocks login and every first DB use.
  if (schemaBootAls.getStore()) {
    return;
  }
  if (!schemaReady) {
    schemaReady = schemaBootAls
      .run(true, async () => {
        const started = Date.now();
        const sql = await loadSchemaSql();
        const bootKey = SCHEMA_BOOT_KEY_PREFIX + schemaBootFingerprint(sql);
        // Fast path: an already-migrated DB with unchanged schema/boot code costs one query
        // instead of ~250 sequential statements on the first request after every restart.
        if (await schemaBootAlreadyApplied(bootKey)) {
          warnIfEphemeralReceiptStorage();
          warnIfR2Misconfigured();
          return;
        }
        // Autocommit each statement so AccessExclusiveLock is released between ALTERs.
        // A single multi-statement Query holds locks across invoices + reconciliation_records
        // and deadlocks concurrent JOINs (Postgres 40P01).
        for (const stmt of splitSqlStatements(sql)) {
          await getPool().query(stmt);
        }
        await runBootDataFixes();
        // Only recorded after everything above succeeded, so a failed boot retries in full.
        await markSchemaBootApplied(bootKey);
        console.info(`[InvoiceFlow] Schema + boot fixes applied in ${Date.now() - started}ms (${bootKey}).`);
        warnIfEphemeralReceiptStorage();
        warnIfR2Misconfigured();
      })
      .catch((err) => {
        schemaReady = null;
        throw err;
      });
  }
  await schemaReady;
}

const db = {
  prepare(sql: string) {
    return new PgStatement(sql);
  },

  async exec(sql: string): Promise<void> {
    await ensureSchema();
    const adapted = adaptSql(sql);
    await client().query(adapted);
  },

  /**
   * Async transaction. Call as: `await db.transaction(async () => { ... })`
   * (unlike better-sqlite3 which returned a runner function).
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    await ensureSchema();
    const existing = txStorage.getStore();
    if (existing) {
      return fn();
    }
    const conn = await getPool().connect();
    try {
      await conn.query('BEGIN');
      const result = await txStorage.run(conn, fn);
      await conn.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await conn.query('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    } finally {
      conn.release();
    }
  },
};

export default db;
export { getPool };
