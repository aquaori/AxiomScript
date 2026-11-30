import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertOracleInvariants,
  loadV8Factories,
  verifyFrozenProvenance,
  verifyFrozenWorkload,
} from './run.mjs';

test('pinned V8 source and frozen operation traces remain exact', async () => {
  const manifest = verifyFrozenProvenance();
  const workload = verifyFrozenWorkload(manifest);
  assert.equal(workload.spatialTrace.length, 245);
  assert.equal(workload.orderTrace.length, 227);
  const v8 = await loadV8Factories();
  const oracle = assertOracleInvariants(v8, workload);
  assert.equal(oracle.spatial.snapshots.length, 245);
  assert.equal(oracle.order.snapshots.length, 227);
});

test('V8 oracle is deterministic across complete operation-sequence replays', async () => {
  const manifest = verifyFrozenProvenance();
  const workload = verifyFrozenWorkload(manifest);
  const v8 = await loadV8Factories();
  const first = assertOracleInvariants(v8, workload);
  const second = assertOracleInvariants(v8, workload);
  assert.deepEqual(second.spatial.snapshots, first.spatial.snapshots);
  assert.deepEqual(second.order.snapshots, first.order.snapshots);
  assert.equal(second.spatial.checksum, first.spatial.checksum);
  assert.equal(second.order.checksum, first.order.checksum);
});
