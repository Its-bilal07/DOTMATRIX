import { PRESETS, TONE_PALETTES, BACKGROUND_PRESETS } from './presets.js';
import { PortraitProcessor } from './imageProcessor.js';
import { DotMatrixRenderer } from './renderer.js';
import { exportVideo, exportCapability } from './exporter.js';

const SAMPLE_IMAGE_URL = './assets/sample-eyes.jpg';

const $ = (id) => document.getElementById(id);

const SLIDER_FORMATTERS = {
  density: (v) => `${Math.round(v)}`,
  dotSize: (v) => v.toFixed(2),
  threshold: (v) => v.toFixed(2),
  brightness: (v) => v.toFixed(2),
  contrast: (v) => v.toFixed(2),
  gamma: (v) => v.toFixed(2),
  featureSharpness: (v) => v.toFixed(2),
  eyeBoost: (v) => v.toFixed(2),
  glow: (v) => v.toFixed(2),
  edgeFade: (v) => v.toFixed(2),
  speed: (v) => `${v.toFixed(2)}×`,
  loopDuration: (v) => `${Math.round(v)}s`,
  waveIntensity: (v) => v.toFixed(2),
  waveScale: (v) => v.toFixed(2),
  depth: (v) => v.toFixed(2),
  rotationAmount: (v) => v.toFixed(2),
  zoomAmount: (v) => v.toFixed(2),
  particleDrift: (v) => v.toFixed(2),
  scanIntensity: (v) => v.toFixed(2),
  frameZoom: (v) => `${v.toFixed(2)}×`,
  panX: (v) => v.toFixed(2),
  panY: (v) => v.toFixed(2),
  vignette: (v) => v.toFixed(2),
  filmGrain: (v) => v.toFixed(2),
  chromatic: (v) => v.toFixed(2),
  exportDuration: (v) => `${Math.round(v)}s`,
};

// Keys requiring a point-cloud rebuild (all others update live at 60fps in GPU uniforms!)
const REBUILD_KEYS = new Set([
  'pattern', 'density', 'contrast', 'gamma',
  'featureSharpness', 'eyeBoost', 'edgeFade', 'threshold',
]);

class StudioApp {
  constructor() {
    this.canvas = $('glCanvas');
    this.processor = new PortraitProcessor();
    this.renderer = new DotMatrixRenderer(this.canvas);

    this.settings = { ...PRESETS[0].values, loopDuration: 8 };
    this.activePresetId = PRESETS[0].id;

    this.framing = {
      fitMode: 'auto',
      zoom: 1.0,
      panX: 0,
      panY: 0,
      flipX: false,
    };

    this.exportOpts = {
      fps: 30,
      durationSec: 8,
      quality: 'high',
    };

    this.currentImage = null;
    this.imageVersion = 0;
    this.playing = true;
    this.isExporting = false;
    this.exportAbort = null;
    this.lastExportUrl = null;

    this.phase = 0.06; // Begin mid-emergence so the reveal looks magnetic on load
    this.lastRafTs = performance.now();
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.seedTime = 0;
    this.rebuildTimer = null;
    this.toastTimer = null;
    this.scrubbing = false;

    this._buildDynamicSelectors();
    this._bindEvents();
    this._syncUI();
    this._resizePreview();
    this._checkExportCapability();
    this._loadImageUrl(SAMPLE_IMAGE_URL, true);
    this._loop(performance.now());
  }

  _buildDynamicSelectors() {
    // Viral presets
    const presetGrid = $('presetGrid');
    presetGrid.innerHTML = '';
    for (const p of PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-card';
      btn.dataset.preset = p.id;
      btn.innerHTML = `<div class="preset-name">${p.name}</div><div class="preset-tag">${p.tagline}</div>`;
      btn.addEventListener('click', () => this.applyPreset(p.id));
      presetGrid.appendChild(btn);
    }

    // Tone swatches
    const toneGrid = $('toneGrid');
    toneGrid.innerHTML = '';
    for (const [id, pal] of Object.entries(TONE_PALETTES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.dataset.tone = id;
      btn.innerHTML = `<span class="swatch-dot" style="background:${pal.swatch}"></span><span>${pal.label}</span>`;
      btn.addEventListener('click', () => {
        this.settings.tone = id;
        this.activePresetId = null;
        this._syncSelectionStates();
      });
      toneGrid.appendChild(btn);
    }

    // Background presets
    const bgGrid = $('bgGrid');
    bgGrid.innerHTML = '';
    for (const b of BACKGROUND_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bg-btn';
      btn.dataset.bg = b.id;
      const chipColor = b.id === 'custom'
        ? 'conic-gradient(#ff6b6b, #ffd93d, #6bcb77, #4d96ff, #ff6b6b)'
        : b.color;
      btn.innerHTML = `<span class="bg-chip" style="background:${chipColor}"></span><span>${b.label}</span>`;
      btn.addEventListener('click', () => {
        this.settings.bgStyle = b.id;
        $('customBgRow').hidden = b.id !== 'custom';
        this._syncSelectionStates();
      });
      bgGrid.appendChild(btn);
    }
  }

  _bindEvents() {
    // Tabs
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === target));
      });
    });

    // Upload Photo button & file input
    $('uploadBtn').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this._handleFile(file);
      e.target.value = '';
    });

    // Drag & Drop onto preview stage
    const dropZone = $('dropZone');
    ['dragenter', 'dragover'].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
      });
    });
    dropZone.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith('image/')) {
        this._handleFile(file);
      } else {
        this.showToast('Please drop an image file (JPG, PNG, WebP).');
      }
    });

    // Pattern segmented group
    this._bindSegGroup('patternGroup', (val) => {
      this.settings.pattern = val;
      this.activePresetId = null;
      this._syncSelectionStates();
      this._scheduleRebuild(10);
    });

    // Framing fit mode group
    this._bindSegGroup('fitModeGroup', (val) => {
      this.framing.fitMode = val;
      this._scheduleRebuild(10);
    });

    // Custom background color picker
    $('bgColorInput').addEventListener('input', (e) => {
      this.settings.bgColor = e.target.value;
    });

    // Reveal mode select
    $('revealMode').addEventListener('change', (e) => {
      this.settings.revealMode = e.target.value;
      this.phase = 0;
    });

    // Switches
    $('scanEnabled').addEventListener('change', (e) => {
      this.settings.scanEnabled = e.target.checked;
    });
    $('flipX').addEventListener('change', (e) => {
      this.framing.flipX = e.target.checked;
      this._scheduleRebuild(10);
    });

    // Sliders mapped directly to settings
    const settingsSliders = [
      'density', 'dotSize', 'threshold', 'brightness', 'contrast', 'gamma',
      'featureSharpness', 'eyeBoost', 'glow', 'edgeFade', 'speed', 'loopDuration',
      'waveIntensity', 'waveScale', 'depth', 'rotationAmount', 'zoomAmount',
      'particleDrift', 'scanIntensity', 'vignette', 'filmGrain', 'chromatic',
    ];
    for (const key of settingsSliders) {
      const el = $(key);
      if (!el) continue;
      el.addEventListener('input', () => {
        const val = parseFloat(el.value);
        this.settings[key] = val;
        if (key === 'loopDuration') {
          this.exportOpts.durationSec = Math.round(val);
          $('exportDuration').value = this.exportOpts.durationSec;
          this._updateValLabel('exportDuration', this.exportOpts.durationSec);
          this._updateExportEstimate();
        }
        this._updateValLabel(key, val);
        if (REBUILD_KEYS.has(key)) {
          this._scheduleRebuild(35);
        }
      });
    }

    // Framing sliders
    $('frameZoom').addEventListener('input', (e) => {
      this.framing.zoom = parseFloat(e.target.value);
      this._updateValLabel('frameZoom', this.framing.zoom);
      this._scheduleRebuild(25);
    });
    $('panX').addEventListener('input', (e) => {
      this.framing.panX = parseFloat(e.target.value);
      this._updateValLabel('panX', this.framing.panX);
      this._scheduleRebuild(25);
    });
    $('panY').addEventListener('input', (e) => {
      this.framing.panY = parseFloat(e.target.value);
      this._updateValLabel('panY', this.framing.panY);
      this._scheduleRebuild(25);
    });
    $('resetFrameBtn').addEventListener('click', () => {
      this.framing = { fitMode: 'auto', zoom: 1.0, panX: 0, panY: 0, flipX: false };
      this._syncUI();
      this._scheduleRebuild(10);
      this.showToast('Framing reset');
    });
    $('loadSampleBtn').addEventListener('click', () => {
      this._loadImageUrl(SAMPLE_IMAGE_URL, false);
    });

    // Direct drag-to-pan & scroll-to-zoom on 9:16 phone frame
    const frame = $('phoneFrame');
    let dragStart = null;
    frame.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragStart = {
        x: e.clientX,
        y: e.clientY,
        panX: this.framing.panX,
        panY: this.framing.panY,
      };
      frame.classList.add('dragging');
      frame.setPointerCapture(e.pointerId);
    });
    frame.addEventListener('pointermove', (e) => {
      if (!dragStart) return;
      const rect = frame.getBoundingClientRect();
      const dx = (e.clientX - dragStart.x) / (rect.width * 0.5);
      const dy = (e.clientY - dragStart.y) / (rect.height * 0.5);
      this.framing.panX = Math.max(-0.8, Math.min(0.8, dragStart.panX + dx));
      this.framing.panY = Math.max(-0.8, Math.min(0.8, dragStart.panY + dy));
      $('panX').value = this.framing.panX.toFixed(2);
      $('panY').value = this.framing.panY.toFixed(2);
      this._updateValLabel('panX', this.framing.panX);
      this._updateValLabel('panY', this.framing.panY);
      this._scheduleRebuild(20);
    });
    const endDrag = () => {
      dragStart = null;
      frame.classList.remove('dragging');
    };
    frame.addEventListener('pointerup', endDrag);
    frame.addEventListener('pointercancel', endDrag);
    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.06 : 0.94;
      this.framing.zoom = Math.max(0.55, Math.min(2.6, this.framing.zoom * factor));
      $('frameZoom').value = this.framing.zoom.toFixed(2);
      this._updateValLabel('frameZoom', this.framing.zoom);
      this._scheduleRebuild(20);
    }, { passive: false });

    // Transport controls
    $('playPauseBtn').addEventListener('click', () => this._togglePlay());
    $('restartBtn').addEventListener('click', () => {
      this.phase = 0;
      this.playing = true;
      this._updatePlayIcon();
    });
    const scrubber = $('timelineScrubber');
    scrubber.addEventListener('input', () => {
      this.scrubbing = true;
      this.phase = parseFloat(scrubber.value) / 1000;
      this._updateTimeReadout();
    });
    scrubber.addEventListener('change', () => {
      this.scrubbing = false;
    });

    // Safe Zone toggle
    $('safeZoneBtn').addEventListener('click', () => {
      const btn = $('safeZoneBtn');
      const on = btn.classList.toggle('active');
      $('safeZoneOverlay').classList.toggle('visible', on);
    });

    // Hold-to-compare original photo
    const compareBtn = $('compareBtn');
    const comparePopup = $('comparePopup');
    const showCompare = () => { comparePopup.hidden = false; compareBtn.classList.add('active'); };
    const hideCompare = () => { comparePopup.hidden = true; compareBtn.classList.remove('active'); };
    compareBtn.addEventListener('pointerdown', showCompare);
    compareBtn.addEventListener('pointerup', hideCompare);
    compareBtn.addEventListener('pointerleave', hideCompare);
    compareBtn.addEventListener('pointercancel', hideCompare);

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (!$('exportModal').hidden) {
        if (e.key === 'Escape' && !this.isExporting) this._closeExportModal();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        this._togglePlay();
      } else if (e.key === 'r' || e.key === 'R') {
        this.phase = 0;
      }
    });

    // Resize handling
    window.addEventListener('resize', () => this._resizePreview());
    const ro = new ResizeObserver(() => this._resizePreview());
    ro.observe($('phoneFrame'));

    // Export modal controls
    $('openExportBtn').addEventListener('click', () => this._openExportModal());
    $('closeExportBtn').addEventListener('click', () => this._closeExportModal());
    $('cancelSetupBtn').addEventListener('click', () => this._closeExportModal());
    $('exportAgainBtn').addEventListener('click', () => this._showExportView('setup'));
    $('startExportBtn').addEventListener('click', () => this._runExport());
    $('abortExportBtn').addEventListener('click', () => {
      if (this.exportAbort) this.exportAbort.abort();
    });

    this._bindSegGroup('exportFpsGroup', (val) => {
      this.exportOpts.fps = parseInt(val, 10);
      this._updateExportEstimate();
    });
    this._bindSegGroup('exportQualityGroup', (val) => {
      this.exportOpts.quality = val;
      this._updateExportEstimate();
    });
    $('exportDuration').addEventListener('input', (e) => {
      this.exportOpts.durationSec = parseInt(e.target.value, 10);
      this.settings.loopDuration = this.exportOpts.durationSec;
      $('loopDuration').value = this.settings.loopDuration;
      this._updateValLabel('exportDuration', this.exportOpts.durationSec);
      this._updateValLabel('loopDuration', this.settings.loopDuration);
      this._updateExportEstimate();
    });
  }

  _bindSegGroup(groupId, onChange) {
    const group = $(groupId);
    if (!group) return;
    group.querySelectorAll('.seg').forEach((btn) => {
      btn.addEventListener('click', () => {
        group.querySelectorAll('.seg').forEach((b) => b.classList.toggle('active', b === btn));
        onChange(btn.dataset.value);
      });
    });
  }

  applyPreset(id) {
    const preset = PRESETS.find((p) => p.id === id);
    if (!preset) return;
    const keepDuration = this.settings.loopDuration;
    this.settings = { ...preset.values, loopDuration: keepDuration };
    this.activePresetId = id;
    this._syncUI();
    this._rebuildCloud();
    this.phase = 0.04;
    this.showToast(`Applied "${preset.name}" preset`);
  }

  _syncUI() {
    for (const key of Object.keys(SLIDER_FORMATTERS)) {
      const el = $(key);
      if (!el) continue;
      let val = this.settings[key];
      if (key === 'frameZoom') val = this.framing.zoom;
      else if (key === 'panX') val = this.framing.panX;
      else if (key === 'panY') val = this.framing.panY;
      else if (key === 'exportDuration') val = this.exportOpts.durationSec;
      if (val !== undefined) {
        el.value = val;
        this._updateValLabel(key, val);
      }
    }

    $('revealMode').value = this.settings.revealMode || 'eyes-out';
    $('scanEnabled').checked = !!this.settings.scanEnabled;
    $('flipX').checked = !!this.framing.flipX;
    $('bgColorInput').value = this.settings.bgColor || '#000000';
    $('customBgRow').hidden = this.settings.bgStyle !== 'custom';

    this._syncSelectionStates();
    this._updateExportEstimate();
  }

  _syncSelectionStates() {
    document.querySelectorAll('.preset-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.preset === this.activePresetId);
    });
    document.querySelectorAll('.swatch-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tone === this.settings.tone);
    });
    document.querySelectorAll('.bg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.bg === this.settings.bgStyle);
    });
    $('patternGroup').querySelectorAll('.seg').forEach((b) => {
      b.classList.toggle('active', b.dataset.value === this.settings.pattern);
    });
    $('fitModeGroup').querySelectorAll('.seg').forEach((b) => {
      b.classList.toggle('active', b.dataset.value === this.framing.fitMode);
    });
  }

  _updateValLabel(key, val) {
    const span = $(`${key}Val`);
    const fmt = SLIDER_FORMATTERS[key];
    if (span && fmt) span.textContent = fmt(Number(val));
  }

  _togglePlay() {
    this.playing = !this.playing;
    this._updatePlayIcon();
  }

  _updatePlayIcon() {
    $('pauseIcon').hidden = !this.playing;
    $('playIcon').hidden = this.playing;
  }

  _updateTimeReadout() {
    const dur = this.settings.loopDuration || 8;
    const t = this.phase * dur;
    $('timeReadout').textContent = `${t.toFixed(1)}s / ${dur.toFixed(1)}s`;
    if (!this.scrubbing) {
      $('timelineScrubber').value = Math.round(this.phase * 1000);
    }
  }

  _resizePreview() {
    if (this.isExporting) return;
    const frame = $('phoneFrame');
    const rect = frame.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Keep preview crisp without unnecessarily burning GPU above 1080p
    const targetH = Math.min(1440, Math.round(rect.height * dpr));
    const targetW = Math.round(targetH * (9 / 16));
    this.renderer.resize(targetW, targetH);
  }

  _handleFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      this._loadImageUrl(reader.result, false, file.name);
    };
    reader.readAsDataURL(file);
  }

  _loadImageUrl(url, isInitial = false, label = '') {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.currentImage = img;
      this.imageVersion++;
      $('compareImg').src = url;
      // Reset framing neatly for each new uploaded photo
      this.framing = { fitMode: 'auto', zoom: 1.0, panX: 0, panY: 0, flipX: false };
      this._syncUI();
      this._rebuildCloud();
      this.phase = isInitial ? 0.06 : 0.0;
      if (!isInitial) {
        this.showToast(label ? `Loaded "${label}"` : 'Portrait transformed!');
      }
    };
    img.onerror = () => {
      this.showToast('Could not load that image. Try a JPG, PNG, or WebP.');
    };
    img.src = url;
  }

  _scheduleRebuild(delayMs = 30) {
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => this._rebuildCloud(), delayMs);
  }

  _rebuildCloud() {
    if (!this.currentImage) return;
    const cloud = this.processor.buildPointCloud(
      this.currentImage,
      this.settings,
      this.framing,
      this.imageVersion
    );
    this.renderer.uploadPointCloud(cloud);
    $('dotCountChip').textContent = `${cloud.count.toLocaleString()} dots`;
  }

  _loop(now) {
    requestAnimationFrame((ts) => this._loop(ts));
    if (this.isExporting) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastRafTs) / 1000));
    this.lastRafTs = now;

    // Live FPS readout
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.6) {
      const fps = Math.round(this.fpsFrames / this.fpsAccum);
      $('fpsChip').textContent = `${fps} fps`;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    if (this.playing && !this.scrubbing) {
      const dur = Math.max(5, this.settings.loopDuration || 8);
      const speed = this.settings.speed ?? 1.0;
      this.phase = (this.phase + (dt * speed) / dur) % 1;
      this.seedTime += dt;
    }

    this._updateTimeReadout();
    this.renderer.render(this.phase, this.settings, this.seedTime);
  }

  async _checkExportCapability() {
    const cap = await exportCapability();
    $('codecBadge').textContent = cap.mode === 'webcodecs-mp4'
      ? 'H.264 MP4'
      : cap.mode === 'mediarecorder-mp4'
        ? 'MP4'
        : cap.mode === 'mediarecorder-webm'
          ? 'WebM'
          : 'Unsupported';
  }

  _updateExportEstimate() {
    const frames = this.exportOpts.fps * this.exportOpts.durationSec;
    const mbps = this.exportOpts.quality === 'ultra'
      ? (this.exportOpts.fps === 60 ? 26 : 20)
      : this.exportOpts.quality === 'high'
        ? (this.exportOpts.fps === 60 ? 18 : 14)
        : (this.exportOpts.fps === 60 ? 12 : 8.5);
    const estMB = ((mbps * this.exportOpts.durationSec) / 8).toFixed(1);
    $('exportEstimate').textContent =
      `${frames} frames · ~${estMB} MB · Seamless 9:16 loop ready for Reels, TikTok & Shorts`;
  }

  _showExportView(which) {
    $('exportSetupView').hidden = which !== 'setup';
    $('exportProgressView').hidden = which !== 'progress';
    $('exportDoneView').hidden = which !== 'done';
  }

  _openExportModal() {
    this.exportOpts.durationSec = Math.round(this.settings.loopDuration || 8);
    $('exportDuration').value = this.exportOpts.durationSec;
    this._updateValLabel('exportDuration', this.exportOpts.durationSec);
    this._updateExportEstimate();
    this._showExportView('setup');
    $('exportModal').hidden = false;
  }

  _closeExportModal() {
    if (this.isExporting) return;
    $('exportModal').hidden = true;
    $('exportPreviewVideo').pause();
  }

  async _runExport() {
    if (!this.currentImage || this.isExporting) return;

    this.isExporting = true;
    this.exportAbort = new AbortController();
    this._showExportView('progress');
    $('progressPct').textContent = '0%';
    $('progressFill').style.width = '0%';
    $('progressStatus').textContent = 'Preparing 1080 × 1920 WebGL frames…';

    try {
      const result = await exportVideo({
        renderer: this.renderer,
        settings: { ...this.settings },
        fps: this.exportOpts.fps,
        durationSec: this.exportOpts.durationSec,
        quality: this.exportOpts.quality,
        signal: this.exportAbort.signal,
        onProgress: ({ progress, status }) => {
          const pct = Math.min(100, Math.round(progress * 100));
          $('progressPct').textContent = `${pct}%`;
          $('progressFill').style.width = `${pct}%`;
          $('progressStatus').textContent = status;
        },
      });

      if (this.lastExportUrl) URL.revokeObjectURL(this.lastExportUrl);
      const url = URL.createObjectURL(result.blob);
      this.lastExportUrl = url;

      const sizeMB = (result.blob.size / (1024 * 1024)).toFixed(2);
      const dl = $('downloadLink');
      dl.href = url;
      dl.download = result.filename;
      dl.textContent = `Download ${result.ext.toUpperCase()} (${sizeMB} MB)`;

      const vid = $('exportPreviewVideo');
      vid.src = url;
      vid.play().catch(() => {});

      $('doneMeta').textContent =
        `1080 × 1920 · ${this.exportOpts.fps} FPS · ${this.exportOpts.durationSec}s · ${sizeMB} MB · ${result.ext.toUpperCase()}`;

      this._showExportView('done');

      // Auto-trigger download once ready
      dl.click();
      this.showToast(`Exported ${result.filename}`);
    } catch (err) {
      if (err.name === 'AbortError') {
        this.showToast('Render cancelled');
        this._showExportView('setup');
      } else {
        console.error(err);
        this.showToast(`Export error: ${err.message}`);
        this._showExportView('setup');
      }
    } finally {
      this.isExporting = false;
      this.exportAbort = null;
      this.lastRafTs = performance.now();
      this._resizePreview();
    }
  }

  showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  try {
    window.dotMatrixApp = new StudioApp();
  } catch (err) {
    document.body.innerHTML = `<div style="color:#fff;padding:40px;font-family:sans-serif">
      <h2>WebGL Initialization Failed</h2>
      <p style="color:#aaa;margin-top:8px">${err.message}</p>
    </div>`;
  }
});
