'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { version: EXTENSION_VERSION } = require('../package.json');

const MODELS_DIR = path.join(__dirname, '..', 'data', 'models');

const MODEL_SPECS = Object.freeze({
  yunet: {
    id: 'yunet',
    filename: 'face_detection_yunet_2023mar.onnx',
    url: 'https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx',
    expectedBytes: 232589,
    maxBytes: 2 * 1024 * 1024,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
  },
  sface: {
    id: 'sface',
    filename: 'face_recognition_sface_2021dec_int8.onnx',
    url: 'https://huggingface.co/opencv/face_recognition_sface/resolve/main/face_recognition_sface_2021dec_int8.onnx',
    expectedBytes: 9896933,
    maxBytes: 25 * 1024 * 1024,
    sha256: '2b0e941e6f16cc048c20aee0c8e31f569118f65d702914540f7bfdc14048d78a',
  },
});

const ALLOWED_HOSTS = new Set([
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-eu-1.huggingface.co',
  'cas-bridge.xethub.hf.co',
  'transfer.xethub.hf.co',
]);

function isAllowedModelUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_HOSTS.has(host)) return true;
  return (
    host.endsWith('.huggingface.co') ||
    host.endsWith('.hf.co') ||
    host.endsWith('.xethub.hf.co')
  );
}

function getModelPath(spec, modelsDir = MODELS_DIR) {
  return path.join(modelsDir, spec.filename);
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function isValidModelFile(spec, modelsDir = MODELS_DIR) {
  const filePath = getModelPath(spec, modelsDir);
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size < 1024) return false;
    if (spec.expectedBytes && stat.size !== spec.expectedBytes) return false;
    const digest = await computeFileSha256(filePath);
    return digest === spec.sha256;
  } catch {
    return false;
  }
}

function downloadWithRedirects(url, destPath, spec, signal, redirectDepth = 0) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('Model download aborted'));
      return;
    }
    if (redirectDepth > 6) {
      reject(new Error(`Too many redirects while downloading ${spec.filename}`));
      return;
    }
    if (!isAllowedModelUrl(url)) {
      reject(new Error(`Blocked unexpected model download host: ${url}`));
      return;
    }

    let settled = false;
    let activeRes = null;
    let activeOut = null;

    const cleanupAbort = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      req.destroy();
      if (activeRes) activeRes.destroy();
      if (activeOut) activeOut.destroy();
      reject(err);
    };

    const onAbort = () => fail(new Error('Model download aborted'));

    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': `PiGallery2XMPEditor/${EXTENSION_VERSION} (+https://github.com/bpatrik/pigallery2)`,
        },
        timeout: 45000,
      },
      (res) => {
        if (settled) {
          res.resume();
          return;
        }
        activeRes = res;
        const status = res.statusCode || 0;
        if (
          (status === 301 ||
            status === 302 ||
            status === 303 ||
            status === 307 ||
            status === 308) &&
          res.headers.location
        ) {
          res.resume();
          cleanupAbort();
          settled = true;
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, url).toString();
          } catch {
            reject(
              new Error(
                `Invalid redirect URL while downloading ${spec.filename}`
              )
            );
            return;
          }
          downloadWithRedirects(
            nextUrl,
            destPath,
            spec,
            signal,
            redirectDepth + 1
          ).then(resolve, reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          fail(
            new Error(
              `HTTP ${status} while downloading ${spec.filename}`
            )
          );
          return;
        }

        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(destPath, { mode: 0o644 });
        activeOut = out;
        let bytes = 0;

        res.on('data', (chunk) => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > spec.maxBytes) {
            fail(
              new Error(
                `${spec.filename} exceeded maximum allowed size (${spec.maxBytes} bytes)`
              )
            );
            return;
          }
          hash.update(chunk);
        });

        res.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          if (settled) return;
          settled = true;
          cleanupAbort();
          const digest = hash.digest('hex');
          if (digest !== spec.sha256) {
            reject(
              new Error(
                `SHA-256 mismatch for ${spec.filename} (expected ${spec.sha256}, got ${digest})`
              )
            );
            return;
          }
          resolve({ bytes, sha256: digest });
        });

        res.pipe(out);
      }
    );

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      fail(new Error(`Timeout while downloading ${spec.filename}`));
    });
    req.on('error', fail);
  });
}

async function ensureSingleModel(spec, logger, modelsDir, signal) {
  if (await isValidModelFile(spec, modelsDir)) {
    return getModelPath(spec, modelsDir);
  }
  await fsp.mkdir(modelsDir, { recursive: true });
  const targetPath = getModelPath(spec, modelsDir);
  const tempPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;

  try {
    if (logger) {
      logger.info(`Downloading ONNX face model ${spec.filename}...`);
    }
    await downloadWithRedirects(spec.url, tempPath, spec, signal);
    await fsp.rename(tempPath, targetPath);
    if (logger) {
      logger.info(`Verified and saved ${spec.filename}`);
    }
    return targetPath;
  } catch (err) {
    await fsp.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

class FaceModelManager {
  constructor(logger, modelsDir = MODELS_DIR) {
    this.logger = logger;
    this.modelsDir = modelsDir;
    this.status = 'idle'; // 'idle' | 'downloading' | 'ready' | 'error'
    this.lastError = null;
    this.inFlightPromise = null;
    this.abortController = null;
  }

  getPaths() {
    return {
      yunetPath: getModelPath(MODEL_SPECS.yunet, this.modelsDir),
      sfacePath: getModelPath(MODEL_SPECS.sface, this.modelsDir),
    };
  }

  async checkReadyOnDisk() {
    const [okYunet, okSface] = await Promise.all([
      isValidModelFile(MODEL_SPECS.yunet, this.modelsDir),
      isValidModelFile(MODEL_SPECS.sface, this.modelsDir),
    ]);
    if (okYunet && okSface) {
      this.status = 'ready';
      this.lastError = null;
      return true;
    }
    return false;
  }

  async ensureModels() {
    if (this.status === 'ready') {
      const { yunetPath, sfacePath } = this.getPaths();
      if (fs.existsSync(yunetPath) && fs.existsSync(sfacePath)) {
        return { yunetPath, sfacePath };
      }
      this.status = 'idle';
    }

    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.status = 'downloading';
    this.lastError = null;

    this.inFlightPromise = (async () => {
      try {
        const yunetPath = await ensureSingleModel(
          MODEL_SPECS.yunet,
          this.logger,
          this.modelsDir,
          signal
        );
        const sfacePath = await ensureSingleModel(
          MODEL_SPECS.sface,
          this.logger,
          this.modelsDir,
          signal
        );
        this.status = 'ready';
        this.lastError = null;
        return { yunetPath, sfacePath };
      } catch (err) {
        this.status = 'error';
        this.lastError = (err && err.message) || String(err);
        if (this.logger) {
          this.logger.warn(
            `Face model download failed: ${this.lastError}`
          );
        }
        throw err;
      } finally {
        this.inFlightPromise = null;
        this.abortController = null;
      }
    })();

    return this.inFlightPromise;
  }

  stop() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}

module.exports = {
  MODELS_DIR,
  MODEL_SPECS,
  isAllowedModelUrl,
  isValidModelFile,
  FaceModelManager,
};
