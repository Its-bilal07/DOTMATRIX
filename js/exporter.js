// High-quality 1080x1920 (9:16 vertical) MP4 video exporter.
// Uses WebCodecs VideoEncoder + zero-dependency MP4Muxer for deterministic, zero-drop H.264 MP4s.
// Automatically falls back to MediaRecorder if WebCodecs is unavailable.

import { MP4Muxer } from './mp4Muxer.js';

export const EXPORT_WIDTH = 1080;
export const EXPORT_HEIGHT = 1920;

const H264_CODEC_CANDIDATES = [
  'avc1.64002a', // High Profile Level 4.2 (1080p60)
  'avc1.640033', // High Profile Level 5.1
  'avc1.4d002a', // Main Profile Level 4.2
  'avc1.42e02a', // Constrained Baseline Level 4.2
  'avc1.420028', // Baseline Level 4.0
];

async function pickSupportedH264Config(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return null;
  }
  for (const codec of H264_CODEC_CANDIDATES) {
    try {
      const cfg = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'quality',
        avc: { format: 'avc' },
      };
      const support = await VideoEncoder.isConfigSupported(cfg);
      if (support.supported) {
        return support.config || cfg;
      }
      // Retry without latencyMode hint for browsers with stricter config checks
      const cfgBasic = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } };
      const support2 = await VideoEncoder.isConfigSupported(cfgBasic);
      if (support2.supported) {
        return support2.config || cfgBasic;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export async function exportCapability() {
  const cfg = await pickSupportedH264Config(EXPORT_WIDTH, EXPORT_HEIGHT, 60, 16_000_000);
  if (cfg) {
    return { mode: 'webcodecs-mp4', label: 'H.264 MP4 (WebCodecs)', codec: cfg.codec };
  }
  if (typeof MediaRecorder !== 'undefined') {
    if (MediaRecorder.isTypeSupported('video/mp4;codecs=avc1.42E01E') || MediaRecorder.isTypeSupported('video/mp4')) {
      return { mode: 'mediarecorder-mp4', label: 'MP4 (MediaRecorder)' };
    }
    return { mode: 'mediarecorder-webm', label: 'WebM Fallback (use Chrome/Edge for MP4)' };
  }
  return { mode: 'unsupported', label: 'Video export unsupported in this browser' };
}

function sleepFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function seekVideo(video, targetTimeSec) {
  return new Promise((resolve) => {
    const dur = video.duration || 1;
    const clamped = Math.max(0, Math.min(dur - 0.001, ((targetTimeSec % dur) + dur) % dur));
    if (Math.abs(video.currentTime - clamped) < 0.004 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      resolve();
    };
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = clamped;
    // Safety timeout in case a browser skips firing seeked for tiny deltas
    setTimeout(finish, 180);
  });
}

/**
 * Exports the animated dot-matrix portrait deterministically.
 * @param {object} opts
 * @param {import('./renderer.js').DotMatrixRenderer} opts.renderer
 * @param {object} opts.settings
 * @param {number} opts.fps (30 or 60)
 * @param {number} opts.durationSec (5..15)
 * @param {'high'|'ultra'|'standard'} opts.quality
 * @param {(info: {progress: number, frame: number, totalFrames: number, status: string}) => void} opts.onProgress
 * @param {AbortSignal} opts.signal
 * @returns {Promise<{ blob: Blob, filename: string, mime: string, ext: string, mode: string }>}
 */
export async function exportVideo({
  renderer,
  settings,
  framing = null,
  video = null,
  fps = 30,
  durationSec = 8,
  quality = 'high',
  onProgress,
  signal,
}) {
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const bitrateMap = {
    standard: fps === 60 ? 12_000_000 : 8_500_000,
    high: fps === 60 ? 18_000_000 : 14_000_000,
    ultra: fps === 60 ? 26_000_000 : 20_000_000,
  };
  const bitrate = bitrateMap[quality] || bitrateMap.high;

  const prevW = renderer.fboW;
  const prevH = renderer.fboH;
  const canvas = renderer.canvas;
  const gl = renderer.gl;

  // Save inline CSS display size so UI layout doesn't jump while rendering at 1080x1920
  const savedStyleW = canvas.style.width;
  const savedStyleH = canvas.style.height;
  const rect = canvas.getBoundingClientRect();
  canvas.style.width = `${rect.width}px`;
  canvas.style.height = `${rect.height}px`;

  const restore = () => {
    renderer.resize(prevW, prevH);
    canvas.style.width = savedStyleW;
    canvas.style.height = savedStyleH;
  };

  try {
    // Resize GPU target to exact 1080x1920 (9:16 vertical, zero watermark)
    renderer.resize(EXPORT_WIDTH, EXPORT_HEIGHT);

    const h264Config = await pickSupportedH264Config(EXPORT_WIDTH, EXPORT_HEIGHT, fps, bitrate);

    if (h264Config) {
      const muxer = new MP4Muxer({ width: EXPORT_WIDTH, height: EXPORT_HEIGHT, fps });
      let encoderError = null;

      const encoder = new VideoEncoder({
        output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        error: (err) => {
          encoderError = err;
        },
      });
      encoder.configure(h264Config);

      const frameDurationUs = Math.round(1_000_000 / fps);
      const keyframeEvery = fps; // 1 keyframe per second for silky Instagram/TikTok seeking

      const wasVideoPlaying = video ? !video.paused : false;
      if (video) video.pause();

      for (let i = 0; i < totalFrames; i++) {
        if (signal?.aborted) {
          try { encoder.close(); } catch { /* noop */ }
          throw new DOMException('Export cancelled', 'AbortError');
        }
        if (encoderError) throw encoderError;

        // Exact seamless loop phase: [0, 1)
        const phase = i / totalFrames;
        const seedTime = i / fps;
        if (video && renderer.sourceMode === 'video') {
          const vidDur = video.duration || durationSec;
          await seekVideo(video, (i / fps) % vidDur);
          renderer.updateVideoTexture(video);
        }
        renderer.render(phase, settings, seedTime, framing);
        gl.finish();

        const timestampUs = Math.round((i * 1_000_000) / fps);
        const frame = new VideoFrame(canvas, {
          timestamp: timestampUs,
          duration: frameDurationUs,
        });

        encoder.encode(frame, { keyFrame: i % keyframeEvery === 0 });
        frame.close();

        // Backpressure control so GPU encoder queue stays lean & smooth
        while (encoder.encodeQueueSize > 8) {
          if (signal?.aborted) {
            try { encoder.close(); } catch { /* noop */ }
            throw new DOMException('Export cancelled', 'AbortError');
          }
          await sleepFrame();
        }

        if (i % 2 === 0 || i === totalFrames - 1) {
          onProgress?.({
            progress: (i + 1) / totalFrames,
            frame: i + 1,
            totalFrames,
            status: `Encoding H.264 frame ${i + 1} / ${totalFrames}`,
          });
          // Yield to UI paint loop so progress bar updates butter-smooth
          await sleepFrame();
        }
      }

      onProgress?.({
        progress: 0.99,
        frame: totalFrames,
        totalFrames,
        status: 'Finalizing MP4 container…',
      });
      await encoder.flush();
      encoder.close();
      if (encoderError) throw encoderError;
      if (video && wasVideoPlaying) video.play().catch(() => {});

      const blob = muxer.finalize();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      return {
        blob,
        filename: `dot-matrix-reel-${fps}fps-${durationSec}s-${stamp}.mp4`,
        mime: 'video/mp4',
        ext: 'mp4',
        mode: 'webcodecs-mp4',
      };
    }

    // ---- Fallback: MediaRecorder real-time capture ----
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('Your browser does not support WebCodecs or MediaRecorder video export. Please use Chrome, Edge, or Safari.');
    }

    const mimeCandidates = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const isMp4 = mimeType.startsWith('video/mp4');
    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, {
      mimeType: mimeType || undefined,
      videoBitsPerSecond: bitrate,
    });

    const chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = (ev) => reject(ev.error || new Error('MediaRecorder error'));
    });

    recorder.start(100);
    const startMs = performance.now();
    const totalMs = durationSec * 1000;

    await new Promise((resolve, reject) => {
      const tick = () => {
        if (signal?.aborted) {
          recorder.stop();
          reject(new DOMException('Export cancelled', 'AbortError'));
          return;
        }
        const elapsed = performance.now() - startMs;
        const p = Math.min(1, elapsed / totalMs);
        if (video && renderer.sourceMode === 'video') {
          if (video.paused) video.play().catch(() => {});
          renderer.updateVideoTexture(video);
        }
        renderer.render(p % 1, settings, elapsed / 1000, framing);
        const frameEst = Math.min(totalFrames, Math.round(p * totalFrames));
        onProgress?.({
          progress: p,
          frame: frameEst,
          totalFrames,
          status: `Recording ${isMp4 ? 'MP4' : 'WebM'} ${Math.round(p * 100)}%`,
        });
        if (elapsed >= totalMs) {
          recorder.stop();
          resolve();
        } else {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });

    await donePromise;
    stream.getTracks().forEach((t) => t.stop());

    const ext = isMp4 ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mimeType || `video/${ext}` });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return {
      blob,
      filename: `dot-matrix-reel-${fps}fps-${durationSec}s-${stamp}.${ext}`,
      mime: blob.type,
      ext,
      mode: isMp4 ? 'mediarecorder-mp4' : 'mediarecorder-webm',
    };
  } finally {
    restore();
  }
}
