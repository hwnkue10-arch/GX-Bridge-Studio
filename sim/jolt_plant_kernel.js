/**
 * GX-Bridge Studio: Embedded Open-Industry-Project Jolt Physics WASM Kernel
 * Adapted from Open-Industry-Project (MIT License: world.ts & conveyorContacts.ts)
 * - Runs natively inside both GX-Bridge WebView2 browser AND Node.js headless verifier (verify_project.js)
 * - Uses OIP's forked Jolt Physics WASM (jolt-physics.wasm-compat.js) with:
 *   - PENETRATION_SLOP = 0.005 (flush cargo resting on conveyor decks)
 *   - Conveyor ContactListener ghost-collision gates + FRICTION_COUPLING = 1
 *   - Dynamic rigid-body cargo boxes, kinematic stoppers/pushers, floor drop crash detection
 */
(function (global) {
  'use strict';

  const LAYER_NON_MOVING = 0;
  const LAYER_MOVING = 1;
  const NUM_OBJECT_LAYERS = 2;
  const NUM_BROAD_PHASE_LAYERS = 2;

  // OIP conveyorContacts.ts constants
  const PENETRATION_SLOP = 0.005;
  const GHOST_MIN_SEPARATION = 0.001;
  const GHOST_SPEC_UP_DOT = 0.98;
  const GHOST_RAM_DEPTH = 0.002;
  const GHOST_RAM_UP_DOT = Math.cos(Math.PI / 4);
  const SURFACE_GATE_COS = Math.cos((65 * Math.PI) / 180);
  const FRICTION_COUPLING = 1;

  let cachedJoltPromise = null;
  let cachedJoltModule = null;

  async function loadGxJoltModule(customUrl = null) {
    if (cachedJoltModule) return cachedJoltModule;
    if (global.__JOLT_MODULE__) {
      cachedJoltModule = global.__JOLT_MODULE__;
      return cachedJoltModule;
    }
    if (!cachedJoltPromise) {
      cachedJoltPromise = (async () => {
        let initFn = null;
        if (typeof window !== 'undefined') {
          const url = customUrl || '/vendor/jolt/jolt-physics.wasm-compat.js';
          const mod = await import(url);
          initFn = mod && (mod.default || mod);
        } else if (typeof require === 'function') {
          const path = require('path');
          const { pathToFileURL } = require('url');
          const candPaths = [
            customUrl,
            path.resolve(__dirname, '..', 'vendor', 'jolt', 'jolt-physics.wasm-compat.js'),
            path.resolve(process.cwd(), 'vendor', 'jolt', 'jolt-physics.wasm-compat.js')
          ].filter(Boolean);
          for (const p of candPaths) {
            try {
              const fs = require('fs');
              if (!fs.existsSync(p)) continue;
              const mod = await import(pathToFileURL(p).href);
              initFn = mod && (mod.default || mod);
              if (typeof initFn === 'function') break;
            } catch { /* try next */ }
          }
        }
        if (typeof initFn !== 'function') {
          throw new Error('jolt-physics.wasm-compat.js factory not found');
        }
        const J = await initFn();
        cachedJoltModule = J;
        global.__JOLT_MODULE__ = J;
        return J;
      })().catch((err) => {
        cachedJoltPromise = null;
        throw err;
      });
    }
    return cachedJoltPromise;
  }

  function quatFromYaw(yawRad) {
    const half = yawRad * 0.5;
    return [0, Math.sin(half), 0, Math.cos(half)];
  }

  function buildCoordFrame(plantFlow, plantVisual, plantControls, plantRules) {
    const vis = plantVisual && typeof plantVisual === 'object' ? plantVisual : {};
    const sceneCfg = vis.scene3d || {};
    const pxPerMeter = Math.max(15, Number(sceneCfg.pxPerMeter || 40));

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const expand = (px, py) => {
      const x = Number(px), y = Number(py);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    const tracks = Array.isArray(plantFlow?.tracks) ? plantFlow.tracks.filter(t => t && t.id) : [];
    for (const tr of tracks) {
      const pts = Array.isArray(tr.points) && tr.points.length >= 2
        ? tr.points.map(p => Array.isArray(p) ? { x: Number(p[0] || 0), y: Number(p[1] || 0) } : { x: Number(p?.x || 0), y: Number(p?.y || 0) })
        : [{ x: Number(tr.x1 ?? 0), y: Number(tr.y1 ?? 0) }, { x: Number(tr.x2 ?? 100), y: Number(tr.y2 ?? 0) }];
      for (const p of pts) expand(p.x, p.y);
    }
    for (const rk of (Array.isArray(plantFlow?.racks) ? plantFlow.racks : [])) {
      if (!rk) continue;
      const cols = Math.max(1, Number(rk.cols) || 6);
      const rows = Math.max(1, Number(rk.rows) || 4);
      const cellW = Math.max(20, Number(rk.cellW) || 46);
      const cellH = Math.max(20, Number(rk.cellH) || 34);
      const gap = Math.max(2, Number(rk.gap) || 4);
      const rx = Number(rk.x ?? 380);
      const ry = Number(rk.y ?? 40);
      expand(rx, ry);
      expand(rx + 20 + cols * (cellW + gap), ry + 34 + rows * (cellH + gap));
    }
    for (const mv of (Array.isArray(plantFlow?.movers) ? plantFlow.movers : [])) {
      if (mv && mv.homeX !== undefined && mv.homeY !== undefined) expand(mv.homeX, mv.homeY);
    }
    for (const w of (Array.isArray(vis.widgets) ? vis.widgets : [])) {
      if (!w) continue;
      expand(w.x ?? 0, w.y ?? 0);
      expand((w.x ?? 0) + (w.w ?? 60), (w.y ?? 0) + (w.h ?? 60));
    }
    if (!Number.isFinite(minX)) { minX = 0; maxX = 800; minY = 0; maxY = 400; }
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;

    return {
      pxPerMeter,
      midX,
      midY,
      toX: (px) => (Number(px || 0) - midX) / pxPerMeter,
      toZ: (py) => (Number(py || 0) - midY) / pxPerMeter,
      toPxX: (mx) => mx * pxPerMeter + midX,
      toPxY: (mz) => mz * pxPerMeter + midY
    };
  }

  class JoltPlantKernel {
    constructor(joltModule) {
      this.J = joltModule || global.__JOLT_MODULE__ || cachedJoltModule;
      this.joltInterface = null;
      this.system = null;
      this.bodyInterface = null;
      this.contactListener = null;
      this.coord = null;

      this.conveyorMap = new Map(); // bodyKey -> { vx, vy, vz, friction, trackId }
      this.trackBeltBodies = new Map(); // trackId -> [{ bodyId, key, dirX, dirZ, beltY }]
      this.stopperBodies = new Map(); // stopperKey -> { bodyId, x, z, beltY, active }
      this.itemBodies = new Map(); // itemId -> { bodyId, id, beltY, halfH, trackId, dropped, dropReported }
      this.staticBodyIds = [];

      this._accumSec = 0;
      this._surfaceVel = null;
      this._angularVel = null;
      this._tmpPos = null;
      this._tmpQuat = null;
      this._tmpVec = null;
      this.initialized = false;
      this.fixedHz = 60;
      this.fixedDt = 1 / 60;
    }

    isReady() {
      return Boolean(this.J && this.initialized && this.bodyInterface);
    }

    initWorld(plantFlow, plantVisual, plantControls, plantRules) {
      this.dispose();
      const J = this.J || global.__JOLT_MODULE__ || cachedJoltModule;
      if (!J) return false;
      this.J = J;

      this.coord = buildCoordFrame(plantFlow, plantVisual, plantControls, plantRules);

      const settings = new J.JoltSettings();
      const objectFilter = new J.ObjectLayerPairFilterTable(NUM_OBJECT_LAYERS);
      objectFilter.EnableCollision(LAYER_NON_MOVING, LAYER_MOVING);
      objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);

      const bpInterface = new J.BroadPhaseLayerInterfaceTable(NUM_OBJECT_LAYERS, NUM_BROAD_PHASE_LAYERS);
      const bpNonMoving = new J.BroadPhaseLayer(LAYER_NON_MOVING);
      const bpMoving = new J.BroadPhaseLayer(LAYER_MOVING);
      bpInterface.MapObjectToBroadPhaseLayer(LAYER_NON_MOVING, bpNonMoving);
      bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving);
      J.destroy(bpNonMoving);
      J.destroy(bpMoving);

      settings.mObjectLayerPairFilter = objectFilter;
      settings.mBroadPhaseLayerInterface = bpInterface;
      settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(
        bpInterface,
        NUM_BROAD_PHASE_LAYERS,
        objectFilter,
        NUM_OBJECT_LAYERS
      );

      this.joltInterface = new J.JoltInterface(settings);
      J.destroy(settings);

      this.system = this.joltInterface.GetPhysicsSystem();
      this.bodyInterface = this.system.GetBodyInterface();

      // OIP PENETRATION_SLOP = 0.005 so cargo rests flush on belts
      const physSettings = this.system.GetPhysicsSettings();
      physSettings.mPenetrationSlop = PENETRATION_SLOP;
      this.system.SetPhysicsSettings(physSettings);

      this._surfaceVel = new J.Vec3(0, 0, 0);
      this._angularVel = new J.Vec3(0, 0, 0);
      this._tmpPos = new J.RVec3(0, 0, 0);
      this._tmpQuat = new J.Quat(0, 0, 0, 1);
      this._tmpVec = new J.Vec3(0, 0, 0);

      // OIP-ported Conveyor ContactListenerJS (ghost gates + running-surface gate + friction coupling)
      const listener = new J.ContactListenerJS();
      const onContact = (b1Ptr, b2Ptr, manifoldPtr, settingsPtr) => {
        const body1 = J.wrapPointer(b1Ptr, J.Body);
        const body2 = J.wrapPointer(b2Ptr, J.Body);
        const k1 = body1.GetID().GetIndexAndSequenceNumber();
        const k2 = body2.GetID().GetIndexAndSequenceNumber();
        const c1 = this.conveyorMap.get(k1);
        const c2 = this.conveyorMap.get(k2);
        if (!c1 && !c2) return;

        const cs = J.wrapPointer(settingsPtr, J.ContactSettings);
        const manifold = J.wrapPointer(manifoldPtr, J.ContactManifold);
        const wsn = manifold.mWorldSpaceNormal;
        const ny = wsn.GetY();
        const upDot = c1 ? ny : -ny;
        const depth = manifold.mPenetrationDepth;

        const specGhost = depth < -GHOST_MIN_SEPARATION && upDot < GHOST_SPEC_UP_DOT;
        const ramGhost = depth <= GHOST_RAM_DEPTH && upDot <= GHOST_RAM_UP_DOT;
        if (specGhost || ramGhost) {
          cs.mInvMassScale1 = 0;
          cs.mInvMassScale2 = 0;
          cs.mInvInertiaScale1 = 0;
          cs.mInvInertiaScale2 = 0;
          return;
        }

        if (upDot < SURFACE_GATE_COS) return;

        let vx = 0, vy = 0, vz = 0;
        if (c1) { vx -= c1.vx; vy -= c1.vy; vz -= c1.vz; }
        if (c2) { vx += c2.vx; vy += c2.vy; vz += c2.vz; }

        this._surfaceVel.Set(vx, vy, vz);
        cs.mRelativeLinearSurfaceVelocity = this._surfaceVel;
        this._angularVel.Set(0, 0, 0);
        cs.mRelativeAngularSurfaceVelocity = this._angularVel;
        if (typeof cs.mFrictionCoupling !== 'undefined') {
          cs.mFrictionCoupling = FRICTION_COUPLING;
        }
        const conv = c1 || c2;
        if (conv && conv.friction > 0) {
          const cargoBody = c1 ? body2 : body1;
          cs.mCombinedFriction = Math.sqrt(conv.friction * cargoBody.GetFriction());
        }
      };
      listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
      listener.OnContactAdded = onContact;
      listener.OnContactPersisted = onContact;
      listener.OnContactRemoved = () => {};
      this.contactListener = listener;
      this.system.SetContactListener(listener);

      // 1. Factory Floor (surface at y = 0.0m, below 0.50m conveyor height)
      this._createStaticBox(0, -0.35, 0, 80, 0.35, 80, 0, 0.8);

      // 2. Conveyor Deck Rigid Bodies
      const tracks = Array.isArray(plantFlow?.tracks) ? plantFlow.tracks.filter(t => t && t.id) : [];
      tracks.forEach((tr, trIdx) => {
        const pts = Array.isArray(tr.points) && tr.points.length >= 2
          ? tr.points.map(p => Array.isArray(p) ? { x: Number(p[0] || 0), y: Number(p[1] || 0) } : { x: Number(p?.x || 0), y: Number(p?.y || 0) })
          : [{ x: Number(tr.x1 ?? 0), y: Number(tr.y1 ?? 0) }, { x: Number(tr.x2 ?? 100), y: Number(tr.y2 ?? 0) }];

        const beltY = 0.50 + (trIdx % 8) * 0.0005;
        const deckHalfH = 0.05;
        const beltHalfW = Math.max(0.24, Math.min(0.65, (Number(tr.widthPx ?? tr.width ?? 28) / this.coord.pxPerMeter) * 0.58));
        const bodyRecs = [];

        for (let si = 0; si < pts.length - 1; si++) {
          const ax = this.coord.toX(pts[si].x);
          const az = this.coord.toZ(pts[si].y);
          const bx = this.coord.toX(pts[si + 1].x);
          const bz = this.coord.toZ(pts[si + 1].y);
          const dx = bx - ax;
          const dz = bz - az;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 0.02) continue;

          const cx = (ax + bx) * 0.5;
          const cz = (az + bz) * 0.5;
          const yaw = -Math.atan2(dz, dx);
          const bodyId = this._createStaticBox(
            cx,
            beltY - deckHalfH,
            cz,
            segLen * 0.5 + 0.02,
            deckHalfH,
            beltHalfW,
            yaw,
            Number(tr.friction ?? 0.85)
          );
          const key = bodyId.GetIndexAndSequenceNumber();
          const dirX = dx / segLen;
          const dirZ = dz / segLen;
          this.conveyorMap.set(key, { vx: 0, vy: 0, vz: 0, friction: Number(tr.friction ?? 0.85), trackId: tr.id });
          bodyRecs.push({ bodyId, key, dirX, dirZ, beltY });
        }
        this.trackBeltBodies.set(tr.id, bodyRecs);

        // 3. Stoppers / Pushers as Kinematic Rigid Bodies
        const stps = Array.isArray(tr.stoppers) ? tr.stoppers : (Array.isArray(tr.gates) ? tr.gates : []);
        stps.forEach((stp, idx) => {
          if (!stp) return;
          const sKey = `${tr.id}:${stp.id || idx}`;
          const pos2d = this._sampleTrackPts(pts, Number(stp.at ?? 0.5));
          const sx = this.coord.toX(pos2d.x);
          const sz = this.coord.toZ(pos2d.y);
          const yaw = -Math.atan2(pos2d.dy, pos2d.dx);
          const bodyId = this._createKinematicBox(sx, beltY - 0.14, sz, 0.04, 0.12, beltHalfW * 0.92, yaw);
          this.stopperBodies.set(sKey, { bodyId, x: sx, z: sz, yaw, beltY, active: false });
        });
      });

      this._accumSec = 0;
      this.initialized = true;
      return true;
    }

    _sampleTrackPts(pts, u) {
      if (!pts || pts.length < 2) return { x: 0, y: 0, dx: 1, dy: 0 };
      const segs = [];
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const dx = pts[i + 1].x - pts[i].x;
        const dy = pts[i + 1].y - pts[i].y;
        const len = Math.hypot(dx, dy);
        segs.push({ a: pts[i], dx, dy, len });
        total += len;
      }
      let target = Math.max(0, Math.min(1, u)) * Math.max(1e-6, total);
      for (const s of segs) {
        if (target <= s.len || s === segs[segs.length - 1]) {
          const t = s.len > 1e-6 ? Math.min(1, target / s.len) : 0;
          return { x: s.a.x + s.dx * t, y: s.a.y + s.dy * t, dx: s.dx, dy: s.dy };
        }
        target -= s.len;
      }
      return { x: pts[0].x, y: pts[0].y, dx: 1, dy: 0 };
    }

    _createStaticBox(x, y, z, hx, hy, hz, yawRad, friction = 0.8) {
      const J = this.J;
      const [qx, qy, qz, qw] = quatFromYaw(yawRad);
      const shape = new J.BoxShape(new J.Vec3(Math.max(0.01, hx), Math.max(0.01, hy), Math.max(0.01, hz)), 0.005);
      const pos = new J.RVec3(x, y, z);
      const rot = new J.Quat(qx, qy, qz, qw);
      const bcs = new J.BodyCreationSettings(shape, pos, rot, J.EMotionType_Static, LAYER_NON_MOVING);
      bcs.mFriction = friction;
      bcs.mRestitution = 0.02;
      const bodyId = this.bodyInterface.CreateAndAddBody(bcs, J.EActivation_DontActivate);
      this.staticBodyIds.push(bodyId);
      J.destroy(bcs);
      J.destroy(pos);
      J.destroy(rot);
      return bodyId;
    }

    _createKinematicBox(x, y, z, hx, hy, hz, yawRad) {
      const J = this.J;
      const [qx, qy, qz, qw] = quatFromYaw(yawRad);
      const shape = new J.BoxShape(new J.Vec3(Math.max(0.01, hx), Math.max(0.01, hy), Math.max(0.01, hz)), 0.005);
      const pos = new J.RVec3(x, y, z);
      const rot = new J.Quat(qx, qy, qz, qw);
      const bcs = new J.BodyCreationSettings(shape, pos, rot, J.EMotionType_Kinematic, LAYER_NON_MOVING);
      bcs.mFriction = 0.4;
      bcs.mRestitution = 0.02;
      const bodyId = this.bodyInterface.CreateAndAddBody(bcs, J.EActivation_Activate);
      this.staticBodyIds.push(bodyId);
      J.destroy(bcs);
      J.destroy(pos);
      J.destroy(rot);
      return bodyId;
    }

    _ensureItemBody(it) {
      if (!this.isReady() || !it) return null;
      let rec = this.itemBodies.get(it.id);
      if (rec) return rec;
      const J = this.J;
      const isSmall = Number(it.attrs?.cellType || 0) === 4 || /4S/i.test(it.label || '');
      const hx = isSmall ? 0.20 : 0.28;
      const hy = isSmall ? 0.15 : 0.18;
      const hz = isSmall ? 0.20 : 0.24;
      const beltRec = (it.trackId && this.trackBeltBodies.get(it.trackId)?.[0]) || null;
      const beltY = beltRec ? beltRec.beltY : 0.50;
      const mx = this.coord.toX(it.x);
      const mz = this.coord.toZ(it.y);
      const my = beltY + hy + 0.002;
      const [qx, qy, qz, qw] = quatFromYaw(-((Number(it.angleDeg) || 0) * Math.PI) / 180);

      const shape = new J.BoxShape(new J.Vec3(hx, hy, hz), 0.01);
      const pos = new J.RVec3(mx, my, mz);
      const rot = new J.Quat(qx, qy, qz, qw);
      const bcs = new J.BodyCreationSettings(shape, pos, rot, J.EMotionType_Dynamic, LAYER_MOVING);
      bcs.mFriction = 0.78;
      bcs.mRestitution = 0.05;
      bcs.mLinearDamping = 0.08;
      bcs.mAngularDamping = 0.12;
      const bodyId = this.bodyInterface.CreateAndAddBody(bcs, J.EActivation_Activate);
      J.destroy(bcs);
      J.destroy(pos);
      J.destroy(rot);

      rec = { bodyId, id: it.id, beltY, halfH: hy, trackId: it.trackId, dropped: false, dropReported: false };
      this.itemBodies.set(it.id, rec);
      return rec;
    }

    _removeMissingItems(activeItems) {
      const activeIds = new Set((activeItems || []).map(it => it && it.id).filter(Boolean));
      for (const [id, rec] of Array.from(this.itemBodies.entries())) {
        if (!activeIds.has(id)) {
          try {
            this.bodyInterface.RemoveBody(rec.bodyId);
            this.bodyInterface.DestroyBody(rec.bodyId);
          } catch { }
          this.itemBodies.delete(id);
        }
      }
    }

    step(physDtMs, flowState, trackInputs, stopperStates) {
      if (!this.isReady() || !flowState) return { stepped: false, drops: [] };
      const J = this.J;
      const dtSec = Math.max(0.0005, Number(physDtMs || 20) / 1000);

      // 1. Update belt surface velocities in OIP conveyorMap
      for (const [trackId, recs] of this.trackBeltBodies.entries()) {
        const ti = trackInputs && trackInputs.get(trackId);
        const speedMps = ti ? (Number(ti.speedPx || 0) / this.coord.pxPerMeter) * Number(ti.dir || 0) : 0;
        for (const r of recs) {
          const entry = this.conveyorMap.get(r.key);
          if (entry) {
            entry.vx = r.dirX * speedMps;
            entry.vy = 0;
            entry.vz = r.dirZ * speedMps;
          }
          if (Math.abs(speedMps) > 0.001) {
            this.bodyInterface.ActivateBodiesInAABox && 0;
          }
        }
      }

      // 2. Drive kinematic stoppers
      for (const [sKey, stRec] of this.stopperBodies.entries()) {
        const active = Boolean(stopperStates && stopperStates.get(sKey));
        stRec.active = active;
        const targetY = active ? (stRec.beltY + 0.14) : (stRec.beltY - 0.14);
        const [qx, qy, qz, qw] = quatFromYaw(stRec.yaw);
        this._tmpPos.Set(stRec.x, targetY, stRec.z);
        this._tmpQuat.Set(qx, qy, qz, qw);
        this.bodyInterface.MoveKinematic(stRec.bodyId, this._tmpPos, this._tmpQuat, dtSec);
      }

      // 3. Reconcile flow items & dynamic rigid bodies
      const items = Array.isArray(flowState.items) ? flowState.items : [];
      this._removeMissingItems(items);
      for (const it of items) {
        if (!it) continue;
        const rec = this._ensureItemBody(it);
        if (!rec) continue;
        // Wake cargo sitting on a moving belt (mirrors OIP's keepConveyedAwake)
        const ti = it.trackId && trackInputs && trackInputs.get(it.trackId);
        if (ti && ti.dir !== 0) {
          this.bodyInterface.ActivateBody(rec.bodyId);
        }
        // Keep vertical Y aligned if track switched or item teleported along curve/branch
        if (it.trackId !== rec.trackId || it._transferredThisTick) {
          const beltRec = (it.trackId && this.trackBeltBodies.get(it.trackId)?.[0]) || null;
          rec.beltY = beltRec ? beltRec.beltY : 0.50;
          rec.trackId = it.trackId;
          this._tmpPos.Set(this.coord.toX(it.x), rec.beltY + rec.halfH + 0.002, this.coord.toZ(it.y));
          const [qx, qy, qz, qw] = quatFromYaw(-((Number(it.angleDeg) || 0) * Math.PI) / 180);
          this._tmpQuat.Set(qx, qy, qz, qw);
          this.bodyInterface.SetPositionAndRotation(rec.bodyId, this._tmpPos, this._tmpQuat, J.EActivation_Activate);
        }
      }

      // 4. Deterministic fixed-timestep Jolt stepping
      this._accumSec += dtSec;
      let stepsRun = 0;
      while (this._accumSec >= this.fixedDt && stepsRun < 8) {
        this.joltInterface.Step(this.fixedDt, 1);
        this._accumSec -= this.fixedDt;
        stepsRun++;
      }
      if (stepsRun === 0 && dtSec > 0) {
        this.joltInterface.Step(dtSec, 1);
        this._accumSec = 0;
      }

      // 5. Read rigid-body poses & detect floor drops
      const drops = [];
      for (const it of items) {
        if (!it) continue;
        const rec = this.itemBodies.get(it.id);
        if (!rec) continue;
        const p = this.bodyInterface.GetPosition(rec.bodyId);
        const q = this.bodyInterface.GetRotation(rec.bodyId);
        const v = this.bodyInterface.GetLinearVelocity(rec.bodyId);
        const px = p.GetX(), py = p.GetY(), pz = p.GetZ();
        const bottomY = py - rec.halfH;
        const dropped = bottomY < (rec.beltY - 0.18);
        rec.dropped = dropped;
        it.dropped = dropped;
        it.phys3d = {
          x: Number(px.toFixed(4)),
          y: Number(bottomY.toFixed(4)),
          z: Number(pz.toFixed(4)),
          qx: Number(q.GetX().toFixed(4)),
          qy: Number(q.GetY().toFixed(4)),
          qz: Number(q.GetZ().toFixed(4)),
          qw: Number(q.GetW().toFixed(4)),
          speed: Number(Math.hypot(v.GetX(), v.GetY(), v.GetZ()).toFixed(3)),
          dropped
        };
        // If physically fallen off belt, update 2D coordinates too so 2D/3D stay unified
        if (dropped && !rec.dropReported) {
          rec.dropReported = true;
          it.x = this.coord.toPxX(px);
          it.y = this.coord.toPxY(pz);
          drops.push({ item: it, y: bottomY, trackId: it.trackId || 'belt' });
        }
      }

      return { stepped: true, stepsRun, drops };
    }

    getStats() {
      return {
        active: this.isReady(),
        belts: this.conveyorMap.size,
        stoppers: this.stopperBodies.size,
        dynamicBodies: this.itemBodies.size
      };
    }

    dispose() {
      const J = this.J;
      if (!J || !this.joltInterface) {
        this.initialized = false;
        return;
      }
      try {
        for (const rec of this.itemBodies.values()) {
          try {
            this.bodyInterface.RemoveBody(rec.bodyId);
            this.bodyInterface.DestroyBody(rec.bodyId);
          } catch { }
        }
        for (const bid of this.staticBodyIds) {
          try {
            this.bodyInterface.RemoveBody(bid);
            this.bodyInterface.DestroyBody(bid);
          } catch { }
        }
        if (this._surfaceVel) J.destroy(this._surfaceVel);
        if (this._angularVel) J.destroy(this._angularVel);
        if (this._tmpPos) J.destroy(this._tmpPos);
        if (this._tmpQuat) J.destroy(this._tmpQuat);
        if (this._tmpVec) J.destroy(this._tmpVec);
        if (this.contactListener) J.destroy(this.contactListener);
        J.destroy(this.joltInterface);
      } catch { }
      this.joltInterface = null;
      this.system = null;
      this.bodyInterface = null;
      this.contactListener = null;
      this.conveyorMap.clear();
      this.trackBeltBodies.clear();
      this.stopperBodies.clear();
      this.itemBodies.clear();
      this.staticBodyIds = [];
      this.initialized = false;
    }
  }

  global.GxJoltPlantKernel = JoltPlantKernel;
  global.loadGxJoltModule = loadGxJoltModule;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { JoltPlantKernel, loadGxJoltModule };
  }
})(typeof window !== 'undefined' ? window : globalThis);
