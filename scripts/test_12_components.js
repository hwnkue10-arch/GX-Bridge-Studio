#!/usr/bin/env node
/**
 * GX-Bridge Studio: 12-Component Virtual Plant PASS/FAIL Regression Suite
 * Covers all 12 core PLC verification components and Fault Engine behaviors.
 */
'use strict';

const assert = require('assert');
const { PlcSimulatorEngine, FAULT_CODES } = require('../plc_simulator.js');

const runIl = (eng, ilCode, scenarioCfg) => eng.runScenario(
  { dtMs: 20, ...scenarioCfg },
  [{ id: 'main', name: 'MAIN', execType: 'SCAN', ilCode }],
  l => l.ilCode,
  x => x
);

// 1. ProximitySensor (filter + NC + debounce)
{
  const eng = new PlcSimulatorEngine();
  eng.plantFlow = {
    tracks: [{
      id: 't1', x1: 0, y1: 0, x2: 100, y2: 0, speed: 50,
      sensors: [
        { id: 'prox_m', dev: 'X0', at: 0.5, width: 0.2, filter: 'METAL' },
        { id: 'prox_nc', dev: 'X1', at: 0.5, width: 0.2, contact: 'NC' },
        { id: 'prox_deb', dev: 'X2', at: 0.5, width: 0.2, debounceMs: 60 }
      ]
    }]
  };
  const r = runIl(eng, 'END', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 't1', item: { u: 0.5, material: 'PLASTIC' } }],
    assertions: [
      { atMs: 20, dev: 'X0', op: '==', expected: 0 },
      { atMs: 20, dev: 'X1', op: '==', expected: 0 },
      { atMs: 60, dev: 'X2', op: '==', expected: 1 }
    ],
    durationMs: 80
  });
  assert.strictEqual(r.passed, true, '1. ProximitySensor failed');
}

// 2. VisionSensor (Word + Multi-bit)
{
  const eng = new PlcSimulatorEngine();
  eng.plantFlow = {
    tracks: [{
      id: 't1', x1: 0, y1: 0, x2: 100, y2: 0, speed: 50,
      stations: [{ id: 'vis', type: 'vision', at: 0.5, width: 0.2, presentDev: 'X0', wordDev: 'D0', bitDevs: ['X10', 'X11', 'X12'], codeMap: { METAL: 5 } }]
    }]
  };
  const r = runIl(eng, 'END', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 't1', item: { u: 0.5, material: 'METAL' } }],
    assertions: [
      { atMs: 20, dev: 'D0', op: '==', expected: 5 },
      { atMs: 20, dev: 'X10', op: '==', expected: 1 },
      { atMs: 20, dev: 'X12', op: '==', expected: 1 }
    ],
    durationMs: 40
  });
  assert.strictEqual(r.passed, true, '2. VisionSensor failed');
}

// 3. RfidReaderWriter (Bidirectional Write -> Move -> Downstream Read)
{
  const eng = new PlcSimulatorEngine();
  eng.plantFlow = {
    tracks: [{
      id: 't1', x1: 0, y1: 0, x2: 200, y2: 0, motorDev: 'Y0', speed: 100,
      stations: [
        { id: 'rf_w', type: 'rfid', at: 0.2, width: 0.16, presentDev: 'X0', writeTriggerDev: 'Y1', writeDataDev: 'D10', writeDoneDev: 'X1' },
        { id: 'rf_r', type: 'rfid', at: 0.7, width: 0.16, presentDev: 'X3', readWordDev: 'D20' }
      ]
    }]
  };
  const r = runIl(eng, 'LD SM400\nOUT Y0\nLD X0\nMOV K10 D10\nOUT Y1\nLD X3\nMOV D20 D21\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 't1', item: { u: 0.15, rfidMem: [0] } }],
    assertions: [
      { atMs: 120, dev: 'X1', op: '==', expected: 1 },
      { atMs: 1140, dev: 'D21', op: '==', expected: 10 }
    ],
    durationMs: 1200
  });
  assert.strictEqual(r.passed, true, '3. RfidReaderWriter failed');
}

// 4. ScaleConveyor (Weight output)
{
  const eng = new PlcSimulatorEngine();
  eng.plantFlow = {
    tracks: [{ id: 'sc', type: 'scale', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', speed: 100, presentDev: 'X0', weightWordDev: 'D30', sink: 'out' }]
  };
  const r = runIl(eng, 'LD SM400\nOUT Y0\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 'sc', item: { u: 0.2, weight: 320 } }],
    assertions: [
      { atMs: 40, dev: 'D30', op: '==', expected: 320 },
      { atMs: 1000, dev: 'D30', op: '==', expected: 0 }
    ],
    durationMs: 1040
  });
  assert.strictEqual(r.passed, true, '4. ScaleConveyor failed');
}

// 5. Conveyor (Bi-directional SHORT_CIRCUIT + Overlap JAM)
{
  const eShort = new PlcSimulatorEngine();
  eShort.plantFlow = { tracks: [{ id: 'c1', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', revMotorDev: 'Y1', speed: 50 }] };
  const rShort = runIl(eShort, 'LD SM400\nOUT Y0\nOUT Y1\nEND', { assertions: [{ atMs: 40, dev: 'Y0', op: '==', expected: 1 }], durationMs: 60 });
  assert.strictEqual(rShort.passed, false);
  assert.strictEqual(rShort.faults[0].code, FAULT_CODES.SHORT_CIRCUIT, '5a. Conveyor SHORT_CIRCUIT failed');

  const eJam = new PlcSimulatorEngine();
  eJam.plantFlow = { tracks: [{ id: 'c1', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', speed: 50, jamOnOverlap: true }] };
  const rJam = runIl(eJam, 'END', {
    events: [
      { atMs: 0, action: 'spawn_flow', trackId: 'c1', item: { u: 0.3 } },
      { atMs: 0, action: 'spawn_flow', trackId: 'c1', item: { u: 0.31 } }
    ],
    assertions: [{ atMs: 40, dev: 'Y0', op: '==', expected: 0 }], durationMs: 60
  });
  assert.strictEqual(rJam.passed, false);
  assert.strictEqual(rJam.faults[0].code, FAULT_CODES.JAM, '5b. Conveyor JAM failed');
}

// 6. Actuator (Double-acting SHORT_CIRCUIT + Stuck TIMEOUT)
{
  const eCylShort = new PlcSimulatorEngine();
  eCylShort.plantRules = [{ id: 'cyl', type: 'cylinder', triggerDev: 'Y0', revTriggerDev: 'Y1', delayMs: 100 }];
  const rCylShort = runIl(eCylShort, 'LD SM400\nOUT Y0\nOUT Y1\nEND', { assertions: [{ atMs: 40, dev: 'Y0', op: '==', expected: 1 }], durationMs: 60 });
  assert.strictEqual(rCylShort.faults[0].code, FAULT_CODES.SHORT_CIRCUIT, '6a. Actuator SHORT_CIRCUIT failed');

  const eCylTo = new PlcSimulatorEngine();
  eCylTo.plantRules = [{ id: 'cyl', type: 'cylinder', triggerDev: 'Y0', delayMs: 100, timeoutMs: 160, stuck: true }];
  const rCylTo = runIl(eCylTo, 'LD SM400\nOUT Y0\nEND', { assertions: [{ atMs: 240, dev: 'Y0', op: '==', expected: 1 }], durationMs: 260 });
  assert.strictEqual(rCylTo.faults[0].code, FAULT_CODES.TIMEOUT, '6b. Actuator TIMEOUT failed');
}

// 7. Turntable (PASS + Mid-rotation CRASH)
{
  const flowCfg = {
    tracks: [
      { id: 'tt', type: 'turntable', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', turnDev: 'Y1', at0Dev: 'X1', at90Dev: 'X2', turnMs: 160, speed: 100, out90TrackId: 'o90', sensors: [{ id: 'sc', dev: 'X0', at: 0.5, width: 0.12 }] },
      { id: 'o90', x1: 100, y1: 0, x2: 100, y2: 100, motorDev: 'Y2', speed: 100, sensors: [{ id: 'so', dev: 'X3', at: 0.3, width: 0.15 }] }
    ]
  };
  const eOk = new PlcSimulatorEngine();
  eOk.plantFlow = JSON.parse(JSON.stringify(flowCfg));
  const rOk = runIl(eOk, 'LD SM400\nANI X0\nANI M0\nAND X1\nOUT M1\nLD X0\nSET M0\nLD M0\nOUT Y1\nLD M0\nAND X2\nOUT M2\nLD M1\nOR M2\nOUT Y0\nLD M2\nOUT Y2\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 'tt', item: { u: 0.25 } }],
    assertions: [{ atMs: 1240, dev: 'X3', op: '==', expected: 1 }],
    durationMs: 1320
  });
  assert.strictEqual(rOk.passed, true, '7a. Turntable PASS failed');

  const eCrash = new PlcSimulatorEngine();
  eCrash.plantFlow = JSON.parse(JSON.stringify(flowCfg));
  const rCrash = runIl(eCrash, 'LD SM400\nOUT Y0\nOUT Y1\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 'tt', item: { u: 0.5 } }],
    assertions: [{ atMs: 160, dev: 'X2', op: '==', expected: 1 }], durationMs: 200
  });
  assert.strictEqual(rCrash.faults[0].code, FAULT_CODES.MECHANICAL_CRASH, '7b. Turntable CRASH failed');
}

// 8. MachiningCenter (Handshake PASS + Open-door SAFETY_VIOLATION)
{
  const stCfg = [{ id: 'cnc', type: 'machining_center', cycleMs: 100, doorMs: 40, startDev: 'Y0', openDoorDev: 'Y3', busyDev: 'X0', doneDev: 'X1', isOpenDev: 'X3' }];
  const eOk = new PlcSimulatorEngine();
  eOk.plantStations = JSON.parse(JSON.stringify(stCfg));
  const rOk = runIl(eOk, 'LD X10\nOUT Y0\nEND', {
    events: [{ atMs: 0, dev: 'X10', value: 1 }, { atMs: 40, dev: 'X10', value: 0 }],
    assertions: [{ atMs: 60, dev: 'X0', op: '==', expected: 1 }, { atMs: 180, dev: 'X1', op: '==', expected: 1 }],
    durationMs: 200
  });
  assert.strictEqual(rOk.passed, true, '8a. MachiningCenter PASS failed');

  const eSafe = new PlcSimulatorEngine();
  eSafe.plantStations = [{ ...stCfg[0], initialOpen: true }];
  const rSafe = runIl(eSafe, 'LD SM400\nOUT Y0\nOUT Y3\nEND', { assertions: [{ atMs: 80, dev: 'X0', op: '==', expected: 1 }], durationMs: 100 });
  assert.strictEqual(rSafe.faults[0].code, FAULT_CODES.SAFETY_VIOLATION, '8b. MachiningCenter SAFETY_VIOLATION failed');
}

// 9. MotionStation (StackerCrane + Pick & Place)
{
  const crane = { id: 'sc1', type: 'stacker_crane', cols: 6, moveMsPerUnit: 40, forkMs: 60, targetPosWordDev: 'D10', forkLeftDev: 'Y0', forkRightDev: 'Y1', movingXDev: 'X0', atMiddleDev: 'X3' };
  const eCraneCrash = new PlcSimulatorEngine();
  eCraneCrash.plantStations = [crane];
  const rCraneCrash = runIl(eCraneCrash, 'LD X11\nOUT Y0\nLD X10\nMOV K4 D10\nEND', {
    events: [{ atMs: 0, dev: 'X11', value: 1 }, { atMs: 80, dev: 'X10', value: 1 }],
    assertions: [{ atMs: 160, dev: 'X3', op: '==', expected: 0 }], durationMs: 180
  });
  assert.strictEqual(rCraneCrash.faults[0].code, FAULT_CODES.MECHANICAL_CRASH, '9a. StackerCrane CRASH failed');

  const pnp = { id: 'pnp', type: 'pick_and_place', moveMs: 60, safeZThreshold: 0.15, moveXDev: 'Y0', moveZDev: 'Y2' };
  const ePnPCrash = new PlcSimulatorEngine();
  ePnPCrash.plantStations = [pnp];
  const rPnPCrash = runIl(ePnPCrash, 'LD X10\nOUT Y2\nLD X11\nOUT Y0\nEND', {
    events: [{ atMs: 0, dev: 'X10', value: 1 }, { atMs: 40, dev: 'X11', value: 1 }],
    assertions: [{ atMs: 120, dev: 'Y0', op: '==', expected: 1 }], durationMs: 140
  });
  assert.strictEqual(rPnPCrash.faults[0].code, FAULT_CODES.MECHANICAL_CRASH, '9b. Pick&Place CRASH failed');
}

// 10. ProcessTank (Hysteresis PASS + OVERFLOW)
{
  const tank = { id: 'tk', type: 'process_tank', initialLevel: 60, fillRatePerSec: 50, drainRatePerSec: 40, highThreshold: 80, fillDev: 'Y0', drainDev: 'Y1', levelWordDev: 'D0', highLevelDev: 'X1' };
  const eOk = new PlcSimulatorEngine();
  eOk.plantStations = [{ ...tank }];
  const rOk = runIl(eOk, 'LD SM400\nANI M0\nOUT Y0\nLD X1\nSET M0\nLD M0\nOUT Y1\nEND', {
    assertions: [{ atMs: 420, dev: 'X1', op: '==', expected: 1 }, { atMs: 500, dev: 'M0', op: '==', expected: 1 }, { atMs: 1200, dev: 'D0', op: '<', expected: 75 }],
    durationMs: 1260
  });
  assert.strictEqual(rOk.passed, true, '10a. ProcessTank PASS failed');

  const eOvf = new PlcSimulatorEngine();
  eOvf.plantStations = [{ ...tank }];
  const rOvf = runIl(eOvf, 'LD SM400\nOUT Y0\nEND', { assertions: [{ atMs: 1500, dev: 'D0', op: '<=', expected: 100 }], durationMs: 1600 });
  assert.strictEqual(rOvf.faults[0].code, FAULT_CODES.OVERFLOW, '10b. ProcessTank OVERFLOW failed');
}

// 11. Operator E-Stop (NC) + Safety Controls
{
  const eSafe = new PlcSimulatorEngine();
  eSafe.plantControls = [{ type: 'estop', label: '비상정지', dev: 'X0', guardedOutputs: ['Y0'], graceScans: 1 }];
  const rSafe = runIl(eSafe, 'LD X0\nOUT Y0\nEND', {
    events: [{ atMs: 40, dev: 'X0', value: 0 }, { atMs: 100, dev: 'X0', value: 1 }],
    assertions: [{ atMs: 20, dev: 'Y0', op: '==', expected: 1 }, { atMs: 60, dev: 'Y0', op: '==', expected: 0 }, { atMs: 120, dev: 'Y0', op: '==', expected: 1 }],
    durationMs: 140
  });
  assert.strictEqual(rSafe.passed, true, '11a. E-Stop safe PASS failed');

  const eUnsafe = new PlcSimulatorEngine();
  eUnsafe.plantControls = [{ type: 'estop', label: '비상정지', dev: 'X0', guardedOutputs: ['Y0'], graceScans: 1 }];
  const rUnsafe = runIl(eUnsafe, 'LD SM400\nOUT Y0\nEND', {
    events: [{ atMs: 20, dev: 'X0', value: 0 }],
    assertions: [{ atMs: 120, dev: 'Y0', op: '==', expected: 1 }], durationMs: 140
  });
  assert.strictEqual(rUnsafe.faults[0].code, FAULT_CODES.SAFETY_VIOLATION, '11b. E-Stop SAFETY_VIOLATION failed');
}

// 12. Emitter / Remover Oracle (Correct sorting PASS + Wrong sorting FAIL)
{
  const makeSortFlow = () => ({
    emitters: [{
      id: 'em1', trackId: 'in', at: 0.05, intervalMs: 200, maxItems: 2, loop: false,
      sequence: [
        { material: 'METAL', expectedSink: 'bin_metal' },
        { material: 'PLASTIC', expectedSink: 'bin_plastic' }
      ]
    }],
    tracks: [
      {
        id: 'in', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', speed: 200,
        sensors: [{ id: 'sm', dev: 'X0', at: 0.5, width: 0.25, filter: 'METAL' }],
        branches: [{ id: 'div', at: 0.6, width: 0.25, when: 'Y1', sink: 'bin_metal' }],
        sink: 'bin_plastic'
      }
    ]
  });

  // 12a. Correct sorter: Y1=X0 -> METAL goes to bin_metal, PLASTIC goes to bin_plastic -> oracle.passed === true
  const eSortOk = new PlcSimulatorEngine();
  eSortOk.plantFlow = makeSortFlow();
  const rSortOk = runIl(eSortOk, 'LD SM400\nOUT Y0\nLD X0\nOUT Y1\nEND', {
    allowZeroAssertions: true,
    requireOraclePass: true,
    durationMs: 1400
  });
  assert.strictEqual(rSortOk.passed, true, '12a. Oracle PASS failed: ' + JSON.stringify(rSortOk));
  assert.strictEqual(rSortOk.oracle.matched, 2);
  assert.strictEqual(rSortOk.oracle.accuracy, 1);

  // 12b. Wrong sorter: Y1 always OFF -> METAL goes to bin_plastic -> oracle.passed === false
  const eSortFail = new PlcSimulatorEngine();
  eSortFail.plantFlow = makeSortFlow();
  const rSortFail = runIl(eSortFail, 'LD SM400\nOUT Y0\nEND', {
    allowZeroAssertions: true,
    requireOraclePass: true,
    durationMs: 1400
  });
  assert.strictEqual(rSortFail.passed, false, '12b. Oracle should fail on mismatched sink');
  assert.strictEqual(rSortFail.oracle.mismatched, 1);
  assert.strictEqual(rSortFail.oracle.matched, 1);
}

// 13. ChainTransfer (Sideways transfer PASS + Dual-coil SHORT_CIRCUIT + Simultaneous drive CRASH)
{
  const ctFlow = {
    tracks: [
      { id: 'ct', type: 'chain_transfer', x1: 0, y1: 0, x2: 100, y2: 0, motorDev: 'Y0', liftDev: 'Y1', chainLeftDev: 'Y2', chainRightDev: 'Y3', atUpDev: 'X1', atDownDev: 'X2', liftMs: 60, transferMs: 100, speed: 100, outRightTrackId: 'out_r', sensors: [{ id: 'sc', dev: 'X0', at: 0.5, width: 0.2 }] },
      { id: 'out_r', x1: 50, y1: 0, x2: 50, y2: 100, motorDev: 'Y4', speed: 100, sensors: [{ id: 'sr', dev: 'X3', at: 0.25, width: 0.2 }] }
    ]
  };
  const eOk = new PlcSimulatorEngine();
  eOk.plantFlow = JSON.parse(JSON.stringify(ctFlow));
  const rOk = runIl(eOk, 'LD SM400\nANI X0\nANI M0\nOUT Y0\nLD X0\nSET M0\nLD M0\nOUT Y1\nLD M0\nAND X1\nOUT Y3\nLD SM400\nOUT Y4\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 'ct', item: { u: 0.3 } }],
    assertions: [{ atMs: 520, dev: 'X3', op: '==', expected: 1 }],
    durationMs: 600
  });
  assert.strictEqual(rOk.passed, true, '13a. ChainTransfer PASS failed');

  const eShort = new PlcSimulatorEngine();
  eShort.plantFlow = JSON.parse(JSON.stringify(ctFlow));
  const rShort = runIl(eShort, 'LD SM400\nOUT Y2\nOUT Y3\nEND', { assertions: [{ atMs: 40, dev: 'Y2', op: '==', expected: 1 }], durationMs: 60 });
  assert.strictEqual(rShort.faults[0].code, FAULT_CODES.SHORT_CIRCUIT, '13b. ChainTransfer SHORT_CIRCUIT failed');

  const eCrash = new PlcSimulatorEngine();
  eCrash.plantFlow = JSON.parse(JSON.stringify(ctFlow));
  const rCrash = runIl(eCrash, 'LD SM400\nOUT Y0\nOUT Y1\nOUT Y3\nEND', {
    events: [{ atMs: 0, action: 'spawn_flow', trackId: 'ct', item: { u: 0.5 } }],
    assertions: [{ atMs: 120, dev: 'Y0', op: '==', expected: 1 }], durationMs: 160
  });
  assert.strictEqual(rCrash.faults[0].code, FAULT_CODES.MECHANICAL_CRASH, '13c. ChainTransfer CRASH failed');
}

console.log('ALL_12_COMPONENTS_REGRESSION_OK');
