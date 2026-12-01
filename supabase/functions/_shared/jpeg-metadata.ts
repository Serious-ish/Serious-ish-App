// Removes metadata, including location, from a JPEG without re-encoding the image
// (FT-007: "location data is removed from every uploaded photo"; Security & Access 5.3).
// The app strips it before upload too (FT-024); this is the server's guarantee, applied
// before a photo is copied into the approved photos bucket.
//
// A JPEG is a list of segments, and the compressed image data follows each start-of-scan (SOS)
// marker. Location and camera details live in APP1 (Exif, XMP), APP13 (Photoshop/IPTC), other
// APPn segments and comments, and a progressive JPEG can carry those between its scans too, so
// every segment is checked up to the end-of-image (EOI) marker, not only those before the first
// scan. What follows the main image's EOI is dropped: phones add extra images or video there
// (MPF secondary images, Motion Photos), each with its own metadata and location. APP2 is kept
// only when it is a colour profile (ICC_PROFILE); its other use, MPF, indexes those extra images.
// APP0 (JFIF), APP14 (Adobe colour transform) and everything that draws the image are kept as
// they are. Written without Deno or Node APIs so both the Edge Functions and the tests can use it.

const DROPPED_MARKERS = new Set([
  0xe1, // APP1: Exif (GPS, camera, timestamps) and XMP
  // APP3 to APP12: camera maker notes
  0xe3,
  0xe4,
  0xe5,
  0xe6,
  0xe7,
  0xe8,
  0xe9,
  0xea,
  0xeb,
  0xec,
  0xed, // APP13: Photoshop and IPTC (can carry location)
  0xef, // APP15
  0xfe, // COM: free-text comment
]);
const APP2 = 0xe2;
const ICC_PROFILE = [...'ICC_PROFILE\0'].map((c) => c.charCodeAt(0));
const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

export class NotAJpegError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotAJpegError';
  }
}

export function stripJpegMetadata(input: Uint8Array): Uint8Array {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== SOI) {
    throw new NotAJpegError('Missing start-of-image marker');
  }

  const kept: Uint8Array[] = [input.subarray(0, 2)];
  const finish = () => {
    kept.push(Uint8Array.of(0xff, EOI));
    return concat(kept);
  };
  let offset = 2;
  let scanned = false;

  while (offset < input.length) {
    if (input[offset] !== 0xff) throw new NotAJpegError(`Expected a marker at byte ${offset}`);
    // Markers may be padded with extra 0xFF bytes.
    let markerAt = offset;
    while (markerAt + 1 < input.length && input[markerAt + 1] === 0xff) markerAt++;
    const marker = input[markerAt + 1];
    if (marker === undefined) throw new NotAJpegError('Truncated marker');

    // The main image ends here. Anything after it (extra images, video) is dropped. A second
    // start-of-image without an end before it is treated the same way.
    if (marker === EOI || marker === SOI) {
      if (!scanned) throw new NotAJpegError('No image data found');
      return finish();
    }
    // Markers with no length field.
    if (marker === 0x01 || isRestart(marker)) {
      kept.push(input.subarray(markerAt, markerAt + 2));
      offset = markerAt + 2;
      continue;
    }

    const length = ((input[markerAt + 2] ?? 0) << 8) | (input[markerAt + 3] ?? 0);
    const end = markerAt + 2 + length;
    if (length < 2 || end > input.length) {
      throw new NotAJpegError(`Bad segment length at ${markerAt}`);
    }

    if (marker === SOS) {
      // The scan header, then its compressed data, kept as it is. The data runs to the next
      // marker: 0xFF 0x00 is an escaped data byte and RST0 to RST7 sit inside the data.
      let at = end;
      while (at < input.length) {
        if (input[at] !== 0xff) {
          at++;
          continue;
        }
        const next = input[at + 1];
        if (next === undefined) {
          at = input.length;
        } else if (next === 0x00 || isRestart(next)) {
          at += 2;
        } else {
          break; // a marker (or fill bytes before one)
        }
      }
      kept.push(input.subarray(markerAt, at));
      scanned = true;
      if (at >= input.length) return finish(); // no end marker: nothing can follow the data
      offset = at;
      continue;
    }

    const segment = input.subarray(markerAt, end);
    if (keepSegment(marker, segment)) kept.push(segment);
    offset = end;
  }

  if (!scanned) throw new NotAJpegError('No image data found');
  return finish();
}

function keepSegment(marker: number, segment: Uint8Array): boolean {
  if (DROPPED_MARKERS.has(marker)) return false;
  if (marker === APP2) return ICC_PROFILE.every((byte, i) => segment[4 + i] === byte);
  return true;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
