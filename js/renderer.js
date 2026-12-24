// Real-time WebGL 3D Dot-Matrix Cinema Engine
// Features: dual-layer glowing dots, periodic seamless loops, 3D wave distortion,
// biometric scanline, ambient bokeh particles, dual-scale Gaussian bloom, ACES tone mapping.

import { TONE_PALETTES, BACKGROUND_PRESETS } from './presets.js';

const ASPECT = 9 / 16;

function hexToRgb(hex) {
  const clean = (hex || '#000000').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
  ];
}

function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const msg = gl.getShaderInfoLog(sh) || 'Shader compile error';
    gl.deleteShader(sh);
    throw new Error(msg + '\n' + source.slice(0, 300));
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const msg = gl.getProgramInfoLog(prog) || 'Program link error';
    gl.deleteProgram(prog);
    throw new Error(msg);
  }
  return prog;
}

function createFBO(gl, width, height) {
  const w = Math.max(2, Math.floor(width));
  const h = Math.max(2, Math.floor(height));
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { fbo, tex, width: w, height: h };
}

// ---------------------------------------------------------------------------
// SHADERS
// ---------------------------------------------------------------------------

const DOT_VS = `
precision highp float;

attribute vec3 aPos;    // x, y, depthZ
attribute vec4 aMeta;   // lum, edge, sparkle, seed
attribute vec3 aColor;  // source RGB
attribute vec3 aExtra;  // edgeMask, uNorm, vNorm

uniform float uTheta;          // 2*PI*phase (exact seamless loop angle)
uniform float uPhase;          // [0..1]
uniform float uAspect;         // viewport width/height (9/16)
uniform float uViewportH;      // canvas pixel height
uniform float uStepNorm;       // dot spacing normalized to width
uniform float uDotSize;        // user dot size multiplier
uniform float uBrightness;     // user brightness
uniform float uDepth;          // 3D sculptural relief multiplier
uniform float uWaveIntensity;  // 3D wave distortion strength
uniform float uWaveScale;      // spatial frequency
uniform float uRotation;       // 3D yaw/pitch amount
uniform float uZoomAmount;     // cinematic zoom-in strength
uniform float uParticleDrift;  // subtle organic floating drift
uniform float uRevealMode;     // 0=eyes-out, 1=scan-down, 2=center-pulse, 3=fade-in, 4=loop-pure
uniform float uScanEnabled;    // 0 or 1
uniform float uScanY;          // current scan Y in [-1.15..1.15]
uniform float uScanIntensity;
uniform float uIsWide;         // 1 if macro wide photo (eyes)
uniform float uGlyphMode;      // 0 = dots, 1 = characters/numbers

uniform vec3 uToneShadow;
uniform vec3 uToneMid;
uniform vec3 uToneHigh;
uniform float uUseSourceColor;

varying vec3 vColor;
varying float vAlpha;
varying float vCoreSharp;
varying float vSparkle;
varying float vScanGlow;
varying float vDepthNorm;
varying float vLum;
varying float vSeed;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float hash1(float n) {
  return fract(sin(n) * 43758.5453123);
}

void main() {
  float lum = aMeta.x;
  float edge = aMeta.y;
  float sparkle = aMeta.z;
  float seed = aMeta.w;
  float mask = aExtra.x;

  vec3 p = aPos;
  p.z *= uDepth * 1.15;

  // Seamless periodic multi-octave 3D wave field
  float freq = 3.4 * uWaveScale;
  float dist = length(vec2(p.x * 1.15, p.y * (uIsWide > 0.5 ? 1.85 : 1.05)));
  float waveA = sin(p.x * freq * 1.25 + uTheta) * cos(p.y * freq * 0.9 - uTheta);
  float waveB = sin(dist * freq * 1.45 - uTheta * 2.0 + seed * 0.4) * 0.55;
  float waveC = cos((p.x + p.y * 0.7) * freq * 0.8 + uTheta * 1.0) * 0.38;
  float wave = (waveA * 0.52 + waveB * 0.34 + waveC * 0.28);

  // Subtle flowing dot displacement along wave gradient
  float driftAmp = uParticleDrift * 0.012;
  float driftPhase = seed * TAU;
  float dx = sin(uTheta + driftPhase + p.y * 3.0) * driftAmp;
  float dy = cos(uTheta * 2.0 + driftPhase * 1.3 + p.x * 2.5) * driftAmp * 0.85;

  p.x += dx + waveB * uWaveIntensity * 0.014;
  p.y += dy + waveA * uWaveIntensity * 0.012;
  p.z += wave * uWaveIntensity * 0.21;

  // Gentle organic twinkling shimmer per dot (seamless!)
  float twinkle = 0.88 + 0.12 * sin(uTheta * 2.0 + seed * TAU * 3.0);
  float shimmer = 0.92 + 0.08 * sin(uTheta + dist * 6.0 - seed * 5.0);

  // Reveal envelope (smoothly emerges from darkness AND resolves back for seamless loops)
  float reveal = 1.0;
  float revealBurst = 0.0;
  if (uRevealMode < 0.5) {
    // Mode 0: eyes-out / center-out organic ignition
    float prog = smoothstep(0.0, 0.28, uPhase);
    float fadeOut = 1.0 - smoothstep(0.86, 1.0, uPhase);
    float dNorm = clamp(dist / 1.15, 0.0, 1.0);
    float edgePos = prog * 1.35 - 0.15 + (seed - 0.5) * 0.14;
    float inMask = smoothstep(dNorm - 0.22, dNorm + 0.04, edgePos);
    reveal = inMask * fadeOut;
    float wf = (dNorm - edgePos + 0.06) / 0.11;
    float waveFront = exp(-(wf * wf));
    revealBurst = waveFront * (1.0 - smoothstep(0.24, 0.36, uPhase)) * prog;
  } else if (uRevealMode < 1.5) {
    // Mode 1: scan-down reveal
    float prog = smoothstep(0.0, 0.32, uPhase);
    float fadeOut = 1.0 - smoothstep(0.88, 1.0, uPhase);
    float yNorm = (1.0 - (p.y * 0.5 + 0.5)); // 0 at top, 1 at bottom
    float sweep = prog * 1.28 - 0.12;
    reveal = smoothstep(yNorm - 0.12, yNorm + 0.02, sweep) * fadeOut;
    float sb = (yNorm - sweep + 0.02) / 0.06;
    revealBurst = exp(-(sb * sb)) * (1.0 - smoothstep(0.30, 0.40, uPhase));
  } else if (uRevealMode < 2.5) {
    // Mode 2: center pulse bloom
    float prog = sin(uPhase * PI);
    float env = pow(max(0.0001, clamp(prog * 1.35, 0.0, 1.0)), 0.72);
    float rGate = smoothstep(dist * 0.75 - 0.25, dist * 0.75 + 0.08, env * 1.15);
    reveal = rGate * env;
    float rb = (dist - env * 0.85) / 0.14;
    revealBurst = exp(-(rb * rb)) * 0.35;
  } else if (uRevealMode < 3.5) {
    // Mode 3: smooth fade-in / fade-out
    float fadeIn = smoothstep(0.0, 0.22, uPhase);
    float fadeOut = 1.0 - smoothstep(0.85, 1.0, uPhase);
    reveal = fadeIn * fadeOut;
  } else {
    // Mode 4: pure seamless continuous loop
    reveal = 1.0;
  }

  // Subtle scatter-in displacement during emergence from darkness
  float emergeOffset = (1.0 - reveal) * (0.28 + seed * 0.22);
  p.z -= emergeOffset * 0.45;
  p.y += (seed - 0.5) * emergeOffset * 0.08;

  // Digital biometric scanning effect sweeping smoothly across 3D depth contours
  float scanGlow = 0.0;
  if (uScanEnabled > 0.5) {
    // Slight arc along depth so scanner wraps over nose bridge & cheekbones
    float sd = ((p.y + p.z * 0.18) - uScanY) / 0.024;
    float st = (p.y + p.z * 0.18 - uScanY - 0.07) / 0.085;
    float thinLine = exp(-(sd * sd));
    float softTrail = exp(-(st * st)) * 0.42;
    scanGlow = clamp((thinLine * 1.35 + softTrail) * uScanIntensity, 0.0, 1.6);
    p.z += thinLine * 0.045 * uScanIntensity;
  }

  // Subtle 3D rotation (seamless Lissajous yaw & pitch)
  float rotY = sin(uTheta) * 0.19 * uRotation;
  float rotX = sin(uTheta * 2.0 + 0.6) * 0.085 * uRotation;
  float rotZ = cos(uTheta) * 0.022 * uRotation;

  // Rotate Z
  float cz = cos(rotZ), sz = sin(rotZ);
  p.xy = mat2(cz, -sz, sz, cz) * p.xy;
  // Rotate Y
  float cy = cos(rotY), sy = sin(rotY);
  vec3 py = p;
  p.x = py.x * cy + py.z * sy;
  p.z = -py.x * sy + py.z * cy;
  // Rotate X
  float cx = cos(rotX), sx = sin(rotX);
  vec3 px = p;
  p.y = px.y * cx - px.z * sx;
  p.z = px.y * sx + px.z * cx;

  // Cinematic zoom-in (seamless smooth dolly push & gentle exhale)
  float zoomWave = 0.5 - 0.5 * cos(uTheta); // 0 -> 1 -> 0 seamlessly!
  float zoomFactor = 1.0 + uZoomAmount * 0.36 * zoomWave;
  float camDist = 2.65 / zoomFactor;
  float zView = camDist - p.z;
  float fovScale = 2.38; // tuned so full 9:16 plane fills frame naturally

  vec2 proj = (p.xy * fovScale) / max(0.35, zView);
  gl_Position = vec4(proj.x / uAspect, proj.y, clamp(-p.z * 0.4 + 0.5, 0.0, 1.0), 1.0);

  // Perspective-scaled point size matching canvas height (consistent between preview & 1080x1920 export!)
  float basePx = uStepNorm * uViewportH * uAspect * 1.18 * uDotSize;
  float persp = 2.45 / max(0.55, zView);
  float lumSize = 0.36 + 0.88 * pow(max(0.0001, lum), 0.72);
  float glintSize = 1.0 + sparkle * 0.38 + scanGlow * 0.28 + revealBurst * 0.32;
  float ptSize = basePx * persp * lumSize * glintSize * (uGlyphMode > 0.5 ? 1.48 : 1.0);
  gl_PointSize = clamp(ptSize, 1.15, 34.0 * (uViewportH / 960.0));

  // Color ramp: deep shadow -> warm/ivory mid -> crisp pure white core
  vec3 rampCol = mix(uToneShadow, uToneMid, smoothstep(0.08, 0.58, lum));
  rampCol = mix(rampCol, uToneHigh, smoothstep(0.55, 0.96, lum));
  // Blend optional source photo tint
  vec3 photoCol = mix(vec3(dot(aColor, vec3(0.299, 0.587, 0.114))), aColor, 0.78);
  photoCol = mix(photoCol * 1.12, uToneHigh, smoothstep(0.75, 1.0, lum) * 0.45);
  vec3 finalCol = mix(rampCol, photoCol, uUseSourceColor);

  // Boost luminous core energy for sparkles, edge detail, reveal front & laser scan
  float depthShade = clamp(0.68 + (p.z + 0.22) * 0.85, 0.42, 1.25);
  float energy = (0.28 + 0.96 * pow(max(0.0001, lum), 0.82)) * uBrightness * depthShade * twinkle * shimmer;
  energy += sparkle * 0.58 * uBrightness;
  energy += edge * 0.14 * uBrightness;
  energy += scanGlow * 0.82 + revealBurst * 0.75;

  vColor = finalCol * energy;
  // Slightly cool-white highlight on scanline touch
  vColor += vec3(0.85, 0.94, 1.0) * scanGlow * 0.36;

  // Alpha fades softly at image edges, reveal state, and very dark dots
  float alpha = mask * reveal * smoothstep(0.015, 0.22, lum + sparkle * 0.4 + scanGlow * 0.25);
  vAlpha = clamp(alpha, 0.0, 1.0);
  vCoreSharp = clamp(0.55 + lum * 0.35 + sparkle * 0.25, 0.45, 1.1);
  vSparkle = sparkle;
  vScanGlow = scanGlow;
  vDepthNorm = clamp(p.z * 0.8 + 0.5, 0.0, 1.0);
  vLum = lum;
  vSeed = seed;
}
`;

const DOT_FS = `
precision highp float;

uniform float uGlyphMode;
uniform float uGlyphCount;
uniform float uCharPhase;
uniform sampler2D uGlyphTex;

varying vec3 vColor;
varying float vAlpha;
varying float vCoreSharp;
varying float vSparkle;
varying float vScanGlow;
varying float vDepthNorm;
varying float vLum;
varying float vSeed;

void main() {
  if (vAlpha < 0.008) discard;

  if (uGlyphMode > 0.5 && uGlyphCount > 0.5) {
    float idx = mod(floor(vSeed * uGlyphCount * 3.0 + floor(vLum * 4.0) + uCharPhase), uGlyphCount);
    vec2 cellUv = clamp(gl_PointCoord, vec2(0.04), vec2(0.96));
    vec2 gUv = vec2((idx + cellUv.x) / uGlyphCount, cellUv.y);
    float gAlpha = texture2D(uGlyphTex, gUv).a;
    if (gAlpha < 0.02) discard;

    vec3 col = vColor * (gAlpha * 1.18) + vec3(gAlpha * 0.24 * vCoreSharp + vSparkle * gAlpha * 0.32);
    gl_FragColor = vec4(col * vAlpha, vAlpha * gAlpha);
    return;
  }

  vec2 uv = gl_PointCoord - vec2(0.5);
  float r2 = dot(uv, uv);
  if (r2 > 0.25) discard;

  float d = sqrt(r2) * 2.0; // 0 at center, 1 at edge

  // Crisp glowing dot core + buttery soft outer halo (authentic viral dot-matrix look)
  float core = exp(-d * d * (5.2 + vCoreSharp * 3.8));
  float halo = exp(-d * d * 2.2) * 0.34;
  float edgeCut = 1.0 - smoothstep(0.76, 1.0, d);

  // Subtle crystalline boost on eye catchlights
  float glint = vSparkle * exp(-d * d * 14.0) * 0.65;

  float intensity = (core + halo + glint) * edgeCut;
  vec3 col = vColor * intensity;
  // Slightly hotter white center inside the core
  col += vec3(core * 0.22 * vCoreSharp + glint * 0.35);

  // Additive output (alpha baked into RGB for smooth blending!)
  gl_FragColor = vec4(col * vAlpha, vAlpha * edgeCut);
}
`;

// Real-time GPU Video-to-Dot-Matrix vertex shader.
// Samples live <video> frames directly on the GPU with 5-tap sharpness, Sobel edges,
// specular eye catchlight detection, and sculptural 3D luminance depth relief at 60 FPS!
const VIDEO_DOT_VS = `
precision highp float;

attribute vec4 aGrid; // x, y (world), uNorm, vNorm (screen 0..1, v=0 top)
attribute float aSeed;

uniform sampler2D uSourceTex;
uniform vec2 uTexel;         // (1/videoW, 1/videoH)
uniform vec2 uUvScale;       // maps screen UV -> video UV (framing + aspect + zoom)
uniform vec2 uUvOffset;      // pan offset in video UV space
uniform float uFlipX;        // 1 if mirrored
uniform float uFullFrame;    // 1 when cover/full-frame (no edge vignette/oval crop)
uniform float uEdgeFade;     // soft edge vignette inside video bounds
uniform float uContrast;
uniform float uGamma;
uniform float uSharpness;
uniform float uEyeBoost;
uniform float uThreshold;
uniform float uIsWide;

uniform float uTheta;
uniform float uPhase;
uniform float uAspect;
uniform float uViewportH;
uniform float uStepNorm;
uniform float uDotSize;
uniform float uBrightness;
uniform float uDepth;
uniform float uWaveIntensity;
uniform float uWaveScale;
uniform float uRotation;
uniform float uZoomAmount;
uniform float uParticleDrift;
uniform float uRevealMode;
uniform float uScanEnabled;
uniform float uScanY;
uniform float uScanIntensity;
uniform float uGlyphMode;

uniform vec3 uToneShadow;
uniform vec3 uToneMid;
uniform vec3 uToneHigh;
uniform float uUseSourceColor;

varying vec3 vColor;
varying float vAlpha;
varying float vCoreSharp;
varying float vSparkle;
varying float vScanGlow;
varying float vDepthNorm;
varying float vLum;
varying float vSeed;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float lumOf(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  float seed = aSeed;
  vec2 screenUv = vec2(aGrid.z, aGrid.w);
  float uFlip = uFlipX > 0.5 ? (1.0 - screenUv.x) : screenUv.x;
  vec2 uv = (vec2(uFlip, screenUv.y) - 0.5) * uUvScale + 0.5 - uUvOffset;

  // Outside video bounds -> push offscreen & cull
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    vAlpha = 0.0;
    vColor = vec3(0.0);
    vCoreSharp = 0.5;
    vSparkle = 0.0;
    vScanGlow = 0.0;
    vDepthNorm = 0.5;
    vLum = 0.0;
    vSeed = 0.0;
    return;
  }

  // Smooth edge feather inside actual video borders (skipped in Full-Frame / Cover mode)
  float mask = 1.0;
  if (uFullFrame < 0.5) {
    float fxW = 0.03 + uEdgeFade * 0.22;
    float fyW = 0.04 + uEdgeFade * (uIsWide > 0.5 ? 0.30 : 0.22);
    mask = smoothstep(0.0, fxW, uv.x) * smoothstep(1.0, 1.0 - fxW, uv.x)
         * smoothstep(0.0, fyW, uv.y) * smoothstep(1.0, 1.0 - fyW, uv.y);

    if (uEdgeFade > 0.18 && uIsWide < 0.5) {
      vec2 e = (uv - 0.5) / vec2(0.52, 0.52);
      float ellip = 1.0 - smoothstep(0.55, 1.08, length(e));
      mask *= 1.0 - (1.0 - ellip) * clamp((uEdgeFade - 0.18) * 1.15, 0.0, 0.92);
    }
  }

  // Sample live video frame + 4 cross taps for crisp edges, eye glints & local detail
  vec2 tx = uTexel * 2.0;
  vec2 txWide = uTexel * 7.5;
  vec3 cCenter = texture2D(uSourceTex, uv).rgb;
  float lC = lumOf(cCenter);
  float lL = lumOf(texture2D(uSourceTex, uv - vec2(tx.x, 0.0)).rgb);
  float lR = lumOf(texture2D(uSourceTex, uv + vec2(tx.x, 0.0)).rgb);
  float lU = lumOf(texture2D(uSourceTex, uv - vec2(0.0, tx.y)).rgb);
  float lD = lumOf(texture2D(uSourceTex, uv + vec2(0.0, tx.y)).rgb);

  float lW1 = lumOf(texture2D(uSourceTex, uv + vec2(txWide.x, txWide.y)).rgb);
  float lW2 = lumOf(texture2D(uSourceTex, uv - vec2(txWide.x, txWide.y)).rgb);
  float lW3 = lumOf(texture2D(uSourceTex, uv + vec2(-txWide.x, txWide.y)).rgb);
  float lW4 = lumOf(texture2D(uSourceTex, uv + vec2(txWide.x, -txWide.y)).rgb);
  float localMean = (lW1 + lW2 + lW3 + lW4) * 0.25;
  float fineMean = (lL + lR + lU + lD) * 0.25;

  float edge = clamp(length(vec2(lR - lL, lD - lU)) * 2.8, 0.0, 1.0);
  float detail = clamp((lC - fineMean) * 2.2 + (fineMean - localMean) * 0.9, -0.45, 0.78);

  // Specular catchlight boost for living, expressive eyes
  float peak = lC - localMean;
  float glint = smoothstep(0.50, 0.90, lC) * smoothstep(0.12, 0.40, peak);
  float sparkle = clamp((glint * 1.4 + max(0.0, lC - 0.90) * 4.5) * (0.6 + uEyeBoost * 0.65), 0.0, 1.35);

  // Softly boost eye band detail
  float eb = (uv.y - 0.42) / 0.26;
  float eyeBand = exp(-(eb * eb));
  float lum = clamp(lC + detail * uSharpness * (0.5 + eyeBand * uEyeBoost * 0.45), 0.0, 1.2);
  lum = pow(max(0.0001, clamp(lum, 0.0, 1.0)), uGamma);
  lum = clamp((lum - 0.5) * uContrast + 0.5, 0.0, 1.0);
  float edgeLift = edge * (0.14 + uSharpness * 0.22 + eyeBand * uEyeBoost * 0.18);
  float finalLum = clamp(lum + edgeLift * (1.0 - lum * 0.6) + sparkle * uEyeBoost * 0.25, 0.0, 1.0);

  if (finalLum * mask < uThreshold && sparkle < 0.2) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    gl_PointSize = 0.0;
    vAlpha = 0.0;
    vColor = vec3(0.0);
    vCoreSharp = 0.5;
    vSparkle = 0.0;
    vScanGlow = 0.0;
    vDepthNorm = 0.5;
    vLum = 0.0;
    vSeed = 0.0;
    return;
  }

  // Sculptural 3D Z-relief from blurred luminance + subtle facial dome curvature
  vec2 dc = (uv - 0.5) * 1.9;
  float dome = max(0.0, 1.0 - dot(dc, dc) * 0.55);
  float depthZ = ((localMean * 0.55 + fineMean * 0.25 + dome * 0.30 + sparkle * 0.12) - 0.35) * 0.55;

  vec3 p = vec3(aGrid.x, aGrid.y, depthZ * uDepth * 1.15);

  // Seamless periodic multi-octave 3D wave field
  float freq = 3.4 * uWaveScale;
  float dist = length(vec2(p.x * 1.15, p.y * (uIsWide > 0.5 ? 1.85 : 1.05)));
  float waveA = sin(p.x * freq * 1.25 + uTheta) * cos(p.y * freq * 0.9 - uTheta);
  float waveB = sin(dist * freq * 1.45 - uTheta * 2.0 + seed * 0.4) * 0.55;
  float waveC = cos((p.x + p.y * 0.7) * freq * 0.8 + uTheta) * 0.38;
  float wave = (waveA * 0.52 + waveB * 0.34 + waveC * 0.28);

  float driftAmp = uParticleDrift * 0.011;
  float driftPhase = seed * TAU;
  p.x += sin(uTheta + driftPhase + p.y * 3.0) * driftAmp + waveB * uWaveIntensity * 0.013;
  p.y += cos(uTheta * 2.0 + driftPhase * 1.3 + p.x * 2.5) * driftAmp * 0.85 + waveA * uWaveIntensity * 0.011;
  p.z += wave * uWaveIntensity * 0.20;

  float twinkle = 0.89 + 0.11 * sin(uTheta * 2.0 + seed * TAU * 3.0);
  float shimmer = 0.93 + 0.07 * sin(uTheta + dist * 6.0 - seed * 5.0);

  // Reveal envelope
  float reveal = 1.0;
  float revealBurst = 0.0;
  if (uRevealMode < 0.5) {
    float prog = smoothstep(0.0, 0.25, uPhase);
    float fadeOut = 1.0 - smoothstep(0.90, 1.0, uPhase);
    float dNorm = clamp(dist / 1.15, 0.0, 1.0);
    float edgePos = prog * 1.35 - 0.15 + (seed - 0.5) * 0.14;
    reveal = smoothstep(dNorm - 0.22, dNorm + 0.04, edgePos) * fadeOut;
    float wf = (dNorm - edgePos + 0.06) / 0.11;
    revealBurst = exp(-(wf * wf)) * (1.0 - smoothstep(0.22, 0.34, uPhase)) * prog;
  } else if (uRevealMode < 1.5) {
    float prog = smoothstep(0.0, 0.30, uPhase);
    float fadeOut = 1.0 - smoothstep(0.90, 1.0, uPhase);
    float yNorm = 1.0 - (p.y * 0.5 + 0.5);
    float sweep = prog * 1.28 - 0.12;
    reveal = smoothstep(yNorm - 0.12, yNorm + 0.02, sweep) * fadeOut;
    float sb = (yNorm - sweep + 0.02) / 0.06;
    revealBurst = exp(-(sb * sb)) * (1.0 - smoothstep(0.28, 0.38, uPhase));
  } else if (uRevealMode < 2.5) {
    float prog = sin(uPhase * PI);
    float env = pow(max(0.0001, clamp(prog * 1.35, 0.0, 1.0)), 0.72);
    reveal = smoothstep(dist * 0.75 - 0.25, dist * 0.75 + 0.08, env * 1.15) * env;
    float rb = (dist - env * 0.85) / 0.14;
    revealBurst = exp(-(rb * rb)) * 0.35;
  } else if (uRevealMode < 3.5) {
    reveal = smoothstep(0.0, 0.20, uPhase) * (1.0 - smoothstep(0.88, 1.0, uPhase));
  } else {
    reveal = 1.0;
  }

  float emergeOffset = (1.0 - reveal) * (0.24 + seed * 0.20);
  p.z -= emergeOffset * 0.42;

  // Digital biometric scanning line
  float scanGlow = 0.0;
  if (uScanEnabled > 0.5) {
    float sd = ((p.y + p.z * 0.18) - uScanY) / 0.024;
    float st = (p.y + p.z * 0.18 - uScanY - 0.07) / 0.085;
    float thinLine = exp(-(sd * sd));
    float softTrail = exp(-(st * st)) * 0.42;
    scanGlow = clamp((thinLine * 1.35 + softTrail) * uScanIntensity, 0.0, 1.6);
    p.z += thinLine * 0.045 * uScanIntensity;
  }

  // Subtle 3D rotation
  float rotY = sin(uTheta) * 0.17 * uRotation;
  float rotX = sin(uTheta * 2.0 + 0.6) * 0.075 * uRotation;
  float rotZ = cos(uTheta) * 0.02 * uRotation;
  float cz = cos(rotZ), sz = sin(rotZ);
  p.xy = mat2(cz, -sz, sz, cz) * p.xy;
  float cy = cos(rotY), sy = sin(rotY);
  vec3 py = p;
  p.x = py.x * cy + py.z * sy;
  p.z = -py.x * sy + py.z * cy;
  float cx = cos(rotX), sx = sin(rotX);
  vec3 px = p;
  p.y = px.y * cx - px.z * sx;
  p.z = px.y * sx + px.z * cx;

  // Cinematic zoom-in
  float zoomWave = 0.5 - 0.5 * cos(uTheta);
  float camDist = 2.65 / (1.0 + uZoomAmount * 0.34 * zoomWave);
  float zView = camDist - p.z;
  float fovScale = uFullFrame > 0.5 ? 2.74 : 2.38;
  vec2 proj = (p.xy * fovScale) / max(0.35, zView);
  gl_Position = vec4(proj.x / uAspect, proj.y, clamp(-p.z * 0.4 + 0.5, 0.0, 1.0), 1.0);

  float basePx = uStepNorm * uViewportH * uAspect * 1.18 * uDotSize;
  float persp = 2.45 / max(0.55, zView);
  float lumSize = 0.34 + 0.90 * pow(max(0.0001, finalLum), 0.72);
  float glintSize = 1.0 + sparkle * 0.36 + scanGlow * 0.28 + revealBurst * 0.30;
  float ptSize = basePx * persp * lumSize * glintSize * (uGlyphMode > 0.5 ? 1.48 : 1.0);
  gl_PointSize = clamp(ptSize, 1.15, 34.0 * (uViewportH / 960.0));

  vec3 rampCol = mix(uToneShadow, uToneMid, smoothstep(0.08, 0.58, finalLum));
  rampCol = mix(rampCol, uToneHigh, smoothstep(0.55, 0.96, finalLum));
  vec3 photoCol = mix(vec3(lumOf(cCenter)), cCenter, 0.78);
  photoCol = mix(photoCol * 1.12, uToneHigh, smoothstep(0.75, 1.0, finalLum) * 0.45);
  vec3 finalCol = mix(rampCol, photoCol, uUseSourceColor);

  float depthShade = clamp(0.68 + (p.z + 0.22) * 0.85, 0.42, 1.25);
  float energy = (0.28 + 0.96 * pow(max(0.0001, finalLum), 0.82)) * uBrightness * depthShade * twinkle * shimmer;
  energy += sparkle * 0.54 * uBrightness + edge * 0.14 * uBrightness + scanGlow * 0.82 + revealBurst * 0.75;

  vColor = finalCol * energy + vec3(0.85, 0.94, 1.0) * scanGlow * 0.36;
  vAlpha = clamp(mask * reveal * smoothstep(0.015, 0.22, finalLum + sparkle * 0.4 + scanGlow * 0.25), 0.0, 1.0);
  vCoreSharp = clamp(0.55 + finalLum * 0.35 + sparkle * 0.25, 0.45, 1.1);
  vSparkle = sparkle;
  vScanGlow = scanGlow;
  vDepthNorm = clamp(p.z * 0.8 + 0.5, 0.0, 1.0);
  vLum = finalLum;
  vSeed = seed;
}
`;

// Ambient floating dust/bokeh particles (seamless 3D orbital drift)
const DUST_VS = `
precision highp float;
attribute vec4 aSeed; // x, y, z, sizeSeed

uniform float uTheta;
uniform float uAspect;
uniform float uViewportH;
uniform float uDrift;
uniform float uZoomAmount;
uniform vec3 uDustColor;

varying float vAlpha;
varying vec3 vCol;

const float TAU = 6.28318530718;

void main() {
  float s = aSeed.w;
  float angle = uTheta + s * TAU;
  vec3 p = aSeed.xyz;
  p.x += sin(angle) * (0.06 + s * 0.06) * (0.4 + uDrift * 0.9);
  p.y += cos(uTheta + s * TAU * 2.0) * (0.08 + s * 0.07) * (0.4 + uDrift * 0.9);
  p.z += sin(uTheta * 2.0 + s * 9.0) * 0.14;

  float zoomWave = 0.5 - 0.5 * cos(uTheta);
  float camDist = 2.65 / (1.0 + uZoomAmount * 0.28 * zoomWave);
  float zView = camDist - p.z;
  vec2 proj = (p.xy * 2.38) / max(0.4, zView);

  gl_Position = vec4(proj.x / uAspect, proj.y, 0.5, 1.0);
  float basePx = (2.0 + s * 7.5) * (uViewportH / 960.0);
  gl_PointSize = clamp(basePx * (2.2 / max(0.7, zView)), 1.2, 22.0);

  float pulse = 0.45 + 0.55 * sin(uTheta * 2.0 + s * TAU * 4.0);
  vAlpha = (0.08 + s * 0.18) * pulse * (0.25 + uDrift * 0.85);
  vCol = uDustColor;
}
`;

const DUST_FS = `
precision highp float;
varying float vAlpha;
varying vec3 vCol;
void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv) * 2.0;
  if (d > 1.0) discard;
  float glow = exp(-d * d * 3.6) * (1.0 - smoothstep(0.65, 1.0, d));
  gl_FragColor = vec4(vCol * glow * vAlpha, glow * vAlpha);
}
`;

// Fullscreen quad vertex shader
const QUAD_VS = `
precision highp float;
attribute vec2 aQuad;
varying vec2 vUv;
void main() {
  vUv = aQuad * 0.5 + 0.5;
  gl_Position = vec4(aQuad, 0.0, 1.0);
}
`;

// Soft additive biometric scanline beam pass
const SCAN_FS = `
precision highp float;
varying vec2 vUv;
uniform float uScanY;          // [-1.15..1.15] in NDC Y
uniform float uScanIntensity;
uniform vec3 uScanColor;
uniform float uAspect;

void main() {
  float ndcY = vUv.y * 2.0 - 1.0;
  float ndcX = (vUv.x * 2.0 - 1.0);
  float dy = ndcY - uScanY;
  // Horizontal vignette falloff so beam feels cinematic and volumetric
  float hMask = exp(-ndcX * ndcX * 1.45);
  float cDy = dy / 0.0045;
  float aDy = dy / 0.036;
  float coreLine = exp(-(cDy * cDy)) * 0.58;
  float aura = exp(-(aDy * aDy)) * 0.18;
  float trail = smoothstep(0.0, 0.16, dy) * exp(-max(0.0, dy) * 12.0) * 0.12;
  float beam = (coreLine + aura + trail) * hMask * uScanIntensity;
  gl_FragColor = vec4(uScanColor * beam, beam);
}
`;

// Bright-pass extract for bloom
const BRIGHT_FS = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uThreshold;

void main() {
  vec3 c = texture2D(uTex, vUv).rgb;
  float l = max(c.r, max(c.g, c.b));
  float soft = clamp((l - uThreshold) / max(0.08, 1.0 - uThreshold), 0.0, 1.5);
  gl_FragColor = vec4(c * soft * soft * 1.35, 1.0);
}
`;

// Separable 9-tap Gaussian blur
const BLUR_FS = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir; // (1/w, 0) or (0, 1/h)

void main() {
  vec3 sum = texture2D(uTex, vUv).rgb * 0.227027;
  sum += texture2D(uTex, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  sum += texture2D(uTex, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  sum += texture2D(uTex, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  sum += texture2D(uTex, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(sum, 1.0);
}
`;

// Final ACES Filmic Composite + Dual Bloom + Chromatic Lens Fringe + Vignette + Film Grain
const COMPOSITE_FS = `
precision highp float;
varying vec2 vUv;

uniform sampler2D uScene;
uniform sampler2D uBloomTight;
uniform sampler2D uBloomWide;

uniform vec3 uBgCenter;
uniform vec3 uBgEdge;
uniform vec3 uBloomTint;
uniform float uGlow;
uniform float uVignette;
uniform float uGrain;
uniform float uChromatic;
uniform float uTimeSeed;

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

float rand(vec2 co) {
  return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 centered = vUv - 0.5;
  float r = length(centered * vec2(1.0, 1.05));

  // Rich radial background (pure obsidian black when pure-black selected)
  float bgMix = smoothstep(0.0, 0.85, r);
  vec3 bg = mix(uBgCenter, uBgEdge, bgMix);

  // Subtle chromatic lens fringe near frame corners
  vec2 caOffset = centered * r * r * uChromatic * 0.011;
  vec3 sceneCol;
  sceneCol.r = texture2D(uScene, vUv + caOffset).r;
  sceneCol.g = texture2D(uScene, vUv).g;
  sceneCol.b = texture2D(uScene, vUv - caOffset).b;

  vec3 bloom1 = texture2D(uBloomTight, vUv).rgb;
  vec3 bloom2 = texture2D(uBloomWide, vUv).rgb;
  vec3 bloom = (bloom1 * 0.62 + bloom2 * 0.92) * uBloomTint * uGlow;

  vec3 combined = bg + sceneCol * 1.12 + bloom;

  // Cinematic ACES Filmic roll-off keeps highlights glowing crisp without chalky clipping
  vec3 mapped = acesToneMap(combined * 1.18);

  // Subtle elliptical lens vignette
  float vig = 1.0 - smoothstep(0.32, 0.98, r) * (uVignette * 0.72);
  mapped *= clamp(vig, 0.18, 1.0);

  // Ultra-fine animated film grain prevents MP4 dark-shadow banding
  float grainVal = (rand(vUv * 820.0 + vec2(uTimeSeed * 17.3, uTimeSeed * 29.7)) - 0.5);
  mapped += grainVal * (uGrain * 0.032);

  gl_FragColor = vec4(clamp(mapped, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// RENDERER CLASS
// ---------------------------------------------------------------------------

export class DotMatrixRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false, // post-processing handles smooth AA cleanly
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true, // required for reliable VideoFrame/captureStream reads
    });
    if (!gl) {
      throw new Error('WebGL is not supported on this device or browser.');
    }
    this.gl = gl;

    // Compile shader programs
    this.dotProg = createProgram(gl, DOT_VS, DOT_FS);
    this.videoDotProg = createProgram(gl, VIDEO_DOT_VS, DOT_FS);
    this.dustProg = createProgram(gl, DUST_VS, DUST_FS);
    this.scanProg = createProgram(gl, QUAD_VS, SCAN_FS);
    this.brightProg = createProgram(gl, QUAD_VS, BRIGHT_FS);
    this.blurProg = createProgram(gl, QUAD_VS, BLUR_FS);
    this.compProg = createProgram(gl, QUAD_VS, COMPOSITE_FS);

    // Cache uniform/attrib locations
    this.dotLoc = this._collectLocations(this.dotProg, [
      'uTheta', 'uPhase', 'uAspect', 'uViewportH', 'uStepNorm',
      'uDotSize', 'uBrightness', 'uDepth', 'uWaveIntensity', 'uWaveScale',
      'uRotation', 'uZoomAmount', 'uParticleDrift', 'uRevealMode',
      'uScanEnabled', 'uScanY', 'uScanIntensity', 'uIsWide',
      'uToneShadow', 'uToneMid', 'uToneHigh', 'uUseSourceColor',
      'uGlyphMode', 'uGlyphCount', 'uCharPhase', 'uGlyphTex',
    ], ['aPos', 'aMeta', 'aColor', 'aExtra']);

    this.videoDotLoc = this._collectLocations(this.videoDotProg, [
      'uSourceTex', 'uTexel', 'uUvScale', 'uUvOffset', 'uFlipX', 'uFullFrame',
      'uEdgeFade', 'uContrast', 'uGamma', 'uSharpness', 'uEyeBoost',
      'uThreshold', 'uIsWide',
      'uTheta', 'uPhase', 'uAspect', 'uViewportH', 'uStepNorm',
      'uDotSize', 'uBrightness', 'uDepth', 'uWaveIntensity', 'uWaveScale',
      'uRotation', 'uZoomAmount', 'uParticleDrift', 'uRevealMode',
      'uScanEnabled', 'uScanY', 'uScanIntensity',
      'uToneShadow', 'uToneMid', 'uToneHigh', 'uUseSourceColor',
      'uGlyphMode', 'uGlyphCount', 'uCharPhase', 'uGlyphTex',
    ], ['aGrid', 'aSeed']);

    this.dustLoc = this._collectLocations(this.dustProg, [
      'uTheta', 'uAspect', 'uViewportH', 'uDrift', 'uZoomAmount', 'uDustColor',
    ], ['aSeed']);

    this.scanLoc = this._collectLocations(this.scanProg, [
      'uScanY', 'uScanIntensity', 'uScanColor', 'uAspect',
    ], ['aQuad']);

    this.brightLoc = this._collectLocations(this.brightProg, ['uTex', 'uThreshold'], ['aQuad']);
    this.blurLoc = this._collectLocations(this.blurProg, ['uTex', 'uDir'], ['aQuad']);
    this.compLoc = this._collectLocations(this.compProg, [
      'uScene', 'uBloomTight', 'uBloomWide',
      'uBgCenter', 'uBgEdge', 'uBloomTint',
      'uGlow', 'uVignette', 'uGrain', 'uChromatic', 'uTimeSeed',
    ], ['aQuad']);

    // Dot GPU buffers (image point cloud)
    this.posBuf = gl.createBuffer();
    this.metaBuf = gl.createBuffer();
    this.colBuf = gl.createBuffer();
    this.extraBuf = gl.createBuffer();
    this.dotCount = 0;
    this.stepNorm = 0.0065;
    this.isWideImage = false;

    // Video GPU buffers & live texture
    this.sourceMode = 'image';
    this.videoGridBuf = gl.createBuffer();
    this.videoSeedBuf = gl.createBuffer();
    this.videoGridCount = 0;
    this.videoGridKey = '';
    this.videoTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.videoReady = false;

    // Glyph texture atlas for Numbers / Special Characters mode
    this.glyphTex = gl.createTexture();
    this.glyphCount = 0;
    this.glyphKey = '';
    this.setGlyphCharset('0123456789@#$%&*+');

    // Fullscreen quad buffer
    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // Ambient floating dust/bokeh particles
    this.dustCount = 240;
    this.dustBuf = gl.createBuffer();
    const dustData = new Float32Array(this.dustCount * 4);
    for (let i = 0; i < this.dustCount; i++) {
      // Deterministic pseudo-random distribution
      const s1 = Math.sin(i * 12.9898 + 1.2) * 43758.5453;
      const s2 = Math.sin(i * 78.233 + 3.7) * 43758.5453;
      const s3 = Math.sin(i * 39.425 + 8.1) * 43758.5453;
      const s4 = Math.sin(i * 93.989 + 5.5) * 43758.5453;
      const rx = s1 - Math.floor(s1);
      const ry = s2 - Math.floor(s2);
      const rz = s3 - Math.floor(s3);
      const rs = s4 - Math.floor(s4);
      dustData[i * 4] = (rx - 0.5) * 1.45;
      dustData[i * 4 + 1] = (ry - 0.5) * 2.25;
      dustData[i * 4 + 2] = (rz - 0.5) * 1.3;
      dustData[i * 4 + 3] = rs;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dustBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dustData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // Post-processing FBOs
    this.fbos = null;
    this.fboW = 0;
    this.fboH = 0;
    this.resize(canvas.width || 540, canvas.height || 960);
  }

  _collectLocations(prog, uniforms, attribs) {
    const gl = this.gl;
    const u = {};
    const a = {};
    for (const name of uniforms) u[name] = gl.getUniformLocation(prog, name);
    for (const name of attribs) a[name] = gl.getAttribLocation(prog, name);
    return { u, a };
  }

  setGlyphCharset(chars) {
    const list = Array.from((chars || '0123456789').trim() || '0123456789').slice(0, 32);
    const key = list.join('');
    if (this.glyphKey === key && this.glyphCount > 0) return;
    this.glyphKey = key;
    this.glyphCount = list.length;

    const cell = 64;
    const c = document.createElement('canvas');
    c.width = cell * list.length;
    c.height = cell;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 44px "JetBrains Mono", Consolas, "Courier New", monospace';
    ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
    ctx.shadowBlur = 5;

    for (let i = 0; i < list.length; i++) {
      ctx.fillText(list[i], (i + 0.5) * cell, cell * 0.52);
    }

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  setSourceMode(mode) {
    this.sourceMode = mode === 'video' ? 'video' : 'image';
  }

  buildVideoGrid(density = 185, pattern = 'hex') {
    const cols = Math.max(70, Math.min(260, Math.round(density)));
    const key = `${cols}|${pattern}`;
    if (this.videoGridKey === key && this.videoGridCount > 0) return this.videoGridCount;
    this.videoGridKey = key;

    const rowsNorm = 1 / ASPECT; // 16/9
    const stepU = 1 / cols;
    let stepV = stepU / rowsNorm;
    if (pattern === 'hex') stepV *= 0.8660254;
    else if (pattern === 'scanline') stepV *= 1.48;
    else if (pattern === 'organic') stepV *= 0.92;

    this.stepNorm = stepU;
    const rows = Math.ceil(1 / stepV) + 1;
    const maxPts = (cols + 2) * (rows + 2);
    const gridBuf = new Float32Array(maxPts * 4);
    const seedBuf = new Float32Array(maxPts);

    const hash2 = (ix, iy, seed) => {
      let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
      n = (n ^ (n >>> 13)) >>> 0;
      n = Math.imul(n, 1274126177) >>> 0;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };

    let count = 0;
    for (let ri = 0; ri < rows; ri++) {
      const stagger = (pattern === 'hex' && (ri & 1)) ? 0.5 * stepU : 0;
      for (let ci = 0; ci < cols; ci++) {
        let u = (ci + 0.5) * stepU + stagger;
        let v = (ri + 0.5) * stepV;
        if (pattern === 'organic') {
          u += (hash2(ci, ri, 11) - 0.5) * stepU * 0.72;
          v += (hash2(ci, ri, 29) - 0.5) * stepV * 0.72;
        } else if (pattern === 'scanline') {
          u += (hash2(ci, ri, 5) - 0.5) * stepU * 0.14;
        }
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;

        const wx = (u - 0.5) * 2.0 * ASPECT;
        const wy = (0.5 - v) * 2.0;
        const g4 = count * 4;
        gridBuf[g4] = wx;
        gridBuf[g4 + 1] = wy;
        gridBuf[g4 + 2] = u;
        gridBuf[g4 + 3] = v;
        seedBuf[count] = hash2(ci, ri, 97);
        count++;
      }
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.videoGridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, gridBuf.subarray(0, count * 4), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.videoSeedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seedBuf.subarray(0, count), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.videoGridCount = count;
    return count;
  }

  updateVideoTexture(video) {
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
    const gl = this.gl;
    this.videoWidth = video.videoWidth;
    this.videoHeight = video.videoHeight;
    this.isWideImage = (this.videoWidth / this.videoHeight) > 1.3;
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.videoReady = true;
    return true;
  }

  _computeVideoUvTransform(framing = {}) {
    const vw = this.videoWidth || 480;
    const vh = this.videoHeight || 848;
    const vidAspect = vw / vh;
    const mode = framing.fitMode || 'auto';
    let wNorm, hNorm;

    if (mode === 'cover') {
      if (vidAspect > ASPECT) {
        hNorm = 1.0;
        wNorm = vidAspect / ASPECT;
      } else {
        wNorm = 1.0;
        hNorm = ASPECT / vidAspect;
      }
    } else if (mode === 'contain') {
      if (vidAspect > ASPECT) {
        wNorm = 0.96;
        hNorm = (0.96 * ASPECT) / vidAspect;
      } else {
        hNorm = 0.94;
        wNorm = (0.94 * vidAspect) / ASPECT;
      }
    } else {
      if (vidAspect > 1.35) {
        wNorm = 1.04;
        hNorm = (1.04 * ASPECT) / vidAspect;
      } else if (vidAspect > 0.95) {
        hNorm = 0.68;
        wNorm = (0.68 * vidAspect) / ASPECT;
      } else if (vidAspect > ASPECT) {
        hNorm = 1.0;
        wNorm = vidAspect / ASPECT;
      } else {
        wNorm = 1.0;
        hNorm = ASPECT / vidAspect;
      }
    }

    const z = Math.max(0.45, Math.min(3.2, framing.zoom ?? 1.0));
    wNorm *= z;
    hNorm *= z;
    return {
      uvScale: [1 / wNorm, 1 / hNorm],
      uvOffset: [((framing.panX ?? 0) * 0.5) / wNorm, ((framing.panY ?? 0) * 0.5) / hNorm],
    };
  }

  uploadPointCloud(cloud) {
    const gl = this.gl;
    this.dotCount = cloud.count;
    this.stepNorm = cloud.stepNorm;
    this.isWideImage = !!cloud.isWideImage;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.positions, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.meta, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.colors, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.extraBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.extra, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  resize(width, height) {
    const w = Math.max(16, Math.round(width));
    const h = Math.max(16, Math.round(height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (!this.fbos || this.fboW !== w || this.fboH !== h) {
      this._disposeFBOs();
      const gl = this.gl;
      this.fboW = w;
      this.fboH = h;
      this.fbos = {
        scene: createFBO(gl, w, h),
        tightA: createFBO(gl, w * 0.5, h * 0.5),
        tightB: createFBO(gl, w * 0.5, h * 0.5),
        wideA: createFBO(gl, w * 0.25, h * 0.25),
        wideB: createFBO(gl, w * 0.25, h * 0.25),
      };
    }
  }

  _disposeFBOs() {
    if (!this.fbos) return;
    const gl = this.gl;
    for (const k of Object.keys(this.fbos)) {
      gl.deleteFramebuffer(this.fbos[k].fbo);
      gl.deleteTexture(this.fbos[k].tex);
    }
    this.fbos = null;
  }

  _revealIndex(mode) {
    switch (mode) {
      case 'eyes-out': return 0;
      case 'scan-down': return 1;
      case 'center-pulse': return 2;
      case 'fade-in': return 3;
      case 'loop-pure': return 4;
      default: return 0;
    }
  }

  _resolveBackground(settings) {
    if (settings.bgStyle === 'custom') {
      const base = hexToRgb(settings.bgColor || '#000000');
      const center = base.map((c) => Math.min(1, c * 1.45 + 0.012));
      const edge = base.map((c) => c * 0.48);
      return { center, edge };
    }
    const preset = BACKGROUND_PRESETS.find((b) => b.id === settings.bgStyle) || BACKGROUND_PRESETS[0];
    return {
      center: hexToRgb(preset.center || '#050506'),
      edge: hexToRgb(preset.edge || '#000000'),
    };
  }

  /**
   * Renders a single deterministic frame at loop phase [0..1).
   */
  render(phase, settings, seedTime = 0, framing = null) {
    const gl = this.gl;
    const w = this.fboW;
    const h = this.fboH;
    const aspect = w / h || ASPECT;

    const pNorm = ((phase % 1) + 1) % 1;
    const theta = pNorm * Math.PI * 2;

    const palette = TONE_PALETTES[settings.tone] || TONE_PALETTES['warm-white'];
    const bg = this._resolveBackground(settings);

    // Smooth periodic scanline Y crossing top -> bottom (sweeps cleanly twice or once per loop)
    const scanPhase = (pNorm * 1.0) % 1;
    const scanY = 1.25 - scanPhase * 2.5;
    const scanEnabled = settings.scanEnabled ? 1.0 : 0.0;
    const scanFade = Math.sin(scanPhase * Math.PI); // softly fades off frame ends
    const effectiveScan = (settings.scanIntensity ?? 0.65) * Math.min(1, scanFade * 2.2);

    // ---- PASS 1: Render glowing dot-matrix + ambient bokeh + scan beam into scene FBO ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.scene.fbo);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // clean additive light accumulation!

    // Ambient floating dust particles (subtle background glow)
    if ((settings.particleDrift ?? 0.45) > 0.02) {
      gl.useProgram(this.dustProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dustBuf);
      gl.enableVertexAttribArray(this.dustLoc.a.aSeed);
      gl.vertexAttribPointer(this.dustLoc.a.aSeed, 4, gl.FLOAT, false, 0, 0);

      gl.uniform1f(this.dustLoc.u.uTheta, theta);
      gl.uniform1f(this.dustLoc.u.uAspect, aspect);
      gl.uniform1f(this.dustLoc.u.uViewportH, h);
      gl.uniform1f(this.dustLoc.u.uDrift, settings.particleDrift ?? 0.45);
      gl.uniform1f(this.dustLoc.u.uZoomAmount, settings.zoomAmount ?? 0.48);
      gl.uniform3fv(this.dustLoc.u.uDustColor, palette.mid);
      gl.drawArrays(gl.POINTS, 0, this.dustCount);
      gl.disableVertexAttribArray(this.dustLoc.a.aSeed);
    }

    const glyphModeFlag = (settings.glyphMode && settings.glyphMode !== 'dots') ? 1.0 : 0.0;
    const charPhase = settings.charAnimate !== false ? Math.floor(pNorm * 16.0) : 0.0;

    // Main dot-matrix face point cloud (live video OR static portrait)
    if (this.sourceMode === 'video' && this.videoReady && this.videoGridCount > 0) {
      gl.useProgram(this.videoDotProg);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.videoGridBuf);
      gl.enableVertexAttribArray(this.videoDotLoc.a.aGrid);
      gl.vertexAttribPointer(this.videoDotLoc.a.aGrid, 4, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.videoSeedBuf);
      gl.enableVertexAttribArray(this.videoDotLoc.a.aSeed);
      gl.vertexAttribPointer(this.videoDotLoc.a.aSeed, 1, gl.FLOAT, false, 0, 0);

      const u = this.videoDotLoc.u;
      const xf = this._computeVideoUvTransform(framing || {});
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.uniform1i(u.uSourceTex, 0);
      gl.uniform2f(u.uTexel, 1 / (this.videoWidth || 480), 1 / (this.videoHeight || 848));
      gl.uniform2fv(u.uUvScale, xf.uvScale);
      gl.uniform2fv(u.uUvOffset, xf.uvOffset);
      gl.uniform1f(u.uFlipX, framing?.flipX ? 1.0 : 0.0);
      gl.uniform1f(u.uFullFrame, (framing?.fitMode === 'cover' || framing?.fitMode === 'auto') ? 1.0 : 0.0);
      gl.uniform1f(u.uEdgeFade, settings.edgeFade ?? 0.42);
      gl.uniform1f(u.uContrast, settings.contrast ?? 1.32);
      gl.uniform1f(u.uGamma, settings.gamma ?? 0.92);
      gl.uniform1f(u.uSharpness, settings.featureSharpness ?? 0.65);
      gl.uniform1f(u.uEyeBoost, settings.eyeBoost ?? 0.72);
      gl.uniform1f(u.uThreshold, settings.threshold ?? 0.045);
      gl.uniform1f(u.uIsWide, this.isWideImage ? 1.0 : 0.0);

      gl.uniform1f(u.uTheta, theta);
      gl.uniform1f(u.uPhase, pNorm);
      gl.uniform1f(u.uAspect, aspect);
      gl.uniform1f(u.uViewportH, h);
      gl.uniform1f(u.uStepNorm, this.stepNorm);
      gl.uniform1f(u.uDotSize, settings.dotSize ?? 1.05);
      gl.uniform1f(u.uBrightness, settings.brightness ?? 1.18);
      gl.uniform1f(u.uDepth, settings.depth ?? 0.58);
      gl.uniform1f(u.uWaveIntensity, settings.waveIntensity ?? 0.46);
      gl.uniform1f(u.uWaveScale, settings.waveScale ?? 1.15);
      gl.uniform1f(u.uRotation, settings.rotationAmount ?? 0.42);
      gl.uniform1f(u.uZoomAmount, settings.zoomAmount ?? 0.48);
      gl.uniform1f(u.uParticleDrift, settings.particleDrift ?? 0.45);
      gl.uniform1f(u.uRevealMode, this._revealIndex(settings.revealMode));
      gl.uniform1f(u.uScanEnabled, scanEnabled);
      gl.uniform1f(u.uScanY, scanY);
      gl.uniform1f(u.uScanIntensity, effectiveScan);

      gl.uniform3fv(u.uToneShadow, palette.shadow);
      gl.uniform3fv(u.uToneMid, palette.mid);
      gl.uniform3fv(u.uToneHigh, palette.highlight);
      gl.uniform1f(u.uUseSourceColor, palette.useSourceColor ? 1.0 : 0.0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
      gl.uniform1i(u.uGlyphTex, 1);
      gl.uniform1f(u.uGlyphMode, glyphModeFlag);
      gl.uniform1f(u.uGlyphCount, this.glyphCount);
      gl.uniform1f(u.uCharPhase, charPhase);

      gl.drawArrays(gl.POINTS, 0, this.videoGridCount);

      gl.disableVertexAttribArray(this.videoDotLoc.a.aGrid);
      gl.disableVertexAttribArray(this.videoDotLoc.a.aSeed);
    } else if (this.dotCount > 0) {
      gl.useProgram(this.dotProg);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.enableVertexAttribArray(this.dotLoc.a.aPos);
      gl.vertexAttribPointer(this.dotLoc.a.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
      gl.enableVertexAttribArray(this.dotLoc.a.aMeta);
      gl.vertexAttribPointer(this.dotLoc.a.aMeta, 4, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.colBuf);
      gl.enableVertexAttribArray(this.dotLoc.a.aColor);
      gl.vertexAttribPointer(this.dotLoc.a.aColor, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.extraBuf);
      gl.enableVertexAttribArray(this.dotLoc.a.aExtra);
      gl.vertexAttribPointer(this.dotLoc.a.aExtra, 3, gl.FLOAT, false, 0, 0);

      const u = this.dotLoc.u;
      gl.uniform1f(u.uTheta, theta);
      gl.uniform1f(u.uPhase, pNorm);
      gl.uniform1f(u.uAspect, aspect);
      gl.uniform1f(u.uViewportH, h);
      gl.uniform1f(u.uStepNorm, this.stepNorm);
      gl.uniform1f(u.uDotSize, settings.dotSize ?? 1.05);
      gl.uniform1f(u.uBrightness, settings.brightness ?? 1.18);
      gl.uniform1f(u.uDepth, settings.depth ?? 0.58);
      gl.uniform1f(u.uWaveIntensity, settings.waveIntensity ?? 0.46);
      gl.uniform1f(u.uWaveScale, settings.waveScale ?? 1.15);
      gl.uniform1f(u.uRotation, settings.rotationAmount ?? 0.42);
      gl.uniform1f(u.uZoomAmount, settings.zoomAmount ?? 0.48);
      gl.uniform1f(u.uParticleDrift, settings.particleDrift ?? 0.45);
      gl.uniform1f(u.uRevealMode, this._revealIndex(settings.revealMode));
      gl.uniform1f(u.uScanEnabled, scanEnabled);
      gl.uniform1f(u.uScanY, scanY);
      gl.uniform1f(u.uScanIntensity, effectiveScan);
      gl.uniform1f(u.uIsWide, this.isWideImage ? 1.0 : 0.0);

      gl.uniform3fv(u.uToneShadow, palette.shadow);
      gl.uniform3fv(u.uToneMid, palette.mid);
      gl.uniform3fv(u.uToneHigh, palette.highlight);
      gl.uniform1f(u.uUseSourceColor, palette.useSourceColor ? 1.0 : 0.0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.glyphTex);
      gl.uniform1i(u.uGlyphTex, 1);
      gl.uniform1f(u.uGlyphMode, glyphModeFlag);
      gl.uniform1f(u.uGlyphCount, this.glyphCount);
      gl.uniform1f(u.uCharPhase, charPhase);

      gl.drawArrays(gl.POINTS, 0, this.dotCount);

      gl.disableVertexAttribArray(this.dotLoc.a.aPos);
      gl.disableVertexAttribArray(this.dotLoc.a.aMeta);
      gl.disableVertexAttribArray(this.dotLoc.a.aColor);
      gl.disableVertexAttribArray(this.dotLoc.a.aExtra);
    }

    // Optional volumetric laser scanline beam
    if (scanEnabled > 0.5 && effectiveScan > 0.02) {
      gl.useProgram(this.scanProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.enableVertexAttribArray(this.scanLoc.a.aQuad);
      gl.vertexAttribPointer(this.scanLoc.a.aQuad, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(this.scanLoc.u.uScanY, scanY);
      gl.uniform1f(this.scanLoc.u.uScanIntensity, effectiveScan);
      gl.uniform3fv(this.scanLoc.u.uScanColor, palette.scanColor);
      gl.uniform1f(this.scanLoc.u.uAspect, aspect);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(this.scanLoc.a.aQuad);
    }

    gl.disable(gl.BLEND);

    // ---- PASS 2: Bright-pass extract into tightA ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos.tightA.fbo);
    gl.viewport(0, 0, this.fbos.tightA.width, this.fbos.tightA.height);
    gl.useProgram(this.brightProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(this.brightLoc.a.aQuad);
    gl.vertexAttribPointer(this.brightLoc.a.aQuad, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.scene.tex);
    gl.uniform1i(this.brightLoc.u.uTex, 0);
    gl.uniform1f(this.brightLoc.u.uThreshold, 0.22);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // ---- PASS 3: Separable Gaussian Blur (Tight glow) ----
    this._blurPass(this.fbos.tightA, this.fbos.tightB, 1.35);

    // ---- PASS 4: Downsample & wide Gaussian Blur (Atmospheric halo) ----
    this._blitBright(this.fbos.tightA, this.fbos.wideA, 0.06);
    this._blurPass(this.fbos.wideA, this.fbos.wideB, 2.2);
    this._blurPass(this.fbos.wideA, this.fbos.wideB, 1.5);

    // ---- PASS 5: Final ACES Filmic Composite to screen ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.compProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(this.compLoc.a.aQuad);
    gl.vertexAttribPointer(this.compLoc.a.aQuad, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.scene.tex);
    gl.uniform1i(this.compLoc.u.uScene, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.tightA.tex);
    gl.uniform1i(this.compLoc.u.uBloomTight, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fbos.wideA.tex);
    gl.uniform1i(this.compLoc.u.uBloomWide, 2);

    const cu = this.compLoc.u;
    gl.uniform3fv(cu.uBgCenter, bg.center);
    gl.uniform3fv(cu.uBgEdge, bg.edge);
    gl.uniform3fv(cu.uBloomTint, palette.bloomTint);
    gl.uniform1f(cu.uGlow, settings.glow ?? 0.88);
    gl.uniform1f(cu.uVignette, settings.vignette ?? 0.45);
    gl.uniform1f(cu.uGrain, settings.filmGrain ?? 0.18);
    gl.uniform1f(cu.uChromatic, settings.chromatic ?? 0.15);
    gl.uniform1f(cu.uTimeSeed, seedTime);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(this.compLoc.a.aQuad);
  }

  _blitBright(src, dst, threshold) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.width, dst.height);
    gl.useProgram(this.brightProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(this.brightLoc.a.aQuad);
    gl.vertexAttribPointer(this.brightLoc.a.aQuad, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(this.brightLoc.u.uTex, 0);
    gl.uniform1f(this.brightLoc.u.uThreshold, threshold);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  _blurPass(targetA, targetB, spread) {
    const gl = this.gl;
    gl.useProgram(this.blurProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(this.blurLoc.a.aQuad);
    gl.vertexAttribPointer(this.blurLoc.a.aQuad, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.blurLoc.u.uTex, 0);

    // Horizontal
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetB.fbo);
    gl.viewport(0, 0, targetB.width, targetB.height);
    gl.bindTexture(gl.TEXTURE_2D, targetA.tex);
    gl.uniform2f(this.blurLoc.u.uDir, spread / targetA.width, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Vertical
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetA.fbo);
    gl.viewport(0, 0, targetA.width, targetA.height);
    gl.bindTexture(gl.TEXTURE_2D, targetB.tex);
    gl.uniform2f(this.blurLoc.u.uDir, 0, spread / targetB.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    this._disposeFBOs();
    const gl = this.gl;
    gl.deleteBuffer(this.posBuf);
    gl.deleteBuffer(this.metaBuf);
    gl.deleteBuffer(this.colBuf);
    gl.deleteBuffer(this.extraBuf);
    gl.deleteBuffer(this.videoGridBuf);
    gl.deleteBuffer(this.videoSeedBuf);
    gl.deleteTexture(this.videoTex);
    gl.deleteTexture(this.glyphTex);
    gl.deleteBuffer(this.quadBuf);
    gl.deleteBuffer(this.dustBuf);
  }
}
