'use strict';

const os = require('os');
const path = require('path');

/**
 * Isolated low-priority worker process for local ONNX face detection (YuNet)
 * and 128-D face embedding extraction (SFace INT8).
 *
 * Follows the exact architecture of bpatrik/pigallery2-smart-search-extension:
 * - Lower OS priority (PRIORITY_BELOW_NORMAL) so PiGallery2 stays responsive on Raspberry Pi 4
 * - Explicit Alpine/musl detection (onnxruntime-node prebuilt binaries require glibc/Debian)
 * - Uses PiGallery2's built-in sharp + extension's onnxruntime-node
 */

const YUNET_MAX_SIDE = 640;
const YUNET_STRIDES = [8, 16, 32];
const YUNET_SCORE_THRESHOLD = 0.8;
const YUNET_NMS_THRESHOLD = 0.3;
const YUNET_TOP_K = 200;
const YUNET_MIN_BOX_PX = 16;
const YUNET_MIN_NORM_SIZE = 0.022;
const YUNET_MIN_ASPECT = 0.45;
const YUNET_MAX_ASPECT = 2.0;

// Official SFace / ArcFace 112x112 canonical 5-point facial landmarks:
// [rightEye, leftEye, noseTip, rightMouthCorner, leftMouthCorner]
const SFACE_REF_LANDMARKS = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function l2Normalize(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  const out = new Array(vec.length);
  if (norm <= 1e-12) {
    out.fill(0);
    return out;
  }
  const inv = 1 / norm;
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] * inv;
  }
  return out;
}

function boxIoU(a, b) {
  const ax1 = a.x - a.w / 2;
  const ay1 = a.y - a.h / 2;
  const ax2 = a.x + a.w / 2;
  const ay2 = a.y + a.h / 2;

  const bx1 = b.x - b.w / 2;
  const by1 = b.y - b.h / 2;
  const bx2 = b.x + b.w / 2;
  const by2 = b.y + b.h / 2;

  const ix1 = Math.max(ax1, bx1);
  const iy1 = Math.max(ay1, by1);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function nmsDetections(detections, nmsThreshold = YUNET_NMS_THRESHOLD) {
  const sorted = [...detections].sort((a, b) => b.score - a.score);
  const kept = [];
  for (const cand of sorted) {
    let suppressed = false;
    for (const prev of kept) {
      if (boxIoU(cand, prev) > nmsThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
      if (kept.length >= 64) break;
    }
  }
  return kept;
}

/**
 * Rotation-invariant geometric sanity check for YuNet 5-point detections:
 * rejects tiny background noise, extreme aspect slivers, and false positives
 * whose predicted facial landmarks (eyes, nose, mouth corners) don't form a
 * coherent face layout inside the bounding box.
 */
function isPlausibleFaceDetection(left, top, right, bottom, landmarks, imgW, imgH) {
  const bw = right - left;
  const bh = bottom - top;
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw < YUNET_MIN_BOX_PX || bh < YUNET_MIN_BOX_PX) {
    return false;
  }
  const nw = bw / imgW;
  const nh = bh / imgH;
  if (nw < YUNET_MIN_NORM_SIZE || nh < YUNET_MIN_NORM_SIZE) {
    return false;
  }
  const aspect = bw / bh;
  if (aspect < YUNET_MIN_ASPECT || aspect > YUNET_MAX_ASPECT) {
    return false;
  }

  if (!Array.isArray(landmarks) || landmarks.length < 5) {
    return false;
  }
  const marginX = bw * 0.25;
  const marginY = bh * 0.25;
  for (let k = 0; k < 5; k++) {
    const pt = landmarks[k];
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      return false;
    }
    if (
      pt[0] < left - marginX ||
      pt[0] > right + marginX ||
      pt[1] < top - marginY ||
      pt[1] > bottom + marginY
    ) {
      return false;
    }
  }

  const [rightEye, leftEye, nose, rightMouth, leftMouth] = landmarks;
  const minSide = Math.min(bw, bh);
  const maxSide = Math.max(bw, bh);

  const eyeDist = Math.hypot(leftEye[0] - rightEye[0], leftEye[1] - rightEye[1]);
  if (eyeDist < minSide * 0.08 || eyeDist > maxSide * 0.95) {
    return false;
  }

  const eyeMidX = (rightEye[0] + leftEye[0]) / 2;
  const eyeMidY = (rightEye[1] + leftEye[1]) / 2;
  const mouthMidX = (rightMouth[0] + leftMouth[0]) / 2;
  const mouthMidY = (rightMouth[1] + leftMouth[1]) / 2;

  const axisX = mouthMidX - eyeMidX;
  const axisY = mouthMidY - eyeMidY;
  const axisLen = Math.hypot(axisX, axisY);
  if (axisLen < minSide * 0.12 || axisLen > maxSide * 1.1) {
    return false;
  }

  // Project nose onto the eye-midpoint -> mouth-midpoint face axis (works at any roll angle)
  const noseRelX = nose[0] - eyeMidX;
  const noseRelY = nose[1] - eyeMidY;
  const along = (noseRelX * axisX + noseRelY * axisY) / (axisLen * axisLen);
  if (along < -0.15 || along > 1.15) {
    return false;
  }
  const perp = Math.abs(noseRelX * axisY - noseRelY * axisX) / axisLen;
  if (perp > maxSide * 0.72) {
    return false;
  }

  return true;
}

/**
 * Decode OpenCV Zoo YuNet outputs for strides 8, 16, 32 into pixel detections on
 * the resized (unpadded) image of dimensions (imgW, imgH).
 */
function decodeYuNetOutputs(
  outputs,
  padW,
  padH,
  imgW,
  imgH,
  scoreThreshold = YUNET_SCORE_THRESHOLD,
  nmsThreshold = YUNET_NMS_THRESHOLD
) {
  const effectiveThreshold = Number.isFinite(Number(scoreThreshold))
    ? clamp(Number(scoreThreshold), 0.5, 0.98)
    : YUNET_SCORE_THRESHOLD;
  const raw = [];
  for (const stride of YUNET_STRIDES) {
    const clsTensor = outputs[`cls_${stride}`];
    const objTensor = outputs[`obj_${stride}`];
    const bboxTensor = outputs[`bbox_${stride}`];
    const kpsTensor = outputs[`kps_${stride}`];
    if (!clsTensor || !objTensor || !bboxTensor || !kpsTensor) {
      continue;
    }
    const clsData = clsTensor.data;
    const objData = objTensor.data;
    const bboxData = bboxTensor.data;
    const kpsData = kpsTensor.data;

    const cols = Math.floor(padW / stride);
    const rows = Math.floor(padH / stride);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const clsScore = clamp(clsData[idx], 0, 1);
        const objScore = clamp(objData[idx], 0, 1);
        const score = Math.sqrt(clsScore * objScore);
        if (score < effectiveThreshold) continue;

        const bOff = idx * 4;
        const cx = (c + bboxData[bOff]) * stride;
        const cy = (r + bboxData[bOff + 1]) * stride;
        const w = Math.exp(bboxData[bOff + 2]) * stride;
        const h = Math.exp(bboxData[bOff + 3]) * stride;

        if (!Number.isFinite(cx) || !Number.isFinite(cy) || w < YUNET_MIN_BOX_PX || h < YUNET_MIN_BOX_PX) {
          continue;
        }
        // Ignore phantom boxes whose center falls in the right/bottom zero-padding
        if (cx < 0 || cy < 0 || cx > imgW || cy > imgH) continue;

        const kOff = idx * 10;
        const landmarks = [];
        for (let k = 0; k < 5; k++) {
          landmarks.push([
            (kpsData[kOff + k * 2] + c) * stride,
            (kpsData[kOff + k * 2 + 1] + r) * stride,
          ]);
        }

        // Convert to normalized center coordinates on the unpadded image
        const left = clamp(cx - w / 2, 0, imgW);
        const top = clamp(cy - h / 2, 0, imgH);
        const right = clamp(cx + w / 2, 0, imgW);
        const bottom = clamp(cy + h / 2, 0, imgH);
        if (!isPlausibleFaceDetection(left, top, right, bottom, landmarks, imgW, imgH)) {
          continue;
        }
        const nw = (right - left) / imgW;
        const nh = (bottom - top) / imgH;

        raw.push({
          x: (left + right) / 2 / imgW,
          y: (top + bottom) / 2 / imgH,
          w: nw,
          h: nh,
          score,
          landmarks, // pixel coordinates in resized (imgW, imgH) space
        });
      }
    }
  }

  if (raw.length === 0) return [];
  raw.sort((a, b) => b.score - a.score);
  return nmsDetections(raw.slice(0, YUNET_TOP_K), nmsThreshold);
}

/**
 * Closed-form 2D similarity transform (Umeyama without reflection) mapping
 * source points src[i] = [x, y] -> dst[i] = [u, v]:
 *   u = a*x - b*y + tx
 *   v = b*x + a*y + ty
 * Returns forward matrix { a, b, tx, ty } and exact inverse { ia, ib, itx, ity }.
 */
function estimateSimilarityTransform2D(srcPoints, dstPoints) {
  const n = srcPoints.length;
  let sx = 0;
  let sy = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    sx += srcPoints[i][0];
    sy += srcPoints[i][1];
    dx += dstPoints[i][0];
    dy += dstPoints[i][1];
  }
  sx /= n;
  sy /= n;
  dx /= n;
  dy /= n;

  let denom = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < n; i++) {
    const xs = srcPoints[i][0] - sx;
    const ys = srcPoints[i][1] - sy;
    const xd = dstPoints[i][0] - dx;
    const yd = dstPoints[i][1] - dy;
    denom += xs * xs + ys * ys;
    numA += xs * xd + ys * yd;
    numB += xs * yd - ys * xd;
  }

  if (denom < 1e-8) return null;
  const a = numA / denom;
  const b = numB / denom;
  const tx = dx - (a * sx - b * sy);
  const ty = dy - (b * sx + a * sy);

  const det = a * a + b * b;
  if (det < 1e-8) return null;
  const ia = a / det;
  const ib = -b / det;
  const itx = -(ia * tx - ib * ty);
  const ity = -(ib * tx + ia * ty);

  return { a, b, tx, ty, ia, ib, itx, ity };
}

/**
 * Warp RGB uint8 buffer (imgW x imgH x 3) into a 112x112 RGB CHW Float32Array
 * (values 0..255, RGB channel order matching OpenCV FaceRecognizerSF swapRB=true).
 */
function warpFaceToSFaceTensor(rgbBuffer, imgW, imgH, landmarks) {
  const xform = estimateSimilarityTransform2D(landmarks, SFACE_REF_LANDMARKS);
  if (!xform) return null;

  const size = 112;
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  const { ia, ib, itx, ity } = xform;

  for (let v = 0; v < size; v++) {
    const rowOff = v * size;
    for (let u = 0; u < size; u++) {
      const sx = ia * u - ib * v + itx;
      const sy = ib * u + ia * v + ity;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 + 1;
      const y1 = y0 + 1;
      const fx = sx - x0;
      const fy = sy - y0;

      const cx0 = clamp(x0, 0, imgW - 1);
      const cx1 = clamp(x1, 0, imgW - 1);
      const cy0 = clamp(y0, 0, imgH - 1);
      const cy1 = clamp(y1, 0, imgH - 1);

      const i00 = (cy0 * imgW + cx0) * 3;
      const i10 = (cy0 * imgW + cx1) * 3;
      const i01 = (cy1 * imgW + cx0) * 3;
      const i11 = (cy1 * imgW + cx1) * 3;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstIdx = rowOff + u;
      tensor[dstIdx] =
        rgbBuffer[i00] * w00 +
        rgbBuffer[i10] * w10 +
        rgbBuffer[i01] * w01 +
        rgbBuffer[i11] * w11;
      tensor[plane + dstIdx] =
        rgbBuffer[i00 + 1] * w00 +
        rgbBuffer[i10 + 1] * w10 +
        rgbBuffer[i01 + 1] * w01 +
        rgbBuffer[i11 + 1] * w11;
      tensor[2 * plane + dstIdx] =
        rgbBuffer[i00 + 2] * w00 +
        rgbBuffer[i10 + 2] * w10 +
        rgbBuffer[i01 + 2] * w01 +
        rgbBuffer[i11 + 2] * w11;
    }
  }
  return tensor;
}

/**
 * Fallback crop-and-resize RGB CHW Float32Array (112x112) for manually drawn or
 * imported XMP boxes where YuNet didn't return 5 landmarks.
 */
function cropBoxToSFaceTensor(rgbBuffer, imgW, imgH, normBox) {
  const size = 112;
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);

  const cx = normBox.x * imgW;
  const cy = normBox.y * imgH;
  const side = Math.max(normBox.w * imgW, normBox.h * imgH) * 1.1;
  const xStart = cx - side / 2;
  const yStart = cy - side / 2;
  const step = side / size;

  for (let v = 0; v < size; v++) {
    const sy = yStart + (v + 0.5) * step;
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    const cy0 = clamp(y0, 0, imgH - 1);
    const cy1 = clamp(y0 + 1, 0, imgH - 1);
    const rowOff = v * size;

    for (let u = 0; u < size; u++) {
      const sx = xStart + (u + 0.5) * step;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      const cx0 = clamp(x0, 0, imgW - 1);
      const cx1 = clamp(x0 + 1, 0, imgW - 1);

      const i00 = (cy0 * imgW + cx0) * 3;
      const i10 = (cy0 * imgW + cx1) * 3;
      const i01 = (cy1 * imgW + cx0) * 3;
      const i11 = (cy1 * imgW + cx1) * 3;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstIdx = rowOff + u;
      tensor[dstIdx] =
        rgbBuffer[i00] * w00 +
        rgbBuffer[i10] * w10 +
        rgbBuffer[i01] * w01 +
        rgbBuffer[i11] * w11;
      tensor[plane + dstIdx] =
        rgbBuffer[i00 + 1] * w00 +
        rgbBuffer[i10 + 1] * w10 +
        rgbBuffer[i01 + 1] * w01 +
        rgbBuffer[i11 + 1] * w11;
      tensor[2 * plane + dstIdx] =
        rgbBuffer[i00 + 2] * w00 +
        rgbBuffer[i10 + 2] * w10 +
        rgbBuffer[i01 + 2] * w01 +
        rgbBuffer[i11 + 2] * w11;
    }
  }
  return tensor;
}

/**
 * Horizontally mirror a 3x112x112 CHW SFace tensor so left- and right-facing
 * 3/4 profiles produce mirror-invariant embeddings via flip-TTA averaging.
 */
function flipSFaceTensorHorizontal(tensorData, size = 112) {
  const plane = size * size;
  const flipped = new Float32Array(3 * plane);
  for (let c = 0; c < 3; c++) {
    const chOff = c * plane;
    for (let v = 0; v < size; v++) {
      const rowOff = chOff + v * size;
      for (let u = 0; u < size; u++) {
        flipped[rowOff + (size - 1 - u)] = tensorData[rowOff + u];
      }
    }
  }
  return flipped;
}

function mergeNormalizedEmbeddings(embA, embB) {
  if (!embA || !embB || embA.length !== embB.length) {
    return embA ? l2Normalize(embA) : embB ? l2Normalize(embB) : [];
  }
  const sum = new Float32Array(embA.length);
  for (let i = 0; i < embA.length; i++) {
    sum[i] = embA[i] + embB[i];
  }
  return l2Normalize(sum);
}

/**
 * Convert an RGB uint8 sub-region (ox, oy, tw, th) of an image (fullW x fullH x 3)
 * into YuNet's BGR CHW Float32Array (values 0..255), zero-padded on the right/bottom
 * to (targetPadW, targetPadH) when the model has fixed input dimensions (e.g. 640x640)
 * or to the next multiple of 32 when dynamic.
 */
function rgbRegionToYuNetBgrTensor(
  rgbBuffer,
  fullW,
  ox,
  oy,
  tw,
  th,
  targetPadW = null,
  targetPadH = null
) {
  const padW = targetPadW ? Math.max(targetPadW, tw) : Math.ceil(tw / 32) * 32;
  const padH = targetPadH ? Math.max(targetPadH, th) : Math.ceil(th / 32) * 32;
  const plane = padW * padH;
  const data = new Float32Array(3 * plane);

  for (let y = 0; y < th; y++) {
    const srcRow = ((oy + y) * fullW + ox) * 3;
    const dstRow = y * padW;
    for (let x = 0; x < tw; x++) {
      const s = srcRow + x * 3;
      const d = dstRow + x;
      // BGR channel order required by YuNet
      data[d] = rgbBuffer[s + 2];
      data[plane + d] = rgbBuffer[s + 1];
      data[2 * plane + d] = rgbBuffer[s];
    }
  }
  return { data, padW, padH };
}

/**
 * Convert RGB uint8 buffer (imgW x imgH x 3) into YuNet's BGR CHW Float32Array.
 */
function rgbToYuNetBgrTensor(
  rgbBuffer,
  imgW,
  imgH,
  targetPadW = null,
  targetPadH = null
) {
  return rgbRegionToYuNetBgrTensor(
    rgbBuffer,
    imgW,
    0,
    0,
    imgW,
    imgH,
    targetPadW,
    targetPadH
  );
}

/**
 * Inspect an ONNX Runtime session's first input metadata to determine whether
 * the model expects fixed spatial dimensions (e.g. OpenCV Zoo YuNet [1,3,640,640])
 * or dynamic [1,3,H,W]. Defaults to fixed 640x640 when metadata is unavailable.
 */
function resolveYuNetInputDims(
  session,
  fallbackW = YUNET_MAX_SIDE,
  fallbackH = YUNET_MAX_SIDE
) {
  try {
    const inputName =
      session && Array.isArray(session.inputNames) ? session.inputNames[0] : null;
    const metaContainer = session && session.inputMetadata;
    let meta = null;
    if (Array.isArray(metaContainer)) {
      meta =
        metaContainer.find((m) => m && (!inputName || m.name === inputName)) ||
        metaContainer[0] ||
        null;
    } else if (metaContainer && typeof metaContainer === 'object') {
      meta = (inputName && metaContainer[inputName]) || Object.values(metaContainer)[0] || null;
    }
    const shape = meta && (meta.shape || meta.dimensions);
    if (Array.isArray(shape) && shape.length >= 4) {
      const h = shape[2];
      const w = shape[3];
      if (
        typeof h === 'number' &&
        Number.isFinite(h) &&
        h > 0 &&
        typeof w === 'number' &&
        Number.isFinite(w) &&
        w > 0
      ) {
        return { fixed: true, width: Math.round(w), height: Math.round(h) };
      }
      // Explicitly symbolic/dynamic dimensions (e.g. 'height', -1)
      return { fixed: false, width: null, height: null };
    }
  } catch {
    // Fall back to OpenCV Zoo YuNet default fixed dimensions below
  }
  return { fixed: true, width: fallbackW, height: fallbackH };
}

function isAlpineLinux() {
  if (process.platform !== 'linux') return false;
  try {
    const report = process.report && process.report.getReport();
    return Boolean(report && report.header && !report.header.glibcVersionRuntime);
  } catch {
    return false;
  }
}

function loadHostDependency(moduleName) {
  try {
    return require(moduleName);
  } catch (primaryErr) {
    // Also probe PiGallery2's main node_modules directory when running from config/extensions/<name>
    const candidates = [
      path.resolve(process.cwd(), 'node_modules', moduleName),
      path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', moduleName),
      '/app/node_modules/' + moduleName,
    ];
    for (const candidate of candidates) {
      try {
        return require(candidate);
      } catch {
        // try next
      }
    }
    throw primaryErr;
  }
}

// ---------- Worker IPC loop (only runs when forked as child process) ----------

if (require.main === module) {
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // Ignore on platforms/containers that restrict priority adjustment
  }

  let ort = null;
  let sharp = null;
  let yunetSession = null;
  let yunetInputDims = { fixed: true, width: YUNET_MAX_SIDE, height: YUNET_MAX_SIDE };
  let sfaceSession = null;

  async function initRuntime(msg) {
    if (isAlpineLinux()) {
      throw new Error(
        'Face recognition requires glibc (Debian-based PiGallery2 Docker image, e.g. bpatrik/pigallery2:edge-debian-buster or debian). Alpine Linux (musl) is not supported by onnxruntime-node.'
      );
    }

    try {
      ort = loadHostDependency('onnxruntime-node');
    } catch (err) {
      throw new Error(
        `onnxruntime-node could not be loaded (${err.message}). Re-enable or reload PiGallery2 extensions so npm dependencies install, and ensure a Debian/glibc container is used.`
      );
    }

    try {
      sharp = loadHostDependency('sharp');
    } catch (err) {
      throw new Error(`sharp image decoder unavailable: ${err.message}`);
    }

    const threads = clamp(Number(msg.threads) || 2, 1, 4);
    const sessionOpts = {
      executionProviders: ['cpu'],
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
    };

    const nextYunet = await ort.InferenceSession.create(msg.yunetPath, sessionOpts);
    try {
      const nextDims = resolveYuNetInputDims(
        nextYunet,
        YUNET_MAX_SIDE,
        YUNET_MAX_SIDE
      );
      const nextSface = await ort.InferenceSession.create(msg.sfacePath, sessionOpts);
      yunetSession = nextYunet;
      yunetInputDims = nextDims;
      sfaceSession = nextSface;
    } catch (err) {
      if (nextYunet && typeof nextYunet.release === 'function') {
        try {
          await nextYunet.release();
        } catch {
          // ignore cleanup failure
        }
      }
      throw err;
    }
  }

  const MAX_INPUT_PIXELS = 268402689; // ~268 MP ceiling: allows high-res panoramas while blocking decompression bombs

  function ensureRgb3Channels(data, info) {
    const channels = Number(info && info.channels) || 3;
    const width = info && info.width;
    const height = info && info.height;
    if (channels === 3) return data;
    const pixelCount = width * height;
    if (channels === 1) {
      const out = Buffer.allocUnsafe(pixelCount * 3);
      for (let i = 0; i < pixelCount; i++) {
        const g = data[i];
        const j = i * 3;
        out[j] = g;
        out[j + 1] = g;
        out[j + 2] = g;
      }
      return out;
    }
    if (channels === 4) {
      const out = Buffer.allocUnsafe(pixelCount * 3);
      for (let i = 0; i < pixelCount; i++) {
        const s = i * 4;
        const d = i * 3;
        out[d] = data[s];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s + 2];
      }
      return out;
    }
    throw new Error(`Unsupported decoded image channel count: ${channels}`);
  }

  async function decodeImageRgb(imagePath, maxSide = YUNET_MAX_SIDE) {
    const targetSide = clamp(
      Math.round(Number(maxSide) || YUNET_MAX_SIDE),
      320,
      1600
    );
    const { data, info } = await sharp(imagePath, {
      failOn: 'none',
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .resize({
        width: targetSide,
        height: targetSide,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .removeAlpha()
      .toColorspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (!info || !info.width || !info.height) {
      throw new Error(`Decoded empty image for ${path.basename(imagePath)}`);
    }

    return {
      rgb: ensureRgb3Channels(data, info),
      width: info.width,
      height: info.height,
    };
  }

  async function runSFaceSingle(sfaceTensorData) {
    const inputName = sfaceSession.inputNames[0];
    const outputName = sfaceSession.outputNames[0];
    const tensor = new ort.Tensor('float32', sfaceTensorData, [1, 3, 112, 112]);
    const out = await sfaceSession.run({ [inputName]: tensor });
    const vec = out[outputName].data;
    return l2Normalize(vec);
  }

  async function runSFace(sfaceTensorData) {
    return runSFaceSingle(sfaceTensorData);
  }

  async function runYuNetOnRegion(rgb, fullW, ox, oy, tw, th, scoreThreshold) {
    const targetPadW = yunetInputDims.fixed ? yunetInputDims.width : null;
    const targetPadH = yunetInputDims.fixed ? yunetInputDims.height : null;
    const { data: bgrData, padW, padH } = rgbRegionToYuNetBgrTensor(
      rgb,
      fullW,
      ox,
      oy,
      tw,
      th,
      targetPadW,
      targetPadH
    );
    const yunetInputName = yunetSession.inputNames[0];
    const yunetTensor = new ort.Tensor('float32', bgrData, [1, 3, padH, padW]);
    const yunetOut = await yunetSession.run({ [yunetInputName]: yunetTensor });
    return decodeYuNetOutputs(yunetOut, padW, padH, tw, th, scoreThreshold);
  }

  async function detectFacesWithYuNet(rgb, width, height, scoreThreshold) {
    const fixedW = yunetInputDims.fixed ? yunetInputDims.width : null;
    const fixedH = yunetInputDims.fixed ? yunetInputDims.height : null;

    // Fast path: dynamic model OR image already fits inside fixed model input (e.g. <= 640x640)
    if (!fixedW || !fixedH || (width <= fixedW && height <= fixedH)) {
      return runYuNetOnRegion(rgb, width, 0, 0, width, height, scoreThreshold);
    }

    // Image is larger than fixed YuNet input (e.g. 1280px manual rescan on a 640x640 model):
    // 1. Run full-frame pass downscaled to fit fixedW x fixedH (catches large/centered faces)
    const { data: downRgb, info: downInfo } = await sharp(rgb, {
      raw: { width, height, channels: 3 },
    })
      .resize({
        width: fixedW,
        height: fixedH,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const scaleX = width / downInfo.width;
    const scaleY = height / downInfo.height;
    const fullDets = await runYuNetOnRegion(
      downRgb,
      downInfo.width,
      0,
      0,
      downInfo.width,
      downInfo.height,
      scoreThreshold
    );
    const merged = fullDets.map((det) => ({
      ...det,
      landmarks: det.landmarks.map(([lx, ly]) => [lx * scaleX, ly * scaleY]),
    }));

    // 2. Run overlapping tiles at full decoded resolution if meaningfully larger than fixed dims
    const computeTileOrigins = (total, tileSize, minOverlap = 128) => {
      if (total <= tileSize) return [0];
      const maxSpan = total - tileSize;
      const effectiveOverlap = Math.min(minOverlap, Math.floor(tileSize / 3));
      const stride = Math.max(1, tileSize - effectiveOverlap);
      const count = Math.max(2, Math.ceil((total - effectiveOverlap) / stride));
      const origins = [];
      for (let i = 0; i < count; i++) {
        const origin = i === count - 1 ? maxSpan : Math.round((i * maxSpan) / (count - 1));
        if (origins.length === 0 || origins[origins.length - 1] !== origin) {
          origins.push(origin);
        }
      }
      return origins;
    };

    if (width > fixedW + 64 || height > fixedH + 64) {
      const xs = computeTileOrigins(width, fixedW);
      const ys = computeTileOrigins(height, fixedH);
      for (const oy of ys) {
        const th = Math.min(fixedH, height - oy);
        for (const ox of xs) {
          const tw = Math.min(fixedW, width - ox);
          const tileDets = await runYuNetOnRegion(rgb, width, ox, oy, tw, th, scoreThreshold);
          for (const det of tileDets) {
            merged.push({
              x: (ox + det.x * tw) / width,
              y: (oy + det.y * th) / height,
              w: (det.w * tw) / width,
              h: (det.h * th) / height,
              score: det.score,
              landmarks: det.landmarks.map(([lx, ly]) => [ox + lx, oy + ly]),
            });
          }
        }
      }
    }

    if (merged.length <= 1) return merged;
    return nmsDetections(merged, YUNET_NMS_THRESHOLD);
  }

  async function handleAnalyse(msg) {
    const { rgb, width, height } = await decodeImageRgb(
      msg.imagePath,
      msg.maxSide
    );
    const detections = await detectFacesWithYuNet(
      rgb,
      width,
      height,
      msg.scoreThreshold
    );
    const faces = [];

    for (const det of detections) {
      const sfaceInput = warpFaceToSFaceTensor(rgb, width, height, det.landmarks);
      if (!sfaceInput) continue;
      const embedding = await runSFace(sfaceInput);
      faces.push({
        x: det.x,
        y: det.y,
        w: det.w,
        h: det.h,
        score: det.score,
        embedding,
        aligned: true,
      });
    }

    // Also compute embeddings for any existing labeled XMP/DB boxes that YuNet missed
    const extraBoxes = Array.isArray(msg.extraBoxes) ? msg.extraBoxes : [];
    const extraEmbeddings = [];
    const rotCache = { metaLoaded: false, meta: null, rotLoaded: false, rotRgb: null, rw: 0, rh: 0 };
    for (const box of extraBoxes) {
      const matched = faces.find((f) => boxIoU(f, box) >= 0.35);
      if (matched) {
        extraEmbeddings.push({
          id: box.id,
          matchedFaceIndex: faces.indexOf(matched),
          embedding: matched.embedding,
          aligned: true,
        });
      } else {
        const alignedTensor = await tryLocalCropAlignment(
          msg.imagePath,
          rgb,
          width,
          height,
          box,
          rotCache
        );
        if (alignedTensor) {
          const embedding = await runSFace(alignedTensor);
          extraEmbeddings.push({
            id: box.id,
            matchedFaceIndex: -1,
            embedding,
            aligned: true,
          });
        } else {
          // Never pollute person prototypes with unaligned crops when YuNet
          // could not locate facial landmarks (e.g. back of head / occluded).
          extraEmbeddings.push({
            id: box.id,
            matchedFaceIndex: -1,
            embedding: null,
            aligned: false,
          });
        }
      }
    }

    return {
      width,
      height,
      faces,
      extraEmbeddings,
    };
  }

  async function tryLocalCropAlignment(imagePath, rgb, width, height, box, rotCache = null) {
    try {
      const boxW = Math.max(0.01, Number(box.w) || 0.1);
      const boxH = Math.max(0.01, Number(box.h) || 0.1);
      const padScale = 2.2;
      const cropHalfW = Math.min(0.5, (boxW * padScale) / 2);
      const cropHalfH = Math.min(0.5, (boxH * padScale) / 2);
      const nx1 = clamp(box.x - cropHalfW, 0, 1);
      const ny1 = clamp(box.y - cropHalfH, 0, 1);
      const nx2 = clamp(box.x + cropHalfW, 0, 1);
      const ny2 = clamp(box.y + cropHalfH, 0, 1);
      const nw = nx2 - nx1;
      const nh = ny2 - ny1;
      if (nw < 0.02 || nh < 0.02) return null;

      // Target box coordinates expressed inside the local crop [0..1]
      const localTargetBox = {
        x: clamp((box.x - nx1) / nw, 0, 1),
        y: clamp((box.y - ny1) / nh, 0, 1),
        w: clamp(boxW / nw, 0.01, 1),
        h: clamp(boxH / nh, 0.01, 1),
      };

      // Decode a crisp 320px local crop (from higher-res source when small in 640px image)
      let cropRgb = null;
      let cropW = 0;
      let cropH = 0;
      const decodedSmall = boxW * width < 56 || boxH * height < 56;
      if (decodedSmall && imagePath) {
        let meta;
        if (rotCache && rotCache.metaLoaded) {
          meta = rotCache.meta;
        } else {
          meta = await sharp(imagePath, {
            failOn: 'none',
            limitInputPixels: MAX_INPUT_PIXELS,
          }).metadata();
          if (rotCache) {
            rotCache.metaLoaded = true;
            rotCache.meta = meta;
          }
        }
        const orientation = Number(meta && meta.orientation) || 1;
        const swapped = orientation >= 5 && orientation <= 8;
        const origW = swapped ? meta.height : meta.width;
        const origH = swapped ? meta.width : meta.height;
        if (origW >= 4 && origH >= 4 && (origW > width + 32 || origH > height + 32)) {
          if (orientation > 1) {
            // Apply EXIF rotation once per image and cache across extraBoxes
            let rotRgb;
            let rw;
            let rh;
            if (rotCache && rotCache.rotLoaded) {
              rotRgb = rotCache.rotRgb;
              rw = rotCache.rw;
              rh = rotCache.rh;
            } else {
              const maxDim = Math.min(2400, Math.max(origW, origH));
              const rotRes = await sharp(imagePath, {
                failOn: 'none',
                limitInputPixels: MAX_INPUT_PIXELS,
              })
                .rotate()
                .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
                .removeAlpha()
                .toColorspace('srgb')
                .raw()
                .toBuffer({ resolveWithObject: true });
              rotRgb = ensureRgb3Channels(rotRes.data, rotRes.info);
              rw = rotRes.info.width;
              rh = rotRes.info.height;
              if (rotCache) {
                rotCache.rotLoaded = true;
                rotCache.rotRgb = rotRgb;
                rotCache.rw = rw;
                rotCache.rh = rh;
              }
            }
            if (rotRgb && rw >= 4 && rh >= 4) {
              const left = clamp(Math.floor(nx1 * rw), 0, rw - 2);
              const top = clamp(Math.floor(ny1 * rh), 0, rh - 2);
              const extractW = clamp(Math.round(nw * rw), 2, rw - left);
              const extractH = clamp(Math.round(nh * rh), 2, rh - top);
              const res = await sharp(rotRgb, { raw: { width: rw, height: rh, channels: 3 } })
                .extract({ left, top, width: extractW, height: extractH })
                .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: false })
                .raw()
                .toBuffer({ resolveWithObject: true });
              cropRgb = ensureRgb3Channels(res.data, res.info);
              cropW = res.info.width;
              cropH = res.info.height;
            }
          } else {
            const left = clamp(Math.floor(nx1 * origW), 0, origW - 2);
            const top = clamp(Math.floor(ny1 * origH), 0, origH - 2);
            const extractW = clamp(Math.round(nw * origW), 2, origW - left);
            const extractH = clamp(Math.round(nh * origH), 2, origH - top);
            const res = await sharp(imagePath, {
              failOn: 'none',
              limitInputPixels: MAX_INPUT_PIXELS,
            })
              .extract({ left, top, width: extractW, height: extractH })
              .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: false })
              .removeAlpha()
              .toColorspace('srgb')
              .raw()
              .toBuffer({ resolveWithObject: true });
            cropRgb = ensureRgb3Channels(res.data, res.info);
            cropW = res.info.width;
            cropH = res.info.height;
          }
        }
      }

      if (!cropRgb && width >= 4 && height >= 4) {
        const left = clamp(Math.floor(nx1 * width), 0, width - 2);
        const top = clamp(Math.floor(ny1 * height), 0, height - 2);
        const extractW = clamp(Math.round(nw * width), 2, width - left);
        const extractH = clamp(Math.round(nh * height), 2, height - top);
        const res = await sharp(rgb, { raw: { width, height, channels: 3 } })
          .extract({ left, top, width: extractW, height: extractH })
          .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: false })
          .raw()
          .toBuffer({ resolveWithObject: true });
        cropRgb = ensureRgb3Channels(res.data, res.info);
        cropW = res.info.width;
        cropH = res.info.height;
      }

      if (!cropRgb || cropW < 32 || cropH < 32) return null;
      const localDets = await runYuNetOnRegion(cropRgb, cropW, 0, 0, cropW, cropH, 0.5);
      let bestLocal = null;
      let bestScore = 0.3;
      for (const det of localDets) {
        const dx = Math.abs(det.x - localTargetBox.x);
        const dy = Math.abs(det.y - localTargetBox.y);
        if (dx > localTargetBox.w * 0.65 || dy > localTargetBox.h * 0.65) {
          continue;
        }
        const iou = boxIoU(det, localTargetBox);
        if (iou >= bestScore) {
          bestScore = iou;
          bestLocal = det;
        }
      }
      if (!bestLocal || !bestLocal.landmarks) return null;
      return warpFaceToSFaceTensor(cropRgb, cropW, cropH, bestLocal.landmarks);
    } catch {
      return null;
    }
  }

  async function handleEmbedBoxes(msg) {
    const { rgb, width, height } = await decodeImageRgb(msg.imagePath);
    const boxes = Array.isArray(msg.boxes) ? msg.boxes : [];
    if (boxes.length === 0) return { results: [] };

    // Run YuNet once on the decoded image so existing XMP/DB and manually drawn
    // boxes get proper 5-point landmark alignment matching newly scanned faces.
    let detections = [];
    try {
      detections = await detectFacesWithYuNet(rgb, width, height, 0.6);
    } catch {
      detections = [];
    }

    const results = [];
    const rotCache = { metaLoaded: false, meta: null, rotLoaded: false, rotRgb: null, rw: 0, rh: 0 };
    for (const box of boxes) {
      let bestDet = null;
      let bestIoU = 0.3;
      for (const det of detections) {
        const iou = boxIoU(det, box);
        if (iou >= bestIoU) {
          bestIoU = iou;
          bestDet = det;
        }
      }
      let sfaceInput =
        bestDet && bestDet.landmarks
          ? warpFaceToSFaceTensor(rgb, width, height, bestDet.landmarks)
          : null;
      if (!sfaceInput) {
        sfaceInput = await tryLocalCropAlignment(msg.imagePath, rgb, width, height, box, rotCache);
      }
      if (!sfaceInput) {
        results.push({ id: box.id, embedding: null, aligned: false });
        continue;
      }
      const embedding = await runSFace(sfaceInput);
      results.push({ id: box.id, embedding, aligned: true });
    }
    return { results };
  }

  const safeSend = (payload) => {
    if (!process.connected || typeof process.send !== 'function') return;
    try {
      process.send(payload);
    } catch {
      // Parent process already disconnected or terminated
    }
  };

  process.on('message', async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const { id, type } = msg;
    try {
      if (type === 'init') {
        await initRuntime(msg);
        safeSend({ id, ok: true, result: { ready: true } });
      } else if (type === 'analyse') {
        const result = await handleAnalyse(msg);
        safeSend({ id, ok: true, result });
      } else if (type === 'embedBoxes') {
        const result = await handleEmbedBoxes(msg);
        safeSend({ id, ok: true, result });
      } else if (type === 'shutdown') {
        safeSend({ id, ok: true, result: { bye: true } });
        process.exit(0);
      } else {
        throw new Error(`Unknown worker message type: ${type}`);
      }
    } catch (err) {
      safeSend({
        id,
        ok: false,
        error: (err && err.message) || String(err),
      });
    }
  });
}

module.exports = {
  YUNET_MAX_SIDE,
  YUNET_STRIDES,
  YUNET_SCORE_THRESHOLD,
  YUNET_MIN_BOX_PX,
  YUNET_MIN_NORM_SIZE,
  SFACE_REF_LANDMARKS,
  l2Normalize,
  boxIoU,
  nmsDetections,
  isPlausibleFaceDetection,
  decodeYuNetOutputs,
  estimateSimilarityTransform2D,
  warpFaceToSFaceTensor,
  cropBoxToSFaceTensor,
  flipSFaceTensorHorizontal,
  mergeNormalizedEmbeddings,
  rgbToYuNetBgrTensor,
  rgbRegionToYuNetBgrTensor,
  resolveYuNetInputDims,
  isAlpineLinux,
};
