/**
 * GX-Bridge Studio: Common 3D/2D Simulator Adapter Protocol (SimAdapter v1)
 * Isolates PLC verification & 2D SCADA UI from upstream changes in external physics engines
 * (Open-Industry-Project / FactoryForge / Built-in JS Tier 1).
 */
(function (global) {
  'use strict';

  const SIM_ADAPTER_VERSION = '1.0';

  const FAULT_CODES = Object.freeze({
    SHORT_CIRCUIT: 'SHORT_CIRCUIT',
    MECHANICAL_CRASH: 'MECHANICAL_CRASH',
    MISROUTED_ITEM: 'MISROUTED_ITEM',
    TIMEOUT_DEADLOCK: 'TIMEOUT_DEADLOCK',
    MARGIN_FAIL: 'MARGIN_FAIL'
  });

  function normalizeFaultCode(rawCode) {
    const up = String(rawCode || '').trim().toUpperCase();
    if (up === FAULT_CODES.SHORT_CIRCUIT) return FAULT_CODES.SHORT_CIRCUIT;
    if (up === FAULT_CODES.MISROUTED_ITEM || up === 'WRONG_SINK') return FAULT_CODES.MISROUTED_ITEM;
    if (up === FAULT_CODES.TIMEOUT_DEADLOCK || up === 'TIMEOUT' || up === 'JAM' || up === 'DEADLOCK') {
      return FAULT_CODES.TIMEOUT_DEADLOCK;
    }
    if (up === FAULT_CODES.MARGIN_FAIL) return FAULT_CODES.MARGIN_FAIL;
    return FAULT_CODES.MECHANICAL_CRASH;
  }

  /**
   * Anti-chatter input debouncer driven by sim/io_spec.json `debounceMs`.
   * Prevents micro-bounces at conveyor seams in 3D rigid-body physics from triggering false PLC logic edits.
   */
  class DebouncedInputFilter {
    constructor(ioSpec) {
      this.debounceMsByTag = new Map();
      this.normalByTag = new Map();
      this.states = new Map();
      this.configure(ioSpec);
    }

    configure(ioSpec) {
      this.debounceMsByTag.clear();
      this.normalByTag.clear();
      const tags = Array.isArray(ioSpec?.tags) ? ioSpec.tags : (Array.isArray(ioSpec) ? ioSpec : []);
      for (const t of tags) {
        if (!t) continue;
        const dev = String(t.device || t.tag || '').trim().toUpperCase();
        if (!dev) continue;
        const ms = Math.max(0, Number(t.debounceMs ?? 0) || 0);
        if (ms > 0) this.debounceMsByTag.set(dev, ms);
        const norm = t.normalState !== undefined
          ? Boolean(t.normalState)
          : (String(t.contact || 'NO').trim().toUpperCase() === 'NC');
        this.normalByTag.set(dev, norm);
      }
    }

    reset() {
      this.states.clear();
    }

    filter(rawInputs, dtMs) {
      const out = {};
      const src = rawInputs && typeof rawInputs === 'object' ? rawInputs : {};
      const dt = Math.max(0, Number(dtMs) || 20);
      for (const [k, rawVal] of Object.entries(src)) {
        const key = String(k).trim().toUpperCase();
        const needMs = this.debounceMsByTag.get(key) || 0;
        if (needMs <= 0 || (typeof rawVal === 'number' && rawVal !== 0 && rawVal !== 1)) {
          out[key] = rawVal;
          continue;
        }
        const bVal = Boolean(rawVal);
        let st = this.states.get(key);
        if (!st) {
          const initialStable = this.normalByTag.has(key) ? this.normalByTag.get(key) : false;
          st = { stable: initialStable, candidate: initialStable, accumMs: 0 };
          this.states.set(key, st);
        }
        if (bVal === st.stable) {
          st.candidate = bVal;
          st.accumMs = 0;
        } else if (bVal === st.candidate) {
          st.accumMs += dt;
          if (st.accumMs >= needMs) {
            st.stable = bVal;
            st.accumMs = 0;
          }
        } else {
          st.candidate = bVal;
          st.accumMs = dt;
        }
        out[key] = st.stable ? 1 : 0;
      }
      return out;
    }
  }

  class BaseSimAdapter {
    constructor(backendId, options = {}) {
      this.adapterVersion = SIM_ADAPTER_VERSION;
      this.backendId = String(backendId || 'unknown');
      this.options = { ...options };
      this.seed = 1337;
      this.speedScale = 1.0;
      this.fixedDtMs = 20;
      this.debouncer = new DebouncedInputFilter(null);
      this.connected = false;
      this.lastError = '';
    }

    async init(sceneSpec, ioSpec, opts = {}) {
      this.seed = Number.isFinite(Number(opts.seed)) ? (Math.trunc(Number(opts.seed)) >>> 0) : 1337;
      this.speedScale = Number(opts.speedScale) > 0 ? Number(opts.speedScale) : 1.0;
      this.fixedDtMs = Math.max(5, Math.min(200, Number(opts.fixedDtMs) || 20));
      this.debouncer.configure(ioSpec);
      this.debouncer.reset();
      return { ok: true, backendId: this.backendId, adapterVersion: this.adapterVersion };
    }

    async step(/* outputsMap */) {
      throw new Error(`${this.backendId}: step() not implemented`);
    }

    async getSnapshot() {
      return {};
    }

    async reset() {
      this.debouncer.reset();
    }

    async dispose() {
      this.connected = false;
    }
  }

  /**
   * Verifies that running the same adapter twice with identical seed & outputs produces identical trajectories/faults.
   */
  async function verifyDeterminism(adapterFactory, sceneSpec, ioSpec, outputSequence, seed = 1337) {
    const runOnce = async () => {
      const adapter = await adapterFactory();
      try {
        await adapter.init(sceneSpec, ioSpec, { seed, speedScale: 1.0, fixedDtMs: 20 });
        const trace = [];
        for (const outputs of (outputSequence || [])) {
          const r = await adapter.step(outputs);
          trace.push({
            inputs: r.inputsMap || {},
            faults: (r.faults || []).map(f => ({ code: f.code, componentId: f.componentId }))
          });
        }
        const snap = await adapter.getSnapshot();
        return JSON.stringify({ trace, snap });
      } finally {
        await adapter.dispose();
      }
    };
    const sig1 = await runOnce();
    const sig2 = await runOnce();
    return {
      deterministic: sig1 === sig2,
      seed,
      steps: (outputSequence || []).length
    };
  }

  const api = {
    SIM_ADAPTER_VERSION,
    FAULT_CODES,
    normalizeFaultCode,
    DebouncedInputFilter,
    BaseSimAdapter,
    verifyDeterminism
  };

  global.GxSimAdapterProtocol = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
