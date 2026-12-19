// master-gate unit tests (SENSOR side): the pure gating + crash-decision +
// state-file helpers. The SDK-coupled behavior (fs.watch, timer start/stop,
// the poll cycle) is verified by the deploy + owner test campaign; these cover
// the logic, including the user-initiated-off race the crash decision guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMaster, computePollEnabled, decideCrash, makeSensorPayload, parseSensor,
  isStarting, START_GRACE_MS,
} from '../bin/master-gate.mjs';

test('computePollEnabled: on unless master off or crashed', () => {
  assert.equal(computePollEnabled(true, false), true);
  assert.equal(computePollEnabled(true, true), false);    // crashed latches off
  assert.equal(computePollEnabled(false, false), false);  // master off -> true performance mode
  assert.equal(computePollEnabled(false, true), false);
});

test('decideCrash: only intended-on + dead is a crash', () => {
  assert.equal(decideCrash(true, false), true);     // on + dead -> crash (amber)
  assert.equal(decideCrash(false, false), false);   // off + dead -> expected (no amber)
  assert.equal(decideCrash(null, false), false);    // unreadable intent -> safe: no crash
  assert.equal(decideCrash(true, true), false);     // on + alive -> fine
  assert.equal(decideCrash(false, true), false);
  assert.equal(decideCrash(null, true), false);
});

test('the user-off race guard: intent is RE-READ at detection time', () => {
  // Owner taps master OFF: the toggle writes intended=off BEFORE HWiNFO finishes
  // stopping. The sensor's next dead-cycle re-reads intent -> 'off' -> NOT a
  // crash (no spurious amber). decideCrash(false, false) is that re-read.
  assert.equal(decideCrash(false, false), false);
  assert.equal(decideCrash(true, false), true);    // genuinely on + dead = crash
});

test('isStarting: a recent master-on means HWiNFO is STARTING, not crashed (desync fix 1)', () => {
  assert.equal(isStarting(true, 0), true);                  // just tapped on
  assert.equal(isStarting(true, 5000), true);               // within grace
  assert.equal(isStarting(true, START_GRACE_MS - 1), true);
  assert.equal(isStarting(true, START_GRACE_MS), false);    // past grace -> genuine crash
  assert.equal(isStarting(true, START_GRACE_MS + 1), false);
  assert.equal(isStarting(false, 0), false);                // intent off -> not "starting"
  assert.equal(isStarting(null, 0), false);                 // unknown intent -> not "starting"
  assert.equal(isStarting(false, 999999), false);
});

test('parseMaster surfaces updatedAt so the grace window computes sinceMaster (regression: the 22:58Z false-crash)', () => {
  // The grace path in evaluateMasterGate is: readMasterFile() -> m.updatedAt ->
  // sinceMaster -> isStarting. parseMaster MUST surface updatedAt as a
  // first-class field or sinceMaster = Infinity and the grace NEVER fires --
  // the bug the owner's 22:58Z retest exposed (dead-during-launch probes were
  // misread as CRASH on every master-on tap). This test walks the real path.
  const now = Date.now();
  const recent = new Date(now - 50).toISOString();   // master written 50 ms ago
  const m = parseMaster(JSON.stringify({ intended: 'on', masterGen: 5, updatedAt: recent }));
  assert.equal(m.updatedAt, recent);
  const sinceMaster = m && m.updatedAt ? now - Date.parse(m.updatedAt) : Infinity;
  assert.ok(sinceMaster >= 0 && sinceMaster < 1000, 'sinceMaster ~50ms, got ' + sinceMaster);
  assert.equal(isStarting(m.intended, sinceMaster), true);   // grace FIRES (no false crash)
  // A stale master write (older than the grace) is a genuine crash, not starting:
  const stale = new Date(now - 60000).toISOString();
  const m2 = parseMaster(JSON.stringify({ intended: 'on', masterGen: 6, updatedAt: stale }));
  const since2 = m2 && m2.updatedAt ? now - Date.parse(m2.updatedAt) : Infinity;
  assert.equal(isStarting(m2.intended, since2), false);
  // Missing updatedAt -> null (grace falls back to Infinity; never a spurious grace):
  assert.equal(parseMaster('{"intended":"on","masterGen":7}').updatedAt, null);
});

test('parseMaster: intended on/off/null + masterGen defaults', () => {
  assert.equal(parseMaster('{"intended":"on","masterGen":2}').intended, true);
  assert.equal(parseMaster('{"intended":"off","masterGen":5}').intended, false);
  assert.equal(parseMaster('{"intended":"weird"}').intended, null);
  assert.equal(parseMaster('{"intended":"on"}').masterGen, 0);
  assert.equal(parseMaster('garbage'), null);
});

test('makeSensorPayload + parseSensor round-trip', () => {
  const p = makeSensorPayload(true, 9);
  assert.equal(p.alive, true);
  assert.equal(p.crashedGen, 9);
  assert.ok(p.updatedAt);
  const back = parseSensor(JSON.stringify(p));
  assert.equal(back.alive, true);
  assert.equal(back.crashedGen, 9);
  assert.equal(parseSensor('nope'), null);
});