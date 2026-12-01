#!/usr/bin/env node
/**
 * GX-Bridge Studio: Headless Multi-POU Project Linter & Simulator Verifier
 * - Validates project.json + pou/*.il + sim/plant.json + sim/scenario.json
 * - Executes multi-POU logic using plc_simulator.js (INITIAL -> SCAN -> FIXED + FB)
 * - Exit code: 0 if passed, 1 if lint errors or scenario failures exist
 */
'use strict';

const fs = require('fs');
const path = require('path');

function loadSimulatorEngine() {
  const candidates = [
    path.resolve(__dirname, '..', 'plc_simulator.js'),
    path.resolve(process.cwd(), 'plc_simulator.js')
  ];
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return require(cand);
    }
  }
  throw new Error('plc_simulator.js not found near verify_project.js');
}

const { PlcSimulatorEngine, parseDeviceToken } = loadSimulatorEngine();

const OUTPUT_OP_SET = new Set([
  'OUT', 'OUTH', 'SET', 'RST', 'PLS', 'PLF', 'FF', 'ALT', 'ALTP',
  'MOV', 'MOVP', 'DMOV', 'DMOVP', 'EMOV', 'EMOVP', 'BMOV', 'BMOVP', 'FMOV', 'FMOVP',
  'CML', 'CMLP', 'DCML', 'DCMLP', 'XCH', 'XCHP', 'DXCH', 'DXCHP',
  'BCD', 'BCDP', 'DBCD', 'DBCDP', 'BIN', 'BINP', 'DBIN', 'DBINP',
  'ZRST', 'ZRSTP', 'BKRST', 'BKRSTP',
  'INC', 'INCP', 'DEC', 'DECP', 'DINC', 'DINCP', 'DDEC', 'DDECP',
  'ADD', 'ADDP', 'SUB', 'SUBP', 'MUL', 'MULP', 'DIV', 'DIVP',
  'DADD', 'DADDP', 'DSUB', 'DSUBP', 'DMUL', 'DMULP', 'DDIV', 'DDIVP',
  'EADD', 'EADDP', 'ESUB', 'ESUBP', 'EMUL', 'EMULP', 'EDIV', 'EDIVP',
  '+', '+P', '-', '-P', '*', '*P', '/', '/P',
  'D+', 'D+P', 'D-', 'D-P', 'D*', 'D*P', 'D/', 'D/P',
  'E+', 'E+P', 'E-', 'E-P', 'E*', 'E*P', 'E/', 'E/P',
  'WAND', 'WANDP', 'WOR', 'WORP', 'WXOR', 'WXORP',
  'DAND', 'DANDP', 'DOR', 'DORP', 'DXOR', 'DXORP',
  'SFTL', 'SFTLP', 'SFTR', 'SFTRP', 'SFR', 'SFRP', 'SFL', 'SFLP', 'BSFR', 'BSFRP', 'BSFL', 'BSFLP',
  'BSET', 'BSETP', 'BRST', 'BRSTP', 'TEST', 'TESTP', 'DTEST', 'DTESTP',
  'ROL', 'ROLP', 'ROR', 'RORP', 'NEG', 'NEGP', 'DNEG', 'DNEGP', 'SWAP', 'SWAPP',
  'FLT', 'FLTP', 'DFLT', 'DFLTP', 'INT', 'INTP', 'DINT', 'DINTP',
  'WSUM', 'WSUMP', 'DWSUM', 'DWSUMP', 'MEAN', 'MEANP', 'DELTA', 'DELTAP',
  'CMP', 'CMPP', 'DCMP', 'DCMPP', 'ZCP', 'ZCPP', 'DZCP', 'DZCPP',
  'DECO', 'DECOP', 'ENCO', 'ENCOP', 'SQR', 'SQRP', 'ESQR', 'ESQRP', 'SIN', 'SINP', 'COS', 'COSP', 'TAN', 'TANP',
  'MC', 'MCR', 'CJ', 'CJP', 'SCJ', 'JMP', 'JMPP', 'GOEND', 'CALL', 'CALLP', 'ECALL', 'ECALLP',
  'RET', 'SRET', 'IRET', 'EI', 'DI', 'FEND', 'FOR', 'NEXT', 'BREAK', 'BREAKP', 'STOP', 'NOP'
]);

const UNCONDITIONAL_STANDALONE_OPS = new Set([
  'FEND', 'SRET', 'RET', 'IRET', 'MCR', 'FOR', 'NEXT', 'STOP', 'NOP', 'EI', 'DI'
]);

const KNOWN_INSTRUCTIONS = new Set([
  'LD', 'LDI', 'LDP', 'LDF', 'AND', 'ANI', 'ANDP', 'ANDF', 'OR', 'ORI', 'ORP', 'ORF',
  'ORB', 'ANB', 'MPS', 'MRD', 'MPP', 'INV', 'MEP', 'MEF', 'EGP', 'EGF',
  'END', 'ENDFB', 'FB',
  '=', '<>', '>', '>=', '<', '<=', 'D=', 'D<>', 'D>', 'D>=', 'D<', 'D<=',
  ...OUTPUT_OP_SET
]);

function gx2ByteLength(text) {
  let bytes = 0;
  for (const ch of String(text || '')) {
    bytes += ch.charCodeAt(0) <= 0x7F ? 1 : 2;
  }
  return bytes;
}

function normalizeCompareLine(line) {
  let s = String(line || '').trim();
  if (!s) return s;
  s = s.replace(/^((?:LD|AND|OR)?)\s*(D?)\s*([<>])\s+([=>])(?=\s|$)/i, '$1$2$3$4');
  s = s.replace(/^(LD|AND|OR)\s+(D?(?:>=|<=|<>|=|>|<))(?=\s|$)/i, '$1$2');
  return s;
}

function normalizeExecType(raw) {
  const up = String(raw || 'SCAN').trim().toUpperCase();
  if (up === 'INITIAL' || up === 'INIT') return 'INITIAL';
  if (up === 'FIXED') return 'FIXED';
  if (up === 'STANDBY' || up === 'STBY') return 'STANDBY';
  if (up === 'FB') return 'FB';
  return 'SCAN';
}

function isPhysicalOrIndexedToken(tok) {
  const s = String(tok || '').trim().toUpperCase();
  if (!s) return false;
  if (parseDeviceToken(s)) return true;
  if (/^[ZV]\d+$/.test(s)) return true;
  const m = s.match(/^(@)?(K[1-8])?(SM|SD|SB|SW|STN|ST|ZR|TC|CC|TN|CN|X|Y|M|D|B|W|T|C|L|F|R)([0-9A-F]+)(?:([ZV]\d+)|\.([0-9A-F]+))?$/);
  if (!m) return false;
  const indirect = m[1] || '';
  const digit = m[2] || '';
  const prefix = m[3];
  const numStr = m[4];
  const indexReg = m[5] || '';
  const bitSuffix = m[6] || '';
  const isHex = ['X', 'Y', 'B', 'W', 'SB', 'SW'].includes(prefix);
  if (!isHex && !/^\d+$/.test(numStr)) return false;
  if (indirect && (digit || indexReg || !['D', 'W', 'R', 'ZR', 'SD', 'SW'].includes(prefix))) return false;
  if (digit && (bitSuffix || !['SM', 'SB', 'X', 'Y', 'M', 'B', 'L', 'F'].includes(prefix))) return false;
  if (bitSuffix && !['D', 'W', 'R', 'ZR', 'SD', 'SW'].includes(prefix)) return false;
  return true;
}

function isPlainBitDeviceToken(tok) {
  const s = String(tok || '').trim().toUpperCase();
  if (!s || /^K[1-8]/.test(s) || /\.[0-9A-F]+$/i.test(s) || s.startsWith('@')) return false;
  const p = parseDeviceToken(s.replace(/[ZV]\d+$/, ''));
  return Boolean(p && ['X', 'Y', 'M', 'L', 'F', 'B', 'SM', 'SB', 'S_I', 'S_Q', 'S_M'].includes(p.prefix));
}

const WORD_OPERAND_OPS = new Set([
  '=', '<>', '>', '>=', '<', '<=', 'D=', 'D<>', 'D>', 'D>=', 'D<', 'D<=',
  'MOV', 'MOVP', 'DMOV', 'DMOVP', 'EMOV', 'EMOVP', 'BMOV', 'BMOVP', 'FMOV', 'FMOVP',
  'INC', 'INCP', 'DEC', 'DECP', 'DINC', 'DINCP', 'DDEC', 'DDECP',
  'ADD', 'ADDP', 'SUB', 'SUBP', 'MUL', 'MULP', 'DIV', 'DIVP',
  'DADD', 'DADDP', 'DSUB', 'DSUBP', 'DMUL', 'DMULP', 'DDIV', 'DDIVP',
  '+', '+P', '-', '-P', '*', '*P', '/', '/P',
  'D+', 'D+P', 'D-', 'D-P', 'D*', 'D*P', 'D/', 'D/P',
  'CMP', 'CMPP', 'DCMP', 'DCMPP', 'ZCP', 'ZCPP', 'DZCP', 'DZCPP'
]);

const QCPU_ARITH_ALIAS_MAP = {
  ADD: '+', ADDP: '+P', SUB: '-', SUBP: '-P',
  MUL: '*', MULP: '*P', DIV: '/', DIVP: '/P',
  DADD: 'D+', DADDP: 'D+P', DSUB: 'D-', DSUBP: 'D-P',
  DMUL: 'D*', DMULP: 'D*P', DDIV: 'D/', DDIVP: 'D/P',
  EADD: 'E+', EADDP: 'E+P', ESUB: 'E-', ESUBP: 'E-P',
  EMUL: 'E*', EMULP: 'E*P', EDIV: 'E/', EDIVP: 'E/P'
};

function createLayerResolver(globalLabels) {
  const globals = Array.isArray(globalLabels) ? globalLabels : [];
  return function resolveTokenForLayer(tok, layer) {
    const trimmed = String(tok || '').trim();
    if (!trimmed) return '';
    if (/^(?:N[0-7]|P\d+|I\d+)$/i.test(trimmed)) return trimmed.toUpperCase();
    if (isPhysicalOrIndexedToken(trimmed)) return trimmed.toUpperCase();
    const locals = layer && Array.isArray(layer.localLabels) ? layer.localLabels : [];
    const lower = trimmed.toLowerCase();
    const found = locals.find(l => l.name === trimmed)
               || locals.find(l => String(l.name || '').toLowerCase() === lower)
               || globals.find(l => l.name === trimmed)
               || globals.find(l => String(l.name || '').toLowerCase() === lower);
    if (found && found.device && isPhysicalOrIndexedToken(found.device)) {
      return String(found.device).trim().toUpperCase();
    }
    return trimmed;
  };
}

function lintPouLayer(layer, fbNamesSet, resolveFn, activeCoilWriters) {
  const il = String(layer.ilCode || '');
  const rawLines = il.split(/\r?\n/);
  const errors = [];
  const warnings = [];
  let steps = 0;
  let rungs = 0;
  let mpsDepth = 0;
  let ldStackDepth = 0;
  let lastOpenLdLine = 0;
  let inFbBlock = false;
  let hasEnd = false;
  let rungClosed = true;
  let seenFend = false;
  const mcStack = [];
  const forStack = [];
  const definedPointers = new Map();
  const referencedPointers = [];

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i].trim();
    if (!raw) continue;

    if (/^;\*/.test(raw)) {
      const stmtText = raw.replace(/^;\*\s*/, '').replace(/^\[(.*)\]$/, '$1').trim();
      const stmtBytes = gx2ByteLength(stmtText);
      if (stmtBytes > 64) {
        warnings.push(`줄 ${lineNo}: 행 간 스테이트먼트('${stmtText.slice(0, 14)}...', ${stmtBytes}/64B)가 64바이트를 초과합니다.`);
      }
      continue;
    }
    if (/^(;|\/\/)/.test(raw)) continue;

    if (/^FB\s+/i.test(raw)) {
      if (ldStackDepth > 0) {
        errors.push(`줄 ${lineNo}: 이전 렁(줄 ${lastOpenLdLine})에 출력 명령 없이 FB가 시작되었습니다.`);
        ldStackDepth = 0;
      }
      if (inFbBlock) {
        errors.push(`줄 ${lineNo}: 이전 FB 블록이 ENDFB로 닫히지 않았습니다.`);
      }
      inFbBlock = true;
      const instName = raw.replace(/^FB\s+/i, '').trim();
      const upInst = instName.toUpperCase();
      const matchedFb = fbNamesSet.has(upInst) || Array.from(fbNamesSet).some(fn => {
        const base = fn.replace(/^FB_?/, '');
        return base && upInst.startsWith(base);
      });
      if (!matchedFb && fbNamesSet.size > 0) {
        warnings.push(`줄 ${lineNo}: FB '${instName}'에 대응하는 FB 정의 POU가 없습니다.`);
      }
      if (rungClosed) { rungs++; rungClosed = false; }
      steps += 4;
      continue;
    }

    if (/^ENDFB\b/i.test(raw)) {
      if (!inFbBlock) {
        errors.push(`줄 ${lineNo}: 짝이 없는 ENDFB입니다.`);
      }
      inFbBlock = false;
      rungClosed = true;
      continue;
    }

    if (inFbBlock) {
      if (!/^(IN|OUT)\s+/i.test(raw)) {
        errors.push(`줄 ${lineNo}: FB 블록 내부 문법 오류 ('IN' 또는 'OUT' 형식 필요): ${raw}`);
      }
      continue;
    }

    const semiIdx = raw.indexOf(';');
    let instrPart = (semiIdx >= 0 ? raw.slice(0, semiIdx) : raw).trim();
    const notePart = semiIdx >= 0 ? raw.slice(semiIdx + 1).trim() : '';
    const rcM = instrPart.match(/@(\d+),(\d+)(?:\|[UD]+)?/i);
    if (rcM) {
      const ec = parseInt(rcM[2], 10);
      if (ec >= 12) {
        errors.push(`줄 ${lineNo}: 열(@${rcM[1]},${ec})이 12칸(0~11)을 초과했습니다.`);
      }
    }
    instrPart = instrPart.replace(/@\d+,\d+(?:\|[UD]+)?/gi, '').trim();
    if (!instrPart || /^#RUNG\b/i.test(instrPart)) continue;
    instrPart = instrPart.replace(/^\[|\]$/g, '').trim();
    instrPart = normalizeCompareLine(instrPart);

    const parts = instrPart.split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;

    // Handle pointer prefix "P0 LD X0" or standalone "P0:"
    let op = parts[0].toUpperCase();
    let opIdx = 0;
    if (/^(P|I)\d+:?$/.test(op)) {
      const normPtr = op.replace(/:$/, '');
      definedPointers.set(normPtr, { lineNo, afterFend: seenFend });
      steps += 1;
      if (parts.length === 1) continue;
      opIdx = 1;
      op = parts[1].toUpperCase();
    }
    const args = parts.slice(opIdx + 1);

    if (op === 'WIRE' || op === 'VWIRE') {
      warnings.push(`줄 ${lineNo}: 내부 그리드 명령(${op})이 포함되어 있습니다.`);
      continue;
    }

    if (op === 'END') {
      if (!rungClosed && ldStackDepth > 0) {
        errors.push(`줄 ${lineNo}: 출력 명령 없이 끝난 미완성 렁이 있습니다 (시작: 줄 ${lastOpenLdLine}).`);
      }
      ldStackDepth = 0;
      rungClosed = true;
      hasEnd = true;
      steps += 1;
      continue;
    }

    if (op === 'MPS') {
      if (ldStackDepth === 0) errors.push(`줄 ${lineNo}: 선행 조건(LD) 없이 MPS가 사용되었습니다.`);
      else if (!rungClosed && ldStackDepth > 1) errors.push(`줄 ${lineNo}: 이전 렁(줄 ${lastOpenLdLine})의 출력 명령 또는 ORB/ANB가 누락되었습니다.`);
      mpsDepth++;
      rungClosed = false;
      steps += 1;
      continue;
    }
    if (op === 'MRD') {
      if (mpsDepth === 0) errors.push(`줄 ${lineNo}: MPS 없이 MRD가 사용되었습니다.`);
      rungClosed = false;
      steps += 1;
      continue;
    }
    if (op === 'MPP') {
      if (mpsDepth === 0) errors.push(`줄 ${lineNo}: MPS 없이 MPP가 사용되었습니다.`);
      else mpsDepth--;
      rungClosed = false;
      steps += 1;
      continue;
    }
    if (op === 'ORB' || op === 'ANB') {
      if (ldStackDepth < 2) errors.push(`줄 ${lineNo}: '${op}' 앞에 결합할 LD 블록이 부족합니다.`);
      else ldStackDepth--;
      rungClosed = false;
      steps += 1;
      continue;
    }
    if (op === 'INV' || op === 'MEP' || op === 'MEF' || op === 'EGP' || op === 'EGF') {
      if ((op === 'INV' || op === 'MEP' || op === 'MEF') && ldStackDepth === 0) {
        errors.push(`줄 ${lineNo}: 선행 조건(LD) 없이 '${op}'가 사용되었습니다.`);
      } else if (ldStackDepth > 0) {
        rungClosed = false;
      }
      steps += 1;
      continue;
    }

    if (/^(LD|AND|OR)?D?(>=|<=|<>|=|>|<)$/.test(op)) {
      if (op.startsWith('LD')) {
        if (rungClosed && mpsDepth === 0) ldStackDepth = 1;
        else ldStackDepth++;
        if (ldStackDepth === 1) { rungs++; rungClosed = false; lastOpenLdLine = lineNo; }
      } else if (ldStackDepth === 0) {
        errors.push(`줄 ${lineNo}: LD 없이 '${op}'가 사용되었습니다.`);
      } else {
        rungClosed = false;
      }
      if (args.length < 2) {
        errors.push(`줄 ${lineNo}: 비교 명령 '${op}'의 피연산자가 부족합니다 (2개 필요).`);
      } else {
        for (const aTok of args) {
          const resArg = resolveFn(aTok, layer);
          if (isPlainBitDeviceToken(resArg)) {
            errors.push(`줄 ${lineNo}: 워드 비교 명령 '${op}'에 자리 지정(K1~K8) 없는 비트 디바이스 '${resArg}'가 사용되었습니다.`);
          }
        }
      }
      steps += op.includes('D') && !op.startsWith('LD') && !op.startsWith('AND') && !op.startsWith('OR') ? 5 : (op.startsWith('LDD') || op.startsWith('ANDD') || op.startsWith('ORD') ? 5 : 3);
      continue;
    }

    if (/^(LD|AND|OR)(I|P|F)?$/.test(op)) {
      if (op.startsWith('LD')) {
        if (rungClosed && mpsDepth === 0) ldStackDepth = 1;
        else ldStackDepth++;
        if (ldStackDepth === 1) { rungs++; rungClosed = false; lastOpenLdLine = lineNo; }
      } else if (ldStackDepth === 0) {
        errors.push(`줄 ${lineNo}: LD 없이 '${op}'가 사용되었습니다.`);
      } else {
        rungClosed = false;
      }
      if (args.length < 1) {
        errors.push(`줄 ${lineNo}: 접점 명령 '${op}'의 디바이스가 없습니다.`);
      }
      steps += (op.endsWith('P') || op.endsWith('F')) ? 2 : 1;
      continue;
    }

    if (!KNOWN_INSTRUCTIONS.has(op)) {
      errors.push(`줄 ${lineNo}: 알 수 없는 명령어 '${op}'`);
      continue;
    }

    if (OUTPUT_OP_SET.has(op)) {
      if (UNCONDITIONAL_STANDALONE_OPS.has(op)) {
        if (!rungClosed && ldStackDepth > 0) {
          errors.push(`줄 ${lineNo}: 이전 렁(줄 ${lastOpenLdLine})에 출력 명령 없이 무조건 명령 '${op}'가 사용되었습니다.`);
        }
      } else if (!rungClosed && ldStackDepth > 1) {
        errors.push(`줄 ${lineNo}: 이전 렁(줄 ${lastOpenLdLine})에 출력 명령 없이 새 LD가 시작되었습니다 (OUT 또는 ORB/ANB 누락).`);
      }
      rungClosed = true;
      ldStackDepth = UNCONDITIONAL_STANDALONE_OPS.has(op) ? 0 : 1;
      if (QCPU_ARITH_ALIAS_MAP[op]) {
        warnings.push(`줄 ${lineNo}: QCPU 공식 명령어는 '${QCPU_ARITH_ALIAS_MAP[op]}'입니다 ('${op}' 대신 '${QCPU_ARITH_ALIAS_MAP[op]}' 사용 권장).`);
      }
      if (notePart) {
        const noteBytes = gx2ByteLength(notePart);
        if (noteBytes > 32) {
          warnings.push(`줄 ${lineNo}: 노트 '${notePart.slice(0, 14)}...' (${noteBytes}/32B)가 GX2 32바이트 제한을 초과해 잘립니다.`);
        }
      }

      if (op === 'MC') {
        const nestTok = (args[0] || '').toUpperCase();
        if (!/^N[0-7]$/.test(nestTok) || args.length < 2) {
          errors.push(`줄 ${lineNo}: MC 명령은 'MC N0 M10' 형식으로 네스트(N0~N7)와 비트 디바이스가 필요합니다.`);
        } else {
          const nest = parseInt(nestTok.slice(1), 10);
          if (mcStack.length > 0 && nest <= mcStack[mcStack.length - 1].nest) {
            errors.push(`줄 ${lineNo}: MC 네스트 순서 오류 (현재 N${mcStack[mcStack.length - 1].nest} 활성 중 → N${nest} 중첩 불가).`);
          }
          mcStack.push({ nest, lineNo });
        }
      } else if (op === 'MCR') {
        const nestTok = (args[0] || '').toUpperCase();
        if (!/^N[0-7]$/.test(nestTok)) {
          errors.push(`줄 ${lineNo}: MCR 명령은 'MCR N0' 형식으로 네스트(N0~N7)가 필요합니다.`);
        } else {
          const nest = parseInt(nestTok.slice(1), 10);
          if (!mcStack.some(m => m.nest === nest)) {
            errors.push(`줄 ${lineNo}: 대응하는 'MC N${nest}' 없이 'MCR N${nest}'가 사용되었습니다.`);
          } else {
            while (mcStack.length > 0 && mcStack[mcStack.length - 1].nest >= nest) {
              mcStack.pop();
            }
          }
        }
      } else if (op === 'FOR') {
        if (args.length < 1) {
          errors.push(`줄 ${lineNo}: FOR 명령에 반복 횟수(예: FOR K5)가 없습니다.`);
        }
        forStack.push({ lineNo });
      } else if (op === 'NEXT') {
        if (forStack.length === 0) {
          errors.push(`줄 ${lineNo}: 대응하는 FOR 없이 NEXT가 사용되었습니다.`);
        } else {
          forStack.pop();
        }
      } else if (op === 'BREAK' || op === 'BREAKP') {
        if (forStack.length === 0) {
          errors.push(`줄 ${lineNo}: FOR..NEXT 루프 외부에서 '${op}'가 사용되었습니다.`);
        }
        const ptrArg = args.find(t => /^P\d+$/i.test(t));
        if (ptrArg) {
          referencedPointers.push({ ptr: ptrArg.toUpperCase(), op, lineNo, isCall: false });
        }
      } else if (op === 'CJ' || op === 'CJP' || op === 'SCJ' || op === 'JMP' || op === 'JMPP' || op === 'CALL' || op === 'CALLP' || op === 'ECALL' || op === 'ECALLP') {
        const ptrArg = args[0] ? args[0].toUpperCase() : '';
        if (!/^P\d+$/.test(ptrArg)) {
          errors.push(`줄 ${lineNo}: '${op}' 명령에는 대상 포인터(예: P10)가 필요합니다.`);
        } else {
          referencedPointers.push({ ptr: ptrArg, op, lineNo, isCall: op.startsWith('CALL') || op.startsWith('ECALL') });
        }
      } else if (op === 'FEND') {
        seenFend = true;
        if (mcStack.length > 0) {
          errors.push(`줄 ${lineNo}: FEND 전에 닫히지 않은 MC(N${mcStack[mcStack.length - 1].nest})가 있습니다.`);
        }
        if (forStack.length > 0) {
          errors.push(`줄 ${lineNo}: FEND 전에 닫히지 않은 FOR 루프가 있습니다.`);
        }
      }

      if ((op === 'OUT' || op === 'SET' || op === 'RST' || op === 'PLS' || op === 'PLF') && args.length < 1) {
        errors.push(`줄 ${lineNo}: 출력 명령 '${op}'의 대상 디바이스가 없습니다.`);
      } else if (op === 'OUT' && args.length >= 1) {
        const resolvedTarget = resolveFn(args[0], layer);
        const dp = parseDeviceToken(resolvedTarget);
        if (dp && (dp.prefix === 'T' || dp.prefix === 'ST' || dp.prefix === 'C') && args.length < 2) {
          errors.push(`줄 ${lineNo}: 타이머/카운터 '${op} ${args[0]}'의 설정값(예: K30)이 누락되었습니다.`);
        }
        if (dp && layer.execType === 'SCAN' && (dp.prefix === 'Y' || dp.prefix === 'M' || dp.prefix === 'L')) {
          const key = dp.norm;
          const prevOwner = activeCoilWriters.get(key);
          if (prevOwner && prevOwner !== `${layer.name}:${lineNo}`) {
            warnings.push(`줄 ${lineNo}: SCAN POU에서 출력 코일 '${key}' 이중 코일 가능성 (이전: ${prevOwner})`);
          }
          activeCoilWriters.set(key, `${layer.name}:${lineNo}`);
        }
      }

      if (WORD_OPERAND_OPS.has(op)) {
        for (const aTok of args) {
          const resArg = resolveFn(aTok, layer);
          if (isPlainBitDeviceToken(resArg)) {
            errors.push(`줄 ${lineNo}: 워드 명령 '${op}'에 자리 지정(K1~K8) 없는 비트 디바이스 '${resArg}'가 사용되었습니다.`);
          }
        }
      }

      if (op === 'OUT' || op === 'OUTH') {
        const r0 = args[0] ? resolveFn(args[0], layer) : '';
        steps += /^(T|ST|C)\d+$/i.test(r0) ? 4 : 1;
      } else if (op === 'SET' || op === 'RST' || op === 'MCR' || op === 'FEND' || op === 'RET' || op === 'SRET' || op === 'IRET' || op === 'NEXT' || op === 'NOP' || op === 'STOP' || op === 'EI' || op === 'DI' || op === 'GOEND') {
        steps += 1;
      } else if (op === 'PLS' || op === 'PLF' || op === 'FF' || op === 'ALT' || op === 'FOR' || op === 'MC' || /^(?:CJ|SCJ|JMP|CALL|ECALL|MOV|INC|DEC)$/.test(op)) {
        steps += 2;
      } else {
        steps += Math.max(1, 1 + args.length);
      }
    }
  }

  if (!rungClosed && ldStackDepth > 0) {
    errors.push(`파일 끝: 출력 명령 없이 끝난 미완성 렁이 있습니다 (시작: 줄 ${lastOpenLdLine}).`);
  }
  if (mcStack.length > 0) {
    errors.push(`파일 끝: 'MCR N${mcStack[mcStack.length - 1].nest}'로 닫히지 않은 MC 블록이 있습니다 (시작: 줄 ${mcStack[mcStack.length - 1].lineNo}).`);
  }
  if (forStack.length > 0) {
    errors.push(`파일 끝: 'NEXT'로 닫히지 않은 FOR 루프가 있습니다 (시작: 줄 ${forStack[forStack.length - 1].lineNo}).`);
  }
  for (const ref of referencedPointers) {
    const def = definedPointers.get(ref.ptr);
    if (!def) {
      errors.push(`줄 ${ref.lineNo}: '${ref.op} ${ref.ptr}'의 대상 포인터 '${ref.ptr}'가 정의되지 않았습니다.`);
    } else if (ref.isCall && !def.afterFend) {
      warnings.push(`줄 ${ref.lineNo}: '${ref.op} ${ref.ptr}'의 서브루틴 포인터 '${ref.ptr}'(줄 ${def.lineNo})가 FEND 아래에 배치되지 않았습니다.`);
    }
  }
  if (inFbBlock) {
    errors.push('파일 끝: 닫히지 않은 FB 블록(ENDFB 누락)이 있습니다.');
  }
  if (mpsDepth > 0) {
    errors.push(`파일 끝: 닫히지 않은 MPS가 ${mpsDepth}개 있습니다.`);
  }
  if (steps === 0) {
    errors.push('실행 가능한 IL 명령(스텝)이 0개입니다. 실제 줄바꿈과 표준 IL 명령어(LD/OUT/END 등)를 확인하세요.');
  }
  if (!hasEnd && il.trim().length > 0) {
    warnings.push('END 명령이 없습니다 (CSV 내보내기 시 자동 보완되나 명시 권장).');
  }

  return { errors, warnings, steps, rungs, hasEnd };
}

function readUtf8NoBom(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
}

const VALID_WIDGET_TYPES = new Set([
  'frame', 'zone', 'pipe', 'tank', 'heater', 'valve', 'pump', 'motor', 'fan', 'drill',
  'cylinder', 'elevator', 'gantry', 'gate', 'conveyor', 'sensor', 'switch', 'lamp',
  'gauge', 'bar', 'text'
]);

function collectPlantDeviceRefs(plantData, engine) {
  const refs = [];
  const addDev = (dev, where) => {
    const s = String(dev || '').trim();
    if (!s) return;
    const clean = s.startsWith('!') ? s.slice(1).trim() : s;
    refs.push({ dev: clean, where });
  };
  for (const r of (plantData.rules || [])) {
    if (!r) continue;
    const w = `rule:${r.id || r.name || '?'}`;
    addDev(r.triggerDev, w);
    addDev(r.fwdDev, w);
    addDev(r.revTriggerDev, w);
    addDev(r.revDev, w);
    addDev(r.offSensorDev, w);
    addDev(r.onSensorDev, w);
    addDev(r.wordDev, w);
    addDev(r.outDev, w);
    for (const s of (Array.isArray(r.sensors) ? r.sensors : [])) {
      if (s) addDev(s.dev, w);
    }
    if (r.type === 'state' && r.vars && typeof r.vars === 'object') {
      for (const k of Object.keys(r.vars)) {
        const d = r.vars[k];
        if (d && typeof d === 'object') addDev(d.dev || d.word, `${w}.vars.${k}`);
      }
      const upd = r.update && typeof r.update === 'object' ? r.update : {};
      for (const k of Object.keys(upd)) {
        const toks = String(upd[k] || '').match(/\b(?:X|Y)[0-9A-F]+\b/gi) || [];
        toks.forEach(t => addDev(t, `${w}.update.${k}`));
      }
    }
    if (r.type === 'logic' && r.expr) {
      const toks = String(r.expr).match(/\b(?:X|Y)[0-9A-F]+\b/gi) || [];
      toks.forEach(t => addDev(t, `${w}.expr`));
    }
    for (const o of (Array.isArray(r.outputs) ? r.outputs : [])) {
      if (o) {
        addDev(o.dev, `${w}.outputs`);
        const toks = String(o.expr || '').match(/\b(?:X|Y)[0-9A-F]+\b/gi) || [];
        toks.forEach(t => addDev(t, `${w}.outputs.expr`));
      }
    }
  }
  const proc = plantData.process;
  if (proc) {
    for (const st of (proc.stations || [])) {
      if (!st) continue;
      addDev(st.sensorDev, `process.station:${st.id}`);
      addDev(st.motorDev, `process.station:${st.id}`);
    }
    for (const c of (proc.conveyors || [])) {
      if (!c) continue;
      addDev(c.motorDev, `process.conveyor:${c.id}`);
      for (const s of (c.sensors || [])) if (s) addDev(s.dev, `process.conveyor:${c.id}`);
    }
    for (const lp of (proc.lamps || [])) if (lp) addDev(lp.dev, 'process.lamps');
  }
  const vis = plantData.visual;
  if (vis) {
    (vis.widgets || []).forEach((w, idx) => {
      if (!w) return;
      const wh = `visual.widgets[${idx}]`;
      addDev(w.dev, wh);
      addDev(w.activeDev, wh);
      addDev(w.openDev, wh);
      addDev(w.valueDev, wh);
      addDev(w.motorDev, wh);
      addDev(w.triggerDev, wh);
      addDev(w.onSensorDev, wh);
    });
    const scanShape = (sh, pathStr) => {
      if (!sh || typeof sh !== 'object') return;
      const b = sh.bind;
      if (b && typeof b === 'object') {
        if (b.visibleDev) addDev(b.visibleDev, pathStr);
        if (b.fillDev?.dev) addDev(b.fillDev.dev, pathStr);
        if (b.strokeDev?.dev) addDev(b.strokeDev.dev, pathStr);
        if (b.textDev?.dev) addDev(b.textDev.dev, pathStr);
        for (const k of ['tx', 'ty', 'rot', 'scale']) {
          if (b[k] && (b[k].dev || b[k].valueDev || b[k].activeDev)) {
            addDev(b[k].dev || b[k].valueDev || b[k].activeDev, `${pathStr}.bind.${k}`);
          }
        }
      }
      if (Array.isArray(sh.children)) sh.children.forEach((c, ci) => scanShape(c, `${pathStr}.children[${ci}]`));
    };
    (vis.shapes || []).forEach((sh, idx) => scanShape(sh, `visual.shapes[${idx}]`));
  }
  const addExprIo = (expr, where) => {
    const toks = String(expr || '').match(/\b(?:X|Y)[0-9A-F]+\b/gi) || [];
    toks.forEach(t => addDev(t, where));
  };
  for (const [ci, ctrl] of (Array.isArray(plantData.controls) ? plantData.controls : []).entries()) {
    if (!ctrl) continue;
    const where = `controls[${ci}]`;
    addDev(ctrl.dev, where);
    addDev(ctrl.redDev, where);
    addDev(ctrl.yellowDev, where);
    addDev(ctrl.greenDev, where);
    addDev(ctrl.sirenDev, where);
    addDev(ctrl.resetDev, where);
    for (const gd of (Array.isArray(ctrl.guardedOutputs) ? ctrl.guardedOutputs : [])) addDev(gd, where);
    if (ctrl.guardedExpr) addExprIo(ctrl.guardedExpr, `${where}.guardedExpr`);
    for (const w of (Array.isArray(ctrl.writes) ? ctrl.writes : [])) {
      if (w) addDev(w.dev, `${where}.writes`);
    }
    for (const opt of (Array.isArray(ctrl.options) ? ctrl.options : [])) {
      if (opt) addDev(opt.dev, `${where}.options`);
    }
  }
  for (const [ri, resp] of (Array.isArray(plantData.responders) ? plantData.responders : []).entries()) {
    if (!resp) continue;
    const where = `responders[${ri}]`;
    if (resp.when) addExprIo(resp.when, `${where}.when`);
    for (const w of (Array.isArray(resp.writes) ? resp.writes : [])) {
      if (!w) continue;
      addDev(w.dev, `${where}.writes`);
      if (w.expr) addExprIo(w.expr, `${where}.writes.expr`);
    }
  }
  for (const [fi, fr] of (Array.isArray(plantData.faultRules) ? plantData.faultRules : []).entries()) {
    if (!fr || !fr.when) continue;
    addExprIo(fr.when, `faultRules[${fi}].when`);
  }
  for (const [si, sd] of (Array.isArray(plantData.safetyDevices) ? plantData.safetyDevices : []).entries()) {
    if (!sd) continue;
    const sw = `safetyDevices[${si}]`;
    addDev(sd.dev, sw);
    addDev(sd.lockDev, sw);
    addDev(sd.resetDev, sw);
    for (const gd of (Array.isArray(sd.guardedOutputs) ? sd.guardedOutputs : [])) addDev(gd, sw);
    if (sd.guardedExpr) addExprIo(sd.guardedExpr, `${sw}.guardedExpr`);
  }
  const flow = plantData.flow;
  if (flow && typeof flow === 'object') {
    for (const tr of (Array.isArray(flow.tracks) ? flow.tracks : [])) {
      if (!tr) continue;
      const tw = `flow.track:${tr.id || '?'}`;
      addDev(tr.motorDev, tw);
      addDev(tr.revMotorDev, tw);
      addDev(tr.speedWordDev, tw);
      addDev(tr.turnDev, tw);
      addDev(tr.turn90Dev, tw);
      addDev(tr.turn0Dev, tw);
      addDev(tr.at0Dev, tw);
      addDev(tr.at90Dev, tw);
      addDev(tr.weightWordDev, tw);
      addExprIo(tr.runExpr, `${tw}.runExpr`);
      addExprIo(tr.revExpr, `${tw}.revExpr`);
      addExprIo(tr.stopExpr, `${tw}.stopExpr`);
      for (const s of (Array.isArray(tr.sensors) ? tr.sensors : [])) {
        if (!s) continue;
        addDev(s.dev, `${tw}.sensors`);
        addDev(s.presentDev, `${tw}.sensors`);
        addDev(s.wordDev, `${tw}.sensors`);
        for (const bd of (Array.isArray(s.bitDevs) ? s.bitDevs : [])) addDev(bd, `${tw}.sensors`);
      }
      for (const st of (Array.isArray(tr.stations) ? tr.stations : [])) {
        if (!st) continue;
        addDev(st.dev, `${tw}.stations`);
        addDev(st.presentDev, `${tw}.stations`);
        addDev(st.wordDev, `${tw}.stations`);
        addDev(st.weightWordDev, `${tw}.stations`);
        addDev(st.readWordDev, `${tw}.stations`);
        addDev(st.addrWordDev, `${tw}.stations`);
        addDev(st.writeTriggerDev, `${tw}.stations`);
        addDev(st.writeDataDev, `${tw}.stations`);
        addDev(st.writeDoneDev, `${tw}.stations`);
        addDev(st.errorDev, `${tw}.stations`);
        for (const bd of (Array.isArray(st.bitDevs) ? st.bitDevs : [])) addDev(bd, `${tw}.stations`);
        if (st.writeWords && typeof st.writeWords === 'object') Object.keys(st.writeWords).forEach(k => addDev(k, `${tw}.writeWords`));
        if (st.writeBits && typeof st.writeBits === 'object') Object.keys(st.writeBits).forEach(k => addDev(k, `${tw}.writeBits`));
        if (st.readAttrs && typeof st.readAttrs === 'object') Object.values(st.readAttrs).forEach(v => addExprIo(v, `${tw}.readAttrs`));
      }
      for (const b of (Array.isArray(tr.branches) ? tr.branches : [])) {
        if (b && b.when) addExprIo(b.when, `${tw}.branches.when`);
      }
      for (const stp of (Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []))) {
        if (!stp) continue;
        if (stp.dev) addDev(stp.dev, `${tw}.stoppers`);
        if (stp.when) addExprIo(stp.when, `${tw}.stoppers.when`);
      }
    }
    for (const rk of (Array.isArray(flow.racks) ? flow.racks : [])) {
      if (!rk) continue;
      addDev(rk.idBaseDev, `flow.rack:${rk.id || '?'}`);
      addDev(rk.statusBaseDev, `flow.rack:${rk.id || '?'}`);
    }
    for (const mv of (Array.isArray(flow.movers) ? flow.movers : [])) {
      if (!mv) continue;
      const mw = `flow.mover:${mv.id || '?'}`;
      addDev(mv.targetSlotDev, mw);
      addDev(mv.pickDev, mw);
      addDev(mv.placeDev, mw);
      addExprIo(mv.pickExpr, `${mw}.pickExpr`);
      addExprIo(mv.placeExpr, `${mw}.placeExpr`);
      addDev(mv.arrivedDev, mw);
      addDev(mv.holdingDev, mw);
      addDev(mv.busyDev, mw);
      addDev(mv.atSlotDev, mw);
      addDev(mv.forkExtDev, mw);
    }
    for (const em of (Array.isArray(flow.emitters) ? flow.emitters : [])) {
      if (em && em.triggerDev) addDev(em.triggerDev, `flow.emitter:${em.id || '?'}`);
    }
  }
  for (const [si, st] of (Array.isArray(plantData.stations) ? plantData.stations : []).entries()) {
    if (!st) continue;
    const sw = `stations[${si}:${st.id || st.type || '?'}]`;
    for (const d of [
      st.startDev, st.stopDev, st.resetDev, st.openDoorDev, st.busyDev, st.doneDev, st.errorDev, st.isOpenDev, st.partPresentDev,
      st.targetPosWordDev, st.forkLeftDev, st.forkRightDev, st.liftDev, st.movingXDev, st.movingYDev, st.movingZDev,
      st.atLeftDev, st.atMiddleDev, st.atRightDev, st.liftedDev, st.moveXDev, st.moveYDev, st.moveZDev,
      st.targetXWordDev, st.targetYWordDev, st.targetZWordDev, st.grabDev, st.itemDetectedDev, st.holdingDev,
      st.fillDev, st.fillWordDev, st.drainDev, st.drainWordDev, st.heaterDev, st.levelWordDev, st.flowWordDev, st.lowLevelDev, st.highLevelDev
    ]) {
      addDev(d, sw);
    }
  }
  return refs;
}

function computeLadderSyncMeta(layers, globalLabels) {
  const pousNorm = (layers || []).map(l => {
    const codeLines = String(l.ilCode || '').replace(/\r\n/g, '\n').split('\n')
      .map(raw => {
        const t = raw.trim();
        if (!t || t.startsWith(';') || t.startsWith('//')) return '';
        const sc = t.indexOf(';');
        return (sc >= 0 ? t.slice(0, sc) : t).trim();
      })
      .filter(Boolean)
      .join('\n');
    return {
      name: String(l.name || '').trim(),
      execType: String(l.execType || 'SCAN').trim().toUpperCase(),
      code: codeLines
    };
  });
  const labelsNorm = (globalLabels || [])
    .map(g => `${String(g?.name || '').trim()}=${String(g?.device || '').trim().toUpperCase()}`)
    .filter(s => s !== '=');
  const rawStr = JSON.stringify({ pous: pousNorm, labels: labelsNorm });
  let h = 2166136261;
  for (let i = 0; i < rawStr.length; i++) {
    h ^= rawStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${rawStr.length}_${(h >>> 0).toString(16)}`;
}

function inspectPlant(plantData, engine, layers, getLayerIl, resolveFn, hasPlantFile, globalLabels) {
  const errors = [];
  const warnings = [];
  const boundsIssues = [];
  const missingRuleRefs = [];
  const rules = Array.isArray(plantData.rules) ? plantData.rules : [];
  const ruleMap = new Map();

  // 1. Rules & expression validation
  rules.forEach((r, idx) => {
    if (!r || typeof r !== 'object') return;
    const rid = r.id || `plant_${idx + 1}`;
    if (ruleMap.has(rid)) warnings.push(`sim/plant.json: 중복된 rule.id '${rid}'가 있습니다.`);
    ruleMap.set(rid, r);

    if (r.type === 'state') {
      if (!r.vars || typeof r.vars !== 'object' || Object.keys(r.vars).length === 0) {
        errors.push(`rule '${rid}' (state): vars 객체가 비어 있습니다.`);
      }
      const upd = r.update && typeof r.update === 'object' ? r.update : {};
      for (const k of Object.keys(upd)) {
        const res = engine.compilePlantExpr(upd[k]);
        if (res.error) errors.push(`rule '${rid}' update.${k} 수식 오류: ${res.error}`);
      }
      for (const [oi, o] of (Array.isArray(r.outputs) ? r.outputs : []).entries()) {
        if (!o || !o.dev) {
          warnings.push(`rule '${rid}' outputs[${oi}]에 dev가 없습니다.`);
          continue;
        }
        const res = engine.compilePlantExpr(o.expr ?? '0');
        if (res.error) errors.push(`rule '${rid}' outputs[${oi}] (${o.dev}) 수식 오류: ${res.error}`);
      }
    } else if (r.type === 'logic') {
      const res = engine.compilePlantExpr(r.expr || '');
      if (res.error && engine.evalPlantConditionExpr(r.expr || '') === false && !String(r.expr || '').trim()) {
        errors.push(`rule '${rid}' (logic) 수식이 비어 있습니다.`);
      } else if (res.error) {
        errors.push(`rule '${rid}' (logic) 수식 오류: ${res.error}`);
      }
    }
  });

  // 2. Visual widgets & shapes geometry / reference validation
  const vis = plantData.visual;
  if (vis) {
    const W = Math.max(480, Number(vis.width || 920));
    const H = Math.max(180, Number(vis.height || 260));
    const checkRuleRef = (spec, label) => {
      if (!spec || !spec.ruleId) return;
      const target = ruleMap.get(spec.ruleId);
      if (!target) {
        const msg = `${label}: 존재하지 않는 ruleId '${spec.ruleId}' 참조`;
        missingRuleRefs.push(msg);
        warnings.push(msg);
      } else if (spec.stateVar && (!target.vars || !Object.prototype.hasOwnProperty.call(target.vars, spec.stateVar))) {
        const msg = `${label}: rule '${spec.ruleId}'에 stateVar '${spec.stateVar}'가 없습니다.`;
        missingRuleRefs.push(msg);
        warnings.push(msg);
      }
    };

    const solidBoxes = [];
    (vis.widgets || []).forEach((w, idx) => {
      if (!w || !w.type) return;
      const t = String(w.type).toLowerCase();
      if (!VALID_WIDGET_TYPES.has(t)) {
        warnings.push(`visual.widgets[${idx}]: 알 수 없는 위젯 타입 '${w.type}'`);
      }
      checkRuleRef(w, `visual.widgets[${idx}] (${w.type})`);
      const x = Number(w.x ?? 20), y = Number(w.y ?? 30);
      const ww = Math.max(12, Number(w.w ?? 100)), hh = Math.max(12, Number(w.h ?? 80));
      if (t === 'pipe') {
        const x1 = Number(w.x1 ?? x), y1 = Number(w.y1 ?? y), x2 = Number(w.x2 ?? x + ww), y2 = Number(w.y2 ?? y);
        if (Math.min(x1, x2) < -15 || Math.min(y1, y2) < -15 || Math.max(x1, x2) > W + 15 || Math.max(y1, y2) > H + 15) {
          const msg = `visual.widgets[${idx}] (pipe)가 캔버스(${W}x${H}) 밖으로 벗어납니다.`;
          boundsIssues.push(msg);
          warnings.push(msg);
        }
      } else if (t !== 'text') {
        const rw = (t === 'sensor' || t === 'switch' || t === 'lamp') ? 24 : ww;
        const rh = (t === 'sensor' || t === 'switch' || t === 'lamp') ? 24 : hh;
        if (x < -15 || y < -15 || x + rw > W + 15 || y + rh > H + 15) {
          const msg = `visual.widgets[${idx}] (${w.type} '${w.label || ''}')가 캔버스(${W}x${H}) 밖으로 벗어납니다.`;
          boundsIssues.push(msg);
          warnings.push(msg);
        }
        if (!['frame', 'zone', 'sensor', 'switch', 'lamp'].includes(t)) {
          solidBoxes.push({ idx, label: w.label || w.type, x, y, w: rw, h: rh });
        }
      }
    });

    for (let i = 0; i < solidBoxes.length; i++) {
      for (let j = i + 1; j < solidBoxes.length; j++) {
        const a = solidBoxes[i], b = solidBoxes[j];
        const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        const inter = ix * iy;
        const minArea = Math.min(a.w * a.h, b.w * b.h);
        if (minArea > 0 && inter / minArea > 0.45) {
          warnings.push(`visual.widgets[${a.idx}]('${a.label}')와 [${b.idx}]('${b.label}')가 크게 겹칩니다(${Math.round((inter / minArea) * 100)}%).`);
        }
      }
    }

    const inspectShape = (sh, pathStr, hasDynShift) => {
      if (!sh || typeof sh !== 'object') return;
      const b = sh.bind;
      const dyn = hasDynShift || Boolean(b && (b.tx || b.ty || b.rot || b.scale));
      if (b && typeof b === 'object') {
        for (const k of ['tx', 'ty', 'rot', 'scale']) checkRuleRef(b[k], `${pathStr}.bind.${k}`);
      }
      const tag = String(sh.tag || sh.type || 'rect').toLowerCase();
      if (!dyn && (tag === 'rect' || tag === 'circle')) {
        const x = tag === 'circle' ? Number(sh.cx ?? 0) - Number(sh.r ?? 10) : Number(sh.x ?? 0);
        const y = tag === 'circle' ? Number(sh.cy ?? 0) - Number(sh.r ?? 10) : Number(sh.y ?? 0);
        const sw = tag === 'circle' ? Number(sh.r ?? 10) * 2 : Number(sh.w ?? sh.width ?? 40);
        const shh = tag === 'circle' ? Number(sh.r ?? 10) * 2 : Number(sh.h ?? sh.height ?? 30);
        if (x < -20 || y < -20 || x + sw > W + 20 || y + shh > H + 20) {
          const msg = `${pathStr} (${tag})가 캔버스(${W}x${H}) 밖으로 벗어납니다.`;
          boundsIssues.push(msg);
          warnings.push(msg);
        }
      }
      if (Array.isArray(sh.children)) sh.children.forEach((c, ci) => inspectShape(c, `${pathStr}.children[${ci}]`, dyn));
    };
    (vis.shapes || []).forEach((sh, idx) => inspectShape(sh, `visual.shapes[${idx}]`, false));
  }

  // 2b. Virtual Plant v2 flow & controls validation
  const flow = plantData.flow;
  const trackIds = new Set();
  const rackIds = new Set();
  if (flow && typeof flow === 'object') {
    for (const [ti, tr] of (Array.isArray(flow.tracks) ? flow.tracks : []).entries()) {
      if (!tr || !tr.id) {
        errors.push(`flow.tracks[${ti}]에 id가 없습니다.`);
        continue;
      }
      if (trackIds.has(tr.id)) warnings.push(`flow.tracks: 중복 track.id '${tr.id}'`);
      trackIds.add(tr.id);
      for (const exprKey of ['runExpr', 'revExpr', 'stopExpr']) {
        if (tr[exprKey]) {
          const r = engine.compilePlantExpr(tr[exprKey]);
          if (r.error) errors.push(`flow.track '${tr.id}' ${exprKey} 수식 오류: ${r.error}`);
        }
      }
      for (const [si, s] of (Array.isArray(tr.sensors) ? tr.sensors : []).entries()) {
        if (!s) continue;
        if (s.filterExpr || s.expr) {
          const r = engine.compilePlantExpr(s.filterExpr || s.expr);
          if (r.error) errors.push(`flow.track '${tr.id}' sensors[${si}] 수식 오류: ${r.error}`);
        }
        if (s.codeExpr) {
          const r = engine.compilePlantExpr(s.codeExpr);
          if (r.error) errors.push(`flow.track '${tr.id}' sensors[${si}].codeExpr 수식 오류: ${r.error}`);
        }
      }
      for (const [sti, st] of (Array.isArray(tr.stations) ? tr.stations : []).entries()) {
        if (!st) continue;
        if (st.codeExpr) {
          const r = engine.compilePlantExpr(st.codeExpr);
          if (r.error) errors.push(`flow.track '${tr.id}' stations[${sti}].codeExpr 수식 오류: ${r.error}`);
        }
        if (st.writeExpr) {
          const r = engine.compilePlantExpr(st.writeExpr);
          if (r.error) errors.push(`flow.track '${tr.id}' stations[${sti}].writeExpr 수식 오류: ${r.error}`);
        }
      }
      for (const [bi, br] of (Array.isArray(tr.branches) ? tr.branches : []).entries()) {
        if (br && br.when) {
          const r = engine.compilePlantExpr(br.when);
          if (r.error) errors.push(`flow.track '${tr.id}' branches[${bi}].when 수식 오류: ${r.error}`);
        }
      }
      const stpList = Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []);
      for (const [si, stp] of stpList.entries()) {
        if (!stp) continue;
        if (stp.at !== undefined && (Number.isNaN(Number(stp.at)) || Number(stp.at) < 0 || Number(stp.at) > 1)) {
          errors.push(`flow.track '${tr.id}' stoppers[${si}].at(${stp.at})는 0~1 사이여야 합니다.`);
        }
        if (stp.when) {
          const r = engine.compilePlantExpr(stp.when);
          if (r.error) errors.push(`flow.track '${tr.id}' stoppers[${si}].when 수식 오류: ${r.error}`);
        }
      }
    }
    for (const rk of (Array.isArray(flow.racks) ? flow.racks : [])) {
      if (rk && rk.id) rackIds.add(rk.id);
    }
    const trackMap = new Map((Array.isArray(flow.tracks) ? flow.tracks : []).filter(t => t && t.id).map(t => [t.id, t]));
    const trackPts = (t) => (Array.isArray(t?.points) && t.points.length >= 2)
      ? t.points.map(p => Array.isArray(p) ? { x: Number(p[0] || 0), y: Number(p[1] || 0) } : { x: Number(p?.x || 0), y: Number(p?.y || 0) })
      : (t?.x1 !== undefined ? [{ x: Number(t.x1 || 0), y: Number(t.y1 || 0) }, { x: Number(t.x2 || 0), y: Number(t.y2 || 0) }] : []);
    const trackDirDegAt = (t, uRaw) => {
      const pts = trackPts(t);
      if (pts.length < 2) return null;
      const lens = [];
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        lens.push(l);
        total += l;
      }
      if (total < 1e-3) return null;
      const target = Math.max(0, Math.min(1, Number(uRaw ?? 0))) * total;
      let acc = 0;
      for (let i = 0; i < lens.length; i++) {
        if (target <= acc + lens[i] + 1e-6 || i === lens.length - 1) {
          return Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x) * 180 / Math.PI;
        }
        acc += lens[i];
      }
      return null;
    };
    for (const tr of (Array.isArray(flow.tracks) ? flow.tracks : [])) {
      if (!tr || !tr.id) continue;
      if (tr.defaultTo && !trackIds.has(tr.defaultTo)) {
        errors.push(`flow.track '${tr.id}'의 defaultTo('${tr.defaultTo}') 대상 트랙을 찾을 수 없습니다.`);
      }
      if (tr.out90TrackId && !trackIds.has(tr.out90TrackId)) {
        errors.push(`flow.track '${tr.id}'의 out90TrackId('${tr.out90TrackId}') 대상 트랙을 찾을 수 없습니다.`);
      }
      if (tr.out0TrackId && !trackIds.has(tr.out0TrackId)) {
        errors.push(`flow.track '${tr.id}'의 out0TrackId('${tr.out0TrackId}') 대상 트랙을 찾을 수 없습니다.`);
      }
      for (const [bi, br] of (Array.isArray(tr.branches) ? tr.branches : []).entries()) {
        if (br && br.to && !trackIds.has(br.to)) {
          errors.push(`flow.track '${tr.id}' branches[${bi}].to('${br.to}') 대상 트랙을 찾을 수 없습니다.`);
        }
        if (br && br.to && trackMap.has(br.to)) {
          const bKind = br.kind ? String(br.kind).toLowerCase()
            : (/푸셔|pusher/i.test(`${br.id || ''} ${br.label || ''}`) ? 'pusher' : (/피벗|pivot/i.test(`${br.id || ''} ${br.label || ''}`) ? 'pivot' : 'popup'));
          if (bKind === 'popup') {
            const inDeg = trackDirDegAt(tr, br.at ?? 1);
            const outDeg = trackDirDegAt(trackMap.get(br.to), br.toPos ?? 0);
            if (inDeg !== null && outDeg !== null) {
              const raw = Math.abs(outDeg - inDeg) % 360;
              const diff = Math.min(raw, 360 - raw);
              const orthoErr = Math.min(diff, Math.abs(diff - 90), Math.abs(diff - 180));
              if (orthoErr > 12) {
                warnings.push(`flow.track '${tr.id}' branches[${bi}]('${br.label || br.to}'): 팝업 소터 분기 각도(${diff.toFixed(1)}°)가 직교(0°/±90°)를 ${orthoErr.toFixed(1)}° 벗어납니다. 대각선 대신 직교 배치하세요.`);
              }
            }
          }
        }
      }
    }
    for (const [mi, mv] of (Array.isArray(flow.movers) ? flow.movers : []).entries()) {
      if (!mv) continue;
      const mLabel = mv.id || `movers[${mi}]`;
      if (mv.rackId && !rackIds.has(mv.rackId)) errors.push(`flow.mover '${mLabel}'의 rackId('${mv.rackId}') 랙을 찾을 수 없습니다.`);
      if (mv.pickupTrackId && !trackIds.has(mv.pickupTrackId)) errors.push(`flow.mover '${mLabel}'의 pickupTrackId('${mv.pickupTrackId}') 트랙을 찾을 수 없습니다.`);
      if (mv.dropoffTrackId && !trackIds.has(mv.dropoffTrackId)) errors.push(`flow.mover '${mLabel}'의 dropoffTrackId('${mv.dropoffTrackId}') 트랙을 찾을 수 없습니다.`);
      for (const ek of ['xExpr', 'yExpr', 'pickExpr', 'placeExpr']) {
        if (mv[ek]) {
          const r = engine.compilePlantExpr(mv[ek]);
          if (r.error) errors.push(`flow.mover '${mLabel}' ${ek} 수식 오류: ${r.error}`);
        }
      }
    }
    for (const [ei, em] of (Array.isArray(flow.emitters) ? flow.emitters : []).entries()) {
      if (!em) continue;
      const eLabel = em.id || `emitters[${ei}]`;
      if (em.trackId && !trackIds.has(em.trackId)) {
        errors.push(`flow.emitter '${eLabel}'의 trackId('${em.trackId}') 트랙을 찾을 수 없습니다.`);
      }
    }
  }
  for (const [ci, ctrl] of (Array.isArray(plantData.controls) ? plantData.controls : []).entries()) {
    if (!ctrl || !ctrl.type) continue;
    if (String(ctrl.type).toLowerCase() === 'spawn' && ctrl.trackId && !trackIds.has(ctrl.trackId)) {
      errors.push(`controls[${ci}] ('${ctrl.label || 'spawn'}')의 trackId('${ctrl.trackId}') 트랙을 찾을 수 없습니다.`);
    }
  }
  for (const [ri, resp] of (Array.isArray(plantData.responders) ? plantData.responders : []).entries()) {
    if (!resp) continue;
    const rLabel = resp.id || `responders[${ri}]`;
    if (resp.when) {
      const r = engine.compilePlantExpr(resp.when);
      if (r.error) errors.push(`responder '${rLabel}' when 수식 오류: ${r.error}`);
    }
    for (const [wi, w] of (Array.isArray(resp.writes) ? resp.writes : []).entries()) {
      if (w && w.expr !== undefined) {
        const r = engine.compilePlantExpr(w.expr);
        if (r.error) errors.push(`responder '${rLabel}' writes[${wi}].expr 수식 오류: ${r.error}`);
      }
    }
  }
  for (const [fi, fr] of (Array.isArray(plantData.faultRules) ? plantData.faultRules : []).entries()) {
    if (!fr) continue;
    const fLabel = fr.id || `faultRules[${fi}]`;
    if (fr.when) {
      const r = engine.compilePlantExpr(fr.when);
      if (r.error) errors.push(`faultRule '${fLabel}' when 수식 오류: ${r.error}`);
    }
  }
  for (const [si, sd] of (Array.isArray(plantData.safetyDevices) ? plantData.safetyDevices : []).entries()) {
    if (!sd) continue;
    const sLabel = sd.id || `safetyDevices[${si}]`;
    if (sd.guardedExpr) {
      const r = engine.compilePlantExpr(sd.guardedExpr);
      if (r.error) errors.push(`safetyDevice '${sLabel}' guardedExpr 수식 오류: ${r.error}`);
    }
  }
  for (const [si, st] of (Array.isArray(plantData.stations) ? plantData.stations : []).entries()) {
    if (!st) continue;
    const stLabel = st.id || `stations[${si}]`;
    if (flow && typeof flow === 'object') {
      if (st.trackId && !trackIds.has(st.trackId)) errors.push(`station '${stLabel}' trackId('${st.trackId}') 트랙을 찾을 수 없습니다.`);
      if (st.pickTrackId && !trackIds.has(st.pickTrackId)) errors.push(`station '${stLabel}' pickTrackId('${st.pickTrackId}') 트랙을 찾을 수 없습니다.`);
      if (st.placeTrackId && !trackIds.has(st.placeTrackId)) errors.push(`station '${stLabel}' placeTrackId('${st.placeTrackId}') 트랙을 찾을 수 없습니다.`);
    }
  }

  // 2c. Flow 2D layout overlap hygiene warnings (mover homes & widget vs rack/track)
  if (flow && typeof flow === 'object') {
    const mvStates = Object.values(engine.plantState?.flow?.moverStates || {});
    for (let i = 0; i < mvStates.length; i++) {
      for (let j = i + 1; j < mvStates.length; j++) {
        if (Math.hypot(mvStates[i].x - mvStates[j].x, mvStates[i].y - mvStates[j].y) < 28) {
          warnings.push(`flow.movers[${i}]와 [${j}]의 초기 위치(${Math.round(mvStates[i].x)},${Math.round(mvStates[i].y)})가 겹칩니다. homeX/homeY를 분리해 주세요.`);
        }
      }
    }
    if (vis && Array.isArray(vis.widgets)) {
      const rackBoxes = (Array.isArray(flow.racks) ? flow.racks : []).map(rk => {
        const cols = Math.max(1, Number(rk.cols) || 6), rows = Math.max(1, Number(rk.rows) || 4);
        const cellW = Math.max(20, Number(rk.cellW) || 46), cellH = Math.max(20, Number(rk.cellH) || 34), gap = Math.max(2, Number(rk.gap) || 4);
        const rx = Number(rk.x ?? 380), ry = Number(rk.y ?? 40);
        return { id: rk.id || 'rack', x: rx, y: ry, w: Number(rk.padX ?? 10) * 2 + cols * cellW + (cols - 1) * gap, h: Number(rk.padY ?? 24) + 10 + rows * cellH + (rows - 1) * gap };
      });
      vis.widgets.forEach((w, wi) => {
        if (!w || !w.type) return;
        const wx = Number(w.x ?? 0), wy = Number(w.y ?? 0), ww = Number(w.w ?? 28), wh = Number(w.h ?? 28);
        for (const rb of rackBoxes) {
          if (wx < rb.x + rb.w && wx + ww > rb.x && wy < rb.y + rb.h && wy + wh > rb.y) {
            warnings.push(`visual.widgets[${wi}] ('${w.label || w.type}')가 flow.rack '${rb.id}' 영역과 겹칩니다.`);
          }
        }
      });
    }
  }

  // 3. Cross-check PLC X/Y devices vs sim/plant.json devices
  const devRefs = collectPlantDeviceRefs(plantData, engine);
  const plantIoSet = new Set();
  for (const ref of devRefs) {
    const parsed = parseDeviceToken(ref.dev);
    if (!parsed) {
      warnings.push(`${ref.where}: 유효하지 않은 디바이스 이름 '${ref.dev}'`);
    } else if (parsed.prefix === 'X' || parsed.prefix === 'Y') {
      plantIoSet.add(parsed.norm);
    }
  }
  const used = engine.discoverDevices(layers.filter(l => l.execType !== 'FB'), getLayerIl, resolveFn);
  const pouIoSet = new Set([...(used.inputs || []), ...(used.outputs || [])]);
  const unmappedPouIO = hasPlantFile && plantData.enabled !== false
    ? Array.from(pouIoSet).filter(d => !plantIoSet.has(d))
    : [];
  const unmappedPlantIO = Array.from(plantIoSet).filter(d => !pouIoSet.has(d));
  if (unmappedPouIO.length > 0) {
    warnings.push(`POU에서 사용 중이지만 sim/plant.json에 연결되지 않은 X/Y: ${unmappedPouIO.join(', ')}`);
  }
  if (unmappedPlantIO.length > 0) {
    warnings.push(`sim/plant.json에 정의됐지만 POU에서 쓰지 않는 X/Y: ${unmappedPlantIO.join(', ')}`);
  }

  const curLadderSig = computeLadderSyncMeta(layers, globalLabels);
  const savedSig = plantData.meta && typeof plantData.meta === 'object' ? (plantData.meta.ladderSig || '') : '';
  const hasPlantContent = hasPlantFile && (
    rules.length > 0 || Boolean(plantData.process) || Boolean(plantData.flow) ||
    Boolean(plantData.visual) || (Array.isArray(plantData.controls) && plantData.controls.length > 0) ||
    (Array.isArray(plantData.responders) && plantData.responders.length > 0)
  );
  const plantStale = hasPlantContent && (
    (savedSig && savedSig !== curLadderSig) ||
    (!savedSig && (unmappedPouIO.length > 0 || unmappedPlantIO.length > 0))
  );

  return {
    errors,
    warnings,
    boundsIssues,
    missingRuleRefs,
    unmappedPouIO,
    unmappedPlantIO,
    plantStale,
    ladderSig: curLadderSig
  };
}

function parseCliOptions(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let ladderOnly = false;
  let margin = false;
  let determinismCheck = false;
  let seed = 1337;
  let targetArg = null;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i] || '');
    if (a === '--ladder-only' || a === '--il-only') ladderOnly = true;
    else if (a === '--margin') margin = true;
    else if (a === '--determinism-check') determinismCheck = true;
    else if (a === '--seed' && i + 1 < args.length) {
      const parsed = parseInt(args[++i], 10);
      if (Number.isFinite(parsed)) seed = parsed;
    } else if (a.startsWith('--seed=')) {
      const parsed = parseInt(a.slice(7), 10);
      if (Number.isFinite(parsed)) seed = parsed;
    } else if (!a.startsWith('--') && !targetArg) {
      targetArg = a;
    }
  }
  return { ladderOnly, margin, determinismCheck, seed, targetArg };
}

async function main() {
  const cliOpts = parseCliOptions(process.argv.slice(2));
  const ladderOnly = cliOpts.ladderOnly;
  const projectDir = path.resolve(cliOpts.targetArg || path.join(__dirname, '..', 'projects', 'current'));
  const projectJsonPath = path.join(projectDir, 'project.json');
  const plantJsonPath = path.join(projectDir, 'sim', 'plant.json');
  const scenarioJsonPath = path.join(projectDir, 'sim', 'scenario.json');
  const ioSpecJsonPath = path.join(projectDir, 'sim', 'io_spec.json');

  let joltMod = null;
  if (!ladderOnly) {
    try {
      const kernelPath = path.resolve(__dirname, '..', 'sim', 'jolt_plant_kernel.js');
      if (fs.existsSync(kernelPath)) {
        const { loadGxJoltModule } = require(kernelPath);
        if (typeof loadGxJoltModule === 'function') {
          joltMod = await loadGxJoltModule();
        }
      }
    } catch { joltMod = null; }
  }

  if (!fs.existsSync(projectJsonPath)) {
    const out = {
      passed: false,
      projectDir,
      error: `project.json not found at ${projectJsonPath}`
    };
    console.log(JSON.stringify(out, null, 2));
    process.exit(1);
  }

  let project = {};
  try {
    project = JSON.parse(readUtf8NoBom(projectJsonPath));
  } catch (err) {
    console.log(JSON.stringify({ passed: false, projectDir, error: 'project.json parse error: ' + err.message }, null, 2));
    process.exit(1);
  }

  const globalLabels = Array.isArray(project.globalLabels) ? project.globalLabels : [];
  const rawPous = Array.isArray(project.pous) ? project.pous : [];
  const pouDir = path.join(projectDir, 'pou');
  const listedFiles = new Set();

  const layers = rawPous.map((p, idx) => {
    const safeName = String(p.name || `POU_${idx + 1}`).trim();
    const relFile = p.file ? String(p.file) : path.join('pou', `${safeName}.il`);
    const absFile = path.isAbsolute(relFile) ? relFile : path.join(projectDir, relFile);
    listedFiles.add(path.basename(absFile).toLowerCase());
    let ilCode = typeof p.ilCode === 'string' ? p.ilCode : '';
    if (fs.existsSync(absFile)) {
      ilCode = readUtf8NoBom(absFile);
    }
    return {
      id: p.id || `pou_${safeName.toLowerCase()}`,
      name: safeName,
      execType: normalizeExecType(p.execType),
      file: relFile.replace(/\\/g, '/'),
      ilCode,
      localLabels: Array.isArray(p.localLabels) ? p.localLabels : [],
      unlisted: false
    };
  });

  if (fs.existsSync(pouDir)) {
    for (const fname of fs.readdirSync(pouDir)) {
      if (!fname.toLowerCase().endsWith('.il')) continue;
      if (listedFiles.has(fname.toLowerCase())) continue;
      const absFile = path.join(pouDir, fname);
      const baseName = path.basename(fname, path.extname(fname));
      const guessedType = /^FB_/i.test(baseName) ? 'FB' : (/^INIT/i.test(baseName) ? 'INITIAL' : 'SCAN');
      layers.push({
        id: `pou_${baseName.toLowerCase()}`,
        name: baseName,
        execType: guessedType,
        file: `pou/${fname}`,
        ilCode: readUtf8NoBom(absFile),
        localLabels: [],
        unlisted: true
      });
    }
  }

  const fbNamesSet = new Set(layers.filter(l => l.execType === 'FB').map(l => l.name.toUpperCase()));
  const resolveFn = createLayerResolver(globalLabels);
  const activeCoilWriters = new Map();

  let totalErrors = 0;
  let totalWarnings = 0;
  let totalSteps = 0;
  const pouReports = [];

  for (const lbl of globalLabels) {
    const nm = String(lbl && lbl.name ? lbl.name : '').trim();
    if (nm && isPhysicalOrIndexedToken(nm)) {
      totalWarnings++;
      if (!project._labelCollisionWarnings) project._labelCollisionWarnings = [];
      project._labelCollisionWarnings.push(`글로벌 라벨에 물리/인덱스 디바이스 이름 '${nm}'이(가) 등록되어 있습니다 (제거 권장).`);
    }
  }

  if (layers.length === 0) {
    totalErrors++;
    pouReports.push({ name: '(none)', execType: 'SCAN', errors: ['POU가 하나도 정의되어 있지 않습니다.'], warnings: [], steps: 0, rungs: 0 });
  }

  for (const layer of layers) {
    const rep = lintPouLayer(layer, fbNamesSet, resolveFn, activeCoilWriters);
    if (layer.unlisted) {
      rep.warnings.unshift(`pou/${path.basename(layer.file)} 파일이 project.json 목록에 누락되어 자동 감지되었습니다.`);
    }
    if (layer.execType === 'FB') {
      const prefix = layer.name.replace(/^FB_?/i, '') || layer.name;
      const callRe = new RegExp(`^\\s*FB\\s+${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*`, 'im');
      const called = layers.some(l => l.execType !== 'FB' && callRe.test(l.ilCode || ''));
      if (!called) {
        rep.warnings.push(`FB '${layer.name}'이(가) 정의만 되어 있고 어떤 POU에서도 호출되지 않습니다 (예: FB ${prefix}_1 … ENDFB).`);
      }
      if (!layer.localLabels || layer.localLabels.length === 0) {
        rep.warnings.push(`FB '${layer.name}'의 입출력 핀(localLabels)이 비어 있습니다. project.json에 핀을 등록하세요.`);
      }
    }
    totalErrors += rep.errors.length;
    totalWarnings += rep.warnings.length;
    totalSteps += rep.steps;
    pouReports.push({
      id: layer.id,
      name: layer.name,
      execType: layer.execType,
      file: layer.file,
      steps: rep.steps,
      rungs: rep.rungs,
      hasEnd: rep.hasEnd,
      errors: rep.errors,
      warnings: rep.warnings
    });
  }

  // Cross-POU semantic & Factory I/O polarity checks
  const semanticWarnings = [];
  const ioSpecNcSet = new Set();
  const ioSpecNoSet = new Set();
  const ioSpecAllDevs = new Set();
  if (fs.existsSync(ioSpecJsonPath)) {
    try {
      const ioSpecObj = JSON.parse(readUtf8NoBom(ioSpecJsonPath));
      for (const t of (Array.isArray(ioSpecObj?.tags) ? ioSpecObj.tags : [])) {
        const d = String(t?.device || '').trim().toUpperCase();
        if (!d) continue;
        ioSpecAllDevs.add(d);
        const c = String(t.contact || t.polarity || '').toUpperCase();
        if (c === 'NC') ioSpecNcSet.add(d);
        else if (c === 'NO') ioSpecNoSet.add(d);
      }
    } catch {}
  }

  const modbusMapPath = path.join(projectDir, 'sim', 'modbus_map.json');
  const factoryIoScenePath = path.join(projectDir, 'sim', 'factoryio_scene.json');
  let modbusEntries = [];
  if (fs.existsSync(modbusMapPath)) {
    try {
      const mRaw = JSON.parse(readUtf8NoBom(modbusMapPath));
      modbusEntries = Array.isArray(mRaw) ? mRaw : (Array.isArray(mRaw?.mapping) ? mRaw.mapping : (Array.isArray(mRaw?.items) ? mRaw.items : []));
      for (const m of modbusEntries) {
        const d = String(m?.device || '').trim().toUpperCase();
        const pol = String(m?.polarity || '').trim().toUpperCase();
        if (d && pol === 'NC') ioSpecNcSet.add(d);
        else if (d && pol === 'NO') ioSpecNoSet.add(d);
      }
    } catch {}
  }

  let fioSceneData = null;
  if (fs.existsSync(factoryIoScenePath)) {
    try {
      fioSceneData = JSON.parse(readUtf8NoBom(factoryIoScenePath));
    } catch {}
  } else {
    try {
      const scanDirs = [path.join(projectDir, 'sim'), projectDir];
      let foundFioPath = '';
      for (const sd of scanDirs) {
        if (!fs.existsSync(sd)) continue;
        const hit = fs.readdirSync(sd).find(f => f.toLowerCase().endsWith('.factoryio'));
        if (hit) { foundFioPath = path.join(sd, hit); break; }
      }
      if (foundFioPath) {
        const xmlText = readUtf8NoBom(foundFioPath);
        const keyMap = new Map();
        const objMatches = xmlText.matchAll(/<Object\b[\s\S]*?<\/Object>/gi);
        for (const om of objMatches) {
          const block = om[0];
          const pfMatch = block.match(/<Proxy\b[^>]*PrefabName="([^"]+)"/i);
          const prefab = pfMatch ? pfMatch[1] : '';
          let pol = '';
          if (/RetroreflectivePhotoelectric|ThroughBeamPhotoelectric|EmergencyStop|StopPushButton/i.test(prefab)) pol = 'NC';
          else if (/Diffuse|Inductive|Capacitive|StartPushButton|ResetPushButton|VisionSensor/i.test(prefab)) pol = 'NO';
          for (const ioM of block.matchAll(/<(BinaryInput|BinaryOutput|IntInput|IntOutput|FloatInput|FloatOutput|AnalogueInput|AnalogueOutput)\b([^>]*)>/gi)) {
            const attrs = ioM[2] || '';
            const km = attrs.match(/\bKey="([^"]+)"/i);
            const nm = attrs.match(/\bName="([^"]+)"/i);
            if (km) keyMap.set(km[1], { prefab, name: nm ? nm[1] : '', polarity: pol });
          }
        }
        const bindings = [];
        let bestBlock = null;
        let bestScore = -1;
        for (const dm of xmlText.matchAll(/<(ModbusTCPServer|ModbusTCPClient)\b[\s\S]*?<\/\1>/gi)) {
          const blk = dm[0];
          const keyCnt = (blk.match(/PointIOKey="/gi) || []).length;
          const prio = /^<ModbusTCPServer/i.test(blk) ? 100000 : 0;
          if (keyCnt > 0 && prio + keyCnt > bestScore) {
            bestScore = prio + keyCnt;
            bestBlock = blk;
          }
        }
        if (bestBlock) {
          for (const bm of bestBlock.matchAll(/<(BitInput|DiscreteInput|BitOutput|Coil|NumericInput|InputRegister|NumericOutput|HoldingRegister)(\d+)\b[^>]*PointIOKey="([^"]+)"/gi)) {
            const tagKind = bm[1].toLowerCase();
            const addr = Number(bm[2]);
            const meta = keyMap.get(bm[3]);
            const rawName = meta ? String(meta.name || '').trim() : '';
            const dev = /^(?:[XYBWMRLDF]|SM|SD|SB|SW|ZR|TS|TC|CS|CC|TN|CN)\d+[A-F0-9]*$/i.test(rawName) ? rawName.toUpperCase() : '';
            const area = (tagKind === 'bitinput' || tagKind === 'discreteinput') ? 'discrete_input'
              : (tagKind === 'bitoutput' || tagKind === 'coil') ? 'coil'
              : (tagKind === 'numericinput' || tagKind === 'inputregister') ? 'input_reg'
              : 'holding_reg';
            bindings.push({ driverTag: `${bm[1]}${addr}`, area, address: addr, device: dev, polarity: meta ? meta.polarity : '' });
          }
        }
        if (bindings.length > 0) fioSceneData = { fileName: path.basename(foundFioPath), bindings };
      }
    } catch {}
  }
  if (fioSceneData) {
    for (const b of (Array.isArray(fioSceneData?.bindings) ? fioSceneData.bindings : [])) {
      const d = String(b?.device || '').trim().toUpperCase();
      const pol = String(b?.polarity || '').trim().toUpperCase();
      if (d && pol === 'NC') ioSpecNcSet.add(d);
      else if (d && pol === 'NO') ioSpecNoSet.add(d);
    }
  }

  const xUsageByDev = new Map();
  for (const layer of layers) {
    if (layer.execType === 'FB' || layer.execType === 'STANDBY') continue;
    const lines = String(layer.ilCode || '').split(/\r?\n/);
    for (const raw of lines) {
      const semi = raw.indexOf(';');
      const instr = (semi >= 0 ? raw.slice(0, semi) : raw).replace(/^\[|\]$/g, '').trim();
      if (!instr || /^(;\*|\/\/|;|\*)/.test(raw.trim())) continue;
      const parts = instr.split(/\s+/);
      const op = (parts[0] || '').toUpperCase();
      if (!/^(LD|AND|OR)(I|P|F)?$/.test(op) || parts.length < 2) continue;
      const resolvedDev = String(resolveFn(parts[1], layer) || '').trim().toUpperCase();
      if (!/^X[0-9A-F]+$/.test(resolvedDev)) continue;
      let rec = xUsageByDev.get(resolvedDev);
      if (!rec) { rec = new Map(); xUsageByDev.set(resolvedDev, rec); }
      let pRec = rec.get(layer.name);
      if (!pRec) { pRec = { no: 0, nc: 0, rise: 0, fall: 0 }; rec.set(layer.name, pRec); }
      if (op.endsWith('P')) pRec.rise++;
      else if (op.endsWith('F')) pRec.fall++;
      else if (op.endsWith('I')) pRec.nc++;
      else pRec.no++;
    }
  }

  for (const [dev, pouMap] of xUsageByDev.entries()) {
    const riseOnlyPous = [];
    const fallOnlyPous = [];
    const noOnlyPous = [];
    for (const [pName, st] of pouMap.entries()) {
      if (st.rise > 0 && st.fall === 0 && st.nc === 0) riseOnlyPous.push(pName);
      if (st.fall > 0 && st.rise === 0 && st.no === 0) fallOnlyPous.push(pName);
      if (st.no > 0 && st.nc === 0 && st.rise === 0 && st.fall === 0) noOnlyPous.push(pName);
    }
    if (ioSpecNcSet.has(dev) && riseOnlyPous.length > 0) {
      semanticWarnings.push(`입력 '${dev}'는 NC(B접점: 평소1/감지0)인데 ${riseOnlyPous.join(', ')}에서 상승엣지(LDP/ANDP)만 사용되었습니다 (도착 감지는 LDF/ANDF 또는 LDI/ANI인지 확인).`);
    }
    if (ioSpecNoSet.has(dev) && fallOnlyPous.length > 0) {
      semanticWarnings.push(`입력 '${dev}'는 NO(A접점: 평소0/감지1)인데 ${fallOnlyPous.join(', ')}에서 하강엣지(LDF/ANDF)만 사용되었습니다 (도착 감지는 LDP/ANDP 또는 LD/AND인지 확인).`);
    }
    if (fallOnlyPous.length > 0 && (riseOnlyPous.length > 0 || noOnlyPous.length > 0)) {
      const otherPous = [...riseOnlyPous, ...noOnlyPous];
      semanticWarnings.push(`입력 '${dev}'의 접점 극성이 POU 간 혼용되었습니다: [${fallOnlyPous.join(', ')}]=LDF/ANDF(하강) vs [${otherPous.join(', ')}]=LD/AND/LDP.`);
    }
  }

  const contractAllSet = new Set();
  for (const d of ioSpecNcSet) {
    if (/^(?:[XYMDWRB][0-9A-F]+)$/.test(d)) contractAllSet.add(d);
  }
  for (const d of ioSpecAllDevs) {
    if (/^(?:[XYMDWRB][0-9A-F]+)$/.test(d)) contractAllSet.add(d);
  }

  const modbusAddrOwner = new Map();
  const modbusDevAddrs = new Map();
  const addressConflicts = [];
  for (const m of modbusEntries) {
    const d = String(m?.device || '').trim().toUpperCase();
    const area = String(m?.area || '').trim().toLowerCase();
    const addr = Number(m?.address);
    if (!d || !area || !Number.isInteger(addr) || addr < 0) continue;
    if (/^(?:[XYMDWRB][0-9A-F]+)$/.test(d)) contractAllSet.add(d);
    const addrKey = `${area}:${addr}`;
    if (!modbusAddrOwner.has(addrKey)) modbusAddrOwner.set(addrKey, new Set());
    modbusAddrOwner.get(addrKey).add(d);
    if (!modbusDevAddrs.has(d)) modbusDevAddrs.set(d, []);
    modbusDevAddrs.get(d).push(addrKey);
  }
  for (const [addrKey, devSet] of modbusAddrOwner.entries()) {
    if (devSet.size > 1) {
      addressConflicts.push(`${addrKey} -> [${Array.from(devSet).join(', ')}]`);
    }
  }
  if (addressConflicts.length > 0) {
    semanticWarnings.push(`sim/modbus_map.json 동일 (area, address) 충돌 (${addressConflicts.length}건): ${addressConflicts.slice(0, 6).join(' | ')}`);
  }

  const usedAllDevsSet = new Set();
  const usedXySet = new Set();
  for (const layer of layers) {
    const lines = String(layer.ilCode || '').split(/\r?\n/);
    for (const raw of lines) {
      const semi = raw.indexOf(';');
      const instr = (semi >= 0 ? raw.slice(0, semi) : raw).replace(/^\[|\]$/g, '').trim();
      if (!instr || /^(;\*|\/\/|;|\*)/.test(raw.trim())) continue;
      for (const tok of instr.split(/[\s,()]+/)) {
        const resTok = String(resolveFn(tok, layer) || '').trim().toUpperCase();
        if (/^(?:[XYMDWRB][0-9A-F]+)$/.test(resTok)) {
          usedAllDevsSet.add(resTok);
          if (/^[XY][0-9A-F]+$/.test(resTok)) usedXySet.add(resTok);
        }
      }
    }
  }

  if (contractAllSet.size > 0) {
    const missingFromPou = Array.from(contractAllSet).filter(d => !usedAllDevsSet.has(d));
    if (missingFromPou.length > 0) {
      const xyMissing = missingFromPou.filter(d => /^[XY]/.test(d));
      const dmMissing = missingFromPou.filter(d => /^[DMWRB]/.test(d));
      if (xyMissing.length > 0) {
        const head = xyMissing.slice(0, 15).join(', ');
        const suffix = xyMissing.length > 15 ? ` 외 ${xyMissing.length - 15}개` : '';
        semanticWarnings.push(`sim/io_spec 또는 sim/modbus_map에 정의되었으나 어떤 POU에서도 미사용된 물리 I/O (${xyMissing.length}개): ${head}${suffix}`);
      }
      if (dmMissing.length > 0) {
        const head = dmMissing.slice(0, 15).join(', ');
        const suffix = dmMissing.length > 15 ? ` 외 ${dmMissing.length - 15}개` : '';
        semanticWarnings.push(`sim/modbus_map(또는 io_spec)에 정의된 D/M 레지스터 중 POU 미사용 항목 (${dmMissing.length}개): ${head}${suffix}`);
      }
    }
  }

  if (modbusEntries.length > 0) {
    const unmappedPouXy = Array.from(usedXySet).filter(d => !modbusDevAddrs.has(d));
    if (unmappedPouXy.length > 0) {
      const head = unmappedPouXy.slice(0, 15).join(', ');
      const suffix = unmappedPouXy.length > 15 ? ` 외 ${unmappedPouXy.length - 15}개` : '';
      semanticWarnings.push(`POU에서 사용 중이나 sim/modbus_map.json에 누락된 물리 I/O (${unmappedPouXy.length}개): ${head}${suffix}`);
    }
    const fioAllDevs = new Set(
      (Array.isArray(fioSceneData?.bindings) ? fioSceneData.bindings : [])
        .map(b => String(b?.device || '').trim().toUpperCase())
        .filter(Boolean)
    );
    const pouUsedSceneDmMissing = Array.from(usedAllDevsSet).filter(d => /^[DM]/.test(d) && (fioAllDevs.has(d) || ioSpecAllDevs.has(d)) && !modbusDevAddrs.has(d));
    if (pouUsedSceneDmMissing.length > 0) {
      semanticWarnings.push(`POU와 Factory I/O(또는 io_spec) 양쪽에 존재하나 sim/modbus_map.json에 누락된 D/M 디바이스 (${pouUsedSceneDmMissing.length}개): ${pouUsedSceneDmMissing.slice(0, 12).join(', ')}`);
    }
  }

  let modbusDiagnostics = null;
  if (fioSceneData) {
    const sceneBindings = Array.isArray(fioSceneData.bindings) ? fioSceneData.bindings : [];
    const plcBound = sceneBindings.filter(b => Boolean(String(b?.device || '').trim()));
    const missingSceneTags = [];
    for (const b of plcBound) {
      const d = String(b.device).trim().toUpperCase();
      const area = String(b.area || '').trim().toLowerCase();
      const addr = Number(b.address);
      const ownerSet = modbusAddrOwner.get(`${area}:${addr}`);
      if (!ownerSet || !ownerSet.has(d)) {
        missingSceneTags.push(`${b.driverTag || `${area}:${addr}`}:${d}`);
      }
    }
    if (missingSceneTags.length > 0) {
      semanticWarnings.push(`.factoryio 씬(${fioSceneData.fileName || 'scene'}) 대비 sim/modbus_map.json 누락 포인트 (${missingSceneTags.length}/${plcBound.length}개): ${missingSceneTags.slice(0, 12).join(', ')}`);
    }
    modbusDiagnostics = {
      sceneFile: fioSceneData.fileName || '',
      totalDriverBindings: sceneBindings.length,
      plcBoundCount: plcBound.length,
      mappedCount: modbusEntries.length,
      missingFromModbusMap: missingSceneTags,
      addressConflicts,
      multiBindDevices: Array.from(modbusDevAddrs.entries()).filter(([, a]) => a.length > 1).map(([d, a]) => `${d}(${a.length})`)
    };
  }

  if (fs.existsSync(modbusMapPath) && /Q02/i.test(String(project.plcType || ''))) {
    semanticWarnings.push(`sim/modbus_map.json(Factory I/O/Modbus 연동)이 있으나 project.plcType='${project.plcType}'입니다. GX2/MX OPC 이더넷 연동 시 QCPU (Q mode) Q03UDE 권장.`);
  }
  totalWarnings += semanticWarnings.length;

  let plantData = { enabled: true, rules: [], process: null, visual: null, controls: null, flow: null, responders: null, faultRules: null, safetyDevices: null, stations: null, ioRoles: null, meta: null };
  let plantLoadError = null;
  if (!ladderOnly && fs.existsSync(plantJsonPath)) {
    try {
      const parsed = JSON.parse(readUtf8NoBom(plantJsonPath));
      if (Array.isArray(parsed)) {
        plantData = { enabled: true, rules: parsed, process: null, visual: null, controls: null, flow: null, responders: null, faultRules: null, safetyDevices: null, stations: null, meta: null };
      } else if (parsed && typeof parsed === 'object') {
        const visualObj = parsed.visual && typeof parsed.visual === 'object' ? parsed.visual : null;
        if (visualObj && visualObj.widgets !== undefined && !Array.isArray(visualObj.widgets)) {
          throw new Error('sim/plant.json visual.widgets must be an array');
        }
        if (visualObj && visualObj.shapes !== undefined && !Array.isArray(visualObj.shapes)) {
          throw new Error('sim/plant.json visual.shapes must be an array');
        }
        if (parsed.controls !== undefined && !Array.isArray(parsed.controls)) {
          throw new Error('sim/plant.json controls must be an array');
        }
        if (parsed.flow !== undefined && (parsed.flow === null || typeof parsed.flow !== 'object' || Array.isArray(parsed.flow))) {
          throw new Error('sim/plant.json flow must be an object');
        }
        if (parsed.responders !== undefined && !Array.isArray(parsed.responders)) {
          throw new Error('sim/plant.json responders must be an array');
        }
        if (parsed.faultRules !== undefined && !Array.isArray(parsed.faultRules)) {
          throw new Error('sim/plant.json faultRules must be an array');
        }
        if (parsed.safetyDevices !== undefined && !Array.isArray(parsed.safetyDevices)) {
          throw new Error('sim/plant.json safetyDevices must be an array');
        }
        if (parsed.stations !== undefined && !Array.isArray(parsed.stations)) {
          throw new Error('sim/plant.json stations must be an array');
        }
        plantData = {
          enabled: parsed.enabled !== false,
          rules: Array.isArray(parsed.rules) ? parsed.rules : [],
          process: parsed.process && typeof parsed.process === 'object' ? parsed.process : null,
          visual: visualObj,
          controls: Array.isArray(parsed.controls) ? parsed.controls : null,
          flow: parsed.flow && typeof parsed.flow === 'object' ? parsed.flow : null,
          responders: Array.isArray(parsed.responders) ? parsed.responders : null,
          faultRules: Array.isArray(parsed.faultRules) ? parsed.faultRules : null,
          safetyDevices: Array.isArray(parsed.safetyDevices) ? parsed.safetyDevices : null,
          stations: Array.isArray(parsed.stations) ? parsed.stations : null,
          ioRoles: (parsed.ioRoles && typeof parsed.ioRoles === 'object' && !Array.isArray(parsed.ioRoles)) ? parsed.ioRoles : null,
          meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : null
        };
      }
    } catch (err) {
      plantLoadError = 'sim/plant.json parse error: ' + err.message;
      totalErrors++;
    }
  }

  let scenarioData = null;
  let scenarioLoadError = null;
  if (!ladderOnly && fs.existsSync(scenarioJsonPath)) {
    try {
      scenarioData = JSON.parse(readUtf8NoBom(scenarioJsonPath));
    } catch (err) {
      scenarioLoadError = 'sim/scenario.json parse error: ' + err.message;
      totalErrors++;
    }
  }

  let hmiReport = null;
  const hmiJsonPath = path.join(projectDir, 'sim', 'hmi.json');
  if (fs.existsSync(hmiJsonPath)) {
    const hmiWarnings = [];
    let pageCount = 0;
    let widgetCount = 0;
    let loadErr = null;
    try {
      const hmiParsed = JSON.parse(readUtf8NoBom(hmiJsonPath));
      if (!hmiParsed || typeof hmiParsed !== 'object' || !Array.isArray(hmiParsed.pages)) {
        hmiWarnings.push('sim/hmi.json 최상위에 pages 배열이 필요합니다.');
      } else {
        pageCount = hmiParsed.pages.length;
        const validTypes = new Set(['alarm_banner', 'button', 'lamp', 'numeric', 'gauge', 'bar', 'rack_grid', 'multi_state', 'section', 'text']);
        for (const [pi, pg] of hmiParsed.pages.entries()) {
          if (!pg || typeof pg !== 'object' || !Array.isArray(pg.widgets)) {
            hmiWarnings.push(`sim/hmi.json pages[${pi}]에 widgets 배열이 없습니다.`);
            continue;
          }
          for (const [wi, w] of pg.widgets.entries()) {
            widgetCount++;
            const wt = String(w?.type || '').toLowerCase();
            if (!validTypes.has(wt)) {
              hmiWarnings.push(`sim/hmi.json pages[${pi}].widgets[${wi}] 알 수 없는 type '${w?.type || ''}'.`);
            }
            if (w?.dev && !/^(?:[XYMLBRDF]|SM|SD|SB|SW|ZR|TS|TC|CS|CC|TN|CN|[TC])\d+[A-F0-9]*$/i.test(String(w.dev).trim())) {
              hmiWarnings.push(`sim/hmi.json pages[${pi}].widgets[${wi}] 잘못된 디바이스 토큰 '${w.dev}'.`);
            }
          }
        }
      }
    } catch (err) {
      loadErr = 'sim/hmi.json parse error: ' + err.message;
      totalErrors++;
    }
    totalWarnings += hmiWarnings.length;
    hmiReport = { exists: true, pageCount, widgetCount, error: loadErr, warnings: hmiWarnings };
  }

  const getLayerIl = (l) => (l && typeof l.ilCode === 'string' ? l.ilCode : 'END');
  const engine = new PlcSimulatorEngine();
  if (joltMod) engine.setJoltModule(joltMod);
  engine.setSeed(cliOpts.seed);
  const hasIoSpec = fs.existsSync(ioSpecJsonPath);
  let plantReport = { errors: [], warnings: [], boundsIssues: [], missingRuleRefs: [], unmappedPouIO: [], unmappedPlantIO: [], plantStale: false, ladderSig: computeLadderSyncMeta(layers, globalLabels) };
  const smokeExecuted = new Set();
  let skippedSimulation = ladderOnly;
  let smokeFaults = [];
  let scenarioReport = null;
  let marginTest = null;
  let determinismReport = null;

  if (!ladderOnly) {
    engine.plantEnabled = plantData.enabled !== false;
    engine.plantRules = plantData.rules.map((r, i) => ({ ...r, id: r.id || `plant_${i + 1}`, position: 0 }));
    engine.plantProcess = plantData.process ? JSON.parse(JSON.stringify(plantData.process)) : null;
    engine.plantVisual = plantData.visual ? JSON.parse(JSON.stringify(plantData.visual)) : null;
    engine.plantControls = Array.isArray(plantData.controls) ? JSON.parse(JSON.stringify(plantData.controls)) : null;
    engine.plantFlow = plantData.flow ? JSON.parse(JSON.stringify(plantData.flow)) : null;
    engine.plantResponders = Array.isArray(plantData.responders) ? JSON.parse(JSON.stringify(plantData.responders)) : null;
    engine.plantFaultRules = Array.isArray(plantData.faultRules) ? JSON.parse(JSON.stringify(plantData.faultRules)) : null;
    engine.plantSafetyDevices = Array.isArray(plantData.safetyDevices) ? JSON.parse(JSON.stringify(plantData.safetyDevices)) : null;
    engine.plantStations = Array.isArray(plantData.stations) ? JSON.parse(JSON.stringify(plantData.stations)) : null;
    engine.plantIoRoles = plantData.ioRoles ? JSON.parse(JSON.stringify(plantData.ioRoles)) : null;
    engine.resetPlantState();

    plantReport = inspectPlant(
      plantData,
      engine,
      layers,
      getLayerIl,
      resolveFn,
      fs.existsSync(plantJsonPath),
      globalLabels
    );
    totalErrors += plantReport.errors.length;
    totalWarnings += plantReport.warnings.length;

    if (totalErrors > 0) {
      skippedSimulation = true;
    } else {
      for (let s = 0; s < 5; s++) {
        const exec = engine.stepAllPOUs(layers, getLayerIl, resolveFn, 20);
        for (const name of exec) smokeExecuted.add(name);
      }
      smokeFaults = Array.isArray(engine.plantFaults) ? [...engine.plantFaults] : [];

      if (scenarioData && (Array.isArray(scenarioData.events) || Array.isArray(scenarioData.assertions))) {
        const res = engine.runScenario(scenarioData, layers, getLayerIl, resolveFn, { seed: cliOpts.seed, speedScale: 1.0 });
        scenarioReport = {
          name: res.name,
          passed: res.passed,
          dtMs: res.dtMs,
          seed: res.seed,
          speedScale: res.speedScale,
          totalScans: res.totalScans,
          durationMs: res.durationMs,
          passCount: res.passCount,
          failCount: res.failCount,
          faultCount: res.faultCount || 0,
          abortedByFault: Boolean(res.abortedByFault),
          faults: Array.isArray(res.faults) ? res.faults : [],
          results: res.results
        };
        if (res.oracle) scenarioReport.oracle = res.oracle;
        if (res.feedback) scenarioReport.feedback = res.feedback;

        if (cliOpts.determinismCheck) {
          const res2 = engine.runScenario(scenarioData, layers, getLayerIl, resolveFn, { seed: cliOpts.seed, speedScale: 1.0 });
          const f1 = res.faults && res.faults[0];
          const f2 = res2.faults && res2.faults[0];
          const same = res.passed === res2.passed &&
            (res.faultCount || 0) === (res2.faultCount || 0) &&
            (f1 ? f1.code : null) === (f2 ? f2.code : null) &&
            (f1 ? f1.elapsedMs : null) === (f2 ? f2.elapsedMs : null);
          determinismReport = {
            checked: true,
            seed: cliOpts.seed,
            deterministic: same
          };
        }

        if (cliOpts.margin && res.passed) {
          const scales = [0.85, 1.15];
          const scaleResults = [];
          let failedMargin = null;
          for (const sc of scales) {
            const mr = engine.runScenario(scenarioData, layers, getLayerIl, resolveFn, { seed: cliOpts.seed, speedScale: sc });
            scaleResults.push({
              speedScale: sc,
              passed: mr.passed,
              faultCount: mr.faultCount || 0,
              failCount: mr.failCount || 0
            });
            if (!mr.passed && !failedMargin) {
              failedMargin = mr;
            }
          }
          if (failedMargin) {
            const baseFeedback = failedMargin.feedback || engine.buildFeedbackReport(failedMargin, { faultCode: 'MARGIN_FAIL' });
            const marginDetail = `기본 속도(1.0x)는 통과했으나 속도 ${failedMargin.speedScale}x에서 실패 (${baseFeedback.fault_detail || '타이머/시퀀스 마진 부족'})`;
            const synthFault = {
              tick: failedMargin.faults?.[0]?.tick ?? failedMargin.totalScans ?? 0,
              elapsedMs: failedMargin.faults?.[0]?.elapsedMs ?? baseFeedback.fault_time_ms ?? failedMargin.durationMs ?? 0,
              code: 'MARGIN_FAIL',
              componentId: `speed_${failedMargin.speedScale}x`,
              message: marginDetail,
              recentIoChanges: failedMargin.faults?.[0]?.recentIoChanges || []
            };
            marginTest = {
              enabled: true,
              passed: false,
              failedScale: failedMargin.speedScale,
              detail: marginDetail,
              scales: scaleResults,
              faults: [synthFault],
              feedback: {
                ...baseFeedback,
                verdict: 'FAIL',
                fault_code: 'MARGIN_FAIL',
                fault_detail: marginDetail
              }
            };
          } else {
            marginTest = {
              enabled: true,
              passed: true,
              scales: scaleResults
            };
          }
        } else if (cliOpts.margin) {
          marginTest = {
            enabled: true,
            passed: false,
            skipped: true,
            detail: '1차 기본 속도(1.0x) 검증 실패로 2차 마진 테스트를 건너뛰었습니다.',
            scales: []
          };
        }
      }
    }
  }

  const activeFaults = (marginTest && !marginTest.passed && Array.isArray(marginTest.faults) && marginTest.faults.length > 0)
    ? marginTest.faults
    : (scenarioReport ? scenarioReport.faults : smokeFaults);
  const faultCount = activeFaults.length;
  const determinismOk = !determinismReport || determinismReport.deterministic === true;
  const marginOk = !marginTest || marginTest.passed === true;
  const passed = totalErrors === 0 && faultCount === 0 && determinismOk && marginOk && (scenarioReport === null || scenarioReport.passed === true);

  let feedback = null;
  if (!passed) {
    if (marginTest && marginTest.feedback) {
      feedback = marginTest.feedback;
    } else if (scenarioReport && scenarioReport.feedback && !scenarioReport.passed) {
      feedback = scenarioReport.feedback;
    } else if (smokeFaults.length > 0) {
      feedback = engine.buildFeedbackReport({ passed: false, faults: smokeFaults, durationMs: engine.elapsedMs });
    } else if (totalErrors > 0) {
      const firstErrPou = pouReports.find(p => Array.isArray(p.errors) && p.errors.length > 0);
      feedback = {
        verdict: 'FAIL',
        fault_code: 'IL_SYNTAX_ERROR',
        fault_time_ms: 0,
        fault_detail: firstErrPou ? `${firstErrPou.name}: ${firstErrPou.errors[0]}` : (plantReport.errors[0] || '검증 오류'),
        event_timeline: [],
        entity_snapshot: {},
        diff_constraint: {
          target_pou: firstErrPou ? firstErrPou.name : null,
          suspected_devices: [],
          instruction: '오류가 발생한 POU 라인만 부분 수정하여 summary.errors를 0으로 만드세요.'
        }
      };
    }
  }

  const output = {
    passed,
    projectDir,
    summary: {
      pouCount: layers.length,
      activePouNames: Array.from(smokeExecuted),
      totalSteps,
      globalLabelCount: globalLabels.length,
      ladderOnly,
      hasIoSpec,
      joltPhysicsActive: Boolean(joltMod),
      seed: cliOpts.seed,
      deterministic: determinismReport ? determinismReport.deterministic : null,
      marginPassed: marginTest ? marginTest.passed : null,
      plantStale: Boolean(plantReport.plantStale),
      plantEnabled: engine.plantEnabled,
      plantRuleCount: engine.plantRules.length,
      hasProcess: Boolean(engine.plantProcess),
      hasVisual: Boolean(engine.plantVisual),
      hasControls: Boolean(engine.plantControls && engine.plantControls.length > 0),
      hasFlow: Boolean(engine.plantFlow),
      responderCount: Array.isArray(engine.plantResponders) ? engine.plantResponders.length : 0,
      faultRuleCount: Array.isArray(engine.plantFaultRules) ? engine.plantFaultRules.length : 0,
      errors: totalErrors,
      warnings: totalWarnings,
      faultCount,
      skippedSimulation,
      scenarioPassed: scenarioReport ? scenarioReport.passed : null
    },
    pous: pouReports,
    semanticWarnings,
    ...(modbusDiagnostics ? { modbusDiagnostics } : {}),
    plant: {
      enabled: engine.plantEnabled,
      ruleCount: engine.plantRules.length,
      hasProcess: Boolean(engine.plantProcess),
      hasVisual: Boolean(engine.plantVisual),
      hasControls: Boolean(engine.plantControls && engine.plantControls.length > 0),
      hasFlow: Boolean(engine.plantFlow),
      responderCount: Array.isArray(engine.plantResponders) ? engine.plantResponders.length : 0,
      faultRuleCount: Array.isArray(engine.plantFaultRules) ? engine.plantFaultRules.length : 0,
      error: plantLoadError,
      report: plantReport
    },
    scenario: scenarioReport || (scenarioLoadError ? { passed: false, error: scenarioLoadError } : null),
    ...(hmiReport ? { hmi: hmiReport } : {}),
    ...(marginTest ? { marginTest } : {}),
    ...(determinismReport ? { determinism: determinismReport } : {}),
    ...(feedback ? { feedback } : {})
  };
  if (faultCount > 0) {
    output.faults = activeFaults;
  }

  if (typeof engine._disposeJolt === 'function') engine._disposeJolt();
  console.log(JSON.stringify(output, null, 2));
  process.exit(passed ? 0 : 1);
}

main().catch((err) => {
  console.log(JSON.stringify({ passed: false, error: err ? (err.stack || err.message || String(err)) : 'Unknown error' }, null, 2));
  process.exit(1);
});
