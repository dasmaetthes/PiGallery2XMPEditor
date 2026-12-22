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
const YUNET_SCORE_THRESHOLD = 0.6;
const YUNET_NMS_THRESHOLD = 0.3;
const YUNET_TOP_K = 200;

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
        if (score < scoreThreshold) continue;

        const bOff = idx * 4;
        const cx = (c + bboxData[bOff]) * stride;
        const cy = (r + bboxData[bOff + 1]) * stride;
        const w = Math.exp(bboxData[bOff + 2]) * stride;
        const h = Math.exp(bboxData[bOff + 3]) * stride;

        if (!Number.isFinite(cx) || !Number.isFinite(cy) || w < 8 || h < 8) {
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
        const nw = (right - left) / imgW;
        const nh = (bottom - top) / imgH;
        if (nw < 0.015 || nh < 0.015) continue;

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
 * Convert RGB uint8 buffer (imgW x imgH x 3) into YuNet's padded-to-32 BGR CHW
 * Float32Array (values 0..255).
 */
function rgbToYuNetBgrTensor(rgbBuffer, imgW, imgH) {
  const padW = Math.ceil(imgW / 32) * 32;
  const padH = Math.ceil(imgH / 32) * 32;
  const plane = padW * padH;
  const data = new Float32Array(3 * plane);

  for (let y = 0; y < imgH; y++) {
    const srcRow = y * imgW * 3;
    const dstRow = y * padW;
    for (let x = 0; x < imgW; x++) {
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

    yunetSession = await ort.InferenceSession.create(msg.yunetPath, sessionOpts);
    sfaceSession = await ort.InferenceSession.create(msg.sfacePath, sessionOpts);
  }

  async function decodeImageRgb(imagePath, maxSide = YUNET_MAX_SIDE) {
    const targetSide = clamp(
      Math.round(Number(maxSide) || YUNET_MAX_SIDE),
      320,
      1600
    );
    const { data, info } = await sharp(imagePath)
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

    return {
      rgb: data,
      width: info.width,
      height: info.height,
    };
  }

  async function runSFace(sfaceTensorData) {
    const inputName = sfaceSession.inputNames[0];
    const outputName = sfaceSession.outputNames[0];
    const tensor = new ort.Tensor('float32', sfaceTensorData, [1, 3, 112, 112]);
    const out = await sfaceSession.run({ [inputName]: tensor });
    const vec = out[outputName].data;
    return l2Normalize(vec);
  }

  async function handleAnalyse(msg) {
    const { rgb, width, height } = await decodeImageRgb(
      msg.imagePath,
      msg.maxSide
    );
    const { data: bgrData, padW, padH } = rgbToYuNetBgrTensor(rgb, width, height);
    const yunetInputName = yunetSession.inputNames[0];
    const yunetTensor = new ort.Tensor('float32', bgrData, [1, 3, padH, padW]);
    const yunetOut = await yunetSession.run({ [yunetInputName]: yunetTensor });

    const detections = decodeYuNetOutputs(yunetOut, padW, padH, width, height);
    const faces = [];

    for (const det of detections) {
      let sfaceInput = warpFaceToSFaceTensor(rgb, width, height, det.landmarks);
      if (!sfaceInput) {
        sfaceInput = cropBoxToSFaceTensor(rgb, width, height, det);
      }
      const embedding = await runSFace(sfaceInput);
      faces.push({
        x: det.x,
        y: det.y,
        w: det.w,
        h: det.h,
        score: det.score,
        embedding,
      });
    }

    // Also compute embeddings for any existing labeled XMP/DB boxes that YuNet missed
    const extraBoxes = Array.isArray(msg.extraBoxes) ? msg.extraBoxes : [];
    const extraEmbeddings = [];
    for (const box of extraBoxes) {
      const matched = faces.find((f) => boxIoU(f, box) >= 0.35);
      if (matched) {
        extraEmbeddings.push({
          id: box.id,
          matchedFaceIndex: faces.indexOf(matched),
          embedding: matched.embedding,
        });
      } else {
        const cropTensor = cropBoxToSFaceTensor(rgb, width, height, box);
        const embedding = await runSFace(cropTensor);
        extraEmbeddings.push({
          id: box.id,
          matchedFaceIndex: -1,
          embedding,
        });
      }
    }

    return {
      width,
      height,
      faces,
      extraEmbeddings,
    };
  }

  async function handleEmbedBoxes(msg) {
    const { rgb, width, height } = await decodeImageRgb(msg.imagePath);
    const boxes = Array.isArray(msg.boxes) ? msg.boxes : [];
    const results = [];
    for (const box of boxes) {
      const cropTensor = cropBoxToSFaceTensor(rgb, width, height, box);
      const embedding = await runSFace(cropTensor);
      results.push({ id: box.id, embedding });
    }
    return { results };
  }

  process.on('message', async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const { id, type } = msg;
    try {
      if (type === 'init') {
        await initRuntime(msg);
        process.send({ id, ok: true, result: { ready: true } });
      } else if (type === 'analyse') {
        const result = await handleAnalyse(msg);
        process.send({ id, ok: true, result });
      } else if (type === 'embedBoxes') {
        const result = await handleEmbedBoxes(msg);
        process.send({ id, ok: true, result });
      } else if (type === 'shutdown') {
        process.send({ id, ok: true, result: { bye: true } });
        process.exit(0);
      } else {
        throw new Error(`Unknown worker message type: ${type}`);
      }
    } catch (err) {
      process.send({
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
  SFACE_REF_LANDMARKS,
  l2Normalize,
  boxIoU,
  nmsDetections,
  decodeYuNetOutputs,
  estimateSimilarityTransform2D,
  warpFaceToSFaceTensor,
  cropBoxToSFaceTensor,
  rgbToYuNetBgrTensor,
  isAlpineLinux,
};
