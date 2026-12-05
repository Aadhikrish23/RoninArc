import * as THREE from "three";

import type { Game } from "../library/types/library";
import { coverImage } from "../../shared/utils/placeholderImage";

/** What the scene needs to know about a game: nothing more, so it stays easy to test and to swap. */
export type HallGame = Pick<Game, "_id" | "title" | "imageURL" | "progressStatus"> & { hue: number };

export interface HallSceneOptions {
  host: HTMLElement;
  dark: boolean;
  reducedMotion: boolean;
  onPick: (id: string) => void;
  onHover: (id: string | null, x: number, y: number) => void;
}

export interface HallScene {
  setHero: (game: HallGame | null) => void;
  setBacklog: (games: HallGame[]) => void;
  setDark: (dark: boolean) => void;
  dispose: () => void;
}

/** A stable hue from the title, so a game without art still gets its own colour. */
export function hueOf(title: string): number {
  let h = 0;
  for (let i = 0; i < title.length; i++) h = (h * 31 + title.charCodeAt(i)) % 360;
  return h;
}

const CASE_W = 1;
const CASE_H = 1.4;
const CASE_D = 0.16;
const TEX_W = 320;
const TEX_H = 448;

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d") as CanvasRenderingContext2D];
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > max && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  void ctx;
  return lines.slice(0, 3);
}

/** Front art: the game's own image cover-fitted to the case, with its title on a flat band; a monogram when there is none. */
function drawCover(ctx: CanvasRenderingContext2D, game: HallGame, img: HTMLImageElement | null) {
  ctx.fillStyle = `hsl(${game.hue} 34% 25%)`;
  ctx.fillRect(0, 0, TEX_W, TEX_H);
  if (img && img.width > 0) {
    const s = Math.max(TEX_W / img.width, TEX_H / img.height);
    const w = img.width * s;
    const h = img.height * s;
    ctx.drawImage(img, (TEX_W - w) / 2, (TEX_H - h) / 2, w, h);
  } else {
    ctx.fillStyle = `hsl(${game.hue} 34% 32%)`;
    ctx.font = "800 360px system-ui, Arial Black, sans-serif";
    ctx.fillText(game.title.charAt(0).toUpperCase(), -24, 350);
  }
  const lines = wrap(ctx, game.title, 14);
  const bandH = 26 + lines.length * 36;
  ctx.fillStyle = "rgba(10,10,12,.78)";
  ctx.fillRect(0, TEX_H - bandH, TEX_W, bandH);
  ctx.fillStyle = "#fff";
  ctx.font = "700 30px system-ui, Arial, sans-serif";
  lines.forEach((t, i) => ctx.fillText(t, 20, TEX_H - bandH + 44 + i * 36));
  ctx.strokeStyle = "rgba(255,255,255,.16)";
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, TEX_W - 20, TEX_H - 20);
}

function spineTexture(game: HallGame): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(96, TEX_H);
  ctx.fillStyle = `hsl(${game.hue} 30% 18%)`;
  ctx.fillRect(0, 0, 96, TEX_H);
  ctx.translate(48, TEX_H / 2);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = "#fff";
  ctx.font = "700 30px system-ui, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(game.title.slice(0, 22), 0, 0);
  return new THREE.CanvasTexture(c);
}

function backTexture(game: HallGame): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(TEX_W, TEX_H);
  ctx.fillStyle = `hsl(${game.hue} 28% 15%)`;
  ctx.fillRect(0, 0, TEX_W, TEX_H);
  ctx.fillStyle = "rgba(255,255,255,.55)";
  ctx.font = "700 28px system-ui, Arial, sans-serif";
  ctx.fillText(game.title.slice(0, 18), 24, 58);
  ctx.fillStyle = "rgba(255,255,255,.16)";
  for (let i = 0; i < 9; i++) ctx.fillRect(24, 94 + i * 26, i % 3 === 2 ? 150 : TEX_W - 48, 9);
  return new THREE.CanvasTexture(c);
}

interface CaseObj extends THREE.Group {
  userData: { id: string; base: number; angle?: number; textures: THREE.Texture[]; cancelled?: boolean };
}

export function createHallScene(opts: HallSceneOptions): HallScene | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  } catch {
    return null;
  }
  const { host, reducedMotion } = opts;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none";
  host.appendChild(renderer.domElement);

  const bgOf = (dark: boolean) => (dark ? 0x0e0e10 : 0xe4e1d9);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(bgOf(opts.dark));
  scene.fog = new THREE.Fog(bgOf(opts.dark), 12, 30);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  const camPos = new THREE.Vector3(0, 2, 7.6);
  const camLook = new THREE.Vector3(0, 1.2, 0);
  scene.add(new THREE.HemisphereLight(0xc8ccd6, 0x2a2a2e, 1.0));
  const spot = new THREE.SpotLight(0xfff0dc, 2.6, 0, 0.6, 0.7, 1);
  spot.position.set(2, 9, 4);
  spot.target.position.set(0, 1, 0);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0004;
  scene.add(spot, spot.target);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 40), new THREE.MeshStandardMaterial({ color: opts.dark ? 0x171719 : 0xcfcbc1, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  // Light mode: a pale floor that glows a little on its own, so it isn't dimmed to grey by lighting tuned for the dark room.
  const paintFloor = (dark: boolean) => {
    const m = floor.material as THREE.MeshStandardMaterial;
    m.color.set(dark ? 0x171719 : 0xe9e5dc);
    m.emissive.set(dark ? 0x000000 : 0xd8d4ca);
    m.emissiveIntensity = dark ? 0 : 0.7;
  };
  paintFloor(opts.dark);

  const turntable = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.55, 0.12, 72), new THREE.MeshStandardMaterial({ color: 0x3a3a40, metalness: 0.15, roughness: 0.5 }));
  turntable.position.y = 0.06;
  turntable.castShadow = turntable.receiveShadow = true;
  scene.add(turntable);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.02, 8, 120, Math.PI * 1.55), new THREE.MeshBasicMaterial({ color: 0xe5322d }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.04;
  scene.add(ring);

  const edge = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.5 });
  const owned: THREE.Material[] = [edge];
  const geo = new THREE.BoxGeometry(CASE_W, CASE_H, CASE_D);
  const loader = new THREE.ImageLoader();
  loader.setCrossOrigin("anonymous");

  function makeCase(game: HallGame): CaseObj {
    const [fc, fctx] = makeCanvas(TEX_W, TEX_H);
    drawCover(fctx, game, null);
    const front = new THREE.CanvasTexture(fc);
    front.anisotropy = 8;
    const spine = spineTexture(game);
    const back = backTexture(game);
    const mats = [
      edge,
      new THREE.MeshStandardMaterial({ map: spine, roughness: 0.5 }),
      edge,
      edge,
      new THREE.MeshStandardMaterial({ map: front, roughness: 0.42, metalness: 0.05 }),
      new THREE.MeshStandardMaterial({ map: back, roughness: 0.5 }),
    ];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.castShadow = mesh.receiveShadow = true;
    const grp = new THREE.Group() as CaseObj;
    grp.add(mesh);
    grp.userData = { id: game._id, base: 0, textures: [front, spine, back] };
    // Real art arrives later; the generated cover stays until (and unless) it does.
    const src = coverImage(game.imageURL);
    if (src) {
      loader.load(
        src,
        (img) => {
          if (grp.userData.cancelled) return;
          drawCover(fctx, game, img);
          front.needsUpdate = true;
        },
        undefined,
        () => undefined,
      );
    }
    return grp;
  }

  function disposeCase(c: CaseObj) {
    c.userData.cancelled = true;
    c.userData.textures.forEach((t) => t.dispose());
    const mats = (c.children[0] as THREE.Mesh).material;
    if (Array.isArray(mats)) mats.forEach((m) => m !== edge && m.dispose());
    scene.remove(c);
  }

  let hero: CaseObj | null = null;
  let backlog: CaseObj[] = [];
  const HERO_Y = 0.12 + 0.7 * 1.45;

  const api: HallScene = {
    setHero(game) {
      if (hero) disposeCase(hero);
      hero = null;
      if (!game) return;
      hero = makeCase(game);
      hero.scale.setScalar(1.45);
      hero.position.set(0, HERO_Y, 0);
      scene.add(hero);
    },
    setBacklog(games) {
      backlog.forEach(disposeCase);
      const shown = games.slice(0, 7);
      backlog = shown.map((g, k) => {
        // Fanned out either side of the turntable, never straight behind the case on it.
        const side = k % 2 === 0 ? -1 : 1;
        const a = (side * (20 + Math.floor(k / 2) * 24) * Math.PI) / 180;
        const c = makeCase(g);
        c.scale.setScalar(0.9);
        c.userData.base = 0.63;
        c.position.set(Math.sin(a) * 5, 0.63, -Math.cos(a) * 5 + 0.4);
        c.lookAt(0, 0.63, 0);
        scene.add(c);
        return c;
      });
    },
    setDark(dark) {
      (scene.background as THREE.Color).set(bgOf(dark));
      (scene.fog as THREE.Fog).color.set(bgOf(dark));
      paintFloor(dark);
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("click", click);
      if (hero) disposeCase(hero);
      backlog.forEach(disposeCase);
      geo.dispose();
      owned.forEach((m) => m.dispose());
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      turntable.geometry.dispose();
      (turntable.material as THREE.Material).dispose();
      ring.geometry.dispose();
      (ring.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };

  // Interaction: drag spins the hero; backlog cases are clickable.
  const el = renderer.domElement;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let spin = 0;
  let spinV = 0;
  let dragging = false;
  let lastX = 0;
  let moved = 0;
  let px = 0;
  let py = 0;
  let overId: string | null = null;
  const caseAt = (): CaseObj | null => {
    ray.setFromCamera(ndc, camera);
    for (const c of backlog) {
      if (ray.intersectObject(c, true).length) return c;
    }
    return null;
  };
  const down = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    moved = 0;
    el.setPointerCapture(e.pointerId);
  };
  const up = () => {
    dragging = false;
  };
  const move = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    px = ((e.clientX - r.left) / r.width) * 2 - 1;
    py = ((e.clientY - r.top) / r.height) * 2 - 1;
    ndc.set(px, -py);
    if (dragging) {
      const d = e.clientX - lastX;
      lastX = e.clientX;
      moved += Math.abs(d);
      spinV = d * 0.012;
    }
    const c = caseAt();
    const id = c?.userData.id ?? null;
    el.style.cursor = id ? "pointer" : dragging ? "grabbing" : "grab";
    if (id !== overId) {
      overId = id;
      opts.onHover(id, e.clientX, e.clientY);
    }
  };
  const leave = () => {
    if (overId) opts.onHover(null, 0, 0);
    overId = null;
  };
  const click = () => {
    if (moved > 5) return;
    const c = caseAt();
    if (c) opts.onPick(c.userData.id);
  };
  el.addEventListener("pointerdown", down);
  window.addEventListener("pointerup", up);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerleave", leave);
  el.addEventListener("click", click);

  const resize = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // A narrow window keeps the whole turntable in view instead of cropping it.
    camera.fov = w / h < 1.4 ? 54 : 40;
    // Lift the scene so the title block under it never lies on the case (more on narrow windows).
    camera.setViewOffset(w, h, 0, h * (w / h < 1.4 ? 0.3 : 0.05), w, h);
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  const t0 = performance.now();
  let raf = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    if (document.hidden) return;
    const t = (performance.now() - t0) / 1000;
    if (!reducedMotion) {
      spin += spinV + (dragging ? 0 : 0.004);
      spinV *= 0.93;
      ring.rotation.z = t * 0.25;
    } else {
      spin += spinV;
      spinV *= 0.8;
    }
    if (hero) {
      hero.rotation.y = spin + (reducedMotion ? 0 : Math.sin(t * 0.4) * 0.25);
      hero.position.y = HERO_Y + (reducedMotion ? 0 : Math.sin(t * 1.1) * 0.03);
    }
    backlog.forEach((c, i) => {
      c.position.y = c.userData.base + (reducedMotion ? 0 : Math.sin(t * 0.8 + i) * 0.04);
    });
    camPos.lerp(new THREE.Vector3(px * 0.8, 2 + -py * 0.3, 7.6), 0.05);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    renderer.render(scene, camera);
  };
  loop();
  return api;
}

/** The game case (cover, spine, back) on its own, for scenes other than the turntable. */
export function createCaseKit() {
  const edge = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.5 });
  const geo = new THREE.BoxGeometry(CASE_W, CASE_H, CASE_D);
  const loader = new THREE.ImageLoader();
  loader.setCrossOrigin("anonymous");

  function makeCase(game: HallGame): CaseObj {
    const [fc, fctx] = makeCanvas(TEX_W, TEX_H);
    drawCover(fctx, game, null);
    const front = new THREE.CanvasTexture(fc);
    front.anisotropy = 8;
    const spine = spineTexture(game);
    const back = backTexture(game);
    const mats = [
      edge,
      new THREE.MeshStandardMaterial({ map: spine, roughness: 0.5 }),
      edge,
      edge,
      new THREE.MeshStandardMaterial({ map: front, roughness: 0.42, metalness: 0.05 }),
      new THREE.MeshStandardMaterial({ map: back, roughness: 0.5 }),
    ];
    const mesh = new THREE.Mesh(geo, mats);
    mesh.castShadow = mesh.receiveShadow = true;
    const grp = new THREE.Group() as CaseObj;
    grp.add(mesh);
    grp.userData = { id: game._id, base: 0, textures: [front, spine, back] };
    const src = coverImage(game.imageURL);
    if (src) {
      loader.load(
        src,
        (img) => {
          if (grp.userData.cancelled) return;
          drawCover(fctx, game, img);
          front.needsUpdate = true;
        },
        undefined,
        () => undefined,
      );
    }
    return grp;
  }

  function disposeCase(c: CaseObj, scene: THREE.Scene) {
    c.userData.cancelled = true;
    c.userData.textures.forEach((t) => t.dispose());
    const mats = (c.children[0] as THREE.Mesh).material;
    if (Array.isArray(mats)) mats.forEach((m) => m !== edge && m.dispose());
    scene.remove(c);
  }

  return { makeCase, disposeCase, dispose: () => { geo.dispose(); edge.dispose(); } };
}

export type { CaseObj };

/** Shared renderer + room (floor, soft key light) for the shelf and tower stages. */
export function createStage(host: HTMLElement, fov = 40) {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:pan-y";
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0e0e10);
  scene.fog = new THREE.Fog(0x0e0e10, 18, 40);
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 100);
  scene.add(new THREE.HemisphereLight(0xe4e6ee, 0x3a3a40, 2.4));
  const spot = new THREE.SpotLight(0xfff0dc, 9, 0, 1.1, 0.6, 1);
  spot.position.set(0, 10, 4);
  spot.target.position.set(0, 1, -4);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.bias = -0.0004;
  scene.add(spot, spot.target);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 50), new THREE.MeshStandardMaterial({ color: 0x171719, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const size = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    return { w, h };
  };
  const ro = new ResizeObserver(size);
  ro.observe(host);
  size();
  return {
    renderer,
    scene,
    camera,
    dispose() {
      ro.disconnect();
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
