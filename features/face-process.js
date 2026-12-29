'use strict';

const { fork } = require('child_process');
const path = require('path');

const WORKER_SCRIPT = path.join(__dirname, 'face-worker.js');
const DEFAULT_IDLE_SHUTDOWN_MS = 60 * 1000;
const TASK_TIMEOUT_MS = 90 * 1000;
const MAX_CONSECUTIVE_CRASHES = 3;
const TRANSIENT_COOLDOWN_MS = 5 * 60 * 1000;

function isFatalWorkerErrorMessage(msg) {
  const text = String(msg || '');
  return (
    text.includes('Alpine Linux') ||
    text.includes('onnxruntime-node') ||
    text.includes('sharp image decoder unavailable')
  );
}

/**
 * Manages the isolated ONNX worker child process (exact pattern from
 * bpatrik/pigallery2-smart-search-extension's ModelProcess):
 * - Serializes inference tasks (1 at a time) so Raspberry Pi 4 RAM stays bounded
 * - Auto-shuts down after 60s of inactivity to release ~120MB of ONNX buffers
 * - Circuit-breaks cleanly after 3 consecutive startup/runtime crashes
 */
class FaceWorkerProcess {
  constructor(logger, options = {}) {
    this.logger = logger;
    this.idleShutdownMs = options.idleShutdownMs || DEFAULT_IDLE_SHUTDOWN_MS;
    this.child = null;
    this.childReady = false;
    this.activeThreads = null;
    this.activeModelKey = null;
    this.reqSeq = 1;
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.idleTimer = null;
    this.crashCount = 0;
    this.fatalError = null;
    this.transientError = null;
    this.transientBreakerUntil = 0;
    this.stopped = false;
  }

  getStatus() {
    if (this.fatalError) {
      return { state: 'error', error: this.fatalError, recoverable: false };
    }
    if (this.transientError) {
      if (Date.now() < this.transientBreakerUntil) {
        return { state: 'error', error: this.transientError, recoverable: true };
      }
      this.transientError = null;
      this.transientBreakerUntil = 0;
      this.crashCount = 0;
    }
    if (this.child && this.childReady) {
      return { state: 'running', error: null, recoverable: false };
    }
    return { state: 'idle', error: null, recoverable: false };
  }

  clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdleShutdown() {
    this.clearIdleTimer();
    if (!this.child || this.stopped) return;
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0 && this.child) {
        this.killChild('idle timeout');
      }
    }, this.idleShutdownMs);
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref();
    }
  }

  killChild(reason) {
    this.clearIdleTimer();
    const proc = this.child;
    this.child = null;
    this.childReady = false;
    this.activeThreads = null;
    this.activeModelKey = null;

    if (this.pending.size > 0) {
      const err = new Error(`Face worker stopped (${reason || 'terminated'})`);
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
    }

    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  }

  sendRequest(payload, timeoutMs = TASK_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this.child || !this.child.connected) {
        reject(new Error('Face worker process is not running'));
        return;
      }
      const id = this.reqSeq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.killChild('request timeout');
        reject(new Error(`Face worker timed out on ${payload.type}`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.send({ ...payload, id });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async ensureStarted(yunetPath, sfacePath, threads) {
    if (this.stopped) {
      throw new Error('Face worker has been shut down');
    }
    if (this.fatalError) {
      throw new Error(this.fatalError);
    }
    if (this.transientError) {
      if (Date.now() < this.transientBreakerUntil) {
        throw new Error(this.transientError);
      }
      this.transientError = null;
      this.transientBreakerUntil = 0;
      this.crashCount = 0;
    }

    const modelKey = `${yunetPath}|${sfacePath}`;
    if (
      this.child &&
      this.childReady &&
      this.activeThreads === threads &&
      this.activeModelKey === modelKey
    ) {
      return;
    }

    if (this.child) {
      this.killChild('reconfiguring worker');
    }

    const child = fork(WORKER_SCRIPT, [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        OMP_NUM_THREADS: String(threads),
      },
    });

    this.child = child;
    this.childReady = false;

    let lastStderr = '';
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text && this.logger) {
          this.logger.debug(`[face-worker stdout] ${text.slice(-400)}`);
        }
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const text = String(chunk).trim();
        if (text) {
          lastStderr = text.slice(-400);
          if (this.logger) {
            this.logger.debug(`[face-worker stderr] ${text}`);
          }
        }
      });
    }

    const rejectAllPending = (err) => {
      if (this.pending.size === 0) return;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(err);
      }
      this.pending.clear();
    };

    child.on('error', (spawnErr) => {
      if (this.child !== child) return;
      this.child = null;
      this.childReady = false;
      this.clearIdleTimer();
      const reason = (spawnErr && spawnErr.message) || String(spawnErr);
      if (this.logger) {
        this.logger.warn(`Face worker process error: ${reason}`);
      }
      rejectAllPending(new Error(`Face worker process error (${reason})`));
    });

    child.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'Face worker returned an error'));
      }
    });

    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.childReady = false;
      this.clearIdleTimer();
      const reason = `exit code=${code} signal=${signal}${
        lastStderr ? `: ${lastStderr}` : ''
      }`;
      rejectAllPending(new Error(`Face worker exited unexpectedly (${reason})`));
    });

    try {
      await this.sendRequest(
        {
          type: 'init',
          yunetPath,
          sfacePath,
          threads,
        },
        60000
      );
      this.childReady = true;
      this.activeThreads = threads;
      this.activeModelKey = modelKey;
      this.crashCount = 0;
    } catch (err) {
      this.killChild('init failed');
      this.crashCount++;
      if (err && typeof err === 'object') {
        err._crashCounted = true;
      }
      const msg = (err && err.message) || String(err);
      if (isFatalWorkerErrorMessage(msg)) {
        this.fatalError = msg;
      } else if (this.crashCount >= MAX_CONSECUTIVE_CRASHES) {
        this.transientError = msg;
        this.transientBreakerUntil = Date.now() + TRANSIENT_COOLDOWN_MS;
      }
      throw err;
    }
  }

  runTask(yunetPath, sfacePath, threads, requestPayload) {
    const task = this.queue.then(async () => {
      this.clearIdleTimer();
      try {
        await this.ensureStarted(yunetPath, sfacePath, threads);
        const result = await this.sendRequest(requestPayload);
        this.crashCount = 0;
        this.transientError = null;
        this.transientBreakerUntil = 0;
        return result;
      } catch (err) {
        const msg = (err && err.message) || String(err);
        if (
          !this.stopped &&
          !this.fatalError &&
          !(err && err._crashCounted) &&
          (msg.includes('exited unexpectedly') ||
            msg.includes('timed out') ||
            msg.includes('process error'))
        ) {
          this.crashCount += 1;
          if (this.crashCount >= MAX_CONSECUTIVE_CRASHES) {
            this.transientError = msg;
            this.transientBreakerUntil = Date.now() + TRANSIENT_COOLDOWN_MS;
          }
        }
        throw err;
      } finally {
        this.scheduleIdleShutdown();
      }
    });

    // Keep the queue chain alive even if one task rejects
    this.queue = task.catch(() => undefined);
    return task;
  }

  analyseImage(yunetPath, sfacePath, threads, imagePath, extraBoxes = [], options = {}) {
    const payload = {
      type: 'analyse',
      imagePath,
      extraBoxes,
    };
    if (options && Number.isFinite(Number(options.maxSide))) {
      payload.maxSide = Number(options.maxSide);
    }
    if (options && Number.isFinite(Number(options.scoreThreshold))) {
      payload.scoreThreshold = Number(options.scoreThreshold);
    }
    return this.runTask(yunetPath, sfacePath, threads, payload);
  }

  embedBoxes(yunetPath, sfacePath, threads, imagePath, boxes) {
    return this.runTask(yunetPath, sfacePath, threads, {
      type: 'embedBoxes',
      imagePath,
      boxes,
    });
  }

  resetCircuitBreaker() {
    this.crashCount = 0;
    this.transientError = null;
    this.transientBreakerUntil = 0;
  }

  async stop() {
    this.stopped = true;
    this.clearIdleTimer();
    const proc = this.child;
    if (proc && proc.connected) {
      try {
        await Promise.race([
          this.sendRequest({ type: 'shutdown' }, 2000),
          new Promise((r) => setTimeout(r, 2000)),
        ]);
      } catch {
        // force kill below
      }
    }
    this.killChild('extension cleanup');
  }
}

module.exports = {
  FaceWorkerProcess,
};
