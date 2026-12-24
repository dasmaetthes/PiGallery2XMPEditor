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
  let sum = 0;
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    sum += a[i] * b[i];
  }
  return sum;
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
    // Map<lowerName, { name, count, centroid: Float32Array, exemplars: Float32Array[] }>
    this.prototypes = new Map();
    this.prototypesDirty = true;
    this.initialized = false;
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
        };
        this.mode = 'sqlite';
        this.initialized = true;
        this.prototypesDirty = true;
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
    this.prototypesDirty = true;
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
    this.jsonDirty = false;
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
      const tmp = `${this.jsonPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.jsonPath);
    } catch (err) {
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
    this.prototypesDirty = true;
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
        merged.push({
          ...entry,
          id: claimId(entry.id),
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
        embedding: matched ? matched.embedding : null,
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

    this.saveFacesForPhoto(relativePath, next);
    return { entries: next, missingEmbeddingBoxes, dismissedCount };
  }

  updateFaceEmbeddings(relativePath, idToEmbedding) {
    this.init();
    if (!Array.isArray(idToEmbedding) || idToEmbedding.length === 0) return;
    const now = Date.now();
    if (this.mode === 'sqlite') {
      const tx = this.db.transaction((rel, items) => {
        for (const item of items) {
          const norm = normalizeEmbedding(item.embedding);
          if (!norm) continue;
          this.stmts.updateFaceEmbedding.run({
            id: item.id,
            relativePath: rel,
            embedding: embeddingToBuffer(norm),
            updatedAt: now,
          });
        }
      });
      tx(relativePath, idToEmbedding);
    } else {
      const list = this.jsonState.faces[relativePath] || [];
      for (const item of idToEmbedding) {
        const norm = normalizeEmbedding(item.embedding);
        if (!norm) continue;
        const found = list.find((f) => f.id === item.id);
        if (found) {
          found.embedding = norm;
          found.updatedAt = now;
        }
      }
      this.scheduleJsonFlush();
    }
    this.prototypesDirty = true;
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
      const sum = new Float32Array(EMBEDDING_DIM);
      for (const emb of g.embeddings) {
        for (let i = 0; i < EMBEDDING_DIM; i++) {
          sum[i] += emb[i];
        }
      }
      const centroid = normalizeEmbedding(sum);
      if (!centroid) continue;

      // Filter out blurry/extreme outlier embeddings before picking exemplars so
      // confirming many faces strengthens the prototype instead of drifting.
      let exemplarPool = g.embeddings;
      let finalCentroid = centroid;
      if (count >= 4) {
        const scored = g.embeddings.map((emb) => ({
          emb,
          sim: cosineDot(emb, centroid),
        }));
        scored.sort((a, b) => b.sim - a.sim);
        const coherent = scored.filter((item) => item.sim >= 0.45);
        const chosen =
          coherent.length >= 3
            ? coherent
            : scored.slice(0, Math.max(3, Math.ceil(count * 0.75)));
        exemplarPool = chosen.map((item) => item.emb);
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

      // Pick up to MAX_EXEMPLARS_PER_PERSON deterministic exemplars from the coherent pool
      const exemplars = [];
      if (exemplarPool.length <= MAX_EXEMPLARS_PER_PERSON) {
        exemplars.push(...exemplarPool);
      } else {
        const step = exemplarPool.length / MAX_EXEMPLARS_PER_PERSON;
        for (let i = 0; i < MAX_EXEMPLARS_PER_PERSON; i++) {
          exemplars.push(exemplarPool[Math.floor(i * step)]);
        }
      }

      this.prototypes.set(key, {
        name: g.name,
        count,
        centroid: finalCentroid,
        exemplars,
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
   * When allowedLowerNames (Set<string>) is provided, only prototypes in that
   * set are considered so non-Admin sessions never receive person names from
   * hidden folders.
   * Returns { suggestedName, confidence, candidates: [{ name, confidence }] }.
   */
  matchEmbedding(embedding, threshold = 0.4, allowedLowerNames = null) {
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
      const centroidSim = cosineDot(emb, proto.centroid);
      let bestEx = -1;
      for (const ex of proto.exemplars) {
        const sim = cosineDot(emb, ex);
        if (sim > bestEx) bestEx = sim;
      }
      // Blend centroid stability with exemplar pose tolerance.
      // When a person has >= 3 confirmed samples, anchor exemplar score to the
      // centroid so a single blurry/profile exemplar cannot pull in unrelated faces.
      const exemplarBlend =
        proto.count >= 3
          ? Math.min(bestEx * 0.94, centroidSim * 0.55 + bestEx * 0.45)
          : bestEx * 0.95;
      const score = Math.max(centroidSim, exemplarBlend);
      if (score > 0.2) {
        candidates.push({
          name: proto.name,
          confidence: Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000,
        });
      }
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    const top = candidates[0] || null;
    const minThresh = Number.isFinite(threshold) ? threshold : 0.4;

    if (top && top.confidence >= minThresh) {
      return {
        suggestedName: top.name,
        confidence: top.confidence,
        candidates: candidates.slice(0, 3),
      };
    }

    return {
      suggestedName: null,
      confidence: top ? top.confidence : 0,
      candidates: candidates.slice(0, 3),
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
function clusterUnknownFaces(items, similarityThreshold = 0.45) {
  const clusters = []; // { sum: Float32Array, centroid: Float32Array, items: [] }
  const noEmbeddingItems = [];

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
      if (sim >= bestSim) {
        bestSim = sim;
        bestCluster = cluster;
      }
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

  return clusters.map((c, idx) => ({
    clusterId: `unk_${idx + 1}`,
    count: c.items.length,
    items: c.items,
  }));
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
