// Placeholder photos for seeded members (RL-001): a coloured card with the member's initial, so
// cards and profiles look filled in without using anyone's real picture.

import jpeg from 'jpeg-js';

export const WIDTH = 640;
export const HEIGHT = 800;

const COLOURS = [
  [0x2f, 0x5d, 0x62],
  [0x8c, 0x4a, 0x3a],
  [0x4b, 0x3f, 0x72],
  [0x3d, 0x6b, 0x3f],
  [0x7a, 0x5c, 0x1e],
  [0x5a, 0x2e, 0x4f],
  [0x2e, 0x4a, 0x7a],
  [0x6b, 0x3a, 0x2e],
];

// A 5 by 7 dot font for capital letters, one row per string.
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

// A JPEG of the letter on the colour for this member and photo slot.
export function placeholderPhoto(letter, index, position) {
  const glyph = GLYPHS[letter.toUpperCase()] ?? GLYPHS.O;
  const base = COLOURS[index % COLOURS.length];
  // The second photo is a lighter shade of the first, so the two slots look different.
  const background = base.map((channel) => Math.min(255, channel + (position - 1) * 40));
  const dot = 56;
  const left = Math.floor((WIDTH - 5 * dot) / 2);
  const top = Math.floor((HEIGHT - 7 * dot) / 2);
  const data = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const row = Math.floor((y - top) / dot);
      const column = Math.floor((x - left) / dot);
      const ink = glyph[row]?.[column] === '1' && x >= left && y >= top;
      const at = (y * WIDTH + x) * 4;
      const colour = ink ? [0xf7, 0xf3, 0xec] : background;
      data[at] = colour[0];
      data[at + 1] = colour[1];
      data[at + 2] = colour[2];
      data[at + 3] = 0xff;
    }
  }
  return jpeg.encode({ data, width: WIDTH, height: HEIGHT }, 80).data;
}
