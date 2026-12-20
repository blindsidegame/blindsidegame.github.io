// Maps, grid queries, line of sight, pathfinding and collision.
// Legend: '#' wall, 'x' crate (low, still blocks movement and sight),
// '.' floor, 'A' assassin spawn, 'G' guard spawn.

export const MAPS = [
  {
    name: 'Warehouse',
    rows: [
      '########################',
      '#A.....#.......#.......#',
      '#......#..xx...#...G...#',
      '#..xx..#..xx...........#',
      '#......#.......#..xx...#',
      '#...........x..#..xx...#',
      '####..####..x..####..###',
      '#.........#............#',
      '#..G......#....xx......#',
      '#.........#....xx...G..#',
      '#..####...#............#',
      '#.........######..######',
      '#...x.....#............#',
      '#...x.....#..x.....x...#',
      '#.........#..x..G..x...#',
      '#####..####.......xx...#',
      '#..............#.......#',
      '#..xx..........#..###..#',
      '#..xx...G......#.......#',
      '#..........#####...G...#',
      '###..#######...........#',
      '#....#.......xx...######',
      '#.G..#.......xx........#',
      '#....#..G..........x...#',
      '#..........#.......x...#',
      '#.....xx...#...........#',
      '#.....xx...#####..##..##',
      '#.......G..#...........#',
      '#..........#......G...A#',
      '########################',
    ],
  },
  {
    name: 'Offices',
    rows: [
      '######################',
      '#A......#.....#......#',
      '#..xx...#..G..#..x...#',
      '#..xx.........#..x...#',
      '#.......#.....#......#',
      '###.#####.....####.###',
      '#.........xx.........#',
      '#...G.....xx.....G...#',
      '#....................#',
      '#.####.###....###.####',
      '#.#......#....#......#',
      '#.#..xx..#....#..xx..#',
      '#.#..xx......G#..xx..#',
      '#.#......#....#......#',
      '#.####.###....###.####',
      '#....................#',
      '#..x.......G......x..#',
      '#..x..............x..#',
      '#######.##....##.#####',
      '#.......#......#.....#',
      '#..G....#..xx..#..G..#',
      '#.......#..xx..#.....#',
      '#..............#.....#',
      '###.#####......###.###',
      '#.........#..#.......#',
      '#..xx.....#..#...xx..#',
      '#..xx...G.......G....#',
      '#.........#..#.......#',
      '#.........#..#......A#',
      '######################',
    ],
  },
];

export class Grid {
  constructor(def) {
    const rows = def.rows;
    this.name = def.name;
    this.H = rows.length;
    this.W = rows[0].length;
    this.ox = -this.W / 2;
    this.oz = -this.H / 2;
    this.cells = new Uint8Array(this.W * this.H); // 0 floor, 1 wall, 2 crate
    this.spawnA = [];
    this.spawnG = [];
    this.floor = [];
    for (let j = 0; j < this.H; j++) {
      for (let i = 0; i < this.W; i++) {
        const ch = rows[j][i];
        let v = 0;
        if (ch === '#') v = 1;
        else if (ch === 'x') v = 2;
        this.cells[j * this.W + i] = v;
        if (v === 0) this.floor.push([i, j]);
        if (ch === 'A') this.spawnA.push(this.center(i, j));
        if (ch === 'G') this.spawnG.push(this.center(i, j));
      }
    }
  }

  center(i, j) { return [i + this.ox + 0.5, j + this.oz + 0.5]; }
  cellOf(x, z) { return [Math.floor(x - this.ox), Math.floor(z - this.oz)]; }
  get(i, j) {
    if (i < 0 || j < 0 || i >= this.W || j >= this.H) return 1;
    return this.cells[j * this.W + i];
  }
  blocked(i, j) { return this.get(i, j) !== 0; }
  blockedAt(x, z) { const [i, j] = this.cellOf(x, z); return this.blocked(i, j); }

  // Distance along (dx,dz) (unit vector) until a blocking cell, capped at maxD.
  raycast(x, z, dx, dz, maxD) {
    const gx = x - this.ox, gz = z - this.oz;
    let i = Math.floor(gx), j = Math.floor(gz);
    const si = dx > 0 ? 1 : -1, sj = dz > 0 ? 1 : -1;
    const tdx = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const tdz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
    let tx = dx !== 0 ? (dx > 0 ? (i + 1 - gx) : (gx - i)) * tdx : Infinity;
    let tz = dz !== 0 ? (dz > 0 ? (j + 1 - gz) : (gz - j)) * tdz : Infinity;
    let t = 0;
    for (let n = 0; n < 200; n++) {
      if (tx < tz) { t = tx; tx += tdx; i += si; } else { t = tz; tz += tdz; j += sj; }
      if (t >= maxD) return maxD;
      if (this.blocked(i, j)) return t;
    }
    return maxD;
  }

  los(x1, z1, x2, z2) {
    const dx = x2 - x1, dz = z2 - z1;
    const d = Math.hypot(dx, dz);
    if (d < 1e-4) return true;
    return this.raycast(x1, z1, dx / d, dz / d, d) >= d - 1e-3;
  }

  // Is a circle of radius r free of blocking cells?
  circleFree(x, z, r) {
    const [ci, cj] = this.cellOf(x, z);
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (let i = ci - 1; i <= ci + 1; i++) {
        if (!this.blocked(i, j)) continue;
        const minx = i + this.ox, minz = j + this.oz;
        const px = Math.max(minx, Math.min(x, minx + 1));
        const pz = Math.max(minz, Math.min(z, minz + 1));
        if ((px - x) ** 2 + (pz - z) ** 2 < r * r) return false;
      }
    }
    return true;
  }

  clearLine(x1, z1, x2, z2, r) {
    const d = Math.hypot(x2 - x1, z2 - z1);
    const n = Math.max(1, Math.ceil(d / 0.15));
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      if (!this.circleFree(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, r)) return false;
    }
    return true;
  }

  lineSafe(x1, z1, x2, z2, avoid) {
    const d = Math.hypot(x2 - x1, z2 - z1), n = Math.max(1, Math.ceil(d / 0.4));
    for (let k = 0; k <= n; k++) { const [i, j] = this.cellOf(x1 + ((x2 - x1) * k) / n, z1 + ((z2 - z1) * k) / n); if (avoid(i, j)) return false; }
    return true;
  }

  // Push a circle out of walls. Mutates and returns p ({x,z}).
  resolve(p, r) {
    for (let iter = 0; iter < 3; iter++) {
      const [ci, cj] = this.cellOf(p.x, p.z);
      let moved = false;
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (let i = ci - 1; i <= ci + 1; i++) {
          if (!this.blocked(i, j)) continue;
          const minx = i + this.ox, minz = j + this.oz;
          const px = Math.max(minx, Math.min(p.x, minx + 1));
          const pz = Math.max(minz, Math.min(p.z, minz + 1));
          let dx = p.x - px, dz = p.z - pz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= r * r) continue;
          if (d2 < 1e-8) {
            // centre inside the block: push toward nearest face
            const cx = minx + 0.5, cz = minz + 0.5;
            dx = p.x - cx; dz = p.z - cz;
            if (Math.abs(dx) > Math.abs(dz)) p.x = cx + Math.sign(dx || 1) * (0.5 + r);
            else p.z = cz + Math.sign(dz || 1) * (0.5 + r);
          } else {
            const d = Math.sqrt(d2);
            p.x = px + (dx / d) * r;
            p.z = pz + (dz / d) * r;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    return p;
  }

  nearestFloor(i, j) {
    if (!this.blocked(i, j)) return [i, j];
    let best = null, bd = Infinity;
    for (const [a, b] of this.floor) {
      const d = (a - i) ** 2 + (b - j) ** 2;
      if (d < bd) { bd = d; best = [a, b]; }
    }
    return best;
  }

  // A* over 8-connected cells (no corner cutting), then string-pulled.
  findPath(sx, sz, tx, tz, r = 0.3, opts = null) {
    const cost = opts && opts.cost, avoid = opts && opts.avoid;
    let [si, sj] = this.cellOf(sx, sz);
    let [ti, tj] = this.cellOf(tx, tz);
    [si, sj] = this.nearestFloor(si, sj);
    const tf = this.nearestFloor(ti, tj);
    const snapped = tf[0] !== ti || tf[1] !== tj;
    [ti, tj] = tf;
    const W = this.W, N = W * this.H;
    const start = sj * W + si, goal = tj * W + ti;
    const g = new Float32Array(N).fill(Infinity);
    const from = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const heap = [];
    const h = (k) => {
      const dx = Math.abs((k % W) - ti), dz = Math.abs(((k / W) | 0) - tj);
      return Math.max(dx, dz) + 0.4142 * Math.min(dx, dz);
    };
    const push = (k, f) => {
      heap.push([f, k]);
      let c = heap.length - 1;
      while (c > 0) {
        const p = (c - 1) >> 1;
        if (heap[p][0] <= heap[c][0]) break;
        [heap[p], heap[c]] = [heap[c], heap[p]]; c = p;
      }
    };
    const pop = () => {
      const top = heap[0], last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let c = 0;
        for (;;) {
          const l = 2 * c + 1, rr = l + 1;
          let m = c;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (rr < heap.length && heap[rr][0] < heap[m][0]) m = rr;
          if (m === c) break;
          [heap[m], heap[c]] = [heap[c], heap[m]]; c = m;
        }
      }
      return top;
    };
    g[start] = 0; push(start, h(start));
    const dirs = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],[1,1,1.4142],[1,-1,1.4142],[-1,1,1.4142],[-1,-1,1.4142]];
    let found = false;
    while (heap.length) {
      const [, k] = pop();
      if (closed[k]) continue;
      if (k === goal) { found = true; break; }
      closed[k] = 1;
      const ci = k % W, cj = (k / W) | 0;
      for (const [di, dj, c] of dirs) {
        const ni = ci + di, nj = cj + dj;
        if (this.blocked(ni, nj)) continue;
        if (di && dj && (this.blocked(ci + di, cj) || this.blocked(ci, cj + dj))) continue;
        const nk = nj * W + ni;
        if (closed[nk]) continue;
        const ng = g[k] + c + (cost ? cost(ni, nj) * c : 0);
        if (ng < g[nk]) { g[nk] = ng; from[nk] = k; push(nk, ng + h(nk)); }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let k = goal; k !== -1; k = from[k]) cells.push(k);
    cells.reverse();
    const pts = cells.map((k) => this.center(k % W, (k / W) | 0));
    // exact target if it was a floor cell and reachable in a straight line
    if (!snapped && this.circleFree(tx, tz, r)) pts[pts.length - 1] = [tx, tz];
    pts[0] = [sx, sz];
    // string pulling
    const out = [];
    let a = 0;
    while (a < pts.length - 1) {
      let b = pts.length - 1;
      while (b > a + 1 && !(this.clearLine(pts[a][0], pts[a][1], pts[b][0], pts[b][1], r * 0.95) && (!avoid || this.lineSafe(pts[a][0], pts[a][1], pts[b][0], pts[b][1], avoid)))) b--;
      out.push(pts[b]);
      a = b;
    }
    return out; // excludes start point
  }
}

function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rooms and corridors by recursive splitting, crates inside rooms, then any
// floor that can't be reached is filled in, so the map is always connected.
export function generateMap(seed) {
  const r = mulberry(seed * 7919 + 17);
  const ri = (a, b) => a + Math.floor(r() * (b - a + 1));
  const W = 22 + ri(0, 2) * 2, H = 28 + ri(0, 2) * 2;
  const g = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => (x === 0 || y === 0 || x === W - 1 || y === H - 1 ? '#' : '.')));
  const doors = [];
  const rooms = [];
  function split(x0, y0, x1, y1, depth) {
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const canV = w >= 11, canH = h >= 11;
    if (depth > 4 || (!canV && !canH) || (depth > 2 && r() < 0.18)) { rooms.push([x0, y0, x1, y1]); return; }
    const vert = canV && (!canH || (w > h ? r() < 0.8 : r() < 0.3));
    if (vert) {
      const sx = ri(x0 + 4, x1 - 4);
      for (let y = y0; y <= y1; y++) g[y][sx] = '#';
      const nd = h > 12 ? 2 : 1;
      for (let d = 0; d < nd; d++) { const dy = ri(y0 + (d ? Math.floor(h / 2) : 0), Math.min(y1 - 1, y0 + (d ? h - 2 : Math.floor(h / 2) - 1))); doors.push([sx, dy], [sx, dy + 1]); }
      split(x0, y0, sx - 1, y1, depth + 1); split(sx + 1, y0, x1, y1, depth + 1);
    } else {
      const sy = ri(y0 + 4, y1 - 4);
      for (let x = x0; x <= x1; x++) g[sy][x] = '#';
      const nd = w > 12 ? 2 : 1;
      for (let d = 0; d < nd; d++) { const dx = ri(x0 + (d ? Math.floor(w / 2) : 0), Math.min(x1 - 1, x0 + (d ? w - 2 : Math.floor(w / 2) - 1))); doors.push([dx, sy], [dx + 1, sy]); }
      split(x0, y0, x1, sy - 1, depth + 1); split(x0, sy + 1, x1, y1, depth + 1);
    }
  }
  split(1, 1, W - 2, H - 2, 0);
  for (const [x, y] of doors) g[y][x] = '.';
  // crates: keep a clear ring around each door
  const nearDoor = (x, y) => doors.some(([a, b]) => Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1);
  for (const [x0, y0, x1, y1] of rooms) {
    const n = (x1 - x0) * (y1 - y0) > 40 ? ri(1, 2) : r() < 0.6 ? 1 : 0;
    for (let k = 0; k < n; k++) {
      const cw = ri(1, 2), ch = ri(1, 2);
      if (x1 - x0 - 2 < cw || y1 - y0 - 2 < ch) continue;
      const cx = ri(x0 + 2, x1 - 1 - cw), cy = ri(y0 + 2, y1 - 1 - ch);
      let ok = true;
      for (let y = cy - 1; y <= cy + ch; y++) for (let x = cx - 1; x <= cx + cw; x++) if (nearDoor(x, y)) ok = false;
      if (!ok) continue;
      for (let y = cy; y < cy + ch; y++) for (let x = cx; x < cx + cw; x++) g[y][x] = 'x';
    }
  }
  // connectivity: flood from the biggest region, fill the rest
  const seen = new Uint8Array(W * H);
  let best = null;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    if (g[y][x] !== '.' || seen[y * W + x]) continue;
    const comp = [], q = [[x, y]]; seen[y * W + x] = 1;
    while (q.length) {
      const [a, b] = q.pop(); comp.push([a, b]);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = a + dx, ny = b + dy;
        if (g[ny][nx] === '.' && !seen[ny * W + nx]) { seen[ny * W + nx] = 1; q.push([nx, ny]); }
      }
    }
    if (!best || comp.length > best.length) best = comp;
  }
  const keep = new Set(best.map(([a, b]) => b * W + a));
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) if (g[y][x] === '.' && !keep.has(y * W + x)) g[y][x] = '#';
  // spawns: two assassin corners, guards spread out
  const floor = best;
  const corner = (cx, cy) => floor.reduce((m, c) => (Math.hypot(c[0] - cx, c[1] - cy) < Math.hypot(m[0] - cx, m[1] - cy) ? c : m));
  const As = [corner(1, 1), corner(W - 2, H - 2)];
  for (const [x, y] of As) g[y][x] = 'A';
  const Gs = [];
  const pool = floor.slice().sort(() => r() - 0.5);
  for (const c of pool) {
    if (Gs.length >= 12) break;
    if (As.some((a) => Math.hypot(a[0] - c[0], a[1] - c[1]) < 8)) continue;
    if (Gs.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1]) < 4.2)) continue;
    Gs.push(c);
  }
  for (const [x, y] of Gs) g[y][x] = 'G';
  const names = ['Depot', 'Compound', 'Yard', 'Archive', 'Plant', 'Bunker', 'Vault', 'Docks'];
  return { name: names[seed % names.length] + ' ' + seed, rows: g.map((row) => row.join('')) };
}
