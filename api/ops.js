// Guarded platform ops: database backups and migration application.
//
// Auth (either):
//   - x-ops-key: <OPS_RUNNER_KEY>        for manual runs (ops, CI, me)
//   - Authorization: Bearer <CRON_SECRET> for Vercel Cron (nightly backup)
// If neither env var is set the endpoint denies everything.
//
// Database access uses POSTGRES_URL_NON_POOLING, injected by the
// Vercel <-> Supabase integration -- the credential lives only in the
// function runtime, never in the repo or the browser.
//
//   GET /api/ops?op=status              -> which repo migrations are applied
//   GET /api/ops?op=migrate&version=N   -> run supabase/migrations/N_*.sql
//                                          inside one transaction + record it
//                                          (&force=1 re-runs a recorded one --
//                                          migrations must be idempotent)
//   GET /api/ops?op=backup              -> dump public+auth.users tables to
//                                          gzipped JSON in the Blob store,
//                                          keep the last 14 days
//   GET /api/ops?op=download&file=...   -> stream a private backup blob back
//                                          (for restores)

import { promises as fs } from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import pgPkg from 'pg'
import { put, list, del, get } from '@vercel/blob'

export const config = { maxDuration: 60 }

const { Client } = pgPkg

const KEEP_DAYS = 14
const EXTRA_TABLES = ['auth.users', 'storage.objects', 'supabase_migrations.schema_migrations']

function authorized(req) {
  const opsKey = process.env.OPS_RUNNER_KEY
  if (opsKey && req.headers['x-ops-key'] === opsKey) return true
  const cron = process.env.CRON_SECRET
  if (cron && req.headers.authorization === `Bearer ${cron}`) return true
  return false
}

async function db() {
  // TENGAPOS_DB_URL wins: the Vercel<->Supabase integration vars point at a
  // different (dead) project's pooler, so POSTGRES_* alone can't be trusted.
  const raw = process.env.TENGAPOS_DB_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL
  if (!raw) throw new Error('No Postgres connection string in env')
  // The integration URL carries sslmode=*, which pg-connection-string uses to
  // build its own ssl options and can override rejectUnauthorized -- strip the
  // ssl params and control TLS ourselves.
  const url = raw.replace(/([?&])(sslmode|sslcert|sslkey|sslrootcert|sslcrl|ssl_min_protocol_version)=[^&]*/g, '$1').replace(/[?&]$/, '')
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await client.connect()
  return client
}

// includeFiles can land under different roots depending on the runtime --
// try the usual candidates.
async function migrationsDir() {
  const candidates = [
    path.join(process.cwd(), 'supabase', 'migrations'),
    path.join(process.cwd(), '..', 'supabase', 'migrations'),
    path.resolve(process.cwd(), '../../supabase/migrations'),
  ]
  for (const dir of candidates) {
    try {
      const entries = await fs.readdir(dir)
      if (entries.some((e) => e.endsWith('.sql'))) return dir
    } catch { /* try next */ }
  }
  throw new Error('supabase/migrations not found in function bundle')
}

async function listMigrationFiles() {
  const dir = await migrationsDir()
  const files = (await fs.readdir(dir)).filter((f) => /^\d+_.*\.sql$/.test(f))
  return files.map((f) => ({ file: f, version: f.split('_')[0] })).sort((a, b) => a.version.localeCompare(b.version))
}

async function appliedVersions(client) {
  const { rows } = await client.query(
    `SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`,
  ).catch(() => ({ rows: [] }))
  return new Set(rows.map((r) => r.version))
}

async function runBackup() {
  const client = await db()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + 'Z'
  const prefix = `backups/${stamp}/`
  const manifest = { started_at: new Date().toISOString(), tables: [] }

  try {
    const { rows: tables } = await client.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
    )
    const names = [...tables.map((t) => `public.${t.table_name}`), ...EXTRA_TABLES]

    for (const fqname of names) {
      let rows
      try {
        ;({ rows } = await client.query(`SELECT row_to_json(t) AS row FROM ${fqname} t`))
      } catch (err) {
        manifest.tables.push({ table: fqname, skipped: err.message })
        continue
      }
      const jsonl = rows.map((r) => JSON.stringify(r.row)).join('\n')
      const gz = zlib.gzipSync(jsonl, { level: 6 })
      const blob = await put(`${prefix}${fqname}.jsonl.gz`, gz, {
        access: 'private',
        contentType: 'application/gzip',
        addRandomSuffix: false,
      })
      manifest.tables.push({ table: fqname, rows: rows.length, bytes: gz.length, url: blob.url })
    }
  } finally {
    await client.end()
  }

  manifest.finished_at = new Date().toISOString()
  manifest.rows_total = manifest.tables.reduce((s, t) => s + (t.rows || 0), 0)
  await put(`${prefix}manifest.json`, JSON.stringify(manifest, null, 2), {
    access: 'private',
    contentType: 'application/json',
    addRandomSuffix: false,
  })

  // Keep only the last KEEP_DAYS days of backups.
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400e3)
  let cursor
  const doomed = []
  do {
    const page = await list({ prefix: 'backups/', limit: 1000, cursor })
    for (const b of page.blobs) {
      const stamp = stampFromPath(b.pathname)
      if (stamp && stamp < cutoff) doomed.push(b.url)
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  if (doomed.length) await del(doomed)

  return { prefix, tables: manifest.tables.length, rows: manifest.rows_total, pruned: doomed.length }
}

function stampFromPath(pn) {
  const m = pn.match(/^backups\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\//)
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' })
    return
  }
  if (!authorized(req)) {
    res.status(401).json({ error: 'Unauthorized' })
    return
  }

  const op = req.query.op || (req.body && req.body.op)

  try {
    if (op === 'status') {
      const files = await listMigrationFiles()
      const client = await db()
      let applied
      try {
        applied = await appliedVersions(client)
      } finally {
        await client.end()
      }
      const pending = files.filter((f) => !applied.has(f.version))
      res.status(200).json({
        applied_count: applied.size,
        on_disk: files.length,
        pending: pending.map((p) => p.file),
      })
      return
    }

    if (op === 'migrate') {
      const version = String(req.query.version || '')
      if (!/^\d{6,}$/.test(version)) {
        res.status(400).json({ error: 'version must be a numeric migration version' })
        return
      }
      const files = await listMigrationFiles()
      const target = files.find((f) => f.version === version)
      if (!target) {
        res.status(404).json({ error: `no migration file for version ${version}` })
        return
      }
      const force = req.query.force === '1'
      const client = await db()
      try {
        const applied = await appliedVersions(client)
        if (applied.has(version) && !force) {
          res.status(200).json({ applied: false, already_recorded: true, file: target.file })
          return
        }
        const sql = await fs.readFile(path.join(await migrationsDir(), target.file), 'utf8')
        await client.query('BEGIN')
        try {
          await client.query(sql)
          await client.query(
            'INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING',
            [version, target.file.replace(/\.sql$/, '')],
          )
          await client.query('COMMIT')
        } catch (err) {
          await client.query('ROLLBACK')
          throw err
        }
        res.status(200).json({ applied: true, file: target.file })
      } finally {
        await client.end()
      }
      return
    }

    if (op === 'backup') {
      if (!process.env.BLOB_READ_WRITE_TOKEN) {
        res.status(503).json({ error: 'Blob store not connected (BLOB_READ_WRITE_TOKEN missing)' })
        return
      }
      const result = await runBackup()
      res.status(200).json(result)
      return
    }

    if (op === 'download') {
      const file = String(req.query.file || '')
      if (!/^backups\/[\w.-]+\/[\w.-]+(\.jsonl\.gz|\.json)$/.test(file)) {
        res.status(400).json({ error: 'file must be a path inside backups/' })
        return
      }
      const { stream, blob } = await get(file, { access: 'private' })
      res.setHeader('Content-Type', blob.contentType || 'application/gzip')
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`)
      Readable.fromWeb(stream).pipe(res)
      return
    }

    res.status(400).json({ error: 'unknown op (status | migrate | backup | download)' })
  } catch (err) {
    res.status(500).json({ error: err?.message || 'op failed' })
  }
}
