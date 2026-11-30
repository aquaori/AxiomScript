import { createHash } from 'node:crypto';

export const cellBounds = (cellX, cellY = 0) => ({
  minX: (cellX + 0.1) / 32,
  minY: (cellY + 0.1) / 32,
  maxX: (cellX + 0.9) / 32,
  maxY: (cellY + 0.9) / 32,
  width: 0.8 / 32,
  height: 0.8 / 32,
});

export const compareCommandIds = (leftId, rightId) => {
  if (leftId === rightId) return 0;
  if (/\P{ASCII}/u.test(leftId) || /\P{ASCII}/u.test(rightId)) {
    const encoder = new TextEncoder();
    const left = encoder.encode(leftId);
    const right = encoder.encode(rightId);
    for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
      if (left[i] !== right[i]) return left[i] - right[i];
    }
    return left.length - right.length;
  }
  return leftId < rightId ? -1 : 1;
};

export const compareRenderOrder = (left, right) => {
  if (left.lamport !== right.lamport) return left.lamport - right.lamport;
  const idOrder = compareCommandIds(left.opId, right.opId);
  if (idOrder !== 0) return idOrder;
  if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex;
  return left.subIndex - right.subIndex;
};

export function buildSpatialTrace() {
  const trace = [];
  for (let cell = 0; cell < 17; cell += 1) trace.push({ op: 'addAtom', elementId: 'split', ref: cell, bounds: cellBounds(cell, 0) });
  trace.push({ op: 'query', bounds: cellBounds(0, 0) });
  trace.push({ op: 'query', bounds: cellBounds(16, 0) });
  trace.push({ op: 'getElementAtomRefs', elementId: 'split' });
  for (let i = 0; i < 70; i += 1) trace.push({ op: 'addAtom', elementId: 'dense', ref: 100 + i, bounds: cellBounds(5, 5) });
  trace.push({ op: 'query', bounds: cellBounds(5, 5) });
  trace.push({ op: 'getElementAtomRefs', elementId: 'dense' });
  trace.push({ op: 'addAtom', elementId: 'large', ref: 200, bounds: { minX: 0.05, minY: 0.05, maxX: 0.95, maxY: 0.95, width: 0.9, height: 0.9 } });
  trace.push({ op: 'addAtom', elementId: 'edge-low', ref: 201, bounds: { minX: -0.5, minY: -0.5, maxX: -0.2, maxY: -0.2, width: 0.3, height: 0.3 } });
  trace.push({ op: 'addAtom', elementId: 'edge-high', ref: 202, bounds: { minX: 1.2, minY: 1.2, maxX: 1.4, maxY: 1.4, width: 0.2, height: 0.2 } });
  trace.push({ op: 'query', bounds: cellBounds(12, 12) });
  trace.push({ op: 'stats' });
  trace.push({ op: 'reindexElement', elementId: 'split', mode: 'mirror-row-10' });
  trace.push({ op: 'query', bounds: cellBounds(0, 0) });
  trace.push({ op: 'query', bounds: cellBounds(31, 10) });
  trace.push({ op: 'getElementAtomRefs', elementId: 'split' });
  for (let i = 0; i < 132; i += 1) {
    trace.push({ op: 'addAtom', elementId: 'fan-' + String(i).padStart(3, '0'), ref: 300 + i, bounds: cellBounds(i % 32, 12 + (i % 4)) });
  }
  trace.push({ op: 'query', bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 } });
  trace.push({ op: 'stats' });
  trace.push({ op: 'reindexElement', elementId: 'dense', mode: 'wide' });
  trace.push({ op: 'query', bounds: cellBounds(31, 31) });
  trace.push({ op: 'stats' });
  trace.push({ op: 'clear' });
  trace.push({ op: 'stats' });
  trace.push({ op: 'query', bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 } });
  trace.push({ op: 'addAtom', elementId: 'after-clear', ref: 999, bounds: cellBounds(7, 7) });
  trace.push({ op: 'getElementAtomRefs', elementId: 'after-clear' });
  trace.push({ op: 'query', bounds: cellBounds(7, 7) });
  trace.push({ op: 'stats' });
  return trace;
}

export function buildOrderKeys() {
  return Array.from({ length: 96 }, (_, ref) => ({
    lamport: (ref * 37) % 23,
    opId: 'op-' + String((ref * 17) % 29).padStart(2, '0'),
    sourceIndex: ref % 4,
    subIndex: (ref * 3) % 5,
  }));
}

export function buildOrderTrace(keys = buildOrderKeys()) {
  const trace = [];
  for (let i = 0; i < keys.length; i += 1) {
    trace.push({ op: 'insert', ref: (i * 73) % keys.length });
    if ((i + 1) % 12 === 0) {
      trace.push({ op: 'lastRef' }, { op: 'blockCount' }, { op: 'toArray' });
    }
  }
  trace.push({ op: 'refs' }, { op: 'forEach' }, { op: 'toArray' }, { op: 'clear' }, { op: 'blockCount' }, { op: 'toArray' });
  const sorted = Array.from({ length: keys.length }, (_, ref) => ref).sort((a, b) => compareRenderOrder(keys[a], keys[b]));
  for (const ref of sorted) trace.push({ op: 'insert', ref });
  trace.push({ op: 'refs' }, { op: 'forEach' }, { op: 'lastRef' }, { op: 'blockCount' }, { op: 'toArray' });
  return trace;
}

export const canonicalHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function spatialBoundsFor(mode, ref) {
  if (mode === 'mirror-row-10') return cellBounds(31 - (ref % 17), 10);
  if (mode === 'wide') return { minX: 0.02, minY: 0.02, maxX: 0.98, maxY: 0.98, width: 0.96, height: 0.96 };
  throw new Error('Unknown reindex mode: ' + mode);
}

const checksumArray = (values) => values.reduce((sum, value) => ((sum * 33) ^ (value >>> 0)) >>> 0, 2166136261 >>> 0);

function snapshotSpatial(index) {
  const probes = [cellBounds(0, 0), cellBounds(5, 5), cellBounds(31, 10), cellBounds(31, 31)];
  return {
    stats: index.stats(),
    split: index.getElementAtomRefs('split'),
    dense: index.getElementAtomRefs('dense'),
    afterClear: index.getElementAtomRefs('after-clear'),
    probes: probes.map((bounds) => index.query(bounds)),
  };
}

export function runSpatialTrace(createIndex, trace = buildSpatialTrace(), capture = false) {
  const index = createIndex();
  const snapshots = capture ? [] : null;
  let checksum = 0;
  let reindexBoundsLookups = 0;
  for (const step of trace) {
    let result;
    if (step.op === 'addAtom') result = index.addAtom(step.elementId, step.ref, step.bounds);
    else if (step.op === 'query') result = index.query(step.bounds);
    else if (step.op === 'getElementAtomRefs') result = index.getElementAtomRefs(step.elementId);
    else if (step.op === 'reindexElement') result = index.reindexElement(step.elementId, (ref) => { reindexBoundsLookups += 1; return spatialBoundsFor(step.mode, ref); });
    else if (step.op === 'stats') result = index.stats();
    else if (step.op === 'clear') result = index.clear();
    else throw new Error('Unknown spatial operation: ' + step.op);
    if (Array.isArray(result)) checksum ^= checksumArray(result);
    else if (result && result.atomRefs) checksum ^= checksumArray(result.atomRefs) ^ result.gridCells;
    else if (result && result.chunks !== undefined) checksum ^= result.chunks ^ result.gridReferences ^ result.largeChunks;
    if (snapshots) snapshots.push(snapshotSpatial(index));
  }
  return { index, snapshots, checksum: checksum >>> 0, reindexBoundsLookups };
}

function snapshotOrder(index) {
  return { array: index.toArray(), refs: [...index.refs()], lastRef: index.lastRef() ?? null, blockCount: index.blockCount };
}

export function runOrderTrace(createIndex, keys = buildOrderKeys(), trace = buildOrderTrace(keys), capture = false, blockSize = 4) {
  const index = createIndex((ref) => keys[ref], blockSize);
  const snapshots = capture ? [] : null;
  let checksum = 0;
  for (const step of trace) {
    let result;
    if (step.op === 'insert') result = index.insert(step.ref);
    else if (step.op === 'clear') result = index.clear();
    else if (step.op === 'lastRef') result = index.lastRef();
    else if (step.op === 'blockCount') result = index.blockCount;
    else if (step.op === 'toArray') result = index.toArray();
    else if (step.op === 'refs') result = [...index.refs()];
    else if (step.op === 'forEach') { const values = []; index.forEach((ref) => values.push(ref)); result = values; }
    else throw new Error('Unknown order operation: ' + step.op);
    if (Array.isArray(result)) checksum ^= checksumArray(result);
    else if (typeof result === 'number') checksum ^= result >>> 0;
    if (snapshots) snapshots.push(snapshotOrder(index));
  }
  return { index, snapshots, checksum: checksum >>> 0 };
}
