/** "No top known" in the obstacle tops of a grid (decimetres). */
export const NO_TOP = -32768;

/**
 * Bitset of walkable cells baked from the Unity NavMesh. Used by the
 * movement validator (no walking through walls / off the map) and by the
 * wild pet AI when picking roam destinations.
 */
export class WalkGrid {
  private constructor(
    readonly originX: number,
    readonly originZ: number,
    readonly cellSize: number,
    readonly width: number,
    readonly height: number,
    private readonly bits: Uint8Array,
    /** Top of what blocks each cell (decimetres; NO_TOP = unknown / nothing): a body above it may pass. */
    private readonly tops: Int16Array | null,
  ) {}

  static fromRle(def: {
    originX: number;
    originZ: number;
    cellSize: number;
    width: number;
    height: number;
    rle: number[];
    tops?: number[] | null;
  }) {
    const total = def.width * def.height;
    const bits = new Uint8Array(Math.ceil(total / 8));
    let idx = 0;
    let walkable = false;
    for (const run of def.rle) {
      if (walkable) {
        for (let i = 0; i < run && idx + i < total; i++) {
          const cell = idx + i;
          bits[cell >> 3] |= 1 << (cell & 7);
        }
      }
      idx += run;
      walkable = !walkable;
    }
    let tops: Int16Array | null = null;
    if (def.tops && def.tops.length > 1) {
      // [value, count, value, count, ...] in decimetres, row-major like the cells.
      tops = new Int16Array(total).fill(NO_TOP);
      let cell = 0;
      for (let i = 0; i + 1 < def.tops.length && cell < total; i += 2) {
        const end = Math.min(total, cell + def.tops[i + 1]);
        tops.fill(def.tops[i], cell, end);
        cell = end;
      }
    }
    return new WalkGrid(def.originX, def.originZ, def.cellSize, def.width, def.height, bits, tops);
  }

  private cellOf(x: number, z: number): number {
    const cx = Math.floor((x - this.originX) / this.cellSize);
    const cz = Math.floor((z - this.originZ) / this.cellSize);
    if (cx < 0 || cz < 0 || cx >= this.width || cz >= this.height) return -1;
    return cz * this.width + cx;
  }

  isWalkable(x: number, z: number): boolean {
    const cell = this.cellOf(x, z);
    return cell >= 0 && (this.bits[cell >> 3] & (1 << (cell & 7))) !== 0;
  }

  /** Height (m) of the top of what blocks this cell (a rock, a fence, a roof); NaN = unknown. */
  topAt(x: number, z: number): number {
    if (!this.tops) return Number.NaN;
    const cell = this.cellOf(x, z);
    if (cell < 0) return Number.NaN;
    const top = this.tops[cell];
    return top === NO_TOP ? Number.NaN : top / 10;
  }

  /** True when the straight segment a→b only crosses walkable cells (sampled at half a cell). */
  segmentWalkable(ax: number, az: number, bx: number, bz: number): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / (this.cellSize * 0.5)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!this.isWalkable(ax + dx * t, az + dz * t)) return false;
    }
    return true;
  }
}
