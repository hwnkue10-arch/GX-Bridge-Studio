/**
 * GX-Bridge Studio: MELSEC-Q / GX Works2 Multi-POU PLC Scan Simulator
 * - Executes INITIAL, SCAN, FIXED, STANDBY, and FB POUs
 * - Supports X/Y/M/L/F/SM/B bits, D/W/R/ZR/SD/Z/V words, K1-K8 digit bits, indexed addressing (D100Z0)
 * - Supports T/ST/OUTH timers, C counters, BMOV/FMOV, WAND/WOR/WXOR, SFTL/SFTR, ROL/ROR, CJ/CALL/SRET/FEND/FOR/NEXT/MC/MCR
 * - Includes Sampling Trace, Closed-Loop Virtual Plant, Scenario Runner, Breakpoints, and Grid Power Flow
 */
(function (global) {
  'use strict';

  const HEX_PREFIXES = new Set(['X', 'Y', 'B', 'W', 'SB', 'SW']);
  const BIT_PREFIXES = new Set(['X', 'Y', 'M', 'L', 'F', 'SM', 'B', 'SB', 'T', 'C', 'ST', 'S_I', 'S_Q', 'S_M']);
  const WORD_PREFIXES = new Set(['D', 'W', 'R', 'ZR', 'SD', 'SW', 'TN', 'CN', 'STN', 'Z', 'V', 'IW', 'QW', 'MW']);

  const FAULT_CODES = Object.freeze({
    SHORT_CIRCUIT: 'SHORT_CIRCUIT',
    MECHANICAL_CRASH: 'MECHANICAL_CRASH',
    MISROUTED_ITEM: 'MISROUTED_ITEM',
    TIMEOUT_DEADLOCK: 'TIMEOUT_DEADLOCK',
    MARGIN_FAIL: 'MARGIN_FAIL',
    OVERFLOW: 'OVERFLOW',
    JAM: 'JAM',
    TIMEOUT: 'TIMEOUT',
    SAFETY_VIOLATION: 'SAFETY_VIOLATION'
  });

  function parseDeviceToken(tok) {
    if (!tok) return null;
    const s = String(tok).trim().toUpperCase();
    const sBit = s.match(/^%?(I|Q|M)(\d+)\.([0-7])$/);
    if (sBit) {
      const area = sBit[1];
      const byteIdx = parseInt(sBit[2], 10);
      const bitIdx = parseInt(sBit[3], 10);
      return {
        prefix: 'S_' + area,
        index: byteIdx * 8 + bitIdx,
        norm: `${area}${byteIdx}.${bitIdx}`,
        isHex: false,
        isSiemens: true
      };
    }
    const sWord = s.match(/^%?(IW|QW|MW)(\d+)$/);
    if (sWord) {
      const area = sWord[1];
      const byteIdx = parseInt(sWord[2], 10);
      return {
        prefix: area,
        index: byteIdx,
        norm: `${area}${byteIdx}`,
        isHex: false,
        isSiemens: true
      };
    }
    const m = s.match(/^(SM|SD|SB|SW|STN|ST|ZR|TN|CN|X|Y|M|D|B|W|T|C|L|F|V|Z|R)([0-9A-F]+)$/);
    if (!m) return null;
    const prefix = m[1];
    const rawNum = m[2];
    const isHex = HEX_PREFIXES.has(prefix);
    if (!isHex && !/^\d+$/.test(rawNum)) return null;
    const index = parseInt(rawNum, isHex ? 16 : 10);
    if (Number.isNaN(index)) return null;
    const norm = prefix + (isHex ? index.toString(16).toUpperCase() : String(index));
    return { prefix, index, norm, isHex };
  }

  function parseDigitBitDevice(tok) {
    if (!tok) return null;
    const s = String(tok).trim().toUpperCase();
    const m = s.match(/^K([1-8])(SM|SB|X|Y|M|B|L|F)([0-9A-F]+)$/);
    if (!m) return null;
    const digits = parseInt(m[1], 10);
    const prefix = m[2];
    const rawNum = m[3];
    const isHex = HEX_PREFIXES.has(prefix);
    if (!isHex && !/^\d+$/.test(rawNum)) return null;
    const index = parseInt(rawNum, isHex ? 16 : 10);
    if (Number.isNaN(index)) return null;
    const norm = `K${digits}${prefix}${isHex ? index.toString(16).toUpperCase() : String(index)}`;
    return { digits, bitsCount: digits * 4, prefix, index, isHex, norm };
  }

  function formatDeviceName(prefix, index) {
    const p = prefix.toUpperCase();
    const safeIdx = Math.max(0, Math.trunc(index));
    if (HEX_PREFIXES.has(p)) {
      return p + safeIdx.toString(16).toUpperCase();
    }
    return p + String(safeIdx);
  }

  function parseConstant(tok) {
    if (tok === undefined || tok === null) return null;
    const s = String(tok).trim().toUpperCase();
    if (/^K-?\d+$/.test(s)) return parseInt(s.slice(1), 10);
    if (/^H[0-9A-F]+$/.test(s)) return parseInt(s.slice(1), 16);
    if (/^16#[0-9A-F]+$/.test(s)) return parseInt(s.slice(3), 16);
    if (s.startsWith('T#') && s.length > 2) {
      const tm = s.match(/^T#(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?(?:(\d+)MS)?$/);
      if (tm && (tm[1] || tm[2] || tm[3])) {
        const ms = (Number(tm[1] || 0) * 60000) + (Number(tm[2] || 0) * 1000) + Number(tm[3] || 0);
        return Math.max(0, Math.round(ms / 100));
      }
    }
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
    return null;
  }

  function parseFloatConstant(tok) {
    if (tok === undefined || tok === null) return null;
    const s = String(tok).trim().toUpperCase();
    if (/^E[-+]?\d+(?:\.\d+)?(?:E[-+]?\d+)?$/.test(s)) {
      const f = parseFloat(s.slice(1));
      return Number.isNaN(f) ? null : f;
    }
    if (/^[-+]?\d+\.\d+$/.test(s)) {
      const f = parseFloat(s);
      return Number.isNaN(f) ? null : f;
    }
    const iVal = parseConstant(s);
    return iVal !== null ? iVal : null;
  }

  function binToBcd(val, maxDigits = 4) {
    let v = Math.max(0, Math.trunc(Number(val) || 0));
    let out = 0;
    for (let d = 0; d < maxDigits; d++) {
      out |= ((v % 10) & 0xF) << (d * 4);
      v = Math.trunc(v / 10);
    }
    return out;
  }

  function bcdToBin(bcdVal, maxDigits = 4) {
    let v = Number(bcdVal) >>> 0;
    let out = 0;
    let mult = 1;
    for (let d = 0; d < maxDigits; d++) {
      const nib = (v >>> (d * 4)) & 0xF;
      out += Math.min(9, nib) * mult;
      mult *= 10;
    }
    return out;
  }

  function toInt16(n) {
    const v = (Number(n) | 0) & 0xFFFF;
    return v >= 0x8000 ? v - 0x10000 : v;
  }

  function compareNumbers(actual, op, expected) {
    const a = Number(actual);
    const e = Number(expected);
    switch (op) {
      case '==':
      case '=': return a === e;
      case '!=':
      case '<>': return a !== e;
      case '>': return a > e;
      case '>=': return a >= e;
      case '<': return a < e;
      case '<=': return a <= e;
      default: return false;
    }
  }

  function normalizeCompareLine(line) {
    let s = String(line || '').trim();
    if (!s) return s;
    s = s.replace(/^((?:LD|AND|OR)?)\s*(D?)\s*([<>])\s+([=>])(?=\s|$)/i, '$1$2$3$4');
    s = s.replace(/^(LD|AND|OR)\s+(D?(?:>=|<=|<>|=|>|<))(?=\s|$)/i, '$1$2');
    return s;
  }

  const PLANT_MATH_FUNCS = {
    min: (...a) => (a.length ? Math.min(...a) : 0),
    max: (...a) => (a.length ? Math.max(...a) : 0),
    abs: (x) => Math.abs(x),
    clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
    lerp: (a, b, t) => a + (b - a) * t,
    sin: (x) => Math.sin(x),
    cos: (x) => Math.cos(x),
    tan: (x) => Math.tan(x),
    sqrt: (x) => Math.sqrt(Math.max(0, x)),
    pow: (a, b) => Math.pow(a, b),
    floor: (x) => Math.floor(x),
    ceil: (x) => Math.ceil(x),
    round: (x) => Math.round(x),
    sign: (x) => Math.sign(x)
  };

  function compilePlantExprSource(src) {
    const s = String(src ?? '').trim();
    if (!s) throw new SyntaxError('빈 수식입니다.');
    const tokens = [];
    const re = /\s*(?:(\d+(?:\.\d+)?)|'([^']*)'|"([^"]*)"|([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)|(&&|\|\||>=|<=|<>|!=|==|[+\-*/%><=!?:(),]))/y;
    let idx = 0;
    while (idx < s.length) {
      if (/\s/.test(s[idx])) { idx++; continue; }
      re.lastIndex = idx;
      const m = re.exec(s);
      if (!m) throw new SyntaxError(`해석할 수 없는 토큰: '${s.slice(idx, idx + 12)}'`);
      if (m[1] !== undefined) tokens.push({ t: 'num', v: Number(m[1]) });
      else if (m[2] !== undefined) tokens.push({ t: 'str', v: m[2] });
      else if (m[3] !== undefined) tokens.push({ t: 'str', v: m[3] });
      else if (m[4] !== undefined) tokens.push({ t: 'id', v: m[4] });
      else tokens.push({ t: 'op', v: m[5] });
      idx = re.lastIndex;
    }
    if (tokens.length === 0) throw new SyntaxError('빈 수식입니다.');

    let pos = 0;
    const peek = () => tokens[pos] || null;
    const next = () => tokens[pos++] || null;
    const isOp = (tok, val) => tok && tok.t === 'op' && tok.v === val;

    function parseTernary() {
      const cond = parseOr();
      if (isOp(peek(), '?')) {
        next();
        const a = parseTernary();
        if (!isOp(next(), ':')) throw new SyntaxError("삼항 연산자 ':'가 누락되었습니다.");
        const b = parseTernary();
        return (env) => (cond(env) !== 0 ? a(env) : b(env));
      }
      return cond;
    }

    function parseOr() {
      let left = parseAnd();
      while (isOp(peek(), '||')) {
        next();
        const right = parseAnd();
        const l = left;
        left = (env) => ((l(env) !== 0 || right(env) !== 0) ? 1 : 0);
      }
      return left;
    }

    function parseAnd() {
      let left = parseEq();
      while (isOp(peek(), '&&')) {
        next();
        const right = parseEq();
        const l = left;
        left = (env) => ((l(env) !== 0 && right(env) !== 0) ? 1 : 0);
      }
      return left;
    }

    function parseEq() {
      let left = parseRel();
      while (peek() && peek().t === 'op' && (peek().v === '==' || peek().v === '=' || peek().v === '!=' || peek().v === '<>')) {
        const op = next().v;
        const right = parseRel();
        const l = left;
        left = (op === '==' || op === '=')
          ? (env) => (l(env) === right(env) ? 1 : 0)
          : (env) => (l(env) !== right(env) ? 1 : 0);
      }
      return left;
    }

    function parseRel() {
      let left = parseAdd();
      while (peek() && peek().t === 'op' && (peek().v === '<' || peek().v === '<=' || peek().v === '>' || peek().v === '>=')) {
        const op = next().v;
        const right = parseAdd();
        const l = left;
        if (op === '<') left = (env) => (l(env) < right(env) ? 1 : 0);
        else if (op === '<=') left = (env) => (l(env) <= right(env) ? 1 : 0);
        else if (op === '>') left = (env) => (l(env) > right(env) ? 1 : 0);
        else left = (env) => (l(env) >= right(env) ? 1 : 0);
      }
      return left;
    }

    function parseAdd() {
      let left = parseMul();
      while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
        const op = next().v;
        const right = parseMul();
        const l = left;
        left = op === '+' ? (env) => l(env) + right(env) : (env) => l(env) - right(env);
      }
      return left;
    }

    function parseMul() {
      let left = parseUnary();
      while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/' || peek().v === '%')) {
        const op = next().v;
        const right = parseUnary();
        const l = left;
        if (op === '*') left = (env) => l(env) * right(env);
        else if (op === '/') left = (env) => { const d = right(env); return d === 0 ? 0 : l(env) / d; };
        else left = (env) => { const d = right(env); return d === 0 ? 0 : l(env) % d; };
      }
      return left;
    }

    function parseUnary() {
      if (isOp(peek(), '!')) { next(); const f = parseUnary(); return (env) => (f(env) === 0 ? 1 : 0); }
      if (isOp(peek(), '-')) { next(); const f = parseUnary(); return (env) => -f(env); }
      if (isOp(peek(), '+')) { next(); return parseUnary(); }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = next();
      if (!tok) throw new SyntaxError('수식이 예상치 못하게 끝났습니다.');
      if (tok.t === 'num' || tok.t === 'str') {
        const val = tok.v;
        return () => val;
      }
      if (isOp(tok, '(')) {
        const inner = parseTernary();
        if (!isOp(next(), ')')) throw new SyntaxError("닫는 괄호 ')'가 누락되었습니다.");
        return inner;
      }
      if (tok.t === 'id') {
        const name = tok.v;
        if (isOp(peek(), '(')) {
          next();
          const fn = PLANT_MATH_FUNCS[name.toLowerCase()];
          if (!fn) throw new SyntaxError(`지원하지 않는 함수: ${name}`);
          const args = [];
          if (!isOp(peek(), ')')) {
            args.push(parseTernary());
            while (isOp(peek(), ',')) {
              next();
              args.push(parseTernary());
            }
          }
          if (!isOp(next(), ')')) throw new SyntaxError(`함수 '${name}'의 ')'가 누락되었습니다.`);
          return (env) => {
            const vals = args.map(a => a(env));
            const res = fn(...vals);
            return Number.isFinite(res) ? res : 0;
          };
        }
        const low = name.toLowerCase();
        if (low === 'true') return () => 1;
        if (low === 'false') return () => 0;
        return (env) => env(name);
      }
      throw new SyntaxError(`예상치 못한 토큰: '${tok.v}'`);
    }

    const fn = parseTernary();
    if (pos < tokens.length) {
      throw new SyntaxError(`수식 끝의 불필요한 토큰: '${tokens[pos].v}'`);
    }
    return fn;
  }

  class PlcSimulatorEngine {
    constructor() {
      this.traceMaxSamples = 1000;
      this.traceEnabled = true;
      this.traceSignals = [];
      this.plantEnabled = true;
      this.plantSourceMode = 'auto'; // 'auto' | 'internal' | 'factoryio_modbus' | 'gx_external'
      this.externalLinkStatus = { factoryio: false, gx: false };
      this.plantRules = [];
      this.plantProcess = null;
      this.plantVisual = null;
      this.plantControls = null;
      this.plantFlow = null;
      this.plantResponders = null;
      this.plantFaultRules = null;
      this.plantSafetyDevices = null;
      this.plantStations = null;
      this.plantIoRoles = null;
      this.faultPolicy = { stopOnFault: true, maxFaults: 20, ioHistoryDepth: 20, deadlockTimeoutMs: 0 };
      this.simSeed = 1337;
      this._rngState = 1337;
      this.plantSpeedScale = 1.0;
      this._deadlockTracker = { sig: '', stalledMs: 0 };
      this.joltModule = (typeof global !== 'undefined' && global.__JOLT_MODULE__) ? global.__JOLT_MODULE__ : null;
      this._joltKernel = null;
      this.joltPhysicsEnabled = true;
      this.plantFaults = [];
      this._ioHistoryRing = [];
      this._prevIoSnapshot = new Map();
      this.plantState = null;
      this.forcedBits = new Map();
      this.forcedWords = new Map();
      this.breakpoints = [];
      this.reset();
    }

    setSeed(seed) {
      const s = Number.isFinite(Number(seed)) ? (Math.trunc(Number(seed)) >>> 0) : 1337;
      this.simSeed = s || 1337;
      this._rngState = this.simSeed;
    }

    _nextRandom() {
      // Mulberry32 deterministic PRNG
      let t = (this._rngState += 0x6D2B79F5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    reset() {
      this._rngState = this.simSeed || 1337;
      this._deadlockTracker = { sig: '', stalledMs: 0 };
      this.bits = new Map();        // "X0" -> boolean
      this.words = new Map();       // "D0" -> int16
      if (this.forcedBits) this.forcedBits.clear();
      if (this.forcedWords) this.forcedWords.clear();
      this.timers = new Map();      // "T0" / "ST0" -> { current, preset, coilOn, contactOn, retentive }
      this.counters = new Map();    // "C0" -> { current, preset, prevPulse, contactOn }
      this.edgeStates = new Map();  // scopeKey -> boolean
      this.scjArmed = new Map();    // scopeKey -> boolean (1-scan delay for SCJ)
      this.deltaStates = new Map(); // scopeKey -> prevWord
      this.fbScopes = new Map();    // instanceName -> { bits, words, pinMap, outPinValues, outPinWords }
      this.scanCount = 0;
      this.elapsedMs = 0;
      this.lastDtMs = 100;
      this.initialDone = new Set();
      this.fixedLastRun = new Map();
      this.lastScanLog = [];
      this.lastScanRisingDevs = new Set();
      this.lastScanFallingDevs = new Set();
      this.plantFaults = [];
      this._ioHistoryRing = [];
      this._prevIoSnapshot = new Map();

      this.traceBuffer = [];
      this.lastHitBreakpoint = null;
      for (const bp of (this.breakpoints || [])) {
        bp.hitCount = 0;
        bp._prevMatched = false;
      }
      this.resetPlantState();
    }

    resolveIndexedToken(tok, localScope = null) {
      const s = String(tok || '').trim().toUpperCase();
      if (!s) return s;
      const m = s.match(/^(K[1-8])?(SM|SD|SB|SW|STN|ST|ZR|TN|CN|X|Y|M|D|B|W|T|C|L|F|R)([0-9A-F]+)(Z\d+|V\d+)$/);
      if (!m) return s;
      const kPrefix = m[1] || '';
      const basePrefix = m[2];
      const rawNum = m[3];
      const idxReg = m[4];
      const isHex = HEX_PREFIXES.has(basePrefix);
      if (!isHex && !/^\d+$/.test(rawNum)) return s;
      const baseIndex = parseInt(rawNum, isHex ? 16 : 10);
      if (Number.isNaN(baseIndex)) return s;
      const offset = this.getWord(idxReg, localScope);
      const targetIdx = Math.max(0, baseIndex + offset);
      return kPrefix + formatDeviceName(basePrefix, targetIdx);
    }

    getBit(dev, localScope = null) {
      const s = this.resolveIndexedToken(dev, localScope);
      if (localScope && localScope.pinMap && localScope.pinMap.has(s)) {
        const mapped = localScope.pinMap.get(s);
        if (mapped.kind === 'const' || mapped.kind === 'bit') return Boolean(mapped.val);
        if (mapped.kind === 'word') return Boolean(mapped.val);
      }
      if (localScope && localScope.bits && localScope.bits.has(s) && !parseDeviceToken(s)) {
        return Boolean(localScope.bits.get(s));
      }
      const parsed = parseDeviceToken(s);
      if (!parsed) {
        if (localScope && localScope.bits) return Boolean(localScope.bits.get(s));
        return false;
      }
      const key = parsed.norm;
      if (parsed.prefix === 'SM') {
        if (parsed.index === 400) return true;
        if (parsed.index === 401) return false;
        if (parsed.index === 402) return this.scanCount <= 1;
        if (parsed.index === 403) return this.scanCount > 1;
        if (parsed.index === 409) return Math.floor(this.elapsedMs / 5) % 2 === 0;
        if (parsed.index === 410) return Math.floor(this.elapsedMs / 50) % 2 === 0;
        if (parsed.index === 411) return Math.floor(this.elapsedMs / 100) % 2 === 0;
        if (parsed.index === 412) return Math.floor(this.elapsedMs / 500) % 2 === 0;
        if (parsed.index === 413) return Math.floor(this.elapsedMs / 1000) % 2 === 0;
        if (parsed.index === 414) {
          const nMs = Math.max(10, Number(this.words.get('SD414') || 500));
          return Math.floor(this.elapsedMs / nMs) % 2 === 0;
        }
      }
      if (parsed.prefix === 'T' || parsed.prefix === 'ST') {
        const t = this.timers.get(key);
        return t ? Boolean(t.contactOn) : false;
      }
      if (parsed.prefix === 'C') {
        const c = this.counters.get(key);
        return c ? Boolean(c.contactOn) : false;
      }
      return Boolean(this.bits.get(key));
    }

    setBit(dev, val, localScope = null) {
      const s = this.resolveIndexedToken(dev, localScope);
      const bVal = Boolean(val);
      if (localScope && localScope.outPinValues && !parseDeviceToken(s)) {
        localScope.outPinValues.set(s, bVal);
        if (localScope.bits) localScope.bits.set(s, bVal);
        return;
      }
      const parsed = parseDeviceToken(s);
      if (!parsed) {
        if (localScope && localScope.bits) localScope.bits.set(s, bVal);
        return;
      }
      if (parsed.prefix === 'T' || parsed.prefix === 'ST') {
        const t = this.timers.get(parsed.norm) || {
          current: 0,
          preset: 0,
          coilOn: false,
          contactOn: false,
          retentive: parsed.prefix === 'ST'
        };
        t.contactOn = bVal;
        this.timers.set(parsed.norm, t);
        return;
      }
      if (parsed.prefix === 'C') {
        const c = this.counters.get(parsed.norm) || { current: 0, preset: 0, prevPulse: false, contactOn: false };
        c.contactOn = bVal;
        this.counters.set(parsed.norm, c);
        return;
      }
      this.bits.set(parsed.norm, bVal);
    }

    setForcedBit(dev, val) {
      const parsed = parseDeviceToken(dev);
      const key = parsed ? parsed.norm : String(dev || '').trim().toUpperCase();
      if (!key) return;
      this.forcedBits.set(key, Boolean(val));
      this.setBit(key, Boolean(val));
    }

    clearForcedBit(dev) {
      const parsed = parseDeviceToken(dev);
      const key = parsed ? parsed.norm : String(dev || '').trim().toUpperCase();
      if (key) this.forcedBits.delete(key);
    }

    setForcedWord(dev, val) {
      const parsed = parseDeviceToken(dev);
      const key = parsed ? parsed.norm : String(dev || '').trim().toUpperCase();
      if (!key) return;
      const wVal = toInt16(val);
      this.forcedWords.set(key, wVal);
      this.setWord(key, wVal);
    }

    clearForcedWord(dev) {
      const parsed = parseDeviceToken(dev);
      const key = parsed ? parsed.norm : String(dev || '').trim().toUpperCase();
      if (key) this.forcedWords.delete(key);
    }

    clearAllForced() {
      this.forcedBits.clear();
      this.forcedWords.clear();
    }

    applyForcedOverrides() {
      if (this.forcedBits) {
        this.forcedBits.forEach((v, k) => this.setBit(k, v));
      }
      if (this.forcedWords) {
        this.forcedWords.forEach((v, k) => this.setWord(k, v));
      }
    }

    getWord(tok, localScope = null) {
      const cVal = parseConstant(tok);
      if (cVal !== null) return toInt16(cVal);
      const s = this.resolveIndexedToken(tok, localScope);

      if (localScope && localScope.pinMap && localScope.pinMap.has(s)) {
        const mapped = localScope.pinMap.get(s);
        return toInt16(Number(mapped.val) || 0);
      }

      const db = parseDigitBitDevice(s);
      if (db) {
        const n = Math.min(16, db.bitsCount);
        let acc = 0;
        for (let k = 0; k < n; k++) {
          if (this.getBit(formatDeviceName(db.prefix, db.index + k), localScope)) {
            acc |= (1 << k);
          }
        }
        return db.digits >= 4 ? toInt16(acc) : (acc & ((1 << n) - 1));
      }

      if (localScope && localScope.words && localScope.words.has(s) && !parseDeviceToken(s)) {
        return toInt16(localScope.words.get(s));
      }
      const parsed = parseDeviceToken(s);
      if (!parsed) return 0;
      if (parsed.prefix === 'SD' && !this.words.has(parsed.norm)) {
        const now = new Date();
        if (parsed.index === 210) return toInt16(((now.getFullYear() % 100) << 8) | (now.getMonth() + 1));
        if (parsed.index === 211) return toInt16((now.getDate() << 8) | now.getHours());
        if (parsed.index === 212) return toInt16((now.getMinutes() << 8) | now.getSeconds());
        if (parsed.index === 213) return toInt16(now.getDay());
        if (parsed.index === 412) return toInt16(this.lastDtMs || 100);
        if (parsed.index === 414) return 500;
        if (parsed.index === 520) return toInt16(this.scanCount & 0xFFFF);
        if (parsed.index === 521) return toInt16((this.scanCount >>> 16) & 0xFFFF);
      }
      if (parsed.prefix === 'T' || parsed.prefix === 'TN') {
        const t = this.timers.get('T' + parsed.index);
        return t ? toInt16(t.current) : 0;
      }
      if (parsed.prefix === 'ST' || parsed.prefix === 'STN') {
        const t = this.timers.get('ST' + parsed.index);
        return t ? toInt16(t.current) : 0;
      }
      if (parsed.prefix === 'C' || parsed.prefix === 'CN') {
        const c = this.counters.get('C' + parsed.index);
        return c ? toInt16(c.current) : 0;
      }
      return toInt16(this.words.get(parsed.norm) || 0);
    }

    getDWord(tok, localScope = null) {
      const cVal = parseConstant(tok);
      if (cVal !== null) return cVal | 0;
      const s = this.resolveIndexedToken(tok, localScope);
      if (localScope && localScope.pinMap && localScope.pinMap.has(s)) {
        const mapped = localScope.pinMap.get(s);
        return (Number(mapped.val) || 0) | 0;
      }
      const db = parseDigitBitDevice(s);
      if (db) {
        const n = Math.min(32, db.bitsCount);
        let acc = 0;
        for (let k = 0; k < n; k++) {
          if (this.getBit(formatDeviceName(db.prefix, db.index + k), localScope)) {
            acc |= (1 << k);
          }
        }
        return acc | 0;
      }
      const parsed = parseDeviceToken(s);
      if (!parsed) return this.getWord(s, localScope);
      const lo = this.getWord(parsed.norm, localScope) & 0xFFFF;
      const hiName = formatDeviceName(parsed.prefix, parsed.index + 1);
      const hi = this.getWord(hiName, localScope) & 0xFFFF;
      return (hi << 16) | lo;
    }

    getFloat(tok, localScope = null) {
      const fConst = parseFloatConstant(tok);
      if (fConst !== null) return fConst;
      const bits32 = this.getDWord(tok, localScope);
      const buf = new ArrayBuffer(4);
      const view = new DataView(buf);
      view.setInt32(0, bits32, true);
      return view.getFloat32(0, true);
    }

    setFloat(tok, val, localScope = null) {
      const buf = new ArrayBuffer(4);
      const view = new DataView(buf);
      view.setFloat32(0, Number(val) || 0, true);
      const bits32 = view.getInt32(0, true);
      this.setDWord(tok, bits32, localScope);
    }

    setWord(tok, val, localScope = null) {
      const s = this.resolveIndexedToken(tok, localScope);
      const rawInt = Math.trunc(Number(val) || 0);
      const wVal = toInt16(rawInt);

      if (localScope && localScope.outPinWords && !parseDeviceToken(s)) {
        localScope.outPinWords.set(s, wVal);
        if (localScope.words) localScope.words.set(s, wVal);
        return;
      }

      const db = parseDigitBitDevice(s);
      if (db) {
        const n = Math.min(16, db.bitsCount);
        for (let k = 0; k < n; k++) {
          this.setBit(formatDeviceName(db.prefix, db.index + k), ((rawInt >> k) & 1) === 1, localScope);
        }
        return;
      }

      const parsed = parseDeviceToken(s);
      if (!parsed) {
        if (localScope && localScope.words) localScope.words.set(s, wVal);
        return;
      }
      if (parsed.prefix === 'T' || parsed.prefix === 'TN' || parsed.prefix === 'ST' || parsed.prefix === 'STN') {
        const tKey = (parsed.prefix.startsWith('ST') ? 'ST' : 'T') + parsed.index;
        const t = this.timers.get(tKey) || {
          current: 0,
          preset: 0,
          coilOn: false,
          contactOn: false,
          retentive: parsed.prefix.startsWith('ST')
        };
        t.current = Math.max(0, wVal);
        this.timers.set(tKey, t);
        return;
      }
      if (parsed.prefix === 'C' || parsed.prefix === 'CN') {
        const c = this.counters.get('C' + parsed.index) || { current: 0, preset: 0, prevPulse: false, contactOn: false };
        c.current = Math.max(0, wVal);
        this.counters.set('C' + parsed.index, c);
        return;
      }
      this.words.set(parsed.norm, wVal);
    }

    setDWord(tok, val, localScope = null) {
      const s = this.resolveIndexedToken(tok, localScope);
      const v32 = val | 0;
      if (localScope && localScope.outPinWords && !parseDeviceToken(s)) {
        localScope.outPinWords.set(s, v32);
        if (localScope.words) localScope.words.set(s, v32);
        return;
      }
      const db = parseDigitBitDevice(s);
      if (db) {
        const n = Math.min(32, db.bitsCount);
        for (let k = 0; k < n; k++) {
          this.setBit(formatDeviceName(db.prefix, db.index + k), ((v32 >> k) & 1) === 1, localScope);
        }
        return;
      }
      const parsed = parseDeviceToken(s);
      if (!parsed) {
        this.setWord(s, v32, localScope);
        return;
      }
      this.setWord(parsed.norm, v32 & 0xFFFF, localScope);
      const hiName = formatDeviceName(parsed.prefix, parsed.index + 1);
      this.setWord(hiName, (v32 >> 16) & 0xFFFF, localScope);
    }

    getEdgeKey(scopeId, lineIdx, tag) {
      return `${scopeId}::${lineIdx}::${tag}`;
    }

    checkRising(key, curVal) {
      const prev = Boolean(this.edgeStates.get(key));
      this.edgeStates.set(key, Boolean(curVal));
      return !prev && Boolean(curVal);
    }

    checkFalling(key, curVal) {
      const prev = Boolean(this.edgeStates.get(key));
      this.edgeStates.set(key, Boolean(curVal));
      return prev && !Boolean(curVal);
    }

    evalCompare(cmpOp, arg1, arg2, is32, localScope) {
      const v1 = is32 ? this.getDWord(arg1, localScope) : this.getWord(arg1, localScope);
      const v2 = is32 ? this.getDWord(arg2, localScope) : this.getWord(arg2, localScope);
      return compareNumbers(v1, cmpOp, v2);
    }

    evalConditionList(condList, resolveFn, scopeId, lineBase) {
      if (!condList || condList.length === 0) return false;
      const stack = [];
      for (let idx = 0; idx < condList.length; idx++) {
        const parts = normalizeCompareLine(condList[idx]).split(/\s+/).filter(Boolean);
        if (parts.length === 0) continue;
        const op = parts[0].toUpperCase();
        if (op === 'ORB') {
          const b = stack.length > 0 ? stack.pop() : false;
          const a = stack.length > 0 ? stack.pop() : false;
          stack.push(a || b);
          continue;
        }
        if (op === 'ANB') {
          const b = stack.length > 0 ? stack.pop() : false;
          const a = stack.length > 0 ? stack.pop() : false;
          stack.push(a && b);
          continue;
        }
        if (op === 'INV') {
          if (stack.length > 0) stack[stack.length - 1] = !stack[stack.length - 1];
          continue;
        }
        const cmpM = op.match(/^(LD|AND|OR)?(D?)(>=|<=|<>|=|>|<)$/);
        if (cmpM) {
          const prefix = cmpM[1] || (stack.length === 0 ? 'LD' : 'AND');
          const is32 = cmpM[2] === 'D';
          const res = this.evalCompare(cmpM[3], resolveFn ? resolveFn(parts[1] || 'D0') : (parts[1] || 'D0'), resolveFn ? resolveFn(parts[2] || 'K0') : (parts[2] || 'K0'), is32, null);
          if (prefix === 'LD') stack.push(res);
          else if (prefix === 'AND') {
            const top = stack.length > 0 ? stack.pop() : false;
            stack.push(top && res);
          } else if (prefix === 'OR') {
            const top = stack.length > 0 ? stack.pop() : false;
            stack.push(top || res);
          }
          continue;
        }
        const dev = resolveFn ? resolveFn(parts[1] || '') : (parts[1] || '');
        const bitOn = this.getBit(dev);
        let bitVal = false;
        if (op === 'LD' || op === 'AND' || op === 'OR') bitVal = bitOn;
        else if (op === 'LDI' || op === 'ANI' || op === 'ORI') bitVal = !bitOn;
        else if (op === 'LDP' || op === 'ANDP' || op === 'ORP') bitVal = this.checkRising(this.getEdgeKey(scopeId, `${lineBase}_${idx}`, dev), bitOn);
        else if (op === 'LDF' || op === 'ANDF' || op === 'ORF') bitVal = this.checkFalling(this.getEdgeKey(scopeId, `${lineBase}_${idx}`, dev), bitOn);

        if (op === 'LD' || op === 'LDI' || op === 'LDP' || op === 'LDF') {
          stack.push(bitVal);
        } else if (op === 'AND' || op === 'ANI' || op === 'ANDP' || op === 'ANDF') {
          const top = stack.length > 0 ? stack.pop() : false;
          stack.push(top && bitVal);
        } else if (op === 'OR' || op === 'ORI' || op === 'ORP' || op === 'ORF') {
          const top = stack.length > 0 ? stack.pop() : false;
          stack.push(top || bitVal);
        }
      }
      return stack.length > 0 ? Boolean(stack[stack.length - 1]) : false;
    }

    findFbDefinitionLayer(instanceName, allLayers) {
      const fbLayers = (allLayers || []).filter(l => l.execType === 'FB');
      if (fbLayers.length === 0) return null;
      const up = String(instanceName || '').toUpperCase();
      const exact = fbLayers.find(l => l.name.toUpperCase() === up);
      if (exact) return exact;
      const byPrefix = fbLayers.find(l => {
        const base = l.name.toUpperCase().replace(/^FB_?/, '');
        return base && up.startsWith(base);
      });
      return byPrefix || fbLayers[0];
    }

    static normalizePointer(tok) {
      const m = String(tok || '').trim().toUpperCase().match(/^P(\d+):?$/);
      if (!m) return null;
      return 'P' + parseInt(m[1], 10);
    }

    preprocessIL(rawLines) {
      const cleaned = new Array(rawLines.length).fill('');
      const pointerMap = new Map();
      const forNextMatch = new Map();
      const forIdxStack = [];
      let inFbBlock = false;

      for (let i = 0; i < rawLines.length; i++) {
        let line = String(rawLines[i] || '').trim();
        if (!line || /^(;\*|\/\/|;)/.test(line) || (/^\*/.test(line) && !/^\*P?\s+\S+/i.test(line))) continue;
        const semiIdx = line.indexOf(';');
        if (semiIdx >= 0) line = line.slice(0, semiIdx).trim();
        line = line.replace(/@\d+,\d+(?:\|[UD]+)?/gi, '').trim();
        if (!line || /^#RUNG\b/i.test(line)) continue;

        if (/^FB\s+/i.test(line)) {
          inFbBlock = true;
          cleaned[i] = line;
          continue;
        }
        if (inFbBlock) {
          cleaned[i] = line;
          if (/^ENDFB\b/i.test(line)) inFbBlock = false;
          continue;
        }

        const ptrMatch = line.match(/^(P\d+):?(?:\s+(.*))?$/i);
        if (ptrMatch) {
          const normPtr = 'P' + parseInt(ptrMatch[1].slice(1), 10);
          if (!pointerMap.has(normPtr)) pointerMap.set(normPtr, i);
          line = (ptrMatch[2] || '').trim();
        }
        line = line.replace(/^\[|\]$/g, '').trim();
        line = normalizeCompareLine(line);
        cleaned[i] = line;
        if (!line) continue;

        const firstOp = line.split(/\s+/)[0].toUpperCase();
        if (firstOp === 'FOR') {
          forIdxStack.push(i);
        } else if (firstOp === 'NEXT' && forIdxStack.length > 0) {
          const openForIdx = forIdxStack.pop();
          forNextMatch.set(openForIdx, i);
        }
      }

      return { cleaned, pointerMap, forNextMatch };
    }

    executeIL(ilText, scopeId, options = {}) {
      const {
        resolveFn = (x) => x,
        dtMs = 100,
        allLayers = [],
        getLayerIlFn = null,
        localScope = null,
        currentLayer = null
      } = options;

      const rawLines = String(ilText || '').split('\n');
      const { cleaned, pointerMap, forNextMatch } = this.preprocessIL(rawLines);
      const stack = [];
      const mpsStack = [];
      const mcStack = [];   // [{ nest, active }]
      const callStack = []; // [{ returnIdx, savedStack, savedMcDepth }]
      const forStack = [];  // [{ startIdx, remaining }]
      let rungClosed = true;

      const resTok = (t) => {
        const trimmed = String(t || '').trim();
        if (!trimmed) return '';
        const up = trimmed.toUpperCase();
        if (localScope) {
          const isPin = (localScope.pinMap && localScope.pinMap.has(up))
                     || (localScope.outPinNames && localScope.outPinNames.has(up));
          if (isPin) return up;
          if (!parseDeviceToken(up) && !parseDigitBitDevice(up) && parseConstant(up) === null) {
            const resolved = resolveFn ? resolveFn(trimmed, currentLayer) : up;
            if (resolved && resolved.toUpperCase() !== up && (parseDeviceToken(resolved) || parseConstant(resolved) !== null)) {
              return resolved.toUpperCase();
            }
            return up;
          }
          return up;
        }
        return resolveFn ? resolveFn(trimmed, currentLayer) : trimmed;
      };
      const isMcActive = () => mcStack.length === 0 || mcStack.every(m => m.active);
      const curTop = () => (stack.length > 0 ? Boolean(stack[stack.length - 1]) : false);
      const setTop = (v) => {
        if (stack.length > 0) stack[stack.length - 1] = Boolean(v);
        else stack.push(Boolean(v));
      };

      const MAX_OPS = 20000;
      let opsExecuted = 0;

      for (let i = 0; i < cleaned.length; i++) {
        if (++opsExecuted > MAX_OPS) break;
        const line = cleaned[i];
        if (!line) continue;

        // FB instance block: FB <instName> ... ENDFB
        if (/^FB\s+/i.test(line)) {
          const instName = line.replace(/^FB\s+/i, '').trim();
          const inPins = [];
          const outPins = [];
          while (i + 1 < cleaned.length) {
            i++;
            const inner = cleaned[i];
            if (!inner) continue;
            if (/^ENDFB\b/i.test(inner)) break;
            const inM = inner.match(/^IN\s+(?:([A-Za-z]+):)?([A-Za-z0-9_]+)(?:\([^)]*\))?\s*<-\s*(.+)$/i);
            if (inM) {
              const pinType = (inM[1] || '').toUpperCase();
              const pinName = inM[2].toUpperCase();
              const rhsRaw = inM[3].trim();
              const conds = rhsRaw.split(',').map(s => s.trim()).filter(Boolean);
              const firstOp = (conds[0] || '').split(/\s+/)[0].toUpperCase();
              const isBitExpr = /^(LD|LDI|LDP|LDF|AND|ANI|ANDP|ANDF|OR|ORI|ORP|ORF|LDD?[=<>]|ANDD?[=<>]|ORD?[=<>]|[=<>])/.test(firstOp);
              const isWordPin = pinType === 'W' || pinType === 'WORD' || pinType === 'D' || pinType === 'DWORD' || (!isBitExpr && pinType !== 'B' && pinType !== 'BIT');
              if (isWordPin && conds.length === 1) {
                const tokParts = conds[0].replace(/^(?:D?MOVP?)\s+/i, '').trim().split(/\s+/);
                const srcTok = resTok(tokParts[0] || 'K0');
                const is32 = pinType === 'D' || pinType === 'DWORD' || /^DMOVP?\b/i.test(conds[0]);
                const wVal = isMcActive()
                  ? (is32 ? this.getDWord(srcTok, localScope) : this.getWord(srcTok, localScope))
                  : 0;
                inPins.push({ pin: pinName, kind: 'word', is32, val: wVal });
              } else {
                const val = isMcActive() ? this.evalConditionList(conds, resTok, scopeId, `fb_${i}`) : false;
                inPins.push({ pin: pinName, kind: 'bit', val });
              }
              continue;
            }
            const outM = inner.match(/^OUT\s+([A-Za-z0-9_]+)(?::([A-Za-z]+))?(?:\([^)]*\))?\s*->\s*(.+)$/i);
            if (outM) {
              outPins.push({
                pin: outM[1].toUpperCase(),
                pinType: (outM[2] || 'B').toUpperCase(),
                cmd: outM[3].trim()
              });
            }
          }

          const fbLayer = this.findFbDefinitionLayer(instName, allLayers);
          let fbMem = this.fbScopes.get(instName);
          if (!fbMem) {
            fbMem = { bits: new Map(), words: new Map(), pinMap: new Map(), outPinValues: new Map(), outPinWords: new Map() };
            this.fbScopes.set(instName, fbMem);
          }
          fbMem.pinMap = new Map();
          fbMem.outPinNames = new Set(outPins.map(o => o.pin));
          fbMem.outPinValues = new Map();
          fbMem.outPinWords = new Map();
          for (const p of inPins) {
            if (p.kind === 'word') {
              fbMem.pinMap.set(p.pin, { kind: 'word', val: p.val, is32: p.is32 });
              fbMem.words.set(p.pin, p.val);
            } else {
              fbMem.pinMap.set(p.pin, { kind: 'bit', val: p.val });
              fbMem.bits.set(p.pin, p.val);
            }
          }

          if (fbLayer && getLayerIlFn) {
            const fbIl = getLayerIlFn(fbLayer);
            this.executeIL(fbIl, `FB:${instName}`, {
              resolveFn,
              dtMs,
              allLayers,
              getLayerIlFn,
              localScope: fbMem,
              currentLayer: fbLayer
            });
          } else if (inPins.length > 0) {
            for (const o of outPins) fbMem.outPinValues.set(o.pin, Boolean(inPins[0].val));
          }

          for (const o of outPins) {
            const oParts = o.cmd.split(/\s+/).filter(Boolean);
            const oOp = (oParts[0] || 'OUT').toUpperCase();
            if (o.pinType === 'W' || o.pinType === 'WORD' || o.pinType === 'D' || o.pinType === 'DWORD' || /^D?MOVP?$/.test(oOp)) {
              const outWordVal = fbMem.outPinWords.has(o.pin)
                ? fbMem.outPinWords.get(o.pin)
                : (fbMem.words.get(o.pin) || 0);
              const targetTok = resTok(oParts[oParts.length - 1] || '');
              if (targetTok) {
                if (o.pinType === 'D' || o.pinType === 'DWORD' || /^DMOVP?$/.test(oOp)) {
                  this.setDWord(targetTok, outWordVal, null);
                } else {
                  this.setWord(targetTok, outWordVal, null);
                }
              }
              continue;
            }
            const outActive = fbMem.outPinValues.has(o.pin) ? fbMem.outPinValues.get(o.pin) : Boolean(fbMem.bits.get(o.pin));
            const oDev = resTok(oParts[1] || oParts[0] || '');
            if (oOp === 'OUT' && oDev) this.setBit(oDev, outActive, null);
            else if (oOp === 'SET' && oDev && outActive) this.setBit(oDev, true, null);
            else if (oOp === 'RST' && oDev && outActive) this.setBit(oDev, false, null);
          }
          rungClosed = true;
          continue;
        }

        const parts = line.split(/\s+/).filter(Boolean);
        if (parts.length === 0) continue;
        const op = parts[0].toUpperCase();

        // Program Termination / Subroutine Return / Loop / Master Control
        if (op === 'END' || op === 'FEND') {
          break;
        }
        if (op === 'NOP' || op === 'STOP' || op === 'IRET' || op === 'EI' || op === 'DI') {
          if (op === 'STOP') break;
          continue;
        }
        if (op === 'SRET' || op === 'RET') {
          if (callStack.length > 0) {
            const frame = callStack.pop();
            i = frame.returnIdx;
            stack.length = 0;
            stack.push(...frame.savedStack);
            mcStack.length = Math.min(mcStack.length, frame.savedMcDepth);
          }
          continue;
        }
        if (op === 'MC') {
          let nest = 0;
          let bitDev = '';
          if (parts[1] && /^N\d+$/i.test(parts[1])) {
            nest = parseInt(parts[1].slice(1), 10) || 0;
            bitDev = parts[2] ? resTok(parts[2]) : '';
          } else if (parts[1]) {
            bitDev = resTok(parts[1]);
          }
          const active = isMcActive() && curTop();
          if (bitDev) this.setBit(bitDev, active, localScope);
          while (mcStack.length > 0 && mcStack[mcStack.length - 1].nest >= nest) {
            mcStack.pop();
          }
          mcStack.push({ nest, active });
          stack.length = 0;
          rungClosed = true;
          continue;
        }
        if (op === 'MCR') {
          const nest = (parts[1] && /^N\d+$/i.test(parts[1])) ? (parseInt(parts[1].slice(1), 10) || 0) : 0;
          while (mcStack.length > 0 && mcStack[mcStack.length - 1].nest >= nest) {
            mcStack.pop();
          }
          stack.length = 0;
          rungClosed = true;
          continue;
        }
        if (op === 'FOR') {
          const rawCnt = isMcActive() ? this.getWord(resTok(parts[1] || 'K0'), localScope) : 0;
          const cnt = Math.min(1000, Math.max(0, rawCnt));
          stack.length = 0;
          rungClosed = true;
          if (cnt <= 0 || forStack.length >= 8) {
            i = forNextMatch.has(i) ? forNextMatch.get(i) : cleaned.length;
            continue;
          }
          forStack.push({ startIdx: i, remaining: cnt });
          continue;
        }
        if (op === 'NEXT') {
          stack.length = 0;
          rungClosed = true;
          if (forStack.length > 0) {
            const topFor = forStack[forStack.length - 1];
            topFor.remaining -= 1;
            if (topFor.remaining > 0) {
              i = topFor.startIdx;
              continue;
            }
            forStack.pop();
          }
          continue;
        }
        if (op === 'BREAK' || op === 'BREAKP') {
          const bCond = isMcActive() ? curTop() : false;
          const bExec = op === 'BREAKP' ? this.checkRising(this.getEdgeKey(scopeId, i, op), bCond) : bCond;
          stack.length = 0;
          rungClosed = true;
          if (bExec && forStack.length > 0) {
            const topFor = forStack.pop();
            const ptrArg = parts.slice(1).find(t => /^P\d+$/i.test(t));
            const remArg = parts.slice(1).find(t => !/^P\d+$/i.test(t));
            if (remArg) {
              this.setWord(resTok(remArg), topFor.remaining, localScope);
            }
            const normPtr = ptrArg ? PlcSimulatorEngine.normalizePointer(resTok(ptrArg)) : '';
            if (normPtr && pointerMap.has(normPtr)) {
              i = pointerMap.get(normPtr) - 1;
            } else {
              i = forNextMatch.has(topFor.startIdx) ? forNextMatch.get(topFor.startIdx) : cleaned.length;
            }
          }
          continue;
        }

        // Stack / Branch Ops
        if (op === 'MPS') { mpsStack.push(curTop()); rungClosed = false; continue; }
        if (op === 'MRD') { if (mpsStack.length > 0) setTop(mpsStack[mpsStack.length - 1]); rungClosed = false; continue; }
        if (op === 'MPP') { if (mpsStack.length > 0) setTop(mpsStack.pop()); rungClosed = false; continue; }
        if (op === 'ORB') {
          const b = stack.length > 0 ? stack.pop() : false;
          const a = stack.length > 0 ? stack.pop() : false;
          stack.push(a || b);
          rungClosed = false;
          continue;
        }
        if (op === 'ANB') {
          const b = stack.length > 0 ? stack.pop() : false;
          const a = stack.length > 0 ? stack.pop() : false;
          stack.push(a && b);
          rungClosed = false;
          continue;
        }
        if (op === 'INV') { setTop(!curTop()); rungClosed = false; continue; }
        if (op === 'MEP' || op === 'EGP') { setTop(this.checkRising(this.getEdgeKey(scopeId, i, op), curTop())); rungClosed = false; continue; }
        if (op === 'MEF' || op === 'EGF') { setTop(this.checkFalling(this.getEdgeKey(scopeId, i, op), curTop())); rungClosed = false; continue; }

        // Inline Compare Contacts: LD=, AND>=, OR<>, LDD>, or bare bracketed [= D0 K1]
        const cmpM = op.match(/^(LD|AND|OR)?(D?)(>=|<=|<>|=|>|<)$/);
        if (cmpM) {
          const prefix = cmpM[1] || (rungClosed && mpsStack.length === 0 ? 'LD' : 'AND');
          const is32 = cmpM[2] === 'D';
          const cmpOp = cmpM[3];
          const a1 = resTok(parts[1] || 'D0');
          const a2 = resTok(parts[2] || 'K0');
          const res = this.evalCompare(cmpOp, a1, a2, is32, localScope);
          if (prefix === 'LD') {
            if (rungClosed && mpsStack.length === 0) stack.length = 0;
            stack.push(res);
          } else if (prefix === 'AND') {
            setTop(curTop() && res);
          } else if (prefix === 'OR') {
            setTop(curTop() || res);
          }
          rungClosed = false;
          continue;
        }

        // Standard / Pulse Contacts
        if (op === 'LD' || op === 'LDI' || op === 'LDP' || op === 'LDF' ||
            op === 'AND' || op === 'ANI' || op === 'ANDP' || op === 'ANDF' ||
            op === 'OR' || op === 'ORI' || op === 'ORP' || op === 'ORF') {
          const dev = resTok(parts[1] || '');
          const rawBit = this.getBit(dev, localScope);
          let val = rawBit;
          if (op === 'LDI' || op === 'ANI' || op === 'ORI') {
            val = !rawBit;
          } else if (op === 'LDP' || op === 'ANDP' || op === 'ORP') {
            val = this.checkRising(this.getEdgeKey(scopeId, i, dev), rawBit);
            if (val) {
              const pDev = parseDeviceToken(this.resolveIndexedToken(dev, localScope));
              if (pDev) this.lastScanRisingDevs.add(pDev.norm);
            }
          } else if (op === 'LDF' || op === 'ANDF' || op === 'ORF') {
            val = this.checkFalling(this.getEdgeKey(scopeId, i, dev), rawBit);
            if (val) {
              const pDev = parseDeviceToken(this.resolveIndexedToken(dev, localScope));
              if (pDev) this.lastScanFallingDevs.add(pDev.norm);
            }
          }

          if (op === 'LD' || op === 'LDI' || op === 'LDP' || op === 'LDF') {
            if (rungClosed && mpsStack.length === 0) stack.length = 0;
            stack.push(val);
          } else if (op === 'AND' || op === 'ANI' || op === 'ANDP' || op === 'ANDF') {
            setTop(curTop() && val);
          } else if (op === 'OR' || op === 'ORI' || op === 'ORP' || op === 'ORF') {
            setTop(curTop() || val);
          }
          rungClosed = false;
          continue;
        }

        const cond = isMcActive() ? curTop() : false;
        rungClosed = true;

        // Output / Timer (T / ST / OUTH) / Counter / Bit Ops
        if (op === 'OUT' || op === 'OUTH') {
          const dev = this.resolveIndexedToken(resTok(parts[1] || ''), localScope);
          const parsed = parseDeviceToken(dev);
          if (parsed && (parsed.prefix === 'T' || parsed.prefix === 'ST')) {
            const isRetentive = parsed.prefix === 'ST';
            const unitMs = op === 'OUTH' ? 10 : 100;
            const presetArg = resTok(parts[2] || 'K0');
            const presetVal = (parseConstant(presetArg) !== null) ? parseConstant(presetArg) : this.getWord(presetArg, localScope);
            const t = this.timers.get(parsed.norm) || {
              current: 0,
              preset: presetVal,
              coilOn: false,
              contactOn: false,
              retentive: isRetentive
            };
            t.retentive = isRetentive;
            t.preset = Math.max(0, Number(presetVal) || 0);
            t.coilOn = cond;
            if (!cond) {
              if (!isRetentive) {
                t.current = 0;
                t.contactOn = false;
              }
            } else {
              t.current += dtMs / unitMs;
              if (t.current >= t.preset) {
                t.current = t.preset;
                t.contactOn = true;
              }
            }
            this.timers.set(parsed.norm, t);
          } else if (parsed && parsed.prefix === 'C') {
            const presetArg = resTok(parts[2] || 'K0');
            const presetVal = (parseConstant(presetArg) !== null) ? parseConstant(presetArg) : this.getWord(presetArg, localScope);
            const c = this.counters.get(parsed.norm) || { current: 0, preset: presetVal, prevPulse: false, contactOn: false };
            c.preset = Math.max(0, Number(presetVal) || 0);
            if (!c.prevPulse && cond) {
              if (c.current < c.preset) c.current += 1;
              if (c.current >= c.preset) c.contactOn = true;
            }
            c.prevPulse = cond;
            this.counters.set(parsed.norm, c);
          } else {
            this.setBit(dev, cond, localScope);
          }
          continue;
        }

        if (op === 'SET') {
          if (cond) this.setBit(resTok(parts[1] || ''), true, localScope);
          continue;
        }
        if (op === 'RST') {
          if (cond) {
            const dev = this.resolveIndexedToken(resTok(parts[1] || ''), localScope);
            const parsed = parseDeviceToken(dev);
            if (parsed && (parsed.prefix === 'T' || parsed.prefix === 'ST')) {
              const isRetentive = parsed.prefix === 'ST';
              const t = this.timers.get(parsed.norm) || { current: 0, preset: 0, coilOn: false, contactOn: false, retentive: isRetentive };
              t.current = 0;
              t.coilOn = false;
              t.contactOn = false;
              this.timers.set(parsed.norm, t);
            } else if (parsed && parsed.prefix === 'C') {
              const c = this.counters.get(parsed.norm) || { current: 0, preset: 0, prevPulse: false, contactOn: false };
              c.current = 0;
              c.contactOn = false;
              this.counters.set(parsed.norm, c);
            } else if (parsed && WORD_PREFIXES.has(parsed.prefix)) {
              this.setWord(dev, 0, localScope);
            } else {
              this.setBit(dev, false, localScope);
            }
          }
          continue;
        }
        if (op === 'PLS') {
          const dev = resTok(parts[1] || '');
          const trig = this.checkRising(this.getEdgeKey(scopeId, i, 'PLS'), cond);
          this.setBit(dev, trig, localScope);
          continue;
        }
        if (op === 'PLF') {
          const dev = resTok(parts[1] || '');
          const trig = this.checkFalling(this.getEdgeKey(scopeId, i, 'PLF'), cond);
          this.setBit(dev, trig, localScope);
          continue;
        }
        if (op === 'FF') {
          const dev = resTok(parts[1] || '');
          if (this.checkRising(this.getEdgeKey(scopeId, i, 'FF'), cond)) {
            this.setBit(dev, !this.getBit(dev, localScope), localScope);
          }
          continue;
        }

        // Application & Flow Control Instructions (support P-suffix rising-edge execution)
        if (op === 'SCJ') {
          const scjKey = this.getEdgeKey(scopeId, i, 'SCJ');
          if (!cond) {
            this.scjArmed.delete(scjKey);
            continue;
          }
          if (this.scjArmed.get(scjKey)) {
            const ptr = PlcSimulatorEngine.normalizePointer(resTok(parts[1] || ''));
            if (ptr && pointerMap.has(ptr)) {
              stack.length = 0;
              i = pointerMap.get(ptr) - 1;
            }
          } else {
            // SCJ executes normally on the first scan ON and jumps starting on the next scan
            this.scjArmed.set(scjKey, true);
          }
          continue;
        }

        const isPulsed = op.length > 1 && op.endsWith('P') && op !== 'JMP' && op !== 'STOP' && op !== 'NOP' && op !== 'SWAP' && op !== 'CMP' && op !== 'DCMP' && op !== 'ZCP' && op !== 'DZCP';
        const baseOp = isPulsed ? op.slice(0, -1) : op;
        const execOk = isPulsed ? this.checkRising(this.getEdgeKey(scopeId, i, op), cond) : cond;
        if (!execOk) continue;

        if (baseOp === 'ALT') {
          const dev = resTok(parts[1] || '');
          this.setBit(dev, !this.getBit(dev, localScope), localScope);
        } else if (baseOp === 'GOEND') {
          break;
        } else if (baseOp === 'CJ' || baseOp === 'JMP') {
          const ptr = PlcSimulatorEngine.normalizePointer(resTok(parts[1] || ''));
          if (ptr && pointerMap.has(ptr)) {
            stack.length = 0;
            i = pointerMap.get(ptr) - 1;
            continue;
          }
        } else if (baseOp === 'CALL' || baseOp === 'ECALL') {
          const ptr = PlcSimulatorEngine.normalizePointer(resTok(parts[1] || ''));
          if (ptr && pointerMap.has(ptr) && callStack.length < 16) {
            callStack.push({
              returnIdx: i,
              savedStack: [...stack],
              savedMcDepth: mcStack.length
            });
            stack.length = 0;
            i = pointerMap.get(ptr) - 1;
            continue;
          }
        } else if (baseOp === 'MOV' || baseOp === 'CML') {
          const src = resTok(parts[1] || 'K0');
          const dst = resTok(parts[2] || 'D0');
          const val = this.getWord(src, localScope);
          this.setWord(dst, baseOp === 'CML' ? (~val) : val, localScope);
        } else if (baseOp === 'DMOV' || baseOp === 'DCML') {
          const src = resTok(parts[1] || 'K0');
          const dst = resTok(parts[2] || 'D0');
          const val = this.getDWord(src, localScope);
          this.setDWord(dst, baseOp === 'DCML' ? (~val) : val, localScope);
        } else if (baseOp === 'EMOV') {
          const src = resTok(parts[1] || 'E0');
          const dst = resTok(parts[2] || 'D0');
          this.setFloat(dst, this.getFloat(src, localScope), localScope);
        } else if (baseOp === 'BMOV') {
          const srcTok = this.resolveIndexedToken(resTok(parts[1] || ''), localScope);
          const dstTok = this.resolveIndexedToken(resTok(parts[2] || ''), localScope);
          const cnt = Math.min(512, Math.max(0, this.getWord(resTok(parts[3] || 'K0'), localScope)));
          const pSrc = parseDeviceToken(srcTok);
          const pDst = parseDeviceToken(dstTok);
          const dbSrc = parseDigitBitDevice(srcTok);
          const dbDst = parseDigitBitDevice(dstTok);
          const vals = [];
          for (let k = 0; k < cnt; k++) {
            const sName = pSrc ? formatDeviceName(pSrc.prefix, pSrc.index + k)
              : (dbSrc ? `K${dbSrc.digits}${formatDeviceName(dbSrc.prefix, dbSrc.index + k * dbSrc.bitsCount)}` : srcTok);
            vals.push(this.getWord(sName, localScope));
          }
          for (let k = 0; k < cnt; k++) {
            const dName = pDst ? formatDeviceName(pDst.prefix, pDst.index + k)
              : (dbDst ? `K${dbDst.digits}${formatDeviceName(dbDst.prefix, dbDst.index + k * dbDst.bitsCount)}` : dstTok);
            this.setWord(dName, vals[k], localScope);
          }
        } else if (baseOp === 'FMOV') {
          const srcTok = resTok(parts[1] || 'K0');
          const dstTok = this.resolveIndexedToken(resTok(parts[2] || ''), localScope);
          const cnt = Math.min(512, Math.max(0, this.getWord(resTok(parts[3] || 'K0'), localScope)));
          const fillVal = this.getWord(srcTok, localScope);
          const pDst = parseDeviceToken(dstTok);
          const dbDst = parseDigitBitDevice(dstTok);
          for (let k = 0; k < cnt; k++) {
            const dName = pDst ? formatDeviceName(pDst.prefix, pDst.index + k)
              : (dbDst ? `K${dbDst.digits}${formatDeviceName(dbDst.prefix, dbDst.index + k * dbDst.bitsCount)}` : dstTok);
            this.setWord(dName, fillVal, localScope);
          }
        } else if (baseOp === 'WAND' || baseOp === 'WOR' || baseOp === 'WXOR') {
          if (parts.length >= 3) {
            const a = parts.length >= 4 ? this.getWord(resTok(parts[1]), localScope) : this.getWord(resTok(parts[2]), localScope);
            const b = parts.length >= 4 ? this.getWord(resTok(parts[2]), localScope) : this.getWord(resTok(parts[1]), localScope);
            const dst = resTok(parts.length >= 4 ? parts[3] : parts[2]);
            let res = 0;
            if (baseOp === 'WAND') res = a & b;
            else if (baseOp === 'WOR') res = a | b;
            else res = a ^ b;
            this.setWord(dst, res, localScope);
          }
        } else if (baseOp === 'DAND' || baseOp === 'DOR' || baseOp === 'DXOR') {
          if (parts.length >= 3) {
            const a = parts.length >= 4 ? this.getDWord(resTok(parts[1]), localScope) : this.getDWord(resTok(parts[2]), localScope);
            const b = parts.length >= 4 ? this.getDWord(resTok(parts[2]), localScope) : this.getDWord(resTok(parts[1]), localScope);
            const dst = resTok(parts.length >= 4 ? parts[3] : parts[2]);
            let res = 0;
            if (baseOp === 'DAND') res = a & b;
            else if (baseOp === 'DOR') res = a | b;
            else res = a ^ b;
            this.setDWord(dst, res, localScope);
          }
        } else if (baseOp === 'SFTL' || baseOp === 'SFTR') {
          const pSrc = parseDeviceToken(this.resolveIndexedToken(resTok(parts[1] || ''), localScope));
          const pDst = parseDeviceToken(this.resolveIndexedToken(resTok(parts[2] || ''), localScope));
          const n1 = Math.min(512, Math.max(1, this.getWord(resTok(parts[3] || 'K16'), localScope)));
          const n2 = Math.min(n1, Math.max(1, this.getWord(resTok(parts[4] || 'K1'), localScope)));
          if (pSrc && pDst) {
            const oldDst = new Array(n1);
            for (let k = 0; k < n1; k++) {
              oldDst[k] = this.getBit(formatDeviceName(pDst.prefix, pDst.index + k), localScope);
            }
            const srcBits = new Array(n2);
            for (let k = 0; k < n2; k++) {
              srcBits[k] = this.getBit(formatDeviceName(pSrc.prefix, pSrc.index + k), localScope);
            }
            for (let k = 0; k < n1; k++) {
              let nextBit = false;
              if (baseOp === 'SFTL') {
                nextBit = k < n2 ? srcBits[k] : oldDst[k - n2];
              } else {
                nextBit = k >= n1 - n2 ? srcBits[k - (n1 - n2)] : oldDst[k + n2];
              }
              this.setBit(formatDeviceName(pDst.prefix, pDst.index + k), nextBit, localScope);
            }
          }
        } else if (baseOp === 'SFR' || baseOp === 'SFL' || baseOp === 'BSFR' || baseOp === 'BSFL') {
          const dst = resTok(parts[1] || 'D0');
          const n = (baseOp === 'BSFR' || baseOp === 'BSFL') ? 1 : Math.max(0, Math.min(16, this.getWord(resTok(parts[2] || 'K1'), localScope)));
          const v = this.getWord(dst, localScope) & 0xFFFF;
          const shifted = (baseOp === 'SFL' || baseOp === 'BSFL')
            ? ((v << n) & 0xFFFF)
            : ((v >>> n) & 0xFFFF);
          this.setWord(dst, shifted, localScope);
        } else if (baseOp === 'BSET' || baseOp === 'BRST') {
          const dst = resTok(parts[1] || 'D0');
          const bitPos = Math.max(0, Math.min(15, this.getWord(resTok(parts[2] || 'K0'), localScope)));
          const v = this.getWord(dst, localScope) & 0xFFFF;
          const nextV = baseOp === 'BSET' ? (v | (1 << bitPos)) : (v & ~(1 << bitPos));
          this.setWord(dst, nextV, localScope);
        } else if (baseOp === 'TEST' || baseOp === 'DTEST') {
          const src = resTok(parts[1] || 'D0');
          const bitPos = Math.max(0, Math.min(baseOp === 'DTEST' ? 31 : 15, this.getWord(resTok(parts[2] || 'K0'), localScope)));
          const dstBit = resTok(parts[3] || 'M0');
          const v = baseOp === 'DTEST' ? (this.getDWord(src, localScope) >>> 0) : (this.getWord(src, localScope) & 0xFFFF);
          this.setBit(dstBit, ((v >>> bitPos) & 1) === 1, localScope);
        } else if (baseOp === 'ROL' || baseOp === 'ROR') {
          const dst = resTok(parts[1] || 'D0');
          const n = parts.length >= 3 ? this.getWord(resTok(parts[2]), localScope) : 1;
          const shift = ((n % 16) + 16) % 16;
          const v = this.getWord(dst, localScope) & 0xFFFF;
          const rotated = baseOp === 'ROL'
            ? ((v << shift) | (v >>> (16 - shift))) & 0xFFFF
            : ((v >>> shift) | (v << (16 - shift))) & 0xFFFF;
          this.setWord(dst, rotated, localScope);
        } else if (baseOp === 'NEG') {
          const dst = resTok(parts[1] || 'D0');
          this.setWord(dst, -this.getWord(dst, localScope), localScope);
        } else if (baseOp === 'DNEG') {
          const dst = resTok(parts[1] || 'D0');
          this.setDWord(dst, -this.getDWord(dst, localScope), localScope);
        } else if (baseOp === 'SWAP' || (op === 'SWAPP')) {
          const dst = resTok(parts[1] || 'D0');
          const v = this.getWord(dst, localScope) & 0xFFFF;
          this.setWord(dst, ((v & 0xFF) << 8) | ((v >>> 8) & 0xFF), localScope);
        } else if (baseOp === 'INC') {
          const dst = resTok(parts[1] || 'D0');
          this.setWord(dst, this.getWord(dst, localScope) + 1, localScope);
        } else if (baseOp === 'DEC') {
          const dst = resTok(parts[1] || 'D0');
          this.setWord(dst, this.getWord(dst, localScope) - 1, localScope);
        } else if (baseOp === 'DINC') {
          const dst = resTok(parts[1] || 'D0');
          this.setDWord(dst, this.getDWord(dst, localScope) + 1, localScope);
        } else if (baseOp === 'DDEC') {
          const dst = resTok(parts[1] || 'D0');
          this.setDWord(dst, this.getDWord(dst, localScope) - 1, localScope);
        } else if (baseOp === '+' || baseOp === 'ADD') {
          if (parts.length >= 4) {
            this.setWord(resTok(parts[3]), this.getWord(resTok(parts[1]), localScope) + this.getWord(resTok(parts[2]), localScope), localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setWord(dst, this.getWord(dst, localScope) + this.getWord(resTok(parts[1]), localScope), localScope);
          }
        } else if (baseOp === '-' || baseOp === 'SUB') {
          if (parts.length >= 4) {
            this.setWord(resTok(parts[3]), this.getWord(resTok(parts[1]), localScope) - this.getWord(resTok(parts[2]), localScope), localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setWord(dst, this.getWord(dst, localScope) - this.getWord(resTok(parts[1]), localScope), localScope);
          }
        } else if (baseOp === '*' || baseOp === 'MUL') {
          if (parts.length >= 4) {
            this.setDWord(resTok(parts[3]), this.getWord(resTok(parts[1]), localScope) * this.getWord(resTok(parts[2]), localScope), localScope);
          }
        } else if (baseOp === '/' || baseOp === 'DIV') {
          if (parts.length >= 4) {
            const d2 = this.getWord(resTok(parts[2]), localScope);
            if (d2 !== 0) {
              const d1 = this.getWord(resTok(parts[1]), localScope);
              const q = Math.trunc(d1 / d2);
              const rem = d1 % d2;
              const dst = resTok(parts[3]);
              this.setWord(dst, q, localScope);
              const resolvedDst = this.resolveIndexedToken(dst, localScope);
              const pDst = parseDeviceToken(resolvedDst);
              if (pDst) this.setWord(formatDeviceName(pDst.prefix, pDst.index + 1), rem, localScope);
            }
          }
        } else if (baseOp === 'D+' || baseOp === 'DADD') {
          if (parts.length >= 4) {
            this.setDWord(resTok(parts[3]), (this.getDWord(resTok(parts[1]), localScope) + this.getDWord(resTok(parts[2]), localScope)) | 0, localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setDWord(dst, (this.getDWord(dst, localScope) + this.getDWord(resTok(parts[1]), localScope)) | 0, localScope);
          }
        } else if (baseOp === 'D-' || baseOp === 'DSUB') {
          if (parts.length >= 4) {
            this.setDWord(resTok(parts[3]), (this.getDWord(resTok(parts[1]), localScope) - this.getDWord(resTok(parts[2]), localScope)) | 0, localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setDWord(dst, (this.getDWord(dst, localScope) - this.getDWord(resTok(parts[1]), localScope)) | 0, localScope);
          }
        } else if (baseOp === 'D*' || baseOp === 'DMUL') {
          if (parts.length >= 4) {
            const prod = Math.imul(this.getDWord(resTok(parts[1]), localScope), this.getDWord(resTok(parts[2]), localScope));
            this.setDWord(resTok(parts[3]), prod, localScope);
          }
        } else if (baseOp === 'D/' || baseOp === 'DDIV') {
          if (parts.length >= 4) {
            const d2 = this.getDWord(resTok(parts[2]), localScope);
            if (d2 !== 0) {
              const d1 = this.getDWord(resTok(parts[1]), localScope);
              const q = Math.trunc(d1 / d2);
              const rem = d1 % d2;
              const dst = resTok(parts[3]);
              this.setDWord(dst, q, localScope);
              const resolvedDst = this.resolveIndexedToken(dst, localScope);
              const pDst = parseDeviceToken(resolvedDst);
              if (pDst) this.setDWord(formatDeviceName(pDst.prefix, pDst.index + 2), rem, localScope);
            }
          }
        } else if (baseOp === 'E+' || baseOp === 'EADD') {
          if (parts.length >= 4) {
            this.setFloat(resTok(parts[3]), this.getFloat(resTok(parts[1]), localScope) + this.getFloat(resTok(parts[2]), localScope), localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setFloat(dst, this.getFloat(dst, localScope) + this.getFloat(resTok(parts[1]), localScope), localScope);
          }
        } else if (baseOp === 'E-' || baseOp === 'ESUB') {
          if (parts.length >= 4) {
            this.setFloat(resTok(parts[3]), this.getFloat(resTok(parts[1]), localScope) - this.getFloat(resTok(parts[2]), localScope), localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setFloat(dst, this.getFloat(dst, localScope) - this.getFloat(resTok(parts[1]), localScope), localScope);
          }
        } else if (baseOp === 'E*' || baseOp === 'EMUL') {
          if (parts.length >= 4) {
            this.setFloat(resTok(parts[3]), this.getFloat(resTok(parts[1]), localScope) * this.getFloat(resTok(parts[2]), localScope), localScope);
          } else if (parts.length === 3) {
            const dst = resTok(parts[2]);
            this.setFloat(dst, this.getFloat(dst, localScope) * this.getFloat(resTok(parts[1]), localScope), localScope);
          }
        } else if (baseOp === 'E/' || baseOp === 'EDIV') {
          const d2 = this.getFloat(resTok(parts.length >= 4 ? parts[2] : parts[1]), localScope);
          if (d2 !== 0) {
            if (parts.length >= 4) {
              this.setFloat(resTok(parts[3]), this.getFloat(resTok(parts[1]), localScope) / d2, localScope);
            } else if (parts.length === 3) {
              const dst = resTok(parts[2]);
              this.setFloat(dst, this.getFloat(dst, localScope) / d2, localScope);
            }
          }
        } else if (baseOp === 'FLT' || baseOp === 'DFLT') {
          const srcVal = baseOp === 'DFLT' ? this.getDWord(resTok(parts[1] || 'D0'), localScope) : this.getWord(resTok(parts[1] || 'D0'), localScope);
          this.setFloat(resTok(parts[2] || 'D0'), srcVal, localScope);
        } else if (baseOp === 'INT' || baseOp === 'DINT') {
          const fVal = Math.trunc(this.getFloat(resTok(parts[1] || 'D0'), localScope));
          if (baseOp === 'DINT') this.setDWord(resTok(parts[2] || 'D0'), fVal, localScope);
          else this.setWord(resTok(parts[2] || 'D0'), fVal, localScope);
        } else if (baseOp === 'BCD' || baseOp === 'DBCD') {
          const src = resTok(parts[1] || 'D0');
          const dst = resTok(parts[2] || 'D0');
          if (baseOp === 'DBCD') this.setDWord(dst, binToBcd(this.getDWord(src, localScope), 8), localScope);
          else this.setWord(dst, binToBcd(this.getWord(src, localScope), 4), localScope);
        } else if (baseOp === 'BIN' || baseOp === 'DBIN') {
          const src = resTok(parts[1] || 'D0');
          const dst = resTok(parts[2] || 'D0');
          if (baseOp === 'DBIN') this.setDWord(dst, bcdToBin(this.getDWord(src, localScope), 8), localScope);
          else this.setWord(dst, bcdToBin(this.getWord(src, localScope), 4), localScope);
        } else if (baseOp === 'WSUM' || baseOp === 'DWSUM' || baseOp === 'MEAN') {
          const srcTok = this.resolveIndexedToken(resTok(parts[1] || 'D0'), localScope);
          const n = Math.min(256, Math.max(1, this.getWord(resTok(parts[2] || 'K1'), localScope)));
          const dst = resTok(parts[3] || 'D0');
          const pSrc = parseDeviceToken(srcTok);
          let sum = 0;
          for (let k = 0; k < n; k++) {
            const sName = pSrc ? formatDeviceName(pSrc.prefix, pSrc.index + (baseOp === 'DWSUM' ? k * 2 : k)) : srcTok;
            sum += baseOp === 'DWSUM' ? this.getDWord(sName, localScope) : this.getWord(sName, localScope);
          }
          if (baseOp === 'MEAN') this.setWord(dst, Math.trunc(sum / n), localScope);
          else this.setDWord(dst, sum | 0, localScope);
        } else if (baseOp === 'DELTA') {
          const src = resTok(parts[1] || 'D0');
          const dst = resTok(parts[2] || 'D0');
          const curVal = this.getWord(src, localScope);
          const dKey = this.getEdgeKey(scopeId, i, `DELTA_${src}`);
          const prevVal = this.deltaStates.has(dKey) ? this.deltaStates.get(dKey) : curVal;
          this.deltaStates.set(dKey, curVal);
          this.setWord(dst, curVal - prevVal, localScope);
        } else if (baseOp === 'CMP' || baseOp === 'DCMP') {
          const is32 = baseOp === 'DCMP';
          const v1 = is32 ? this.getDWord(resTok(parts[1] || 'D0'), localScope) : this.getWord(resTok(parts[1] || 'D0'), localScope);
          const v2 = is32 ? this.getDWord(resTok(parts[2] || 'K0'), localScope) : this.getWord(resTok(parts[2] || 'K0'), localScope);
          const dstTok = this.resolveIndexedToken(resTok(parts[3] || 'M0'), localScope);
          const pDst = parseDeviceToken(dstTok);
          if (pDst) {
            this.setBit(formatDeviceName(pDst.prefix, pDst.index), v1 > v2, localScope);
            this.setBit(formatDeviceName(pDst.prefix, pDst.index + 1), v1 === v2, localScope);
            this.setBit(formatDeviceName(pDst.prefix, pDst.index + 2), v1 < v2, localScope);
          }
        } else if (baseOp === 'ZCP' || baseOp === 'DZCP') {
          const is32 = baseOp === 'DZCP';
          const s1 = is32 ? this.getDWord(resTok(parts[1] || 'K0'), localScope) : this.getWord(resTok(parts[1] || 'K0'), localScope);
          const s2 = is32 ? this.getDWord(resTok(parts[2] || 'K0'), localScope) : this.getWord(resTok(parts[2] || 'K0'), localScope);
          const sv = is32 ? this.getDWord(resTok(parts[3] || 'D0'), localScope) : this.getWord(resTok(parts[3] || 'D0'), localScope);
          const dstTok = this.resolveIndexedToken(resTok(parts[4] || 'M0'), localScope);
          const pDst = parseDeviceToken(dstTok);
          if (pDst) {
            this.setBit(formatDeviceName(pDst.prefix, pDst.index), sv < s1, localScope);
            this.setBit(formatDeviceName(pDst.prefix, pDst.index + 1), sv >= s1 && sv <= s2, localScope);
            this.setBit(formatDeviceName(pDst.prefix, pDst.index + 2), sv > s2, localScope);
          }
        } else if (baseOp === 'DECO') {
          const srcVal = this.getWord(resTok(parts[1] || 'D0'), localScope);
          const dstTok = this.resolveIndexedToken(resTok(parts[2] || 'M0'), localScope);
          const n = Math.min(8, Math.max(1, this.getWord(resTok(parts[3] || 'K4'), localScope)));
          const totalBits = 1 << n;
          const activeBit = srcVal & (totalBits - 1);
          const pDst = parseDeviceToken(dstTok);
          if (pDst) {
            if (WORD_PREFIXES.has(pDst.prefix)) {
              this.setWord(pDst.norm, 1 << (activeBit & 15), localScope);
            } else {
              for (let k = 0; k < totalBits; k++) {
                this.setBit(formatDeviceName(pDst.prefix, pDst.index + k), k === activeBit, localScope);
              }
            }
          }
        } else if (baseOp === 'ENCO') {
          const srcTok = this.resolveIndexedToken(resTok(parts[1] || 'M0'), localScope);
          const dst = resTok(parts[2] || 'D0');
          const n = Math.min(8, Math.max(1, this.getWord(resTok(parts[3] || 'K4'), localScope)));
          const totalBits = 1 << n;
          const pSrc = parseDeviceToken(srcTok);
          let foundIdx = 0;
          if (pSrc) {
            if (WORD_PREFIXES.has(pSrc.prefix)) {
              const w = this.getWord(pSrc.norm, localScope) & 0xFFFF;
              for (let k = Math.min(16, totalBits) - 1; k >= 0; k--) {
                if ((w >>> k) & 1) { foundIdx = k; break; }
              }
            } else {
              for (let k = totalBits - 1; k >= 0; k--) {
                if (this.getBit(formatDeviceName(pSrc.prefix, pSrc.index + k), localScope)) {
                  foundIdx = k;
                  break;
                }
              }
            }
          }
          this.setWord(dst, foundIdx, localScope);
        } else if (baseOp === 'SQR' || baseOp === 'ESQR') {
          const src = resTok(parts[1] || 'D0');
          const dst = resTok(parts[2] || 'D0');
          if (baseOp === 'ESQR') {
            this.setFloat(dst, Math.sqrt(Math.max(0, this.getFloat(src, localScope))), localScope);
          } else {
            this.setWord(dst, Math.trunc(Math.sqrt(Math.max(0, this.getWord(src, localScope)))), localScope);
          }
        } else if (baseOp === 'SIN' || baseOp === 'COS' || baseOp === 'TAN') {
          const v = this.getFloat(resTok(parts[1] || 'D0'), localScope);
          const dst = resTok(parts[2] || 'D0');
          const out = baseOp === 'SIN' ? Math.sin(v) : (baseOp === 'COS' ? Math.cos(v) : Math.tan(v));
          this.setFloat(dst, out, localScope);
        } else if (baseOp === 'ZRST') {
          const p1 = parseDeviceToken(this.resolveIndexedToken(resTok(parts[1] || ''), localScope));
          const p2 = parseDeviceToken(this.resolveIndexedToken(resTok(parts[2] || ''), localScope));
          if (p1 && p2 && p1.prefix === p2.prefix) {
            const lo = Math.min(p1.index, p2.index);
            const hi = Math.min(lo + 256, Math.max(p1.index, p2.index));
            for (let idx = lo; idx <= hi; idx++) {
              const name = formatDeviceName(p1.prefix, idx);
              if (p1.prefix === 'T' || p1.prefix === 'ST' || p1.prefix === 'C') {
                if (p1.prefix === 'C') {
                  this.counters.set(name, { current: 0, preset: 0, prevPulse: false, contactOn: false });
                } else {
                  this.timers.set(name, { current: 0, preset: 0, coilOn: false, contactOn: false, retentive: p1.prefix === 'ST' });
                }
              } else if (WORD_PREFIXES.has(p1.prefix)) {
                this.setWord(name, 0, localScope);
              } else {
                this.setBit(name, false, localScope);
              }
            }
          }
        } else if (baseOp === 'BKRST') {
          const p1 = parseDeviceToken(this.resolveIndexedToken(resTok(parts[1] || ''), localScope));
          const cnt = Math.min(256, Math.max(1, this.getWord(resTok(parts[2] || 'K1'), localScope)));
          if (p1) {
            for (let k = 0; k < cnt; k++) {
              const name = formatDeviceName(p1.prefix, p1.index + k);
              if (WORD_PREFIXES.has(p1.prefix)) this.setWord(name, 0, localScope);
              else this.setBit(name, false, localScope);
            }
          }
        } else if (baseOp === 'XCH') {
          const d1 = resTok(parts[1] || '');
          const d2 = resTok(parts[2] || '');
          const v1 = this.getWord(d1, localScope);
          const v2 = this.getWord(d2, localScope);
          this.setWord(d1, v2, localScope);
          this.setWord(d2, v1, localScope);
        } else if (baseOp === 'DXCH') {
          const d1 = resTok(parts[1] || '');
          const d2 = resTok(parts[2] || '');
          const v1 = this.getDWord(d1, localScope);
          const v2 = this.getDWord(d2, localScope);
          this.setDWord(d1, v2, localScope);
          this.setDWord(d2, v1, localScope);
        }
      }
    }

    /* =========================================================================
       Virtual Plant (Closed-Loop I/O + Workpiece / Conveyor / Process Physics)
       ========================================================================= */
    _createEmptyOracle() {
      return {
        totalEmitted: 0,
        totalExpected: 0,
        totalRemoved: 0,
        matched: 0,
        mismatched: 0,
        wrongSinkItems: [],
        bySink: {}
      };
    }

    getOracleReport() {
      const o = this.plantState?.flow?.oracle || this._createEmptyOracle();
      const missing = Math.max(0, (o.totalExpected || 0) - ((o.matched || 0) + (o.mismatched || 0)));
      const accuracy = o.totalExpected > 0 ? Number(((o.matched || 0) / o.totalExpected).toFixed(4)) : 1;
      const passed = (o.mismatched || 0) === 0 && missing === 0;
      return {
        totalEmitted: o.totalEmitted || 0,
        totalExpected: o.totalExpected || 0,
        totalRemoved: o.totalRemoved || 0,
        matched: o.matched || 0,
        mismatched: o.mismatched || 0,
        missing,
        accuracy,
        passed,
        bySink: { ...(o.bySink || {}) },
        wrongSinkItems: Array.isArray(o.wrongSinkItems) ? [...o.wrongSinkItems] : []
      };
    }

    _recordFlowSink(item, sinkName) {
      const fs = this._ensureFlowState();
      if (!fs.oracle) fs.oracle = this._createEmptyOracle();
      const sName = String(sinkName || 'sink');
      fs.sinkCounts[sName] = (fs.sinkCounts[sName] || 0) + 1;
      fs.totalCompleted += 1;
      fs.oracle.totalRemoved += 1;
      fs.oracle.bySink[sName] = (fs.oracle.bySink[sName] || 0) + 1;
      if (item && item.expectedSink) {
        if (String(item.expectedSink) === sName) {
          fs.oracle.matched += 1;
        } else {
          fs.oracle.mismatched += 1;
          if (fs.oracle.wrongSinkItems.length < 20) {
            fs.oracle.wrongSinkItems.push({
              id: item.id,
              packId: item.packId,
              expected: String(item.expectedSink),
              actual: sName,
              tick: this.scanCount
            });
          }
          this.recordFault(
            FAULT_CODES.MISROUTED_ITEM,
            sName,
            `공작물(#${item.packId || item.id}) 오분류: 예상=${item.expectedSink}, 실제=${sName}`,
            { itemId: item.id, packId: item.packId, expectedSink: String(item.expectedSink), actualSink: sName }
          );
        }
      }
    }

    createEmptyPlantState() {
      return {
        nextWpId: 1,
        magazineQueues: {},
        stationItems: {},
        conveyorItems: {},
        beltOffsets: {},
        binCounts: { ejected: 0, stored: 0, byName: {} },
        processedTotal: 0,
        warnings: [],
        prevRuleReached: {},
        prevProcDown: {},
        autoRefillNextMat: 'metal',
        responders: {},
        safetyStates: {},
        complexStationStates: {},
        flow: {
          nextItemId: 1,
          autoPackId: 1001,
          items: [],
          trackOffsets: {},
          rackSlots: {},
          rackStatuses: {},
          moverStates: {},
          sinkCounts: {},
          branchStates: {},
          stationStates: {},
          sensorStates: {},
          safetyStates: {},
          turntableStates: {},
          chainTransferStates: {},
          emitterStates: {},
          oracle: this._createEmptyOracle(),
          verdictOverride: 'auto',
          totalSpawned: 0,
          totalCompleted: 0
        }
      };
    }

    _normalizeVerdictOverride(mode) {
      const s = String(mode ?? 'auto').trim().toUpperCase().replace(/-/g, '_');
      if (s === '1' || s === 'PASS' || s === 'OK' || s === 'GOOD') return 'PASS';
      if (s === '2' || s === 'RETEST' || s === 'WARN') return 'RETEST';
      if (s === '3' || s === 'NG_DV' || s === 'NG_ΔV' || s === 'DV') return 'NG_DV';
      if (s === '4' || s === 'NG_IR' || s === 'IR') return 'NG_IR';
      if (s === '5' || s === 'NG_TEMP' || s === 'TEMP') return 'NG_TEMP';
      return 'auto';
    }

    setPlantVerdictOverride(mode) {
      const fs = this._ensureFlowState();
      fs.verdictOverride = this._normalizeVerdictOverride(mode);
      return fs.verdictOverride;
    }

    getPlantVerdictOverride() {
      return (this.plantState && this.plantState.flow && this.plantState.flow.verdictOverride) || 'auto';
    }

    _getVerdictTelemetry(code, packId = 0) {
      const c = Number(code) || 1;
      const salt = ((Number(packId) || 1) * 17) % 13;
      if (c === 2) {
        return { code: 2, key: 'RETEST', label: 'RETEST', color: '#f59e0b', ocvMv: 3670 + salt, deltaMv: 92 + salt * 2, acIrMOhm: +(14.2 + salt * 0.12).toFixed(1), tempC: +(28.5 + salt * 0.1).toFixed(1) };
      }
      if (c === 3) {
        return { code: 3, key: 'NG_DV', label: 'NG-ΔV', color: '#ef4444', ocvMv: 3590 + salt * 2, deltaMv: 178 + salt * 4, acIrMOhm: +(12.1 + salt * 0.08).toFixed(1), tempC: +(27.4 + salt * 0.08).toFixed(1) };
      }
      if (c === 4) {
        return { code: 4, key: 'NG_IR', label: 'NG-IR', color: '#ef4444', ocvMv: 3682 + salt, deltaMv: 24 + salt, acIrMOhm: +(27.8 + salt * 0.45).toFixed(1), tempC: +(28.0 + salt * 0.1).toFixed(1) };
      }
      if (c === 5) {
        return { code: 5, key: 'NG_TEMP', label: 'NG-TEMP', color: '#f97316', ocvMv: 3684 + salt, deltaMv: 26 + salt, acIrMOhm: +(12.9 + salt * 0.1).toFixed(1), tempC: +(46.2 + salt * 0.4).toFixed(1) };
      }
      return { code: 1, key: 'PASS', label: 'PASS', color: '#22c55e', ocvMv: 3692 + salt, deltaMv: 16 + salt, acIrMOhm: +(11.2 + salt * 0.08).toFixed(1), tempC: +(26.2 + salt * 0.08).toFixed(1) };
    }

    pushPlantWarning(msg) {
      if (!this.plantState || !msg) return;
      const list = this.plantState.warnings;
      if (list[list.length - 1] !== msg) {
        list.push(msg);
        if (list.length > 20) list.shift();
      }
    }

    matchesWorkpieceFilter(wp, filter) {
      if (!wp) return false;
      const f = String(filter || 'any').toLowerCase();
      if (f === 'metal') return wp.material === 'metal';
      if (f === 'nonmetal') return wp.material === 'nonmetal';
      if (f === 'processed') return Boolean(wp.processed);
      if (f === 'raw') return !wp.processed;
      return true;
    }

    syncProcessSensorBits() {
      if (!this.plantEnabled || !this.plantProcess || !this.plantState) return;
      const proc = this.plantProcess;
      for (const st of (proc.stations || [])) {
        if (!st || st.enabled === false || st.type !== 'magazine') continue;
        const q = this.plantState.magazineQueues[st.id] || [];
        if (st.sensorDev) this.setBit(st.sensorDev, q.length > 0);
      }
      for (const conv of (proc.conveyors || [])) {
        if (!conv || conv.enabled === false) continue;
        const items = this.plantState.conveyorItems[conv.id] || [];
        for (const s of (conv.sensors || [])) {
          if (!s || !s.dev) continue;
          const halfW = (Number(s.width) || 14) / 2;
          const pos = Number(s.pos) || 0;
          const hit = items.some(wp => Math.abs(wp.pos - pos) <= halfW && this.matchesWorkpieceFilter(wp, s.filter));
          this.setBit(s.dev, hit);
        }
      }
    }

    spawnWorkpiece(material = 'metal', targetId = null) {
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      const wp = {
        id: this.plantState.nextWpId++,
        material: String(material || 'metal').toLowerCase() === 'nonmetal' ? 'nonmetal' : 'metal',
        processed: false,
        processMs: 0,
        drillCount: 0,
        pos: 0
      };
      const proc = this.plantProcess;
      if (proc && Array.isArray(proc.stations)) {
        const mags = proc.stations.filter(s => s && s.type === 'magazine' && s.enabled !== false);
        const mag = (targetId && mags.find(m => m.id === targetId)) || mags[0];
        if (mag) {
          if (!Array.isArray(this.plantState.magazineQueues[mag.id])) {
            this.plantState.magazineQueues[mag.id] = [];
          }
          this.plantState.magazineQueues[mag.id].push(wp);
          this.syncProcessSensorBits();
          return wp;
        }
      }
      if (proc && Array.isArray(proc.conveyors) && proc.conveyors.length > 0) {
        const conv = (targetId && proc.conveyors.find(c => c.id === targetId)) || proc.conveyors[0];
        if (conv) {
          if (!Array.isArray(this.plantState.conveyorItems[conv.id])) {
            this.plantState.conveyorItems[conv.id] = [];
          }
          this.plantState.conveyorItems[conv.id].push(wp);
          this.syncProcessSensorBits();
          return wp;
        }
      }
      return wp;
    }

    clearWorkpieces() {
      if (!this.plantState) {
        this.plantState = this.createEmptyPlantState();
      } else {
        this.plantState.magazineQueues = {};
        this.plantState.stationItems = {};
        this.plantState.conveyorItems = {};
        this.plantState.binCounts = { ejected: 0, stored: 0, byName: {} };
        this.plantState.processedTotal = 0;
        this.plantState.warnings = [];
      }
      const proc = this.plantProcess;
      if (proc) {
        for (const st of (proc.stations || [])) {
          if (!st) continue;
          if (st.type === 'magazine') this.plantState.magazineQueues[st.id] = [];
          else if (st.type === 'processor') this.plantState.stationItems[st.id] = null;
        }
        for (const conv of (proc.conveyors || [])) {
          if (!conv) continue;
          this.plantState.conveyorItems[conv.id] = [];
        }
      }
      this.syncProcessSensorBits();
    }

    getPlantSnapshot() {
      return {
        enabled: this.plantEnabled,
        rules: this.plantRules || [],
        process: this.plantProcess || null,
        visual: this.plantVisual || null,
        controls: this.plantControls || null,
        flow: this.plantFlow || null,
        responders: this.plantResponders || null,
        stations: this.plantStations || null,
        ioRoles: this.plantIoRoles || null,
        state: this.plantState || this.createEmptyPlantState()
      };
    }

    /* =========================================================================
       Generic Plant Expression Engine (safe, no eval)
       - 산술: + - * / %  비교: == != <> > >= < <=  논리: && || !  삼항: c ? a : b
       - 함수: min max abs clamp lerp sin cos tan sqrt pow floor ceil round sign
       - 식별자: 로컬 상태변수, dt(초), t(경과초), <ruleId>.<var|position|value>, 디바이스(X0, Y21, D10 ...)
       ========================================================================= */
    compilePlantExpr(src) {
      const key = String(src ?? '');
      if (!this._plantExprCache) this._plantExprCache = new Map();
      const hit = this._plantExprCache.get(key);
      if (hit) return hit;
      let result;
      try {
        result = { fn: compilePlantExprSource(key), error: null };
      } catch (e) {
        result = { fn: () => 0, error: String(e && e.message || e) };
      }
      if (this._plantExprCache.size > 2000) this._plantExprCache.clear();
      this._plantExprCache.set(key, result);
      return result;
    }

    evalPlantExpr(src, local) {
      if (typeof src === 'number') return src;
      if (typeof src === 'boolean') return src ? 1 : 0;
      const c = this.compilePlantExpr(src);
      try {
        const v = c.fn((name) => this._plantLookup(name, local));
        if (typeof v === 'boolean') return v ? 1 : 0;
        return Number.isFinite(v) ? v : 0;
      } catch {
        return 0;
      }
    }

    _findPlantRule(id) {
      for (const r of (this.plantRules || [])) {
        if (r && r.id === id) return r;
      }
      return null;
    }

    _isPlantWordDev(dev) {
      return /^(?:%?(?:IW|QW|MW)\d+|(?:SD|SW|ZR|FD|TN|CN|[DWRZ])[0-9A-F]+)$/i.test(String(dev || '').trim());
    }

    _plantLookup(name, local) {
      if (local && Object.prototype.hasOwnProperty.call(local, name)) {
        const lv = local[name];
        if (typeof lv === 'string' && lv !== '' && !Number.isFinite(Number(lv))) return lv;
        return Number(lv) || 0;
      }
      if (name === 't') return (Number(this.elapsedMs) || 0) / 1000;
      if (name === 'dt') return (Number(this.lastDtMs) || 100) / 1000;
      const dot = name.indexOf('.');
      if (dot > 0) {
        const rid = name.slice(0, dot);
        const field = name.slice(dot + 1);
        const r = this._findPlantRule(rid);
        if (!r) return 0;
        if (r._state && Object.prototype.hasOwnProperty.call(r._state, field)) return Number(r._state[field]) || 0;
        if (field === 'position') return Number(r.position) || 0;
        if (field === 'value' || field === 'currentVal') return Number(r.currentVal ?? r.position) || 0;
        return 0;
      }
      try {
        if (this._isPlantWordDev(name)) return Number(this.getWord(name) || 0);
        return this.getBit(name) ? 1 : 0;
      } catch {
        return 0;
      }
    }

    _writePlantDev(dev, val) {
      const d = String(dev || '').trim();
      if (!d) return;
      if (this._isPlantWordDev(d)) this.setWord(d, Math.round(Number(val) || 0));
      else this.setBit(d, Boolean(Number(val)));
    }

    _stateVarDef(rule, k) {
      const vars = rule.vars && typeof rule.vars === 'object' ? rule.vars : {};
      const d = vars[k];
      return (d && typeof d === 'object') ? d : { init: d };
    }

    _initStateRule(rule) {
      const st = {};
      const vars = rule.vars && typeof rule.vars === 'object' ? rule.vars : {};
      for (const k of Object.keys(vars)) {
        const d = this._stateVarDef(rule, k);
        st[k] = Number(d.init ?? d.initial ?? d.min ?? 0) || 0;
      }
      rule._state = st;
      rule._outOnMs = {};
      if (this.plantEnabled && rule.enabled !== false) this._applyStateRuleOutputs(rule, 0);
    }

    _stepStateRule(rule, dtMs) {
      if (!rule._state) this._initStateRule(rule);
      const st = rule._state;
      const local = Object.assign({}, st, { dt: dtMs / 1000, t: (Number(this.elapsedMs) || 0) / 1000 });
      const upd = rule.update && typeof rule.update === 'object' ? rule.update : {};
      const next = {};
      for (const k of Object.keys(upd)) next[k] = this.evalPlantExpr(upd[k], local);
      for (const k of Object.keys(next)) {
        let v = Number.isFinite(next[k]) ? next[k] : 0;
        const d = this._stateVarDef(rule, k);
        if (d.min !== undefined) v = Math.max(Number(d.min), v);
        if (d.max !== undefined) v = Math.min(Number(d.max), v);
        st[k] = v;
      }
      this._applyStateRuleOutputs(rule, dtMs);
    }

    _applyStateRuleOutputs(rule, dtMs) {
      const st = rule._state || {};
      const vars = rule.vars && typeof rule.vars === 'object' ? rule.vars : {};
      for (const k of Object.keys(vars)) {
        const d = this._stateVarDef(rule, k);
        const dev = d.dev || d.word;
        if (dev) this._writePlantDev(dev, st[k]);
      }
      const local = Object.assign({}, st, { dt: dtMs / 1000, t: (Number(this.elapsedMs) || 0) / 1000 });
      if (!rule._outOnMs) rule._outOnMs = {};
      for (const o of (Array.isArray(rule.outputs) ? rule.outputs : [])) {
        if (!o || !o.dev) continue;
        let v = this.evalPlantExpr(o.expr ?? '0', local);
        if (!this._isPlantWordDev(o.dev)) {
          const cond = v !== 0;
          const need = Math.max(0, Number(o.delayMs) || 0);
          const key = String(o.dev).toUpperCase();
          rule._outOnMs[key] = cond ? Math.min(need + dtMs, (rule._outOnMs[key] || 0) + dtMs) : 0;
          let active = cond && rule._outOnMs[key] >= need;
          if (o.invert) active = !active;
          v = active ? 1 : 0;
        }
        this._writePlantDev(o.dev, v);
      }
      const keys = Object.keys(vars);
      const pv = rule.positionVar || keys[0];
      if (pv && Object.prototype.hasOwnProperty.call(st, pv)) {
        const d = this._stateVarDef(rule, pv);
        const mn = Number(d.min ?? 0);
        const mx = Number(d.max ?? 100);
        rule.currentVal = st[pv];
        rule.position = mx > mn ? Math.max(0, Math.min(1, (st[pv] - mn) / (mx - mn))) : 0;
      }
    }

    evalPlantConditionExpr(expr) {
      const s = String(expr || '').trim();
      if (!s) return false;
      const tokens = s.match(/&&|\|\||>=|<=|<>|!=|==|[=!()><]|[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?/g) || [];
      let pos = 0;
      const peek = () => tokens[pos] || '';
      const next = () => tokens[pos++] || '';
      const isWordTok = (tok) => /^(?:SD|SW|ZR|FD|[DWRZT]|TN|CN)/i.test(tok);

      const readAtomVal = () => {
        const t = next();
        if (!t) return 0;
        if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
        if (isWordTok(t)) return Number(this.getWord(t) || 0);
        return this.getBit(t) ? 1 : 0;
      };

      const parsePrimary = () => {
        const cur = peek();
        if (cur === '(') {
          next();
          const v = parseOr();
          if (peek() === ')') next();
          return v;
        }
        if (cur === '!') {
          next();
          return !parsePrimary();
        }
        const left = readAtomVal();
        const op = peek();
        if (op === '>=' || op === '<=' || op === '<>' || op === '!=' || op === '==' || op === '=' || op === '>' || op === '<') {
          next();
          const right = readAtomVal();
          if (op === '>=') return left >= right;
          if (op === '<=') return left <= right;
          if (op === '<>' || op === '!=') return left !== right;
          if (op === '==' || op === '=') return left === right;
          if (op === '>') return left > right;
          return left < right;
        }
        return Boolean(left);
      };

      const parseAnd = () => {
        let val = parsePrimary();
        while (peek() === '&&') {
          next();
          val = val && parsePrimary();
        }
        return val;
      };

      const parseOr = () => {
        let val = parseAnd();
        while (peek() === '||') {
          next();
          val = val || parseAnd();
        }
        return val;
      };

      try {
        return Boolean(parseOr());
      } catch {
        return false;
      }
    }

    syncAxisSensors(rule) {
      if (!rule || !this.plantEnabled || rule.enabled === false) return;
      const min = Number(rule.minVal ?? rule.min ?? 0);
      const max = Math.max(min + 1, Number(rule.maxVal ?? rule.max ?? 100));
      const val = Number(rule.currentVal ?? min);
      if (rule.wordDev) this.setWord(rule.wordDev, Math.round(val));
      if (rule.offSensorDev) this.setBit(rule.offSensorDev, val <= min + 0.001);
      if (rule.onSensorDev) this.setBit(rule.onSensorDev, val >= max - 0.001);
      if (Array.isArray(rule.sensors)) {
        for (const s of rule.sensors) {
          if (!s || !s.dev) continue;
          const sMin = Number(s.min ?? 0);
          const sMax = Number(s.max ?? sMin);
          this.setBit(s.dev, val >= sMin - 0.001 && val <= sMax + 0.001);
        }
      }
    }

    resetPlantState() {
      this._disposeJolt();
      if (!Array.isArray(this.plantRules)) this.plantRules = [];
      this.plantFaults = [];
      this.plantState = this.createEmptyPlantState();
      for (const rule of this.plantRules) {
        if (!rule) continue;
        rule._cmdElapsedMs = 0;
        if (rule.type === 'analog_ramp' || rule.type === 'axis') {
          const min = Number(rule.minVal ?? rule.min ?? 0);
          const max = Math.max(min + 1, Number(rule.maxVal ?? rule.max ?? 100));
          const init = Math.max(min, Math.min(max, Number(rule.initialVal ?? min)));
          rule.currentVal = init;
          rule.position = (init - min) / (max - min);
          this.syncAxisSensors(rule);
          continue;
        }
        if (rule.type === 'logic') {
          rule._onMs = 0;
          rule.position = 0;
          continue;
        }
        if (rule.type === 'state') {
          this._initStateRule(rule);
          continue;
        }
        rule.position = 0;
        if (this.plantEnabled && rule.enabled !== false) {
          if (rule.offSensorDev) this.setBit(rule.offSensorDev, true);
          if (rule.onSensorDev) this.setBit(rule.onSensorDev, false);
        }
      }

      if (this.plantProcess) {
        for (const st of (this.plantProcess.stations || [])) {
          if (!st) continue;
          if (st.type === 'magazine') {
            const q = [];
            for (const mat of (Array.isArray(st.initialQueue) ? st.initialQueue : [])) {
              q.push({
                id: this.plantState.nextWpId++,
                material: String(mat || 'metal').toLowerCase() === 'nonmetal' ? 'nonmetal' : 'metal',
                processed: false,
                processMs: 0,
                drillCount: 0,
                pos: 0
              });
            }
            this.plantState.magazineQueues[st.id] = q;
          } else if (st.type === 'processor') {
            this.plantState.stationItems[st.id] = null;
          }
        }
        for (const conv of (this.plantProcess.conveyors || [])) {
          if (!conv) continue;
          this.plantState.conveyorItems[conv.id] = [];
          this.plantState.beltOffsets[conv.id] = 0;
        }
        this.syncProcessSensorBits();
      }

      this._initFlowState();
      this._initRespondersState();
      this._initComplexStations();
      this.plantState.safetyStates = {};
      if (this.plantEnabled && Array.isArray(this.plantSafetyDevices)) {
        for (const sd of this.plantSafetyDevices) {
          if (!sd || sd.enabled === false) continue;
          const sKey = sd.id || sd.dev || 'safety';
          this.plantState.safetyStates[sKey] = { unsafeScans: 0, latchedTrip: false, prevReset: false };
          if (sd.dev) {
            this.setBit(sd.dev, sd.initialSafe !== false);
          }
        }
      }
      if (this.plantEnabled && Array.isArray(this.plantControls)) {
        for (const ctrl of this.plantControls) {
          if (!ctrl || !ctrl.dev) continue;
          if (ctrl.defaultVal !== undefined && ctrl.defaultVal !== null) {
            this._writePlantDev(ctrl.dev, Number(ctrl.defaultVal));
          } else if (String(ctrl.type || '').toLowerCase() === 'estop' || String(ctrl.contact || '').toUpperCase() === 'NC') {
            this.setBit(ctrl.dev, true);
          }
        }
      }
    }

    _ensureFlowState() {
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      if (!this.plantState.flow) {
        this.plantState.flow = {
          nextItemId: 1,
          autoPackId: 1001,
          items: [],
          trackOffsets: {},
          rackSlots: {},
          rackStatuses: {},
          moverStates: {},
          sinkCounts: {},
          branchStates: {},
          stationStates: {},
          sensorStates: {},
          safetyStates: {},
          turntableStates: {},
          chainTransferStates: {},
          emitterStates: {},
          oracle: this._createEmptyOracle(),
          verdictOverride: 'auto',
          totalSpawned: 0,
          totalCompleted: 0
        };
      }
      if (!this.plantState.flow.branchStates) this.plantState.flow.branchStates = {};
      if (!this.plantState.flow.stationStates) this.plantState.flow.stationStates = {};
      if (!this.plantState.flow.sensorStates) this.plantState.flow.sensorStates = {};
      if (!this.plantState.flow.safetyStates) this.plantState.flow.safetyStates = {};
      if (!this.plantState.flow.turntableStates) this.plantState.flow.turntableStates = {};
      if (!this.plantState.flow.chainTransferStates) this.plantState.flow.chainTransferStates = {};
      if (!this.plantState.flow.emitterStates) this.plantState.flow.emitterStates = {};
      if (!this.plantState.flow.oracle) this.plantState.flow.oracle = this._createEmptyOracle();
      if (!this.plantState.flow.verdictOverride) this.plantState.flow.verdictOverride = 'auto';
      return this.plantState.flow;
    }

    _getTrackGeometry(track) {
      let pts = [];
      if (Array.isArray(track?.points) && track.points.length >= 2) {
        pts = track.points.map(p => Array.isArray(p)
          ? { x: Number(p[0]) || 0, y: Number(p[1]) || 0 }
          : { x: Number(p?.x) || 0, y: Number(p?.y) || 0 });
      } else {
        pts = [
          { x: Number(track?.x1 ?? 40), y: Number(track?.y1 ?? 120) },
          { x: Number(track?.x2 ?? 320), y: Number(track?.y2 ?? 120) }
        ];
      }
      const segLens = [];
      let totalLen = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        segLens.push(len);
        totalLen += len;
      }
      return { points: pts, segLens, totalLen: Math.max(1, totalLen) };
    }

    _sampleTrackPoint(geom, u) {
      const clamped = Math.max(0, Math.min(1, Number(u) || 0));
      const targetDist = clamped * geom.totalLen;
      let acc = 0;
      for (let i = 0; i < geom.segLens.length; i++) {
        const sl = geom.segLens[i];
        const a = geom.points[i];
        const b = geom.points[i + 1];
        if (acc + sl >= targetDist || i === geom.segLens.length - 1) {
          const frac = sl > 1e-6 ? Math.max(0, Math.min(1, (targetDist - acc) / sl)) : 0;
          const x = a.x + (b.x - a.x) * frac;
          const y = a.y + (b.y - a.y) * frac;
          const angleDeg = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
          return { x, y, angleDeg };
        }
        acc += sl;
      }
      const p0 = geom.points[0] || { x: 0, y: 0 };
      return { x: p0.x, y: p0.y, angleDeg: 0 };
    }

    _getRackSlotCoord(rack, slotIdx) {
      const cols = Math.max(1, Number(rack.cols) || 6);
      const rows = Math.max(1, Number(rack.rows) || 4);
      const cellW = Math.max(20, Number(rack.cellW) || 46);
      const cellH = Math.max(20, Number(rack.cellH) || 34);
      const gap = Math.max(2, Number(rack.gap) || 4);
      const padX = Number(rack.padX ?? 10);
      const padY = Number(rack.padY ?? 24);
      const colMajor = String(rack.slotOrder || '').toLowerCase() === 'col-major';
      const c = colMajor ? Math.floor(slotIdx / rows) : (slotIdx % cols);
      const r = colMajor ? (slotIdx % rows) : Math.floor(slotIdx / cols);
      const x = Number(rack.x ?? 380) + padX + c * (cellW + gap) + cellW / 2;
      const y = Number(rack.y ?? 40) + padY + r * (cellH + gap) + cellH / 2;
      return { x, y, c, r };
    }

    _resolveFlowOffsetDev(baseDev, offset) {
      const p = parseDeviceToken(baseDev);
      if (!p) return '';
      return formatDeviceName(p.prefix, p.index + offset);
    }

    _buildFlowItemLocal(item) {
      const material = String(item?.material || item?.attrs?.material || 'METAL').toUpperCase();
      const state = String(item?.state || item?.attrs?.state || 'RAW').toUpperCase();
      const local = {
        u: Number(item?.u) || 0,
        'item.id': Number(item?.id) || 0,
        'item.packId': Number(item?.packId ?? item?.id) || 0,
        'item.u': Number(item?.u) || 0,
        'item.x': Number(item?.x) || 0,
        'item.y': Number(item?.y) || 0,
        'item.material': material,
        'item.isMetal': material === 'METAL' ? 1 : 0,
        'item.weight': Number(item?.weight ?? item?.attrs?.weight ?? 100),
        'item.height': Number(item?.height ?? item?.attrs?.height ?? 50),
        'item.state': state,
        'item.isProcessed': state === 'PROCESSED' ? 1 : 0,
        'item.rfid0': Array.isArray(item?.rfidMem) ? (Number(item.rfidMem[0]) || 0) : 0,
        'item.childrenCount': Array.isArray(item?.children) ? item.children.length : 0
      };
      const attrs = item?.attrs && typeof item.attrs === 'object' ? item.attrs : {};
      for (const k of Object.keys(attrs)) {
        const val = attrs[k];
        local['item.' + k] = (typeof val === 'boolean') ? (val ? 1 : 0) : val;
      }
      return local;
    }

    _initFlowState() {
      const fs = this._ensureFlowState();
      fs.nextItemId = 1;
      fs.autoPackId = Number(this.plantFlow?.initialPackId ?? 1001);
      fs.items = [];
      const prevOverride = fs.verdictOverride || 'auto';
      fs.trackOffsets = {};
      fs.rackSlots = {};
      fs.rackStatuses = {};
      fs.moverStates = {};
      fs.sinkCounts = {};
      fs.branchStates = {};
      fs.stationStates = {};
      fs.sensorStates = {};
      fs.safetyStates = {};
      fs.turntableStates = {};
      fs.chainTransferStates = {};
      fs.emitterStates = {};
      fs.oracle = this._createEmptyOracle();
      fs.verdictOverride = prevOverride;
      fs.totalSpawned = 0;
      fs.totalCompleted = 0;

      const flow = this.plantFlow;
      if (!flow || typeof flow !== 'object') return;

      const trackById = new Map();
      for (const t of (flow.tracks || [])) {
        if (!t || !t.id) continue;
        trackById.set(t.id, t);
        fs.trackOffsets[t.id] = 0;
        if (t.type === 'turntable') {
          const initAng = Number(t.initialAngleDeg ?? 0);
          fs.turntableStates[t.id] = { angleDeg: initAng };
          if (this.plantEnabled) {
            if (t.at0Dev) this.setBit(t.at0Dev, initAng <= 1.0);
            if (t.at90Dev) this.setBit(t.at90Dev, initAng >= 89.0);
          }
        } else if (t.type === 'chain_transfer') {
          fs.chainTransferStates[t.id] = { liftPos: 0, chainDir: 0, transferProgress: 0 };
          if (this.plantEnabled) {
            if (t.atUpDev) this.setBit(t.atUpDev, false);
            if (t.atDownDev) this.setBit(t.atDownDev, true);
          }
        }
      }

      for (const rk of (flow.racks || [])) {
        if (!rk || !rk.id) continue;
        const count = Math.max(1, (Number(rk.cols) || 6) * (Number(rk.rows) || 4));
        fs.rackSlots[rk.id] = new Array(count).fill(null);
        fs.rackStatuses[rk.id] = new Array(count).fill(0);
        if (Array.isArray(rk.initialSlots)) {
          for (const initSlot of rk.initialSlots) {
            if (!initSlot) continue;
            const sIdx = (Number(initSlot.slot) || 1) - 1;
            if (sIdx >= 0 && sIdx < count) {
              const idNum = Number(initSlot.packId) || fs.autoPackId++;
              const it = {
                id: fs.nextItemId++,
                packId: idNum,
                label: initSlot.label || `#${idNum}`,
                color: initSlot.color || '#38bdf8',
                attrs: { ...(initSlot.attrs || {}), packId: idNum }
              };
              fs.rackSlots[rk.id][sIdx] = it;
              if (this.plantEnabled && rk.idBaseDev) {
                const d = this._resolveFlowOffsetDev(rk.idBaseDev, sIdx);
                if (d) this.setWord(d, idNum);
              }
            }
          }
        }
      }

      const racksByIdInit = new Map((flow.racks || []).filter(r => r && r.id).map(r => [r.id, r]));
      const moverList = Array.isArray(flow.movers) ? flow.movers : [];
      moverList.forEach((mv, mIdx) => {
        if (!mv || !mv.id) return;
        let homeX = Number(mv.homeX ?? mv.x);
        let homeY = Number(mv.homeY ?? mv.y);
        if (!Number.isFinite(homeX) || !Number.isFinite(homeY)) {
          if (mv.pickupTrackId && trackById.has(mv.pickupTrackId)) {
            const pt = this._sampleTrackPoint(this._getTrackGeometry(trackById.get(mv.pickupTrackId)), Number(mv.pickupPos ?? 1));
            homeX = pt.x;
            homeY = pt.y;
          } else if (mv.dropoffTrackId && trackById.has(mv.dropoffTrackId)) {
            const pt = this._sampleTrackPoint(this._getTrackGeometry(trackById.get(mv.dropoffTrackId)), Number(mv.dropoffPos ?? 0));
            homeX = pt.x;
            homeY = pt.y;
          } else if (mv.rackId && racksByIdInit.has(mv.rackId)) {
            const rk = racksByIdInit.get(mv.rackId);
            const cols = Math.max(1, Number(rk.cols) || 6);
            const cellW = Math.max(20, Number(rk.cellW) || 46);
            const gap = Math.max(2, Number(rk.gap) || 4);
            const rkW = Number(rk.padX ?? 10) * 2 + cols * cellW + (cols - 1) * gap;
            homeX = (mIdx % 2 === 0) ? (Number(rk.x ?? 380) - 24) : (Number(rk.x ?? 380) + rkW + 24);
            homeY = Number(rk.y ?? 40) + 60;
          } else {
            homeX = 360 + mIdx * 280;
            homeY = 120;
          }
        }
        fs.moverStates[mv.id] = {
          x: homeX,
          y: homeY,
          homeX,
          homeY,
          targetX: homeX,
          targetY: homeY,
          holdingItem: null,
          busy: false,
          arrived: true,
          currentSlot: 0
        };
      });

      for (const initSpec of (Array.isArray(flow.initialItems) ? flow.initialItems : [])) {
        if (initSpec) this.spawnFlowItem(initSpec);
      }

      if (this.plantEnabled) this._syncFlowRacksAndSensors();
    }

    spawnFlowItem(spec = {}) {
      const flow = this.plantFlow;
      if (!flow || !Array.isArray(flow.tracks) || flow.tracks.length === 0) return null;
      const fs = this._ensureFlowState();
      const track = (spec.trackId ? flow.tracks.find(t => t && t.id === spec.trackId) : null) || flow.tracks[0];
      if (!track || !track.id) return null;
      const geom = this._getTrackGeometry(track);
      const u = Math.max(0, Math.min(1, Number(spec.u ?? 0)));
      const pt = this._sampleTrackPoint(geom, u);
      const attrs = { ...(spec.attrs && typeof spec.attrs === 'object' ? spec.attrs : {}) };
      const idNum = fs.nextItemId++;
      let packId = Number(spec.packId ?? attrs.packId ?? 0);
      if (!packId) packId = fs.autoPackId++;
      attrs.packId = packId;
      const material = String(spec.material ?? attrs.material ?? 'METAL').toUpperCase();
      const weight = Number(spec.weight ?? attrs.weight ?? 100);
      const height = Number(spec.height ?? attrs.height ?? 50);
      const state = String(spec.state ?? attrs.state ?? 'RAW').toUpperCase();
      const rfidMem = Array.isArray(spec.rfidMem)
        ? spec.rfidMem.map(v => Number(v) || 0)
        : (Array.isArray(attrs.rfidMem)
          ? attrs.rfidMem.map(v => Number(v) || 0)
          : [Number(spec.rfidData ?? attrs.rfidData ?? 0) || 0]);
      const children = Array.isArray(spec.children) ? [...spec.children] : [];
      const expectedSink = spec.expectedSink ?? attrs.expectedSink ?? null;
      const item = {
        id: idNum,
        packId,
        label: String(spec.label || attrs.label || `#${packId}`),
        badge: String(spec.badge || ''),
        color: String(spec.color || '#38bdf8'),
        shape: String(spec.shape || 'rect'),
        material,
        weight,
        height,
        state,
        rfidMem,
        children,
        expectedSink,
        trackId: track.id,
        u,
        x: pt.x,
        y: pt.y,
        angleDeg: pt.angleDeg,
        attrs
      };
      fs.items.push(item);
      fs.totalSpawned += 1;
      if (!fs.oracle) fs.oracle = this._createEmptyOracle();
      fs.oracle.totalEmitted += 1;
      if (item.expectedSink) fs.oracle.totalExpected += 1;
      if (this.plantEnabled) this._syncFlowRacksAndSensors();
      return item;
    }

    clearFlowItems() {
      this._initFlowState();
      this._initRespondersState();
    }

    _syncVisionStation(st, trItems) {
      const at = Number(st.at ?? 0.5);
      const halfW = Math.max(0.02, Number(st.width ?? 0.1) / 2);
      const match = trItems.find(it => Math.abs(it.u - at) <= halfW) || null;
      const presDev = st.presentDev || st.dev;
      if (presDev) this.setBit(presDev, Boolean(match));

      if (match) {
        let code = 0;
        if (st.codeExpr) {
          code = Math.trunc(this.evalPlantExpr(st.codeExpr, this._buildFlowItemLocal(match)));
        } else if (st.codeMap && typeof st.codeMap === 'object') {
          const attrName = st.attr || 'material';
          const rawVal = match[attrName] !== undefined ? match[attrName] : match.attrs?.[attrName];
          const key = String(rawVal ?? '');
          if (Object.prototype.hasOwnProperty.call(st.codeMap, key)) code = Number(st.codeMap[key]) || 0;
          else if (Object.prototype.hasOwnProperty.call(st.codeMap, key.toUpperCase())) code = Number(st.codeMap[key.toUpperCase()]) || 0;
          else if (Object.prototype.hasOwnProperty.call(st.codeMap, key.toLowerCase())) code = Number(st.codeMap[key.toLowerCase()]) || 0;
        } else {
          const mat = String(match.material || 'METAL').toUpperCase();
          if (mat === 'METAL') code = 1;
          else if (mat === 'PLASTIC' || mat === 'NON_METAL') code = 2;
          else if (mat === 'WOOD') code = 3;
          else code = Number(match.attrs?.visionCode ?? 1) || 1;
        }
        if (st.wordDev) this._writePlantDev(st.wordDev, code);
        if (Array.isArray(st.bitDevs)) {
          for (let bi = 0; bi < st.bitDevs.length; bi++) {
            if (st.bitDevs[bi]) this.setBit(st.bitDevs[bi], ((code >> bi) & 1) !== 0);
          }
        }
      } else if (st.holdLast !== true) {
        if (st.wordDev) this._writePlantDev(st.wordDev, 0);
        if (Array.isArray(st.bitDevs)) {
          for (const bd of st.bitDevs) {
            if (bd) this.setBit(bd, false);
          }
        }
      }
    }

    _syncRfidStation(trId, st, trItems) {
      const fs = this._ensureFlowState();
      const at = Number(st.at ?? 0.5);
      const halfW = Math.max(0.02, Number(st.width ?? 0.1) / 2);
      const match = trItems.find(it => Math.abs(it.u - at) <= halfW) || null;
      const presDev = st.presentDev || st.dev;
      if (presDev) this.setBit(presDev, Boolean(match));

      const stKey = `${trId}:rfid:${st.id || presDev || at}`;
      const stState = fs.stationStates[stKey] || { prevWriteTrig: false };
      fs.stationStates[stKey] = stState;

      const addr = st.addrWordDev
        ? Math.max(0, Math.min(31, Math.trunc(this.getWord(st.addrWordDev))))
        : Math.max(0, Math.min(31, Number(st.defaultAddr ?? 0)));

      if (st.writeTriggerDev) {
        const trigNow = this.getBit(st.writeTriggerDev);
        const shouldWrite = String(st.writeMode || 'rising').toLowerCase() === 'level'
          ? trigNow
          : (trigNow && !stState.prevWriteTrig);
        if (shouldWrite) {
          if (match) {
            if (!Array.isArray(match.rfidMem)) match.rfidMem = [0];
            while (match.rfidMem.length <= addr) match.rfidMem.push(0);
            const writeVal = st.writeDataDev
              ? this.getWord(st.writeDataDev)
              : (st.writeExpr ? Math.trunc(this.evalPlantExpr(st.writeExpr, this._buildFlowItemLocal(match))) : 0);
            match.rfidMem[addr] = writeVal;
            if (st.writeDoneDev) this.setBit(st.writeDoneDev, true);
            if (st.errorDev) this.setBit(st.errorDev, false);
          } else {
            if (st.errorDev) this.setBit(st.errorDev, true);
            if (st.writeDoneDev) this.setBit(st.writeDoneDev, false);
          }
        } else if (!trigNow) {
          if (st.writeDoneDev) this.setBit(st.writeDoneDev, false);
          if (st.errorDev) this.setBit(st.errorDev, false);
        }
        stState.prevWriteTrig = trigNow;
      }

      if (st.readWordDev) {
        if (match) {
          const val = Array.isArray(match.rfidMem) ? (Number(match.rfidMem[addr]) || 0) : 0;
          this._writePlantDev(st.readWordDev, val);
        } else if (st.holdLast !== true) {
          this._writePlantDev(st.readWordDev, 0);
        }
      }
    }

    _syncScaleStation(st, trItems, isWholeTrack = false) {
      let match = null;
      if (isWholeTrack) {
        match = trItems[0] || null;
      } else {
        const at = Number(st.at ?? 0.5);
        const halfW = Math.max(0.02, Number(st.width ?? 0.2) / 2);
        match = trItems.find(it => Math.abs(it.u - at) <= halfW) || null;
      }
      const presDev = st.presentDev || st.dev;
      if (!isWholeTrack && presDev) this.setBit(presDev, Boolean(match));
      if (isWholeTrack && st.presentDev) this.setBit(st.presentDev, Boolean(match));
      const scaleFactor = Number(st.scaleFactor ?? 1) || 1;
      if (st.weightWordDev) {
        if (match) {
          const w = Number(match.weight ?? match.attrs?.weight ?? 0) || 0;
          this._writePlantDev(st.weightWordDev, Math.round(w * scaleFactor));
        } else if (st.holdLast !== true) {
          this._writePlantDev(st.weightWordDev, 0);
        }
      }
    }

    _syncFlowRacksAndSensors(dtMs = 0) {
      const flow = this.plantFlow;
      if (!flow || typeof flow !== 'object') return;
      const fs = this._ensureFlowState();
      if (!fs.sensorStates) fs.sensorStates = {};

      // 1. Sync track sensors & stations
      for (const tr of (flow.tracks || [])) {
        if (!tr || !tr.id) continue;
        const trItems = fs.items.filter(it => it && it.trackId === tr.id);
        if (tr.type === 'scale' || tr.weightWordDev) {
          this._syncScaleStation(tr, trItems, true);
        }
        for (const s of (tr.sensors || [])) {
          if (!s) continue;
          if (s.type === 'vision') {
            this._syncVisionStation(s, trItems);
            continue;
          }
          if (!s.dev) continue;
          const at = Number(s.at ?? 0.5);
          const halfW = Math.max(0.02, Number(s.width ?? 0.08) / 2);
          const filterMode = s.filter ? String(s.filter).toUpperCase() : 'ALL';
          const colorFilter = s.colorFilter ? String(s.colorFilter).toLowerCase() : '';
          const hasMinH = s.minHeight !== undefined && s.minHeight !== null;
          const hasMaxH = s.maxHeight !== undefined && s.maxHeight !== null;
          const hit = trItems.some(it => {
            if (Math.abs(it.u - at) > halfW) return false;
            const mat = String(it.material || 'METAL').toUpperCase();
            if (filterMode === 'METAL' && mat !== 'METAL') return false;
            if (filterMode === 'NON_METAL' && mat === 'METAL') return false;
            if (colorFilter) {
              const c1 = String(it.color || '').toLowerCase();
              const c2 = String(it.attrs?.colorName || '').toLowerCase();
              if (c1 !== colorFilter && c2 !== colorFilter) return false;
            }
            const h = Number(it.height ?? 50);
            if (hasMinH && h < Number(s.minHeight)) return false;
            if (hasMaxH && h > Number(s.maxHeight)) return false;
            if (s.filterExpr || s.expr) {
              return this.evalPlantExpr(s.filterExpr || s.expr, this._buildFlowItemLocal(it)) !== 0;
            }
            return true;
          });
          let finalHit = hit;
          const debounceMs = Math.max(0, Number(s.debounceMs) || 0);
          if (debounceMs > 0 && dtMs > 0) {
            const sk = `${tr.id}:${s.id || s.dev}`;
            const st = fs.sensorStates[sk] || { stable: false, pending: false, elapsedMs: 0 };
            if (hit !== st.stable) {
              if (hit === st.pending) {
                st.elapsedMs += dtMs;
              } else {
                st.pending = hit;
                st.elapsedMs = dtMs;
              }
              if (st.elapsedMs >= debounceMs) {
                st.stable = hit;
                st.elapsedMs = 0;
              }
            } else {
              st.pending = hit;
              st.elapsedMs = 0;
            }
            fs.sensorStates[sk] = st;
            finalHit = st.stable;
          }
          const isNc = Boolean(s.invert) || String(s.contact || 'NO').toUpperCase() === 'NC';
          this.setBit(s.dev, isNc ? !finalHit : finalHit);
        }
        for (const st of (tr.stations || [])) {
          if (!st) continue;
          if (st.type === 'vision') {
            this._syncVisionStation(st, trItems);
            continue;
          }
          if (st.type === 'rfid') {
            this._syncRfidStation(tr.id, st, trItems);
            continue;
          }
          if (st.type === 'scale') {
            this._syncScaleStation(st, trItems, false);
            continue;
          }
          const at = Number(st.at ?? 0.5);
          const halfW = Math.max(0.02, Number(st.width ?? 0.1) / 2);
          const match = trItems.find(it => Math.abs(it.u - at) <= halfW) || null;
          if (st.dev) this.setBit(st.dev, Boolean(match));
          if (match) {
            const local = this._buildFlowItemLocal(match);
            if (st.writeWords && typeof st.writeWords === 'object') {
              for (const devKey of Object.keys(st.writeWords)) {
                const v = this.evalPlantExpr(st.writeWords[devKey], local);
                this._writePlantDev(devKey, v);
              }
            }
            if (st.writeBits && typeof st.writeBits === 'object') {
              for (const devKey of Object.keys(st.writeBits)) {
                const v = this.evalPlantExpr(st.writeBits[devKey], local) !== 0;
                this.setBit(devKey, v);
              }
            }
            if (st.readAttrs && typeof st.readAttrs === 'object') {
              for (const attrKey of Object.keys(st.readAttrs)) {
                match.attrs[attrKey] = this.evalPlantExpr(st.readAttrs[attrKey], local);
              }
              if (st.colorByAttr && st.colorByAttr.attr) {
                const av = String(match.attrs[st.colorByAttr.attr] ?? '');
                const mapped = st.colorByAttr.map?.[av];
                if (mapped) match.color = mapped;
              }
              if (st.badgeByAttr && st.badgeByAttr.attr) {
                const av = String(match.attrs[st.badgeByAttr.attr] ?? '');
                if (st.badgeByAttr.map && Object.prototype.hasOwnProperty.call(st.badgeByAttr.map, av)) {
                  match.badge = String(st.badgeByAttr.map[av]);
                }
              }
            }
          }
        }
      }

      // 2. Sync racks with PLC status/ID registers
      const activeFlowPackIds = new Set();
      for (const it of fs.items) {
        if (!it) continue;
        const pid = Number(it.packId ?? it.attrs?.packId ?? it.id ?? 0);
        if (pid > 0) activeFlowPackIds.add(pid);
      }
      for (const ms of Object.values(fs.moverStates || {})) {
        const hit = ms && ms.holdingItem;
        if (!hit) continue;
        const pid = Number(hit.packId ?? hit.attrs?.packId ?? hit.id ?? 0);
        if (pid > 0) activeFlowPackIds.add(pid);
      }
      for (const rkSlots of Object.values(fs.rackSlots || {})) {
        if (!Array.isArray(rkSlots)) continue;
        for (const sl of rkSlots) {
          if (sl && !sl.synthetic) {
            const pid = Number(sl.packId ?? sl.attrs?.packId ?? sl.id ?? 0);
            if (pid > 0) activeFlowPackIds.add(pid);
          }
        }
      }

      const moverCoords = Object.values(fs.moverStates || {}).filter(Boolean);
      for (const rk of (flow.racks || [])) {
        if (!rk || !rk.id) continue;
        const count = Math.max(1, (Number(rk.cols) || 6) * (Number(rk.rows) || 4));
        if (!Array.isArray(fs.rackSlots[rk.id])) fs.rackSlots[rk.id] = new Array(count).fill(null);
        if (!Array.isArray(fs.rackStatuses[rk.id])) fs.rackStatuses[rk.id] = new Array(count).fill(0);
        const slots = fs.rackSlots[rk.id];
        const statuses = fs.rackStatuses[rk.id];
        for (let i = 0; i < count; i++) {
          if (rk.idBaseDev && rk.syncFromPlc !== false) {
            const dev = this._resolveFlowOffsetDev(rk.idBaseDev, i);
            const plcVal = dev ? Number(this.getWord(dev) || 0) : 0;
            const slotCoord = this._getRackSlotCoord(rk, i);
            const moverNearSlot = moverCoords.some(ms =>
              Math.hypot(slotCoord.x - Number(ms.x ?? 0), slotCoord.y - Number(ms.y ?? 0)) <= 38
            );
            if (slots[i] && slots[i].synthetic) {
              const synPid = Number(slots[i].packId ?? slots[i].id ?? 0);
              if (plcVal === 0 || (synPid > 0 && activeFlowPackIds.has(synPid))) {
                slots[i] = null;
              }
            }
            if (plcVal !== 0 && !slots[i] && !activeFlowPackIds.has(plcVal) && !moverNearSlot) {
              slots[i] = { id: plcVal, packId: plcVal, label: `#${plcVal}`, color: '#38bdf8', attrs: { packId: plcVal }, synthetic: true };
            }
          }
          if (rk.statusBaseDev) {
            const sDev = this._resolveFlowOffsetDev(rk.statusBaseDev, i);
            statuses[i] = sDev ? Number(this.getWord(sDev) || 0) : 0;
          }
        }
      }

      // 3. Sync mover sensors
      for (const mv of (flow.movers || [])) {
        if (!mv || !mv.id) continue;
        const ms = fs.moverStates[mv.id];
        if (!ms) continue;
        if (mv.arrivedDev) this.setBit(mv.arrivedDev, Boolean(ms.arrived));
        if (mv.holdingDev) this.setBit(mv.holdingDev, Boolean(ms.holdingItem));
        if (mv.busyDev) this.setBit(mv.busyDev, Boolean(ms.busy));
        if (mv.atSlotDev) this.setWord(mv.atSlotDev, Number(ms.currentSlot) || 0);
        if (mv.forkExtDev) {
          const pickOn = mv.pickExpr ? this.evalPlantExpr(mv.pickExpr) !== 0 : (mv.pickDev ? this.getBit(mv.pickDev) : false);
          const placeOn = mv.placeExpr ? this.evalPlantExpr(mv.placeExpr) !== 0 : (mv.placeDev ? this.getBit(mv.placeDev) : false);
          this.setBit(mv.forkExtDev, Boolean(pickOn || placeOn));
        }
      }
    }

    _initRespondersState() {
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      const map = {};
      for (const [ri, resp] of (Array.isArray(this.plantResponders) ? this.plantResponders : []).entries()) {
        if (!resp) continue;
        const id = resp.id || `resp_${ri}`;
        map[id] = {
          prevCond: false,
          pendingMs: 0,
          armed: false,
          fireCount: 0,
          activePulses: []
        };
      }
      this.plantState.responders = map;
    }

    _isInspectionVerdictResponder(resp) {
      if (!resp) return false;
      const meta = `${resp.id || ''} ${resp.name || ''} ${resp.kind || ''}`;
      if (/클리어|clear|clr|ack|기록/i.test(meta)) return false;
      if (resp.kind === 'station' || resp.verdictDev) return true;
      return /프로브|검사|테스터|probe|tester/i.test(meta);
    }

    _overrideCodeFromMode(mode) {
      switch (mode) {
        case 'PASS': return 1;
        case 'RETEST': return 2;
        case 'NG_DV': return 3;
        case 'NG_IR': return 4;
        case 'NG_TEMP': return 5;
        default: return 0;
      }
    }

    _applyResponderWrite(w, activePulses, overrideVal = null) {
      if (!w || !w.dev) return 0;
      const val = overrideVal !== null
        ? overrideVal
        : (w.expr !== undefined ? this.evalPlantExpr(w.expr) : Number(w.val ?? 1));
      this._writePlantDev(w.dev, val);
      const pulseMs = Number(w.pulseMs || 0);
      if (pulseMs > 0 && !this._isPlantWordDev(w.dev) && Array.isArray(activePulses)) {
        activePulses.push({ dev: w.dev, resetVal: !Boolean(val), remMs: pulseMs });
      }
      return val;
    }

    _normalizeWritesList(raw) {
      if (Array.isArray(raw)) return raw.filter(Boolean);
      if (raw && typeof raw === 'object') {
        return Object.entries(raw).map(([dev, val]) => {
          if (val && typeof val === 'object') return { dev, ...val };
          const isLitNum = typeof val === 'number' || typeof val === 'boolean';
          return isLitNum
            ? { dev, val: Number(val), expr: String(Number(val)) }
            : { dev, expr: String(val ?? '') };
        });
      }
      return [];
    }

    _fireResponderWrites(resp, rs) {
      const writes = this._normalizeWritesList(resp.writes);
      const fs = this._ensureFlowState();
      const isInsp = this._isInspectionVerdictResponder(resp);
      const overrideMode = fs.verdictOverride || 'auto';
      const overrideCode = isInsp ? this._overrideCodeFromMode(overrideMode) : 0;

      // Identify which word write carries the verdict code (1=PASS, 2=RETEST, 3=NG-DV, 4=NG-IR, 5=NG-TEMP)
      let verdictWriteIdx = -1;
      if (isInsp) {
        verdictWriteIdx = writes.findIndex(w => w && (w.role === 'verdict' || (resp.verdictDev && String(resp.verdictDev).toUpperCase() === String(w.dev).toUpperCase())));
        if (verdictWriteIdx < 0) {
          verdictWriteIdx = writes.findIndex(w => w && w.dev && this._isPlantWordDev(w.dev) && !/done|clr|상태|ack|temp|ir|dv|mv/i.test(`${w.role || ''} ${w.label || ''}`));
        }
      }

      let recordedVerdict = 0;
      writes.forEach((w, wi) => {
        if (!w || !w.dev) return;
        const ov = (overrideCode > 0 && wi === verdictWriteIdx) ? overrideCode : null;
        const written = this._applyResponderWrite(w, rs.activePulses, ov);
        if (wi === verdictWriteIdx) recordedVerdict = Math.round(Number(written) || 1);
      });

      if (isInsp) {
        const key = String(resp.when || resp.stationId || resp.id || 'station').trim().toUpperCase();
        const vCode = recordedVerdict >= 1 && recordedVerdict <= 5 ? recordedVerdict : 1;
        // Find matching track/station sensor to grab the packId currently sitting at that inspection station
        let matchedItem = null;
        const tracksAll = Array.isArray(this.plantFlow?.tracks) ? this.plantFlow.tracks : [];
        const respMeta = `${resp.id || ''} ${resp.name || ''} ${resp.kind || ''}`;
        const isRetest = /재검|retest|2차/i.test(respMeta);
        const isMain = /메인|main|1차/i.test(respMeta);
        for (const tr of tracksAll) {
          for (const st of (Array.isArray(tr.stations) ? tr.stations : [])) {
            if (st && String(st.dev || '').toUpperCase() === key) {
              const atU = Number(st.at ?? 0.5);
              matchedItem = (fs.items || []).find(it => it && it.trackId === tr.id && Math.abs(it.u - atU) <= 0.16);
              if (matchedItem) break;
            }
          }
          if (matchedItem) break;
          for (const sn of (Array.isArray(tr.sensors) ? tr.sensors : [])) {
            if (!sn) continue;
            const snMeta = `${sn.id || ''} ${sn.name || ''}`;
            const snMatch = (isRetest && /재검|retest/i.test(snMeta) && /정위치|pos/i.test(snMeta))
              || (isMain && /메인|main/i.test(snMeta) && /정위치|pos/i.test(snMeta));
            if (snMatch) {
              const atU = Number(sn.at ?? 0.5);
              matchedItem = (fs.items || []).find(it => it && it.trackId === tr.id && Math.abs(it.u - atU) <= 0.18);
              if (matchedItem) break;
            }
          }
          if (matchedItem) break;
        }
        if (!matchedItem) {
          matchedItem = (fs.items || []).find(it => it && it.packId);
        }
        const packId = matchedItem ? Number(matchedItem.packId || matchedItem.id || 0) : 0;
        const telem = this._getVerdictTelemetry(vCode, packId);
        if (matchedItem) {
          if (!matchedItem.attrs || typeof matchedItem.attrs !== 'object') matchedItem.attrs = {};
          matchedItem.attrs.lastVerdict = telem.code;
          matchedItem.badge = telem.label;
        }
        fs.stationStates[key] = {
          active: true,
          phase: 'done',
          verdict: telem.code,
          verdictKey: telem.key,
          verdictLabel: telem.label,
          verdictColor: telem.color,
          ocvMv: telem.ocvMv,
          deltaMv: telem.deltaMv,
          acIrMOhm: telem.acIrMOhm,
          tempC: telem.tempC,
          packId,
          holdMs: 3200
        };
      }
    }

    _stepResponders(dtMs) {
      const responders = Array.isArray(this.plantResponders) ? this.plantResponders : [];
      if (responders.length === 0) return;
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      if (!this.plantState.responders || typeof this.plantState.responders !== 'object') {
        this._initRespondersState();
      }
      const rMap = this.plantState.responders;

      responders.forEach((resp, ri) => {
        if (!resp) return;
        const id = resp.id || `resp_${ri}`;
        if (!rMap[id]) {
          rMap[id] = { prevCond: false, pendingMs: 0, armed: false, fireCount: 0, activePulses: [] };
        }
        const rs = rMap[id];

        // 1. Tick active pulse resets
        if (Array.isArray(rs.activePulses) && rs.activePulses.length > 0) {
          const nextPulses = [];
          for (const p of rs.activePulses) {
            p.remMs -= dtMs;
            if (p.remMs <= 0) {
              this.setBit(p.dev, Boolean(p.resetVal));
            } else {
              nextPulses.push(p);
            }
          }
          rs.activePulses = nextPulses;
        }

        if (resp.enabled === false) {
          rs.armed = false;
          rs.pendingMs = 0;
          rs.prevCond = false;
          return;
        }

        const cond = resp.when ? (this.evalPlantExpr(resp.when) !== 0) : false;
        const mode = String(resp.mode || 'rising').toLowerCase();
        const delayMs = Math.max(0, Number(resp.delayMs ?? 0));

        if (mode === 'level') {
          if (cond) {
            rs.pendingMs += dtMs;
            if (rs.pendingMs >= delayMs) {
              this._fireResponderWrites(resp, rs);
              if (!rs.prevCond || rs.pendingMs - dtMs < delayMs) rs.fireCount += 1;
            }
          } else {
            if (rs.prevCond && resp.resetOnFalse) {
              for (const w of this._normalizeWritesList(resp.writes)) {
                if (w && w.dev && !this._isPlantWordDev(w.dev)) this.setBit(w.dev, false);
              }
            }
            rs.pendingMs = 0;
          }
        } else {
          if (!rs.prevCond && cond) {
            rs.armed = true;
            rs.pendingMs = 0;
          }
          if (!cond && resp.cancelOnFalse) {
            rs.armed = false;
            rs.pendingMs = 0;
          }
          if (rs.armed) {
            rs.pendingMs += dtMs;
            if (rs.pendingMs >= delayMs) {
              this._fireResponderWrites(resp, rs);
              rs.armed = false;
              rs.fireCount += 1;
            }
          }
        }

        rs.prevCond = cond;
      });
    }

    _applyBranchItemMutations(br, it, local) {
      if (!br || !it) return;
      if (br.setAttrs && typeof br.setAttrs === 'object') {
        if (!it.attrs || typeof it.attrs !== 'object') it.attrs = {};
        for (const k of Object.keys(br.setAttrs)) {
          const expr = br.setAttrs[k];
          const val = (typeof expr === 'string') ? this.evalPlantExpr(expr, local) : expr;
          it.attrs[k] = val;
        }
      }
      if (br.setBadge !== undefined) it.badge = String(br.setBadge || '');
      if (br.setColor) it.color = String(br.setColor);
      if (br.setLabel) it.label = String(br.setLabel);
    }

    _inferFlowBranchKind(tr, br) {
      if (br && br.kind) return String(br.kind).toLowerCase();
      const brAt = Number(br?.at ?? 0.5);
      const nearPusherSensor = (Array.isArray(tr?.sensors) ? tr.sensors : []).some(sn =>
        sn && Math.abs(Number(sn.at ?? 0.5) - brAt) <= 0.14 && /푸셔|pusher/i.test(`${sn.id || ''} ${sn.name || ''}`)
      );
      const rawTxt = `${br?.label || ''} ${br?.id || ''} ${tr?.name || ''}`;
      if (/피벗|pivot|arm/i.test(rawTxt)) return 'pivot';
      if (nearPusherSensor || /푸셔|pusher/i.test(rawTxt)) return 'pusher';
      return 'popup';
    }

    _resolveBranchActuatorOn(br, bKind) {
      if (br.actuateExpr) return this.evalPlantExpr(br.actuateExpr) !== 0;
      if (br.dev) return this.getBit(br.dev);
      if (bKind === 'pusher' && br.when) {
        // If responders map a specific coil in br.when to a pusher limit sensor (e.g. M1720 -> X1721), prefer that coil for cylinder motion
        const resps = Array.isArray(this.plantResponders) ? this.plantResponders : [];
        for (const r of resps) {
          if (!r || !r.when) continue;
          const rMeta = `${r.id || ''} ${r.name || ''}`;
          if (!/푸셔|pusher/i.test(rMeta) || /뒤|back|원점/i.test(rMeta)) continue;
          const wTok = String(r.when).trim();
          if (/^[A-Z]+\d+[0-9A-F]*$/i.test(wTok) && new RegExp(`\\b${wTok}\\b`, 'i').test(String(br.when))) {
            return this.getBit(wTok);
          }
        }
      }
      return br.when ? (this.evalPlantExpr(br.when) !== 0) : false;
    }

    _stepFlowEngine(dtMs) {
      const flow = this.plantFlow;
      if (!flow || typeof flow !== 'object') return;
      const fs = this._ensureFlowState();
      const tracks = Array.isArray(flow.tracks) ? flow.tracks.filter(t => t && t.id) : [];
      const trackById = new Map(tracks.map(t => [t.id, t]));
      const geomById = new Map(tracks.map(t => [t.id, this._getTrackGeometry(t)]));
      const racksById = new Map((flow.racks || []).filter(r => r && r.id).map(r => [r.id, r]));

      for (const it of (fs.items || [])) {
        if (it) it._transferredThisTick = false;
      }

      // -1. Step Emitters (scheduled / triggerDev item spawning)
      if (!fs.emitterStates) fs.emitterStates = {};
      for (const [ei, em] of (Array.isArray(flow.emitters) ? flow.emitters : []).entries()) {
        if (!em || em.enabled === false || !em.trackId) continue;
        const emId = em.id || `emitter_${ei}`;
        const es = fs.emitterStates[emId] || { seqIdx: 0, prevTrig: false, elapsedMs: 0, emittedCount: 0 };
        fs.emitterStates[emId] = es;
        if (Number(em.maxItems) > 0 && es.emittedCount >= Number(em.maxItems)) continue;

        let shouldEmit = false;
        if (em.triggerDev) {
          const trigNow = this.getBit(em.triggerDev);
          shouldEmit = trigNow && !es.prevTrig;
          es.prevTrig = trigNow;
        } else if (Number(em.intervalMs) > 0) {
          es.elapsedMs += dtMs;
          if (es.elapsedMs >= Number(em.intervalMs)) {
            es.elapsedMs -= Number(em.intervalMs);
            shouldEmit = true;
          }
        }
        if (shouldEmit) {
          let itemSpec = em.item && typeof em.item === 'object' ? em.item : {};
          if (Array.isArray(em.sequence) && em.sequence.length > 0) {
            if (em.loop === false && es.seqIdx >= em.sequence.length) continue;
            itemSpec = em.sequence[es.seqIdx % em.sequence.length] || {};
            es.seqIdx += 1;
          }
          this.spawnFlowItem({ trackId: em.trackId, u: Number(em.at ?? 0), ...itemSpec });
          es.emittedCount += 1;
        }
      }

      // 0. Update station probing active flags & hold timers (explicit stations + inspection responders)
      const stationTriggerKeys = new Set();
      for (const tr of tracks) {
        for (const st of (Array.isArray(tr.stations) ? tr.stations : [])) {
          if (!st) continue;
          const key = String(st.dev || st.id || '').trim().toUpperCase();
          if (key) stationTriggerKeys.add(key);
        }
      }
      for (const resp of (Array.isArray(this.plantResponders) ? this.plantResponders : [])) {
        if (!this._isInspectionVerdictResponder(resp)) continue;
        const key = String(resp.when || resp.stationId || resp.id || '').trim().toUpperCase();
        if (key) stationTriggerKeys.add(key);
      }
      for (const key of stationTriggerKeys) {
        const cur = fs.stationStates[key] || { active: false, phase: 'idle', verdict: 0, verdictLabel: '', ocvMv: 0, deltaMv: 0, acIrMOhm: 0, tempC: 0, packId: 0, holdMs: 0 };
        const probing = /^[A-Z]+\d+[0-9A-F]*$/i.test(key) ? this.getBit(key) : false;
        if (probing) {
          cur.active = true;
          if (cur.phase !== 'done') cur.phase = 'probing';
          cur.holdMs = Math.max(cur.holdMs || 0, 1400);
        } else if (cur.holdMs > 0) {
          cur.holdMs = Math.max(0, cur.holdMs - dtMs);
          if (cur.holdMs === 0) {
            cur.active = false;
            cur.phase = 'idle';
          }
        }
        fs.stationStates[key] = cur;
      }

      // 0b. Update branch actuator strokes (pushers / pivots / popups) & limit sensors BEFORE item stepping
      for (const tr of tracks) {
        if (tr.enabled === false) continue;
        (Array.isArray(tr.branches) ? tr.branches : []).forEach((br, bi) => {
          if (!br) return;
          const bKey = br.id || `${tr.id}_br_${bi}`;
          const bKind = this._inferFlowBranchKind(tr, br);
          let bs = fs.branchStates[bKey];
          if (!bs) {
            bs = {
              id: bKey,
              kind: bKind,
              at: Number(br.at ?? 1),
              strokeMs: Math.max(80, Number(br.strokeMs ?? 320)),
              rodPos: 0,
              prevRodPos: 0,
              cmdOn: false,
              prevCmdOn: false,
              status: 'idle',
              statusHoldMs: 0,
              divertedCount: 0,
              missCount: 0,
              jamCount: 0,
              conflictCount: 0,
              lastReason: ''
            };
            fs.branchStates[bKey] = bs;
          }
          bs.kind = bKind;
          bs.at = Number(br.at ?? 1);
          bs.strokeMs = Math.max(80, Number(br.strokeMs ?? 320));
          bs.prevRodPos = bs.rodPos;
          bs.prevCmdOn = bs.cmdOn;
          const cmdOn = this._resolveBranchActuatorOn(br, bKind);
          bs.cmdOn = cmdOn;
          const stepRod = dtMs / bs.strokeMs;
          if (cmdOn) bs.rodPos = Math.min(1, bs.rodPos + stepRod);
          else bs.rodPos = Math.max(0, bs.rodPos - stepRod);

          if (bKind === 'pusher') {
            if (br.frontLimitDev) this.setBit(br.frontLimitDev, bs.rodPos >= 0.95);
            if (br.backLimitDev) this.setBit(br.backLimitDev, bs.rodPos <= 0.05);
          }

          if (bs.statusHoldMs > 0) {
            bs.statusHoldMs = Math.max(0, bs.statusHoldMs - dtMs);
          }
          if (bs.statusHoldMs === 0) {
            if (bKind === 'pusher' || bKind === 'pivot') {
              if (cmdOn && bs.rodPos < 0.95) bs.status = 'extending';
              else if (bs.rodPos >= 0.95) bs.status = 'extended';
              else if (!cmdOn && bs.rodPos > 0.05) bs.status = 'retracting';
              else bs.status = 'idle';
            } else {
              bs.status = cmdOn ? 'active' : 'idle';
            }
          }
        });

        // Pre-detect simultaneous active PLC coils on Pop-up Wheel Sorter clusters at the same junction
        const popupClusterMap = [];
        (tr.branches || []).forEach((br, bi) => {
          if (!br) return;
          const bKey = br.id || `${tr.id}_br_${bi}`;
          const bs = fs.branchStates[bKey];
          if (!bs || bs.kind !== 'popup') return;
          const at = Math.max(0, Math.min(1, Number(br.at ?? 1)));
          let grp = popupClusterMap.find(g => Math.abs(g.at - at) <= 0.04);
          if (!grp) { grp = { at, items: [] }; popupClusterMap.push(grp); }
          grp.items.push({ br, bKey, bs });
        });
        for (const grp of popupClusterMap) {
          const activeItems = grp.items.filter(x => x.bs.cmdOn);
          if (activeItems.length >= 2) {
            for (const x of activeItems) {
              if (!x.bs._conflictLatched) {
                x.bs.conflictCount = (x.bs.conflictCount || 0) + 1;
                x.bs._conflictLatched = true;
              }
              x.bs.status = 'conflict';
              x.bs.lastReason = '팝업소터 양방향 출력 동시 ON 충돌(CONFLICT)';
            }
          } else {
            for (const x of grp.items) x.bs._conflictLatched = false;
          }
        }
      }

      // 1. Move items along tracks + branches + merges
      if (!fs.turntableStates) fs.turntableStates = {};
      for (const tr of tracks) {
        if (tr.enabled === false) continue;
        const geom = geomById.get(tr.id);
        const fwd = tr.runExpr ? (this.evalPlantExpr(tr.runExpr) !== 0) : (tr.motorDev ? this.getBit(tr.motorDev) : false);
        const rev = tr.revExpr ? (this.evalPlantExpr(tr.revExpr) !== 0) : (tr.revMotorDev ? this.getBit(tr.revMotorDev) : false);
        const stopped = tr.stopExpr ? (this.evalPlantExpr(tr.stopExpr) !== 0) : false;

        if (tr.allowDualCoil !== true && fwd && rev) {
          this.recordFault(
            FAULT_CODES.SHORT_CIRCUIT,
            tr.id,
            `${tr.name || tr.id}: 컨베이어 정/역 코일 동시 ON (${tr.motorDev || 'runExpr'} & ${tr.revMotorDev || 'revExpr'})`,
            { motorDev: tr.motorDev, revMotorDev: tr.revMotorDev }
          );
        }

        const baseSpeedPx = Math.max(1, Number(tr.speed ?? tr.speedPerSec ?? 65));
        let speedPx = baseSpeedPx;
        if (tr.speedWordDev) {
          const rawSpd = Number(this.getWord(tr.speedWordDev)) || 0;
          const maxW = Math.max(1, Number(tr.speedMaxWord ?? 1000));
          const ratio = Math.max(0, Math.min(2, rawSpd / maxW));
          speedPx = baseSpeedPx * ratio;
        }
        const du = ((speedPx * dtMs) / 1000) / Math.max(1, geom.totalLen);
        const accumulate = tr.accumulate !== false;
        const minGapU = Math.min(0.45, Math.max(4, Number(tr.itemGapPx ?? 28)) / Math.max(1, geom.totalLen));

        let ttState = null;
        if (tr.type === 'turntable') {
          ttState = fs.turntableStates[tr.id] || { angleDeg: Number(tr.initialAngleDeg ?? 0) };
          fs.turntableStates[tr.id] = ttState;
          const turnMs = Math.max(40, Number(tr.turnMs ?? 700));
          const hasDualTurn = Boolean(tr.turn90Dev && tr.turn0Dev);
          const cmd90 = tr.turn90Dev ? this.getBit(tr.turn90Dev) : (tr.turnDev ? this.getBit(tr.turnDev) : false);
          const cmd0 = tr.turn0Dev ? this.getBit(tr.turn0Dev) : false;
          if (hasDualTurn && cmd90 && cmd0) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              tr.id,
              `${tr.name || tr.id}: 턴테이블 0°/90° 회전 코일 동시 ON (${tr.turn90Dev} & ${tr.turn0Dev})`,
              { turn90Dev: tr.turn90Dev, turn0Dev: tr.turn0Dev }
            );
          }
          const want90 = hasDualTurn ? (cmd90 && !cmd0) : cmd90;
          const want0 = hasDualTurn ? (cmd0 && !cmd90) : !cmd90;
          const rotating = (want90 && ttState.angleDeg < 89.9) || (want0 && ttState.angleDeg > 0.1);
          const cMin = Number(tr.centerMinU ?? 0.2);
          const cMax = Number(tr.centerMaxU ?? 0.8);
          const reqSensorOk = !tr.requireSensorDev || this.getBit(tr.requireSensorDev);
          const ttItemsNow = fs.items.filter(it => it && it.trackId === tr.id && !it._transferredThisTick);
          if (rotating) {
            for (const it of ttItemsNow) {
              if (!reqSensorOk || it.u < cMin || it.u > cMax) {
                it.dropped = true;
                this.recordFault(
                  FAULT_CODES.MECHANICAL_CRASH,
                  tr.id,
                  `${tr.name || tr.id}: 공작물 미정위치/걸침 상태(u=${it.u.toFixed(2)}${tr.requireSensorDev ? `, ${tr.requireSensorDev}=${reqSensorOk ? 1 : 0}` : ''})에서 턴테이블 조기 회전 낙하`,
                  { angleDeg: ttState.angleDeg, itemU: it.u, requireSensorDev: tr.requireSensorDev || null }
                );
                break;
              }
            }
            if (want90) ttState.angleDeg = Math.min(90, ttState.angleDeg + (90 * dtMs) / turnMs);
            else if (want0) ttState.angleDeg = Math.max(0, ttState.angleDeg - (90 * dtMs) / turnMs);
          }
          const at0 = ttState.angleDeg <= 1.0;
          const at90 = ttState.angleDeg >= 89.0;
          if (tr.at0Dev) this.setBit(tr.at0Dev, at0);
          if (tr.at90Dev) this.setBit(tr.at90Dev, at90);
          if (!at0 && !at90 && (fwd || rev)) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              tr.id,
              `${tr.name || tr.id}: 회전 미완료 상태(${Math.round(ttState.angleDeg)}°)에서 롤러 이송 구동`,
              { angleDeg: ttState.angleDeg, fwd, rev }
            );
          }
        }

        let ctState = null;
        if (tr.type === 'chain_transfer') {
          if (!fs.chainTransferStates) fs.chainTransferStates = {};
          ctState = fs.chainTransferStates[tr.id] || { liftPos: 0, chainDir: 0, transferProgress: 0 };
          fs.chainTransferStates[tr.id] = ctState;
          const liftMs = Math.max(20, Number(tr.liftMs ?? 120));
          const cmdLeft = (tr.chainLeftDev || tr.leftDev) ? this.getBit(tr.chainLeftDev || tr.leftDev) : false;
          const cmdRight = (tr.chainRightDev || tr.rightDev) ? this.getBit(tr.chainRightDev || tr.rightDev) : false;
          if (cmdLeft && cmdRight) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              tr.id,
              `${tr.name || tr.id}: 체인 트랜스퍼 좌/우 이송 코일 동시 ON (${tr.chainLeftDev || tr.leftDev} & ${tr.chainRightDev || tr.rightDev})`,
              { cmdLeft, cmdRight }
            );
          }
          const wantLift = tr.liftDev ? this.getBit(tr.liftDev) : (cmdLeft || cmdRight);
          const stepLift = dtMs / liftMs;
          if (wantLift) ctState.liftPos = Math.min(1, ctState.liftPos + stepLift);
          else ctState.liftPos = Math.max(0, ctState.liftPos - stepLift);
          ctState.chainDir = (cmdLeft && !cmdRight) ? -1 : ((cmdRight && !cmdLeft) ? 1 : 0);

          const atUp = ctState.liftPos >= 0.95;
          const atDown = ctState.liftPos <= 0.05;
          if (tr.atUpDev) this.setBit(tr.atUpDev, atUp);
          if (tr.atDownDev) this.setBit(tr.atDownDev, atDown);

          const cMin = Number(tr.centerMinU ?? 0.2);
          const cMax = Number(tr.centerMaxU ?? 0.8);
          const ctItemsNow = fs.items.filter(it => it && !it._remove && it.trackId === tr.id && !it._transferredThisTick);
          if ((fwd || rev) && (ctState.chainDir !== 0 || ctState.liftPos > 0.15) && ctItemsNow.length > 0) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              tr.id,
              `${tr.name || tr.id}: 체인 상승/직각 이송 중 롤러 직진 동시 구동`,
              { liftPos: ctState.liftPos, chainDir: ctState.chainDir, fwd, rev }
            );
          }
          if (wantLift && ctItemsNow.some(it => it.u < cMin || it.u > cMax)) {
            const bad = ctItemsNow.find(it => it.u < cMin || it.u > cMax);
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              tr.id,
              `${tr.name || tr.id}: 공작물 걸침 상태(u=${bad.u.toFixed(2)})에서 체인 트랜스퍼 작동`,
              { itemU: bad.u }
            );
          }
          if (atUp && ctState.chainDir !== 0) {
            const transferMs = Math.max(40, Number(tr.transferMs ?? 260));
            const centered = ctItemsNow.find(it => it.u >= cMin && it.u <= cMax);
            if (centered) {
              ctState.transferProgress = Math.min(1, (ctState.transferProgress || 0) + dtMs / transferMs);
              if (ctState.transferProgress >= 1) {
                const destId = ctState.chainDir < 0 ? tr.outLeftTrackId : tr.outRightTrackId;
                const destPos = Number(ctState.chainDir < 0 ? (tr.outLeftPos ?? 0) : (tr.outRightPos ?? 0));
                const destSink = ctState.chainDir < 0 ? tr.outLeftSink : tr.outRightSink;
                if (destId && trackById.has(destId)) {
                  const destGeom = geomById.get(destId);
                  const targetU = Math.max(0, Math.min(1, destPos));
                  const destGapU = Math.max(4, Number(tr.itemGapPx ?? 28)) / Math.max(1, destGeom.totalLen);
                  const blocked = accumulate && fs.items.some(o => !o._remove && o !== centered && o.trackId === destId && Math.abs(o.u - targetU) < destGapU);
                  if (!blocked) {
                    centered.trackId = destId;
                    centered.u = targetU;
                    centered._transferredThisTick = true;
                    const pt = this._sampleTrackPoint(destGeom, targetU);
                    centered.x = pt.x;
                    centered.y = pt.y;
                    centered.angleDeg = pt.angleDeg;
                    ctState.transferProgress = 0;
                  }
                } else if (destSink) {
                  centered._remove = true;
                  this._recordFlowSink(centered, destSink);
                  ctState.transferProgress = 0;
                }
              }
            } else {
              ctState.transferProgress = 0;
            }
          } else {
            ctState.transferProgress = 0;
          }
        }

        let dir = 0;
        if (!stopped && fwd && !rev) dir = 1;
        else if (!stopped && rev && !fwd) dir = -1;

        if (dir !== 0) {
          // Dash pattern is "7,9" (period = 16px); wrap modulo 16 cleanly so +dir moves dashes forward
          fs.trackOffsets[tr.id] = (((Number(fs.trackOffsets[tr.id]) || 0) + dir * (speedPx * dtMs) / 1000) % 16 + 16) % 16;
        }

        const stopperList = Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []);
        const activeStoppers = [];
        for (const [si, stp] of stopperList.entries()) {
          if (!stp) continue;
          const stpAt = Math.max(0, Math.min(1, Number(stp.at ?? 0.5)));
          const rawCond = stp.when ? (this.evalPlantExpr(stp.when) !== 0) : (stp.dev ? this.getBit(stp.dev) : true);
          const blocked = stp.invert ? !rawCond : rawCond;
          if (blocked) {
            activeStoppers.push({
              at: stpAt,
              id: stp.id || `stopper_${si}`,
              faultOnCrash: Boolean(stp.faultOnCrash)
            });
          }
        }

        const brList = Array.isArray(tr.branches) ? tr.branches : [];
        const trItems = fs.items.filter(it => it && it.trackId === tr.id && !it._transferredThisTick);
        trItems.sort((a, b) => (dir >= 0 ? b.u - a.u : a.u - b.u));

        let leadU = dir >= 0 ? 99 : -99;
        for (const it of trItems) {
          const prevU = it.u;
          let nextU = prevU + dir * du;
          if (dir > 0) {
            if (activeStoppers.length > 0) {
              for (const stp of activeStoppers) {
                if (prevU <= stp.at + 0.002 && nextU >= stp.at) {
                  if (stp.faultOnCrash && prevU < stp.at - 0.002) {
                    this.recordFault(
                      FAULT_CODES.MECHANICAL_CRASH,
                      `${tr.id}:${stp.id}`,
                      `${tr.name || tr.id}: 상승된 스토퍼(${stp.id})에 공작물 강제 충돌`,
                      { at: stp.at, itemU: prevU }
                    );
                  }
                  nextU = Math.min(nextU, Math.max(prevU, stp.at));
                }
              }
            }
            // Strict pusher pre-extension JAM collision
            for (let bi = 0; bi < brList.length; bi++) {
              const br = brList[bi];
              if (!br || !br.strictTiming) continue;
              const bKey = br.id || `${tr.id}_br_${bi}`;
              const bs = fs.branchStates[bKey];
              if (!bs || bs.kind !== 'pusher') continue;
              const at = Math.max(0, Math.min(1, Number(br.at ?? 1)));
              const halfW = Math.max(0.03, Number(br.width ?? 0.08) / 2);
              const edgeU = Math.max(0, at - halfW);
              if (bs.rodPos >= 0.72 && prevU <= edgeU + 0.002 && nextU >= edgeU) {
                nextU = Math.min(nextU, Math.max(prevU, edgeU));
                if (bs.status !== 'jam') {
                  bs.jamCount += 1;
                  bs.lastReason = `푸셔(${br.label || bs.id}) 선행 돌출로 진입 충돌(JAM)`;
                  this.pushPlantWarning(`분기 충돌 경고: ${bs.lastReason}`);
                  this.recordFault(FAULT_CODES.MECHANICAL_CRASH, bKey, bs.lastReason);
                }
                bs.status = 'jam';
                bs.statusHoldMs = 1200;
              }
            }
            if (accumulate && leadU < 90 && nextU > leadU - minGapU) {
              nextU = Math.max(prevU, Math.min(nextU, leadU - minGapU));
            }
            nextU = Math.min(1.0, nextU);
          } else if (dir < 0) {
            if (activeStoppers.length > 0) {
              for (const stp of activeStoppers) {
                if (prevU >= stp.at - 0.002 && nextU <= stp.at) {
                  if (stp.faultOnCrash && prevU > stp.at + 0.002) {
                    this.recordFault(
                      FAULT_CODES.MECHANICAL_CRASH,
                      `${tr.id}:${stp.id}`,
                      `${tr.name || tr.id}: 상승된 스토퍼(${stp.id})에 역방향 강제 충돌`,
                      { at: stp.at, itemU: prevU }
                    );
                  }
                  nextU = Math.max(nextU, Math.min(prevU, stp.at));
                }
              }
            }
            if (accumulate && leadU > -90 && nextU < leadU + minGapU) {
              nextU = Math.min(prevU, Math.max(nextU, leadU + minGapU));
            }
            nextU = Math.max(0.0, nextU);
          }
          it.u = nextU;
          leadU = it.u;

          // Evaluate branches
          let transferred = false;
          let haltedBySorter = false;
          const local = this._buildFlowItemLocal(it);

          // Strict PLC Control Boundary check for Pop-up Wheel Sorter clusters
          const popupGroups = [];
          for (let bi = 0; bi < brList.length; bi++) {
            const br = brList[bi];
            if (!br) continue;
            const bKey = br.id || `${tr.id}_br_${bi}`;
            const bs = fs.branchStates[bKey];
            const bKind = bs?.kind || this._inferFlowBranchKind(tr, br);
            if (bKind !== 'popup') continue;
            const at = Math.max(0, Math.min(1, Number(br.at ?? 1)));
            let grp = popupGroups.find(g => Math.abs(g.at - at) <= 0.04);
            if (!grp) { grp = { at, list: [] }; popupGroups.push(grp); }
            grp.list.push({ br, bKey, bs, at });
          }
          for (const grp of popupGroups) {
            const grpInWindow = grp.list.some(x => {
              const halfW = Math.max(0.03, Number(x.br.width ?? 0.08) / 2);
              return Math.abs(it.u - x.at) <= halfW ||
                (dir > 0 && prevU <= x.at && it.u >= x.at) ||
                (dir < 0 && prevU >= x.at && it.u <= x.at) ||
                (x.at >= 0.98 && it.u >= 0.98);
            });
            if (!grpInWindow) continue;
            const evals = grp.list.map(x => ({
              ...x,
              cond: !x.br.when || (this.evalPlantExpr(x.br.when, local) !== 0)
            }));
            const actives = evals.filter(e => e.cond);
            if (actives.length >= 2) {
              for (const a of actives) {
                if (a.bs) {
                  if (!a.bs._conflictLatched) {
                    a.bs.conflictCount = (a.bs.conflictCount || 0) + 1;
                    a.bs._conflictLatched = true;
                  }
                  a.bs.status = 'conflict';
                  a.bs.statusHoldMs = 1000;
                  a.bs.lastReason = '팝업소터 양방향 출력 동시 ON 충돌(CONFLICT)';
                }
              }
              this.pushPlantWarning(`PLC 제어 충돌(CONFLICT): 팝업소터 '${actives.map(a => a.br.label || a.bKey).join(' + ')}' 동시 ON`);
              it.u = grp.at;
              const holdPt = this._sampleTrackPoint(geom, it.u);
              it.x = holdPt.x;
              it.y = holdPt.y;
              it.angleDeg = holdPt.angleDeg;
              haltedBySorter = true;
              break;
            }
            if (actives.length === 0 && evals.some(e => Boolean(e.br.strictPlcControl))) {
              for (const e of evals) {
                if (e.bs) {
                  e.bs.status = 'stall';
                  e.bs.statusHoldMs = 450;
                  e.bs.lastReason = 'PLC 분기 출력 대기/무출력 정지(STALL)';
                }
              }
              it.u = grp.at;
              const holdPt = this._sampleTrackPoint(geom, it.u);
              it.x = holdPt.x;
              it.y = holdPt.y;
              it.angleDeg = holdPt.angleDeg;
              haltedBySorter = true;
              break;
            }
          }
          if (haltedBySorter) continue;

          for (let bi = 0; bi < brList.length; bi++) {
            const br = brList[bi];
            if (!br) continue;
            const bKey = br.id || `${tr.id}_br_${bi}`;
            const bs = fs.branchStates[bKey];
            const at = Math.max(0, Math.min(1, Number(br.at ?? 1)));
            const halfW = Math.max(0.03, Number(br.width ?? 0.08) / 2);
            const inWindow = Math.abs(it.u - at) <= halfW ||
              (dir > 0 && prevU <= at && it.u >= at) ||
              (dir < 0 && prevU >= at && it.u <= at) ||
              (at >= 0.98 && it.u >= 0.98);

            // Detect MISS in strictTiming pusher mode: cmd turned ON too late after item passed window, or item left window while cmd was firing without full stroke
            if (br.strictTiming && bs && bs.kind === 'pusher') {
              const passedEdge = dir > 0 && prevU <= at + halfW && it.u > at + halfW;
              const lateFire = dir > 0 && it.u > at + halfW && it.u <= at + halfW + 0.14 && !bs.prevCmdOn && bs.cmdOn;
              if ((passedEdge && bs.cmdOn && bs.rodPos < 0.65) || lateFire) {
                bs.missCount += 1;
                bs.status = 'miss';
                bs.statusHoldMs = 1200;
                bs.lastReason = `푸셔(${br.label || bs.id}) 작동 지연/범위 이탈(MISS)`;
                this.pushPlantWarning(`분기 타이밍 경고: ${bs.lastReason}`);
              }
            }

            if (!inWindow) continue;
            const cond = !br.when || (this.evalPlantExpr(br.when, local) !== 0);
            if (!cond) continue;
            if (br.strictTiming && bs && bs.kind === 'pusher' && bs.rodPos < 0.65) {
              continue;
            }
            if (br.to && trackById.has(br.to)) {
              this._applyBranchItemMutations(br, it, local);
              const destGeom = geomById.get(br.to);
              const targetU = Math.max(0, Math.min(1, Number(br.toPos ?? 0)));
              it.trackId = br.to;
              it.u = targetU;
              it._transferredThisTick = true;
              const pt = this._sampleTrackPoint(destGeom, targetU);
              it.x = pt.x;
              it.y = pt.y;
              it.angleDeg = pt.angleDeg;
              if (bs) {
                bs.status = 'diverted';
                bs.statusHoldMs = 650;
                bs.divertedCount += 1;
              }
              transferred = true;
              break;
            }
            if (br.sink) {
              it._remove = true;
              this._recordFlowSink(it, br.sink);
              if (bs) {
                bs.status = 'diverted';
                bs.statusHoldMs = 650;
                bs.divertedCount += 1;
              }
              transferred = true;
              break;
            }
          }
          if (transferred) continue;

          // End of track default routing (and turntable 0/90 routing)
          if (dir > 0 && it.u >= 0.999) {
            let destId = tr.defaultTo;
            let destPos = Number(tr.defaultToPos ?? 0);
            if (tr.type === 'turntable' && ttState) {
              if (ttState.angleDeg >= 89.0 && tr.out90TrackId) {
                destId = tr.out90TrackId;
                destPos = Number(tr.out90Pos ?? 0);
              } else if (ttState.angleDeg <= 1.0 && tr.out0TrackId) {
                destId = tr.out0TrackId;
                destPos = Number(tr.out0Pos ?? 0);
              }
            }
            if (destId && trackById.has(destId)) {
              const destGeom = geomById.get(destId);
              const targetU = Math.max(0, Math.min(1, destPos));
              const destGapU = Math.max(4, Number(tr.itemGapPx ?? 28)) / Math.max(1, destGeom.totalLen);
              const blocked = accumulate && fs.items.some(o => !o._remove && o !== it && o.trackId === destId && Math.abs(o.u - targetU) < destGapU);
              if (!blocked) {
                it.trackId = destId;
                it.u = targetU;
                it._transferredThisTick = true;
                const pt = this._sampleTrackPoint(destGeom, targetU);
                it.x = pt.x;
                it.y = pt.y;
                it.angleDeg = pt.angleDeg;
                continue;
              }
            } else if (tr.sink) {
              it._remove = true;
              this._recordFlowSink(it, tr.sink);
              continue;
            }
          }

          const pt = this._sampleTrackPoint(geom, it.u);
          it.x = pt.x;
          it.y = pt.y;
          it.angleDeg = pt.angleDeg;
        }

        if (tr.jamOnOverlap === true) {
          const sameTrItems = fs.items
            .filter(it => it && !it._remove && it.trackId === tr.id)
            .sort((a, b) => a.u - b.u);
          for (let ii = 0; ii < sameTrItems.length - 1; ii++) {
            if (Math.abs(sameTrItems[ii + 1].u - sameTrItems[ii].u) < minGapU * 0.6) {
              this.recordFault(
                FAULT_CODES.JAM,
                tr.id,
                `${tr.name || tr.id}: 동일 구간 공작물 중첩(JAM)`,
                { itemCount: sameTrItems.length }
              );
              break;
            }
          }
        }
      }

      if (fs.items.some(it => it._remove)) {
        fs.items = fs.items.filter(it => !it._remove);
      }

      // 2. Step 2D Movers (Cranes / Robots / Shuttles)
      for (const mv of (flow.movers || [])) {
        if (!mv || !mv.id) continue;
        const ms = fs.moverStates[mv.id];
        if (!ms) continue;
        const rack = mv.rackId ? racksById.get(mv.rackId) : null;
        const targetSlot = mv.targetSlotDev ? Math.round(Number(this.getWord(mv.targetSlotDev) || 0)) : 0;

        let tx = ms.homeX;
        let ty = ms.homeY;
        if (mv.xExpr || mv.yExpr) {
          tx = mv.xExpr ? Number(this.evalPlantExpr(mv.xExpr)) : ms.x;
          ty = mv.yExpr ? Number(this.evalPlantExpr(mv.yExpr)) : ms.y;
        } else if (mv.waypoints && Object.prototype.hasOwnProperty.call(mv.waypoints, String(targetSlot))) {
          const wp = mv.waypoints[String(targetSlot)];
          tx = Number(wp?.x ?? tx);
          ty = Number(wp?.y ?? ty);
        } else if (rack && targetSlot >= 1) {
          const totalSlots = (Number(rack.cols) || 6) * (Number(rack.rows) || 4);
          if (targetSlot <= totalSlots) {
            const coord = this._getRackSlotCoord(rack, targetSlot - 1);
            tx = coord.x;
            ty = coord.y;
          }
        } else if (targetSlot === 0 && mv.pickupTrackId && geomById.has(mv.pickupTrackId)) {
          const pt = this._sampleTrackPoint(geomById.get(mv.pickupTrackId), Number(mv.pickupPos ?? 1));
          tx = pt.x;
          ty = pt.y;
        }

        ms.targetX = tx;
        ms.targetY = ty;
        const dist = Math.hypot(tx - ms.x, ty - ms.y);
        const speedPx = Math.max(20, Number(mv.speedPx ?? 180));
        const stepPx = (speedPx * dtMs) / 1000;
        if (dist <= Math.max(2.5, stepPx)) {
          ms.x = tx;
          ms.y = ty;
          ms.arrived = true;
          ms.busy = false;
          ms.currentSlot = targetSlot;
        } else {
          ms.x += ((tx - ms.x) / dist) * stepPx;
          ms.y += ((ty - ms.y) / dist) * stepPx;
          ms.arrived = false;
          ms.busy = true;
        }

        const pickCond = mv.pickExpr ? (this.evalPlantExpr(mv.pickExpr) !== 0) : (mv.pickDev ? this.getBit(mv.pickDev) : false);
        const placeCond = mv.placeExpr ? (this.evalPlantExpr(mv.placeExpr) !== 0) : (mv.placeDev ? this.getBit(mv.placeDev) : false);

        if (ms.arrived && !ms.holdingItem && pickCond) {
          // Pick from pickup track if at home/slot 0 (or within pickup distance)
          if (mv.pickupTrackId && trackById.has(mv.pickupTrackId)) {
            const pickEndPt = this._sampleTrackPoint(geomById.get(mv.pickupTrackId), Number(mv.pickupPos ?? 1));
            if (Math.hypot(pickEndPt.x - ms.x, pickEndPt.y - ms.y) <= Number(mv.pickupRadiusPx ?? 36)) {
              const candIdx = fs.items.findIndex(it => it && it.trackId === mv.pickupTrackId && it.u >= Number(mv.pickupMinU ?? 0.78));
              if (candIdx >= 0) {
                const picked = fs.items.splice(candIdx, 1)[0];
                delete picked.trackId;
                ms.holdingItem = picked;
              }
            }
          }
          // Otherwise pick from target rack slot if occupied AND mover is physically near that slot
          if (!ms.holdingItem && rack && targetSlot >= 1) {
            const sIdx = targetSlot - 1;
            const slots = fs.rackSlots[rack.id];
            if (slots && sIdx < slots.length && slots[sIdx]) {
              const coord = this._getRackSlotCoord(rack, sIdx);
              const pickDist = Math.hypot(coord.x - ms.x, coord.y - ms.y);
              if (pickDist <= Number(mv.pickupRadiusPx ?? 38)) {
                ms.holdingItem = slots[sIdx];
                slots[sIdx] = null;
                if (rack.idBaseDev && rack.clearOnPick !== false) {
                  const d = this._resolveFlowOffsetDev(rack.idBaseDev, sIdx);
                  if (d) this.setWord(d, 0);
                }
              }
            }
          }
        }

        if (ms.arrived && ms.holdingItem && placeCond) {
          let placed = false;
          if (mv.dropoffTrackId && trackById.has(mv.dropoffTrackId)) {
            const dropPt = this._sampleTrackPoint(geomById.get(mv.dropoffTrackId), Number(mv.dropoffPos ?? 0));
            const nearDrop = targetSlot <= 0 || Math.hypot(dropPt.x - ms.x, dropPt.y - ms.y) <= Number(mv.pickupRadiusPx ?? 40);
            if (nearDrop) {
              const item = ms.holdingItem;
              item.trackId = mv.dropoffTrackId;
              item.u = Number(mv.dropoffPos ?? 0);
              item.x = dropPt.x;
              item.y = dropPt.y;
              item.angleDeg = dropPt.angleDeg;
              item.synthetic = false;
              fs.items.push(item);
              ms.holdingItem = null;
              placed = true;
            }
          }
          if (!placed && rack && targetSlot >= 1) {
            const sIdx = targetSlot - 1;
            const slots = fs.rackSlots[rack.id];
            if (slots && sIdx < slots.length && (!slots[sIdx] || slots[sIdx].synthetic)) {
              const coord = this._getRackSlotCoord(rack, sIdx);
              const placeDist = Math.hypot(coord.x - ms.x, coord.y - ms.y);
              if (placeDist <= Number(mv.pickupRadiusPx ?? 38)) {
                const item = ms.holdingItem;
                item.synthetic = false;
                slots[sIdx] = item;
                if (rack.idBaseDev && rack.writeOnPlace !== false) {
                  const d = this._resolveFlowOffsetDev(rack.idBaseDev, sIdx);
                  if (d) this.setWord(d, Number(item.packId ?? item.id) || 1);
                }
                ms.holdingItem = null;
                placed = true;
              }
            }
          }
          if (!placed && mv.sinkOnPlace) {
            this._recordFlowSink(ms.holdingItem, mv.sinkOnPlace);
            ms.holdingItem = null;
          }
        }

        if (ms.holdingItem) {
          ms.holdingItem.x = ms.x;
          ms.holdingItem.y = ms.y;
        }
      }

      // 2.5 Embedded OIP Jolt WASM Rigid-Body Physics Step (when loaded)
      this._stepJoltPhysics(dtMs, tracks, fs);

      // 3. Final sync to PLC bits & words
      this._syncFlowRacksAndSensors(dtMs);
    }

    setJoltModule(joltMod) {
      if (joltMod) this.joltModule = joltMod;
    }

    _disposeJolt() {
      if (this._joltKernel && typeof this._joltKernel.dispose === 'function') {
        try { this._joltKernel.dispose(); } catch { }
      }
      this._joltKernel = null;
    }

    getJoltStats() {
      return this._joltKernel && typeof this._joltKernel.getStats === 'function'
        ? this._joltKernel.getStats()
        : { active: false, belts: 0, stoppers: 0, dynamicBodies: 0, hasModule: Boolean(this.joltModule || (typeof global !== 'undefined' && global.__JOLT_MODULE__)) };
    }

    _stepJoltPhysics(physDtMs, tracks, fs) {
      if (!this.joltPhysicsEnabled || !this.plantFlow) return;
      const J = this.joltModule || (typeof global !== 'undefined' && global.__JOLT_MODULE__);
      if (!J) return;
      let KernelCtor = (typeof global !== 'undefined' && global.GxJoltPlantKernel) ? global.GxJoltPlantKernel : null;
      if (!KernelCtor && typeof require === 'function') {
        try {
          KernelCtor = require('./sim/jolt_plant_kernel.js').JoltPlantKernel;
        } catch { }
      }
      if (!KernelCtor) return;
      if (!this._joltKernel) {
        const k = new KernelCtor(J);
        if (!k.initWorld(this.plantFlow, this.plantVisual, this.plantControls, this.plantRules)) return;
        this._joltKernel = k;
      }

      const trackInputs = new Map();
      for (const tr of (tracks || [])) {
        if (!tr || !tr.id) continue;
        const fwd = tr.runExpr ? (this.evalPlantExpr(tr.runExpr) !== 0) : (tr.motorDev ? this.getBit(tr.motorDev) : false);
        const rev = tr.revExpr ? (this.evalPlantExpr(tr.revExpr) !== 0) : (tr.revMotorDev ? this.getBit(tr.revMotorDev) : false);
        const stopped = tr.stopExpr ? (this.evalPlantExpr(tr.stopExpr) !== 0) : false;
        const dir = (!stopped && fwd && !rev) ? 1 : ((!stopped && rev && !fwd) ? -1 : 0);
        const speedPx = Math.max(1, Number(tr.speed ?? tr.speedPerSec ?? 65));
        trackInputs.set(tr.id, { dir, speedPx });
      }

      const stopperStates = new Map();
      for (const tr of (tracks || [])) {
        if (!tr || !tr.id) continue;
        const stps = Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []);
        stps.forEach((stp, idx) => {
          if (!stp) return;
          const sKey = `${tr.id}:${stp.id || idx}`;
          const rawCond = stp.when ? (this.evalPlantExpr(stp.when) !== 0) : (stp.dev ? this.getBit(stp.dev) : true);
          const blocked = stp.invert ? !rawCond : rawCond;
          stopperStates.set(sKey, blocked);
        });
      }

      const res = this._joltKernel.step(physDtMs, fs, trackInputs, stopperStates);
      if (res && Array.isArray(res.drops) && res.drops.length > 0) {
        for (const d of res.drops) {
          this.recordFault(
            FAULT_CODES.MECHANICAL_CRASH,
            d.trackId || 'belt',
            `공작물(#${d.item?.packId || d.item?.id || ''}) 3D Jolt 물리 낙하 (y=${Number(d.y || 0).toFixed(2)}m)`,
            { itemId: d.item?.id, dropY: d.y }
          );
        }
      }
    }

    clearFaults() {
      this.plantFaults = [];
    }

    hasFaults() {
      return Array.isArray(this.plantFaults) && this.plantFaults.length > 0;
    }

    _captureIoDelta() {
      const changes = [];
      const curSnap = new Map();

      for (const [dev, val] of this.bits.entries()) {
        const num = val ? 1 : 0;
        curSnap.set(dev, num);
        const prev = this._prevIoSnapshot.has(dev) ? this._prevIoSnapshot.get(dev) : 0;
        if (prev !== num && changes.length < 24) {
          changes.push(`${dev}:${prev}->${num}`);
        }
      }
      for (const [dev, val] of this.words.entries()) {
        const num = Number(val) || 0;
        curSnap.set(dev, num);
        const prev = this._prevIoSnapshot.has(dev) ? this._prevIoSnapshot.get(dev) : 0;
        if (prev !== num && changes.length < 24) {
          changes.push(`${dev}:${prev}->${num}`);
        }
      }
      for (const [dev, prev] of this._prevIoSnapshot.entries()) {
        if (!curSnap.has(dev) && prev !== 0 && changes.length < 24) {
          changes.push(`${dev}:${prev}->0`);
        }
      }

      if (changes.length > 0) {
        const depth = Math.max(15, Number(this.faultPolicy?.ioHistoryDepth) || 20);
        this._ioHistoryRing.push({
          tick: this.scanCount,
          elapsedMs: this.elapsedMs,
          changes
        });
        if (this._ioHistoryRing.length > depth) {
          this._ioHistoryRing.splice(0, this._ioHistoryRing.length - depth);
        }
      }
      this._prevIoSnapshot = curSnap;
    }

    recordFault(code, componentId, message, meta = null) {
      if (!Array.isArray(this.plantFaults)) this.plantFaults = [];
      const maxFaults = Math.max(1, Number(this.faultPolicy?.maxFaults) || 20);
      if (this.plantFaults.length >= maxFaults) return null;

      const normCode = String(code || FAULT_CODES.MECHANICAL_CRASH);
      const normComp = String(componentId || 'plant');
      if (this.plantFaults.some(f => f.code === normCode && f.componentId === normComp && f.tick === this.scanCount)) {
        return null;
      }

      const entry = {
        tick: this.scanCount,
        elapsedMs: this.elapsedMs,
        code: normCode,
        componentId: normComp,
        message: String(message || ''),
        recentIoChanges: this._ioHistoryRing.slice(-15).map(r => ({
          tick: r.tick,
          elapsedMs: r.elapsedMs,
          changes: [...r.changes]
        }))
      };
      if (meta && typeof meta === 'object') entry.meta = meta;
      this.plantFaults.push(entry);
      return entry;
    }

    _checkSafetyDeviceFaults() {
      const safetyList = [];
      if (Array.isArray(this.plantSafetyDevices)) {
        for (const sd of this.plantSafetyDevices) {
          if (sd) safetyList.push(sd);
        }
      }
      if (Array.isArray(this.plantControls)) {
        for (const ctrl of this.plantControls) {
          if (ctrl && String(ctrl.type || '').toLowerCase() === 'estop' && (Array.isArray(ctrl.guardedOutputs) || ctrl.guardedExpr)) {
            safetyList.push({
              id: ctrl.id || `estop_${ctrl.dev || 'ctrl'}`,
              type: 'estop',
              name: ctrl.label || 'E-Stop',
              dev: ctrl.dev,
              guardedOutputs: ctrl.guardedOutputs,
              guardedExpr: ctrl.guardedExpr,
              graceScans: ctrl.graceScans ?? 1,
              latchUntilReset: ctrl.latchUntilReset,
              resetDev: ctrl.resetDev
            });
          }
        }
      }
      if (safetyList.length === 0) return;
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      if (!this.plantState.safetyStates) this.plantState.safetyStates = {};

      for (const sd of safetyList) {
        if (!sd || sd.enabled === false) continue;
        const key = sd.id || sd.dev || 'safety';
        const st = this.plantState.safetyStates[key] || { unsafeScans: 0, latchedTrip: false, prevReset: false };
        this.plantState.safetyStates[key] = st;

        const contactSafe = sd.dev ? this.getBit(sd.dev) : true;
        if (!contactSafe && sd.latchUntilReset) {
          st.latchedTrip = true;
        }
        if (st.latchedTrip && contactSafe && sd.resetDev) {
          const resetNow = this.getBit(sd.resetDev);
          if (resetNow && !st.prevReset) {
            st.latchedTrip = false;
          }
          st.prevReset = resetNow;
        }
        const isSafe = contactSafe && !st.latchedTrip;

        const activeGuarded = [];
        for (const gd of (Array.isArray(sd.guardedOutputs) ? sd.guardedOutputs : [])) {
          if (gd && this.getBit(gd)) activeGuarded.push(gd);
        }
        const exprActive = sd.guardedExpr ? (this.evalPlantExpr(sd.guardedExpr, null) !== 0) : false;
        const hazardActive = activeGuarded.length > 0 || exprActive;

        const grace = Math.max(0, Number(sd.graceScans ?? 1));
        if (!isSafe && hazardActive) {
          st.unsafeScans += 1;
          if (st.unsafeScans > grace) {
            this.recordFault(
              FAULT_CODES.SAFETY_VIOLATION,
              key,
              `${sd.name || key}: 안전 장치(${sd.type || 'safety'}) 차단 상태에서 위험 출력 유지 (${activeGuarded.join(',') || sd.guardedExpr})`,
              { type: sd.type, dev: sd.dev, activeGuarded }
            );
          }
        } else {
          st.unsafeScans = 0;
        }

        if (sd.type === 'safety_door' && sd.lockDev && sd.requireLockWhileRunning !== false) {
          const locked = sd.lockActiveHigh === false ? !this.getBit(sd.lockDev) : this.getBit(sd.lockDev);
          if (!locked && hazardActive) {
            this.recordFault(
              FAULT_CODES.SAFETY_VIOLATION,
              key,
              `${sd.name || key}: 안전문 잠금(${sd.lockDev}) 해제 상태에서 설비 가동`,
              { lockDev: sd.lockDev, activeGuarded }
            );
          }
        }
      }
    }

    checkPlantFaults() {
      if (!this.plantEnabled) return;
      this._checkSafetyDeviceFaults();

      for (const rule of (this.plantRules || [])) {
        if (!rule || rule.enabled === false) continue;
        if ((rule.type === 'cylinder' || rule.type === 'analog_ramp' || rule.type === 'axis') && rule.allowDualCoil !== true) {
          const fwdDev = rule.fwdDev || rule.triggerDev;
          const revDev = rule.revDev || rule.revTriggerDev;
          if (fwdDev && revDev && this.getBit(fwdDev) && this.getBit(revDev)) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              rule.id || 'rule',
              `${rule.name || rule.id || 'Actuator'}: 양방향 코일 동시 ON (${fwdDev} & ${revDev})`,
              { fwdDev, revDev }
            );
          }
        }
        if (rule.type === 'state' && Array.isArray(rule.faults)) {
          const stState = this.plantState?.ruleStates?.[rule.id] || null;
          for (const f of rule.faults) {
            if (!f || !f.expr) continue;
            if (this.evalPlantExpr(f.expr, stState) !== 0) {
              this.recordFault(
                f.code || FAULT_CODES.OVERFLOW,
                rule.id || 'state',
                f.message || `State fault triggered: ${f.expr}`
              );
            }
          }
        }
      }

      if (this.plantProcess && Array.isArray(this.plantProcess.conveyors)) {
        for (const conv of this.plantProcess.conveyors) {
          if (!conv || conv.allowDualCoil === true) continue;
          if (conv.motorDev && conv.revMotorDev && this.getBit(conv.motorDev) && this.getBit(conv.revMotorDev)) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              conv.id || 'conveyor',
              `${conv.name || conv.id}: 정/역 모터 동시 ON (${conv.motorDev} & ${conv.revMotorDev})`,
              { motorDev: conv.motorDev, revMotorDev: conv.revMotorDev }
            );
          }
        }
      }

      if (Array.isArray(this.plantFaultRules)) {
        for (const fr of this.plantFaultRules) {
          if (!fr || fr.enabled === false || !fr.when) continue;
          if (this.evalPlantExpr(fr.when, null) !== 0) {
            this.recordFault(
              fr.code || FAULT_CODES.SAFETY_VIOLATION,
              fr.id || 'fault_rule',
              fr.message || `Fault condition triggered: ${fr.when}`
            );
          }
        }
      }
    }

    _initComplexStations() {
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      this.plantState.complexStationStates = {};
      if (!Array.isArray(this.plantStations)) return;

      for (const [idx, st] of this.plantStations.entries()) {
        if (!st || st.enabled === false) continue;
        const stId = st.id || `station_${idx + 1}`;
        if (st.type === 'machining_center') {
          const doorPos = st.initialOpen ? 1 : 0;
          this.plantState.complexStationStates[stId] = {
            busy: false, done: false, error: false, elapsedMs: 0,
            doorPos, prevStart: false, prevReset: false
          };
          if (this.plantEnabled) {
            if (st.busyDev) this.setBit(st.busyDev, false);
            if (st.doneDev) this.setBit(st.doneDev, false);
            if (st.errorDev) this.setBit(st.errorDev, false);
            if (st.isOpenDev) this.setBit(st.isOpenDev, doorPos > 0.05);
          }
        } else if (st.type === 'stacker_crane') {
          this.plantState.complexStationStates[stId] = { curX: 0, curZ: 0, forkPos: 0, liftPos: 0, prevForkPos: 0, prevLiftPos: 0 };
          if (this.plantEnabled) {
            if (st.movingXDev) this.setBit(st.movingXDev, false);
            if (st.movingZDev) this.setBit(st.movingZDev, false);
            if (st.atLeftDev) this.setBit(st.atLeftDev, false);
            if (st.atMiddleDev) this.setBit(st.atMiddleDev, true);
            if (st.atRightDev) this.setBit(st.atRightDev, false);
            if (st.liftedDev) this.setBit(st.liftedDev, false);
          }
        } else if (st.type === 'pick_and_place') {
          this.plantState.complexStationStates[stId] = { x: 0, y: 0, z: 0, holdingItem: null };
          if (this.plantEnabled) {
            if (st.movingXDev) this.setBit(st.movingXDev, false);
            if (st.movingYDev) this.setBit(st.movingYDev, false);
            if (st.movingZDev) this.setBit(st.movingZDev, false);
            if (st.holdingDev) this.setBit(st.holdingDev, false);
            if (st.itemDetectedDev) this.setBit(st.itemDetectedDev, false);
            if (st.posXWordDev) this._writePlantDev(st.posXWordDev, 0);
            if (st.posYWordDev) this._writePlantDev(st.posYWordDev, 0);
            if (st.posZWordDev) this._writePlantDev(st.posZWordDev, 0);
          }
        } else if (st.type === 'elevator') {
          const initPos = Number(st.initialPos ?? 0) > 0.5 ? 1 : 0;
          this.plantState.complexStationStates[stId] = { pos: initPos, prevPos: initPos };
          if (this.plantEnabled) {
            if (st.atBottomDev) this.setBit(st.atBottomDev, initPos <= 0.05);
            if (st.atTopDev) this.setBit(st.atTopDev, initPos >= 0.95);
            if (st.movingDev) this.setBit(st.movingDev, false);
          }
        } else if (st.type === 'palletizer') {
          this.plantState.complexStationStates[stId] = { clampPos: 0, platePos: 0, elevPos: 0 };
          if (this.plantEnabled) {
            if (st.atClampedDev) this.setBit(st.atClampedDev, false);
            if (st.plateOpenLimitDev) this.setBit(st.plateOpenLimitDev, false);
            if (st.atTopDev) this.setBit(st.atTopDev, false);
            if (st.atBottomDev) this.setBit(st.atBottomDev, true);
          }
        } else if (st.type === 'process_tank') {
          const initLevel = Math.max(0, Math.min(100, Number(st.initialLevel ?? 20)));
          this.plantState.complexStationStates[stId] = { level: initLevel, netRate: 0, dryMs: 0 };
          if (this.plantEnabled) {
            const levelScale = Number(st.levelScale ?? 1) || 1;
            if (st.levelWordDev) this._writePlantDev(st.levelWordDev, Math.round(initLevel * levelScale));
            if (st.flowWordDev) this._writePlantDev(st.flowWordDev, 0);
            if (st.lowLevelDev) this.setBit(st.lowLevelDev, initLevel <= Number(st.lowThreshold ?? 15));
            if (st.highLevelDev) this.setBit(st.highLevelDev, initLevel >= Number(st.highThreshold ?? 85));
          }
        }
      }
    }

    _stepComplexStations(dtMs) {
      if (!Array.isArray(this.plantStations)) return;
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      if (!this.plantState.complexStationStates) this.plantState.complexStationStates = {};

      for (const [idx, st] of this.plantStations.entries()) {
        if (!st || st.enabled === false) continue;
        const stId = st.id || `station_${idx + 1}`;
        let cs = this.plantState.complexStationStates[stId];

        if (st.type === 'machining_center') {
          if (!cs) {
            cs = { busy: false, done: false, error: false, elapsedMs: 0, doorPos: st.initialOpen ? 1 : 0, prevStart: false, prevReset: false };
            this.plantState.complexStationStates[stId] = cs;
          }
          const cycleMs = Math.max(20, Number(st.cycleMs ?? 600));
          const doorMs = Math.max(20, Number(st.doorMs ?? 160));
          const flowItems = this.plantState?.flow?.items || [];
          const at = Number(st.at ?? 0.5);
          const halfW = Math.max(0.02, Number(st.width ?? 0.15) / 2);
          const match = st.trackId
            ? (flowItems.find(it => it && it.trackId === st.trackId && Math.abs(it.u - at) <= halfW) || null)
            : null;
          if (st.partPresentDev) this.setBit(st.partPresentDev, Boolean(match));

          const openCmd = st.openDoorDev ? this.getBit(st.openDoorDev) : false;
          if (cs.busy && openCmd) {
            cs.error = true;
            cs.busy = false;
            this.recordFault(
              FAULT_CODES.SAFETY_VIOLATION,
              stId,
              `${st.name || stId}: 가공 중 안전문 개방 지령(${st.openDoorDev})`,
              { openDoorDev: st.openDoorDev }
            );
          }
          cs.doorPos = openCmd ? Math.min(1, cs.doorPos + dtMs / doorMs) : Math.max(0, cs.doorPos - dtMs / doorMs);
          const isOpen = cs.doorPos > 0.05;

          const resetNow = st.resetDev ? this.getBit(st.resetDev) : false;
          if (resetNow && !cs.prevReset) {
            cs.error = false;
            cs.done = false;
          }
          cs.prevReset = resetNow;

          const stopNow = st.stopDev ? this.getBit(st.stopDev) : false;
          if (stopNow && cs.busy) {
            cs.busy = false;
            cs.elapsedMs = 0;
          }

          const startNow = st.startDev ? this.getBit(st.startDev) : false;
          if (startNow && !cs.prevStart && !cs.busy && !stopNow) {
            if (isOpen) {
              cs.error = true;
              this.recordFault(
                FAULT_CODES.SAFETY_VIOLATION,
                stId,
                `${st.name || stId}: 안전문 열림 상태에서 Start 지령(${st.startDev})`,
                { startDev: st.startDev }
              );
            } else if (!cs.error && (!st.requirePart || match)) {
              cs.busy = true;
              cs.done = false;
              cs.elapsedMs = 0;
            }
          }
          cs.prevStart = startNow;

          if (cs.busy) {
            cs.elapsedMs += dtMs;
            if (cs.elapsedMs >= cycleMs) {
              cs.busy = false;
              cs.done = true;
              cs.elapsedMs = 0;
              if (match) match.state = 'PROCESSED';
            }
          }

          if (st.busyDev) this.setBit(st.busyDev, cs.busy);
          if (st.doneDev) this.setBit(st.doneDev, cs.done);
          if (st.errorDev) this.setBit(st.errorDev, cs.error);
          if (st.isOpenDev) this.setBit(st.isOpenDev, isOpen);
          continue;
        }

        if (st.type === 'stacker_crane') {
          if (!cs) {
            cs = { curX: 0, curZ: 0, forkPos: 0, liftPos: 0, prevForkPos: 0, prevLiftPos: 0 };
            this.plantState.complexStationStates[stId] = cs;
          }
          const cols = Math.max(1, Number(st.cols ?? 6));
          const moveMsPerUnit = Math.max(20, Number(st.moveMsPerUnit ?? 350));
          const forkMs = Math.max(20, Number(st.forkMs ?? 600));
          const liftMs = Math.max(20, Number(st.liftMs ?? 400));

          const fLeft = st.forkLeftDev ? this.getBit(st.forkLeftDev) : false;
          const fRight = st.forkRightDev ? this.getBit(st.forkRightDev) : false;
          const liftCmd = st.liftDev ? this.getBit(st.liftDev) : false;

          if (fLeft && fRight) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              stId,
              `${st.name || stId}: 포크 좌/우 코일 동시 ON (${st.forkLeftDev} & ${st.forkRightDev})`,
              { forkLeftDev: st.forkLeftDev, forkRightDev: st.forkRightDev }
            );
          }

          const prevForkPos = Number(cs.forkPos ?? 0);
          const prevLiftPos = Number(cs.liftPos ?? 0);
          const fStep = dtMs / forkMs;
          if (fLeft && !fRight) cs.forkPos = Math.max(-1, cs.forkPos - fStep);
          else if (fRight && !fLeft) cs.forkPos = Math.min(1, cs.forkPos + fStep);
          else if (!fLeft && !fRight) {
            if (cs.forkPos > 0) cs.forkPos = Math.max(0, cs.forkPos - fStep);
            else if (cs.forkPos < 0) cs.forkPos = Math.min(0, cs.forkPos + fStep);
          }

          const lStep = dtMs / liftMs;
          cs.liftPos = liftCmd ? Math.min(1, cs.liftPos + lStep) : Math.max(0, cs.liftPos - lStep);

          const forkMoved = Math.abs(cs.forkPos - prevForkPos) > 1e-4;
          const liftMoved = Math.abs(cs.liftPos - prevLiftPos) > 1e-4;
          const liftTransitioning = cs.liftPos > 0.05 && cs.liftPos < 0.95;
          if (forkMoved && (liftMoved || liftTransitioning)) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              stId,
              `${st.name || stId}: 포크·승강 동시 동작으로 공작물 낙하 위험 (forkPos=${cs.forkPos.toFixed(2)}, liftPos=${cs.liftPos.toFixed(2)})`,
              { forkPos: cs.forkPos, liftPos: cs.liftPos }
            );
          }
          cs.prevForkPos = cs.forkPos;
          cs.prevLiftPos = cs.liftPos;

          const atLeft = cs.forkPos <= -0.95;
          const atMiddle = Math.abs(cs.forkPos) <= 0.05;
          const atRight = cs.forkPos >= 0.95;
          const lifted = cs.liftPos >= 0.95;

          const targetPos = st.targetPosWordDev ? Math.max(0, Math.trunc(Number(this.getWord(st.targetPosWordDev)) || 0)) : 0;
          const tx = targetPos === 0 ? 0 : (((targetPos - 1) % cols) + 1);
          const tz = targetPos === 0 ? 0 : (Math.floor((targetPos - 1) / cols) + 1);
          const dx = tx - cs.curX;
          const dz = tz - cs.curZ;
          const needMoveX = Math.abs(dx) > 0.01;
          const needMoveZ = Math.abs(dz) > 0.01;

          if (!atMiddle && (needMoveX || needMoveZ)) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              stId,
              `${st.name || stId}: 포크 미복귀(forkPos=${cs.forkPos.toFixed(2)}) 상태에서 X/Z축 이동 충돌`,
              { targetPos, forkPos: cs.forkPos, tx, tz, curX: cs.curX, curZ: cs.curZ }
            );
          } else {
            const stepU = dtMs / moveMsPerUnit;
            if (needMoveX) cs.curX += Math.sign(dx) * Math.min(Math.abs(dx), stepU);
            if (needMoveZ) cs.curZ += Math.sign(dz) * Math.min(Math.abs(dz), stepU);
          }

          if (st.movingXDev) this.setBit(st.movingXDev, Math.abs(tx - cs.curX) > 0.01);
          if (st.movingZDev) this.setBit(st.movingZDev, Math.abs(tz - cs.curZ) > 0.01);
          if (st.atLeftDev) this.setBit(st.atLeftDev, atLeft);
          if (st.atMiddleDev) this.setBit(st.atMiddleDev, atMiddle);
          if (st.atRightDev) this.setBit(st.atRightDev, atRight);
          if (st.liftedDev) this.setBit(st.liftedDev, lifted);
          continue;
        }

        if (st.type === 'pick_and_place') {
          if (!cs) {
            cs = { x: 0, y: 0, z: 0, holdingItem: null };
            this.plantState.complexStationStates[stId] = cs;
          }
          const moveMs = Math.max(20, Number(st.moveMs ?? 200));
          const safeZ = Number(st.safeZThreshold ?? 0.15);
          const axisMax = Math.max(1, Number(st.axisWordMax ?? 1000));
          const step = dtMs / moveMs;

          const tx = st.targetXWordDev
            ? Math.max(0, Math.min(1, Number(this.getWord(st.targetXWordDev)) / axisMax))
            : (st.moveXDev ? (this.getBit(st.moveXDev) ? 1 : 0) : cs.x);
          const ty = st.targetYWordDev
            ? Math.max(0, Math.min(1, Number(this.getWord(st.targetYWordDev)) / axisMax))
            : (st.moveYDev ? (this.getBit(st.moveYDev) ? 1 : 0) : cs.y);
          const tz = st.targetZWordDev
            ? Math.max(0, Math.min(1, Number(this.getWord(st.targetZWordDev)) / axisMax))
            : (st.moveZDev ? (this.getBit(st.moveZDev) ? 1 : 0) : cs.z);

          const needX = Math.abs(tx - cs.x) > 0.01;
          const needY = Math.abs(ty - cs.y) > 0.01;
          const needZ = Math.abs(tz - cs.z) > 0.01;

          if (cs.z > safeZ && (needX || needY)) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              stId,
              `${st.name || stId}: Z축 하강 상태(z=${cs.z.toFixed(2)})에서 X/Y축 이동 충돌`,
              { x: cs.x, y: cs.y, z: cs.z }
            );
          } else {
            if (needX) cs.x += Math.sign(tx - cs.x) * Math.min(Math.abs(tx - cs.x), step);
            if (needY) cs.y += Math.sign(ty - cs.y) * Math.min(Math.abs(ty - cs.y), step);
          }
          if (needZ) cs.z += Math.sign(tz - cs.z) * Math.min(Math.abs(tz - cs.z), step);

          const grab = st.grabDev ? this.getBit(st.grabDev) : false;
          const fs = this.plantState?.flow;
          const flowItems = fs?.items || [];
          const pickTrackId = st.pickTrackId || null;
          const placeTrackId = st.placeTrackId || null;
          const pickPos = Number(st.pickPos ?? 0.5);
          const placePos = Number(st.placePos ?? 0.5);

          const pickCandidate = (pickTrackId && cs.x <= 0.15)
            ? (flowItems.find(it => it && it.trackId === pickTrackId && Math.abs(it.u - pickPos) <= 0.2) || null)
            : null;
          if (st.itemDetectedDev) {
            this.setBit(st.itemDetectedDev, Boolean(pickCandidate || cs.holdingItem));
          }

          if (grab && !cs.holdingItem && cs.z >= 0.9) {
            if (pickCandidate) {
              const pIdx = flowItems.indexOf(pickCandidate);
              if (pIdx >= 0) flowItems.splice(pIdx, 1);
              cs.holdingItem = pickCandidate;
            } else if (!pickTrackId) {
              cs.holdingItem = { id: 0, label: 'Lid', material: 'METAL', state: 'RAW', children: [] };
            }
          } else if (!grab && cs.holdingItem) {
            const releaseMinZ = Number(st.releaseMinZ ?? 0.7);
            let placed = false;
            if (cs.z < releaseMinZ) {
              cs.holdingItem.dropped = true;
              this.recordFault(
                FAULT_CODES.MECHANICAL_CRASH,
                stId,
                `${st.name || stId}: 공중(z=${cs.z.toFixed(2)})에서 그리퍼 해제로 공작물 낙하`,
                { x: cs.x, y: cs.y, z: cs.z }
              );
            } else if (placeTrackId && this.plantFlow?.tracks) {
              const baseItem = flowItems.find(it => it && it.trackId === placeTrackId && Math.abs(it.u - placePos) <= 0.25) || null;
              if (st.assembleOnPlace && baseItem) {
                if (!Array.isArray(baseItem.children)) baseItem.children = [];
                baseItem.children.push(cs.holdingItem);
                baseItem.state = 'PROCESSED';
                placed = true;
              } else {
                const trObj = this.plantFlow.tracks.find(t => t && t.id === placeTrackId);
                if (trObj) {
                  const pt = this._sampleTrackPoint(this._getTrackGeometry(trObj), placePos);
                  cs.holdingItem.trackId = placeTrackId;
                  cs.holdingItem.u = placePos;
                  cs.holdingItem.x = pt.x;
                  cs.holdingItem.y = pt.y;
                  cs.holdingItem.angleDeg = pt.angleDeg;
                  flowItems.push(cs.holdingItem);
                  placed = true;
                }
              }
            } else if (!placeTrackId) {
              placed = true;
            }
            if (placeTrackId && cs.z >= releaseMinZ && !placed) {
              cs.holdingItem.dropped = true;
              this.recordFault(
                FAULT_CODES.MECHANICAL_CRASH,
                stId,
                `${st.name || stId}: 지정 내려놓기 위치 밖 그리퍼 해제로 공작물 낙하`,
                { x: cs.x, y: cs.y, z: cs.z }
              );
            }
            cs.holdingItem = null;
          }

          if (st.movingXDev) this.setBit(st.movingXDev, Math.abs(tx - cs.x) > 0.01);
          if (st.movingYDev) this.setBit(st.movingYDev, Math.abs(ty - cs.y) > 0.01);
          if (st.movingZDev) this.setBit(st.movingZDev, Math.abs(tz - cs.z) > 0.01);
          if (st.posXWordDev) this._writePlantDev(st.posXWordDev, Math.round(cs.x * axisMax));
          if (st.posYWordDev) this._writePlantDev(st.posYWordDev, Math.round(cs.y * axisMax));
          if (st.posZWordDev) this._writePlantDev(st.posZWordDev, Math.round(cs.z * axisMax));
          if (st.holdingDev) this.setBit(st.holdingDev, Boolean(cs.holdingItem));
          continue;
        }

        if (st.type === 'elevator') {
          if (!cs) {
            const initPos = Number(st.initialPos ?? 0) > 0.5 ? 1 : 0;
            cs = { pos: initPos, prevPos: initPos };
            this.plantState.complexStationStates[stId] = cs;
          }
          const moveMs = Math.max(40, Number(st.moveMs ?? 900));
          const upCmd = st.upDev ? this.getBit(st.upDev) : false;
          const downCmd = st.downDev ? this.getBit(st.downDev) : false;
          const slowCmd = st.slowDev ? this.getBit(st.slowDev) : false;
          const rollerFwd = st.rollerFwdDev ? this.getBit(st.rollerFwdDev) : false;
          const rollerRev = st.rollerRevDev ? this.getBit(st.rollerRevDev) : false;

          if (upCmd && downCmd) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              stId,
              `${st.name || stId}: 엘리베이터 상승/하강 코일 동시 ON (${st.upDev} & ${st.downDev})`,
              { upDev: st.upDev, downDev: st.downDev }
            );
          }

          const step = (dtMs / moveMs) * (slowCmd ? 0.5 : 1.0);
          cs.prevPos = cs.pos;
          if (upCmd && !downCmd) cs.pos = Math.min(1, cs.pos + step);
          else if (downCmd && !upCmd) cs.pos = Math.max(0, cs.pos - step);

          const isMoving = cs.pos > 0.05 && cs.pos < 0.95;
          if (isMoving && (rollerFwd || rollerRev)) {
            this.recordFault(
              FAULT_CODES.MECHANICAL_CRASH,
              stId,
              `${st.name || stId}: 엘리베이터 이동 중(pos=${cs.pos.toFixed(2)}) 롤러 이송 구동으로 공작물 낙하`,
              { pos: cs.pos, rollerFwd, rollerRev }
            );
          }
          if (st.atBottomDev) this.setBit(st.atBottomDev, cs.pos <= 0.05);
          if (st.atTopDev) this.setBit(st.atTopDev, cs.pos >= 0.95);
          if (st.movingDev) this.setBit(st.movingDev, isMoving);
          continue;
        }

        if (st.type === 'palletizer') {
          if (!cs) {
            cs = { clampPos: 0, platePos: 0, elevPos: 0 };
            this.plantState.complexStationStates[stId] = cs;
          }
          const strokeMs = Math.max(40, Number(st.strokeMs ?? 500));
          const elevMs = Math.max(40, Number(st.elevMs ?? 800));
          const sStep = dtMs / strokeMs;
          const eStep = dtMs / elevMs;

          const clampCmd = st.clampDev ? this.getBit(st.clampDev) : false;
          const plateOpenCmd = st.plateOpenDev ? this.getBit(st.plateOpenDev) : false;
          const elevUpCmd = st.elevUpDev ? this.getBit(st.elevUpDev) : false;
          const elevDownCmd = st.elevDownDev ? this.getBit(st.elevDownDev) : false;

          if (elevUpCmd && elevDownCmd) {
            this.recordFault(
              FAULT_CODES.SHORT_CIRCUIT,
              stId,
              `${st.name || stId}: 팔레타이저 상승/하강 코일 동시 ON (${st.elevUpDev} & ${st.elevDownDev})`,
              { elevUpDev: st.elevUpDev, elevDownDev: st.elevDownDev }
            );
          }

          cs.clampPos = clampCmd ? Math.min(1, cs.clampPos + sStep) : Math.max(0, cs.clampPos - sStep);
          cs.platePos = plateOpenCmd ? Math.min(1, cs.platePos + sStep) : Math.max(0, cs.platePos - sStep);
          if (elevUpCmd && !elevDownCmd) cs.elevPos = Math.min(1, cs.elevPos + eStep);
          else if (elevDownCmd && !elevUpCmd) cs.elevPos = Math.max(0, cs.elevPos - eStep);

          if (st.atClampedDev) this.setBit(st.atClampedDev, cs.clampPos >= 0.95);
          if (st.plateOpenLimitDev) this.setBit(st.plateOpenLimitDev, cs.platePos >= 0.95);
          if (st.atTopDev) this.setBit(st.atTopDev, cs.elevPos >= 0.95);
          if (st.atBottomDev) this.setBit(st.atBottomDev, cs.elevPos <= 0.05);
          continue;
        }

        if (st.type === 'process_tank') {
          if (!cs) {
            cs = { level: Math.max(0, Math.min(100, Number(st.initialLevel ?? 20))), netRate: 0, dryMs: 0 };
            this.plantState.complexStationStates[stId] = cs;
          }
          const valveMax = Math.max(1, Number(st.valveWordMax ?? 1000));
          const fillFrac = st.fillWordDev
            ? Math.max(0, Math.min(1, Number(this.getWord(st.fillWordDev)) / valveMax))
            : (st.fillDev && this.getBit(st.fillDev) ? 1 : 0);
          const drainFrac = st.drainWordDev
            ? Math.max(0, Math.min(1, Number(this.getWord(st.drainWordDev)) / valveMax))
            : (st.drainDev && this.getBit(st.drainDev) ? 1 : 0);
          const fillRate = Number(st.fillRatePerSec ?? 25);
          const drainRate = Number(st.drainRatePerSec ?? 20);
          const netRate = fillFrac * fillRate - drainFrac * drainRate;
          cs.netRate = netRate;
          cs.level = cs.level + (netRate * dtMs) / 1000;

          const overflowTh = Number(st.overflowThreshold ?? 100);
          if (cs.level > overflowTh) {
            this.recordFault(
              FAULT_CODES.OVERFLOW,
              stId,
              `${st.name || stId}: 탱크 수위 초과 (${cs.level.toFixed(1)}% > ${overflowTh}%)`,
              { level: cs.level, overflowThreshold: overflowTh }
            );
            cs.level = overflowTh;
          }

          if (cs.level <= 0) {
            cs.level = 0;
            const heaterOn = st.heaterDev ? this.getBit(st.heaterDev) : false;
            if (Number(st.dryRunFaultMs) > 0 && (drainFrac > 0 || heaterOn)) {
              cs.dryMs = (cs.dryMs || 0) + dtMs;
              if (cs.dryMs > Number(st.dryRunFaultMs)) {
                this.recordFault(
                  FAULT_CODES.MECHANICAL_CRASH,
                  stId,
                  `${st.name || stId}: 수위 0% 공운전/과열 Fault (${Math.round(cs.dryMs)}ms)`,
                  { level: 0 }
                );
              }
            } else {
              cs.dryMs = 0;
            }
          } else {
            cs.dryMs = 0;
          }

          const levelScale = Number(st.levelScale ?? 1) || 1;
          const flowScale = Number(st.flowScale ?? 1) || 1;
          if (st.levelWordDev) this._writePlantDev(st.levelWordDev, Math.round(cs.level * levelScale));
          if (st.flowWordDev) this._writePlantDev(st.flowWordDev, Math.round(netRate * flowScale));
          if (st.lowLevelDev) this.setBit(st.lowLevelDev, cs.level <= Number(st.lowThreshold ?? 15));
          if (st.highLevelDev) this.setBit(st.highLevelDev, cs.level >= Number(st.highThreshold ?? 85));
        }
      }
    }

    stepPlant(dtMs) {
      if (!this.plantEnabled) return;
      if (!this.plantState) this.plantState = this.createEmptyPlantState();
      const physDtMs = Math.max(0.1, dtMs * (Number(this.plantSpeedScale) || 1.0));
      const ruleMap = new Map();
      const ruleRisingReach = new Set();

      for (const rule of (this.plantRules || [])) {
        if (!rule || rule.enabled === false) continue;
        if (rule.id) ruleMap.set(rule.id, rule);
        const fwd = (rule.fwdDev || rule.triggerDev) ? this.getBit(rule.fwdDev || rule.triggerDev) : false;
        const rev = (rule.revDev || rule.revTriggerDev) ? this.getBit(rule.revDev || rule.revTriggerDev) : false;

        if (rule.type === 'analog_ramp' || rule.type === 'axis') {
          const min = Number(rule.minVal ?? rule.min ?? 0);
          const max = Math.max(min + 1, Number(rule.maxVal ?? rule.max ?? 100));
          const rate = Number(rule.speedPerSec ?? rule.ratePerSec ?? ((max - min) / 2));
          const delta = (Math.max(0.1, rate) * physDtMs) / 1000;
          let val = Number(rule.currentVal ?? rule.initialVal ?? min);

          if (fwd && !rev) val = Math.min(max, val + delta);
          else if (rev && !fwd) val = Math.max(min, val - delta);
          else if (!fwd && !rev && rule.autoDecay) val = Math.max(min, val - delta);

          rule.currentVal = val;
          rule.position = (val - min) / (max - min);
          this.syncAxisSensors(rule);
          continue;
        }

        if (rule.type === 'state') {
          this._stepStateRule(rule, physDtMs);
          continue;
        }

        if (rule.type === 'logic') {
          const compiled = this.compilePlantExpr(rule.expr || '');
          const cond = compiled.error
            ? this.evalPlantConditionExpr(rule.expr || '')
            : this.evalPlantExpr(rule.expr || '0', null) !== 0;
          const needMs = Math.max(0, Number(rule.delayMs) || 0);
          if (cond) {
            rule._onMs = Math.min(needMs + dtMs, (Number(rule._onMs) || 0) + dtMs);
          } else {
            rule._onMs = 0;
          }
          const active = cond && rule._onMs >= needMs;
          const outVal = rule.invert ? !active : active;
          rule.position = outVal ? 1 : 0;
          const outDev = rule.outDev || rule.onSensorDev;
          if (outDev) this.setBit(outDev, outVal);
          continue;
        }

        const delayMs = Math.max(10, Number(rule.delayMs) || 500);
        const step = physDtMs / delayMs;
        let pos = Number(rule.position) || 0;

        if (!rule.stuck) {
          if (rule.type === 'cylinder' && rule.revTriggerDev) {
            if (fwd && !rev) pos = Math.min(1, pos + step);
            else if (rev && !fwd) pos = Math.max(0, pos - step);
          } else {
            if (fwd) pos = Math.min(1, pos + step);
            else pos = Math.max(0, pos - step);
          }
        }

        rule.position = Math.max(0, Math.min(1, pos));
        const movingCmd = (rule.type === 'cylinder' && rule.revTriggerDev)
          ? ((fwd && !rev && rule.position < 0.999) || (rev && !fwd && rule.position > 0.001))
          : (fwd && rule.position < 0.999);
        if (movingCmd) {
          rule._cmdElapsedMs = (Number(rule._cmdElapsedMs) || 0) + dtMs;
        } else {
          rule._cmdElapsedMs = 0;
        }
        if (Number(rule.timeoutMs) > 0 && rule._cmdElapsedMs > Number(rule.timeoutMs)) {
          this.recordFault(
            FAULT_CODES.TIMEOUT,
            rule.id || 'cylinder',
            `${rule.name || rule.id || 'Actuator'}: 실린더 리밋 도달 시간 초과 (${Math.round(rule._cmdElapsedMs)}ms > ${rule.timeoutMs}ms)`,
            { position: rule.position, timeoutMs: rule.timeoutMs }
          );
        }
        const reachedNow = rule.position >= 0.999;
        const prevReached = Boolean(this.plantState.prevRuleReached[rule.id]);
        this.plantState.prevRuleReached[rule.id] = reachedNow;
        if (!prevReached && reachedNow && rule.id) {
          ruleRisingReach.add(rule.id);
        }
        if (rule.offSensorDev) this.setBit(rule.offSensorDev, rule.position <= 0.001);
        if (rule.onSensorDev) this.setBit(rule.onSensorDev, reachedNow);
      }

      if (this.plantFlow) {
        this._stepFlowEngine(physDtMs);
      }
      if (this.plantResponders) {
        this._stepResponders(physDtMs);
      }
      if (this.plantStations) {
        this._stepComplexStations(physDtMs);
      }

      this._checkDeadlockFault(dtMs);

      const proc = this.plantProcess;
      if (!proc) {
        this.checkPlantFaults();
        return;
      }

      // 1. Stations: Magazine & Standalone Processors
      for (const st of (proc.stations || [])) {
        if (!st || st.enabled === false) continue;
        if (st.type === 'magazine') {
          if (!Array.isArray(this.plantState.magazineQueues[st.id])) {
            this.plantState.magazineQueues[st.id] = [];
          }
          const q = this.plantState.magazineQueues[st.id];
          if (st.autoRefill && q.length === 0) {
            const mat = this.plantState.autoRefillNextMat === 'nonmetal' ? 'nonmetal' : 'metal';
            this.plantState.autoRefillNextMat = mat === 'metal' ? 'nonmetal' : 'metal';
            q.push({
              id: this.plantState.nextWpId++,
              material: mat,
              processed: false,
              processMs: 0,
              drillCount: 0,
              pos: 0
            });
          }
          if (st.feedRuleId && ruleRisingReach.has(st.feedRuleId) && q.length > 0) {
            if (st.targetStationId && !this.plantState.stationItems[st.targetStationId]) {
              const wp = q.shift();
              wp.pos = 0;
              this.plantState.stationItems[st.targetStationId] = wp;
            } else if (st.targetConveyorId) {
              const wp = q.shift();
              wp.pos = 0;
              if (!Array.isArray(this.plantState.conveyorItems[st.targetConveyorId])) {
                this.plantState.conveyorItems[st.targetConveyorId] = [];
              }
              this.plantState.conveyorItems[st.targetConveyorId].push(wp);
            }
          }
        } else if (st.type === 'processor') {
          const wp = this.plantState.stationItems[st.id] || null;
          const cyl = st.cylinderRuleId ? ruleMap.get(st.cylinderRuleId) : null;
          const motorOn = st.motorDev ? this.getBit(st.motorDev) : true;
          if (wp && cyl) {
            if (cyl.position >= 0.95) {
              if (motorOn) {
                wp.processMs += dtMs;
                if (!this.plantState.prevProcDown[st.id]) {
                  wp.drillCount += 1;
                  this.plantState.prevProcDown[st.id] = true;
                }
                if (wp.processMs >= (Number(st.requiredMs) || 500) && !wp.processed) {
                  wp.processed = true;
                  this.plantState.processedTotal += 1;
                }
              } else if (st.warnWithoutMotor !== false) {
                this.pushPlantWarning(`가공 경고: 모터(${st.motorDev}) 정지 상태에서 ${st.name || st.id} 하강`);
              }
            } else if (cyl.position <= 0.2) {
              this.plantState.prevProcDown[st.id] = false;
            }
          }
          if (wp && st.transferRuleId && ruleRisingReach.has(st.transferRuleId)) {
            if (st.targetConveyorId) {
              this.plantState.stationItems[st.id] = null;
              wp.pos = 0;
              if (!Array.isArray(this.plantState.conveyorItems[st.targetConveyorId])) {
                this.plantState.conveyorItems[st.targetConveyorId] = [];
              }
              this.plantState.conveyorItems[st.targetConveyorId].push(wp);
            } else if (st.targetStationId && !this.plantState.stationItems[st.targetStationId]) {
              this.plantState.stationItems[st.id] = null;
              wp.pos = 0;
              this.plantState.stationItems[st.targetStationId] = wp;
            }
          }
        }
      }

      // 2. Conveyors: Motion, Belt-Mounted Processors, Ejectors & End Storage
      for (const conv of (proc.conveyors || [])) {
        if (!conv || conv.enabled === false) continue;
        if (!Array.isArray(this.plantState.conveyorItems[conv.id])) {
          this.plantState.conveyorItems[conv.id] = [];
        }
        const items = this.plantState.conveyorItems[conv.id];
        const fwd = conv.motorDev ? this.getBit(conv.motorDev) : false;
        const rev = conv.revMotorDev ? this.getBit(conv.revMotorDev) : false;
        const speed = Math.max(1, Number(conv.speedPerSec) || 35);
        const deltaPos = (speed * physDtMs) / 1000;

        if (fwd && !rev) {
          this.plantState.beltOffsets[conv.id] = ((this.plantState.beltOffsets[conv.id] || 0) + deltaPos) % 100;
          for (const wp of items) wp.pos += deltaPos;
        } else if (rev && !fwd) {
          this.plantState.beltOffsets[conv.id] = ((this.plantState.beltOffsets[conv.id] || 0) - deltaPos + 100) % 100;
          for (const wp of items) wp.pos = Math.max(0, wp.pos - deltaPos);
        }

        // Optional conveyor-mounted processors
        for (const cp of (conv.processors || [])) {
          if (!cp || cp.enabled === false) continue;
          const cyl = cp.cylinderRuleId ? ruleMap.get(cp.cylinderRuleId) : null;
          if (!cyl) continue;
          const motorOn = cp.motorDev ? this.getBit(cp.motorDev) : true;
          const pPos = Number(cp.pos) || 50;
          const halfW = (Number(cp.width) || 18) / 2;
          const targetWp = items.find(w => Math.abs(w.pos - pPos) <= halfW);
          if (targetWp && cyl.position >= 0.95) {
            if (motorOn) {
              targetWp.processMs += dtMs;
              if (!this.plantState.prevProcDown[cp.id]) {
                targetWp.drillCount += 1;
                this.plantState.prevProcDown[cp.id] = true;
              }
              if (targetWp.processMs >= (Number(cp.requiredMs) || 500) && !targetWp.processed) {
                targetWp.processed = true;
                this.plantState.processedTotal += 1;
              }
            } else if (cp.warnWithoutMotor !== false) {
              this.pushPlantWarning(`가공 경고: 모터(${cp.motorDev}) 정지 상태에서 ${cp.name || cp.id} 하강`);
            }
          } else if (cyl.position <= 0.2) {
            this.plantState.prevProcDown[cp.id] = false;
          }
        }

        // Ejectors along conveyor
        const remaining = [];
        for (const wp of items) {
          let ejected = false;
          for (const ej of (conv.ejectors || [])) {
            if (!ej) continue;
            const ejCyl = ej.ruleId ? ruleMap.get(ej.ruleId) : null;
            if (!ejCyl || ejCyl.position < 0.95) continue;
            const halfW = (Number(ej.width) || 24) / 2;
            if (Math.abs(wp.pos - (Number(ej.pos) || 50)) <= halfW) {
              this.plantState.binCounts.ejected += 1;
              const bName = ej.binName || '배출함';
              this.plantState.binCounts.byName[bName] = (this.plantState.binCounts.byName[bName] || 0) + 1;
              ejected = true;
              break;
            }
          }
          if (ejected) continue;
          if (wp.pos >= 100) {
            this.plantState.binCounts.stored += 1;
            const endName = conv.endBinName || '저장박스';
            this.plantState.binCounts.byName[endName] = (this.plantState.binCounts.byName[endName] || 0) + 1;
            continue;
          }
          remaining.push(wp);
        }
        this.plantState.conveyorItems[conv.id] = remaining;
      }

      // 3. Synchronize magazine & conveyor sensors to PLC X bits
      this.syncProcessSensorBits();
      this.checkPlantFaults();
    }

    autoSuggestPlantRules(layers, getLayerIlFn, resolveFn, commentFn = null) {
      const existingTriggers = new Set((this.plantRules || []).map(r => String(r.triggerDev || '').toUpperCase()));
      const suggestions = [];

      // 1. Inspect FB blocks that tie X sensors and Y outputs (e.g. cylinder / actuator FBs)
      for (const layer of (layers || [])) {
        if (layer.execType === 'FB' || layer.execType === 'STANDBY') continue;
        const il = getLayerIlFn ? (getLayerIlFn(layer) || '') : '';
        const lines = il.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const raw = lines[i].trim();
          if (!/^FB\s+/i.test(raw)) continue;
          const instName = raw.replace(/^FB\s+/i, '').trim();
          const xDevs = [];
          const yDevs = [];
          while (i + 1 < lines.length) {
            i++;
            const inner = lines[i].trim();
            if (/^ENDFB\b/i.test(inner)) break;
            const tokens = inner.split(/[\s,()<-]+/).filter(Boolean);
            for (const t of tokens) {
              const resolved = resolveFn ? resolveFn(t) : t;
              const p = parseDeviceToken(resolved);
              if (!p) continue;
              if (p.prefix === 'X' && !xDevs.includes(p.norm)) xDevs.push(p.norm);
              if (p.prefix === 'Y' && !yDevs.includes(p.norm)) yDevs.push(p.norm);
            }
          }
          if (yDevs.length > 0 && xDevs.length >= 2) {
            const trig = yDevs[0];
            if (!existingTriggers.has(trig)) {
              existingTriggers.add(trig);
              suggestions.push({
                id: 'plant_' + Date.now() + '_' + suggestions.length,
                name: instName || `실린더 (${trig})`,
                type: 'cylinder',
                triggerDev: trig,
                revTriggerDev: yDevs[1] || '',
                delayMs: 500,
                offSensorDev: xDevs[0],
                onSensorDev: xDevs[1],
                enabled: true,
                position: 0
              });
            }
          }
        }
      }

      // 2. Fallback: pair discovered Y coils with available X sensors when none found from FB
      if (suggestions.length === 0 && (this.plantRules || []).length === 0) {
        const disc = this.discoverDevices(layers, getLayerIlFn, resolveFn);
        if (disc.outputs.length > 0 && disc.inputs.length >= 2) {
          const trig = disc.outputs[0];
          const offSens = disc.inputs.find(d => {
            const c = commentFn ? String(commentFn(d) || '') : '';
            return /후진|원점|복귀|HOME|BWD|RET/i.test(c);
          }) || disc.inputs[0];
          const onSens = disc.inputs.find(d => {
            if (d === offSens) return false;
            const c = commentFn ? String(commentFn(d) || '') : '';
            return /전진|단|완료|END|FWD|ADV/i.test(c);
          }) || disc.inputs.find(d => d !== offSens) || '';
          if (onSens && !existingTriggers.has(trig)) {
            suggestions.push({
              id: 'plant_' + Date.now() + '_auto',
              name: `${trig} 가상 액추에이터`,
              type: 'cylinder',
              triggerDev: trig,
              revTriggerDev: '',
              delayMs: 500,
              offSensorDev: offSens,
              onSensorDev: onSens,
              enabled: true,
              position: 0
            });
          }
        }
      }

      for (const s of suggestions) {
        this.plantRules.push(s);
      }
      if (suggestions.length > 0) this.resetPlantState();
      return suggestions;
    }

    /* =========================================================================
       Sampling Trace Recorder (GX2 Style)
       ========================================================================= */
    setTraceSignals(list) {
      const seen = new Set();
      const cleaned = [];
      for (const item of (list || [])) {
        const p = parseDeviceToken(item);
        const norm = p ? p.norm : String(item || '').trim().toUpperCase();
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        cleaned.push(norm);
      }
      this.traceSignals = cleaned;
    }

    autoSelectTraceSignals(discovered) {
      const picked = [];
      const addList = (arr, limit) => {
        let count = 0;
        for (const d of (arr || [])) {
          if (count >= limit) break;
          if (!picked.includes(d)) {
            picked.push(d);
            count++;
          }
        }
      };
      addList(discovered.inputs, 4);
      addList(discovered.outputs, 4);
      addList(discovered.relays, 2);
      addList(discovered.timers, 2);
      addList(discovered.counters, 1);
      addList(discovered.words, 2);
      this.setTraceSignals(picked.slice(0, 12));
      return this.traceSignals;
    }

    readSignalForTrace(dev) {
      const p = parseDeviceToken(dev);
      if (!p) return { kind: 'bit', value: 0, bitOn: false };
      if (p.prefix === 'T' || p.prefix === 'ST') {
        const t = this.timers.get(p.norm);
        return { kind: 'tc', value: t ? Math.floor(t.current) : 0, bitOn: Boolean(t && t.contactOn) };
      }
      if (p.prefix === 'C') {
        const c = this.counters.get(p.norm);
        return { kind: 'tc', value: c ? Math.floor(c.current) : 0, bitOn: Boolean(c && c.contactOn) };
      }
      if (WORD_PREFIXES.has(p.prefix)) {
        const w = this.getWord(p.norm);
        return { kind: 'word', value: w, bitOn: w !== 0 };
      }
      const b = this.getBit(p.norm);
      return { kind: 'bit', value: b ? 1 : 0, bitOn: b };
    }

    recordTraceSample() {
      const values = {};
      for (const sig of this.traceSignals) {
        values[sig] = this.readSignalForTrace(sig);
      }
      this.traceBuffer.push({
        scan: this.scanCount,
        atMs: this.elapsedMs,
        values
      });
      if (this.traceBuffer.length > this.traceMaxSamples) {
        this.traceBuffer.shift();
      }
    }

    clearTrace() {
      this.traceBuffer = [];
    }

    getTraceSampleAtIndex(idx) {
      if (!this.traceBuffer || this.traceBuffer.length === 0) return null;
      const safe = Math.max(0, Math.min(this.traceBuffer.length - 1, idx));
      return this.traceBuffer[safe];
    }

    exportTraceCsv() {
      const headers = ['Scan', 'Time(ms)', ...this.traceSignals];
      const rows = [headers.join(',')];
      for (const s of this.traceBuffer) {
        const cols = [s.scan, s.atMs];
        for (const sig of this.traceSignals) {
          const v = s.values[sig];
          if (!v) cols.push('0');
          else if (v.kind === 'tc') cols.push(String(v.value));
          else cols.push(String(v.value));
        }
        rows.push(cols.join(','));
      }
      return rows.join('\r\n') + '\r\n';
    }

    /* =========================================================================
       Conditional Breakpoints
       ========================================================================= */
    readDeviceNumericForCheck(dev, op, expected) {
      const resolved = this.resolveIndexedToken(dev, null);
      const p = parseDeviceToken(resolved);
      if (!p) return 0;
      if (p.prefix === 'T' || p.prefix === 'ST') {
        const t = this.timers.get(p.norm);
        const wantsAnalog = ['>', '>=', '<', '<='].includes(op) || Number(expected) > 1 || Number(expected) < 0;
        if (wantsAnalog) return t ? Math.floor(t.current) : 0;
        return t && t.contactOn ? 1 : 0;
      }
      if (p.prefix === 'C') {
        const c = this.counters.get(p.norm);
        const wantsAnalog = ['>', '>=', '<', '<='].includes(op) || Number(expected) > 1 || Number(expected) < 0;
        if (wantsAnalog) return c ? Math.floor(c.current) : 0;
        return c && c.contactOn ? 1 : 0;
      }
      if (WORD_PREFIXES.has(p.prefix)) {
        return this.getWord(p.norm);
      }
      return this.getBit(p.norm) ? 1 : 0;
    }

    evalCompareOp(actual, op, expected) {
      return compareNumbers(actual, op, expected);
    }

    checkBreakpoints() {
      let triggered = null;
      for (const bp of (this.breakpoints || [])) {
        if (!bp || bp.enabled === false || !bp.dev) continue;
        const actual = this.readDeviceNumericForCheck(bp.dev, bp.op || '==', bp.value);
        const matched = compareNumbers(actual, bp.op || '==', bp.value);
        const prev = Boolean(bp._prevMatched);
        bp._prevMatched = matched;
        if (matched && (bp.edgeOnly === false || !prev)) {
          bp.hitCount = (bp.hitCount || 0) + 1;
          bp._lastActual = actual;
          if (!triggered) triggered = bp;
        }
      }
      if (triggered) this.lastHitBreakpoint = triggered;
      return triggered;
    }

    /* =========================================================================
       Multi-POU Step Loop
       ========================================================================= */
    stepAllPOUs(layers, getLayerIlFn, resolveFn, dtMs = 100) {
      this.scanCount += 1;
      this.elapsedMs += dtMs;
      this.lastDtMs = dtMs;
      this.lastScanRisingDevs.clear();
      this.lastScanFallingDevs.clear();
      const executed = [];

      // Resolve effective PLC & Plant source (supports simultaneous GX + Factory I/O and automatic fallback to internal)
      const mode = this.plantSourceMode || 'auto';
      const fioActive = mode === 'factoryio_modbus' || (mode === 'auto' && Boolean(this.externalLinkStatus?.factoryio));
      const gxActive = mode === 'gx_external' || (mode === 'auto' && Boolean(this.externalLinkStatus?.gx));

      // 0. Step closed-loop virtual plant sensors only when Factory I/O is NOT supplying external sensors
      if (!fioActive) {
        this.stepPlant(dtMs);
      }
      // Always honor manual Force/Override values from I/O Direct Manipulation
      this.applyForcedOverrides();

      // When driven by external GX Works2 / physical PLC, skip internal IL execution so external Y/D drive the plant/FactoryIO
      if (gxActive) {
        if (this.traceEnabled && this.traceSignals.length > 0) {
          this.recordTraceSample();
        }
        this._captureIoDelta();
        this.lastScanLog = [fioActive ? '[EXTERNAL:GX+FIO]' : '[EXTERNAL:GX]'];
        return this.lastScanLog;
      }

      // 1. INITIAL POUs (run once)
      for (const layer of layers) {
        if (layer.execType !== 'INITIAL') continue;
        if (this.initialDone.has(layer.id)) continue;
        this.initialDone.add(layer.id);
        this.executeIL(getLayerIlFn(layer), `POU:${layer.id}`, {
          resolveFn,
          dtMs,
          allLayers: layers,
          getLayerIlFn,
          currentLayer: layer
        });
        executed.push(layer.name);
      }

      // 2. SCAN POUs (run every scan)
      for (const layer of layers) {
        if (layer.execType !== 'SCAN') continue;
        this.executeIL(getLayerIlFn(layer), `POU:${layer.id}`, {
          resolveFn,
          dtMs,
          allLayers: layers,
          getLayerIlFn,
          currentLayer: layer
        });
        executed.push(layer.name);
      }

      // 3. FIXED POUs (run every >=100ms)
      for (const layer of layers) {
        if (layer.execType !== 'FIXED') continue;
        const last = this.fixedLastRun.get(layer.id) || 0;
        if (this.elapsedMs - last >= 100) {
          this.fixedLastRun.set(layer.id, this.elapsedMs);
          this.executeIL(getLayerIlFn(layer), `POU:${layer.id}`, {
            resolveFn,
            dtMs,
            allLayers: layers,
            getLayerIlFn,
            currentLayer: layer
          });
          executed.push(layer.name);
        }
      }

      if (this.traceEnabled && this.traceSignals.length > 0) {
        this.recordTraceSample();
      }

      this._captureIoDelta();
      this.lastScanLog = executed;
      return executed;
    }

    _checkDeadlockFault(dtMs) {
      const limitMs = Math.max(0, Number(this.plantFlow?.deadlockTimeoutMs ?? this.faultPolicy?.deadlockTimeoutMs ?? 0));
      if (!limitMs) return;
      const fs = this.plantState?.flow;
      const items = Array.isArray(fs?.items) ? fs.items : [];
      if (items.length === 0) {
        this._deadlockTracker = { sig: '', stalledMs: 0 };
        return;
      }
      const sig = items.map(it => `${it.id}:${it.trackId}:${Number(it.u || 0).toFixed(3)}`).join('|');
      if (sig === this._deadlockTracker.sig) {
        this._deadlockTracker.stalledMs += dtMs;
        if (this._deadlockTracker.stalledMs >= limitMs) {
          this.recordFault(
            FAULT_CODES.TIMEOUT_DEADLOCK,
            items[0]?.trackId || 'flow',
            `공작물 진행 정체 (${Math.round(this._deadlockTracker.stalledMs)}ms >= ${limitMs}ms)`,
            { itemCount: items.length, firstItemId: items[0]?.id, stalledMs: this._deadlockTracker.stalledMs }
          );
        }
      } else {
        this._deadlockTracker = { sig, stalledMs: 0 };
      }
    }

    getEntitySnapshot() {
      const snap = {};
      const items = Array.isArray(this.plantState?.flow?.items) ? this.plantState.flow.items : [];
      for (const it of items.slice(0, 8)) {
        if (!it) continue;
        snap[`item_${it.id || it.packId}`] = {
          type: it.material || it.label || 'ITEM',
          pos_on: it.trackId ? `${it.trackId}(${Number(it.u || 0).toFixed(2)})` : 'none',
          xyz: it.phys3d
            ? [it.phys3d.x, it.phys3d.y, it.phys3d.z]
            : [
                Number(Number(it.x || 0).toFixed(2)),
                Number(Number(it.y || 0).toFixed(2)),
                Number(Number(it.z || 0).toFixed(2))
              ],
          dropped: Boolean(it.dropped),
          sink: it.sink || it.expectedSink || null
        };
      }
      if (Array.isArray(this.plantRules)) {
        let rCount = 0;
        for (const r of this.plantRules) {
          if (!r || !r.id || rCount >= 6) continue;
          if (Math.abs(Number(r.position) || 0) > 0.001 || r.currentVal !== undefined) {
            snap[`rule_${r.id}`] = {
              pos: Number((Number(r.position) || 0).toFixed(3)),
              ...(r.currentVal !== undefined ? { currentVal: Number((Number(r.currentVal) || 0).toFixed(2)) } : {})
            };
            rCount++;
          }
        }
      }
      return snap;
    }

    buildFeedbackReport(scenarioResult, opts = {}) {
      const res = scenarioResult || {};
      const faults = Array.isArray(res.faults) ? res.faults : [];
      const firstFault = faults[0] || null;
      const failedAssertions = Array.isArray(res.results) ? res.results.filter(r => r && r.passed === false) : [];
      const oracle = res.oracle || null;

      let faultCode = opts.faultCode || (firstFault ? firstFault.code : null);
      if (!faultCode && oracle && oracle.mismatched > 0) faultCode = FAULT_CODES.MISROUTED_ITEM;
      if (!faultCode && failedAssertions.length > 0) faultCode = 'ASSERTION_FAIL';
      if (!faultCode && res.passed === false) faultCode = 'SCENARIO_FAIL';

      let faultDetail = opts.faultDetail || (firstFault ? firstFault.message : '');
      if (!faultDetail && oracle && oracle.wrongSinkItems && oracle.wrongSinkItems.length > 0) {
        const w = oracle.wrongSinkItems[0];
        faultDetail = `공작물(#${w.packId || w.id}) 오분류: 예상=${w.expected}, 실제=${w.actual}`;
      }
      if (!faultDetail && failedAssertions.length > 0) {
        const fa = failedAssertions[0];
        faultDetail = `${fa.label || fa.dev}: 예상 ${fa.op} ${fa.expected}, 실제 ${fa.actual}`;
      }

      const deltaLines = [];
      const firstFailAsrt = failedAssertions[0] || null;
      const ring = (firstFault && Array.isArray(firstFault.recentIoChanges) && firstFault.recentIoChanges.length > 0)
        ? firstFault.recentIoChanges
        : ((firstFailAsrt && Array.isArray(firstFailAsrt._ioSlice) && firstFailAsrt._ioSlice.length > 0)
          ? firstFailAsrt._ioSlice
          : (this._ioHistoryRing || []));
      for (const r of ring.slice(-15)) {
        if (!r || !Array.isArray(r.changes) || r.changes.length === 0) continue;
        const tSec = ((Number(r.elapsedMs) || 0) / 1000).toFixed(2);
        deltaLines.push(`t=${tSec}s: ${r.changes.slice(0, 8).join(', ')}`);
      }

      const suspectedSet = new Set();
      for (const line of deltaLines) {
        const matches = line.match(/\b(?:X|Y|M|T|C|D|ST)[0-9A-F]+\b/gi) || [];
        for (const m of matches) {
          suspectedSet.add(m.toUpperCase());
          if (suspectedSet.size >= 12) break;
        }
        if (suspectedSet.size >= 12) break;
      }
      for (const fa of failedAssertions.slice(0, 4)) {
        if (fa.dev) suspectedSet.add(String(fa.dev).toUpperCase());
      }

      return {
        verdict: res.passed ? 'PASS' : 'FAIL',
        fault_code: res.passed ? null : faultCode,
        fault_time_ms: firstFault ? (firstFault.elapsedMs ?? 0) : (firstFailAsrt?.evaluatedAtMs ?? res.durationMs ?? 0),
        fault_detail: faultDetail || (res.passed ? '정상 통과' : '시나리오 검증 실패'),
        event_timeline: deltaLines.slice(-15),
        entity_snapshot: (!firstFault && firstFailAsrt?._entitySnapshot) ? firstFailAsrt._entitySnapshot : (res.entitySnapshot || this.getEntitySnapshot()),
        diff_constraint: {
          suspected_devices: Array.from(suspectedSet),
          instruction: '전체 래더를 재작성하지 말고, 실패한 rung 및 관련 내부 릴레이(M)·타이머(T)만 부분 수정하시오. 기존 통과 인터록(E-Stop 등)은 유지하시오.'
        }
      };
    }

    /* =========================================================================
       Automated Scenario Sequence Test Runner
       ========================================================================= */
    runScenario(scenario, layers, getLayerIlFn, resolveFn, runOpts = null) {
      const cfg = scenario || {};
      const opts = runOpts || {};
      const dtMs = Math.max(5, Math.min(1000, Number(cfg.dtMs) || 20));
      const events = Array.isArray(cfg.events)
        ? cfg.events.map((e, idx) => ({
            idx,
            atMs: Math.max(0, Number(e.atMs) || 0),
            dev: String(e.dev || '').trim().toUpperCase(),
            value: Number(e.value) || 0,
            action: e.action ? String(e.action).trim().toLowerCase() : '',
            material: e.material ? String(e.material).trim().toLowerCase() : 'metal',
            target: e.target ? String(e.target).trim() : null,
            trackId: e.trackId ? String(e.trackId).trim() : null,
            item: e.item && typeof e.item === 'object' ? e.item : null,
            applied: false
          })).sort((a, b) => a.atMs - b.atMs || a.idx - b.idx)
        : [];

      const assertions = Array.isArray(cfg.assertions)
        ? cfg.assertions.map((a, idx) => ({
            idx,
            atMs: Math.max(0, Number(a.atMs) || 0),
            dev: String(a.dev || '').trim().toUpperCase(),
            op: String(a.op || '==').trim(),
            expected: Number(a.expected) || 0,
            label: a.label || `${a.dev} ${a.op || '=='} ${a.expected}`,
            evaluated: false
          })).sort((a, b) => a.atMs - b.atMs || a.idx - b.idx)
        : [];

      const maxEventMs = events.reduce((m, e) => Math.max(m, e.atMs), 0);
      const maxAssertMs = assertions.reduce((m, a) => Math.max(m, a.atMs), 0);
      const durationMs = Math.max(Number(cfg.durationMs) || 0, maxEventMs + dtMs, maxAssertMs + dtMs, dtMs * 2);
      const maxScans = Math.min(10000, Math.max(1, Math.ceil(durationMs / dtMs)));

      const runner = new PlcSimulatorEngine();
      runner.setJoltModule(this.joltModule || (typeof global !== 'undefined' && global.__JOLT_MODULE__) || null);
      runner.setSeed(opts.seed ?? cfg.seed ?? this.simSeed ?? 1337);
      runner.plantSpeedScale = Number(opts.speedScale ?? cfg.speedScale ?? 1.0) || 1.0;
      runner.plantEnabled = cfg.usePlant !== false;
      const sourceRules = Array.isArray(cfg.plantRules) && cfg.plantRules.length > 0 ? cfg.plantRules : this.plantRules;
      runner.plantRules = sourceRules.map(r => {
        const clone = { ...r, position: 0 };
        delete clone.currentVal;
        return clone;
      });
      const sourceProcess = cfg.plantProcess || this.plantProcess;
      runner.plantProcess = sourceProcess ? JSON.parse(JSON.stringify(sourceProcess)) : null;
      const sourceControls = cfg.plantControls || this.plantControls;
      runner.plantControls = Array.isArray(sourceControls) ? JSON.parse(JSON.stringify(sourceControls)) : null;
      const sourceFlow = cfg.plantFlow || this.plantFlow;
      runner.plantFlow = sourceFlow && typeof sourceFlow === 'object' ? JSON.parse(JSON.stringify(sourceFlow)) : null;
      const sourceResponders = cfg.plantResponders || this.plantResponders;
      runner.plantResponders = Array.isArray(sourceResponders) ? JSON.parse(JSON.stringify(sourceResponders)) : null;
      const sourceFaultRules = Array.isArray(cfg.plantFaultRules) ? cfg.plantFaultRules : this.plantFaultRules;
      runner.plantFaultRules = Array.isArray(sourceFaultRules) ? JSON.parse(JSON.stringify(sourceFaultRules)) : null;
      const sourceSafety = Array.isArray(cfg.plantSafetyDevices) ? cfg.plantSafetyDevices : this.plantSafetyDevices;
      runner.plantSafetyDevices = Array.isArray(sourceSafety) ? JSON.parse(JSON.stringify(sourceSafety)) : null;
      const sourceStations = Array.isArray(cfg.plantStations) ? cfg.plantStations : this.plantStations;
      runner.plantStations = Array.isArray(sourceStations) ? JSON.parse(JSON.stringify(sourceStations)) : null;
      runner.faultPolicy = { ...this.faultPolicy, ...(cfg.faultPolicy || {}) };
      if (opts.deadlockTimeoutMs != null) {
        runner.faultPolicy.deadlockTimeoutMs = Number(opts.deadlockTimeoutMs) || 0;
      }
      runner.resetPlantState();

      const traceSet = new Set(this.traceSignals || []);
      for (const e of events) {
        const p = parseDeviceToken(e.dev);
        if (p) traceSet.add(p.norm);
      }
      for (const a of assertions) {
        const p = parseDeviceToken(a.dev);
        if (p) traceSet.add(p.norm);
      }
      for (const r of runner.plantRules) {
        for (const d of [r.triggerDev, r.revTriggerDev, r.offSensorDev, r.onSensorDev, r.wordDev]) {
          const p = parseDeviceToken(d);
          if (p) traceSet.add(p.norm);
        }
      }
      if (runner.plantProcess) {
        for (const st of (runner.plantProcess.stations || [])) {
          for (const d of [st.sensorDev, st.motorDev]) {
            const p = parseDeviceToken(d);
            if (p) traceSet.add(p.norm);
          }
        }
        for (const conv of (runner.plantProcess.conveyors || [])) {
          for (const d of [conv.motorDev, conv.revMotorDev]) {
            const p = parseDeviceToken(d);
            if (p) traceSet.add(p.norm);
          }
          for (const s of (conv.sensors || [])) {
            const p = parseDeviceToken(s.dev);
            if (p) traceSet.add(p.norm);
          }
        }
        for (const lp of (runner.plantProcess.lamps || [])) {
          const p = parseDeviceToken(lp.dev);
          if (p) traceSet.add(p.norm);
        }
      }
      if (runner.plantFlow) {
        for (const tr of (runner.plantFlow.tracks || [])) {
          if (!tr) continue;
          for (const d of [tr.motorDev, tr.revMotorDev, tr.speedWordDev, tr.turnDev, tr.turn90Dev, tr.turn0Dev, tr.at0Dev, tr.at90Dev, tr.weightWordDev, tr.liftDev, tr.chainLeftDev, tr.leftDev, tr.chainRightDev, tr.rightDev, tr.atUpDev, tr.atDownDev]) {
            const p = parseDeviceToken(d);
            if (p) traceSet.add(p.norm);
          }
          for (const s of (tr.sensors || [])) {
            for (const d of [s?.dev, s?.presentDev, s?.wordDev, ...(Array.isArray(s?.bitDevs) ? s.bitDevs : [])]) {
              const p = parseDeviceToken(d);
              if (p) traceSet.add(p.norm);
            }
          }
          for (const st of (tr.stations || [])) {
            for (const d of [st?.dev, st?.presentDev, st?.wordDev, st?.weightWordDev, st?.readWordDev, st?.addrWordDev, st?.writeTriggerDev, st?.writeDataDev, st?.writeDoneDev, st?.errorDev, ...(Array.isArray(st?.bitDevs) ? st.bitDevs : [])]) {
              const p = parseDeviceToken(d);
              if (p) traceSet.add(p.norm);
            }
          }
        }
        for (const sd of (runner.plantSafetyDevices || [])) {
          if (!sd) continue;
          for (const d of [sd.dev, sd.lockDev, sd.resetDev, ...(Array.isArray(sd.guardedOutputs) ? sd.guardedOutputs : [])]) {
            const p = parseDeviceToken(d);
            if (p) traceSet.add(p.norm);
          }
        }
        for (const mv of (runner.plantFlow.movers || [])) {
          if (!mv) continue;
          for (const d of [mv.targetSlotDev, mv.arrivedDev, mv.holdingDev, mv.busyDev, mv.atSlotDev]) {
            const p = parseDeviceToken(d);
            if (p) traceSet.add(p.norm);
          }
        }
        for (const em of (runner.plantFlow.emitters || [])) {
          const p = parseDeviceToken(em?.triggerDev);
          if (p) traceSet.add(p.norm);
        }
      }
      for (const st of (runner.plantStations || [])) {
        if (!st) continue;
        for (const d of [
          st.startDev, st.stopDev, st.resetDev, st.openDoorDev, st.busyDev, st.doneDev, st.errorDev, st.isOpenDev, st.partPresentDev,
          st.targetPosWordDev, st.forkLeftDev, st.forkRightDev, st.liftDev, st.movingXDev, st.movingYDev, st.movingZDev,
          st.atLeftDev, st.atMiddleDev, st.atRightDev, st.liftedDev, st.moveXDev, st.moveYDev, st.moveZDev,
          st.targetXWordDev, st.targetYWordDev, st.targetZWordDev, st.grabDev, st.itemDetectedDev, st.holdingDev,
          st.fillDev, st.fillWordDev, st.drainDev, st.drainWordDev, st.heaterDev, st.levelWordDev, st.flowWordDev, st.lowLevelDev, st.highLevelDev
        ]) {
          const p = parseDeviceToken(d);
          if (p) traceSet.add(p.norm);
        }
      }
      if (traceSet.size === 0) {
        const disc = runner.discoverDevices(layers, getLayerIlFn, resolveFn);
        runner.autoSelectTraceSignals(disc);
      } else {
        runner.setTraceSignals(Array.from(traceSet).slice(0, 14));
      }

      const applyEvent = (ev) => {
        if (ev.action === 'spawn_flow' || (ev.action === 'spawn' && runner.plantFlow && !runner.plantProcess)) {
          runner.spawnFlowItem({ trackId: ev.trackId || ev.target || null, ...(ev.item || {}) });
          return;
        }
        if (ev.action === 'clear_flow') {
          runner.clearFlowItems();
          return;
        }
        if (ev.action === 'spawn') {
          runner.spawnWorkpiece(ev.material || 'metal', ev.target || null);
          return;
        }
        if (ev.action === 'clear_workpieces') {
          runner.clearWorkpieces();
          return;
        }
        if (!ev.dev) return;
        const p = parseDeviceToken(ev.dev);
        if (!p) return;
        if (WORD_PREFIXES.has(p.prefix)) runner.setWord(p.norm, ev.value);
        else runner.setBit(p.norm, Boolean(ev.value));
      };

      const results = [];
      const evalAssertion = (asrt) => {
        const actual = runner.readDeviceNumericForCheck(asrt.dev, asrt.op, asrt.expected);
        const ok = compareNumbers(actual, asrt.op, asrt.expected);
        const item = {
          atMs: asrt.atMs,
          evaluatedAtMs: runner.elapsedMs,
          dev: asrt.dev,
          op: asrt.op,
          expected: asrt.expected,
          actual,
          label: asrt.label,
          passed: ok
        };
        if (!ok) {
          item._ioSlice = runner._ioHistoryRing.slice(-15).map(r => ({
            tick: r.tick,
            elapsedMs: r.elapsedMs,
            changes: [...r.changes]
          }));
          item._entitySnapshot = runner.getEntitySnapshot();
        }
        results.push(item);
      };

      let abortedByFault = false;
      for (let s = 0; s < maxScans; s++) {
        const scanStartMs = runner.elapsedMs;
        for (const ev of events) {
          if (!ev.applied && ev.atMs <= scanStartMs) {
            applyEvent(ev);
            ev.applied = true;
          }
        }
        runner.stepAllPOUs(layers, getLayerIlFn, resolveFn, dtMs);
        if (runner.faultPolicy.stopOnFault !== false && runner.hasFaults()) {
          abortedByFault = true;
          break;
        }
        for (const asrt of assertions) {
          if (!asrt.evaluated && asrt.atMs <= runner.elapsedMs) {
            evalAssertion(asrt);
            asrt.evaluated = true;
          }
        }
      }

      if (!abortedByFault) {
        for (const asrt of assertions) {
          if (!asrt.evaluated) {
            evalAssertion(asrt);
            asrt.evaluated = true;
          }
        }
      }

      const passCount = results.filter(r => r.passed).length;
      const failCount = results.length - passCount;
      const faults = [...runner.plantFaults];
      const oracle = runner.getOracleReport();
      const hasOracle = oracle.totalExpected > 0 || Boolean(cfg.requireOraclePass);
      const oracleOk = !hasOracle || (cfg.enforceOracle === false ? true : oracle.passed);
      const out = {
        name: cfg.name || '자동 시나리오 테스트',
        passed: failCount === 0 && faults.length === 0 && oracleOk && (results.length > 0 || Boolean(cfg.allowZeroAssertions) || hasOracle),
        passCount,
        failCount,
        faultCount: faults.length,
        abortedByFault,
        faults,
        dtMs,
        seed: runner.simSeed,
        speedScale: runner.plantSpeedScale,
        totalScans: runner.scanCount,
        durationMs: runner.elapsedMs,
        results,
        entitySnapshot: runner.getEntitySnapshot(),
        traceSignals: [...runner.traceSignals],
        traceBuffer: runner.traceBuffer
      };
      if (hasOracle) out.oracle = oracle;
      out.feedback = runner.buildFeedbackReport(out);
      runner._disposeJolt();
      return out;
    }

    /* =========================================================================
       Grid Power Flow Solver (Live Ladder Rail-to-Coil Propagation)
       ========================================================================= */
    computeGridPowerFlow(gridRows, resolveFn = (x) => x, getSpanFn = null) {
      const rows = Array.isArray(gridRows) ? gridRows : [];
      const rowCount = rows.length;
      const COLS = 12;
      if (rowCount === 0) return [];

      const nodePower = Array.from({ length: rowCount }, () => new Array(COLS + 1).fill(false));
      const kLinkPower = new Map();
      const kCellKeyMap = new Map();
      const openQueues = new Map();
      let seqCounter = 0;

      // Map each K_OUT / K_IN cell to a unique pair key even when all labels read 'K0'
      for (let r = 0; r < rowCount; r++) {
        const row = rows[r];
        if (!row) continue;
        for (let c = 0; c < COLS; c++) {
          const cell = row[c];
          if (!cell) continue;
          if (cell.type === 'K_OUT') {
            const label = String(cell.kLabel || cell.dev || 'K0').replace(/[><\s]/g, '').toUpperCase();
            const key = cell.kPairId !== undefined
              ? `pair:${cell.kPairId}`
              : `seq:${label}:${seqCounter++}`;
            kCellKeyMap.set(`${r},${c}`, key);
            if (cell.kPairId === undefined) {
              if (!openQueues.has(label)) openQueues.set(label, []);
              openQueues.get(label).push(key);
            }
          } else if (cell.type === 'K_IN') {
            const label = String(cell.kLabel || cell.dev || 'K0').replace(/[><\s]/g, '').toUpperCase();
            let key;
            if (cell.kPairId !== undefined) {
              key = `pair:${cell.kPairId}`;
            } else {
              const q = openQueues.get(label);
              key = (q && q.length > 0) ? q.shift() : `label:${label}`;
            }
            kCellKeyMap.set(`${r},${c}`, key);
          }
        }
      }

      const pfGrid = Array.from({ length: rowCount }, () =>
        Array.from({ length: COLS }, () => ({
          inOn: false,
          outOn: false,
          active: false,
          devOn: false,
          vDownOn: false,
          vUpOn: false,
          mcInactive: false
        }))
      );

      const rowMcInactive = new Array(rowCount).fill(false);

      const getRowBoxCmd = (row) => {
        if (!row) return null;
        for (let c = COLS - 1; c >= 0; c--) {
          if (row[c] && row[c].type === 'BOX' && row[c].dev) {
            return String(row[c].dev).trim().split(/\s+/);
          }
        }
        return null;
      };

      const initRailPower = (passIdx = 0) => {
        const mcRowStack = [];
        for (let r = 0; r < rowCount; r++) {
          nodePower[r].fill(false);
          const row = rows[r];
          if (!row) continue;

          const boxParts = getRowBoxCmd(row);
          const boxOp = boxParts ? boxParts[0].toUpperCase() : '';
          if (boxOp === 'MCR') {
            const nest = (boxParts[1] && /^N\d+$/i.test(boxParts[1])) ? (parseInt(boxParts[1].slice(1), 10) || 0) : 0;
            while (mcRowStack.length > 0 && mcRowStack[mcRowStack.length - 1].nest >= nest) {
              mcRowStack.pop();
            }
          } else if (boxOp === 'FEND') {
            mcRowStack.length = 0;
          }

          const mcOff = mcRowStack.some(x => !x.active);
          rowMcInactive[r] = mcOff;

          const firstCell = row[0];
          if (firstCell && firstCell.type === 'K_IN') {
            const kId = kCellKeyMap.get(`${r},0`) || 'label:K0';
            nodePower[r][0] = mcOff ? false : Boolean(kLinkPower.get(kId));
          } else {
            const hasAny = row.some(cell => cell && (cell.type !== 'EMPTY' || cell.vDown || cell.vUp));
            if (hasAny) nodePower[r][0] = !mcOff;
          }

          if (boxOp === 'MC') {
            const nest = (boxParts[1] && /^N\d+$/i.test(boxParts[1])) ? (parseInt(boxParts[1].slice(1), 10) || 0) : 0;
            const bitDev = (boxParts[1] && /^N\d+$/i.test(boxParts[1])) ? (boxParts[2] || '') : (boxParts[1] || '');
            let mcActive;
            if (passIdx === 0) {
              mcActive = !mcOff && (bitDev ? this.getBit(resolveFn(bitDev)) : true);
            } else {
              mcActive = !mcOff && Boolean(pfGrid[r][11].inOn);
            }
            while (mcRowStack.length > 0 && mcRowStack[mcRowStack.length - 1].nest >= nest) {
              mcRowStack.pop();
            }
            mcRowStack.push({ nest, active: mcActive });
          }
        }
      };
      initRailPower(0);

      const propagateVerticalAtCol = (col) => {
        if (col < 0 || col >= COLS) return;
        let r = 0;
        while (r < rowCount) {
          let end = r;
          let segmentActive = nodePower[r][col];
          while (end + 1 < rowCount) {
            const curCell = rows[end] && rows[end][col];
            const nextCell = rows[end + 1] && rows[end + 1][col];
            const linked = (curCell && curCell.vDown) || (nextCell && nextCell.vUp);
            if (!linked) break;
            end++;
            if (nodePower[end][col]) segmentActive = true;
          }
          if (end > r && segmentActive) {
            for (let k = r; k <= end; k++) nodePower[k][col] = true;
          }
          r = end + 1;
        }
      };

      const getRightBoxStart = (row) => {
        if (!row || !row[11] || row[11].type !== 'BOX') return -1;
        const parts = String(row[11].dev || '').trim().split(/\s+/).filter(Boolean);
        const op = (parts[0] || '').toUpperCase();
        let idealSpan = parts.length <= 1 ? 2 : Math.min(6, Math.max(2, parts.length));
        if (op === 'OUT' && parts.length === 2) idealSpan = 1;
        const idealStart = Math.max(0, 12 - idealSpan);
        let startCol = 11;
        for (let k = 10; k >= idealStart; k--) {
          if (row[k] && row[k].type !== 'EMPTY' && row[k].type !== 'WIRE') break;
          startCol = k;
        }
        return startCol;
      };

      const evaluateCell = (r, c, span, sourceCol = c) => {
        const cell = rows[r] && rows[r][sourceCol];
        if (!cell) return;
        const inOn = nodePower[r][c];
        let outOn = false;
        let devOn = false;
        let active = false;

        switch (cell.type) {
          case 'EMPTY':
            outOn = false;
            break;
          case 'WIRE':
          case 'PTR':
            outOn = inOn;
            active = inOn;
            devOn = inOn;
            break;
          case 'K_OUT': {
            const kId = kCellKeyMap.get(`${r},${c}`) || 'label:K0';
            kLinkPower.set(kId, inOn);
            outOn = inOn;
            active = inOn;
            devOn = inOn;
            break;
          }
          case 'K_IN': {
            const kId = kCellKeyMap.get(`${r},${c}`) || 'label:K0';
            const linkedOn = kLinkPower.has(kId) ? Boolean(kLinkPower.get(kId)) : inOn;
            nodePower[r][c] = linkedOn;
            outOn = linkedOn;
            active = linkedOn;
            devOn = linkedOn;
            break;
          }
          case 'NO': {
            const raw = this.resolveIndexedToken(resolveFn(cell.dev || ''), null);
            devOn = this.getBit(raw);
            outOn = inOn && devOn;
            active = outOn;
            break;
          }
          case 'NC': {
            const raw = this.resolveIndexedToken(resolveFn(cell.dev || ''), null);
            devOn = !this.getBit(raw);
            outOn = inOn && devOn;
            active = outOn;
            break;
          }
          case 'LDP': {
            const raw = this.resolveIndexedToken(resolveFn(cell.dev || ''), null);
            const p = parseDeviceToken(raw);
            devOn = p ? (this.lastScanRisingDevs.has(p.norm) || (this.scanCount === 0 && this.getBit(raw))) : false;
            outOn = inOn && devOn;
            active = outOn;
            break;
          }
          case 'LDF': {
            const raw = this.resolveIndexedToken(resolveFn(cell.dev || ''), null);
            const p = parseDeviceToken(raw);
            devOn = p ? this.lastScanFallingDevs.has(p.norm) : false;
            outOn = inOn && devOn;
            active = outOn;
            break;
          }
          case 'INV':
            devOn = !inOn;
            outOn = !inOn;
            active = outOn;
            break;
          case 'MEP':
          case 'MEF':
            devOn = inOn;
            outOn = inOn;
            active = outOn;
            break;
          case 'CMP': {
            const tokens = normalizeCompareLine(cell.dev || '').split(/\s+/).filter(Boolean);
            const rawOp = (tokens[0] || '=').toUpperCase().replace(/^(LD|AND|OR)/, '');
            const is32 = rawOp.startsWith('D');
            const cmpOp = is32 ? rawOp.slice(1) : rawOp;
            const a1 = resolveFn(tokens[1] || 'D0');
            const a2 = resolveFn(tokens[2] || 'K0');
            devOn = this.evalCompare(cmpOp, a1, a2, is32, null);
            outOn = inOn && devOn;
            active = outOn;
            break;
          }
          case 'COIL': {
            const clean = String(cell.dev || '').replace(/^OUT\s+/i, '').trim().split(/\s+/)[0];
            const resolved = this.resolveIndexedToken(resolveFn(clean), null);
            const p = parseDeviceToken(resolved);
            let coilLit = false;
            if (p && (p.prefix === 'T' || p.prefix === 'ST')) {
              coilLit = Boolean(this.timers.get(p.norm)?.coilOn);
            } else if (p && p.prefix === 'C') {
              coilLit = Boolean(this.counters.get(p.norm)?.contactOn);
            } else if (p) {
              coilLit = this.getBit(p.norm);
            }
            devOn = coilLit;
            active = inOn || coilLit;
            outOn = inOn;
            break;
          }
          case 'BOX':
            devOn = inOn;
            active = inOn;
            outOn = inOn;
            break;
          case 'FB': {
            const inst = cell.fbData && cell.fbData.instanceName;
            const fbMem = inst ? this.fbScopes.get(inst) : null;
            const pinIdx = (cell.fbData && cell.fbData.pinIndex) || 0;
            const outPin = cell.fbData && cell.fbData.outputs && cell.fbData.outputs[pinIdx];
            let fbOutOn = false;
            if (fbMem && outPin) {
              const pName = String(outPin.pin || '').split(':')[0].toUpperCase();
              fbOutOn = fbMem.outPinValues.has(pName) ? Boolean(fbMem.outPinValues.get(pName)) : Boolean(fbMem.bits.get(pName));
            }
            devOn = fbOutOn || inOn;
            active = inOn || fbOutOn;
            outOn = fbOutOn || inOn;
            break;
          }
        }

        const endCol = Math.min(COLS, c + Math.max(1, span));
        if (outOn) {
          nodePower[r][endCol] = true;
        }
        for (let k = c; k < endCol; k++) {
          pfGrid[r][k].inOn = inOn;
          pfGrid[r][k].outOn = outOn;
          pfGrid[r][k].active = active;
          pfGrid[r][k].devOn = devOn;
        }
      };

      // Three sweeps allow vertical branches, MC nest rails, and K0> / >K0 continuations to settle cleanly
      for (let pass = 0; pass < 3; pass++) {
        if (pass > 0) initRailPower(pass);
        const skipUntil = new Array(rowCount).fill(0);
        for (let c = 0; c < COLS; c++) {
          propagateVerticalAtCol(c);
          for (let r = 0; r < rowCount; r++) {
            if (c < skipUntil[r]) continue;
            const row = rows[r];
            if (!row || !row[c]) continue;
            const rbStart = getRightBoxStart(row);
            if (rbStart !== -1 && c === rbStart && rbStart < 11) {
              const span = 12 - rbStart;
              skipUntil[r] = 12;
              evaluateCell(r, rbStart, span, 11);
              continue;
            }
            const cellType = row[c].type;
            const span = (cellType === 'CMP' || cellType === 'FB' || (cellType === 'BOX' && c < 11))
              ? (getSpanFn ? (getSpanFn(row, c) || 1) : 1)
              : 1;
            if (span > 1) skipUntil[r] = c + span;
            evaluateCell(r, c, span);
          }
        }
      }

      for (let c = 0; c < COLS; c++) {
        propagateVerticalAtCol(c);
        for (let r = 0; r < rowCount; r++) {
          const cell = rows[r] && rows[r][c];
          pfGrid[r][c].mcInactive = Boolean(rowMcInactive[r]);
          if (!cell) continue;
          const colBusOn = nodePower[r][c];
          if (cell.vDown) {
            const downOn = colBusOn || (r + 1 < rowCount && nodePower[r + 1][c]);
            pfGrid[r][c].vDownOn = Boolean(downOn);
          }
          if (cell.vUp) {
            const upOn = colBusOn || (r > 0 && nodePower[r - 1][c]);
            pfGrid[r][c].vUpOn = Boolean(upOn);
          }
        }
      }

      return pfGrid;
    }

    discoverDevices(layers, getLayerIlFn, resolveFn) {
      const inputs = new Set();
      const outputs = new Set();
      const relays = new Set();
      const words = new Set();
      const timers = new Set();
      const counters = new Set();

      const registerDev = (tok, contextHint = '', layerObj = null) => {
        const resolved = (layerObj && layerObj.execType === 'FB')
          ? tok
          : (resolveFn ? resolveFn(tok, layerObj) : tok);
        const idxMatch = String(resolved || '').trim().toUpperCase().match(/^(K[1-8])?(SM|SD|SB|SW|STN|ST|ZR|TN|CN|X|Y|M|D|B|W|T|C|L|F|R)([0-9A-F]+)(Z\d+|V\d+)$/);
        if (idxMatch) {
          registerDev((idxMatch[1] || '') + idxMatch[2] + idxMatch[3], contextHint, layerObj);
          registerDev(idxMatch[4], contextHint, layerObj);
          return;
        }
        const db = parseDigitBitDevice(resolved);
        if (db) {
          for (let k = 0; k < Math.min(4, db.bitsCount); k++) {
            registerDev(formatDeviceName(db.prefix, db.index + k), contextHint, layerObj);
          }
          return;
        }
        const p = parseDeviceToken(resolved);
        if (!p) return;
        if (p.prefix === 'X' || p.prefix === 'S_I') inputs.add(p.norm);
        else if (p.prefix === 'Y' || p.prefix === 'S_Q') outputs.add(p.norm);
        else if (p.prefix === 'M' || p.prefix === 'L' || p.prefix === 'F' || p.prefix === 'S_M') relays.add(p.norm);
        else if (p.prefix === 'T' || p.prefix === 'ST') timers.add(p.norm);
        else if (p.prefix === 'C') counters.add(p.norm);
        else if (WORD_PREFIXES.has(p.prefix) && p.prefix !== 'SD' && p.prefix !== 'SW' && p.prefix !== 'TN' && p.prefix !== 'CN' && p.prefix !== 'STN') {
          words.add(p.norm);
        }
        if (contextHint === 'BKRST' && p.prefix === 'M') relays.add(p.norm);
      };

      for (const layer of (layers || [])) {
        const il = getLayerIlFn(layer) || '';
        for (const rawLine of il.split('\n')) {
          let line = rawLine.trim();
          if (!line || /^(;\*|\/\/|;)/.test(line) || (/^\*/.test(line) && !/^\*P?\s+\S+/i.test(line))) continue;
          const semi = line.indexOf(';');
          if (semi >= 0) line = line.slice(0, semi).trim();
          line = line.replace(/@\d+,\d+(?:\|[UD]+)?/gi, '').trim();
          line = line.replace(/^\[|\]$/g, '').trim();
          line = line.replace(/^P\d+:?\s*/i, '').trim();
          line = normalizeCompareLine(line);
          const tokens = line.split(/[\s,()<-]+/).filter(Boolean);
          const hint = (tokens[0] || '').toUpperCase();
          for (let k = 1; k < tokens.length; k++) {
            registerDev(tokens[k], hint, layer);
          }
        }
      }

      const sortDevs = (set) => Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      return {
        inputs: sortDevs(inputs),
        outputs: sortDevs(outputs),
        relays: sortDevs(relays),
        words: sortDevs(words),
        timers: sortDevs(timers),
        counters: sortDevs(counters)
      };
    }

    pruneStaleDevices(layers, getLayerIlFn, resolveFn, extraKeep = null) {
      const disc = this.discoverDevices(layers, getLayerIlFn, resolveFn);
      const keep = new Set([
        ...disc.inputs,
        ...disc.outputs,
        ...disc.relays,
        ...disc.words,
        ...disc.timers,
        ...disc.counters
      ]);
      if (extraKeep) {
        for (const k of extraKeep) {
          const p = parseDeviceToken(k);
          if (p) keep.add(p.norm);
        }
      }
      if (Array.isArray(this.plantControls)) {
        for (const ctrl of this.plantControls) {
          if (!ctrl) continue;
          if (ctrl.dev) {
            const p = parseDeviceToken(ctrl.dev);
            if (p) keep.add(p.norm);
          }
          for (const w of this._normalizeWritesList(ctrl.writes)) {
            if (w && w.dev) {
              const pw = parseDeviceToken(w.dev);
              if (pw) keep.add(pw.norm);
            }
          }
        }
      }
      for (const k of Array.from(this.bits.keys())) {
        if (!keep.has(k)) this.bits.delete(k);
      }
      for (const k of Array.from(this.words.keys())) {
        if (!keep.has(k)) this.words.delete(k);
      }
      for (const k of Array.from(this.timers.keys())) {
        if (!keep.has(k)) this.timers.delete(k);
      }
      for (const k of Array.from(this.counters.keys())) {
        if (!keep.has(k)) this.counters.delete(k);
      }
      return disc;
    }
  }

  global.PlcSimulatorEngine = PlcSimulatorEngine;
  global.PlcSimParseDevice = parseDeviceToken;
  global.PlcSimParseDigitBitDevice = parseDigitBitDevice;
  global.PlcSimFaultCodes = FAULT_CODES;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PlcSimulatorEngine,
      parseDeviceToken,
      parseDigitBitDevice,
      formatDeviceName,
      FAULT_CODES
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
