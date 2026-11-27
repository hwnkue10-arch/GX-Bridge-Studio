/**
 * GX-Bridge Studio: Function Block Diagram (FBD) Visual Editor & Bidirectional IL Compiler
 * - Converts GX Works2 IL <-> FBD Node-Wire DAG
 * - Compiles FBD diagrams into standard GX Works2 IL (12-Column Ladder, CSV, PlcSimulatorEngine compatible)
 * - Supports live simulation energize highlighting + drag/wire/zoom/inspector UI
 */
(function (global) {
  'use strict';

  const FBD_OUTPUT_OPS = new Set([
    'OUT', 'OUTH', 'SET', 'RST', 'PLS', 'PLF', 'FF', 'ALT', 'ALTP',
    'MOV', 'MOVP', 'DMOV', 'DMOVP', 'EMOV', 'EMOVP', 'BMOV', 'BMOVP', 'FMOV', 'FMOVP',
    'CML', 'CMLP', 'DCML', 'DCMLP', 'XCH', 'XCHP', 'DXCH', 'DXCHP',
    'BCD', 'BCDP', 'DBCD', 'DBCDP', 'BIN', 'BINP', 'DBIN', 'DBINP',
    'ZRST', 'ZRSTP', 'BKRST', 'BKRSTP',
    'INC', 'INCP', 'DEC', 'DECP', 'DINC', 'DINCP', 'DDEC', 'DDECP',
    'ADD', 'ADDP', 'SUB', 'SUBP', 'MUL', 'MULP', 'DIV', 'DIVP',
    'DADD', 'DADDP', 'DSUB', 'DSUBP', 'DMUL', 'DMULP', 'DDIV', 'DDIVP',
    '+', '+P', '-', '-P', '*', '*P', '/', '/P',
    'D+', 'D+P', 'D-', 'D-P', 'D*', 'D*P', 'D/', 'D/P',
    'WAND', 'WANDP', 'WOR', 'WORP', 'WXOR', 'WXORP',
    'SFTL', 'SFTLP', 'SFTR', 'SFTRP', 'ROL', 'ROLP', 'ROR', 'RORP',
    'CMP', 'CMPP', 'ZCP', 'ZCPP', 'DECO', 'DECOP', 'ENCO', 'ENCOP',
    'MC', 'MCR', 'CJ', 'CJP', 'SCJ', 'JMP', 'JMPP', 'GOEND', 'CALL', 'CALLP', 'ECALL', 'ECALLP',
    'RET', 'SRET', 'IRET', 'EI', 'DI', 'FEND', 'FOR', 'NEXT', 'BREAK', 'BREAKP', 'STOP', 'NOP'
  ]);

  const UNCONDITIONAL_OPS = new Set([
    'RET', 'SRET', 'IRET', 'FEND', 'FOR', 'NEXT', 'MCR', 'NOP', 'EI', 'DI', 'STOP'
  ]);

  // Flow-control outputs should never lend their trigger condition to the next rung
  const FLOW_OUTPUT_OPS = new Set([
    'MC', 'MCR', 'CJ', 'CJP', 'SCJ', 'JMP', 'JMPP', 'GOEND',
    'CALL', 'CALLP', 'ECALL', 'ECALLP', 'FOR', 'NEXT', 'BREAK', 'BREAKP',
    'RET', 'SRET', 'IRET', 'EI', 'DI', 'FEND', 'STOP', 'NOP'
  ]);

  const MATH_OPS = new Set([
    'ADD', 'ADDP', 'SUB', 'SUBP', 'MUL', 'MULP', 'DIV', 'DIVP',
    'DADD', 'DADDP', 'DSUB', 'DSUBP', 'DMUL', 'DMULP', 'DDIV', 'DDIVP',
    '+', '+P', '-', '-P', '*', '*P', '/', '/P'
  ]);

  const NODE_SPECS = {
    INPUT: { title: '입력 접점', cat: 'input', color: '#2563eb', defaultParams: { dev: 'X0', negated: false, comment: '' } },
    CMP: { title: '비교 (CMP)', cat: 'input', color: '#0284c7', defaultParams: { op: '=', a: 'D0', b: 'K1', comment: '' } },
    AND: { title: 'AND 게이트', cat: 'logic', color: '#7c3aed', defaultParams: { inCount: 2 } },
    OR: { title: 'OR 게이트', cat: 'logic', color: '#9333ea', defaultParams: { inCount: 2 } },
    NOT: { title: 'NOT (반전)', cat: 'logic', color: '#6d28d9', defaultParams: {} },
    RISE: { title: '상승 엣지 (↑)', cat: 'logic', color: '#4f46e5', defaultParams: {} },
    FALL: { title: '하강 엣지 (↓)', cat: 'logic', color: '#4338ca', defaultParams: {} },
    TON: { title: '온딜레이 타이머', cat: 'timer', color: '#d97706', defaultParams: { timer: 'T0', preset: 'K10', comment: '' } },
    CTU: { title: '카운터 (CTU)', cat: 'timer', color: '#b45309', defaultParams: { counter: 'C0', preset: 'K5', comment: '' } },
    SR: { title: 'SR 플립플롭', cat: 'logic', color: '#059669', defaultParams: { dev: 'M0.0', comment: '' } },
    RS: { title: 'RS 플립플롭', cat: 'logic', color: '#0d9488', defaultParams: { dev: 'M0.0', comment: '' } },
    COIL: { title: '출력 코일 (OUT)', cat: 'output', color: '#059669', defaultParams: { dev: 'Y0', comment: '' } },
    SET: { title: '래치 SET', cat: 'output', color: '#10b981', defaultParams: { dev: 'M0', comment: '' } },
    RST: { title: '리셋 RST', cat: 'output', color: '#dc2626', defaultParams: { dev: 'M0', comment: '' } },
    MOV: { title: '데이터 전송 MOV', cat: 'output', color: '#0d9488', defaultParams: { src: 'K1', dst: 'D0', comment: '' } },
    INC: { title: '증감 (INCP/DECP)', cat: 'output', color: '#0f766e', defaultParams: { op: 'INCP', dev: 'D1', comment: '' } },
    MATH: { title: '사칙연산', cat: 'output', color: '#047857', defaultParams: { op: 'ADD', a: 'D0', b: 'K1', dst: 'D1', comment: '' } },
    BOX: { title: '응용명령 (BOX)', cat: 'output', color: '#475569', defaultParams: { rawCmd: 'ZRST M0 M10', comment: '' } },
    FB_CALL: { title: 'FB 호출', cat: 'fb', color: '#0891b2', defaultParams: { instName: 'CY_1', fbName: 'FB_CY', inPins: ['in_start', 'LMT_B', 'LMT_F'], outPins: ['out_cy'], outTargets: {} } }
  };

  const GATE_TYPES = new Set(['AND', 'OR', 'NOT', 'RISE', 'FALL']);
  const SINK_TYPES = new Set(['COIL', 'SET', 'RST', 'MOV', 'INC', 'MATH', 'BOX']);

  function normalizeCmpLine(line) {
    let s = String(line || '').trim();
    if (!s) return s;
    s = s.replace(/^((?:LD|AND|OR)?)\s*(D?)\s*([<>])\s+([=>])(?=\s|$)/i, '$1$2$3$4');
    s = s.replace(/^(LD|AND|OR)\s+(D?(?:>=|<=|<>|=|>|<))(?=\s|$)/i, '$1$2');
    return s;
  }

  function cloneParams(type, overrides) {
    const spec = NODE_SPECS[type] || NODE_SPECS.BOX;
    const base = JSON.parse(JSON.stringify(spec.defaultParams || {}));
    return Object.assign(base, overrides || {});
  }

  function getNodePorts(node) {
    if (!node) return { inputs: [], outputs: [] };
    const p = node.params || {};
    switch (node.type) {
      case 'INPUT':
      case 'CMP':
        return { inputs: [], outputs: ['OUT'] };
      case 'AND':
      case 'OR': {
        const cnt = Math.max(2, Math.min(6, Number(p.inCount) || 2));
        const ins = [];
        for (let i = 1; i <= cnt; i++) ins.push(`IN${i}`);
        return { inputs: ins, outputs: ['OUT'] };
      }
      case 'NOT':
      case 'RISE':
      case 'FALL':
        return { inputs: ['IN'], outputs: ['OUT'] };
      case 'TON':
        return { inputs: ['IN'], outputs: ['Q'] };
      case 'CTU':
        return { inputs: ['CU'], outputs: ['Q'] };
      case 'SR':
        return { inputs: ['S', 'R1'], outputs: ['Q'] };
      case 'RS':
        return { inputs: ['R', 'S1'], outputs: ['Q'] };
      case 'COIL':
      case 'SET':
      case 'RST':
        return { inputs: ['IN'], outputs: [] };
      case 'MOV':
      case 'INC':
      case 'MATH':
      case 'BOX':
        return { inputs: ['EN'], outputs: [] };
      case 'FB_CALL':
        return {
          inputs: Array.isArray(p.inPins) && p.inPins.length > 0 ? p.inPins.map(String) : ['IN1'],
          outputs: Array.isArray(p.outPins) ? p.outPins.map(String) : []
        };
      default:
        return { inputs: ['IN'], outputs: ['OUT'] };
    }
  }

  function getNodeDimensions(node) {
    const ports = getNodePorts(node);
    const maxPins = Math.max(ports.inputs.length, ports.outputs.length, 1);
    const bodyH = Math.max(36, maxPins * 22 + 12);
    const w = node.type === 'FB_CALL' ? 176 : (node.type === 'CMP' || node.type === 'MATH' || node.type === 'BOX' ? 156 : 138);
    return { w, h: 24 + bodyH, headerH: 24 };
  }

  /* =========================================================================
     Graph Validation (Cycles + Unwired Pins)
     ========================================================================= */
  function validateFbdGraph(graph) {
    const g = graph || { nodes: [], edges: [], statements: [] };
    const nodes = Array.isArray(g.nodes) ? g.nodes : [];
    const edges = Array.isArray(g.edges) ? g.edges : [];
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const adj = new Map();
    const inEdges = new Map();
    for (const n of nodes) {
      adj.set(n.id, []);
      inEdges.set(n.id, []);
    }
    for (const e of edges) {
      if (!e || !nodeMap.has(e.fromNode) || !nodeMap.has(e.toNode)) continue;
      adj.get(e.fromNode).push(e);
      inEdges.get(e.toNode).push(e);
    }

    const errors = [];
    const warnings = [];
    const state = new Map(); // 0=unvisited, 1=visiting, 2=done

    const dfs = (id) => {
      state.set(id, 1);
      for (const e of (adj.get(id) || [])) {
        const st = state.get(e.toNode) || 0;
        if (st === 1) {
          errors.push(`순환(루프) 연결이 감지되었습니다 (${e.fromNode} → ${e.toNode}). 피드백은 코일/타이머 출력 접점(INPUT 노드)을 통해 연결하세요.`);
          return true;
        }
        if (st === 0 && dfs(e.toNode)) return true;
      }
      state.set(id, 2);
      return false;
    };

    for (const n of nodes) {
      if ((state.get(n.id) || 0) === 0) dfs(n.id);
    }

    for (const n of nodes) {
      const ins = inEdges.get(n.id) || [];
      if (GATE_TYPES.has(n.type) && ins.length === 0) {
        warnings.push(`${NODE_SPECS[n.type]?.title || n.type}(${n.id})에 연결된 입력선이 없습니다.`);
      } else if (n.type === 'TON' || n.type === 'CTU') {
        if (ins.length === 0) warnings.push(`${n.params?.timer || n.params?.counter || n.id} 입력이 연결되지 않았습니다.`);
      } else if (SINK_TYPES.has(n.type)) {
        const cmdOp = n.type === 'BOX' ? String(n.params?.rawCmd || '').trim().split(/\s+/)[0].toUpperCase() : '';
        if (ins.length === 0 && !UNCONDITIONAL_OPS.has(cmdOp)) {
          warnings.push(`출력 블록(${formatSinkSummary(n)})에 입력 조건이 연결되지 않았습니다.`);
        }
      }
    }

    return { ok: errors.length === 0, errors, warnings };
  }

  function formatSinkSummary(node) {
    const p = node.params || {};
    switch (node.type) {
      case 'COIL': return `OUT ${p.dev || 'Y0'}`;
      case 'SET': return `SET ${p.dev || 'M0'}`;
      case 'RST': return `RST ${p.dev || 'M0'}`;
      case 'TON': return `OUT ${p.timer || 'T0'} ${p.preset || 'K10'}`;
      case 'CTU': return `OUT ${p.counter || 'C0'} ${p.preset || 'K5'}`;
      case 'SR': return `SR ${p.dev || 'M0.0'}`;
      case 'RS': return `RS ${p.dev || 'M0.0'}`;
      case 'MOV': return `MOV ${p.src || 'K0'} ${p.dst || 'D0'}`;
      case 'INC': return `${(p.op || 'INCP').toUpperCase()} ${p.dev || 'D1'}`;
      case 'MATH': return `${(p.op || 'ADD').toUpperCase()} ${p.a || 'D0'} ${p.b || 'K1'} ${p.dst || 'D1'}`;
      case 'BOX': return String(p.rawCmd || 'NOP').trim();
      default: return node.id;
    }
  }

  /* =========================================================================
     FBD Graph -> GX Works2 Standard IL Compiler
     ========================================================================= */
  function collectUsedMDevices(nodes) {
    const used = new Set();
    const scanTok = (tok) => {
      const m = String(tok || '').trim().toUpperCase().match(/^M(\d+)$/);
      if (m) used.add(parseInt(m[1], 10));
    };
    for (const n of nodes) {
      const p = n.params || {};
      scanTok(p.dev);
      scanTok(p.a);
      scanTok(p.b);
      scanTok(p.src);
      scanTok(p.dst);
      if (p.rawCmd) {
        String(p.rawCmd).split(/\s+/).forEach(scanTok);
      }
      if (p.outTargets && typeof p.outTargets === 'object') {
        Object.values(p.outTargets).forEach(scanTok);
      }
    }
    return used;
  }

  function fbdGraphToIl(graph) {
    const g = graph || { nodes: [], edges: [], statements: [] };
    const nodes = Array.isArray(g.nodes) ? g.nodes : [];
    const edges = Array.isArray(g.edges) ? g.edges : [];
    const statements = Array.isArray(g.statements) ? g.statements : [];

    const check = validateFbdGraph(g);
    if (!check.ok) {
      return { il: '; FBD 오류로 컴파일 중단\nEND', errors: check.errors, warnings: check.warnings };
    }
    if (nodes.length === 0) {
      return { il: 'LD X0\nOUT Y0\nEND', errors: [], warnings: ['빈 FBD 다이어그램입니다.'] };
    }

    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const inEdgeByPort = new Map(); // nodeId -> Map<port, edge>
    const outEdgesByNode = new Map();
    for (const n of nodes) {
      inEdgeByPort.set(n.id, new Map());
      outEdgesByNode.set(n.id, []);
    }
    for (const e of edges) {
      if (!e || !nodeMap.has(e.fromNode) || !nodeMap.has(e.toNode)) continue;
      inEdgeByPort.get(e.toNode).set(e.toPort || 'IN', e);
      outEdgesByNode.get(e.fromNode).push(e);
    }

    const getOrderedInputs = (node) => {
      const ports = getNodePorts(node).inputs;
      const mp = inEdgeByPort.get(node.id);
      const res = [];
      for (const pName of ports) {
        if (mp && mp.has(pName)) res.push(mp.get(pName));
      }
      // Also include any edge targeting unlisted port names
      if (mp) {
        for (const [k, edge] of mp.entries()) {
          if (!ports.includes(k)) res.push(edge);
        }
      }
      return res;
    };

    const tempMap = new Map(); // nodeId -> 'M900' or 'M90.0'
    const isSiemensGraph = nodes.some(n => {
      const p = n.params || {};
      return /^%?(?:I|Q|M)\d+\.[0-7]$/i.test(p.dev || '') || /^%?(?:IW|QW|MW)\d+$/i.test(p.a || p.dst || '') || /^T#/i.test(p.preset || '');
    });
    const usedM = collectUsedMDevices(nodes);
    const usedMBits = new Set();
    for (const n of nodes) {
      const d = String(n.params?.dev || '').trim().toUpperCase();
      if (/^%?M\d+\.[0-7]$/.test(d)) usedMBits.add(d.replace(/^%/, ''));
    }
    let nextTempM = 900;
    let nextTempSIdx = 0;
    const allocTempM = () => {
      if (isSiemensGraph) {
        while (true) {
          const cand = `M${90 + Math.floor(nextTempSIdx / 8)}.${nextTempSIdx % 8}`;
          nextTempSIdx++;
          if (!usedMBits.has(cand)) { usedMBits.add(cand); return cand; }
        }
      }
      while (usedM.has(nextTempM)) nextTempM++;
      const dev = `M${nextTempM}`;
      usedM.add(nextTempM);
      nextTempM++;
      return dev;
    };

    // Materialize shared gate nodes into temp relays when fan-out feeds at least one non-sink or mixed consumers
    const gateCandidates = nodes
      .filter(n => GATE_TYPES.has(n.type))
      .sort((a, b) => (a.y - b.y) || (a.x - b.x));
    for (const gn of gateCandidates) {
      const outs = outEdgesByNode.get(gn.id) || [];
      if (outs.length < 2) continue;
      const allSimpleSinks = outs.every(e => {
        const tgt = nodeMap.get(e.toNode);
        return tgt && SINK_TYPES.has(tgt.type);
      });
      if (!allSimpleSinks) {
        tempMap.set(gn.id, allocTempM());
      }
    }

    const appendComment = (instr, comment) => {
      const c = String(comment || '').trim();
      return c ? `${instr} ; ${c}` : instr;
    };

    // Determine whether node compiles to a single contact/cmp instruction (no ANB/ORB needed)
    const isAtomicBool = (nodeId, ignoreTempId = null) => {
      if (tempMap.has(nodeId) && nodeId !== ignoreTempId) return true;
      const n = nodeMap.get(nodeId);
      if (!n) return true;
      if (n.type === 'INPUT' || n.type === 'CMP' || n.type === 'TON' || n.type === 'CTU' || n.type === 'SR' || n.type === 'RS' || n.type === 'FB_CALL') return true;
      if (n.type === 'NOT' || n.type === 'RISE' || n.type === 'FALL') {
        const ins = getOrderedInputs(n);
        if (ins.length !== 1) return false;
        const ch = nodeMap.get(ins[0].fromNode);
        if (!ch) return false;
        if (ch.type === 'INPUT') {
          if (n.type === 'NOT') return true;
          return !ch.params?.negated;
        }
        return tempMap.has(ch.id) && ch.id !== ignoreTempId;
      }
      return false;
    };

    const emitBoolExpr = (nodeId, prefixMode = 'LD', ignoreTempId = null) => {
      if (tempMap.has(nodeId) && nodeId !== ignoreTempId) {
        const mDev = tempMap.get(nodeId);
        return [`${prefixMode} ${mDev}`];
      }
      const n = nodeMap.get(nodeId);
      if (!n) return [`${prefixMode} SM400`];
      const p = n.params || {};

      if (n.type === 'INPUT') {
        const neg = Boolean(p.negated);
        const op = prefixMode === 'LD' ? (neg ? 'LDI' : 'LD') : (prefixMode === 'AND' ? (neg ? 'ANI' : 'AND') : (neg ? 'ORI' : 'OR'));
        return [appendComment(`${op} ${String(p.dev || 'X0').trim()}`, p.comment)];
      }
      if (n.type === 'CMP') {
        const cmpOp = String(p.op || '=').trim();
        return [appendComment(`${prefixMode}${cmpOp} ${String(p.a || 'D0').trim()} ${String(p.b || 'K0').trim()}`, p.comment)];
      }
      if (n.type === 'TON') {
        return [`${prefixMode} ${String(p.timer || 'T0').trim()}`];
      }
      if (n.type === 'CTU') {
        return [`${prefixMode} ${String(p.counter || 'C0').trim()}`];
      }
      if (n.type === 'SR' || n.type === 'RS') {
        return [`${prefixMode} ${String(p.dev || 'M0.0').trim()}`];
      }
      if (n.type === 'FB_CALL') {
        const outDev = p.outTargets && Object.values(p.outTargets)[0];
        return [`${prefixMode} ${outDev || 'M0'}`];
      }
      if (n.type === 'NOT' || n.type === 'RISE' || n.type === 'FALL') {
        const ins = getOrderedInputs(n);
        if (ins.length === 0) return [`${prefixMode} SM400`];
        const chId = ins[0].fromNode;
        const ch = nodeMap.get(chId);
        if (ch && ch.type === 'INPUT' && !(tempMap.has(chId) && chId !== ignoreTempId)) {
          const cp = ch.params || {};
          if (n.type === 'NOT') {
            const neg = !cp.negated;
            const op = prefixMode === 'LD' ? (neg ? 'LDI' : 'LD') : (prefixMode === 'AND' ? (neg ? 'ANI' : 'AND') : (neg ? 'ORI' : 'OR'));
            return [appendComment(`${op} ${String(cp.dev || 'X0').trim()}`, cp.comment)];
          }
          if (!cp.negated) {
            const edgeChar = n.type === 'RISE' ? 'P' : 'F';
            const op = `${prefixMode}${edgeChar}`;
            return [appendComment(`${op} ${String(cp.dev || 'X0').trim()}`, cp.comment)];
          }
        }
        if (tempMap.has(chId) && chId !== ignoreTempId) {
          const mDev = tempMap.get(chId);
          if (n.type === 'NOT') {
            const op = prefixMode === 'LD' ? 'LDI' : (prefixMode === 'AND' ? 'ANI' : 'ORI');
            return [`${op} ${mDev}`];
          }
          const edgeChar = n.type === 'RISE' ? 'P' : 'F';
          return [`${prefixMode}${edgeChar} ${mDev}`];
        }
        const subLines = emitBoolExpr(chId, 'LD', ignoreTempId);
        const modOp = n.type === 'NOT' ? 'INV' : (n.type === 'RISE' ? 'MEP' : 'MEF');
        subLines.push(modOp);
        if (prefixMode === 'AND') subLines.push('ANB');
        else if (prefixMode === 'OR') subLines.push('ORB');
        return subLines;
      }

      if (n.type === 'AND' || n.type === 'OR') {
        const ins = getOrderedInputs(n);
        if (ins.length === 0) return [`${prefixMode} SM400`];
        const lines = [];
        const joinOp = n.type === 'AND' ? 'AND' : 'OR';
        const blkOp = n.type === 'AND' ? 'ANB' : 'ORB';
        lines.push(...emitBoolExpr(ins[0].fromNode, 'LD', ignoreTempId));
        for (let i = 1; i < ins.length; i++) {
          const cid = ins[i].fromNode;
          if (isAtomicBool(cid, ignoreTempId)) {
            lines.push(...emitBoolExpr(cid, joinOp, ignoreTempId));
          } else {
            lines.push(...emitBoolExpr(cid, 'LD', ignoreTempId));
            lines.push(blkOp);
          }
        }
        if (prefixMode === 'AND') lines.push('ANB');
        else if (prefixMode === 'OR') lines.push('ORB');
        return lines;
      }

      return [`${prefixMode} SM400`];
    };

    const emitSinkLine = (node) => {
      const p = node.params || {};
      let cmd = '';
      switch (node.type) {
        case 'COIL': cmd = `OUT ${String(p.dev || 'Y0').trim()}`; break;
        case 'SET': cmd = `SET ${String(p.dev || 'M0').trim()}`; break;
        case 'RST': cmd = `RST ${String(p.dev || 'M0').trim()}`; break;
        case 'MOV': cmd = `MOV ${String(p.src || 'K0').trim()} ${String(p.dst || 'D0').trim()}`; break;
        case 'INC': cmd = `${String(p.op || 'INCP').trim().toUpperCase()} ${String(p.dev || 'D1').trim()}`; break;
        case 'MATH': cmd = `${String(p.op || 'ADD').trim().toUpperCase()} ${String(p.a || 'D0').trim()} ${String(p.b || 'K1').trim()} ${String(p.dst || 'D1').trim()}`; break;
        case 'BOX': cmd = String(p.rawCmd || 'NOP').trim(); break;
        default: cmd = `OUT ${node.id}`;
      }
      return appendComment(cmd, p.comment);
    };

    const outChunks = []; // { y, lines }
    const consumedSinks = new Set();

    // 1. Pre-check FB_CALL output sinks (so wired COIL/SET/RST sinks become OUT <pin>:B -> OUT <dev>)
    const fbNodes = nodes.filter(n => n.type === 'FB_CALL').sort((a, b) => (a.y - b.y) || (a.x - b.x));
    const fbOutDirectives = new Map();
    for (const fb of fbNodes) {
      const p = fb.params || {};
      const outPins = Array.isArray(p.outPins) ? p.outPins : [];
      const pinDirectives = {};
      const fbOuts = outEdgesByNode.get(fb.id) || [];
      for (const opName of outPins) {
        const wiredSinkEdge = fbOuts.find(e => (e.fromPort || 'OUT') === opName && SINK_TYPES.has(nodeMap.get(e.toNode)?.type));
        if (wiredSinkEdge) {
          const sn = nodeMap.get(wiredSinkEdge.toNode);
          consumedSinks.add(sn.id);
          pinDirectives[opName] = emitSinkLine(sn);
        } else if (p.outTargets && p.outTargets[opName]) {
          pinDirectives[opName] = `OUT ${p.outTargets[opName]}`;
        } else {
          pinDirectives[opName] = `OUT M0`;
        }
      }
      fbOutDirectives.set(fb.id, pinDirectives);
    }

    // 2. Emit temp relay rungs (topological order of temp gates)
    const emittedTemp = new Set();
    const emitTempRung = (nodeId) => {
      if (emittedTemp.has(nodeId)) return;
      emittedTemp.add(nodeId);
      const n = nodeMap.get(nodeId);
      if (!n) return;
      // Ensure upstream temp dependencies emit first
      const visitDeps = (curId, seen) => {
        if (seen.has(curId)) return;
        seen.add(curId);
        const cur = nodeMap.get(curId);
        if (!cur) return;
        for (const e of getOrderedInputs(cur)) {
          if (tempMap.has(e.fromNode)) emitTempRung(e.fromNode);
          else visitDeps(e.fromNode, seen);
        }
      };
      visitDeps(nodeId, new Set());
      const cond = emitBoolExpr(nodeId, 'LD', nodeId);
      cond.push(`OUT ${tempMap.get(nodeId)}`);
      outChunks.push({ y: n.y - 10, lines: cond });
    };
    for (const gn of gateCandidates) {
      if (tempMap.has(gn.id)) emitTempRung(gn.id);
    }

    // 3. Emit TON / CTU / SR / RS rungs (sorted by y, x)
    const timerNodes = nodes.filter(n => n.type === 'TON' || n.type === 'CTU').sort((a, b) => (a.y - b.y) || (a.x - b.x));
    for (const tn of timerNodes) {
      const ins = getOrderedInputs(tn);
      const p = tn.params || {};
      const lines = ins.length > 0 ? emitBoolExpr(ins[0].fromNode, 'LD') : ['LD SM400'];
      const cmd = tn.type === 'TON'
        ? `OUT ${String(p.timer || 'T0').trim()} ${String(p.preset || 'K10').trim()}`
        : `OUT ${String(p.counter || 'C0').trim()} ${String(p.preset || 'K5').trim()}`;
      lines.push(appendComment(cmd, p.comment));
      outChunks.push({ y: tn.y, lines });
    }

    const ffNodes = nodes.filter(n => n.type === 'SR' || n.type === 'RS').sort((a, b) => (a.y - b.y) || (a.x - b.x));
    for (const ff of ffNodes) {
      const p = ff.params || {};
      const dev = String(p.dev || 'M0.0').trim();
      const mp = inEdgeByPort.get(ff.id) || new Map();
      const lines = [];
      if (ff.type === 'SR') {
        const sEdge = mp.get('S');
        const rEdge = mp.get('R1');
        if (sEdge) { lines.push(...emitBoolExpr(sEdge.fromNode, 'LD')); lines.push(appendComment(`SET ${dev}`, p.comment)); }
        if (rEdge) { lines.push(...emitBoolExpr(rEdge.fromNode, 'LD')); lines.push(`RST ${dev}`); }
        if (!sEdge && !rEdge) { lines.push('LD SM401', `SET ${dev}`); }
      } else {
        const rEdge = mp.get('R');
        const sEdge = mp.get('S1');
        if (rEdge) { lines.push(...emitBoolExpr(rEdge.fromNode, 'LD')); lines.push(`RST ${dev}`); }
        if (sEdge) { lines.push(...emitBoolExpr(sEdge.fromNode, 'LD')); lines.push(appendComment(`SET ${dev}`, p.comment)); }
        if (!sEdge && !rEdge) { lines.push('LD SM401', `SET ${dev}`); }
      }
      outChunks.push({ y: ff.y, lines });
    }

    // 4. Emit FB_CALL rungs
    for (const fb of fbNodes) {
      const p = fb.params || {};
      const inPins = Array.isArray(p.inPins) ? p.inPins : [];
      const outPins = Array.isArray(p.outPins) ? p.outPins : [];
      const mp = inEdgeByPort.get(fb.id) || new Map();
      const lines = [`FB ${String(p.instName || 'CY_1').trim()}`];
      for (const ip of inPins) {
        const edge = mp.get(ip);
        const condOps = edge ? emitBoolExpr(edge.fromNode, 'LD') : ['LD SM400'];
        const inlineExpr = condOps.map(l => l.replace(/\s*;.*$/, '').trim()).join(', ');
        lines.push(`  IN B:${ip} <- ${inlineExpr}`);
      }
      const pDirs = fbOutDirectives.get(fb.id) || {};
      for (const opName of outPins) {
        lines.push(`  OUT ${opName}:B -> ${pDirs[opName] || 'OUT M0'}`);
      }
      lines.push('ENDFB');
      outChunks.push({ y: fb.y, lines });
    }

    // 5. Group sink nodes sharing exact same source gate (MPS/MRD/MPP) or emit individual rungs
    const remainingSinks = nodes
      .filter(n => SINK_TYPES.has(n.type) && !consumedSinks.has(n.id))
      .sort((a, b) => (a.y - b.y) || (a.x - b.x));

    const sinksBySource = new Map();
    const standaloneSinks = [];
    for (const sn of remainingSinks) {
      const ins = getOrderedInputs(sn);
      if (ins.length === 0) {
        standaloneSinks.push(sn);
      } else {
        const srcId = ins[0].fromNode;
        const srcNode = nodeMap.get(srcId);
        // Group when multiple sinks share the same non-trivial gate (or same source node when all targets are sinks)
        const srcOuts = outEdgesByNode.get(srcId) || [];
        const canGroup = srcOuts.length >= 2 && srcOuts.every(e => SINK_TYPES.has(nodeMap.get(e.toNode)?.type)) && !tempMap.has(srcId) && srcNode && srcNode.type !== 'TON' && srcNode.type !== 'CTU' && srcNode.type !== 'SR' && srcNode.type !== 'RS';
        if (canGroup) {
          if (!sinksBySource.has(srcId)) sinksBySource.set(srcId, []);
          sinksBySource.get(srcId).push(sn);
        } else {
          standaloneSinks.push(sn);
        }
      }
    }

    for (const [srcId, group] of sinksBySource.entries()) {
      group.sort((a, b) => (a.y - b.y) || (a.x - b.x));
      const lines = emitBoolExpr(srcId, 'LD');
      if (group.length === 1) {
        lines.push(emitSinkLine(group[0]));
      } else {
        for (let i = 0; i < group.length; i++) {
          lines.push(i === 0 ? 'MPS' : (i < group.length - 1 ? 'MRD' : 'MPP'));
          lines.push(emitSinkLine(group[i]));
        }
      }
      outChunks.push({ y: group[0].y, lines });
    }

    for (const sn of standaloneSinks) {
      const ins = getOrderedInputs(sn);
      if (ins.length === 0) {
        const cmdLine = emitSinkLine(sn);
        const opHead = cmdLine.split(/\s+/)[0].toUpperCase();
        const lines = UNCONDITIONAL_OPS.has(opHead) ? [cmdLine] : ['LD SM400', cmdLine];
        outChunks.push({ y: sn.y, lines });
      } else {
        const lines = emitBoolExpr(ins[0].fromNode, 'LD');
        lines.push(emitSinkLine(sn));
        outChunks.push({ y: sn.y, lines });
      }
    }

    outChunks.sort((a, b) => a.y - b.y);
    const sortedStmts = [...statements].sort((a, b) => (a.y || 0) - (b.y || 0));
    let stmtIdx = 0;
    const finalLines = [];
    const emitStmtOrPtr = (st) => {
      const txt = String(st.text || '').trim();
      if (!txt) return;
      if (st.kind === 'ptr' || /^(?:P|I)\d+:?$/i.test(txt)) {
        finalLines.push(txt.replace(/:$/, '').toUpperCase());
      } else {
        finalLines.push(txt.startsWith(';') ? txt : `;* [${txt}]`);
      }
    };
    for (const ch of outChunks) {
      while (stmtIdx < sortedStmts.length && (sortedStmts[stmtIdx].y || 0) <= ch.y + 8) {
        emitStmtOrPtr(sortedStmts[stmtIdx]);
        stmtIdx++;
      }
      finalLines.push(...ch.lines);
    }
    while (stmtIdx < sortedStmts.length) {
      emitStmtOrPtr(sortedStmts[stmtIdx]);
      stmtIdx++;
    }
    finalLines.push('END');

    return { il: finalLines.join('\n'), errors: [], warnings: check.warnings };
  }

  /* =========================================================================
     GX Works2 IL -> FBD Graph Decompiler + Auto Layout
     ========================================================================= */
  function ilToFbdGraph(ilText, options = {}) {
    const rawLines = String(ilText || '').replace(/\r\n/g, '\n').split('\n');
    const nodes = [];
    const edges = [];
    const statements = [];
    let idSeq = 1;
    const nextId = (prefix = 'n') => `${prefix}_${idSeq++}`;

    const mkAst = (kind, props) => Object.assign({ kind }, props || {});

    const exprStack = [];
    const mpsStack = [];
    let lastRungCond = null;
    let pendingStmt = '';
    let pendingPtrs = [];

    const rungs = []; // { stmt, ptrs, condAst, sinkSpec }

    const flushCommentStmt = () => {
      const s = pendingStmt;
      pendingStmt = '';
      return s;
    };
    const flushPtrs = () => {
      const p = pendingPtrs;
      pendingPtrs = [];
      return p;
    };

    const combineAnd = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      if (a.kind === 'AND' && a.children.length < 6) return mkAst('AND', { children: [...a.children, b] });
      return mkAst('AND', { children: [a, b] });
    };

    const combineOr = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      if (a.kind === 'OR' && a.children.length < 6) return mkAst('OR', { children: [...a.children, b] });
      return mkAst('OR', { children: [a, b] });
    };

    const parsePinCondInline = (rhs) => {
      const subGraph = ilToFbdGraph(
        String(rhs || '').split(',').map(s => s.trim()).filter(Boolean).join('\n') + '\nOUT __PIN__\nEND',
        { _rawSub: true }
      );
      return subGraph.__lastAst || mkAst('INPUT', { dev: 'SM400', negated: false, comment: '' });
    };

    for (let i = 0; i < rawLines.length; i++) {
      const raw = rawLines[i].trim();
      if (!raw) continue;
      if (/^;\*/.test(raw)) {
        pendingStmt = raw.replace(/^;\*\s*/, '').replace(/^\[(.*)\]$/, '$1').trim();
        continue;
      }
      if (/^(;|\/\/)/.test(raw) || (/^\*/.test(raw) && !/^\*P?\s+\S+/i.test(raw))) continue;

      const semiIdx = raw.indexOf(';');
      let instrPart = (semiIdx >= 0 ? raw.slice(0, semiIdx) : raw).trim();
      const commentPart = semiIdx >= 0 ? raw.slice(semiIdx + 1).trim() : '';
      instrPart = instrPart.replace(/@\d+,\d+(?:\|[UD]+)?/gi, '').replace(/^#RUNG\b.*$/i, '').trim();
      if (!instrPart) continue;
      instrPart = normalizeCmpLine(instrPart.replace(/^\[|\]$/g, '').trim());
      let parts = instrPart.split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      let op = parts[0].toUpperCase();
      if (/^(P|I)\d+:?$/i.test(op)) {
        pendingPtrs.push(op.replace(/:$/, '').toUpperCase());
        if (parts.length === 1) continue;
        parts = parts.slice(1);
        op = parts[0].toUpperCase();
      }
      if (op === 'END') break;

      if (op === 'FB') {
        const instName = parts[1] || 'CY_1';
        const inPins = [];
        const outPins = [];
        const inExprs = {};
        const outSinks = {};
        while (i + 1 < rawLines.length) {
          i++;
          const inner = rawLines[i].trim();
          if (/^ENDFB\b/i.test(inner)) break;
          const inM = inner.match(/^IN\s+([^\s(]+)(?:\([^)]*\))?\s*<-\s*(.+)$/i);
          if (inM) {
            const pSpec = inM[1].trim().replace(/^[BWD]:/i, '');
            inPins.push(pSpec);
            inExprs[pSpec] = parsePinCondInline(inM[2].trim());
            continue;
          }
          const outM = inner.match(/^OUT\s+([^\s(]+)(?:\([^)]*\))?\s*->\s*(.+)$/i);
          if (outM) {
            const pSpec = outM[1].trim().replace(/:[BWD]$/i, '');
            outPins.push(pSpec);
            const oCmd = outM[2].trim();
            const oParts = oCmd.split(/\s+/);
            const oOp = (oParts[0] || 'OUT').toUpperCase();
            if (oOp === 'OUT' || oOp === 'SET' || oOp === 'RST') {
              outSinks[pSpec] = { type: oOp === 'OUT' ? 'COIL' : oOp, dev: oParts[1] || 'Y0', comment: '' };
            } else {
              outSinks[pSpec] = { type: 'BOX', rawCmd: oCmd, comment: '' };
            }
          }
        }
        rungs.push({
          stmt: flushCommentStmt(),
          ptrs: flushPtrs(),
          isFb: true,
          instName,
          inPins,
          outPins,
          inExprs,
          outSinks
        });
        exprStack.length = 0;
        mpsStack.length = 0;
        lastRungCond = null;
        continue;
      }

      const argStr = parts.slice(1).join(' ').trim();
      const cmpM = op.match(/^(LD|AND|OR)(D?(?:>=|<=|<>|=|>|<))$/);
      if (cmpM) {
        const prefix = cmpM[1];
        const cmpOp = cmpM[2];
        const atom = mkAst('CMP', { op: cmpOp, a: parts[1] || 'D0', b: parts[2] || 'K0', comment: commentPart });
        if (prefix === 'LD') {
          exprStack.push(atom);
        } else if (prefix === 'AND') {
          const top = exprStack.length > 0 ? exprStack.pop() : null;
          exprStack.push(combineAnd(top, atom));
        } else {
          const top = exprStack.length > 0 ? exprStack.pop() : null;
          exprStack.push(combineOr(top, atom));
        }
        continue;
      }

      if (op === 'LD' || op === 'LDI' || op === 'LDP' || op === 'LDF') {
        let ast = mkAst('INPUT', { dev: parts[1] || 'X0', negated: op === 'LDI', comment: commentPart });
        if (op === 'LDP') ast = mkAst('RISE', { child: ast });
        else if (op === 'LDF') ast = mkAst('FALL', { child: ast });
        exprStack.push(ast);
        continue;
      }

      if (op === 'AND' || op === 'ANI' || op === 'ANDP' || op === 'ANDF') {
        let atom = mkAst('INPUT', { dev: parts[1] || 'X0', negated: op === 'ANI', comment: commentPart });
        if (op === 'ANDP') atom = mkAst('RISE', { child: atom });
        else if (op === 'ANDF') atom = mkAst('FALL', { child: atom });
        const top = exprStack.length > 0 ? exprStack.pop() : null;
        exprStack.push(combineAnd(top, atom));
        continue;
      }

      if (op === 'OR' || op === 'ORI' || op === 'ORP' || op === 'ORF') {
        let atom = mkAst('INPUT', { dev: parts[1] || 'X0', negated: op === 'ORI', comment: commentPart });
        if (op === 'ORP') atom = mkAst('RISE', { child: atom });
        else if (op === 'ORF') atom = mkAst('FALL', { child: atom });
        const top = exprStack.length > 0 ? exprStack.pop() : null;
        exprStack.push(combineOr(top, atom));
        continue;
      }

      if (op === 'ANB') {
        const b = exprStack.pop();
        const a = exprStack.pop();
        exprStack.push(combineAnd(a, b));
        continue;
      }
      if (op === 'ORB') {
        const b = exprStack.pop();
        const a = exprStack.pop();
        exprStack.push(combineOr(a, b));
        continue;
      }
      if (op === 'INV') {
        const top = exprStack.pop();
        if (top) exprStack.push(mkAst('NOT', { child: top }));
        continue;
      }
      if (op === 'MEP') {
        const top = exprStack.pop();
        if (top) exprStack.push(mkAst('RISE', { child: top }));
        continue;
      }
      if (op === 'MEF') {
        const top = exprStack.pop();
        if (top) exprStack.push(mkAst('FALL', { child: top }));
        continue;
      }

      if (op === 'MPS') {
        if (exprStack.length > 0) mpsStack.push(exprStack[exprStack.length - 1]);
        continue;
      }
      if (op === 'MRD') {
        if (mpsStack.length > 0) exprStack.push(mpsStack[mpsStack.length - 1]);
        continue;
      }
      if (op === 'MPP') {
        if (mpsStack.length > 0) exprStack.push(mpsStack.pop());
        continue;
      }

      if (FBD_OUTPUT_OPS.has(op)) {
        const isUncond = UNCONDITIONAL_OPS.has(op);
        const condAst = isUncond ? null : (exprStack.length > 0 ? exprStack.pop() : lastRungCond);
        lastRungCond = (isUncond || FLOW_OUTPUT_OPS.has(op)) ? null : condAst;
        if (options._rawSub && op === 'OUT' && parts[1] === '__PIN__') {
          return { __lastAst: condAst };
        }

        let sinkSpec;
        if ((op === 'OUT' || op === 'OUTH') && /^(ST|T)\d+$/i.test(parts[1] || '')) {
          sinkSpec = { type: 'TON', timer: parts[1].toUpperCase(), preset: parts[2] || 'K10', comment: commentPart };
        } else if (op === 'OUT' && /^C\d+$/i.test(parts[1] || '')) {
          sinkSpec = { type: 'CTU', counter: parts[1].toUpperCase(), preset: parts[2] || 'K5', comment: commentPart };
        } else if (op === 'OUT' || op === 'OUTH') {
          sinkSpec = { type: 'COIL', dev: parts[1] || 'Y0', comment: commentPart };
        } else if (op === 'SET' || op === 'RST') {
          sinkSpec = { type: op, dev: parts[1] || 'M0', comment: commentPart };
        } else if (op === 'MOV' || op === 'MOVP') {
          sinkSpec = { type: 'MOV', src: parts[1] || 'K0', dst: parts[2] || 'D0', comment: commentPart };
        } else if (op === 'INC' || op === 'INCP' || op === 'DEC' || op === 'DECP') {
          sinkSpec = { type: 'INC', op, dev: parts[1] || 'D1', comment: commentPart };
        } else if (MATH_OPS.has(op) && parts.length >= 4) {
          sinkSpec = { type: 'MATH', op, a: parts[1], b: parts[2], dst: parts[3], comment: commentPart };
        } else {
          sinkSpec = { type: 'BOX', rawCmd: `${op} ${argStr}`.trim(), comment: commentPart };
        }

        rungs.push({
          stmt: flushCommentStmt(),
          ptrs: flushPtrs(),
          condAst,
          sinkSpec
        });
        // Clear stack after output if not inside MPS
        if (mpsStack.length === 0) exprStack.length = 0;
      }
    }

    if (options._rawSub) {
      return { __lastAst: exprStack[exprStack.length - 1] || lastRungCond };
    }

    // Materialize ASTs into visual FBD nodes/edges; share identical condAst references within same rung (MPS/consecutive outputs)
    const astNodeIdMap = new Map();
    const materializeAst = (ast, rungIdPrefix, depthMap) => {
      if (!ast) return null;
      if (astNodeIdMap.has(ast)) return astNodeIdMap.get(ast);

      if (ast.kind === 'INPUT') {
        const nid = nextId('in');
        nodes.push({ id: nid, type: 'INPUT', x: 0, y: 0, params: cloneParams('INPUT', { dev: ast.dev, negated: ast.negated, comment: ast.comment }) });
        astNodeIdMap.set(ast, nid);
        return nid;
      }
      if (ast.kind === 'CMP') {
        const nid = nextId('cmp');
        nodes.push({ id: nid, type: 'CMP', x: 0, y: 0, params: cloneParams('CMP', { op: ast.op, a: ast.a, b: ast.b, comment: ast.comment }) });
        astNodeIdMap.set(ast, nid);
        return nid;
      }
      if (ast.kind === 'NOT' || ast.kind === 'RISE' || ast.kind === 'FALL') {
        const childId = materializeAst(ast.child, rungIdPrefix, depthMap);
        const nid = nextId(ast.kind.toLowerCase());
        nodes.push({ id: nid, type: ast.kind, x: 0, y: 0, params: cloneParams(ast.kind, {}) });
        if (childId) {
          edges.push({ id: nextId('e'), fromNode: childId, fromPort: 'OUT', toNode: nid, toPort: 'IN' });
        }
        astNodeIdMap.set(ast, nid);
        return nid;
      }
      if (ast.kind === 'AND' || ast.kind === 'OR') {
        const ch = ast.children || [];
        const cnt = Math.max(2, Math.min(6, ch.length));
        const nid = nextId(ast.kind.toLowerCase());
        nodes.push({ id: nid, type: ast.kind, x: 0, y: 0, params: cloneParams(ast.kind, { inCount: cnt }) });
        for (let k = 0; k < Math.min(6, ch.length); k++) {
          const cid = materializeAst(ch[k], rungIdPrefix, depthMap);
          if (cid) {
            edges.push({ id: nextId('e'), fromNode: cid, fromPort: 'OUT', toNode: nid, toPort: `IN${k + 1}` });
          }
        }
        astNodeIdMap.set(ast, nid);
        return nid;
      }
      return null;
    };

    const rungMeta = []; // { stmt, nodeIds }
    for (let rIdx = 0; rIdx < rungs.length; rIdx++) {
      const r = rungs[rIdx];
      const beforeIdx = nodes.length;
      if (r.isFb) {
        const fbId = nextId('fb');
        const outTargets = {};
        for (const opName of r.outPins) {
          const os = r.outSinks[opName];
          if (os && os.dev) outTargets[opName] = os.dev;
        }
        nodes.push({
          id: fbId,
          type: 'FB_CALL',
          x: 0,
          y: 0,
          params: cloneParams('FB_CALL', {
            instName: r.instName,
            fbName: `FB_${r.instName.replace(/_\d+$/, '')}`,
            inPins: r.inPins.length > 0 ? r.inPins : ['IN'],
            outPins: r.outPins,
            outTargets
          })
        });
        for (const ip of r.inPins) {
          const srcId = materializeAst(r.inExprs[ip], `r${rIdx}`, null);
          if (srcId) edges.push({ id: nextId('e'), fromNode: srcId, fromPort: 'OUT', toNode: fbId, toPort: ip });
        }
        for (const opName of r.outPins) {
          const os = r.outSinks[opName];
          if (!os) continue;
          const sid = nextId('out');
          nodes.push({ id: sid, type: os.type, x: 0, y: 0, params: cloneParams(os.type, os) });
          edges.push({ id: nextId('e'), fromNode: fbId, fromPort: opName, toNode: sid, toPort: os.type === 'BOX' ? 'EN' : 'IN' });
        }
      } else {
        const condId = r.condAst ? materializeAst(r.condAst, `r${rIdx}`, null) : null;
        const ss = r.sinkSpec;
        const sid = nextId('out');
        nodes.push({ id: sid, type: ss.type, x: 0, y: 0, params: cloneParams(ss.type, ss) });
        if (condId) {
          const inPort = (ss.type === 'MOV' || ss.type === 'INC' || ss.type === 'MATH' || ss.type === 'BOX')
            ? 'EN'
            : (ss.type === 'CTU' ? 'CU' : 'IN');
          edges.push({ id: nextId('e'), fromNode: condId, fromPort: 'OUT', toNode: sid, toPort: inPort });
        }
      }
      const addedNodes = nodes.slice(beforeIdx).map(n => n.id);
      if (addedNodes.length > 0 && (r.stmt || (r.ptrs && r.ptrs.length > 0))) {
        rungMeta.push({ stmt: r.stmt, ptrs: r.ptrs || [], addedIds: addedNodes });
      }
    }

    const graph = { version: 1, nodes, edges, statements: [] };
    autoLayoutFbdGraph(graph);

    // Attach statements & jump pointers just above their anchor rung's min Y
    const nodeById = new Map(graph.nodes.map(n => [n.id, n]));
    for (const rm of rungMeta) {
      let minY = Infinity;
      for (const id of rm.addedIds) {
        const n = nodeById.get(id);
        if (n && n.y < minY) minY = n.y;
      }
      if (!Number.isFinite(minY)) continue;
      if (rm.stmt) {
        graph.statements.push({ id: nextId('st'), text: rm.stmt, y: Math.max(6, minY - 22) });
      }
      rm.ptrs.forEach((p, idx) => {
        graph.statements.push({ id: nextId('ptr'), kind: 'ptr', text: p, y: Math.max(10, minY - 12 + idx * 0.5) });
      });
    }
    if (pendingStmt || pendingPtrs.length > 0) {
      const maxY = graph.nodes.reduce((m, n) => Math.max(m, n.y + getNodeDimensions(n).h), 40);
      if (pendingStmt) graph.statements.push({ id: nextId('st'), text: pendingStmt, y: maxY + 18 });
      pendingPtrs.forEach((p, idx) => {
        graph.statements.push({ id: nextId('ptr'), kind: 'ptr', text: p, y: maxY + 32 + idx * 14 });
      });
    }
    return graph;
  }

  /* =========================================================================
     Auto Layout for FBD Graph (Topological Column Assignment + Connected Component Stacking)
     ========================================================================= */
  function autoLayoutFbdGraph(graph) {
    if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) return graph;
    const nodes = graph.nodes;
    const edges = Array.isArray(graph.edges) ? graph.edges : [];
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const inParents = new Map(nodes.map(n => [n.id, []]));
    const undir = new Map(nodes.map(n => [n.id, []]));

    for (const e of edges) {
      if (!e || !nodeMap.has(e.fromNode) || !nodeMap.has(e.toNode)) continue;
      inParents.get(e.toNode).push(e.fromNode);
      undir.get(e.fromNode).push(e.toNode);
      undir.get(e.toNode).push(e.fromNode);
    }

    // Connected components keep each rung together in original order
    const visited = new Set();
    const components = [];
    for (const n of nodes) {
      if (visited.has(n.id)) continue;
      const comp = [];
      const queue = [n.id];
      visited.add(n.id);
      while (queue.length > 0) {
        const cur = queue.shift();
        comp.push(nodeMap.get(cur));
        for (const nxt of (undir.get(cur) || [])) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      components.push(comp);
    }

    const colWidth = 196;
    const baseLeft = 36;
    let curY = 44;

    for (const comp of components) {
      const colOf = new Map();
      const visiting = new Set();
      const calcCol = (nid) => {
        if (colOf.has(nid)) return colOf.get(nid);
        if (visiting.has(nid)) return 0;
        visiting.add(nid);
        const parents = inParents.get(nid) || [];
        let col = 0;
        for (const pid of parents) col = Math.max(col, calcCol(pid) + 1);
        visiting.delete(nid);
        colOf.set(nid, col);
        return col;
      };
      for (const n of comp) calcCol(n.id);

      let maxCol = 0;
      for (const c of colOf.values()) maxCol = Math.max(maxCol, c);
      // Align final sink nodes to the component's rightmost column for neat left-to-right flow
      for (const n of comp) {
        if (SINK_TYPES.has(n.type)) colOf.set(n.id, Math.max(1, maxCol));
      }

      const byCol = new Map();
      for (const n of comp) {
        const c = colOf.get(n.id) || 0;
        if (!byCol.has(c)) byCol.set(c, []);
        byCol.get(c).push(n);
      }

      let compMaxBottom = curY;
      for (const [c, colNodes] of byCol.entries()) {
        let rowY = curY;
        for (const n of colNodes) {
          n.x = baseLeft + c * colWidth;
          n.y = rowY;
          const dim = getNodeDimensions(n);
          rowY += dim.h + 18;
          compMaxBottom = Math.max(compMaxBottom, rowY);
        }
      }
      curY = compMaxBottom + 24;
    }

    // Reposition statements close to their nearest node below if statements exist
    return graph;
  }

  /* =========================================================================
     Siemens S7-1200 / S7-1500 Converter & TIA Portal SCL / Tag / FBD Exporter
     ========================================================================= */
  function gx2TokenToSiemens(tok, isTimerPreset = false) {
    if (!tok) return tok;
    const raw = String(tok).trim();
    const up = raw.toUpperCase();
    if (isTimerPreset) {
      const km = up.match(/^K(\d+)$/);
      if (km) {
        const ms = parseInt(km[1], 10) * 100;
        if (ms >= 1000 && ms % 1000 === 0) return `T#${ms / 1000}s`;
        return `T#${ms}ms`;
      }
      return raw;
    }
    if (/^K-?\d+$/.test(up)) return up.slice(1);
    if (/^H[0-9A-F]+$/.test(up)) return `16#${up.slice(1)}`;
    const xm = up.match(/^X([0-9A-F]+)$/);
    if (xm) {
      const idx = parseInt(xm[1], 16);
      return `I${Math.floor(idx / 8)}.${idx % 8}`;
    }
    const ym = up.match(/^Y([0-9A-F]+)$/);
    if (ym) {
      const idx = parseInt(ym[1], 16);
      return `Q${Math.floor(idx / 8)}.${idx % 8}`;
    }
    const mm = up.match(/^M(\d+)$/);
    if (mm) {
      const idx = parseInt(mm[1], 10);
      return `M${Math.floor(idx / 8)}.${idx % 8}`;
    }
    const lm = up.match(/^L(\d+)$/);
    if (lm) {
      const idx = 500 + parseInt(lm[1], 10);
      return `M${Math.floor(idx / 8)}.${idx % 8}`;
    }
    const dm = up.match(/^D(\d+)$/);
    if (dm) {
      return `MW${parseInt(dm[1], 10) * 2}`;
    }
    return raw;
  }

  function mapPlantExprToSiemens(expr) {
    if (!expr) return expr;
    return String(expr).replace(/\b(X[0-9A-F]+|Y[0-9A-F]+|M\d+|L\d+|D\d+)\b/gi, m => gx2TokenToSiemens(m, false));
  }

  function convertIlToSiemens(ilText) {
    const lines = String(ilText || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inFb = false;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || /^(;|\/\/)/.test(trimmed) || (/^\*/.test(trimmed) && !/^\*P?\s+\S+/i.test(trimmed))) { out.push(rawLine); continue; }
      if (/^FB\s+/i.test(trimmed)) { inFb = true; out.push(rawLine); continue; }
      if (/^ENDFB\b/i.test(trimmed)) { inFb = false; out.push(rawLine); continue; }
      if (inFb) {
        const semi = rawLine.indexOf(';');
        const body = semi >= 0 ? rawLine.slice(0, semi) : rawLine;
        const cmt = semi >= 0 ? rawLine.slice(semi) : '';
        out.push(mapPlantExprToSiemens(body) + cmt);
        continue;
      }
      const semi = rawLine.indexOf(';');
      const codePart = (semi >= 0 ? rawLine.slice(0, semi) : rawLine).trim();
      const cmtPart = semi >= 0 ? ' ' + rawLine.slice(semi).trim() : '';
      const parts = codePart.split(/\s+/);
      const op = (parts[0] || '').toUpperCase();
      const isTimerCoil = (op === 'OUT' || op === 'OUTH') && parts.length >= 3 && /^(T|ST)\d+$/i.test(parts[1] || '');
      const mapped = parts.map((tok, idx) => {
        if (idx === 0) return tok;
        return gx2TokenToSiemens(tok, isTimerCoil && idx === 2);
      });
      out.push(mapped.join(' ') + cmtPart);
    }
    return out.join('\n');
  }

  function convertProjectToSiemens(projectState) {
    const src = projectState || {};
    const nextLabels = (Array.isArray(src.globalLabels) ? src.globalLabels : []).map(l => ({
      ...l,
      device: gx2TokenToSiemens(l.device, false)
    }));
    const nextPous = (Array.isArray(src.pous) ? src.pous : []).map(p => ({
      ...p,
      ilCode: String(p.execType).toUpperCase() === 'FB' ? (p.ilCode || '') : convertIlToSiemens(p.ilCode || ''),
      localLabels: (Array.isArray(p.localLabels) ? p.localLabels : []).map(l => ({
        ...l,
        device: gx2TokenToSiemens(l.device, false)
      })),
      fbdGraph: null
    }));
    let nextPlant = src.plant ? JSON.parse(JSON.stringify(src.plant)) : null;
    if (nextPlant) {
      for (const r of (nextPlant.rules || [])) {
        if (!r) continue;
        for (const f of ['triggerDev', 'fwdDev', 'revTriggerDev', 'revDev', 'offSensorDev', 'onSensorDev', 'wordDev', 'outDev']) {
          if (r[f]) r[f] = gx2TokenToSiemens(r[f], false);
        }
        for (const s of (r.sensors || [])) {
          if (s && s.dev) s.dev = gx2TokenToSiemens(s.dev, false);
        }
        if (r.expr) r.expr = mapPlantExprToSiemens(r.expr);
        if (r.vars) {
          for (const k of Object.keys(r.vars)) {
            if (r.vars[k] && r.vars[k].dev) r.vars[k].dev = gx2TokenToSiemens(r.vars[k].dev, false);
          }
        }
        for (const o of (r.outputs || [])) {
          if (o) {
            if (o.dev) o.dev = gx2TokenToSiemens(o.dev, false);
            if (o.expr) o.expr = mapPlantExprToSiemens(o.expr);
          }
        }
      }
      const proc = nextPlant.process;
      if (proc) {
        for (const st of (proc.stations || [])) {
          if (st.sensorDev) st.sensorDev = gx2TokenToSiemens(st.sensorDev, false);
          if (st.motorDev) st.motorDev = gx2TokenToSiemens(st.motorDev, false);
        }
        for (const c of (proc.conveyors || [])) {
          if (c.motorDev) c.motorDev = gx2TokenToSiemens(c.motorDev, false);
          if (c.revMotorDev) c.revMotorDev = gx2TokenToSiemens(c.revMotorDev, false);
          for (const s of (c.sensors || [])) if (s.dev) s.dev = gx2TokenToSiemens(s.dev, false);
        }
        for (const lp of (proc.lamps || [])) if (lp.dev) lp.dev = gx2TokenToSiemens(lp.dev, false);
      }
      const vis = nextPlant.visual;
      if (vis) {
        for (const w of (vis.widgets || [])) {
          for (const f of ['dev', 'activeDev', 'openDev', 'valueDev', 'motorDev', 'triggerDev', 'onSensorDev']) {
            if (w[f]) w[f] = gx2TokenToSiemens(w[f], false);
          }
        }
      }
    }
    let nextScen = src.scenario ? JSON.parse(JSON.stringify(src.scenario)) : null;
    if (nextScen) {
      for (const ev of (nextScen.events || [])) {
        if (ev.dev) ev.dev = gx2TokenToSiemens(ev.dev, false);
      }
      for (const asrt of (nextScen.assertions || [])) {
        if (asrt.dev) asrt.dev = gx2TokenToSiemens(asrt.dev, false);
      }
    }
    return {
      ...src,
      plcType: 'SIEMENS S7-1200/1500 (TIA Portal)',
      globalLabels: nextLabels,
      pous: nextPous,
      plant: nextPlant,
      scenario: nextScen
    };
  }

  function sanitizeSclIdent(raw) {
    const s = String(raw || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
    return s || 'Tag_0';
  }

  function toSclOperand(tok, tagByDev) {
    const raw = String(tok || '').trim();
    if (!raw) return 'FALSE';
    const up = raw.toUpperCase();
    if (up === 'SM400') return 'TRUE';
    if (up === 'SM401') return 'FALSE';
    if (/^T#/i.test(raw)) return raw;
    if (/^16#[0-9A-F]+$/i.test(raw)) return raw;
    if (/^K-?\d+$/i.test(up)) return up.slice(1);
    if (/^H[0-9A-F]+$/i.test(up)) return `16#${up.slice(1)}`;
    if (/^-?\d+$/.test(raw)) return raw;
    const norm = up.replace(/^%/, '');
    if (tagByDev && tagByDev.has(norm)) return `"${tagByDev.get(norm).name}"`;
    if (/^(I|Q|M)\d+\.[0-7]$/.test(norm) || /^(IW|QW|MW)\d+$/.test(norm)) return `%${norm}`;
    return `"${sanitizeSclIdent(raw)}"`;
  }

  function generateTiaTagTable(projectState) {
    const src = projectState || {};
    const tagByDev = new Map();
    const rows = [];
    const addTag = (name, dataType, dev, comment) => {
      const cleanDev = String(dev || '').trim().toUpperCase().replace(/^%/, '');
      if (!cleanDev || tagByDev.has(cleanDev)) return;
      const safeName = sanitizeSclIdent(name || cleanDev);
      const entry = { name: safeName, dataType: dataType || 'Bool', logicalAddr: `%${cleanDev}`, dev: cleanDev, comment: String(comment || '').trim() };
      tagByDev.set(cleanDev, entry);
      rows.push(entry);
    };

    for (const lbl of (src.globalLabels || [])) {
      const dt = /^MW|^IW|^QW|^D\d+$/i.test(lbl.device || '') || lbl.dataType === 'Word' ? 'Int'
        : (lbl.dataType === 'DWord' ? 'DInt' : 'Bool');
      if (lbl.device) addTag(lbl.name, dt, lbl.device, lbl.comment);
    }

    const devPat = /\b%?(?:(?:I|Q|M)\d+\.[0-7]|(?:IW|QW|MW)\d+)\b/gi;
    for (const p of (src.pous || [])) {
      if (String(p.execType).toUpperCase() === 'FB') continue;
      const matches = String(p.ilCode || '').match(devPat) || [];
      for (const m of matches) {
        const clean = m.toUpperCase().replace(/^%/, '');
        const dt = /^(IW|QW|MW)/.test(clean) ? 'Int' : 'Bool';
        addTag(`Tag_${clean.replace('.', '_')}`, dt, clean, '');
      }
    }

    const header = ['Name', 'Path', 'Data Type', 'Logical Address', 'Comment'];
    const tsv = [header.join('\t'), ...rows.map(r => [r.name, 'Default tag table', r.dataType, r.logicalAddr, r.comment].join('\t'))].join('\r\n');
    const csv = [header.join(','), ...rows.map(r => [r.name, 'Default tag table', r.dataType, r.logicalAddr, `"${r.comment.replace(/"/g, '""')}"`].join(','))].join('\r\n');
    return { tsv, csv, tagByDev, rows };
  }

  function generateTiaScl(projectState, singlePouId = null) {
    const src = projectState || {};
    const { tagByDev } = generateTiaTagTable(src);
    const pous = (src.pous || []).filter(p => !singlePouId || p.id === singlePouId || String(p.execType).toUpperCase() === 'FB');
    const out = ['// ============================================================', '// Siemens TIA Portal (S7-1200 / S7-1500) SCL Export', '// Generated by GX-Bridge Studio FBD Editor', '// ============================================================', ''];

    // 1. Export FB POUs first
    for (const p of pous) {
      if (String(p.execType).toUpperCase() !== 'FB') continue;
      const il = p.ilCode || '';
      const g = ilToFbdGraph(il);
      const localNames = new Map((p.localLabels || []).map(l => [l.name.toUpperCase(), l]));
      const inVars = (p.localLabels || []).filter(l => /VAR_INPUT/i.test(l.comment || '') || !/out/i.test(l.name));
      const outVars = (p.localLabels || []).filter(l => /VAR_OUTPUT/i.test(l.comment || '') || /^out/i.test(l.name));
      out.push(`FUNCTION_BLOCK "${sanitizeSclIdent(p.name)}"`);
      out.push('VAR_INPUT');
      for (const v of inVars) out.push(`  ${sanitizeSclIdent(v.name)} : Bool; // ${v.comment || ''}`);
      out.push('END_VAR');
      out.push('VAR_OUTPUT');
      for (const v of outVars) out.push(`  ${sanitizeSclIdent(v.name)} : Bool; // ${v.comment || ''}`);
      out.push('END_VAR');
      out.push('BEGIN');
      out.push(...compileGraphToSclStatements(g, localNames, new Set(), new Set()));
      out.push('END_FUNCTION_BLOCK');
      out.push('');
    }

    // 2. Export SCAN / INITIAL POUs as FCs
    const callNames = [];
    for (const p of pous) {
      if (String(p.execType).toUpperCase() === 'FB') continue;
      const il = p.ilCode || '';
      const g = p.fbdGraph || ilToFbdGraph(il);
      const timers = new Set();
      const counters = new Set();
      const edges = [];
      const fbInsts = [];
      for (const n of (g.nodes || [])) {
        if (n.type === 'TON') timers.add(n.params?.timer || 'T0');
        else if (n.type === 'CTU') counters.add(n.params?.counter || 'C0');
        else if (n.type === 'RISE' || n.type === 'FALL') edges.push({ id: n.id, kind: n.type });
        else if (n.type === 'FB_CALL') fbInsts.push(n.params || {});
      }
      const fcName = sanitizeSclIdent(p.name);
      callNames.push({ name: fcName, execType: p.execType });
      out.push(`FUNCTION "${fcName}" : Void`);
      if (timers.size || counters.size || edges.length || fbInsts.length) {
        out.push('VAR_TEMP');
        out.push('  _tmp : Bool;');
        out.push('END_VAR');
      }
      out.push('BEGIN');
      out.push(...compileGraphToSclStatements(g, tagByDev, timers, counters));
      out.push('END_FUNCTION');
      out.push('');
    }

    // 3. OB1 Main calling all FCs
    if (!singlePouId && callNames.length > 0) {
      out.push('ORGANIZATION_BLOCK "Main"');
      out.push('BEGIN');
      for (const c of callNames) {
        out.push(`  "${c.name}"(); // [${c.execType}]`);
      }
      out.push('END_ORGANIZATION_BLOCK');
    }
    return out.join('\n');
  }

  function compileGraphToSclStatements(graph, tagByDev, timersSet, countersSet) {
    const nodes = (graph && graph.nodes) || [];
    const edges = (graph && graph.edges) || [];
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const inByPort = new Map(nodes.map(n => [n.id, new Map()]));
    for (const e of edges) {
      if (nodeMap.has(e.fromNode) && nodeMap.has(e.toNode)) {
        inByPort.get(e.toNode).set(e.toPort || 'IN', e);
      }
    }
    const getIns = (n) => getNodePorts(n).inputs.map(p => inByPort.get(n.id)?.get(p)).filter(Boolean);

    const exprScl = (nid) => {
      const n = nodeMap.get(nid);
      if (!n) return 'TRUE';
      const p = n.params || {};
      if (n.type === 'INPUT') {
        const opnd = toSclOperand(p.dev || 'I0.0', tagByDev);
        return p.negated ? `NOT ${opnd}` : opnd;
      }
      if (n.type === 'CMP') {
        const cmpOp = String(p.op || '=').replace(/^D/, '');
        return `(${toSclOperand(p.a || 'MW0', tagByDev)} ${cmpOp} ${toSclOperand(p.b || '0', tagByDev)})`;
      }
      if (n.type === 'TON') return `"IEC_${p.timer || 'T0'}".Q`;
      if (n.type === 'CTU') return `"IEC_${p.counter || 'C0'}".Q`;
      if (n.type === 'SR' || n.type === 'RS') return toSclOperand(p.dev || 'M0.0', tagByDev);
      if (n.type === 'NOT') {
        const ins = getIns(n);
        return ins.length ? `NOT (${exprScl(ins[0].fromNode)})` : 'FALSE';
      }
      if (n.type === 'RISE' || n.type === 'FALL') {
        const ins = getIns(n);
        const fn = n.type === 'RISE' ? 'R_TRIG' : 'F_TRIG';
        return ins.length ? `${fn}(${exprScl(ins[0].fromNode)})` : 'FALSE';
      }
      if (n.type === 'AND' || n.type === 'OR') {
        const ins = getIns(n);
        if (!ins.length) return 'TRUE';
        const sep = n.type === 'AND' ? ' AND ' : ' OR ';
        return `(${ins.map(e => exprScl(e.fromNode)).join(sep)})`;
      }
      return 'TRUE';
    };

    const stmts = [];
    const sorted = [...nodes].sort((a, b) => (a.y - b.y) || (a.x - b.x));
    for (const n of sorted) {
      const p = n.params || {};
      const ins = getIns(n);
      const cond = ins.length ? exprScl(ins[0].fromNode) : 'TRUE';
      if (n.type === 'TON') {
        const pt = gx2TokenToSiemens(p.preset || 'T#1s', true);
        stmts.push(`  "IEC_${p.timer || 'T0'}"(IN := ${cond}, PT := ${pt});`);
      } else if (n.type === 'CTU') {
        const pv = gx2TokenToSiemens(p.preset || '5', false);
        stmts.push(`  "IEC_${p.counter || 'C0'}"(CU := ${cond}, R := FALSE, PV := ${pv});`);
      } else if (n.type === 'SR') {
        const sE = inByPort.get(n.id)?.get('S');
        const rE = inByPort.get(n.id)?.get('R1');
        const sC = sE ? exprScl(sE.fromNode) : 'FALSE';
        const rC = rE ? exprScl(rE.fromNode) : 'FALSE';
        const q = toSclOperand(p.dev || 'M0.0', tagByDev);
        stmts.push(`  IF ${rC} THEN ${q} := FALSE; ELSIF ${sC} THEN ${q} := TRUE; END_IF;`);
      } else if (n.type === 'RS') {
        const rE = inByPort.get(n.id)?.get('R');
        const sE = inByPort.get(n.id)?.get('S1');
        const rC = rE ? exprScl(rE.fromNode) : 'FALSE';
        const sC = sE ? exprScl(sE.fromNode) : 'FALSE';
        const q = toSclOperand(p.dev || 'M0.0', tagByDev);
        stmts.push(`  IF ${sC} THEN ${q} := TRUE; ELSIF ${rC} THEN ${q} := FALSE; END_IF;`);
      } else if (n.type === 'COIL') {
        stmts.push(`  ${toSclOperand(p.dev || 'Q0.0', tagByDev)} := ${cond};${p.comment ? ' // ' + p.comment : ''}`);
      } else if (n.type === 'SET') {
        stmts.push(`  IF ${cond} THEN ${toSclOperand(p.dev || 'M0.0', tagByDev)} := TRUE; END_IF;${p.comment ? ' // ' + p.comment : ''}`);
      } else if (n.type === 'RST') {
        const tgt = String(p.dev || '').trim();
        if (/^T\d+$/i.test(tgt)) stmts.push(`  IF ${cond} THEN RESET_TIMER("IEC_${tgt.toUpperCase()}"); END_IF;`);
        else stmts.push(`  IF ${cond} THEN ${toSclOperand(tgt, tagByDev)} := FALSE; END_IF;${p.comment ? ' // ' + p.comment : ''}`);
      } else if (n.type === 'MOV') {
        stmts.push(`  IF ${cond} THEN ${toSclOperand(p.dst || 'MW0', tagByDev)} := ${toSclOperand(p.src || '0', tagByDev)}; END_IF;`);
      } else if (n.type === 'INC') {
        const op = /^DEC/i.test(p.op || '') ? '- 1' : '+ 1';
        const d = toSclOperand(p.dev || 'MW2', tagByDev);
        stmts.push(`  IF ${cond} THEN ${d} := ${d} ${op}; END_IF;`);
      } else if (n.type === 'MATH') {
        const sym = { ADD: '+', SUB: '-', MUL: '*', DIV: '/' }[String(p.op || 'ADD').replace(/P$/i, '').toUpperCase()] || '+';
        stmts.push(`  IF ${cond} THEN ${toSclOperand(p.dst || 'MW4', tagByDev)} := ${toSclOperand(p.a || 'MW0', tagByDev)} ${sym} ${toSclOperand(p.b || '1', tagByDev)}; END_IF;`);
      } else if (n.type === 'FB_CALL') {
        const mp = inByPort.get(n.id) || new Map();
        const args = (p.inPins || []).map(ip => `${sanitizeSclIdent(ip)} := ${mp.has(ip) ? exprScl(mp.get(ip).fromNode) : 'FALSE'}`).join(', ');
        stmts.push(`  "${sanitizeSclIdent(p.instName || 'CY_1')}"(${args});`);
      }
    }
    if (stmts.length === 0) stmts.push('  ; // Empty network');
    return stmts;
  }

  function generateTiaFbdGuide(graph, pouName) {
    const g = graph || { nodes: [], edges: [] };
    const nodes = g.nodes || [];
    const edges = g.edges || [];
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const inMap = new Map(nodes.map(n => [n.id, []]));
    for (const e of edges) {
      if (nodeMap.has(e.fromNode) && nodeMap.has(e.toNode)) inMap.get(e.toNode).push(e);
    }
    const desc = (nid) => {
      const n = nodeMap.get(nid);
      if (!n) return '?';
      const p = n.params || {};
      if (n.type === 'INPUT') return `${p.negated ? 'NOT ' : ''}%${String(p.dev || 'I0.0').replace(/^%/, '')}`;
      if (n.type === 'CMP') return `CMP(${p.a} ${p.op} ${p.b})`;
      if (n.type === 'AND') return `&(${inMap.get(n.id).map(e => desc(e.fromNode)).join(', ')})`;
      if (n.type === 'OR') return `>=1(${inMap.get(n.id).map(e => desc(e.fromNode)).join(', ')})`;
      if (n.type === 'NOT') return `NOT(${inMap.get(n.id).map(e => desc(e.fromNode)).join('')})`;
      if (n.type === 'RISE') return `P_TRIG(${inMap.get(n.id).map(e => desc(e.fromNode)).join('')})`;
      if (n.type === 'FALL') return `N_TRIG(${inMap.get(n.id).map(e => desc(e.fromNode)).join('')})`;
      if (n.type === 'TON') return `TON(${p.timer}, PT=${p.preset}).Q`;
      if (n.type === 'CTU') return `CTU(${p.counter}, PV=${p.preset}).Q`;
      if (n.type === 'SR' || n.type === 'RS') return `${n.type}(${p.dev}).Q`;
      return n.type;
    };
    const lines = [`=== [${pouName || 'POU'}] TIA Portal FBD 네트워크 구성표 ===`];
    let netIdx = 1;
    for (const n of [...nodes].sort((a, b) => (a.y - b.y) || (a.x - b.x))) {
      if (!SINK_TYPES.has(n.type) && n.type !== 'TON' && n.type !== 'CTU' && n.type !== 'SR' && n.type !== 'RS' && n.type !== 'FB_CALL') continue;
      const ins = inMap.get(n.id) || [];
      const srcExpr = ins.length ? ins.map(e => `${e.toPort}: ${desc(e.fromNode)}`).join(' | ') : 'TRUE';
      lines.push(`Network ${netIdx++}: [${buildNodeBodyLabel(n, 'SIEMENS')}]  <--  ${srcExpr}`);
    }
    return lines.join('\n');
  }

  /* =========================================================================
     Interactive Browser SVG Canvas + Inspector Controller
     ========================================================================= */
  const host = () => global.GxBridgeHost || {};
  const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const ui = {
    initialized: false,
    targetMode: 'GX2', // 'GX2' | 'SIEMENS'
    selectedNodeId: null,
    selectedEdgeId: null,
    zoom: 1,
    nextSeq: 1000,
    dragState: null, // { nodeId, startX, startY, origX, origY }
    wireState: null, // { fromNode, fromPort, curX, curY }
    lastNodeClick: { nodeId: null, timeMs: 0, x: 0, y: 0 },
    lastErrors: [],
    lastWarnings: [],
    lastIl: ''
  };

  function detectSiemensFromIlOrGraph(ilText, graph) {
    if (/\b%?(?:I|Q|M)\d+\.[0-7]\b/i.test(ilText || '') || /\bT#\d+/i.test(ilText || '')) return true;
    for (const n of ((graph && graph.nodes) || [])) {
      const p = n.params || {};
      if (n.type === 'SR' || n.type === 'RS') return true;
      if (/^%?(?:I|Q|M)\d+\.[0-7]$/i.test(p.dev || '') || /^T#/i.test(p.preset || '')) return true;
    }
    return false;
  }

  function getActiveFbdGraph() {
    const h = host();
    const layer = h.getActiveLayer ? h.getActiveLayer() : null;
    if (!layer) return null;
    const il = h.getDirectLayerIL ? h.getDirectLayerIL(layer) : (layer.ilCode || '');
    if (!layer.fbdGraph || (!layer._fbdDirty && layer._fbdSourceIl !== il)) {
      layer.fbdGraph = ilToFbdGraph(il);
      layer._fbdSourceIl = il;
      layer._fbdDirty = false;
    }
    return layer.fbdGraph;
  }

  function syncFromActiveLayerIL(force = false) {
    const h = host();
    const layer = h.getActiveLayer ? h.getActiveLayer() : null;
    if (!layer) return;
    const il = h.getDirectLayerIL ? h.getDirectLayerIL(layer) : (layer.ilCode || '');
    if (force || !layer.fbdGraph || (!layer._fbdDirty && layer._fbdSourceIl !== il)) {
      layer.fbdGraph = ilToFbdGraph(il);
      layer._fbdSourceIl = il;
      layer._fbdDirty = false;
      ui.selectedNodeId = null;
      ui.selectedEdgeId = null;
    }
    if (detectSiemensFromIlOrGraph(il, layer.fbdGraph)) {
      ui.targetMode = 'SIEMENS';
    }
    renderEditor();
  }

  function compileToActiveLayer(silent = false) {
    const g = getActiveFbdGraph();
    if (!g) return false;
    const res = fbdGraphToIl(g);
    ui.lastErrors = res.errors || [];
    ui.lastWarnings = res.warnings || [];
    ui.lastIl = res.il || '';
    if (res.errors && res.errors.length > 0) {
      renderInspector();
      if (!silent && host().showToast) host().showToast(`FBD 컴파일 오류: ${res.errors[0]}`, '❌');
      return false;
    }
    const h = host();
    const layer = h.getActiveLayer ? h.getActiveLayer() : null;
    if (layer) {
      layer._fbdSourceIl = res.il;
      layer._fbdDirty = false;
    }
    if (h.applyGeneratedIL) h.applyGeneratedIL(res.il);
    if (h.persistProject) h.persistProject();
    renderInspector();
    if (!silent && host().showToast) host().showToast('🧩 FBD를 표준 IL로 컴파일해 래더·CSV에 반영했습니다!', '✅');
    return true;
  }

  function refreshCompiledPreview() {
    const g = getActiveFbdGraph();
    if (!g) return;
    const res = fbdGraphToIl(g);
    ui.lastErrors = res.errors || [];
    ui.lastWarnings = res.warnings || [];
    ui.lastIl = res.il || '';
  }

  function addNodeToCenter(type, extraParams) {
    const g = getActiveFbdGraph();
    if (!g) return;
    const wrap = document.getElementById('fbd-canvas-wrap');
    const cx = wrap ? Math.round((wrap.scrollLeft + wrap.clientWidth * 0.35) / ui.zoom) : 120;
    const cy = wrap ? Math.round((wrap.scrollTop + wrap.clientHeight * 0.35) / ui.zoom) : 100;
    const nid = `u_${ui.nextSeq++}`;
    const siemensDefaults = ui.targetMode === 'SIEMENS' ? {
      INPUT: { dev: 'I0.0' },
      CMP: { a: 'MW0', b: '1' },
      TON: { timer: 'T0', preset: 'T#2s' },
      CTU: { counter: 'C0', preset: '5' },
      COIL: { dev: 'Q0.0' },
      SET: { dev: 'M0.0' },
      RST: { dev: 'M0.0' },
      SR: { dev: 'M0.0' },
      RS: { dev: 'M0.0' },
      MOV: { src: '1', dst: 'MW0' },
      INC: { op: 'INCP', dev: 'MW2' },
      MATH: { op: 'ADD', a: 'MW0', b: '1', dst: 'MW2' }
    }[type] : null;
    let params = cloneParams(type, Object.assign({}, siemensDefaults || {}, extraParams || {}));
    if (type === 'FB_CALL') {
      const h = host();
      const fbLayers = h.getFbLayers ? h.getFbLayers() : [];
      if (fbLayers.length > 0 && !extraParams?.fbName) {
        const fb = fbLayers[0];
        const pins = h.inferFbPins ? h.inferFbPins(fb) : { ins: ['in_start'], outs: ['out_cy'] };
        const prefix = fb.name.replace(/^FB_?/i, '') || fb.name;
        const cnt = g.nodes.filter(n => n.type === 'FB_CALL').length + 1;
        params = cloneParams('FB_CALL', {
          fbName: fb.name,
          instName: `${prefix}_${cnt}`,
          inPins: pins.ins.length ? pins.ins : ['IN1'],
          outPins: pins.outs.length ? pins.outs : ['OUT1'],
          outTargets: {}
        });
      }
    }
    const node = { id: nid, type, x: Math.max(20, cx), y: Math.max(30, cy), params };
    g.nodes.push(node);
    ui.selectedNodeId = nid;
    ui.selectedEdgeId = null;
    const layer = host().getActiveLayer ? host().getActiveLayer() : null;
    if (layer) layer._fbdDirty = true;
    if (host().persistProject) host().persistProject();
    renderEditor();
  }

  function deleteSelected() {
    const g = getActiveFbdGraph();
    if (!g) return;
    let changed = false;
    if (ui.selectedNodeId) {
      g.nodes = g.nodes.filter(n => n.id !== ui.selectedNodeId);
      g.edges = g.edges.filter(e => e.fromNode !== ui.selectedNodeId && e.toNode !== ui.selectedNodeId);
      ui.selectedNodeId = null;
      changed = true;
    } else if (ui.selectedEdgeId) {
      g.edges = g.edges.filter(e => e.id !== ui.selectedEdgeId);
      ui.selectedEdgeId = null;
      changed = true;
    }
    if (changed) {
      const layer = host().getActiveLayer ? host().getActiveLayer() : null;
      if (layer) layer._fbdDirty = true;
      if (host().persistProject) host().persistProject();
      renderEditor();
    }
  }

  function getPortPosition(node, portName, isOutput) {
    const dim = getNodeDimensions(node);
    const ports = getNodePorts(node);
    const list = isOutput ? ports.outputs : ports.inputs;
    const idx = Math.max(0, list.indexOf(portName));
    const px = isOutput ? (node.x + dim.w) : node.x;
    const py = node.y + dim.headerH + 14 + idx * 22;
    return { x: px, y: py };
  }

  function isSimDeviceLive(dev) {
    const eng = global.simEngine;
    if (!eng || !global.simUiState || (!global.simUiState.running && !global.simUiState.hasStepped)) return null;
    const d = String(dev || '').trim();
    if (!d) return null;
    const layer = host().getActiveLayer ? host().getActiveLayer() : null;
    const resolved = host().resolveTokenForLayer ? host().resolveTokenForLayer(d, layer) : d;
    try {
      return Boolean(eng.getBit(resolved));
    } catch {
      return null;
    }
  }

  function buildToolbarHtml() {
    const isSiemens = ui.targetMode === 'SIEMENS';
    return `
      <div class="fbd-toolbar">
        <div class="fbd-tool-group">
          <div class="mode-segmented" style="margin-right:4px;" title="PLC 대상 전환 (미쓰비시 GX2 / 지멘스 S7-1200/1500)">
            <button type="button" class="mode-btn ${!isSiemens ? 'active' : ''}" id="btn-fbd-mode-gx2" data-fbd-target="GX2">🔵 GX2</button>
            <button type="button" class="mode-btn ${isSiemens ? 'active' : ''}" id="btn-fbd-mode-siemens" data-fbd-target="SIEMENS">🟢 지멘스 S7</button>
          </div>
          <button type="button" class="btn btn-outline fbd-add-btn" data-fbd-add="INPUT">+ 입력</button>
          <button type="button" class="btn btn-outline fbd-add-btn" data-fbd-add="AND">+ AND</button>
          <button type="button" class="btn btn-outline fbd-add-btn" data-fbd-add="OR">+ OR</button>
          <button type="button" class="btn btn-outline fbd-add-btn" data-fbd-add="COIL">+ 코일</button>
          <select id="fbd-add-select" class="ai-effort-select" style="width:auto; min-width:118px; padding:4px 8px;" title="기타 FBD 블록 추가">
            <option value="">+ 블록 추가 ▾</option>
            <optgroup label="비교 · 논리 · 엣지">
              <option value="CMP">비교 (CMP)</option>
              <option value="NOT">NOT</option>
              <option value="RISE">↑ 엣지 (PLS)</option>
              <option value="FALL">↓ 엣지 (PLF)</option>
            </optgroup>
            <optgroup label="타이머 · 카운터 · 래치">
              <option value="TON">타이머 (TON)</option>
              <option value="CTU">카운터 (CTU)</option>
              <option value="SR">SR 래치</option>
              <option value="RS">RS 래치</option>
            </optgroup>
            <optgroup label="출력 · 데이터 · 연산">
              <option value="SET">SET 코일</option>
              <option value="RST">RST 코일</option>
              <option value="MOV">데이터 이동 (MOV)</option>
              <option value="INC">증감 (INCP)</option>
              <option value="MATH">사칙연산 (MATH)</option>
            </optgroup>
            <optgroup label="제어문 · FB">
              <option value="BOX">제어문·박스 (MC/MCR/CJ/FOR...)</option>
              <option value="FB_CALL">FB 호출 (FB)</option>
            </optgroup>
          </select>
        </div>
        <div class="fbd-tool-group">
          <button type="button" class="btn btn-outline" id="btn-fbd-conv-siemens" style="display:${isSiemens ? '' : 'none'}; border-color:#10b981; color:#6ee7b7;" title="현재 프로젝트 전체(POU·라벨·가상설비)를 지멘스 S7-1200/1500(%I/%Q/%M/T#)으로 변환합니다">🏭 지멘스 변환</button>
          <button type="button" class="btn btn-amber" id="btn-fbd-tia-export" style="display:${isSiemens ? '' : 'none'}; padding:4px 9px; font-size:11px; font-weight:700;" title="TIA Portal S7-1200/1500용 SCL 소스, PLC 태그 테이블, FBD 구성표를 내보냅니다">📤 TIA 내보내기</button>
          <button type="button" class="btn btn-outline" id="btn-fbd-from-il" title="좌측 IL 코드에서 FBD를 다시 생성합니다">📥 IL → FBD</button>
          <button type="button" class="btn btn-outline" id="btn-fbd-layout" title="블록과 배선을 깔끔하게 자동 정렬합니다">📐 정렬</button>
          <button type="button" class="btn btn-outline" id="btn-fbd-zoom-out" style="padding:3px 7px;">−</button>
          <span id="fbd-zoom-lbl" style="font-family:Consolas,monospace; font-size:11px; color:#94a3b8; min-width:38px; text-align:center;">100%</span>
          <button type="button" class="btn btn-outline" id="btn-fbd-zoom-in" style="padding:3px 7px;">+</button>
          <button type="button" class="btn btn-ghost" id="btn-fbd-delete" style="color:#f87171;" title="선택된 블록 또는 선 삭제 (Delete)">🗑 삭제</button>
          <button type="button" class="btn btn-success" id="btn-fbd-compile" style="font-weight:700;" title="현재 FBD 회로를 IL로 컴파일해 래더 뷰어와 CSV에 반영합니다">⚡ FBD → IL · 래더 반영</button>
        </div>
      </div>
      <div class="ladder-sim-bar" id="fbd-sim-bar" style="margin:0; border-radius:0; border-left:none; border-right:none; border-top:none;">
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <span style="font-weight:700; color:#f8fafc;">⚡ FBD 실시간 시뮬레이션</span>
          <span id="fbd-target-badge" class="ai-engine-pill ok" style="font-size:10px;">GX2</span>
          <button type="button" class="btn btn-success" id="btn-fbd-sim-run" style="padding:3px 9px; font-size:11px; font-weight:700;">▶ RUN</button>
          <button type="button" class="btn btn-amber" id="btn-fbd-sim-pause" style="padding:3px 8px; font-size:11px;" disabled>⏸</button>
          <button type="button" class="btn btn-outline" id="btn-fbd-sim-step" style="padding:3px 8px; font-size:11px;">⏭ 1스캔</button>
          <button type="button" class="btn btn-ghost" id="btn-fbd-sim-reset" style="padding:3px 8px; font-size:11px; color:#f87171;">⏹ 리셋</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="ai-engine-pill warn" id="fbd-sim-pill">STOPPED</span>
          <span id="fbd-sim-stats" style="font-family:Consolas,monospace; font-size:11px; color:#cbd5e1;">Scan: 0 | Time: 0.0s</span>
          <span style="font-size:11px; color:#94a3b8;">💡 입력(INPUT) 블록 더블클릭으로 ON/OFF 전환</span>
        </div>
      </div>
    `;
  }

  function buildNodeBodyLabel(node, modeOverride = null) {
    const p = node.params || {};
    const isS7 = (modeOverride || ui.targetMode) === 'SIEMENS';
    const fmtDev = (d, def) => {
      const v = String(d || def || '').trim();
      if (isS7 && /^(?:I|Q|M)\d+\.[0-7]$/i.test(v)) return `%${v.toUpperCase()}`;
      if (isS7 && /^(?:IW|QW|MW)\d+$/i.test(v)) return `%${v.toUpperCase()}`;
      return v;
    };
    switch (node.type) {
      case 'INPUT': return `${p.negated ? '/' : ''}${fmtDev(p.dev, isS7 ? 'I0.0' : 'X0')}`;
      case 'CMP': return `${fmtDev(p.a, isS7 ? 'MW0' : 'D0')} ${p.op || '='} ${p.b || (isS7 ? '0' : 'K0')}`;
      case 'AND': return '&';
      case 'OR': return '≥1';
      case 'NOT': return isS7 ? 'NOT' : '1 (NOT)';
      case 'RISE': return isS7 ? 'P_TRIG' : '↑ (LDP)';
      case 'FALL': return isS7 ? 'N_TRIG' : '↓ (LDF)';
      case 'SR': return `SR (${fmtDev(p.dev, 'M0.0')})`;
      case 'RS': return `RS (${fmtDev(p.dev, 'M0.0')})`;
      case 'TON': return isS7 ? `TON ${p.timer || 'T0'} (${p.preset || 'T#2s'})` : `${p.timer || 'T0'} (${p.preset || 'K10'})`;
      case 'CTU': return isS7 ? `CTU ${p.counter || 'C0'} (${p.preset || '5'})` : `${p.counter || 'C0'} (${p.preset || 'K5'})`;
      case 'COIL': return isS7 ? `= ${fmtDev(p.dev, 'Q0.0')}` : `( ) ${p.dev || 'Y0'}`;
      case 'SET': return `(S) ${fmtDev(p.dev, isS7 ? 'M0.0' : 'M0')}`;
      case 'RST': return `(R) ${fmtDev(p.dev, isS7 ? 'M0.0' : 'M0')}`;
      case 'MOV': return isS7 ? `MOVE ${fmtDev(p.src, '0')} → ${fmtDev(p.dst, 'MW0')}` : `${p.src || 'K0'} → ${p.dst || 'D0'}`;
      case 'INC': return `${(p.op || 'INCP').toUpperCase()} ${fmtDev(p.dev, isS7 ? 'MW2' : 'D1')}`;
      case 'MATH': return `${fmtDev(p.a, 'D0')} ${p.op || '+'} ${p.b || '1'} → ${fmtDev(p.dst, 'D1')}`;
      case 'BOX': return String(p.rawCmd || 'BOX').slice(0, 18);
      case 'FB_CALL': return `${p.instName || 'CY_1'} (${p.fbName || 'FB'})`;
      default: return node.type;
    }
  }

  function renderCanvas() {
    const svg = document.getElementById('fbd-svg-canvas');
    const g = getActiveFbdGraph();
    if (!svg || !g) return;

    const nodes = g.nodes || [];
    const edges = g.edges || [];
    const nodeMap = new Map(nodes.map(n => [n.id, n]));

    let maxX = 960;
    let maxY = 540;
    for (const n of nodes) {
      const dim = getNodeDimensions(n);
      maxX = Math.max(maxX, n.x + dim.w + 120);
      maxY = Math.max(maxY, n.y + dim.h + 120);
    }

    const W = maxX;
    const H = maxY;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.style.width = `${Math.round(W * ui.zoom)}px`;
    svg.style.height = `${Math.round(H * ui.zoom)}px`;

    let out = `
      <defs>
        <pattern id="fbd-grid-pat" width="24" height="24" patternUnits="userSpaceOnUse">
          <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#1e293b" stroke-width="0.8"/>
        </pattern>
      </defs>
      <rect x="0" y="0" width="${W}" height="${H}" fill="#080d1a"/>
      <rect x="0" y="0" width="${W}" height="${H}" fill="url(#fbd-grid-pat)"/>
    `;

    // Section statements & jump/subroutine pointers
    for (const st of (g.statements || [])) {
      const txt = String(st.text || '').trim();
      if (!txt) continue;
      if (st.kind === 'ptr' || /^(?:P|I)\d+:?$/i.test(txt)) {
        out += `<text x="24" y="${Number(st.y || 20)}" font-family="Consolas,monospace" font-size="11.5" font-weight="800" fill="#c084fc">▶ ${escHtml(txt.replace(/:$/, '').toUpperCase())}</text>`;
      } else {
        out += `<text x="24" y="${Number(st.y || 20)}" font-family="'Malgun Gothic',Consolas,sans-serif" font-size="11.5" font-weight="700" fill="#fbbf24">;* [${escHtml(txt)}]</text>`;
      }
    }

    // Edges (smooth cubic Bezier)
    for (const e of edges) {
      const fn = nodeMap.get(e.fromNode);
      const tn = nodeMap.get(e.toNode);
      if (!fn || !tn) continue;
      const p1 = getPortPosition(fn, e.fromPort || 'OUT', true);
      const p2 = getPortPosition(tn, e.toPort || 'IN', false);
      const dx = Math.max(36, Math.abs(p2.x - p1.x) * 0.5);
      const pathD = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
      const selected = ui.selectedEdgeId === e.id;
      const srcLive = fn.type === 'INPUT' ? isSimDeviceLive(fn.params?.dev) : (fn.type === 'TON' ? isSimDeviceLive(fn.params?.timer) : null);
      const activeBit = srcLive === null ? false : (fn.params?.negated ? !srcLive : srcLive);
      const strokeCol = selected ? '#f59e0b' : (activeBit ? '#34d399' : '#64748b');
      out += `<g class="fbd-edge-g" data-edge-id="${escHtml(e.id)}" style="cursor:pointer;">`;
      out += `<path d="${pathD}" fill="none" stroke="transparent" stroke-width="12"/>`;
      out += `<path d="${pathD}" fill="none" stroke="${strokeCol}" stroke-width="${selected ? 3 : 2}"/>`;
      out += `</g>`;
    }

    // Rubber-band wire preview
    if (ui.wireState) {
      const fn = nodeMap.get(ui.wireState.fromNode);
      if (fn) {
        const p1 = getPortPosition(fn, ui.wireState.fromPort, true);
        const p2 = { x: ui.wireState.curX, y: ui.wireState.curY };
        const dx = Math.max(30, Math.abs(p2.x - p1.x) * 0.45);
        out += `<path d="M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="5,4"/>`;
      }
    }

    // Nodes
    for (const n of nodes) {
      const spec = NODE_SPECS[n.type] || NODE_SPECS.BOX;
      const dim = getNodeDimensions(n);
      const ports = getNodePorts(n);
      const isSel = ui.selectedNodeId === n.id;
      const liveDev = n.type === 'INPUT' || n.type === 'COIL' || n.type === 'SET' || n.type === 'SR' || n.type === 'RS' ? n.params?.dev : (n.type === 'TON' ? n.params?.timer : (n.type === 'CTU' ? n.params?.counter : ''));
      const liveState = liveDev ? isSimDeviceLive(liveDev) : null;
      const isEnergized = liveState === null ? false : (n.type === 'INPUT' && n.params?.negated ? !liveState : liveState);
      const borderCol = isSel ? '#f59e0b' : (isEnergized ? '#34d399' : '#334155');
      const borderW = isSel ? 2.4 : (isEnergized ? 2 : 1.3);

      out += `<g class="fbd-node-g" data-node-id="${escHtml(n.id)}" style="cursor:grab;">`;
      out += `<rect x="${n.x}" y="${n.y}" width="${dim.w}" height="${dim.h}" rx="7" fill="#0f172a" stroke="${borderCol}" stroke-width="${borderW}"/>`;
      out += `<rect x="${n.x}" y="${n.y}" width="${dim.w}" height="${dim.headerH}" rx="7" fill="${spec.color}"/>`;
      out += `<rect x="${n.x}" y="${n.y + dim.headerH - 6}" width="${dim.w}" height="6" fill="${spec.color}"/>`;
      out += `<text x="${n.x + 8}" y="${n.y + 15.5}" font-family="'Malgun Gothic',Consolas,sans-serif" font-size="10.5" font-weight="700" fill="#f8fafc">${escHtml(spec.title)}</text>`;
      if (n.type === 'INPUT' && n.params?.dev) {
        const pillOn = liveState === true;
        out += `<g class="fbd-toggle-pill" data-node-id="${escHtml(n.id)}" style="cursor:pointer;">`;
        out += `<rect x="${n.x + dim.w - 36}" y="${n.y + 4}" width="30" height="16" rx="4" fill="${pillOn ? '#10b981' : '#0f172a'}" stroke="${pillOn ? '#a7f3d0' : '#475569'}" stroke-width="1"/>`;
        out += `<text x="${n.x + dim.w - 21}" y="${n.y + 15}" font-family="Consolas,monospace" font-size="9" font-weight="700" fill="${pillOn ? '#022c22' : '#cbd5e1'}" text-anchor="middle">${pillOn ? 'ON' : 'OFF'}</text>`;
        out += `</g>`;
      }

      const bodyLabel = buildNodeBodyLabel(n);
      const labelY = n.y + dim.headerH + Math.max(20, (dim.h - dim.headerH) / 2 + 4);
      out += `<text x="${n.x + dim.w / 2}" y="${labelY}" font-family="Consolas,'Malgun Gothic',monospace" font-size="11.5" font-weight="700" fill="${isEnergized ? '#34d399' : '#e2e8f0'}" text-anchor="middle">${escHtml(bodyLabel)}</text>`;

      if (n.params?.comment) {
        out += `<text x="${n.x + dim.w / 2}" y="${n.y + dim.h + 12}" font-family="'Malgun Gothic',sans-serif" font-size="9.5" fill="#94a3b8" text-anchor="middle">${escHtml(String(n.params.comment).slice(0, 22))}</text>`;
      }

      // Input ports (left)
      ports.inputs.forEach((pn, idx) => {
        const py = n.y + dim.headerH + 14 + idx * 22;
        out += `<circle class="fbd-port" data-port-dir="in" data-node-id="${escHtml(n.id)}" data-port-name="${escHtml(pn)}" cx="${n.x}" cy="${py}" r="5.5" fill="#1e293b" stroke="#38bdf8" stroke-width="1.6" style="cursor:crosshair;"/>`;
        if (ports.inputs.length > 1 || n.type === 'FB_CALL') {
          out += `<text x="${n.x + 8}" y="${py + 3.5}" font-family="Consolas,monospace" font-size="9" fill="#94a3b8">${escHtml(pn)}</text>`;
        }
      });

      // Output ports (right)
      ports.outputs.forEach((pn, idx) => {
        const py = n.y + dim.headerH + 14 + idx * 22;
        out += `<circle class="fbd-port" data-port-dir="out" data-node-id="${escHtml(n.id)}" data-port-name="${escHtml(pn)}" cx="${n.x + dim.w}" cy="${py}" r="5.5" fill="#1e293b" stroke="#34d399" stroke-width="1.6" style="cursor:crosshair;"/>`;
        if (ports.outputs.length > 1 || n.type === 'FB_CALL') {
          out += `<text x="${n.x + dim.w - 8}" y="${py + 3.5}" font-family="Consolas,monospace" font-size="9" fill="#94a3b8" text-anchor="end">${escHtml(pn)}</text>`;
        }
      });

      out += `</g>`;
    }

    svg.innerHTML = out;
    const zLbl = document.getElementById('fbd-zoom-lbl');
    if (zLbl) zLbl.textContent = `${Math.round(ui.zoom * 100)}%`;
  }

  function renderInspector() {
    const box = document.getElementById('fbd-inspector-body');
    if (!box) return;
    refreshCompiledPreview();
    const g = getActiveFbdGraph();
    const node = g && ui.selectedNodeId ? (g.nodes || []).find(n => n.id === ui.selectedNodeId) : null;

    let html = '';
    if (node) {
      const p = node.params || {};
      const spec = NODE_SPECS[node.type] || NODE_SPECS.BOX;
      html += `<div class="fbd-prop-card">`;
      html += `<div style="font-weight:700; color:#f8fafc; margin-bottom:8px; font-size:12px;">${escHtml(spec.title)} <span style="color:#64748b; font-size:10px;">(${escHtml(node.id)})</span></div>`;

      const field = (key, label, val, type = 'text') => {
        if (type === 'checkbox') {
          return `<label class="fbd-prop-chk"><input type="checkbox" data-fbd-prop="${key}" ${val ? 'checked' : ''}/> <span>${label}</span></label>`;
        }
        return `<label class="fbd-prop-field"><span>${label}</span><input type="${type}" data-fbd-prop="${key}" value="${escHtml(val ?? '')}"/></label>`;
      };

      if (node.type === 'INPUT') {
        html += field('dev', ui.targetMode === 'SIEMENS' ? '주소 (I0.0 / Q0.0 / M0.0)' : '디바이스 (X/Y/M/T/C)', p.dev);
        html += field('negated', 'B접점 반전 (NOT)', p.negated, 'checkbox');
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'SR' || node.type === 'RS') {
        html += field('dev', '래치 출력 비트 (M0.0 / Q0.0)', p.dev);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'CMP') {
        html += `<label class="fbd-prop-field"><span>연산자</span><select data-fbd-prop="op">${['=', '<>', '>', '>=', '<', '<=', 'D=', 'D<>', 'D>', 'D>=', 'D<', 'D<='].map(o => `<option value="${escHtml(o)}" ${p.op === o ? 'selected' : ''}>${escHtml(o)}</option>`).join('')}</select></label>`;
        html += field('a', '값 A (예: D0)', p.a);
        html += field('b', '값 B (예: K1)', p.b);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'AND' || node.type === 'OR') {
        html += `<label class="fbd-prop-field"><span>입력 핀 수 (2~6)</span><input type="number" min="2" max="6" data-fbd-prop="inCount" value="${Number(p.inCount || 2)}"/></label>`;
      } else if (node.type === 'TON') {
        html += field('timer', '타이머 (T0~)', p.timer);
        html += field('preset', '설정치 (예: K10)', p.preset);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'CTU') {
        html += field('counter', '카운터 (C0~)', p.counter);
        html += field('preset', '설정치 (예: K5)', p.preset);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'COIL' || node.type === 'SET' || node.type === 'RST') {
        html += field('dev', '대상 디바이스 (Y/M/T)', p.dev);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'MOV') {
        html += field('src', '원본 (예: K1, D0)', p.src);
        html += field('dst', '대상 (예: D0)', p.dst);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'INC') {
        html += `<label class="fbd-prop-field"><span>명령</span><select data-fbd-prop="op">${['INCP', 'DECP', 'INC', 'DEC'].map(o => `<option value="${o}" ${p.op === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
        html += field('dev', '워드 디바이스', p.dev);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'MATH') {
        html += field('op', '연산 (ADD/SUB/MUL/DIV)', p.op);
        html += field('a', '값 A', p.a);
        html += field('b', '값 B', p.b);
        html += field('dst', '결과 저장', p.dst);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'BOX') {
        html += field('rawCmd', '명령어 전체', p.rawCmd);
        html += field('comment', '코멘트', p.comment);
      } else if (node.type === 'FB_CALL') {
        html += field('instName', '인스턴스명 (예: CY_1)', p.instName);
        html += field('fbName', 'FB 이름 (예: FB_CY)', p.fbName);
        html += `<div style="font-size:10.5px; color:#94a3b8; margin-top:4px;">입력 핀: ${escHtml((p.inPins || []).join(', '))}<br/>출력 핀: ${escHtml((p.outPins || []).join(', '))}</div>`;
      }
      html += `</div>`;
    } else if (ui.selectedEdgeId) {
      html += `<div class="fbd-prop-card" style="color:#fbbf24; font-size:11.5px;">선택된 연결선 (${escHtml(ui.selectedEdgeId)})<br/><span style="color:#94a3b8;">Delete 키 또는 상단 🗑 삭제 버튼으로 제거할 수 있습니다.</span></div>`;
    } else {
      html += `<div class="fbd-prop-card" style="color:#94a3b8; font-size:11px; line-height:1.5;">
        • 블록을 드래그해 배치하세요.<br/>
        • 오른쪽 초록 포트(출력)에서 왼쪽 파란 포트(입력)로 드래그해 선을 연결하세요.<br/>
        • 수정 후 <strong>⚡ FBD → IL · 래더 반영</strong>을 누르면 래더 뷰어·시뮬레이터·CSV에 적용됩니다.
      </div>`;
    }

    const statusBadge = ui.lastErrors.length > 0
      ? `<div style="color:#f87171; font-size:11px; margin-bottom:6px;">❌ ${escHtml(ui.lastErrors[0])}</div>`
      : (ui.lastWarnings.length > 0
        ? `<div style="color:#fbbf24; font-size:11px; margin-bottom:6px;">⚠️ ${escHtml(ui.lastWarnings[0])}</div>`
        : `<div style="color:#34d399; font-size:11px; margin-bottom:6px;">✔ 컴파일 준비 완료</div>`);

    html += `
      <div class="fbd-prop-card" style="flex:1; display:flex; flex-direction:column; min-height:140px;">
        <div style="font-weight:700; color:#cbd5e1; font-size:11.5px; margin-bottom:4px;">실시간 생성 IL 미리보기</div>
        ${statusBadge}
        <pre class="fbd-il-preview">${escHtml(ui.lastIl)}</pre>
      </div>
    `;
    box.innerHTML = html;

    box.querySelectorAll('[data-fbd-prop]').forEach(el => {
      const evName = (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'number') ? 'change' : 'input';
      el.addEventListener(evName, () => {
        if (!node) return;
        const prop = el.dataset.fbdProp;
        if (!node.params) node.params = {};
        if (el.type === 'checkbox') node.params[prop] = Boolean(el.checked);
        else if (el.type === 'number') node.params[prop] = Math.max(2, Math.min(6, parseInt(el.value, 10) || 2));
        else node.params[prop] = el.value;
        const layer = host().getActiveLayer ? host().getActiveLayer() : null;
        if (layer) layer._fbdDirty = true;
        if (host().persistProject) host().persistProject();
        renderCanvas();
        if (evName === 'change') renderInspector();
        else {
          refreshCompiledPreview();
          const pre = box.querySelector('.fbd-il-preview');
          if (pre) pre.textContent = ui.lastIl;
        }
      });
    });
  }

  function updateFbdSimBar() {
    const runBtn = document.getElementById('btn-fbd-sim-run');
    const pauseBtn = document.getElementById('btn-fbd-sim-pause');
    const pill = document.getElementById('fbd-sim-pill');
    const stats = document.getElementById('fbd-sim-stats');
    const tBadge = document.getElementById('fbd-target-badge');
    const gxBtn = document.getElementById('btn-fbd-mode-gx2');
    const s7Btn = document.getElementById('btn-fbd-mode-siemens');
    const convS7Btn = document.getElementById('btn-fbd-conv-siemens');
    const tiaExpBtn = document.getElementById('btn-fbd-tia-export');
    const running = Boolean(global.simUiState && global.simUiState.running);
    const eng = global.simEngine;
    const isS7 = ui.targetMode === 'SIEMENS';
    if (gxBtn) gxBtn.classList.toggle('active', !isS7);
    if (s7Btn) s7Btn.classList.toggle('active', isS7);
    if (convS7Btn) convS7Btn.style.display = isS7 ? '' : 'none';
    if (tiaExpBtn) tiaExpBtn.style.display = isS7 ? '' : 'none';
    if (tBadge) {
      tBadge.textContent = ui.targetMode === 'SIEMENS' ? 'SIEMENS S7-1200/1500' : 'GX2';
      tBadge.className = ui.targetMode === 'SIEMENS' ? 'ai-engine-pill ok' : 'ai-engine-pill warn';
    }
    if (runBtn) runBtn.disabled = running;
    if (pauseBtn) pauseBtn.disabled = !running;
    if (pill) {
      pill.textContent = running ? 'RUNNING' : 'STOPPED';
      pill.className = running ? 'ai-engine-pill ok' : 'ai-engine-pill warn';
    }
    if (stats && eng) {
      stats.textContent = `Scan: ${eng.scanCount} | Time: ${(eng.elapsedMs / 1000).toFixed(1)}s`;
    }
  }

  function renderEditor() {
    renderCanvas();
    renderInspector();
    updateFbdSimBar();
  }

  function svgClientToCoords(svg, clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    const vb = svg.viewBox && svg.viewBox.baseVal;
    const vbW = vb && vb.width ? vb.width : rect.width;
    const vbH = vb && vb.height ? vb.height : rect.height;
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * vbW,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * vbH
    };
  }

  function attachCanvasEvents() {
    const pane = document.getElementById('fbd-viewer-pane');
    if (!pane) return;

    pane.querySelectorAll('[data-fbd-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.targetMode = btn.dataset.fbdTarget === 'SIEMENS' ? 'SIEMENS' : 'GX2';
        renderEditor();
      });
    });
    document.getElementById('btn-fbd-conv-siemens')?.addEventListener('click', () => {
      const h = host();
      if (!h.getCurrentProjectState || !h.applyConvertedProject) return;
      const curProj = h.getCurrentProjectState();
      const s7Proj = convertProjectToSiemens(curProj);
      ui.targetMode = 'SIEMENS';
      h.applyConvertedProject(s7Proj);
      syncFromActiveLayerIL(true);
      if (h.showToast) h.showToast('🟢 전체 프로젝트(POU·라벨·가상설비·시나리오)를 지멘스 S7-1200/1500 주소로 변환했습니다!', '✅');
    });
    document.getElementById('btn-fbd-tia-export')?.addEventListener('click', openTiaExportModal);
    document.getElementById('fbd-add-select')?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val) {
        addNodeToCenter(val);
        e.target.value = '';
      }
    });
    pane.querySelectorAll('[data-fbd-add]').forEach(btn => {
      btn.addEventListener('click', () => addNodeToCenter(btn.dataset.fbdAdd));
    });
    document.getElementById('btn-fbd-from-il')?.addEventListener('click', () => {
      syncFromActiveLayerIL(true);
      if (host().showToast) host().showToast('📥 현재 POU IL 코드에서 FBD 블록을 다시 생성했습니다.', '✅');
    });
    document.getElementById('btn-fbd-layout')?.addEventListener('click', () => {
      const g = getActiveFbdGraph();
      if (g) {
        autoLayoutFbdGraph(g);
        renderEditor();
      }
    });
    document.getElementById('btn-fbd-zoom-in')?.addEventListener('click', () => {
      ui.zoom = Math.min(1.8, Math.round((ui.zoom + 0.15) * 100) / 100);
      renderCanvas();
    });
    document.getElementById('btn-fbd-zoom-out')?.addEventListener('click', () => {
      ui.zoom = Math.max(0.5, Math.round((ui.zoom - 0.15) * 100) / 100);
      renderCanvas();
    });
    document.getElementById('btn-fbd-delete')?.addEventListener('click', deleteSelected);
    document.getElementById('btn-fbd-compile')?.addEventListener('click', () => compileToActiveLayer(false));

    const ensureCompiledBeforeSim = () => {
      const layer = host().getActiveLayer ? host().getActiveLayer() : null;
      if (layer && (layer._fbdDirty || layer._fbdSourceIl === null)) {
        return compileToActiveLayer(true);
      }
      return true;
    };
    document.getElementById('btn-fbd-sim-run')?.addEventListener('click', () => {
      if (!ensureCompiledBeforeSim()) return;
      if (typeof global.startSimulation === 'function') global.startSimulation();
      updateFbdSimBar();
    });
    document.getElementById('btn-fbd-sim-pause')?.addEventListener('click', () => {
      if (typeof global.pauseSimulation === 'function') global.pauseSimulation(false);
      updateFbdSimBar();
    });
    document.getElementById('btn-fbd-sim-step')?.addEventListener('click', () => {
      if (!ensureCompiledBeforeSim()) return;
      if (typeof global.runSingleSimulationScan === 'function') global.runSingleSimulationScan(true, false);
      updateFbdSimBar();
    });
    document.getElementById('btn-fbd-sim-reset')?.addEventListener('click', () => {
      if (typeof global.resetSimulation === 'function') global.resetSimulation();
      updateFbdSimBar();
    });

    const svg = document.getElementById('fbd-svg-canvas');
    if (!svg) return;

    const toggleInputNode = (n) => {
      if (!n || n.type !== 'INPUT' || !n.params?.dev) return;
      if (!ensureCompiledBeforeSim()) return;
      if (typeof global.toggleSimBitDirect === 'function') {
        const layer = host().getActiveLayer ? host().getActiveLayer() : null;
        const resolved = host().resolveTokenForLayer ? host().resolveTokenForLayer(n.params.dev, layer) : n.params.dev;
        global.toggleSimBitDirect(resolved);
        renderCanvas();
        updateFbdSimBar();
      }
    };

    svg.addEventListener('mousedown', (e) => {
      const toggleEl = e.target.closest('.fbd-toggle-pill');
      if (toggleEl) {
        e.stopPropagation();
        const g = getActiveFbdGraph();
        const n = g && (g.nodes || []).find(x => x.id === toggleEl.dataset.nodeId);
        toggleInputNode(n);
        return;
      }

      const portEl = e.target.closest('.fbd-port');
      if (portEl) {
        e.stopPropagation();
        const dir = portEl.dataset.portDir;
        const nid = portEl.dataset.nodeId;
        const pname = portEl.dataset.portName;
        if (dir === 'out') {
          const pt = svgClientToCoords(svg, e.clientX, e.clientY);
          ui.wireState = { fromNode: nid, fromPort: pname, curX: pt.x, curY: pt.y };
          renderCanvas();
        }
        return;
      }

      const edgeEl = e.target.closest('.fbd-edge-g');
      if (edgeEl) {
        e.stopPropagation();
        ui.selectedEdgeId = edgeEl.dataset.edgeId;
        ui.selectedNodeId = null;
        renderEditor();
        return;
      }

      const nodeEl = e.target.closest('.fbd-node-g');
      if (nodeEl) {
        e.stopPropagation();
        const nid = nodeEl.dataset.nodeId;
        const g = getActiveFbdGraph();
        const n = g && (g.nodes || []).find(x => x.id === nid);
        if (!n) return;

        const now = Date.now();
        const prev = ui.lastNodeClick;
        const isDbl = prev.nodeId === nid && (now - prev.timeMs) < 420 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 14;
        if (isDbl && n.type === 'INPUT') {
          ui.lastNodeClick = { nodeId: null, timeMs: 0, x: 0, y: 0 };
          ui.dragState = null;
          toggleInputNode(n);
          return;
        }
        ui.lastNodeClick = { nodeId: nid, timeMs: now, x: e.clientX, y: e.clientY };

        const changedSel = ui.selectedNodeId !== nid || ui.selectedEdgeId !== null;
        ui.selectedNodeId = nid;
        ui.selectedEdgeId = null;
        const pt = svgClientToCoords(svg, e.clientX, e.clientY);
        ui.dragState = { nodeId: nid, startX: pt.x, startY: pt.y, origX: n.x, origY: n.y };
        if (changedSel) renderEditor();
        return;
      }

      ui.selectedNodeId = null;
      ui.selectedEdgeId = null;
      renderEditor();
    });

    window.addEventListener('mousemove', (e) => {
      if (!ui.dragState && !ui.wireState) return;
      const pt = svgClientToCoords(svg, e.clientX, e.clientY);
      if (ui.dragState) {
        const g = getActiveFbdGraph();
        const n = g && (g.nodes || []).find(x => x.id === ui.dragState.nodeId);
        if (n) {
          n.x = Math.max(10, Math.round((ui.dragState.origX + (pt.x - ui.dragState.startX)) / 8) * 8);
          n.y = Math.max(16, Math.round((ui.dragState.origY + (pt.y - ui.dragState.startY)) / 8) * 8);
          renderCanvas();
        }
      } else if (ui.wireState) {
        ui.wireState.curX = pt.x;
        ui.wireState.curY = pt.y;
        renderCanvas();
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (ui.dragState) {
        ui.dragState = null;
        if (host().persistProject) host().persistProject();
      }
      if (ui.wireState) {
        const portEl = e.target.closest ? e.target.closest('.fbd-port') : null;
        if (portEl && portEl.dataset.portDir === 'in') {
          const toNode = portEl.dataset.nodeId;
          const toPort = portEl.dataset.portName;
          const g = getActiveFbdGraph();
          if (g && toNode !== ui.wireState.fromNode) {
            // Single driver per input port: replace existing edge on same (toNode, toPort)
            g.edges = g.edges.filter(ed => !(ed.toNode === toNode && ed.toPort === toPort));
            g.edges.push({
              id: `e_${ui.nextSeq++}`,
              fromNode: ui.wireState.fromNode,
              fromPort: ui.wireState.fromPort,
              toNode,
              toPort
            });
            const check = validateFbdGraph(g);
            if (!check.ok) {
              g.edges.pop();
              if (host().showToast) host().showToast(check.errors[0], '⚠️');
            } else {
              const layer = host().getActiveLayer ? host().getActiveLayer() : null;
              if (layer) layer._fbdDirty = true;
              if (host().persistProject) host().persistProject();
            }
          }
        }
        ui.wireState = null;
        renderEditor();
      }
    });

    if (!ui.keyBound) {
      ui.keyBound = true;
      window.addEventListener('keydown', (e) => {
        if (host().getActiveWorkspaceView && host().getActiveWorkspaceView() !== 'fbd') return;
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          deleteSelected();
        } else if (e.key === 'Escape' && ui.wireState) {
          ui.wireState = null;
          renderCanvas();
        }
      });
    }
  }

  function openTiaExportModal() {
    const h = host();
    const state = h.getCurrentProjectState ? h.getCurrentProjectState() : { globalLabels: [], pous: [] };
    const layer = h.getActiveLayer ? h.getActiveLayer() : null;
    const activeGraph = getActiveFbdGraph();
    const sclAll = generateTiaScl(state, null);
    const tagInfo = generateTiaTagTable(state);
    const fbdGuide = generateTiaFbdGuide(activeGraph, layer ? layer.name : 'MAIN');

    let modal = document.getElementById('fbd-tia-export-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'fbd-tia-export-modal';
      modal.className = 'modal-overlay';
      modal.innerHTML = `
        <div class="modal-box wide" style="max-width:780px;">
          <div class="modal-title">📤 Siemens TIA Portal (S7-1200/1500) 내보내기</div>
          <div class="subtab-row" id="tia-export-tabs">
            <button type="button" class="subtab-btn active" data-tia-tab="scl">📄 SCL 소스 (.scl)</button>
            <button type="button" class="subtab-btn" data-tia-tab="tags">🏷️ PLC 태그 테이블 (.csv / 복붙)</button>
            <button type="button" class="subtab-btn" data-tia-tab="fbd">🧩 FBD 네트워크 구성표</button>
          </div>
          <div class="form-group" style="margin-bottom:8px;">
            <label id="tia-export-hint" style="font-size:11.5px; color:#94a3b8;"></label>
            <textarea class="code-preview-box" id="tia-export-preview" readonly spellcheck="false" style="height:320px;"></textarea>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn btn-outline" id="tia-export-copy">📋 클립보드 복사</button>
            <button type="button" class="btn btn-success" id="tia-export-dl">⬇️ 파일 다운로드</button>
            <button type="button" class="btn btn-ghost" id="tia-export-close">닫기</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      document.getElementById('tia-export-close').addEventListener('click', () => { modal.style.display = 'none'; });
      modal.addEventListener('click', (ev) => { if (ev.target === modal) modal.style.display = 'none'; });
    }

    const datasets = {
      scl: {
        text: sclAll,
        hint: 'TIA Portal [External source files]에 .scl 파일을 추가한 뒤 우클릭 → [Generate blocks from source]로 OB/FC/FB를 생성합니다.',
        filename: 'GXBridge_TIA_S7.scl'
      },
      tags: {
        text: tagInfo.csv,
        hint: 'TIA Portal [PLC tags]에서 가져오거나 엑셀/태그 테이블에 붙여넣을 수 있습니다 (%I, %Q, %M, %MW 주소 매핑).',
        filename: 'GXBridge_TIA_Tags.csv'
      },
      fbd: {
        text: fbdGuide,
        hint: '현재 활성 POU의 네트워크별 TIA Portal FBD 블록·핀 배선 요약입니다.',
        filename: 'GXBridge_TIA_FBD_Guide.txt'
      }
    };

    let curTab = 'scl';
    const showTab = (tab) => {
      curTab = tab;
      modal.querySelectorAll('[data-tia-tab]').forEach(b => b.classList.toggle('active', b.dataset.tiaTab === tab));
      document.getElementById('tia-export-hint').textContent = datasets[tab].hint;
      document.getElementById('tia-export-preview').value = datasets[tab].text;
    };
    modal.querySelectorAll('[data-tia-tab]').forEach(b => {
      b.onclick = () => showTab(b.dataset.tiaTab);
    });
    document.getElementById('tia-export-copy').onclick = () => {
      const txt = datasets[curTab].text;
      if (h.fallbackTextCopy) h.fallbackTextCopy(txt, `TIA Portal ${curTab.toUpperCase()}`);
    };
    document.getElementById('tia-export-dl').onclick = () => {
      const blob = new Blob([datasets[curTab].text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = datasets[curTab].filename;
      a.click();
      URL.revokeObjectURL(url);
    };
    showTab('scl');
    modal.style.display = 'flex';
  }

  function init() {
    if (ui.initialized) return;
    const pane = document.getElementById('fbd-viewer-pane');
    if (!pane) return;
    ui.initialized = true;
    pane.innerHTML = `
      ${buildToolbarHtml()}
      <div class="fbd-body">
        <div class="fbd-canvas-wrap" id="fbd-canvas-wrap">
          <svg id="fbd-svg-canvas"></svg>
        </div>
        <div class="fbd-inspector" id="fbd-inspector-body"></div>
      </div>
    `;
    attachCanvasEvents();
  }

  function onActivateView() {
    init();
    syncFromActiveLayerIL(false);
  }

  function onLayerChanged() {
    if (!ui.initialized) return;
    syncFromActiveLayerIL(false);
  }

  function refreshSimState() {
    if (!ui.initialized) return;
    if (host().getActiveWorkspaceView && host().getActiveWorkspaceView() === 'fbd') {
      renderCanvas();
      updateFbdSimBar();
    }
  }

  const api = {
    NODE_SPECS,
    getNodePorts,
    validateFbdGraph,
    fbdGraphToIl,
    ilToFbdGraph,
    autoLayoutFbdGraph,
    gx2TokenToSiemens,
    convertIlToSiemens,
    convertProjectToSiemens,
    generateTiaTagTable,
    generateTiaScl,
    generateTiaFbdGuide,
    init,
    onActivateView,
    onLayerChanged,
    syncFromActiveLayerIL,
    compileToActiveLayer,
    refreshSimState
  };

  global.PlcFbdEditor = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
