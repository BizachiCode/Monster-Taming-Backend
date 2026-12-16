/**
 * Uniform grid used for interest management (who sees whom) and for cheap
 * proximity queries (hit tests, aggro, spot activation). Moving inside a
 * cell costs nothing; only cell changes touch the views.
 */
export interface GridObserver {
  onEnterView(entityId: string): void;
  onLeaveView(entityId: string): void;
}

const key = (cx: number, cz: number) => (cx & 0xffff) | ((cz & 0xffff) << 16);

export class SpatialGrid {
  private readonly cells = new Map<number, Set<string>>();
  private readonly observers = new Map<number, Set<GridObserver>>();
  private readonly entityCell = new Map<string, number>();
  private readonly observerCenter = new Map<GridObserver, { cx: number; cz: number }>();

  constructor(
    readonly cellSize: number,
    readonly viewCells: number,
  ) {}

  cellOf(x: number, z: number) {
    return { cx: Math.floor(x / this.cellSize), cz: Math.floor(z / this.cellSize) };
  }

  /** Inserts or moves an entity. Notifies observers that gain/lose sight of it. */
  upsertEntity(id: string, x: number, z: number) {
    const { cx, cz } = this.cellOf(x, z);
    const cellKey = key(cx, cz);
    const prev = this.entityCell.get(id);
    if (prev === cellKey) return;
    if (prev !== undefined) this.cells.get(prev)?.delete(id);
    let set = this.cells.get(cellKey);
    if (!set) this.cells.set(cellKey, (set = new Set()));
    set.add(id);
    this.entityCell.set(id, cellKey);

    const before = prev !== undefined ? this.observers.get(prev) : undefined;
    const after = this.observers.get(cellKey);
    if (after) for (const observer of after) if (!before?.has(observer)) observer.onEnterView(id);
    if (before) for (const observer of before) if (!after?.has(observer)) observer.onLeaveView(id);
  }

  removeEntity(id: string) {
    const prev = this.entityCell.get(id);
    if (prev === undefined) return;
    this.cells.get(prev)?.delete(id);
    this.entityCell.delete(id);
    const obs = this.observers.get(prev);
    if (obs) for (const observer of obs) observer.onLeaveView(id);
  }

  /** Moves an observer's window. Emits enter/leave for the entities of the cells it gained/lost. */
  setObserver(observer: GridObserver, x: number, z: number) {
    const { cx, cz } = this.cellOf(x, z);
    const prev = this.observerCenter.get(observer);
    if (prev && prev.cx === cx && prev.cz === cz) return;
    const radius = this.viewCells;
    const inWindow = (center: { cx: number; cz: number } | undefined, x2: number, z2: number) =>
      !!center && Math.abs(x2 - center.cx) <= radius && Math.abs(z2 - center.cz) <= radius;

    if (prev) {
      for (let x2 = prev.cx - radius; x2 <= prev.cx + radius; x2++)
        for (let z2 = prev.cz - radius; z2 <= prev.cz + radius; z2++) {
          if (inWindow({ cx, cz }, x2, z2)) continue;
          const cellKey = key(x2, z2);
          this.observers.get(cellKey)?.delete(observer);
          const ents = this.cells.get(cellKey);
          if (ents) for (const id of ents) observer.onLeaveView(id);
        }
    }
    for (let x2 = cx - radius; x2 <= cx + radius; x2++)
      for (let z2 = cz - radius; z2 <= cz + radius; z2++) {
        if (inWindow(prev, x2, z2)) continue;
        const cellKey = key(x2, z2);
        let obs = this.observers.get(cellKey);
        if (!obs) this.observers.set(cellKey, (obs = new Set()));
        obs.add(observer);
        const ents = this.cells.get(cellKey);
        if (ents) for (const id of ents) observer.onEnterView(id);
      }
    this.observerCenter.set(observer, { cx, cz });
  }

  removeObserver(observer: GridObserver) {
    const center = this.observerCenter.get(observer);
    if (!center) return;
    const radius = this.viewCells;
    for (let x2 = center.cx - radius; x2 <= center.cx + radius; x2++)
      for (let z2 = center.cz - radius; z2 <= center.cz + radius; z2++) {
        this.observers.get(key(x2, z2))?.delete(observer);
      }
    this.observerCenter.delete(observer);
  }

  /** Observers that currently see the cell containing (x, z). */
  observersAt(x: number, z: number): ReadonlySet<GridObserver> | undefined {
    const { cx, cz } = this.cellOf(x, z);
    return this.observers.get(key(cx, cz));
  }

  /** Entity ids within `radius` cells-worth of (x, z). Caller filters by exact distance. */
  *query(x: number, z: number, radius: number): Generator<string> {
    const min = this.cellOf(x - radius, z - radius);
    const max = this.cellOf(x + radius, z + radius);
    for (let cx = min.cx; cx <= max.cx; cx++)
      for (let cz = min.cz; cz <= max.cz; cz++) {
        const set = this.cells.get(key(cx, cz));
        if (set) yield* set;
      }
  }
}
