/**
 * Trend history in SQLite (`<data>/trends/snapshots.sqlite`, its own file so the trend engine
 * never touches the app database's migrations). Five small tables:
 *
 * - `checks`: when each source was last asked, answered and had something new. An unchanged
 *   answer only moves these times; it is not stored as another batch.
 * - `batches`: each source fetch (source, region, time, raw items as JSON; 3 days). The newest batch
 *   per source/region is what every 10-minute re-rank works from, so a restart re-ranks
 *   without a single network request.
 * - `snapshots`: one row per item per fetch: `(source, region, item_key, rank, value,
 *   fetched_at)`, the per-source chart history (kworb streams, YouTube views…).
 * - `signal_history`: hourly rank/weight of every top signal per scope (ALL or a region),
 *   the input of the New / Rising / Peaking / Fading labels.
 * - `signal_seen`: first/last time each signal was seen per scope, with its last data, so
 *   items that left the charts decay instead of vanishing.
 *
 * Everything older than 30 days is pruned (which also satisfies YouTube's 30-day rule).
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { normalize } from './extract.ts'
import type { SignalKind, SourceItem, TrendSignal } from './types.ts'

export const RETENTION_MS = 30 * 86_400_000

export interface Batch {
  source: string
  region: string
  at: number
  items: SourceItem[]
}

/** What asking a source last came to (schedule.ts decides from it when to ask again). */
export interface SourceCheck {
  /** Last time it was asked. */
  at: number
  /** Last time it answered, and last time it had something new. */
  okAt: number
  changedAt: number
  /** Failures in a row. */
  fails: number
  /** Not before this time, when it named one (`Retry-After`). */
  notBefore: number
}

export interface HistoryPoint {
  at: number
  rank: number
  weight: number
}

export interface SeenRow {
  kind: SignalKind
  key: string
  firstSeen: number
  lastSeen: number
  lastWeight: number
  signal: TrendSignal
}

/** "artist – title" for sounds (feat./remix stripped by soundKey upstream), else the text. */
export const itemKey = (item: SourceItem): string =>
  normalize(
    item.kind === 'sound' && item.meta?.artist
      ? `${item.meta.artist.split(/,|&| feat/i)[0]} - ${item.title.replace(/\s*[([].*?[)\]]/g, '')}`
      : item.title,
  )

export class SnapshotStore {
  readonly db: DatabaseSync
  readonly #s: Record<string, StatementSync>

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS batches (
        source TEXT NOT NULL, region TEXT NOT NULL, at INTEGER NOT NULL, items TEXT NOT NULL,
        PRIMARY KEY (source, region, at)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS checks (
        source TEXT NOT NULL, region TEXT NOT NULL, at INTEGER NOT NULL, ok_at INTEGER NOT NULL,
        changed_at INTEGER NOT NULL, fails INTEGER NOT NULL, not_before INTEGER NOT NULL,
        PRIMARY KEY (source, region)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS snapshots (
        source TEXT NOT NULL, region TEXT NOT NULL, item_key TEXT NOT NULL, kind TEXT NOT NULL,
        rank INTEGER NOT NULL, value REAL, fetched_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS snapshots_key ON snapshots (item_key, region, fetched_at);
      CREATE INDEX IF NOT EXISTS snapshots_at ON snapshots (fetched_at);
      CREATE TABLE IF NOT EXISTS signal_history (
        scope TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
        rank INTEGER NOT NULL, weight REAL NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS signal_history_key ON signal_history (scope, kind, key, at);
      CREATE INDEX IF NOT EXISTS signal_history_at ON signal_history (at);
      CREATE TABLE IF NOT EXISTS signal_seen (
        scope TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL,
        first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, last_weight REAL NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (scope, kind, key)
      ) STRICT;
    `)
    const p = (sql: string): StatementSync => this.db.prepare(sql)
    this.#s = {
      insertBatch: p(
        'INSERT OR REPLACE INTO batches (source, region, at, items) VALUES (?, ?, ?, ?)',
      ),
      insertSnap: p(
        'INSERT INTO snapshots (source, region, item_key, kind, rank, value, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ),
      latest: p(`SELECT b.source, b.region, b.at, b.items FROM batches b
        JOIN (SELECT source, region, MAX(at) AS at FROM batches GROUP BY source, region) m
        ON b.source = m.source AND b.region = m.region AND b.at = m.at`),
      checks: p('SELECT * FROM checks'),
      setCheck: p('INSERT OR REPLACE INTO checks VALUES (?, ?, ?, ?, ?, ?, ?)'),
      itemHistory: p(
        'SELECT rank, value, fetched_at FROM snapshots WHERE source = ? AND region = ? AND item_key = ? AND fetched_at >= ? ORDER BY fetched_at',
      ),
      insertHist: p(
        'INSERT INTO signal_history (scope, kind, key, rank, weight, at) VALUES (?, ?, ?, ?, ?, ?)',
      ),
      lastHist: p('SELECT MAX(at) AS at FROM signal_history WHERE scope = ?'),
      history: p(
        'SELECT kind, key, rank, weight, at FROM signal_history WHERE scope = ? AND at >= ? ORDER BY at',
      ),
      upsertSeen:
        p(`INSERT INTO signal_seen (scope, kind, key, first_seen, last_seen, last_weight, data)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (scope, kind, key) DO UPDATE SET last_seen = excluded.last_seen,
          last_weight = excluded.last_weight, data = excluded.data`),
      seen: p(
        'SELECT kind, key, first_seen, last_seen, last_weight, data FROM signal_seen WHERE scope = ? AND last_seen >= ?',
      ),
      // Raw batches are only for replay: keep 3 days, and always the newest per source/region.
      pruneBatches: p(`DELETE FROM batches WHERE at < ? AND EXISTS (SELECT 1 FROM batches n
        WHERE n.source = batches.source AND n.region = batches.region AND n.at > batches.at)`),
      pruneSnaps: p('DELETE FROM snapshots WHERE fetched_at < ?'),
      pruneHist: p('DELETE FROM signal_history WHERE at < ?'),
      pruneSeen: p('DELETE FROM signal_seen WHERE last_seen < ?'),
      dropScope: p('DELETE FROM signal_seen WHERE scope = ?'),
    }
  }

  /** Records one source fetch (items in rank order). */
  recordBatch(b: Batch): void {
    this.db.exec('BEGIN')
    try {
      this.#s.insertBatch!.run(b.source, b.region, b.at, JSON.stringify(b.items))
      for (const [i, item] of b.items.entries())
        this.#s.insertSnap!.run(
          b.source,
          b.region,
          itemKey(item),
          item.kind,
          i + 1,
          item.value ?? null,
          b.at,
        )
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** Newest batch of every source/region. */
  latestBatches(): Batch[] {
    return this.#s.latest!.all().map((r) => ({
      source: String(r.source),
      region: String(r.region),
      at: Number(r.at),
      items: JSON.parse(String(r.items)) as SourceItem[],
    }))
  }

  /** `source@region` → how asking it last went. One stored before `checks` counts as asked then. */
  checks(batches = this.latestBatches()): Map<string, SourceCheck> {
    const out = new Map<string, SourceCheck>(
      batches.map((b) => [
        `${b.source}@${b.region}`,
        { at: b.at, okAt: b.at, changedAt: b.at, fails: 0, notBefore: 0 },
      ]),
    )
    for (const r of this.#s.checks!.all())
      out.set(`${String(r.source)}@${String(r.region)}`, {
        at: Number(r.at),
        okAt: Number(r.ok_at),
        changedAt: Number(r.changed_at),
        fails: Number(r.fails),
        notBefore: Number(r.not_before),
      })
    return out
  }

  setCheck(source: string, region: string, c: SourceCheck): void {
    this.#s.setCheck!.run(source, region, c.at, c.okAt, c.changedAt, c.fails, c.notBefore)
  }

  /** Chart history of one item on one source/region (rank, value). */
  itemHistory(
    source: string,
    region: string,
    key: string,
    since: number,
  ): Array<{ rank: number; value: number | null; at: number }> {
    return this.#s.itemHistory!.all(source, region, key, since).map((r) => ({
      rank: Number(r.rank),
      value: r.value === null ? null : Number(r.value),
      at: Number(r.fetched_at),
    }))
  }

  /** Time of the last signal history point of a scope (0 when none). */
  lastHistoryAt(scope: string): number {
    return Number(this.#s.lastHist!.get(scope)?.at ?? 0)
  }

  /** Records ranks of a scope's signals (rank within their kind, 1 = top). */
  recordSignals(scope: string, at: number, signals: readonly TrendSignal[], perKind = 60): void {
    const counts = new Map<SignalKind, number>()
    this.db.exec('BEGIN')
    try {
      for (const s of signals) {
        const rank = (counts.get(s.kind) ?? 0) + 1
        counts.set(s.kind, rank)
        if (rank > perKind) continue
        this.#s.insertHist!.run(scope, s.kind, s.text, rank, s.weight, at)
      }
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** History points per `kind:key` of a scope since `since` (ascending). */
  history(scope: string, since: number): Map<string, HistoryPoint[]> {
    const out = new Map<string, HistoryPoint[]>()
    for (const r of this.#s.history!.all(scope, since)) {
      const k = `${String(r.kind)}:${String(r.key)}`
      let list = out.get(k)
      if (!list) out.set(k, (list = []))
      list.push({ at: Number(r.at), rank: Number(r.rank), weight: Number(r.weight) })
    }
    return out
  }

  /** Marks signals as seen now (keeps their first-seen time). */
  markSeen(scope: string, at: number, signals: readonly TrendSignal[]): void {
    this.db.exec('BEGIN')
    try {
      for (const s of signals)
        this.#s.upsertSeen!.run(scope, s.kind, s.text, at, at, s.weight, JSON.stringify(s))
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** Signals of a scope seen since `since`, keyed `kind:key`. */
  seen(scope: string, since: number): Map<string, SeenRow> {
    const out = new Map<string, SeenRow>()
    for (const r of this.#s.seen!.all(scope, since)) {
      const kind = String(r.kind) as SignalKind
      out.set(`${kind}:${String(r.key)}`, {
        kind,
        key: String(r.key),
        firstSeen: Number(r.first_seen),
        lastSeen: Number(r.last_seen),
        lastWeight: Number(r.last_weight),
        signal: JSON.parse(String(r.data)) as TrendSignal,
      })
    }
    return out
  }

  /** Deletes everything older than the retention window. */
  prune(now: number, keepMs = RETENTION_MS): void {
    const before = now - keepMs
    this.#s.pruneBatches!.run(now - Math.min(keepMs, 3 * 86_400_000))
    this.#s.pruneSnaps!.run(before)
    this.#s.pruneHist!.run(before)
    this.#s.pruneSeen!.run(before)
  }

  close(): void {
    this.db.close()
  }
}
