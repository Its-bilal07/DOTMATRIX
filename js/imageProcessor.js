// High-precision Canvas portrait processor for 3D Dot-Matrix point cloud generation.
// Preserves facial features, eyebrows, eyelashes, lips, and specular eye catchlights.

const FRAME_W = 540;
const FRAME_H = 960;
const ASPECT = FRAME_W / FRAME_H; // 0.5625 (9:16 vertical)

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

// Fast separable box blur on Float32Array (2 passes approximate Gaussian cleanly)
function separableBoxBlur(src, width, height, radius) {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);
  const inv = 1 / (2 * r + 1);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = -r; x <= r; x++) {
      sum += src[row + clamp(x, 0, width - 1)];
    }
    tmp[row] = sum * inv;
    for (let x = 1; x < width; x++) {
      const addIdx = clamp(x + r, 0, width - 1);
      const subIdx = clamp(x - r - 1, 0, width - 1);
      sum += src[row + addIdx] - src[row + subIdx];
      tmp[row + x] = sum * inv;
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) {
      sum += tmp[clamp(y, 0, height - 1) * width + x];
    }
    dst[x] = sum * inv;
    for (let y = 1; y < height; y++) {
      const addY = clamp(y + r, 0, height - 1);
      const subY = clamp(y - r - 1, 0, height - 1);
      sum += tmp[addY * width + x] - tmp[subY * width + x];
      dst[y * width + x] = sum * inv;
    }
  }
  return dst;
}

// Deterministic fast hash for repeatable organic jitter & seeds
function hash2(ix, iy, seed = 0) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export class PortraitProcessor {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = FRAME_W;
    this.canvas.height = FRAME_H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    // Cached analysis buffers so adjusting dotSize/pattern/density doesn't recompute Sobel/blur
    this.cachedKey = '';
    this.analysis = null;
    this.drawRect = { x: 0, y: 0, w: FRAME_W, h: FRAME_H };
    this.isWideImage = false;
  }

  /**
   * Draws image onto the 9:16 processing canvas according to framing controls.
   */
  _renderSource(image, framing) {
    const imgW = image.naturalWidth || image.width;
    const imgH = image.naturalHeight || image.height;
    const imgAspect = imgW / imgH;
    this.isWideImage = imgAspect > 1.3;

    const mode = framing.fitMode || 'auto';
    let baseW, baseH;

    if (mode === 'cover') {
      if (imgAspect > ASPECT) {
        baseH = FRAME_H;
        baseW = baseH * imgAspect;
      } else {
        baseW = FRAME_W;
        baseH = baseW / imgAspect;
      }
    } else if (mode === 'contain') {
      if (imgAspect > ASPECT) {
        baseW = FRAME_W * 0.96;
        baseH = baseW / imgAspect;
      } else {
        baseH = FRAME_H * 0.94;
        baseW = baseH * imgAspect;
      }
    } else {
      // Smart 'auto': wide macro photos (like eyes) span full width with subtle zoom;
      // normal portraits fill the 9:16 frame gracefully.
      if (imgAspect > 1.35) {
        baseW = FRAME_W * 1.04;
        baseH = baseW / imgAspect;
      } else if (imgAspect > 0.95) {
        baseH = FRAME_H * 0.68;
        baseW = baseH * imgAspect;
      } else {
        if (imgAspect > ASPECT) {
          baseH = FRAME_H * 0.96;
          baseW = baseH * imgAspect;
        } else {
          baseW = FRAME_W * 0.96;
          baseH = baseW / imgAspect;
        }
      }
    }

    const z = clamp(framing.zoom ?? 1.0, 0.45, 3.2);
    const drawW = baseW * z;
    const drawH = baseH * z;
    const cx = FRAME_W * 0.5 + (framing.panX ?? 0) * FRAME_W * 0.5;
    const cy = FRAME_H * 0.5 + (framing.panY ?? 0) * FRAME_H * 0.5;
    const drawX = cx - drawW * 0.5;
    const drawY = cy - drawH * 0.5;

    this.drawRect = { x: drawX, y: drawY, w: drawW, h: drawH };

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, FRAME_W, FRAME_H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, drawX, drawY, drawW, drawH);

    // Optional mirror flip for selfie alignment
    if (framing.flipX) {
      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, FRAME_W, FRAME_H);
      ctx.translate(FRAME_W, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(image, FRAME_W - drawX - drawW, drawY, drawW, drawH);
      ctx.restore();
    }

    return {
      imgData: ctx.getImageData(0, 0, FRAME_W, FRAME_H).data,
      drawRect: this.drawRect,
      imgAspect,
    };
  }

  /**
   * Computes luminance, local contrast, Sobel edges, catchlights, and 3D depth map.
   */
  _analyze(image, framing, imageVersion) {
    const key = [
      imageVersion,
      framing.fitMode,
      (framing.zoom ?? 1).toFixed(3),
      (framing.panX ?? 0).toFixed(3),
      (framing.panY ?? 0).toFixed(3),
      framing.flipX ? 1 : 0,
    ].join('|');

    if (this.cachedKey === key && this.analysis) {
      return this.analysis;
    }

    const { imgData, drawRect, imgAspect } = this._renderSource(image, framing);
    const total = FRAME_W * FRAME_H;
    const rawLum = new Float32Array(total);
    const rCh = new Float32Array(total);
    const gCh = new Float32Array(total);
    const bCh = new Float32Array(total);

    // Track percentile luminance inside image rect for auto exposure balancing
    const hist = new Uint32Array(256);
    let insideCount = 0;

    const x0 = Math.max(0, Math.floor(drawRect.x));
    const y0 = Math.max(0, Math.floor(drawRect.y));
    const x1 = Math.min(FRAME_W - 1, Math.ceil(drawRect.x + drawRect.w));
    const y1 = Math.min(FRAME_H - 1, Math.ceil(drawRect.y + drawRect.h));

    for (let y = 0; y < FRAME_H; y++) {
      const row = y * FRAME_W;
      const inY = y >= y0 && y <= y1;
      for (let x = 0; x < FRAME_W; x++) {
        const i = row + x;
        const p = i * 4;
        const r = imgData[p] / 255;
        const g = imgData[p + 1] / 255;
        const b = imgData[p + 2] / 255;
        rCh[i] = r;
        gCh[i] = g;
        bCh[i] = b;
        // Perceptual luminance
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        rawLum[i] = l;
        if (inY && x >= x0 && x <= x1) {
          hist[clamp((l * 255) | 0, 0, 255)]++;
          insideCount++;
        }
      }
    }

    // Find 4th and 98th percentiles for robust dynamic range normalization
    let lowVal = 0.04;
    let highVal = 0.96;
    if (insideCount > 100) {
      let acc = 0;
      const lowTarget = insideCount * 0.05;
      const highTarget = insideCount * 0.975;
      let foundLow = false;
      for (let b = 0; b < 256; b++) {
        acc += hist[b];
        if (!foundLow && acc >= lowTarget) {
          lowVal = b / 255;
          foundLow = true;
        }
        if (acc >= highTarget) {
          highVal = b / 255;
          break;
        }
      }
    }
    const span = Math.max(0.28, highVal - lowVal);
    const normLum = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      normLum[i] = clamp((rawLum[i] - lowVal * 0.72) / (span + lowVal * 0.28), 0, 1);
    }

    // Multi-scale blurs for Unsharp Mask (fine facial details + eye lashes/iris) and smooth 3D depth
    const fineBlur = separableBoxBlur(normLum, FRAME_W, FRAME_H, 2);
    const midBlur = separableBoxBlur(normLum, FRAME_W, FRAME_H, 9);
    const depthBlur = separableBoxBlur(normLum, FRAME_W, FRAME_H, 22);

    // Sobel edge gradient & specular eye catchlight detection
    const edges = new Float32Array(total);
    const sparkle = new Float32Array(total);
    const detail = new Float32Array(total);
    const depth = new Float32Array(total);

    const cx = clamp(drawRect.x + drawRect.w * 0.5, 0, FRAME_W);
    const cy = clamp(drawRect.y + drawRect.h * 0.5, 0, FRAME_H);
    const rx = Math.max(120, drawRect.w * 0.55);
    const ry = Math.max(120, drawRect.h * 0.65);

    for (let y = 1; y < FRAME_H - 1; y++) {
      const row = y * FRAME_W;
      for (let x = 1; x < FRAME_W - 1; x++) {
        const i = row + x;
        const tl = normLum[i - FRAME_W - 1];
        const tc = normLum[i - FRAME_W];
        const tr = normLum[i - FRAME_W + 1];
        const ml = normLum[i - 1];
        const mr = normLum[i + 1];
        const bl = normLum[i + FRAME_W - 1];
        const bc = normLum[i + FRAME_W];
        const br = normLum[i + FRAME_W + 1];

        const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
        edges[i] = clamp(Math.sqrt(gx * gx + gy * gy) * 1.4, 0, 1);

        // Local high-pass sharpness (brings out brows, lashes, iris rim, nose pores, lip creases)
        const hi = normLum[i] - fineBlur[i];
        const midHi = fineBlur[i] - midBlur[i];
        detail[i] = clamp(hi * 1.65 + midHi * 0.72, -0.45, 0.75);

        // Specular catchlight boost: bright tiny pinpoint surrounded by darker local area (eye glints!)
        const peak = normLum[i] - midBlur[i];
        const glint = smoothstep(0.55, 0.92, normLum[i]) * smoothstep(0.14, 0.45, peak);
        sparkle[i] = clamp(glint * 1.35 + (normLum[i] > 0.92 ? (normLum[i] - 0.92) * 5.0 : 0), 0, 1);

        // Sculptural 3D relief: combines soft luminance height + subtle domed face curvature + fine relief
        const nx = (x - cx) / rx;
        const ny = (y - cy) / ry;
        const r2 = nx * nx + ny * ny;
        const dome = Math.max(0, 1 - r2 * 0.65);
        // Gentle vertical nose-bridge arch on macro eyes
        const arch = this.isWideImage ? Math.exp(-nx * nx * 2.2) * 0.22 : 0;
        depth[i] = clamp(
          depthBlur[i] * 0.56 + midBlur[i] * 0.2 + fineBlur[i] * 0.1 + dome * 0.28 + arch + sparkle[i] * 0.16,
          0,
          1.25
        );
      }
    }

    this.analysis = {
      normLum,
      rawLum,
      edges,
      sparkle,
      detail,
      depth,
      rCh,
      gCh,
      bCh,
      drawRect: { ...drawRect },
      imgAspect,
    };
    this.cachedKey = key;
    return this.analysis;
  }

  /**
   * Generates dot-matrix point cloud attribute arrays for WebGL rendering.
   */
  buildPointCloud(image, settings, framing, imageVersion = 0) {
    const a = this._analyze(image, framing, imageVersion);
    const { normLum, edges, sparkle, detail, depth, rCh, gCh, bCh, drawRect } = a;

    // Density controls horizontal dot resolution across the 9:16 plane
    const cols = Math.round(clamp(settings.density ?? 185, 70, 260));
    const pattern = settings.pattern || 'hex';
    const contrast = clamp(settings.contrast ?? 1.32, 0.6, 2.4);
    const gamma = clamp(settings.gamma ?? 0.92, 0.45, 1.8);
    const sharpness = clamp(settings.featureSharpness ?? 0.65, 0, 1.5);
    const eyeBoost = clamp(settings.eyeBoost ?? 0.72, 0, 1.5);
    const edgeFade = clamp(settings.edgeFade ?? 0.42, 0, 1.0);
    const threshold = clamp(settings.threshold ?? 0.042, 0.0, 0.28);

    // Coordinate world space: height = [-1, 1], width = [-ASPECT, ASPECT]
    // Wait: let's keep x in [-ASPECT, ASPECT] and y in [-1, 1] matching 9:16 camera!
    const stepX = FRAME_W / cols;
    let stepY = stepX;
    if (pattern === 'hex') {
      stepY = stepX * 0.8660254; // equilateral hex packing
    } else if (pattern === 'scanline') {
      stepY = stepX * 1.48; // dramatic horizontal scanline raster spacing
    } else if (pattern === 'organic') {
      stepY = stepX * 0.92;
    }

    // Clamp sampling Y range to image bounds + small margin for dramatic speed & zero wasted black dots
    const padPx = 12;
    const minY = Math.max(2, Math.floor(drawRect.y - padPx));
    const maxY = Math.min(FRAME_H - 3, Math.ceil(drawRect.y + drawRect.h + padPx));
    const minX = Math.max(2, Math.floor(drawRect.x - padPx));
    const maxX = Math.min(FRAME_W - 3, Math.ceil(drawRect.x + drawRect.w + padPx));

    const rowStart = Math.floor(minY / stepY);
    const rowEnd = Math.ceil(maxY / stepY);
    const colStart = Math.floor(minX / stepX);
    const colEnd = Math.ceil(maxX / stepX);

    const maxPoints = (rowEnd - rowStart + 2) * (colEnd - colStart + 2);
    const posBuf = new Float32Array(maxPoints * 3);   // x, y, depthZ
    const metaBuf = new Float32Array(maxPoints * 4);  // lum, edge, sparkle, seed
    const colBuf = new Float32Array(maxPoints * 3);   // r, g, b (source color)
    const extraBuf = new Float32Array(maxPoints * 3); // edgeMask, uNorm, vNorm

    // Precompute image inner bounds for silky feather falloff
    const dX0 = Math.max(0, drawRect.x);
    const dY0 = Math.max(0, drawRect.y);
    const dX1 = Math.min(FRAME_W, drawRect.x + drawRect.w);
    const dY1 = Math.min(FRAME_H, drawRect.y + drawRect.h);
    const dW = Math.max(1, dX1 - dX0);
    const dH = Math.max(1, dY1 - dY0);
    const imgCx = (dX0 + dX1) * 0.5;
    const imgCy = (dY0 + dY1) * 0.5;

    // Fade widths (smoothly melts wide macro eyes top/bottom AND portrait edges into pure black)
    const fadeEdgeX = dW * (0.04 + edgeFade * 0.24);
    const fadeEdgeY = dH * (0.06 + edgeFade * (this.isWideImage ? 0.34 : 0.26));

    // Estimate eye band region for subtle iris/lash micro-detail emphasis
    const eyeBandCenter = this.isWideImage ? 0.52 : 0.42;

    let count = 0;
    for (let ri = rowStart; ri <= rowEnd; ri++) {
      const stagger = (pattern === 'hex' && (ri & 1)) ? 0.5 * stepX : 0;
      for (let ci = colStart; ci <= colEnd; ci++) {
        let px = ci * stepX + stagger;
        let py = ri * stepY;

        if (pattern === 'organic') {
          const jx = (hash2(ci, ri, 11) - 0.5) * stepX * 0.72;
          const jy = (hash2(ci, ri, 29) - 0.5) * stepY * 0.72;
          px += jx;
          py += jy;
        } else if (pattern === 'scanline') {
          // Slight horizontal organic flow jitter keeps lines feeling alive
          px += (hash2(ci, ri, 5) - 0.5) * stepX * 0.14;
        }

        if (px < minX || px > maxX || py < minY || py > maxY) continue;
        if (px < 1 || px >= FRAME_W - 1 || py < 1 || py >= FRAME_H - 1) continue;

        const ix = px | 0;
        const iy = py | 0;
        const idx = iy * FRAME_W + ix;

        // Edge feather mask inside actual photo boundaries
        const fxL = smoothstep(dX0, dX0 + fadeEdgeX, px);
        const fxR = smoothstep(dX1, dX1 - fadeEdgeX, px);
        const fyT = smoothstep(dY0, dY0 + fadeEdgeY, py);
        const fyB = smoothstep(dY1, dY1 - fadeEdgeY, py);
        let mask = fxL * fxR * fyT * fyB;

        // Additional subtle elliptical portrait falloff when edgeFade > 0.25
        if (edgeFade > 0.18 && !this.isWideImage) {
          const ex = (px - imgCx) / (dW * 0.52);
          const ey = (py - imgCy) / (dH * 0.52);
          const ellip = 1 - smoothstep(0.55, 1.08, Math.sqrt(ex * ex + ey * ey));
          mask *= 1 - (1 - ellip) * clamp((edgeFade - 0.18) * 1.15, 0, 0.92);
        }

        if (mask < 0.01) continue;

        // Base luminance + local facial detail sharpening + eye-zone iris/catchlight boost
        const vLocal = (py - dY0) / dH;
        const eyeZone = Math.exp(-Math.pow((vLocal - eyeBandCenter) / 0.24, 2));
        let lum = normLum[idx];
        const edge = edges[idx];
        const spk = sparkle[idx];
        const det = detail[idx];

        // Enhance facial contours, lashes, eyebrows, lips, and iris rings
        lum = clamp(lum + det * sharpness * (0.45 + eyeZone * eyeBoost * 0.42), 0, 1.25);

        // Apply filmic contrast around mid-point and gamma lift
        lum = Math.pow(clamp(lum, 0, 1), gamma);
        lum = clamp((lum - 0.5) * contrast + 0.5, 0, 1);

        // Subtle rim-edge rescue so dark pupils/eyelashes/lips remain unmistakably crisp
        const edgeLift = edge * (0.14 + sharpness * 0.22 + eyeZone * eyeBoost * 0.18);
        const finalLum = clamp(lum + edgeLift * (1 - lum * 0.6) + spk * eyeBoost * 0.35, 0, 1.0);

        const maskedLum = finalLum * mask;
        if (maskedLum < threshold && spk < 0.18) continue;

        // World coordinates centered at (0, 0) with Y pointing UP for WebGL
        const wx = (px / FRAME_W - 0.5) * 2.0 * ASPECT;
        const wy = (0.5 - py / FRAME_H) * 2.0;
        const wz = (depth[idx] - 0.35) * 0.55;

        const p3 = count * 3;
        const p4 = count * 4;
        posBuf[p3] = wx;
        posBuf[p3 + 1] = wy;
        posBuf[p3 + 2] = wz;

        metaBuf[p4] = finalLum;
        metaBuf[p4 + 1] = edge;
        metaBuf[p4 + 2] = clamp(spk * (0.7 + eyeBoost * 0.6), 0, 1.4);
        metaBuf[p4 + 3] = hash2(ci, ri, 97); // random stable seed per dot

        colBuf[p3] = rCh[idx];
        colBuf[p3 + 1] = gCh[idx];
        colBuf[p3 + 2] = bCh[idx];

        extraBuf[p3] = mask;
        extraBuf[p3 + 1] = px / FRAME_W;
        extraBuf[p3 + 2] = py / FRAME_H;

        count++;
      }
    }

    return {
      positions: posBuf.subarray(0, count * 3),
      meta: metaBuf.subarray(0, count * 4),
      colors: colBuf.subarray(0, count * 3),
      extra: extraBuf.subarray(0, count * 3),
      count,
      cols,
      isWideImage: this.isWideImage,
      drawRect,
      stepNorm: stepX / FRAME_W,
    };
  }
}
