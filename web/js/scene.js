// Space Explorer — Three.js scene.
// Star systems live in galaxy view; folder contents become stars in folder view.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { categoryColor, categoryMeta } from "./palette.js";
import { icon } from "./icons.js";
import { formatBytes } from "./format.js";

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const ELEVATION = 41 * DEG;
const CAMERA_FOV = 42;
const INTRO_DUR = 0.62;
const WHITE = new THREE.Color(0xffffff);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function lighten(color, amount) {
  return color.clone().lerp(WHITE, amount);
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------

function makeCanvas(size) {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  return c;
}

function finishTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeGlowTexture() {
  const S = 256;
  const canvas = makeCanvas(S);
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.0, "rgba(255,255,255,1)");
  g.addColorStop(0.07, "rgba(255,255,255,0.95)");
  g.addColorStop(0.16, "rgba(255,255,255,0.58)");
  g.addColorStop(0.32, "rgba(255,255,255,0.2)");
  g.addColorStop(0.55, "rgba(255,255,255,0.06)");
  g.addColorStop(0.8, "rgba(255,255,255,0.015)");
  g.addColorStop(1.0, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return finishTexture(canvas);
}

function drawRay(ctx, angle, lengthScale, widthScale, alpha) {
  ctx.save();
  ctx.translate(256, 256);
  ctx.rotate(angle);
  ctx.scale(lengthScale, widthScale);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 256);
  g.addColorStop(0, `rgba(255,255,255,${alpha})`);
  g.addColorStop(0.25, `rgba(255,255,255,${alpha * 0.55})`);
  g.addColorStop(0.6, `rgba(255,255,255,${alpha * 0.16})`);
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 256, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function makeFlareTexture() {
  const S = 512;
  const canvas = makeCanvas(S);
  const ctx = canvas.getContext("2d");
  // Soft core
  const g = ctx.createRadialGradient(256, 256, 0, 256, 256, 190);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.12, "rgba(255,255,255,0.78)");
  g.addColorStop(0.32, "rgba(255,255,255,0.24)");
  g.addColorStop(0.65, "rgba(255,255,255,0.05)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = "lighter";
  // Long horizontal + vertical rays
  drawRay(ctx, 0, 1.0, 0.017, 0.95);
  drawRay(ctx, Math.PI / 2, 1.0, 0.017, 0.95);
  // Shorter diagonal rays
  drawRay(ctx, Math.PI / 4, 0.52, 0.014, 0.5);
  drawRay(ctx, -Math.PI / 4, 0.52, 0.014, 0.5);
  return finishTexture(canvas);
}

function makeReticleTexture(kind) {
  const S = 256;
  const canvas = makeCanvas(S);
  const ctx = canvas.getContext("2d");
  ctx.translate(S / 2, S / 2);
  ctx.strokeStyle = "#ffffff";
  ctx.lineCap = "round";
  if (kind === "hover") {
    ctx.shadowColor = "rgba(255,255,255,0.9)";
    ctx.shadowBlur = 8;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 92, 0, TAU);
    ctx.stroke();
  } else {
    ctx.shadowColor = "rgba(255,255,255,0.95)";
    ctx.shadowBlur = 12;
    // faint full circle
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 94, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
    // four bright arcs
    ctx.lineWidth = 5.5;
    for (let k = 0; k < 4; k++) {
      const mid = k * (Math.PI / 2);
      ctx.beginPath();
      ctx.arc(0, 0, 94, mid - 0.26, mid + 0.26);
      ctx.stroke();
      // tick outside
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(mid) * 102, Math.sin(mid) * 102);
      ctx.lineTo(Math.cos(mid) * 116, Math.sin(mid) * 116);
      ctx.stroke();
      ctx.lineWidth = 5.5;
    }
    // inner faint ring
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 78, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  return finishTexture(canvas);
}

function makeUnitCircleGeometry(segments = 128) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * TAU;
    pts.push(Math.cos(a), Math.sin(a), 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

// ---------------------------------------------------------------------------
// Background: animated nebula sky + layered starfield + hero stars
// ---------------------------------------------------------------------------

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  precision highp float;
  varying vec3 vDir;
  uniform float uTime;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec3(1.7, 9.2, 3.1);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    float t = uTime * 0.006;
    float n1 = fbm(d * 1.75 + vec3(t, -t * 0.5, 2.3));
    float n2 = fbm(d * 2.7 + vec3(-t * 0.7, t * 0.8, 8.1));
    float n3 = fbm(d * 4.8 + vec3(4.0, -t * 0.6, -3.0));

    float bandAxis = d.y * 0.78 + d.x * 0.36 + d.z * 0.28;
    float band = exp(-bandAxis * bandAxis * 6.5);

    vec3 col = vec3(0.0025, 0.0035, 0.011);
    col += vec3(0.040, 0.022, 0.115) * smoothstep(0.44, 0.86, n1) * 0.82;
    col += vec3(0.010, 0.058, 0.11) * smoothstep(0.52, 0.92, n2) * 0.55;
    col += vec3(0.115, 0.032, 0.125) * pow(band, 2.0) * smoothstep(0.38, 0.82, n1 + n2 * 0.5) * 0.5;
    col += vec3(0.055, 0.075, 0.16) * pow(band, 3.4) * smoothstep(0.55, 0.9, n3) * 0.34;
    col += vec3(0.008, 0.014, 0.038) * smoothstep(0.3, 0.9, n3) * 0.5;

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// SpaceScene
// ---------------------------------------------------------------------------

export class SpaceScene {
  constructor({ canvas, stage, labelsEl, cardsEl, callbacks = {} }) {
    this.canvas = canvas;
    this.stage = stage;
    this.labelsEl = labelsEl;
    this.cardsEl = cardsEl;
    this.callbacks = callbacks;

    this.mode = "empty";
    this.entries = [];
    this.storages = [];
    this.entities = [];
    this.entityByKey = new Map();
    this.systems = [];
    this.systemById = new Map();
    this.rayTargets = [];
    this.selectedKey = null;
    this.hoverKey = null;
    this.hoveredSystemId = null;
    this._cardHoverId = null;
    this._canvasHoverId = null;

    this.width = 0;
    this.height = 0;
    this._autoFit = true;
    this.dragging = false;
    this.tween = null;
    this.rootGroup = null;
    this.fit = null;
    this.homeView = null;
    this.modeStartTime = 0;

    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this._start = performance.now();
    this._lastNow = this._start;

    this.pointer = new THREE.Vector2(-10, -10);
    this.pointerActive = false;
    this._pointerDown = null;
    this._raycaster = new THREE.Raycaster();
    this._tmpA = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
    this._tmpColor = new THREE.Color();

    this._initSceneGraph();
    this._initRenderer();
    this._initShared();
    this._initBackground();
    this._initRings();
    this._bindEvents();

    this._resizeObserver = new ResizeObserver(() => this._applySize());
    this._resizeObserver.observe(this.stage);
    this._applySize();

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        this._measureLabels();
        this._measureCards();
      });
    }

    this._raf = requestAnimationFrame(this._tick);
  }

  // -----------------------------------------------------------------------
  // Setup
  // -----------------------------------------------------------------------

  _initRenderer() {
    const renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      stencil: false,
    });
    renderer.setClearColor(0x02030a, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.5, 0.34);
    this.outputPass = new OutputPass();
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
  }

  _initSceneGraph() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x02030a);

    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1.6, 0.1, 600);
    this.camera.position.set(0, 17, 28);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.75;
    this.controls.panSpeed = 0.65;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 95;
    this.controls.minPolarAngle = 0.22;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.autoRotateSpeed = 0.3;
    this.controls.enabled = false;

    this.controls.addEventListener("start", () => {
      this._autoFit = false;
      this.dragging = true;
      this._interruptTween();
      if (this.mode === "folder") this._setHoverKey(null);
      if (this.mode === "galaxy") {
        this._canvasHoverId = null;
        this._syncSystemHover();
      }
      this._applyCursor();
    });
    this.controls.addEventListener("end", () => {
      this.dragging = false;
      this._applyCursor();
    });

    this.raycaster = this._raycaster;
  }

  _initShared() {
    this.tex = {
      glow: makeGlowTexture(),
      flare: makeFlareTexture(),
      reticle: makeReticleTexture("select"),
      reticleHover: makeReticleTexture("hover"),
    };
    this.geo = {
      sphere: new THREE.SphereGeometry(1, 20, 16),
      hit: new THREE.SphereGeometry(1, 10, 8),
      circle: makeUnitCircleGeometry(128),
    };
    this.hitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });
    this.sharedGeos = new Set([this.geo.sphere, this.geo.hit, this.geo.circle]);
    this.sharedMats = new Set([this.hitMat]);
  }

  _initBackground() {
    // Nebula sky dome
    const skyMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(240, 48, 32), skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.scene.add(this.sky);

    this.bgGroup = new THREE.Group();
    this.scene.add(this.bgGroup);

    const starHexes = ["#ffffff", "#d6e6ff", "#a9c8ff", "#ffe9c9", "#e2d4ff", "#bfe8ff"];
    this._buildStarLayer(2300, 105, 200, 1.15, 0.8, starHexes, 0.55);
    this._buildStarLayer(700, 52, 120, 1.7, 0.62, starHexes, 0);

    // Bright hero stars with flares
    this.bgHeroes = [];
    const rng = mulberry32(424242);
    for (let i = 0; i < 10; i++) {
      const az = rng() * TAU;
      const el = lerp(0.04, 1.15, rng());
      const rad = lerp(75, 118, rng());
      const color = new THREE.Color(starHexes[2 + Math.floor(rng() * 4)]);
      const mat = new THREE.SpriteMaterial({
        map: this.tex.flare,
        color,
        transparent: true,
        opacity: 0.55 + rng() * 0.3,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.position.set(
        Math.cos(az) * Math.cos(el) * rad,
        Math.sin(el) * rad - 8,
        Math.sin(az) * Math.cos(el) * rad
      );
      const s = 4.2 + rng() * 5.2;
      sp.scale.setScalar(s);
      sp.material.rotation = rng() * TAU;
      this.bgGroup.add(sp);
      this.bgHeroes.push({ sprite: sp, base: mat.opacity, phase: rng() * TAU, speed: 0.4 + rng() * 0.7 });
    }
  }

  _buildStarLayer(count, rMin, rMax, size, opacity, hexes, horizontalBias) {
    const rng = mulberry32(9001 + Math.floor(rMin * 13));
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      // Uniform-ish direction, slightly denser along the galactic band when horizontalBias > 0
      const u = rng() * 2 - 1;
      const el = Math.asin(u);
      const az = rng() * TAU;
      const r = lerp(rMin, rMax, Math.cbrt(rng()));
      let x = Math.cos(el) * Math.cos(az) * r;
      let y = Math.sin(el) * r * (1 - horizontalBias * 0.35);
      let z = Math.cos(el) * Math.sin(az) * r;
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      color.set(hexes[Math.floor(rng() * hexes.length)]);
      const intensity = 0.55 + rng() * 0.45;
      colors[i * 3] = color.r * intensity;
      colors[i * 3 + 1] = color.g * intensity;
      colors[i * 3 + 2] = color.b * intensity;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size,
      map: this.tex.glow,
      vertexColors: true,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.bgGroup.add(pts);
    return pts;
  }

  _initRings() {
    const hoverMat = new THREE.SpriteMaterial({
      map: this.tex.reticleHover,
      color: 0xffffff,
      transparent: true,
      opacity: 0.62,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.hoverRing = new THREE.Sprite(hoverMat);
    this.hoverRing.renderOrder = 30;
    this.hoverRing.visible = false;
    this.scene.add(this.hoverRing);

    const selectMat = new THREE.SpriteMaterial({
      map: this.tex.reticle,
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.selectRing = new THREE.Sprite(selectMat);
    this.selectRing.renderOrder = 29;
    this.selectRing.visible = false;
    this.scene.add(this.selectRing);
  }

  // -----------------------------------------------------------------------
  // Events
  // -----------------------------------------------------------------------

  _bindEvents() {
    this._onPointerMove = (e) => {
      if (e.pointerType === "touch" && !e.isPrimary) return;
      this._updatePointer(e);
      this.pointerActive = true;
      const pd = this._pointerDown;
      if (pd) {
        const dx = e.clientX - pd.x;
        const dy = e.clientY - pd.y;
        if (Math.hypot(dx, dy) > 6) pd.moved = true;
      }
    };
    this._onPointerDown = (e) => {
      if (e.button !== 0) return;
      // Capture phase: take manual control before OrbitControls handles the event.
      // Keep the camera exactly where it is, so the star under the cursor does not
      // move away between pointerdown and pointerup (clicks during fly-ins work).
      this._interruptTween();
      this._updatePointer(e);
      this.pointerActive = true;
      this._pointerDown = { x: e.clientX, y: e.clientY, time: performance.now(), moved: false };
    };
    this._onPointerUp = (e) => {
      if (e.button !== 0) return;
      const pd = this._pointerDown;
      this._pointerDown = null;
      if (!pd || pd.moved) return;
      if (performance.now() - pd.time > 650) return;
      this._updatePointer(e);
      this._handleClick();
    };
    this._onPointerLeave = () => {
      this.pointerActive = false;
      this._pointerDown = null;
      if (this.mode === "folder") this._setHoverKey(null);
      if (this.mode === "galaxy") {
        this._canvasHoverId = null;
        this._syncSystemHover();
      }
    };
    this._onDblClick = (e) => {
      if (this.mode !== "folder") return;
      this._updatePointer(e);
      const hit = this._pick();
      if (hit && hit.userData.key) {
        const entity = this.entityByKey.get(hit.userData.key);
        if (entity) this.callbacks.onItemOpen?.(entity.entry);
      }
    };

    this.canvas.addEventListener("pointermove", this._onPointerMove);
    this.canvas.addEventListener("pointerdown", this._onPointerDown, true);
    this.canvas.addEventListener("pointerup", this._onPointerUp);
    this.canvas.addEventListener("pointerleave", this._onPointerLeave);
    this.canvas.addEventListener("dblclick", this._onDblClick);
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  _updatePointer(e) {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  _pick() {
    if (!this.rayTargets.length) return null;
    this._raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this._raycaster.intersectObjects(this.rayTargets, false);
    for (const h of hits) {
      const data = h.object.userData;
      if (data.systemId) {
        const sys = this.systemById.get(data.systemId);
        if (sys && sys.introT > 0.3) return h.object;
      } else if (data.key) {
        const entity = this.entityByKey.get(data.key);
        if (entity && entity.introT > 0.3) return h.object;
      }
    }
    return null;
  }

  _handleClick() {
    if (this.mode === "empty") return;
    const hit = this._pick();
    if (this.mode === "folder") {
      const key = hit && hit.userData.key ? hit.userData.key : null;
      this.setSelectedKey(key);
      const entry = key ? this.entityByKey.get(key)?.entry ?? null : null;
      this.callbacks.onItemSelect?.(entry);
    } else if (this.mode === "galaxy") {
      const id = hit && hit.userData.systemId ? hit.userData.systemId : null;
      if (id) this.callbacks.onSystemEnter?.(id);
    }
  }

  _applyCursor() {
    let cursor = "grab";
    if (this.dragging) cursor = "grabbing";
    else if (this.mode === "folder" && this.hoverKey) cursor = "pointer";
    else if (this.mode === "galaxy" && this.hoveredSystemId) cursor = "pointer";
    this.canvas.style.cursor = cursor;
  }

  _setHoverKey(key) {
    if (this.hoverKey === key) return;
    this.hoverKey = key;
    this._applyCursor();
    const entry = key ? this.entityByKey.get(key)?.entry ?? null : null;
    this.callbacks.onItemHover?.(entry);
  }

  _setCardHover(id) {
    this._cardHoverId = id;
    this._syncSystemHover();
  }

  _syncSystemHover() {
    const effective = this.mode === "galaxy" ? this._cardHoverId || this._canvasHoverId || null : null;
    if (effective === this.hoveredSystemId) return;
    const prev = this.hoveredSystemId;
    this.hoveredSystemId = effective;
    if (prev) {
      const prevSys = this.systemById.get(prev);
      if (prevSys?.card) prevSys.card.classList.remove("is-hovered");
    }
    if (effective) {
      const sys = this.systemById.get(effective);
      if (sys?.card) sys.card.classList.add("is-hovered");
    }
    this.controls.autoRotate = this.mode === "galaxy" && !this.reducedMotion && !this.hoveredSystemId;
    this._applyCursor();
    const info = effective ? this.systemById.get(effective)?.info ?? null : null;
    this.callbacks.onSystemHover?.(info);
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  setSelectedKey(key) {
    this.selectedKey = key || null;
  }

  getMode() {
    return this.mode;
  }

  refit({ animate = true } = {}) {
    if (this.mode === "empty") return;
    this._autoFit = true;
    this._applySize(true);
    this._goToHome({ animate, zoomOut: animate ? 1.08 : 1, dur: 0.55 });
  }

  resetView() {
    if (this.mode === "empty") return;
    this._autoFit = true;
    this._goToHome({ animate: true, zoomOut: 1.12, dur: 0.75 });
  }

  zoomBy(factor) {
    if (this.mode === "empty") return;
    this._autoFit = false;
    this._cancelTween(true);
    const target = this.controls.target.clone();
    const offset = this.camera.position.clone().sub(target);
    const dist = clamp(offset.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    const toPos = target.clone().add(offset.setLength(dist));
    if (this.reducedMotion) {
      this._finishTo(toPos, target);
      return;
    }
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: target.clone(),
      toTarget: target,
      start: this._now(),
      dur: 0.28,
    };
    this.controls.enabled = false;
  }

  // -----------------------------------------------------------------------
  // Galaxy view
  // -----------------------------------------------------------------------

  _layoutGalaxy(storages) {
    const n = storages.length;
    const cols = n <= 4 ? Math.max(1, n) : n <= 6 ? 3 : 4;
    const rows = Math.max(1, Math.ceil(n / cols));
    const spacingX = cols >= 4 ? 10.4 : cols === 3 ? 11.4 : 12.0;
    const spacingZ = 9.8;
    const rng = mulberry32(0x1a2b3c4d ^ n);
    const positions = new Map();
    storages.forEach((s, i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      const inRow = row === rows - 1 ? n - row * cols : cols;
      const x = (col - (inRow - 1) / 2) * spacingX + (rng() - 0.5) * 0.5;
      const z = (row - (rows - 1) / 2) * spacingZ + (rng() - 0.5) * 0.5;
      const y = 0.55 + 0.35 * Math.sin(i * 1.7 + 0.4);
      positions.set(s.id, new THREE.Vector3(x, y, z));
    });
    const depthHalf = ((rows - 1) * spacingZ) / 2;
    return {
      positions,
      cols,
      rows,
      spacingX,
      spacingZ,
      halfW: ((cols - 1) * spacingX) / 2 + 5.4,
      halfH: depthHalf * Math.sin(ELEVATION) + 8.3,
    };
  }

  setGalaxy(storages, { animate = true } = {}) {
    this._clearMode();
    this.mode = "galaxy";
    this.storages = storages || [];
    const layout = this._layoutGalaxy(this.storages);
    const doAnimate = animate && !this.reducedMotion;

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    this._addGalaxyDust(layout);

    this.storages.forEach((info, i) => {
      const pos = layout.positions.get(info.id);
      const rng = mulberry32(hashString(info.id) ^ 0x51ed270b);
      const sys = this._createSystem(info, i, pos, rng);
      sys.innerPos = new THREE.Vector3(pos.x * 0.55, pos.y * 0.6, pos.z * 0.55);
      sys.delay = doAnimate ? i * 0.07 : 0;
      sys.introT = 0;
      this.systems.push(sys);
      this.systemById.set(info.id, sys);
      this.rootGroup.add(sys.group);
      this.rayTargets.push(sys._hit);
      const card = this._createSystemCard(info);
      this.cardsEl.appendChild(card);
      sys.card = card;
      sys.cardW = card.offsetWidth || 276;
      sys.cardH = card.offsetHeight || 104;
    });

    this.fit = { kind: "galaxy", halfW: layout.halfW, halfH: layout.halfH };
    this.modeStartTime = this._now() - (doAnimate ? 0 : 10);
    this._autoFit = true;
    this.controls.autoRotate = !this.reducedMotion && this.storages.length > 0;
    this.controls.autoRotateSpeed = 0.3;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 100;
    this._applySize(true);
    this._goToHome({ animate: doAnimate, zoomOut: doAnimate ? 1.26 : 1, dur: 1.05 });
    this._measureCards();
  }

  _addGalaxyDust(layout) {
    const rng = mulberry32(777);
    const count = 320;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const palette = ["#7fb2ff", "#b18cff", "#ffd58a", "#7fe9ff"];
    const c = new THREE.Color();
    const halfW = layout.halfW + 5;
    const halfD = Math.max(6, ((layout.rows - 1) * layout.spacingZ) / 2 + 8);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rng() * 2 - 1) * halfW;
      positions[i * 3 + 1] = (rng() - 0.5) * 7 - 1.2;
      positions[i * 3 + 2] = (rng() * 2 - 1) * halfD;
      c.set(palette[Math.floor(rng() * palette.length)]);
      const k = 0.25 + rng() * 0.55;
      colors[i * 3] = c.r * k;
      colors[i * 3 + 1] = c.g * k;
      colors[i * 3 + 2] = c.b * k;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.42,
      map: this.tex.glow,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.rootGroup.add(pts);
  }

  _createSystem(info, index, pos, rng) {
    const accentHex = info.accent || "#7dd3fc";
    const accent = new THREE.Color(accentHex);
    const group = new THREE.Group();
    group.position.copy(pos);
    const r = 1.0;

    const parts = this._addCore(group, accent, r, 0.58, {
      haloScale: 16,
      haloOpacity: 0.065,
      glowScale: 5.9,
      glowOpacity: 0.82,
      flareScale: 10.2,
      flareOpacity: 0.5,
      flareRotation: rng() * TAU,
    });

    const orbiters = [];
    const orbitDefs = [
      {
        radius: 2.15,
        tiltX: 1.12 + rng() * 0.12,
        tiltY: -0.35 + rng() * 0.7,
        speed: 0.36 + rng() * 0.14,
        planetR: 0.19,
        planetColor: lighten(accent, 0.45),
        ringed: false,
        opacity: 0.34,
      },
      {
        radius: 3.08,
        tiltX: 1.3 + rng() * 0.1,
        tiltY: -0.45 + rng() * 0.9,
        speed: -(0.23 + rng() * 0.07),
        planetR: 0.25,
        planetColor: lighten(accent, 0.22).lerp(new THREE.Color("#ffd9a0"), 0.22),
        ringed: true,
        opacity: 0.25,
      },
      {
        radius: 4.12,
        tiltX: 0.97 + rng() * 0.14,
        tiltY: rng() * TAU,
        speed: 0.14 + rng() * 0.06,
        planetR: 0.15,
        planetColor: lighten(accent, 0.58),
        ringed: false,
        opacity: 0.19,
      },
    ];

    for (const def of orbitDefs) {
      const anchor = new THREE.Group();
      anchor.rotation.set(def.tiltX, def.tiltY, 0);
      group.add(anchor);

      const ringMat = new THREE.LineBasicMaterial({
        color: accent,
        transparent: true,
        opacity: def.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ring = new THREE.LineLoop(this.geo.circle, ringMat);
      ring.scale.setScalar(def.radius);
      anchor.add(ring);

      const spinner = new THREE.Group();
      spinner.rotation.z = rng() * TAU;
      anchor.add(spinner);

      const planetGroup = new THREE.Group();
      planetGroup.position.set(def.radius, 0, 0);
      spinner.add(planetGroup);

      const planet = new THREE.Mesh(
        this.geo.sphere,
        new THREE.MeshBasicMaterial({ color: lighten(def.planetColor, 0.08) })
      );
      planet.scale.setScalar(def.planetR);
      planetGroup.add(planet);

      const pg = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.tex.glow,
          color: def.planetColor,
          transparent: true,
          opacity: 0.42,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      pg.scale.setScalar(def.planetR * 4.6);
      planetGroup.add(pg);

      if (def.ringed) {
        const pr = new THREE.Mesh(
          new THREE.RingGeometry(def.planetR * 1.55, def.planetR * 2.2, 36),
          new THREE.MeshBasicMaterial({
            color: def.planetColor,
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        pr.rotation.set(1.22, 0.3, 0);
        planetGroup.add(pr);
      }

      orbiters.push({ spinner, speed: def.speed, phase: spinner.rotation.z });
    }

    const hit = new THREE.Mesh(this.geo.hit, this.hitMat);
    hit.scale.setScalar(2.8);
    hit.userData.systemId = info.id;
    group.add(hit);

    return {
      info,
      group,
      position: pos.clone(),
      color: accent,
      accentHex,
      r,
      parts,
      orbiters,
      _hit: hit,
      innerPos: pos.clone(),
      delay: 0,
      introT: 0,
      card: null,
      cardW: 276,
      cardH: 104,
      pulse: {
        glowBase: parts.glow.material.opacity,
        flareBase: parts.flare.material.opacity,
        phase: rng() * TAU,
        speed: 0.7 + rng() * 0.5,
      },
    };
  }

  _createSystemCard(info) {
    const card = document.createElement("div");
    card.className = "system-card is-hidden";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.dataset.storageId = info.id;
    card.style.setProperty("--accent", info.accent || "#7dd3fc");

    const surface = document.createElement("div");
    surface.className = "sc-surface";

    const badge = info.badge || "";
    let iconName = "hard-drive";
    if (info.kind === "home") iconName = "home";
    else if (info.kind === "webdav") iconName = "cloud";
    else if (info.kind === "sftp") iconName = "server";
    else if (badge.includes("Сетевой")) iconName = "server";

    const top = document.createElement("div");
    top.className = "sc-top";
    const ico = document.createElement("span");
    ico.className = "sc-icon";
    ico.innerHTML = icon(iconName, 18);
    const title = document.createElement("span");
    title.className = "sc-title";
    const name = document.createElement("span");
    name.className = "sc-name";
    name.textContent = info.name;
    const detail = document.createElement("span");
    detail.className = "sc-detail";
    const detailText = [badge, info.detail].filter(Boolean).join(" · ");
    detail.textContent = detailText;
    detail.title = detailText;
    title.append(name, detail);
    top.append(ico, title);

    if (info.remote) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "sc-remove";
      rm.title = "Отключить хранилище";
      rm.setAttribute("aria-label", `Отключить хранилище ${info.name}`);
      rm.innerHTML = icon("trash", 14);
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onSystemDelete?.(info.id);
      });
      rm.addEventListener("pointerdown", (e) => e.stopPropagation());
      top.append(rm);
    }

    const meta = document.createElement("div");
    meta.className = "sc-meta";
    const usage = document.createElement("span");
    usage.className = "sc-usage";
    const pctEl = document.createElement("span");
    pctEl.className = "sc-pct";
    meta.append(usage, pctEl);

    const bar = document.createElement("div");
    bar.className = "sc-bar";
    const fill = document.createElement("i");
    bar.append(fill);

    const cap = info.capacity;
    if (cap && cap.total > 0) {
      const used = cap.used != null ? cap.used : Math.max(0, cap.total - cap.free);
      const pct = clamp(Math.round((used / cap.total) * 100), 0, 100);
      usage.textContent = `${formatBytes(used)} из ${formatBytes(cap.total)}`;
      pctEl.textContent = `${pct}%`;
      fill.style.width = `${Math.max(2, pct)}%`;
    } else {
      usage.textContent = info.remote ? "Удалённое хранилище" : "Ёмкость неизвестна";
      pctEl.textContent = info.kind === "webdav" ? "WebDAV" : info.kind === "sftp" ? "SFTP" : "";
      bar.classList.add("is-unknown");
      fill.style.width = "38%";
    }

    surface.append(top, meta, bar);
    card.append(surface);

    card.addEventListener("click", (e) => {
      if (e.target.closest(".sc-remove")) return;
      this.callbacks.onSystemEnter?.(info.id);
    });
    card.addEventListener("keydown", (e) => {
      if (e.target.closest(".sc-remove")) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.callbacks.onSystemEnter?.(info.id);
      }
    });
    card.addEventListener("pointerenter", () => this._setCardHover(info.id));
    card.addEventListener("pointerleave", () => {
      if (this._cardHoverId === info.id) this._setCardHover(null);
    });
    card.addEventListener("focus", () => this._setCardHover(info.id));
    card.addEventListener("blur", () => {
      if (this._cardHoverId === info.id) this._setCardHover(null);
    });
    return card;
  }

  // -----------------------------------------------------------------------
  // Folder view
  // -----------------------------------------------------------------------

  _layoutFolder(entries) {
    const folders = entries.filter((e) => e.is_dir);
    const files = entries.filter((e) => !e.is_dir);
    const nF = folders.length;
    const nN = files.length;
    const seed = (hashString(entries.map((e) => e.name).join("\u0001")) ^ 0x9e3779b9) >>> 0;
    const rng = mulberry32(seed);
    const positions = new Map();

    const folderInner = 5.2;
    const folderOuter = nF ? Math.min(12.2, 6.0 + Math.sqrt(nF) * 1.25) : 0;
    const fileInner = nF ? Math.max(folderOuter + 1.7, 9.2) : 4.8;
    let rMax;
    if (nN > 0) {
      rMax = Math.min(
        22.5,
        Math.max(9.6 + Math.sqrt(nN) * 1.45, fileInner + Math.max(3.0, Math.sqrt(nN) * 1.05))
      );
    } else {
      rMax = Math.max(folderOuter + 1.0, 8.5);
    }

    folders.forEach((entry, i) => {
      const t = nF <= 1 ? 0.35 : i / (nF - 1);
      const rad =
        (nF === 1 ? 6.2 : folderInner + (folderOuter - folderInner) * Math.sqrt(t)) +
        (rng() - 0.5) * 0.55;
      const theta = 0.55 + i * 2.39996323;
      const y = 0.45 + Math.sin(i * 1.73 + 0.4) * 0.55 + (rng() - 0.5) * 0.4;
      positions.set(entry.path, new THREE.Vector3(Math.cos(theta) * rad, y, Math.sin(theta) * rad));
    });

    const arms = nN <= 1 ? 1 : nN < 16 ? 2 : 3;
    const twist = 2.15 * Math.PI;
    const armStart = -Math.PI * 0.5 + 0.45;
    files.forEach((entry, i) => {
      const arm = i % arms;
      const q = Math.floor(i / arms);
      const countOnArm = Math.floor((nN - 1 - arm) / arms) + 1;
      const rawT = countOnArm <= 1 ? 0.55 : q / (countOnArm - 1);
      const t = 0.07 + 0.91 * rawT;
      const rad =
        fileInner +
        (rMax - fileInner) * Math.pow(t, 0.92) +
        (rng() - 0.5) * (nN > 40 ? 1.1 : 1.5);
      const clamped = Math.max(fileInner - 0.3, Math.min(rMax + 0.5, rad));
      const ang =
        armStart + arm * (TAU / arms) + twist * t + (rng() - 0.5) * (nN > 8 ? 0.16 : 0.3);
      const y = Math.sin(clamped * 0.55 + arm * 2.1) * 0.5 + (rng() - 0.5) * 0.75;
      positions.set(entry.path, new THREE.Vector3(Math.cos(ang) * clamped, y, Math.sin(ang) * clamped));
    });

    return {
      positions,
      folderOuter,
      fileInner,
      rMax,
      fitRadius: Math.max(rMax, folderOuter, 8.2) + 1.0,
      rng: mulberry32(seed ^ 0x51ed270b),
    };
  }

  setFolder(entries, { storageId = "", animate = true } = {}) {
    this._clearMode();
    this.mode = "folder";
    this.entries = entries || [];
    const layout = this._layoutFolder(this.entries);
    const doAnimate = animate && !this.reducedMotion;

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    this._addFolderDecor(layout, this.entries);

    const folderCount = this.entries.filter((e) => e.is_dir).length;
    const folderScale = clamp(Math.sqrt(20 / Math.max(1, folderCount)), 0.68, 1);
    let order = 0;
    for (const entry of this.entries) {
      const pos = layout.positions.get(entry.path);
      if (!pos) continue;
      const rng = mulberry32((hashString(entry.path) ^ hashString(storageId)) >>> 0);
      const entity = entry.is_dir
        ? this._createFolderEntity(entry, pos, rng, folderScale)
        : this._createFileEntity(entry, pos, rng);
      entity.innerPos = new THREE.Vector3(pos.x * 0.22, pos.y * 0.35, pos.z * 0.22);
      entity.delay = doAnimate
        ? Math.min(0.45, (entry.is_dir ? order * 0.02 : 0.05 + order * 0.009) + rng() * 0.06)
        : 0;
      if (!entry.is_dir) order += 1;
      entity.introT = 0;
      this.entities.push(entity);
      this.entityByKey.set(entity.key, entity);
      this.rootGroup.add(entity.group);
      this.rayTargets.push(entity.hit);
      this.labelsEl.appendChild(entity.labelEl);
    }

    this.fit = { kind: "folder", radius: layout.fitRadius };
    this.modeStartTime = this._now() - (doAnimate ? 0 : 10);
    this._autoFit = true;
    this.controls.autoRotate = false;
    this.controls.minDistance = 5.5;
    this.controls.maxDistance = 85;
    this._applySize(true);
    this._goToHome({ animate: doAnimate, zoomOut: doAnimate ? 1.25 : 1, dur: 1.0 });
    this._measureLabels();
  }

  _addFolderDecor(layout, entries) {
    const rng = mulberry32(0x77aa11 ^ Math.floor(layout.rMax * 100));
    const decor = new THREE.Group();

    // Small central navigation pulsar
    const pulseGroup = new THREE.Group();
    const pulseColor = new THREE.Color("#a8d4ff");
    const parts = this._addCore(pulseGroup, pulseColor, 0.58, 0.55, {
      haloScale: 8.5,
      haloOpacity: 0.06,
      glowScale: 3.9,
      glowOpacity: 0.72,
      flareScale: 4.4,
      flareOpacity: 0.36,
      flareRotation: Math.PI / 4,
    });
    decor.add(pulseGroup);
    this._centerPulse = {
      group: pulseGroup,
      glow: parts.glow,
      flare: parts.flare,
      glowBase: parts.glow.material.opacity,
      flareBase: parts.flare.material.opacity,
    };

    // Dashed guide orbits in the XZ plane
    const ringDefs = [
      { r: layout.folderOuter ? Math.max(3.7, layout.fileInner - 1.75) : 3.6, dash: 2, gap: 1, op: 0.14 },
      { r: (layout.fileInner + layout.rMax) / 2, dash: 3, gap: 2, op: 0.09 },
      { r: layout.rMax + 0.95, dash: 1, gap: 1, op: 0.12 },
    ];
    for (const def of ringDefs) {
      if (def.r < 2) continue;
      const geo = this._dashedRingGeometry(def.r, def.dash, def.gap);
      const mat = new THREE.LineBasicMaterial({
        color: 0x6fa8ff,
        transparent: true,
        opacity: def.op,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      decor.add(lines);
    }

    // Fine cosmic dust spread through the disk
    const dustCount = 180;
    const pos = new Float32Array(dustCount * 3);
    const col = new Float32Array(dustCount * 3);
    const hexes = ["#7fb2ff", "#b18cff", "#ffd58a", "#7fe9ff"];
    const c = new THREE.Color();
    for (let i = 0; i < dustCount; i++) {
      const rad = Math.sqrt(rng()) * (layout.rMax + 3.5) + 2.5;
      const ang = rng() * TAU;
      pos[i * 3] = Math.cos(ang) * rad;
      pos[i * 3 + 1] = (rng() - 0.5) * 3.4;
      pos[i * 3 + 2] = Math.sin(ang) * rad;
      c.set(hexes[Math.floor(rng() * hexes.length)]);
      const k = 0.22 + rng() * 0.5;
      col[i * 3] = c.r * k;
      col[i * 3 + 1] = c.g * k;
      col[i * 3 + 2] = c.b * k;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    dustGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const dustMat = new THREE.PointsMaterial({
      size: 0.4,
      map: this.tex.glow,
      vertexColors: true,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const dust = new THREE.Points(dustGeo, dustMat);
    dust.frustumCulled = false;
    decor.add(dust);

    // Faint constellation lines between neighbouring stars of the same kind
    const byCategory = new Map();
    for (const entry of entries) {
      if (entry.is_dir) continue;
      if (!byCategory.has(entry.category)) byCategory.set(entry.category, []);
      byCategory.get(entry.category).push(entry);
    }
    for (const [category, list] of byCategory) {
      if (list.length < 2) continue;
      const points = list.map((e) => ({ entry: e, pos: layout.positions.get(e.path) })).filter((p) => p.pos);
      if (points.length < 2) continue;
      const edges = new Set();
      const threshold = list.length > 25 ? 6.2 : 9.5;
      for (let i = 0; i < points.length; i++) {
        let best = -1;
        let bestD = Infinity;
        for (let j = 0; j < points.length; j++) {
          if (i === j) continue;
          const d = points[i].pos.distanceTo(points[j].pos);
          if (d < bestD) {
            bestD = d;
            best = j;
          }
        }
        if (best >= 0 && bestD <= threshold) {
          const a = Math.min(i, best);
          const b = Math.max(i, best);
          edges.add(`${a}:${b}`);
        }
      }
      if (!edges.size) continue;
      const arr = [];
      for (const key of edges) {
        const [a, b] = key.split(":").map(Number);
        arr.push(points[a].pos.x, points[a].pos.y, points[a].pos.z, points[b].pos.x, points[b].pos.y, points[b].pos.z);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      const mat = new THREE.LineBasicMaterial({
        color: new THREE.Color(categoryColor(category)),
        transparent: true,
        opacity: 0.13,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      decor.add(new THREE.LineSegments(geo, mat));
    }

    this.rootGroup.add(decor);
  }

  _dashedRingGeometry(radius, dash, gap, segments = 108) {
    const step = TAU / segments;
    const cycle = dash + gap;
    const pts = [];
    for (let k = 0; k < segments; k++) {
      if (k % cycle >= dash) continue;
      const a0 = k * step;
      const a1 = (k + 0.92) * step;
      pts.push(Math.cos(a0) * radius, 0, Math.sin(a0) * radius);
      pts.push(Math.cos(a1) * radius, 0, Math.sin(a1) * radius);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return geo;
  }

  _addCore(group, color, r, coreScale, opts) {
    const core = new THREE.Mesh(
      this.geo.sphere,
      new THREE.MeshBasicMaterial({ color: lighten(color, opts.coreLighten ?? 0.3) })
    );
    core.scale.setScalar(r * coreScale);
    group.add(core);

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.tex.glow,
        color: color.clone(),
        transparent: true,
        opacity: opts.haloOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    halo.scale.setScalar(r * opts.haloScale);
    group.add(halo);

    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.tex.glow,
        color: color.clone(),
        transparent: true,
        opacity: opts.glowOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    glow.scale.setScalar(r * opts.glowScale);
    group.add(glow);

    const flare = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.tex.flare,
        color: lighten(color, 0.16),
        transparent: true,
        opacity: opts.flareOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    flare.scale.setScalar(r * opts.flareScale);
    flare.material.rotation = opts.flareRotation || 0;
    group.add(flare);

    return { core, halo, glow, flare };
  }

  _makeLabel(entry, colorHex) {
    const label = document.createElement("div");
    label.className = "star-label" + (entry.is_dir ? " is-folder" : "");
    label.style.setProperty("--cat", colorHex);
    const dot = document.createElement("span");
    dot.className = "sl-dot";
    const name = document.createElement("span");
    name.className = "sl-name";
    name.textContent = entry.name;
    label.append(dot, name);
    return label;
  }

  _createFolderEntity(entry, pos, rng, scale = 1) {
    const colorHex = categoryColor("folder");
    const color = new THREE.Color(colorHex);
    const r =
      (0.84 + rng() * 0.06 + (entry.children ? Math.min(0.06, Math.log10(entry.children + 1) * 0.03) : 0)) * scale;
    const group = new THREE.Group();
    group.position.copy(pos);

    const parts = this._addCore(group, color, r, 0.58, {
      haloScale: 12,
      haloOpacity: 0.036,
      glowScale: 4.9,
      glowOpacity: 0.78,
      flareScale: 7.8,
      flareOpacity: 0.44,
      flareRotation: Math.floor(rng() * 4) * (Math.PI / 4) + (rng() - 0.5) * 0.25,
    });

    // Tilted mini planetary system around the folder star
    const anchor = new THREE.Group();
    anchor.rotation.set(1.06 + rng() * 0.22, -0.32 + rng() * 0.64, rng() * TAU);
    group.add(anchor);

    const ringR = r * 2.25 + rng() * 0.14;
    const ring = new THREE.LineLoop(
      this.geo.circle,
      new THREE.LineBasicMaterial({
        color: 0xb7e4ff,
        transparent: true,
        opacity: 0.27,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    ring.scale.setScalar(ringR);
    anchor.add(ring);

    const ring2 = new THREE.LineLoop(
      this.geo.circle,
      new THREE.LineBasicMaterial({
        color: 0xffe6a8,
        transparent: true,
        opacity: 0.11,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    ring2.scale.setScalar(ringR * 1.28);
    anchor.add(ring2);

    const spinner = new THREE.Group();
    spinner.rotation.z = rng() * TAU;
    anchor.add(spinner);

    const miniCount = 2 + (Math.abs(hashString(entry.name)) % 3);
    for (let k = 0; k < miniCount; k++) {
      const ang = (k / miniCount) * TAU + rng() * 0.7;
      const rr = ringR * (0.8 + rng() * 0.34);
      const miniColor = new THREE.Color(k % 2 === 0 ? "#bfe8ff" : "#ffe7ae");
      const mini = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.tex.glow,
          color: miniColor,
          transparent: true,
          opacity: 0.88,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      mini.position.set(Math.cos(ang) * rr, Math.sin(ang) * rr, 0);
      mini.scale.setScalar(0.34 + rng() * 0.2);
      spinner.add(mini);
    }

    const hit = new THREE.Mesh(this.geo.hit, this.hitMat);
    hit.scale.setScalar(Math.max(1.35, r * 1.6));
    hit.userData.key = entry.path;
    group.add(hit);

    const labelEl = this._makeLabel(entry, colorHex);

    return {
      kind: "folder",
      key: entry.path,
      entry,
      group,
      hit,
      r,
      color,
      colorHex,
      parts,
      spinner,
      spinSpeed: (rng() > 0.5 ? 1 : -1) * (0.35 + rng() * 0.3),
      spinPhase: spinner.rotation.z,
      labelEl,
      labelW: 80,
      labelH: 24,
      labelOffsetY: r * 2.05 + 0.95,
      basePos: pos.clone(),
      innerPos: pos.clone(),
      delay: 0,
      introT: 0,
      pulse: {
        glowBase: parts.glow.material.opacity,
        flareBase: parts.flare.material.opacity,
        phase: rng() * TAU,
        speed: 0.75 + rng() * 0.6,
      },
    };
  }

  _createFileEntity(entry, pos, rng) {
    const meta = categoryMeta(entry.category);
    const colorHex = meta.color;
    const color = new THREE.Color(colorHex);
    const size = entry.size || 0;
    const r = Math.min(0.84, 0.31 + 0.078 * Math.log10(1 + size / 1024));
    const isBig = r > 0.6;
    const group = new THREE.Group();
    group.position.copy(pos);

    const parts = this._addCore(group, color, r, 0.46, {
      haloScale: isBig ? 11.5 : 8.0,
      haloOpacity: isBig ? 0.05 : 0.028,
      glowScale: 5.0,
      glowOpacity: 0.78,
      flareScale: isBig ? 6.2 : 4.8,
      flareOpacity: isBig ? 0.32 : 0.17,
      flareRotation: Math.floor(rng() * 4) * (Math.PI / 4) + (rng() - 0.5) * 0.35,
    });

    const hit = new THREE.Mesh(this.geo.hit, this.hitMat);
    hit.scale.setScalar(Math.max(1.0, r * 1.8));
    hit.userData.key = entry.path;
    group.add(hit);

    const labelEl = this._makeLabel(entry, colorHex);

    return {
      kind: "file",
      key: entry.path,
      entry,
      group,
      hit,
      r,
      color,
      colorHex,
      parts,
      labelEl,
      labelW: 80,
      labelH: 24,
      labelOffsetY: r * 2.0 + 0.9,
      basePos: pos.clone(),
      innerPos: pos.clone(),
      delay: 0,
      introT: 0,
      pulse: {
        glowBase: parts.glow.material.opacity,
        flareBase: parts.flare.material.opacity,
        phase: rng() * TAU,
        speed: 0.65 + rng() * 1.1,
      },
    };
  }

  // -----------------------------------------------------------------------
  // Cleanup
  // -----------------------------------------------------------------------

  _clearMode() {
    if (this.rootGroup) {
      this.rootGroup.traverse((obj) => {
        if (obj.geometry && !this.sharedGeos.has(obj.geometry)) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && !this.sharedMats.has(m)) m.dispose();
          }
        }
      });
      this.scene.remove(this.rootGroup);
      this.rootGroup = null;
    }
    this.entities = [];
    this.entityByKey.clear();
    this.systems = [];
    this.systemById.clear();
    this.rayTargets = [];
    this.selectedKey = null;
    this.hoverKey = null;
    this._cardHoverId = null;
    this._canvasHoverId = null;
    this.hoveredSystemId = null;
    this.hoverRing.visible = false;
    this.selectRing.visible = false;
    this._centerPulse = null;
    this.tween = null;
    this.controls.enabled = true;
    this.controls.autoRotate = false;
    this.labelsEl.replaceChildren();
    this.cardsEl.replaceChildren();
    this.dragging = false;
    this._pointerDown = null;
  }

  _measureLabels() {
    for (const e of this.entities) {
      e.labelW = e.labelEl.offsetWidth || 90;
      e.labelH = e.labelEl.offsetHeight || 24;
    }
  }

  _measureCards() {
    for (const s of this.systems) {
      if (!s.card) continue;
      s.cardW = s.card.offsetWidth || 276;
      s.cardH = s.card.offsetHeight || 104;
    }
  }

  // -----------------------------------------------------------------------
  // Camera
  // -----------------------------------------------------------------------

  _applySize(force = false) {
    const w = this.stage.clientWidth;
    const h = this.stage.clientHeight;
    if (!w || !h) return;
    if (!force && w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.maxPixelRatio);
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.mode !== "empty") {
      this.homeView = this._computeHomeView();
      if (this._autoFit && !this.tween) {
        this.camera.position.copy(this.homeView.pos);
        this.controls.target.copy(this.homeView.target);
        this.camera.lookAt(this.homeView.target);
        this.controls.update();
      }
    }
  }

  _computeHomeView() {
    const tan = Math.tan((CAMERA_FOV * DEG) / 2);
    const aspect = this.width / this.height || 1.6;
    let dist;
    let target;
    if (this.fit && this.fit.kind === "folder") {
      const rFit = this.fit.radius;
      dist = Math.max(
        (rFit * 1.08) / (tan * aspect),
        (rFit * 0.74 + 2.0) / tan,
        20.5
      );
      target = new THREE.Vector3(0, 0.15, 0.7);
    } else {
      const fit = this.fit || { halfW: 14, halfH: 8.5 };
      dist = Math.max(
        (fit.halfW * 1.06) / (tan * aspect),
        (fit.halfH * 1.06) / tan,
        22
      );
      target = new THREE.Vector3(0, 0.0, 0.85);
    }
    const pos = new THREE.Vector3(
      target.x,
      target.y + Math.sin(ELEVATION) * dist,
      target.z + Math.cos(ELEVATION) * dist
    );
    return { pos, target };
  }

  _goToHome({ animate = true, zoomOut = 1.2, dur = 1.0 } = {}) {
    if (this.mode === "empty") return;
    const view = this._computeHomeView();
    this.homeView = view;
    if (!animate || this.reducedMotion) {
      this._finishTo(view.pos, view.target);
      return;
    }
    const offset = view.pos.clone().sub(view.target).multiplyScalar(zoomOut);
    offset.y += offset.length() * 0.045;
    const fromPos = view.target.clone().add(offset);
    this.tween = {
      fromPos,
      toPos: view.pos.clone(),
      fromTarget: view.target.clone(),
      toTarget: view.target.clone(),
      start: this._now(),
      dur,
    };
    this.controls.enabled = false;
  }

  _finishTo(pos, target) {
    this.camera.position.copy(pos);
    this.controls.target.copy(target);
    this.camera.lookAt(target);
    this.tween = null;
    this.controls.enabled = true;
    this.controls.update();
  }

  _cancelTween(finish = true) {
    if (!this.tween) return;
    const tw = this.tween;
    this.tween = null;
    this.controls.enabled = true;
    if (finish) {
      this.camera.position.copy(tw.toPos);
      this.controls.target.copy(tw.toTarget);
      this.camera.lookAt(tw.toTarget);
      this.controls.update();
    }
  }

  _interruptTween() {
    if (!this.tween) return;
    this.tween = null;
    this.controls.enabled = true;
    // Re-sync OrbitControls' internal spherical state with the current camera
    // without teleporting the camera to the tween destination.
    this.camera.lookAt(this.controls.target);
    this.controls.update();
  }

  // -----------------------------------------------------------------------
  // Per-frame updates
  // -----------------------------------------------------------------------

  _now() {
    return (performance.now() - this._start) / 1000;
  }

  _updateEntities(now) {
    if (this.mode === "folder") {
      const local = now - this.modeStartTime;
      for (const e of this.entities) {
        let p;
        if (this.reducedMotion) p = 1;
        else p = clamp((local - e.delay) / INTRO_DUR, 0, 1);
        e.introT = p;
        if (p <= 0) {
          e.group.visible = false;
          continue;
        }
        e.group.visible = true;
        if (p < 1) {
          const k = easeOutCubic(p);
          e.group.position.lerpVectors(e.innerPos, e.basePos, k);
          e.group.scale.setScalar(0.12 + 0.88 * k);
        } else if (e.group.scale.x !== 1) {
          e.group.position.copy(e.basePos);
          e.group.scale.setScalar(1);
        }
        if (e.spinner) e.spinner.rotation.z = e.spinPhase + now * e.spinSpeed;
        const tw = 0.5 + 0.5 * Math.sin(now * e.pulse.speed + e.pulse.phase);
        const boost = e.key === this.selectedKey ? 0.1 : 0;
        e.parts.glow.material.opacity = Math.min(1, e.pulse.glowBase * (0.84 + 0.16 * tw) + boost);
        e.parts.flare.material.opacity = clamp(e.pulse.flareBase * (0.78 + 0.22 * tw) + boost * 0.6, 0, 1);
        if (e.parts.halo) {
          const base = e.kind === "folder" ? 0.036 : e.r > 0.6 ? 0.05 : 0.028;
          e.parts.halo.material.opacity = base * (0.86 + 0.14 * tw) + (e.key === this.selectedKey ? 0.03 : 0);
        }
      }
      if (this._centerPulse) {
        const cp = this._centerPulse;
        const tw = 0.5 + 0.5 * Math.sin(now * 1.1);
        cp.glow.material.opacity = cp.glowBase * (0.82 + 0.18 * tw);
        cp.flare.material.opacity = cp.flareBase * (0.78 + 0.22 * tw);
        cp.group.rotation.y = now * 0.16;
      }
    } else if (this.mode === "galaxy") {
      const local = now - this.modeStartTime;
      for (const s of this.systems) {
        let p;
        if (this.reducedMotion) p = 1;
        else p = clamp((local - s.delay) / INTRO_DUR, 0, 1);
        s.introT = p;
        if (p <= 0) {
          s.group.visible = false;
          continue;
        }
        s.group.visible = true;
        if (p < 1) {
          const k = easeOutCubic(p);
          s.group.position.lerpVectors(s.innerPos, s.position, k);
          s.group.scale.setScalar(0.2 + 0.8 * k);
        } else if (s.group.scale.x !== 1) {
          s.group.position.copy(s.position);
          s.group.scale.setScalar(1);
        }
        for (const o of s.orbiters) o.spinner.rotation.z = o.phase + now * o.speed;
        const tw = 0.5 + 0.5 * Math.sin(now * s.pulse.speed + s.pulse.phase);
        s.parts.glow.material.opacity = Math.min(1, s.pulse.glowBase * (0.88 + 0.12 * tw) + (this.hoveredSystemId === s.info.id ? 0.06 : 0));
        s.parts.flare.material.opacity = clamp(s.pulse.flareBase * (0.84 + 0.16 * tw) + (this.hoveredSystemId === s.info.id ? 0.08 : 0), 0, 1);
      }
    }
  }

  _updateRings(now) {
    let hovered = null;
    let selected = null;
    if (this.mode === "folder") {
      const he = this.hoverKey ? this.entityByKey.get(this.hoverKey) : null;
      const se = this.selectedKey ? this.entityByKey.get(this.selectedKey) : null;
      if (he && he.introT > 0.45) hovered = { pos: he.group.position, scale: he.r * 4.4, color: lighten(he.color, 0.35), opacity: 0.65 };
      if (se && se.introT > 0.45) selected = { pos: se.group.position, scale: se.r * 5.3, color: lighten(se.color, 0.2), opacity: 0.9 };
    } else if (this.mode === "galaxy") {
      const sys = this.hoveredSystemId ? this.systemById.get(this.hoveredSystemId) : null;
      if (sys && sys.introT > 0.45) {
        hovered = { pos: sys.group.position, scale: 13.0, color: lighten(sys.color, 0.3), opacity: 0.42 };
      }
    }

    if (hovered) {
      this.hoverRing.visible = true;
      this.hoverRing.position.copy(hovered.pos);
      const pulse = 1 + 0.025 * Math.sin(now * 3.1);
      this.hoverRing.scale.setScalar(hovered.scale * pulse);
      this.hoverRing.material.color.copy(hovered.color);
      this.hoverRing.material.opacity = hovered.opacity;
      this.hoverRing.material.rotation = now * 0.16;
    } else {
      this.hoverRing.visible = false;
    }

    if (selected) {
      this.selectRing.visible = true;
      this.selectRing.position.copy(selected.pos);
      const pulse = 1 + 0.035 * Math.sin(now * 2.6);
      this.selectRing.scale.setScalar(selected.scale * pulse);
      this.selectRing.material.color.copy(selected.color);
      this.selectRing.material.opacity = selected.opacity * (0.85 + 0.15 * Math.sin(now * 2.6));
      this.selectRing.material.rotation = now * 0.28;
    } else {
      this.selectRing.visible = false;
    }
  }

  _updateHover() {
    if (!this.rayTargets.length) return;
    const active = this.pointerActive && !this.dragging && this.controls.enabled;
    let hit = null;
    if (active) hit = this._pick();
    if (this.mode === "folder") {
      const key = hit && hit.userData.key ? hit.userData.key : null;
      if (key !== this.hoverKey) this._setHoverKey(key);
    } else if (this.mode === "galaxy") {
      const id = hit && hit.userData.systemId ? hit.userData.systemId : null;
      if (id !== this._canvasHoverId) {
        this._canvasHoverId = id;
        this._syncSystemHover();
      }
    }
  }

  _setLabelVisible(el, show) {
    const has = el.classList.contains("is-visible");
    if (show && !has) el.classList.add("is-visible");
    else if (!show && has) el.classList.remove("is-visible");
  }

  _updateLabels() {
    if (!this.width || !this.height) return;
    const W = this.width;
    const H = this.height;
    const cam = this.camera;
    const candidates = [];
    for (const e of this.entities) {
      const el = e.labelEl;
      if (e.introT < 0.42) {
        this._setLabelVisible(el, false);
        continue;
      }
      const anchor = this._tmpA.set(
        e.group.position.x,
        e.group.position.y + e.labelOffsetY * (0.6 + 0.4 * e.introT),
        e.group.position.z
      );
      const camSpace = this._tmpB.copy(anchor).applyMatrix4(cam.matrixWorldInverse);
      if (camSpace.z > -0.2) {
        this._setLabelVisible(el, false);
        continue;
      }
      anchor.project(cam);
      const sx = (anchor.x * 0.5 + 0.5) * W;
      const sy = (-anchor.y * 0.5 + 0.5) * H;
      if (sx < -120 || sx > W + 120 || sy < 20 || sy > H + 80) {
        this._setLabelVisible(el, false);
        continue;
      }
      const priority =
        e.key === this.selectedKey
          ? 10000
          : e.key === this.hoverKey
          ? 9000
          : e.kind === "folder"
          ? 4000 + e.r * 100
          : 1000 + Math.log10((e.entry.size || 0) + 1) * 90;
      const x = sx - e.labelW / 2;
      const y = sy - e.labelH;
      candidates.push({
        e,
        x,
        y,
        sx,
        priority,
        rect: [x - 6, y - 3, x + e.labelW + 6, y + e.labelH + 3],
      });
    }
    candidates.sort((a, b) => b.priority - a.priority);
    const placed = [];
    const shown = new Map();
    for (const c of candidates) {
      const force = c.e.key === this.selectedKey || c.e.key === this.hoverKey;
      const r = c.rect;
      let blocked = false;
      if (!force) {
        if (r[0] < 6 || r[2] > W - 6 || r[1] < 78 || r[3] > H - 58) blocked = true;
        else {
          for (const p of placed) {
            if (!(r[2] < p[0] || r[0] > p[2] || r[3] < p[1] || r[1] > p[3])) {
              blocked = true;
              break;
            }
          }
        }
      }
      if (!blocked) {
        shown.set(c.e.key, c);
        placed.push(r);
      }
    }
    for (const e of this.entities) {
      const el = e.labelEl;
      const c = shown.get(e.key);
      if (c) {
        el.style.transform = `translate3d(${Math.round(c.x)}px, ${Math.round(c.y)}px, 0)`;
        this._setLabelVisible(el, true);
      } else {
        this._setLabelVisible(el, false);
      }
      el.classList.toggle("is-selected", e.key === this.selectedKey);
      el.classList.toggle("is-hovered", e.key === this.hoverKey);
    }
  }

  _updateCards() {
    if (!this.width || !this.height) return;
    const W = this.width;
    const H = this.height;
    const cam = this.camera;
    for (const s of this.systems) {
      const card = s.card;
      if (!card) continue;
      if (s.introT < 0.5) {
        card.classList.add("is-hidden");
        continue;
      }
      const anchor = this._tmpA.set(
        s.group.position.x,
        s.group.position.y - 1.45,
        s.group.position.z
      );
      const camSpace = this._tmpB.copy(anchor).applyMatrix4(cam.matrixWorldInverse);
      if (camSpace.z > -0.2) {
        card.classList.add("is-hidden");
        continue;
      }
      anchor.project(cam);
      const sx = (anchor.x * 0.5 + 0.5) * W;
      const sy = (-anchor.y * 0.5 + 0.5) * H;
      if (sx < -240 || sx > W + 240 || sy < -140 || sy > H + 160) {
        card.classList.add("is-hidden");
        continue;
      }
      const x = Math.round(sx - s.cardW / 2);
      const y = Math.round(sy);
      card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      card.classList.remove("is-hidden");
    }
  }

  _tick = (nowMs) => {
    this._raf = requestAnimationFrame(this._tick);
    const now = (nowMs - this._start) / 1000;
    const elapsed = now;

    // Background motion
    if (this.sky) this.sky.material.uniforms.uTime.value = elapsed;
    if (this.bgGroup) this.bgGroup.rotation.y = elapsed * 0.0032;
    if (this.bgHeroes) {
      for (const h of this.bgHeroes) {
        h.sprite.material.opacity = h.base * (0.82 + 0.18 * Math.sin(elapsed * h.speed + h.phase));
      }
    }

    // Camera tween or controls
    if (this.tween) {
      const tw = this.tween;
      const t = clamp((now - tw.start) / tw.dur, 0, 1);
      const k = easeInOutCubic(t);
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, k);
      this.camera.lookAt(this.controls.target);
      if (t >= 1) {
        this.tween = null;
        this.controls.enabled = true;
        this.controls.update();
      }
    } else if (this.controls.enabled) {
      this.controls.update();
    }
    this.camera.updateMatrixWorld();

    this._updateEntities(now);
    this._updateRings(now);
    this._updateHover();

    if (this.mode === "folder") this._updateLabels();
    else if (this.mode === "galaxy") this._updateCards();

    this.composer.render();
  };
}
