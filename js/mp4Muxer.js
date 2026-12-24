// Zero-dependency ISO BMFF (MP4 / avc1) fast-start muxer for WebCodecs VideoEncoder.
// Compatible with Instagram Reels, TikTok, YouTube Shorts, iOS/Android Photos, QuickTime, VLC, Windows.

const TIMESCALE = 90000;

function concatArrays(parts) {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function u32(val) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, val >>> 0, false);
  return b;
}

function i32(val) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, val | 0, false);
  return b;
}

function u16(val) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val & 0xffff, false);
  return b;
}

function ascii(str) {
  const b = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0x7f;
  return b;
}

function box(type, ...payloads) {
  const body = concatArrays(payloads);
  return concatArrays([u32(8 + body.byteLength), ascii(type), body]);
}

function fullBox(type, version, flags, ...payloads) {
  const vf = new Uint8Array(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >> 16) & 0xff;
  vf[2] = (flags >> 8) & 0xff;
  vf[3] = flags & 0xff;
  return box(type, vf, ...payloads);
}

function fixedMatrix() {
  // Identity 3x3 matrix in 16.16 / 2.30 fixed-point
  return concatArrays([
    u32(0x00010000), u32(0), u32(0),
    u32(0), u32(0x00010000), u32(0),
    u32(0), u32(0), u32(0x40000000),
  ]);
}

// Converts Annex-B H.264 stream to AVCC (4-byte length-prefixed) if a browser ever emits Annex-B
function isAnnexB(data) {
  if (data.byteLength < 4) return false;
  return (
    (data[0] === 0 && data[1] === 0 && data[2] === 1) ||
    (data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 1)
  );
}

function annexBToAvcc(data) {
  const nals = [];
  const len = data.byteLength;
  let i = 0;

  const findStart = (pos) => {
    for (let k = pos; k < len - 3; k++) {
      if (data[k] === 0 && data[k + 1] === 0) {
        if (data[k + 2] === 1) return { idx: k, size: 3 };
        if (k < len - 4 && data[k + 2] === 0 && data[k + 3] === 1) return { idx: k, size: 4 };
      }
    }
    return null;
  };

  let cur = findStart(i);
  while (cur) {
    const start = cur.idx + cur.size;
    const next = findStart(start);
    const end = next ? next.idx : len;
    if (end > start) {
      const slice = data.subarray(start, end);
      nals.push({ type: slice[0] & 0x1f, bytes: slice });
    }
    cur = next;
  }

  const parts = [];
  let sps = null;
  let pps = null;
  for (const n of nals) {
    if (n.type === 7 && !sps) sps = n.bytes;
    else if (n.type === 8 && !pps) pps = n.bytes;
    else {
      parts.push(u32(n.bytes.byteLength), n.bytes);
    }
  }
  return { avcc: concatArrays(parts), sps, pps };
}

function buildAvcCFromSpsPps(sps, pps) {
  return concatArrays([
    new Uint8Array([
      1,          // configurationVersion
      sps[1],     // AVCProfileIndication
      sps[2],     // profile_compatibility
      sps[3],     // AVCLevelIndication
      0xff,       // lengthSizeMinusOne = 3 (4-byte NAL length)
      0xe1,       // numOfSequenceParameterSets = 1
    ]),
    u16(sps.byteLength),
    sps,
    new Uint8Array([1]), // numOfPictureParameterSets = 1
    u16(pps.byteLength),
    pps,
  ]);
}

export class MP4Muxer {
  constructor({ width, height, fps = 30 }) {
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.samples = []; // { data: Uint8Array, isKey: boolean, ptsUs: number, durUs: number }
    this.avcC = null;
    this._sps = null;
    this._pps = null;
  }

  addVideoChunk(chunk, meta) {
    if (!this.avcC && meta?.decoderConfig?.description) {
      const desc = meta.decoderConfig.description;
      this.avcC = desc instanceof Uint8Array
        ? desc.slice()
        : new Uint8Array(ArrayBuffer.isView(desc) ? desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength) : desc.slice(0));
    }

    let raw = new Uint8Array(chunk.byteLength);
    chunk.copyTo(raw);

    if (isAnnexB(raw)) {
      const converted = annexBToAvcc(raw);
      if (converted.sps) this._sps = converted.sps;
      if (converted.pps) this._pps = converted.pps;
      if (!this.avcC && this._sps && this._pps) {
        this.avcC = buildAvcCFromSpsPps(this._sps, this._pps);
      }
      raw = converted.avcc;
    }

    this.samples.push({
      data: raw,
      isKey: chunk.type === 'key',
      ptsUs: chunk.timestamp,
      durUs: chunk.duration && chunk.duration > 0 ? chunk.duration : Math.round(1_000_000 / this.fps),
    });
  }

  finalize() {
    if (this.samples.length === 0) {
      throw new Error('No encoded video frames were produced.');
    }
    if (!this.avcC) {
      throw new Error('Missing H.264 decoder configuration (avcC).');
    }

    const n = this.samples.length;
    const nominalDurTicks = Math.round(TIMESCALE / this.fps);

    // Compute per-sample durations & check for B-frame composition offsets
    const sampleDurs = new Int32Array(n);
    const ptsTicks = new Float64Array(n);
    let maxPts = 0;
    for (let i = 0; i < n; i++) {
      ptsTicks[i] = Math.round((this.samples[i].ptsUs * TIMESCALE) / 1_000_000);
      if (ptsTicks[i] > maxPts) maxPts = ptsTicks[i];
    }

    let dtsAcc = 0;
    let needsCtts = false;
    const ctsOffsets = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const d = Math.max(1, Math.round((this.samples[i].durUs * TIMESCALE) / 1_000_000) || nominalDurTicks);
      sampleDurs[i] = d;
      const offset = Math.round(ptsTicks[i] - dtsAcc);
      ctsOffsets[i] = offset;
      if (offset !== 0) needsCtts = true;
      dtsAcc += d;
    }

    const totalMediaDuration = Math.max(dtsAcc, maxPts + nominalDurTicks);
    const movieTimescale = 1000;
    const totalMovieDuration = Math.round((totalMediaDuration / TIMESCALE) * movieTimescale);

    // Build ftyp box
    const ftyp = box(
      'ftyp',
      ascii('isom'),
      u32(512),
      ascii('isom'),
      ascii('iso2'),
      ascii('avc1'),
      ascii('mp41')
    );

    // Build stts (run-length encoded)
    const sttsEntries = [];
    for (let i = 0; i < n; i++) {
      const d = sampleDurs[i];
      if (sttsEntries.length > 0 && sttsEntries[sttsEntries.length - 1].dur === d) {
        sttsEntries[sttsEntries.length - 1].count++;
      } else {
        sttsEntries.push({ count: 1, dur: d });
      }
    }
    const sttsParts = [u32(sttsEntries.length)];
    for (const e of sttsEntries) {
      sttsParts.push(u32(e.count), u32(e.dur));
    }
    const stts = fullBox('stts', 0, 0, ...sttsParts);

    // Build ctts only if needed
    let ctts = null;
    if (needsCtts) {
      const cttsEntries = [];
      for (let i = 0; i < n; i++) {
        const off = ctsOffsets[i];
        if (cttsEntries.length > 0 && cttsEntries[cttsEntries.length - 1].off === off) {
          cttsEntries[cttsEntries.length - 1].count++;
        } else {
          cttsEntries.push({ count: 1, off });
        }
      }
      const cttsParts = [u32(cttsEntries.length)];
      for (const e of cttsEntries) {
        cttsParts.push(u32(e.count), i32(e.off));
      }
      ctts = fullBox('ctts', 1, 0, ...cttsParts);
    }

    // Build stss (1-indexed sync/keyframe numbers)
    const syncNums = [];
    for (let i = 0; i < n; i++) {
      if (this.samples[i].isKey) syncNums.push(i + 1);
    }
    const stssParts = [u32(syncNums.length)];
    for (const s of syncNums) stssParts.push(u32(s));
    const stss = fullBox('stss', 0, 0, ...stssParts);

    // Build stsc (1 sample per chunk)
    const stsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1));

    // Build stsz
    const stszParts = [u32(0), u32(n)];
    for (let i = 0; i < n; i++) stszParts.push(u32(this.samples[i].data.byteLength));
    const stsz = fullBox('stsz', 0, 0, ...stszParts);

    // Helper to build moov given chunk offsets array
    const buildMoov = (offsets) => {
      const stcoParts = [u32(n)];
      for (let i = 0; i < n; i++) stcoParts.push(u32(offsets[i]));
      const stco = fullBox('stco', 0, 0, ...stcoParts);

      const avcCBox = box('avcC', this.avcC);
      const avc1 = box(
        'avc1',
        new Uint8Array(6), // reserved
        u16(1),            // data_reference_index
        u16(0), u16(0),    // pre_defined, reserved
        u32(0), u32(0), u32(0),
        u16(this.width),
        u16(this.height),
        u32(0x00480000),   // 72 dpi horiz
        u32(0x00480000),   // 72 dpi vert
        u32(0),            // reserved
        u16(1),            // frame_count
        new Uint8Array(32),// compressorname
        u16(0x0018),       // depth = 24
        u16(0xffff),       // pre_defined = -1
        avcCBox
      );

      const stsd = fullBox('stsd', 0, 0, u32(1), avc1);

      const stblChildren = [stsd, stts];
      if (ctts) stblChildren.push(ctts);
      stblChildren.push(stss, stsc, stsz, stco);
      const stbl = box('stbl', ...stblChildren);

      const urlBox = fullBox('url ', 0, 1);
      const dref = fullBox('dref', 0, 0, u32(1), urlBox);
      const dinf = box('dinf', dref);
      const vmhd = fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0));
      const minf = box('minf', vmhd, dinf, stbl);

      const hdlr = fullBox(
        'hdlr', 0, 0,
        u32(0),
        ascii('vide'),
        u32(0), u32(0), u32(0),
        ascii('VideoHandler\0')
      );

      const mdhd = fullBox(
        'mdhd', 0, 0,
        u32(0), u32(0),        // creation/modification time
        u32(TIMESCALE),
        u32(totalMediaDuration),
        u16(0x55c4),           // 'und' language
        u16(0)
      );

      const mdia = box('mdia', mdhd, hdlr, minf);

      const tkhd = fullBox(
        'tkhd', 0, 0x000003,   // track_enabled | track_in_movie
        u32(0), u32(0),        // creation/modification time
        u32(1),                // track_id
        u32(0),                // reserved
        u32(totalMovieDuration),
        u32(0), u32(0),        // reserved
        u16(0), u16(0),        // layer, alternate_group
        u16(0), u16(0),        // volume, reserved
        fixedMatrix(),
        u32(this.width << 16),
        u32(this.height << 16)
      );

      const trak = box('trak', tkhd, mdia);

      const mvhd = fullBox(
        'mvhd', 0, 0,
        u32(0), u32(0),
        u32(movieTimescale),
        u32(totalMovieDuration),
        u32(0x00010000),       // rate = 1.0
        u16(0x0100),           // volume = 1.0
        new Uint8Array(10),    // reserved
        fixedMatrix(),
        new Uint8Array(24),    // pre_defined
        u32(2)                 // next_track_id
      );

      return box('moov', mvhd, trak);
    };

    // Pass 1: measure moov size with zeroed offsets (fast-start layout: ftyp + moov + mdat)
    const zeroOffsets = new Uint32Array(n);
    const dummyMoov = buildMoov(zeroOffsets);
    const mdatHeaderSize = 8;
    const mdatDataStart = ftyp.byteLength + dummyMoov.byteLength + mdatHeaderSize;

    // Pass 2: compute exact chunk offsets inside mdat
    const exactOffsets = new Uint32Array(n);
    let cursor = mdatDataStart;
    for (let i = 0; i < n; i++) {
      exactOffsets[i] = cursor;
      cursor += this.samples[i].data.byteLength;
    }
    const finalMoov = buildMoov(exactOffsets);

    // Build mdat box
    const mdatPayloadSize = cursor - mdatDataStart;
    const mdatHeader = concatArrays([u32(mdatHeaderSize + mdatPayloadSize), ascii('mdat')]);
    const chunks = [ftyp, finalMoov, mdatHeader];
    for (let i = 0; i < n; i++) chunks.push(this.samples[i].data);

    return new Blob(chunks, { type: 'video/mp4' });
  }
}
