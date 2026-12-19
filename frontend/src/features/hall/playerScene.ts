import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

/** Everything printed on the case and the disc. */
export interface DiscGame {
  title: string;
  cover?: string;
  played: string;
  rating: string;
  platform: string;
  rank: string;
  rankColor: string;
}

/** The big card on the page, in stage pixels: the 3D case takes its exact place. */
export interface CardRect {
  left: number;
  top: number;
  w: number;
  h: number;
}

export interface PlayerScene {
  layout: (width: number, height: number, card: CardRect) => void;
  /** The case opens and the disc moves into the player. Resolves false if it was interrupted. */
  insert: (game: DiscGame, onCaseShown: () => void) => Promise<boolean>;
  eject: () => Promise<boolean>;
  reset: () => void;
  setPlaying: (on: boolean) => void;
  skip: () => void;
  dispose: () => void;
}

/** One knob for the pace of the whole sequence (1 = the first mockup). */
const SLOW = 1.35;

type Draw = (x: CanvasRenderingContext2D, w: number, h: number) => void;
interface Kit {
  mat: (o: THREE.MeshPhysicalMaterialParameters) => THREE.MeshPhysicalMaterial;
  dim: <T extends THREE.MeshPhysicalMaterial>(m: T, k: number) => T;
  soft: THREE.Texture;
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
  const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o;
};

/* ---------- textures ---------- */
function tex(w: number, h: number, draw: Draw) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  draw(c.getContext("2d") as CanvasRenderingContext2D, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const images = new Map<string, Promise<HTMLImageElement | null>>();
/** Cover art for textures. A slow or blocked image never stalls the sequence: it falls back to the title. */
function art(url: string | undefined): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null);
  let hit = images.get(url);
  if (!hit) {
    hit = new Promise((done) => {
      const i = new Image(); i.crossOrigin = "anonymous";
      i.onload = () => done(i); i.onerror = () => done(null);
      // The page already holds a non-CORS copy of the same address, so ask for a separate one.
      i.src = url.startsWith("data:") ? url : url + (url.includes("?") ? "&" : "?") + "gl=1";
      setTimeout(() => done(null), 4000);
    });
    images.set(url, hit);
  }
  return hit;
}
function cover(x: CanvasRenderingContext2D, img: HTMLImageElement | null, dx: number, dy: number, dw: number, dh: number, title: string) {
  if (!img) { x.fillStyle = "#1c1c22"; x.fillRect(dx, dy, dw, dh); x.fillStyle = "#fff"; x.font = "700 54px Segoe UI"; x.textAlign = "center"; x.fillText(title, dx + dw / 2, dy + dh / 2, dw - 40); return; }
  const k = Math.max(dw / img.width, dh / img.height), sw = dw / k, sh = dh / k;
  x.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, dx, dy, dw, dh);
}

/* ---------- player (top loading, hinged lid) ---------- */
function outline(R: number, g = 1) { // round back, deeper front for the controls
  const s = new THREE.Shape(), r = R * g;
  s.moveTo(r, 0);
  s.absarc(0, 0, r, 0, Math.PI, false);
  s.bezierCurveTo(-r, -r * 0.62, -r * 0.82, -r * 1.38, 0, -r * 1.4);
  s.bezierCurveTo(r * 0.82, -r * 1.38, r * 1.2, -r * 0.72, r * 1.13, -r * 0.3);
  s.quadraticCurveTo(r * 1.1, -r * 0.05, r, 0);
  return s;
}
function slab(shape: THREE.Shape, height: number, bevel: number, material: THREE.Material, y: number) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: height - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 6, curveSegments: 96 });
  g.rotateX(-Math.PI / 2); g.translate(0, y - height + bevel, 0);
  return new THREE.Mesh(g, material);
}
const flatText = (parent: THREE.Object3D, text: string, w: number, x: number, y: number, z: number, color = "#c9ccd2") => {
  const t = tex(512, 96, (c) => { c.fillStyle = color; c.font = "600 52px Segoe UI"; c.textAlign = "center"; c.fillText(text, 256, 66, 500); });
  const m = mesh(new THREE.PlaneGeometry(w, w * 96 / 512), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }), parent, x, y, z);
  m.rotation.x = -Math.PI / 2; return m;
};
function screen() {
  const c = document.createElement("canvas"); c.width = 512; c.height = 144;
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const x = c.getContext("2d") as CanvasRenderingContext2D;
  return { map, draw(on: boolean, secs: number, now: number) {
    x.fillStyle = on ? "#9fd9b4" : "#6f7d72"; x.fillRect(0, 0, 512, 144);
    x.fillStyle = "#0e1a12"; x.font = "700 34px Consolas, monospace"; x.textAlign = "left";
    x.fillText(on ? "\u25B6 PLAYING" : "READY", 20, 46);
    x.textAlign = "right"; x.font = "700 62px Consolas, monospace";
    const m = String(Math.floor(secs / 60)).padStart(2, "0"), sec = String(Math.floor(secs % 60)).padStart(2, "0");
    x.fillText(on ? m + ":" + sec : "--:--", 492, 122);
    for (let i = 0; i < 11; i++) {
      const n = on ? 1 + Math.floor((Math.sin(now / 170 + i * 1.7) * Math.sin(now / 410 + i) + 1) * 3) : 1;
      for (let k = 0; k < n; k++) x.fillRect(20 + i * 22, 118 - k * 11, 17, 8);
    }
    map.needsUpdate = true;
  } };
}
function buildConsole(R: number, kit: Kit) {
  const { mat, dim, soft } = kit;
  const c = new THREE.Group(), th = R * 0.3;
  const body = dim(mat({ color: 0x14161a, roughness: 0.34, metalness: 0.45, clearcoat: 0.7, clearcoatRoughness: 0.25 }), 0.55);
  const gloss = dim(mat({ color: 0x07080a, roughness: 0.1, metalness: 0.3, clearcoat: 1 }), 0.65);
  const chrome = mat({ color: 0xe4e7ec, roughness: 0.14, metalness: 1 });
  const silver = mat({ color: 0xa9adb5, roughness: 0.38, metalness: 0.9 });
  const black = mat({ color: 0x020203, roughness: 0.6 });
  c.add(slab(outline(R), th * 0.62, th * 0.2, body, 0));
  c.add(slab(outline(R, 0.985), th * 0.06, 0.4, silver, -th * 0.6));
  c.add(slab(outline(R, 0.97), th * 0.34, th * 0.14, gloss, -th * 0.65));
  // disc bay and spindle
  const well = mesh(new THREE.CircleGeometry(R * 0.87, 128), dim(mat({ color: 0x090a0c, roughness: 0.45, metalness: 0.2 }), 0.3), c, 0, 0.6, 0); well.rotation.x = -Math.PI / 2;
  for (const [rr, w, m] of [[0.89, 0.022, gloss], [0.86, 0.004, silver], [0.55, 0.003, body], [0.3, 0.012, gloss]] as const) mesh(new THREE.TorusGeometry(R * rr, R * w, 12, 160), m, c, 0, 1, 0).rotation.x = -Math.PI / 2;
  mesh(new THREE.CylinderGeometry(R * 0.1, R * 0.11, R * 0.07, 64), gloss, c, 0, R * 0.035, 0);
  for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; mesh(new THREE.SphereGeometry(R * 0.016, 16, 12), silver, c, Math.cos(a) * R * 0.078, R * 0.068, Math.sin(a) * R * 0.078); }
  mesh(new THREE.SphereGeometry(R * 0.04, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), chrome, c, 0, R * 0.07, 0);
  // front control panel: one silver plate, everything inside it
  const lcd = screen(); lcd.draw(false, 0, 0);
  const PZ = R * 1.1, flat = <T extends THREE.Object3D>(o: T) => { o.rotation.x = -Math.PI / 2; return o; };
  const bezel = roundRect(new THREE.Shape(), -R * 0.4, -R * 0.13, R * 0.8, R * 0.26, R * 0.11);
  const plate = new THREE.Mesh(new THREE.ExtrudeGeometry(bezel, { depth: R * 0.01, bevelEnabled: true, bevelThickness: 1, bevelSize: 1, bevelSegments: 3 }), silver);
  flat(plate).position.set(0, 0, PZ); c.add(plate);
  const top = R * 0.012 + 2;
  flat(mesh(new THREE.PlaneGeometry(R * 0.42, R * 0.17), black, c, R * 0.1, top, PZ));
  flat(mesh(new THREE.PlaneGeometry(R * 0.39, R * 0.145), new THREE.MeshBasicMaterial({ map: lcd.map, toneMapped: false }), c, R * 0.1, top + 0.6, PZ));
  const button = (x: number, z: number, r: number) => { mesh(new THREE.CylinderGeometry(r * 1.3, r * 1.3, 2, 40), black, c, x, top - 1, z); mesh(new THREE.CylinderGeometry(r, r * 1.06, R * 0.03, 40), dim(mat({ color: 0xd9dce2, roughness: 0.32, metalness: 0.55 }), 0.8), c, x, top + R * 0.012, z); };
  button(-R * 0.29, PZ + R * 0.035, R * 0.042); button(-R * 0.17, PZ + R * 0.035, R * 0.042);
  flatText(c, "\u23EE  SKIP / SEARCH  \u23ED", R * 0.26, -R * 0.23, top + 0.5, PZ - R * 0.065, "#3a3d44");
  const power = new THREE.MeshBasicMaterial({ color: 0x3a3d44, toneMapped: false });
  mesh(new THREE.SphereGeometry(R * 0.018, 16, 12), power, c, R * 0.35, top, PZ);
  const halo = tex(64, 64, (x) => { const g = x.createRadialGradient(32, 32, 2, 32, 32, 32); g.addColorStop(0, "rgba(90,255,150,.9)"); g.addColorStop(1, "rgba(90,255,150,0)"); x.fillStyle = g; x.fillRect(0, 0, 64, 64); });
  const aura = flat(mesh(new THREE.PlaneGeometry(R * 0.12, R * 0.12), new THREE.MeshBasicMaterial({ map: halo, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), c, R * 0.35, top + 1, PZ));
  aura.visible = false;
  flatText(c, "RONINARC", R * 0.22, 0, 1.5, R * 1.28);
  // the two oval keys on the right edge
  for (const [z, a] of [[R * 0.28, -0.12], [R * 0.58, -0.42]]) {
    const k = mesh(new THREE.CapsuleGeometry(R * 0.045, R * 0.12, 8, 24), chrome, c, R * (z < R * 0.4 ? 1.01 : 0.97), -R * 0.005, z);
    k.rotation.set(Math.PI / 2, 0, a); k.scale.z = 0.45;
  }
  // hinged lid with a smoked window
  const hinge = new THREE.Group(); hinge.position.set(0, R * 0.1, -R * 0.99); c.add(hinge);
  const lid = new THREE.Group(); lid.position.z = R * 0.99; hinge.add(lid);
  const ring = new THREE.Shape(); ring.absarc(0, 0, R * 0.95, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, R * 0.64, 0, Math.PI * 2, true); ring.holes.push(hole);
  lid.add(slab(ring, R * 0.1, R * 0.04, gloss, R * 0.06));
  const glass = mat({ color: 0x1b232e, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.3, clearcoat: 1, depthWrite: false, side: THREE.DoubleSide });
  mesh(new THREE.CircleGeometry(R * 0.65, 128), glass, lid, 0, R * 0.045, 0).rotation.x = -Math.PI / 2;
  for (const [rr, w] of [[0.945, 0.014], [0.64, 0.01]]) mesh(new THREE.TorusGeometry(R * rr, R * w, 16, 160), chrome, lid, 0, rr > 0.8 ? R * 0.025 : R * 0.062, 0).rotation.x = -Math.PI / 2;
  mesh(new RoundedBoxGeometry(R * 0.3, R * 0.045, R * 0.09, 4, R * 0.02), chrome, lid, 0, R * 0.015, R * 0.95);
  for (const x of [-0.3, 0.3]) mesh(new THREE.CylinderGeometry(R * 0.045, R * 0.045, R * 0.2, 24), body, c, x * R, R * 0.05, -R * 0.99).rotation.z = Math.PI / 2;
  for (const x of [-0.3, 0.3]) mesh(new RoundedBoxGeometry(R * 0.16, R * 0.05, R * 0.22, 3, R * 0.02), gloss, lid, x * R, 0, -R * 0.93);
  flatText(lid, "RONINARC  DIGITAL", R * 0.62, 0, R * 0.064, -R * 0.79);
  const sh = mesh(new THREE.PlaneGeometry(R * 3, R * 3.2), new THREE.MeshBasicMaterial({ map: soft, transparent: true, depthWrite: false }), c, 0, -th * 1.05, R * 0.2);
  sh.rotation.x = -Math.PI / 2;
  return { group: c, R, hinge, power, aura, lcd };
}

/* ---------- disc ---------- */
async function buildDisc(g: DiscGame, r: number, kit: Kit) {
  const { mat } = kit;
  const img = await art(g.cover), disc = new THREE.Group(), t = r * 0.022, hole = r * 0.125;
  const label = tex(1024, 1024, (x) => {
    const ring = (rr: number, style: string, w: number) => { x.beginPath(); x.arc(512, 512, rr, 0, 7); x.strokeStyle = style; x.lineWidth = w; x.stroke(); };
    x.fillStyle = "#c9ccd2"; x.fillRect(0, 0, 1024, 1024);
    x.save(); x.beginPath(); x.arc(512, 512, 496, 0, Math.PI * 2); x.arc(512, 512, 176, 0, Math.PI * 2); x.clip("evenodd"); cover(x, img, 0, 0, 1024, 1024, g.title); x.restore();
    ring(504, "#d8dbe0", 16); ring(176, "#e8eaee", 5); ring(152, "#8d929b", 2); ring(106, "#eef0f3", 22); ring(84, "#9aa0a9", 3);
    const shine = x.createConicGradient(-2.4, 512, 512);
    [[0, 0], [0.07, 0.3], [0.15, 0], [0.5, 0], [0.57, 0.18], [0.65, 0], [1, 0]].forEach(([at, al]) => shine.addColorStop(at, `rgba(255,255,255,${al})`));
    x.fillStyle = shine; x.beginPath(); x.arc(512, 512, 496, 0, Math.PI * 2); x.arc(512, 512, 176, 0, Math.PI * 2); x.fill("evenodd");
    x.fillStyle = "#33363d"; x.font = "600 22px Segoe UI"; x.textAlign = "center"; x.fillText("RONINARC  •  GAME DISC", 512, 650 - 330 + 80 + 262);
  });
  const data = tex(1024, 1024, (x) => {
    const cg = x.createConicGradient(0.6, 512, 512);
    ["#c4c7ce", "#c4c7ce", "#f4a8d0", "#ffe59a", "#9df0c0", "#8fc4ff", "#c4c7ce", "#c4c7ce", "#9a9ea8", "#c4c7ce", "#ffd0a0", "#a8e8ff", "#c4a8ff", "#c4c7ce", "#c4c7ce"].forEach((c, i, a) => cg.addColorStop(i / (a.length - 1), c));
    x.fillStyle = cg; x.fillRect(0, 0, 1024, 1024);
    for (let rr = 180; rr < 500; rr += 4) { x.strokeStyle = "rgba(40,40,60,.07)"; x.beginPath(); x.arc(512, 512, rr, 0, 7); x.stroke(); }
    x.fillStyle = "#b9bcc3"; x.beginPath(); x.arc(512, 512, 175, 0, 7); x.fill();
  });
  const ringGeo = new THREE.RingGeometry(hole, r, 128, 1);
  mesh(ringGeo, new THREE.MeshBasicMaterial({ map: label, toneMapped: false }), disc, 0, 0, t / 2);
  mesh(ringGeo, mat({ map: data, roughness: 0.12, metalness: 1, iridescence: 1, iridescenceIOR: 1.8 }), disc, 0, 0, -t / 2).rotation.y = Math.PI;
  const edge = mat({ color: 0xdfe3ea, roughness: 0.1, metalness: 0.9, side: THREE.DoubleSide });
  for (const rr of [r, hole]) mesh(new THREE.CylinderGeometry(rr, rr, t, 128, 1, true), edge, disc).rotation.x = Math.PI / 2;
  return disc;
}

/* ---------- case ---------- */
function frontArt(g: DiscGame, img: HTMLImageElement | null, w: number, h: number) { // drawn to match the card on the page
  const k = 700 / w;
  return tex(700, Math.round(h * k), (x, cw, ch) => {
    x.fillStyle = g.rankColor; x.fillRect(0, 0, cw, ch);
    const p = 7 * k; cover(x, img, p, p, cw - p * 2, ch - p * 2, g.title);
    const ph = 62 * k; x.fillStyle = "rgba(10,10,12,.86)"; x.fillRect(p, ch - p - ph, cw - p * 2, ph);
    x.fillStyle = g.rankColor; x.fillRect(p, ch - p - ph, cw - p * 2, 3 * k);
    [[g.played, "PLAYED"], [g.rating, "YOUR RATING"], [g.platform, "PLATFORM"]].forEach((v, i) => {
      const cx = p + (cw - p * 2) * (i * 2 + 1) / 6; x.textAlign = "center";
      x.fillStyle = "#fff"; x.font = `700 ${18 * k}px Segoe UI`; x.fillText(v[0], cx, ch - p - ph + 29 * k);
      x.fillStyle = "#a8a8ae"; x.font = `${10 * k}px Segoe UI`; x.fillText(v[1], cx, ch - p - ph + 46 * k);
    });
    x.font = `800 ${11 * k}px Segoe UI`; x.textAlign = "left";
    const label = g.rank.toUpperCase(), bw = x.measureText(label).width + 22 * k;
    x.fillStyle = g.rankColor; x.fillRect(p + 3 * k, p + 3 * k, bw, 22 * k); x.fillStyle = "#111"; x.fillText(label, p + 14 * k, p + 18 * k);
  });
}
function roundRect<T extends THREE.Path>(s: T, x: number, y: number, w: number, h: number, r: number): T { s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y); return s; }
function rimFrame(w: number, h: number, border: number, depth: number, material: THREE.Material) {
  const s = roundRect(new THREE.Shape(), -w / 2, -h / 2, w, h, w * 0.035);
  s.holes.push(roundRect(new THREE.Path(), -w / 2 + border, -h / 2 + border, w - border * 2, h - border * 2, w * 0.02));
  return new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: 1.2, bevelSize: 1.2, bevelSegments: 3 }), material);
}
async function buildCase(g: DiscGame, w: number, h: number, kit: Kit) {
  const { mat, dim } = kit;
  const img = await art(g.cover), root = new THREE.Group(), t = w * 0.045;
  const plastic = mat({ color: 0x0d0e11, roughness: 0.24, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.18 });
  const inner = mat({ color: 0x1a1c21, roughness: 0.38, clearcoat: 0.6 });
  const printed = (map: THREE.Texture) => dim(mat({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.78, color: 0x333333, roughness: 0.25, clearcoat: 0.6, clearcoatRoughness: 0.08, toneMapped: false }), 0.18);
  // back half with the moulded disc tray
  mesh(new RoundedBoxGeometry(w, h, t, 4, t * 0.42), plastic, root, 0, 0, -t / 2);
  const lip = rimFrame(w - 6, h - 6, w * 0.03, t * 0.4, plastic); root.add(lip);
  const r = w * 0.43;
  mesh(new THREE.CircleGeometry(r * 1.04, 96), inner, root, 0, 0, 0.5);
  mesh(new THREE.TorusGeometry(r * 1.05, w * 0.009, 12, 128), plastic, root, 0, 0, 1);
  mesh(new THREE.TorusGeometry(r * 0.42, w * 0.006, 12, 96), plastic, root, 0, 0, 1);
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; const p = mesh(new RoundedBoxGeometry(r * 0.075, r * 0.045, t * 0.5, 2, 1.5), plastic, root, Math.cos(a) * r * 0.092, Math.sin(a) * r * 0.092, t * 0.3); p.rotation.z = a; }
  mesh(new THREE.CylinderGeometry(r * 0.06, r * 0.065, t * 0.55, 40), inner, root, 0, 0, t * 0.3).rotation.x = Math.PI / 2;
  // front cover, hinged on the left
  const hinge = new THREE.Group(); hinge.position.set(-w / 2, 0, t * 0.55); root.add(hinge);
  const lid = new THREE.Group(); lid.position.x = w / 2; hinge.add(lid);
  mesh(new RoundedBoxGeometry(w, h, t, 4, t * 0.42), plastic, lid, 0, 0, t / 2);
  mesh(new THREE.PlaneGeometry(w - 5, h - 5), printed(frontArt(g, img, w, h)), lid, 0, 0, t + 0.6);
  // inside the cover: the artwork, held by two booklet clips
  const insert = tex(700, Math.round(700 * h / w), (x, cw, ch) => cover(x, img, 0, 0, cw, ch, g.title));
  mesh(new THREE.PlaneGeometry(w * 0.88, h * 0.915), printed(insert), lid, 0, 0, -0.8).rotation.y = Math.PI;
  const inside = rimFrame(w - 6, h - 6, w * 0.03, t * 0.25, plastic); inside.position.z = -t * 0.25; lid.add(inside);
  for (const y of [0.22, -0.22]) mesh(new RoundedBoxGeometry(w * 0.07, h * 0.075, 4, 3, 1.8), plastic, lid, w * 0.43, y * h, -3.5);
  const disc = await buildDisc(g, r, kit); disc.position.z = t * 0.32; root.add(disc);
  return { group: root, hinge, disc, t, r };
}

function free(root: THREE.Object3D, keep: THREE.Texture) {
  root.removeFromParent();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const list = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const material of list as THREE.MeshPhysicalMaterial[]) {
      for (const t of [material.map, material.emissiveMap]) if (t && t !== keep) t.dispose();
      material.dispose();
    }
  });
}

interface Pose { p: THREE.Vector3; q: THREE.Quaternion; s: number }
interface Stand { p: THREE.Vector3; t: number; s: number }
interface Tween { t0: number; ms: number; step: (k: number) => void; curve: (k: number) => number; done: () => void }

/** The disc player under the big card. Returns null when the machine can't do WebGL. */
export function createPlayerScene(canvas: HTMLCanvasElement, reducedMotion: boolean): PlayerScene | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = env;
  scene.environmentIntensity = 0.7;
  const camera = new THREE.PerspectiveCamera(28, 1, 10, 20000);
  const key = new THREE.DirectionalLight(0xfff1e0, 1.7); key.position.set(-0.5, 1, 0.8); scene.add(key);
  const rim = new THREE.DirectionalLight(0xff5040, 1.1); rim.position.set(1, 0.25, -0.5); scene.add(rim);
  const soft = tex(256, 256, (x) => { const g = x.createRadialGradient(128, 128, 20, 128, 128, 128); g.addColorStop(0, "rgba(0,0,0,.8)"); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0, 0, 256, 256); });
  const kit: Kit = {
    mat: (o) => new THREE.MeshPhysicalMaterial(o),
    dim: (m, k) => { m.envMap = env; m.envMapIntensity = k; return m; },
    soft,
  };

  let W = 0, H = 0;
  let S = { cx: 0, cy: 0, w: 0, h: 0, low: null as unknown as Stand, off: null as unknown as Stand, high: null as unknown as Stand };
  let player: ReturnType<typeof buildConsole> | null = null;
  let kase: Awaited<ReturnType<typeof buildCase>> | null = null;
  let disc: THREE.Group | null = null;
  let playing = false, since = 0, last = 0, painted = 0;
  let run = 0; // bumped by reset(), so an interrupted sequence stops where it is
  let skipping = false;
  const tweens = new Set<Tween>();
  // Frames still to draw. An idle player is a still picture, and a running game needs the GPU more than we do.
  let dirty = 2;

  const world = (px: number, py: number) => new THREE.Vector3(px - W / 2, H / 2 - py, 0);
  const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  const tween = (ms: number, step: (k: number) => void, curve = ease) =>
    new Promise<void>((done) => {
      if (skipping || reducedMotion) { step(curve(1)); done(); return; }
      tweens.add({ t0: performance.now(), ms: ms * SLOW, step, curve, done });
    });
  const wait = (ms: number) => tween(ms, () => {});

  function place(a: Stand, b: Stand = a, k = 0) {
    const g = player!.group;
    g.position.lerpVectors(a.p, b.p, k);
    g.rotation.x = THREE.MathUtils.lerp(a.t, b.t, k);
    g.scale.setScalar(THREE.MathUtils.lerp(a.s, b.s, k));
  }
  const travel = (a: Stand, b: Stand, ms: number) => tween(ms, (k) => place(a, b, k));
  const lidPose = (k: number) => { player!.hinge.rotation.x = -1.05 * k; };

  function move(o: THREE.Object3D, to: Pose, ms: number, arc = 0) {
    const from = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.x };
    return tween(ms, (k) => {
      o.position.lerpVectors(from.p, to.p, k); o.position.z += Math.sin(k * Math.PI) * arc;
      o.quaternion.slerpQuaternions(from.q, to.q, k);
      o.scale.setScalar(THREE.MathUtils.lerp(from.s, to.s, k));
    });
  }
  function casePose(open: number) { // 0 = flat like the card, 1 = open spread
    const c = kase!;
    c.hinge.rotation.y = -Math.PI * 0.955 * open;
    c.group.position.copy(world(S.cx + (S.w / 2) * open, THREE.MathUtils.lerp(S.cy, H * 0.52, open)));
    c.group.rotation.set(-0.07 * open, -0.1 * open, 0);
  }
  const openCase = () => tween(720, (k) => casePose(k));
  const shutCase = () => tween(480, (k) => casePose(1 - k));
  const FLAT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const discScale = () => (player!.R * 0.84) / kase!.r;
  /* disc position in player space */
  const onPlayer = (y: number): Pose => ({ p: new THREE.Vector3(0, player!.R * y, 0), q: FLAT.clone(), s: discScale() });
  /* waiting spot to the right of the centred player, in player space */
  function besidePos(): Pose {
    const R = player!.R, k = S.high.s;
    const off = Math.min(2.15, (W / 2 - S.high.p.x - 20) / (R * k) - 1.02);
    return { p: new THREE.Vector3(R * off, R * 0.2, 0), q: FLAT.clone(), s: discScale() };
  }
  function beside(): Pose { // the same spot in scene space
    const g = player!.group;
    const was = { p: g.position.clone(), t: g.rotation.x, s: g.scale.x };
    place(S.high); g.updateMatrixWorld();
    const l = besidePos();
    const out = { p: g.localToWorld(l.p), q: g.quaternion.clone().multiply(l.q), s: l.s * S.high.s };
    place(was); g.updateMatrixWorld(); return out;
  }
  function seatPose() {
    const c = kase!;
    c.group.updateMatrixWorld();
    const q = c.group.quaternion.clone();
    return {
      seat: { p: c.group.localToWorld(new THREE.Vector3(0, 0, c.t * 0.32)), q, s: 1 },
      lift: { p: c.group.localToWorld(new THREE.Vector3(0, 0, c.r * 0.55)), q, s: 1.04 },
    };
  }
  function caseFade(k: number) { // 0 = solid, 1 = gone
    const c = kase!;
    casePose(0);
    c.group.scale.setScalar(1 - 0.14 * k);
    c.group.traverse((o) => {
      const material = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (!material) return;
      const see = k > 0;
      if (material.transparent !== see) { material.transparent = see; material.needsUpdate = true; }
      material.opacity = 1 - k;
    });
    c.group.visible = k < 0.99;
  }

  function clear() {
    if (disc) free(disc, soft);
    if (kase) free(kase.group, soft);
    disc = null; kase = null;
  }
  function reset() {
    dirty = 2; painted = 0;
    run++; tweens.clear(); playing = false; clear();
    if (player) { place(S.low); lidPose(0); }
  }

  /** Runs the steps in order, giving up as soon as reset() was called. */
  async function sequence(id: number, steps: (() => unknown)[]) {
    for (const step of steps) {
      await step();
      if (id !== run) return false;
    }
    return true;
  }

  renderer.setAnimationLoop((now) => {
    if (tweens.size) dirty = 2; // includes the frame on which a movement ends
    for (const a of tweens) {
      const k = Math.min(1, Math.max(0, (now - a.t0) / a.ms));
      a.step(a.curve(k));
      if (k === 1) { tweens.delete(a); a.done(); }
    }
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (tweens.size || (playing && document.hasFocus())) dirty = 2;
    if (!dirty) return;
    dirty--;
    if (player) {
      if (playing && !since) since = now;
      if (!playing) since = 0;
      player.power.color.set(playing ? 0x5dff94 : 0x3a3d44);
      player.aura.visible = playing;
      if (now - painted > 90) { player.lcd.draw(playing, playing ? (now - since) / 1000 : 0, now); painted = now; }
      if (playing && disc && !reducedMotion) disc.rotateZ(-dt * 9);
    }
    renderer.render(scene, camera);
  });

  return {
    layout(width, height, card) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      reset();
      W = width; H = height;
      renderer.setSize(W, H, false);
      camera.aspect = W / H;
      camera.position.set(0, 0, H / 2 / Math.tan(THREE.MathUtils.degToRad(14)));
      camera.updateProjectionMatrix();
      const lowTop = card.top + card.h + Math.max(110, H * 0.15);
      const R = Math.min(card.w * 0.6, (H - lowTop - 4) / 1.9);
      if (player) { free(player.group, soft); player = null; }
      if (R < 30) return; // too small to draw a player; the page still works
      const k = Math.min((H * 0.78) / (2.75 * R), (W * 0.4) / (2.3 * R));
      const cx = card.left + card.w / 2;
      S = {
        cx, cy: card.top + card.h / 2, w: card.w, h: card.h,
        low: { p: world(cx, lowTop + R * 0.7), t: 0.46, s: 1 },
        off: { p: world(cx, H + R * 2.4), t: 0.46, s: 1 },
        high: { p: world(cx, H * 0.52 + R * k * 0.11), t: 0.74, s: k },
      };
      player = buildConsole(R, kit);
      place(S.low);
      scene.add(player.group);
    },
    async insert(game, onCaseShown) {
      if (!player) return true;
      reset();
      const id = run;
      skipping = false;
      const [built] = await Promise.all([buildCase(game, S.w, S.h, kit), travel(S.low, S.off, 420)]);
      if (id !== run) { free(built.group, soft); return false; }
      kase = built;
      const d = (disc = built.disc);
      casePose(0); scene.add(built.group); onCaseShown();
      return sequence(id, [
        openCase,
        () => wait(180),
        () => { const home = seatPose(); scene.attach(d); return move(d, home.lift, 300); },
        () => move(d, beside(), 600, S.w * 0.3),
        shutCase,
        () => tween(240, (k) => caseFade(k)), // case is gone before the player arrives
        () => travel(S.off, S.high, 580),
        () => tween(360, lidPose),
        () => { player!.group.attach(d); return move(d, onPlayer(0.2), 480); }, // slides in under the lid
        () => move(d, onPlayer(0.045), 300),
        () => move(d, onPlayer(0.028), 100), // clicks onto the spindle
        () => wait(120),
        () => tween(420, (k) => lidPose(1 - k), (k) => k * k),
      ]);
    },
    async eject() {
      const d = disc;
      if (!player || !d || !kase) { reset(); return true; }
      const id = run;
      skipping = false; playing = false;
      const done = await sequence(id, [
        () => tween(360, lidPose),
        () => move(d, onPlayer(0.2), 300),
        () => move(d, besidePos(), 450),
        () => { scene.attach(d); return tween(300, (k) => lidPose(1 - k)); },
        () => travel(S.high, S.off, 450), // player leaves before the case returns
        () => tween(240, (k) => caseFade(1 - k)),
        openCase,
        () => move(d, seatPose().lift, 600, S.w * 0.3),
        () => move(d, seatPose().seat, 260),
        () => { kase!.group.attach(d); return wait(120); },
        shutCase,
        () => travel(S.off, S.low, 450),
      ]);
      if (done) reset();
      return done;
    },
    reset,
    setPlaying(on) { playing = on; dirty = 2; painted = 0; },
    skip() {
      skipping = true; dirty = 2;
      for (const a of tweens) { a.step(a.curve(1)); a.done(); }
      tweens.clear();
    },
    dispose() {
      reset();
      if (player) free(player.group, soft);
      player = null;
      renderer.setAnimationLoop(null);
      soft.dispose(); env.dispose(); renderer.dispose();
      images.clear();
      // `dispose` keeps the WebGL context alive, and a page only gets a few. Give it back once the canvas is gone
      // (not before: React's development double mount reuses the same canvas at once).
      queueMicrotask(() => {
        if (!canvas.isConnected) renderer.forceContextLoss();
      });
    },
  };
}
