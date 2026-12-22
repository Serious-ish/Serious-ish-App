import { photoBand } from '@serious-ish/design-tokens';

// The deck's frosted band on a photo card: the photo blurred, made more vivid, tinted with its own
// colour and faded in. No phone API fades a blur, so the finished band is worked out here as a tiny
// image and stretched over the card. The photo comes as a blurhash, which is a sum of cosine waves:
// a wave blurred by CSS only gets weaker, so the blur is exact.

type Style = (typeof photoBand)['card' | 'profile' | 'tile' | 'stack'];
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

// A blurhash rounds each colour of each wave, which shows as false greens and purples. The broad waves
// carry the photo's colour; the finer ones only say light or dark.
const COLOUR_WAVES = 4;
const brightness = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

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
    const x = i % across;
    const y = Math.floor(i / across);
    const grey = brightness(rgb);
    return { x, y, rgb: x + y > COLOUR_WAVES ? [grey, grey, grey] : rgb };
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
  const light = brightness([r, g, b]) / 255;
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

// In the dark that rounding is as strong as the colour itself, so there the photo's own tint, at the
// same brightness, takes over. Bright places keep theirs.
const DARK = 80;
function steady(rgb: Rgb, tint: readonly number[]): Rgb {
  const light = brightness(rgb);
  const k = Math.max(0, 1 - light / DARK);
  const scale = light / (brightness(tint as Rgb) || 1);
  return rgb.map((c, i) => c * (1 - k) + tint[i]! * scale * k) as Rgb;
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
  // Each layer blurs and brightens what the ones before it made.
  let spread = 0;
  const layers = style.layers.map(({ blur, fade }, i) => {
    spread = Math.hypot(spread, blur);
    const weaker = (n: number, length: number) =>
      Math.exp(-(((spread * Math.PI * n) / length) ** 2) / 2);
    const blurred = waves?.map(({ x, y, rgb }) => {
      const k = weaker(x, shown.width) * weaker(y, shown.height);
      return { x, y, rgb: rgb.map((c) => c * k) as Rgb };
    });
    return { blurred, fade, saturate: style.saturate ** (i + 1) };
  });
  const over = 'tintOver' in style;
  const shade = 'shade' in style ? style.shade : null;

  const rows = new Uint8Array(HEIGHT * (1 + WIDTH * 4));
  let at = 0;
  for (let row = 0; row < HEIGHT; row++) {
    const down = (row + 0.5) / HEIGHT;
    const cover = between(style.tint, down);
    const dark = shade
      ? shade.alpha * Math.max(0, 1 - (style.height * (1 - down)) / shade.height)
      : 0;
    at++; // PNG: this row is stored as it is
    for (let column = 0; column < WIDTH; column++) {
      const u = (left + ((column + 0.5) / WIDTH) * card.width) / shown.width;
      const v = (top + (1 - style.height * (1 - down)) * card.height) / shown.height;
      let rgb: readonly number[] = [0, 0, 0]; // times alpha
      let alpha = 0;
      const lay = (colour: readonly number[], k: number) => {
        rgb = rgb.map((c, i) => c * (1 - k) + colour[i]! * k);
        alpha = alpha * (1 - k) + k;
      };
      for (const { blurred, fade, saturate: s } of layers) {
        const seen = between(fade, down);
        if (seen === 0) continue;
        if (blurred) {
          const plain = steady(colourAt(blurred, u, v), tint);
          const shaded = shade
            ? plain.map((c, i) => c * (1 - dark) + shade.colour[i]! * dark)
            : plain;
          const behind = saturate(shaded as Rgb, s);
          lay(over ? behind : behind.map((c, i) => c * (1 - cover) + tint[i]! * cover), seen);
        } else if (!over) lay(tint, seen * cover); // with no photo, only the tint
      }
      if (over) lay(tint, cover);
      for (const c of rgb)
        rows[at++] = Math.min(255, Math.max(0, Math.round(alpha ? c / alpha : 0)));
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
