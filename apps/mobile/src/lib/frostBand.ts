import { photoBand } from '@serious-ish/design-tokens';

// The deck's frosted band on a photo card: the photo blurred, made more vivid, tinted with its own
// colour and faded in. No phone API fades a blur, so the finished band is worked out here as a tiny
// image and stretched over the card. The photo comes as a blurhash, which is a sum of cosine waves:
// a wave blurred by CSS only gets weaker, so the blur is exact.

type Style = (typeof photoBand)['card' | 'profile' | 'tile'];
type Size = { width: number; height: number };
type Rgb = [number, number, number];
type Wave = { x: number; y: number; rgb: Rgb };

const DIGITS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
const base83 = (text: string) => [...text].reduce((n, d) => n * 83 + DIGITS.indexOf(d), 0);
const toLinear = (v: number) =>
  v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const toByte = (v: number) => {
  const x = Math.min(1, Math.max(0, v));
  return 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
};

function readWaves(hash: string): Wave[] {
  const size = base83(hash[0]!);
  const across = (size % 9) + 1;
  const strongest = (base83(hash[1]!) + 1) / 166;
  const signed = (n: number) => Math.sign(n - 9) * ((n - 9) / 9) ** 2 * strongest;
  return Array.from({ length: across * (Math.floor(size / 9) + 1) }, (_, i) => {
    const n = base83(i === 0 ? hash.slice(2, 6) : hash.slice(4 + i * 2, 6 + i * 2));
    const rgb: Rgb =
      i === 0
        ? [toLinear(n >> 16), toLinear((n >> 8) & 255), toLinear(n & 255)]
        : [signed(Math.floor(n / 361)), signed(Math.floor(n / 19) % 19), signed(n % 19)];
    return { x: i % across, y: Math.floor(i / across), rgb };
  });
}

// The colour at a place on the photo, 0 to 1 each way.
function colourAt(waves: Wave[], u: number, v: number): Rgb {
  const sum: Rgb = [0, 0, 0];
  for (const { x, y, rgb } of waves) {
    const k = Math.cos(Math.PI * x * u) * Math.cos(Math.PI * y * v);
    for (let i = 0; i < 3; i++) sum[i]! += rgb[i]! * k;
  }
  return sum.map(toByte) as Rgb;
}

// The deck's own sum: an average that favours vivid colours, darkened until white words read on it.
const SAMPLES = 18;
export function photoTint(waves: Wave[]): Rgb {
  const total = [0, 0, 0, 0];
  for (let i = 0; i < SAMPLES * SAMPLES; i++) {
    const rgb = colourAt(
      waves,
      ((i % SAMPLES) + 0.5) / SAMPLES,
      (Math.floor(i / SAMPLES) + 0.5) / SAMPLES,
    );
    const most = Math.max(...rgb);
    const weight = 0.12 + (most === 0 ? 0 : (most - Math.min(...rgb)) / most) * 1.9;
    rgb.forEach((c, n) => (total[n]! += c * weight));
    total[3]! += weight;
  }
  const [r, g, b] = total.map((c) => c / total[3]!) as Rgb;
  const light = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
  const dim = light > 0 ? Math.min(1, 0.19 / light) : 1;
  return [r * dim, g * dim, b * dim].map(Math.round) as Rgb;
}

type Stops = readonly (readonly [number, number])[];
function between(stops: Stops, at: number) {
  const i = stops.findIndex(([place]) => place >= at);
  if (i < 1) return stops.at(i)![1]; // before the first stop, or after the last
  const [from, a] = stops[i - 1]!;
  const [to, b] = stops[i]!;
  return a + ((b - a) * (at - from)) / (to - from);
}

const saturate = ([r, g, b]: Rgb, s: number): Rgb => {
  const grey = 0.213 * r + 0.715 * g + 0.072 * b;
  return [r, g, b].map((c) => grey + (c - grey) * s) as Rgb;
};

const WIDTH = 24;
const HEIGHT = 64;

// focus: where the photo sits in the card, top to bottom, as in CSS background-position.
export function frostBand(
  photo: (Size & { hash: string }) | null,
  card: Size,
  focus: number,
  style: Style,
): string {
  const waves = photo && readWaves(photo.hash);
  const tint: readonly number[] = waves ? photoTint(waves) : photoBand.dark;
  const scale = photo ? Math.max(card.width / photo.width, card.height / photo.height) : 1;
  const shown = photo
    ? { width: photo.width * scale, height: photo.height * scale }
    : { width: 1, height: 1 };
  const left = (shown.width - card.width) / 2;
  const top = (shown.height - card.height) * focus;
  const weaker = (n: number, length: number) =>
    Math.exp(-(((style.blur * Math.PI * n) / length) ** 2) / 2);
  const blurred = waves?.map(({ x, y, rgb }) => {
    const k = weaker(x, shown.width) * weaker(y, shown.height);
    return { x, y, rgb: rgb.map((c) => c * k) as Rgb };
  });

  const rows = new Uint8Array(HEIGHT * (1 + WIDTH * 4));
  let at = 0;
  for (let row = 0; row < HEIGHT; row++) {
    const down = (row + 0.5) / HEIGHT;
    const cover = between(style.tint, down);
    const seen = between(photoBand.mask, down);
    at++; // PNG: this row is stored as it is
    for (let column = 0; column < WIDTH; column++) {
      let rgb = tint;
      let alpha = seen * cover; // with no photo, only the tint
      if (blurred) {
        const u = (left + ((column + 0.5) / WIDTH) * card.width) / shown.width;
        const v = (top + (1 - photoBand.height * (1 - down)) * card.height) / shown.height;
        const behind = saturate(colourAt(blurred, u, v), style.saturate);
        rgb = behind.map((c, i) => c * (1 - cover) + tint[i]! * cover);
        alpha = seen;
      }
      for (const c of rgb) rows[at++] = Math.min(255, Math.max(0, Math.round(c)));
      rows[at++] = Math.round(alpha * 255);
    }
  }
  return `data:image/png;base64,${btoa(String.fromCharCode(...png(rows)))}`;
}

// The smallest valid PNG: the pixels, not compressed (about 6 KB).
function png(rows: Uint8Array): number[] {
  const int = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (name: string, data: number[]) => {
    const body = [...[...name].map((l) => l.charCodeAt(0)), ...data];
    let crc = -1;
    for (const byte of body) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return [...int(data.length), ...body, ...int(~crc >>> 0)];
  };
  let a = 1;
  let b = 0;
  for (const byte of rows) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const size = [rows.length & 255, rows.length >> 8];
  const stored = [0x78, 1, 1, ...size, ...size.map((n) => n ^ 255), ...rows, ...int(b * 65536 + a)];
  return [
    ...[137, 80, 78, 71, 13, 10, 26, 10],
    ...chunk('IHDR', [...int(WIDTH), ...int(HEIGHT), 8, 6, 0, 0, 0]),
    ...chunk('IDAT', stored),
    ...chunk('IEND', []),
  ];
}
