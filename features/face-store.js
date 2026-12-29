'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { faceBoxIoU } = require('./xmp-parser');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DEFAULT_DB_PATH = path.join(DATA_DIR, 'faces.db');
const DEFAULT_JSON_PATH = path.join(DATA_DIR, 'faces.json');
const EMBEDDING_DIM = 128;
const MAX_EXEMPLARS_PER_PERSON = 16;
const MAX_SUB_PROTOTYPES_PER_PERSON = 3;
const SUB_PROTOTYPE_CLUSTER_SIM = 0.62;
const SUB_PROTOTYPE_MIN_SAMPLES = 3;
const SUB_PROTOTYPE_MAX_EXEMPLARS = 6;
const SUB_PROTOTYPE_MIN_PRIMARY_SIM = 0.38;

function loadBetterSqlite3() {
  const candidates = [
    'better-sqlite3',
    path.resolve(process.cwd(), 'node_modules', 'better-sqlite3'),
    path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'better-sqlite3'),
    '/app/node_modules/better-sqlite3',
  ];
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next
    }
  }
  return null;
}

function normalizeEmbedding(raw) {
  if (!raw || raw.length !== EMBEDDING_DIM) return null;
  let sumSq = 0;
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    const v = Number(raw[i]);
    if (!Number.isFinite(v)) return null;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) return null;
  const out = new Float32Array(EMBEDDING_DIM);
  const inv = 1 / norm;
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    out[i] = raw[i] * inv;
  }
  return out;
}

function embeddingToBuffer(emb) {
  if (!emb) return null;
  const f32 = emb instanceof Float32Array ? emb : Float32Array.from(emb);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

function bufferToEmbedding(buf) {
  if (!buf || buf.byteLength !== EMBEDDING_DIM * 4) return null;
  const copy = Buffer.allocUnsafe(EMBEDDING_DIM * 4);
  buf.copy(copy, 0, 0, EMBEDDING_DIM * 4);
  return new Float32Array(copy.buffer, copy.byteOffset, EMBEDDING_DIM);
}

function cosineDot(a, b) {
  let sum0 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let sum3 = 0;
  for (let i = 0; i < EMBEDDING_DIM; i += 4) {
    sum0 += a[i] * b[i];
    sum1 += a[i + 1] * b[i + 1];
    sum2 += a[i + 2] * b[i + 2];
    sum3 += a[i + 3] * b[i + 3];
  }
  return sum0 + sum1 + sum2 + sum3;
}

function selectDiverseExemplars(selectionSource, maxCount, centroid = null) {
  const items = selectionSource.map((entry) => {
    if (entry && entry.emb) return entry;
    return {
      emb: entry,
      sim: centroid ? cosineDot(entry, centroid) : 0.75,
    };
  });
  const exemplars = [];
  if (items.length <= maxCount) {
    for (const item of items) exemplars.push(item.emb);
    return exemplars;
  }
  exemplars.push(items[0].emb);
  const used = new Set([0]);
  while (exemplars.length < maxCount) {
    let bestIdx = -1;
    let bestUtility = -Infinity;
    for (let i = 1; i < items.length; i++) {
      if (used.has(i)) continue;
      const cand = items[i];
      let maxSimToChosen = -1;
      for (const ex of exemplars) {
        const s = cosineDot(cand.emb, ex);
        if (s > maxSimToChosen) maxSimToChosen = s;
      }
      // Prefer distinct poses while favoring candidates closer to the coherent
      // centroid so fringe outliers cannot crowd exemplars.
      const dupPenalty = maxSimToChosen > 0.93 ? 0.3 : 0;
      const utility = cand.sim * 0.45 - maxSimToChosen * 0.55 - dupPenalty;
      if (utility > bestUtility) {
        bestUtility = utility;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    used.add(bestIdx);
    exemplars.push(items[bestIdx].emb);
  }
  return exemplars;
}

function computeSeedCentroid(embeddings) {
  const sum = new Float32Array(EMBEDDING_DIM);
  for (const emb of embeddings) {
    for (let i = 0; i < EMBEDDING_DIM; i++) {
      sum[i] += emb[i];
    }
  }
  const meanCentroid = normalizeEmbedding(sum);
  if (!meanCentroid || embeddings.length < 4) {
    return meanCentroid;
  }

  const strongCount = embeddings.reduce(
    (acc, e) => acc + (cosineDot(e, meanCentroid) >= 0.54 ? 1 : 0),
    0
  );
  if (strongCount >= Math.max(3, Math.ceil(embeddings.length * 0.5))) {
    return meanCentroid;
  }

  // If minority outliers skewed the naive average, locate the densest local
  // cluster center across candidates and refine the seed centroid from its inliers.
  const candCount = Math.min(embeddings.length, 48);
  const step = Math.max(1, Math.floor(embeddings.length / candCount));
  let bestNeighbors = null;
  let bestDensity = -1;
  for (let i = 0; i < embeddings.length; i += step) {
    const anchor = embeddings[i];
    const neighbors = [];
    let density = 0;
    for (let j = 0; j < embeddings.length; j++) {
      const s = cosineDot(anchor, embeddings[j]);
      if (s >= 0.54) {
        neighbors.push(embeddings[j]);
        density += s;
      }
    }
    if (
      neighbors.length > (bestNeighbors ? bestNeighbors.length : 0) ||
      (bestNeighbors &&
        neighbors.length === bestNeighbors.length &&
        density > bestDensity)
    ) {
      bestNeighbors = neighbors;
      bestDensity = density;
    }
  }

  if (bestNeighbors && bestNeighbors.length >= 2) {
    const denseSum = new Float32Array(EMBEDDING_DIM);
    for (const emb of bestNeighbors) {
      for (let i = 0; i < EMBEDDING_DIM; i++) {
        denseSum[i] += emb[i];
      }
    }
    return normalizeEmbedding(denseSum) || meanCentroid;
  }
  return meanCentroid;
}

function scoreEmbeddingAgainstProfile(emb, centroid, exemplars, isSubPrototype = false) {
  const centroidSim = cosineDot(emb, centroid);
  let ex1 = -1;
  let ex2 = -1;
  let ex3 = -1;
  for (const ex of exemplars) {
    const sim = cosineDot(emb, ex);
    if (sim > ex1) {
      ex3 = ex2;
      ex2 = ex1;
      ex1 = sim;
    } else if (sim > ex2) {
      ex3 = ex2;
      ex2 = sim;
    } else if (sim > ex3) {
      ex3 = sim;
    }
  }

  const exCount = exemplars.length;
  if (isSubPrototype) {
    if (exCount < SUB_PROTOTYPE_MIN_SAMPLES) {
      return Math.min(centroidSim, 0.35);
    }
    const top3Mean = (ex1 + ex2 + ex3) / 3;
    if (centroidSim < 0.5 || top3Mean < 0.5) {
      return Math.min(centroidSim, top3Mean);
    }
    const consensus = centroidSim * 0.55 + top3Mean * 0.45;
    return Math.min(consensus, centroidSim + 0.02, ex2 + 0.04, ex1 * 0.93);
  }

  if (exCount >= 3) {
    if (centroidSim < 0.42) {
      return centroidSim;
    }
    const top3Mean = (ex1 + ex2 + ex3) / 3;
    const consensus = centroidSim * 0.55 + top3Mean * 0.45;
    return Math.min(consensus, centroidSim + 0.04, ex1 * 0.93, ex2 + 0.06);
  }

  if (exCount === 2) {
    const top2Mean = (ex1 + ex2) / 2;
    if (centroidSim < 0.42 || ex2 < 0.34) {
      return Math.min(centroidSim, top2Mean + 0.04);
    }
    return Math.min(centroidSim * 0.6 + top2Mean * 0.4, centroidSim + 0.03, ex1 * 0.94);
  }

  return centroidSim;
}

function generateFaceId() {
  return crypto.randomBytes(8).toString('hex');
}

function roundBox(val) {
  return Math.round(Number(val) * 1e6) / 1e6;
}

function isOverlappingFaceBox(a, b) {
  if (!a || !b) return false;
  if (faceBoxIoU(a, b) >= 0.3) return true;
  const ax1 = a.x - a.w / 2;
  const ax2 = a.x + a.w / 2;
  const ay1 = a.y - a.h / 2;
  const ay2 = a.y + a.h / 2;
  const bx1 = b.x - b.w / 2;
  const bx2 = b.x + b.w / 2;
  const by1 = b.y - b.h / 2;
  const by2 = b.y + b.h / 2;
  const aCenterInB = a.x >= bx1 && a.x <= bx2 && a.y >= by1 && a.y <= by2;
  const bCenterInA = b.x >= ax1 && b.x <= ax2 && b.y >= ay1 && b.y <= ay2;
  if (aCenterInB && bCenterInA) {
    const areaA = Math.max(1e-6, a.w * a.h);
    const areaB = Math.max(1e-6, b.w * b.h);
    const ratio = areaA / areaB;
    return ratio >= 0.25 && ratio <= 4;
  }
  return false;
}

class FaceStore {
  constructor(options = {}) {
    this.logger = options.logger || null;
    this.dataDir = options.dataDir || DATA_DIR;
    this.dbPath = options.dbPath || path.join(this.dataDir, 'faces.db');
    this.jsonPath = options.jsonPath || path.join(this.dataDir, 'faces.json');
    this.forceJson = Boolean(options.forceJson);

    this.mode = null; // 'sqlite' | 'json'
    this.db = null;
    this.stmts = null;

    // JSON fallback state (null-prototype maps prevent prototype key collisions)
    this.jsonState = {
      scanned: Object.create(null), // relPath -> { mtimeMs, fileSize, scannedAt }
      faces: Object.create(null), // relPath -> Array<FaceEntry>
    };
    this.jsonFlushTimer = null;
    this.jsonDirty = false;

    // In-memory person prototype cache for < 1ms matching
    // Map<lowerName, { name, count, centroid, exemplars, subPrototypes }>
    this.prototypes = new Map();
    this.prototypesDirty = true;
    this.prototypesVersion = 1;
    this.dataRevision = 1;
    this.initialized = false;
  }

  getDataRevision() {
    return this.dataRevision;
  }

  getPrototypesVersion() {
    return this.prototypesVersion;
  }

  markPrototypesDirty() {
    this.prototypesDirty = true;
    this.prototypesVersion += 1;
  }

  bumpRevision() {
    this.dataRevision += 1;
  }

  init() {
    if (this.initialized) return;
    fs.mkdirSync(this.dataDir, { recursive: true });

    const BetterSqlite3 = this.forceJson ? null : loadBetterSqlite3();
    if (BetterSqlite3) {
      try {
        this.db = new BetterSqlite3(this.dbPath);
        this.db.pragma('journal_mode = WAL');
        this.db.pragma('synchronous = NORMAL');
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS scanned_photos (
            relative_path TEXT PRIMARY KEY,
            mtime_ms REAL NOT NULL,
            file_size INTEGER NOT NULL,
            scanned_at INTEGER NOT NULL,
            full_scan INTEGER NOT NULL DEFAULT 0
          );
          CREATE TABLE IF NOT EXISTS face_entries (
            id TEXT PRIMARY KEY,
            relative_path TEXT NOT NULL,
            source TEXT NOT NULL,
            status TEXT NOT NULL,
            person_name TEXT,
            x REAL NOT NULL,
            y REAL NOT NULL,
            w REAL NOT NULL,
            h REAL NOT NULL,
            det_score REAL NOT NULL,
            embedding BLOB,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_face_entries_path ON face_entries(relative_path);
          CREATE INDEX IF NOT EXISTS idx_face_entries_status ON face_entries(status);
          CREATE INDEX IF NOT EXISTS idx_face_entries_status_updated ON face_entries(status, updated_at DESC);
          CREATE INDEX IF NOT EXISTS idx_face_entries_status_person ON face_entries(status, person_name);
        `);

        const scannedCols = this.db.pragma('table_info(scanned_photos)');
        if (!scannedCols.some((c) => c.name === 'full_scan')) {
          this.db.exec(
            `ALTER TABLE scanned_photos ADD COLUMN full_scan INTEGER NOT NULL DEFAULT 0;
             UPDATE scanned_photos SET full_scan = 1
             WHERE relative_path NOT IN (
               SELECT DISTINCT relative_path FROM face_entries WHERE status = 'confirmed'
             );`
          );
        }

        this.stmts = {
          getScanned: this.db.prepare(
            'SELECT relative_path, mtime_ms, file_size, scanned_at, full_scan FROM scanned_photos WHERE relative_path = ?'
          ),
          upsertScanned: this.db.prepare(
            `INSERT INTO scanned_photos (relative_path, mtime_ms, file_size, scanned_at, full_scan)
             VALUES (@relativePath, @mtimeMs, @fileSize, @scannedAt, @fullScan)
             ON CONFLICT(relative_path) DO UPDATE SET
               mtime_ms = excluded.mtime_ms,
               file_size = excluded.file_size,
               scanned_at = excluded.scanned_at,
               full_scan = excluded.full_scan`
          ),
          getFacesByPath: this.db.prepare(
            `SELECT id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at
             FROM face_entries WHERE relative_path = ? ORDER BY x ASC, y ASC`
          ),
          hasPendingByPath: this.db.prepare(
            `SELECT 1 AS found FROM face_entries WHERE relative_path = ? AND status = 'pending' LIMIT 1`
          ),
          deleteFacesByPath: this.db.prepare(
            'DELETE FROM face_entries WHERE relative_path = ?'
          ),
          insertFace: this.db.prepare(
            `INSERT INTO face_entries (id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at)
             VALUES (@id, @relativePath, @source, @status, @personName, @x, @y, @w, @h, @detScore, @embedding, @updatedAt)`
          ),
          updateFaceStatus: this.db.prepare(
            `UPDATE face_entries SET status = @status, person_name = @personName, updated_at = @updatedAt
             WHERE id = @id AND relative_path = @relativePath`
          ),
          updateFaceEmbedding: this.db.prepare(
            `UPDATE face_entries SET embedding = @embedding, updated_at = @updatedAt
             WHERE id = @id AND relative_path = @relativePath`
          ),
          getConfirmedWithEmbeddings: this.db.prepare(
            `SELECT person_name, embedding FROM face_entries
             WHERE status = 'confirmed' AND person_name IS NOT NULL AND person_name != '' AND embedding IS NOT NULL`
          ),
          getAllPending: this.db.prepare(
            `SELECT id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at
             FROM face_entries
             WHERE status = 'pending'
             ORDER BY updated_at DESC
             LIMIT ?`
          ),
          getAllDismissed: this.db.prepare(
            `SELECT id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at
             FROM face_entries
             WHERE status = 'dismissed'
             ORDER BY updated_at DESC
             LIMIT ?`
          ),
          deleteFaceByPathAndId: this.db.prepare(
            'DELETE FROM face_entries WHERE id = ? AND relative_path = ?'
          ),
          getFaceByPathAndId: this.db.prepare(
            `SELECT id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at
             FROM face_entries
             WHERE relative_path = ? AND id = ?`
          ),
          getFaceByIdOnly: this.db.prepare(
            `SELECT id, relative_path, source, status, person_name, x, y, w, h, det_score, embedding, updated_at
             FROM face_entries
             WHERE id = ?`
          ),
          countScanned: this.db.prepare(
            'SELECT COUNT(*) AS cnt FROM scanned_photos'
          ),
          countByStatus: this.db.prepare(
            'SELECT status, COUNT(*) AS cnt FROM face_entries GROUP BY status'
          ),
          getStatusBoxes: this.db.prepare(
            `SELECT relative_path, status, x, y, w, h
             FROM face_entries
             WHERE status IN ('confirmed', 'dismissed')`
          ),
          getAllTrackedPaths: this.db.prepare(
            `SELECT relative_path FROM scanned_photos
             UNION
             SELECT DISTINCT relative_path FROM face_entries`
          ),
          deleteScannedByPath: this.db.prepare(
            'DELETE FROM scanned_photos WHERE relative_path = ?'
          ),
        };
        this.mode = 'sqlite';
        this.initialized = true;
        this.markPrototypesDirty();
        return;
      } catch (err) {
        if (this.logger) {
          this.logger.warn(
            `SQLite face store unavailable (${err.message}); falling back to JSON store.`
          );
        }
        if (this.db) {
          try {
            this.db.close();
          } catch {
            // ignore
          }
          this.db = null;
        }
      }
    }

    // JSON fallback
    this.mode = 'json';
    if (fs.existsSync(this.jsonPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
        if (raw && typeof raw === 'object') {
          const nextScanned = Object.create(null);
          if (raw.scanned && typeof raw.scanned === 'object') {
            for (const [relPath, meta] of Object.entries(raw.scanned)) {
              if (meta && typeof meta === 'object') {
                nextScanned[relPath] = meta;
              }
            }
          }
          this.jsonState.scanned = nextScanned;
          this.jsonState.faces = Object.create(null);
          if (raw.faces && typeof raw.faces === 'object') {
            for (const [relPath, list] of Object.entries(raw.faces)) {
              if (!Array.isArray(list)) continue;
              this.jsonState.faces[relPath] = list.map((f) => ({
                ...f,
                embedding: Array.isArray(f.embedding)
                  ? normalizeEmbedding(f.embedding)
                  : null,
              }));
            }
          }
        }
      } catch (err) {
        if (this.logger) {
          this.logger.warn(`Failed to parse faces.json (${err.message}); starting fresh.`);
        }
      }
    }
    this.initialized = true;
    this.markPrototypesDirty();
  }

  scheduleJsonFlush() {
    if (this.mode !== 'json') return;
    this.jsonDirty = true;
    if (this.jsonFlushTimer) return;
    this.jsonFlushTimer = setTimeout(() => {
      this.jsonFlushTimer = null;
      this.flushJsonSync();
    }, 500);
    if (typeof this.jsonFlushTimer.unref === 'function') {
      this.jsonFlushTimer.unref();
    }
  }

  flushJsonSync() {
    if (this.mode !== 'json' || !this.jsonDirty) return;
    let tmp = null;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const serializableFaces = {};
      for (const [relPath, list] of Object.entries(this.jsonState.faces)) {
        if (!Array.isArray(list) || list.length === 0) continue;
        serializableFaces[relPath] = list.map((f) => ({
          id: f.id,
          relativePath: f.relativePath,
          source: f.source,
          status: f.status,
          personName: f.personName || null,
          x: f.x,
          y: f.y,
          w: f.w,
          h: f.h,
          detScore: f.detScore,
          embedding: f.embedding ? Array.from(f.embedding) : null,
          updatedAt: f.updatedAt,
        }));
      }
      const payload = JSON.stringify({
        version: 1,
        scanned: this.jsonState.scanned,
        faces: serializableFaces,
      });
      tmp = `${this.jsonPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.jsonPath);
      tmp = null;
      this.jsonDirty = false;
    } catch (err) {
      if (tmp) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup failure
        }
      }
      if (this.logger) {
        this.logger.warn(`Failed to persist faces.json: ${err.message}`);
      }
    }
  }

  isPhotoScanned(relativePath, mtimeMs, fileSize, requireFullScan = false) {
    this.init();
    if (this.mode === 'sqlite') {
      const row = this.stmts.getScanned.get(relativePath);
      if (!row) return false;
      if (requireFullScan && !row.full_scan) return false;
      if (mtimeMs !== undefined && fileSize !== undefined) {
        return (
          Math.abs(row.mtime_ms - mtimeMs) < 1000 &&
          row.file_size === fileSize
        );
      }
      return true;
    }
    const row = Object.prototype.hasOwnProperty.call(this.jsonState.scanned, relativePath)
      ? this.jsonState.scanned[relativePath]
      : null;
    if (!row) return false;
    if (requireFullScan) {
      const existingFaces = Object.prototype.hasOwnProperty.call(this.jsonState.faces, relativePath)
        ? this.jsonState.faces[relativePath]
        : [];
      const hasFull =
        typeof row.fullScan === 'boolean'
          ? row.fullScan
          : !existingFaces.some((f) => f.status === 'confirmed');
      if (!hasFull) return false;
    }
    if (mtimeMs !== undefined && fileSize !== undefined) {
      return (
        Math.abs(row.mtimeMs - mtimeMs) < 1000 &&
        row.fileSize === fileSize
      );
    }
    return true;
  }

  markPhotoScanned(relativePath, mtimeMs = 0, fileSize = 0, fullScan = false) {
    this.init();
    const now = Date.now();
    if (this.mode === 'sqlite') {
      this.stmts.upsertScanned.run({
        relativePath,
        mtimeMs: Number(mtimeMs) || 0,
        fileSize: Math.round(Number(fileSize) || 0),
        scannedAt: now,
        fullScan: fullScan ? 1 : 0,
      });
      return;
    }
    this.jsonState.scanned[relativePath] = {
      mtimeMs: Number(mtimeMs) || 0,
      fileSize: Math.round(Number(fileSize) || 0),
      scannedAt: now,
      fullScan: Boolean(fullScan),
    };
    this.scheduleJsonFlush();
  }

  getFacesForPhoto(relativePath) {
    this.init();
    if (this.mode === 'sqlite') {
      const rows = this.stmts.getFacesByPath.all(relativePath);
      return rows.map((r) => ({
        id: r.id,
        relativePath: r.relative_path,
        source: r.source,
        status: r.status,
        personName: r.person_name || null,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        detScore: r.det_score,
        embedding: bufferToEmbedding(r.embedding),
        updatedAt: r.updated_at,
      }));
    }
    const list = Object.prototype.hasOwnProperty.call(this.jsonState.faces, relativePath)
      ? this.jsonState.faces[relativePath]
      : [];
    return list.map((f) => ({ ...f }));
  }

  hasPendingFacesForPhoto(relativePath) {
    this.init();
    if (!relativePath) return false;
    if (this.mode === 'sqlite') {
      return Boolean(this.stmts.hasPendingByPath.get(relativePath));
    }
    const list = Object.prototype.hasOwnProperty.call(this.jsonState.faces, relativePath)
      ? this.jsonState.faces[relativePath]
      : null;
    if (!Array.isArray(list) || list.length === 0) return false;
    return list.some((f) => f && f.status === 'pending');
  }

  /**
   * Fast dismiss-only update that marks the given face IDs (and any overlapping
   * pending duplicate detections on the same photo) as dismissed without
   * rewriting confirmed rows or invalidating person prototypes/match caches.
   */
  dismissFacesById(relativePath, dismissedFaceIds = []) {
    this.init();
    if (!relativePath || !Array.isArray(dismissedFaceIds) || dismissedFaceIds.length === 0) {
      return { dismissedCount: 0, updatedCount: 0 };
    }
    const existing = this.getFacesForPhoto(relativePath);
    if (existing.length === 0) {
      return { dismissedCount: 0, updatedCount: 0 };
    }
    const dismissSet = new Set(dismissedFaceIds.map((id) => String(id)));
    const newlyDismissedBoxes = [];
    for (const e of existing) {
      if (e.status === 'pending' && dismissSet.has(e.id)) {
        newlyDismissedBoxes.push(e);
      }
    }

    const toDismiss = [];
    let dismissedCount = 0;
    for (const e of existing) {
      if (e.status !== 'pending') continue;
      if (dismissSet.has(e.id)) {
        dismissedCount += 1;
        toDismiss.push(e);
      } else if (
        newlyDismissedBoxes.length > 0 &&
        newlyDismissedBoxes.some((d) => isOverlappingFaceBox(e, d))
      ) {
        toDismiss.push(e);
      }
    }

    if (toDismiss.length === 0) {
      return { dismissedCount: 0, updatedCount: 0 };
    }

    const now = Date.now();
    if (this.mode === 'sqlite') {
      const tx = this.db.transaction((rel, items) => {
        for (const item of items) {
          this.stmts.updateFaceStatus.run({
            id: item.id,
            relativePath: rel,
            status: 'dismissed',
            personName: null,
            updatedAt: now,
          });
        }
      });
      tx(relativePath, toDismiss);
    } else {
      const list = this.jsonState.faces[relativePath];
      if (Array.isArray(list)) {
        const targetIds = new Set(toDismiss.map((item) => item.id));
        for (const f of list) {
          if (targetIds.has(f.id)) {
            f.status = 'dismissed';
            f.personName = null;
            f.updatedAt = now;
          }
        }
        this.scheduleJsonFlush();
      }
    }

    this.bumpRevision();
    return { dismissedCount, updatedCount: toDismiss.length };
  }

  saveFacesForPhoto(relativePath, entries) {
    this.init();
    const now = Date.now();
    const usedIds = new Set();
    const cleanEntries = entries.map((e) => {
      let id = e.id || generateFaceId();
      while (usedIds.has(id)) {
        id = generateFaceId();
      }
      usedIds.add(id);
      return {
        id,
        relativePath,
        source: e.source || 'detected',
        status: e.status || 'pending',
        personName: e.personName ? String(e.personName).trim() : null,
        x: roundBox(e.x),
        y: roundBox(e.y),
        w: roundBox(e.w),
        h: roundBox(e.h),
        detScore: Number.isFinite(e.detScore) ? Number(e.detScore) : 1.0,
        embedding: e.embedding ? normalizeEmbedding(e.embedding) : null,
        updatedAt: e.updatedAt || now,
      };
    });

    if (this.mode === 'sqlite') {
      const tx = this.db.transaction((rel, list) => {
        this.stmts.deleteFacesByPath.run(rel);
        for (const item of list) {
          this.stmts.insertFace.run({
            id: item.id,
            relativePath: item.relativePath,
            source: item.source,
            status: item.status,
            personName: item.personName,
            x: item.x,
            y: item.y,
            w: item.w,
            h: item.h,
            detScore: item.detScore,
            embedding: embeddingToBuffer(item.embedding),
            updatedAt: item.updatedAt,
          });
        }
      });
      tx(relativePath, cleanEntries);
    } else {
      this.jsonState.faces[relativePath] = cleanEntries;
      this.scheduleJsonFlush();
    }
    this.markPrototypesDirty();
    this.bumpRevision();
    return cleanEntries;
  }

  /**
   * Store fresh scan results for a photo while preserving any previously
   * dismissed boxes so the user is never re-prompted for rejected false positives.
   */
  storeScanResults(relativePath, newEntries) {
    this.init();
    const existing = this.getFacesForPhoto(relativePath);
    const dismissed = existing.filter((e) => e.status === 'dismissed');

    const usedIds = new Set();
    const claimId = (preferredId) => {
      if (preferredId && !usedIds.has(preferredId)) {
        usedIds.add(preferredId);
        return preferredId;
      }
      let nextId = generateFaceId();
      while (usedIds.has(nextId)) {
        nextId = generateFaceId();
      }
      usedIds.add(nextId);
      return nextId;
    };

    const merged = [];
    for (const entry of newEntries) {
      if (entry.status === 'pending') {
        const wasDismissed =
          dismissed.find(
            (d) => !usedIds.has(d.id) && isOverlappingFaceBox(d, entry)
          ) || dismissed.find((d) => isOverlappingFaceBox(d, entry));
        if (wasDismissed) {
          merged.push({
            ...entry,
            id: claimId(wasDismissed.id),
            status: 'dismissed',
            personName: null,
          });
          continue;
        }
        // Keep stable ID if already present as pending
        const prevPending = existing.find(
          (p) =>
            p.status === 'pending' &&
            !usedIds.has(p.id) &&
            faceBoxIoU(p, entry) >= 0.45
        );
        merged.push({
          ...entry,
          id: claimId(prevPending ? prevPending.id : entry.id),
        });
      } else {
        // Preserve stable ID and previously learned embedding on confirmed faces
        // if a rescan could not re-align this box (embedding: null).
        const prevConfirmed =
          existing.find(
            (c) =>
              c.status === 'confirmed' &&
              !usedIds.has(c.id) &&
              ((entry.id && c.id === entry.id) ||
                (faceBoxIoU(c, entry) >= 0.45 &&
                  (!entry.personName ||
                    !c.personName ||
                    c.personName.toLowerCase() === String(entry.personName).trim().toLowerCase())))
          ) ||
          existing.find(
            (c) =>
              c.status === 'confirmed' &&
              !usedIds.has(c.id) &&
              faceBoxIoU(c, entry) >= 0.65
          );
        merged.push({
          ...entry,
          id: claimId(entry.id || (prevConfirmed ? prevConfirmed.id : null)),
          embedding:
            entry.embedding || (prevConfirmed ? prevConfirmed.embedding : null),
        });
      }
    }

    // Preserve dismissed entries that weren't re-detected this pass
    for (const d of dismissed) {
      if (!usedIds.has(d.id)) {
        merged.push({ ...d, id: claimId(d.id) });
      }
    }

    return this.saveFacesForPhoto(relativePath, merged);
  }

  /**
   * Apply user confirmation edits (confirmed regions + dismissed suggestion IDs).
   * Returns confirmed entries that are missing embeddings (e.g. newly drawn manual boxes).
   */
  applyUserEdits(relativePath, confirmedRegions, dismissedFaceIds = []) {
    this.init();
    const existing = this.getFacesForPhoto(relativePath);
    const dismissSet = new Set(
      (Array.isArray(dismissedFaceIds) ? dismissedFaceIds : []).map((id) =>
        String(id)
      )
    );
    const now = Date.now();
    const next = [];
    const consumedIds = new Set();
    const missingEmbeddingBoxes = [];

    for (const region of confirmedRegions) {
      // Try to match an existing stored entry (pending or confirmed) to preserve its 128D embedding
      let matched = null;
      if (region.id) {
        matched = existing.find(
          (e) => e.id === region.id && !consumedIds.has(e.id)
        );
      }
      if (!matched) {
        let bestIoU = 0.35;
        for (const e of existing) {
          if (consumedIds.has(e.id)) continue;
          const iou = faceBoxIoU(e, region);
          if (iou >= bestIoU) {
            bestIoU = iou;
            matched = e;
          }
        }
      }

      const id = matched ? matched.id : generateFaceId();
      if (matched) consumedIds.add(matched.id);

      const boxMovedSignificantly =
        matched && faceBoxIoU(matched, region) < 0.72;
      const preservedEmbedding =
        matched && !boxMovedSignificantly ? matched.embedding : null;

      const entry = {
        id,
        relativePath,
        source: matched ? matched.source : 'manual',
        status: 'confirmed',
        personName: region.name,
        x: region.x,
        y: region.y,
        w: region.w,
        h: region.h,
        detScore: matched ? matched.detScore : 1.0,
        embedding: preservedEmbedding,
        updatedAt: now,
      };
      next.push(entry);
      if (!entry.embedding) {
        missingEmbeddingBoxes.push({
          id: entry.id,
          x: entry.x,
          y: entry.y,
          w: entry.w,
          h: entry.h,
        });
      }
    }

    // Collect boxes being newly dismissed so any overlapping duplicate pending
    // detections on the exact same face are dismissed together and cannot pop up
    // under another person later.
    const newlyDismissedBoxes = [];
    let dismissedCount = 0;
    for (const e of existing) {
      if (!consumedIds.has(e.id) && dismissSet.has(e.id)) {
        newlyDismissedBoxes.push(e);
      }
    }

    // Retain remaining pending/dismissed entries (applying newly dismissed IDs)
    for (const e of existing) {
      if (consumedIds.has(e.id)) continue;
      if (dismissSet.has(e.id)) {
        dismissedCount += 1;
        next.push({
          ...e,
          status: 'dismissed',
          personName: null,
          updatedAt: now,
        });
      } else if (e.status === 'dismissed') {
        next.push(e);
      } else if (e.status === 'pending') {
        const overlapsDismissed = newlyDismissedBoxes.some((d) =>
          isOverlappingFaceBox(e, d)
        );
        if (overlapsDismissed) {
          next.push({
            ...e,
            status: 'dismissed',
            personName: null,
            updatedAt: now,
          });
          continue;
        }
        // Only keep pending boxes that don't overlap a confirmed box
        const overlapsConfirmed = confirmedRegions.some((c) =>
          isOverlappingFaceBox(e, c)
        );
        if (!overlapsConfirmed) {
          next.push(e);
        }
      }
      // Previously confirmed entries that were removed by the user are dropped
    }

    // Check whether confirmed faces actually changed; dismiss-only edits do not
    // alter person prototypes and should keep match caches warm.
    const prevConfirmed = existing.filter((e) => e.status === 'confirmed');
    const nextConfirmed = next.filter((e) => e.status === 'confirmed');
    let confirmedChanged = prevConfirmed.length !== nextConfirmed.length;
    if (!confirmedChanged && prevConfirmed.length > 0) {
      const prevById = new Map(prevConfirmed.map((e) => [e.id, e]));
      for (const c of nextConfirmed) {
        const p = prevById.get(c.id);
        if (
          !p ||
          p.personName !== c.personName ||
          Boolean(p.embedding) !== Boolean(c.embedding) ||
          Math.abs(p.x - c.x) > 1e-4 ||
          Math.abs(p.y - c.y) > 1e-4 ||
          Math.abs(p.w - c.w) > 1e-4 ||
          Math.abs(p.h - c.h) > 1e-4
        ) {
          confirmedChanged = true;
          break;
        }
      }
    }

    if (!confirmedChanged) {
      // Only pending/dismissed entries changed; update statuses cleanly without
      // bumping prototypesVersion.
      const prevPending = existing.filter((e) => e.status === 'pending');
      const nextIds = new Set(next.map((e) => e.id));
      const changedStatuses = [];
      const prevById = new Map(existing.map((e) => [e.id, e]));
      for (const item of next) {
        const p = prevById.get(item.id);
        if (p && p.status !== item.status) {
          changedStatuses.push(item);
        }
      }
      const deletedIds = prevPending
        .filter((p) => !nextIds.has(p.id))
        .map((p) => p.id);

      if (changedStatuses.length === 0 && deletedIds.length === 0) {
        return { entries: next, missingEmbeddingBoxes, dismissedCount };
      }

      if (this.mode === 'sqlite') {
        const tx = this.db.transaction((rel) => {
          for (const item of changedStatuses) {
            this.stmts.updateFaceStatus.run({
              id: item.id,
              relativePath: rel,
              status: item.status,
              personName: item.personName,
              updatedAt: item.updatedAt,
            });
          }
          for (const delId of deletedIds) {
            this.stmts.deleteFaceByPathAndId.run(delId, rel);
          }
        });
        tx(relativePath);
      } else {
        this.jsonState.faces[relativePath] = next;
        this.scheduleJsonFlush();
      }
      this.bumpRevision();
      return { entries: next, missingEmbeddingBoxes, dismissedCount };
    }

    this.saveFacesForPhoto(relativePath, next);
    return { entries: next, missingEmbeddingBoxes, dismissedCount };
  }

  updateFaceEmbeddings(relativePath, idToEmbedding) {
    this.init();
    if (!Array.isArray(idToEmbedding) || idToEmbedding.length === 0) return;

    const currentById = new Map();
    for (const face of this.getFacesForPhoto(relativePath)) {
      currentById.set(face.id, face);
    }

    const validUpdates = [];
    for (const item of idToEmbedding) {
      if (!item || !item.id) continue;
      const norm = normalizeEmbedding(item.embedding);
      if (!norm) continue;
      const current = currentById.get(item.id);
      if (!current) continue;
      // Guard against async race: skip if the user moved/resized this face box
      if (
        Number.isFinite(item.x) &&
        Number.isFinite(item.y) &&
        Number.isFinite(item.w) &&
        Number.isFinite(item.h) &&
        faceBoxIoU(current, item) < 0.85
      ) {
        continue;
      }
      validUpdates.push({ id: item.id, embedding: norm });
    }
    if (validUpdates.length === 0) return;

    const now = Date.now();
    if (this.mode === 'sqlite') {
      const tx = this.db.transaction((rel, items) => {
        for (const item of items) {
          this.stmts.updateFaceEmbedding.run({
            id: item.id,
            relativePath: rel,
            embedding: embeddingToBuffer(item.embedding),
            updatedAt: now,
          });
        }
      });
      tx(relativePath, validUpdates);
    } else {
      const list = this.jsonState.faces[relativePath] || [];
      for (const item of validUpdates) {
        const found = list.find((f) => f.id === item.id);
        if (found) {
          found.embedding = item.embedding;
          found.updatedAt = now;
        }
      }
      this.scheduleJsonFlush();
    }
    this.markPrototypesDirty();
    this.bumpRevision();
  }

  rebuildPrototypes() {
    this.init();
    const groups = new Map(); // lowerName -> { name, embeddings: Float32Array[] }

    const addSample = (name, emb) => {
      if (!name || !emb) return;
      const clean = String(name).trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      let g = groups.get(key);
      if (!g) {
        g = { name: clean, embeddings: [] };
        groups.set(key, g);
      }
      g.embeddings.push(emb);
    };

    if (this.mode === 'sqlite') {
      const rows = this.stmts.getConfirmedWithEmbeddings.all();
      for (const row of rows) {
        addSample(row.person_name, bufferToEmbedding(row.embedding));
      }
    } else {
      for (const list of Object.values(this.jsonState.faces)) {
        for (const item of list) {
          if (item.status === 'confirmed' && item.personName && item.embedding) {
            addSample(item.personName, item.embedding);
          }
        }
      }
    }

    this.prototypes.clear();
    for (const [key, g] of groups.entries()) {
      const count = g.embeddings.length;
      if (count === 0) continue;
      const centroid = computeSeedCentroid(g.embeddings);
      if (!centroid) continue;

      // Filter out blurry/unaligned/outlier embeddings before building the final
      // centroid and selecting exemplars so confirming many photos sharpens
      // the person profile instead of widening it into false matches.
      // Confirmed samples that diverge moderately from the primary centroid (e.g.
      // genuine 3/4 side profiles, glasses) are mini-clustered: only when >= 3
      // samples form a tight cluster AND stay linked to the primary centroid do
      // they become a secondary pose sub-prototype.
      let exemplarPool = g.embeddings;
      let finalCentroid = centroid;
      let leftoverEmbeddings = [];
      if (count >= 4) {
        const scored = g.embeddings.map((emb) => ({
          emb,
          sim: cosineDot(emb, centroid),
        }));
        scored.sort((a, b) => b.sim - a.sim);
        let chosen = scored.filter((item) => item.sim >= 0.54);
        if (chosen.length < 3) {
          chosen = scored.filter((item) => item.sim >= 0.48);
        }
        if (chosen.length < 3) {
          chosen = scored.filter((item) => item.sim >= 0.38).slice(0, Math.min(3, count));
        }
        if (chosen.length === 0) {
          chosen = [scored[0]];
        }
        exemplarPool = chosen.map((item) => item.emb);
        leftoverEmbeddings = scored.slice(chosen.length).map((item) => item.emb);
        if (exemplarPool.length < count) {
          const cleanSum = new Float32Array(EMBEDDING_DIM);
          for (const emb of exemplarPool) {
            for (let i = 0; i < EMBEDDING_DIM; i++) {
              cleanSum[i] += emb[i];
            }
          }
          const refined = normalizeEmbedding(cleanSum);
          if (refined) {
            finalCentroid = refined;
          }
        }
      }

      // Re-rank the coherent pool against finalCentroid and pick up to
      // MAX_EXEMPLARS_PER_PERSON diverse, high-quality exemplars.
      const rankedPool = exemplarPool
        .map((emb) => ({ emb, sim: cosineDot(emb, finalCentroid) }))
        .sort((a, b) => b.sim - a.sim);
      const tightPool = rankedPool.filter((item) => item.sim >= 0.56);
      const selectionSource = tightPool.length >= 3 ? tightPool : rankedPool;

      const exemplars = selectDiverseExemplars(
        selectionSource,
        MAX_EXEMPLARS_PER_PERSON,
        finalCentroid
      );

      // Build tight, anchored secondary pose sub-prototypes (e.g. side profiles)
      const subPrototypes = [];
      if (leftoverEmbeddings.length >= SUB_PROTOTYPE_MIN_SAMPLES) {
        const subClusters = [];
        for (const emb of leftoverEmbeddings) {
          let best = null;
          let bestSim = SUB_PROTOTYPE_CLUSTER_SIM;
          for (const cl of subClusters) {
            const s = cosineDot(emb, cl.centroid);
            if (s >= bestSim) {
              bestSim = s;
              best = cl;
            }
          }
          if (best) {
            best.items.push(emb);
            for (let i = 0; i < EMBEDDING_DIM; i++) {
              best.sum[i] += emb[i];
            }
            best.centroid = normalizeEmbedding(best.sum) || best.centroid;
          } else {
            subClusters.push({
              sum: new Float32Array(emb),
              centroid: new Float32Array(emb),
              items: [emb],
            });
          }
        }
        subClusters.sort((a, b) => b.items.length - a.items.length);
        for (const cl of subClusters) {
          if (subPrototypes.length >= MAX_SUB_PROTOTYPES_PER_PERSON) break;
          if (cl.items.length < SUB_PROTOTYPE_MIN_SAMPLES) continue;
          const simToPrimary = cosineDot(cl.centroid, finalCentroid);
          if (simToPrimary < SUB_PROTOTYPE_MIN_PRIMARY_SIM) continue;
          const rankedSub = cl.items
            .map((emb) => ({ emb, sim: cosineDot(emb, cl.centroid) }))
            .filter((item) => item.sim >= SUB_PROTOTYPE_CLUSTER_SIM - 0.04)
            .sort((a, b) => b.sim - a.sim);
          if (rankedSub.length < SUB_PROTOTYPE_MIN_SAMPLES) continue;
          subPrototypes.push({
            count: rankedSub.length,
            centroid: cl.centroid,
            exemplars: selectDiverseExemplars(
              rankedSub,
              SUB_PROTOTYPE_MAX_EXEMPLARS,
              cl.centroid
            ),
          });
        }
      }

      this.prototypes.set(key, {
        name: g.name,
        count,
        centroid: finalCentroid,
        exemplars,
        subPrototypes,
      });
    }

    this.prototypesDirty = false;
  }

  ensurePrototypes() {
    if (this.prototypesDirty) {
      this.rebuildPrototypes();
    }
  }

  /**
   * Match a 128D normalized face embedding against learned person prototypes.
   * Uses strict primary centroid + top-3 exemplar consensus AND anchored
   * secondary pose sub-prototypes (e.g. side profiles), plus a #1-vs-#2
   * ambiguity margin so uncertain faces remain unknown instead of being misassigned.
   * When allowedLowerNames (Set<string>) is provided, only prototypes in that
   * set are considered so non-Admin sessions never receive person names from
   * hidden folders.
   * Returns { suggestedName, confidence, candidates: [{ name, confidence }] }.
   */
  matchEmbedding(embedding, threshold = 0.54, allowedLowerNames = null) {
    this.ensurePrototypes();
    const emb = embedding instanceof Float32Array ? embedding : normalizeEmbedding(embedding);
    if (!emb || this.prototypes.size === 0) {
      return { suggestedName: null, confidence: 0, candidates: [] };
    }
    const filterByAllowed = allowedLowerNames instanceof Set;

    const candidates = [];
    for (const [lowerName, proto] of this.prototypes.entries()) {
      if (filterByAllowed && !allowedLowerNames.has(lowerName)) {
        continue;
      }
      const primaryCentroidSim = cosineDot(emb, proto.centroid);
      let score = scoreEmbeddingAgainstProfile(
        emb,
        proto.centroid,
        proto.exemplars,
        false
      );
      if (
        primaryCentroidSim >= 0.34 &&
        Array.isArray(proto.subPrototypes) &&
        proto.subPrototypes.length > 0
      ) {
        for (const sub of proto.subPrototypes) {
          const rawSubScore = scoreEmbeddingAgainstProfile(
            emb,
            sub.centroid,
            sub.exemplars,
            true
          );
          const boundedSub = Math.min(
            rawSubScore,
            rawSubScore * 0.88 + primaryCentroidSim * 0.12 + 0.03
          );
          if (boundedSub > score) {
            score = boundedSub;
          }
        }
      }

      if (score > 0.25) {
        candidates.push({
          name: proto.name,
          protoCount: proto.count,
          confidence: Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000,
        });
      }
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    const top = candidates[0] || null;
    const second = candidates[1] || null;
    const minThresh = Number.isFinite(threshold) ? threshold : 0.54;
    const formatPublicCandidates = () =>
      candidates.slice(0, 3).map(({ name, confidence }) => ({ name, confidence }));

    if (top) {
      // A person with only 1 confirmed face lacks exemplar consensus; require
      // a modest safety bump above threshold to prevent false recommendations.
      const effectiveThresh =
        top.protoCount <= 1 ? Math.min(0.95, minThresh + 0.04) : minThresh;
      if (top.confidence >= effectiveThresh) {
        const requiredMargin =
          top.confidence >= 0.68 ? 0.025 : top.confidence >= 0.6 ? 0.045 : 0.07;
        const margin = second ? top.confidence - second.confidence : 1;
        if (margin >= requiredMargin) {
          return {
            suggestedName: top.name,
            confidence: top.confidence,
            candidates: formatPublicCandidates(),
          };
        }
      }
    }

    return {
      suggestedName: null,
      confidence: top ? top.confidence : 0,
      candidates: formatPublicCandidates(),
    };
  }

  getKnownPeople() {
    this.ensurePrototypes();
    return Array.from(this.prototypes.values())
      .map((p) => ({ name: p.name, count: p.count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  getAllPendingFaces(limit = 50000) {
    this.init();
    const clampedLimit = Math.max(1, Math.min(100000, Math.floor(Number(limit) || 50000)));
    if (this.mode === 'sqlite') {
      const rows = this.stmts.getAllPending.all(clampedLimit);
      return rows.map((r) => ({
        id: r.id,
        relativePath: r.relative_path,
        source: r.source,
        status: r.status,
        personName: r.person_name || null,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        detScore: r.det_score,
        embedding: bufferToEmbedding(r.embedding),
        updatedAt: r.updated_at,
      }));
    }

    const out = [];
    for (const list of Object.values(this.jsonState.faces)) {
      for (const f of list) {
        if (f.status === 'pending') {
          out.push({ ...f });
        }
      }
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out.slice(0, clampedLimit);
  }

  getAllDismissedFaces(limit = 50000) {
    this.init();
    const clampedLimit = Math.max(1, Math.min(100000, Math.floor(Number(limit) || 50000)));
    if (this.mode === 'sqlite') {
      const rows = this.stmts.getAllDismissed.all(clampedLimit);
      return rows.map((r) => ({
        id: r.id,
        relativePath: r.relative_path,
        source: r.source,
        status: r.status,
        personName: r.person_name || null,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        detScore: r.det_score,
        embedding: bufferToEmbedding(r.embedding),
        updatedAt: r.updated_at,
      }));
    }

    const out = [];
    for (const list of Object.values(this.jsonState.faces)) {
      for (const f of list) {
        if (f.status === 'dismissed') {
          out.push({ ...f });
        }
      }
    }
    out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return out.slice(0, clampedLimit);
  }

  /**
   * Flip selected dismissed face entries back to 'pending' and drop any other
   * overlapping duplicate dismissed boxes on the same photo so the restored
   * face is not hidden by a leftover overlapping dismissal.
   */
  restoreDismissedFacesByIds(entries) {
    this.init();
    if (!Array.isArray(entries) || entries.length === 0) return 0;

    const byPath = new Map();
    for (const item of entries) {
      if (!item || !item.id || !item.relativePath) continue;
      let idSet = byPath.get(item.relativePath);
      if (!idSet) {
        idSet = new Set();
        byPath.set(item.relativePath, idSet);
      }
      idSet.add(String(item.id));
    }
    if (byPath.size === 0) return 0;

    const now = Date.now();
    let restoredCount = 0;

    if (this.mode === 'sqlite') {
      const tx = this.db.transaction(() => {
        for (const [relPath, idSet] of byPath.entries()) {
          const photoFaces = this.getFacesForPhoto(relPath);
          const restoredBoxes = [];
          for (const face of photoFaces) {
            if (face.status === 'dismissed' && idSet.has(face.id)) {
              this.stmts.updateFaceStatus.run({
                id: face.id,
                relativePath: relPath,
                status: 'pending',
                personName: null,
                updatedAt: now,
              });
              restoredBoxes.push(face);
              restoredCount += 1;
            }
          }
          if (restoredBoxes.length > 0) {
            for (const face of photoFaces) {
              if (face.status === 'dismissed' && !idSet.has(face.id)) {
                if (restoredBoxes.some((rb) => isOverlappingFaceBox(face, rb))) {
                  this.stmts.deleteFaceByPathAndId.run(face.id, relPath);
                }
              }
            }
          }
        }
      });
      tx();
    } else {
      for (const [relPath, idSet] of byPath.entries()) {
        const list = Object.prototype.hasOwnProperty.call(this.jsonState.faces, relPath)
          ? this.jsonState.faces[relPath]
          : null;
        if (!Array.isArray(list) || list.length === 0) continue;
        const restoredBoxes = [];
        for (const face of list) {
          if (face.status === 'dismissed' && idSet.has(face.id)) {
            face.status = 'pending';
            face.personName = null;
            face.updatedAt = now;
            restoredBoxes.push(face);
            restoredCount += 1;
          }
        }
        if (restoredBoxes.length > 0) {
          this.jsonState.faces[relPath] = list.filter((face) => {
            if (face.status === 'dismissed' && !idSet.has(face.id)) {
              return !restoredBoxes.some((rb) => isOverlappingFaceBox(face, rb));
            }
            return true;
          });
        }
      }
      if (restoredCount > 0) {
        this.scheduleJsonFlush();
      }
    }

    if (restoredCount > 0) {
      this.markPrototypesDirty();
      this.bumpRevision();
    }
    return restoredCount;
  }

  /**
   * Load all confirmed and dismissed face boxes (without embedding blobs) in a
   * single query so Face Review overview & restore avoid thousands of N+1
   * per-photo SQLite lookups on large 20,000+ photo libraries.
   * Returns Map<relativePath, { confirmed: Box[], dismissed: Box[] }>.
   */
  getStatusBoxMaps() {
    this.init();
    const map = new Map();
    const addBox = (relPath, status, x, y, w, h) => {
      let entry = map.get(relPath);
      if (!entry) {
        entry = { confirmed: [], dismissed: [] };
        map.set(relPath, entry);
      }
      if (status === 'confirmed') {
        entry.confirmed.push({ x, y, w, h });
      } else if (status === 'dismissed') {
        entry.dismissed.push({ x, y, w, h });
      }
    };

    if (this.mode === 'sqlite') {
      const rows = this.stmts.getStatusBoxes.all();
      for (const r of rows) {
        addBox(r.relative_path, r.status, r.x, r.y, r.w, r.h);
      }
      return map;
    }

    for (const [relPath, list] of Object.entries(this.jsonState.faces)) {
      if (!Array.isArray(list)) continue;
      for (const f of list) {
        if (f.status === 'confirmed' || f.status === 'dismissed') {
          addBox(relPath, f.status, f.x, f.y, f.w, f.h);
        }
      }
    }
    return map;
  }

  /**
   * Return all unique relative paths tracked in scanned_photos or face_entries.
   */
  getAllTrackedPaths() {
    this.init();
    if (this.mode === 'sqlite') {
      return this.stmts.getAllTrackedPaths.all().map((r) => r.relative_path);
    }
    const set = new Set();
    for (const relPath of Object.keys(this.jsonState.scanned)) {
      set.add(relPath);
    }
    for (const relPath of Object.keys(this.jsonState.faces)) {
      set.add(relPath);
    }
    return Array.from(set);
  }

  /**
   * Remove all scanned_photos and face_entries rows for deleted/moved photos.
   * Runs PRAGMA optimize (and VACUUM when substantial rows were reclaimed).
   */
  prunePaths(relativePaths) {
    this.init();
    const unique = Array.from(new Set((Array.isArray(relativePaths) ? relativePaths : []).filter(Boolean)));
    if (unique.length === 0) {
      return { removedPaths: 0, removedFaces: 0 };
    }

    let removedPaths = 0;
    let removedFaces = 0;

    if (this.mode === 'sqlite') {
      const tx = this.db.transaction((paths) => {
        for (const relPath of paths) {
          const faceRes = this.stmts.deleteFacesByPath.run(relPath);
          const scanRes = this.stmts.deleteScannedByPath.run(relPath);
          const faceChanges = Number(faceRes && faceRes.changes) || 0;
          const scanChanges = Number(scanRes && scanRes.changes) || 0;
          if (faceChanges > 0 || scanChanges > 0) {
            removedPaths += 1;
            removedFaces += faceChanges;
          }
        }
      });
      tx(unique);
      if (removedPaths > 0) {
        try {
          this.db.pragma('optimize');
          if (removedFaces >= 200 || removedPaths >= 200) {
            this.db.pragma('wal_checkpoint(PASSIVE)');
          }
        } catch {
          // Ignore if DB is momentarily busy under WAL
        }
      }
    } else {
      for (const relPath of unique) {
        let touched = false;
        if (Object.prototype.hasOwnProperty.call(this.jsonState.scanned, relPath)) {
          delete this.jsonState.scanned[relPath];
          touched = true;
        }
        if (Object.prototype.hasOwnProperty.call(this.jsonState.faces, relPath)) {
          const prev = this.jsonState.faces[relPath];
          if (Array.isArray(prev)) {
            removedFaces += prev.length;
          }
          delete this.jsonState.faces[relPath];
          touched = true;
        }
        if (touched) {
          removedPaths += 1;
        }
      }
      if (removedPaths > 0) {
        this.scheduleJsonFlush();
      }
    }

    if (removedPaths > 0) {
      this.markPrototypesDirty();
      this.bumpRevision();
    }
    return { removedPaths, removedFaces };
  }

  getFaceById(relativePath, id) {
    this.init();
    if (!relativePath || !id) return null;
    if (this.mode === 'sqlite') {
      const r = this.stmts.getFaceByPathAndId.get(relativePath, id);
      if (!r) return null;
      return {
        id: r.id,
        relativePath: r.relative_path,
        source: r.source,
        status: r.status,
        personName: r.person_name || null,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        detScore: r.det_score,
        embedding: bufferToEmbedding(r.embedding),
        updatedAt: r.updated_at,
      };
    }
    const list = Object.prototype.hasOwnProperty.call(this.jsonState.faces, relativePath)
      ? this.jsonState.faces[relativePath]
      : [];
    const found = list.find((f) => f.id === id);
    return found ? { ...found } : null;
  }

  getFaceByIdAnyPath(id) {
    this.init();
    if (!id) return null;
    if (this.mode === 'sqlite') {
      const r = this.stmts.getFaceByIdOnly.get(id);
      if (!r) return null;
      return {
        id: r.id,
        relativePath: r.relative_path,
        source: r.source,
        status: r.status,
        personName: r.person_name || null,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        detScore: r.det_score,
        embedding: bufferToEmbedding(r.embedding),
        updatedAt: r.updated_at,
      };
    }
    for (const list of Object.values(this.jsonState.faces)) {
      const found = list.find((f) => f.id === id);
      if (found) return { ...found };
    }
    return null;
  }

  getStats() {
    this.init();
    this.ensurePrototypes();
    if (this.mode === 'sqlite') {
      const scannedRow = this.stmts.countScanned.get();
      const statusRows = this.stmts.countByStatus.all();
      const counts = { confirmed: 0, pending: 0, dismissed: 0 };
      for (const r of statusRows) {
        if (Object.prototype.hasOwnProperty.call(counts, r.status)) {
          counts[r.status] = r.cnt;
        }
      }
      return {
        backend: 'sqlite',
        scannedPhotos: scannedRow ? scannedRow.cnt : 0,
        confirmedFaces: counts.confirmed,
        pendingFaces: counts.pending,
        dismissedFaces: counts.dismissed,
        knownPeople: this.prototypes.size,
      };
    }

    let confirmed = 0;
    let pending = 0;
    let dismissed = 0;
    for (const list of Object.values(this.jsonState.faces)) {
      for (const f of list) {
        if (f.status === 'confirmed') confirmed++;
        else if (f.status === 'pending') pending++;
        else if (f.status === 'dismissed') dismissed++;
      }
    }
    return {
      backend: 'json',
      scannedPhotos: Object.keys(this.jsonState.scanned).length,
      confirmedFaces: confirmed,
      pendingFaces: pending,
      dismissedFaces: dismissed,
      knownPeople: this.prototypes.size,
    };
  }

  close() {
    if (this.jsonFlushTimer) {
      clearTimeout(this.jsonFlushTimer);
      this.jsonFlushTimer = null;
    }
    if (this.mode === 'json') {
      this.flushJsonSync();
    }
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
    this.initialized = false;
  }
}

/**
 * Fast greedy centroid clustering for unknown pending faces so multiple photos
 * of the same new person can be named and confirmed together in one step.
 */
function clusterUnknownFaces(items, similarityThreshold = 0.54) {
  const clusters = []; // { sum: Float32Array, centroid: Float32Array, items: [] }
  const noEmbeddingItems = [];
  const anchorMinSim = Math.max(0.45, similarityThreshold - 0.06);

  for (const entry of items) {
    const emb = entry.embedding;
    if (!emb || emb.length !== EMBEDDING_DIM) {
      noEmbeddingItems.push(entry);
      continue;
    }

    let bestCluster = null;
    let bestSim = similarityThreshold;
    for (const cluster of clusters) {
      const sim = cosineDot(emb, cluster.centroid);
      if (sim < bestSim) continue;
      // Anchor check against cluster seed prevents centroid drift from chaining
      // unrelated people into the same unknown group.
      const seedSim = cosineDot(emb, cluster.items[0].embedding);
      if (seedSim < anchorMinSim) continue;
      bestSim = sim;
      bestCluster = cluster;
    }

    if (bestCluster) {
      bestCluster.items.push(entry);
      for (let i = 0; i < EMBEDDING_DIM; i++) {
        bestCluster.sum[i] += emb[i];
      }
      bestCluster.centroid = normalizeEmbedding(bestCluster.sum) || bestCluster.centroid;
    } else {
      const sum = new Float32Array(emb);
      clusters.push({
        sum,
        centroid: new Float32Array(emb),
        items: [entry],
      });
    }
  }

  for (const item of noEmbeddingItems) {
    clusters.push({ sum: null, centroid: null, items: [item] });
  }

  clusters.sort((a, b) => {
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return (b.items[0].updatedAt || 0) - (a.items[0].updatedAt || 0);
  });

  return clusters.map((c, idx) => {
    let anchorId = '';
    for (const item of c.items) {
      const id = item && item.id ? String(item.id) : '';
      if (id && (!anchorId || id < anchorId)) {
        anchorId = id;
      }
    }
    return {
      clusterId: anchorId ? `unk_${anchorId}` : `unk_${idx + 1}`,
      count: c.items.length,
      items: c.items,
    };
  });
}

module.exports = {
  DATA_DIR,
  DEFAULT_DB_PATH,
  DEFAULT_JSON_PATH,
  EMBEDDING_DIM,
  normalizeEmbedding,
  cosineDot,
  isOverlappingFaceBox,
  clusterUnknownFaces,
  FaceStore,
};
