// master-gate.mjs — pure helpers for the HWiNFO master-gate channel
// (SENSOR side). NO SDK / NO filesystem side effects in here — plugin.js does
// the IO; these functions are pure so they are unit-testable.
//
// The sensor plugin READS the channel's hwinfo-master.txt {intended, masterGen}
// (written by the master-toggle plugin) to gate its polling: no heartbeat and
// no probes while the master is intended OFF ("true performance mode", owner
// 2026-12-19). The sensor plugin WRITES hwinfo-sensor.txt {alive, crashedGen}
// (watched by the toggle plugin): on a crash — intended ON but HWiNFO dead — it
// bumps crashedGen so the toggle repaints its master tile amber (offline). The
// channel location is portable (see plugin.js STATE_DIR).

export function parseMaster(text) {
  try {
    const o = JSON.parse(text);
    const intended = o.intended === 'on' ? true : (o.intended === 'off' ? false : null);
    const masterGen = Number.isFinite(o.masterGen) ? o.masterGen : 0;
    // Surface updatedAt so the START grace can compute how long ago the last
    // master write happened (m.updatedAt). Without this the grace read
    // m.updatedAt === undefined -> sinceMaster = Infinity -> isStarting always
    // false -> a dead-during-launch probe was misread as a CRASH (the exact
    // false-crash the grace exists to prevent; owner retest 2026-12-19 ~22:58Z).
    const updatedAt = typeof o.updatedAt === 'string' ? o.updatedAt : null;
    return { intended, masterGen, updatedAt, raw: o };
  } catch (e) { return null; }
}

// Polling is enabled only when the master is intended ON and we are not in a
// latched crash state. masterOn defaults true when the file is unreadable —
// safe: the tiles keep working until the owner explicitly turns the master off.
export function computePollEnabled(masterOn, crashed) {
  return masterOn === true && crashed !== true;
}

// Crash decision: signal a crash (bump crashedGen) only when the master is
// intended ON but HWiNFO is dead. `intendedFresh` is the intent RE-READ at
// detection time — this guards the user-initiated-off race: when the owner
// taps the master OFF, the toggle writes intended=off before HWiNFO finishes
// stopping, so a re-read at detection sees 'off' -> NOT a crash (expected off,
// no amber flip). null (unreadable) -> treat as not-a-crash (safe: never emit a
// spurious amber on a read glitch).
export function decideCrash(intendedFresh, running) {
  return intendedFresh === true && running === false;
}

// A master-on tap fires the start task; HWiNFO takes a few seconds to come up.
// If the sensor probes "dead" within START_GRACE_MS of a master-on write, that
// is HWiNFO STARTING - not a crash. During the grace: do NOT latch the gate /
// signal amber; keep polling so we catch HWiNFO when it arrives. (Fixes the
// false-crash race: the resync triggered by the master-on write otherwise
// probes before the start task can launch HWiNFO -> a spurious crash + amber
// while HWiNFO is merely coming up.)
// START_GRACE_MS is aligned with the toggle's POLL_MAX_MS (12 s): the toggle
// follows the launch for up to 12 s, so the sensor must not latch a crash
// before that window closes (else master blue + tiles OFFLINE desync).
export const START_GRACE_MS = 12000;
export function isStarting(intendedFresh, sinceMasterMs, graceMs = START_GRACE_MS) {
  return intendedFresh === true && sinceMasterMs < graceMs;
}

export function makeSensorPayload(alive, crashedGen) {
  return { alive: alive === true, crashedGen, updatedAt: new Date().toISOString() };
}

export function parseSensor(text) {
  try {
    const o = JSON.parse(text);
    return {
      alive: o.alive === true,
      crashedGen: Number.isFinite(o.crashedGen) ? o.crashedGen : 0,
      raw: o,
    };
  } catch (e) { return null; }
}