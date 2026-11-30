import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { ts } from '../../../src/compiler.mjs';
import {
  buildOrderKeys,
  buildOrderTrace,
  buildSpatialTrace,
  canonicalHash,
  compareRenderOrder,
  runOrderTrace,
  runSpatialTrace,
} from './workload.mjs';

const directory = path.dirname(new URL(import.meta.url).pathname);
const manifestPath = path.join(directory, 'manifest.json');
const sceneManifestPath = path.resolve(directory, '..', 'scene-manifest.json');

const gitBlobHash = (buffer) => createHash('sha1')
  .update('blob ' + buffer.length + '\0')
  .update(buffer)
  .digest('hex');

const importText = (text) => import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'));

function readManifest() {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

export function verifyFrozenProvenance() {
  const manifest = readManifest();
  const sceneManifest = JSON.parse(fs.readFileSync(sceneManifestPath, 'utf8'));
  assert.equal(sceneManifest.commit, manifest.upstream.commit, 'scene-manifest commit changed');
  const entries = [...sceneManifest.files, ...sceneManifest.tests];
  for (const name of ['spatialGridIndex.ts', 'renderOrderIndex.ts', 'sceneCore.ts', 'sceneEngine.ts']) {
    const rel = 'apps/frontend/src/scene/' + name;
    const entry = entries.find((candidate) => candidate.path === rel);
    assert(entry, 'scene-manifest missing ' + rel);
    assert.equal(entry.blob, manifest.upstream.sources[name], rel + ' pinned blob changed');
  }
  for (const name of ['spatialGridIndex.ts', 'renderOrderIndex.ts']) {
    const bytes = fs.readFileSync(path.join(directory, 'upstream', name));
    assert.equal(gitBlobHash(bytes), manifest.upstream.sources[name], name + ' frozen fixture blob mismatch');
  }
  return manifest;
}

export function verifyFrozenWorkload(manifest = readManifest()) {
  const spatialTrace = buildSpatialTrace();
  const orderKeys = buildOrderKeys();
  const orderTrace = buildOrderTrace(orderKeys);
  assert.equal(canonicalHash(spatialTrace), manifest.workload.spatialTraceSha256, 'spatial trace changed');
  assert.equal(canonicalHash(orderKeys), manifest.workload.orderKeysSha256, 'order keys changed');
  assert.equal(canonicalHash(orderTrace), manifest.workload.orderTraceSha256, 'order trace changed');
  assert.equal(spatialTrace.length, manifest.workload.spatialPublicOperations, 'spatial denominator changed');
  assert.equal(orderTrace.length, manifest.workload.orderPublicOperations, 'order denominator changed');
  return { spatialTrace, orderKeys, orderTrace };
}

export async function loadV8Factories() {
  const spatialSource = fs.readFileSync(path.join(directory, 'upstream', 'spatialGridIndex.ts'), 'utf8');
  const renderSource = fs.readFileSync(path.join(directory, 'upstream', 'renderOrderIndex.ts'), 'utf8');
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
  const spatialJs = ts.transpileModule(spatialSource, { compilerOptions }).outputText;
  const importLine = 'import { compareRenderOrder, type RenderOrderKey } from "@collaborative-whiteboard/shared";';
  const dependencyAdapter = [
    'type RenderOrderKey = { lamport: number; opId: string; sourceIndex: number; subIndex: number };',
    'const compareCommandIds = (leftId: string, rightId: string): number => {',
    '  if (leftId === rightId) return 0;',
    '  if (/\\P{ASCII}/u.test(leftId) || /\\P{ASCII}/u.test(rightId)) {',
    '    const encoder = new TextEncoder(); const left = encoder.encode(leftId); const right = encoder.encode(rightId);',
    '    for (let i = 0; i < Math.min(left.length, right.length); i += 1) if (left[i] !== right[i]) return left[i]! - right[i]!;',
    '    return left.length - right.length;',
    '  }',
    '  return leftId < rightId ? -1 : 1;',
    '};',
    'const compareRenderOrder = (left: RenderOrderKey, right: RenderOrderKey): number => {',
    '  if (left.lamport !== right.lamport) return left.lamport - right.lamport;',
    '  const idOrder = compareCommandIds(left.opId, right.opId); if (idOrder !== 0) return idOrder;',
    '  if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex;',
    '  return left.subIndex - right.subIndex;',
    '};',
  ].join('\n');
  assert(renderSource.includes(importLine), 'render-order dependency import changed');
  const renderAdapted = renderSource.replace(importLine, dependencyAdapter);
  const renderJs = ts.transpileModule(renderAdapted, { compilerOptions }).outputText;
  const spatialModule = await importText(spatialJs);
  const renderModule = await importText(renderJs);
  assert.equal(typeof spatialModule.SpatialGridIndex, 'function');
  assert.equal(typeof renderModule.RenderOrderIndex, 'function');
  return {
    label: 'v8Original',
    createSpatialGridIndex: () => new spatialModule.SpatialGridIndex(),
    createRenderOrderIndex: (keyFor, blockSize) => new renderModule.RenderOrderIndex(keyFor, blockSize),
  };
}

function assertFactoryShape(factory) {
  assert.equal(typeof factory.createSpatialGridIndex, 'function', 'adapter must export createSpatialGridIndex');
  assert.equal(typeof factory.createRenderOrderIndex, 'function', 'adapter must export createRenderOrderIndex');
  const spatial = factory.createSpatialGridIndex();
  for (const method of ['clear', 'addAtom', 'query', 'getElementAtomRefs', 'reindexElement', 'stats']) {
    assert.equal(typeof spatial[method], 'function', 'spatial adapter missing ' + method);
  }
  const order = factory.createRenderOrderIndex(() => ({ lamport: 0, opId: 'probe', sourceIndex: 0, subIndex: 0 }), 4);
  for (const method of ['clear', 'insert', 'forEach', 'refs', 'lastRef', 'toArray']) {
    assert.equal(typeof order[method], 'function', 'order adapter missing ' + method);
  }
  assert.equal(typeof order.blockCount, 'number', 'order adapter missing blockCount getter');
}

export async function loadNativeFactories(adapterPath) {
  if (!adapterPath) throw new Error('native adapter path is required');
  const module = await import(pathToFileURL(path.resolve(adapterPath)).href);
  const factory = {
    label: module.label || 'axsNative',
    createSpatialGridIndex: module.createSpatialGridIndex,
    createRenderOrderIndex: module.createRenderOrderIndex,
  };
  assertFactoryShape(factory);
  return factory;
}

export function assertOracleInvariants(v8Factory, workload) {
  const spatial = runSpatialTrace(v8Factory.createSpatialGridIndex, workload.spatialTrace, true);
  assert.equal(spatial.snapshots.length, workload.spatialTrace.length);
  const firstStatsStep = workload.spatialTrace.findIndex((step) => step.op === 'stats');
  assert(firstStatsStep >= 0);
  assert.equal(spatial.snapshots[firstStatsStep].stats.chunks, 7, 'expected split/dense/large/edge chunk layout');
  assert.equal(spatial.snapshots[firstStatsStep].stats.largeChunks, 1, 'large chunk path must be exercised');
  const clearStep = workload.spatialTrace.findIndex((step) => step.op === 'clear');
  assert(clearStep >= 0);
  assert.deepEqual(spatial.snapshots[clearStep].stats, { chunks: 0, gridReferences: 0, largeChunks: 0 });
  assert.deepEqual(spatial.snapshots.at(-1).afterClear, [999], 'clear/reuse identity path changed');
  assert(spatial.reindexBoundsLookups > 0, 'reindex callback was not exercised');

  const order = runOrderTrace(
    v8Factory.createRenderOrderIndex,
    workload.orderKeys,
    workload.orderTrace,
    true,
    readManifest().workload.orderBlockSize,
  );
  assert.equal(order.snapshots.length, workload.orderTrace.length);
  const firstRefsStep = workload.orderTrace.findIndex((step) => step.op === 'refs');
  const firstRefs = order.snapshots[firstRefsStep].refs;
  assert.equal(firstRefs.length, workload.orderKeys.length);
  assert.equal(new Set(firstRefs).size, workload.orderKeys.length, 'refs lost stable identities');
  for (let i = 1; i < firstRefs.length; i += 1) {
    assert(compareRenderOrder(workload.orderKeys[firstRefs[i - 1]], workload.orderKeys[firstRefs[i]]) <= 0, 'render order is not monotonic');
  }
  assert(order.snapshots[firstRefsStep].blockCount > 1, 'block split path was not exercised');
  return { spatial, order };
}

function compareAgainstOracle(name, candidateFactory, v8Oracle, workload, blockSize) {
  const spatial = runSpatialTrace(candidateFactory.createSpatialGridIndex, workload.spatialTrace, true);
  assert.deepEqual(spatial.snapshots, v8Oracle.spatial.snapshots, name + ' spatial snapshots diverged');
  assert.equal(spatial.checksum, v8Oracle.spatial.checksum, name + ' spatial checksum diverged');
  assert.equal(spatial.reindexBoundsLookups, v8Oracle.spatial.reindexBoundsLookups, name + ' reindex lookup count diverged');
  const order = runOrderTrace(candidateFactory.createRenderOrderIndex, workload.orderKeys, workload.orderTrace, true, blockSize);
  assert.deepEqual(order.snapshots, v8Oracle.order.snapshots, name + ' render-order snapshots diverged');
  assert.equal(order.checksum, v8Oracle.order.checksum, name + ' render-order checksum diverged');
}

function stats(samples, operations) {
  const sorted = [...samples].sort((a, b) => a - b);
  const medianMsPerTrace = sorted[Math.floor(sorted.length / 2)];
  return {
    medianMsPerTrace,
    minMsPerTrace: sorted[0],
    maxMsPerTrace: sorted.at(-1),
    operationsPerSecond: operations / (medianMsPerTrace / 1000),
    samplesMsPerTrace: samples,
  };
}

function timeWorkload(runTrace, operations, samples, iterations) {
  for (let i = 0; i < 3; i += 1) runTrace();
  const values = [];
  let checksum = 0;
  for (let sample = 0; sample < samples; sample += 1) {
    const start = performance.now();
    for (let iteration = 0; iteration < iterations; iteration += 1) checksum ^= runTrace().checksum;
    values.push((performance.now() - start) / iterations);
  }
  return { ...stats(values, operations), checksum: checksum >>> 0 };
}

function parseArgs(argv) {
  const result = { samples: 9, iterations: 25, nativeAdapter: null, report: null };
  for (const arg of argv) {
    if (arg.startsWith('--samples=')) result.samples = Number(arg.slice('--samples='.length));
    else if (arg.startsWith('--iterations=')) result.iterations = Number(arg.slice('--iterations='.length));
    else if (arg.startsWith('--native-adapter=')) result.nativeAdapter = arg.slice('--native-adapter='.length);
    else if (arg.startsWith('--report=')) result.report = arg.slice('--report='.length);
    else throw new Error('unknown argument: ' + arg);
  }
  assert(Number.isInteger(result.samples) && result.samples > 0, 'samples must be a positive integer');
  assert(Number.isInteger(result.iterations) && result.iterations > 0, 'iterations must be a positive integer');
  return result;
}

export async function runBenchmark(options = {}) {
  const args = { samples: 9, iterations: 25, nativeAdapter: null, report: null, ...options };
  const manifest = verifyFrozenProvenance();
  const workload = verifyFrozenWorkload(manifest);
  const v8 = await loadV8Factories();
  assertFactoryShape(v8);
  const oracle = assertOracleInvariants(v8, workload);
  const factories = [v8];
  if (args.nativeAdapter) {
    const native = await loadNativeFactories(args.nativeAdapter);
    compareAgainstOracle(native.label, native, oracle, workload, manifest.workload.orderBlockSize);
    factories.push(native);
  }
  const results = {};
  for (const factory of factories) {
    results[factory.label] = {
      spatial: timeWorkload(
        () => runSpatialTrace(factory.createSpatialGridIndex, workload.spatialTrace, false),
        workload.spatialTrace.length,
        args.samples,
        args.iterations,
      ),
      renderOrder: timeWorkload(
        () => runOrderTrace(factory.createRenderOrderIndex, workload.orderKeys, workload.orderTrace, false, manifest.workload.orderBlockSize),
        workload.orderTrace.length,
        args.samples,
        args.iterations,
      ),
    };
  }
  const report = {
    version: 1,
    upstream: manifest.upstream,
    workload: {
      ...manifest.workload,
      spatialReindexBoundsLookups: oracle.spatial.reindexBoundsLookups,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: os.cpus()[0]?.model || null,
    },
    method: {
      samples: args.samples,
      iterationsPerSample: args.iterations,
      warmups: 3,
      timingScope: 'fresh class instance plus the complete frozen public-operation trace',
      correctnessScope: 'V8 oracle snapshot after every trace entry; native adapters must match every snapshot before timing',
    },
    results,
  };
  if (args.report) {
    const reportPath = path.resolve(args.report);
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const report = await runBenchmark(parseArgs(process.argv.slice(2)));
  console.log('SCENE_SEQUENCE_REPORT ' + JSON.stringify(report));
}
