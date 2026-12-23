import { seededRandom } from '../random.mjs';

export function createNoise(seed) {
  const random = seededRandom(seed);
  const size = 32;
  const mask = size - 1;
  const values = Float32Array.from({ length: size ** 3 }, random);
  const value = (x, y, z) => values[((z & mask) * size + (y & mask)) * size + (x & mask)];
  const ease = (t) => t * t * (3 - 2 * t);
  const mix = (a, b, t) => a + (b - a) * t;

  return (x, y, z) => {
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const a = ease(x - i), b = ease(y - j), c = ease(z - k);
    const low = mix(mix(value(i, j, k), value(i + 1, j, k), a),
      mix(value(i, j + 1, k), value(i + 1, j + 1, k), a), b);
    const high = mix(mix(value(i, j, k + 1), value(i + 1, j, k + 1), a),
      mix(value(i, j + 1, k + 1), value(i + 1, j + 1, k + 1), a), b);
    return mix(low, high, c);
  };
}
