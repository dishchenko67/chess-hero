import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';

RectAreaLightUniformsLib.init();

/* ───────────── setup ───────────── */
const hero = document.getElementById('hero');
const canvas = document.getElementById('stage');
const tagEl = document.getElementById('tag');
const hintEl = document.getElementById('hint');
const sparkEl = document.getElementById('spark');
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

const ORANGE = new THREE.Color(0xff5b1f);
const S = 11;               // model scale (source pieces are ~10 cm tall)
const T = 0.0625 * S;       // tile size that matches the source board
const KNIGHT_YAW = 1.95;    // head points to screen-left, a touch toward camera
const SHIFT = 0.165;        // push the stage right so the copy has room on the left

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = REDUCED ? 1 : 0;
renderer.setClearColor(0x000000, 1);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x030303, 5.2, 12.5);

const camera = new THREE.PerspectiveCamera(27, 1, 0.1, 60);

/* ───────────── studio environment (reflections on glossy black) ───────────── */
function buildEnvironment() {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x010101);
  const panel = (w, h, hex, k, pos) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), side: THREE.DoubleSide })
    );
    m.position.set(...pos); m.lookAt(0, 0, 0); env.add(m);
  };
  panel(7, 2.2, 0xffffff, 2.6, [-1.5, 5, 3.5]);   // big softbox top-front
  panel(0.35, 6, 0xffffff, 4.0, [-5, 2, 0.5]);    // left strip -> crisp line on the neck
  panel(0.25, 5, 0xffffff, 1.6, [5, 2.5, 2.5]);   // right strip
  panel(9, 9, 0xff5b1f, 1.1, [0, -3.2, 0]);        // orange floor bounce
  panel(3, 5, 0xff6a2a, 1.2, [4, 1.2, -4]);       // faint orange back-right wash
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.02).texture;
  pm.dispose();
  return tex;
}
scene.environment = buildEnvironment();

/* ───────────── small helpers ───────────── */
function canvasTex(draw, size = 256) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
// square outline in the XZ plane whose stroke width stays constant while it grows
function frameMesh(color, opacity) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
  g.setIndex([0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7]);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  }));
  m.setFrame = (half, w) => {
    const p = g.attributes.position.array, b = half - w;
    const c = [[-half,-half],[half,-half],[half,half],[-half,half],[-b,-b],[b,-b],[b,b],[-b,b]];
    c.forEach(([x, z], i) => { p[i*3] = x; p[i*3+1] = 0; p[i*3+2] = z; });
    g.attributes.position.needsUpdate = true; g.computeBoundingSphere();
  };
  m.renderOrder = 5;
  return m;
}
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
const easeInOutCubic = (x) => (x < .5 ? 4*x*x*x : 1 - Math.pow(-2*x + 2, 3) / 2);
const lerp = (a, b, k) => a + (b - a) * k;

/* ───────────── board ───────────── */
const board = new THREE.Group(); scene.add(board);
const tileGeo = new THREE.BoxGeometry(T * 0.982, 0.08, T * 0.982); tileGeo.translate(0, -0.04, 0);
const matDark = new THREE.MeshPhysicalMaterial({
  color: 0x040404, roughness: 0.1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05,
  transparent: true, opacity: 0.72, envMapIntensity: 0.9,
});
const matLight = new THREE.MeshPhysicalMaterial({
  color: 0x2a2a2e, roughness: 0.34, metalness: 0.25, clearcoat: 0.7, clearcoatRoughness: 0.22,
  transparent: true, opacity: 0.88, envMapIntensity: 0.8,
});
const cells = { dark: [], light: [] };
for (let i = -12; i <= 12; i++) for (let j = -18; j <= 6; j++) {
  ((i + j) & 1 ? cells.dark : cells.light).push([i, j]);
}
for (const [key, mat] of [['dark', matDark], ['light', matLight]]) {
  const im = new THREE.InstancedMesh(tileGeo, mat, cells[key].length);
  const m4 = new THREE.Matrix4();
  cells[key].forEach(([i, j], n) => im.setMatrixAt(n, m4.makeTranslation(i * T, 0, j * T)));
  board.add(im);
}

// the glowing square under the knight
const glowTex = canvasTex((g, s) => {
  const r = g.createRadialGradient(s/2, s/2, s*0.05, s/2, s/2, s*0.75);
  r.addColorStop(0, '#ff9a52'); r.addColorStop(0.55, '#ff5a1c'); r.addColorStop(1, '#ff3d08');
  g.fillStyle = r; g.fillRect(0, 0, s, s);
  g.shadowColor = '#ffc08a'; g.shadowBlur = s * 0.08;
  g.strokeStyle = '#ffd9b5'; g.lineWidth = s * 0.03; g.strokeRect(s*0.025, s*0.025, s*0.95, s*0.95);
});
const glowMat = new THREE.MeshPhysicalMaterial({
  color: 0x000000, emissive: 0xffffff, emissiveMap: glowTex, emissiveIntensity: 0,
  roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05,
});
const glowTile = new THREE.Mesh(tileGeo, glowMat); glowTile.position.y = 0.002; glowTile.scale.set(1.012, 1.03, 1.012); board.add(glowTile);

// soft light spill on neighbouring squares
const spillTex = canvasTex((g, s) => {
  const r = g.createRadialGradient(s/2, s/2, 0, s/2, s/2, s/2);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, s, s);
});
const spill = new THREE.Mesh(
  new THREE.PlaneGeometry(T * 7, T * 7),
  new THREE.MeshBasicMaterial({ map: spillTex, color: ORANGE, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })
);
spill.rotation.x = -Math.PI / 2; spill.position.y = 0.003; spill.renderOrder = 4; board.add(spill);

// landing shockwaves: square frames that sweep across the board
const ripples = [0, 0.16].map((delay) => {
  const f = frameMesh(ORANGE, 0); f.position.y = 0.005; f.userData.delay = delay; board.add(f); return f;
});

// knight-move targets (shown while hovering the knight)
const L = [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]];
const dotGeo = new THREE.CircleGeometry(T * 0.045, 32); dotGeo.rotateX(-Math.PI / 2);
const movesG = new THREE.Group(); board.add(movesG);
const fillGeo = new THREE.PlaneGeometry(T * 0.84, T * 0.84); fillGeo.rotateX(-Math.PI / 2);
const moves = L.map(([i, j], n) => {
  const g = new THREE.Group(); g.position.set(i * T, 0.006, j * T);
  const f = frameMesh(ORANGE, 0); f.setFrame(T * 0.42, 0.007); g.add(f);
  const d = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  d.renderOrder = 5; g.add(d);
  const fill = new THREE.Mesh(fillGeo, new THREE.MeshBasicMaterial({ color: ORANGE, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  fill.renderOrder = 5; g.add(fill);
  g.userData = { f, d, fill, n, di: i, dj: j, ok: true, hov: 0 };
  movesG.add(g); return g;
});


// backdrop: black at the horizon, a faint lift above it, so the board melts into the dark
const sky = new THREE.Mesh(
  new THREE.PlaneGeometry(60, 22),
  new THREE.MeshBasicMaterial({ fog: false, toneMapped: false, depthWrite: false, map: canvasTex((g, s) => {
    const r = g.createLinearGradient(0, 0, 0, s);
    r.addColorStop(0, '#0d0d0e'); r.addColorStop(0.42, '#070707'); r.addColorStop(0.5, '#030303'); r.addColorStop(1, '#030303');
    g.fillStyle = r; g.fillRect(0, 0, s, s);
  }) })
);
sky.position.set(0, 0, -11); scene.add(sky);

/* ───────────── lights ───────────── */
scene.add(new THREE.HemisphereLight(0x222226, 0x0a0503, 0.4));
const key = new THREE.DirectionalLight(0xffffff, 0.55); key.position.set(-3, 5, 4); scene.add(key);
// Orange comes from area lights, so on the lacquer it reads as smooth bands of light, not hot specks.
// 1) the glowing square itself, shining up: a soft orange reflection on the base and under the jaw
const floorGlow = new THREE.RectAreaLight(0xff5b1f, 0, T * 0.96, T * 0.96);
floorGlow.position.set(0, 0.005, 0); floorGlow.lookAt(0, 1, 0); scene.add(floorGlow);
// 2) a tall thin strip behind-right: one clean orange line along the mane and the back
const rimStrip = new THREE.RectAreaLight(0xff6a2a, 0, 0.14, 2.4);
rimStrip.position.set(1.9, 1.0, -1.9); rimStrip.lookAt(0, 0.6, 0); scene.add(rimStrip);
// 3) a low warm kicker front-left: a thin warm edge on the muzzle, mirrors the reference
const kicker = new THREE.RectAreaLight(0xff7a3a, 0, 1.6, 0.18);
kicker.position.set(-1.6, 0.25, 1.1); kicker.lookAt(0, 0.7, 0); scene.add(kicker);
const cursorLight = new THREE.PointLight(0xfff3e8, 0, 7, 2); scene.add(cursorLight);
// 4) the 'spotlight sweep': a wide low strip that travels up the knight when a button is hovered
const sweep = new THREE.RectAreaLight(0xff7433, 0, 3.4, 0.1); scene.add(sweep);

/* ───────────── dust in the light ───────────── */
const DUST = 260;
const dustPos = new Float32Array(DUST * 3), dustSpd = new Float32Array(DUST);
for (let n = 0; n < DUST; n++) {
  dustPos[n*3] = (Math.random() - 0.5) * 6; dustPos[n*3+1] = Math.random() * 2.6; dustPos[n*3+2] = -3.5 + Math.random() * 5;
  dustSpd[n] = 0.02 + Math.random() * 0.05;
}
const dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dot = canvasTex((g, s) => {
  const r = g.createRadialGradient(s/2, s/2, 0, s/2, s/2, s/2);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, s, s);
}, 64);
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
  map: dot, color: 0xffb48a, size: 0.022, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
}));
scene.add(dust);

/* ───────────── pieces ───────────── */
const knight = new THREE.Group(); scene.add(knight);
const mirror = new THREE.Group(); mirror.scale.y = -1; scene.add(mirror);   // reflections under the glossy tiles
const mirrorKnight = new THREE.Group(); mirror.add(mirrorKnight);
let knightMesh = null;

const normalMap = new THREE.TextureLoader().load('assets/Knight_normal.jpg', (t) => { t.flipY = false; t.needsUpdate = true; });
normalMap.flipY = false;
const knightMat = new THREE.MeshPhysicalMaterial({
  color: 0x030303, roughness: 0.13, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.035,
  normalMap, normalScale: new THREE.Vector2(0.9, -0.9), envMapIntensity: 1.45, specularIntensity: 1,
});
const chrome = new THREE.MeshStandardMaterial({ color: 0xe8e8ec, metalness: 1, roughness: 0.16, envMapIntensity: 2.2 });

const PAWNS = [[-2, -5], [-7, -9], [4, -4], [8, -10]];
const pawns = [];
// Silver with a travelling glint: an orange band of light that runs up the pawn when the wave reaches it.
function glintMaterial() {
  const m = chrome.clone();
  const u = { uGlint: { value: 0 }, uGlintY: { value: 0 }, uGlintColor: { value: new THREE.Color(0xff6a2a) } };
  m.userData.u = u;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vGlintY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlintY = abs((modelMatrix * vec4(transformed, 1.0)).y);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlintY;\nuniform float uGlint, uGlintY;\nuniform vec3 uGlintColor;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nfloat gb = exp(-pow((vGlintY - uGlintY) / 0.07, 2.0));\ntotalEmissiveRadiance += uGlintColor * (gb * 2.2 + 0.25) * uGlint;');
  };
  return m;
}
// when the square wave from a landing reaches each pawn (matches the ripple's easing)
function scheduleWave(t) {
  for (const p of pawns) {
    const d = Math.max(Math.abs(p.i - cell.i), Math.abs(p.j - cell.j));      // squares, Chebyshev like the square ripple
    const x = (d - 0.5) / 6;
    const k = x < 1 ? 1 - Math.cbrt(1 - x) : 1 + (x - 1) * 0.5;
    p.at = t + k * 1.7;
    p.amp = Math.max(0.22, 1 - d / 11);
    const len = Math.hypot(p.i - cell.i, p.j - cell.j) || 1;
    p.ax = (p.i - cell.i) / len; p.az = (p.j - cell.j) / len;
  }
}

let ready = false;
// geometry trimmed from Khronos "A Beautiful Game" (CC-BY 4.0), stored as base64 arrays
const TYPED = { f32: Float32Array, u32: Uint32Array, u16: Uint16Array };
function geo(d) {
  const arr = (a) => { const b = Uint8Array.from(atob(a.b64), (c) => c.charCodeAt(0)); return new TYPED[a.t](b.buffer); };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr(d.position), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(arr(d.normal), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(arr(d.uv), 2));
  g.setIndex(new THREE.BufferAttribute(arr(d.index), 1));
  return g;
}
fetch('assets/pieces.json').then((r) => r.json()).then((data) => {
  const kGeo = geo(data.knight), bodyGeo = geo(data.pawnBody), topGeo = geo(data.pawnTop);
  const make = (parent) => {
    const m = new THREE.Mesh(kGeo, knightMat);
    m.scale.setScalar(S); m.rotation.y = KNIGHT_YAW; parent.add(m); return m;
  };
  make(knight); make(mirrorKnight);
  knightMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.46, 1.3, 16), new THREE.MeshBasicMaterial());
  knightMesh.position.y = 0.65; knightMesh.visible = false; knight.add(knightMesh);

  const pawn = new THREE.Group();
  pawn.add(new THREE.Mesh(bodyGeo, chrome));
  const top = new THREE.Mesh(topGeo, chrome); top.position.set(-0.03125, -0.014927, 0.03125); pawn.add(top);
  for (const [i, j] of PAWNS) {
    const mat = glintMaterial();
    const [obj, mir] = [scene, mirror].map((parent) => {
      const c = pawn.clone(true); c.scale.setScalar(S); c.position.set(i * T, 0, j * T);
      c.traverse((o) => { if (o.isMesh) o.material = mat; });
      parent.add(c); return c;
    });
    pawns.push({ obj, mir, i, j, u: mat.userData.u, at: -10, amp: 0, ax: 0, az: 0 });
  }
  ready = true;
  start();
}).catch((e) => console.error('model failed', e));

/* ───────────── post ───────────── */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.55, 0.9);
composer.addPass(bloom);
composer.addPass(new OutputPass());

/* ───────────── layout ───────────── */
let W = 1, H = 1;
function resize() {
  W = hero.clientWidth; H = hero.clientHeight;
  renderer.setSize(W, H, false); composer.setSize(W, H);
  composer.setPixelRatio(Math.min(devicePixelRatio, 2));
  camera.aspect = W / H;
  camera.setViewOffset(W, H, -W * SHIFT, 0, W, H);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

/* ───────────── pointer ───────────── */
const mouse = { x: 0, y: 0, sx: 0, sy: 0, inside: false, ndc: new THREE.Vector2() };
const ray = new THREE.Raycaster();
let hot = false, hoverMove = -1, armedUntil = 0, armedK = 0, now = 0, selected = false;
const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3();
const cell = { i: 0, j: 0 };                 // knight's square; (0,0) = e4
const RANGE = { i: [-3, 3], j: [-4, 2] };    // keeps the knight on a-h / 1-8 and in frame
const sqName = (i, j) => 'abcdefgh'[4 + i] + (4 - j);
let jump = null, landAt = 0, moved = false;
let sweepAt = -10;

function setPointer(e) {
  const r = hero.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  mouse.y = ((e.clientY - r.top) / r.height) * 2 - 1;
  mouse.inside = true;
  mouse.ndc.set(mouse.x, -mouse.y);
}
hero.addEventListener('pointermove', setPointer);
hero.addEventListener('pointerleave', () => { mouse.inside = false; mouse.x = 0; mouse.y = 0; });

function pick() {
  hoverMove = -1;
  if (!knightMesh || !mouse.inside || !introDone || jump) { hot = false; hero.classList.remove('is-hot'); return; }
  ray.setFromCamera(mouse.ndc, camera);
  hot = ray.intersectObject(knightMesh, false).length > 0;
  if (hot || selected) armedUntil = Math.max(armedUntil, now + 3);
  // a target square counts as long as the markers are still on screen
  if (!hot && (now < armedUntil || armedK > 0.05) && ray.ray.intersectPlane(floor, hit)) {
    const di = Math.round(hit.x / T) - cell.i, dj = Math.round(hit.z / T) - cell.j;
    hoverMove = moves.findIndex((m) => m.userData.ok && m.userData.di === di && m.userData.dj === dj);
    if (hoverMove >= 0) armedUntil = Math.max(armedUntil, now + 1.5);
  }
  hero.classList.toggle('is-hot', hot || hoverMove >= 0);
}
function refreshMoves() {
  for (const m of moves) {
    const i = cell.i + m.userData.di, j = cell.j + m.userData.dj;
    m.userData.ok = i >= RANGE.i[0] && i <= RANGE.i[1] && j >= RANGE.j[0] && j <= RANGE.j[1];
    m.visible = m.userData.ok;
  }
  movesG.position.set(cell.i * T, 0, cell.j * T);
}
refreshMoves();
hero.addEventListener('click', (e) => {
  if (jump || e.target.closest('a')) return;
  setPointer(e); pick();                     // judge the click where it happened, not where the last frame saw the cursor
  if (hoverMove < 0) {                       // click the knight = keep its moves shown; click elsewhere = let go
    selected = hot;
    if (!hot) armedUntil = Math.min(armedUntil, now + 0.3);
    return;
  }
  selected = false;
  const m = moves[hoverMove].userData;
  const from = new THREE.Vector3(cell.i * T, 0, cell.j * T);
  cell.i += m.di; cell.j += m.dj;
  jump = { from, to: new THREE.Vector3(cell.i * T, 0, cell.j * T), t0: now, dur: 0.85, dx: Math.sign(m.di) };
  armedUntil = 0; hoverMove = -1;
  hero.classList.add('is-moving');
  if (!moved) { moved = true; hero.classList.add('moved'); }
});
document.querySelectorAll('.pill').forEach((el) => el.addEventListener('pointerenter', () => {
  if (introDone && now - sweepAt > 1.2) sweepAt = now;
}));

/* ───────────── timeline ───────────── */
const CAM_START = new THREE.Vector3(1.4, 2.7, 7.4), CAM_END = new THREE.Vector3(0.15, 0.92, 4.35);
const LOOK_START = new THREE.Vector3(0, 0.15, 0), LOOK_END = new THREE.Vector3(0, 0.5, 0);
const DROP_FROM = 2.8, DROP_AT = 0.55, DROP_DUR = 0.78, LAND = DROP_AT + DROP_DUR;
let t0 = 0, introDone = REDUCED, shownText = false;

function start() {
  t0 = performance.now() / 1000 - (REDUCED ? 6 : 0);
  if (!REDUCED) scheduleWave(LAND);
  hero.classList.add('is-ready');
  requestAnimationFrame(frame);
}

const camPos = new THREE.Vector3(), look = new THREE.Vector3(), tmp = new THREE.Vector3();
const follow = new THREE.Vector3(), kxz = new THREE.Vector3(), glowXZ = new THREE.Vector3();
let hotK = 0, lightK = 0;
landAt = LAND;

function frame() {
  requestAnimationFrame(frame);
  if (!ready) return;
  const t = performance.now() / 1000 - t0;
  now = t;

  // smoothed pointer
  mouse.sx = lerp(mouse.sx, mouse.x, 0.045);
  mouse.sy = lerp(mouse.sy, mouse.y, 0.045);
  pick();
  hotK = lerp(hotK, hot ? 1 : 0, 0.08);
  armedK = lerp(armedK, t < armedUntil && !jump ? 1 : 0, t < armedUntil ? 0.1 : 0.06);

  // knight travel (click on a move square): eased arc, glow light rides along
  let jp = 0;
  if (jump) {
    jp = clamp01((t - jump.t0) / jump.dur);
    kxz.lerpVectors(jump.from, jump.to, easeInOutCubic(jp));
    if (jp >= 1) {
      jump = null; landAt = t; jp = 0; scheduleWave(t);
      glowTile.position.set(cell.i * T, 0.002, cell.j * T);
      refreshMoves();
      tagEl.querySelector('span').textContent = 'N · ' + sqName(cell.i, cell.j);
      hero.classList.remove('is-moving');
    }
  } else kxz.set(cell.i * T, 0, cell.j * T);
  follow.lerp(kxz, 0.045);
  lightK = lerp(lightK, mouse.inside && introDone ? 1 : 0, 0.04);

  // exposure fade-in + camera dolly
  renderer.toneMappingExposure = lerp(0, 1.02, easeOutCubic(clamp01(t / 1.5)));
  const cp = easeInOutCubic(clamp01(t / 2.9));
  camPos.lerpVectors(CAM_START, CAM_END, cp);
  look.lerpVectors(LOOK_START, LOOK_END, cp);
  camPos.x += mouse.sx * 0.5; camPos.y += -mouse.sy * 0.22; camPos.z += Math.abs(mouse.sx) * -0.08;
  camPos.add(follow); look.add(follow);
  sky.position.set(follow.x, 0, follow.z - 11);
  // landing shake
  const since = t - landAt;
  if (since > 0 && since < 0.35) {
    const a = 0.018 * (1 - since / 0.35);
    camPos.x += Math.sin(since * 90) * a; camPos.y += Math.cos(since * 70) * a;
  }
  camera.position.copy(camPos); camera.lookAt(look);

  // knight drop → tiny settle → follow the cursor
  const dp = clamp01((t - DROP_AT) / DROP_DUR);
  let y = DROP_FROM * (1 - dp * dp);
  if (since > 0) y = Math.abs(Math.sin(since * 18)) * 0.03 * Math.exp(-since * 9);
  if (jump) y = Math.sin(Math.PI * easeInOutCubic(jp)) * 0.95;
  knight.position.set(kxz.x, y, kxz.z);
  const spin = (1 - easeOutCubic(clamp01((t - DROP_AT) / 1.5))) * 1.4;
  knight.rotation.y = lerp(knight.rotation.y, spin + mouse.sx * 0.22 + hotK * -0.08, since > 0 ? 0.08 : 1);
  const lean = jump ? -jump.dx * 0.16 * Math.sin(Math.PI * jp) : 0;   // banks into the jump
  knight.rotation.z = lerp(knight.rotation.z, -mouse.sx * 0.02 + lean, 0.12);
  mirrorKnight.position.copy(knight.position); mirrorKnight.rotation.copy(knight.rotation);

  // square glow: anticipation, flash on impact, then breathing
  let glow;
  const sw = (t - sweepAt) / 1.15, swK = sw > 0 && sw < 1 ? Math.sin(Math.PI * sw) : 0;
  if (t < LAND) glow = 0.15 + 1.6 * Math.pow(dp, 3);
  else glow = 1.25 + 4.5 * Math.exp(-since * 3.2) + Math.sin(t * 1.7) * 0.15;
  glow += hotK * 0.8 + armedK * 0.3 + swK * 0.6;
  const air = jump ? Math.sin(Math.PI * jp) : 0;
  glowMat.emissiveIntensity = glow * 2.1 * (jump ? Math.pow(1 - clamp01(jp * 1.6), 2) : 1);
  // the orange pool slides along under the knight, then settles into the new square
  if (jump) glowXZ.copy(kxz); else glowXZ.lerp(kxz, 0.2);
  spill.position.set(glowXZ.x, 0.003, glowXZ.z);
  floorGlow.position.set(glowXZ.x, 0.005, glowXZ.z);
  floorGlow.intensity = glow * 3.2 * (1 - air * 0.55);
  spill.material.opacity = Math.min(0.6, 0.06 + glow * 0.1) * (1 - air * 0.4);
  rimStrip.position.set(kxz.x + 1.9, 1.0, kxz.z - 1.9); rimStrip.lookAt(kxz.x, 0.6 + y, kxz.z);
  kicker.position.set(kxz.x - 1.6, 0.25, kxz.z + 1.1); kicker.lookAt(kxz.x, 0.7 + y, kxz.z);
  // button hover: a strip of orange light travels from the base up to the ears
  if (swK > 0) {
    const sy = lerp(-0.05, 1.45, easeInOutCubic(sw));
    sweep.position.set(kxz.x + 0.25, sy, kxz.z + 1.5); sweep.lookAt(kxz.x, sy * 0.85 + 0.1, kxz.z);
  }
  sweep.intensity = swK * 34;
  // the rim strip slowly 'breathes' and swells on hover; it fades in after the landing
  const rimIn = easeOutCubic(clamp01((t - LAND - 0.1) / 1.4));
  rimStrip.intensity = rimIn * (4 + Math.sin(t * 0.9) * 0.7 + hotK * 3.5 + swK * 3);
  kicker.intensity = rimIn * (0.9 + hotK * 1.1);

  // shockwaves
  for (const r of ripples) {
    const p = (since - r.userData.delay) / 1.7;
    r.position.x = glowTile.position.x; r.position.z = glowTile.position.z;
    if (p > 0 && p < 1 && !REDUCED && !jump) {
      r.setFrame(T * 0.5 + easeOutCubic(p) * T * 6, 0.014 + 0.02 * (1 - p));
      r.material.opacity = 0.95 * Math.pow(1 - p, 2);
    } else r.material.opacity = 0;
  }

  // text appears as the piece lands
  if (!shownText && t > LAND + 0.05) { shownText = true; hero.classList.add('is-in'); setTimeout(() => sparkEl.classList.add('twinkle'), 1800); }
  if (!introDone && t > 2.9) introDone = true;

  // hover: knight's possible moves
  moves.forEach((m, n) => {
    const u = m.userData;
    const target = clamp01(armedK * 1.8 - u.n * 0.09);
    u.hov = lerp(u.hov, n === hoverMove ? 1 : 0, 0.18);
    const pulse = 0.75 + 0.25 * Math.sin(t * 4 - u.n * 0.6);
    u.f.material.opacity = target * (0.6 * pulse + u.hov * 0.4);
    u.d.material.opacity = target * 0.75 * (1 - u.hov);
    u.fill.material.opacity = target * u.hov * 0.22;
    m.scale.setScalar((0.7 + 0.3 * easeOutCubic(target)) * (1 + u.hov * 0.04));
  });

  // pawns: a small hop, a rock away from the impact that settles, and a glint running up the silver
  for (const p of pawns) {
    const s2 = t - p.at;
    let hop = 0, rock = 0, glint = 0, gy = 0;
    if (s2 > 0 && s2 < 1.6) {
      hop = s2 < 0.16 ? Math.sin(Math.PI * s2 / 0.16) * 0.028 * p.amp : 0;
      rock = Math.sin(s2 * 21) * Math.exp(-s2 * 4.2) * 0.085 * p.amp;
      gy = lerp(-0.05, 1.0, easeOutCubic(clamp01(s2 / 0.75)));
      glint = p.amp * Math.max(0, 1 - s2 / 0.9);
    }
    for (const o of [p.obj, p.mir]) {
      o.position.y = hop;
      o.rotation.x = p.az * rock; o.rotation.z = -p.ax * rock;
    }
    p.u.uGlint.value = glint; p.u.uGlintY.value = gy;
  }

  // light that follows the cursor = moving highlights on the lacquer
  cursorLight.position.set(follow.x + mouse.sx * 2.6, 1.0 - mouse.sy * 0.9, follow.z + 1.7);
  cursorLight.intensity = lightK * 7;

  // dust
  const dp3 = dustGeo.attributes.position.array;
  for (let n = 0; n < DUST; n++) {
    dp3[n*3+1] += dustSpd[n] * 0.016;
    dp3[n*3] += Math.sin(t * 0.3 + n) * 0.0006;
    if (dp3[n*3+1] > 2.6) dp3[n*3+1] = 0;
  }
  dustGeo.attributes.position.needsUpdate = true;
  dust.material.opacity = 0.55 * clamp01((t - 1.2) / 1.5);

  // DOM pinned to 3D points
  const gx = glowTile.position.x, gz = glowTile.position.z;
  pin(tagEl, tmp.set(gx + T * 0.5, 0, gz + T * 0.5), 6, -6);
  pin(hintEl, tmp.set(gx + T * 0.5, 0, gz + T * 0.5), 60, 14);
  if (!moved) hintEl.textContent = armedK > 0.5 ? 'Click a glowing square' : 'Hover the knight';
  pin(sparkEl, tmp.set(follow.x - 0.95, 1.25, follow.z - 0.4), -15, -15);

  composer.render();
}

function pin(el, v, dx, dy) {
  v.project(camera);
  el.style.left = ((v.x + 1) / 2 * W + dx).toFixed(1) + 'px';
  el.style.top = ((1 - v.y) / 2 * H + dy).toFixed(1) + 'px';
}
