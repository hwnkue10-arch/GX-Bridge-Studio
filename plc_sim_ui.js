/**
 * GX-Bridge Studio: Advanced PLC Simulation UI Controller
 * - Persistent Keyed DOM Updates (clickable toggle & momentary buttons during live RUN)
 * - Split-View Controls (Live Power-Flow Ladder + Simulation Monitor) & Direct Ladder Contact Clicks
 * - Live Sampling Trace SVG Waveform & Scan Replay
 * - Closed-Loop Virtual Plant (Actuators / Cylinders / Sensor Delays)
 * - AI-Integrated Automated Sequence Scenario Test Runner
 */
(function (global) {
  'use strict';

  const TRACE_COLORS = [
    '#34d399', '#38bdf8', '#fbbf24', '#f472b6',
    '#a78bfa', '#fb7185', '#22d3ee', '#facc15',
    '#4ade80', '#60a5fa', '#f97316', '#c084fc'
  ];

  const host = () => global.GxBridgeHost || {};
  const esc = (s) => (host().escapeHtmlSafe ? host().escapeHtmlSafe(s) : String(s ?? ''));

  const simEngine = typeof global.PlcSimulatorEngine === 'function' ? new global.PlcSimulatorEngine() : null;
  const simUiState = {
    running: false,
    hasStepped: false,
    timerId: null,
    intervalMs: 100,
    activeSubTab: 'io', // 'io' | 'trace' | 'plant' | 'scenario'
    splitMode: 'split', // 'split' | 'ladder-large' | 'sim-full'
    plantViewMode: '3d', // '3d' | '2d' | 'hmi'
    userPickedViewMode: false,
    hmiConfig: null,
    hmiActivePageId: '',
    hmiRenderKey: '',
    beltMotionEnabled: true,
    selectedBranchKey: '',
    branchInspectorOpen: false,
    customDevices: new Set(),
    replayCursorIdx: null,
    lastScenarioResult: null,
    lastBreakpointMsg: '',
    scenarioTextInitialized: false,
    linkMode: 'auto', // 'auto' | 'internal' | 'factoryio_modbus' | 'gx_external'
    ioMapping: []
  };

  let _simStaticCacheRev = 0;
  let _lastWorkspaceViewSeen = '';
  let _progSnap = {
    rev: -1,
    version: 0,
    devCommentsRef: null,
    devCommentsLen: -1,
    globalLabelsRef: null,
    globalLabelsLen: -1,
    customSize: -1,
    layerIls: [],
    localLens: []
  };

  function bumpSimStaticCache() {
    _simStaticCacheRev += 1;
  }

  function syncProgSnapshotVersion() {
    const h = host();
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : '';
    if (_lastWorkspaceViewSeen && _lastWorkspaceViewSeen !== view && view === 'sim') {
      _simStaticCacheRev += 1;
    }
    _lastWorkspaceViewSeen = view;

    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    const getIl = h.getDirectLayerIL || (() => 'END');
    const devComments = h.getDeviceComments ? h.getDeviceComments() : null;
    const devCommentsLen = devComments ? Object.keys(devComments).length : 0;
    const globals = h.getGlobalLabels ? h.getGlobalLabels() : [];
    const customSize = simUiState.customDevices ? simUiState.customDevices.size : 0;

    let changed = (
      _progSnap.rev !== _simStaticCacheRev ||
      _progSnap.devCommentsRef !== devComments ||
      _progSnap.devCommentsLen !== devCommentsLen ||
      _progSnap.globalLabelsRef !== globals ||
      _progSnap.globalLabelsLen !== globals.length ||
      _progSnap.customSize !== customSize ||
      _progSnap.layerIls.length !== layers.length
    );

    const nextIls = new Array(layers.length);
    const nextLocalLens = new Array(layers.length);
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      const il = getIl(l) || '';
      const lLen = Array.isArray(l?.localLabels) ? l.localLabels.length : 0;
      nextIls[i] = il;
      nextLocalLens[i] = lLen;
      if (!changed && (_progSnap.layerIls[i] !== il || _progSnap.localLens[i] !== lLen)) {
        changed = true;
      }
    }

    if (changed) {
      _progSnap = {
        rev: _simStaticCacheRev,
        version: _progSnap.version + 1,
        devCommentsRef: devComments,
        devCommentsLen,
        globalLabelsRef: globals,
        globalLabelsLen: globals.length,
        customSize,
        layerIls: nextIls,
        localLens: nextLocalLens
      };
    }
    return _progSnap.version;
  }

  let _simCommentCtx = { version: -1, fixedMap: new Map(), ilLines: [], resultMap: new Map() };

  function ensureSimCommentCtx() {
    const ver = syncProgSnapshotVersion();
    if (_simCommentCtx.version === ver) return _simCommentCtx;

    const h = host();
    const fixedMap = new Map();
    const devComments = h.getDeviceComments ? h.getDeviceComments() : null;
    if (devComments) {
      for (const k of Object.keys(devComments)) {
        const val = devComments[k];
        if (val) fixedMap.set(String(k).toUpperCase(), val);
      }
    }
    const globals = h.getGlobalLabels ? h.getGlobalLabels() : [];
    for (const l of globals) {
      const up = String(l?.device || '').toUpperCase();
      if (up && !fixedMap.has(up)) {
        const val = l.comment || l.name || '';
        if (val) fixedMap.set(up, val);
      }
    }
    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    for (const layer of layers) {
      for (const l of (layer?.localLabels || [])) {
        const up = String(l?.device || '').toUpperCase();
        if (up && !fixedMap.has(up)) {
          const val = l.comment || l.name || '';
          if (val) fixedMap.set(up, val);
        }
      }
    }
    const ilLines = [];
    for (let i = 0; i < _progSnap.layerIls.length; i++) {
      const il = _progSnap.layerIls[i] || '';
      if (!il || il.indexOf(';') < 0) continue;
      for (const raw of il.split('\n')) {
        const semi = raw.indexOf(';');
        if (semi < 0 || /^;\*/.test(raw.trim())) continue;
        const cmt = raw.slice(semi + 1).trim();
        if (!cmt) continue;
        ilLines.push({ instr: raw.slice(0, semi).toUpperCase(), cmt });
      }
    }

    _simCommentCtx = { version: ver, fixedMap, ilLines, resultMap: new Map() };
    return _simCommentCtx;
  }

  function getSimDeviceComment(dev) {
    const target = String(dev || '').toUpperCase();
    if (!target) return '';
    const ctx = ensureSimCommentCtx();
    if (ctx.resultMap.has(target)) return ctx.resultMap.get(target);
    if (ctx.fixedMap.has(target)) {
      const v = ctx.fixedMap.get(target);
      ctx.resultMap.set(target, v);
      return v;
    }
    let found = '';
    if (ctx.ilLines.length > 0) {
      const re = new RegExp(`\\b${target}\\b`);
      for (let i = 0; i < ctx.ilLines.length; i++) {
        if (re.test(ctx.ilLines[i].instr)) {
          found = ctx.ilLines[i].cmt;
          break;
        }
      }
    }
    ctx.resultMap.set(target, found);
    return found;
  }

  function resolveForLayer(tok, layer) {
    const h = host();
    if (h.resolveTokenForLayer) return h.resolveTokenForLayer(tok, layer);
    if (h.resolveExpressionToDevices) return h.resolveExpressionToDevices(tok);
    return tok;
  }

  let _plantReasonCache = { key: '', map: new Map() };

  function getPlantConfigKey() {
    if (!simEngine) return 'NONE';
    const rules = simEngine.plantRules || [];
    const ruleKey = rules.map(r => r ? `${r.id || ''}:${r.enabled !== false ? 1 : 0}:${r.type || ''}:${r.offSensorDev || ''}:${r.onSensorDev || ''}:${r.outDev || ''}:${r.wordDev || ''}` : '').join(',');
    const proc = simEngine.plantProcess;
    const procKey = proc ? `${(proc.stations || []).length}:${(proc.conveyors || []).length}` : '0';
    const flow = simEngine.plantFlow;
    const flowKey = flow ? `${(flow.tracks || []).length}:${(flow.movers || []).length}` : '0';
    const resps = Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders : [];
    const respKey = resps.map(rp => rp ? `${rp.id || ''}:${rp.enabled !== false ? 1 : 0}:${(rp.writes || []).length}` : '').join(',');
    const roles = simEngine.plantIoRoles;
    const rolesKey = roles ? `${(roles.operator || []).length}:${(roles.sensor || []).length}` : '0';
    const ctrlsKey = Array.isArray(simEngine.plantControls) ? String(simEngine.plantControls.length) : '0';
    return `${simEngine.plantEnabled ? 1 : 0}|${ruleKey}|${procKey}|${flowKey}|${respKey}|${rolesKey}|${ctrlsKey}`;
  }

  function getPlantControlledReason(dev) {
    if (!simEngine || !simEngine.plantEnabled) return '';
    const up = String(dev || '').toUpperCase();
    if (!up) return '';
    const pKey = getPlantConfigKey();
    if (_plantReasonCache.key !== pKey) {
      const map = new Map();
      const setReason = (rawDev, reason) => {
        if (!rawDev) return;
        const k = String(rawDev).toUpperCase();
        if (k && !map.has(k)) map.set(k, reason);
      };
      for (const r of (simEngine.plantRules || [])) {
        if (r && r.enabled !== false) {
          setReason(r.offSensorDev, r.name || 'Plant');
          setReason(r.onSensorDev, r.name || 'Plant');
          if (r.type === 'logic') setReason(r.outDev, r.name || 'Logic');
          if (r.type === 'axis' || r.type === 'analog_ramp') {
            setReason(r.wordDev, r.name || 'Axis');
            for (const s of (r.sensors || [])) {
              if (s) setReason(s.dev, r.name || 'Axis');
            }
          }
          if (r.type === 'state') {
            const vars = r.vars && typeof r.vars === 'object' ? r.vars : {};
            for (const k of Object.keys(vars)) {
              const d = vars[k];
              const vDev = d && typeof d === 'object' ? (d.dev || d.word) : '';
              setReason(vDev, r.name || 'State');
            }
            for (const o of (Array.isArray(r.outputs) ? r.outputs : [])) {
              if (o) setReason(o.dev, r.name || 'State');
            }
          }
        }
      }
      const proc = simEngine.plantProcess;
      if (proc) {
        for (const st of (proc.stations || [])) {
          if (st && st.enabled !== false && st.sensorDev) {
            setReason(st.sensorDev, st.name || '매거진 센서');
          }
        }
        for (const conv of (proc.conveyors || [])) {
          if (!conv || conv.enabled === false) continue;
          for (const s of (conv.sensors || [])) {
            if (s && s.dev) setReason(s.dev, s.name || conv.name || '컨베이어 센서');
          }
        }
      }
      const flow = simEngine.plantFlow;
      if (flow && typeof flow === 'object') {
        for (const tr of (flow.tracks || [])) {
          if (!tr || tr.enabled === false) continue;
          for (const s of (tr.sensors || [])) {
            if (s && s.dev) setReason(s.dev, s.name || tr.name || '트랙 센서');
          }
          for (const st of (tr.stations || [])) {
            if (!st) continue;
            setReason(st.dev, st.name || '스테이션 센서');
            if (st.writeWords) {
              for (const k of Object.keys(st.writeWords)) setReason(k, st.name || '스테이션 데이터');
            }
            if (st.writeBits) {
              for (const k of Object.keys(st.writeBits)) setReason(k, st.name || '스테이션 비트');
            }
          }
        }
        for (const mv of (flow.movers || [])) {
          if (!mv) continue;
          for (const d of [mv.arrivedDev, mv.holdingDev, mv.busyDev, mv.atSlotDev, mv.forkExtDev]) {
            setReason(d, mv.name || '로봇/크레인 피드백');
          }
        }
      }
      for (const resp of (Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders : [])) {
        if (!resp || resp.enabled === false) continue;
        for (const w of normalizePlantWritesList(resp.writes)) {
          if (w && w.dev) setReason(w.dev, resp.name || '외부응답 모의');
        }
      }
      _plantReasonCache = { key: pKey, map };
    }
    return _plantReasonCache.map.get(up) || '';
  }

  function isSimPowerFlowEnabled() {
    return Boolean(simEngine && (simUiState.running || simUiState.hasStepped));
  }

  function getSimPowerFlowGrid(gridRows, getSpanFn) {
    if (!simEngine || !isSimPowerFlowEnabled()) return null;
    const h = host();
    const activeLayer = h.getActiveLayer ? h.getActiveLayer() : null;
    return simEngine.computeGridPowerFlow(gridRows, (t) => resolveForLayer(t, activeLayer), getSpanFn);
  }

  function ensureDefaultTraceSignals(discovered) {
    if (!simEngine) return;
    if (!simEngine.traceSignals || simEngine.traceSignals.length === 0) {
      simEngine.autoSelectTraceSignals(discovered);
    }
  }

  function applySimSplitLayout() {
    const h = host();
    const ws = document.querySelector('.main-workspace');
    const gridEl = document.getElementById('grid-container');
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : 'ladder';
    if (simUiState.splitMode !== 'split' && simUiState.splitMode !== 'sim-full') {
      simUiState.splitMode = 'split';
    }
    if (ws) {
      ws.classList.remove('sim-split-mode', 'sim-layout-ladder-large', 'sim-layout-full');
      if (view === 'sim') {
        ws.classList.add('sim-split-mode');
        if (simUiState.splitMode === 'sim-full') {
          ws.classList.add('sim-layout-full');
          if (gridEl) gridEl.style.flex = '';
        } else {
          let pct = Number(simUiState.splitGridPct);
          if (!Number.isFinite(pct)) {
            try { pct = Number(localStorage.getItem('gx_sim_split_pct') || '46'); } catch { pct = 46; }
          }
          pct = Math.max(18, Math.min(80, pct || 46));
          simUiState.splitGridPct = pct;
          if (gridEl) gridEl.style.flex = `0 0 ${pct}%`;
        }
      } else if (gridEl) {
        gridEl.style.flex = '';
      }
    }
    const btn = document.getElementById('btn-sim-layout-toggle');
    if (btn) {
      btn.textContent = simUiState.splitMode === 'sim-full' ? '⇕ 분할 화면' : '⛶ 전체 화면';
      btn.title = simUiState.splitMode === 'sim-full' ? '래더 + 시뮬레이터 분할 화면으로 전환' : '시뮬레이터 전체 화면으로 전환';
    }
  }

  function syncVisibleViewsAfterStep(forceGrid = false, fromLoop = false) {
    const h = host();
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : 'ladder';
    if (view === 'sim') {
      renderSimulationPanel(fromLoop);
      if (simUiState.splitMode !== 'sim-full' && h.renderGrid) {
        h.renderGrid(forceGrid);
      }
    } else if (view === 'ladder' && h.renderGrid) {
      h.renderGrid(forceGrid);
    } else if (view === 'fbd' && global.PlcFbdEditor && typeof global.PlcFbdEditor.refreshSimState === 'function') {
      global.PlcFbdEditor.refreshSimState();
    }
    updateLadderSimMiniBar();
  }

  function flushExternalBridge() {
    if (global.GxModbusBridge && typeof global.GxModbusBridge.flush === 'function') {
      global.GxModbusBridge.flush();
    }
  }

  function resetExternalCaches() {
    if (global.GxModbusBridge && typeof global.GxModbusBridge.resetExtCache === 'function') {
      global.GxModbusBridge.resetExtCache();
    }
    if (global.GxPlcLink && typeof global.GxPlcLink.resetExtCache === 'function') {
      global.GxPlcLink.resetExtCache();
    }
  }

  function toggleSimBitDirect(dev) {
    if (!simEngine || !dev) return false;
    const parsed = global.PlcSimParseDevice ? global.PlcSimParseDevice(dev) : null;
    const norm = parsed ? parsed.norm : String(dev).trim().toUpperCase();
    const nextVal = !simEngine.getBit(norm);
    simEngine.setBit(norm, nextVal);
    if (!simUiState.running) {
      runSingleSimulationScan(true, false);
    } else {
      syncVisibleViewsAfterStep(false);
    }
    flushExternalBridge();
    return nextVal;
  }

  function toggleSimOutputDirect(dev) {
    if (!simEngine || !dev) return false;
    const h = host();
    const parsed = global.PlcSimParseDevice ? global.PlcSimParseDevice(dev) : null;
    const norm = parsed ? parsed.norm : String(dev).trim().toUpperCase();
    const nextVal = !simEngine.getBit(norm);
    const wasRunning = Boolean(simUiState.running);
    if (wasRunning) {
      pauseSimulation(false);
    }
    simEngine.setBit(norm, nextVal);
    syncVisibleViewsAfterStep(false);
    flushExternalBridge();
    if (wasRunning && h.showToast) {
      h.showToast(`🎛️ ${norm} = ${nextVal ? 'ON' : 'OFF'} (수동 Y 제어 전환 · 자동 운전 재개는 ▶ RUN)`, '✅');
    }
    return nextVal;
  }

  function runSingleSimulationScan(renderAfter = true, fromLoop = false) {
    if (!simEngine) return;
    const h = host();
    if (!fromLoop && h.syncCodeEditorToGridIfChanged) {
      h.syncCodeEditorToGridIfChanged();
    }
    if (h.saveActiveLayerState) h.saveActiveLayerState(fromLoop);
    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    const getIl = h.getDirectLayerIL || (() => 'END');

    if (!simEngine.traceSignals || simEngine.traceSignals.length === 0) {
      ensureDefaultTraceSignals(getDiscoveredDevices());
    }
    simEngine.stepAllPOUs(layers, getIl, resolveForLayer, simUiState.intervalMs);
    simUiState.hasStepped = true;

    const hitBp = simEngine.checkBreakpoints();
    if (hitBp) {
      const actualStr = hitBp._lastActual !== undefined ? ` (현재=${hitBp._lastActual})` : '';
      simUiState.lastBreakpointMsg = `🛑 브레이크포인트 적중: ${hitBp.dev} ${hitBp.op} ${hitBp.value}${actualStr} @ Scan #${simEngine.scanCount}`;
      if (fromLoop && simUiState.running) {
        pauseSimulation(true);
      }
      if (h.showToast) h.showToast(simUiState.lastBreakpointMsg, '🛑');
    }

    if (renderAfter) {
      syncVisibleViewsAfterStep(false, fromLoop);
    }
  }

  function startSimulation() {
    if (!simEngine || simUiState.running) return;
    bumpSimStaticCache();
    const h = host();
    if (h.syncCodeEditorToGridIfChanged) {
      h.syncCodeEditorToGridIfChanged();
    }
    const sel = document.getElementById('sim-interval-select');
    simUiState.intervalMs = parseInt(sel?.value || String(simUiState.intervalMs || 100), 10) || 100;
    simUiState.lastBreakpointMsg = '';
    simUiState.replayCursorIdx = null;
    simUiState.running = true;
    updateSimControlButtons();
    updateLadderSimMiniBar();
    runSingleSimulationScan(true, true);
    if (simUiState.running) {
      simUiState.timerId = setInterval(() => runSingleSimulationScan(true, true), simUiState.intervalMs);
    }
  }

  function pauseSimulation(keepBreakpointBanner = false) {
    if (simUiState.timerId) {
      clearInterval(simUiState.timerId);
      simUiState.timerId = null;
    }
    simUiState.running = false;
    if (!keepBreakpointBanner) simUiState.lastBreakpointMsg = '';
    const h = host();
    if (h.persistProject) h.persistProject();
    updateSimControlButtons();
    updateLadderSimMiniBar();
    renderSimulationPanel(false);
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : 'ladder';
    if ((view === 'ladder' || (view === 'sim' && simUiState.splitMode !== 'sim-full')) && h.renderGrid) {
      h.renderGrid(false);
    } else if (view === 'fbd' && global.PlcFbdEditor && typeof global.PlcFbdEditor.refreshSimState === 'function') {
      global.PlcFbdEditor.refreshSimState();
    }
  }

  function resetSimulation() {
    pauseSimulation(false);
    const h = host();
    if (h.syncCodeEditorToGridIfChanged) {
      h.syncCodeEditorToGridIfChanged();
    }
    if (simEngine) simEngine.reset();
    resetExternalCaches();
    simUiState.hasStepped = false;
    simUiState.replayCursorIdx = null;
    simUiState.lastBreakpointMsg = '';
    updateLadderSimMiniBar();
    renderSimulationPanel();
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : 'ladder';
    if ((view === 'ladder' || (view === 'sim' && simUiState.splitMode !== 'sim-full')) && h.renderGrid) {
      h.renderGrid(true);
    }
    if (h.showToast) h.showToast('⏹ 시뮬레이션 메모리 및 트레이스를 초기화했습니다.', '🔄');
  }

  function refreshSimFromProject(options = {}) {
    const { clearCustom = true, resetMemory = true, toast = false } = options;
    bumpSimStaticCache();
    pauseSimulation(false);
    const h = host();
    if (h.syncCodeEditorToGridIfChanged) {
      h.syncCodeEditorToGridIfChanged();
    }
    if (clearCustom) {
      simUiState.customDevices.clear();
    }
    if (simEngine) {
      if (resetMemory) {
        simEngine.reset();
        resetExternalCaches();
        simUiState.hasStepped = false;
        simUiState.replayCursorIdx = null;
        simUiState.lastBreakpointMsg = '';
      } else if (typeof simEngine.pruneStaleDevices === 'function') {
        const layers = h.getProgramLayers ? h.getProgramLayers() : [];
        const getIl = h.getDirectLayerIL || (() => 'END');
        simEngine.pruneStaleDevices(layers, getIl, resolveForLayer, simUiState.customDevices);
      }
    }
    for (const id of ['sim-input-bits', 'sim-input-operator-bits', 'sim-input-sensor-bits', 'sim-input-words', 'sim-output-y', 'sim-output-m', 'sim-output-tc', 'sim-output-words', 'sim-pou-strip', 'sim-plant-operator-bar']) {
      const el = document.getElementById(id);
      if (el && el.dataset) {
        delete el.dataset.simKey;
        delete el.dataset.opKey;
      }
    }
    updateLadderSimMiniBar();
    renderSimulationPanel();
    const view = h.getActiveWorkspaceView ? h.getActiveWorkspaceView() : 'ladder';
    if ((view === 'ladder' || (view === 'sim' && simUiState.splitMode !== 'sim-full')) && h.renderGrid) {
      h.renderGrid(true);
    }
    if (toast && h.showToast) {
      h.showToast('🔄 현재 POU 기준으로 시뮬레이터 I/O를 새로고침했습니다.', '✅');
    }
  }

  function updateSimControlButtons() {
    const runBtn = document.getElementById('btn-sim-run');
    const pauseBtn = document.getElementById('btn-sim-pause');
    const pill = document.getElementById('sim-run-pill');
    if (runBtn) runBtn.disabled = simUiState.running;
    if (pauseBtn) pauseBtn.disabled = !simUiState.running;
    if (pill) {
      if (simUiState.running) {
        pill.textContent = `RUNNING (${simUiState.intervalMs}ms)`;
        pill.className = 'ai-engine-pill';
      } else if (simUiState.lastBreakpointMsg) {
        pill.textContent = 'BREAKPOINT PAUSE';
        pill.className = 'ai-engine-pill warn';
      } else {
        pill.textContent = simUiState.hasStepped ? 'PAUSED' : 'STOPPED';
        pill.className = 'ai-engine-pill warn';
      }
    }

    const banner = document.getElementById('sim-bp-banner');
    const bannerTxt = document.getElementById('sim-bp-banner-text');
    if (banner && bannerTxt) {
      if (simUiState.lastBreakpointMsg) {
        banner.style.display = 'flex';
        bannerTxt.textContent = simUiState.lastBreakpointMsg;
      } else {
        banner.style.display = 'none';
      }
    }
  }

  function updateLadderSimMiniBar() {
    if (!simEngine) return;
    const runBtn = document.getElementById('btn-lbar-run');
    const pauseBtn = document.getElementById('btn-lbar-pause');
    const pill = document.getElementById('lbar-run-pill');
    const stats = document.getElementById('lbar-scan-stats');
    const bpBadge = document.getElementById('lbar-bp-badge');
    if (runBtn) runBtn.disabled = simUiState.running;
    if (pauseBtn) pauseBtn.disabled = !simUiState.running;
    if (pill) {
      if (simUiState.running) {
        pill.textContent = `LIVE 도통 (${simUiState.intervalMs}ms)`;
        pill.className = 'ai-engine-pill';
      } else if (simUiState.lastBreakpointMsg) {
        pill.textContent = '🛑 BREAKPOINT';
        pill.className = 'ai-engine-pill warn';
      } else if (simUiState.hasStepped) {
        pill.textContent = 'PAUSED (도통 표시중)';
        pill.className = 'ai-engine-pill warn';
      } else {
        pill.textContent = 'STOPPED';
        pill.className = 'ai-engine-pill warn';
      }
    }
    if (stats) {
      stats.textContent = `Scan: ${simEngine.scanCount} | Time: ${(simEngine.elapsedMs / 1000).toFixed(1)}s`;
    }
    if (bpBadge) {
      if (simUiState.lastBreakpointMsg) {
        bpBadge.style.display = 'inline-flex';
        bpBadge.textContent = simUiState.lastBreakpointMsg;
      } else {
        bpBadge.style.display = 'none';
      }
    }
  }

  function switchSimSubTab(tabName) {
    bumpSimStaticCache();
    const valid = ['io', 'trace', 'plant', 'scenario'];
    simUiState.activeSubTab = valid.includes(tabName) ? tabName : 'io';
    document.querySelectorAll('[data-sim-subtab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.simSubtab === simUiState.activeSubTab);
    });
    for (const t of valid) {
      const el = document.getElementById(`sim-tab-${t}`);
      if (el) el.style.display = (t === simUiState.activeSubTab) ? '' : 'none';
    }
    if (simUiState.activeSubTab === 'scenario' && !simUiState.scenarioTextInitialized) {
      const ta = document.getElementById('sim-scen-json');
      if (ta && !ta.value.trim()) {
        ta.value = JSON.stringify(generateDefaultScenarioTemplate(), null, 2);
      }
      simUiState.scenarioTextInitialized = true;
    }
    renderActiveSubTab();
    updatePlantStaleIndicators();
    if (simUiState.activeSubTab === 'plant' && typeof plant3dResize === 'function') {
      requestAnimationFrame(() => plant3dResize());
    }
  }

  let _discoveredCache = { key: '', value: null };

  function getDiscoveredDevices() {
    if (!simEngine) return { inputs: [], outputs: [], relays: [], words: [], timers: [], counters: [] };
    const progVer = syncProgSnapshotVersion();
    const customList = Array.from(simUiState.customDevices || []);
    const cacheKey = `${progVer}|${customList.join(',')}`;
    if (_discoveredCache.key === cacheKey && _discoveredCache.value) {
      return _discoveredCache.value;
    }
    const h = host();
    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    const getIl = h.getDirectLayerIL || (() => 'END');
    const discovered = simEngine.discoverDevices(layers, getIl, resolveForLayer);
    for (const custom of customList) {
      const p = global.PlcSimParseDevice ? global.PlcSimParseDevice(custom) : null;
      if (!p) continue;
      if (p.prefix === 'X' && !discovered.inputs.includes(p.norm)) discovered.inputs.push(p.norm);
      else if (p.prefix === 'Y' && !discovered.outputs.includes(p.norm)) discovered.outputs.push(p.norm);
      else if ((p.prefix === 'M' || p.prefix === 'L' || p.prefix === 'F') && !discovered.relays.includes(p.norm)) discovered.relays.push(p.norm);
      else if ((p.prefix === 'D' || p.prefix === 'W' || p.prefix === 'R' || p.prefix === 'ZR' || p.prefix === 'Z' || p.prefix === 'V') && !discovered.words.includes(p.norm)) discovered.words.push(p.norm);
    }
    _discoveredCache = { key: cacheKey, value: discovered };
    return discovered;
  }

  function renderSimulationPanel(fromLoop = false) {
    if (!simEngine) return;
    const h = host();
    if (!fromLoop && h.saveActiveLayerState) h.saveActiveLayerState(false);
    updateSimControlButtons();

    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    const activePouCnt = layers.filter(l => l.execType !== 'FB' && l.execType !== 'STANDBY').length;

    const statsEl = document.getElementById('sim-scan-stats');
    if (statsEl) {
      const scanList = (simEngine.lastScanLog && simEngine.lastScanLog.length > 0)
        ? ` · 활성: ${simEngine.lastScanLog.join('→')}`
        : '';
      const nextStats = `Scan: ${simEngine.scanCount} | Time: ${(simEngine.elapsedMs / 1000).toFixed(1)}s | 다중POU ${activePouCnt}개${scanList}`;
      if (statsEl.textContent !== nextStats) statsEl.textContent = nextStats;
    }

    const stripEl = document.getElementById('sim-pou-strip');
    if (stripEl) {
      const lastExecSet = new Set(simEngine.lastScanLog || []);
      const pouKey = layers.map(l => `${l.id}:${l.name}:${l.execType}:${lastExecSet.has(l.name) ? 1 : 0}`).join('|');
      if (stripEl.dataset.simKey !== pouKey) {
        stripEl.dataset.simKey = pouKey;
        stripEl.innerHTML = `<span style="color:#94a3b8; font-weight:700;">실행 POU (${activePouCnt}개 활성):</span>`;
        for (const layer of layers) {
          const chip = document.createElement('span');
          const isRan = lastExecSet.has(layer.name);
          const cls = layer.execType === 'FB' ? 'fb-type' : (layer.execType !== 'STANDBY' ? 'active-scan' : '');
          chip.className = `sim-pou-chip ${cls}`;
          chip.textContent = `${layer.name} [${layer.execType}]${isRan ? ' ●' : ''}`;
          stripEl.appendChild(chip);
        }
      }
    }

    renderActiveSubTab();
    updatePlantStaleIndicators();
    if (simUiState.activeSubTab === 'plant' && typeof plant3dResize === 'function') {
      requestAnimationFrame(() => plant3dResize());
    }
  }

  function renderActiveSubTab() {
    if (!simEngine) return;
    const tab = simUiState.activeSubTab;
    if (tab === 'io') renderIoAndBreakpointTab();
    else if (tab === 'trace') renderTraceTab();
    else if (tab === 'plant') renderPlantTab();
    else if (tab === 'scenario') renderScenarioTab();
  }

  /* =========================================================================
     Persistent Keyed DOM Updaters (Zero DOM Thrashing During Live RUN)
     ========================================================================= */
  function getIoUiMetaKey() {
    return `${syncProgSnapshotVersion()}||${getPlantConfigKey()}`;
  }

  function syncBitButtonGrid(container, devList, options = {}) {
    if (!container) return;
    const {
      emptyHtml = '',
      clickable = true,
      momentary = false,
      title = '',
      onToggle = null
    } = options;

    if (!devList || devList.length === 0) {
      if (container.dataset.simKey !== '__EMPTY__') {
        container.dataset.simKey = '__EMPTY__';
        container._metaKey = '';
        container.innerHTML = emptyHtml;
      }
      return;
    }

    const modeTag = clickable ? (momentary ? 'M' : (onToggle ? 'O' : 'T')) : 'R';
    const nextKey = `${modeTag}::${devList.join(',')}`;
    const rebuilt = container.dataset.simKey !== nextKey;
    if (rebuilt) {
      container.dataset.simKey = nextKey;
      container._metaKey = '';
      container._lastTitle = title || '';
      container.innerHTML = '';
      for (const dev of devList) {
        const el = document.createElement(clickable ? 'button' : 'div');
        if (clickable) el.type = 'button';
        el.dataset.simDev = dev;
        el.className = 'sim-bit-btn';
        if (!clickable) el.style.cursor = 'default';
        if (title) el.title = title;
        el.innerHTML = `<div class="sim-bit-head"><span>${esc(dev)}</span><span class="sim-bit-led"></span></div><div class="sim-bit-sub"></div>`;
        el._subEl = el.querySelector('.sim-bit-sub');
        el._lastOn = null;
        el._lastSub = '';
        el._subDirty = true;

        if (clickable) {
          if (momentary) {
            el.addEventListener('pointerdown', (e) => {
              if (e.button !== 0) return;
              simEngine.setBit(dev, true);
              el._lastOn = true;
              el.classList.add('on');
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else syncVisibleViewsAfterStep(false, false);
              flushExternalBridge();
            });
            const relFn = () => {
              if (simEngine.getBit(dev)) {
                simEngine.setBit(dev, false);
                el._lastOn = false;
                el.classList.remove('on');
                if (!simUiState.running) runSingleSimulationScan(true, false);
                else syncVisibleViewsAfterStep(false, false);
                flushExternalBridge();
              }
            };
            el.addEventListener('pointerup', relFn);
            el.addEventListener('pointercancel', relFn);
            el.addEventListener('pointerleave', relFn);
          } else {
            el.addEventListener('click', () => {
              if (typeof onToggle === 'function') onToggle(dev);
              else toggleSimBitDirect(dev);
            });
          }
        }
        container.appendChild(el);
      }
    }

    const metaKey = getIoUiMetaKey();
    const metaChanged = container._metaKey !== metaKey;
    if (metaChanged) {
      container._metaKey = metaKey;
    }
    const titleChanged = Boolean(title && container._lastTitle !== title);
    if (titleChanged) {
      container._lastTitle = title;
    }

    for (const child of container.children) {
      const dev = child.dataset.simDev;
      if (!dev) continue;
      if (metaChanged || rebuilt) {
        child._baseCmt = getSimDeviceComment(dev);
        child._plantBy = getPlantControlledReason(dev);
        child._subDirty = true;
      }
      if (titleChanged && child.title !== title) {
        child.title = title;
      }
      const isOn = simEngine.getBit(dev);
      const wasDirty = child._subDirty;
      if (child._lastOn !== isOn || wasDirty) {
        child._lastOn = isOn;
        child._subDirty = false;
        child.classList.toggle('on', isOn);
        if (wasDirty || !child._baseCmt) {
          const subEl = child._subEl || (child._subEl = child.querySelector('.sim-bit-sub'));
          if (subEl) {
            const subText = child._plantBy
              ? `🔄 ${child._plantBy} · ${child._baseCmt || (isOn ? 'ON' : 'OFF')}`
              : (child._baseCmt || (isOn ? 'ON' : 'OFF'));
            if (child._lastSub !== subText) {
              child._lastSub = subText;
              subEl.textContent = subText;
            }
          }
        }
      }
    }
  }

  /* =========================================================================
     Sub-Tab 1: I/O Direct Manipulation + Memory Monitor + Conditional Breakpoints
     ========================================================================= */
  function classifyInputDeviceRole(dev) {
    const up = String(dev || '').trim().toUpperCase();
    if (!up) return 'sensor';
    if (simEngine && simEngine.plantIoRoles && typeof simEngine.plantIoRoles === 'object') {
      const opList = Array.isArray(simEngine.plantIoRoles.operator) ? simEngine.plantIoRoles.operator : [];
      if (opList.some(d => String(d || '').trim().toUpperCase() === up)) return 'operator';
      const snList = Array.isArray(simEngine.plantIoRoles.sensor) ? simEngine.plantIoRoles.sensor : [];
      if (snList.some(d => String(d || '').trim().toUpperCase() === up)) return 'sensor';
    }
    const controls = Array.isArray(simEngine?.plantControls) ? simEngine.plantControls : [];
    for (const c of controls) {
      if (!c) continue;
      const cType = String(c.type || '').toLowerCase();
      if (cType === 'lamp' || cType === 'indicator' || cType === 'tower' || cType === 'gauge') continue;
      if (c.dev && String(c.dev).trim().toUpperCase() === up) return 'operator';
      if (c.resetDev && String(c.resetDev).trim().toUpperCase() === up) return 'operator';
      if (Array.isArray(c.options) && c.options.some(o => o && String(o.dev || '').trim().toUpperCase() === up)) return 'operator';
    }
    const cmt = getSimDeviceComment(dev) || '';
    const plantBy = getPlantControlledReason(dev);
    const hasSensorWords = /센서|SENSOR|리미트|LIMIT|LS\d*|포토|PHOTO|광전|근접|PROX|포크|FORK|감지|DETECT|도착|ARRIV|실린더|CYL|매거진|MAG|턴테이블|TURN|리프트|ELEV|LIFT|래치|호이스트|스토퍼|STOPPER|PUSHER|푸셔|확인|CHECK|DONE|READY|완료|위치|POS|상승단|하강단|전진단|후진단|원점|HOME|RFID|PROBE|바코드|엔코더/i.test(cmt);
    const hasOperatorWords = /버튼|스위치|기동|정지|비상|비상정지|E-?STOP|EMG|PB\d*|SW\b|셀렉터|SELECTOR|모드|MODE|자동|수동|AUTO|MANUAL|초기화|리셋|RESET|일시정지|PAUSE|START|STOP|DOOR|도어|커버|원점복귀|투입|해제/i.test(cmt);
    if (plantBy || hasSensorWords) {
      if (!plantBy && hasOperatorWords && !/센서|리미트|LIMIT|LS\d*|포토|광전|근접|포크|감지|도착/i.test(cmt)) {
        return 'operator';
      }
      return 'sensor';
    }
    if (hasOperatorWords) return 'operator';
    return /^M\d+$/i.test(up) || !cmt ? 'operator' : 'sensor';
  }

  let _inputRoleListCache = { key: '', operatorList: [], sensorList: [] };

  function renderIoAndBreakpointTab() {
    const discovered = getDiscoveredDevices();
    const isMomentary = document.getElementById('sim-momentary-mode')?.checked ?? false;

    // 1. Input Bits split cleanly into Operator Controls vs Plant Sensors
    const inputBitList = [...discovered.inputs, ...discovered.relays.filter(d => simUiState.customDevices.has(d) || discovered.inputs.length === 0)];
    const opBitsEl = document.getElementById('sim-input-operator-bits');
    const sensorBitsEl = document.getElementById('sim-input-sensor-bits');
    const legacyBitsEl = document.getElementById('sim-input-bits');
    const opCntEl = document.getElementById('sim-input-op-count');
    const snCntEl = document.getElementById('sim-input-sensor-count');

    if (opBitsEl && sensorBitsEl) {
      const roleKey = `${inputBitList.join(',')}||${getIoUiMetaKey()}`;
      if (_inputRoleListCache.key !== roleKey) {
        const operatorList = [];
        const sensorList = [];
        for (const dev of inputBitList) {
          if (classifyInputDeviceRole(dev) === 'operator') operatorList.push(dev);
          else sensorList.push(dev);
        }
        _inputRoleListCache = { key: roleKey, operatorList, sensorList };
      }
      const { operatorList, sensorList } = _inputRoleListCache;
      const opCntStr = String(operatorList.length);
      const snCntStr = String(sensorList.length);
      if (opCntEl && opCntEl.textContent !== opCntStr) opCntEl.textContent = opCntStr;
      if (snCntEl && snCntEl.textContent !== snCntStr) snCntEl.textContent = snCntStr;
      syncBitButtonGrid(opBitsEl, operatorList, {
        emptyHtml: '<span style="font-size:11px; color:#64748b;">분류된 사람 조작 버튼/스위치가 없습니다. (가상설비 생성 시 ioRoles/controls로 자동 분리)</span>',
        clickable: true,
        momentary: isMomentary,
        title: isMomentary ? '누르는 동안 ON (사람 조작 푸시버튼)' : '클릭하여 ON/OFF (사람 조작 입력)'
      });
      syncBitButtonGrid(sensorBitsEl, sensorList, {
        emptyHtml: '<span style="font-size:11px; color:#64748b;">분류된 설비 센서/리미트 입력이 없습니다.</span>',
        clickable: true,
        momentary: isMomentary,
        title: isMomentary ? '누르는 동안 ON (센서 수동 강제)' : '클릭하여 센서 강제 ON/OFF (가상설비 연동 시 자동 갱신)'
      });
    } else if (legacyBitsEl) {
      syncBitButtonGrid(legacyBitsEl, inputBitList, {
        emptyHtml: '<span style="font-size:11.5px; color:#64748b;">감지된 X 입력 접점이 없습니다. 아래에서 직접 추가할 수 있습니다.</span>',
        clickable: true,
        momentary: isMomentary,
        title: isMomentary ? '누르는 동안 ON (푸시버튼)' : '클릭하여 ON/OFF 토글'
      });
    }

    // 2. Input Words (D / W / R / Z / V direct editor)
    const inWordsEl = document.getElementById('sim-input-words');
    if (inWordsEl) {
      if (discovered.words.length === 0) {
        if (inWordsEl.dataset.simKey !== '__EMPTY__') {
          inWordsEl.dataset.simKey = '__EMPTY__';
          inWordsEl.innerHTML = '<span style="font-size:11.5px; color:#64748b;">사용 중인 D/W 레지스터가 없습니다.</span>';
        }
      } else {
        const metaVer = syncProgSnapshotVersion();
        const wordsKey = `${metaVer}::${discovered.words.join(',')}`;
        if (inWordsEl.dataset.simKey !== wordsKey) {
          inWordsEl.dataset.simKey = wordsKey;
          inWordsEl.innerHTML = '';
          for (const reg of discovered.words) {
            const val = simEngine.getWord(reg);
            const cmt = getSimDeviceComment(reg);
            const row = document.createElement('div');
            row.className = 'sim-reg-row';
            row.dataset.simReg = reg;
            row.innerHTML = `
              <span class="sim-reg-name">${esc(reg)}</span>
              <span class="sim-reg-comment" title="${esc(cmt)}">${esc(cmt || '-')}</span>
              <button type="button" class="btn btn-outline" style="padding:2px 6px; font-size:11px;">-1</button>
              <input type="number" class="sim-reg-input" data-sim-reg-input="${esc(reg)}" value="${val}" />
              <button type="button" class="btn btn-outline" style="padding:2px 6px; font-size:11px;">+1</button>
              <button type="button" class="btn btn-ghost" style="padding:2px 5px; font-size:10.5px;">0</button>
            `;
            const btns = row.querySelectorAll('button');
            const inp = row.querySelector('input');
            row._inp = inp;
            row._lastVal = val;
            const applyVal = (nextVal) => {
              simEngine.setWord(reg, nextVal);
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else syncVisibleViewsAfterStep(false, false);
              flushExternalBridge();
            };
            btns[0].addEventListener('click', () => applyVal(simEngine.getWord(reg) - 1));
            btns[1].addEventListener('click', () => applyVal(simEngine.getWord(reg) + 1));
            btns[2].addEventListener('click', () => applyVal(0));
            inp.addEventListener('change', () => applyVal(parseInt(inp.value || '0', 10) || 0));
            inWordsEl.appendChild(row);
          }
        } else {
          for (const row of inWordsEl.children) {
            const reg = row.dataset.simReg;
            if (!reg) continue;
            const inp = row._inp || (row._inp = row.querySelector('input'));
            if (inp && document.activeElement !== inp) {
              const numVal = simEngine.getWord(reg);
              if (row._lastVal !== numVal) {
                row._lastVal = numVal;
                const cur = String(numVal);
                if (inp.value !== cur) inp.value = cur;
              }
            }
          }
        }
      }
    }

    // 3. Output Y Lamps / Direct Output Control
    syncBitButtonGrid(document.getElementById('sim-output-y'), discovered.outputs, {
      emptyHtml: '<span style="font-size:11.5px; color:#64748b;">감지된 Y 출력이 없습니다.</span>',
      clickable: true,
      momentary: false,
      onToggle: toggleSimOutputDirect,
      title: '클릭하여 Y 출력 ON/OFF (Factory I/O 직접 구동)'
    });

    // 4. Internal Relays M/L/F
    syncBitButtonGrid(document.getElementById('sim-output-m'), discovered.relays, {
      emptyHtml: '<span style="font-size:11.5px; color:#64748b;">감지된 M/L/F 릴레이가 없습니다.</span>',
      clickable: true,
      momentary: false,
      title: '클릭하여 내부 릴레이 ON/OFF 토글'
    });

    // 5. Timers & Counters
    const outTcEl = document.getElementById('sim-output-tc');
    if (outTcEl) {
      const tcItems = [...discovered.timers, ...discovered.counters];
      if (tcItems.length === 0) {
        if (outTcEl.dataset.simKey !== '__EMPTY__') {
          outTcEl.dataset.simKey = '__EMPTY__';
          outTcEl.innerHTML = '<span style="font-size:11.5px; color:#64748b;">사용 중인 타이머(T/ST) / 카운터(C)가 없습니다.</span>';
        }
      } else {
        const metaVer = syncProgSnapshotVersion();
        const tcKey = `${metaVer}::${tcItems.join(',')}`;
        if (outTcEl.dataset.simKey !== tcKey) {
          outTcEl.dataset.simKey = tcKey;
          outTcEl.innerHTML = '';
          for (const dev of tcItems) {
            const cmt = getSimDeviceComment(dev);
            const tag = dev.startsWith('ST') ? ' [적산]' : '';
            const row = document.createElement('div');
            row.className = 'sim-tc-row';
            row.dataset.simTc = dev;
            row.innerHTML = `
              <div class="sim-tc-top">
                <span><strong>${esc(dev)}</strong><span style="color:#f59e0b; font-size:10px;">${tag}</span> <span style="color:#94a3b8; font-size:11px;">${esc(cmt)}</span></span>
                <span class="sim-tc-val">0 / K0 ⚫ OFF</span>
              </div>
              <div class="sim-tc-bar-bg"><div class="sim-tc-bar-fill" style="width:0%"></div></div>
            `;
            row._valEl = row.querySelector('.sim-tc-val');
            row._fillEl = row.querySelector('.sim-tc-bar-fill');
            row._lastOn = false;
            row._lastValText = '0 / K0 ⚫ OFF';
            row._lastPct = 0;
            outTcEl.appendChild(row);
          }
        }
        for (const row of outTcEl.children) {
          const dev = row.dataset.simTc;
          if (!dev) continue;
          const isTimer = dev.startsWith('T') || dev.startsWith('ST');
          const st = isTimer
            ? (simEngine.timers.get(dev) || { current: 0, preset: 0, contactOn: false })
            : (simEngine.counters.get(dev) || { current: 0, preset: 0, contactOn: false });
          const contactOn = Boolean(st.contactOn);
          if (row._lastOn !== contactOn) {
            row._lastOn = contactOn;
            row.classList.toggle('on', contactOn);
          }
          const curFloor = Math.floor(st.current);
          const pct = st.preset > 0 ? Math.min(100, Math.round((st.current / st.preset) * 100)) : 0;
          const nextValText = `${curFloor} / K${st.preset} ${contactOn ? '🟢 ON' : '⚫ OFF'}`;
          if (row._lastValText !== nextValText) {
            row._lastValText = nextValText;
            const valEl = row._valEl || (row._valEl = row.querySelector('.sim-tc-val'));
            if (valEl) valEl.textContent = nextValText;
          }
          if (row._lastPct !== pct) {
            row._lastPct = pct;
            const fillEl = row._fillEl || (row._fillEl = row.querySelector('.sim-tc-bar-fill'));
            if (fillEl) fillEl.style.width = `${pct}%`;
          }
        }
      }
    }

    // 6. Output Words Monitor
    const outWordsEl = document.getElementById('sim-output-words');
    if (outWordsEl) {
      if (discovered.words.length === 0) {
        if (outWordsEl.dataset.simKey !== '__EMPTY__') {
          outWordsEl.dataset.simKey = '__EMPTY__';
          outWordsEl.innerHTML = '<span style="font-size:11.5px; color:#64748b;">모니터링할 레지스터가 없습니다.</span>';
        }
      } else {
        const metaVer = syncProgSnapshotVersion();
        const wKey = `${metaVer}::${discovered.words.join(',')}`;
        if (outWordsEl.dataset.simKey !== wKey) {
          outWordsEl.dataset.simKey = wKey;
          outWordsEl.innerHTML = '';
          for (const reg of discovered.words) {
            const cmt = getSimDeviceComment(reg);
            const row = document.createElement('div');
            row.className = 'sim-reg-row';
            row.dataset.simWord = reg;
            row.innerHTML = `
              <span class="sim-reg-name">${esc(reg)}</span>
              <span class="sim-reg-comment">${esc(cmt || '-')}</span>
              <span class="sim-word-dec" style="font-family:Consolas,monospace; font-weight:700; color:#38bdf8;">0</span>
              <span class="sim-word-hex" style="font-family:Consolas,monospace; font-size:10.5px; color:#64748b;">(0x0000)</span>
            `;
            row._decEl = row.querySelector('.sim-word-dec');
            row._hexEl = row.querySelector('.sim-word-hex');
            row._lastVal = 0;
            outWordsEl.appendChild(row);
          }
        }
        for (const row of outWordsEl.children) {
          const reg = row.dataset.simWord;
          if (!reg) continue;
          const val = simEngine.getWord(reg);
          if (row._lastVal === val) continue;
          row._lastVal = val;
          const hex = (val & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
          const decEl = row._decEl || (row._decEl = row.querySelector('.sim-word-dec'));
          const hexEl = row._hexEl || (row._hexEl = row.querySelector('.sim-word-hex'));
          if (decEl && decEl.textContent !== String(val)) decEl.textContent = String(val);
          if (hexEl && hexEl.textContent !== `(0x${hex})`) hexEl.textContent = `(0x${hex})`;
        }
      }
    }

    // 7. Conditional Breakpoints List
    renderBreakpointList();
  }

  function renderBreakpointList() {
    const bpListEl = document.getElementById('sim-bp-list');
    if (!bpListEl || !simEngine) return;
    const bps = simEngine.breakpoints || [];
    if (bps.length === 0) {
      if (bpListEl.dataset.simKey !== '__EMPTY__') {
        bpListEl.dataset.simKey = '__EMPTY__';
        bpListEl.innerHTML = '<span style="font-size:11.5px; color:#64748b;">등록된 조건부 브레이크포인트가 없습니다. 예: <code>Y30 == 1</code>, <code>D0 &gt;= 10</code>, <code>T0 &gt;= 20</code></span>';
      }
      return;
    }
    const bpKey = bps.map(b => `${b.id}:${b.dev}:${b.op}:${b.value}`).join('|');
    if (bpListEl.dataset.simKey !== bpKey) {
      bpListEl.dataset.simKey = bpKey;
      bpListEl.innerHTML = '';
      bps.forEach((bp, idx) => {
        const row = document.createElement('div');
        row.className = 'sim-bp-row';
        row.dataset.bpId = bp.id;
        const cmt = getSimDeviceComment(bp.dev);
        row.innerHTML = `
          <label style="display:flex; align-items:center; gap:6px; cursor:pointer; flex:1; min-width:0;">
            <input type="checkbox" ${bp.enabled !== false ? 'checked' : ''} />
            <span style="font-family:Consolas,monospace; font-weight:700; color:#fbbf24;">${esc(bp.dev)} ${esc(bp.op)} ${esc(bp.value)}</span>
            <span style="font-size:10.5px; color:#94a3b8; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(cmt)}</span>
          </label>
          <span class="sim-bp-hits" style="font-size:10.5px; font-family:Consolas,monospace;"></span>
          <button type="button" class="btn btn-ghost" style="padding:2px 6px; color:#f87171; font-size:11px;" title="삭제">✕</button>
        `;
        row._hitEl = row.querySelector('.sim-bp-hits');
        row._lastHits = -1;
        row.querySelector('input').addEventListener('change', (e) => {
          bp.enabled = e.target.checked;
          bp._prevMatched = false;
        });
        row.querySelector('button').addEventListener('click', () => {
          simEngine.breakpoints.splice(idx, 1);
          renderBreakpointList();
        });
        bpListEl.appendChild(row);
      });
    }
    for (let idx = 0; idx < bps.length; idx++) {
      const bp = bps[idx];
      const row = bpListEl.children[idx];
      if (!row) continue;
      const hits = bp.hitCount || 0;
      if (row._lastHits === hits) continue;
      row._lastHits = hits;
      row.classList.toggle('hit', hits > 0);
      const hitEl = row._hitEl || (row._hitEl = row.querySelector('.sim-bp-hits'));
      if (hitEl) {
        hitEl.style.color = hits > 0 ? '#f87171' : '#64748b';
        hitEl.textContent = `적중: ${hits}회`;
      }
    }
  }

  /* =========================================================================
     Sub-Tab 2: Live Sampling Trace SVG Waveform & Scan Replay
     ========================================================================= */
  function renderTraceTab() {
    if (!simEngine) return;
    const discovered = getDiscoveredDevices();
    ensureDefaultTraceSignals(discovered);

    const enabledChk = document.getElementById('sim-trace-enabled');
    if (enabledChk) enabledChk.checked = simEngine.traceEnabled;

    const countEl = document.getElementById('sim-trace-count');
    if (countEl) {
      countEl.textContent = `샘플: ${simEngine.traceBuffer.length} / ${simEngine.traceMaxSamples}`;
    }

    const allDevs = [
      ...discovered.inputs,
      ...discovered.outputs,
      ...discovered.relays,
      ...discovered.timers,
      ...discovered.counters,
      ...discovered.words
    ];
    const chipsEl = document.getElementById('sim-trace-chips');
    if (chipsEl) {
      if (allDevs.length === 0) {
        if (chipsEl.dataset.simKey !== '__EMPTY__') {
          chipsEl.dataset.simKey = '__EMPTY__';
          chipsEl.innerHTML = '<span style="font-size:11.5px; color:#64748b;">회로에서 추적 가능한 디바이스를 찾지 못했습니다.</span>';
        }
      } else {
        const cKey = allDevs.join(',');
        if (chipsEl.dataset.simKey !== cKey) {
          chipsEl.dataset.simKey = cKey;
          chipsEl.innerHTML = '';
          for (const dev of allDevs) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.dataset.traceDev = dev;
            chip.className = 'sim-trace-chip';
            const cmt = getSimDeviceComment(dev);
            chip.textContent = cmt ? `${dev} (${cmt.slice(0, 8)})` : dev;
            chip.title = `${dev} ${cmt || ''} — 클릭하여 타임차트 추적 ON/OFF`;
            chip.addEventListener('click', () => {
              const idx = simEngine.traceSignals.indexOf(dev);
              if (idx >= 0) simEngine.traceSignals.splice(idx, 1);
              else simEngine.traceSignals.push(dev);
              renderTraceTab();
            });
            chipsEl.appendChild(chip);
          }
        }
        for (const chip of chipsEl.children) {
          const dev = chip.dataset.traceDev;
          if (dev) chip.classList.toggle('active', simEngine.traceSignals.includes(dev));
        }
      }
    }

    renderTraceSvgAndReplay();
  }

  function renderTraceSvgAndReplay() {
    const wrap = document.getElementById('sim-trace-svg-wrap');
    const replayBar = document.getElementById('sim-trace-replay-bar');
    if (!wrap || !simEngine) return;

    const signals = simEngine.traceSignals || [];
    const samples = simEngine.traceBuffer || [];

    if (signals.length === 0 || samples.length === 0) {
      wrap.innerHTML = '<div style="padding:28px; text-align:center; color:#64748b; font-size:12.5px;">📈 추적할 신호를 선택하고 <strong>▶ RUN</strong> 또는 <strong>⏭ 1스캔</strong>을 실행하면 실시간 파형이 그려집니다.</div>';
      if (replayBar) replayBar.style.display = 'none';
      return;
    }

    const LABEL_W = 128;
    const PLOT_W = 760;
    const RIGHT_PAD = 22;
    const TOTAL_W = LABEL_W + PLOT_W + RIGHT_PAD;
    const LANE_H = 38;
    const TOP_PAD = 24;
    const BOT_PAD = 26;
    const TOTAL_H = TOP_PAD + signals.length * LANE_H + BOT_PAD;

    const activeIdx = simUiState.replayCursorIdx !== null
      ? Math.max(0, Math.min(samples.length - 1, simUiState.replayCursorIdx))
      : samples.length - 1;
    const activeSample = samples[activeIdx];
    const xOfIndex = (idx) => {
      if (samples.length <= 1) return LABEL_W;
      return LABEL_W + (idx / (samples.length - 1)) * PLOT_W;
    };

    let svg = `<svg id="sim-trace-svg" viewBox="0 0 ${TOTAL_W} ${TOTAL_H}" style="width:100%; height:auto; display:block; cursor:crosshair; user-select:none;">`;
    svg += `<rect x="0" y="0" width="${TOTAL_W}" height="${TOTAL_H}" fill="#080d1a" rx="6"/>`;

    const divs = 6;
    for (let g = 0; g <= divs; g++) {
      const gx = LABEL_W + (g / divs) * PLOT_W;
      const sampleIdx = Math.round((g / divs) * Math.max(0, samples.length - 1));
      const tMs = samples[sampleIdx]?.atMs ?? 0;
      svg += `<line x1="${gx}" y1="${TOP_PAD - 6}" x2="${gx}" y2="${TOTAL_H - BOT_PAD}" stroke="#1e293b" stroke-width="1" stroke-dasharray="3,3"/>`;
      svg += `<text x="${gx}" y="${TOTAL_H - 8}" font-family="Consolas,monospace" font-size="10" fill="#64748b" text-anchor="middle">${(tMs / 1000).toFixed(1)}s</text>`;
    }

    svg += `<text x="10" y="15" font-family="Consolas,monospace" font-size="10.5" font-weight="700" fill="#94a3b8">디바이스 (${samples[0].scan}~${samples[samples.length - 1].scan}스캔)</text>`;

    signals.forEach((sig, sIdx) => {
      const color = TRACE_COLORS[sIdx % TRACE_COLORS.length];
      const yTop = TOP_PAD + sIdx * LANE_H;
      const yHigh = yTop + 8;
      const yLow = yTop + LANE_H - 7;
      const yMid = (yHigh + yLow) / 2;

      svg += `<rect x="0" y="${yTop}" width="${TOTAL_W}" height="${LANE_H}" fill="${sIdx % 2 === 0 ? 'rgba(15,23,42,0.55)' : 'rgba(15,23,42,0.22)'}"/>`;
      svg += `<line x1="0" y1="${yTop + LANE_H}" x2="${TOTAL_W}" y2="${yTop + LANE_H}" stroke="#172033" stroke-width="1"/>`;

      const curEntry = activeSample?.values?.[sig] || { kind: 'bit', value: 0, bitOn: false };
      const valBadge = curEntry.kind === 'word'
        ? String(curEntry.value)
        : (curEntry.kind === 'tc' ? `${curEntry.value}${curEntry.bitOn ? ' ON' : ''}` : (curEntry.bitOn ? 'ON' : 'OFF'));
      svg += `<text x="10" y="${yMid + 1}" font-family="Consolas,monospace" font-size="11.5" font-weight="700" fill="${color}">${esc(sig)}</text>`;
      svg += `<text x="${LABEL_W - 10}" y="${yMid + 1}" font-family="Consolas,monospace" font-size="10.5" font-weight="700" fill="${curEntry.bitOn ? '#34d399' : '#cbd5e1'}" text-anchor="end">${esc(valBadge)}</text>`;

      if (samples.length === 1) {
        const y = curEntry.bitOn ? yHigh : yLow;
        svg += `<line x1="${LABEL_W}" y1="${y}" x2="${LABEL_W + 24}" y2="${y}" stroke="${color}" stroke-width="2.2"/>`;
      } else if (curEntry.kind === 'word' || (curEntry.kind === 'tc' && samples.some(s => (s.values[sig]?.value || 0) > 1))) {
        let minV = Infinity;
        let maxV = -Infinity;
        for (const sm of samples) {
          const v = sm.values[sig]?.value ?? 0;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        if (minV === maxV) maxV = minV + 1;
        const pts = [];
        for (let i = 0; i < samples.length; i++) {
          const x = xOfIndex(i);
          const v = samples[i].values[sig]?.value ?? 0;
          const norm = (v - minV) / (maxV - minV);
          const y = yLow - norm * (yLow - yHigh);
          pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        }
        svg += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>`;
        svg += `<text x="${LABEL_W + 4}" y="${yTop + 10}" font-family="Consolas,monospace" font-size="8.5" fill="#64748b">max:${maxV}</text>`;
      } else {
        let dPath = '';
        let areaPath = '';
        for (let i = 0; i < samples.length; i++) {
          const x = xOfIndex(i);
          const on = Boolean(samples[i].values[sig]?.bitOn);
          const y = on ? yHigh : yLow;
          if (i === 0) {
            dPath = `M ${x.toFixed(1)} ${y}`;
            areaPath = `M ${x.toFixed(1)} ${yLow} L ${x.toFixed(1)} ${y}`;
          } else {
            const prevOn = Boolean(samples[i - 1].values[sig]?.bitOn);
            const prevY = prevOn ? yHigh : yLow;
            dPath += ` H ${x.toFixed(1)}`;
            areaPath += ` H ${x.toFixed(1)}`;
            if (prevY !== y) {
              dPath += ` V ${y}`;
              areaPath += ` V ${y}`;
            }
          }
        }
        areaPath += ` L ${xOfIndex(samples.length - 1).toFixed(1)} ${yLow} Z`;
        svg += `<path d="${areaPath}" fill="${color}" fill-opacity="0.14"/>`;
        svg += `<path d="${dPath}" fill="none" stroke="${color}" stroke-width="2"/>`;
      }
    });

    const cursorX = xOfIndex(activeIdx);
    const cursorColor = simUiState.replayCursorIdx !== null ? '#f59e0b' : '#38bdf8';
    svg += `<line x1="${cursorX}" y1="${TOP_PAD - 8}" x2="${cursorX}" y2="${TOTAL_H - BOT_PAD}" stroke="${cursorColor}" stroke-width="1.8"/>`;
    svg += `<circle cx="${cursorX}" cy="${TOP_PAD - 8}" r="4" fill="${cursorColor}"/>`;
    svg += `</svg>`;

    wrap.innerHTML = svg;

    const svgEl = document.getElementById('sim-trace-svg');
    if (svgEl) {
      svgEl.addEventListener('mousedown', (e) => {
        const rect = svgEl.getBoundingClientRect();
        if (!rect.width) return;
        const svgX = ((e.clientX - rect.left) / rect.width) * TOTAL_W;
        const rel = Math.max(0, Math.min(1, (svgX - LABEL_W) / PLOT_W));
        simUiState.replayCursorIdx = Math.round(rel * Math.max(0, samples.length - 1));
        renderTraceSvgAndReplay();
      });
    }

    if (replayBar && activeSample) {
      replayBar.style.display = 'flex';
      const isLive = simUiState.replayCursorIdx === null;
      const snapBadges = signals.map(sig => {
        const v = activeSample.values[sig];
        const txt = !v ? '0' : (v.kind === 'bit' ? (v.bitOn ? 'ON' : 'OFF') : (v.kind === 'tc' ? `${v.value}(${v.bitOn ? 'ON' : 'OFF'})` : String(v.value)));
        const cls = v?.bitOn ? 'background:rgba(16,185,129,0.2); border-color:#10b981; color:#a7f3d0;' : 'background:#162032; border-color:#334155; color:#94a3b8;';
        return `<span style="padding:2px 7px; border-radius:6px; border:1px solid; font-family:Consolas,monospace; font-size:11px; ${cls}">${esc(sig)}=${esc(txt)}</span>`;
      }).join('');

      replayBar.innerHTML = `
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline" id="btn-trace-prev" style="padding:3px 8px; font-size:11px;">◀ -1스캔</button>
          <button type="button" class="btn btn-outline" id="btn-trace-next" style="padding:3px 8px; font-size:11px;">+1스캔 ▶</button>
          <button type="button" class="btn ${isLive ? 'btn-success' : 'btn-amber'}" id="btn-trace-live" style="padding:3px 9px; font-size:11px;">${isLive ? '🟢 실시간 추적중' : '🔴 실시간으로 복귀'}</button>
          <span style="font-family:Consolas,monospace; font-size:11.5px; color:#f8fafc; font-weight:700;">Scan #${activeSample.scan} | ${(activeSample.atMs / 1000).toFixed(2)}s (${activeSample.atMs}ms)</span>
        </div>
        <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">${snapBadges}</div>
      `;

      replayBar.querySelector('#btn-trace-prev')?.addEventListener('click', () => {
        simUiState.replayCursorIdx = Math.max(0, activeIdx - 1);
        renderTraceSvgAndReplay();
      });
      replayBar.querySelector('#btn-trace-next')?.addEventListener('click', () => {
        simUiState.replayCursorIdx = Math.min(samples.length - 1, activeIdx + 1);
        renderTraceSvgAndReplay();
      });
      replayBar.querySelector('#btn-trace-live')?.addEventListener('click', () => {
        simUiState.replayCursorIdx = null;
        renderTraceSvgAndReplay();
      });
    }
  }

  /* =========================================================================
     Sub-Tab 3: Closed-Loop Virtual Plant (Actuators / Cylinders / 2D Process)
     ========================================================================= */
  function createDefaultConveyorProcessPreset() {
    return {
      enabled: true,
      rules: [
        { id: 'cyl1_supply', name: '공급실린더 CYL1 (SOL1/SOL2)', type: 'cylinder', triggerDev: 'Y0', revTriggerDev: 'Y1', delayMs: 300, offSensorDev: 'X0', onSensorDev: 'X1', enabled: true },
        { id: 'cyl2_drill', name: '가공실린더 CYL2 (SOL3)', type: 'cylinder', triggerDev: 'Y2', revTriggerDev: '', delayMs: 300, offSensorDev: 'X2', onSensorDev: 'X3', enabled: true },
        { id: 'cyl3_transfer', name: '송출실린더 CYL3 (SOL4)', type: 'cylinder', triggerDev: 'Y3', revTriggerDev: '', delayMs: 300, offSensorDev: 'X4', onSensorDev: 'X5', enabled: true },
        { id: 'cyl4_eject', name: '배출실린더 CYL4 (SOL5)', type: 'cylinder', triggerDev: 'Y4', revTriggerDev: '', delayMs: 300, offSensorDev: 'X6', onSensorDev: 'X7', enabled: true }
      ],
      process: {
        stations: [
          { id: 'mag1', type: 'magazine', name: '공작물 매거진', sensorDev: 'X8', feedRuleId: 'cyl1_supply', targetStationId: 'drill1', initialQueue: ['metal', 'nonmetal'], autoRefill: false },
          { id: 'drill1', type: 'processor', name: '드릴 가공대', cylinderRuleId: 'cyl2_drill', motorDev: 'Y5', requiredMs: 500, warnWithoutMotor: true, transferRuleId: 'cyl3_transfer', targetConveyorId: 'conv_main' }
        ],
        conveyors: [
          {
            id: 'conv_main',
            name: '분류 컨베이어',
            motorDev: 'Y6',
            speedPerSec: 42,
            endBinName: '비금속 저장함',
            sensors: [
              { id: 's2_in', name: 'S2 이송', dev: 'X9', pos: 10, width: 18, filter: 'any' },
              { id: 's3_nonmtl', name: 'S3 비금속', dev: 'XA', pos: 28, width: 18, filter: 'nonmetal' },
              { id: 's4_metal', name: 'S4 금속', dev: 'XB', pos: 46, width: 18, filter: 'metal' }
            ],
            ejectors: [
              { id: 'ej_metal', name: '금속 배출', ruleId: 'cyl4_eject', pos: 55, width: 34, binName: '금속 배출함' }
            ]
          }
        ],
        lamps: [
          { dev: 'Y7', name: '적색', color: '#ef4444' },
          { dev: 'Y8', name: '황색', color: '#f59e0b' },
          { dev: 'Y9', name: '녹색', color: '#10b981' }
        ]
      }
    };
  }

  function triggerStage2AiPlantGeneration() {
    const h = host();
    if (typeof h.toggleAiChatPanel === 'function') h.toggleAiChatPanel(true);
    else {
      const panel = document.getElementById('ai-chat-panel');
      if (panel) panel.classList.add('open');
    }
    if (!h.sendAiChatMessage) {
      if (h.showToast) h.showToast('AI 챗봇 연결 함수를 찾을 수 없습니다.', '⚠️');
      return;
    }
    h.sendAiChatMessage(
      '현재 프로젝트의 모든 POU 래더와 디바이스 코멘트를 분석해서, 설비에 딱 맞는 맞춤형 조작반(controls)·외부 통신/Modbus/RFID/포크센서 자동응답(responders)·2D/3D 가상 설비(flow/rules/visual, 스토퍼는 stoppers 사용) 및 사람 조작 버튼과 설비 센서를 분리한 ioRoles({"operator":[...],"sensor":[...]})가 포함된 sim/plant.json 및 sim/scenario.json과 함께, 사용자가 꼭 알아야 할 운전 방법·임의 가정 사항·모의 응답 목록을 정리한 sim/PLANT_GUIDE.md까지 생성하고 검증을 완료해줘.'
    );
  }

  const HMI_COLOR_STYLES = {
    primary: { border: '#3b82f6', bg: 'rgba(59, 130, 246, 0.18)', fg: '#bfdbfe' },
    success: { border: '#10b981', bg: 'rgba(16, 185, 129, 0.22)', fg: '#6ee7b7' },
    warning: { border: '#f59e0b', bg: 'rgba(245, 158, 11, 0.22)', fg: '#fde68a' },
    danger:  { border: '#ef4444', bg: 'rgba(239, 68, 68, 0.22)', fg: '#fca5a5' },
    info:    { border: '#38bdf8', bg: 'rgba(56, 189, 248, 0.20)', fg: '#bae6fd' },
    outline: { border: '#334155', bg: '#162032', fg: '#cbd5e1' }
  };

  function resolveHmiTone(colorStr) {
    const raw = String(colorStr || '').trim();
    if (!raw) return HMI_COLOR_STYLES.outline;
    const named = HMI_COLOR_STYLES[raw.toLowerCase()];
    if (named) return named;
    if (/^#[0-9a-f]{3,8}$/i.test(raw)) {
      const hex6 = raw.length === 4
        ? `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`
        : raw.slice(0, 7);
      const r = parseInt(hex6.slice(1, 3), 16);
      const g = parseInt(hex6.slice(3, 5), 16);
      const b = parseInt(hex6.slice(5, 7), 16);
      const safeBg = (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b))
        ? `rgba(${r}, ${g}, ${b}, 0.20)`
        : 'rgba(56, 189, 248, 0.20)';
      return { border: raw, bg: safeBg, fg: '#f8fafc' };
    }
    return { border: raw, bg: 'rgba(148, 163, 184, 0.16)', fg: '#f8fafc' };
  }

  function getPlantControlSchemaSig(controls) {
    return (controls || []).map(c => {
      if (!c) return '';
      const opts = Array.isArray(c.options) ? c.options.map(o => `${o.label}:${o.dev || ''}:${o.val ?? ''}`).join(',') : '';
      return `${c.type}:${c.label}:${c.dev || ''}:${c.trackId || ''}:${c.color || ''}:${opts}`;
    }).join('|');
  }

  function normalizePlantWritesList(raw) {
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

  function applyPlantWritesList(writes) {
    if (!simEngine) return;
    const list = normalizePlantWritesList(writes);
    for (const w of list) {
      if (!w || !w.dev) continue;
      const val = Number(w.val ?? w.expr ?? 1);
      if (isWordDevName(w.dev)) simEngine.setWord(w.dev, Math.round(Number.isFinite(val) ? val : 0));
      else {
        simEngine.setBit(w.dev, Boolean(Number.isFinite(val) ? val : 0));
        if (Number(w.pulseMs) > 0) {
          setTimeout(() => {
            if (!simEngine) return;
            simEngine.setBit(w.dev, !Boolean(Number.isFinite(val) ? val : 0));
            if (!simUiState.running) runSingleSimulationScan(true, false);
            renderPlantVisualScene();
          }, Math.max(80, Number(w.pulseMs)));
        }
      }
    }
  }

  function renderPlantOperatorBar() {
    const legacyWpBar = document.getElementById('sim-plant-legacy-wp-bar');
    if (legacyWpBar) {
      legacyWpBar.style.display = (simEngine && simEngine.plantProcess) ? 'inline-flex' : 'none';
    }
    const barEl = document.getElementById('sim-plant-operator-bar');
    if (!barEl || !simEngine) return;

    const disc = getDiscoveredDevices();
    const manualInputs = (disc.inputs || []).filter(d => !getPlantControlledReason(d));
    const controls = Array.isArray(simEngine.plantControls) ? simEngine.plantControls.filter(Boolean) : [];
    const responders = Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders.filter(Boolean) : [];
    const hasControls = controls.length > 0;
    const manualOpen = barEl.dataset.manualOpen === '1';
    const respSig = responders.map((r, i) => `${r.id || i}:${r.name || ''}`).join(',');
    const listKey = (hasControls
      ? `C:${getPlantControlSchemaSig(controls)}:R:${respSig}:F:${simEngine.plantFlow ? 1 : 0}:M:${manualOpen ? 1 : 0}:${manualInputs.join(',')}`
      : `L:R:${respSig}:F:${simEngine.plantFlow ? 1 : 0}:${manualInputs.join('|')}`) + (simEngine.plantEnabled ? ':E' : ':D');

    if (barEl.dataset.opKey !== listKey) {
      barEl.dataset.opKey = listKey;
      barEl.innerHTML = '';

      if (hasControls) {
        const title = document.createElement('span');
        title.style.cssText = 'color:#7dd3fc; font-weight:700; margin-right:2px;';
        title.textContent = '🎛️ AI 맞춤형 HMI 조작반:';
        barEl.appendChild(title);

        controls.forEach((ctrl, cIdx) => {
          const cType = String(ctrl.type || 'toggle').toLowerCase();
          const cLabel = ctrl.label || ctrl.dev || `CTRL_${cIdx + 1}`;
          const tone = resolveHmiTone(ctrl.color);

          if (cType === 'pushbutton' || cType === 'button' || cType === 'momentary' || cType === 'pulse') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn plant-ctrl-btn';
            btn.dataset.ctrlIdx = String(cIdx);
            btn.dataset.ctrlType = 'pushbutton';
            btn.dataset.dev = ctrl.dev || '';
            btn.style.cssText = `padding:4px 10px; font-size:11px; font-weight:700; border:1px solid ${tone.border}; background:${tone.bg}; color:${tone.fg}; border-radius:6px; cursor:pointer;`;
            btn.textContent = ctrl.dev ? `${cLabel} (${ctrl.dev})` : cLabel;

            const pulseMs = Number(ctrl.pulseMs || 0);
            const hasWrites = normalizePlantWritesList(ctrl.writes).length > 0;
            const isNcBtn = String(ctrl.contact || 'NO').toUpperCase() === 'NC';
            const pressedBit = !isNcBtn;
            const releasedBit = isNcBtn;
            if (pulseMs > 0) {
              btn.addEventListener('click', () => {
                if (!simEngine || (!ctrl.dev && !hasWrites)) return;
                if (ctrl.dev) simEngine.setBit(ctrl.dev, pressedBit);
                if (hasWrites) applyPlantWritesList(ctrl.writes);
                if (!simUiState.running) runSingleSimulationScan(true, false);
                else renderPlantOperatorBar();
                if (ctrl.dev) {
                  setTimeout(() => {
                    if (!simEngine) return;
                    simEngine.setBit(ctrl.dev, releasedBit);
                    if (!simUiState.running) runSingleSimulationScan(true, false);
                    else renderPlantOperatorBar();
                  }, Math.max(80, pulseMs));
                }
              });
            } else {
              let pressAt = 0;
              let releaseTimer = null;
              let handledPointer = false;
              const doRelease = () => {
                if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
                if (!simEngine || !ctrl.dev || simEngine.getBit(ctrl.dev) === releasedBit) return;
                simEngine.setBit(ctrl.dev, releasedBit);
                if (!simUiState.running) runSingleSimulationScan(true, false);
                else renderPlantOperatorBar();
              };
              const press = () => {
                if (!simEngine || (!ctrl.dev && !hasWrites)) return;
                if (releaseTimer) { clearTimeout(releaseTimer); releaseTimer = null; }
                pressAt = Date.now();
                if (ctrl.dev) simEngine.setBit(ctrl.dev, pressedBit);
                if (hasWrites) applyPlantWritesList(ctrl.writes);
                if (!simUiState.running) runSingleSimulationScan(true, false);
                else renderPlantOperatorBar();
              };
              const release = () => {
                if (!simEngine || !ctrl.dev || simEngine.getBit(ctrl.dev) === releasedBit) return;
                const elapsed = Date.now() - pressAt;
                if (elapsed < 120) {
                  if (!releaseTimer) releaseTimer = setTimeout(doRelease, Math.max(20, 120 - elapsed));
                } else {
                  doRelease();
                }
              };
              btn.addEventListener('pointerdown', () => {
                handledPointer = true;
                press();
              });
              btn.addEventListener('pointerup', release);
              btn.addEventListener('pointerleave', release);
              btn.addEventListener('pointercancel', release);
              btn.addEventListener('click', () => {
                if (handledPointer) {
                  handledPointer = false;
                  return;
                }
                press();
                if (ctrl.dev) releaseTimer = setTimeout(doRelease, 160);
              });
            }
            barEl.appendChild(btn);
          } else if (cType === 'toggle' || cType === 'switch') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn plant-ctrl-btn';
            btn.dataset.ctrlIdx = String(cIdx);
            btn.dataset.ctrlType = 'toggle';
            btn.dataset.dev = ctrl.dev || '';
            btn.style.cssText = 'padding:4px 10px; font-size:11px; font-weight:700; border-radius:6px; cursor:pointer;';
            btn.textContent = ctrl.dev ? `${cLabel} (${ctrl.dev})` : cLabel;
            btn.addEventListener('click', () => {
              if (!simEngine || !ctrl.dev) return;
              simEngine.setBit(ctrl.dev, !simEngine.getBit(ctrl.dev));
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else renderPlantOperatorBar();
            });
            barEl.appendChild(btn);
          } else if (cType === 'selector') {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'display:inline-flex; align-items:center; gap:3px; padding:2px 6px; border-radius:6px; background:#0b1120; border:1px solid #334155;';
            const lbl = document.createElement('span');
            lbl.style.cssText = 'font-size:10.5px; color:#94a3b8; font-weight:700; margin-right:3px;';
            lbl.textContent = cLabel + ':';
            wrap.appendChild(lbl);
            (Array.isArray(ctrl.options) ? ctrl.options : []).forEach((opt, oi) => {
              const ob = document.createElement('button');
              ob.type = 'button';
              ob.className = 'btn plant-ctrl-opt';
              ob.dataset.ctrlIdx = String(cIdx);
              ob.dataset.optIdx = String(oi);
              ob.style.cssText = 'padding:2px 7px; font-size:10.5px; border-radius:4px; border:1px solid #334155; cursor:pointer;';
              ob.textContent = opt.label || String(opt.val ?? opt.dev ?? oi);
              ob.addEventListener('click', () => {
                if (!simEngine) return;
                if (ctrl.dev && isWordDevName(ctrl.dev)) {
                  simEngine.setWord(ctrl.dev, Number(opt.val ?? oi));
                } else {
                  for (const sibling of (ctrl.options || [])) {
                    if (sibling && sibling.dev) simEngine.setBit(sibling.dev, sibling === opt);
                  }
                }
                if (!simUiState.running) runSingleSimulationScan(true, false);
                else renderPlantOperatorBar();
              });
              wrap.appendChild(ob);
            });
            barEl.appendChild(wrap);
          } else if (cType === 'number' || cType === 'slider') {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'display:inline-flex; align-items:center; gap:5px; padding:2px 7px; border-radius:6px; background:#0b1120; border:1px solid #334155;';
            const lbl = document.createElement('span');
            lbl.style.cssText = 'font-size:10.5px; color:#94a3b8; font-weight:700;';
            lbl.textContent = `${cLabel}(${ctrl.dev || 'D0'})`;
            wrap.appendChild(lbl);
            const inp = document.createElement('input');
            inp.type = cType === 'slider' ? 'range' : 'number';
            inp.className = 'plant-ctrl-num';
            inp.dataset.ctrlIdx = String(cIdx);
            inp.dataset.dev = ctrl.dev || '';
            inp.min = String(ctrl.min ?? 0);
            inp.max = String(ctrl.max ?? 9999);
            inp.step = String(ctrl.step ?? 1);
            inp.value = String(ctrl.dev ? readSimDevNumeric(ctrl.dev) : (ctrl.defaultVal ?? 0));
            inp.style.cssText = cType === 'slider'
              ? 'width:84px; accent-color:#38bdf8;'
              : 'width:58px; padding:2px 4px; font-size:11px; font-family:Consolas,monospace; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:4px;';
            inp.addEventListener('change', () => {
              if (!simEngine || !ctrl.dev) return;
              simEngine.setWord(ctrl.dev, Math.round(Number(inp.value) || 0));
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else renderPlantOperatorBar();
            });
            wrap.appendChild(inp);
            if (ctrl.unit) {
              const u = document.createElement('span');
              u.style.cssText = 'font-size:10px; color:#64748b;';
              u.textContent = ctrl.unit;
              wrap.appendChild(u);
            }
            barEl.appendChild(wrap);
          } else if (cType === 'spawn') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn plant-ctrl-action plant-ctrl-spawn';
            const sCol = ctrl.color ? resolveHmiTone(ctrl.color) : HMI_COLOR_STYLES.info;
            const inferredSwatch = ctrl.item?.color || (/^#[0-9a-f]{3,8}$/i.test(String(ctrl.color || '')) ? ctrl.color : sCol.border);
            const tagMatch = String(cLabel || '').match(/\b(\d+S|NG|OK|FEVER)\b/i);
            const itemTag = ctrl.item?.label || ctrl.item?.badge || (tagMatch ? tagMatch[1].toUpperCase() : '');
            btn.style.cssText = `display:inline-flex; align-items:center; gap:6px; padding:4px 10px; font-size:11px; font-weight:700; border:1px solid ${sCol.border}; background:${sCol.bg}; color:${sCol.fg}; border-radius:6px; cursor:pointer;`;
            const chip = document.createElement('span');
            chip.className = 'plant-spawn-swatch';
            chip.style.cssText = `display:inline-flex; align-items:center; justify-content:center; min-width:16px; height:15px; padding:0 4px; border-radius:4px; background:${inferredSwatch}; color:#0f172a; font-size:9.5px; font-weight:800; line-height:1; box-shadow:inset 0 0 0 1px rgba(255,255,255,0.35);`;
            chip.textContent = itemTag || '📦';
            const txt = document.createElement('span');
            txt.textContent = cLabel;
            btn.appendChild(chip);
            btn.appendChild(txt);
            btn.addEventListener('click', () => {
              if (!simEngine) return;
              if (normalizePlantWritesList(ctrl.writes).length > 0) applyPlantWritesList(ctrl.writes);
              if (simEngine.plantFlow && typeof simEngine.spawnFlowItem === 'function') {
                const defaultSpawnMeta = {};
                if (/^#[0-9a-f]{3,8}$/i.test(String(ctrl.color || ''))) defaultSpawnMeta.color = ctrl.color;
                if (itemTag) defaultSpawnMeta.label = itemTag;
                simEngine.spawnFlowItem({
                  trackId: ctrl.trackId || null,
                  u: ctrl.u ?? 0,
                  ...defaultSpawnMeta,
                  ...(ctrl.item || {}),
                  ...(ctrl.attrs ? { attrs: ctrl.attrs } : {})
                });
              } else if (simEngine.plantProcess && typeof simEngine.spawnWorkpiece === 'function') {
                simEngine.spawnWorkpiece(ctrl.material || 'metal', ctrl.targetId || null);
              }
              if (!simUiState.running) runSingleSimulationScan(true, false);
              renderPlantVisualScene();
            });
            barEl.appendChild(btn);
          } else if (cType === 'action') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn plant-ctrl-action';
            btn.style.cssText = `padding:4px 10px; font-size:11px; font-weight:700; border:1px solid ${tone.border}; background:${tone.bg}; color:${tone.fg}; border-radius:6px; cursor:pointer;`;
            btn.textContent = cLabel;
            btn.addEventListener('click', () => {
              if (!simEngine) return;
              applyPlantWritesList(ctrl.writes);
              if (ctrl.spawn && simEngine.plantFlow && typeof simEngine.spawnFlowItem === 'function') {
                simEngine.spawnFlowItem(ctrl.spawn);
              }
              if (!simUiState.running) runSingleSimulationScan(true, false);
              renderPlantVisualScene();
            });
            barEl.appendChild(btn);
          } else if (cType === 'estop') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn plant-ctrl-btn';
            btn.dataset.ctrlIdx = String(cIdx);
            btn.dataset.ctrlType = 'estop';
            btn.dataset.dev = ctrl.dev || '';
            btn.style.cssText = 'padding:4px 10px; font-size:11px; font-weight:800; border-radius:6px; cursor:pointer;';
            btn.textContent = `🛑 ${cLabel}${ctrl.dev ? ` (${ctrl.dev})` : ''}`;
            btn.addEventListener('click', () => {
              if (!simEngine || !ctrl.dev) return;
              simEngine.setBit(ctrl.dev, !simEngine.getBit(ctrl.dev));
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else renderPlantOperatorBar();
            });
            barEl.appendChild(btn);
          } else if (cType === 'indicator' || cType === 'numeric_display') {
            const pill = document.createElement('span');
            pill.className = 'plant-ctrl-ind';
            pill.dataset.ctrlIdx = String(cIdx);
            pill.style.cssText = 'padding:3px 8px; font-size:11px; font-family:Consolas,monospace; border-radius:999px; border:1px solid #334155; background:#0b1120; color:#cbd5e1;';
            pill.textContent = cLabel;
            barEl.appendChild(pill);
          } else if (cType === 'stack_light') {
            const pill = document.createElement('span');
            pill.className = 'plant-ctrl-stack';
            pill.dataset.ctrlIdx = String(cIdx);
            pill.style.cssText = 'padding:3px 8px; font-size:11px; font-family:Consolas,monospace; border-radius:999px; border:1px solid #334155; background:#0b1120; color:#cbd5e1;';
            pill.textContent = `${cLabel}`;
            barEl.appendChild(pill);
          } else if (cType === 'clear_items' || cType === 'reset_plant') {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-ghost plant-ctrl-clear';
            btn.style.cssText = 'padding:4px 9px; font-size:11px; color:#f87171; border:1px solid #334155; border-radius:6px; cursor:pointer;';
            btn.textContent = cLabel;
            btn.addEventListener('click', () => {
              if (!simEngine) return;
              if (cType === 'clear_items') {
                if (typeof simEngine.clearFlowItems === 'function') simEngine.clearFlowItems();
                if (simEngine.plantProcess && typeof simEngine.clearWorkpieces === 'function') simEngine.clearWorkpieces();
              } else {
                simEngine.resetPlantState();
              }
              renderPlantVisualScene();
              if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
            });
            barEl.appendChild(btn);
          }
        });

        const hasClearCtrl = controls.some(c => c && String(c.type || '').toLowerCase() === 'clear_items');
        if (simEngine.plantFlow && !hasClearCtrl) {
          const clrBtn = document.createElement('button');
          clrBtn.type = 'button';
          clrBtn.className = 'btn btn-ghost plant-ctrl-clear-fallback';
          clrBtn.style.cssText = 'padding:4px 9px; font-size:11px; color:#f87171; border:1px solid #334155; border-radius:6px; cursor:pointer;';
          clrBtn.textContent = '♻️ 물체 비우기';
          clrBtn.addEventListener('click', () => {
            if (!simEngine) return;
            if (typeof simEngine.clearFlowItems === 'function') simEngine.clearFlowItems();
            if (simEngine.plantProcess && typeof simEngine.clearWorkpieces === 'function') simEngine.clearWorkpieces();
            renderPlantVisualScene();
            renderPlantTab();
            if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
          });
          barEl.appendChild(clrBtn);
        }

        if (manualInputs.length > 0) {
          const toggleManualBtn = document.createElement('button');
          toggleManualBtn.type = 'button';
          toggleManualBtn.className = 'btn btn-ghost';
          toggleManualBtn.style.cssText = 'padding:3px 8px; font-size:10.5px; color:#94a3b8; border:1px dashed #334155; border-radius:6px; margin-left:auto;';
          toggleManualBtn.textContent = manualOpen ? `▲ 수동 X 숨기기` : `🔧 수동 X (${manualInputs.length})`;
          toggleManualBtn.addEventListener('click', () => {
            barEl.dataset.manualOpen = manualOpen ? '0' : '1';
            renderPlantOperatorBar();
          });
          barEl.appendChild(toggleManualBtn);
        }
      } else {
        barEl.innerHTML = `<span style="color:#94a3b8; font-weight:700;">🎛️ 조작 스위치(수동 X):</span>`;
      }

      if (responders.length > 0) {
        const respRow = document.createElement('div');
        respRow.style.cssText = 'width:100%; display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin-top:4px; padding-top:4px; border-top:1px dashed #1e293b;';
        const rTitle = document.createElement('span');
        rTitle.style.cssText = 'font-size:10.5px; font-weight:700; color:#34d399;';
        rTitle.textContent = '🔌 가상 외부응답 (통신·센서 자동모의):';
        respRow.appendChild(rTitle);
        responders.forEach((resp, rIdx) => {
          const rb = document.createElement('button');
          rb.type = 'button';
          rb.className = 'btn plant-resp-btn';
          rb.dataset.respIdx = String(rIdx);
          rb.dataset.respId = resp.id || `resp_${rIdx}`;
          rb.style.cssText = 'padding:2px 7px; font-size:10px; font-family:Consolas,monospace; border-radius:999px; border:1px solid #334155; cursor:pointer;';
          rb.title = `조건: ${resp.when || '-'} (${resp.mode || 'rising'}, ${resp.delayMs ?? 0}ms) — 클릭하여 자동 응답 ON/OFF`;
          rb.addEventListener('click', () => {
            resp.enabled = resp.enabled === false;
            renderPlantOperatorBar();
            const h2 = host();
            if (h2.persistProject) h2.persistProject();
          });
          respRow.appendChild(rb);
        });
        barEl.appendChild(respRow);
      }

      if (!hasControls || manualOpen) {
        if (manualInputs.length === 0 && !hasControls) {
          const empty = document.createElement('span');
          empty.style.color = '#64748b';
          empty.textContent = '표시할 수동 X 스위치가 없습니다.';
          barEl.appendChild(empty);
        } else {
          for (const dev of manualInputs) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-outline plant-op-btn';
            btn.dataset.dev = dev;
            btn.style.cssText = 'padding:3px 9px; font-size:11px; font-family:Consolas,monospace;';
            const cmt = getSimDeviceComment(dev);
            btn.textContent = cmt ? `${dev} (${cmt})` : dev;
            btn.addEventListener('click', () => {
              if (!simEngine) return;
              simEngine.setBit(dev, !simEngine.getBit(dev));
              if (!simUiState.running) runSingleSimulationScan(true, false);
              else renderPlantOperatorBar();
            });
            barEl.appendChild(btn);
          }
        }
      }
    }

    // Live state refresh for custom controls, responders & raw switches
    for (const rb of barEl.querySelectorAll('.plant-resp-btn')) {
      const idx = Number(rb.dataset.respIdx);
      const resp = responders[idx];
      if (!resp) continue;
      const enabled = resp.enabled !== false;
      const rid = rb.dataset.respId;
      const fires = Number(simEngine.plantState?.responders?.[rid]?.fireCount || 0);
      rb.style.borderColor = enabled ? '#10b981' : '#475569';
      rb.style.background = enabled ? 'rgba(16, 185, 129, 0.16)' : '#0f172a';
      rb.style.color = enabled ? '#6ee7b7' : '#64748b';
      rb.textContent = `${enabled ? '🟢' : '⏸'} ${resp.name || rid}${fires > 0 ? ` (${fires}회)` : ''}`;
    }
    for (const btn of barEl.querySelectorAll('.plant-ctrl-btn')) {
      const dev = btn.dataset.dev;
      const isOn = dev ? simEngine.getBit(dev) : false;
      const ctrl = controls[Number(btn.dataset.ctrlIdx)];
      if (btn.dataset.ctrlType === 'toggle') {
        btn.style.borderColor = isOn ? '#10b981' : '#334155';
        btn.style.background = isOn ? 'rgba(16, 185, 129, 0.25)' : '#162032';
        btn.style.color = isOn ? '#6ee7b7' : '#cbd5e1';
        btn.textContent = `${isOn ? '🟢' : '⚪'} ${ctrl?.label || dev}${dev ? ` (${dev})` : ''}`;
      } else if (btn.dataset.ctrlType === 'estop') {
        btn.style.borderColor = isOn ? '#10b981' : '#ef4444';
        btn.style.background = isOn ? 'rgba(16, 185, 129, 0.16)' : 'rgba(239, 68, 68, 0.28)';
        btn.style.color = isOn ? '#6ee7b7' : '#fca5a5';
        btn.textContent = `${isOn ? '🟢 정상' : '🛑 비상정지'} · ${ctrl?.label || 'E-Stop'}${dev ? ` (${dev})` : ''}`;
      } else if (isOn) {
        btn.style.boxShadow = '0 0 0 2px rgba(56, 189, 248, 0.65)';
      } else {
        btn.style.boxShadow = 'none';
      }
    }
    for (const ob of barEl.querySelectorAll('.plant-ctrl-opt')) {
      const ctrl = controls[Number(ob.dataset.ctrlIdx)];
      const opt = ctrl?.options?.[Number(ob.dataset.optIdx)];
      if (!ctrl || !opt) continue;
      const active = (ctrl.dev && isWordDevName(ctrl.dev))
        ? readSimDevNumeric(ctrl.dev) === Number(opt.val ?? Number(ob.dataset.optIdx))
        : (opt.dev ? simEngine.getBit(opt.dev) : false);
      ob.style.borderColor = active ? '#38bdf8' : '#334155';
      ob.style.background = active ? 'rgba(56, 189, 248, 0.24)' : '#1e293b';
      ob.style.color = active ? '#f8fafc' : '#94a3b8';
    }
    for (const inp of barEl.querySelectorAll('.plant-ctrl-num')) {
      if (document.activeElement !== inp && inp.dataset.dev) {
        inp.value = String(readSimDevNumeric(inp.dataset.dev));
      }
    }
    for (const pill of barEl.querySelectorAll('.plant-ctrl-ind')) {
      const ctrl = controls[Number(pill.dataset.ctrlIdx)];
      if (!ctrl) continue;
      if (ctrl.dev && isWordDevName(ctrl.dev)) {
        const val = readSimDevNumeric(ctrl.dev);
        pill.textContent = `${ctrl.label || ctrl.dev}: ${val}${ctrl.unit ? ' ' + ctrl.unit : ''}`;
        pill.style.color = '#7dd3fc';
      } else if (ctrl.dev) {
        const on = simEngine.getBit(ctrl.dev);
        pill.textContent = `${on ? '🟢' : '⚫'} ${ctrl.label || ctrl.dev}`;
        pill.style.borderColor = on ? '#10b981' : '#334155';
        pill.style.color = on ? '#34d399' : '#64748b';
      }
    }
    for (const pill of barEl.querySelectorAll('.plant-ctrl-stack')) {
      const ctrl = controls[Number(pill.dataset.ctrlIdx)];
      if (!ctrl) continue;
      const rOn = ctrl.redDev ? simEngine.getBit(ctrl.redDev) : false;
      const yOn = ctrl.yellowDev ? simEngine.getBit(ctrl.yellowDev) : false;
      const gOn = ctrl.greenDev ? simEngine.getBit(ctrl.greenDev) : false;
      const sOn = ctrl.sirenDev ? simEngine.getBit(ctrl.sirenDev) : false;
      pill.textContent = `${ctrl.label || '표시등'}: ${rOn ? '🔴' : '⚫'}${yOn ? '🟡' : '⚫'}${gOn ? '🟢' : '⚫'}${ctrl.sirenDev ? (sOn ? ' 🔊' : ' 🔇') : ''}`;
      pill.style.borderColor = rOn ? '#ef4444' : (yOn ? '#f59e0b' : (gOn ? '#10b981' : '#334155'));
    }

    let faultBanner = barEl.querySelector('#sim-plant-fault-banner');
    const activeFaults = Array.isArray(simEngine.plantFaults) ? simEngine.plantFaults : [];
    if (activeFaults.length > 0) {
      if (!faultBanner) {
        faultBanner = document.createElement('div');
        faultBanner.id = 'sim-plant-fault-banner';
        faultBanner.style.cssText = 'width:100%; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-top:4px; padding:6px 10px; border-radius:6px; border:1px solid #ef4444; background:rgba(239,68,68,0.16); color:#fecaca; font-size:11px;';
        barEl.appendChild(faultBanner);
      }
      const fSig = activeFaults.slice(0, 3).map(f => `${f.tick}:${f.code}:${f.componentId}`).join('|') + ':' + activeFaults.length;
      if (faultBanner.dataset.fSig !== fSig) {
        faultBanner.dataset.fSig = fSig;
        faultBanner.innerHTML = '';
        const textWrap = document.createElement('div');
        textWrap.style.cssText = 'display:flex; flex-direction:column; gap:2px;';
        for (const f of activeFaults.slice(0, 3)) {
          const line = document.createElement('span');
          line.textContent = `🚨 [${f.code}] ${f.componentId} (T${f.tick}, ${f.elapsedMs}ms): ${f.message}`;
          textWrap.appendChild(line);
        }
        faultBanner.appendChild(textWrap);
        const clrFaultBtn = document.createElement('button');
        clrFaultBtn.type = 'button';
        clrFaultBtn.className = 'btn btn-ghost';
        clrFaultBtn.style.cssText = 'padding:3px 8px; font-size:10.5px; color:#fecaca; border:1px solid #ef4444; border-radius:5px; cursor:pointer;';
        clrFaultBtn.textContent = '🧹 Fault 해제';
        clrFaultBtn.addEventListener('click', () => {
          if (simEngine && typeof simEngine.clearFaults === 'function') simEngine.clearFaults();
          renderPlantOperatorBar();
          renderPlantVisualScene();
        });
        faultBanner.appendChild(clrFaultBtn);
      }
    } else if (faultBanner) {
      faultBanner.remove();
    }
    for (const btn of barEl.querySelectorAll('.plant-op-btn')) {
      const dev = btn.dataset.dev;
      const isOn = simEngine.getBit(dev);
      btn.style.borderColor = isOn ? '#10b981' : '#334155';
      btn.style.background = isOn ? 'rgba(16, 185, 129, 0.22)' : '#162032';
      btn.style.color = isOn ? '#6ee7b7' : '#cbd5e1';
    }

    // Precision Inspection Verdict Override & Branch/Pusher Inspector strip (kept outside opKey cache so edits stay live)
    let extraBar = barEl.querySelector('#sim-plant-precision-strip');
    const flowTracks = Array.isArray(simEngine.plantFlow?.tracks) ? simEngine.plantFlow.tracks : [];
    const branchEntries = [];
    for (const tr of flowTracks) {
      if (!tr || !tr.id) continue;
      (Array.isArray(tr.branches) ? tr.branches : []).forEach((br, bi) => {
        if (!br) return;
        const bKey = br.id || `${tr.id}_br_${bi}`;
        branchEntries.push({ tr, br, bi, bKey });
      });
    }
    const hasStations = flowTracks.some(tr => Array.isArray(tr.stations) && tr.stations.length > 0)
      || responders.some(r => r && /프로브|검사|테스터|probe|tester/i.test(`${r.id || ''} ${r.name || ''}`) && !/클리어|clear|clr/i.test(`${r.id || ''} ${r.name || ''}`));
    const showPrecision = simEngine.plantFlow && (hasStations || branchEntries.length > 0);
    if (showPrecision) {
      const curOverride = simEngine.getPlantVerdictOverride ? simEngine.getPlantVerdictOverride() : 'auto';
      if (!simUiState.selectedBranchKey && branchEntries.length > 0) {
        simUiState.selectedBranchKey = branchEntries[0].bKey;
      }
      const pSig = `${hasStations ? 1 : 0}:${curOverride}:${branchEntries.map(e => `${e.bKey}@${e.br.at ?? 1}`).join(',')}:${simUiState.selectedBranchKey || ''}:${simUiState.branchInspectorOpen ? 1 : 0}`;
      if (!extraBar) {
        extraBar = document.createElement('div');
        extraBar.id = 'sim-plant-precision-strip';
        extraBar.style.cssText = 'width:100%; display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:4px; padding-top:5px; border-top:1px dashed #1e293b;';
        barEl.appendChild(extraBar);
      }
      if (extraBar.dataset.pSig !== pSig) {
        extraBar.dataset.pSig = pSig;
        extraBar.innerHTML = '';

        if (hasStations) {
          const vLabel = document.createElement('span');
          vLabel.style.cssText = 'font-size:10.5px; font-weight:700; color:#fbbf24;';
          vLabel.textContent = '🔬 검사 판정 주입:';
          extraBar.appendChild(vLabel);

          const vModes = [
            { id: 'auto', txt: '자동', col: '#38bdf8' },
            { id: 'PASS', txt: 'PASS (1)', col: '#22c55e' },
            { id: 'RETEST', txt: 'RETEST (2)', col: '#f59e0b' },
            { id: 'NG_DV', txt: 'NG-ΔV (3)', col: '#ef4444' },
            { id: 'NG_IR', txt: 'NG-IR (4)', col: '#f87171' },
            { id: 'NG_TEMP', txt: 'NG-TEMP (5)', col: '#fb923c' }
          ];
          for (const vm of vModes) {
            const vb = document.createElement('button');
            vb.type = 'button';
            vb.className = 'btn plant-verdict-btn';
            const active = curOverride === vm.id;
            vb.style.cssText = `padding:2px 8px; font-size:10.5px; font-weight:700; border-radius:999px; border:1px solid ${active ? vm.col : '#334155'}; background:${active ? 'rgba(15,23,42,0.95)' : '#0f172a'}; color:${active ? vm.col : '#94a3b8'}; box-shadow:${active ? `0 0 0 1px ${vm.col}` : 'none'}; cursor:pointer;`;
            vb.textContent = vm.txt;
            vb.addEventListener('click', () => {
              if (simEngine.setPlantVerdictOverride) simEngine.setPlantVerdictOverride(vm.id);
              renderPlantOperatorBar();
              renderPlantVisualScene();
            });
            extraBar.appendChild(vb);
          }
        }

        if (branchEntries.length > 0) {
          const togBtn = document.createElement('button');
          togBtn.type = 'button';
          togBtn.className = 'btn btn-ghost';
          togBtn.style.cssText = 'padding:2px 8px; font-size:10.5px; color:#7dd3fc; border:1px dashed #334155; border-radius:6px; margin-left:auto; cursor:pointer;';
          togBtn.textContent = simUiState.branchInspectorOpen ? '▲ 분기·푸셔 설정 닫기' : `⚙️ 분기·푸셔 상세 (${branchEntries.length})`;
          togBtn.addEventListener('click', () => {
            simUiState.branchInspectorOpen = !simUiState.branchInspectorOpen;
            renderPlantOperatorBar();
          });
          extraBar.appendChild(togBtn);

          if (simUiState.branchInspectorOpen) {
            const selEntry = branchEntries.find(e => e.bKey === simUiState.selectedBranchKey) || branchEntries[0];
            const br = selEntry.br;
            const tr = selEntry.tr;
            const kindNow = inferBranchKindUi(tr, br);
            const panel = document.createElement('div');
            panel.style.cssText = 'width:100%; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:6px 8px; margin-top:2px; border-radius:6px; background:#090f1d; border:1px solid #334155; font-size:10.5px; color:#cbd5e1;';

            const sel = document.createElement('select');
            sel.style.cssText = 'padding:2px 6px; font-size:10.5px; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:4px;';
            for (const e of branchEntries) {
              const opt = document.createElement('option');
              opt.value = e.bKey;
              opt.textContent = `${e.tr.name || e.tr.id} → ${e.br.label || e.br.to || e.br.sink || e.bKey}`;
              if (e.bKey === selEntry.bKey) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', () => {
              simUiState.selectedBranchKey = sel.value;
              renderPlantOperatorBar();
              renderPlantVisualScene();
            });
            panel.appendChild(sel);

            const mkSelect = (labelTxt, valNow, items, onChg) => {
              const wrap = document.createElement('label');
              wrap.style.cssText = 'display:inline-flex; align-items:center; gap:4px;';
              wrap.innerHTML = `<span style="color:#94a3b8;">${labelTxt}:</span>`;
              const s = document.createElement('select');
              s.style.cssText = 'padding:2px 5px; font-size:10.5px; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:4px;';
              for (const it of items) {
                const o = document.createElement('option');
                o.value = it.v; o.textContent = it.l;
                if (String(it.v) === String(valNow)) o.selected = true;
                s.appendChild(o);
              }
              s.addEventListener('change', () => onChg(s.value));
              wrap.appendChild(s);
              return wrap;
            };
            const applyBranchMutation = () => {
              renderPlantOperatorBar();
              renderPlantVisualScene();
              if (host().persistProject) host().persistProject();
            };

            panel.appendChild(mkSelect('방식', kindNow, [
              { v: 'popup', l: '팝업 휠' },
              { v: 'pusher', l: '공압 푸셔' },
              { v: 'pivot', l: '피벗 암' }
            ], (v) => { br.kind = v; applyBranchMutation(); }));

            panel.appendChild(mkSelect('측면', br.side || 'auto', [
              { v: 'auto', l: '자동(반대측)' },
              { v: 'left', l: '좌측(-N)' },
              { v: 'right', l: '우측(+N)' }
            ], (v) => { if (v === 'auto') delete br.side; else br.side = v; applyBranchMutation(); }));

            const atWrap = document.createElement('label');
            atWrap.style.cssText = 'display:inline-flex; align-items:center; gap:4px;';
            atWrap.innerHTML = `<span style="color:#94a3b8;">위치(at):</span>`;
            const atInp = document.createElement('input');
            atInp.type = 'number'; atInp.min = '0.05'; atInp.max = '0.98'; atInp.step = '0.05';
            atInp.value = String(Number(br.at ?? 0.5).toFixed(2));
            atInp.style.cssText = 'width:52px; padding:2px 4px; font-size:10.5px; font-family:Consolas,monospace; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:4px;';
            atInp.addEventListener('change', () => {
              br.at = Math.max(0.05, Math.min(0.98, Number(atInp.value) || 0.5));
              applyBranchMutation();
            });
            atWrap.appendChild(atInp);
            panel.appendChild(atWrap);

            const stWrap = document.createElement('label');
            stWrap.style.cssText = 'display:inline-flex; align-items:center; gap:4px;';
            stWrap.innerHTML = `<span style="color:#94a3b8;">스트로크(ms):</span>`;
            const stInp = document.createElement('input');
            stInp.type = 'number'; stInp.min = '80'; stInp.max = '2000'; stInp.step = '20';
            stInp.value = String(Number(br.strokeMs ?? 320));
            stInp.style.cssText = 'width:56px; padding:2px 4px; font-size:10.5px; font-family:Consolas,monospace; background:#0f172a; color:#f8fafc; border:1px solid #475569; border-radius:4px;';
            stInp.addEventListener('change', () => {
              br.strokeMs = Math.max(80, Math.min(2000, Number(stInp.value) || 320));
              applyBranchMutation();
            });
            stWrap.appendChild(stInp);
            panel.appendChild(stWrap);

            const strictLbl = document.createElement('label');
            strictLbl.style.cssText = 'display:inline-flex; align-items:center; gap:4px; cursor:pointer; color:#fde68a;';
            const strictChk = document.createElement('input');
            strictChk.type = 'checkbox';
            strictChk.checked = Boolean(br.strictTiming);
            strictChk.addEventListener('change', () => {
              br.strictTiming = strictChk.checked;
              applyBranchMutation();
            });
            strictLbl.appendChild(strictChk);
            strictLbl.appendChild(document.createTextNode('엄격 타이밍 (MISS/JAM 검증)'));
            panel.appendChild(strictLbl);

            const plcBoundaryLbl = document.createElement('label');
            plcBoundaryLbl.style.cssText = 'display:inline-flex; align-items:center; gap:4px; cursor:pointer; color:#fca5a5;';
            plcBoundaryLbl.title = '기구·PLC 제어 경계: OFF 시 소터에서 대기(STALL), 2+ 출력 시 충돌(CONFLICT)';
            const plcBoundaryChk = document.createElement('input');
            plcBoundaryChk.type = 'checkbox';
            plcBoundaryChk.checked = Boolean(br.strictPlcControl);
            plcBoundaryChk.addEventListener('change', () => {
              br.strictPlcControl = plcBoundaryChk.checked;
              applyBranchMutation();
            });
            plcBoundaryLbl.appendChild(plcBoundaryChk);
            plcBoundaryLbl.appendChild(document.createTextNode('엄격 PLC 제어 (미출력 STALL / 충돌 CONFLICT)'));
            panel.appendChild(plcBoundaryLbl);

            extraBar.appendChild(panel);
          }
        }
      }
    } else if (extraBar) {
      extraBar.remove();
    }
  }

  function isWordDevName(dev) {
    return /^(?:%?(?:IW|QW|MW)\d+|(?:SD|SW|ZR|FD|[DWRZT]|TN|CN)[0-9A-F]*)$/i.test(String(dev || '').trim());
  }

  function readSimDevBool(dev) {
    if (!simEngine || !dev) return false;
    const d = String(dev).trim();
    if (!d) return false;
    return isWordDevName(d) ? Number(simEngine.getWord(d)) !== 0 : Boolean(simEngine.getBit(d));
  }

  function readSimDevNumeric(dev) {
    if (!simEngine || !dev) return 0;
    const d = String(dev).trim();
    if (!d) return 0;
    return isWordDevName(d) ? Number(simEngine.getWord(d) || 0) : (simEngine.getBit(d) ? 1 : 0);
  }

  function readRuleStateNum(spec, ruleById) {
    if (!spec || !spec.ruleId || !ruleById || !ruleById.has(spec.ruleId)) return null;
    const r = ruleById.get(spec.ruleId);
    if (spec.stateVar && r._state && Object.prototype.hasOwnProperty.call(r._state, spec.stateVar)) {
      const val = Number(r._state[spec.stateVar]) || 0;
      const vDef = (r.vars && typeof r.vars[spec.stateVar] === 'object') ? r.vars[spec.stateVar] : {};
      const min = Number(spec.min ?? vDef.min ?? 0);
      const max = Math.max(min + 1e-6, Number(spec.max ?? vDef.max ?? 100));
      return { val, min, max, ratio: Math.max(0, Math.min(1, (val - min) / (max - min))) };
    }
    return null;
  }

  function getWidgetRatio(w, ruleById) {
    const stInfo = readRuleStateNum(w, ruleById);
    if (stInfo) return stInfo.ratio;
    if (w.ruleId && ruleById.has(w.ruleId)) {
      const r = ruleById.get(w.ruleId);
      const pos = Number(r.position) || 0;
      return Math.max(0, Math.min(1, pos));
    }
    const valDev = w.valueDev || w.dev;
    if (valDev && isWordDevName(valDev)) {
      const min = Number(w.min ?? 0);
      const max = Math.max(min + 1, Number(w.max ?? 100));
      const v = readSimDevNumeric(valDev);
      return Math.max(0, Math.min(1, (v - min) / (max - min)));
    }
    const bitDev = w.activeDev || w.openDev || w.triggerDev || w.onSensorDev || w.dev;
    return readSimDevBool(bitDev) ? 1 : 0;
  }

  function renderWorkpieceSvg(x, y, wp, label = '') {
    const isMetal = wp.material === 'metal';
    const fill = isMetal ? '#94a3b8' : '#f59e0b';
    const stroke = isMetal ? '#e2e8f0' : '#fef08a';
    let out = `<g>`;
    out += `<rect x="${x - 13}" y="${y - 10}" width="26" height="20" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>`;
    if (wp.processed) {
      out += `<circle cx="${x}" cy="${y}" r="4.5" fill="#0f172a" stroke="#34d399" stroke-width="1.5"/>`;
    } else if (wp.processMs > 0) {
      out += `<circle cx="${x}" cy="${y}" r="3.5" fill="none" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="3,2"/>`;
    }
    out += `<text x="${x}" y="${y - 13}" font-family="Consolas,monospace" font-size="8.5" font-weight="700" fill="${isMetal ? '#e2e8f0' : '#fcd34d'}" text-anchor="middle">${esc(label || (isMetal ? '금속' : '비금'))}</text>`;
    out += `</g>`;
    return out;
  }

  function renderDeclarativeWidgetSvg(w, ctx) {
    if (!w || !w.type) return '';
    const { ruleById, proc, state } = ctx;
    const type = String(w.type).toLowerCase();
    const x = Number(w.x ?? 20);
    const y = Number(w.y ?? 30);
    const width = Math.max(12, Number(w.w ?? 100));
    const height = Math.max(12, Number(w.h ?? 80));
    const label = w.label || '';
    const active = readSimDevBool(w.activeDev || w.openDev || w.triggerDev || w.dev);
    const ratio = getWidgetRatio(w, ruleById);

    switch (type) {
      case 'frame':
      case 'zone': {
        return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="7" fill="${esc(w.fill || '#0f172a')}" stroke="${esc(w.color || '#334155')}" stroke-width="1.4" stroke-dasharray="${w.dashed ? '4,3' : 'none'}"/>`
          + (label ? `<text x="${x + 10}" y="${y + 16}" font-family="'Malgun Gothic',sans-serif" font-size="10.5" font-weight="700" fill="#94a3b8">${esc(label)}</text>` : '');
      }
      case 'pipe': {
        const x1 = Number(w.x1 ?? x), y1 = Number(w.y1 ?? y), x2 = Number(w.x2 ?? (x + width)), y2 = Number(w.y2 ?? y);
        const col = active ? (w.color || '#38bdf8') : '#475569';
        let out = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#1e293b" stroke-width="8" stroke-linecap="round"/>`;
        out += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${esc(col)}" stroke-width="4" stroke-linecap="round" ${active ? 'stroke-dasharray="7,5"' : ''}/>`;
        if (label) out += `<text x="${(x1 + x2) / 2}" y="${Math.min(y1, y2) - 6}" font-family="Consolas,monospace" font-size="9" fill="#94a3b8" text-anchor="middle">${esc(label)}</text>`;
        return out;
      }
      case 'tank': {
        const stInfo = readRuleStateNum(w, ruleById);
        const valDev = w.valueDev || (w.ruleId && ruleById.get(w.ruleId)?.wordDev) || w.dev;
        const valNum = stInfo ? Math.round(stInfo.val * 10) / 10 : (valDev ? readSimDevNumeric(valDev) : Math.round(ratio * Number(w.max ?? 100)));
        const unit = w.unit ?? '%';
        const fillCol = w.color || '#0ea5e9';
        const innerH = Math.max(8, height - 16);
        const liquidH = Math.round(innerH * ratio);
        const ly = y + height - 8 - liquidH;
        let out = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="8" fill="#0b1120" stroke="#64748b" stroke-width="2"/>`;
        if (liquidH > 0) {
          out += `<rect x="${x + 4}" y="${ly}" width="${width - 8}" height="${liquidH}" rx="4" fill="${esc(fillCol)}" fill-opacity="0.72"/>`;
        }
        out += `<text x="${x + width / 2}" y="${y - 6}" font-family="'Malgun Gothic',sans-serif" font-size="10.5" font-weight="700" fill="#cbd5e1" text-anchor="middle">${esc(label || valDev || '탱크')}</text>`;
        out += `<text x="${x + width / 2}" y="${y + height / 2 + 4}" font-family="Consolas,monospace" font-size="12" font-weight="800" fill="#f8fafc" text-anchor="middle">${valNum}${esc(unit)}</text>`;
        if (valDev) out += `<text x="${x + width / 2}" y="${y + height + 12}" font-family="Consolas,monospace" font-size="9" fill="#94a3b8" text-anchor="middle">${esc(valDev)} (${Math.round(ratio * 100)}%)</text>`;
        return out;
      }
      case 'heater': {
        const col = active ? (w.color || '#ef4444') : '#475569';
        const valDev = w.valueDev;
        const vTxt = valDev ? `${readSimDevNumeric(valDev)}${w.unit || '℃'}` : (active ? 'ON' : 'OFF');
        let out = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" fill="#0f172a" stroke="${esc(col)}" stroke-width="${active ? 2 : 1.3}"/>`;
        const coils = 4;
        const step = (width - 16) / coils;
        let d = `M ${x + 8} ${y + height / 2}`;
        for (let i = 0; i < coils; i++) {
          const sx = x + 8 + i * step;
          d += ` L ${sx + step * 0.25} ${y + 10} L ${sx + step * 0.75} ${y + height - 10} L ${sx + step} ${y + height / 2}`;
        }
        out += `<path d="${d}" fill="none" stroke="${esc(col)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
        out += `<text x="${x + width / 2}" y="${y + height + 12}" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${active ? '#fca5a5' : '#94a3b8'}" text-anchor="middle">${esc(label || w.dev || '히터')}: ${esc(vTxt)}</text>`;
        return out;
      }
      case 'valve': {
        const col = active ? (w.color || '#10b981') : '#64748b';
        const cx = x + width / 2, cy = y + height / 2;
        const r = Math.min(width, height) * 0.42;
        let out = `<polygon points="${cx - r},${cy - r} ${cx},${cy} ${cx - r},${cy + r}" fill="${esc(col)}" fill-opacity="0.85" stroke="#cbd5e1" stroke-width="1"/>`;
        out += `<polygon points="${cx + r},${cy - r} ${cx},${cy} ${cx + r},${cy + r}" fill="${esc(col)}" fill-opacity="0.85" stroke="#cbd5e1" stroke-width="1"/>`;
        out += `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - r - 6}" stroke="#cbd5e1" stroke-width="2"/>`;
        out += `<rect x="${cx - 8}" y="${cy - r - 11}" width="16" height="6" rx="2" fill="${active ? '#34d399' : '#475569'}"/>`;
        out += `<text x="${cx}" y="${cy + r + 13}" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${active ? '#34d399' : '#94a3b8'}" text-anchor="middle">${esc(label || w.dev || '밸브')} (${active ? 'OPEN' : 'CLS'})</text>`;
        return out;
      }
      case 'pump':
      case 'motor':
      case 'fan':
      case 'drill': {
        const r = Math.min(width, height) / 2;
        const cx = x + r, cy = y + r;
        const angle = active ? ((simEngine.scanCount * 35) % 360) : 0;
        const col = active ? (w.color || '#38bdf8') : '#475569';
        let out = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#0f172a" stroke="${esc(col)}" stroke-width="2.2"/>`;
        out += `<g transform="rotate(${angle} ${cx} ${cy})">`;
        out += `<line x1="${cx - r + 5}" y1="${cy}" x2="${cx + r - 5}" y2="${cy}" stroke="${esc(col)}" stroke-width="3" stroke-linecap="round"/>`;
        out += `<line x1="${cx}" y1="${cy - r + 5}" x2="${cx}" y2="${cy + r - 5}" stroke="${esc(col)}" stroke-width="3" stroke-linecap="round"/>`;
        out += `</g>`;
        out += `<circle cx="${cx}" cy="${cy}" r="4" fill="#f8fafc"/>`;
        out += `<text x="${cx}" y="${cy + r + 13}" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${active ? '#7dd3fc' : '#94a3b8'}" text-anchor="middle">${esc(label || w.dev || type)} (${active ? 'RUN' : 'STOP'})</text>`;
        return out;
      }
      case 'cylinder': {
        const vert = String(w.orientation || 'h').toLowerCase() === 'v';
        let out = '';
        if (vert) {
          const ext = Math.round(ratio * Math.max(20, height - 34));
          out += `<rect x="${x + width / 2 - 14}" y="${y}" width="28" height="22" rx="3" fill="#1e293b" stroke="#64748b"/>`;
          out += `<line x1="${x + width / 2}" y1="${y + 22}" x2="${x + width / 2}" y2="${y + 28 + ext}" stroke="#cbd5e1" stroke-width="5"/>`;
          out += `<rect x="${x + width / 2 - 10}" y="${y + 26 + ext}" width="20" height="8" rx="2" fill="${ratio > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
        } else {
          const ext = Math.round(ratio * Math.max(24, width - 54));
          out += `<rect x="${x}" y="${y + height / 2 - 11}" width="34" height="22" rx="3" fill="#1e293b" stroke="#64748b"/>`;
          out += `<line x1="${x + 34}" y1="${y + height / 2}" x2="${x + 42 + ext}" y2="${y + height / 2}" stroke="#cbd5e1" stroke-width="5"/>`;
          out += `<rect x="${x + 40 + ext}" y="${y + height / 2 - 9}" width="9" height="18" rx="2" fill="${ratio > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
        }
        if (label) out += `<text x="${x + width / 2}" y="${y + height + 10}" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8" text-anchor="middle">${esc(label)} (${Math.round(ratio * 100)}%)</text>`;
        return out;
      }
      case 'elevator':
      case 'gantry': {
        const carH = 26;
        const travel = Math.max(20, height - carH - 12);
        const cy = y + height - 6 - carH - Math.round(ratio * travel);
        let out = `<rect x="${x + width / 2 - 18}" y="${y}" width="36" height="${height}" rx="4" fill="#0b1120" stroke="#475569" stroke-width="1.5"/>`;
        if (Array.isArray(w.floors)) {
          w.floors.forEach((fl, fi) => {
            const fy = y + height - 18 - (w.floors.length > 1 ? (fi / (w.floors.length - 1)) * travel : 0);
            out += `<line x1="${x + width / 2 - 22}" y1="${fy}" x2="${x + width / 2 + 22}" y2="${fy}" stroke="#334155" stroke-dasharray="2,2"/>`;
            out += `<text x="${x + width / 2 + 25}" y="${fy + 3}" font-family="Consolas,monospace" font-size="8.5" fill="#94a3b8">${esc(fl)}</text>`;
          });
        }
        out += `<rect x="${x + width / 2 - 14}" y="${cy}" width="28" height="${carH}" rx="4" fill="${w.color || '#38bdf8'}" fill-opacity="0.85" stroke="#e2e8f0" stroke-width="1.3"/>`;
        out += `<text x="${x + width / 2}" y="${y - 6}" font-family="'Malgun Gothic',sans-serif" font-size="10" font-weight="700" fill="#cbd5e1" text-anchor="middle">${esc(label || w.valueDev || '리프트')}</text>`;
        return out;
      }
      case 'gate': {
        const px = x + 10, py = y + height - 14;
        const armLen = Math.max(30, width - 20);
        const angle = active || ratio > 0.5 ? -75 : 0;
        let out = `<rect x="${px - 8}" y="${py - 12}" width="16" height="22" rx="3" fill="#334155" stroke="#64748b"/>`;
        out += `<g transform="rotate(${angle} ${px} ${py})"><rect x="${px}" y="${py - 4}" width="${armLen}" height="8" rx="3" fill="${active ? '#34d399' : '#f59e0b'}" stroke="#f8fafc" stroke-width="0.8"/></g>`;
        out += `<text x="${x + width / 2}" y="${py + 22}" font-family="Consolas,monospace" font-size="9.5" fill="#cbd5e1" text-anchor="middle">${esc(label || w.dev || '게이트')} (${active || ratio > 0.5 ? 'OPEN' : 'CLOSE'})</text>`;
        return out;
      }
      case 'conveyor': {
        const motorOn = readSimDevBool(w.motorDev || w.activeDev);
        const beltH = Math.min(28, height);
        const convObj = proc && w.convId ? (proc.conveyors || []).find(c => c.id === w.convId) : null;
        const offset = convObj ? Number(state.beltOffsets?.[convObj.id] || 0) : (motorOn ? ((simEngine.scanCount * 12) % 100) : 0);
        let out = `<rect x="${x}" y="${y}" width="${width}" height="${beltH}" rx="${beltH / 2}" fill="#1e293b" stroke="${motorOn ? '#10b981' : '#475569'}" stroke-width="2"/>`;
        const spacing = 40;
        const shiftPx = ((offset / 100) * width) % spacing;
        for (let px = x + 16 + shiftPx; px < x + width - 12; px += spacing) {
          out += `<polyline points="${px - 4},${y + beltH * 0.25} ${px + 3},${y + beltH * 0.5} ${px - 4},${y + beltH * 0.75}" fill="none" stroke="${motorOn ? '#34d399' : '#475569'}" stroke-width="1.8" stroke-linecap="round"/>`;
        }
        if (convObj) {
          for (const wp of (state.conveyorItems?.[convObj.id] || [])) {
            const wx = x + Math.max(0, Math.min(100, wp.pos)) / 100 * width;
            out += renderWorkpieceSvg(wx, y - 12, wp, `#${wp.id}`);
          }
        }
        out += `<text x="${x + width / 2}" y="${y + beltH + 14}" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8" text-anchor="middle">${esc(label || w.motorDev || '컨베이어')} (${motorOn ? 'RUN' : 'STOP'})</text>`;
        return out;
      }
      case 'sensor':
      case 'switch': {
        const cx = x + 8, cy = y + 8;
        const on = readSimDevBool(w.dev || w.activeDev);
        return `<circle cx="${cx}" cy="${cy}" r="6" fill="${on ? '#34d399' : '#1e293b'}" stroke="${on ? '#a7f3d0' : '#64748b'}" stroke-width="1.6"/>`
          + `<text x="${cx + 12}" y="${cy + 3.5}" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${on ? '#34d399' : '#94a3b8'}">${esc(w.dev || '')} ${esc(label)}</text>`;
      }
      case 'lamp': {
        const cx = x + 12, cy = y + 12;
        const col = w.color || '#10b981';
        let out = active ? `<circle cx="${cx}" cy="${cy}" r="16" fill="${esc(col)}" fill-opacity="0.28"/>` : '';
        out += `<circle cx="${cx}" cy="${cy}" r="10" fill="${active ? esc(col) : '#1e293b'}" stroke="${active ? '#f8fafc' : '#475569'}" stroke-width="1.6"/>`;
        out += `<text x="${cx}" y="${cy + 22}" font-family="Consolas,monospace" font-size="9" font-weight="700" fill="${active ? '#f8fafc' : '#64748b'}" text-anchor="middle">${esc(label || w.dev || '')}</text>`;
        return out;
      }
      case 'gauge':
      case 'bar': {
        const stInfo = readRuleStateNum(w, ruleById);
        const valDev = w.valueDev || w.dev;
        const valNum = stInfo ? Math.round(stInfo.val * 10) / 10 : (valDev ? readSimDevNumeric(valDev) : Math.round(ratio * Number(w.max ?? 100)));
        const unit = w.unit || '';
        const fillCol = w.color || '#38bdf8';
        let out = `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" fill="#0f172a" stroke="#334155"/>`;
        out += `<text x="${x + 8}" y="${y + 15}" font-family="'Malgun Gothic',sans-serif" font-size="9.5" font-weight="700" fill="#cbd5e1">${esc(label || valDev || w.stateVar || '계측')}</text>`;
        out += `<text x="${x + width - 8}" y="${y + 15}" font-family="Consolas,monospace" font-size="10.5" font-weight="800" fill="#7dd3fc" text-anchor="end">${valNum}${esc(unit)}</text>`;
        const barW = Math.max(20, width - 16);
        out += `<rect x="${x + 8}" y="${y + height - 15}" width="${barW}" height="8" rx="4" fill="#1e293b"/>`;
        out += `<rect x="${x + 8}" y="${y + height - 15}" width="${Math.round(barW * ratio)}" height="8" rx="4" fill="${esc(fillCol)}"/>`;
        return out;
      }
      case 'text': {
        const stInfo = readRuleStateNum(w, ruleById);
        const valDev = w.valueDev || w.dev;
        const suffix = stInfo ? ` ${Math.round(stInfo.val * 10) / 10}${w.unit || ''}` : (valDev ? ` ${readSimDevNumeric(valDev)}${w.unit || ''}` : '');
        return `<text x="${x}" y="${y}" font-family="Consolas,monospace" font-size="${Number(w.fontSize || 11)}" font-weight="700" fill="${esc(w.color || '#e2e8f0')}">${esc(label + suffix)}</text>`;
      }
      default:
        return '';
    }
  }

  function sanitizeSvgColor(val, fallback = 'none') {
    const s = String(val ?? '').trim();
    if (!s) return fallback;
    if (/^(?:none|transparent|currentColor|[A-Za-z]+|#[0-9a-fA-F]{3,8}|rgba?\([0-9.,\s]+\))$/.test(s)) {
      return s;
    }
    return fallback;
  }

  function resolveBindRatio(spec, ruleById) {
    if (!spec || typeof spec !== 'object') return 0;
    const stInfo = readRuleStateNum(spec, ruleById);
    if (stInfo) return stInfo.ratio;
    if (spec.ruleId && ruleById.has(spec.ruleId)) {
      return Math.max(0, Math.min(1, Number(ruleById.get(spec.ruleId).position) || 0));
    }
    const dev = spec.dev || spec.valueDev || spec.activeDev;
    if (!dev) return 0;
    if (isWordDevName(dev)) {
      const min = Number(spec.min ?? 0);
      const max = Math.max(min + 1, Number(spec.max ?? 100));
      return Math.max(0, Math.min(1, (readSimDevNumeric(dev) - min) / (max - min)));
    }
    return readSimDevBool(dev) ? 1 : 0;
  }

  function lerpBindVal(spec, ratio, defaultFrom = 0, defaultTo = 100) {
    const from = Number(spec?.from ?? defaultFrom);
    const to = Number(spec?.to ?? defaultTo);
    return from + (to - from) * ratio;
  }

  function renderDeclarativeShapeSvg(node, ctx, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 8) return '';
    const { ruleById } = ctx;
    const tag = String(node.tag || node.type || 'rect').toLowerCase();
    const b = node.bind && typeof node.bind === 'object' ? node.bind : null;

    if (b && b.visibleDev) {
      const rawVis = String(b.visibleDev).trim();
      const invert = rawVis.startsWith('!');
      const dev = invert ? rawVis.slice(1).trim() : rawVis;
      const isOn = readSimDevBool(dev);
      if (invert ? isOn : !isOn) return '';
    }

    const transforms = [];
    if (b?.tx) {
      const dx = lerpBindVal(b.tx, resolveBindRatio(b.tx, ruleById), 0, 100);
      transforms.push(`translate(${dx.toFixed(1)},0)`);
    }
    if (b?.ty) {
      const dy = lerpBindVal(b.ty, resolveBindRatio(b.ty, ruleById), 0, 100);
      transforms.push(`translate(0,${dy.toFixed(1)})`);
    }
    if (b?.rot) {
      const ang = lerpBindVal(b.rot, resolveBindRatio(b.rot, ruleById), 0, 90);
      const cx = Number(b.rot.cx ?? node.cx ?? 0);
      const cy = Number(b.rot.cy ?? node.cy ?? 0);
      transforms.push(`rotate(${ang.toFixed(1)} ${cx} ${cy})`);
    }
    if (b?.scale) {
      const sc = lerpBindVal(b.scale, resolveBindRatio(b.scale, ruleById), 0, 1);
      const axis = String(b.scale.axis || 'both').toLowerCase();
      if (axis === 'x') transforms.push(`scale(${sc.toFixed(3)},1)`);
      else if (axis === 'y') transforms.push(`scale(1,${sc.toFixed(3)})`);
      else transforms.push(`scale(${sc.toFixed(3)})`);
    }
    if (typeof node.transform === 'string' && /^[A-Za-z0-9().,\-\s]+$/.test(node.transform)) {
      transforms.push(node.transform);
    }
    const tfAttr = transforms.length > 0 ? ` transform="${transforms.join(' ')}"` : '';

    let fill = node.fill !== undefined ? sanitizeSvgColor(node.fill, 'none') : '#38bdf8';
    let stroke = node.stroke !== undefined ? sanitizeSvgColor(node.stroke, 'none') : '#94a3b8';
    if (b?.fillDev?.dev) {
      fill = sanitizeSvgColor(readSimDevBool(b.fillDev.dev) ? (b.fillDev.on || '#34d399') : (b.fillDev.off || '#334155'), fill);
    }
    if (b?.strokeDev?.dev) {
      stroke = sanitizeSvgColor(readSimDevBool(b.strokeDev.dev) ? (b.strokeDev.on || '#34d399') : (b.strokeDev.off || '#475569'), stroke);
    }
    const sw = Number.isFinite(Number(node.strokeWidth)) ? Number(node.strokeWidth) : 1.5;
    const op = Number.isFinite(Number(node.opacity)) ? ` opacity="${Math.max(0, Math.min(1, Number(node.opacity)))}"` : '';
    const dash = typeof node.dash === 'string' && /^[0-9.,\s]+$/.test(node.dash) ? ` stroke-dasharray="${node.dash}"` : '';

    if (tag === 'group' || tag === 'g') {
      const kids = Array.isArray(node.children) ? node.children.map(ch => renderDeclarativeShapeSvg(ch, ctx, depth + 1)).join('') : '';
      return `<g${tfAttr}${op}>${kids}</g>`;
    }
    if (tag === 'rect') {
      const x = Number(node.x ?? 0), y = Number(node.y ?? 0), w = Math.max(0, Number(node.w ?? node.width ?? 40)), h = Math.max(0, Number(node.h ?? node.height ?? 30));
      const rx = Number(node.rx ?? 0);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}${op}${tfAttr}/>`;
    }
    if (tag === 'circle') {
      const cx = Number(node.cx ?? 0), cy = Number(node.cy ?? 0), r = Math.max(0, Number(node.r ?? 10));
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}${op}${tfAttr}/>`;
    }
    if (tag === 'ellipse') {
      const cx = Number(node.cx ?? 0), cy = Number(node.cy ?? 0), rx = Math.max(0, Number(node.rx ?? 14)), ry = Math.max(0, Number(node.ry ?? 10));
      return `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${op}${tfAttr}/>`;
    }
    if (tag === 'line') {
      const x1 = Number(node.x1 ?? 0), y1 = Number(node.y1 ?? 0), x2 = Number(node.x2 ?? 40), y2 = Number(node.y2 ?? 40);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke === 'none' ? '#cbd5e1' : stroke}" stroke-width="${sw}" stroke-linecap="round"${dash}${op}${tfAttr}/>`;
    }
    if (tag === 'polyline' || tag === 'polygon') {
      const pts = String(node.points || '').trim();
      if (!/^[0-9eE.,+\-\s]+$/.test(pts)) return '';
      const f = tag === 'polyline' && node.fill === undefined ? 'none' : fill;
      return `<${tag} points="${pts}" fill="${f}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dash}${op}${tfAttr}/>`;
    }
    if (tag === 'path') {
      const d = String(node.d || '').trim();
      if (!/^[0-9eE.,+\-\sMmLlHhVvCcSsQqTtAaZz]+$/.test(d)) return '';
      return `<path d="${d}" fill="${node.fill === undefined ? 'none' : fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dash}${op}${tfAttr}/>`;
    }
    if (tag === 'text') {
      const x = Number(node.x ?? 0), y = Number(node.y ?? 0), fs = Number(node.fontSize ?? 11);
      const anchor = (node.anchor === 'middle' || node.anchor === 'end') ? node.anchor : 'start';
      let txt = String(node.text ?? node.label ?? '');
      if (b?.textDev?.dev) {
        const val = isWordDevName(b.textDev.dev) ? readSimDevNumeric(b.textDev.dev) : (readSimDevBool(b.textDev.dev) ? 'ON' : 'OFF');
        txt = `${b.textDev.prefix || ''}${val}${b.textDev.suffix || ''}`;
      }
      return `<text x="${x}" y="${y}" font-family="Consolas,'Malgun Gothic',sans-serif" font-size="${fs}" font-weight="700" fill="${node.fill === undefined ? '#e2e8f0' : fill}" text-anchor="${anchor}"${op}${tfAttr}>${esc(txt)}</text>`;
    }
    return '';
  }

  function getFlowGeomPoints(tr) {
    if (Array.isArray(tr?.points) && tr.points.length >= 2) {
      return tr.points.map(p => Array.isArray(p)
        ? { x: Number(p[0]) || 0, y: Number(p[1]) || 0 }
        : { x: Number(p?.x) || 0, y: Number(p?.y) || 0 });
    }
    return [
      { x: Number(tr?.x1 ?? 40), y: Number(tr?.y1 ?? 120) },
      { x: Number(tr?.x2 ?? 320), y: Number(tr?.y2 ?? 120) }
    ];
  }

  function sampleFlowTrackUi(pts, u) {
    const segLens = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      segLens.push(len);
      total += len;
    }
    const target = Math.max(0, Math.min(1, Number(u) || 0)) * Math.max(1, total);
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      const sl = segLens[i];
      if (acc + sl >= target || i === segLens.length - 1) {
        const f = sl > 1e-6 ? Math.max(0, Math.min(1, (target - acc) / sl)) : 0;
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        return {
          x: pts[i].x + dx * f,
          y: pts[i].y + dy * f,
          dx,
          dy,
          segLen: sl
        };
      }
      acc += sl;
    }
    const p0 = pts[0] || { x: 0, y: 0 };
    return { x: p0.x, y: p0.y, dx: 1, dy: 0, segLen: 1 };
  }

  function estimateSvgLabelWidth(text, fontSize = 8.5) {
    let w = 0;
    for (const ch of String(text || '')) {
      w += ch.charCodeAt(0) > 127 ? fontSize * 0.96 : fontSize * 0.62;
    }
    return Math.max(18, Math.round(w + 10));
  }

  function renderSvgPillLabel(x, y, text, opts = {}) {
    const str = String(text || '');
    if (!str) return '';
    const fs = Number(opts.fontSize ?? 8.5);
    const anchor = (opts.anchor === 'start' || opts.anchor === 'end') ? opts.anchor : 'middle';
    const w = estimateSvgLabelWidth(str, fs);
    const h = Math.round(fs + 6);
    const padX = 4;
    let rx = x - w / 2;
    if (anchor === 'start') rx = x - padX;
    else if (anchor === 'end') rx = x - w + padX;
    const ry = y - h + 3;
    const fill = opts.fill || '#e2e8f0';
    const stroke = opts.stroke || '#334155';
    const bg = opts.bg || '#080d1a';
    const titleTag = opts.title ? `<title>${esc(opts.title)}</title>` : '';
    return `<g>${titleTag}<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${w}" height="${h}" rx="3.5" fill="${bg}" fill-opacity="0.92" stroke="${stroke}" stroke-width="0.9"/><text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${opts.mono ? 'Consolas,monospace' : "'Malgun Gothic',Consolas,sans-serif"}" font-size="${fs}" font-weight="700" fill="${fill}" text-anchor="${anchor}">${esc(str)}</text></g>`;
  }

  function inferBranchKindUi(tr, br) {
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

  function getEffectiveTrackStations(tr, allTracks, responders) {
    const out = (Array.isArray(tr?.stations) ? tr.stations : []).filter(Boolean).map(s => ({ ...s }));
    const coveredDevs = new Set();
    for (const t of (Array.isArray(allTracks) ? allTracks : [])) {
      for (const s of (Array.isArray(t?.stations) ? t.stations : [])) {
        if (s && s.dev) coveredDevs.add(String(s.dev).trim().toUpperCase());
      }
    }
    const resps = Array.isArray(responders) ? responders : [];
    for (const resp of resps) {
      if (!resp || !resp.when) continue;
      const rMeta = `${resp.id || ''} ${resp.name || ''} ${resp.kind || ''}`;
      if (!/프로브|검사|테스터|probe|tester/i.test(rMeta) || /클리어|clear|clr|ack|기록/i.test(rMeta)) continue;
      const devKey = String(resp.when).trim().toUpperCase();
      if (!devKey || coveredDevs.has(devKey)) continue;
      const isRetest = /재검|retest|2차/i.test(rMeta);
      const isMain = /메인|main|1차/i.test(rMeta);
      const sensors = Array.isArray(tr?.sensors) ? tr.sensors : [];
      const matchedSensor = sensors.find(sn => {
        if (!sn) return false;
        const sm = `${sn.id || ''} ${sn.name || ''}`;
        if (isRetest && /재검|retest/i.test(sm) && /정위치|pos/i.test(sm)) return true;
        if (isMain && /메인|main/i.test(sm) && /정위치|pos/i.test(sm)) return true;
        return false;
      });
      if (matchedSensor) {
        coveredDevs.add(devKey);
        const cleanName = String(resp.name || devKey).replace(/\s*(Python|프로브|응답|자동).*/gi, '').trim() || devKey;
        out.push({
          id: `auto_st_${resp.id || devKey}`,
          name: cleanName,
          dev: String(resp.when).trim(),
          sensorDev: matchedSensor.dev || '',
          at: Number(matchedSensor.at ?? 0.5),
          kind: 'tester',
          inferred: true
        });
      }
    }
    return out;
  }

  function pointDistToTrackSegs2d(px, py, tr) {
    const pts = getFlowGeomPoints(tr);
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i].x, ay = pts[i].y, bx = pts[i + 1].x, by = pts[i + 1].y;
      const abx = bx - ax, aby = by - ay;
      const len2 = abx * abx + aby * aby;
      const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / len2)) : 0;
      const d = Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
      if (d < best) best = d;
    }
    return best;
  }

  function resolveBranchMountSideSign(pts, br, allTracks, trackMap) {
    const sp = sampleFlowTrackUi(pts, Number(br?.at ?? 0.5));
    const len = Math.hypot(sp.dx, sp.dy) || 1;
    const tx = sp.dx / len, ty = sp.dy / len;
    const nx = -ty, ny = tx;
    const sideStr = String(br?.side || '').toLowerCase();
    if (sideStr === 'left' || sideStr === 'top' || sideStr === '-1') return -1;
    if (sideStr === 'right' || sideStr === 'bottom' || sideStr === '+1' || sideStr === '1') return 1;
    if (br?.to && trackMap && trackMap.has(br.to)) {
      const dPts = getFlowGeomPoints(trackMap.get(br.to));
      const destPt = dPts[Math.min(1, dPts.length - 1)] || dPts[0];
      if (destPt) {
        const vx = destPt.x - sp.x, vy = destPt.y - sp.y;
        const dot = vx * nx + vy * ny;
        if (Math.abs(dot) > 4) {
          // Return direction of push (+1 pushes along +N; cylinder mounts on -pushDir)
          return dot > 0 ? 1 : -1;
        }
      }
    }
    let minPlus = Infinity, minMinus = Infinity;
    const txP = sp.x + nx * 36, tyP = sp.y + ny * 36;
    const txM = sp.x - nx * 36, tyM = sp.y - ny * 36;
    for (const ot of (allTracks || [])) {
      if (!ot) continue;
      minPlus = Math.min(minPlus, pointDistToTrackSegs2d(txP, tyP, ot));
      minMinus = Math.min(minMinus, pointDistToTrackSegs2d(txM, tyM, ot));
    }
    return minPlus >= minMinus ? 1 : -1;
  }

  function createSvgLabelPlacer(W, H, tracks, racks, widgets, shapes = [], movers = []) {
    const placed = [];
    const softObstacles = [];
    const addObstacle = (x1, y1, x2, y2) => {
      if (![x1, y1, x2, y2].every(Number.isFinite)) return;
      softObstacles.push({
        x1: Math.min(x1, x2),
        y1: Math.min(y1, y2),
        x2: Math.max(x1, x2),
        y2: Math.max(y1, y2)
      });
    };

    for (const rk of (racks || [])) {
      if (!rk) continue;
      const cols = Math.max(1, Number(rk.cols) || 6);
      const rows = Math.max(1, Number(rk.rows) || 4);
      const cellW = Math.max(20, Number(rk.cellW) || 46);
      const cellH = Math.max(20, Number(rk.cellH) || 34);
      const gap = Math.max(2, Number(rk.gap) || 4);
      const padX = Number(rk.padX ?? 10);
      const padY = Number(rk.padY ?? 24);
      const rx = Number(rk.x ?? 380);
      const ry = Number(rk.y ?? 40);
      addObstacle(
        rx - 10,
        ry - 10,
        rx + padX * 2 + cols * cellW + (cols - 1) * gap + 10,
        ry + padY + 10 + rows * cellH + (rows - 1) * gap + 10
      );
    }
    for (const tr of (tracks || [])) {
      const pts = getFlowGeomPoints(tr);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        addObstacle(
          Math.min(a.x, b.x) - 16,
          Math.min(a.y, b.y) - 16,
          Math.max(a.x, b.x) + 16,
          Math.max(a.y, b.y) + 16
        );
      }
    }
    for (const w of (widgets || [])) {
      if (!w) continue;
      const wx = Number(w.x ?? 0), wy = Number(w.y ?? 0);
      const wt = String(w.type || '').toLowerCase();
      if (wt === 'lamp') {
        const cx = wx + 12;
        addObstacle(cx - 34, wy - 6, cx + 34, wy + 40);
      } else {
        const ww = Number(w.w ?? 60), wh = Number(w.h ?? 40);
        addObstacle(wx - 10, wy - 10, wx + ww + 10, wy + wh + 10);
      }
    }
    for (const sh of (shapes || [])) {
      if (!sh || !sh.type) continue;
      const st = String(sh.type).toLowerCase();
      if (st === 'rect') {
        addObstacle(Number(sh.x ?? 0) - 4, Number(sh.y ?? 0) - 4, Number(sh.x ?? 0) + Number(sh.w ?? 40) + 4, Number(sh.y ?? 0) + Number(sh.h ?? 20) + 4);
      } else if (st === 'circle') {
        const cx = Number(sh.cx ?? sh.x ?? 0), cy = Number(sh.cy ?? sh.y ?? 0), r = Number(sh.r ?? 10);
        addObstacle(cx - r - 4, cy - r - 4, cx + r + 4, cy + r + 4);
      } else if (st === 'text') {
        const fs = Number(sh.fontSize || 11);
        const tw = estimateSvgLabelWidth(sh.text || '', fs);
        const tx = Number(sh.x ?? 0), ty = Number(sh.y ?? 0);
        const anc = sh.textAnchor || 'start';
        const x1 = anc === 'middle' ? tx - tw / 2 : (anc === 'end' ? tx - tw : tx);
        const box = { x1: x1 - 4, y1: ty - fs - 4, x2: x1 + tw + 4, y2: ty + 6 };
        placed.push(box);
        addObstacle(box.x1, box.y1, box.x2, box.y2);
      }
    }
    for (const mv of (movers || [])) {
      if (!mv) continue;
      const mx = Number(mv.x ?? 0), my = Number(mv.y ?? 0);
      if (mx > 0 || my > 0) addObstacle(mx - 20, my - 18, mx + 20, my + 18);
    }

    const overlapArea = (a, b, pad = 0) => {
      const ox = Math.max(0, Math.min(a.x2, b.x2 + pad) - Math.max(a.x1, b.x1 - pad));
      const oy = Math.max(0, Math.min(a.y2, b.y2 + pad) - Math.max(a.y1, b.y1 - pad));
      return ox * oy;
    };

    const place = (ax, ay, text, opts = {}) => {
      const str = String(text || '');
      if (!str) return '';
      const fs = Number(opts.fontSize ?? 8.5);
      const anchor = (opts.anchor === 'start' || opts.anchor === 'end') ? opts.anchor : 'middle';
      const w = estimateSvgLabelWidth(str, fs);
      const h = Math.round(fs + 6);
      const padX = 4;

      const pref = opts.preferDir || '';
      const candList = [];
      const pushCand = (ox, oy, candAnc = anchor, prio = 0) => {
        candList.push({ ox, oy, candAnc, prio });
      };
      // 1. Primary directional candidates near anchor
      pushCand(0, 0, anchor, 0);
      const ySteps = [0, 18, -18, 36, -36, 54, -54, 72, -72, 92, -92, 112, -112];
      const xSteps = [0, 24, -24, 48, -48, 72, -72, 96, -96, 124, -124, 152, -152];
      for (const oy of ySteps) {
        for (const ox of xSteps) {
          if (ox === 0 && oy === 0) continue;
          let dirPenalty = 0;
          if (pref === 'up' && oy > 0) dirPenalty = 24;
          else if (pref === 'down' && oy < 0) dirPenalty = 24;
          else if (pref === 'left' && ox > 0) dirPenalty = 24;
          else if (pref === 'right' && ox < 0) dirPenalty = 24;
          pushCand(ox, oy, anchor, Math.hypot(ox, oy) + dirPenalty);
        }
      }
      // 2. If side-anchored ('start' or 'end'), allow flipping across vertical tracks when needed
      if (anchor === 'start' || anchor === 'end') {
        const flipAnc = anchor === 'start' ? 'end' : 'start';
        const flipBaseX = anchor === 'start' ? -44 : 44;
        for (const oy of [0, -18, 18, -36, 36, -54, 54]) {
          pushCand(flipBaseX, oy, flipAnc, 32 + Math.hypot(flipBaseX, oy));
          pushCand(flipBaseX * 1.6, oy, flipAnc, 42 + Math.hypot(flipBaseX * 1.6, oy));
        }
      }
      candList.sort((a, b) => a.prio - b.prio);

      let best = null;
      let bestAnchor = anchor;
      let bestScore = Infinity;
      for (const cand of candList) {
        const cx = ax + cand.ox;
        const cy = ay + cand.oy;
        const cAnc = cand.candAnc;
        let rx = cx - w / 2;
        if (cAnc === 'start') rx = cx - padX;
        else if (cAnc === 'end') rx = cx - w + padX;
        let ry = cy - h + 3;
        const clRx = Math.max(6, Math.min(W - w - 6, rx));
        const clRy = Math.max(24, Math.min(H - h - 6, ry));
        const ddx = clRx - rx, ddy = clRy - ry;
        const box = { x: cx + ddx, y: cy + ddy, rx: clRx, ry: clRy, x1: clRx, y1: clRy, x2: clRx + w, y2: clRy + h };

        let score = Math.hypot(box.x - ax, box.y - ay) * 0.65 + (cAnc !== anchor ? 18 : 0);
        for (const p of placed) {
          const oa = overlapArea(box, p, 4);
          if (oa > 0) score += 25000 + oa * 15;
        }
        for (const s of softObstacles) {
          const sa = overlapArea(box, s, 2);
          if (sa > 0) score += 6000 + sa * 6;
        }
        if (score < bestScore) {
          bestScore = score;
          best = box;
          bestAnchor = cAnc;
          if (score < 28) break;
        }
      }

      placed.push(best);
      let leader = '';
      const lx = opts.leaderX ?? ax;
      const ly = opts.leaderY ?? ay;
      const pillCx = (best.x1 + best.x2) / 2;
      const pillCy = (best.y1 + best.y2) / 2;
      if (opts.forceLeader || Math.hypot(best.x - ax, best.y - ay) > 16) {
        leader = `<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${pillCx.toFixed(1)}" y2="${pillCy.toFixed(1)}" stroke="${opts.stroke || '#475569'}" stroke-opacity="0.35" stroke-width="0.95"/>`;
      }
      const fill = opts.fill || '#e2e8f0';
      const stroke = opts.stroke || '#334155';
      const bg = opts.bg || '#080d1a';
      const titleTag = opts.title ? `<title>${esc(opts.title)}</title>` : '';
      return leader + `<g>${titleTag}<rect x="${best.rx.toFixed(1)}" y="${best.ry.toFixed(1)}" width="${w}" height="${h}" rx="3.5" fill="${bg}" fill-opacity="0.92" stroke="${stroke}" stroke-width="0.95"/><text x="${best.x.toFixed(1)}" y="${best.y.toFixed(1)}" font-family="${opts.mono ? 'Consolas,monospace' : "'Malgun Gothic',Consolas,sans-serif"}" font-size="${fs}" font-weight="700" fill="${fill}" text-anchor="${bestAnchor}">${esc(str)}</text></g>`;
    };

    return { place, addObstacle, softObstacles };
  }

  function computeUnifiedSceneSize(vis, flow) {
    let W = Number(vis?.width || 0);
    let H = Number(vis?.height || 0);
    if (W > 0 && H > 0) return { W: Math.max(480, W), H: Math.max(200, H) };
    let maxX = 860, maxY = 320;
    if (flow && typeof flow === 'object') {
      for (const tr of (flow.tracks || [])) {
        for (const p of getFlowGeomPoints(tr)) {
          if (p.x + 120 > maxX) maxX = p.x + 120;
          if (p.y + 85 > maxY) maxY = p.y + 85;
        }
      }
      for (const rk of (flow.racks || [])) {
        const cols = Math.max(1, Number(rk.cols) || 6);
        const rows = Math.max(1, Number(rk.rows) || 4);
        const cellW = Math.max(20, Number(rk.cellW) || 46);
        const cellH = Math.max(20, Number(rk.cellH) || 34);
        const gap = Math.max(2, Number(rk.gap) || 4);
        const rx = Number(rk.x ?? 380) + 20 + cols * (cellW + gap) + 50;
        const ry = Number(rk.y ?? 40) + 40 + rows * (cellH + gap) + 50;
        if (rx > maxX) maxX = rx;
        if (ry > maxY) maxY = ry;
      }
    }
    return { W: Math.max(480, W || Math.ceil(maxX)), H: Math.max(220, H || Math.ceil(maxY)) };
  }

  function renderFlowLayersSvg(flow, state, sceneSize = { W: 1120, H: 480 }, visWidgets = [], visShapes = []) {
    if (!flow || typeof flow !== 'object') return '';
    const fs = state?.flow || {};
    let svg = '';
    const pendingLabels = [];
    const queueLabel = (priority, ax, ay, text, opts = {}) => {
      if (text) pendingLabels.push({ priority, ax, ay, text, opts });
    };
    const tracks = Array.isArray(flow.tracks) ? flow.tracks.filter(t => t && t.id) : [];
    const trackMap = new Map(tracks.map(t => [t.id, t]));
    const responders = Array.isArray(simEngine?.plantResponders) ? simEngine.plantResponders : [];
    const placer = createSvgLabelPlacer(sceneSize.W || 1120, sceneSize.H || 480, tracks, flow.racks || [], visWidgets, visShapes, flow.movers || []);

    // Precompute track visual states
    const trackViews = tracks.map((tr) => {
      const pts = getFlowGeomPoints(tr);
      const ptsStr = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const runFwd = tr.runExpr ? (simEngine.evalPlantExpr(tr.runExpr) !== 0) : (tr.motorDev ? simEngine.getBit(tr.motorDev) : false);
      const runRev = tr.revExpr ? (simEngine.evalPlantExpr(tr.revExpr) !== 0) : (tr.revMotorDev ? simEngine.getBit(tr.revMotorDev) : false);
      const stopped = tr.stopExpr ? (simEngine.evalPlantExpr(tr.stopExpr) !== 0) : false;
      const moving = !stopped && (runFwd || runRev);
      const beltColor = stopped ? '#5c1919' : (moving ? '#16324a' : '#1e293b');
      return {
        tr,
        pts,
        ptsStr,
        runFwd,
        runRev,
        stopped,
        moving,
        beltColor,
        isTurntable: tr.type === 'turntable',
        isChainTransfer: tr.type === 'chain_transfer',
        isScale: tr.type === 'scale' || Boolean(tr.weightWordDev)
      };
    });

    // Pass 1: All outer dark casings (standard conveyors; turntables rendered as rotary tables below)
    for (const tv of trackViews) {
      if (tv.isTurntable) continue;
      svg += `<polyline points="${tv.ptsStr}" fill="none" stroke="#0b1220" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    // Pass 2: All metallic rail borders (+ calm running rim highlight)
    for (const tv of trackViews) {
      if (tv.isTurntable) continue;
      svg += `<polyline points="${tv.ptsStr}" fill="none" stroke="#334155" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (tv.moving) {
        svg += `<polyline points="${tv.ptsStr}" fill="none" stroke="#38bdf8" stroke-opacity="0.24" stroke-width="17.5" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
    // Pass 3: All inner belt surfaces + calm static directional chevrons (no strobing dashes)
    for (const tv of trackViews) {
      if (tv.isTurntable) continue;
      const { tr, pts, ptsStr, runFwd, runRev, moving, beltColor } = tv;
      svg += `<g><title>${esc(tr.name || tr.id)} (${esc(tr.runExpr || tr.motorDev || 'manual')})</title>`;
      svg += `<polyline points="${ptsStr}" fill="none" stroke="${beltColor}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>`;

      const dirSign = (runRev && !runFwd) ? -1 : 1;
      for (let si = 0; si < pts.length - 1; si++) {
        const a = pts[si], b = pts[si + 1];
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        if (segLen < 26) continue;
        const tx = ((b.x - a.x) / segLen) * dirSign;
        const ty = ((b.y - a.y) / segLen) * dirSign;
        const nx = -ty, ny = tx;
        const dList = segLen < 56 ? [segLen * 0.5] : [];
        if (segLen >= 56) {
          for (let d = 26; d <= segLen - 22; d += 66) dList.push(d);
        }
        const chevCol = moving ? '#38bdf8' : '#64748b';
        const chevOp = moving ? '0.68' : '0.35';
        for (const d of dList) {
          const cx = a.x + ((b.x - a.x) / segLen) * d;
          const cy = a.y + ((b.y - a.y) / segLen) * d;
          const x1 = cx - tx * 3.0 + nx * 3.8, y1 = cy - ty * 3.0 + ny * 3.8;
          const x2 = cx + tx * 2.5, y2 = cy + ty * 2.5;
          const x3 = cx - tx * 3.0 - nx * 3.8, y3 = cy - ty * 3.0 - ny * 3.8;
          svg += `<polyline points="${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${x3.toFixed(1)},${y3.toFixed(1)}" fill="none" stroke="${chevCol}" stroke-opacity="${chevOp}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
        }
      }

      const pPrev = pts[pts.length - 2];
      const pLast = pts[pts.length - 1];
      if (tr.sink) {
        const ang = Math.atan2(pLast.y - pPrev.y, pLast.x - pPrev.x);
        const ax1 = pLast.x - Math.cos(ang - 0.5) * 9, ay1 = pLast.y - Math.sin(ang - 0.5) * 9;
        const ax2 = pLast.x - Math.cos(ang + 0.5) * 9, ay2 = pLast.y - Math.sin(ang + 0.5) * 9;
        svg += `<polygon points="${pLast.x.toFixed(1)},${pLast.y.toFixed(1)} ${ax1.toFixed(1)},${ay1.toFixed(1)} ${ax2.toFixed(1)},${ay2.toFixed(1)}" fill="${moving ? '#38bdf8' : '#64748b'}"/>`;
      }
      svg += `</g>`;
    }

    // Pass 3B: Rotary Circular Turntables (tr.type === 'turntable') with live 0°↔90° deck rotation
    for (const tv of trackViews) {
      if (!tv.isTurntable) continue;
      const { tr, pts, moving, runRev, runFwd, stopped, beltColor } = tv;
      const p0 = pts[0], pN = pts[pts.length - 1];
      const tcx = (p0.x + pN.x) / 2;
      const tcy = (p0.y + pN.y) / 2;
      const span = Math.hypot(pN.x - p0.x, pN.y - p0.y) || 50;
      const rad = Math.max(19, Math.min(26, span * 0.44));
      const baseDeg = Math.atan2(pN.y - p0.y, pN.x - p0.x) * (180 / Math.PI);
      const ttState = fs.turntableStates?.[tr.id] || null;
      const curDeg = Number(ttState?.angleDeg ?? tr.initialAngleDeg ?? 0);
      // Orient 90° visually toward out90TrackId if present, else -90°/90° rotary sweep
      let turnSign = -1;
      if (tr.out90TrackId && trackMap.has(tr.out90TrackId)) {
        const op = getFlowGeomPoints(trackMap.get(tr.out90TrackId))[0];
        if (op) {
          const cross = Math.cos(baseDeg * Math.PI / 180) * (op.y - tcy) - Math.sin(baseDeg * Math.PI / 180) * (op.x - tcx);
          if (Math.abs(cross) > 1) turnSign = cross >= 0 ? 1 : -1;
        }
      }
      const rotSvgDeg = baseDeg + turnSign * curDeg;
      const isRotated = curDeg >= 45;
      const isTurning = curDeg > 2 && curDeg < 88;
      const rimCol = stopped ? '#ef4444' : (isTurning ? '#f59e0b' : (isRotated ? '#f59e0b' : (moving ? '#38bdf8' : '#64748b')));
      const dirSign = (runRev && !runFwd) ? -1 : 1;

      svg += `<g><title>${esc(tr.name || tr.id)} · 각도 ${curDeg.toFixed(0)}° (지령:${esc(tr.turnDev || '-')} / 구동:${esc(tr.motorDev || '-')})</title>`;
      // Outer stationary rotary housing + 0°/90° alignment notches
      svg += `<circle cx="${tcx.toFixed(1)}" cy="${tcy.toFixed(1)}" r="${(rad + 4).toFixed(1)}" fill="#0b1220" stroke="#334155" stroke-width="2"/>`;
      svg += `<circle cx="${tcx.toFixed(1)}" cy="${tcy.toFixed(1)}" r="${(rad + 1).toFixed(1)}" fill="none" stroke="${rimCol}" stroke-opacity="${moving || isRotated ? '0.65' : '0.35'}" stroke-width="1.4" stroke-dasharray="4,3"/>`;
      // Rotating platter + roller deck
      svg += `<g transform="translate(${tcx.toFixed(1)},${tcy.toFixed(1)}) rotate(${rotSvgDeg.toFixed(1)})">`;
      svg += `<circle cx="0" cy="0" r="${(rad - 2).toFixed(1)}" fill="${beltColor}" stroke="${rimCol}" stroke-width="1.8"/>`;
      const rw = rad * 0.86;
      svg += `<rect x="${(-rw).toFixed(1)}" y="-9.5" width="${(rw * 2).toFixed(1)}" height="19" rx="3" fill="#0f172a" stroke="#475569" stroke-width="1.2"/>`;
      for (const rxOff of [-rw * 0.62, -rw * 0.21, rw * 0.21, rw * 0.62]) {
        svg += `<line x1="${rxOff.toFixed(1)}" y1="-7" x2="${rxOff.toFixed(1)}" y2="7" stroke="${moving ? '#38bdf8' : '#64748b'}" stroke-width="2" stroke-linecap="round"/>`;
      }
      // Direction chevron inside platter
      const cAx = 3.5 * dirSign, cBx = -3.5 * dirSign;
      svg += `<polyline points="${cBx},-4 ${cAx},0 ${cBx},4" fill="none" stroke="${isRotated ? '#fbbf24' : (moving ? '#7dd3fc' : '#94a3b8')}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
      svg += `</g></g>`;
      placer.addObstacle(tcx - rad - 5, tcy - rad - 5, tcx + rad + 5, tcy + rad + 5);
    }

    // Pass 3C: Scale Conveyor weighbridge & Chain Transfer transverse chain bars
    for (const tv of trackViews) {
      const { tr, pts, moving } = tv;
      if (tv.isChainTransfer) {
        const mp = sampleFlowTrackUi(pts, 0.5);
        const tLen = Math.hypot(mp.dx, mp.dy) || 1;
        const tx = mp.dx / tLen, ty = mp.dy / tLen;
        const nx = -ty, ny = tx;
        const ctSt = fs.chainTransferStates?.[tr.id] || { liftPos: 0, chainDir: 0 };
        const lifted = Number(ctSt.liftPos || 0) > 0.15;
        const cDir = Number(ctSt.chainDir || 0);
        const chainCol = lifted ? '#f59e0b' : (moving ? '#38bdf8' : '#64748b');
        svg += `<g><title>${esc(tr.name || tr.id)} · 체인 트랜스퍼 (상승:${(Number(ctSt.liftPos || 0) * 100).toFixed(0)}%${cDir !== 0 ? (cDir < 0 ? ', 좌이송' : ', 우이송') : ''})</title>`;
        for (const off of [-14, 0, 14]) {
          const bx = mp.x + tx * off, by = mp.y + ty * off;
          const x1 = bx - nx * 16, y1 = by - ny * 16;
          const x2 = bx + nx * 16, y2 = by + ny * 16;
          svg += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${chainCol}" stroke-width="${lifted ? '3.4' : '2.2'}" stroke-dasharray="3,2" stroke-linecap="round"/>`;
        }
        if (cDir !== 0) {
          const ax = mp.x + nx * cDir * 14, ay = mp.y + ny * cDir * 14;
          svg += `<circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="3.5" fill="#fbbf24"/>`;
        }
        svg += `</g>`;
        placer.addObstacle(mp.x - 18, mp.y - 18, mp.x + 18, mp.y + 18);
        const dirTag = cDir < 0 ? '←' : (cDir > 0 ? '→' : (lifted ? '▲' : ''));
        const shortCt = String(tr.name || tr.id).split(/[\s(]/)[0] || tr.id;
        queueLabel(32, mp.x, mp.y - 26, `⇄${shortCt}${dirTag ? ' ' + dirTag : ''}`, {
          fontSize: 8,
          anchor: 'middle',
          preferDir: 'up',
          leaderX: mp.x,
          leaderY: mp.y - 12,
          mono: true,
          fill: lifted ? '#fde68a' : '#cbd5e1',
          stroke: lifted ? '#f59e0b' : '#475569'
        });
      }
      if (tv.isScale) {
        const mp = sampleFlowTrackUi(pts, 0.5);
        const wDev = tr.weightWordDev;
        const wVal = wDev ? simEngine.getWord(wDev) : 0;
        const activeW = wVal > 0;
        const scCol = activeW ? '#2dd4bf' : '#38bdf8';
        svg += `<g><title>${esc(tr.name || tr.id)} · 계량 컨베이어 (${esc(wDev || '-')}=${wVal})</title>`;
        svg += `<rect x="${(mp.x - 19).toFixed(1)}" y="${(mp.y - 14).toFixed(1)}" width="38" height="28" rx="4" fill="rgba(20,184,166,0.12)" stroke="${scCol}" stroke-width="1.5" stroke-dasharray="4,2"/>`;
        for (const [cxOff, cyOff] of [[-16, -11], [16, -11], [-16, 11], [16, 11]]) {
          svg += `<circle cx="${(mp.x + cxOff).toFixed(1)}" cy="${(mp.y + cyOff).toFixed(1)}" r="2" fill="${scCol}"/>`;
        }
        svg += `</g>`;
        queueLabel(18, mp.x, mp.y - 26, `⚖️ ${wVal}`, {
          fontSize: 8.2,
          anchor: 'middle',
          preferDir: 'up',
          leaderX: mp.x,
          leaderY: mp.y - 14,
          mono: true,
          fill: activeW ? '#5eead4' : '#94a3b8',
          stroke: activeW ? '#14b8a6' : '#334155',
          title: `계량값 (${wDev || '-'}): ${wVal}`
        });
      }
    }

    // Pass 4: Track hardware overlays (branches, sensors, stoppers, stations) + obstacle registration
    for (const tv of trackViews) {
      const { tr, pts, moving, isTurntable } = tv;
      const pLast = pts[pts.length - 1];

      // Track title on opposite side of sensors, collision-free (compact badge for turntables)
      const midPt = sampleFlowTrackUi(pts, 0.5);
      if (tr.name) {
        if (isTurntable) {
          const ttAngle = Math.round(Number(fs.turntableStates?.[tr.id]?.angleDeg ?? tr.initialAngleDeg ?? 0));
          const shortTt = String(tr.name).split(/[\s(]/)[0] || tr.id;
          queueLabel(35, midPt.x, midPt.y + 30, `⟳${shortTt} ${ttAngle}°`, {
            fontSize: 8,
            anchor: 'middle',
            preferDir: 'down',
            leaderX: midPt.x,
            leaderY: midPt.y + 20,
            mono: true,
            fill: ttAngle >= 45 ? '#fde68a' : (moving ? '#7dd3fc' : '#cbd5e1'),
            stroke: ttAngle >= 45 ? '#f59e0b' : (moving ? '#0284c7' : '#475569'),
            title: `${tr.name} (${tr.id}) · 현재 각도 ${ttAngle}°`
          });
        } else {
          const isVert = Math.abs(midPt.dy) > Math.abs(midPt.dx);
          let lx = isVert ? midPt.x + 24 : midPt.x;
          let ly = isVert ? midPt.y + 3 : midPt.y + 26;
          if (!isVert && (tr.branches || []).some(b => Math.abs(Number(b.at ?? 1) - 0.5) < 0.16)) {
            lx -= 34;
          }
          queueLabel(50, lx, ly, tr.name, {
            fontSize: 8.5,
            anchor: isVert ? 'start' : 'middle',
            preferDir: isVert ? 'right' : 'down',
            fill: moving ? '#7dd3fc' : '#94a3b8',
            stroke: moving ? '#0284c7' : '#334155',
            title: `${tr.name} (${tr.id})`
          });
        }
      }

      // Sink badge at track end
      if (tr.sink) {
        const cnt = fs.sinkCounts?.[tr.sink] || 0;
        const sinkText = `${tr.sink}: ${cnt}`;
        queueLabel(20, pLast.x, pLast.y + 26, sinkText, {
          fontSize: 8.5,
          mono: true,
          preferDir: 'down',
          leaderX: pLast.x,
          leaderY: pLast.y,
          fill: '#e2e8f0',
          stroke: tr.sink === 'quarantine' ? '#ef4444' : '#475569',
          bg: '#0f172a',
          title: `배출 누적 (${tr.sink}): ${cnt}`
        });
      }

      // Detailed Branch Diverters (Popup 9-wheel / Pneumatic Pusher / Pivot Arm) + Direction Arrows
      const brList = Array.isArray(tr.branches) ? tr.branches : [];
      brList.forEach((br, bi) => {
        if (!br) return;
        const bKey = br.id || `${tr.id}_br_${bi}`;
        const bs = fs.branchStates?.[bKey] || null;
        const bKind = bs?.kind || inferBranchKindUi(tr, br);
        const bp = sampleFlowTrackUi(pts, Number(br.at ?? 1));
        const tLen = Math.hypot(bp.dx, bp.dy) || 1;
        const tx = bp.dx / tLen, ty = bp.dy / tLen;
        const nx = -ty, ny = tx;
        const brActive = !br.when || (simEngine.evalPlantExpr(br.when) !== 0);
        const rodPos = Number(bs?.rodPos ?? (brActive ? 1 : 0));
        const stStatus = bs?.status || (brActive ? 'active' : 'idle');
        const isWarn = stStatus === 'jam' || stStatus === 'miss' || stStatus === 'conflict' || stStatus === 'stall';
        const isSelected = simUiState.selectedBranchKey === bKey;
        const sidePushSign = resolveBranchMountSideSign(pts, br, tracks, trackMap);
        const cylSide = -sidePushSign; // cylinder body sits opposite push destination

        const tip = [
          `${br.label || bKey} [${bKind.toUpperCase()}]`,
          `위치 at=${Number(br.at ?? 1).toFixed(2)} · 조건=${br.when || '항상'}`,
          `대상=${br.to || br.sink || '-'} · 상태=${stStatus}` + (bs?.strokeMs ? ` (${bs.strokeMs}ms)` : ''),
          br.frontLimitDev || br.backLimitDev ? `리밋: 앞=${br.frontLimitDev || '-'} / 뒤=${br.backLimitDev || '-'}` : '',
          bs?.lastReason ? `⚠️ ${bs.lastReason}` : '',
          '(클릭하여 상세 설정 열기)'
        ].filter(Boolean).join('\n');

        svg += `<g class="plant-branch-hit" data-track-id="${esc(tr.id)}" data-branch-idx="${bi}" data-branch-key="${esc(bKey)}" style="cursor:pointer;"><title>${esc(tip)}</title>`;
        if (isSelected) {
          svg += `<circle cx="${bp.x.toFixed(1)}" cy="${bp.y.toFixed(1)}" r="15" fill="none" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="3,2"/>`;
        }
        if (isWarn) {
          svg += `<circle cx="${bp.x.toFixed(1)}" cy="${bp.y.toFixed(1)}" r="14" fill="rgba(239,68,68,0.20)" stroke="#ef4444" stroke-width="1.8"/>`;
        }

        // Direction arrow toward branch target track
        if (br.to && trackMap.has(br.to)) {
          const dPts = getFlowGeomPoints(trackMap.get(br.to));
          const pDest = dPts[Math.min(1, dPts.length - 1)] || dPts[0];
          const dvx = pDest.x - bp.x, dvy = pDest.y - bp.y;
          const dLen = Math.hypot(dvx, dvy) || 1;
          const ux = dvx / dLen, uy = dvy / dLen;
          const axEnd = bp.x + ux * 19, ayEnd = bp.y + uy * 19;
          const aCol = isWarn ? '#ef4444' : (brActive ? '#fbbf24' : '#64748b');
          svg += `<line x1="${(bp.x + ux * 6).toFixed(1)}" y1="${(bp.y + uy * 6).toFixed(1)}" x2="${axEnd.toFixed(1)}" y2="${ayEnd.toFixed(1)}" stroke="${aCol}" stroke-width="2" stroke-linecap="round"/>`;
          const hx1 = axEnd - ux * 5 - uy * 3.5, hy1 = ayEnd - uy * 5 + ux * 3.5;
          const hx2 = axEnd - ux * 5 + uy * 3.5, hy2 = ayEnd - uy * 5 - ux * 3.5;
          svg += `<polygon points="${axEnd.toFixed(1)},${ayEnd.toFixed(1)} ${hx1.toFixed(1)},${hy1.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}" fill="${aCol}"/>`;
        }

        if (bKind === 'pusher') {
          const cylX = bp.x + nx * cylSide * 19;
          const cylY = bp.y + ny * cylSide * 19;
          const ext = rodPos * 20;
          const headX = bp.x + nx * cylSide * (12 - ext);
          const headY = bp.y + ny * cylSide * (12 - ext);
          const fLim = br.frontLimitDev ? simEngine.getBit(br.frontLimitDev) : (rodPos >= 0.92);
          const bLim = br.backLimitDev ? simEngine.getBit(br.backLimitDev) : (rodPos <= 0.08);
          svg += `<rect x="${(cylX - 7).toFixed(1)}" y="${(cylY - 7).toFixed(1)}" width="14" height="14" rx="2.5" fill="#1e293b" stroke="${isWarn ? '#ef4444' : (brActive ? '#f59e0b' : '#64748b')}" stroke-width="1.5"/>`;
          svg += `<circle cx="${(cylX - tx * 3.5).toFixed(1)}" cy="${(cylY - ty * 3.5).toFixed(1)}" r="2" fill="${bLim ? '#22c55e' : '#334155'}"/>`;
          svg += `<circle cx="${(cylX + tx * 3.5).toFixed(1)}" cy="${(cylY + ty * 3.5).toFixed(1)}" r="2" fill="${fLim ? '#f59e0b' : '#334155'}"/>`;
          svg += `<line x1="${cylX.toFixed(1)}" y1="${cylY.toFixed(1)}" x2="${headX.toFixed(1)}" y2="${headY.toFixed(1)}" stroke="#e2e8f0" stroke-width="3.2" stroke-linecap="round"/>`;
          svg += `<line x1="${(headX - tx * 7).toFixed(1)}" y1="${(headY - ty * 7).toFixed(1)}" x2="${(headX + tx * 7).toFixed(1)}" y2="${(headY + ty * 7).toFixed(1)}" stroke="${rodPos > 0.25 ? '#fbbf24' : '#94a3b8'}" stroke-width="4" stroke-linecap="round"/>`;
          placer.addObstacle(cylX - 10, cylY - 10, cylX + 10, cylY + 10);
        } else if (bKind === 'pivot') {
          const pivX = bp.x + nx * cylSide * 12;
          const pivY = bp.y + ny * cylSide * 12;
          const sweepAng = Math.atan2(ty, tx) + sidePushSign * rodPos * 0.72;
          const armEx = pivX + Math.cos(sweepAng) * 20;
          const armEy = pivY + Math.sin(sweepAng) * 20;
          svg += `<circle cx="${pivX.toFixed(1)}" cy="${pivY.toFixed(1)}" r="4.5" fill="#1e293b" stroke="#f59e0b" stroke-width="1.5"/>`;
          svg += `<line x1="${pivX.toFixed(1)}" y1="${pivY.toFixed(1)}" x2="${armEx.toFixed(1)}" y2="${armEy.toFixed(1)}" stroke="${brActive ? '#fbbf24' : '#94a3b8'}" stroke-width="3.5" stroke-linecap="round"/>`;
        } else {
          // 9-wheel pop-up diverter grid
          svg += `<rect x="${(bp.x - 9).toFixed(1)}" y="${(bp.y - 9).toFixed(1)}" width="18" height="18" rx="3" fill="${brActive ? 'rgba(245,158,11,0.22)' : '#0f172a'}" stroke="${brActive ? '#fbbf24' : '#64748b'}" stroke-width="1.4"/>`;
          for (const wx of [-4.5, 0, 4.5]) {
            for (const wy of [-4.5, 0, 4.5]) {
              svg += `<circle cx="${(bp.x + wx).toFixed(1)}" cy="${(bp.y + wy).toFixed(1)}" r="1.4" fill="${brActive ? '#fde047' : '#64748b'}"/>`;
            }
          }
        }
        svg += `</g>`;
        placer.addObstacle(bp.x - 14, bp.y - 14, bp.x + 14, bp.y + 14);

        const statusKor = stStatus === 'conflict' ? 'CONFLICT' : (stStatus === 'stall' ? 'STALL' : (stStatus === 'jam' ? 'JAM' : (stStatus === 'miss' ? 'MISS' : (stStatus === 'extending' ? '전진중' : (stStatus === 'extended' || stStatus === 'active' || stStatus === 'diverted' ? '분기ON' : '')))));
        const badgeTxt = br.label
          ? `↱${br.label}${statusKor ? ` [${statusKor}]` : ''}`
          : (bKind === 'pusher' ? `푸셔(${br.to ? br.to.replace(/^track_/, '') : '분기'})${statusKor ? ` [${statusKor}]` : ''}` : (statusKor ? `↱${statusKor}` : ''));
        if (badgeTxt) {
          let bx = bp.x, by = bp.y + 26, anchor = 'middle';
          if (br.to && trackMap.has(br.to)) {
            const dPts = getFlowGeomPoints(trackMap.get(br.to));
            const bDx = dPts[1].x - dPts[0].x;
            const bDy = dPts[1].y - dPts[0].y;
            if (bDy > 14 && Math.abs(bDy) >= Math.abs(bDx)) { bx = bp.x + 20; by = bp.y + 24; anchor = 'start'; }
            else if (bDy < -14 && Math.abs(bDy) >= Math.abs(bDx)) { bx = bp.x + 20; by = bp.y - 20; anchor = 'start'; }
            else if (bDx < -14) { bx = bp.x - 20; by = bp.y + 24; anchor = 'end'; }
          }
          queueLabel(30, bx, by, badgeTxt, {
            fontSize: 7.8,
            anchor,
            leaderX: bp.x,
            leaderY: bp.y,
            fill: isWarn ? '#fecaca' : (brActive ? '#fde68a' : '#94a3b8'),
            stroke: isWarn ? '#ef4444' : (brActive ? '#f59e0b' : '#475569'),
            title: tip
          });
        }
      });

      // Track sensors (collision-free placement via SVG label placer)
      const ttShort = isTurntable ? (String(tr.name || '').split(/[\s(]/)[0] || '') : '';
      const sensorItems = (tr.sensors || []).filter(Boolean).map(s => {
        const sp = sampleFlowTrackUi(pts, Number(s.at ?? 0.5));
        const isVert = Math.abs(sp.dy) > Math.abs(sp.dx);
        let lblTxt = s.name || s.dev || '';
        if (isTurntable && ttShort && lblTxt.startsWith(ttShort + ' ')) {
          lblTxt = lblTxt.slice(ttShort.length + 1);
        }
        return { s, sp, isVert, text: lblTxt };
      });
      for (const item of sensorItems.sort((a, b) => a.sp.x - b.sp.x || a.sp.y - b.sp.y)) {
        const { s, sp, isVert, text } = item;
        const on = s.dev ? simEngine.getBit(s.dev) : false;
        const dotX = isVert ? (sp.x - 14) : sp.x;
        const dotY = isVert ? sp.y : (sp.y - 14);
        svg += `<circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="4.5" fill="${on ? '#34d399' : '#0f172a'}" stroke="${on ? '#a7f3d0' : '#64748b'}" stroke-width="1.4"><title>${esc(s.dev || '')} ${esc(s.name || '')}</title></circle>`;
        placer.addObstacle(dotX - 7, dotY - 7, dotX + 7, dotY + 7);
        queueLabel(40, isVert ? (sp.x - 22) : sp.x, isVert ? (sp.y + 3) : (sp.y - 25), text, {
          fontSize: 8,
          anchor: isVert ? 'end' : 'middle',
          preferDir: isVert ? 'left' : 'up',
          leaderX: dotX,
          leaderY: dotY,
          mono: true,
          fill: on ? '#34d399' : '#cbd5e1',
          stroke: on ? '#10b981' : '#334155',
          title: `${s.dev || ''} ${s.name || ''} (${on ? 'ON' : 'OFF'})`
        });
      }

      // Track stoppers / gates / pushers (localized blocking)
      const trackStoppers = Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []);
      for (const stp of trackStoppers) {
        if (!stp) continue;
        const sp = sampleFlowTrackUi(pts, Number(stp.at ?? 0.5));
        const rawCond = stp.when ? (simEngine.evalPlantExpr(stp.when) !== 0) : (stp.dev ? simEngine.getBit(stp.dev) : true);
        const blocked = stp.invert ? !rawCond : rawCond;
        const tLen = Math.hypot(sp.dx, sp.dy) || 1;
        const tx = sp.dx / tLen, ty = sp.dy / tLen;
        const nx = -ty, ny = tx;
        const isPusher = String(stp.kind || '').toLowerCase() === 'pusher';
        const halfBar = blocked ? 11 : 10;
        const xA = sp.x + nx * halfBar, yA = sp.y + ny * halfBar;
        const xB = sp.x - nx * halfBar, yB = sp.y - ny * halfBar;
        const titleTxt = `${stp.name || (isPusher ? '푸셔' : '스토퍼')} (${stp.when || stp.dev || '-'}) · ${blocked ? '차단/상승' : '개방/하강'}`;

        svg += `<g><title>${esc(titleTxt)}</title>`;
        if (blocked) {
          svg += `<line x1="${xA.toFixed(1)}" y1="${yA.toFixed(1)}" x2="${xB.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#ef4444" stroke-width="6.5" stroke-linecap="round"/>`;
          svg += `<line x1="${xA.toFixed(1)}" y1="${yA.toFixed(1)}" x2="${xB.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#fde047" stroke-width="2.4" stroke-linecap="round"/>`;
        } else {
          svg += `<circle cx="${xA.toFixed(1)}" cy="${yA.toFixed(1)}" r="2.6" fill="#0f172a" stroke="#22c55e" stroke-width="1.3"/>`;
          svg += `<circle cx="${xB.toFixed(1)}" cy="${yB.toFixed(1)}" r="2.6" fill="#0f172a" stroke="#22c55e" stroke-width="1.3"/>`;
          svg += `<line x1="${xA.toFixed(1)}" y1="${yA.toFixed(1)}" x2="${xB.toFixed(1)}" y2="${yB.toFixed(1)}" stroke="#475569" stroke-opacity="0.55" stroke-width="1.6"/>`;
        }
        svg += `</g>`;
        if (stp.name) {
          const isVert = Math.abs(sp.dy) > Math.abs(sp.dx);
          queueLabel(45, isVert ? (sp.x + 24) : sp.x, isVert ? (sp.y + 3) : (sp.y + 25), `${blocked ? '🛑' : ''}${stp.name}`, {
            fontSize: 7.5,
            anchor: isVert ? 'start' : 'middle',
            preferDir: isVert ? 'right' : 'down',
            leaderX: sp.x,
            leaderY: sp.y,
            fill: blocked ? '#fecaca' : '#94a3b8',
            stroke: blocked ? '#ef4444' : '#334155',
            title: titleTxt
          });
        }
      }

      // Detailed Inspection Stations (Vision / RFID / Probe tester booth): portal + live HUD
      for (const st of getEffectiveTrackStations(tr, tracks, responders)) {
        const stp = sampleFlowTrackUi(pts, Number(st.at ?? 0.5));
        const stType = String(st.type || st.kind || '').toLowerCase();
        const stKey = String(st.dev || st.presentDev || st.id || '').trim().toUpperCase();
        const stState = fs.stationStates?.[stKey] || null;
        const activeDev = st.dev || st.presentDev || st.writeTriggerDev;
        const on = activeDev ? simEngine.getBit(activeDev) : false;
        const isVert = Math.abs(stp.dy) > Math.abs(stp.dx);

        if (stType === 'vision') {
          const wVal = st.wordDev ? simEngine.getWord(st.wordDev) : 0;
          const vCol = (on || wVal > 0) ? '#22d3ee' : '#64748b';
          svg += `<g><title>${esc(st.name || '비전 센서')} (${esc(st.wordDev || st.presentDev || '-')}=${wVal})</title>`;
          svg += `<polygon points="${stp.x.toFixed(1)},${(stp.y - 18).toFixed(1)} ${(stp.x - 13).toFixed(1)},${(stp.y + 4).toFixed(1)} ${(stp.x + 13).toFixed(1)},${(stp.y + 4).toFixed(1)}" fill="${(on || wVal > 0) ? 'rgba(34,211,238,0.18)' : 'rgba(100,116,139,0.10)'}" stroke="${vCol}" stroke-width="1.2"/>`;
          svg += `<rect x="${(stp.x - 9).toFixed(1)}" y="${(stp.y - 24).toFixed(1)}" width="18" height="10" rx="2.5" fill="#0f172a" stroke="${vCol}" stroke-width="1.5"/>`;
          svg += `<circle cx="${stp.x.toFixed(1)}" cy="${(stp.y - 19).toFixed(1)}" r="2.6" fill="${vCol}"/>`;
          svg += `</g>`;
          placer.addObstacle(stp.x - 15, stp.y - 25, stp.x + 15, stp.y + 10);
          queueLabel(14, isVert ? (stp.x + 22) : stp.x, isVert ? (stp.y - 12) : (stp.y - 32), `📷 ${st.name || 'Vision'}${st.wordDev ? `:${wVal}` : ''}`, {
            fontSize: 7.8, anchor: isVert ? 'start' : 'middle', preferDir: isVert ? 'right' : 'up',
            leaderX: stp.x, leaderY: stp.y - 18, mono: true,
            fill: (on || wVal > 0) ? '#67e8f9' : '#94a3b8', stroke: vCol
          });
          continue;
        }
        if (stType === 'rfid') {
          const rfVal = st.readWordDev ? simEngine.getWord(st.readWordDev) : (st.writeDataDev ? simEngine.getWord(st.writeDataDev) : 0);
          const wDone = st.writeDoneDev ? simEngine.getBit(st.writeDoneDev) : false;
          const rCol = wDone ? '#34d399' : ((on || rfVal > 0) ? '#c084fc' : '#64748b');
          svg += `<g><title>${esc(st.name || 'RFID 리더/라이터')} (R=${esc(st.readWordDev || '-')}:${rfVal})</title>`;
          svg += `<rect x="${(stp.x - 11).toFixed(1)}" y="${(stp.y - 22).toFixed(1)}" width="22" height="10" rx="2.5" fill="#1e1b4b" stroke="${rCol}" stroke-width="1.4"/>`;
          svg += `<path d="M ${(stp.x - 6).toFixed(1)},${(stp.y - 9).toFixed(1)} Q ${stp.x.toFixed(1)},${(stp.y - 3).toFixed(1)} ${(stp.x + 6).toFixed(1)},${(stp.y - 9).toFixed(1)}" fill="none" stroke="${rCol}" stroke-width="1.5"/>`;
          svg += `<path d="M ${(stp.x - 10).toFixed(1)},${(stp.y - 5).toFixed(1)} Q ${stp.x.toFixed(1)},${(stp.y + 3).toFixed(1)} ${(stp.x + 10).toFixed(1)},${(stp.y - 5).toFixed(1)}" fill="none" stroke="${rCol}" stroke-opacity="0.7" stroke-width="1.3"/>`;
          svg += `</g>`;
          placer.addObstacle(stp.x - 14, stp.y - 24, stp.x + 14, stp.y + 8);
          queueLabel(14, isVert ? (stp.x + 22) : stp.x, isVert ? (stp.y - 12) : (stp.y - 32), `📡 ${st.name || 'RFID'}${rfVal ? `:${rfVal}` : ''}`, {
            fontSize: 7.8, anchor: isVert ? 'start' : 'middle', preferDir: isVert ? 'right' : 'up',
            leaderX: stp.x, leaderY: stp.y - 16, mono: true,
            fill: (on || rfVal > 0 || wDone) ? '#e9d5ff' : '#94a3b8', stroke: rCol
          });
          continue;
        }

        const vCode = Number(stState?.verdict || 0);
        const lampColor = on ? '#38bdf8' : (vCode === 1 ? '#22c55e' : (vCode === 2 ? '#f59e0b' : (vCode >= 3 ? '#ef4444' : '#64748b')));

        svg += `<g><title>${esc(st.name || '검사 스테이션')} (${esc(st.dev || '-')})</title>`;
        svg += `<rect x="${(stp.x - 16).toFixed(1)}" y="${(stp.y - 16).toFixed(1)}" width="32" height="32" rx="5" fill="${on ? 'rgba(56,189,248,0.14)' : 'rgba(15,23,42,0.45)'}" stroke="${lampColor}" stroke-width="${on ? '2' : '1.5'}" stroke-dasharray="${on || vCode > 0 ? 'none' : '3,2'}"/>`;
        svg += `<line x1="${stp.x.toFixed(1)}" y1="${(stp.y - 16).toFixed(1)}" x2="${stp.x.toFixed(1)}" y2="${(on ? stp.y - 4 : stp.y - 10).toFixed(1)}" stroke="${on ? '#38bdf8' : '#94a3b8'}" stroke-width="3" stroke-linecap="round"/>`;
        svg += `<circle cx="${(stp.x + 11).toFixed(1)}" cy="${(stp.y - 11).toFixed(1)}" r="3.2" fill="${lampColor}" stroke="#080d1a" stroke-width="1"/>`;
        svg += `</g>`;
        placer.addObstacle(stp.x - 18, stp.y - 18, stp.x + 18, stp.y + 18);

        let hudText = st.name || st.dev || '검사';
        if (stState && (on || stState.verdict > 0)) {
          if (on && stState.phase === 'probing') {
            hudText = `🔬 ${st.name}: 계측중...`;
          } else if (stState.verdict > 0) {
            hudText = `${stState.verdictLabel} (${stState.ocvMv}mV · ${stState.acIrMOhm}mΩ · ${stState.tempC}°C)`;
          }
        }
        queueLabel(10, isVert ? (stp.x + 24) : stp.x, isVert ? (stp.y - 12) : (stp.y - 30), hudText, {
          fontSize: 7.8,
          anchor: isVert ? 'start' : 'middle',
          preferDir: isVert ? 'right' : 'up',
          leaderX: stp.x,
          leaderY: stp.y + (isVert ? 0 : -16),
          mono: true,
          fill: stState?.verdictColor || (on ? '#7dd3fc' : '#cbd5e1'),
          stroke: lampColor,
          title: `${st.name} (${st.dev || '-'})`
        });
      }
    }

    // 2. 2D Storage Racks
    const rackBounds = new Map();
    for (const rk of (flow.racks || [])) {
      if (!rk || !rk.id) continue;
      const cols = Math.max(1, Number(rk.cols) || 6);
      const rows = Math.max(1, Number(rk.rows) || 4);
      const cellW = Math.max(20, Number(rk.cellW) || 46);
      const cellH = Math.max(20, Number(rk.cellH) || 34);
      const gap = Math.max(2, Number(rk.gap) || 4);
      const padX = Number(rk.padX ?? 10);
      const padY = Number(rk.padY ?? 24);
      const rx = Number(rk.x ?? 380);
      const ry = Number(rk.y ?? 40);
      const totalW = padX * 2 + cols * cellW + (cols - 1) * gap;
      const totalH = padY + 10 + rows * cellH + (rows - 1) * gap;
      rackBounds.set(rk.id, { x: rx, y: ry, w: totalW, h: totalH });

      svg += `<rect x="${rx}" y="${ry}" width="${totalW}" height="${totalH}" rx="7" fill="#0f172a" stroke="#334155" stroke-width="1.6"/>`;
      svg += `<text x="${rx + 10}" y="${ry + 16}" font-family="'Malgun Gothic',sans-serif" font-size="10.5" font-weight="700" fill="#cbd5e1">${esc(rk.name || rk.id)} (${cols}×${rows})</text>`;

      const slots = fs.rackSlots?.[rk.id] || [];
      const statuses = fs.rackStatuses?.[rk.id] || [];
      const colMajor = String(rk.slotOrder || '').toLowerCase() === 'col-major';
      for (let i = 0; i < cols * rows; i++) {
        const c = colMajor ? Math.floor(i / rows) : (i % cols);
        const r = colMajor ? (i % rows) : Math.floor(i / cols);
        const cx = rx + padX + c * (cellW + gap);
        const cy = ry + padY + r * (cellH + gap);
        const item = slots[i];
        const statusVal = Number(statuses[i] || 0);
        const isOverheat = statusVal === 2 || statusVal === 99;
        const isLocked = statusVal === 1 || statusVal === 3 || statusVal === -1;
        const fill = isOverheat ? 'rgba(239,68,68,0.28)' : (isLocked ? 'rgba(245,158,11,0.22)' : (item ? 'rgba(14,165,233,0.24)' : '#0b1120'));
        const stroke = isOverheat ? '#ef4444' : (isLocked ? '#f59e0b' : (item ? (item.color || '#38bdf8') : '#334155'));
        svg += `<rect x="${cx}" y="${cy}" width="${cellW}" height="${cellH}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${item || isOverheat ? 1.6 : 1}"/>`;
        const slotName = `R${String(i + 1).padStart(2, '0')}`;
        svg += `<text x="${cx + 4}" y="${cy + 11}" font-family="Consolas,monospace" font-size="8" fill="#64748b">${slotName}${isOverheat ? ' 🔥' : (isLocked ? ' 🔒' : '')}</text>`;
        if (item) {
          svg += `<text x="${cx + cellW / 2}" y="${cy + cellH - 8}" font-family="Consolas,monospace" font-size="9" font-weight="700" fill="${esc(item.color || '#7dd3fc')}" text-anchor="middle">${esc(item.label || `#${item.packId || item.id}`)}</text>`;
        }
      }
    }

    // 3. Moving Track Items
    for (const it of (fs.items || [])) {
      if (!it) continue;
      const ix = Number(it.x) || 0;
      const iy = Number(it.y) || 0;
      const isDropped = Boolean(it.dropped || it.phys3d?.dropped);
      const fill = esc(isDropped ? '#ef4444' : (it.color || '#38bdf8'));
      const stroke = isDropped ? '#fecaca' : '#f8fafc';
      svg += `<g><title>Pack #${esc(it.packId || it.id)} (${esc(it.label || '')})${isDropped ? ' [JOLT DROP]' : ''}</title>`;
      svg += `<rect x="${(ix - 14).toFixed(1)}" y="${(iy - 10).toFixed(1)}" width="28" height="20" rx="4" fill="${fill}" fill-opacity="0.90" stroke="${stroke}" stroke-width="${isDropped ? '2.2' : '1.4'}"/>`;
      svg += `<text x="${ix.toFixed(1)}" y="${(iy + 3).toFixed(1)}" font-family="Consolas,monospace" font-size="8.5" font-weight="800" fill="#080d1a" text-anchor="middle">${esc(it.label || `#${it.packId}`)}</text>`;
      if (it.badge) {
        queueLabel(60, ix, iy - 16, it.badge, { fontSize: 7.5, mono: true, preferDir: 'up', fill: '#fde68a', stroke: '#f59e0b' });
      }
      if (isDropped) {
        queueLabel(62, ix, iy + 18, 'DROP', { fontSize: 7, mono: true, preferDir: 'down', fill: '#fecaca', stroke: '#ef4444' });
      }
      svg += `</g>`;
    }

    // 4. 2D Movers (Stacker Cranes / Robots / Shuttles) — thin solid guide rails, collision-free labels
    const moverList = Array.isArray(flow.movers) ? flow.movers : [];
    moverList.forEach((mv, mIdx) => {
      if (!mv || !mv.id) return;
      const ms = fs.moverStates?.[mv.id];
      if (!ms) return;
      const mx = Number(ms.x) || 0;
      const my = Number(ms.y) || 0;
      const rb = mv.rackId ? rackBounds.get(mv.rackId) : null;
      const railTop = rb ? Math.min(rb.y + 8, my - 24) : (my - 32);
      const railBot = rb ? Math.max(rb.y + rb.h - 8, my + 24) : (my + 32);
      const accent = (mIdx % 2 === 0) ? '#38bdf8' : '#a855f7';

      svg += `<line x1="${mx.toFixed(1)}" y1="${railTop}" x2="${mx.toFixed(1)}" y2="${railBot}" stroke="#475569" stroke-opacity="0.45" stroke-width="1.5"/>`;
      svg += `<rect x="${(mx - 16).toFixed(1)}" y="${(my - 13).toFixed(1)}" width="32" height="26" rx="5" fill="#1e293b" stroke="${ms.busy ? '#f59e0b' : accent}" stroke-width="2"><title>${esc(mv.name || mv.id)} (Slot ${ms.currentSlot || 0})</title></rect>`;
      if (ms.holdingItem) {
        const hi = ms.holdingItem;
        svg += `<rect x="${(mx - 11).toFixed(1)}" y="${(my - 7).toFixed(1)}" width="22" height="14" rx="3" fill="${esc(hi.color || '#38bdf8')}" stroke="#f8fafc" stroke-width="1.2"/>`;
        svg += `<text x="${mx.toFixed(1)}" y="${(my + 3).toFixed(1)}" font-family="Consolas,monospace" font-size="7.5" font-weight="800" fill="#080d1a" text-anchor="middle">${esc(hi.label || `#${hi.packId}`)}</text>`;
      } else {
        svg += `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4" fill="${ms.arrived ? '#34d399' : accent}"/>`;
      }
      placer.addObstacle(mx - 20, my - 18, mx + 20, my + 18);
      const lblY = (mIdx % 2 === 0) ? (my - 26) : (my + 30);
      queueLabel(25, mx, lblY, `${mv.name || mv.id}${ms.currentSlot ? ` [S${ms.currentSlot}]` : ''}`, {
        fontSize: 8.2,
        preferDir: (mIdx % 2 === 0) ? 'up' : 'down',
        leaderX: mx,
        leaderY: my,
        fill: accent === '#a855f7' ? '#e9d5ff' : '#bae6fd',
        stroke: accent
      });
    });

    // 4B. Sequence Emitters (automatic compact portal + count badge when flow.emitters exist)
    (flow.emitters || []).forEach((em, eIdx) => {
      if (!em || !em.trackId || !trackMap.has(em.trackId)) return;
      const eTr = trackMap.get(em.trackId);
      const ePts = getFlowGeomPoints(eTr);
      const ep = sampleFlowTrackUi(ePts, Number(em.at ?? 0.05));
      const emId = em.id || `emitter_${eIdx + 1}`;
      const es = fs.emitterStates?.[emId] || { emittedCount: 0 };
      const trigOn = em.triggerDev ? simEngine.getBit(em.triggerDev) : false;
      const eCol = trigOn ? '#60a5fa' : '#3b82f6';
      svg += `<g><title>${esc(em.name || emId)} (누적 투입: ${es.emittedCount || 0})</title>`;
      svg += `<rect x="${(ep.x - 10).toFixed(1)}" y="${(ep.y - 14).toFixed(1)}" width="20" height="28" rx="4" fill="rgba(59,130,246,0.16)" stroke="${eCol}" stroke-width="1.6" stroke-dasharray="3,2"/>`;
      svg += `<circle cx="${ep.x.toFixed(1)}" cy="${ep.y.toFixed(1)}" r="3" fill="${trigOn ? '#93c5fd' : '#38bdf8'}"/>`;
      svg += `</g>`;
      placer.addObstacle(ep.x - 12, ep.y - 16, ep.x + 12, ep.y + 16);
      queueLabel(28, ep.x, ep.y - 24, `📥${es.emittedCount || 0}`, {
        fontSize: 7.8, anchor: 'middle', preferDir: 'up', leaderX: ep.x, leaderY: ep.y - 14,
        mono: true, fill: '#93c5fd', stroke: '#2563eb'
      });
    });

    pendingLabels.sort((a, b) => a.priority - b.priority);
    let labelSvg = '';
    for (const lbl of pendingLabels) {
      labelSvg += placer.place(lbl.ax, lbl.ay, lbl.text, lbl.opts);
    }

    return svg + labelSvg;
  }

  function renderComplexStationsSvg(stations, state, sceneSize = { W: 1120, H: 480 }) {
    if (!Array.isArray(stations) || stations.length === 0) return '';
    const csMap = state?.complexStationStates || {};
    const W = sceneSize.W || 1120;
    const H = sceneSize.H || 480;
    let svg = '';
    stations.forEach((st, idx) => {
      if (!st || st.enabled === false) return;
      const stId = st.id || `station_${idx + 1}`;
      const cs = csMap[stId] || {};
      const cw = 136, ch = 78;
      const cx = Number.isFinite(Number(st.x)) ? Number(st.x) : (20 + (idx % 4) * 150);
      const cy = Number.isFinite(Number(st.y)) ? Number(st.y) : Math.max(36, H - 96 - Math.floor(idx / 4) * 90);
      const name = st.name || stId;

      svg += `<g><title>${esc(name)} (${esc(st.type || '')})</title>`;
      svg += `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="6" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>`;
      svg += `<text x="${cx + 8}" y="${cy + 14}" font-family="'Malgun Gothic',sans-serif" font-size="9.5" font-weight="700" fill="#cbd5e1">${esc(name)}</text>`;

      if (st.type === 'machining_center') {
        const doorPct = Math.round((Number(cs.doorPos || 0)) * 100);
        const cycMs = Math.max(20, Number(st.cycleMs ?? 600));
        const prog = cs.busy ? Math.min(1, Number(cs.elapsedMs || 0) / cycMs) : (cs.done ? 1 : 0);
        const stCol = cs.error ? '#ef4444' : (cs.busy ? '#38bdf8' : (cs.done ? '#22c55e' : '#64748b'));
        svg += `<rect x="${cx + 10}" y="${cy + 22}" width="36" height="32" rx="3" fill="#0b1120" stroke="${stCol}" stroke-width="1.4"/>`;
        const openH = Math.round((1 - Number(cs.doorPos || 0)) * 26);
        svg += `<rect x="${cx + 13}" y="${cy + 25}" width="30" height="${openH}" fill="#1e293b" stroke="#475569" stroke-width="0.9"/>`;
        svg += `<rect x="${cx + 54}" y="${cy + 44}" width="72" height="7" rx="3.5" fill="#1e293b"/>`;
        svg += `<rect x="${cx + 54}" y="${cy + 44}" width="${Math.round(72 * prog)}" height="7" rx="3.5" fill="${stCol}"/>`;
        svg += `<text x="${cx + 54}" y="${cy + 34}" font-family="Consolas,monospace" font-size="8.5" font-weight="700" fill="${stCol}">${cs.error ? 'ERROR' : (cs.busy ? 'MACHINING' : (cs.done ? 'DONE' : 'IDLE'))} · 문${doorPct}%</text>`;
      } else if (st.type === 'pick_and_place') {
        const px = Number(cs.x || 0), pz = Number(cs.z || 0);
        const hold = Boolean(cs.holdingItem);
        svg += `<rect x="${cx + 10}" y="${cy + 22}" width="116" height="44" rx="4" fill="#0b1120" stroke="#334155"/>`;
        svg += `<line x1="${cx + 16}" y1="${cy + 29}" x2="${cx + 120}" y2="${cy + 29}" stroke="#475569" stroke-width="2"/>`;
        const armX = cx + 24 + Math.max(0, Math.min(1, px)) * 84;
        const armY = cy + 32 + Math.max(0, Math.min(1, pz)) * 22;
        svg += `<line x1="${armX.toFixed(1)}" y1="${cy + 29}" x2="${armX.toFixed(1)}" y2="${armY.toFixed(1)}" stroke="#38bdf8" stroke-width="2.4"/>`;
        svg += `<circle cx="${armX.toFixed(1)}" cy="${armY.toFixed(1)}" r="4.5" fill="${hold ? '#f59e0b' : '#94a3b8'}"/>`;
        svg += `<text x="${cx + 68}" y="${cy + 61}" font-family="Consolas,monospace" font-size="8" fill="#cbd5e1" text-anchor="middle">X:${(px * 100).toFixed(0)}% Z:${(pz * 100).toFixed(0)}% ${hold ? '📦흡착' : ''}</text>`;
      } else if (st.type === 'stacker_crane') {
        const maxCols = Math.max(1, Number(st.cols ?? 6));
        const curX = Number(cs.curX || 0);
        const fPos = Number(cs.forkPos || 0);
        svg += `<rect x="${cx + 10}" y="${cy + 22}" width="116" height="44" rx="4" fill="#0b1120" stroke="#334155"/>`;
        const mx = cx + 22 + Math.max(0, Math.min(1, curX / maxCols)) * 90;
        svg += `<rect x="${(mx - 6).toFixed(1)}" y="${cy + 28}" width="12" height="22" rx="2" fill="${Math.abs(fPos) > 0.1 ? '#f59e0b' : '#38bdf8'}"/>`;
        svg += `<text x="${cx + 68}" y="${cy + 61}" font-family="Consolas,monospace" font-size="8" fill="#cbd5e1" text-anchor="middle">X:${curX.toFixed(1)} Z:${Number(cs.curZ || 0).toFixed(1)} F:${fPos.toFixed(1)}</text>`;
      } else if (st.type === 'process_tank') {
        const lvl = Math.max(0, Math.min(100, Number(cs.level ?? 0)));
        const hi = Number(st.highThreshold ?? 85);
        const col = lvl >= hi ? '#ef4444' : '#0ea5e9';
        svg += `<rect x="${cx + 14}" y="${cy + 22}" width="32" height="46" rx="4" fill="#0b1120" stroke="#475569" stroke-width="1.4"/>`;
        const fh = Math.round(42 * (lvl / 100));
        svg += `<rect x="${cx + 16}" y="${cy + 66 - fh}" width="28" height="${fh}" rx="2" fill="${col}" fill-opacity="0.78"/>`;
        svg += `<text x="${cx + 56}" y="${cy + 38}" font-family="Consolas,monospace" font-size="10" font-weight="700" fill="#e2e8f0">${lvl.toFixed(1)}%</text>`;
        svg += `<text x="${cx + 56}" y="${cy + 54}" font-family="Consolas,monospace" font-size="8" fill="#94a3b8">net:${Number(cs.netRate || 0).toFixed(1)}/s</text>`;
      }
      svg += `</g>`;
    });
    return svg;
  }

  function renderUnifiedVisualAndFlowScene(snap, svgWrap, ruleById) {
    const vis = snap.visual || {};
    const flow = snap.flow || null;
    const { W, H } = computeUnifiedSceneSize(vis, flow);
    let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%; min-width:700px; height:auto; display:block;">`;
    svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#080d1a" rx="8"/>`;
    if (flow) {
      svg += `<defs><pattern id="gx-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="#0f172a" stroke-width="1"/></pattern></defs>`;
      svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#gx-grid)" rx="8"/>`;
    }
    const title = vis.title || flow?.title || '범용 2D 가상 설비';
    svg += `<text x="14" y="18" font-family="Consolas,monospace" font-size="11" font-weight="700" fill="#94a3b8">${esc(title)} (Scan #${simEngine.scanCount} · ${(simEngine.elapsedMs / 1000).toFixed(1)}s)</text>`;

    const ctx = { ruleById, proc: snap.process, state: snap.state };
    for (const w of (vis.widgets || [])) {
      svg += renderDeclarativeWidgetSvg(w, ctx);
    }
    const bgShapes = (vis.shapes || []).filter(sh => sh && String(sh.type || '').toLowerCase() !== 'text');
    const fgTextShapes = (vis.shapes || []).filter(sh => sh && String(sh.type || '').toLowerCase() === 'text');
    for (const sh of bgShapes) {
      svg += renderDeclarativeShapeSvg(sh, ctx, 0);
    }
    if (flow) {
      svg += renderFlowLayersSvg(flow, snap.state, { W, H }, vis.widgets || [], vis.shapes || []);
    }
    if (Array.isArray(snap.stations) && snap.stations.length > 0) {
      svg += renderComplexStationsSvg(snap.stations, snap.state, { W, H });
    }
    for (const sh of fgTextShapes) {
      svg += renderDeclarativeShapeSvg(sh, ctx, 0);
    }
    svg += `</svg>`;
    svgWrap.innerHTML = svg;
  }

  function renderPlantVisualScene() {
    if (!simEngine) return;
    const snap = simEngine.getPlantSnapshot ? simEngine.getPlantSnapshot() : {
      enabled: simEngine.plantEnabled,
      rules: simEngine.plantRules || [],
      process: simEngine.plantProcess || null,
      visual: simEngine.plantVisual || null,
      controls: simEngine.plantControls || null,
      flow: simEngine.plantFlow || null,
      stations: simEngine.plantStations || null,
      state: simEngine.plantState || {}
    };
    const { rules, process: proc, visual, flow, state } = snap;
    const ruleById = new Map();
    for (const r of (rules || [])) {
      if (r && r.id) ruleById.set(r.id, r);
    }

    // Counters & Auto-Refill & Warnings
    const countersEl = document.getElementById('sim-plant-counters');
    const warnEl = document.getElementById('sim-plant-warnings');
    const autoBtn = document.getElementById('btn-sim-plant-auto-refill');
    const svgWrap = document.getElementById('sim-plant-svg-wrap');

    let magTotal = 0;
    let procTotal = 0;
    let convTotal = 0;
    let anyAutoRefill = false;
    if (proc) {
      for (const st of (proc.stations || [])) {
        if (st.type === 'magazine') {
          magTotal += (state.magazineQueues?.[st.id] || []).length;
          if (st.autoRefill) anyAutoRefill = true;
        } else if (st.type === 'processor') {
          if (state.stationItems?.[st.id]) procTotal += 1;
        }
      }
      for (const conv of (proc.conveyors || [])) {
        convTotal += (state.conveyorItems?.[conv.id] || []).length;
      }
    }
    if (countersEl) {
      if (flow) {
        const fs = state.flow || {};
        const activeCnt = (fs.items || []).length;
        const doneCnt = fs.totalCompleted || 0;
        const sinkPairs = Object.entries(fs.sinkCounts || {}).map(([k, v]) => `${k}:${v}`).join(', ');
        countersEl.textContent = `이송중:${activeCnt} · 완료/분류:${doneCnt}${sinkPairs ? ` (${sinkPairs})` : ''}`;
      } else if (proc) {
        const ej = state.binCounts?.ejected || 0;
        const st = state.binCounts?.stored || 0;
        countersEl.textContent = `매거진:${magTotal} · 가공대:${procTotal} · 컨베이어:${convTotal} · 배출:${ej} · 저장:${st}`;
      } else {
        const visCnt = (visual?.widgets || []).length + (visual?.shapes || []).length;
        countersEl.textContent = `활성 규칙:${(rules || []).length}개 · 요소:${visCnt}개`;
      }
    }
    if (autoBtn) {
      autoBtn.textContent = anyAutoRefill ? '🔁 자동보충: ON' : '🔁 자동보충: OFF';
      autoBtn.className = anyAutoRefill ? 'btn btn-success' : 'btn btn-outline';
    }
    if (warnEl) {
      const warns = Array.isArray(state.warnings) ? state.warnings : [];
      if (warns.length > 0) {
        warnEl.style.display = 'block';
        warnEl.innerHTML = warns.slice(-3).map(w => `⚠️ ${esc(w)}`).join('<br/>');
      } else {
        warnEl.style.display = 'none';
        warnEl.textContent = '';
      }
    }

    if (svgWrap) {
      const hasVis = visual && ((Array.isArray(visual.widgets) && visual.widgets.length > 0) || (Array.isArray(visual.shapes) && visual.shapes.length > 0));
      const hasFlow = flow && ((Array.isArray(flow.tracks) && flow.tracks.length > 0) || (Array.isArray(flow.racks) && flow.racks.length > 0) || (Array.isArray(flow.movers) && flow.movers.length > 0));
      const hasStations = Array.isArray(snap.stations) && snap.stations.length > 0;
      const wrap3d = document.getElementById('sim-plant-3d-wrap');
      const hmiWrap = document.getElementById('sim-plant-hmi-wrap');
      const opBar = document.getElementById('sim-plant-operator-bar');
      const viewportEl = document.getElementById('sim-plant-viewport');
      const threeBundle = typeof global !== 'undefined' ? global.__THREE_BUNDLE__ : null;
      const defaultPref = String(visual?.scene3d?.defaultView || '').toLowerCase();
      if (!simUiState.userPickedViewMode && (defaultPref === '2d' || defaultPref === '3d' || defaultPref === 'hmi')) {
        simUiState.plantViewMode = defaultPref;
      }
      const canUse3d = Boolean(wrap3d && threeBundle && (hasVis || hasFlow || hasStations || proc));
      const activeMode = simUiState.plantViewMode === 'hmi'
        ? 'hmi'
        : ((simUiState.plantViewMode === '3d' && canUse3d) ? '3d' : '2d');
      updatePlantViewModeButtons(activeMode, Boolean(threeBundle));
      if (opBar) opBar.style.display = activeMode === 'hmi' ? 'none' : 'flex';
      if (viewportEl) {
        viewportEl.classList.remove('split-mode');
      }

      if (activeMode === 'hmi') {
        if (wrap3d) wrap3d.style.display = 'none';
        svgWrap.style.display = 'none';
        if (hmiWrap) {
          hmiWrap.style.display = 'block';
          renderHmiScreen(false);
          updateHmiLiveValues();
        }
      } else if (activeMode === '3d' && typeof syncPlant3DScene === 'function') {
        if (hmiWrap) hmiWrap.style.display = 'none';
        if (wrap3d) wrap3d.style.display = 'block';
        svgWrap.style.display = 'none';
        syncPlant3DScene(snap, ruleById);
      } else {
        if (hmiWrap) hmiWrap.style.display = 'none';
        if (wrap3d) wrap3d.style.display = 'none';
        svgWrap.style.display = '';
        if (hasVis || hasFlow || hasStations) {
          renderUnifiedVisualAndFlowScene(snap, svgWrap, ruleById);
        } else if (proc && ((proc.stations && proc.stations.length > 0) || (proc.conveyors && proc.conveyors.length > 0))) {
        const mags = (proc.stations || []).filter(s => s.type === 'magazine');
        const procSts = (proc.stations || []).filter(s => s.type === 'processor');
        const convs = Array.isArray(proc.conveyors) ? proc.conveyors : [];
        const lamps = Array.isArray(proc.lamps) ? proc.lamps : [];
        const analogRules = (rules || []).filter(r => r && r.type === 'analog_ramp');

        const stageCount = Math.max(1, mags.length + procSts.length);
        const convCount = Math.max(1, convs.length);
        const W = Math.max(920, 40 + stageCount * 150 + convCount * 460 + (lamps.length > 0 ? 70 : 0));
        const H = 240 + (analogRules.length > 0 ? 78 : 0);
        let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%; min-width:740px; height:auto; display:block;">`;
        svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#080d1a" rx="8"/>`;
        svg += `<text x="16" y="18" font-family="Consolas,monospace" font-size="11" font-weight="700" fill="#94a3b8">2D 공정 설비 뷰 (Scan #${simEngine.scanCount} · ${(simEngine.elapsedMs / 1000).toFixed(1)}s)</text>`;

        let curX = 18;

        // 1. All Magazines (dynamic)
        mags.forEach((mag, mi) => {
          const q = state.magazineQueues?.[mag.id] || [];
          const sensOn = mag.sensorDev ? simEngine.getBit(mag.sensorDev) : (q.length > 0);
          const feedCyl = mag.feedRuleId ? ruleById.get(mag.feedRuleId) : null;
          const feedPos = feedCyl ? (Number(feedCyl.position) || 0) : 0;

          svg += `<rect x="${curX}" y="34" width="116" height="162" rx="6" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>`;
          svg += `<text x="${curX + 58}" y="49" font-family="'Malgun Gothic',sans-serif" font-size="10.5" font-weight="700" fill="#cbd5e1" text-anchor="middle">${esc(mag.name || `매거진${mi + 1}`)}</text>`;
          svg += `<rect x="${curX + 30}" y="58" width="56" height="90" fill="#0b1120" stroke="#475569" stroke-width="1.5"/>`;
          const visibleQ = q.slice(0, 4);
          visibleQ.forEach((wp, qi) => {
            svg += renderWorkpieceSvg(curX + 58, 134 - qi * 21, wp, qi === 0 ? `#${wp.id}` : '');
          });
          if (q.length > 4) {
            svg += `<text x="${curX + 58}" y="70" font-family="Consolas,monospace" font-size="9" fill="#94a3b8" text-anchor="middle">+${q.length - 4}개 더</text>`;
          } else if (q.length === 0) {
            svg += `<text x="${curX + 58}" y="106" font-family="'Malgun Gothic',sans-serif" font-size="10" fill="#475569" text-anchor="middle">비어 있음</text>`;
          }
          svg += `<circle cx="${curX + 16}" cy="138" r="5" fill="${sensOn ? '#34d399' : '#334155'}" stroke="${sensOn ? '#a7f3d0' : '#475569'}"/>`;
          svg += `<text x="${curX + 16}" y="153" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${sensOn ? '#34d399' : '#64748b'}" text-anchor="middle">${esc(mag.sensorDev || 'X8')}</text>`;
          const extPx = Math.round(feedPos * 56);
          svg += `<rect x="${curX}" y="168" width="38" height="16" rx="3" fill="#1e293b" stroke="#64748b"/>`;
          svg += `<line x1="${curX + 38}" y1="176" x2="${curX + 60 + extPx}" y2="176" stroke="#cbd5e1" stroke-width="5"/>`;
          svg += `<rect x="${curX + 58 + extPx}" y="169" width="8" height="14" rx="2" fill="${feedPos > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
          svg += `<text x="${curX + 58}" y="210" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8" text-anchor="middle">공급 (${esc(feedCyl?.triggerDev || '-')} · ${Math.round(feedPos * 100)}%)</text>`;

          curX += 116;
          svg += `<line x1="${curX + 4}" y1="142" x2="${curX + 40}" y2="142" stroke="#334155" stroke-width="4"/>`;
          svg += `<polygon points="${curX + 36},137 ${curX + 44},142 ${curX + 36},147" fill="#475569"/>`;
          curX += 46;
        });

        // 2. All Processors (dynamic)
        procSts.forEach((procSt, pi) => {
          const wp = state.stationItems?.[procSt.id] || null;
          const drillCyl = procSt.cylinderRuleId ? ruleById.get(procSt.cylinderRuleId) : null;
          const drillPos = drillCyl ? (Number(drillCyl.position) || 0) : 0;
          const trnCyl = procSt.transferRuleId ? ruleById.get(procSt.transferRuleId) : null;
          const trnPos = trnCyl ? (Number(trnCyl.position) || 0) : 0;
          const motorOn = procSt.motorDev ? simEngine.getBit(procSt.motorDev) : false;

          svg += `<rect x="${curX}" y="34" width="124" height="162" rx="6" fill="#0f172a" stroke="${motorOn ? '#38bdf8' : '#334155'}" stroke-width="1.5"/>`;
          svg += `<text x="${curX + 62}" y="49" font-family="'Malgun Gothic',sans-serif" font-size="10.5" font-weight="700" fill="#cbd5e1" text-anchor="middle">${esc(procSt.name || `가공${pi + 1}`)}</text>`;
          const headY = 66 + Math.round(drillPos * 46);
          svg += `<rect x="${curX + 46}" y="55" width="32" height="16" rx="3" fill="#1e293b" stroke="#64748b"/>`;
          svg += `<line x1="${curX + 62}" y1="71" x2="${curX + 62}" y2="${headY + 12}" stroke="#cbd5e1" stroke-width="4"/>`;
          svg += `<rect x="${curX + 54}" y="${headY}" width="16" height="14" rx="2" fill="${motorOn ? '#38bdf8' : '#475569'}"/>`;
          svg += `<polygon points="${curX + 59},${headY + 14} ${curX + 65},${headY + 14} ${curX + 62},${headY + 26}" fill="${motorOn ? '#facc15' : '#94a3b8'}"/>`;
          if (motorOn) {
            const spinPhase = (simEngine.scanCount % 2 === 0) ? 1 : -1;
            svg += `<line x1="${curX + 62 - 9 * spinPhase}" y1="${headY + 20}" x2="${curX + 62 + 9 * spinPhase}" y2="${headY + 20}" stroke="#facc15" stroke-width="1.5" stroke-dasharray="2,2"/>`;
          }
          svg += `<rect x="${curX + 30}" y="152" width="64" height="8" rx="2" fill="#334155"/>`;
          if (wp) {
            svg += renderWorkpieceSvg(curX + 62, 140, wp, wp.processed ? '가공됨' : `#${wp.id}`);
          } else {
            svg += `<text x="${curX + 62}" y="143" font-family="'Malgun Gothic',sans-serif" font-size="9.5" fill="#475569" text-anchor="middle">공작물 대기</text>`;
          }
          const trnPx = Math.round(trnPos * 50);
          svg += `<rect x="${curX + 10}" y="168" width="32" height="14" rx="3" fill="#1e293b" stroke="#64748b"/>`;
          svg += `<line x1="${curX + 42}" y1="175" x2="${curX + 58 + trnPx}" y2="175" stroke="#cbd5e1" stroke-width="4"/>`;
          svg += `<rect x="${curX + 56 + trnPx}" y="169" width="8" height="12" rx="2" fill="${trnPos > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
          svg += `<text x="${curX + 62}" y="210" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8" text-anchor="middle">${esc(procSt.motorDev || '')}:${motorOn ? 'RUN' : 'OFF'} · 송출:${Math.round(trnPos * 100)}%</text>`;

          curX += 124;
          svg += `<line x1="${curX + 2}" y1="140" x2="${curX + 37}" y2="140" stroke="#334155" stroke-width="4"/>`;
          svg += `<polygon points="${curX + 33},135 ${curX + 41},140 ${curX + 33},145" fill="#475569"/>`;
          curX += 41;
        });

        // 3. All Conveyors (dynamic)
        convs.forEach((conv, ci) => {
          const beltX = curX;
          const beltW = convs.length > 1 ? 340 : 420;
          const beltY = 126;
          const beltH = 26;
          const convMotorOn = conv.motorDev ? simEngine.getBit(conv.motorDev) : false;
          const beltOffset = Number(state.beltOffsets?.[conv.id] || 0);

          svg += `<rect x="${beltX}" y="${beltY}" width="${beltW}" height="${beltH}" rx="13" fill="#1e293b" stroke="${convMotorOn ? '#10b981' : '#475569'}" stroke-width="2"/>`;
          const spacing = 42;
          const shiftPx = ((beltOffset / 100) * beltW) % spacing;
          for (let px = beltX + 18 + shiftPx; px < beltX + beltW - 14; px += spacing) {
            svg += `<polyline points="${px - 4},${beltY + 7} ${px + 3},${beltY + 13} ${px - 4},${beltY + 19}" fill="none" stroke="${convMotorOn ? '#34d399' : '#475569'}" stroke-width="1.8" stroke-linecap="round"/>`;
          }
          svg += `<circle cx="${beltX + 13}" cy="${beltY + 13}" r="9" fill="#0f172a" stroke="#64748b" stroke-width="2"/>`;
          svg += `<circle cx="${beltX + beltW - 13}" cy="${beltY + 13}" r="9" fill="#0f172a" stroke="#64748b" stroke-width="2"/>`;
          svg += `<text x="${beltX + beltW / 2}" y="${beltY + 42}" font-family="'Malgun Gothic',sans-serif" font-size="10" fill="#94a3b8" text-anchor="middle">${esc(conv.name || `컨베이어${ci + 1}`)} (${esc(conv.motorDev || '')} ${convMotorOn ? '구동중' : '정지'})</text>`;

          for (const ej of (conv.ejectors || [])) {
            const ex = beltX + ((Number(ej.pos) || 50) / 100) * beltW;
            const ejCyl = ej.ruleId ? ruleById.get(ej.ruleId) : null;
            const ejPos = ejCyl ? (Number(ejCyl.position) || 0) : 0;
            const pushPx = Math.round(ejPos * 42);
            svg += `<rect x="${ex - 16}" y="38" width="32" height="20" rx="4" fill="#1e293b" stroke="#64748b"/>`;
            svg += `<line x1="${ex}" y1="58" x2="${ex}" y2="${74 + pushPx}" stroke="#cbd5e1" stroke-width="4.5"/>`;
            svg += `<rect x="${ex - 11}" y="${72 + pushPx}" width="22" height="8" rx="2" fill="${ejPos > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
            svg += `<text x="${ex}" y="33" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="#cbd5e1" text-anchor="middle">${esc(ej.name || '배출')} (${esc(ejCyl?.triggerDev || '')})</text>`;

            const binCnt = state.binCounts?.byName?.[ej.binName || '배출함'] ?? (state.binCounts?.ejected || 0);
            svg += `<rect x="${ex - 36}" y="176" width="72" height="44" rx="5" fill="#162032" stroke="#38bdf8" stroke-dasharray="3,2"/>`;
            svg += `<text x="${ex}" y="194" font-family="'Malgun Gothic',sans-serif" font-size="9.5" fill="#cbd5e1" text-anchor="middle">${esc(ej.binName || '배출함')}</text>`;
            svg += `<text x="${ex}" y="211" font-family="Consolas,monospace" font-size="12" font-weight="800" fill="#38bdf8" text-anchor="middle">${binCnt}개</text>`;
          }

          (conv.sensors || []).forEach((s, si) => {
            const sx = beltX + ((Number(s.pos) || 0) / 100) * beltW;
            const on = s.dev ? simEngine.getBit(s.dev) : false;
            const yLabel = 92 + (si % 2) * 14;
            svg += `<line x1="${sx}" y1="${yLabel + 4}" x2="${sx}" y2="${beltY}" stroke="${on ? '#34d399' : '#475569'}" stroke-width="1.5" stroke-dasharray="2,2"/>`;
            svg += `<circle cx="${sx}" cy="${beltY - 5}" r="4.5" fill="${on ? '#34d399' : '#1e293b'}" stroke="${on ? '#a7f3d0' : '#64748b'}" stroke-width="1.5"/>`;
            svg += `<text x="${sx}" y="${yLabel}" font-family="Consolas,monospace" font-size="9.5" font-weight="700" fill="${on ? '#34d399' : '#94a3b8'}" text-anchor="middle">${esc(s.dev)}:${esc(s.name || '')}</text>`;
          });

          for (const wp of (state.conveyorItems?.[conv.id] || [])) {
            const wx = beltX + Math.max(0, Math.min(100, wp.pos)) / 100 * beltW;
            svg += renderWorkpieceSvg(wx, beltY - 12, wp, `#${wp.id}`);
          }

          const storedCnt = state.binCounts?.byName?.[conv.endBinName || '저장박스'] ?? (state.binCounts?.stored || 0);
          const boxX = beltX + beltW + 12;
          svg += `<rect x="${boxX}" y="138" width="76" height="58" rx="6" fill="#162032" stroke="#f59e0b" stroke-width="1.5"/>`;
          svg += `<text x="${boxX + 38}" y="160" font-family="'Malgun Gothic',sans-serif" font-size="9.5" font-weight="700" fill="#fcd34d" text-anchor="middle">${esc(conv.endBinName || '저장박스')}</text>`;
          svg += `<text x="${boxX + 38}" y="182" font-family="Consolas,monospace" font-size="13" font-weight="800" fill="#fbbf24" text-anchor="middle">${storedCnt}개</text>`;
          curX = boxX + 92;
        });

        // 4. Pilot Lamps
        if (lamps.length > 0) {
          const lx = Math.max(curX, W - 54);
          svg += `<rect x="${lx}" y="34" width="42" height="${Math.max(70, lamps.length * 42 + 16)}" rx="8" fill="#0f172a" stroke="#334155"/>`;
          lamps.forEach((lp, li) => {
            const cy = 58 + li * 40;
            const on = lp.dev ? simEngine.getBit(lp.dev) : false;
            const col = lp.color || '#10b981';
            if (on) svg += `<circle cx="${lx + 21}" cy="${cy}" r="14" fill="${esc(col)}" fill-opacity="0.28"/>`;
            svg += `<circle cx="${lx + 21}" cy="${cy}" r="9" fill="${on ? esc(col) : '#1e293b'}" stroke="${on ? '#f8fafc' : '#475569'}" stroke-width="1.5"/>`;
            svg += `<text x="${lx + 21}" y="${cy + 20}" font-family="Consolas,monospace" font-size="8.5" font-weight="700" fill="${on ? '#f8fafc' : '#64748b'}" text-anchor="middle">${esc(lp.dev || '')}</text>`;
          });
        }

        // 5. Any standalone analog_ramp gauges below process row
        if (analogRules.length > 0) {
          analogRules.forEach((ar, ai) => {
            const gx = 18 + ai * 215;
            const min = Number(ar.minVal ?? 0);
            const max = Math.max(min + 1, Number(ar.maxVal ?? 100));
            const cur = ar.wordDev ? readSimDevNumeric(ar.wordDev) : Math.round(Number(ar.currentVal ?? min));
            const ratio = Math.max(0, Math.min(1, (cur - min) / (max - min)));
            svg += `<rect x="${gx}" y="242" width="205" height="64" rx="6" fill="#0f172a" stroke="#334155"/>`;
            svg += `<text x="${gx + 10}" y="259" font-family="'Malgun Gothic',sans-serif" font-size="10" font-weight="700" fill="#cbd5e1">${esc(ar.name || ar.wordDev || ar.id)}</text>`;
            svg += `<text x="${gx + 195}" y="259" font-family="Consolas,monospace" font-size="11" font-weight="800" fill="#38bdf8" text-anchor="end">${cur} (${Math.round(ratio * 100)}%)</text>`;
            svg += `<rect x="${gx + 10}" y="272" width="185" height="10" rx="5" fill="#1e293b"/>`;
            svg += `<rect x="${gx + 10}" y="272" width="${Math.round(185 * ratio)}" height="10" rx="5" fill="#0ea5e9"/>`;
            svg += `<text x="${gx + 10}" y="298" font-family="Consolas,monospace" font-size="9" fill="#94a3b8">${esc(ar.triggerDev || '')} → ${esc(ar.wordDev || '')} [${min}..${max}]</text>`;
          });
        }

        svg += `</svg>`;
        svgWrap.innerHTML = svg;
      } else if (rules && rules.length > 0) {
        const cols = Math.min(3, rules.length);
        const rowsN = Math.ceil(rules.length / cols);
        const cardW = 290;
        const cardH = 92;
        const W = 900;
        const H = Math.max(120, rowsN * (cardH + 10) + 20);
        let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; display:block;">`;
        svg += `<rect x="0" y="0" width="${W}" height="${H}" fill="#080d1a" rx="8"/>`;
        rules.forEach((r, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const x = 12 + col * (cardW + 8);
          const y = 10 + row * (cardH + 10);
          svg += `<rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="7" fill="#0f172a" stroke="#334155"/>`;
          svg += `<text x="${x + 10}" y="${y + 18}" font-family="'Malgun Gothic',sans-serif" font-size="11" font-weight="700" fill="#f8fafc">${esc(r.name || r.id)}</text>`;

          if (r.type === 'analog_ramp' || r.type === 'axis') {
            const min = Number(r.minVal ?? r.min ?? 0);
            const max = Math.max(min + 1, Number(r.maxVal ?? r.max ?? 100));
            const cur = r.wordDev ? readSimDevNumeric(r.wordDev) : Math.round(Number(r.currentVal ?? min));
            const ratio = Math.max(0, Math.min(1, (cur - min) / (max - min)));
            const trigOn = readSimDevBool(r.fwdDev || r.triggerDev);
            // Mini liquid tank / axis bar meter
            svg += `<rect x="${x + 14}" y="${y + 28}" width="32" height="44" rx="4" fill="#0b1120" stroke="#64748b" stroke-width="1.5"/>`;
            const liqH = Math.round(36 * ratio);
            if (liqH > 0) svg += `<rect x="${x + 17}" y="${y + 68 - liqH}" width="26" height="${liqH}" rx="2" fill="#0ea5e9" fill-opacity="0.8"/>`;
            svg += `<text x="${x + 58}" y="${y + 42}" font-family="Consolas,monospace" font-size="12" font-weight="800" fill="#7dd3fc">${cur} / ${max}</text>`;
            svg += `<rect x="${x + 58}" y="${y + 50}" width="212" height="10" rx="5" fill="#1e293b"/>`;
            svg += `<rect x="${x + 58}" y="${y + 50}" width="${Math.round(212 * ratio)}" height="10" rx="5" fill="${trigOn ? '#34d399' : '#0ea5e9'}"/>`;
            svg += `<text x="${x + 58}" y="${y + 78}" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8">${esc(r.fwdDev || r.triggerDev || '-')} → ${esc(r.wordDev || r.id || '-')} (${Math.round(ratio * 100)}%)</text>`;
          } else if (r.type === 'state') {
            const stObj = r._state || {};
            const keys = Object.keys(stObj);
            const pct = Math.round((Number(r.position) || 0) * 100);
            const summary = keys.slice(0, 3).map(k => `${k}=${Math.round((Number(stObj[k]) || 0) * 10) / 10}`).join(' · ') || `${pct}%`;
            const outs = (Array.isArray(r.outputs) ? r.outputs : []).slice(0, 4).map(o => `${o.dev}:${readSimDevBool(o.dev) ? '1' : '0'}`).join(' ');
            svg += `<rect x="${x + 12}" y="${y + 28}" width="${cardW - 24}" height="10" rx="5" fill="#1e293b"/>`;
            svg += `<rect x="${x + 12}" y="${y + 28}" width="${Math.round((cardW - 24) * (Number(r.position) || 0))}" height="10" rx="5" fill="#38bdf8"/>`;
            svg += `<text x="${x + 12}" y="${y + 56}" font-family="Consolas,monospace" font-size="10.5" font-weight="700" fill="#7dd3fc">${esc(summary)}</text>`;
            svg += `<text x="${x + 12}" y="${y + 76}" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8">${esc(outs || 'state rule')}</text>`;
          } else if (r.type === 'logic') {
            const on = Boolean(r.position);
            svg += `<circle cx="${x + 28}" cy="${y + 48}" r="11" fill="${on ? '#34d399' : '#1e293b'}" stroke="${on ? '#a7f3d0' : '#64748b'}" stroke-width="1.8"/>`;
            svg += `<text x="${x + 50}" y="${y + 45}" font-family="Consolas,monospace" font-size="10.5" font-weight="700" fill="${on ? '#34d399' : '#cbd5e1'}">${esc(r.outDev || r.onSensorDev || '-')}: ${on ? 'ON' : 'OFF'}</text>`;
            svg += `<text x="${x + 50}" y="${y + 65}" font-family="Consolas,monospace" font-size="9.5" fill="#94a3b8">expr: ${esc(r.expr || '-')}</text>`;
          } else {
            const pos = Number(r.position) || 0;
            svg += `<rect x="${x + 16}" y="${y + 34}" width="60" height="22" rx="4" fill="#1e293b" stroke="#64748b"/>`;
            const ext = Math.round(pos * 130);
            svg += `<line x1="${x + 76}" y1="${y + 45}" x2="${x + 92 + ext}" y2="${y + 45}" stroke="#cbd5e1" stroke-width="5"/>`;
            svg += `<rect x="${x + 90 + ext}" y="${y + 37}" width="10" height="16" rx="2" fill="${pos > 0.9 ? '#34d399' : '#38bdf8'}"/>`;
            svg += `<text x="${x + 14}" y="${y + 76}" font-family="Consolas,monospace" font-size="10" fill="#94a3b8">${esc(r.triggerDev || '-')} → ${esc(r.offSensorDev || '-')} / ${esc(r.onSensorDev || '-')} (${Math.round(pos * 100)}%)</text>`;
          }
        });
        svg += `</svg>`;
        svgWrap.innerHTML = svg;
      } else {
        svgWrap.innerHTML = `<div style="padding:36px 14px; text-align:center; color:#94a3b8; font-size:12px; display:flex; flex-direction:column; align-items:center; gap:10px;">
          <div>🏭 표시할 가상 설비 모델이 없습니다.<br/><span style="font-size:11px; color:#64748b;">현재 래더(POU)를 기반으로 AI가 맞춤형 조작반과 2D/3D 설비(컨베이어 분기·보관랙·로봇/크레인·물펌프 등)를 자동 생성할 수 있습니다.</span></div>
          <button type="button" class="btn btn-success" id="btn-sim-plant-empty-ai-gen" style="padding:5px 12px; font-size:11.5px; font-weight:700;">🤖 AI로 현재 래더 맞춤 가상 설비 생성</button>
        </div>`;
        const emptyGenBtn = document.getElementById('btn-sim-plant-empty-ai-gen');
        if (emptyGenBtn) emptyGenBtn.addEventListener('click', triggerStage2AiPlantGeneration);
      }
      }
    }

    renderPlantOperatorBar();
  }

  function formatResponderWriteText(w) {
    if (!w || !w.dev) return '';
    const vTxt = w.expr ? `eval(${w.expr})` : String(w.val ?? 0);
    const pTxt = Number(w.pulseMs) > 0 ? ` (${Number(w.pulseMs)}ms 펄스)` : '';
    return `${w.dev}=${vTxt}${pTxt}`;
  }

  function collectPlantIoDevs() {
    if (!simEngine) return [];
    const ioSet = new Set();
    const parseDev = typeof global.PlcSimParseDevice === 'function' ? global.PlcSimParseDevice : null;
    const addDev = (raw) => {
      const s = String(raw || '').trim().replace(/^!/, '').trim();
      if (!s) return;
      if (parseDev) {
        const p = parseDev(s);
        if (p && (p.prefix === 'X' || p.prefix === 'Y')) ioSet.add(p.norm);
      } else {
        const m = s.toUpperCase().match(/^(X|Y)[0-9A-F]+$/);
        if (m) ioSet.add(m[0]);
      }
    };
    const addExprIo = (expr) => {
      const toks = String(expr || '').match(/\b(?:X|Y)[0-9A-F]+\b/gi) || [];
      toks.forEach(addDev);
    };
    for (const r of (simEngine.plantRules || [])) {
      if (!r) continue;
      [r.triggerDev, r.fwdDev, r.revTriggerDev, r.revDev, r.offSensorDev, r.onSensorDev, r.outDev].forEach(addDev);
      for (const s of (Array.isArray(r.sensors) ? r.sensors : [])) if (s) addDev(s.dev);
      if (r.type === 'logic' && r.expr) addExprIo(r.expr);
      if (r.type === 'state' && r.update) Object.values(r.update).forEach(addExprIo);
      for (const o of (Array.isArray(r.outputs) ? r.outputs : [])) if (o) { addDev(o.dev); addExprIo(o.expr); }
    }
    const proc = simEngine.plantProcess;
    if (proc) {
      for (const st of (Array.isArray(proc.stations) ? proc.stations : [])) if (st) { addDev(st.sensorDev); addDev(st.motorDev); }
      for (const c of (Array.isArray(proc.conveyors) ? proc.conveyors : [])) if (c) { addDev(c.motorDev); (Array.isArray(c.sensors) ? c.sensors : []).forEach(s => s && addDev(s.dev)); }
      for (const lp of (Array.isArray(proc.lamps) ? proc.lamps : [])) if (lp) addDev(lp.dev);
    }
    const vis = simEngine.plantVisual;
    if (vis) {
      for (const w of (Array.isArray(vis.widgets) ? vis.widgets : [])) if (w) {
        [w.dev, w.activeDev, w.openDev, w.motorDev, w.triggerDev, w.onSensorDev].forEach(addDev);
      }
    }
    for (const c of (Array.isArray(simEngine.plantControls) ? simEngine.plantControls : [])) {
      if (!c) continue;
      [c.dev, c.redDev, c.yellowDev, c.greenDev, c.sirenDev, c.resetDev].forEach(addDev);
      (Array.isArray(c.guardedOutputs) ? c.guardedOutputs : []).forEach(addDev);
      addExprIo(c.guardedExpr);
      normalizePlantWritesList(c.writes).forEach(w => w && addDev(w.dev));
      (Array.isArray(c.options) ? c.options : []).forEach(o => o && addDev(o.dev));
    }
    for (const rp of (Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders : [])) {
      if (!rp) continue;
      addExprIo(rp.when);
      normalizePlantWritesList(rp.writes).forEach(w => { if (w) { addDev(w.dev); addExprIo(w.expr); } });
    }
    const flow = simEngine.plantFlow;
    if (flow && typeof flow === 'object') {
      for (const tr of (Array.isArray(flow.tracks) ? flow.tracks : [])) {
        if (!tr) continue;
        [tr.motorDev, tr.revMotorDev, tr.turnDev, tr.turn90Dev, tr.turn0Dev, tr.at0Dev, tr.at90Dev].forEach(addDev);
        addExprIo(tr.runExpr); addExprIo(tr.revExpr); addExprIo(tr.stopExpr);
        (Array.isArray(tr.sensors) ? tr.sensors : []).forEach(s => s && [s.dev, s.presentDev, ...(Array.isArray(s.bitDevs) ? s.bitDevs : [])].forEach(addDev));
        (Array.isArray(tr.stations) ? tr.stations : []).forEach(st => st && [st.dev, st.presentDev, st.writeTriggerDev, st.writeDoneDev, st.errorDev, ...(Array.isArray(st.bitDevs) ? st.bitDevs : [])].forEach(addDev));
        (Array.isArray(tr.branches) ? tr.branches : []).forEach(b => b && addExprIo(b.when));
        (Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : [])).forEach(g => { if (g) { addDev(g.dev); addExprIo(g.when); } });
      }
      for (const mv of (Array.isArray(flow.movers) ? flow.movers : [])) {
        if (!mv) continue;
        [mv.pickDev, mv.placeDev, mv.arrivedDev, mv.holdingDev, mv.busyDev, mv.atSlotDev, mv.forkExtDev].forEach(addDev);
        addExprIo(mv.pickExpr); addExprIo(mv.placeExpr);
      }
      for (const em of (Array.isArray(flow.emitters) ? flow.emitters : [])) if (em) addDev(em.triggerDev);
    }
    return Array.from(ioSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }

  function stampPlantMetaToCurrentLadder() {
    if (!simEngine) return;
    const h = host();
    if (typeof h.computeLadderSyncMeta === 'function') {
      simEngine.plantMeta = h.computeLadderSyncMeta();
    }
  }

  function evaluatePlantStaleStatus() {
    if (!simEngine) return { hasPlant: false, stale: false, addedIO: [], removedIO: [] };
    const hasPlant = Boolean(
      (simEngine.plantRules && simEngine.plantRules.length > 0) ||
      simEngine.plantProcess ||
      simEngine.plantFlow ||
      simEngine.plantVisual ||
      (Array.isArray(simEngine.plantControls) && simEngine.plantControls.length > 0) ||
      (Array.isArray(simEngine.plantResponders) && simEngine.plantResponders.length > 0)
    );
    if (!hasPlant) return { hasPlant: false, stale: false, addedIO: [], removedIO: [] };
    const h = host();
    const curMeta = typeof h.computeLadderSyncMeta === 'function' ? h.computeLadderSyncMeta() : null;
    if (!curMeta) return { hasPlant: true, stale: false, addedIO: [], removedIO: [] };
    const curIoSet = new Set(curMeta.ioDevs || []);
    const plantMeta = simEngine.plantMeta && typeof simEngine.plantMeta === 'object' ? simEngine.plantMeta : null;
    if (plantMeta && plantMeta.ladderSig) {
      if (plantMeta.ladderSig === curMeta.ladderSig) {
        return { hasPlant: true, stale: false, addedIO: [], removedIO: [], curMeta };
      }
      const prevIo = new Set(Array.isArray(plantMeta.ioDevs) ? plantMeta.ioDevs : collectPlantIoDevs());
      const addedIO = (curMeta.ioDevs || []).filter(d => !prevIo.has(d));
      const removedIO = Array.from(prevIo).filter(d => !curIoSet.has(d));
      return {
        hasPlant: true,
        stale: true,
        reason: '가상 설비 생성 이후 래더 코드가 수정되었습니다.',
        addedIO,
        removedIO,
        curMeta
      };
    }
    const plantIo = collectPlantIoDevs();
    const plantIoSet = new Set(plantIo);
    const addedIO = (curMeta.ioDevs || []).filter(d => !plantIoSet.has(d));
    const removedIO = plantIo.filter(d => !curIoSet.has(d));
    const stale = addedIO.length > 0 || removedIO.length > 0;
    return {
      hasPlant: true,
      stale,
      reason: stale ? '현재 래더와 기존 가상 설비의 X/Y 입출력 구성이 다릅니다.' : '',
      addedIO,
      removedIO,
      curMeta
    };
  }

  function updatePlantStaleIndicators() {
    const info = evaluatePlantStaleStatus();
    const subBtn = document.querySelector('.subtab-btn[data-sim-subtab="plant"]');
    if (subBtn) {
      const nextStaleFlag = info.stale ? '1' : '0';
      if (subBtn.dataset.staleState !== nextStaleFlag) {
        subBtn.dataset.staleState = nextStaleFlag;
        subBtn.textContent = info.stale ? '🔄 가상 설비 ⚠️ (갱신 권장)' : '🔄 가상 설비 (Plant)';
        subBtn.style.color = info.stale ? '#fbbf24' : '';
        subBtn.title = info.stale ? '래더 변경으로 기존 가상 설비가 옛날 버전일 수 있습니다.' : '';
      }
    }
    const banner = document.getElementById('sim-plant-stale-banner');
    if (!banner) return;
    if (!info.stale) {
      if (banner.style.display !== 'none') {
        banner.style.display = 'none';
        banner.innerHTML = '';
      }
      return;
    }
    const diffParts = [];
    if (info.addedIO.length > 0) diffParts.push(`신규/미연결 I/O: ${info.addedIO.slice(0, 8).join(', ')}${info.addedIO.length > 8 ? ` 외 ${info.addedIO.length - 8}개` : ''}`);
    if (info.removedIO.length > 0) diffParts.push(`래더 미사용 I/O: ${info.removedIO.slice(0, 8).join(', ')}${info.removedIO.length > 8 ? ` 외 ${info.removedIO.length - 8}개` : ''}`);
    const sigKey = `${info.curMeta?.ladderSig || ''}|${info.addedIO.join(',')}|${info.removedIO.join(',')}`;
    banner.style.display = 'flex';
    if (banner.dataset.staleKey === sigKey) return;
    banner.dataset.staleKey = sigKey;
    banner.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:2px;">
        <strong>⚠️ 옛날 가상 설비 감지 — 래더 변경 후 아직 가상 설비가 갱신되지 않았습니다.</strong>
        <span style="font-size:11px; color:#fcd34d;">${esc(info.reason)}${diffParts.length > 0 ? ' · ' + esc(diffParts.join(' | ')) : ''}</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn btn-success" id="btn-sim-stale-regen" style="padding:4px 10px; font-size:11px; font-weight:700;">🤖 현재 래더 맞춤 가상 설비 새로 생성</button>
        <button type="button" class="btn btn-outline" id="btn-sim-stale-dismiss" style="padding:4px 8px; font-size:11px;">현재 상태 유지</button>
      </div>
    `;
    const regenBtn = document.getElementById('btn-sim-stale-regen');
    if (regenBtn) regenBtn.addEventListener('click', triggerStage2AiPlantGeneration);
    const disBtn = document.getElementById('btn-sim-stale-dismiss');
    if (disBtn) disBtn.addEventListener('click', () => {
      stampPlantMetaToCurrentLadder();
      updatePlantStaleIndicators();
      const h = host();
      if (h.persistProject) h.persistProject();
      if (h.showToast) h.showToast('현재 가상 설비를 최신 래더 기준 상태로 표시했습니다.', '✅');
    });
  }

  function renderPlantTab() {
    if (!simEngine) return;
    updatePlantStaleIndicators();
    const enabledChk = document.getElementById('sim-plant-enabled');
    if (enabledChk) enabledChk.checked = simEngine.plantEnabled;

    renderPlantVisualScene();

    const listEl = document.getElementById('sim-plant-list');
    if (!listEl) return;
    const rules = simEngine.plantRules || [];
    const responders = Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders.filter(Boolean) : [];
    if (rules.length === 0 && responders.length === 0) {
      if (listEl.dataset.simKey !== '__EMPTY__') {
        listEl.dataset.simKey = '__EMPTY__';
        listEl.innerHTML = '<div style="padding:18px; text-align:center; color:#64748b; font-size:12px;">🔄 등록된 가상 설비 규칙 또는 외부응답(모드버스·통신 자동모의)이 없습니다.<br/>상단 <strong>✨ 회로에서 자동 감지</strong> 버튼을 누르거나 아래 폼에서 새 규칙을 추가하세요.</div>';
      }
      return;
    }

    const rKey = rules.map(r => `${r.id}:${r.type}:${r.triggerDev}:${r.revTriggerDev}:${r.offSensorDev}:${r.onSensorDev}:${r.wordDev || ''}:${r.minVal ?? ''}:${r.maxVal ?? ''}:${r.delayMs || ''}`).join('|');
    const respKey = responders.map((rp, i) => `${rp.id || i}:${rp.name || ''}:${rp.when || ''}:${rp.mode || 'rising'}:${rp.delayMs ?? 0}:${JSON.stringify(rp.writes || [])}`).join('|');
    const pKey = `${rKey}||RESP||${respKey}`;
    if (listEl.dataset.simKey !== pKey) {
      listEl.dataset.simKey = pKey;
      listEl.innerHTML = '';

      if (responders.length > 0) {
        const respHdr = document.createElement('div');
        respHdr.style.cssText = 'font-size:11px; font-weight:700; color:#34d399; padding:2px 4px 4px; display:flex; align-items:center; justify-content:space-between;';
        respHdr.innerHTML = `<span>🔌 가상 외부응답 규칙 (${responders.length}개 · Modbus/RFID/외부서버 자동 모의)</span>`;
        listEl.appendChild(respHdr);

        responders.forEach((resp, rIdx) => {
          const rid = resp.id || `resp_${rIdx}`;
          const modeTxt = String(resp.mode || 'rising').toLowerCase() === 'level' ? '레벨 유지' : '상승엣지';
          const delayNum = Math.max(0, Number(resp.delayMs ?? 0));
          const writesList = normalizePlantWritesList(resp.writes);
          const writesSummary = writesList.map(formatResponderWriteText).filter(Boolean).join(', ') || '-';

          const card = document.createElement('div');
          card.className = 'sim-plant-card sim-resp-card';
          card.dataset.plantKind = 'responder';
          card.dataset.respIdx = String(rIdx);
          card.dataset.respId = rid;
          card.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-weight:700; color:#f8fafc; font-size:12.5px; flex-wrap:wrap;">
                <input type="checkbox" class="resp-enable-chk" ${resp.enabled !== false ? 'checked' : ''} />
                <span>${esc(resp.name || rid)}</span>
                <span class="ai-engine-pill" style="font-size:10px; padding:1px 6px; color:#34d399; border-color:rgba(16,185,129,0.45);">🔌 외부응답 · ${esc(modeTxt)} · ${delayNum}ms</span>
              </label>
              <div style="display:flex; align-items:center; gap:6px;">
                <span class="resp-fire-badge" style="font-size:10.5px; padding:1px 7px; border-radius:999px; border:1px solid #334155; color:#94a3b8; font-family:Consolas,monospace;">대기</span>
                <button type="button" class="btn btn-ghost resp-del-btn" style="padding:2px 7px; color:#f87171; font-size:11px;">🗑</button>
              </div>
            </div>
            ${resp.description ? `<div style="font-size:11px; color:#94a3b8; margin-top:2px;">${esc(resp.description)}</div>` : ''}
            <div class="plant-status-row" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-family:Consolas,monospace; font-size:11px; margin-top:4px;">
              <span class="resp-cond-pill" style="padding:2px 7px; border-radius:4px; border:1px solid #334155; color:#cbd5e1;">조건: ${esc(resp.when || '-')}</span>
              <span style="color:#64748b;">→</span>
              <span class="resp-writes-pill" style="padding:2px 7px; border-radius:4px; border:1px solid rgba(56,189,248,0.35); background:rgba(56,189,248,0.08); color:#7dd3fc;">응답: ${esc(writesSummary)}</span>
            </div>
          `;
          card.querySelector('.resp-enable-chk').addEventListener('change', (e) => {
            resp.enabled = e.target.checked;
            renderPlantOperatorBar();
            renderPlantTab();
            const h2 = host();
            if (h2.persistProject) h2.persistProject();
          });
          card.querySelector('.resp-del-btn').addEventListener('click', () => {
            const idxInArr = Array.isArray(simEngine.plantResponders) ? simEngine.plantResponders.indexOf(resp) : -1;
            if (idxInArr >= 0) simEngine.plantResponders.splice(idxInArr, 1);
            renderPlantOperatorBar();
            renderPlantTab();
            const h2 = host();
            if (h2.persistProject) h2.persistProject();
          });
          listEl.appendChild(card);
        });
      }

      if (rules.length > 0 && responders.length > 0) {
        const ruleHdr = document.createElement('div');
        ruleHdr.style.cssText = 'font-size:11px; font-weight:700; color:#7dd3fc; padding:6px 4px 2px;';
        ruleHdr.textContent = `⚙️ 물리 설비 피드백 규칙 (${rules.length}개 · 실린더/센서/축)`;
        listEl.appendChild(ruleHdr);
      }

      rules.forEach((rule, idx) => {
        const card = document.createElement('div');
        card.className = 'sim-plant-card';
        card.dataset.plantKind = 'rule';
        card.dataset.ruleIdx = String(idx);
        card.dataset.plantId = rule.id;
        const badgeText = rule.type === 'state'
          ? `상태수식 · ${Object.keys(rule.vars || {}).join(', ') || 'vars'}`
          : (rule.type === 'logic'
            ? `논리 · ${esc(rule.outDev || rule.onSensorDev || '-')}`
            : ((rule.type === 'analog_ramp' || rule.type === 'axis')
              ? `${rule.type === 'axis' ? '축' : '아날로그'} · ${esc(rule.wordDev || 'D10')} (${Number(rule.minVal ?? 0)}~${Number(rule.maxVal ?? 100)}, ${Number(rule.speedPerSec ?? rule.ratePerSec ?? 10)}/s)`
              : `${rule.type === 'delay_link' ? '지연 링크' : '실린더'} · ${rule.delayMs || 500}ms`));
        card.innerHTML = `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-weight:700; color:#f8fafc; font-size:12.5px;">
              <input type="checkbox" class="plant-enable-chk" ${rule.enabled !== false ? 'checked' : ''} />
              <span>${esc(rule.name || '설비 링크')}</span>
              <span class="ai-engine-pill" style="font-size:10px; padding:1px 6px;">${badgeText}</span>
            </label>
            <button type="button" class="btn btn-ghost plant-del-btn" style="padding:2px 7px; color:#f87171; font-size:11px;">🗑</button>
          </div>
          <div class="plant-status-row" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-family:Consolas,monospace; font-size:11px;">
            <span class="plant-fwd" style="padding:2px 6px; border-radius:4px; border:1px solid #334155;"></span>
            ${rule.revTriggerDev ? `<span class="plant-rev" style="padding:2px 6px; border-radius:4px; border:1px solid #334155;"></span>` : ''}
            <span style="color:#64748b;">→</span>
            ${rule.offSensorDev ? `<span class="plant-off" style="padding:2px 6px; border-radius:4px; border:1px solid #334155;"></span>` : ''}
            <div class="sim-piston-track"><div class="sim-piston-fill" style="width:0%"></div></div>
            <span class="plant-pct" style="color:#cbd5e1; min-width:44px; text-align:right;">0%</span>
            ${rule.onSensorDev ? `<span class="plant-on" style="padding:2px 6px; border-radius:4px; border:1px solid #334155;"></span>` : ''}
          </div>
        `;
        card.querySelector('.plant-enable-chk').addEventListener('change', (e) => {
          rule.enabled = e.target.checked;
          simEngine.resetPlantState();
          renderPlantTab();
          const h2 = host();
          if (h2.persistProject) h2.persistProject();
        });
        card.querySelector('.plant-del-btn').addEventListener('click', () => {
          simEngine.plantRules.splice(idx, 1);
          renderPlantTab();
          const h2 = host();
          if (h2.persistProject) h2.persistProject();
        });
        listEl.appendChild(card);
      });
    }

    for (const card of listEl.querySelectorAll('.sim-plant-card[data-plant-kind="responder"]')) {
      const rIdx = Number(card.dataset.respIdx);
      const resp = responders[rIdx];
      if (!resp) continue;
      const rid = card.dataset.respId || resp.id || `resp_${rIdx}`;
      const rs = simEngine.plantState?.responders?.[rid];
      const enabled = resp.enabled !== false;
      const fireCount = Number(rs?.fireCount || 0);
      const isCondOn = Boolean(rs?.prevCond);
      const isArmed = Boolean(rs?.armed);
      const chk = card.querySelector('.resp-enable-chk');
      if (chk && chk.checked !== enabled) chk.checked = enabled;

      const condEl = card.querySelector('.resp-cond-pill');
      if (condEl) {
        condEl.style.borderColor = !enabled ? '#334155' : (isCondOn ? '#10b981' : '#334155');
        condEl.style.background = !enabled ? 'transparent' : (isCondOn ? 'rgba(16, 185, 129, 0.14)' : 'transparent');
        condEl.style.color = !enabled ? '#64748b' : (isCondOn ? '#6ee7b7' : '#cbd5e1');
      }
      const badgeEl = card.querySelector('.resp-fire-badge');
      if (badgeEl) {
        if (!enabled) {
          badgeEl.style.borderColor = '#334155';
          badgeEl.style.color = '#64748b';
          badgeEl.textContent = '⏸ 비활성';
        } else if (isArmed) {
          const remMs = Math.max(0, Math.round(Number(resp.delayMs ?? 0) - Number(rs?.pendingMs ?? 0)));
          badgeEl.style.borderColor = '#f59e0b';
          badgeEl.style.color = '#fbbf24';
          badgeEl.textContent = `⏱ ${remMs}ms`;
        } else if (fireCount > 0) {
          badgeEl.style.borderColor = '#10b981';
          badgeEl.style.color = '#34d399';
          badgeEl.textContent = `🟢 응답 ${fireCount}회`;
        } else {
          badgeEl.style.borderColor = '#334155';
          badgeEl.style.color = '#94a3b8';
          badgeEl.textContent = '대기';
        }
      }
    }

    for (const card of listEl.querySelectorAll('.sim-plant-card[data-plant-kind="rule"]')) {
      const idx = Number(card.dataset.ruleIdx);
      const rule = rules[idx];
      if (!rule) continue;
      const fwdDev = rule.fwdDev || rule.triggerDev;
      const revDev = rule.revDev || rule.revTriggerDev;
      const fwdOn = fwdDev ? simEngine.getBit(fwdDev) : false;
      const revOn = revDev ? simEngine.getBit(revDev) : false;
      const offOn = rule.offSensorDev ? simEngine.getBit(rule.offSensorDev) : false;
      const onOn = rule.onSensorDev ? simEngine.getBit(rule.onSensorDev) : false;
      const pct = Math.round((Number(rule.position) || 0) * 100);

      const fwdEl = card.querySelector('.plant-fwd');
      if (fwdEl) {
        if (rule.type === 'state') {
          const stObj = rule._state || {};
          const stTxt = Object.keys(stObj).slice(0, 3).map(k => `${k}:${Math.round((Number(stObj[k]) || 0) * 10) / 10}`).join(' ');
          fwdEl.style.borderColor = '#38bdf8';
          fwdEl.style.color = '#7dd3fc';
          fwdEl.textContent = stTxt || '상태 대기';
        } else if (rule.type === 'logic') {
          const outOn = Boolean(rule.position);
          fwdEl.style.borderColor = outOn ? '#10b981' : '#334155';
          fwdEl.style.color = outOn ? '#34d399' : '#94a3b8';
          fwdEl.textContent = `${rule.outDev || rule.onSensorDev || '-'}: ${outOn ? 'ON' : 'OFF'}`;
        } else {
          fwdEl.style.borderColor = fwdOn ? '#10b981' : '#334155';
          fwdEl.style.color = fwdOn ? '#34d399' : '#94a3b8';
          fwdEl.textContent = (rule.type === 'analog_ramp' || rule.type === 'axis')
            ? `상승(${fwdDev || '-'}): ${fwdOn ? 'ON' : 'OFF'}`
            : `구동(전진): ${fwdDev || '-'} ${fwdOn ? 'ON' : 'OFF'}`;
        }
      }
      const revEl = card.querySelector('.plant-rev');
      if (revEl && revDev) {
        revEl.style.borderColor = revOn ? '#f59e0b' : '#334155';
        revEl.style.color = revOn ? '#fbbf24' : '#94a3b8';
        revEl.textContent = (rule.type === 'analog_ramp' || rule.type === 'axis')
          ? `하강(${revDev}): ${revOn ? 'ON' : 'OFF'}`
          : `복귀(후진): ${revDev} ${revOn ? 'ON' : 'OFF'}`;
      }
      const offEl = card.querySelector('.plant-off');
      if (offEl && rule.offSensorDev) {
        offEl.style.borderColor = offOn ? '#38bdf8' : '#334155';
        offEl.style.color = offOn ? '#7dd3fc' : '#64748b';
        offEl.textContent = (rule.type === 'analog_ramp' || rule.type === 'axis') ? `하한(${rule.offSensorDev}): ${offOn ? 'ON' : 'OFF'}` : `원점(${rule.offSensorDev}): ${offOn ? 'ON' : 'OFF'}`;
      }
      const onEl = card.querySelector('.plant-on');
      if (onEl && rule.onSensorDev) {
        onEl.style.borderColor = onOn ? '#10b981' : '#334155';
        onEl.style.color = onOn ? '#34d399' : '#64748b';
        onEl.textContent = (rule.type === 'analog_ramp' || rule.type === 'axis') ? `상한(${rule.onSensorDev}): ${onOn ? 'ON' : 'OFF'}` : `전진단(${rule.onSensorDev}): ${onOn ? 'ON' : 'OFF'}`;
      }
      const fillEl = card.querySelector('.sim-piston-fill');
      if (fillEl) fillEl.style.width = `${pct}%`;
      const pctEl = card.querySelector('.plant-pct');
      if (pctEl) {
        if (rule.type === 'analog_ramp' || rule.type === 'axis') {
          const curVal = rule.wordDev ? simEngine.getWord(rule.wordDev) : Math.round(rule.currentVal ?? rule.minVal ?? 0);
          pctEl.textContent = `${rule.wordDev || 'D'}=${curVal}`;
        } else if (rule.type === 'state') {
          const outs = (Array.isArray(rule.outputs) ? rule.outputs : []).slice(0, 3).map(o => `${o.dev}:${simEngine.getBit(o.dev) ? 1 : 0}`).join(' ');
          pctEl.textContent = outs || `${pct}%`;
        } else {
          pctEl.textContent = `${pct}%`;
        }
      }
    }
  }

  /* =========================================================================
     Sub-Tab 4: Automated Sequence Test Runner + AI Scenario Integration
     ========================================================================= */
  function generateDefaultScenarioTemplate() {
    const disc = getDiscoveredDevices();
    const xStart = disc.inputs[0] || 'X0';
    const yOut = disc.outputs[0] || 'Y0';
    const firstRule = simEngine && simEngine.plantRules && simEngine.plantRules[0];
    if (firstRule && firstRule.onSensorDev) {
      return {
        name: `${firstRule.name || '설비'} 자동 시퀀스 검증`,
        dtMs: 100,
        durationMs: 2500,
        usePlant: true,
        events: [
          { atMs: 0, dev: xStart, value: 1 },
          { atMs: 300, dev: xStart, value: 0 }
        ],
        assertions: [
          { atMs: 200, dev: firstRule.triggerDev || yOut, op: '==', expected: 1, label: '구동 코일 ON 확인' },
          { atMs: (Number(firstRule.delayMs) || 500) + 400, dev: firstRule.onSensorDev, op: '==', expected: 1, label: '실린더 전진단 센서 도달 확인' }
        ]
      };
    }
    const tFirst = disc.timers[0];
    if (tFirst) {
      return {
        name: '기본 타이머 · 출력 시퀀스 테스트',
        dtMs: 100,
        durationMs: 3500,
        usePlant: true,
        events: [
          { atMs: 0, dev: xStart, value: 1 }
        ],
        assertions: [
          { atMs: 200, dev: yOut, op: '==', expected: 1, label: `${yOut} 초기 출력 확인` },
          { atMs: 3200, dev: tFirst, op: '==', expected: 1, label: `${tFirst} 타이머 완료 확인` }
        ]
      };
    }
    return {
      name: '기본 입출력 동작 검증',
      dtMs: 100,
      durationMs: 1000,
      usePlant: true,
      events: [
        { atMs: 0, dev: xStart, value: 1 },
        { atMs: 500, dev: xStart, value: 0 }
      ],
      assertions: [
        { atMs: 200, dev: yOut, op: '==', expected: 1, label: `${xStart} 입력 시 ${yOut} ON` }
      ]
    };
  }

  function renderScenarioTab() {
    const summaryEl = document.getElementById('sim-scen-summary');
    const resultsEl = document.getElementById('sim-scen-results');
    const toTraceBtn = document.getElementById('btn-sim-scen-to-trace');
    if (!summaryEl || !resultsEl) return;

    const res = simUiState.lastScenarioResult;
    if (toTraceBtn) toTraceBtn.disabled = !(res && res.traceBuffer && res.traceBuffer.length > 0);

    if (!res) {
      summaryEl.innerHTML = '<span style="color:#94a3b8;">좌측 시나리오 JSON을 편집하거나 AI로 자동 생성한 뒤 <strong>▶ 시나리오 실행</strong>을 눌러 주세요.</span>';
      resultsEl.innerHTML = '';
      return;
    }

    const badgeCls = res.passed ? 'sim-pass-badge' : 'sim-fail-badge';
    const badgeTxt = res.passed ? '✅ ALL PASS' : `❌ FAIL (${res.failCount}건 실패)`;
    summaryEl.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
        <span style="font-weight:700; color:#f8fafc;">${esc(res.name)}</span>
        <span class="${badgeCls}">${badgeTxt}</span>
      </div>
      <div style="font-size:11px; color:#94a3b8; margin-top:4px;">총 ${res.totalScans}스캔 (${(res.durationMs / 1000).toFixed(2)}s) 실행 · 통과 ${res.passCount} / 전체 ${res.results.length}건</div>
    `;

    if (res.results.length === 0) {
      resultsEl.innerHTML = '<div style="padding:12px; color:#fbbf24; font-size:12px;">assertions 배열에 검증 조건이 없습니다.</div>';
      return;
    }

    let html = '<table class="sim-scen-table"><thead><tr><th>시각</th><th>검증 항목</th><th>조건</th><th>실제값</th><th>결과</th></tr></thead><tbody>';
    for (const r of res.results) {
      html += `<tr>
        <td style="font-family:Consolas,monospace;">${r.evaluatedAtMs}ms</td>
        <td>${esc(r.label)}</td>
        <td style="font-family:Consolas,monospace; color:#38bdf8;">${esc(r.dev)} ${esc(r.op)} ${esc(r.expected)}</td>
        <td style="font-family:Consolas,monospace; font-weight:700;">${esc(r.actual)}</td>
        <td><span class="${r.passed ? 'sim-pass-badge' : 'sim-fail-badge'}">${r.passed ? 'PASS' : 'FAIL'}</span></td>
      </tr>`;
    }
    html += '</tbody></table>';
    resultsEl.innerHTML = html;
  }

  function executeScenarioJsonText() {
    if (!simEngine) return;
    const ta = document.getElementById('sim-scen-json');
    const errEl = document.getElementById('sim-scen-err');
    if (!ta) return;
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

    let parsed;
    try {
      parsed = JSON.parse(ta.value);
    } catch (err) {
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = 'JSON 문법 오류: ' + err.message;
      }
      return;
    }

    const h = host();
    if (h.syncCodeEditorToGridIfChanged) h.syncCodeEditorToGridIfChanged();
    if (h.saveActiveLayerState) h.saveActiveLayerState();
    const layers = h.getProgramLayers ? h.getProgramLayers() : [];
    const getIl = h.getDirectLayerIL || (() => 'END');

    const res = simEngine.runScenario(parsed, layers, getIl, resolveForLayer);
    simUiState.lastScenarioResult = res;
    renderScenarioTab();
    if (h.showToast) {
      h.showToast(
        res.passed ? `✅ 시나리오 테스트 통과 (${res.passCount}/${res.results.length})` : `❌ 시나리오 테스트 실패 (${res.failCount}건)`,
        res.passed ? '🧪' : '⚠️'
      );
    }
  }

  function getSimPlantState() {
    if (!simEngine) return { enabled: true, rules: [] };
    return {
      enabled: simEngine.plantEnabled !== false,
      rules: (simEngine.plantRules || []).map(({ position, currentVal, ...rest }) => ({ ...rest })),
      ...(simEngine.plantProcess ? { process: JSON.parse(JSON.stringify(simEngine.plantProcess)) } : {}),
      ...(simEngine.plantVisual ? { visual: JSON.parse(JSON.stringify(simEngine.plantVisual)) } : {}),
      ...(simEngine.plantControls ? { controls: JSON.parse(JSON.stringify(simEngine.plantControls)) } : {}),
      ...(simEngine.plantFlow ? { flow: JSON.parse(JSON.stringify(simEngine.plantFlow)) } : {}),
      ...(simEngine.plantResponders ? { responders: JSON.parse(JSON.stringify(simEngine.plantResponders)) } : {}),
      ...(simEngine.plantIoRoles ? { ioRoles: JSON.parse(JSON.stringify(simEngine.plantIoRoles)) } : {}),
      ...(simEngine.plantMeta ? { meta: JSON.parse(JSON.stringify(simEngine.plantMeta)) } : {})
    };
  }

  function setSimPlantState(plantState) {
    if (!simEngine) return;
    if (Array.isArray(plantState)) {
      plantState = { enabled: true, rules: plantState };
    }
    if (!plantState || typeof plantState !== 'object') return;
    if (typeof plantState.enabled === 'boolean') {
      simEngine.plantEnabled = plantState.enabled;
    }
    if (Array.isArray(plantState.rules)) {
      simEngine.plantRules = plantState.rules.map((r, idx) => ({
        ...r,
        id: r.id || ('plant_' + Date.now() + '_' + idx),
        enabled: r.enabled !== false,
        position: 0
      }));
    }
    simEngine.plantProcess = (plantState.process && typeof plantState.process === 'object')
      ? JSON.parse(JSON.stringify(plantState.process))
      : null;
    simEngine.plantVisual = (plantState.visual && typeof plantState.visual === 'object')
      ? JSON.parse(JSON.stringify(plantState.visual))
      : null;
    simEngine.plantControls = Array.isArray(plantState.controls)
      ? JSON.parse(JSON.stringify(plantState.controls)).map(c => (c && c.writes !== undefined ? { ...c, writes: normalizePlantWritesList(c.writes) } : c))
      : null;
    simEngine.plantFlow = (plantState.flow && typeof plantState.flow === 'object')
      ? JSON.parse(JSON.stringify(plantState.flow))
      : null;
    simEngine.plantResponders = Array.isArray(plantState.responders)
      ? JSON.parse(JSON.stringify(plantState.responders)).map(rp => (rp && rp.writes !== undefined ? { ...rp, writes: normalizePlantWritesList(rp.writes) } : rp))
      : null;
    simEngine.plantIoRoles = (plantState.ioRoles && typeof plantState.ioRoles === 'object' && !Array.isArray(plantState.ioRoles))
      ? JSON.parse(JSON.stringify(plantState.ioRoles))
      : null;
    simEngine.plantMeta = (plantState.meta && typeof plantState.meta === 'object')
      ? JSON.parse(JSON.stringify(plantState.meta))
      : null;
    simEngine.reset();
    const h = host();
    if (typeof simEngine.pruneStaleDevices === 'function') {
      const layers = h.getProgramLayers ? h.getProgramLayers() : [];
      const getIl = h.getDirectLayerIL || (() => 'END');
      simEngine.pruneStaleDevices(layers, getIl, resolveForLayer, simUiState.customDevices);
    }
    renderPlantTab();
    if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
  }

  function getSimScenarioData() {
    const ta = document.getElementById('sim-scen-json');
    if (!ta || !ta.value.trim()) return null;
    try {
      return JSON.parse(ta.value);
    } catch {
      return null;
    }
  }

  function setSimScenarioData(scenarioObjOrText, autoRun = false) {
    if (!scenarioObjOrText) return;
    const text = typeof scenarioObjOrText === 'string'
      ? scenarioObjOrText
      : JSON.stringify(scenarioObjOrText, null, 2);
    const ta = document.getElementById('sim-scen-json');
    if (ta) ta.value = text;
    simUiState.scenarioTextInitialized = true;
    if (autoRun) executeScenarioJsonText();
    else renderScenarioTab();
  }

  function loadAndRunAiScenario(scenarioObjOrJson) {
    const h = host();
    if (scenarioObjOrJson && typeof scenarioObjOrJson === 'object' && Array.isArray(scenarioObjOrJson.plantRules)) {
      setSimPlantState({ enabled: true, rules: scenarioObjOrJson.plantRules });
    }
    const text = typeof scenarioObjOrJson === 'string'
      ? scenarioObjOrJson
      : JSON.stringify(scenarioObjOrJson, null, 2);
    if (h.switchWorkspaceView) h.switchWorkspaceView('sim');
    switchSimSubTab('scenario');
    const ta = document.getElementById('sim-scen-json');
    if (ta) ta.value = text;
    simUiState.scenarioTextInitialized = true;
    executeScenarioJsonText();
  }

  /* =========================================================================
     Event Wiring
     ========================================================================= */
  function initSimEvents() {
    const h = host();
    const bind = h.safeAddListener || ((id, ev, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(ev, fn);
    });

    bind('btn-sim-run', 'click', startSimulation);
    bind('btn-sim-pause', 'click', () => pauseSimulation(false));
    bind('btn-sim-step', 'click', () => { pauseSimulation(false); runSingleSimulationScan(true, false); });
    bind('btn-sim-reset', 'click', resetSimulation);
    bind('btn-sim-refresh', 'click', () => refreshSimFromProject({ clearCustom: true, resetMemory: true, toast: true }));
    bind('btn-sim-toggle-sensors', 'click', () => {
      const grid = document.getElementById('sim-input-sensor-bits');
      const btn = document.getElementById('btn-sim-toggle-sensors');
      if (!grid || !btn) return;
      const hide = grid.style.display !== 'none';
      grid.style.display = hide ? 'none' : '';
      btn.textContent = hide ? '펼치기 ▾' : '접기 ▴';
    });
    bind('sim-interval-select', 'change', () => {
      simUiState.intervalMs = parseInt(document.getElementById('sim-interval-select')?.value || '100', 10) || 100;
      if (simUiState.running) {
        pauseSimulation(false);
        startSimulation();
      }
    });
    bind('btn-sim-layout-toggle', 'click', () => {
      simUiState.splitMode = simUiState.splitMode === 'sim-full' ? 'split' : 'sim-full';
      applySimSplitLayout();
      if (simUiState.splitMode !== 'sim-full' && h.renderGrid) {
        h.renderGrid(true);
      }
      window.dispatchEvent(new Event('resize'));
    });

    // Vertical Drag Resizer at Top Edge of Simulator Pane
    const simResizer = document.getElementById('sim-split-resizer');
    if (simResizer && !simResizer.dataset.bound) {
      simResizer.dataset.bound = '1';
      let draggingSimH = false;
      let startY = 0;
      let startGridH = 0;
      let availH = 600;
      simResizer.addEventListener('mousedown', (e) => {
        const ws = document.querySelector('.main-workspace');
        const gridEl = document.getElementById('grid-container');
        if (!ws || !gridEl || simUiState.splitMode === 'sim-full') return;
        e.preventDefault();
        draggingSimH = true;
        startY = e.clientY;
        startGridH = gridEl.getBoundingClientRect().height;
        const pouH = document.getElementById('pou-bar')?.getBoundingClientRect().height || 0;
        availH = Math.max(300, ws.getBoundingClientRect().height - pouH);
        simResizer.classList.add('dragging');
        document.body.style.cursor = 'ns-resize';
        document.body.style.userSelect = 'none';
      });
      window.addEventListener('mousemove', (e) => {
        if (!draggingSimH) return;
        const gridEl = document.getElementById('grid-container');
        if (!gridEl) return;
        const dy = e.clientY - startY;
        const nextPct = Math.max(18, Math.min(80, ((startGridH + dy) / availH) * 100));
        simUiState.splitGridPct = Math.round(nextPct * 10) / 10;
        gridEl.style.flex = `0 0 ${simUiState.splitGridPct}%`;
      });
      window.addEventListener('mouseup', () => {
        if (!draggingSimH) return;
        draggingSimH = false;
        simResizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        try {
          if (Number.isFinite(simUiState.splitGridPct)) {
            localStorage.setItem('gx_sim_split_pct', String(simUiState.splitGridPct));
          }
        } catch {}
        window.dispatchEvent(new Event('resize'));
      });
    }
    bind('btn-sim-bp-resume', 'click', startSimulation);
    bind('btn-sim-bp-clear-hit', 'click', () => {
      simUiState.lastBreakpointMsg = '';
      updateSimControlButtons();
      updateLadderSimMiniBar();
    });

    // Ladder Mini-Bar
    bind('btn-lbar-run', 'click', startSimulation);
    bind('btn-lbar-pause', 'click', () => pauseSimulation(false));
    bind('btn-lbar-step', 'click', () => { pauseSimulation(false); runSingleSimulationScan(true, false); });
    bind('btn-lbar-reset', 'click', resetSimulation);
    bind('btn-lbar-open-sim', 'click', () => {
      if (h.switchWorkspaceView) h.switchWorkspaceView('sim');
    });

    // Sub-tabs
    document.querySelectorAll('[data-sim-subtab]').forEach(btn => {
      btn.addEventListener('click', () => switchSimSubTab(btn.dataset.simSubtab));
    });

    // I/O + Breakpoints tab
    bind('sim-momentary-mode', 'change', renderSimulationPanel);
    const addInput = document.getElementById('sim-add-dev-input');
    const addDevFn = () => {
      const raw = (addInput?.value || '').trim().toUpperCase();
      const parsed = global.PlcSimParseDevice ? global.PlcSimParseDevice(raw) : null;
      if (!parsed) {
        if (h.showToast) h.showToast('올바른 디바이스를 입력하세요 (예: X10, M50, D100).', '⚠️');
        return;
      }
      simUiState.customDevices.add(parsed.norm);
      if (addInput) addInput.value = '';
      renderSimulationPanel();
    };
    bind('btn-sim-add-dev', 'click', addDevFn);
    if (addInput) {
      addInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addDevFn(); }
      });
    }

    bind('btn-sim-bp-add', 'click', () => {
      if (!simEngine) return;
      const devRaw = (document.getElementById('sim-bp-dev')?.value || '').trim().toUpperCase();
      const parsed = global.PlcSimParseDevice ? global.PlcSimParseDevice(devRaw) : null;
      if (!parsed) {
        if (h.showToast) h.showToast('올바른 브레이크포인트 디바이스를 입력하세요 (예: Y30, D0, T0).', '⚠️');
        return;
      }
      const op = document.getElementById('sim-bp-op')?.value || '==';
      const val = Number(document.getElementById('sim-bp-val')?.value ?? 1) || 0;
      simEngine.breakpoints.push({
        id: 'bp_' + Date.now(),
        dev: parsed.norm,
        op,
        value: val,
        enabled: true,
        edgeOnly: true,
        hitCount: 0,
        _prevMatched: false
      });
      renderBreakpointList();
    });
    bind('btn-sim-bp-clear', 'click', () => {
      if (!simEngine) return;
      simEngine.breakpoints = [];
      simUiState.lastBreakpointMsg = '';
      updateSimControlButtons();
      renderBreakpointList();
    });

    // Trace tab
    bind('sim-trace-enabled', 'change', (e) => {
      if (simEngine) simEngine.traceEnabled = e.target.checked;
    });
    bind('btn-sim-trace-auto', 'click', () => {
      if (!simEngine) return;
      simEngine.autoSelectTraceSignals(getDiscoveredDevices());
      renderTraceTab();
    });
    bind('btn-sim-trace-clear', 'click', () => {
      if (!simEngine) return;
      simEngine.clearTrace();
      simUiState.replayCursorIdx = null;
      renderTraceTab();
    });
    bind('btn-sim-trace-csv', 'click', () => {
      if (!simEngine || simEngine.traceBuffer.length === 0) {
        if (h.showToast) h.showToast('내보낼 타임차트 샘플이 없습니다.', '⚠️');
        return;
      }
      const csv = '\uFEFF' + simEngine.exportTraceCsv();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `PLC_Sampling_Trace_${Date.now()}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      if (h.showToast) h.showToast('📈 타임차트 CSV 파일을 다운로드했습니다.', '✅');
    });

    // Virtual Plant tab
    bind('sim-plant-enabled', 'change', (e) => {
      if (!simEngine) return;
      simEngine.plantEnabled = e.target.checked;
      if (simEngine.plantEnabled) simEngine.resetPlantState();
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-plant-auto', 'click', () => {
      if (!simEngine) return;
      const layers = h.getProgramLayers ? h.getProgramLayers() : [];
      const getIl = h.getDirectLayerIL || (() => 'END');
      const added = simEngine.autoSuggestPlantRules(layers, getIl, resolveForLayer, getSimDeviceComment);
      if (added.length > 0) stampPlantMetaToCurrentLadder();
      renderPlantTab();
      if (added.length > 0 && h.persistProject) h.persistProject();
      if (h.showToast) {
        h.showToast(
          added.length > 0 ? `✨ ${added.length}개의 가상 설비 링크를 자동 감지했습니다.` : '새로 감지된 실린더/센서 링크가 없습니다.',
          added.length > 0 ? '✅' : 'ℹ️'
        );
      }
    });
    bind('btn-sim-plant-preset-conveyor', 'click', () => {
      if (!simEngine) return;
      setSimPlantState(createDefaultConveyorProcessPreset());
      stampPlantMetaToCurrentLadder();
      updatePlantStaleIndicators();
      if (h.persistProject) h.persistProject();
      if (h.showToast) h.showToast('🏭 컨베이어 · 드릴 가공 · 재질 판별 2D 가상 설비를 적용했습니다.', '✅');
    });
    bind('btn-sim-plant-spawn-metal', 'click', () => {
      if (!simEngine) return;
      simEngine.spawnWorkpiece('metal');
      renderPlantTab();
      if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
      if (h.showToast) h.showToast('🔩 금속 공작물 1개를 매거진에 투입했습니다.', '✅');
    });
    bind('btn-sim-plant-spawn-nonmetal', 'click', () => {
      if (!simEngine) return;
      simEngine.spawnWorkpiece('nonmetal');
      renderPlantTab();
      if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
      if (h.showToast) h.showToast('📦 비금속 공작물 1개를 매거진에 투입했습니다.', '✅');
    });
    bind('btn-sim-plant-clear-wp', 'click', () => {
      if (!simEngine) return;
      simEngine.clearWorkpieces();
      renderPlantTab();
      if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
    });
    bind('btn-sim-plant-auto-refill', 'click', () => {
      if (!simEngine || !simEngine.plantProcess) return;
      const mags = (simEngine.plantProcess.stations || []).filter(s => s.type === 'magazine');
      if (mags.length === 0) return;
      const nextState = !mags.some(m => m.autoRefill);
      for (const m of mags) m.autoRefill = nextState;
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-plant-preset-cyl', 'click', () => {
      if (!simEngine) return;
      simEngine.plantRules.push({
        id: 'plant_' + Date.now(),
        name: `공압 실린더 #${simEngine.plantRules.length + 1}`,
        type: 'cylinder',
        triggerDev: 'Y21',
        revTriggerDev: '',
        delayMs: 500,
        offSensorDev: 'X2',
        onSensorDev: 'X3',
        enabled: true,
        position: 0
      });
      simEngine.resetPlantState();
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-plant-preset-delay', 'click', () => {
      if (!simEngine) return;
      simEngine.plantRules.push({
        id: 'plant_' + Date.now(),
        name: `컨베이어 도착 센서 #${simEngine.plantRules.length + 1}`,
        type: 'delay_link',
        triggerDev: 'Y0',
        revTriggerDev: '',
        delayMs: 800,
        offSensorDev: '',
        onSensorDev: 'X10',
        enabled: true,
        position: 0
      });
      simEngine.resetPlantState();
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-plant-ai-gen', 'click', triggerStage2AiPlantGeneration);
    bind('btn-sim-plant-clear', 'click', () => {
      if (!simEngine) return;
      simEngine.plantRules = [];
      simEngine.plantProcess = null;
      simEngine.plantVisual = null;
      simEngine.plantControls = null;
      simEngine.plantFlow = null;
      simEngine.plantResponders = null;
      simEngine.plantMeta = null;
      refreshSimFromProject({ clearCustom: false, resetMemory: true, toast: false });
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-plant-add', 'click', () => {
      if (!simEngine) return;
      const name = (document.getElementById('sim-plant-name')?.value || '').trim() || '사용자 설비 링크';
      const type = document.getElementById('sim-plant-type')?.value || 'cylinder';
      const trig = (document.getElementById('sim-plant-trig')?.value || '').trim().toUpperCase();
      const rev = (document.getElementById('sim-plant-rev')?.value || '').trim().toUpperCase();
      const delayMs = parseInt(document.getElementById('sim-plant-delay')?.value || '500', 10) || 500;
      const offSens = (document.getElementById('sim-plant-off-sens')?.value || '').trim().toUpperCase();
      const onSens = (document.getElementById('sim-plant-on-sens')?.value || '').trim().toUpperCase();
      if (!trig || (!offSens && !onSens)) {
        if (h.showToast) h.showToast('구동 출력(예: Y21)과 최소 1개의 센서 입력(예: X3)을 입력하세요.', '⚠️');
        return;
      }
      simEngine.plantRules.push({
        id: 'plant_' + Date.now(),
        name,
        type,
        triggerDev: trig,
        revTriggerDev: rev,
        delayMs,
        offSensorDev: offSens,
        onSensorDev: onSens,
        enabled: true,
        position: 0
      });
      simEngine.resetPlantState();
      renderPlantTab();
      if (h.persistProject) h.persistProject();
    });

    // Scenario Test tab
    bind('btn-sim-scen-run', 'click', executeScenarioJsonText);
    bind('btn-sim-scen-template', 'click', () => {
      const ta = document.getElementById('sim-scen-json');
      if (ta) ta.value = JSON.stringify(generateDefaultScenarioTemplate(), null, 2);
      simUiState.scenarioTextInitialized = true;
      if (h.persistProject) h.persistProject();
    });
    bind('btn-sim-scen-to-trace', 'click', () => {
      const res = simUiState.lastScenarioResult;
      if (!simEngine || !res || !res.traceBuffer) return;
      simEngine.traceSignals = [...(res.traceSignals || [])];
      simEngine.traceBuffer = res.traceBuffer.map(s => ({ ...s, values: { ...s.values } }));
      simUiState.replayCursorIdx = null;
      switchSimSubTab('trace');
    });
    bind('btn-sim-scen-ai', 'click', () => {
      if (!h.sendAiChatMessage) return;
      const panel = document.getElementById('ai-chat-panel');
      if (panel && !panel.classList.contains('open')) panel.classList.add('open');
      const prompt = [
        '현재 프로젝트의 전체 POU 회로를 분석하여 가상 설비(`sim/plant.json`)와 자동 시퀀스 테스트 시나리오(`sim/scenario.json`)를 작성 및 검증해줘.',
        '- events: 입력(X) 또는 강제조작(M) 타이밍 목록 [{ "atMs": 0, "dev": "X0", "value": 1 }]',
        '- assertions: 검증 조건 [{ "atMs": 500, "dev": "Y30", "op": "==", "expected": 1, "label": "설명" }] (op: ==, !=, >=, <=, >, <)',
        '- JSON 스키마: { "name": "...", "dtMs": 100, "durationMs": 3000, "usePlant": true, "events": [...], "assertions": [...] }'
      ].join('\n');
      h.sendAiChatMessage(prompt);
    });

    bind('btn-sim-view-2d', 'click', () => {
      simUiState.plantViewMode = '2d';
      simUiState.userPickedViewMode = true;
      renderPlantVisualScene();
    });
    bind('btn-sim-view-3d', 'click', () => {
      simUiState.plantViewMode = '3d';
      simUiState.userPickedViewMode = true;
      if (!global.__THREE_BUNDLE__ && global.__THREE_PROMISE__) {
        global.__THREE_PROMISE__.then(() => renderPlantVisualScene());
      } else {
        renderPlantVisualScene();
      }
    });
    bind('btn-sim-view-hmi', 'click', () => {
      simUiState.plantViewMode = 'hmi';
      simUiState.userPickedViewMode = true;
      renderPlantVisualScene();
    });
    bind('btn-sim-3d-iso', 'click', () => { if (plant3dCtrl) plant3dCtrl.setCameraMode('iso'); });
    bind('btn-sim-3d-top', 'click', () => { if (plant3dCtrl) plant3dCtrl.setCameraMode('top'); });
    bind('btn-sim-3d-fit', 'click', () => { if (plant3dCtrl) plant3dCtrl.fitCamera(); });
    bind('btn-sim-3d-follow', 'click', () => { if (plant3dCtrl && plant3dCtrl.stopFollow) plant3dCtrl.stopFollow(); });
    bind('chk-sim-3d-labels', 'change', (e) => {
      const wrap3d = document.getElementById('sim-plant-3d-wrap');
      if (wrap3d) wrap3d.classList.toggle('hide-labels', !e.target.checked);
    });
    bind('chk-sim-3d-tags', 'change', (e) => {
      const wrap3d = document.getElementById('sim-plant-3d-wrap');
      if (wrap3d) wrap3d.classList.toggle('hide-tags', !e.target.checked);
    });
    bind('chk-sim-3d-physics', 'change', (e) => {
      if (plant3dCtrl && plant3dCtrl.setPhysicsOverlay) {
        plant3dCtrl.setPhysicsOverlay(Boolean(e.target.checked));
      }
    });
    bind('chk-sim-belt-motion', 'change', (e) => {
      simUiState.beltMotionEnabled = Boolean(e.target.checked);
      renderPlantVisualScene();
    });
    bind('sim-plant-svg-wrap', 'click', (e) => {
      const hit = e.target && e.target.closest ? e.target.closest('.plant-branch-hit') : null;
      if (hit && hit.dataset.branchKey) {
        simUiState.selectedBranchKey = hit.dataset.branchKey;
        simUiState.branchInspectorOpen = true;
        renderPlantOperatorBar();
        renderPlantVisualScene();
      }
    });
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', () => { if (typeof plant3dResize === 'function') plant3dResize(); });
    }

    // Built-in Real-Time Modbus TCP Bridge Control & Sync Loop (default Client -> Factory I/O Server 127.0.0.1:502)
    const modbusState = {
      running: false, role: 'client', host: '127.0.0.1', port: 502, timer: null, inFlight: false, pendingFlush: false,
      clientCount: 0, rxCount: 0, txCount: 0, mapCount: 0, lastError: '', diagnostics: null,
      prevExtBits: new Map(), prevExtWords: new Map()
    };
    const updateModbusBridgeUi = (errMsg = '') => {
      const btn = document.getElementById('btn-sim-modbus-toggle');
      const roleEl = document.getElementById('sim-modbus-role');
      const hostEl = document.getElementById('sim-modbus-host');
      const portEl = document.getElementById('sim-modbus-port');
      const stEl = document.getElementById('sim-modbus-status');
      const mapEl = document.getElementById('sim-fio-map-status');
      const diffEl = document.getElementById('sim-fio-plant-diff');
      const diag = modbusState.diagnostics;
      if (btn) {
        btn.className = modbusState.running ? 'btn btn-success' : 'btn btn-outline';
        btn.textContent = modbusState.running
          ? (modbusState.role === 'client' ? `🔌 FIO 연결: ON (${modbusState.host}:${modbusState.port})` : `🔌 Modbus 서버: ON (:${modbusState.port})`)
          : '🔌 Factory I/O 연결: OFF';
        btn.style.borderColor = modbusState.running ? '#10b981' : '#64748b';
        btn.style.color = modbusState.running ? '#fff' : '#cbd5e1';
      }
      if (roleEl) roleEl.disabled = modbusState.running;
      if (hostEl) {
        hostEl.disabled = modbusState.running;
        hostEl.style.display = modbusState.role === 'server' ? 'none' : '';
      }
      if (portEl) portEl.disabled = modbusState.running;
      const mapTag = modbusState.mapCount > 0 ? ` · 매핑 ${modbusState.mapCount}개` : '';

      const missingCnt = Number(diag?.missingPlcCount || 0);
      const conflictCnt = Array.isArray(diag?.addressConflicts) ? diag.addressConflicts.length : 0;
      const pouUnmappedCnt = Array.isArray(diag?.pouUnmappedIo) ? diag.pouUnmappedIo.length : 0;
      const diagTips = [];
      if (diag?.sceneDetected) {
        diagTips.push(`씬: ${diag.sceneFile} (전체 ${diag.sceneTotalBindings} · PLC지정 ${diag.scenePlcBoundCount} · 매핑일치 ${diag.sceneMatchedCount} · 예비핀 ${diag.sceneUnassignedCount})`);
      }
      if (missingCnt > 0 && Array.isArray(diag?.missingPlcTags)) {
        diagTips.push(`누락 태그(${missingCnt}): ${diag.missingPlcTags.slice(0, 8).join(', ')}${missingCnt > 8 ? ' ...' : ''}`);
      }
      if (conflictCnt > 0) {
        diagTips.push(`주소 충돌(${conflictCnt}): ${diag.addressConflicts.slice(0, 4).join(' | ')}`);
      }
      if (pouUnmappedCnt > 0) {
        diagTips.push(`POU 미매핑 I/O(${pouUnmappedCnt}): ${diag.pouUnmappedIo.slice(0, 8).join(', ')}`);
      }
      if (diag?.plantDiff?.summary) {
        diagTips.push(`설비 구조 비교: ${diag.plantDiff.summary}`);
      }

      if (mapEl) {
        if (diag?.sceneDetected) {
          const cov = `${diag.sceneMatchedCount}/${diag.scenePlcBoundCount}`;
          if (missingCnt > 0 || conflictCnt > 0 || pouUnmappedCnt > 0) {
            const parts = [];
            if (missingCnt > 0) parts.push(`누락 ${missingCnt}개(${(diag.missingPlcTags || []).slice(0, 5).join(', ')})`);
            if (conflictCnt > 0) parts.push(`주소충돌 ${conflictCnt}건`);
            if (pouUnmappedCnt > 0) parts.push(`POU 미매핑 ${pouUnmappedCnt}개(${(diag.pouUnmappedIo || []).slice(0, 5).join(', ')})`);
            mapEl.textContent = `⚠️ ${diag.sceneFile} 커버리지 ${cov} (예비핀 ${diag.sceneUnassignedCount}) — ${parts.join(' · ')}`;
            mapEl.style.color = '#fbbf24';
          } else {
            mapEl.textContent = `✅ ${diag.sceneFile} 매핑 ${cov} 완료 (총 ${modbusState.mapCount}개 · 미배선 예비핀 ${diag.sceneUnassignedCount}개)`;
            mapEl.style.color = '#34d399';
          }
        } else {
          mapEl.textContent = modbusState.mapCount > 0
            ? `✅ AI 자동 매핑 적용 중 (${modbusState.mapCount}개 포인트: projects/current/sim/modbus_map.json)`
            : '📄 커스텀 번지(예: X1510/Y1504)는 채팅에 .factoryio · 캡쳐 · .py 첨부 시 AI가 자동 매핑합니다.';
          mapEl.style.color = modbusState.mapCount > 0 ? '#34d399' : '#94a3b8';
        }
        mapEl.title = diagTips.join('\n');
      }
      if (diffEl) {
        if (diag?.plantDiff?.hasScene && diag.plantDiff.hasMismatch && diag.plantDiff.summary) {
          diffEl.style.display = 'block';
          diffEl.style.color = '#fbbf24';
          diffEl.textContent = `📐 설비 구조 불일치: ${diag.plantDiff.summary}`;
        } else if (diag?.plantDiff?.hasScene && diag.plantDiff.summary) {
          diffEl.style.display = 'block';
          diffEl.style.color = '#34d399';
          diffEl.textContent = `📐 설비 구조 일치: ${diag.plantDiff.summary}`;
        } else {
          diffEl.style.display = 'none';
        }
      }
      if (stEl) {
        const warnBadge = (missingCnt > 0 || conflictCnt > 0)
          ? ` · ⚠️누락${missingCnt}${conflictCnt > 0 ? `/충돌${conflictCnt}` : ''}`
          : (diag?.sceneDetected ? ` · 커버 ${diag.sceneMatchedCount}/${diag.scenePlcBoundCount}` : '');
        if (errMsg) {
          stEl.textContent = errMsg;
          stEl.style.color = '#f87171';
        } else if (modbusState.running) {
          stEl.textContent = `연결 ${modbusState.clientCount} · RX ${modbusState.rxCount}/TX ${modbusState.txCount}${mapTag}${warnBadge}`;
          stEl.style.color = (missingCnt > 0 || conflictCnt > 0) ? '#fbbf24' : (modbusState.clientCount > 0 ? '#34d399' : '#fbbf24');
        } else {
          stEl.textContent = modbusState.mapCount > 0 ? `매핑 ${modbusState.mapCount}개${warnBadge}` : 'OFF';
          stEl.style.color = (missingCnt > 0 || conflictCnt > 0) ? '#fbbf24' : '#64748b';
        }
        stEl.title = diagTips.join('\n') || stEl.textContent;
      }
    };
    const syncModbusBridgeOnce = async () => {
      if (!modbusState.running || !simEngine || typeof fetch !== 'function') return;
      if (modbusState.inFlight) {
        modbusState.pendingFlush = true;
        return;
      }
      modbusState.inFlight = true;
      try {
        const bitsPayload = {};
        if (simEngine.bits && typeof simEngine.bits.entries === 'function') {
          for (const [k, v] of simEngine.bits.entries()) bitsPayload[k] = v ? 1 : 0;
        }
        const wordsPayload = {};
        if (simEngine.words && typeof simEngine.words.entries === 'function') {
          for (const [k, v] of simEngine.words.entries()) wordsPayload[k] = Number(v) & 0xFFFF;
        }
        const res = await fetch('http://127.0.0.1:18080/modbus/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bits: bitsPayload,
            words: wordsPayload,
            mapping: Array.isArray(simUiState.ioMapping) && simUiState.ioMapping.length > 0 ? simUiState.ioMapping : undefined
          })
        });
        if (res.ok) {
          const d = await res.json();
          if (d && d.status === 'ok') {
            modbusState.running = Boolean(d.running);
            if (d.role) modbusState.role = d.role;
            modbusState.clientCount = Number(d.clientCount || 0);
            modbusState.rxCount = Number(d.rxCount || 0);
            modbusState.txCount = Number(d.txCount || 0);
            if (typeof d.mapCount === 'number') modbusState.mapCount = d.mapCount;
            modbusState.lastError = d.lastError || '';
            if (modbusState.clientCount === 0) {
              modbusState.prevExtBits.clear();
              modbusState.prevExtWords.clear();
            }
            if (Array.isArray(d.writes) && d.writes.length > 0) {
              let changedCount = 0;
              for (const w of d.writes) {
                if (!w || !w.dev) continue;
                const upDev = String(w.dev).toUpperCase();
                if (w.isBit) {
                  const nextBool = Number(w.value) !== 0;
                  if (modbusState.prevExtBits.get(upDev) === nextBool) continue;
                  modbusState.prevExtBits.set(upDev, nextBool);
                  simEngine.setBit(upDev, nextBool);
                  changedCount++;
                } else {
                  const nextNum = Number(w.value);
                  if (modbusState.prevExtWords.get(upDev) === nextNum) continue;
                  modbusState.prevExtWords.set(upDev, nextNum);
                  simEngine.setWord(upDev, nextNum);
                  changedCount++;
                }
              }
              if (changedCount > 0) {
                renderPlantVisualScene();
                if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
              }
            }
            if (typeof syncExternalLinkRouting === 'function') syncExternalLinkRouting();
            updateModbusBridgeUi(d.lastError || '');
          }
        }
      } catch {
        // Ignore transient offline errors during polling
      } finally {
        modbusState.inFlight = false;
        if (modbusState.pendingFlush) {
          modbusState.pendingFlush = false;
          setTimeout(syncModbusBridgeOnce, 0);
        }
      }
    };
    const flushModbusBridge = () => {
      if (!modbusState.running) return;
      if (modbusState.inFlight) modbusState.pendingFlush = true;
      else syncModbusBridgeOnce();
    };
    const startModbusSyncLoop = () => {
      if (modbusState.timer && typeof clearInterval === 'function') clearInterval(modbusState.timer);
      modbusState.timer = (typeof setInterval === 'function') ? setInterval(syncModbusBridgeOnce, 120) : null;
      return syncModbusBridgeOnce();
    };
    const stopModbusSyncLoop = () => {
      if (modbusState.timer) {
        if (typeof clearInterval === 'function') clearInterval(modbusState.timer);
        modbusState.timer = null;
      }
    };
    const toggleModbusBridge = async () => {
      if (typeof fetch !== 'function') return;
      const roleEl = document.getElementById('sim-modbus-role');
      const hostEl = document.getElementById('sim-modbus-host');
      const portEl = document.getElementById('sim-modbus-port');
      const role = roleEl?.value || modbusState.role || 'client';
      const hostIp = hostEl?.value?.trim() || modbusState.host || '127.0.0.1';
      const desiredPort = Math.max(1, Math.min(65535, parseInt(portEl?.value || String(modbusState.port || 502), 10) || 502));
      const action = modbusState.running ? 'stop' : 'start';
      try {
        const res = await fetch('http://127.0.0.1:18080/modbus/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, role, host: hostIp, port: desiredPort })
        });
        const d = await res.json();
        if (d && d.status === 'ok') {
          modbusState.running = Boolean(d.running);
          modbusState.role = d.role || role;
          modbusState.host = d.host || hostIp;
          modbusState.port = Number(d.port || desiredPort);
          modbusState.clientCount = Number(d.clientCount || 0);
          modbusState.rxCount = Number(d.rxCount || 0);
          modbusState.txCount = Number(d.txCount || 0);
          if (typeof d.mapCount === 'number') modbusState.mapCount = d.mapCount;
          if (d.diagnostics) modbusState.diagnostics = d.diagnostics;
          modbusState.lastError = d.lastError || '';
          if (roleEl) roleEl.value = modbusState.role;
          if (hostEl && d.host) hostEl.value = d.host;
          if (portEl) portEl.value = String(modbusState.port);
          modbusState.prevExtBits.clear();
          modbusState.prevExtWords.clear();
          if (modbusState.running) {
            await startModbusSyncLoop();
            if (!simUiState.running) startSimulation();
          } else {
            stopModbusSyncLoop();
          }
          updateModbusBridgeUi(modbusState.lastError);
          if (typeof syncExternalLinkRouting === 'function') syncExternalLinkRouting();
          if (h.showToast) {
            h.showToast(modbusState.running ? `🔌 Factory I/O (${modbusState.role}) 연결 · PLC ▶ RUN 실행 중` : '🔌 Factory I/O Modbus 중지됨', modbusState.running ? '✅' : 'ℹ️');
          }
        } else {
          modbusState.lastError = d?.message || '오류';
          updateModbusBridgeUi(modbusState.lastError);
          if (h.showToast) h.showToast(`Modbus 오류: ${d?.message || '시작 실패'}`, '⚠️');
        }
      } catch (err) {
        updateModbusBridgeUi('백엔드 오프라인');
        if (h.showToast) h.showToast('Modbus 브릿지는 GXClipboardBridge.exe 실행 시 활성화됩니다.', '⚠️');
      }
    };
    bind('btn-sim-modbus-toggle', 'click', toggleModbusBridge);
    bind('sim-modbus-role', 'change', (e) => {
      modbusState.role = e.target.value || 'client';
      updateModbusBridgeUi();
    });
    if (typeof fetch === 'function') {
      fetch('http://127.0.0.1:18080/modbus/status')
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          if (!d || d.status !== 'ok') return;
          modbusState.running = Boolean(d.running);
          if (d.role) modbusState.role = d.role;
          if (d.host) modbusState.host = d.host;
          if (d.port) modbusState.port = Number(d.port);
          modbusState.clientCount = Number(d.clientCount || 0);
          modbusState.rxCount = Number(d.rxCount || 0);
          modbusState.txCount = Number(d.txCount || 0);
          if (typeof d.mapCount === 'number') modbusState.mapCount = d.mapCount;
          if (d.diagnostics) modbusState.diagnostics = d.diagnostics;
          modbusState.lastError = d.lastError || '';
          const roleEl = document.getElementById('sim-modbus-role');
          const hostEl = document.getElementById('sim-modbus-host');
          const portEl = document.getElementById('sim-modbus-port');
          if (roleEl) roleEl.value = modbusState.role;
          if (hostEl) hostEl.value = modbusState.host;
          if (portEl && d.port) portEl.value = String(d.port);
          if (modbusState.running) {
            startModbusSyncLoop();
            if (!simUiState.running) startSimulation();
          }
          updateModbusBridgeUi(modbusState.lastError);
        })
        .catch(() => {});
    }
    bind('btn-sim-fio-sync-map', 'click', async () => {
      if (typeof fetch !== 'function') return;
      try {
        const res = await fetch('http://127.0.0.1:18080/project/import-factoryio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ applyPlantSkeleton: false })
        });
        const d = await res.json();
        if (d && d.status === 'ok') {
          if (d.diagnostics) {
            modbusState.diagnostics = d.diagnostics;
            if (typeof d.diagnostics.mapCount === 'number') modbusState.mapCount = d.diagnostics.mapCount;
          }
          updateModbusBridgeUi(modbusState.lastError);
          if (h.showToast) {
            const s = d.sync || {};
            h.showToast(`🔄 .factoryio 자동 매핑 완료: ${s.mapCount ?? modbusState.mapCount}개 (추가 ${s.addedCount ?? 0} · 갱신 ${s.updatedCount ?? 0})`, '✅');
          }
        } else if (h.showToast) {
          h.showToast(d?.message || '.factoryio 파일이 없습니다.', '⚠️');
        }
      } catch {
        if (h.showToast) h.showToast('GXClipboardBridge 백엔드 연결이 필요합니다.', '⚠️');
      }
    });
    bind('btn-sim-fio-clear-scene', 'click', async () => {
      if (typeof fetch !== 'function') return;
      try {
        const res = await fetch('http://127.0.0.1:18080/project/import-factoryio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clear: true })
        });
        const d = await res.json();
        if (d && d.status === 'ok') {
          if (d.diagnostics) modbusState.diagnostics = d.diagnostics;
          updateModbusBridgeUi(modbusState.lastError);
          if (h.showToast) h.showToast('🧹 .factoryio 씬 연결을 해제했습니다.', 'ℹ️');
        }
      } catch {
        if (h.showToast) h.showToast('GXClipboardBridge 백엔드 연결이 필요합니다.', '⚠️');
      }
    });
    const resetModbusExtCache = () => {
      modbusState.prevExtBits.clear();
      modbusState.prevExtWords.clear();
      flushModbusBridge();
    };
    global.GxModbusBridge = { getState: () => ({ ...modbusState }), toggle: toggleModbusBridge, syncOnce: syncModbusBridgeOnce, flush: flushModbusBridge, resetExtCache: resetModbusExtCache };

    // Zero-Config Auto-Routing & GX Works2 / Real PLC External Link
    const gxLinkState = {
      connected: false,
      protocol: 'mc3e',
      host: '127.0.0.1',
      port: 5000,
      station: 1,
      pollMs: 100,
      rxCount: 0,
      txCount: 0,
      lastError: '',
      timer: null,
      inFlight: false,
      prevExtBits: new Map(),
      prevExtWords: new Map()
    };

    const syncExternalLinkRouting = () => {
      const fioConnected = Boolean(modbusState.running && modbusState.clientCount > 0 && !modbusState.lastError);
      const gxConnected = Boolean(gxLinkState.connected && !gxLinkState.lastError);
      if (simEngine) {
        simEngine.plantSourceMode = simUiState.linkMode || 'auto';
        simEngine.externalLinkStatus = { factoryio: fioConnected, gx: gxConnected };
      }
      return { fioConnected, gxConnected };
    };

    const updateGxLinkUi = () => {
      const { fioConnected, gxConnected } = syncExternalLinkRouting();
      const topSt = document.getElementById('sim-gx-link-status');
      const modalSt = document.getElementById('sim-gx-modal-status');
      const btn = document.getElementById('btn-sim-gx-connect');
      let autoBadge = '🏭 자동: 내장 단독';
      if (simUiState.linkMode === 'auto') {
        if (gxConnected && fioConnected) autoBadge = '🔄 자동: GX + Factory I/O 동시연동';
        else if (gxConnected) autoBadge = '🔄 자동: GX + 내장설비';
        else if (fioConnected) autoBadge = '🔄 자동: 내장PLC + Factory I/O';
      } else if (simUiState.linkMode === 'factoryio_modbus') {
        autoBadge = fioConnected ? '🌐 Factory I/O 연동중' : '🏭 Factory I/O 미연결 → 내장대기';
      } else if (simUiState.linkMode === 'gx_external') {
        autoBadge = gxConnected ? '🔌 GX/실기PLC 연동중' : '🏭 GX 미연결';
      }
      const txt = gxLinkState.lastError
        ? `⚠️ ${gxLinkState.lastError} (내장 자동전환)`
        : (gxLinkState.connected
            ? `🟢 ${gxLinkState.protocol === 'mx_component' ? `MX#${gxLinkState.station}` : `MC3E ${gxLinkState.host}:${gxLinkState.port}`} (RX ${gxLinkState.rxCount}/TX ${gxLinkState.txCount})`
            : autoBadge);
      if (topSt) {
        topSt.style.display = '';
        topSt.textContent = simUiState.linkMode === 'auto' ? autoBadge : txt;
        topSt.style.color = gxLinkState.lastError ? '#fbbf24' : ((gxConnected || fioConnected) ? '#34d399' : '#94a3b8');
      }
      const modInline = document.getElementById('sim-modbus-inline-bar');
      if (modInline) {
        modInline.style.opacity = simUiState.linkMode === 'internal' ? '0.55' : '1';
      }
      const extNotice = document.getElementById('sim-plant-ext-notice');
      if (extNotice) {
        if (simUiState.linkMode === 'factoryio_modbus' || (simUiState.linkMode === 'auto' && fioConnected)) {
          extNotice.style.display = 'block';
          extNotice.textContent = fioConnected
            ? '🌐 현재 Factory I/O(Modbus)가 연결되어 외부 설비가 X/D 입력을 구동합니다. (상단 연동 바에서 모드 전환 가능)'
            : '🌐 Factory I/O 전용 모드가 선택되어 있습니다. 상단 연동 바에서 Factory I/O 연결을 켜거나 내장 모드로 전환하세요.';
        } else if (simUiState.linkMode === 'gx_external' || (simUiState.linkMode === 'auto' && gxConnected)) {
          extNotice.style.display = 'block';
          extNotice.textContent = '🔌 현재 GX Works2 / 실기 PLC 연동 모드가 활성 상태입니다. 외부 Y/D 출력으로 설비를 구동합니다.';
        } else {
          extNotice.style.display = 'none';
        }
      }
      if (modalSt) {
        modalSt.textContent = txt;
        modalSt.style.color = gxLinkState.lastError ? '#f87171' : (gxLinkState.connected ? '#34d399' : '#94a3b8');
      }
      if (btn) {
        btn.textContent = gxLinkState.connected ? '⏹️ 실시간 연동 중지' : '🔌 실시간 연동 시작';
        btn.className = gxLinkState.connected ? 'btn btn-danger' : 'btn btn-success';
      }
    };

    const applyPlantLinkMode = (mode) => {
      const m = (mode === 'internal' || mode === 'factoryio_modbus' || mode === 'gx_external') ? mode : 'auto';
      simUiState.linkMode = m;
      syncExternalLinkRouting();
      const sel = document.getElementById('sim-link-mode-select');
      if (sel && sel.value !== m) sel.value = m;
      updateGxLinkUi();
      if (m === 'factoryio_modbus' && !modbusState.running) {
        toggleModbusBridge();
      } else if (m === 'gx_external' && !gxLinkState.connected) {
        const modal = document.getElementById('sim-ext-link-modal');
        if (modal) modal.style.display = 'flex';
      }
      if (h.showToast) {
        const msg = m === 'auto'
          ? '🤖 자동 모드: GX Works2·Factory I/O 동시 연동, 미연결 시 자동으로 내장 모드로 전환됩니다.'
          : (m === 'factoryio_modbus'
              ? '🌐 Factory I/O 전용 모드: 외부 입력은 Modbus에서 받고, 내부 래더로 출력을 구동합니다.'
              : (m === 'gx_external'
                  ? '🔌 GX Works2 / 실기 PLC 전용 모드: 외부 Y/D로 가상설비를 구동합니다.'
                  : '🏭 내장 가상설비 단독 모드로 고정되었습니다.'));
        h.showToast(msg, '✅');
      }
    };

    const syncGxLinkOnce = async () => {
      if (!gxLinkState.connected || gxLinkState.inFlight || !simEngine || typeof fetch !== 'function') return;
      gxLinkState.inFlight = true;
      try {
        const bitsOut = {};
        if (simEngine.bits) {
          for (const [k, v] of simEngine.bits.entries()) {
            if (/^X/i.test(k)) bitsOut[k] = v ? 1 : 0;
          }
        }
        const wordsOut = {};
        if (simEngine.words) {
          for (const [k, v] of simEngine.words.entries()) {
            if (/^D/i.test(k)) wordsOut[k] = Number(v) & 0xFFFF;
          }
        }
        const res = await fetch('http://127.0.0.1:18080/plc/link/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bits: bitsOut, words: wordsOut })
        });
        if (res.status === 404) {
          gxLinkState.connected = false;
          gxLinkState.lastError = '백엔드 미지원 (.NET 8 SDK 재빌드 필요)';
          if (gxLinkState.timer) { clearInterval(gxLinkState.timer); gxLinkState.timer = null; }
          updateGxLinkUi();
          return;
        }
        const d = await res.json();
        if (d && d.status === 'ok') {
          gxLinkState.rxCount = Number(d.rxCount || 0);
          gxLinkState.txCount = Number(d.txCount || 0);
          gxLinkState.lastError = d.lastError || '';
          if (Array.isArray(d.reads)) {
            for (const r of d.reads) {
              if (!r || !r.dev) continue;
              const upDev = String(r.dev).toUpperCase();
              if (r.isBit) {
                const nextBool = Number(r.value) !== 0;
                if (gxLinkState.prevExtBits.get(upDev) === nextBool) continue;
                gxLinkState.prevExtBits.set(upDev, nextBool);
                simEngine.setBit(upDev, nextBool);
              } else {
                const nextNum = Number(r.value);
                if (gxLinkState.prevExtWords.get(upDev) === nextNum) continue;
                gxLinkState.prevExtWords.set(upDev, nextNum);
                simEngine.setWord(upDev, nextNum);
              }
            }
          }
          const { fioConnected } = syncExternalLinkRouting();
          if (!fioConnected) {
            simEngine.stepPlant(gxLinkState.pollMs || 100);
          }
          renderPlantVisualScene();
          if (simUiState.activeSubTab === 'io') renderIoAndBreakpointTab();
        } else if (d?.message) {
          gxLinkState.lastError = d.message;
        }
      } catch {
        gxLinkState.lastError = '브릿지 연결 오류';
      } finally {
        gxLinkState.inFlight = false;
        updateGxLinkUi();
      }
    };

    const toggleGxLink = async () => {
      if (typeof fetch !== 'function') return;
      const protocol = document.getElementById('sim-gx-protocol')?.value || 'mc3e';
      const hostIp = document.getElementById('sim-gx-host')?.value?.trim() || '127.0.0.1';
      const port = parseInt(document.getElementById('sim-gx-port')?.value || '5000', 10) || 5000;
      const station = parseInt(document.getElementById('sim-gx-station')?.value || '1', 10) || 1;
      const pollMs = Math.max(40, Math.min(2000, parseInt(document.getElementById('sim-gx-poll')?.value || '100', 10) || 100));
      const action = gxLinkState.connected ? 'stop' : 'start';
      try {
        const res = await fetch('http://127.0.0.1:18080/plc/link/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, protocol, host: hostIp, port, logicalStationNo: station, pollMs })
        });
        if (res.status === 404) {
          gxLinkState.lastError = '백엔드 미지원 (.NET 8 SDK 재빌드 필요)';
          updateGxLinkUi();
          if (h.showToast) h.showToast('GX Works2 연동 백엔드(Program.cs)는 .NET 8 SDK 재빌드 후 활성화됩니다.', '⚠️');
          return;
        }
        const d = await res.json();
        if (d && d.status === 'ok') {
          gxLinkState.connected = Boolean(d.connected);
          gxLinkState.protocol = d.protocol || protocol;
          gxLinkState.host = d.host || hostIp;
          gxLinkState.port = Number(d.port || port);
          gxLinkState.station = Number(d.logicalStationNo || station);
          gxLinkState.pollMs = Number(d.pollMs || pollMs);
          gxLinkState.lastError = d.lastError || '';
          if (gxLinkState.timer) { clearInterval(gxLinkState.timer); gxLinkState.timer = null; }
          if (gxLinkState.connected) {
            if (simUiState.linkMode === 'internal' || simUiState.linkMode === 'factoryio_modbus') {
              applyPlantLinkMode('auto');
            }
            gxLinkState.timer = setInterval(syncGxLinkOnce, gxLinkState.pollMs);
            syncGxLinkOnce();
          }
          updateGxLinkUi();
        } else {
          gxLinkState.lastError = d?.message || '연결 실패';
          updateGxLinkUi();
        }
      } catch {
        gxLinkState.lastError = '브릿지 서버 미연결';
        updateGxLinkUi();
      }
    };

    bind('sim-link-mode-select', 'change', (e) => applyPlantLinkMode(e.target.value));
    bind('btn-sim-link-modal', 'click', () => {
      const m = document.getElementById('sim-ext-link-modal');
      const hint = document.getElementById('sim-fio-port-hint');
      if (hint) hint.textContent = String(modbusState.port || 502);
      updateGxLinkUi();
      if (m) m.style.display = 'flex';
    });
    bind('sim-gx-modal-close', 'click', () => {
      const m = document.getElementById('sim-ext-link-modal');
      if (m) m.style.display = 'none';
    });
    bind('btn-sim-gx-connect', 'click', toggleGxLink);
    global.GxPlcLink = {
      getState: () => ({ ...gxLinkState, linkMode: simUiState.linkMode }),
      applyMode: applyPlantLinkMode,
      resetExtCache: () => { gxLinkState.prevExtBits.clear(); gxLinkState.prevExtWords.clear(); }
    };

    if (global.__pendingSimState) {
      const pending = global.__pendingSimState;
      delete global.__pendingSimState;
      if (pending.plant) setSimPlantState(pending.plant);
      if (pending.scenario) setSimScenarioData(pending.scenario, false);
      if ('hmi' in pending && global.GxHmiPanel) global.GxHmiPanel.setConfig(pending.hmi || null);
    }

    applySimSplitLayout();
    updateLadderSimMiniBar();
  }

  /* =========================================================================
     Factory I/O 3D Toolkit & Live PLC-Driven Renderer (Three.js 0.160.0)
     ========================================================================= */
  function updatePlantViewModeButtons(activeMode, threeReady) {
    const b2d = document.getElementById('btn-sim-view-2d');
    const b3d = document.getElementById('btn-sim-view-3d');
    const bhmi = document.getElementById('btn-sim-view-hmi');
    const titleEl = document.getElementById('sim-plant-monitor-title');
    if (b2d) b2d.className = activeMode === '2d' ? 'btn btn-primary sim-view-btn' : 'btn btn-outline sim-view-btn';
    if (b3d) {
      b3d.className = activeMode === '3d' ? 'btn btn-primary sim-view-btn' : 'btn btn-outline sim-view-btn';
      b3d.title = threeReady ? '3D 실시간 가상 설비 뷰' : '3D 엔진 로딩 중 또는 WebGL 미지원';
    }
    if (bhmi) bhmi.className = activeMode === 'hmi' ? 'btn btn-primary sim-view-btn' : 'btn btn-outline sim-view-btn';
    if (titleEl) {
      titleEl.textContent = activeMode === 'hmi'
        ? '🖥️ 범용 HMI 터치패널 모니터'
        : (activeMode === '3d' ? '🧊 3D 실시간 가상 설비 모니터' : '🏭 2D 실시간 가상 설비 모니터');
    }
  }

  function buildAutoFallbackHmiConfig() {
    const snap = simEngine?.getPlantSnapshot ? simEngine.getPlantSnapshot() : {};
    const controls = Array.isArray(snap?.controls) ? snap.controls : [];
    const visWidgets = Array.isArray(snap?.visual?.widgets) ? snap.visual.widgets : [];
    const disc = getDiscoveredDevices();
    const mainWidgets = [];
    const alarmItems = [];

    for (const c of controls) {
      if (!c) continue;
      const cType = String(c.type || '').toLowerCase();
      if (cType === 'clear_items') continue;
      if (cType === 'stack_light') {
        if (c.greenDev) mainWidgets.push({ type: 'lamp', label: '운전중', dev: c.greenDev, color: '#22c55e', span: 3 });
        if (c.redDev) alarmItems.push({ dev: c.redDev, text: '적색 경보', level: 'danger' });
        if (c.yellowDev) alarmItems.push({ dev: c.yellowDev, text: '황색 주의/만차', level: 'warning' });
        continue;
      }
      if (!c.dev) continue;
      if (cType === 'estop') alarmItems.push({ dev: c.dev, text: c.label || '비상정지', level: 'danger', activeLow: String(c.contact || '').toUpperCase() === 'NC' });
      if (cType === 'number') {
        mainWidgets.push({ type: 'numeric', label: c.label || c.dev, dev: c.dev, writable: true, span: 3 });
      } else {
        const mode = (cType === 'toggle' || cType === 'estop') ? 'toggle' : 'momentary';
        mainWidgets.push({ type: 'button', label: c.label || c.dev, dev: c.dev, mode, color: c.color || 'primary', writes: c.writes, span: 3 });
      }
    }

    for (const w of visWidgets) {
      if (!w) continue;
      if (w.type === 'lamp' && w.dev) {
        mainWidgets.push({ type: 'lamp', label: w.label || w.dev, dev: w.dev, color: w.color || '#22c55e', span: 3 });
      } else if (w.type === 'gauge' && w.valueDev) {
        mainWidgets.push({ type: 'gauge', label: w.label || w.valueDev, dev: w.valueDev, min: Number(w.min ?? 0), max: Number(w.max ?? 100), span: 4 });
      } else if (w.type === 'numeric' && w.dev) {
        mainWidgets.push({ type: 'numeric', label: w.label || w.dev, dev: w.dev, writable: Boolean(w.writable), span: 3 });
      }
    }

    if (mainWidgets.length === 0) {
      const opInputs = disc.inputs.filter(d => classifyInputDeviceRole(d) === 'operator').slice(0, 8);
      for (const d of opInputs) {
        mainWidgets.push({ type: 'button', label: getSimDeviceComment(d) || d, dev: d, mode: 'toggle', color: 'primary', span: 3 });
      }
      for (const y of disc.outputs.slice(0, 8)) {
        mainWidgets.push({ type: 'lamp', label: getSimDeviceComment(y) || y, dev: y, color: '#22c55e', span: 3 });
      }
    }
    if (alarmItems.length > 0) {
      mainWidgets.unshift({ type: 'alarm_banner', label: '설비 알람 모니터', items: alarmItems, span: 12 });
    }
    const flowRacks = Array.isArray(snap?.flow?.racks) ? snap.flow.racks.filter(r => r && r.id) : [];
    for (const rk of flowRacks) {
      mainWidgets.push({
        type: 'rack_grid',
        label: rk.name || rk.id || '에이징 창고 랙',
        rows: Math.max(1, Number(rk.rows || 4)),
        cols: Math.max(1, Number(rk.cols || 6)),
        idBaseDev: rk.idBaseDev || '',
        lockBaseDev: rk.lockBaseDev || '',
        tempBaseDev: rk.tempBaseDev || '',
        tempThreshold: Number(rk.tempThreshold ?? 380),
        selectTargetDev: rk.selectTargetDev || '',
        span: 12
      });
    }
    if (mainWidgets.length === 0) {
      mainWidgets.push({ type: 'section', label: '감지된 디바이스가 없습니다. 래더를 작성하거나 "🤖 AI로 HMI 생성"을 눌러 주세요.', span: 12 });
    }

    const ioWidgets = [];
    if (disc.words.length > 0) {
      ioWidgets.push({ type: 'section', label: '데이터 레지스터 모니터 · 설정 (클릭해 값 입력)', span: 12 });
      for (const w of disc.words.slice(0, 16)) {
        ioWidgets.push({ type: 'numeric', label: getSimDeviceComment(w) || w, dev: w, writable: true, span: 3 });
      }
    }
    if (disc.outputs.length > 0) {
      ioWidgets.push({ type: 'section', label: '출력 상태 (Y)', span: 12 });
      for (const y of disc.outputs.slice(0, 16)) {
        ioWidgets.push({ type: 'lamp', label: getSimDeviceComment(y) || y, dev: y, color: '#38bdf8', span: 3 });
      }
    }

    const pages = [{ id: 'main', name: '1. 메인 운전', cols: 12, widgets: mainWidgets }];
    if (ioWidgets.length > 0) {
      pages.push({ id: 'io', name: '2. 레지스터 · 출력', cols: 12, widgets: ioWidgets });
    }
    return { version: 1, title: '자동 생성 HMI 패널', theme: 'got_dark', pages, _isAutoFallback: true };
  }

  function renderHmiScreen(forceRebuild = false) {
    const wrap = document.getElementById('sim-plant-hmi-wrap');
    if (!wrap) return;
    const cfg = (simUiState.hmiConfig && Array.isArray(simUiState.hmiConfig.pages) && simUiState.hmiConfig.pages.length > 0)
      ? simUiState.hmiConfig
      : buildAutoFallbackHmiConfig();
    const pages = cfg.pages || [];
    if (!pages.some(p => p && p.id === simUiState.hmiActivePageId)) {
      simUiState.hmiActivePageId = pages[0]?.id || 'main';
    }
    const activePage = pages.find(p => p && p.id === simUiState.hmiActivePageId) || pages[0];
    const renderKey = JSON.stringify({
      title: cfg.title,
      fallback: Boolean(cfg._isAutoFallback),
      pageId: activePage?.id,
      pageCount: pages.length,
      wCount: activePage?.widgets?.length || 0,
      linkMode: simUiState.linkMode
    });
    if (!forceRebuild && simUiState.hmiRenderKey === renderKey && wrap.firstElementChild) {
      updateHmiLiveValues();
      return;
    }
    simUiState.hmiRenderKey = renderKey;
    wrap.innerHTML = '';

    const panel = document.createElement('div');
    panel.className = 'hmi-panel';

    const header = document.createElement('div');
    header.className = 'hmi-header';
    const leftHdr = document.createElement('div');
    leftHdr.style.cssText = 'display:flex; align-items:center; gap:8px; flex-wrap:wrap;';
    const titleEl = document.createElement('span');
    titleEl.className = 'hmi-title';
    titleEl.textContent = `🖥️ ${cfg.title || '범용 HMI 패널'}${cfg._isAutoFallback ? ' (자동 기본 구성)' : ''}`;
    leftHdr.appendChild(titleEl);

    const srcBadge = document.createElement('span');
    srcBadge.id = 'hmi-link-badge';
    srcBadge.className = 'sim-link-status-pill';
    srcBadge.textContent = '내장 PLC';
    leftHdr.appendChild(srcBadge);

    const tabs = document.createElement('div');
    tabs.className = 'hmi-page-tabs';
    for (const pg of pages) {
      if (!pg) continue;
      const tb = document.createElement('button');
      tb.type = 'button';
      tb.className = pg.id === activePage?.id ? 'btn btn-primary' : 'btn btn-outline';
      tb.style.cssText = 'padding:3px 9px; font-size:11px;';
      tb.textContent = pg.name || pg.id;
      tb.addEventListener('click', () => {
        simUiState.hmiActivePageId = pg.id;
        renderHmiScreen(true);
      });
      tabs.appendChild(tb);
    }
    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.id = 'btn-hmi-ai-gen';
    aiBtn.className = 'btn btn-success';
    aiBtn.style.cssText = 'padding:3px 9px; font-size:11px;';
    aiBtn.textContent = '🤖 AI로 HMI 생성';
    aiBtn.addEventListener('click', () => {
      const hObj = host();
      if (typeof hObj.toggleAiChatPanel === 'function') hObj.toggleAiChatPanel(true);
      if (typeof hObj.sendAiChatMessage === 'function') {
        hObj.sendAiChatMessage('현재 프로젝트의 전체 POU 래더·코멘트·sim/modbus_map.json을 분석해서 GT Designer/GP-Pro 스타일의 다중 페이지 범용 HMI 화면(sim/hmi.json — 메인 운전·수동 조작·알람/카운터 페이지, button/lamp/numeric/gauge/alarm_banner 위젯)을 생성해줘.');
      }
    });
    tabs.appendChild(aiBtn);

    header.appendChild(leftHdr);
    header.appendChild(tabs);
    panel.appendChild(header);

    const grid = document.createElement('div');
    grid.className = 'hmi-grid';
    const widgets = Array.isArray(activePage?.widgets) ? activePage.widgets : [];

    for (const w of widgets) {
      if (!w || !w.type) continue;
      const wType = String(w.type).toLowerCase();
      const span = Math.max(1, Math.min(12, Number(w.span ?? (wType === 'alarm_banner' || wType === 'section' ? 12 : 3))));
      const dev = String(w.dev || '').trim().toUpperCase();
      const box = document.createElement('div');
      box.className = 'hmi-widget';
      box.style.gridColumn = w.col ? `${Math.max(1, Math.min(12, Number(w.col)))} / span ${span}` : `span ${span}`;
      box._hmiWidget = w;

      if (wType === 'section') {
        box.className = 'hmi-section';
        box.textContent = w.label || '';
      } else if (wType === 'alarm_banner') {
        box.className = 'hmi-widget hmi-alarm';
        box.textContent = '🟢 정상 운전 (알람 없음)';
      } else if (wType === 'button') {
        const mode = String(w.mode || 'momentary').toLowerCase();
        const tone = String(w.color || 'primary').toLowerCase();
        box.className = `hmi-widget hmi-btn tone-${tone}`;
        box.innerHTML = `<span>${esc(w.label || dev || 'BTN')}</span><span style="font-size:10px; color:#94a3b8; font-family:Consolas,monospace;">${esc(mode === 'page' ? `→ ${w.targetPage || ''}` : `${dev} (${mode})`)}</span>`;
        const applyExtraWrites = () => {
          if (Array.isArray(w.writes) && simEngine) {
            for (const wr of w.writes) {
              if (!wr || !wr.dev) continue;
              const wd = String(wr.dev).trim().toUpperCase();
              const wv = Number(wr.val ?? 0);
              if (/^(?:SD|SW|ZR|FD|[DWRZ]|TN|CN)/i.test(wd)) simEngine.setWord(wd, wv);
              else simEngine.setBit(wd, wv !== 0);
            }
          }
        };
        if (mode === 'page') {
          box.addEventListener('click', () => {
            if (w.targetPage) {
              simUiState.hmiActivePageId = String(w.targetPage);
              renderHmiScreen(true);
            }
          });
        } else if (mode === 'momentary' && dev) {
          const press = () => {
            if (!simEngine) return;
            applyExtraWrites();
            simEngine.setBit(dev, true);
            updateHmiLiveValues();
            global.GxModbusBridge?.flush?.();
          };
          const release = () => {
            if (!simEngine) return;
            simEngine.setBit(dev, false);
            updateHmiLiveValues();
            global.GxModbusBridge?.flush?.();
          };
          box.addEventListener('mousedown', press);
          box.addEventListener('mouseup', release);
          box.addEventListener('mouseleave', release);
          box.addEventListener('touchstart', (e) => { e.preventDefault(); press(); }, { passive: false });
          box.addEventListener('touchend', release);
        } else if (dev) {
          box.addEventListener('click', () => {
            if (!simEngine) return;
            applyExtraWrites();
            if (mode === 'set') simEngine.setBit(dev, true);
            else if (mode === 'rst') simEngine.setBit(dev, false);
            else simEngine.setBit(dev, !simEngine.getBit(dev));
            updateHmiLiveValues();
            global.GxModbusBridge?.flush?.();
          });
        }
      } else if (wType === 'lamp') {
        box.className = 'hmi-widget hmi-lamp';
        box.style.setProperty('--lamp-color', w.color || '#22c55e');
        box.innerHTML = `<span class="hmi-lamp-dot"></span><div style="display:flex; flex-direction:column; gap:1px;"><span style="font-size:12px; font-weight:700; color:#e2e8f0;">${esc(w.label || dev)}</span><span style="font-size:10px; color:#64748b; font-family:Consolas,monospace;">${esc(dev)}</span></div>`;
      } else if (wType === 'numeric') {
        const writable = Boolean(w.writable);
        box.className = `hmi-widget hmi-num${writable ? ' writable' : ''}`;
        box.innerHTML = `
          <div style="display:flex; justify-content:space-between; font-size:11px; color:#94a3b8;">
            <span>${esc(w.label || dev)}</span>
            <span style="font-family:Consolas,monospace;">${esc(dev)}${writable ? ' ✏️' : ''}</span>
          </div>
          <div class="hmi-num-val">0${w.unit ? ` ${esc(w.unit)}` : ''}</div>
        `;
        if (writable && dev) {
          box.addEventListener('click', () => {
            if (box.querySelector('input')) return;
            const valEl = box.querySelector('.hmi-num-val');
            const scale = Number(w.scale ?? 1) || 1;
            const curRaw = simEngine ? Number(simEngine.getWord(dev) || 0) : 0;
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.className = 'form-control';
            inp.style.cssText = 'padding:2px 6px; font-size:13px; font-family:Consolas,monospace;';
            inp.value = String(scale === 1 ? curRaw : +(curRaw * scale).toFixed(2));
            if (valEl) valEl.style.display = 'none';
            box.appendChild(inp);
            inp.focus();
            inp.select();
            let done = false;
            const commit = (apply) => {
              if (done) return;
              done = true;
              if (apply && simEngine) {
                const parsed = Number(inp.value);
                if (Number.isFinite(parsed)) {
                  simEngine.setWord(dev, Math.round(parsed / scale));
                  global.GxModbusBridge?.flush?.();
                }
              }
              if (inp.isConnected) inp.remove();
              if (valEl) valEl.style.display = '';
              updateHmiLiveValues();
            };
            inp.addEventListener('click', (e) => e.stopPropagation());
            inp.addEventListener('keydown', (e) => {
              if (e.key === 'Enter') { e.preventDefault(); commit(true); }
              else if (e.key === 'Escape') { e.preventDefault(); commit(false); }
            });
            inp.addEventListener('blur', () => commit(true));
          });
        }
      } else if (wType === 'gauge' || wType === 'bar') {
        box.className = 'hmi-widget hmi-gauge';
        box.innerHTML = `
          <div style="display:flex; justify-content:space-between; font-size:11px; color:#94a3b8;">
            <span>${esc(w.label || dev)}</span>
            <span class="hmi-num-val" style="font-size:12px;">0${w.unit ? ` ${esc(w.unit)}` : ''}</span>
          </div>
          <div class="hmi-gauge-bar"><div class="hmi-gauge-fill"></div></div>
        `;
      } else if (wType === 'multi_state') {
        box.innerHTML = `
          <div style="display:flex; justify-content:space-between; font-size:11px; color:#94a3b8;">
            <span>${esc(w.label || dev)}</span>
            <span style="font-family:Consolas,monospace;">${esc(dev)}</span>
          </div>
          <div class="hmi-multistate-badge" data-hmi-ms-badge>-</div>
        `;
      } else if (wType === 'rack_grid') {
        const rows = Math.max(1, Math.min(12, Number(w.rows ?? 4)));
        const cols = Math.max(1, Math.min(16, Number(w.cols ?? 6)));
        const total = rows * cols;
        const selTarget = String(w.selectTargetDev || '').trim().toUpperCase();
        box.innerHTML = `
          <div class="hmi-rack-hdr">
            <span style="font-weight:700;">${esc(w.label || '창고 랙 상태')} (${rows}×${cols})</span>
            <span class="hmi-rack-summary" data-hmi-rack-summary style="font-family:Consolas,monospace; color:#7dd3fc;">적재 0/${total}</span>
          </div>
          <div class="hmi-rack-grid" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr));"></div>
        `;
        const rg = box.querySelector('.hmi-rack-grid');
        for (let si = 0; si < total; si++) {
          const cell = document.createElement('div');
          cell.className = `hmi-rack-cell${selTarget ? ' clickable' : ''}`;
          cell.dataset.slotIndex = String(si);
          cell.innerHTML = `<div>#${si + 1}</div><div class="hmi-rack-cell-st">빈칸</div>`;
          if (selTarget) {
            cell.title = `클릭 시 ${selTarget}에 칸 번호 ${si + 1} 입력`;
            cell.addEventListener('click', () => {
              if (!simEngine) return;
              simEngine.setWord(selTarget, si + 1);
              updateHmiLiveValues();
              global.GxModbusBridge?.flush?.();
            });
          }
          rg.appendChild(cell);
        }
      } else if (wType === 'text') {
        box.innerHTML = `<div style="font-size:12px; color:#cbd5e1;">${esc(w.label || w.text || '')}</div>`;
      }
      grid.appendChild(box);
    }

    panel.appendChild(grid);
    wrap.appendChild(panel);
    updateHmiLiveValues();
  }

  function resolveHmiOffsetDev(baseDev, offset) {
    const raw = String(baseDev || '').trim().toUpperCase();
    const m = raw.match(/^(SM|SD|SB|SW|ZR|TN|CN|TS|TC|CS|CC|[XYMLBRDWFTCS])([0-9A-F]+)$/);
    if (!m) return '';
    const p = m[1];
    const isHex = p === 'X' || p === 'Y' || p === 'B' || p === 'W' || p === 'SB' || p === 'SW';
    const baseNum = parseInt(m[2], isHex ? 16 : 10);
    if (!Number.isFinite(baseNum)) return '';
    const idx = baseNum + Math.max(0, Number(offset) || 0);
    return p + (isHex ? idx.toString(16).toUpperCase() : String(idx));
  }

  function formatHmiSlotText(idVal, tempVal, isLocked, isFever) {
    if (isLocked) return '🔒 LOCK';
    if (isFever) return `🔥 ${tempVal}`;
    if (idVal > 0) return `#${idVal}`;
    return '빈칸';
  }

  function updateHmiLiveValues() {
    const wrap = document.getElementById('sim-plant-hmi-wrap');
    if (!wrap || wrap.style.display === 'none' || !simEngine) return;
    const badge = document.getElementById('hmi-link-badge');
    if (badge) {
      const fioOn = Boolean(simEngine.externalLinkStatus?.factoryio);
      const gxOn = Boolean(simEngine.externalLinkStatus?.gx);
      badge.textContent = (fioOn && gxOn) ? '🔄 GX + Factory I/O' : (fioOn ? '🌐 Factory I/O Modbus' : (gxOn ? '🔌 GX/실기 PLC' : '🏭 내장 PLC'));
      badge.style.color = (fioOn || gxOn) ? '#34d399' : '#94a3b8';
    }
    const boxes = wrap.querySelectorAll('.hmi-widget');
    for (const box of boxes) {
      const w = box._hmiWidget;
      if (!w) continue;
      const wType = String(w.type || '').toLowerCase();
      const dev = String(w.dev || '').trim().toUpperCase();
      if (wType === 'button' || wType === 'lamp') {
        if (dev) {
          const isOn = Boolean(simEngine.getBit(dev));
          box.classList.toggle('on', isOn);
        }
      } else if (wType === 'numeric') {
        if (dev) {
          const valEl = box.querySelector('.hmi-num-val');
          if (valEl && !box.querySelector('input')) {
            const scale = Number(w.scale ?? 1) || 1;
            const raw = Number(simEngine.getWord(dev) || 0);
            const scaled = scale === 1 ? String(raw) : (raw * scale).toFixed(1);
            valEl.textContent = `${scaled}${w.unit ? ` ${w.unit}` : ''}`;
          }
        }
      } else if (wType === 'gauge' || wType === 'bar') {
        if (dev) {
          const scale = Number(w.scale ?? 1) || 1;
          const min = Number(w.min ?? 0);
          const max = Math.max(min + 1, Number(w.max ?? 100));
          const val = Number(simEngine.getWord(dev) || 0) * scale;
          const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
          const valEl = box.querySelector('.hmi-num-val');
          const fillEl = box.querySelector('.hmi-gauge-fill');
          if (valEl) valEl.textContent = `${scale === 1 ? Math.round(val) : val.toFixed(1)}${w.unit ? ` ${w.unit}` : ''}`;
          if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;
        }
      } else if (wType === 'multi_state') {
        if (dev) {
          const msBadge = box.querySelector('[data-hmi-ms-badge]');
          if (msBadge) {
            const raw = Number(simEngine.getWord(dev) || 0);
            let spec = null;
            if (Array.isArray(w.states)) {
              spec = w.states.find(s => s && Number(s.value) === raw) || null;
            } else if (w.states && typeof w.states === 'object') {
              spec = w.states[String(raw)] ?? null;
            }
            const label = (spec && typeof spec === 'object') ? (spec.label ?? String(raw)) : (spec != null ? String(spec) : String(raw));
            const col = (spec && typeof spec === 'object' && spec.color) ? String(spec.color) : '#64748b';
            msBadge.textContent = label;
            msBadge.style.borderColor = col;
            msBadge.style.color = (spec && typeof spec === 'object' && spec.color) ? col : '#e2e8f0';
          }
        }
      } else if (wType === 'rack_grid') {
        const rows = Math.max(1, Math.min(12, Number(w.rows ?? 4)));
        const cols = Math.max(1, Math.min(16, Number(w.cols ?? 6)));
        const total = rows * cols;
        const tempTh = Number(w.tempThreshold ?? 380);
        let occCount = 0;
        let lockCount = 0;
        let feverCount = 0;
        const cells = box.querySelectorAll('.hmi-rack-cell');
        cells.forEach((cell, si) => {
          const idDev = w.idBaseDev ? resolveHmiOffsetDev(w.idBaseDev, si) : '';
          const lockDev = w.lockBaseDev ? resolveHmiOffsetDev(w.lockBaseDev, si) : '';
          const tempDev = w.tempBaseDev ? resolveHmiOffsetDev(w.tempBaseDev, si) : '';
          const idVal = idDev ? Number(simEngine.getWord(idDev) || 0) : 0;
          const lockVal = lockDev ? Number(simEngine.getWord(lockDev) || 0) : 0;
          const tempVal = tempDev ? Number(simEngine.getWord(tempDev) || 0) : 0;
          const isLocked = lockVal !== 0;
          const isFever = !isLocked && tempVal > tempTh;
          const isOcc = idVal > 0;
          if (isOcc) occCount++;
          if (isLocked) lockCount++;
          if (isFever) feverCount++;
          cell.classList.toggle('locked', isLocked);
          cell.classList.toggle('fever', isFever);
          cell.classList.toggle('occ', !isLocked && !isFever && isOcc);
          const stEl = cell.querySelector('.hmi-rack-cell-st');
          if (stEl) stEl.textContent = formatHmiSlotText(idVal, tempVal, isLocked, isFever);
        });
        const sumEl = box.querySelector('[data-hmi-rack-summary]');
        if (sumEl) {
          sumEl.textContent = `적재 ${occCount}/${total} · 🔒LOCK ${lockCount} · 🔥발열 ${feverCount}`;
        }
      } else if (wType === 'alarm_banner') {
        const items = Array.isArray(w.items) ? w.items : [];
        const active = [];
        for (const it of items) {
          if (!it || !it.dev) continue;
          const b = Boolean(simEngine.getBit(String(it.dev).trim().toUpperCase()));
          const tripped = it.activeLow ? !b : b;
          if (tripped) active.push(`${it.text || it.dev}(${it.dev})`);
        }
        box.classList.toggle('active', active.length > 0);
        box.textContent = active.length > 0
          ? `🚨 알람 발생 (${active.length}건): ${active.join(' · ')}`
          : '🟢 정상 운전 (활성 알람 없음)';
      }
    }
  }

  function computePlant3DLayoutSpec(snap) {
    const flow = snap?.flow || null;
    const vis = snap?.visual || {};
    const controls = Array.isArray(snap?.controls) ? snap.controls : [];
    const sceneCfg = vis.scene3d || {};
    const pxPerMeter = Math.max(15, Number(sceneCfg.pxPerMeter || 40));

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const expandPt = (px, py) => {
      const x = Number(px), y = Number(py);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    const tracksRaw = Array.isArray(flow?.tracks) ? flow.tracks.filter(t => t && t.id) : [];
    for (const tr of tracksRaw) {
      for (const p of getFlowGeomPoints(tr)) expandPt(p.x, p.y);
    }
    const racksRaw = Array.isArray(flow?.racks) ? flow.racks.filter(r => r && r.id) : [];
    for (const rk of racksRaw) {
      const cols = Math.max(1, Number(rk.cols) || 6);
      const rows = Math.max(1, Number(rk.rows) || 4);
      const cellW = Math.max(20, Number(rk.cellW) || 46);
      const cellH = Math.max(20, Number(rk.cellH) || 34);
      const gap = Math.max(2, Number(rk.gap) || 4);
      const rx = Number(rk.x ?? 380);
      const ry = Number(rk.y ?? 40);
      expandPt(rx, ry);
      expandPt(rx + 20 + cols * (cellW + gap), ry + 34 + rows * (cellH + gap));
    }
    const moversRaw = Array.isArray(flow?.movers) ? flow.movers.filter(m => m && m.id) : [];
    for (const mv of moversRaw) {
      if (mv.homeX !== undefined && mv.homeY !== undefined) expandPt(mv.homeX, mv.homeY);
    }
    const widgetsRaw = Array.isArray(vis?.widgets) ? vis.widgets.filter(Boolean) : [];
    for (const w of widgetsRaw) {
      expandPt(w.x ?? 0, w.y ?? 0);
      expandPt((w.x ?? 0) + (w.w ?? 60), (w.y ?? 0) + (w.h ?? 60));
    }

    if (!Number.isFinite(minX)) { minX = 0; maxX = 800; minY = 0; maxY = 400; }
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const toX = (px) => (Number(px || 0) - midX) / pxPerMeter;
    const toZ = (py) => (Number(py || 0) - midY) / pxPerMeter;

    const spawnTrackIds = new Set(
      controls.filter(c => c && String(c.type || '').toLowerCase() === 'spawn' && c.trackId).map(c => c.trackId)
    );

    const trackMapRaw = new Map(tracksRaw.map(t => [t.id, t]));
    const respondersAll = Array.isArray(snap?.responders) ? snap.responders : (Array.isArray(simEngine?.plantResponders) ? simEngine.plantResponders : []);
    const tracks = tracksRaw.map((tr, trIdx) => {
      const pts2d = getFlowGeomPoints(tr);
      const pts3d = pts2d.map(p => ({ x: toX(p.x), z: toZ(p.y) }));
      const beltLift = (trIdx % 8) * 0.0005;
      const beltY = 0.50 + beltLift;
      const kind = tr.kind
        ? String(tr.kind).toLowerCase()
        : (/roller|입고점|출고|crane.*(in|out)/i.test(`${tr.id} ${tr.name || ''}`) ? 'roller' : 'belt');
      const sampleAt = (uRaw) => {
        const sp = sampleFlowTrackUi(pts2d, Number(uRaw ?? 0.5));
        const len = Math.hypot(sp.dx, sp.dy) || 1;
        return { x: toX(sp.x), z: toZ(sp.y), tx: sp.dx / len, tz: sp.dy / len, rawX: sp.x, rawY: sp.y, nx2d: -sp.dy / len, ny2d: sp.dx / len };
      };
      const pickClearSideSign = (sp) => {
        let minP = Infinity, minM = Infinity;
        for (const ot of tracksRaw) {
          if (!ot || ot.id === tr.id) continue;
          minP = Math.min(minP, pointDistToTrackSegs2d(sp.rawX + sp.nx2d * 40, sp.rawY + sp.ny2d * 40, ot));
          minM = Math.min(minM, pointDistToTrackSegs2d(sp.rawX - sp.nx2d * 40, sp.rawY - sp.ny2d * 40, ot));
        }
        return minP >= minM ? 1 : -1;
      };
      const stoppers = (Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []))
        .filter(Boolean)
        .map((stp, idx) => {
          const s = sampleAt(stp.at ?? 0.5);
          const isPusher = String(stp.kind || '').toLowerCase() === 'pusher' || /푸셔|pusher/i.test(`${stp.id || ''} ${stp.name || ''}`);
          const sideSign = pickClearSideSign(s);
          return { ...stp, id: stp.id || `${tr.id}_stp_${idx}`, kind: isPusher ? 'pusher' : 'stopper', sideSign, beltY, ...s };
        });
      const sensors = (Array.isArray(tr.sensors) ? tr.sensors : []).filter(Boolean).map((sn, idx) => {
        const s = sampleAt(sn.at ?? 0.5);
        const rawTxt = `${sn.id || ''} ${sn.name || ''} ${sn.kind || ''}`;
        const sKind = sn.kind ? String(sn.kind).toLowerCase()
          : (/rfid/i.test(rawTxt) ? 'rfid' : (/vision|비전|cam/i.test(rawTxt) ? 'vision' : 'diffuse'));
        return { ...sn, id: sn.id || `${tr.id}_sens_${idx}`, kind: sKind, beltY, ...s };
      });
      const effStations = getEffectiveTrackStations(tr, tracksRaw, respondersAll);
      const stations = effStations.map((st, idx) => {
        const s = sampleAt(st.at ?? 0.5);
        const sKind = st.kind ? String(st.kind).toLowerCase()
          : (/rfid/i.test(st.name || '') ? 'rfid' : (/vision|비전/i.test(st.name || '') ? 'vision' : 'tester'));
        const sideSign = st.side === 'right' ? 1 : (st.side === 'left' ? -1 : pickClearSideSign(s));
        return { ...st, id: st.id || `${tr.id}_st_${idx}`, kind: sKind, sideSign, beltY, ...s };
      });
      const branches = (Array.isArray(tr.branches) ? tr.branches : []).filter(Boolean).map((br, idx) => {
        const brAt = Number(br.at ?? 0.5);
        const s = sampleAt(brAt);
        const bKind = inferBranchKindUi(tr, br);
        const sidePushSign = resolveBranchMountSideSign(pts2d, br, tracksRaw, trackMapRaw);
        return { ...br, id: br.id || `${tr.id}_br_${idx}`, kind: bKind, sidePushSign, beltY, ...s };
      });
      const firstPt = pts3d[0] || { x: 0, z: 0 };
      const lastPt = pts3d[pts3d.length - 1] || firstPt;
      const isQuarantine = Boolean(tr.sink && /격리|quarantine|iso/i.test(`${tr.sink} ${tr.id} ${tr.name || ''}`));
      return {
        raw: tr,
        id: tr.id,
        name: tr.name || tr.id,
        kind,
        beltLift,
        beltY,
        pts3d,
        firstPt,
        lastPt,
        width: Number(tr.width3d || 0.68),
        hasEmitter: spawnTrackIds.has(tr.id),
        hasRemover: Boolean(tr.sink),
        sink: tr.sink || '',
        isQuarantine,
        stoppers,
        sensors,
        stations,
        branches
      };
    });

    const racks = racksRaw.map((rk) => {
      const cols = Math.max(1, Number(rk.cols) || 6);
      const rows = Math.max(1, Number(rk.rows) || 4);
      const cellW = Math.max(20, Number(rk.cellW) || 46);
      const cellH = Math.max(20, Number(rk.cellH) || 34);
      const gap = Math.max(2, Number(rk.gap) || 4);
      const padX = Number(rk.padX ?? 10);
      const padY = Number(rk.padY ?? 24);
      const rx = Number(rk.x ?? 380);
      const ry = Number(rk.y ?? 40);
      const totalPxW = padX * 2 + cols * cellW + (cols - 1) * gap;
      const totalPxH = padY + 10 + rows * cellH + (rows - 1) * gap;
      const bayW = Math.max(0.95, (cellW + gap) / pxPerMeter);
      const w3d = cols * bayW;
      const depth = Number(rk.depth3d || 1.0);
      const levelH = Number(rk.levelH3d || 0.72);
      const baseY = Number(rk.baseY3d || 0.25);
      const x0 = toX(rx + padX) - (gap / 2) / pxPerMeter;
      const cz = toZ(ry + totalPxH / 2);
      const colMajor = String(rk.slotOrder || '').toLowerCase() === 'col-major';
      return {
        raw: rk,
        id: rk.id,
        name: rk.name || rk.id,
        cols,
        rows,
        bayW,
        w3d,
        depth,
        levelH,
        baseY,
        x0,
        x1: x0 + w3d,
        cx: x0 + w3d / 2,
        cz,
        colMajor,
        pxCx: rx + totalPxW / 2,
        pxCy: ry + totalPxH / 2
      };
    });
    const rackById = new Map(racks.map(r => [r.id, r]));

    const trackById = new Map(tracks.map(t => [t.id, t]));
    const movers = moversRaw.map((mv, idx) => {
      const rk = mv.rackId ? rackById.get(mv.rackId) : null;
      const pickupTr = mv.pickupTrackId ? trackById.get(mv.pickupTrackId) : null;
      const dropTr = mv.dropoffTrackId ? trackById.get(mv.dropoffTrackId) : null;
      let railZ = mv.homeY !== undefined ? toZ(mv.homeY) : 0;
      let dir = 1;
      if (rk) {
        // Place intake crane on north rail (-Z) facing rack (+1), outfeed crane on south rail (+Z) facing rack (-1)
        const preferSouth = Boolean(dropTr && !pickupTr) || (idx % 2 === 1 && !pickupTr);
        railZ = rk.cz + (preferSouth ? (rk.depth / 2 + 0.92) : -(rk.depth / 2 + 0.92));
        dir = preferSouth ? -1 : 1;
      }
      const railX0 = rk ? rk.x0 - 0.95 : (toX(mv.homeX ?? midX) - 2.0);
      const railX1 = rk ? rk.x1 + 0.95 : (toX(mv.homeX ?? midX) + 2.0);
      return {
        raw: mv,
        id: mv.id,
        name: mv.name || mv.id,
        rackId: mv.rackId || null,
        railZ,
        railX0,
        railX1,
        dir,
        shortName: /([A-Z0-9])\s*(?:\(|$)/i.test(mv.name || mv.id) ? RegExp.$1.toUpperCase() : String(idx + 1)
      };
    });

    const widgets = widgetsRaw.map((w, idx) => ({
      raw: w,
      id: w.id || `w_${idx}`,
      type: String(w.type || 'lamp').toLowerCase(),
      label: w.label || w.dev || w.valueDev || w.id || '',
      dev: w.dev || w.valueDev || w.motorDev || w.triggerDev || '',
      color: w.color || '#38bdf8',
      x: toX(w.x ?? midX),
      z: toZ(w.y ?? midY),
      w3: Math.max(0.5, Number(w.w || 40) / pxPerMeter),
      d3: Math.max(0.5, Number(w.h || 40) / pxPerMeter)
    }));

    const stationsRaw = Array.isArray(snap?.stations) ? snap.stations : [];
    const stations = stationsRaw.filter(s => s && s.enabled !== false).map((s, idx) => ({
      raw: s,
      id: s.id || `station_${idx + 1}`,
      type: String(s.type || '').toLowerCase(),
      name: s.name || s.id || `Station ${idx + 1}`,
      x: toX(Number.isFinite(Number(s.x)) ? Number(s.x) : (minX + 120 + (idx % 4) * 160)),
      z: toZ(Number.isFinite(Number(s.y)) ? Number(s.y) : (maxY + 120 + Math.floor(idx / 4) * 120))
    }));

    const worldMinX = toX(minX) - 2.5;
    const worldMaxX = toX(maxX) + 2.5;
    const worldMinZ = toZ(minY) - 2.5;
    const worldMaxZ = toZ(maxY) + 2.5;

    return {
      pxPerMeter,
      midX,
      midY,
      toX,
      toZ,
      bounds: {
        minX: worldMinX,
        maxX: worldMaxX,
        minZ: worldMinZ,
        maxZ: worldMaxZ,
        cx: (worldMinX + worldMaxX) / 2,
        cz: (worldMinZ + worldMaxZ) / 2,
        spanX: Math.max(8, worldMaxX - worldMinX),
        spanZ: Math.max(6, worldMaxZ - worldMinZ)
      },
      tracks,
      racks,
      movers,
      widgets,
      stations
    };
  }

  let plant3dCtrl = null;
  function plant3dResize() {
    if (plant3dCtrl) plant3dCtrl.resize();
  }

  function createPlant3DController(wrapEl, canvasEl) {
    const bundle = global.__THREE_BUNDLE__;
    if (!bundle || !bundle.THREE || !canvasEl) return null;
    const { THREE, OrbitControls, CSS2DRenderer, CSS2DObject } = bundle;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    } catch (err) {
      console.warn('[Plant3D] WebGL initialization failed, falling back to 2D:', err);
      return null;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if (THREE.ACESFilmicToneMapping !== undefined) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.16;
    }
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    canvasEl.innerHTML = '';
    canvasEl.appendChild(renderer.domElement);

    const labelRenderer = new CSS2DRenderer();
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.inset = '0';
    labelRenderer.domElement.style.pointerEvents = 'none';
    canvasEl.appendChild(labelRenderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x212834);
    scene.fog = new THREE.FogExp2(0x212834, 0.0072);

    // Procedural Factory Warehouse IBL via core PMREMGenerator (zero extra external addons)
    (function buildFactoryEnv() {
      if (typeof THREE.PMREMGenerator !== 'function') return;
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envScene = new THREE.Scene();
        envScene.background = new THREE.Color(0x273244);
        const addPanel = (col, w, h, d, x, y, z) => {
          const m = new THREE.Mesh(
            new THREE.BoxGeometry(w, h, d),
            new THREE.MeshBasicMaterial({ color: col })
          );
          m.position.set(x, y, z);
          envScene.add(m);
        };
        // Overhead industrial skylight strips & warm high-bay fixtures
        addPanel(0xf8fafc, 16, 0.4, 2.2, 0, 12, -5);
        addPanel(0xe0f2fe, 16, 0.4, 2.2, 0, 12, 5);
        addPanel(0xfef3c7, 2.2, 0.4, 14, -7, 12, 0);
        addPanel(0xfef3c7, 2.2, 0.4, 14, 7, 12, 0);
        // Factory walls & bounce floor
        addPanel(0x334155, 32, 0.4, 32, 0, -4, 0);
        addPanel(0x475569, 0.4, 14, 32, -16, 4, 0);
        addPanel(0x3b4859, 0.4, 14, 32, 16, 4, 0);
        const rt = pmrem.fromScene(envScene, 0.04);
        scene.environment = rt.texture;
        envScene.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) o.material.dispose();
        });
        pmrem.dispose();
      } catch (e) {
        console.warn('[Plant3D] PMREM environment setup skipped:', e);
      }
    })();

    scene.add(new THREE.HemisphereLight(0xf1f5f9, 0x334155, 0.95));
    const sun = new THREE.DirectionalLight(0xfffcf5, 1.85);
    sun.position.set(12, 26, 15);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -28;
    sun.shadow.camera.right = 28;
    sun.shadow.camera.top = 20;
    sun.shadow.camera.bottom = -20;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 75;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.72);
    rimLight.position.set(-14, 16, -13);
    scene.add(rimLight);

    const perspCam = new THREE.PerspectiveCamera(42, 16 / 9, 0.5, 260);
    const orthoCam = new THREE.OrthographicCamera(-12, 12, 7, -7, 0.5, 260);
    const pControls = new OrbitControls(perspCam, renderer.domElement);
    pControls.enableDamping = true;
    pControls.dampingFactor = 0.08;
    pControls.maxPolarAngle = Math.PI / 2 - 0.04;
    pControls.minDistance = 2.5;
    pControls.maxDistance = 80;

    const oControls = new OrbitControls(orthoCam, renderer.domElement);
    oControls.enableRotate = false;
    oControls.enableDamping = true;
    oControls.screenSpacePanning = false;
    oControls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    oControls.minZoom = 0.25;
    oControls.maxZoom = 4.5;

    let cameraMode = 'iso';
    let sceneRoot = new THREE.Group();
    scene.add(sceneRoot);
    let schemaSig = '';
    let curLayout = null;
    let curSnap = null;
    let curRuleById = new Map();
    let animHandle = null;
    let lastFrameTs = 0;

    const dyn = {
      trackBeltY: new Map(),
      belts: [],       // { tex, trSpec }
      motors: [],      // { trSpec, ledMat }
      turntables: [],
      chainTransfers: [],
      scales: [],
      complexStations: [],
      stoppers: [],    // { kind, mesh, rods, plate, baseY, stp, p, sideSign }
      sensors: [],     // { dev, beamMat, ledMat, kind, fovMat }
      stations: [],    // { dev, head, rod, topY, p, ledMat, lampMat, lbl, baseName }
      branches: [],    // { trId, br, wheels, wheelMat, wheelCtrl, arrowMat, plate, rods, armPivot, sidePushSign, fLedMat, bLedMat, p, spinT }
      popupWheelCtrls: [], // shared per-junction 9-wheel controllers (prevents duplicate wheel meshes)
      removers: [],    // { sink, mesh, prevCount, flashT }
      racks: new Map(),// rackId -> { spec, cells: [{ pallet, lockMesh, heatMesh, x, y, z }] }
      cranes: new Map(),// moverId -> { spec, g, lift, forks, labelEl, x, y, offZ, dir }
      widgets: [],     // { w, spec, obj, aux }
      items: new Map() // key -> { g, x, y, z, tx, ty, tz, stkMat, halo, labelObj, boxMesh, selBox, physBox, itemId, packId, isSmall }
    };
    let lastLabelDeoverlapTs = 0;

    // Interactive Raycaster / Inspector / Camera Fly & Follow State
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let pickables = [];
    let physicsOverlayGroup = new THREE.Group();
    let showPhysicsOverlay = false;
    let selectedPick = null;
    let hoveredPick = null;
    let followItemKey = '';
    let camFly = null; // { targetPos, targetLook, ttl }
    let selRingMesh = null;
    let lastInspectorSig = '';
    let lastInspectorTs = 0;
    const hoverTipEl = document.getElementById('sim-3d-hover-tip');
    const inspectorEl = document.getElementById('sim-3d-inspector');

    function tagPickable(rootObj, meta) {
      if (!rootObj || !meta) return rootObj;
      rootObj.userData.pickMeta = meta;
      if (!pickables.includes(rootObj)) pickables.push(rootObj);
      rootObj.traverse((ch) => {
        ch.userData.pickMeta = meta;
      });
      return rootObj;
    }

    function findPickMeta(obj) {
      let cur = obj;
      while (cur) {
        if (cur.userData && cur.userData.pickMeta) return { meta: cur.userData.pickMeta, obj: cur };
        cur = cur.parent;
      }
      return null;
    }

    const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.14, ...o });
    const MATS = {
      floor: std(0x525b66, { roughness: 0.92, metalness: 0.05 }),
      frame: std(0xc4cdd6, { metalness: 0.72, roughness: 0.28 }),
      leg: std(0x5b6470, { metalness: 0.55, roughness: 0.38 }),
      beltSide: std(0x1f252c, { roughness: 0.85, metalness: 0.1 }),
      deck: std(0x2d343d, { roughness: 0.65, metalness: 0.3 }),
      roller: std(0xd8e0e8, { metalness: 0.85, roughness: 0.18 }),
      dark: std(0x1d232b, { roughness: 0.65, metalness: 0.2 }),
      steel: std(0xa8b2bd, { metalness: 0.72, roughness: 0.26 }),
      upright: std(0x1d5fa8, { metalness: 0.38, roughness: 0.42 }),
      beam: std(0xeb781c, { metalness: 0.28, roughness: 0.42 }),
      craneYellow: std(0xf5b700, { metalness: 0.28, roughness: 0.38 }),
      mast: std(0x475569, { metalness: 0.55, roughness: 0.38 }),
      rail: std(0x9ca6b2, { metalness: 0.78, roughness: 0.22 }),
      blade: std(0xf2c200, { roughness: 0.38, metalness: 0.25 }),
      sensor: std(0x1e40af, { metalness: 0.35, roughness: 0.4 }),
      rfid: std(0x64748b, { metalness: 0.45, roughness: 0.4 }),
      pusherBody: std(0x2563eb, { metalness: 0.35, roughness: 0.38 }),
      pusherCyl: std(0x94a3b8, { metalness: 0.65, roughness: 0.28 }),
      white: std(0xe5e7eb, { roughness: 0.45, metalness: 0.15 }),
      motor: std(0x334155, { metalness: 0.65, roughness: 0.32 }),
      door: std(0x93c5fd, { transparent: true, opacity: 0.36, roughness: 0.18, metalness: 0.1 })
    };

    function canvasTex(w, h, draw, rep = false) {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      if (rep) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    }

    const TEX = {
      floorTile: canvasTex(256, 256, (g, w, h) => {
        g.fillStyle = '#47505b'; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.03)';
        for (let i = 0; i < 140; i++) {
          g.fillRect((i * 73) % w, (i * 137) % h, 3, 3);
        }
        g.strokeStyle = 'rgba(15,23,42,0.45)'; g.lineWidth = 3;
        g.strokeRect(1.5, 1.5, w - 3, h - 3);
        g.strokeStyle = 'rgba(255,255,255,0.06)'; g.lineWidth = 1;
        g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
      }, true),
      belt: canvasTex(64, 64, (g, w, h) => {
        g.fillStyle = '#1f252d'; g.fillRect(0, 0, w, h);
        g.fillStyle = '#2a3340'; g.fillRect(0, 0, 6, h);
        g.fillStyle = '#384657'; g.fillRect(1, 6, 3, h - 12);
        g.strokeStyle = 'rgba(148,163,184,0.22)'; g.lineWidth = 2.5;
        g.beginPath();
        g.moveTo(22, 10); g.lineTo(36, h / 2); g.lineTo(22, h - 10);
        g.stroke();
      }, true),
      hazard: canvasTex(64, 64, (g, w, h) => {
        g.fillStyle = '#f5c400'; g.fillRect(0, 0, w, h);
        g.fillStyle = '#111827';
        for (let k = -3; k < 4; k++) {
          g.beginPath();
          g.moveTo(k * 32, 0); g.lineTo(k * 32 + 16, 0);
          g.lineTo(k * 32 + 80, h); g.lineTo(k * 32 + 64, h);
          g.closePath(); g.fill();
        }
      }, true),
      lock: canvasTex(64, 64, (g, w, h) => {
        g.fillStyle = 'rgba(239,68,68,0.22)'; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(239,68,68,0.82)';
        for (let k = -3; k < 4; k++) {
          g.beginPath();
          g.moveTo(k * 32, 0); g.lineTo(k * 32 + 10, 0);
          g.lineTo(k * 32 + 74, h); g.lineTo(k * 32 + 64, h);
          g.closePath(); g.fill();
        }
      }, true),
      halo: canvasTex(128, 128, (g, w, h) => {
        const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        gr.addColorStop(0, 'rgba(239,68,68,0.88)');
        gr.addColorStop(1, 'rgba(239,68,68,0)');
        g.fillStyle = gr; g.fillRect(0, 0, w, h);
      }),
      palletTop: canvasTex(160, 120, (g, w, h) => {
        g.fillStyle = '#b88a55'; g.fillRect(0, 0, w, h);
        g.strokeStyle = '#6b4a26'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, w - 3, h - 3);
        g.fillStyle = '#8a6238';
        for (const k of [-0.3, 0, 0.3]) g.fillRect(4, h / 2 + k * h - 2, w - 8, 4);
      })
    };

    function cssObj(text, cls, color, pos, parent = sceneRoot) {
      const div = document.createElement('div');
      div.className = cls;
      if (color) div.style.setProperty('--c', color);
      div.textContent = text;
      const obj = new CSS2DObject(div);
      obj.position.set(pos[0], pos[1], pos[2]);
      parent.add(obj);
      return obj;
    }

    function addBox(w, h, d, mat, x, y, z, parent = sceneRoot, cast = true) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, w), Math.max(0.01, h), Math.max(0.01, d)), mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    }

    function addCyl(r, len, mat, x, y, z, axis = 'y', parent = sceneRoot) {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Math.max(0.01, len), 16), mat);
      if (axis === 'x') mesh.rotation.z = Math.PI / 2;
      else if (axis === 'z') mesh.rotation.x = Math.PI / 2;
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    }

    function disposeTree(root) {
      root.traverse((obj) => {
        if (obj.isCSS2DObject && obj.element && obj.element.parentNode) {
          obj.element.parentNode.removeChild(obj.element);
        }
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && !Object.values(MATS).includes(m)) m.dispose();
          }
        }
      });
    }

    function deoverlap3DLabels() {
      const root = labelRenderer.domElement;
      if (!root) return;
      const els = Array.from(root.querySelectorAll('.p3d-tx'));
      if (els.length <= 1) return;
      for (const el of els) el.style.marginTop = '0px';
      const rects = [];
      for (const el of els) {
        if (el.offsetParent === null && el.style.display === 'none') continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        rects.push({ el, left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height });
      }
      rects.sort((a, b) => a.top - b.top || a.left - b.left);
      const placed = [];
      const hits = (b) => placed.some(p =>
        !(b.right + 2 < p.left || b.left - 2 > p.right || b.bottom + 2 < p.top || b.top - 2 > p.bottom)
      );
      for (const item of rects) {
        let bestDy = 0;
        if (hits(item)) {
          for (const dy of [-18, 18, -36, 36, -54, 54]) {
            const cand = { left: item.left, right: item.right, top: item.top + dy, bottom: item.bottom + dy };
            if (!hits(cand)) {
              bestDy = dy;
              break;
            }
          }
          if (bestDy === 0) bestDy = -18;
        }
        if (bestDy !== 0) {
          item.el.style.marginTop = `${bestDy}px`;
        }
        placed.push({ left: item.left, right: item.right, top: item.top + bestDy, bottom: item.bottom + bestDy });
      }
    }

    function buildSceneFromLayout(layout) {
      disposeTree(sceneRoot);
      scene.remove(sceneRoot);
      sceneRoot = new THREE.Group();
      scene.add(sceneRoot);

      pickables = [];
      hoveredPick = null;
      physicsOverlayGroup = new THREE.Group();
      physicsOverlayGroup.visible = showPhysicsOverlay;
      sceneRoot.add(physicsOverlayGroup);

      selRingMesh = new THREE.Mesh(
        new THREE.RingGeometry(0.32, 0.42, 32),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
      );
      selRingMesh.rotation.x = -Math.PI / 2;
      selRingMesh.visible = false;
      sceneRoot.add(selRingMesh);

      dyn.trackBeltY = new Map();
      dyn.belts = [];
      dyn.motors = [];
      dyn.turntables = [];
      dyn.chainTransfers = [];
      dyn.scales = [];
      dyn.complexStations = [];
      dyn.stoppers = [];
      dyn.sensors = [];
      dyn.stations = [];
      dyn.branches = [];
      dyn.popupWheelCtrls = [];
      dyn.removers = [];
      dyn.racks = new Map();
      dyn.cranes = new Map();
      dyn.widgets = [];
      dyn.items = new Map();

      const { bounds } = layout;

      // 1. Concrete factory floor (tiled slab + safety perimeter stripe + 1m reference grid)
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(180, 120), std(0x1b222c, { roughness: 0.96, metalness: 0.04 }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(bounds.cx, -0.05, bounds.cz);
      ground.receiveShadow = true;
      sceneRoot.add(ground);

      const floorTex = TEX.floorTile.clone();
      floorTex.needsUpdate = true;
      floorTex.repeat.set(Math.max(2, bounds.spanX / 2), Math.max(2, bounds.spanZ / 2));
      const slabMat = std(0x646e7a, { map: floorTex, roughness: 0.88, metalness: 0.06 });
      addBox(bounds.spanX, 0.03, bounds.spanZ, slabMat, bounds.cx, -0.015, bounds.cz, sceneRoot, false);

      const periHazMat = new THREE.MeshStandardMaterial({
        map: TEX.hazard, roughness: 0.72, metalness: 0.1,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
      const borderW = 0.11;
      addBox(bounds.spanX, 0.008, borderW, periHazMat, bounds.cx, 0.004, bounds.minZ + borderW / 2, sceneRoot, false);
      addBox(bounds.spanX, 0.008, borderW, periHazMat, bounds.cx, 0.004, bounds.maxZ - borderW / 2, sceneRoot, false);
      addBox(borderW, 0.008, bounds.spanZ, periHazMat, bounds.minX + borderW / 2, 0.004, bounds.cz, sceneRoot, false);
      addBox(borderW, 0.008, bounds.spanZ, periHazMat, bounds.maxX - borderW / 2, 0.004, bounds.cz, sceneRoot, false);

      const gPos = [], gCol = [];
      const cMinor = new THREE.Color(0x525b66), cMajor = new THREE.Color(0x74808c);
      const xStart = Math.floor(bounds.minX), xEnd = Math.ceil(bounds.maxX);
      const zStart = Math.floor(bounds.minZ), zEnd = Math.ceil(bounds.maxZ);
      for (let gx = xStart; gx <= xEnd; gx += 1) {
        const c = (gx % 4 === 0) ? cMajor : cMinor;
        gPos.push(gx, 0.006, zStart, gx, 0.006, zEnd);
        gCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      for (let gz = zStart; gz <= zEnd; gz += 1) {
        const c = (gz % 4 === 0) ? cMajor : cMinor;
        gPos.push(xStart, 0.006, gz, xEnd, 0.006, gz);
        gCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      const gridGeo = new THREE.BufferGeometry();
      gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
      gridGeo.setAttribute('color', new THREE.Float32BufferAttribute(gCol, 3));
      sceneRoot.add(new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 })));

      // 2. CAD-grade junction precomputation: unified popup sorter boxes, flush 90° L-corners & T-junction rail cutouts
      const subtractIntervals = (a0, a1, cuts) => {
        if (a1 - a0 <= 0.02) return [];
        const sorted = (cuts || [])
          .filter(c => c && c[1] > c[0] + 0.005)
          .map(c => [Math.max(a0, c[0]), Math.min(a1, c[1])])
          .filter(c => c[1] > c[0] + 0.005)
          .sort((x, y) => x[0] - y[0]);
        const out = [];
        let cur = a0;
        for (const [c0, c1] of sorted) {
          if (c0 > cur + 0.02) out.push([cur, c0]);
          cur = Math.max(cur, c1);
        }
        if (a1 > cur + 0.02) out.push([cur, a1]);
        return out;
      };
      const pointInsideSpans = (val, spans) => (spans || []).some(sp => val >= sp[0] + 0.05 && val <= sp[1] - 0.05);
      const buildJunctionFrameBox = (cx, cz, ang, bw, frameLo, frameHi, beltY, openFaces, addCornerRollers = false) => {
        const jg = new THREE.Group();
        jg.position.set(cx, 0, cz);
        jg.rotation.y = ang;
        sceneRoot.add(jg);
        const h = bw / 2;
        addBox(bw, 0.04, bw, MATS.deck, 0, beltY - 0.021, 0, jg, false);
        if (addCornerRollers) {
          for (const rz of [-bw * 0.28, 0, bw * 0.28]) {
            addCyl(0.022, bw - 0.06, MATS.roller, 0, beltY - 0.028, rz, 'x', jg);
          }
        }
        const fH = frameHi - frameLo;
        const fMidY = (frameHi + frameLo) / 2;
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addBox(0.065, fH, 0.065, MATS.frame, sx * (h + 0.032), fMidY, sz * (h + 0.032), jg);
            addBox(0.05, frameLo, 0.05, MATS.leg, sx * (h + 0.03), frameLo / 2, sz * (h + 0.03), jg);
          }
        }
        if (!openFaces.px) addBox(0.065, fH, bw, MATS.frame, h + 0.032, fMidY, 0, jg);
        if (!openFaces.nx) addBox(0.065, fH, bw, MATS.frame, -h - 0.032, fMidY, 0, jg);
        if (!openFaces.pz) addBox(bw, fH, 0.065, MATS.frame, 0, fMidY, h + 0.032, jg);
        if (!openFaces.nz) addBox(bw, fH, 0.065, MATS.frame, 0, fMidY, -h - 0.032, jg);
        return jg;
      };

      const trackSpecById = new Map(layout.tracks.map(t => [t.id, t]));
      const popupModules = [];
      layout.tracks.forEach((tr, trIdx) => {
        const lift = Number(tr.beltLift ?? ((trIdx % 8) * 0.0005));
        const beltY = 0.50 + lift;
        const frameLo = 0.36 + lift;
        const frameHi = 0.53 + lift;
        tr.branches.forEach((br, bi) => {
          if (br.kind !== 'popup') return;
          const bKey = br.id || `${tr.id}_br_${bi}`;
          const atEnd = Number(br.at ?? 1) >= 0.85 || (tr.pts3d.length >= 2 && Math.hypot(br.x - tr.lastPt.x, br.z - tr.lastPt.z) <= Math.max(0.35, tr.width * 0.6));
          const snapCx = (atEnd && tr.pts3d.length >= 2) ? tr.lastPt.x : br.x;
          const snapCz = (atEnd && tr.pts3d.length >= 2) ? tr.lastPt.z : br.z;
          let mod = popupModules.find(m => Math.hypot(m.cx - snapCx, m.cz - snapCz) <= Math.max(0.18, tr.width * 0.35));
          if (!mod) {
            mod = {
              id: `pm_${popupModules.length}`,
              cx: snapCx,
              cz: snapCz,
              bw: tr.width,
              beltY,
              frameLo,
              frameHi,
              refTx: br.tx,
              refTz: br.tz,
              refAng: -Math.atan2(br.tz, br.tx),
              trId: tr.id,
              branches: [],
              openFaces: { px: !atEnd, nx: true, pz: false, nz: false }
            };
            popupModules.push(mod);
          }
          let ox = 0, oz = 0;
          const destTr = br.to ? trackSpecById.get(br.to) : null;
          if (destTr && destTr.pts3d.length >= 2 && Math.hypot(destTr.pts3d[0].x - mod.cx, destTr.pts3d[0].z - mod.cz) <= Math.max(0.45, mod.bw * 0.85)) {
            ox = destTr.pts3d[1].x - destTr.pts3d[0].x;
            oz = destTr.pts3d[1].z - destTr.pts3d[0].z;
          } else {
            const ps = Number(br.sidePushSign || 1);
            ox = -mod.refTz * ps;
            oz = mod.refTx * ps;
          }
          const oLen = Math.hypot(ox, oz) || 1;
          ox /= oLen; oz /= oLen;
          const lx = ox * mod.refTx + oz * mod.refTz;
          const lz = ox * (-mod.refTz) + oz * mod.refTx;
          const portFace = Math.abs(lx) >= Math.abs(lz) ? (lx >= 0 ? 'px' : 'nx') : (lz >= 0 ? 'pz' : 'nz');
          mod.openFaces[portFace] = true;
          mod.branches.push({ br, bKey, portFace });
        });
        // Check defaultTo exit from an end-of-track popup so open face stays clear
        if (tr.raw?.defaultTo && tr.pts3d.length >= 2) {
          const defTr = trackSpecById.get(tr.raw.defaultTo);
          const endMod = popupModules.find(m => Math.hypot(m.cx - tr.lastPt.x, m.cz - tr.lastPt.z) <= 0.16);
          if (defTr && defTr.pts3d.length >= 2 && endMod && Math.hypot(defTr.pts3d[0].x - endMod.cx, defTr.pts3d[0].z - endMod.cz) <= Math.max(0.45, endMod.bw * 0.85)) {
            const ox = defTr.pts3d[1].x - defTr.pts3d[0].x;
            const oz = defTr.pts3d[1].z - defTr.pts3d[0].z;
            const oLen = Math.hypot(ox, oz) || 1;
            const lx = (ox / oLen) * endMod.refTx + (oz / oLen) * endMod.refTz;
            const lz = (ox / oLen) * (-endMod.refTz) + (oz / oLen) * endMod.refTx;
            const pf = Math.abs(lx) >= Math.abs(lz) ? (lx >= 0 ? 'px' : 'nx') : (lz >= 0 ? 'pz' : 'nz');
            endMod.openFaces[pf] = true;
          }
        }
      });

      const cornerModules = [];
      const fallbackRoundCorners = [];
      const segGeomByTrack = new Map();
      layout.tracks.forEach((tr, trIdx) => {
        const lift = Number(tr.beltLift ?? ((trIdx % 8) * 0.0005));
        const beltY = 0.50 + lift;
        const frameLo = 0.36 + lift;
        const frameHi = 0.53 + lift;
        const pts = tr.pts3d;
        const bw = tr.width;
        const h = bw / 2;
        const segs = [];
        for (let si = 0; si < pts.length - 1; si++) {
          const p0 = pts[si], p1 = pts[si + 1];
          const dx = p1.x - p0.x, dz = p1.z - p0.z;
          const len = Math.hypot(dx, dz);
          segs.push({
            tr, trIdx, si, p0, p1, len,
            ux: len >= 0.05 ? dx / len : 1,
            uz: len >= 0.05 ? dz / len : 0,
            beltY, frameLo, frameHi, bw, h,
            trimBelt0: 0, trimBelt1: 0,
            trimRail0: 0, trimRail1: 0,
            midSplits: [], gapsNeg: [], gapsPos: []
          });
        }
        for (let ci = 1; ci < pts.length - 1; ci++) {
          const sIn = segs[ci - 1], sOut = segs[ci];
          if (!sIn || !sOut || sIn.len < 0.05 || sOut.len < 0.05) continue;
          const dot = sIn.ux * sOut.ux + sIn.uz * sOut.uz;
          if (dot < 0.85) {
            const nearPopup = popupModules.some(m => Math.hypot(m.cx - pts[ci].x, m.cz - pts[ci].z) <= 0.18);
            if (nearPopup) continue;
            if (Math.abs(dot) < 0.25) {
              const lx = sOut.ux * sIn.ux + sOut.uz * sIn.uz;
              const lz = sOut.ux * (-sIn.uz) + sOut.uz * sIn.ux;
              const outFace = Math.abs(lx) >= Math.abs(lz) ? (lx >= 0 ? 'px' : 'nx') : (lz >= 0 ? 'pz' : 'nz');
              const openFaces = { px: false, nx: true, pz: false, nz: false };
              openFaces[outFace] = true;
              cornerModules.push({
                cx: pts[ci].x, cz: pts[ci].z, bw, beltY, frameLo, frameHi,
                refAng: -Math.atan2(sIn.uz, sIn.ux), openFaces, isRoller: tr.kind === 'roller'
              });
              sIn.trimBelt1 = Math.max(sIn.trimBelt1, h);
              sIn.trimRail1 = Math.max(sIn.trimRail1, h);
              sOut.trimBelt0 = Math.max(sOut.trimBelt0, h);
              sOut.trimRail0 = Math.max(sOut.trimRail0, h);
            } else {
              fallbackRoundCorners.push({ cp: pts[ci], bw, beltY, frameLo, frameHi });
            }
          }
        }
        segGeomByTrack.set(tr.id, segs);
      });

      // Detect cross-track 90° L-joins (e.g., track_in_curve ending at track_in_load start) as flush CAD corners
      for (const trA of layout.tracks) {
        const segsA = segGeomByTrack.get(trA.id) || [];
        if (!segsA.length) continue;
        const sIn = segsA[segsA.length - 1];
        if (!sIn || sIn.len < 0.05) continue;
        for (const trB of layout.tracks) {
          if (trA.id === trB.id) continue;
          const segsB = segGeomByTrack.get(trB.id) || [];
          if (!segsB.length) continue;
          const sOut = segsB[0];
          if (!sOut || sOut.len < 0.05) continue;
          if (Math.hypot(sIn.p1.x - sOut.p0.x, sIn.p1.z - sOut.p0.z) > 0.14) continue;
          const dot = sIn.ux * sOut.ux + sIn.uz * sOut.uz;
          if (Math.abs(dot) >= 0.25) continue;
          const bw = Math.max(sIn.bw, sOut.bw);
          if (popupModules.some(m => Math.hypot(m.cx - sIn.p1.x, m.cz - sIn.p1.z) <= Math.max(0.22, bw * 0.45))) continue;
          if (cornerModules.some(c => Math.hypot(c.cx - sIn.p1.x, c.cz - sIn.p1.z) <= Math.max(0.22, bw * 0.45))) continue;
          const hJoin = bw / 2;
          const lx = sOut.ux * sIn.ux + sOut.uz * sIn.uz;
          const lz = sOut.ux * (-sIn.uz) + sOut.uz * sIn.ux;
          const outFace = Math.abs(lx) >= Math.abs(lz) ? (lx >= 0 ? 'px' : 'nx') : (lz >= 0 ? 'pz' : 'nz');
          const openFaces = { px: false, nx: true, pz: false, nz: false };
          openFaces[outFace] = true;
          cornerModules.push({
            cx: sIn.p1.x,
            cz: sIn.p1.z,
            bw,
            beltY: Math.max(sIn.beltY, sOut.beltY),
            frameLo: Math.max(sIn.frameLo, sOut.frameLo),
            frameHi: Math.max(sIn.frameHi, sOut.frameHi),
            refAng: -Math.atan2(sIn.uz, sIn.ux),
            openFaces,
            isRoller: trA.kind === 'roller' || trB.kind === 'roller'
          });
          sIn.trimBelt1 = Math.max(sIn.trimBelt1, hJoin);
          sIn.trimRail1 = Math.max(sIn.trimRail1, hJoin);
          sOut.trimBelt0 = Math.max(sOut.trimBelt0, hJoin);
          sOut.trimRail0 = Math.max(sOut.trimRail0, hJoin);
        }
      }

      // Trim against Pop-up Sorter modules & compute T-junction rail cutouts + trims
      for (const tr of layout.tracks) {
        const segs = segGeomByTrack.get(tr.id) || [];
        for (const sg of segs) {
          if (sg.len < 0.05) continue;
          for (const pm of popupModules) {
            const modH = pm.bw / 2;
            const sProj = (pm.cx - sg.p0.x) * sg.ux + (pm.cz - sg.p0.z) * sg.uz;
            const dPerp = Math.abs((pm.cx - sg.p0.x) * (-sg.uz) + (pm.cz - sg.p0.z) * sg.ux);
            if (dPerp > 0.16) continue;
            if (Math.abs(sProj) <= 0.16) {
              sg.trimBelt0 = Math.max(sg.trimBelt0, modH);
              sg.trimRail0 = Math.max(sg.trimRail0, modH);
            } else if (Math.abs(sProj - sg.len) <= 0.16) {
              sg.trimBelt1 = Math.max(sg.trimBelt1, modH);
              sg.trimRail1 = Math.max(sg.trimRail1, modH);
            } else if (sProj > modH + 0.02 && sProj < sg.len - modH - 0.02) {
              sg.midSplits.push([sProj - modH, sProj + modH]);
            }
          }
          // Detect perpendicular / T-junction connections from other tracks starting or ending on this segment
          for (const ot of layout.tracks) {
            if (ot.id === tr.id) continue;
            const otSegs = segGeomByTrack.get(ot.id) || [];
            if (!otSegs.length) continue;
            const endChecks = [];
            if (otSegs[0].len >= 0.05) endChecks.push({ ep: otSegs[0].p0, otSeg: otSegs[0], isStart: true });
            const lastOt = otSegs[otSegs.length - 1];
            if (lastOt.len >= 0.05) endChecks.push({ ep: lastOt.p1, otSeg: lastOt, isStart: false });
            for (const ec of endChecks) {
              if (popupModules.some(m => Math.hypot(m.cx - ec.ep.x, m.cz - ec.ep.z) <= m.bw * 0.55)) continue;
              if (cornerModules.some(c => Math.hypot(c.cx - ec.ep.x, c.cz - ec.ep.z) <= c.bw * 0.55)) continue;
              const sProj = (ec.ep.x - sg.p0.x) * sg.ux + (ec.ep.z - sg.p0.z) * sg.uz;
              if (sProj < -0.02 || sProj > sg.len + 0.02) continue;
              const dot = Math.abs(sg.ux * ec.otSeg.ux + sg.uz * ec.otSeg.uz);
              if (dot >= 0.55) continue;
              const dLat = (ec.ep.x - sg.p0.x) * (-sg.uz) + (ec.ep.z - sg.p0.z) * sg.ux;
              if (Math.abs(dLat) > sg.h + ot.width * 0.5 + 0.14) continue;
              const dirZ = ec.otSeg.ux * (-sg.uz) + ec.otSeg.uz * sg.ux;
              const sideSign = ec.isStart ? (Math.sign(dirZ) || Math.sign(dLat) || 1) : (-Math.sign(dirZ) || Math.sign(dLat) || 1);
              const otH = ot.width / 2;
              const g0 = Math.max(0, sProj - otH), g1 = Math.min(sg.len, sProj + otH);
              if (g1 - g0 >= 0.10) {
                if (sideSign > 0) sg.gapsPos.push([g0, g1]);
                else sg.gapsNeg.push([g0, g1]);
              }
              const dEndToCenter = Math.abs(dLat);
              const needBelt = Math.max(0, sg.h - dEndToCenter);
              const needRail = Math.max(0, sg.h + 0.065 - dEndToCenter);
              if (ec.isStart) {
                ec.otSeg.trimBelt0 = Math.max(ec.otSeg.trimBelt0, needBelt);
                ec.otSeg.trimRail0 = Math.max(ec.otSeg.trimRail0, needRail);
              } else {
                ec.otSeg.trimBelt1 = Math.max(ec.otSeg.trimBelt1, needBelt);
                ec.otSeg.trimRail1 = Math.max(ec.otSeg.trimRail1, needRail);
              }
            }
          }
        }
      }

      // Render Pop-up Sorter CAD junction modules (unified single 3x3 wheels & inlaid inside-deck chevrons)
      for (const pm of popupModules) {
        const pg = buildJunctionFrameBox(pm.cx, pm.cz, pm.refAng, pm.bw, pm.frameLo, pm.frameHi, pm.beltY, pm.openFaces, false);
        const wMat = std(0x9aa3ab, { metalness: 0.45, roughness: 0.38, emissive: 0x000000 });
        const wheels = [];
        for (const ix of [-0.16, 0, 0.16]) {
          for (const iz of [-0.16, 0, 0.16]) {
            const wg = new THREE.Group();
            wg.position.set(ix, pm.beltY + 0.002, iz);
            addCyl(0.038, 0.028, wMat, 0, 0, 0, 'z', wg);
            pg.add(wg);
            wheels.push(wg);
          }
        }
        const wheelCtrl = { wheels, wheelMat: wMat, beltY: pm.beltY, spinT: 0, anyActive: false, isConflict: false, isStall: false };
        dyn.popupWheelCtrls.push(wheelCtrl);
        const portOffsets = {
          px: { x: pm.bw / 2 - 0.10, z: 0, rotY: 0 },
          nx: { x: -(pm.bw / 2 - 0.10), z: 0, rotY: Math.PI },
          pz: { x: 0, z: pm.bw / 2 - 0.10, rotY: -Math.PI / 2 },
          nz: { x: 0, z: -(pm.bw / 2 - 0.10), rotY: Math.PI / 2 }
        };
        pm.branches.forEach((bInfo, bIdx) => {
          const po = portOffsets[bInfo.portFace] || portOffsets.pz;
          const arrowGeo = new THREE.CircleGeometry(0.072, 3);
          const arrowMat = new THREE.MeshBasicMaterial({
            color: 0xfbbf24, transparent: true, opacity: 0.45, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
          });
          const arrow = new THREE.Mesh(arrowGeo, arrowMat);
          arrow.position.set(po.x, pm.beltY + 0.004, po.z);
          arrow.rotation.order = 'YXZ';
          arrow.rotation.x = -Math.PI / 2;
          arrow.rotation.y = po.rotY;
          pg.add(arrow);
          const lbl = bInfo.br.label ? cssObj(`↱${bInfo.br.label}`, 'p3d-tx', '#fbbf24', [pm.cx, pm.beltY + 0.62 + bIdx * 0.24, pm.cz]) : null;
          dyn.branches.push({
            kind: 'popup',
            bKey: bInfo.bKey,
            br: bInfo.br,
            trId: pm.trId,
            wheelCtrl,
            arrowMat,
            lbl,
            baseLabel: bInfo.br.label || '소터',
            spinT: 0
          });
        });
      }

      // Render flush 90° L-corner CAD boxes
      for (const cm of cornerModules) {
        buildJunctionFrameBox(cm.cx, cm.cz, cm.refAng, cm.bw, cm.frameLo, cm.frameHi, cm.beltY, cm.openFaces, true);
      }
      for (const rc of fallbackRoundCorners) {
        addCyl(rc.bw / 2 + 0.058, (rc.frameHi - rc.frameLo) - 0.006, MATS.frame, rc.cp.x, (rc.frameHi + rc.frameLo) / 2, rc.cp.z, 'y');
        addCyl(rc.bw / 2, 0.034, MATS.deck, rc.cp.x, rc.beltY - 0.024, rc.cp.z, 'y');
        addCyl(0.03, rc.frameLo, MATS.leg, rc.cp.x, rc.frameLo / 2, rc.cp.z, 'y');
      }

      // Render trimmed conveyor segments with rail cutouts
      layout.tracks.forEach((tr, trIdx) => {
        const lift = Number(tr.beltLift ?? ((trIdx % 8) * 0.0005));
        const BELT_Y = 0.50 + lift;
        const FRAME_LO = 0.36 + lift;
        const FRAME_HI = 0.53 + lift;
        dyn.trackBeltY.set(tr.id, BELT_Y);

        const bw = tr.width;
        const h = bw / 2;
        const pts = tr.pts3d;
        if (tr.raw?.type === 'turntable' && pts.length >= 2) {
          const pA = pts[0], pB = pts[pts.length - 1];
          const tcx = (pA.x + pB.x) / 2, tcz = (pA.z + pB.z) / 2;
          const span = Math.max(bw + 0.14, Math.hypot(pB.x - pA.x, pB.z - pA.z));
          const rad = span * 0.56;
          const baseRotY = -Math.atan2(pB.z - pA.z, pB.x - pA.x);

          // Stationary rotary pedestal & bearing ring
          addCyl(0.18, FRAME_LO, MATS.leg, tcx, FRAME_LO / 2, tcz, 'y');
          addCyl(rad * 0.85, 0.08, MATS.dark, tcx, FRAME_LO + 0.04, tcz, 'y');
          addCyl(rad + 0.05, 0.045, MATS.frame, tcx, BELT_Y - 0.05, tcz, 'y');

          // Rotating turntable platter group
          const ttGroup = new THREE.Group();
          ttGroup.position.set(tcx, 0, tcz);
          const initDeg = Number(tr.raw.initialAngleDeg || 0);
          ttGroup.rotation.y = baseRotY - (initDeg * Math.PI / 180);
          sceneRoot.add(ttGroup);

          addCyl(rad, 0.032, MATS.deck, 0, BELT_Y - 0.018, 0, 'y', ttGroup);
          addBox(span * 0.92, FRAME_HI - FRAME_LO, 0.055, MATS.frame, 0, (FRAME_HI + FRAME_LO) / 2, -h - 0.028, ttGroup);
          addBox(span * 0.92, FRAME_HI - FRAME_LO, 0.055, MATS.frame, 0, (FRAME_HI + FRAME_LO) / 2, h + 0.028, ttGroup);
          const rCount = 4;
          for (let ri = 0; ri < rCount; ri++) {
            const rx = -span * 0.34 + (span * 0.68 * ri) / Math.max(1, rCount - 1);
            addCyl(0.03, bw - 0.03, MATS.roller, rx, BELT_Y - 0.025, 0, 'z', ttGroup);
          }
          const ledMat = std(0x38bdf8, { emissive: 0x38bdf8, emissiveIntensity: 0.6 });
          addCyl(0.045, 0.06, ledMat, span * 0.36, FRAME_HI + 0.03, h + 0.04, 'y', ttGroup);

          dyn.turntables.push({
            id: tr.id,
            group: ttGroup,
            baseRotY,
            curDeg: initDeg,
            initDeg,
            ledMat
          });
        } else {
        const segs = segGeomByTrack.get(tr.id) || [];
        for (const sg of segs) {
          const { p0, p1, len } = sg;
          if (len < 0.05) continue;
          let tb0 = sg.trimBelt0, tb1 = sg.trimBelt1;
          if (tb0 + tb1 > len - 0.06 && tb0 + tb1 > 0) {
            const k = Math.max(0, len - 0.06) / (tb0 + tb1);
            tb0 *= k; tb1 *= k;
          }
          let tr0 = sg.trimRail0, tr1 = sg.trimRail1;
          if (tr0 + tr1 > len - 0.04 && tr0 + tr1 > 0) {
            const k = Math.max(0, len - 0.04) / (tr0 + tr1);
            tr0 *= k; tr1 *= k;
          }
          const beltSpans = subtractIntervals(tb0, len - tb1, sg.midSplits);
          const railNegSpans = subtractIntervals(tr0, len - tr1, [...sg.midSplits, ...sg.gapsNeg]);
          const railPosSpans = subtractIntervals(tr0, len - tr1, [...sg.midSplits, ...sg.gapsPos]);

          const segGroup = new THREE.Group();
          segGroup.position.set((p0.x + p1.x) / 2, 0, (p0.z + p1.z) / 2);
          segGroup.rotation.y = -Math.atan2(p1.z - p0.z, p1.x - p0.x);
          sceneRoot.add(segGroup);
          const trackPickMeta = {
            kind: 'track',
            trackId: tr.id,
            name: tr.name || tr.id,
            motorDev: tr.raw?.motorDev || '',
            revMotorDev: tr.raw?.revMotorDev || '',
            hasEmitter: Boolean(tr.hasEmitter),
            worldPos: [(p0.x + p1.x) / 2, BELT_Y, (p0.z + p1.z) / 2]
          };

          for (const [r0, r1] of railNegSpans) {
            const rLen = r1 - r0;
            if (rLen > 0.03) {
              addBox(rLen, FRAME_HI - FRAME_LO, 0.065, MATS.frame, (r0 + r1) / 2 - len / 2, (FRAME_HI + FRAME_LO) / 2, -h - 0.032, segGroup);
            }
            if (rLen >= 0.14) {
              const lxs = rLen < 1.1 ? [(r0 + r1) / 2] : [r0 + 0.16, (r0 + r1) / 2, r1 - 0.16];
              for (const ls of lxs) {
                addBox(0.05, FRAME_LO, 0.05, MATS.leg, ls - len / 2, FRAME_LO / 2, -h - 0.03, segGroup);
                addBox(0.09, 0.018, 0.09, MATS.dark, ls - len / 2, 0.009, -h - 0.03, segGroup, false);
              }
            }
          }
          for (const [r0, r1] of railPosSpans) {
            const rLen = r1 - r0;
            if (rLen > 0.03) {
              addBox(rLen, FRAME_HI - FRAME_LO, 0.065, MATS.frame, (r0 + r1) / 2 - len / 2, (FRAME_HI + FRAME_LO) / 2, h + 0.032, segGroup);
            }
            if (rLen >= 0.14) {
              const lxs = rLen < 1.1 ? [(r0 + r1) / 2] : [r0 + 0.16, (r0 + r1) / 2, r1 - 0.16];
              for (const ls of lxs) {
                addBox(0.05, FRAME_LO, 0.05, MATS.leg, ls - len / 2, FRAME_LO / 2, h + 0.03, segGroup);
                addBox(0.09, 0.018, 0.09, MATS.dark, ls - len / 2, 0.009, h + 0.03, segGroup, false);
                if (pointInsideSpans(ls, railNegSpans)) {
                  addBox(0.04, 0.04, bw, MATS.leg, ls - len / 2, 0.16, 0, segGroup);
                }
              }
            }
          }

          // Side-mounted drive gearmotor housing + live status LED on first segment
          if (sg.si === 0 && len >= 0.65 && (tr.raw?.motorDev || tr.raw?.runExpr)) {
            const mSide = (railPosSpans.length > 0 ? 1 : -1) * (h + 0.12);
            addBox(0.14, 0.14, 0.11, MATS.motor, 0, FRAME_LO + 0.02, mSide, segGroup);
            addCyl(0.062, 0.22, MATS.motor, -0.14, FRAME_LO + 0.02, mSide, 'x', segGroup);
            const mLedMat = new THREE.MeshBasicMaterial({ color: 0x475569 });
            const mLed = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), mLedMat);
            mLed.position.set(0.05, FRAME_LO + 0.10, mSide);
            segGroup.add(mLed);
            dyn.motors.push({ trSpec: tr, ledMat: mLedMat });
          }

          for (const [b0, b1] of beltSpans) {
            const bLen = b1 - b0;
            if (bLen < 0.04) continue;
            const bMid = (b0 + b1) / 2 - len / 2;
            if (tr.kind === 'roller') {
              addBox(bLen, 0.02, bw, MATS.deck, bMid, FRAME_LO + 0.01, 0, segGroup, false);
              const rCount = Math.max(1, Math.floor(bLen / 0.16));
              for (let ri = 0; ri <= rCount; ri++) {
                const rx = bMid - bLen / 2 + 0.06 + (Math.max(0.02, bLen - 0.12) * ri) / Math.max(1, rCount);
                addCyl(0.03, bw - 0.03, MATS.roller, rx, BELT_Y - 0.03, 0, 'z', segGroup);
              }
            } else {
              const bTex = TEX.belt.clone();
              bTex.needsUpdate = true;
              bTex.repeat.set(Math.max(1, bLen / 0.34), 1);
              const topMat = new THREE.MeshStandardMaterial({
                map: bTex,
                roughness: 0.82,
                metalness: 0.08,
                polygonOffset: true,
                polygonOffsetFactor: -1,
                polygonOffsetUnits: -1
              });
              const beltMesh = new THREE.Mesh(
                new THREE.BoxGeometry(bLen, 0.04, bw),
                [MATS.beltSide, MATS.beltSide, topMat, MATS.beltSide, MATS.beltSide, MATS.beltSide]
              );
              beltMesh.position.set(bMid, BELT_Y - 0.02, 0);
              beltMesh.receiveShadow = true;
              segGroup.add(beltMesh);
              if (bLen > 0.10) {
                addCyl(0.030, bw - 0.02, MATS.steel, bMid - bLen / 2 + 0.032, BELT_Y - 0.035, 0, 'z', segGroup);
                addCyl(0.030, bw - 0.02, MATS.steel, bMid + bLen / 2 - 0.032, BELT_Y - 0.035, 0, 'z', segGroup);
              }
              dyn.belts.push({ tex: bTex, trSpec: tr });
            }
            if (bLen >= 0.35) {
              const ovArrow = new THREE.Mesh(
                new THREE.CircleGeometry(0.11, 3),
                new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72, depthWrite: false })
              );
              const wx = (p0.x + p1.x) / 2 + sg.ux * bMid;
              const wz = (p0.z + p1.z) / 2 + sg.uz * bMid;
              ovArrow.position.set(wx, BELT_Y + 0.03, wz);
              ovArrow.rotation.order = 'YXZ';
              ovArrow.rotation.x = -Math.PI / 2;
              ovArrow.rotation.y = segGroup.rotation.y;
              physicsOverlayGroup.add(ovArrow);
            }
          }
          tagPickable(segGroup, trackPickMeta);
        }
        }

        if (tr.name) {
          const midIdx = Math.floor(pts.length / 2);
          const pA = pts[Math.max(0, midIdx - 1)];
          const pB = pts[Math.min(pts.length - 1, midIdx)];
          cssObj(tr.name, 'p3d-tx', '#38bdf8', [(pA.x + pB.x) / 2, BELT_Y + 0.86, (pA.z + pB.z) / 2]);
        }

        if (tr.raw?.type === 'chain_transfer' && pts.length >= 2) {
          const pA = pts[0], pB = pts[pts.length - 1];
          const cx = (pA.x + pB.x) / 2, cz = (pA.z + pB.z) / 2;
          const rotY = -Math.atan2(pB.z - pA.z, pB.x - pA.x);
          const liftGroup = new THREE.Group();
          liftGroup.position.set(cx, 0, cz);
          liftGroup.rotation.y = rotY;
          sceneRoot.add(liftGroup);
          const railMats = [];
          for (const xOff of [-0.28, 0, 0.28]) {
            const rm = std(0x64748b, { metalness: 0.5, roughness: 0.35 });
            addBox(0.055, 0.04, bw + 0.22, rm, xOff, BELT_Y - 0.015, 0, liftGroup);
            railMats.push(rm);
          }
          dyn.chainTransfers.push({ id: tr.id, liftGroup, railMats, liftPos: 0, baseY: 0 });
        }

        if ((tr.raw?.type === 'scale' || tr.raw?.weightWordDev) && pts.length >= 2) {
          const pA = pts[0], pB = pts[pts.length - 1];
          const cx = (pA.x + pB.x) / 2, cz = (pA.z + pB.z) / 2;
          const scMat = std(0x14b8a6, { emissive: 0x0d9488, emissiveIntensity: 0.35 });
          for (const [ox, oz] of [[-0.28, -h - 0.04], [0.28, -h - 0.04], [-0.28, h + 0.04], [0.28, h + 0.04]]) {
            addBox(0.10, 0.06, 0.06, scMat, cx + ox, FRAME_HI - 0.01, cz + oz);
          }
          const lbl = cssObj('⚖️ 0', 'p3d-tx', '#2dd4bf', [cx, BELT_Y + 0.56, cz]);
          dyn.scales.push({ tr: tr.raw, lbl, lastTxt: '' });
        }

        // Emitter portal at track start (clickable to spawn cargo!)
        if (tr.hasEmitter) {
          const fp = tr.firstPt;
          const emGroup = new THREE.Group();
          emGroup.position.set(fp.x, 0, fp.z);
          sceneRoot.add(emGroup);
          const emMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.28, roughness: 0.25, depthWrite: false });
          const em = addBox(0.76, 0.90, 0.76, emMat, 0, 0.46, 0, emGroup, false);
          em.add(new THREE.LineSegments(new THREE.EdgesGeometry(em.geometry), new THREE.LineBasicMaterial({ color: 0x93c5fd })));
          addBox(0.06, 0.96, 0.06, MATS.frame, -0.40, 0.48, -0.40, emGroup);
          addBox(0.06, 0.96, 0.06, MATS.frame, 0.40, 0.48, 0.40, emGroup);
          addBox(0.84, 0.06, 0.84, std(0x1d4ed8, { emissive: 0x2563eb, emissiveIntensity: 0.35 }), 0, 0.95, 0, emGroup);
          tagPickable(emGroup, { kind: 'emitter', trackId: tr.id, name: tr.name || tr.id, worldPos: [fp.x, 0.5, fp.z] });
          cssObj('투입 Emitter', 'p3d-tx', '#60a5fa', [fp.x, 1.24, fp.z]);
        }

        // Remover portal (+ quarantine enclosure if isolation track) at track end
        if (tr.hasRemover) {
          const lp = tr.lastPt;
          const rmGroup = new THREE.Group();
          rmGroup.position.set(lp.x, 0, lp.z);
          sceneRoot.add(rmGroup);
          const rmMat = new THREE.MeshStandardMaterial({ color: 0xef4444, transparent: true, opacity: 0.28, roughness: 0.25, depthWrite: false });
          const rm = addBox(0.82, 0.62, 0.82, rmMat, 0, 0.32, 0, rmGroup, false);
          rm.add(new THREE.LineSegments(new THREE.EdgesGeometry(rm.geometry), new THREE.LineBasicMaterial({ color: 0xfca5a5 })));
          tagPickable(rmGroup, { kind: 'remover', sink: tr.sink, trackId: tr.id, worldPos: [lp.x, 0.4, lp.z] });
          dyn.removers.push({ sink: tr.sink, mesh: rm, mat: rmMat, prevCount: 0, flashT: 0 });
          cssObj(tr.sink, 'p3d-tx', '#f87171', [lp.x, 1.02, lp.z]);

          if (tr.isQuarantine) {
            const qFloor = new THREE.MeshStandardMaterial({
              color: 0x7f1d1d, transparent: true, opacity: 0.48, depthWrite: false,
              polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
            });
            addBox(1.6, 0.012, 1.6, qFloor, lp.x, 0.014, lp.z, sceneRoot, false);
            const qGlass = new THREE.MeshStandardMaterial({ color: 0xfca5a5, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide });
            addBox(0.03, 0.75, 1.6, qGlass, lp.x - 0.8, 0.385, lp.z, sceneRoot, false);
            addBox(0.03, 0.75, 1.6, qGlass, lp.x + 0.8, 0.385, lp.z, sceneRoot, false);
          }
        }

        // Stoppers / Pushers on track
        for (const stp of tr.stoppers) {
          const ang = -Math.atan2(stp.tz, stp.tx);
          const sSide = Number(stp.sideSign || 1);
          const g = new THREE.Group();
          g.position.set(stp.x, 0, stp.z);
          g.rotation.y = ang;
          sceneRoot.add(g);

          if (stp.kind === 'pusher') {
            addBox(0.24, FRAME_LO - 0.05, 0.24, MATS.leg, 0, (FRAME_LO - 0.05) / 2, -0.82 * sSide, g);
            const body = addBox(0.68, 0.36, 0.56, MATS.pusherBody, 0, BELT_Y + 0.14, -0.82 * sSide, g);
            body.add(new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), new THREE.LineBasicMaterial({ color: 0x93c5fd })));
            addBox(0.24, 0.08, 0.44, MATS.pusherCyl, 0, BELT_Y + 0.36, -0.82 * sSide, g);
            const plate = addBox(0.62, 0.24, 0.08, MATS.white, 0, BELT_Y + 0.14, -0.40 * sSide, g);
            const r1 = addCyl(0.02, 0.2, MATS.steel, -0.18, BELT_Y + 0.14, -0.52 * sSide, 'z', g);
            const r2 = addCyl(0.02, 0.2, MATS.steel, 0.18, BELT_Y + 0.14, -0.52 * sSide, 'z', g);
            dyn.stoppers.push({ kind: 'pusher', stp, plate, rods: [r1, r2], p: 0, sideSign: sSide });
          } else {
            const blade = addBox(0.09, 0.18, bw + 0.16, MATS.blade, 0, BELT_Y - 0.12, 0, g);
            addBox(0.09, 0.14, 0.05, MATS.leg, 0, FRAME_LO - 0.05, -bw / 2 - 0.08, g);
            addBox(0.09, 0.14, 0.05, MATS.leg, 0, FRAME_LO - 0.05, bw / 2 + 0.08, g);
            dyn.stoppers.push({ kind: 'stopper', stp, mesh: blade, downY: BELT_Y - 0.12, upY: BELT_Y + 0.08, p: 0, sideSign: sSide });
          }
          tagPickable(g, {
            kind: 'stopper',
            id: stp.id || '',
            stopperKind: stp.kind || 'stopper',
            name: stp.name || stp.dev || '스토퍼',
            dev: stp.dev || '',
            when: stp.when || '',
            invert: Boolean(stp.invert),
            trackId: tr.id,
            worldPos: [stp.x, BELT_Y + 0.12, stp.z]
          });
          if (stp.name) cssObj(stp.name, 'p3d-tx', '#f59e0b', [stp.x, BELT_Y + 0.46, stp.z]);
        }

        // Sensors (diffuse laser + reflector prism / RFID / Vision)
        for (const sn of tr.sensors) {
          const ang = -Math.atan2(sn.tz, sn.tx);
          const g = new THREE.Group();
          g.position.set(sn.x, 0, sn.z);
          g.rotation.y = ang;
          sceneRoot.add(g);
          const ledMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
          let beamMat = null;
          let fovMat = null;

          if (sn.kind === 'vision') {
            addBox(0.18, 1.40, 0.18, MATS.mast, 0, 0.70, bw / 2 + 0.24, g);
            addBox(0.10, 0.08, bw / 2 + 0.28, MATS.leg, 0, 1.36, (bw / 2 + 0.24) / 2, g);
            addBox(0.24, 0.15, 0.18, MATS.dark, 0, 1.26, 0, g);
            fovMat = new THREE.MeshBasicMaterial({
              color: 0x22d3ee, transparent: true, opacity: 0.24, depthWrite: false,
              polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
            });
            addBox(0.56, 0.01, bw, fovMat, 0, BELT_Y + 0.016, 0, g, false);
          } else if (sn.kind === 'rfid') {
            const box = addBox(0.32, 0.24, 0.18, MATS.rfid, 0, BELT_Y + 0.12, -bw / 2 - 0.20, g);
            box.add(new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: 0xcbd5e1 })));
            addBox(0.26, 0.18, 0.04, new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x1d4ed8, emissiveIntensity: 0.45 }), 0, BELT_Y + 0.12, -bw / 2 - 0.10, g);
            addBox(0.05, BELT_Y, 0.05, MATS.leg, 0, BELT_Y / 2, -bw / 2 - 0.20, g);
            const led = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), ledMat);
            led.position.set(0.10, BELT_Y + 0.26, -bw / 2 - 0.20);
            g.add(led);
          } else {
            const sBox = addBox(0.16, 0.12, 0.12, MATS.sensor, 0, BELT_Y + 0.10, -bw / 2 - 0.18, g);
            sBox.add(new THREE.LineSegments(new THREE.EdgesGeometry(sBox.geometry), new THREE.LineBasicMaterial({ color: 0x93c5fd })));
            addBox(0.04, BELT_Y + 0.04, 0.04, MATS.leg, 0, (BELT_Y + 0.04) / 2, -bw / 2 - 0.18, g);
            addBox(0.036, BELT_Y + 0.02, 0.036, MATS.leg, 0, (BELT_Y + 0.02) / 2, bw / 2 + 0.14, g);
            addBox(0.08, 0.09, 0.03, std(0xfef08a, { emissive: 0xca8a04, emissiveIntensity: 0.2, roughness: 0.25 }), 0, BELT_Y + 0.10, bw / 2 + 0.12, g);
            beamMat = new THREE.MeshBasicMaterial({ color: 0xff4d4d, transparent: true, opacity: 0.50, depthWrite: false });
            addBox(0.018, 0.018, bw + 0.24, beamMat, 0, BELT_Y + 0.10, -0.02, g, false);
            const led = new THREE.Mesh(new THREE.SphereGeometry(0.034, 10, 8), ledMat);
            led.position.set(0, BELT_Y + 0.18, -bw / 2 - 0.18);
            g.add(led);
          }
          const hitMesh = new THREE.Mesh(
            new THREE.BoxGeometry(0.38, 0.42, bw + 0.44),
            new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
          );
          hitMesh.position.set(0, BELT_Y + 0.12, 0);
          g.add(hitMesh);
          tagPickable(g, {
            kind: 'sensor',
            dev: sn.dev || '',
            name: sn.name || sn.dev || '센서',
            sensorKind: sn.kind || 'photo',
            trackId: tr.id,
            worldPos: [sn.x, BELT_Y + 0.12, sn.z]
          });
          dyn.sensors.push({ dev: sn.dev, kind: sn.kind, ledMat, beamMat, fovMat });
        }

        // Branch diverters (side-aware pusher with F/B limit LEDs, pivot arm; popup sorters already built by popupModules)
        tr.branches.forEach((br, bi) => {
          if (br.kind === 'popup') return;
          const ang = -Math.atan2(br.tz, br.tx);
          const pSign = Number(br.sidePushSign || 1);
          const bKey = br.id || `${tr.id}_br_${bi}`;
          const g = new THREE.Group();
          g.position.set(br.x, 0, br.z);
          g.rotation.y = ang;
          sceneRoot.add(g);

          if (br.kind === 'pusher') {
            addBox(0.24, FRAME_LO - 0.05, 0.24, MATS.leg, 0, (FRAME_LO - 0.05) / 2, -0.82 * pSign, g);
            const body = addBox(0.68, 0.36, 0.56, MATS.pusherBody, 0, BELT_Y + 0.14, -0.82 * pSign, g);
            body.add(new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), new THREE.LineBasicMaterial({ color: 0x93c5fd })));
            addBox(0.24, 0.08, 0.44, MATS.pusherCyl, 0, BELT_Y + 0.36, -0.82 * pSign, g);
            const solLedMat = new THREE.MeshBasicMaterial({ color: 0x334155 });
            const solLed = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), solLedMat);
            solLed.position.set(0, BELT_Y + 0.43, -0.82 * pSign);
            g.add(solLed);
            const fLedMat = new THREE.MeshBasicMaterial({ color: 0x334155 });
            const bLedMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
            const fLed = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), fLedMat);
            fLed.position.set(0.18, BELT_Y + 0.42, -0.68 * pSign);
            g.add(fLed);
            const bLed = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), bLedMat);
            bLed.position.set(-0.18, BELT_Y + 0.42, -0.96 * pSign);
            g.add(bLed);
            const plate = addBox(0.62, 0.24, 0.08, MATS.white, 0, BELT_Y + 0.14, -0.40 * pSign, g);
            addBox(0.60, 0.20, 0.025, std(0xf59e0b, { roughness: 0.4 }), 0, 0, 0.045 * pSign, plate);
            const r1 = addCyl(0.02, 0.2, MATS.steel, -0.18, BELT_Y + 0.14, -0.52 * pSign, 'z', g);
            const r2 = addCyl(0.02, 0.2, MATS.steel, 0.18, BELT_Y + 0.14, -0.52 * pSign, 'z', g);
            const lbl = br.label ? cssObj(`↱${br.label}`, 'p3d-tx', '#fbbf24', [br.x, BELT_Y + 0.64, br.z]) : null;
            dyn.branches.push({ kind: 'pusher', bKey, br, plate, rods: [r1, r2], sidePushSign: pSign, fLedMat, bLedMat, solLedMat, lbl, baseLabel: br.label || '푸셔', p: 0, spinT: 0, lastDivertCount: 0, kickT: 0, prevOn: false });
          } else {
            addCyl(0.06, BELT_Y + 0.12, MATS.leg, -0.22, (BELT_Y + 0.12) / 2, (-bw / 2 - 0.10) * pSign, 'y', g);
            const armPivot = new THREE.Group();
            armPivot.position.set(-0.22, BELT_Y + 0.12, (-bw / 2 - 0.10) * pSign);
            addBox(0.75, 0.14, 0.06, MATS.blade, 0.35, 0, 0.05 * pSign, armPivot);
            g.add(armPivot);
            const lbl = br.label ? cssObj(`↱${br.label}`, 'p3d-tx', '#fbbf24', [br.x, BELT_Y + 0.62, br.z]) : null;
            dyn.branches.push({ kind: 'pivot', bKey, br, armPivot, sidePushSign: pSign, lbl, baseLabel: br.label || '피벗', p: 0, spinT: 0 });
          }
          tagPickable(g, {
            kind: 'branch',
            bKey,
            name: br.label || '분기기',
            when: br.when || '',
            dev: br.dev || '',
            trackId: tr.id,
            worldPos: [br.x, BELT_Y + 0.14, br.z]
          });
        });

        // Stations (tester booths — explicit + responder-inferred, side-aware, verdict lamp dome + live HUD label)
        for (const st of tr.stations) {
          const ang = -Math.atan2(st.tz, st.tx);
          const sSide = Number(st.sideSign || -1);
          const g = new THREE.Group();
          g.position.set(st.x, 0, st.z);
          g.rotation.y = ang;
          sceneRoot.add(g);
          const cabMat = std(0xf59e0b, { roughness: 0.52 });
          const cab = addBox(0.95, 1.22, 0.62, cabMat, 0, 0.61, sSide * (bw / 2 + 0.56), g);
          cab.add(new THREE.LineSegments(new THREE.EdgesGeometry(cab.geometry), new THREE.LineBasicMaterial({ color: 0x78350f })));
          addBox(0.20, 0.12, bw / 2 + 0.56, MATS.steel, 0, 1.14, sSide * (bw / 2 + 0.56) / 2, g);
          const head = addCyl(0.08, 0.06, std(0xf59e0b, { emissive: 0x78350f, emissiveIntensity: 0.3 }), 0, 1.0, 0, 'y', g);
          const rod = addCyl(0.024, 0.18, MATS.steel, 0, 1.05, 0, 'y', g);
          const lampMat = new THREE.MeshStandardMaterial({ color: 0x64748b, emissive: 0x64748b, emissiveIntensity: 0.25, roughness: 0.3 });
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), lampMat);
          lamp.position.set(0, 1.32, sSide * (bw / 2 + 0.56));
          g.add(lamp);
          const lbl = cssObj(st.name || st.dev || '검사기', 'p3d-tx', '#fbbf24', [st.x, BELT_Y + 1.55, st.z]);
          dyn.stations.push({ dev: st.dev, id: st.id, baseName: st.name || st.dev || '검사', head, rod, lampMat, lbl, p: 0 });
        }
      });

      // 3. AS/RS 3D Racks + Pallets + Non-Z-Fighting Overheat/Lock Meshes
      for (const rk of layout.racks) {
        const g = new THREE.Group();
        sceneRoot.add(g);
        const hzMat = new THREE.MeshStandardMaterial({
          map: TEX.hazard,
          roughness: 0.8,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1
        });
        addBox(rk.w3d + 0.2, 0.02, rk.depth + 0.2, MATS.deck, rk.cx, 0.024, rk.cz, g, false);
        addBox(rk.w3d + 1.2, 0.008, 0.12, hzMat, rk.cx, 0.014, rk.cz - rk.depth / 2 - 0.55, g, false);
        addBox(rk.w3d + 1.2, 0.008, 0.12, hzMat, rk.cx, 0.014, rk.cz + rk.depth / 2 + 0.55, g, false);

        const rackTop = rk.baseY + rk.rows * rk.levelH + 0.08;
        for (let ci = 0; ci <= rk.cols; ci++) {
          const ux = rk.x0 + ci * rk.bayW;
          for (const dz of [-rk.depth / 2, rk.depth / 2]) {
            addBox(0.09, rackTop, 0.09, MATS.upright, ux, rackTop / 2, rk.cz + dz, g);
          }
        }
        for (let l = 0; l <= rk.rows; l++) {
          const ly = rk.baseY + l * rk.levelH;
          for (const dz of [-rk.depth / 2, rk.depth / 2]) {
            addBox(rk.w3d, 0.09, 0.08, MATS.beam, rk.cx, ly - 0.045, rk.cz + dz, g);
          }
        }
        for (let c = 0; c < rk.cols; c++) {
          cssObj(`R${String(c + 1).padStart(2, '0')}`, 'p3d-tx', '#93c5fd', [rk.x0 + (c + 0.5) * rk.bayW, rackTop + 0.30, rk.cz]);
        }

        const palletMats = [MATS.dark, MATS.dark, new THREE.MeshStandardMaterial({ map: TEX.palletTop, roughness: 0.85 }), MATS.dark, MATS.dark, MATS.dark];
        const lockMat = new THREE.MeshBasicMaterial({ map: TEX.lock, transparent: true, opacity: 0.9, depthWrite: false });
        const heatMat = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.28, depthWrite: false });

        const cells = [];
        for (let i = 0; i < rk.cols * rk.rows; i++) {
          const c = rk.colMajor ? Math.floor(i / rk.rows) : (i % rk.cols);
          const l = rk.colMajor ? (i % rk.rows) : Math.floor(i / rk.cols);
          const cx = rk.x0 + (c + 0.5) * rk.bayW;
          const cy = rk.baseY + l * rk.levelH;
          const pallet = new THREE.Mesh(new THREE.BoxGeometry(Math.min(0.95, rk.bayW * 0.82), 0.10, rk.depth * 0.78), palletMats);
          pallet.position.set(cx, cy + 0.05, rk.cz);
          pallet.castShadow = pallet.receiveShadow = true;
          pallet.visible = false;
          g.add(pallet);

          const lockMesh = new THREE.Mesh(new THREE.BoxGeometry(rk.bayW - 0.12, rk.levelH - 0.14, rk.depth * 0.92), lockMat);
          lockMesh.position.set(cx, cy + (rk.levelH - 0.14) / 2, rk.cz);
          lockMesh.renderOrder = 2;
          lockMesh.visible = false;
          g.add(lockMesh);

          const heatMesh = new THREE.Mesh(new THREE.BoxGeometry(rk.bayW - 0.08, rk.levelH - 0.10, rk.depth * 0.98), heatMat);
          heatMesh.position.set(cx, cy + (rk.levelH - 0.10) / 2, rk.cz);
          heatMesh.renderOrder = 3;
          heatMesh.visible = false;
          g.add(heatMesh);

          const cellHit = new THREE.Mesh(
            new THREE.BoxGeometry(rk.bayW - 0.14, rk.levelH - 0.14, rk.depth * 0.88),
            new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
          );
          cellHit.position.set(cx, cy + (rk.levelH - 0.14) / 2, rk.cz);
          g.add(cellHit);
          tagPickable(cellHit, {
            kind: 'rack_cell',
            rackId: rk.id,
            rackName: rk.name,
            slotIdx: i,
            slotNum: i + 1,
            col: c + 1,
            row: l + 1,
            worldPos: [cx, cy + rk.levelH * 0.45, rk.cz]
          });

          cells.push({ x: cx, y: cy + 0.10, z: rk.cz, pallet, lockMesh, heatMesh });
        }
        dyn.racks.set(rk.id, { spec: rk, cells });
      }

      // 4. Dual/Multi Stacker Cranes on Steel Rails
      for (const mv of layout.movers) {
        const railLen = Math.max(2.0, mv.railX1 - mv.railX0);
        const railCx = (mv.railX0 + mv.railX1) / 2;
        addBox(railLen, 0.05, 0.06, MATS.rail, railCx, 0.025, mv.railZ - 0.28);
        addBox(railLen, 0.05, 0.06, MATS.rail, railCx, 0.025, mv.railZ + 0.28);
        addBox(0.14, 0.14, 0.72, MATS.mast, mv.railX0, 0.07, mv.railZ);
        addBox(0.14, 0.14, 0.72, MATS.mast, mv.railX1, 0.07, mv.railZ);

        const g = new THREE.Group();
        sceneRoot.add(g);
        const topTex = canvasTex(180, 160, (ctx, w, h) => {
          ctx.fillStyle = '#f5b700'; ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = '#7a5b00'; ctx.lineWidth = 4; ctx.strokeRect(2, 2, w - 4, h - 4);
          ctx.fillStyle = '#1f2937'; ctx.fillRect(w / 2 - 38, h / 2 - 38, 76, 76);
          ctx.fillStyle = '#f5b700'; ctx.font = '900 54px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(mv.shortName, w / 2, h / 2 + 2);
        });
        const base = new THREE.Mesh(
          new THREE.BoxGeometry(0.95, 0.20, 0.78),
          [MATS.craneYellow, MATS.craneYellow, new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.5 }), MATS.craneYellow, MATS.craneYellow, MATS.craneYellow]
        );
        base.position.y = 0.16;
        base.castShadow = base.receiveShadow = true;
        g.add(base);
        for (const wx of [-0.34, 0.34]) for (const wz of [-0.26, 0.26]) addCyl(0.05, 0.05, MATS.dark, wx, 0.06, wz, 'z', g);

        const rk = mv.rackId ? layout.racks.find(r => r.id === mv.rackId) : null;
        const mastH = rk ? (rk.baseY + rk.rows * rk.levelH + 0.45) : 3.2;
        const mz = -mv.dir * 0.30;
        addBox(0.15, mastH - 0.24, 0.15, MATS.mast, 0, (mastH + 0.24) / 2, mz, g);
        addBox(0.24, 0.08, 0.22, MATS.craneYellow, 0, mastH + 0.04, mz, g);

        const craneBeltY = dyn.trackBeltY.get(mv.pickupTrackId || mv.dropoffTrackId) ?? 0.50;
        const lift = new THREE.Group();
        lift.position.y = craneBeltY;
        g.add(lift);
        addBox(0.56, 0.26, 0.08, MATS.craneYellow, 0, 0.10, -mv.dir * 0.20, lift);
        const fGeo = new THREE.BoxGeometry(0.08, 0.045, 0.85);
        const fL = new THREE.Mesh(fGeo, MATS.steel);
        const fR = new THREE.Mesh(fGeo, MATS.steel);
        fL.position.set(-0.18, -0.02, 0);
        fR.position.set(0.18, -0.02, 0);
        fL.castShadow = fR.castShadow = true;
        lift.add(fL); lift.add(fR);

        const initX = rk ? rk.cx : (mv.railX0 + mv.railX1) / 2;
        g.position.set(initX, 0, mv.railZ);
        const lbl = cssObj(mv.name, 'p3d-tx', '#facc15', [0, mastH + 0.32, 0], g);
        tagPickable(g, { kind: 'crane', id: mv.id, name: mv.name, dev: mv.raw?.pickDev || mv.raw?.dropDev || '', worldPos: [initX, craneBeltY, mv.railZ] });
        dyn.cranes.set(mv.id, { spec: mv, g, lift, forks: [fL, fR], lbl, x: initX, y: craneBeltY, offZ: 0 });
      }

      // 5. Industrial Visual Widgets (lamps, stackLight, siren, digital display, tanks, pumps, valves, cylinders, elevators)
      for (const wg of layout.widgets) {
        const wgGroup = new THREE.Group();
        wgGroup.position.set(wg.x, 0, wg.z);
        sceneRoot.add(wgGroup);
        const isSiren = wg.type === 'siren' || (wg.type === 'lamp' && /부저|siren|경보음/i.test(wg.label || ''));
        if (isSiren) {
          addCyl(0.14, 0.02, MATS.dark, 0, 0.01, 0, 'y', wgGroup);
          addCyl(0.022, 1.20, MATS.steel, 0, 0.60, 0, 'y', wgGroup);
          addCyl(0.14, 0.03, MATS.dark, 0, 1.20, 0, 'y', wgGroup);
          const domeMat = new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0xf97316, emissiveIntensity: 0.12, roughness: 0.3 });
          const dome = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
          dome.position.set(0, 1.21, 0);
          wgGroup.add(dome);
          const ringMat = new THREE.MeshBasicMaterial({ color: 0xfdba74, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false });
          const ring = new THREE.Mesh(new THREE.RingGeometry(0.20, 0.23, 32), ringMat);
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(0, 1.22, 0);
          wgGroup.add(ring);
          cssObj(wg.label || wg.dev || '경보사이렌', 'p3d-tx', '#fb923c', [0, 1.56, 0], wgGroup);
          dyn.widgets.push({ type: 'siren', spec: wg, domeMat, ring, ringMat, t: 0 });
        } else if (wg.type === 'stacklight') {
          const wRaw = wg.raw || {};
          addCyl(0.14, 0.02, MATS.dark, 0, 0.01, 0, 'y', wgGroup);
          addCyl(0.022, 1.35, MATS.steel, 0, 0.68, 0, 'y', wgGroup);
          const tiers = [
            { col: 0x22c55e, dev: wRaw.greenDev || wg.dev || '' },
            { col: 0xf59e0b, dev: wRaw.yellowDev || '' },
            { col: 0xef4444, dev: wRaw.redDev || '' }
          ].map((t, ti) => {
            const mat = new THREE.MeshStandardMaterial({ color: t.col, emissive: t.col, emissiveIntensity: 0.08, roughness: 0.3 });
            addCyl(0.068, 0.11, mat, 0, 1.38 + ti * 0.115, 0, 'y', wgGroup);
            return { dev: t.dev, mat };
          });
          addCyl(0.055, 0.03, MATS.dark, 0, 1.71, 0, 'y', wgGroup);
          cssObj(wg.label || '경광등', 'p3d-tx', '#e2e8f0', [0, 1.92, 0], wgGroup);
          dyn.widgets.push({ type: 'stacklight', spec: wg, tiers });
        } else if (wg.type === 'display' || wg.type === 'gauge' || wg.type === 'counter') {
          const c = document.createElement('canvas');
          c.width = 180; c.height = 96;
          const tex = new THREE.CanvasTexture(c);
          tex.colorSpace = THREE.SRGBColorSpace;
          const faceMat = new THREE.MeshBasicMaterial({ map: tex });
          addBox(0.16, 0.90, 0.16, MATS.dark, 0, 0.45, 0, wgGroup);
          const board = new THREE.Mesh(new THREE.BoxGeometry(0.90, 0.05, 0.50), [MATS.dark, MATS.dark, faceMat, MATS.dark, MATS.dark, MATS.dark]);
          board.position.set(0, 0.94, 0);
          board.rotation.x = 0.25;
          wgGroup.add(board);
          const drawDisplay = (valTxt) => {
            const g = c.getContext('2d');
            const s = String(valTxt ?? '0000');
            g.fillStyle = '#07090d';
            g.fillRect(0, 0, 180, 96);
            g.strokeStyle = '#64748b';
            g.lineWidth = 4;
            g.strokeRect(2, 2, 176, 92);
            const fPx = s.length >= 6 ? 34 : (s.length === 5 ? 42 : 52);
            g.font = `bold ${fPx}px Consolas, monospace`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillStyle = 'rgba(255, 59, 48, 0.12)';
            g.fillText('8'.repeat(Math.max(4, Math.min(6, s.length))), 90, 50);
            g.fillStyle = '#ff3b30';
            g.fillText(s, 90, 50);
            tex.needsUpdate = true;
          };
          drawDisplay('0000');
          cssObj(wg.label || wg.dev || wg.raw?.valueDev || 'Display', 'p3d-tx', '#f87171', [0, 1.32, 0], wgGroup);
          dyn.widgets.push({ type: 'display', spec: wg, drawDisplay, lastTxt: null });
        } else if (wg.type === 'lamp') {
          addCyl(0.14, 0.02, MATS.dark, 0, 0.01, 0, 'y', wgGroup);
          addCyl(0.022, 1.35, MATS.steel, 0, 0.68, 0, 'y', wgGroup);
          const lCol = new THREE.Color(wg.color || '#10b981');
          const lMat = new THREE.MeshStandardMaterial({ color: lCol, emissive: lCol, emissiveIntensity: 0.1, roughness: 0.3 });
          addCyl(0.075, 0.14, lMat, 0, 1.42, 0, 'y', wgGroup);
          addCyl(0.06, 0.03, MATS.dark, 0, 1.50, 0, 'y', wgGroup);
          cssObj(wg.label || wg.dev, 'p3d-tx', wg.color || '#38bdf8', [0, 1.72, 0], wgGroup);
          dyn.widgets.push({ type: 'lamp', spec: wg, mat: lMat });
        } else if (wg.type === 'tank') {
          const r = Math.max(0.35, wg.w3 / 2);
          const h = 1.8;
          const shell = new THREE.MeshStandardMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.28, roughness: 0.15, metalness: 0.1, depthWrite: false });
          addCyl(r, h, shell, 0, h / 2 + 0.1, 0, 'y', wgGroup);
          addCyl(r + 0.04, 0.06, MATS.steel, 0, 0.08, 0, 'y', wgGroup);
          addCyl(r + 0.04, 0.06, MATS.steel, 0, h + 0.12, 0, 'y', wgGroup);
          const liqMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.78, roughness: 0.25 });
          const liq = addCyl(r * 0.90, 1.0, liqMat, 0, 0.6, 0, 'y', wgGroup);
          cssObj(wg.label || '탱크', 'p3d-tx', '#38bdf8', [0, h + 0.45, 0], wgGroup);
          dyn.widgets.push({ type: 'tank', spec: wg, liq, maxH: h - 0.12, baseY: 0.12 });
        } else if (wg.type === 'pump' || wg.type === 'motor' || wg.type === 'fan') {
          addBox(0.56, 0.36, 0.42, MATS.upright, 0, 0.20, 0, wgGroup);
          const spin = new THREE.Group();
          spin.position.set(0, 0.36, 0);
          addBox(0.32, 0.06, 0.08, MATS.craneYellow, 0, 0, 0, spin);
          addBox(0.08, 0.06, 0.32, MATS.craneYellow, 0, 0, 0, spin);
          wgGroup.add(spin);
          cssObj(wg.label || '모터', 'p3d-tx', '#34d399', [0, 0.75, 0], wgGroup);
          dyn.widgets.push({ type: 'pump', spec: wg, spin });
        } else if (wg.type === 'valve') {
          addCyl(0.12, 0.45, MATS.steel, 0, 0.25, 0, 'x', wgGroup);
          const handle = new THREE.Group();
          handle.position.set(0, 0.42, 0);
          const hMat = std(0xef4444);
          addBox(0.36, 0.05, 0.07, hMat, 0, 0, 0, handle);
          wgGroup.add(handle);
          cssObj(wg.label || '밸브', 'p3d-tx', '#f59e0b', [0, 0.72, 0], wgGroup);
          dyn.widgets.push({ type: 'valve', spec: wg, handle, hMat });
        } else if (wg.type === 'cylinder' || wg.type === 'elevator' || wg.type === 'gantry') {
          addBox(0.6, 2.2, 0.15, MATS.mast, 0, 1.1, -0.3, wgGroup);
          const car = addBox(0.8, 0.14, 0.7, MATS.craneYellow, 0, 0.25, 0, wgGroup);
          cssObj(wg.label || '리프트', 'p3d-tx', '#38bdf8', [0, 2.45, 0], wgGroup);
          dyn.widgets.push({ type: 'elevator', spec: wg, car });
        }
        tagPickable(wgGroup, {
          kind: 'widget',
          id: wg.id,
          widgetType: wg.type,
          name: wg.label || wg.dev || wg.type,
          dev: wg.dev || '',
          worldPos: [wg.x, 0.9, wg.z]
        });
      }

      // 6. Complex Factory Stations (machining_center, pick_and_place, stacker_crane, process_tank)
      for (const st of (layout.stations || [])) {
        if (st.type === 'machining_center') {
          const g = new THREE.Group();
          g.position.set(st.x, 0, st.z);
          sceneRoot.add(g);
          addBox(1.8, 1.8, 1.4, MATS.upright, 0, 0.9, 0, g);
          const door = addBox(1.2, 1.2, 0.08, MATS.door, 0, 0.75, 0.72, g);
          const spindleMat = std(0x38bdf8, { emissive: 0x38bdf8, emissiveIntensity: 0.2 });
          addCyl(0.14, 0.12, spindleMat, 0, 1.86, 0, 'y', g);
          const lbl = cssObj(st.name, 'p3d-tx', '#38bdf8', [0, 2.15, 0], g);
          dyn.complexStations.push({ id: st.id, type: st.type, door, spindleMat, lbl });
        } else if (st.type === 'pick_and_place') {
          const g = new THREE.Group();
          g.position.set(st.x, 0, st.z);
          sceneRoot.add(g);
          addBox(2.2, 0.12, 0.12, MATS.mast, 0, 2.1, 0, g);
          addBox(0.12, 2.1, 0.12, MATS.leg, -1.05, 1.05, 0, g);
          addBox(0.12, 2.1, 0.12, MATS.leg, 1.05, 1.05, 0, g);
          const car = new THREE.Group();
          car.position.set(0, 2.0, 0);
          g.add(car);
          addBox(0.26, 0.22, 0.26, MATS.craneYellow, 0, 0, 0, car);
          const arm = addCyl(0.05, 0.9, MATS.steel, 0, -0.45, 0, 'y', car);
          const gripMat = std(0x94a3b8);
          const grip = addCyl(0.10, 0.08, gripMat, 0, -0.92, 0, 'y', car);
          cssObj(st.name, 'p3d-tx', '#38bdf8', [0, 2.45, 0], g);
          dyn.complexStations.push({ id: st.id, type: st.type, car, arm, grip, gripMat });
        } else if (st.type === 'stacker_crane') {
          const g = new THREE.Group();
          g.position.set(st.x, 0, st.z);
          sceneRoot.add(g);
          addBox(3.4, 0.08, 0.22, MATS.rail, 0, 0.04, 0, g);
          const mast = new THREE.Group();
          g.add(mast);
          addBox(0.16, 2.6, 0.16, MATS.mast, 0, 1.3, 0, mast);
          const lift = addBox(0.45, 0.18, 0.45, MATS.craneYellow, 0, 0.4, 0, mast);
          const fork = addBox(0.18, 0.05, 0.75, MATS.steel, 0, 0.4, 0, mast);
          cssObj(st.name, 'p3d-tx', '#facc15', [0, 2.85, 0], g);
          dyn.complexStations.push({ id: st.id, type: st.type, cols: Math.max(1, Number(st.raw.cols ?? 6)), mast, lift, fork });
        } else if (st.type === 'process_tank') {
          const g = new THREE.Group();
          g.position.set(st.x, 0, st.z);
          sceneRoot.add(g);
          const shell = new THREE.MeshStandardMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.25, roughness: 0.2, depthWrite: false });
          addCyl(0.55, 1.8, shell, 0, 1.0, 0, 'y', g);
          const liqMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.78, roughness: 0.25 });
          const liq = addCyl(0.49, 1.0, liqMat, 0, 0.6, 0, 'y', g);
          const lbl = cssObj(st.name, 'p3d-tx', '#38bdf8', [0, 2.25, 0], g);
          dyn.complexStations.push({ id: st.id, type: st.type, liq, maxH: 1.68, baseY: 0.12, lbl, baseName: st.name });
        }
      }

      fitCamera(cameraMode);
    }

    function fitCamera(mode = cameraMode) {
      if (!curLayout) return;
      cameraMode = mode;
      const { cx, cz, spanX, spanZ } = curLayout.bounds;
      const w = Math.max(100, canvasEl.clientWidth || wrapEl.clientWidth || 900);
      const h = Math.max(100, canvasEl.clientHeight || wrapEl.clientHeight || 420);
      const aspect = w / h;

      if (mode === 'top') {
        const halfH = Math.max(spanZ * 0.62, (spanX * 0.58) / Math.max(0.5, aspect));
        const halfW = halfH * aspect;
        orthoCam.left = -halfW; orthoCam.right = halfW;
        orthoCam.top = halfH; orthoCam.bottom = -halfH;
        orthoCam.position.set(cx, 36, cz + 0.01);
        orthoCam.zoom = 1;
        orthoCam.updateProjectionMatrix();
        oControls.target.set(cx, 0, cz);
        oControls.update();
      } else {
        perspCam.aspect = aspect;
        perspCam.updateProjectionMatrix();
        const dist = Math.max(spanX, spanZ * 1.4) * 0.72;
        perspCam.position.set(cx - dist * 0.28, dist * 0.56, cz + dist * 0.78);
        pControls.target.set(cx, 0.65, cz);
        pControls.update();
      }
      const bIso = document.getElementById('btn-sim-3d-iso');
      const bTop = document.getElementById('btn-sim-3d-top');
      if (bIso) bIso.className = mode === 'iso' ? 'btn btn-primary' : 'btn btn-outline';
      if (bTop) bTop.className = mode === 'top' ? 'btn btn-primary' : 'btn btn-outline';
    }

    function resize() {
      if (!wrapEl || wrapEl.style.display === 'none') return;
      const w = Math.max(100, wrapEl.clientWidth || 900);
      const h = Math.max(100, wrapEl.clientHeight || 430);
      renderer.setSize(w, h, false);
      labelRenderer.setSize(w, h);
      const aspect = w / h;
      perspCam.aspect = aspect;
      perspCam.updateProjectionMatrix();
      if (curLayout) {
        const halfH = Math.max(curLayout.bounds.spanZ * 0.62, (curLayout.bounds.spanX * 0.58) / Math.max(0.5, aspect));
        const halfW = halfH * aspect;
        orthoCam.left = -halfW; orthoCam.right = halfW;
        orthoCam.top = halfH; orthoCam.bottom = -halfH;
        orthoCam.updateProjectionMatrix();
      }
    }

    const packTexCache = new Map();
    function getBoxMaterials(label, colorHex) {
      const key = `${label}|${colorHex}`;
      if (packTexCache.has(key)) return packTexCache.get(key);
      const makeSide = () => canvasTex(128, 96, (g, w, h) => {
        g.fillStyle = '#c29258'; g.fillRect(0, 0, w, h);
        g.strokeStyle = '#7c5830'; g.lineWidth = 4; g.strokeRect(2, 2, w - 4, h - 4);
        g.fillStyle = colorHex || '#38bdf8'; g.fillRect(8, 8, w - 16, 12);
        g.fillStyle = '#1e293b'; g.font = '800 28px Consolas, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(String(label || '').slice(0, 6), w / 2, h / 2 + 10);
      });
      const sideMat = new THREE.MeshStandardMaterial({ map: makeSide(), roughness: 0.8 });
      const topMat = new THREE.MeshStandardMaterial({ color: 0xcba16d, roughness: 0.85 });
      const mats = [sideMat, sideMat, topMat, MATS.dark, sideMat, sideMat];
      packTexCache.set(key, mats);
      return mats;
    }

    function ensureItemMesh(idKey, itemObj, isSmall) {
      let rec = dyn.items.get(idKey);
      if (rec) return rec;
      const g = new THREE.Group();
      const shape = String(itemObj.shape || '').toLowerCase();
      const isCyl = shape === 'circle' || shape === 'cylinder' || shape === 'can' || shape === 'cell';
      const dim = isSmall ? [0.40, 0.30, 0.40] : [0.58, 0.36, 0.48];
      let boxMesh;
      if (isCyl) {
        const rad = dim[0] * 0.46;
        const cylMat = std(itemObj.color || '#38bdf8', { metalness: 0.65, roughness: 0.25 });
        boxMesh = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, dim[1], 20), cylMat);
        boxMesh.position.y = dim[1] / 2;
        boxMesh.castShadow = boxMesh.receiveShadow = true;
        g.add(boxMesh);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.68, rad * 0.68, 0.014, 16), MATS.steel);
        cap.position.y = dim[1] + 0.004;
        g.add(cap);
      } else {
        boxMesh = new THREE.Mesh(new THREE.BoxGeometry(dim[0], dim[1], dim[2]), getBoxMaterials(itemObj.label || `#${itemObj.packId || itemObj.id}`, itemObj.color || '#38bdf8'));
        boxMesh.position.y = dim[1] / 2;
        boxMesh.castShadow = boxMesh.receiveShadow = true;
        g.add(boxMesh);
      }

      const stkMat = new THREE.MeshStandardMaterial({
        color: itemObj.color || '#38bdf8',
        emissive: itemObj.color || '#38bdf8',
        emissiveIntensity: 0.25,
        roughness: 0.45,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      });
      const stk = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.11), stkMat);
      stk.rotation.x = -Math.PI / 2;
      stk.position.y = dim[1] + 0.012;
      g.add(stk);

      // Cyan wireframe highlight when selected in 3D
      const selEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(dim[0] + 0.06, dim[1] + 0.06, dim[2] + 0.06));
      const selBox = new THREE.LineSegments(selEdges, new THREE.LineBasicMaterial({ color: 0x38bdf8 }));
      selBox.position.y = dim[1] / 2;
      selBox.visible = false;
      g.add(selBox);

      // Emerald Jolt collider wireframe when physics overlay is enabled
      const physEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(dim[0], dim[1], dim[2]));
      const physBox = new THREE.LineSegments(physEdges, new THREE.LineBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.78 }));
      physBox.position.y = dim[1] / 2;
      physBox.visible = showPhysicsOverlay;
      g.add(physBox);

      const haloMat = new THREE.SpriteMaterial({ map: TEX.halo, transparent: true, opacity: 0, depthWrite: false });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.set(1.2, 1.2, 1);
      halo.position.y = dim[1] / 2;
      halo.visible = false;
      g.add(halo);

      const tagText = `#${itemObj.packId || itemObj.id || ''} ${itemObj.label || ''}`.trim();
      const labelObj = cssObj(tagText, 'p3d-tag', itemObj.color || '#38bdf8', [0, dim[1] + 0.24, 0], g);

      tagPickable(g, {
        kind: 'item',
        key: idKey,
        itemId: itemObj.id,
        packId: itemObj.packId || itemObj.id,
        name: tagText || idKey
      });

      sceneRoot.add(g);
      rec = { g, boxMesh, stkMat, halo, labelObj, selBox, physBox, itemId: itemObj.id, packId: itemObj.packId || itemObj.id, x: 0, y: 0.5, z: 0, tx: 0, ty: 0.5, tz: 0, snapped: false };
      dyn.items.set(idKey, rec);
      return rec;
    }

    function syncLiveTargets(dt) {
      if (!curSnap || !curLayout || !simEngine) return;
      const fs = curSnap.state?.flow || {};

      // 1. Belts UV scroll + gearmotor LEDs (respects 벨트 모션 toggle)
      const evalTrackDir = (trRaw) => {
        const fwd = trRaw.runExpr ? (simEngine.evalPlantExpr(trRaw.runExpr) !== 0) : (trRaw.motorDev ? simEngine.getBit(trRaw.motorDev) : false);
        const rev = trRaw.revExpr ? (simEngine.evalPlantExpr(trRaw.revExpr) !== 0) : (trRaw.revMotorDev ? simEngine.getBit(trRaw.revMotorDev) : false);
        const stopped = trRaw.stopExpr ? (simEngine.evalPlantExpr(trRaw.stopExpr) !== 0) : false;
        return !stopped && fwd && !rev ? 1 : (!stopped && rev && !fwd ? -1 : 0);
      };
      for (const b of dyn.belts) {
        if (!simUiState.beltMotionEnabled) continue;
        const tr = b.trSpec.raw;
        const dir = evalTrackDir(tr);
        if (dir !== 0) {
          const spd = ((Number(tr.speed ?? 65) / curLayout.pxPerMeter) / 0.34) * 0.45;
          b.tex.offset.x = (b.tex.offset.x - dir * spd * dt) % 1;
        }
      }
      for (const mt of (dyn.motors || [])) {
        const dir = evalTrackDir(mt.trSpec.raw);
        mt.ledMat.color.setHex(dir > 0 ? 0x22c55e : (dir < 0 ? 0xf59e0b : 0x475569));
      }

      // 1B. Turntable rotary platters smooth 0°↔90° actuation
      for (const tt of (dyn.turntables || [])) {
        const targetDeg = Number(fs.turntableStates?.[tt.id]?.angleDeg ?? tt.initDeg ?? 0);
        tt.curDeg += (targetDeg - tt.curDeg) * Math.min(1, dt * 14);
        tt.group.rotation.y = tt.baseRotY - (tt.curDeg * Math.PI / 180);
        if (tt.ledMat) {
          const isRot = tt.curDeg >= 45;
          const hex = isRot ? 0xf59e0b : 0x38bdf8;
          tt.ledMat.color.setHex(hex);
          tt.ledMat.emissive.setHex(hex);
        }
      }

      // 1C. Chain Transfer lift bars + Scale weight labels
      for (const ct of (dyn.chainTransfers || [])) {
        const targetLift = Number(fs.chainTransferStates?.[ct.id]?.liftPos ?? 0);
        ct.liftPos += (targetLift - ct.liftPos) * Math.min(1, dt * 16);
        ct.liftGroup.position.y = ct.liftPos * 0.06;
        const activeHex = ct.liftPos > 0.15 ? 0xf59e0b : 0x64748b;
        for (const m of ct.railMats) m.color.setHex(activeHex);
      }
      for (const sc of (dyn.scales || [])) {
        const wVal = sc.tr.weightWordDev ? simEngine.getWord(sc.tr.weightWordDev) : 0;
        const txt = `⚖️ ${wVal}`;
        if (sc.lbl?.element && txt !== sc.lastTxt) {
          sc.lastTxt = txt;
          sc.lbl.element.textContent = txt;
        }
      }

      // 1D. Complex Stations 3D animation
      const csMap = curSnap.state?.complexStationStates || {};
      for (const st of (dyn.complexStations || [])) {
        const cs = csMap[st.id];
        if (!cs) continue;
        if (st.type === 'machining_center') {
          st.door.position.y = 0.75 + Number(cs.doorPos || 0) * 0.85;
          const hex = cs.error ? 0xef4444 : (cs.busy ? 0x38bdf8 : (cs.done ? 0x22c55e : 0x64748b));
          st.spindleMat.color.setHex(hex);
          st.spindleMat.emissive.setHex(hex);
        } else if (st.type === 'pick_and_place') {
          st.car.position.x = (Number(cs.x || 0) - 0.5) * 1.8;
          const zExt = 0.35 + Number(cs.z || 0) * 0.9;
          st.arm.scale.y = zExt / 0.9;
          st.arm.position.y = -zExt / 2;
          st.grip.position.y = -zExt;
          st.gripMat.color.setHex(cs.holdingItem ? 0xf59e0b : 0x94a3b8);
        } else if (st.type === 'stacker_crane') {
          st.mast.position.x = (Number(cs.curX || 0) / st.cols - 0.5) * 2.8;
          const yVal = 0.35 + Number(cs.curZ || 0) * 0.6 + Number(cs.liftPos || 0) * 0.15;
          st.lift.position.y = yVal;
          st.fork.position.y = yVal;
          st.fork.position.z = Number(cs.forkPos || 0) * 0.55;
        } else if (st.type === 'process_tank') {
          const ratio = Math.max(0.02, Math.min(1, Number(cs.level || 0) / 100));
          const h = st.maxH * ratio;
          st.liq.scale.y = h;
          st.liq.position.y = st.baseY + h / 2;
          if (st.lbl?.element) st.lbl.element.textContent = `${st.baseName} (${Number(cs.level || 0).toFixed(1)}%)`;
        }
      }

      // 2. Stoppers / Pushers smooth actuation
      for (const s of dyn.stoppers) {
        const stp = s.stp;
        const rawCond = stp.when ? (simEngine.evalPlantExpr(stp.when) !== 0) : (stp.dev ? simEngine.getBit(stp.dev) : true);
        const blocked = stp.invert ? !rawCond : rawCond;
        const targetP = blocked ? 1 : 0;
        const step = Math.min(1, dt * (s.kind === 'pusher' ? 16 : 7));
        s.p += (targetP - s.p) * step;
        if (s.kind === 'pusher') {
          const ext = s.p * 0.72;
          const sg = Number(s.sideSign || 1);
          s.plate.position.z = sg * (-0.40 + ext);
          const rodLen = 0.2 + ext;
          for (const r of s.rods) {
            r.scale.y = rodLen / 0.2;
            r.position.z = sg * (-0.56 + ext / 2);
          }
        } else {
          s.mesh.position.y = s.downY + (s.upY - s.downY) * s.p;
        }
      }

      // 3. Sensors LED & beam
      for (const sn of dyn.sensors) {
        const on = sn.dev ? simEngine.getBit(sn.dev) : false;
        sn.ledMat.color.setHex(on ? 0xef4444 : 0x34d399);
        if (sn.beamMat) sn.beamMat.opacity = on ? 0.85 : 0.28;
        if (sn.fovMat) sn.fovMat.opacity = on ? 0.45 : 0.16;
      }

      // 4. Stations probe vertical drop + verdict lamp dome + live HUD label
      for (const st of dyn.stations) {
        const stKey = String(st.dev || st.id || '').trim().toUpperCase();
        const stState = fs.stationStates?.[stKey] || null;
        const on = st.dev ? simEngine.getBit(st.dev) : false;
        const target = on ? 1 : 0;
        st.p += (target - st.p) * Math.min(1, dt * 6);
        const py = 1.02 - st.p * 0.18;
        st.head.position.y = py;
        const rodLen = Math.max(0.05, 1.12 - py);
        st.rod.scale.y = rodLen / 0.18;
        st.rod.position.y = (1.12 + py) / 2;

        const vCode = Number(stState?.verdict || 0);
        if (st.lampMat) {
          let hex = 0x64748b;
          let em = 0.20;
          if (on) { hex = 0x38bdf8; em = 1.0; }
          else if (vCode === 1) { hex = 0x22c55e; em = 0.9; }
          else if (vCode === 2) { hex = 0xf59e0b; em = 0.95; }
          else if (vCode >= 3) { hex = 0xef4444; em = 1.0; }
          st.lampMat.color.setHex(hex);
          st.lampMat.emissive.setHex(hex);
          st.lampMat.emissiveIntensity = em;
        }
        if (st.lbl && st.lbl.element) {
          if (on) {
            st.lbl.element.textContent = `🔬 ${st.baseName}: 계측중...`;
            st.lbl.element.style.setProperty('--c', '#38bdf8');
          } else if (stState && stState.verdict > 0) {
            st.lbl.element.textContent = `${st.baseName} · ${stState.verdictLabel} (${stState.ocvMv}mV)`;
            st.lbl.element.style.setProperty('--c', stState.verdictColor || '#22c55e');
          } else {
            st.lbl.element.textContent = st.baseName;
            st.lbl.element.style.setProperty('--c', '#fbbf24');
          }
        }
      }

      // 5. Branch actuators (pop-up wheels, side-aware pneumatic pusher synced to branchStates, or pivot arm)
      for (const wc of dyn.popupWheelCtrls) {
        wc.anyActive = false;
        wc.isConflict = false;
        wc.isStall = false;
      }
      for (const b of dyn.branches) {
        const bs = fs.branchStates?.[b.bKey] || null;
        const on = b.br.when ? (simEngine.evalPlantExpr(b.br.when) !== 0) : false;
        const st = bs?.status || '';
        const isWarn = st === 'jam' || st === 'miss' || st === 'conflict' || st === 'stall';
        if (b.kind === 'pusher') {
          const curDivertCount = Number(bs?.divertedCount || 0);
          if (curDivertCount > (b.lastDivertCount || 0)) {
            b.lastDivertCount = curDivertCount;
            b.kickT = 0.52;
          } else if (bs && curDivertCount === 0 && b.lastDivertCount > 0) {
            b.lastDivertCount = 0;
          }
          if ((on || bs?.cmdOn) && !b.prevOn) {
            b.kickT = Math.max(b.kickT || 0, 0.52);
          }
          b.prevOn = Boolean(on || bs?.cmdOn);

          let kickP = 0;
          if ((b.kickT || 0) > 0) {
            const elapsedKick = 0.52 - b.kickT;
            if (elapsedKick < 0.12) kickP = elapsedKick / 0.12;
            else if (elapsedKick < 0.28) kickP = 1;
            else kickP = Math.max(0, 1 - (elapsedKick - 0.28) / 0.24);
            b.kickT = Math.max(0, b.kickT - dt);
          }
          const simRod = (bs && typeof bs.rodPos === 'number') ? bs.rodPos : (on ? 1 : 0);
          const targetP = Math.max(simRod, kickP);
          b.p += (targetP - b.p) * Math.min(1, dt * 18);
          const ext = b.p * 0.72;
          const sg = Number(b.sidePushSign || 1);
          b.plate.position.z = sg * (-0.40 + ext);
          const rodLen = 0.2 + ext;
          for (const r of b.rods) {
            r.scale.y = rodLen / 0.2;
            r.position.z = sg * (-0.56 + ext / 2);
          }
          if (b.solLedMat) b.solLedMat.color.setHex((on || b.p > 0.15) ? 0x38bdf8 : 0x334155);
          if (b.fLedMat) b.fLedMat.color.setHex(b.p >= 0.85 ? 0xf59e0b : 0x334155);
          if (b.bLedMat) b.bLedMat.color.setHex(b.p <= 0.10 ? 0x22c55e : 0x334155);
          if (b.lbl && b.lbl.element) {
            const stTag = isWarn ? ` [${st.toUpperCase()}]` : (b.p > 0.25 ? ' [작동]' : '');
            b.lbl.element.textContent = `↱${b.baseLabel}${stTag}`;
            b.lbl.element.style.setProperty('--c', isWarn ? '#ef4444' : ((on || b.p > 0.25) ? '#f59e0b' : '#94a3b8'));
          }
        } else if (b.kind === 'pivot') {
          const targetP = on ? 1 : 0;
          b.p += (targetP - b.p) * Math.min(1, dt * 10);
          b.armPivot.rotation.y = Number(b.sidePushSign || 1) * b.p * (Math.PI / 4);
        } else {
          const wc = b.wheelCtrl;
          if (wc) {
            if (on || st === 'active' || st === 'diverted') wc.anyActive = true;
            if (st === 'conflict') wc.isConflict = true;
            if (st === 'stall') wc.isStall = true;
          }
          if (b.arrowMat) {
            if (st === 'conflict') { b.arrowMat.color.setHex(0xef4444); b.arrowMat.opacity = 0.96; }
            else if (st === 'stall') { b.arrowMat.color.setHex(0xf97316); b.arrowMat.opacity = 0.90; }
            else if (on) { b.arrowMat.color.setHex(0xfbbf24); b.arrowMat.opacity = 0.95; }
            else { b.arrowMat.color.setHex(0xfbbf24); b.arrowMat.opacity = 0.38; }
          }
          if (b.lbl && b.lbl.element) {
            const stTag = st === 'conflict' ? ' [CONFLICT]' : (st === 'stall' ? ' [STALL]' : (on ? ' [ON]' : ''));
            b.lbl.element.textContent = `↱${b.baseLabel}${stTag}`;
            b.lbl.element.style.setProperty('--c', st === 'conflict' ? '#ef4444' : (st === 'stall' ? '#fb923c' : (on ? '#fbbf24' : '#94a3b8')));
          }
        }
      }
      for (const wc of dyn.popupWheelCtrls) {
        if (wc.isConflict) {
          wc.wheelMat.emissive.setHex(0xdc2626);
          wc.wheelMat.emissiveIntensity = 0.85;
          for (const wg of wc.wheels) wg.position.y = (wc.beltY || 0.50) + 0.024;
        } else if (wc.isStall) {
          wc.wheelMat.emissive.setHex(0xea580c);
          wc.wheelMat.emissiveIntensity = 0.65;
          for (const wg of wc.wheels) wg.position.y = (wc.beltY || 0.50) + 0.002;
        } else {
          if (wc.anyActive) wc.spinT = 0.6;
          if (wc.spinT > 0) {
            wc.spinT = Math.max(0, wc.spinT - dt);
            wc.wheelMat.emissive.setHex(0x0284c7);
            wc.wheelMat.emissiveIntensity = 0.55;
            for (const wg of wc.wheels) {
              wg.position.y = (wc.beltY || 0.50) + 0.025;
              wg.rotation.y += dt * 10;
            }
          } else {
            wc.wheelMat.emissiveIntensity = 0;
            for (const wg of wc.wheels) wg.position.y = (wc.beltY || 0.50) + 0.002;
          }
        }
      }

      // 6. Removers flash on sink increment
      for (const rm of dyn.removers) {
        const cnt = Number(fs.sinkCounts?.[rm.sink] || 0);
        if (cnt > rm.prevCount) {
          rm.flashT = 0.5;
          rm.prevCount = cnt;
        }
        if (rm.flashT > 0) {
          rm.flashT = Math.max(0, rm.flashT - dt);
          rm.mat.opacity = 0.30 + rm.flashT * 0.6;
        } else {
          rm.mat.opacity = 0.28;
        }
      }

      // 7. Racks pallet visibility + overheat/lock status
      const seenItemKeys = new Set();
      for (const [rkId, rObj] of dyn.racks.entries()) {
        const slots = fs.rackSlots?.[rkId] || [];
        const statuses = fs.rackStatuses?.[rkId] || [];
        rObj.cells.forEach((cell, idx) => {
          const item = slots[idx] || null;
          const stVal = Number(statuses[idx] || 0);
          cell.pallet.visible = Boolean(item);
          cell.heatMesh.visible = stVal === 2 || stVal === 99;
          cell.lockMesh.visible = stVal === 1 || stVal === 3 || stVal === -1;
          if (cell.heatMesh.visible) {
            cell.heatMesh.material.opacity = 0.18 + 0.18 * (0.5 + 0.5 * Math.sin(performance.now() * 0.008));
          }
          if (item) {
            const key = `slot_${rkId}_${idx}_${item.packId || item.id}`;
            seenItemKeys.add(key);
            const isSmall = Number(item.attrs?.cellType || 0) === 4 || /4S/i.test(item.label || '');
            const rec = ensureItemMesh(key, item, isSmall);
            rec.tx = cell.x; rec.ty = cell.y; rec.tz = cell.z;
            if (!rec.snapped) { rec.x = rec.tx; rec.y = rec.ty; rec.z = rec.tz; rec.snapped = true; }
          }
        });
      }

      // 8. Stacker Cranes smooth X, lift Y & fork Z-extension
      for (const [mvId, cObj] of dyn.cranes.entries()) {
        const ms = fs.moverStates?.[mvId];
        if (!ms) continue;
        const wx = curLayout.toX(ms.x);
        let wy = 0.50;
        let targetForkZ = 0;
        const rk = cObj.spec.rackId ? curLayout.racks.find(r => r.id === cObj.spec.rackId) : null;
        if (rk && ms.currentSlot >= 1) {
          const sIdx = ms.currentSlot - 1;
          const l = rk.colMajor ? (sIdx % rk.rows) : Math.floor(sIdx / rk.cols);
          const slotY = rk.baseY + l * rk.levelH + 0.10;
          const insideRack = ms.x >= rk.raw.x - 15 && ms.x <= rk.raw.x + rk.cols * 50 + 15;
          if (insideRack) {
            wy = slotY;
            if (ms.arrived) targetForkZ = cObj.spec.dir * 0.58;
          }
        }
        const pickOn = cObj.spec.raw.pickExpr ? (simEngine.evalPlantExpr(cObj.spec.raw.pickExpr) !== 0) : (cObj.spec.raw.pickDev ? simEngine.getBit(cObj.spec.raw.pickDev) : false);
        const placeOn = cObj.spec.raw.placeExpr ? (simEngine.evalPlantExpr(cObj.spec.raw.placeExpr) !== 0) : (cObj.spec.raw.placeDev ? simEngine.getBit(cObj.spec.raw.placeDev) : false);
        if (pickOn || placeOn) targetForkZ = cObj.spec.dir * 0.72;

        const lerpK = Math.min(1, dt * 10);
        cObj.x += (wx - cObj.x) * lerpK;
        cObj.y += (wy - cObj.y) * lerpK;
        cObj.offZ += (targetForkZ - cObj.offZ) * lerpK;

        cObj.g.position.x = cObj.x;
        cObj.lift.position.y = cObj.y;
        const near = -cObj.spec.dir * 0.14;
        const far = cObj.offZ + cObj.spec.dir * 0.26;
        for (const f of cObj.forks) {
          f.scale.z = Math.max(0.08, Math.abs(far - near) / 0.85);
          f.position.z = (far + near) / 2;
        }
        if (ms.holdingItem) {
          const hi = ms.holdingItem;
          const key = `crane_${mvId}_${hi.packId || hi.id}`;
          seenItemKeys.add(key);
          const isSmall = Number(hi.attrs?.cellType || 0) === 4 || /4S/i.test(hi.label || '');
          const rec = ensureItemMesh(key, hi, isSmall);
          rec.tx = cObj.x;
          rec.ty = cObj.y + 0.01;
          rec.tz = cObj.spec.railZ + cObj.offZ * 0.65;
          if (!rec.snapped) { rec.x = rec.tx; rec.y = rec.ty; rec.z = rec.tz; rec.snapped = true; }
        }
      }

      // 9. Moving Track Items smooth interpolation + Jolt WASM 3D rigid-body pose
      for (const it of (fs.items || [])) {
        if (!it) continue;
        const key = `item_${it.id}`;
        seenItemKeys.add(key);
        const isSmall = Number(it.attrs?.cellType || 0) === 4 || /4S/i.test(it.label || '');
        const rec = ensureItemMesh(key, it, isSmall);
        const p3 = it.phys3d;
        const dropped = Boolean(it.dropped || p3?.dropped);
        rec.tx = dropped && p3 ? Number(p3.x) : curLayout.toX(it.x);
        rec.ty = p3 ? Math.max(0.0, Number(p3.y)) : ((it.trackId && dyn.trackBeltY.get(it.trackId)) ?? 0.50);
        rec.tz = dropped && p3 ? Number(p3.z) : curLayout.toZ(it.y);
        if (p3 && Number.isFinite(p3.qx) && Number.isFinite(p3.qw)) {
          rec.tq = [p3.qx, p3.qy, p3.qz, p3.qw];
        } else {
          rec.tq = null;
        }
        if (!rec.snapped) { rec.x = rec.tx; rec.y = rec.ty; rec.z = rec.tz; rec.snapped = true; }
        const overheated = dropped || Number(it.attrs?.temp || 0) >= 400 || Boolean(it.attrs?.overheat) || /발열|과열/i.test(it.badge || '');
        rec.halo.visible = overheated;
        if (overheated) rec.halo.material.opacity = 0.45 + 0.35 * (0.5 + 0.5 * Math.sin(performance.now() * 0.01));
      }

      for (const [k, rec] of Array.from(dyn.items.entries())) {
        if (!seenItemKeys.has(k)) {
          pickables = pickables.filter(x => x !== rec.g);
          disposeTree(rec.g);
          sceneRoot.remove(rec.g);
          dyn.items.delete(k);
          if (followItemKey === k) setFollowItemKey('');
          if (selectedPick && selectedPick.kind === 'item' && selectedPick.key === k) {
            selectedPick = null;
            renderInspector(true);
          }
        } else {
          const kItem = Math.min(1, dt * 14);
          rec.x += (rec.tx - rec.x) * kItem;
          rec.y += (rec.ty - rec.y) * kItem;
          rec.z += (rec.tz - rec.z) * kItem;
          rec.g.position.set(rec.x, rec.y, rec.z);
          if (rec.tq) {
            rec.g.quaternion.set(rec.tq[0], rec.tq[1], rec.tq[2], rec.tq[3]);
          } else {
            rec.g.quaternion.identity();
          }
          const isSel = Boolean(selectedPick && selectedPick.kind === 'item' && selectedPick.key === k);
          if (rec.selBox) rec.selBox.visible = isSel;
          if (rec.physBox) rec.physBox.visible = showPhysicsOverlay;
        }
      }

      // Selection floor ring highlight for non-item picks
      if (selRingMesh) {
        if (selectedPick && selectedPick.kind !== 'item' && Array.isArray(selectedPick.worldPos)) {
          selRingMesh.visible = true;
          selRingMesh.position.set(selectedPick.worldPos[0], 0.025, selectedPick.worldPos[2]);
          const sc = 1 + 0.08 * Math.sin(performance.now() * 0.008);
          selRingMesh.scale.set(sc, sc, 1);
        } else {
          selRingMesh.visible = false;
        }
      }

      // 10. Visual Widgets live animation
      for (const wg of dyn.widgets) {
        const wRaw = wg.spec.raw;
        const rule = wRaw.ruleId ? curRuleById.get(wRaw.ruleId) : null;
        if (wg.type === 'siren') {
          const on = wg.spec.dev ? readSimDevBool(wg.spec.dev) : false;
          if (on) {
            wg.t = (wg.t + dt * 2.5) % 1;
            wg.domeMat.emissiveIntensity = 0.7 + 0.6 * Math.sin(performance.now() * 0.015);
            wg.ring.scale.setScalar(1 + wg.t * 1.4);
            wg.ringMat.opacity = 0.7 * (1 - wg.t);
          } else {
            wg.domeMat.emissiveIntensity = 0.1;
            wg.ringMat.opacity = 0;
          }
        } else if (wg.type === 'stacklight') {
          for (const t of wg.tiers) {
            const on = t.dev ? readSimDevBool(t.dev) : false;
            t.mat.emissiveIntensity = on ? 1.15 : 0.08;
          }
        } else if (wg.type === 'display') {
          const devName = wg.spec.dev || wg.spec.raw?.valueDev || '';
          const rawVal = devName ? readSimDevNumeric(devName) : 0;
          const dec = Number(wg.spec.raw?.decimals || 0);
          const scale = Number(wg.spec.raw?.scale || 1);
          const vNum = rawVal * scale;
          let txt;
          if (dec > 0) {
            txt = vNum.toFixed(dec);
          } else {
            const iv = Math.round(vNum);
            txt = iv < 0 ? '-' + String(Math.abs(iv)).padStart(3, '0') : String(iv).padStart(4, '0');
          }
          if (txt !== wg.lastTxt) {
            wg.lastTxt = txt;
            wg.drawDisplay(txt);
          }
        } else if (wg.type === 'lamp') {
          const on = wg.spec.dev ? readSimDevBool(wg.spec.dev) : false;
          wg.mat.emissiveIntensity = on ? 1.1 : 0.08;
        } else if (wg.type === 'tank') {
          const ratio = rule ? Math.max(0.02, Math.min(1, Number(rule.position) || 0))
            : (wg.spec.dev ? Math.max(0.02, Math.min(1, readSimDevNumeric(wg.spec.dev) / Math.max(1, Number(wRaw.max || 100)))) : 0.35);
          const h = wg.maxH * ratio;
          wg.liq.scale.y = h;
          wg.liq.position.y = wg.baseY + h / 2;
        } else if (wg.type === 'pump') {
          const on = wg.spec.dev ? readSimDevBool(wg.spec.dev) : (rule ? Number(rule.position) > 0 : false);
          if (on) wg.spin.rotation.y += dt * 10;
        } else if (wg.type === 'valve') {
          const on = wg.spec.dev ? readSimDevBool(wg.spec.dev) : (rule ? Number(rule.position) > 0.5 : false);
          wg.handle.rotation.y = on ? 0 : Math.PI / 2;
          wg.hMat.color.setHex(on ? 0x22c55e : 0xef4444);
        } else if (wg.type === 'elevator') {
          const ratio = rule ? Math.max(0, Math.min(1, Number(rule.position) || 0)) : 0;
          wg.car.position.y = 0.25 + ratio * 1.75;
        }
      }
    }

    function setFollowItemKey(key) {
      followItemKey = key || '';
      const fBtn = document.getElementById('btn-sim-3d-follow');
      if (fBtn) {
        fBtn.style.display = followItemKey ? '' : 'none';
        fBtn.className = followItemKey ? 'btn btn-primary' : 'btn btn-outline';
      }
    }

    function flyToWorldPoint(pt) {
      if (!pt || cameraMode === 'top') return;
      const targetLook = new THREE.Vector3(pt[0], Math.max(0.35, pt[1] || 0.5), pt[2]);
      const offset = perspCam.position.clone().sub(pControls.target);
      const curDist = offset.length();
      const desiredDist = Math.min(Math.max(curDist, 3.8), 6.2);
      offset.normalize().multiplyScalar(desiredDist);
      camFly = { targetLook, targetPos: targetLook.clone().add(offset), ttl: 0.45 };
    }

    function getPickWorldPos(meta) {
      if (!meta) return null;
      if (meta.kind === 'item') {
        const rec = dyn.items.get(meta.key);
        return rec ? [rec.x, rec.y + 0.25, rec.z] : null;
      }
      return Array.isArray(meta.worldPos) ? meta.worldPos : null;
    }

    function getForceStatus(dev) {
      if (!dev || !simEngine || !simEngine.forcedBits) return null;
      const key = String(dev).trim().toUpperCase();
      return simEngine.forcedBits.has(key) ? (simEngine.forcedBits.get(key) ? 'ON' : 'OFF') : null;
    }

    function renderInspector(forceRebuild = false) {
      if (!inspectorEl) return;
      if (!selectedPick || !simEngine) {
        if (inspectorEl.style.display !== 'none') {
          inspectorEl.style.display = 'none';
          lastInspectorSig = '';
        }
        return;
      }
      const m = selectedPick;
      const fs = simEngine.plantState?.flow || {};
      let title = m.name || m.dev || m.kind;
      let rows = [];
      let actions = [];

      if (m.kind === 'sensor') {
        const dev = m.dev;
        const val = dev ? simEngine.getBit(dev) : false;
        const fSt = getForceStatus(dev);
        const cmt = dev ? getSimDeviceComment(dev) : '';
        title = `📡 센서: ${esc(m.name)}`;
        rows.push(`디바이스: <b>${esc(dev || '-')}</b>${cmt ? ` (${esc(cmt)})` : ''}`);
        rows.push(`현재 상태: <b style="color:${val ? '#34d399' : '#94a3b8'}">${val ? 'ON' : 'OFF'}</b> · 제어: <b>${fSt ? `강제 ${fSt}` : '자동(물리)'}</b>`);
        if (dev) {
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'ON' ? 'active' : ''}" data-act="force-on">🟢 강제 ON</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'OFF' ? 'danger' : ''}" data-act="force-off">🔴 강제 OFF</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${!fSt ? 'active' : ''}" data-act="force-auto">🔄 자동</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn" data-act="watch-dev">📌 워치</button>`);
        }
      } else if (m.kind === 'item') {
        const it = (fs.items || []).find(x => x && x.id === m.itemId) || null;
        title = `📦 화물 #${esc(m.packId || m.itemId)}`;
        if (it) {
          const isOverheat = Boolean(it.attrs?.overheat || Number(it.attrs?.temp || 0) >= 400 || /과열|발열/.test(it.badge || ''));
          rows.push(`재질/형상: ${esc(it.material || '-')} / ${esc(it.shape || 'rect')} · 상태: ${esc(it.state || '-')}`);
          rows.push(`트랙: ${esc(it.trackId || '-')} (${Math.round(Number(it.u || 0) * 100)}%)`);
          rows.push(`배지/낙하: <b style="color:${isOverheat || it.dropped ? '#f87171' : '#38bdf8'}">${esc(it.badge || (isOverheat ? '과열' : '정상'))}</b>${it.dropped ? ' · ⚠️ 낙하' : ''}`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${followItemKey === m.key ? 'active' : ''}" data-act="toggle-follow">${followItemKey === m.key ? '📷 추적 중' : '📷 카메라 추적'}</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${isOverheat ? 'warn' : ''}" data-act="toggle-overheat">${isOverheat ? '❄️ 정상화' : '🔥 과열 주입'}</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn danger" data-act="remove-item">🗑 제거</button>`);
        } else {
          rows.push('라인에서 이동/배출 완료됨');
        }
      } else if (m.kind === 'emitter') {
        title = `🟦 투입 Emitter: ${esc(m.name)}`;
        rows.push(`트랙 ID: ${esc(m.trackId)} · 누적 투입: ${Number(fs.totalSpawned || 0)}개`);
        actions.push(`<button type="button" class="sim-3d-insp-btn active" data-act="spawn-here">+ 📦 화물 투입</button>`);
        actions.push(`<button type="button" class="sim-3d-insp-btn" data-act="focus-here">🎯 포커스</button>`);
      } else if (m.kind === 'remover') {
        title = `🟥 배출구: ${esc(m.sink)}`;
        rows.push(`누적 배출: <b>${Number(fs.sinkCounts?.[m.sink] || 0)}</b>개`);
        actions.push(`<button type="button" class="sim-3d-insp-btn" data-act="focus-here">🎯 포커스</button>`);
      } else if (m.kind === 'track') {
        const mOn = m.motorDev ? simEngine.getBit(m.motorDev) : false;
        const fSt = m.motorDev ? getForceStatus(m.motorDev) : null;
        const onTr = (fs.items || []).filter(x => x && x.trackId === m.trackId).length;
        title = `🛤️ 컨베이어: ${esc(m.name)}`;
        rows.push(`구동: ${esc(m.motorDev || '-')} (<b style="color:${mOn ? '#34d399' : '#94a3b8'}">${mOn ? 'RUN' : 'STOP'}</b>) · 화물: ${onTr}개`);
        actions.push(`<button type="button" class="sim-3d-insp-btn active" data-act="spawn-here">+ 📦 투입</button>`);
        if (m.motorDev) {
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'ON' ? 'active' : ''}" data-act="force-on">모터 강제ON</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'OFF' ? 'danger' : ''}" data-act="force-off">강제OFF</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${!fSt ? 'active' : ''}" data-act="force-auto">자동</button>`);
        }
      } else if (m.kind === 'stopper' || m.kind === 'branch') {
        const expr = m.when || m.dev || '';
        const actOn = m.when ? (simEngine.evalPlantExpr(m.when) !== 0) : (m.dev ? simEngine.getBit(m.dev) : false);
        const fSt = m.dev ? getForceStatus(m.dev) : null;
        title = `${m.kind === 'branch' ? '🔀 분기기' : '🛑 스토퍼'}: ${esc(m.name)}`;
        rows.push(`조건: ${esc(expr || '-')} · 상태: <b style="color:${actOn ? '#fbbf24' : '#94a3b8'}">${actOn ? '작동' : '대기'}</b>`);
        if (m.dev) {
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'ON' ? 'active' : ''}" data-act="force-on">강제 ON</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'OFF' ? 'danger' : ''}" data-act="force-off">강제 OFF</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${!fSt ? 'active' : ''}" data-act="force-auto">자동</button>`);
        }
        if (m.kind === 'branch') {
          actions.push(`<button type="button" class="sim-3d-insp-btn" data-act="open-branch">하단 분기 상세</button>`);
        }
      } else if (m.kind === 'rack_cell') {
        const slots = fs.rackSlots?.[m.rackId] || [];
        const statuses = fs.rackStatuses?.[m.rackId] || [];
        const sItem = slots[m.slotIdx] || null;
        const stVal = Number(statuses[m.slotIdx] || 0);
        const isLock = stVal === 1 || stVal === 3 || stVal === -1;
        const isHeat = stVal === 2 || stVal === 99;
        title = `🗄️ ${esc(m.rackName || m.rackId)} #${m.slotNum}`;
        rows.push(`좌표: ${m.col}열 ${m.row}단 · 화물: ${sItem ? `#${esc(sItem.packId || sItem.id)}` : '비어 있음'}`);
        rows.push(`상태: ${isHeat ? '🔥 과열' : (isLock ? '🔒 잠금' : '정상')}`);
        actions.push(`<button type="button" class="sim-3d-insp-btn ${isLock ? 'warn' : ''}" data-act="rack-lock">🔒 잠금 토글</button>`);
        actions.push(`<button type="button" class="sim-3d-insp-btn ${isHeat ? 'danger' : ''}" data-act="rack-heat">🔥 과열 토글</button>`);
      } else {
        const dev = m.dev;
        const val = dev ? readSimDevBool(dev) : false;
        const fSt = getForceStatus(dev);
        title = `⚙️ ${esc(m.name || m.kind)}`;
        if (dev) rows.push(`디바이스: <b>${esc(dev)}</b> (${val ? 'ON' : 'OFF'})${fSt ? ` [강제 ${fSt}]` : ''}`);
        if (dev) {
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'ON' ? 'active' : ''}" data-act="force-on">강제 ON</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${fSt === 'OFF' ? 'danger' : ''}" data-act="force-off">강제 OFF</button>`);
          actions.push(`<button type="button" class="sim-3d-insp-btn ${!fSt ? 'active' : ''}" data-act="force-auto">자동</button>`);
        }
        actions.push(`<button type="button" class="sim-3d-insp-btn" data-act="focus-here">🎯 포커스</button>`);
      }

      const sig = `${title}|${rows.join('|')}|${actions.join('|')}`;
      if (!forceRebuild && sig === lastInspectorSig) return;
      lastInspectorSig = sig;
      inspectorEl.style.display = 'block';
      inspectorEl.innerHTML = [
        `<div class="sim-3d-insp-head"><span>${title}</span><button type="button" class="sim-3d-insp-btn" data-act="close" style="padding:1px 6px;">✖</button></div>`,
        `<div class="sim-3d-insp-meta">${rows.map(r => `<div>${r}</div>`).join('')}</div>`,
        `<div class="sim-3d-insp-actions">${actions.join('')}</div>`
      ].join('');
    }

    function executeInspectorAction(act) {
      if (!act) return;
      if (act === 'close') {
        selectedPick = null;
        renderInspector(true);
        return;
      }
      const m = selectedPick;
      if (!m || !simEngine) return;
      const dev = m.dev || m.motorDev || '';
      const fs = simEngine.plantState?.flow;

      if (act === 'force-on' && dev) {
        simEngine.setForcedBit(dev, true);
      } else if (act === 'force-off' && dev) {
        simEngine.setForcedBit(dev, false);
      } else if (act === 'force-auto' && dev) {
        simEngine.clearForcedBit(dev);
      } else if (act === 'watch-dev' && dev) {
        simUiState.customDevices.add(String(dev).toUpperCase());
        const hObj = host();
        if (hObj.showToast) hObj.showToast(`${dev} I/O 워치에 추가됨`, '📌');
      } else if (act === 'spawn-here' && m.trackId && typeof simEngine.spawnFlowItem === 'function') {
        simEngine.spawnFlowItem({ trackId: m.trackId });
      } else if (act === 'focus-here') {
        flyToWorldPoint(getPickWorldPos(m));
      } else if (act === 'toggle-follow' && m.kind === 'item') {
        setFollowItemKey(followItemKey === m.key ? '' : m.key);
      } else if (act === 'toggle-overheat' && m.kind === 'item' && fs?.items) {
        const it = fs.items.find(x => x && x.id === m.itemId);
        if (it) {
          if (!it.attrs || typeof it.attrs !== 'object') it.attrs = {};
          const nextHot = !(it.attrs.overheat || Number(it.attrs.temp || 0) >= 400);
          it.attrs.overheat = nextHot;
          it.attrs.temp = nextHot ? 520 : 25;
          it.badge = nextHot ? '과열' : '';
        }
      } else if (act === 'remove-item' && m.kind === 'item' && fs?.items) {
        fs.items = fs.items.filter(x => x && x.id !== m.itemId);
        if (simEngine._joltKernel && typeof simEngine._joltKernel._removeMissingItems === 'function') {
          simEngine._joltKernel._removeMissingItems(fs.items);
        }
        selectedPick = null;
        if (followItemKey === m.key) setFollowItemKey('');
      } else if (act === 'open-branch' && m.bKey) {
        simUiState.selectedBranchKey = m.bKey;
        simUiState.branchInspectorOpen = true;
        renderPlantOperatorBar();
      } else if ((act === 'rack-lock' || act === 'rack-heat') && m.kind === 'rack_cell' && fs) {
        if (!fs.rackStatuses) fs.rackStatuses = {};
        if (!Array.isArray(fs.rackStatuses[m.rackId])) fs.rackStatuses[m.rackId] = [];
        const cur = Number(fs.rackStatuses[m.rackId][m.slotIdx] || 0);
        if (act === 'rack-lock') fs.rackStatuses[m.rackId][m.slotIdx] = cur === 1 ? 0 : 1;
        else fs.rackStatuses[m.rackId][m.slotIdx] = cur === 2 ? 0 : 2;
      }

      if (simEngine.plantEnabled && typeof simEngine._syncFlowRacksAndSensors === 'function') {
        simEngine._syncFlowRacksAndSensors(0);
      }
      if (typeof simEngine.applyForcedOverrides === 'function') {
        simEngine.applyForcedOverrides();
      }
      flushExternalBridge();
      syncVisibleViewsAfterStep(false);
      renderInspector(true);
    }

    if (inspectorEl && !inspectorEl.dataset.wired3d) {
      inspectorEl.dataset.wired3d = '1';
      inspectorEl.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (btn) executeInspectorAction(btn.dataset.act);
      });
    }

    // Canvas Pointer Picking (Hover Tip, Click Select, Shift+Click Fast Action, Double-Click Fly-To)
    let downPt = null;
    const domEl = renderer.domElement;
    const pickAtClient = (clientX, clientY) => {
      const rect = domEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, cameraMode === 'top' ? orthoCam : perspCam);
      const hits = raycaster.intersectObjects(pickables, true);
      for (const h of hits) {
        const found = findPickMeta(h.object);
        if (found) return { ...found, point: h.point };
      }
      return null;
    };

    domEl.addEventListener('pointermove', (e) => {
      const hit = pickAtClient(e.clientX, e.clientY);
      hoveredPick = hit ? hit.meta : null;
      domEl.style.cursor = hoveredPick ? 'pointer' : 'grab';
      if (hoverTipEl) {
        if (hoveredPick) {
          const rect = wrapEl.getBoundingClientRect();
          const m = hoveredPick;
          let badge = m.kind === 'sensor' && m.dev ? ` [${simEngine?.getBit(m.dev) ? 'ON' : 'OFF'}]` : '';
          if (m.kind === 'emitter') badge = ' [클릭: 투입]';
          hoverTipEl.textContent = `${m.name || m.dev || m.kind}${badge}`;
          hoverTipEl.style.left = `${Math.min(rect.width - 140, Math.max(8, e.clientX - rect.left + 12))}px`;
          hoverTipEl.style.top = `${Math.min(rect.height - 32, Math.max(8, e.clientY - rect.top - 26))}px`;
          hoverTipEl.style.display = 'block';
        } else {
          hoverTipEl.style.display = 'none';
        }
      }
    });
    domEl.addEventListener('pointerleave', () => {
      hoveredPick = null;
      domEl.style.cursor = 'grab';
      if (hoverTipEl) hoverTipEl.style.display = 'none';
    });
    domEl.addEventListener('pointerdown', (e) => {
      if (e.button === 0) downPt = { x: e.clientX, y: e.clientY };
    });
    domEl.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || !downPt) return;
      const dist = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
      downPt = null;
      if (dist > 5) return; // User dragged camera
      const hit = pickAtClient(e.clientX, e.clientY);
      if (!hit) {
        selectedPick = null;
        renderInspector(true);
        return;
      }
      selectedPick = hit.meta;
      if (e.shiftKey && selectedPick.kind === 'sensor' && selectedPick.dev && simEngine) {
        const fSt = getForceStatus(selectedPick.dev);
        if (!fSt) simEngine.setForcedBit(selectedPick.dev, true);
        else if (fSt === 'ON') simEngine.setForcedBit(selectedPick.dev, false);
        else simEngine.clearForcedBit(selectedPick.dev);
        if (simEngine.plantEnabled && typeof simEngine._syncFlowRacksAndSensors === 'function') {
          simEngine._syncFlowRacksAndSensors(0);
        }
        if (typeof simEngine.applyForcedOverrides === 'function') {
          simEngine.applyForcedOverrides();
        }
        flushExternalBridge();
        syncVisibleViewsAfterStep(false);
      } else if (e.shiftKey && selectedPick.kind === 'emitter' && selectedPick.trackId && simEngine?.spawnFlowItem) {
        simEngine.spawnFlowItem({ trackId: selectedPick.trackId });
        syncVisibleViewsAfterStep(false);
      }
      renderInspector(true);
    });
    domEl.addEventListener('dblclick', (e) => {
      const hit = pickAtClient(e.clientX, e.clientY);
      if (hit) {
        selectedPick = hit.meta;
        renderInspector(true);
        flyToWorldPoint([hit.point.x, hit.point.y, hit.point.z]);
      }
    });

    function startLoop() {
      if (animHandle) return;
      lastFrameTs = performance.now();
      const tick = (now) => {
        if (!wrapEl || wrapEl.style.display === 'none' || simUiState.activeSubTab !== 'plant') {
          animHandle = null;
          return;
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTs) / 1000));
        lastFrameTs = now;
        syncLiveTargets(dt);

        if (followItemKey && dyn.items.has(followItemKey) && cameraMode !== 'top') {
          const rec = dyn.items.get(followItemKey);
          const goal = new THREE.Vector3(rec.x, rec.y + 0.25, rec.z);
          const delta = goal.clone().sub(pControls.target);
          pControls.target.addScaledVector(delta, Math.min(1, dt * 8));
          perspCam.position.addScaledVector(delta, Math.min(1, dt * 8));
        } else if (camFly && cameraMode !== 'top') {
          const kFly = Math.min(1, dt * 9);
          pControls.target.lerp(camFly.targetLook, kFly);
          perspCam.position.lerp(camFly.targetPos, kFly);
          camFly.ttl -= dt;
          if (camFly.ttl <= 0 || pControls.target.distanceTo(camFly.targetLook) < 0.03) camFly = null;
        }

        if (cameraMode === 'top') {
          oControls.update();
          renderer.render(scene, orthoCam);
          labelRenderer.render(scene, orthoCam);
        } else {
          pControls.update();
          renderer.render(scene, perspCam);
          labelRenderer.render(scene, perspCam);
        }
        if (now - lastLabelDeoverlapTs > 120) {
          lastLabelDeoverlapTs = now;
          deoverlap3DLabels();
        }
        if (selectedPick && now - lastInspectorTs > 150) {
          lastInspectorTs = now;
          renderInspector(false);
        }
        animHandle = requestAnimationFrame(tick);
      };
      animHandle = requestAnimationFrame(tick);
    }

    return {
      renderSnap(snap, ruleById) {
        curSnap = snap;
        curRuleById = ruleById || new Map();
        const sig = JSON.stringify({
          f: snap.flow || null,
          v: snap.visual || null,
          s: snap.stations || null,
          c: (snap.controls || []).filter(x => x && x.type === 'spawn').map(x => x.trackId),
          r: (snap.responders || []).map(x => `${x?.id || ''}:${x?.when || ''}`)
        });
        if (sig !== schemaSig) {
          schemaSig = sig;
          curLayout = computePlant3DLayoutSpec(snap);
          buildSceneFromLayout(curLayout);
          resize();
        }
        syncLiveTargets(0.016);
        startLoop();
      },
      setCameraMode(m) { camFly = null; fitCamera(m); },
      fitCamera() { camFly = null; setFollowItemKey(''); fitCamera(cameraMode); },
      stopFollow() { setFollowItemKey(''); renderInspector(true); },
      setPhysicsOverlay(on) {
        showPhysicsOverlay = Boolean(on);
        if (physicsOverlayGroup) physicsOverlayGroup.visible = showPhysicsOverlay;
        for (const rec of dyn.items.values()) {
          if (rec.physBox) rec.physBox.visible = showPhysicsOverlay;
        }
      },
      getDebugStats() {
        return {
          widgets: dyn.widgets.map(w => ({ id: w.spec?.id, type: w.type, dev: w.spec?.dev || '', lastTxt: w.lastTxt ?? null })),
          branches: dyn.branches.map(b => ({ bKey: b.bKey, kind: b.kind, p: Number(b.p || 0), plateZ: b.plate ? Number(b.plate.position.z || 0) : null, sidePushSign: b.sidePushSign || 1 })),
          stoppers: dyn.stoppers.map(s => ({ id: s.stp?.id, kind: s.kind, p: Number(s.p || 0), plateZ: s.plate ? Number(s.plate.position.z || 0) : null })),
          pickables: pickables.length,
          selectedKind: selectedPick?.kind || null
        };
      },
      resize
    };
  }

  function updateJoltPhysicsBadge() {
    const el = document.getElementById('sim-jolt-physics-badge');
    if (!el) return;
    const stats = simEngine && typeof simEngine.getJoltStats === 'function' ? simEngine.getJoltStats() : null;
    if (stats && stats.active) {
      el.textContent = `⚡ Jolt WASM: 활성 (벨트 ${stats.belts} · 강체 ${stats.dynamicBodies})`;
      el.style.color = '#34d399';
      el.style.borderColor = '#10b981';
    } else if (global.__JOLT_MODULE__ || stats?.hasModule) {
      el.textContent = '⚡ Jolt WASM: 준비됨';
      el.style.color = '#38bdf8';
      el.style.borderColor = '#334155';
    } else {
      el.textContent = '⚡ Jolt WASM: 대기';
      el.style.color = '#94a3b8';
      el.style.borderColor = '#334155';
    }
  }

  global.onJoltRuntimeReady = function (J) {
    if (simEngine && typeof simEngine.setJoltModule === 'function' && J) {
      simEngine.setJoltModule(J);
    }
    updateJoltPhysicsBadge();
  };

  if (global.__JOLT_MODULE__ && simEngine && typeof simEngine.setJoltModule === 'function') {
    simEngine.setJoltModule(global.__JOLT_MODULE__);
  }

  function syncPlant3DScene(snap, ruleById) {
    updateJoltPhysicsBadge();
    const wrap3d = document.getElementById('sim-plant-3d-wrap');
    const canvas3d = document.getElementById('sim-plant-3d-canvas');
    const hud3d = document.getElementById('sim-plant-3d-hud');
    if (!wrap3d || !canvas3d || !global.__THREE_BUNDLE__) return;
    if (!plant3dCtrl) {
      plant3dCtrl = createPlant3DController(wrap3d, canvas3d);
      if (!plant3dCtrl) {
        simUiState.plantViewMode = '2d';
        const svgWrap = document.getElementById('sim-plant-svg-wrap');
        if (wrap3d) wrap3d.style.display = 'none';
        if (svgWrap) svgWrap.style.display = '';
        updatePlantViewModeButtons('2d', false);
        return false;
      }
      if (typeof ResizeObserver === 'function') {
        new ResizeObserver(() => plant3dCtrl.resize()).observe(wrap3d);
      }
    }
    if (hud3d) {
      const src = global.__THREE_BUNDLE__?.source === 'local' ? '오프라인 번들' : 'CDN';
      const jStats = simEngine && typeof simEngine.getJoltStats === 'function' ? simEngine.getJoltStats() : null;
      const jTag = jStats?.active ? ` · ⚡ Jolt 물리(${jStats.dynamicBodies})` : (global.__JOLT_MODULE__ ? ' · ⚡ Jolt 준비' : '');
      hud3d.textContent = `🧊 3D Factory I/O (${src}${jTag}) · 클릭 선택/조작 · 더블클릭 포커스 · 드래그 회전`;
    }
    plant3dCtrl.renderSnap(snap, ruleById);
    return true;
  }

  global.onPlant3DRuntimeReady = function () {
    if (simUiState.activeSubTab === 'plant' || simEngine) {
      renderPlantVisualScene();
    }
  };

  global.getSimLiveTelemetryForAi = function (questionText = '') {
    if (!simEngine) {
      return { text: '### [현재 뷰어 실시간 시뮬레이터·디바이스·가상설비 상태]\n- 시뮬레이터 미초기화 상태', raw: null };
    }
    const hObj = host();
    const comments = (hObj && typeof hObj.getDeviceComments === 'function') ? (hObj.getDeviceComments() || {}) : {};
    const cmtOf = (d) => {
      const c = comments[d] || comments[String(d || '').toUpperCase()];
      return c ? `(${String(c).trim().slice(0, 16)})` : '';
    };

    const raw = {
      running: Boolean(simUiState.running),
      scanCount: Number(simEngine.scanCount || 0),
      elapsedSec: Number((Number(simEngine.elapsedMs || 0) / 1000).toFixed(2)),
      activeSubTab: simUiState.activeSubTab || 'io',
      plantViewMode: simUiState.plantViewMode || '2d',
      lastHitBreakpoint: simEngine.lastHitBreakpoint || null,
      mentionedDevices: {},
      onBits: {},
      nonZeroWords: {},
      activeTimers: [],
      activeCounters: [],
      plant: null,
      lastScenario: simUiState.lastScenarioResult ? {
        name: simUiState.lastScenarioResult.name || '',
        passed: Boolean(simUiState.lastScenarioResult.passed),
        passCount: Number(simUiState.lastScenarioResult.passCount || 0),
        failCount: Number(simUiState.lastScenarioResult.failCount || 0)
      } : null,
      plantSourceMode: simEngine.plantSourceMode || 'internal',
      modbus: (global.GxModbusBridge && typeof global.GxModbusBridge.getState === 'function') ? global.GxModbusBridge.getState() : null,
      gxLink: (global.GxPlcLink && typeof global.GxPlcLink.getState === 'function') ? global.GxPlcLink.getState() : null
    };

    // 1. Mentioned devices from user prompt (report exact live values even when 0/OFF)
    const mentionedLines = [];
    const seenMention = new Set();
    const tokRe = /\b(SM|SD|SB|SW|STN|ST|ZR|TN|CN|X|Y|M|D|B|W|T|C|L|F|R)([0-9A-F]+)\b/gi;
    let mTok;
    while ((mTok = tokRe.exec(String(questionText || ''))) !== null) {
      const pfx = mTok[1].toUpperCase();
      const numStr = mTok[2].toUpperCase();
      const isHexPfx = pfx === 'X' || pfx === 'Y' || pfx === 'B' || pfx === 'W' || pfx === 'SB' || pfx === 'SW';
      if (!isHexPfx && !/^\d+$/.test(numStr)) continue;
      if (pfx === 'T' || pfx === 'C' || pfx === 'D' || pfx === 'M' || pfx === 'R' || pfx === 'L' || pfx === 'F') {
        if (!/^\d+$/.test(numStr)) continue;
      }
      const dev = `${pfx}${numStr}`;
      if (seenMention.has(dev)) continue;
      seenMention.add(dev);
      const isWord = pfx === 'D' || pfx === 'W' || pfx === 'R' || pfx === 'ZR' || pfx === 'SD' || pfx === 'SW' || pfx === 'TN' || pfx === 'CN';
      if (isWord) {
        const val = Number(simEngine.getWord(dev) || 0);
        raw.mentionedDevices[dev] = val;
        mentionedLines.push(`${dev}=${val}${cmtOf(dev)}`);
      } else {
        const on = Boolean(simEngine.getBit(dev));
        raw.mentionedDevices[dev] = on ? 1 : 0;
        mentionedLines.push(`${dev}=${on ? '1(ON)' : '0(OFF)'}${cmtOf(dev)}`);
      }
      if (mentionedLines.length >= 24) break;
    }

    // 2. Active ON bits grouped by prefix (capped per prefix)
    const bitGroups = { X: [], Y: [], M: [], L: [], B: [], F: [], SM: [], OTHER: [] };
    if (simEngine.bits && typeof simEngine.bits.forEach === 'function') {
      simEngine.bits.forEach((v, k) => {
        if (!v) return;
        const dk = String(k).toUpperCase();
        const pm = dk.match(/^(SM|SB|X|Y|M|L|B|F)/);
        const bucket = (pm && bitGroups[pm[1]]) ? pm[1] : 'OTHER';
        bitGroups[bucket].push(dk);
      });
    }
    const bitLines = [];
    for (const [k, arr] of Object.entries(bitGroups)) {
      if (arr.length === 0) continue;
      arr.sort();
      const shown = arr.slice(0, 20);
      raw.onBits[k] = shown;
      const more = arr.length > shown.length ? ` (+${arr.length - shown.length}개)` : '';
      bitLines.push(`  · ON ${k}: ${shown.map(d => `${d}${cmtOf(d)}`).join(', ')}${more}`);
    }

    // 3. Non-zero word registers (prioritize mentioned, cap at 30)
    const wordEntries = [];
    if (simEngine.words && typeof simEngine.words.forEach === 'function') {
      simEngine.words.forEach((v, k) => {
        const num = Number(v || 0);
        if (num !== 0) wordEntries.push([String(k).toUpperCase(), num]);
      });
    }
    wordEntries.sort((a, b) => {
      const aM = seenMention.has(a[0]) ? 0 : 1;
      const bM = seenMention.has(b[0]) ? 0 : 1;
      return aM !== bM ? aM - bM : a[0].localeCompare(b[0], undefined, { numeric: true });
    });
    const shownWords = wordEntries.slice(0, 30);
    for (const [dk, num] of shownWords) {
      raw.nonZeroWords[dk] = num;
    }
    const wordMore = wordEntries.length > shownWords.length ? ` (+${wordEntries.length - shownWords.length}개)` : '';

    // 4. Active Timers & Counters
    if (simEngine.timers && typeof simEngine.timers.forEach === 'function') {
      simEngine.timers.forEach((t, k) => {
        if (t && (t.coilOn || t.contactOn || t.current > 0)) {
          raw.activeTimers.push({ dev: k, current: Number(t.current || 0), preset: Number(t.preset || 0), contactOn: Boolean(t.contactOn) });
        }
      });
    }
    if (simEngine.counters && typeof simEngine.counters.forEach === 'function') {
      simEngine.counters.forEach((c, k) => {
        if (c && (c.prevPulse || c.contactOn || c.current > 0)) {
          raw.activeCounters.push({ dev: k, current: Number(c.current || 0), preset: Number(c.preset || 0), contactOn: Boolean(c.contactOn) });
        }
      });
    }

    // 5. Virtual Plant runtime flow & warnings
    const ps = simEngine.plantState || null;
    if (simEngine.plantEnabled && ps) {
      const fs = ps.flow || {};
      const items = Array.isArray(fs.items) ? fs.items.slice(0, 12).map(it => ({
        id: it.id, packId: it.packId, label: it.label || '', trackId: it.trackId || '',
        u: Number(Number(it.u || 0).toFixed(2)), heldBy: it.heldBy || ''
      })) : [];
      const warns = Array.isArray(ps.warnings) ? ps.warnings.slice(-5) : [];
      const brIssues = {};
      if (fs.branchStates && typeof fs.branchStates === 'object') {
        for (const [bk, bs] of Object.entries(fs.branchStates)) {
          if (bs && (bs.status === 'jam' || bs.status === 'miss' || bs.status === 'conflict' || bs.status === 'stall')) {
            brIssues[bk] = bs.status + (bs.lastReason ? `(${bs.lastReason})` : '');
          }
        }
      }
      raw.plant = {
        totalSpawned: Number(fs.totalSpawned || 0),
        totalCompleted: Number(fs.totalCompleted || 0),
        activeItems: items,
        warnings: warns,
        branchIssues: brIssues
      };
    }

    const lines = [
      '### [현재 뷰어 실시간 시뮬레이터·디바이스·가상설비 상태]',
      `- 실행: ${raw.running ? 'RUN중' : 'STOP'} | 스캔=${raw.scanCount}회 (${raw.elapsedSec}s) | 뷰=${raw.activeSubTab}/${raw.plantViewMode}` +
        (raw.lastHitBreakpoint ? ` | ⏸️BP정지: ${raw.lastHitBreakpoint.pouName} #${raw.lastHitBreakpoint.row + 1}` : '')
    ];
    if (mentionedLines.length > 0) lines.push(`- 질문 언급 디바이스: ${mentionedLines.join(', ')}`);
    if (bitLines.length > 0) lines.push(...bitLines);
    else lines.push('  · ON 비트: 없음');
    if (shownWords.length > 0) {
      lines.push(`  · 0이 아닌 워드: ${shownWords.map(([k, v]) => `${k}=${v}${cmtOf(k)}`).join(', ')}${wordMore}`);
    } else {
      lines.push('  · 0이 아닌 워드: 없음');
    }
    if (raw.activeTimers.length > 0) {
      lines.push(`  · 활성 타이머: ${raw.activeTimers.slice(0, 10).map(t => `${t.dev}=${t.current}/${t.preset}${t.contactOn ? '(ON)' : ''}`).join(', ')}`);
    }
    if (raw.activeCounters.length > 0) {
      lines.push(`  · 활성 카운터: ${raw.activeCounters.slice(0, 8).map(c => `${c.dev}=${c.current}/${c.preset}${c.contactOn ? '(ON)' : ''}`).join(', ')}`);
    }
    if (raw.plant) {
      const pInfo = raw.plant;
      lines.push(`- 가상설비 흐름: 투입=${pInfo.totalSpawned}, 완료=${pInfo.totalCompleted}, 라인상 아이템=${pInfo.activeItems.length}개` +
        (pInfo.activeItems.length > 0 ? ` [${pInfo.activeItems.map(it => `#${it.packId || it.id}(${it.label})@${it.trackId}:${it.u}`).join('; ')}]` : ''));
      if (pInfo.warnings.length > 0) lines.push(`  · 최근 설비 경고: ${pInfo.warnings.join(' | ')}`);
      const brKeys = Object.keys(pInfo.branchIssues);
      if (brKeys.length > 0) lines.push(`  · 분기 이상: ${brKeys.map(k => `${k}=${pInfo.branchIssues[k]}`).join(', ')}`);
    }
    if (raw.modbus && raw.modbus.running) {
      lines.push(`- Modbus TCP: ON (:${raw.modbus.port}, 클라이언트=${raw.modbus.clientCount}, rx=${raw.modbus.rxCount}, tx=${raw.modbus.txCount})`);
    }
    if (raw.plantSourceMode && raw.plantSourceMode !== 'internal') {
      lines.push(`- 외부 연동 모드: ${raw.plantSourceMode}`);
    }
    if (raw.gxLink && raw.gxLink.connected) {
      lines.push(`- GX/실기 PLC 연동: ON (${raw.gxLink.protocol}, rx=${raw.gxLink.rxCount}, tx=${raw.gxLink.txCount})`);
    }
    return { text: lines.join('\n'), raw };
  };

  global.GxPlant3D = {
    computeLayoutSpec: computePlant3DLayoutSpec,
    getDebugState: () => (plant3dCtrl && typeof plant3dCtrl.getDebugStats === 'function' ? plant3dCtrl.getDebugStats() : null),
    resize: plant3dResize
  };

  global.simEngine = simEngine;
  global.simUiState = simUiState;
  global.renderSimulationPanel = renderSimulationPanel;
  global.refreshSimFromProject = refreshSimFromProject;
  global.switchSimSubTab = switchSimSubTab;
  global.applySimSplitLayout = applySimSplitLayout;
  global.toggleSimBitDirect = toggleSimBitDirect;
  global.startSimulation = startSimulation;
  global.pauseSimulation = pauseSimulation;
  global.resetSimulation = resetSimulation;
  global.runSingleSimulationScan = runSingleSimulationScan;
  global.getSimPowerFlowGrid = getSimPowerFlowGrid;
  global.isSimPowerFlowEnabled = isSimPowerFlowEnabled;
  global.loadAndRunAiScenario = loadAndRunAiScenario;
  global.getSimPlantState = getSimPlantState;
  global.setSimPlantState = setSimPlantState;
  global.renderPlantVisualScene = renderPlantVisualScene;
  global.renderPlantOperatorBar = renderPlantOperatorBar;
  global.getSimScenarioData = getSimScenarioData;
  global.setSimScenarioData = setSimScenarioData;
  global.updateLadderSimMiniBar = updateLadderSimMiniBar;
  global.updatePlantStaleIndicators = updatePlantStaleIndicators;
  global.evaluatePlantStaleStatus = evaluatePlantStaleStatus;
  global.GxHmiPanel = {
    getConfig: () => (simUiState.hmiConfig ? JSON.parse(JSON.stringify(simUiState.hmiConfig)) : null),
    setConfig: (cfg) => {
      simUiState.hmiConfig = (cfg && typeof cfg === 'object') ? cfg : null;
      simUiState.hmiActivePageId = '';
      simUiState.hmiRenderKey = '';
      if (simUiState.plantViewMode === 'hmi') renderHmiScreen(true);
    },
    render: (forceRebuild = true) => renderHmiScreen(forceRebuild),
    updateLive: () => updateHmiLiveValues()
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initSimEvents);
    } else {
      initSimEvents();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
