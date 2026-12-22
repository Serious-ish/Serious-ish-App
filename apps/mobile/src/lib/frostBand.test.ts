import { photoBand } from '@serious-ish/design-tokens';
import { inflateSync } from 'node:zlib';

import { frostBand } from './frostBand';

// Reads the band back: its size, and the colour and alpha at a place (0 to 1).
function open(uri: string) {
  const png = Buffer.from(uri.split(',')[1]!, 'base64');
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  return (x: number, y: number) => {
    const at = Math.floor(y * height) * (1 + width * 4) + 1 + Math.floor(x * width) * 4;
    return [...rows.subarray(at, at + 4)];
  };
}

const card = { width: 358, height: 485 };
// One flat colour, #A62625.
const red = { hash: '00J3ns', width: 48, height: 64 };

describe('the frosted band of a photo card', () => {
  it('fades in, and stays solid to the bottom', () => {
    const at = open(frostBand(red, card, 0.18, photoBand.card));
    expect(at(0.5, 0)[3]).toBeLessThan(15);
    expect(at(0.5, 0.12)[3]).toBeGreaterThan(75);
    expect(at(0.5, 0.36)[3]).toBe(255);
    expect(at(0.5, 0.99)[3]).toBe(255);
  });

  it('darkens the photo with its own colour, more towards the bottom', () => {
    const at = open(frostBand(red, card, 0.18, photoBand.card));
    const [r, g, b] = at(0.5, 0.99) as [number, number, number];
    expect(r).toBeLessThan(at(0.5, 0.4)[0]!);
    expect(r).toBeGreaterThan(g);
    expect(Math.abs(g - b)).toBeLessThan(10);
  });

  it('is the deck’s dark tint alone until the photo is read', () => {
    const at = open(frostBand(null, card, 0.18, photoBand.tile));
    expect(at(0.5, 0.99).slice(0, 3)).toEqual([38, 20, 19]);
    expect(at(0.5, 0.99)[3]).toBeGreaterThan(210);
  });
});
