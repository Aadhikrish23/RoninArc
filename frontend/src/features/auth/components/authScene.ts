import { watchPixelRatio } from "../../../shared/utils/watchPixelRatio";
/* The two pictures behind log in and sign up, painted on canvas. */

let W = 0, H = 0, O = 0, narrow = false, t = 0;
let g: CanvasRenderingContext2D;
let form: HTMLElement;

/* ================= drawing helpers ================= */
const P = (d: string) => new Path2D(d);
function fill(color: string, d: string | Path2D) { g.fillStyle = color; g.fill(typeof d === "string" ? P(d) : d); }
function line(color: string, width: number, d: string | Path2D) { g.strokeStyle = color; g.lineWidth = width; g.lineCap = "round"; g.lineJoin = "round"; g.stroke(typeof d === "string" ? P(d) : d); }
function disc(color: string, x: number, y: number, r: number) { g.fillStyle = color; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
function ridge(color: string, fn: (x: number) => number, bottom = H) {
  g.fillStyle = color; g.beginPath(); g.moveTo(-O, bottom);
  for (let x = -O; x <= W + O + 10; x += 10) g.lineTo(x, fn(x));
  g.lineTo(W + O, bottom); g.closePath(); g.fill();
}
function rand(seed: number) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }

function tuft(x: number, y: number, h: number, n: number, color: string, wind: number, r: () => number) {
  g.strokeStyle = color; g.lineCap = "round";
  for (let i = 0; i < n; i++) {
    const bx = x + (r() - .5) * h * .5, bh = h * (.45 + r() * .55), p = r() * 6.3;
    const sway = ((r() - .4) * .35 + Math.sin(t * 1.5 + p) * .06 + wind * .22) * bh;
    g.lineWidth = Math.max(1, bh * .022);
    g.beginPath(); g.moveTo(bx, y); g.quadraticCurveTo(bx + sway * .15, y - bh * .65, bx + sway, y - bh + Math.abs(sway) * .2); g.stroke();
  }
}

/* A ribbon that streams downwind from (x,y): used for the scarf and the sword cord. */
function ribbon(color: string, x: number, y: number, len: number, w0: number, w1: number, drop: number, wind: number, phase: number) {
  const top: [number, number][] = [], bot: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    const u = i / 20;
    const px = x + len * u * (.86 + wind * .14);
    const py = y + drop * u * u * (1 - wind * .8) + Math.sin(u * 7 - t * 4 + phase) * len * .075 * u * (1 + wind);
    const w = (w0 + (w1 - w0) * u) * (.75 + .25 * Math.cos(u * 9 - t * 3 + phase));
    top.push([px, py - w / 2]); bot.push([px, py + w / 2]);
  }
  g.fillStyle = color; g.beginPath();
  top.forEach(p => g.lineTo(...p));
  g.lineTo(top[20][0] - len * .05, y + (top[20][1] + bot[20][1]) / 2 - y);   // forked end
  bot.reverse().forEach(p => g.lineTo(...p));
  g.closePath(); g.fill();
}

/* ================= log in: the standing ronin, his planted sword, the arc ================= */
/* Drawn 400 units tall, feet at (0,0), facing left into the wind. */
function standingRonin(x: number, y: number, h: number, wind: number) {
  const s = h / 400, f = Math.sin(t * 2) * 3 + wind * 14, b = Math.sin(t * 1.2) * 1.2;
  g.save(); g.translate(x, y); g.scale(s, s);

  // short sword at the hip (the part behind the body)
  line("#0b0908", 11, "M14 -196 Q76 -172 140 -126");
  line("#6b5648", 2.5, "M52 -188 Q96 -166 134 -134");

  // far foot and near foot: white tabi on straw sandals
  for (const [fx, c] of [[30, "#b9ab94"], [-66, "#e6dac5"]] as const) {
    g.save(); g.translate(fx, 0);
    fill(c, "M8 -30 L36 -30 L37 -8 L-8 -8 Q-12 -17 2 -19 Z");
    fill("#a88a5c", "M-17 -8 L42 -8 Q45 0 36 1 L-12 1 Q-20 -2 -17 -8 Z");
    line("#15100e", 3, "M2 -19 L13 -8 M13 -8 L22 -25");
    g.restore();
  }

  // hakama
  fill("#211a17", `M-34 -204 C-46 -150 -66 -92 -86 -26 Q-58 -14 -22 -22 C-16 -70 -8 -108 2 -138 C10 -100 18 -62 26 -22 Q56 -14 ${86 + f * .5} -30 C68 -92 52 -158 38 -204 Z`);
  fill("#120e0c", `M2 -138 C10 -100 18 -62 26 -22 Q40 -19 50 -21 C40 -80 26 -140 14 -196 Z`);
  line("#4b3b31", 2.5, `M-20 -196 C-30 -140 -44 -90 -60 -24 M-4 -194 C-10 -140 -22 -84 -38 -23 M22 -192 C38 -130 52 -80 ${66 + f * .3} -24`);
  line("#75604f", 2.5, "M-34 -204 C-46 -150 -66 -92 -86 -26");

  // kimono body and collar
  fill("#2f2420", `M-6 -316 C-30 -306 -40 -276 -38 -248 L-34 -204 L38 -204 C44 -246 46 -290 18 -316 Z`);
  fill("#e6dac5", "M-10 -314 L2 -318 L-18 -262 L-36 -236 L-37 -250 Z");
  fill("#c9302b", "M-4 -314 L1 -317 L-24 -258 L-36 -244 L-36 -250 Z");

  // obi
  fill("#e5322d", "M-36 -216 Q0 -208 39 -216 L40 -196 Q0 -188 -35 -196 Z");
  fill("#a5211e", "M16 -213 L39 -216 L40 -196 L18 -193 Z");

  // haori, the tail lifting behind him
  fill("#40312a", `M0 -318 C26 -318 44 -300 48 -272 C54 -232 62 -196 ${84 + f} ${-146 - f * .8} Q${56 + f * .5} -140 30 -152 C28 -196 16 -242 -10 -268 C-14 -290 -10 -308 0 -318 Z`);
  line("#8b705c", 2.5, `M18 -313 C40 -302 46 -280 48 -266 C54 -232 62 -196 ${84 + f} ${-146 - f * .8}`);

  // short sword grip in front of the obi
  line("#0b0908", 13, "M-34 -207 L-76 -228");
  line("#cdb98f", 3, "M-44 -216 l-3 9 M-54 -221 l-3 9 M-64 -226 l-3 9");
  line("#b08d4a", 6, "M-30 -214 L-38 -198");

  // near arm: wide sleeve, hand resting on the grip
  fill("#4d3b32", `M4 -306 C28 -302 40 -278 40 -252 C42 -226 46 -204 ${42 + f * .35} ${-178 - f * .2} Q18 -170 6 -182 C6 -204 -4 -216 -48 -222 L-50 -238 C-26 -242 -14 -250 -12 -272 C-12 -292 -8 -302 4 -306 Z`);
  line("#8b705c", 2.5, "M4 -306 C-8 -300 -13 -288 -12 -272 C-14 -250 -26 -242 -50 -238");
  line("#2a201b", 3, "M20 -270 C14 -246 4 -230 -20 -226 M30 -238 C30 -214 26 -196 18 -180");
  fill("#c99b78", "M-48 -238 Q-64 -240 -68 -229 Q-66 -219 -56 -220 L-47 -222 Z");
  line("#8d6247", 1.6, "M-62 -232 L-52 -233 M-63 -226 L-53 -227");

  g.save(); g.translate(0, b);
  // hair tail on the wind, then neck and face under the brim
  ribbon("#0b0908", 8, -338, 62, 15, 3, 16, wind, 2);
  fill("#a87c5e", "M-8 -330 L12 -330 L12 -308 L-6 -306 Z");
  fill("#c99b78", "M-14 -352 L-27 -338 L-21 -336 L-23 -326 Q-22 -317 -12 -318 L6 -326 L8 -352 Z");
  fill("#8d6247", "M-14 -352 L8 -352 L8 -340 L-23 -342 Z");
  fill("#0b0908", "M-2 -352 L16 -352 Q22 -330 8 -318 L2 -334 Z");
  line("#15100e", 2.6, "M-20 -337 L-12 -338");
  // scarf wound round the neck
  fill("#e5322d", "M-18 -318 Q0 -304 20 -320 L22 -304 Q4 -290 -17 -300 Z");
  ribbon("#c9302b", 14, -310, 128, 17, 7, 40, wind, 0);
  ribbon("#e5322d", 14, -314, 104, 13, 5, 18, wind, 1.6);
  // straw hat
  fill("#b2925f", "M-78 -345 Q-38 -362 -6 -398 Q22 -366 66 -354 Q-4 -330 -78 -345 Z");
  fill("#8c6f47", "M-6 -398 Q22 -366 66 -354 Q34 -342 8 -340 Z");
  fill("#5e4930", "M-78 -345 Q-4 -330 66 -354 Q-2 -316 -78 -345 Z");
  line("#6d5636", 1.8, "M-6 -398 L-58 -346 M-6 -398 L-34 -341 M-6 -398 L-10 -339 M-6 -398 L16 -341 M-6 -398 L42 -349");
  line("#d9bd88", 2, "M-78 -345 Q-38 -362 -6 -398");
  g.restore();
  g.restore();
}

/* The long sword, point in the earth. Drawn 280 units tall from the soil up. */
function plantedKatana(x: number, y: number, h: number, wind: number) {
  const s = h / 280;
  g.save(); g.translate(x, y); g.scale(s, s); g.rotate(.075);
  // blade: slim and curved, dark spine, bright edge, temper line
  fill("#15100e", "M-27 4 Q-19 -92 -9 -178 L10 -178 Q2 -92 -13 1 Z");
  fill("#8f959a", "M-24 3 Q-16 -92 -7 -178 L1 -178 Q-7 -92 -19 1 Z");
  fill("#eef0ee", "M-19 1 Q-7 -92 1 -178 L8 -178 Q0 -92 -15 0 Z");
  line("#aeb4b7", 1.3, "M-17 -8 Q-11 -50 -7 -80 Q-4 -120 2 -170");
  // collar and guard
  fill("#d8ac4c", "M-11 -190 L11 -190 L12 -176 L-12 -176 Z");
  fill("#15100e", "M-30 -198 Q0 -206 30 -198 Q32 -190 24 -188 Q0 -184 -24 -188 Q-32 -190 -30 -198 Z");
  line("#d8ac4c", 2.5, "M-28 -197 Q0 -204 28 -197");
  // grip with diamond wrap
  fill("#e6dac5", "M-9 -266 L9 -266 L10 -198 L-10 -198 Z");
  g.fillStyle = "#15100e";
  for (let i = 0; i < 4; i++) {
    const yy = -266 + i * 17;
    g.fill(P(`M-10 ${yy} L0 ${yy + 5} L10 ${yy} L10 ${yy + 5} L3 ${yy + 8.5} L10 ${yy + 12} L10 ${yy + 17} L0 ${yy + 12} L-10 ${yy + 17} L-10 ${yy + 12} L-3 ${yy + 8.5} L-10 ${yy + 5} Z`));
  }
  fill("#15100e", "M-11 -278 Q0 -284 11 -278 L10 -264 L-10 -264 Z");
  g.restore();

  g.save(); g.translate(x, y); g.scale(s, s);
  fill("#0f0c0a", "M-62 6 Q-34 2 -28 -11 L-18 -5 L-8 -13 Q4 0 30 6 Z");
  line("#4a3a30", 2.5, "M-46 1 Q-33 -2 -28 -11 L-18 -5 L-8 -13 Q0 -4 12 1");
  g.restore();

  // red cord knotted under the guard, streaming
  g.save(); g.translate(x, y); g.scale(s, s);
  const kx = 14, ky = -192;
  ribbon("#c9302b", kx, ky + 3, 92, 9, 5, 78, wind, 1);
  ribbon("#e5322d", kx, ky, 118, 10, 6, 44, wind, 2.8);
  disc("#e5322d", kx, ky, 8);
  line("#e5322d", 5, "M14 -192 q-26 -14 -30 2 q6 12 28 2");
  g.restore();
}

function sceneIn(wind: number) {
  const cx = narrow ? W * .52 : Math.max(W * .685, 660);
  const R = narrow ? 128 : Math.min(H * .43, W * .245);
  const cy = narrow ? 152 : H * .47;
  const gy = narrow ? H - 30 : H * .855;
  const fh = narrow ? 188 : Math.min(H * .6, R * 1.42);

  // moon, then the arc around it
  disc("#d9c9ad", cx, cy - R * .1, R * .66);
  disc("#cfbd9f", cx + R * .24, cy - R * .34, R * .1);
  disc("#cfbd9f", cx - R * .3, cy - R * .02, R * .055);
  g.fillStyle = "#e5322d"; g.beginPath();
  g.arc(cx, cy, R, -1.12, Math.PI + 1.12);
  g.arc(cx, cy - R * .15, R * .8674, Math.PI + 1.0446, -1.0446, true);
  g.fill();

  // distant ridges
  const hy = narrow ? H - 62 : H * .8;
  ridge("#241c18", x => hy - Math.sin(x / W * 5.2 + 1.2) * H * .03 - Math.sin(x / W * 13) * H * .008);
  ridge("#1c1613", x => hy + H * .05 - Math.sin(x / W * 3.6 + 3.9) * H * .022);

  // the knoll he stands on: level where the feet and the sword are
  const half = fh * .62;
  const top = (x: number) => {
    const d = Math.max(0, Math.abs(x - cx - fh * .04) - half);
    const k = Math.min(1, d / (W * .22));
    return gy + (H * .975 - gy) * k * k * (3 - 2 * k);
  };
  const r = rand(11);
  for (let i = 0; i < 16; i++) {              // tall grass behind, kept to the sides
    const side = i % 2 ? 1 : -1, x = cx + side * (fh * .72 + r() * R * .9);
    if (!narrow && x < W * .43) continue;
    tuft(x, top(x) + 6, fh * (.2 + r() * .16), 9, i % 3 ? "#4a3b30" : "#6a5642", wind, r);
  }
  ridge("#0f0c0a", top);
  line("#4a3a30", 2, `M${cx - half} ${gy} L${cx + half} ${gy}`);

  plantedKatana(cx + fh * .46, gy + 3, fh * .76, wind);
  standingRonin(cx - fh * .09, gy + 1, fh, wind);

  for (let i = 0; i < 30; i++) {              // short grass below the feet line
    const x = r() * W;
    const under = Math.abs(x - cx) < half + 20;
    const y = top(x) + (under ? H * .075 : H * .03);
    tuft(x, y, (narrow ? 14 : H * .035) * (.6 + r()), 7, "#34291f", wind, r);
  }
  // leaves carried off
  g.fillStyle = "#c9302b";
  for (let i = 0; i < (narrow ? 5 : 9); i++) {
    const span = W * .55, x = (narrow ? W * .2 : W * .45) + ((r() * span + t * (22 + r() * 30)) % span);
    const y = H * (.12 + r() * .6) + Math.sin(t * 1.3 + i) * 14;
    g.save(); g.translate(x, y); g.rotate(t * (.6 + r()) + i);
    g.beginPath(); g.ellipse(0, 0, 5, 2.2, 0, 0, 7); g.fill(); g.restore();
  }
}

/* ================= sign up: setting out over the bridge at sunrise ================= */
/* Seen from behind, mid-stride. Drawn 400 units tall, the planted foot at (0,0). */
function walkingRonin(x: number, y: number, h: number, wind: number) {
  const s = h / 400, f = Math.sin(t * 2.2) * 4 + wind * 16, b = Math.sin(t * 2.2) * 2;
  g.save(); g.translate(x, y); g.scale(s, s);

  // shadow on the planks, cast back toward us (the sun is ahead)
  g.fillStyle = "rgba(20,12,8,.45)"; g.fill(P("M-54 16 Q0 -22 46 -10 Q104 22 92 48 Q30 80 -22 66 Q-62 44 -54 16 Z"));

  // trailing leg: heel up, sole showing
  fill("#c9bba3", "M-58 -22 L-30 -26 L-30 -2 L-54 4 Z");
  fill("#a88a5c", "M-60 -2 Q-48 -12 -26 -6 Q-20 12 -38 22 Q-60 22 -60 -2 Z");
  line("#6d5636", 2, "M-52 2 L-34 -1 M-53 8 L-33 5 M-50 14 L-35 12");
  // leading foot, planted further along
  fill("#e6dac5", "M16 -42 L40 -44 L42 -18 L16 -16 Z");
  fill("#a88a5c", "M12 -19 L46 -21 L47 -11 L13 -9 Z");

  // hakama
  fill("#1d1714", `M-38 -204 C-50 -140 -66 -80 -70 -20 Q-46 -10 -18 -24 C-12 -70 -6 -108 0 -132 C8 -100 12 -70 14 -38 Q36 -30 58 -42 C52 -100 46 -160 38 -204 Z`);
  fill("#100c0a", "M0 -132 C8 -100 12 -70 14 -38 L26 -36 C22 -90 14 -140 4 -190 Z");
  line("#4b3b31", 2.5, "M-18 -194 C-26 -130 -38 -80 -44 -17 M2 -192 L0 -134 M20 -194 C28 -140 34 -90 38 -38");
  line("#a8513c", 3, "M38 -204 C46 -160 52 -100 58 -42");

  // long sword through the sash, scabbard swinging out to the left
  line("#0b0908", 13, "M30 -212 Q-40 -178 -118 -128");
  line("#7d6350", 2.5, "M-10 -194 Q-66 -168 -112 -135");
  disc("#d8ac4c", -118, -128, 6.5);

  // its grip and guard, coming out from under the sleeve
  line("#0b0908", 15, "M30 -214 L128 -266");
  line("#e6dac5", 3, "M84 -248 l9 10 M97 -255 l9 10 M110 -262 l9 10");
  line("#d8ac4c", 8, "M70 -246 L82 -224");

  // obi and its knot
  fill("#e5322d", "M-40 -216 Q0 -206 40 -216 L39 -194 Q0 -184 -39 -194 Z");
  fill("#a5211e", "M-12 -214 L12 -214 L14 -192 L-14 -192 Z");

  // haori with the arc crest on the back
  fill("#33271f", `M-14 -318 C-46 -312 -60 -294 -64 -268 C-70 -232 -78 -206 ${-84 + f * .4} -176 L-46 -166 L-40 -232 C-42 -204 -48 -178 ${-50 + f * .5} -148 Q0 -136 ${52 + f} -152 C46 -190 42 -214 40 -232 L46 -168 L${86 + f} ${-180 - f * .4} C74 -214 70 -236 64 -268 C60 -294 46 -312 14 -318 Z`);
  fill("#261c17", `M4 -300 L40 -232 C42 -214 46 -190 ${52 + f} -152 Q28 -144 6 -143 Z`);
  line("#d9694a", 2.8, "M14 -318 C46 -312 60 -294 64 -268 C70 -236 74 -214 " + (86 + f) + " " + (-180 - f * .4));
  line("#5c483b", 2.5, "M-40 -276 C-40 -256 -40 -244 -40 -232 M40 -276 C40 -256 40 -244 40 -232 M0 -300 L0 -276");
  g.save(); g.translate(0, -246); g.scale(.17, .17);
  fill("#e6dac5", "M43.57 -90 A100 100 0 1 1 -43.57 -90 A86.74 86.74 0 1 0 43.57 -90 Z");
  fill("#e6dac5", "M-60 14 Q-24 -4 0 -34 Q24 -4 60 14 Q0 30 -60 14 Z");
  g.restore();

  // hands below the sleeves
  fill("#b48667", "M-72 -170 q-8 18 4 22 q12 0 12 -18 Z");
  fill("#b48667", `M${64 + f * .6} -172 q2 20 12 18 q11 -4 4 -22 Z`);

  g.save(); g.translate(0, b + 5);
  fill("#a87c5e", "M-11 -332 L11 -332 L12 -312 L-12 -312 Z");
  fill("#0b0908", "M-22 -346 Q0 -314 22 -346 Z");
  fill("#e6dac5", "M-21 -326 Q0 -313 21 -326 L24 -308 Q0 -295 -24 -308 Z");
  ribbon("#cbbb9f", 12, -312, 136, 17, 7, 40, wind, .5);
  ribbon("#f0e6d3", 12, -317, 112, 14, 5, 2, wind, 2.2);
  // straw hat from behind
  fill("#b2925f", "M-70 -343 Q-30 -362 0 -398 Q30 -362 70 -343 Q0 -322 -70 -343 Z");
  fill("#8c6f47", "M0 -398 Q30 -362 70 -343 Q44 -335 18 -333 Z");
  fill("#5e4930", "M-70 -343 Q0 -322 70 -343 Q0 -310 -70 -343 Z");
  line("#6d5636", 1.8, "M0 -398 L-48 -338 M0 -398 L-24 -334 M0 -398 L0 -333 M0 -398 L24 -334 M0 -398 L48 -338");
  line("#f0d9a2", 2.2, "M-70 -343 Q-30 -362 0 -398 Q30 -362 70 -343");
  g.restore();
  g.restore();
}

function sceneUp(wind: number) {
  // the picture owns everything left of the form
  const room = narrow ? W : W - (form.offsetWidth + Math.min(150, Math.max(40, W * .075))) - 16;
  const cx = narrow ? W * .5 : room * .52;
  const hz = narrow ? 168 : H * .56;                       // horizon
  const R = narrow ? 80 : Math.min(H * .3, room * .34);    // the rising sun
  const deep = H - hz;

  disc("#e5322d", cx, hz - R * .42, R);
  // bars of cloud drifting across the sun
  g.fillStyle = "#1a1512";
  [[-1.02, .05, .9], [-.78, .075, -.6], [-.5, .04, .4]].forEach(([dy, th, off], i) => {
    const x = cx + off * R + Math.sin(t * .12 + i * 2) * R * .22, y = hz - R * .42 + dy * R * .62;
    g.beginPath(); g.roundRect(x - R * .85, y, R * 1.7, R * th, R * th); g.fill();
  });
  // birds
  for (const [bx, by, s] of [[-1.22, -1.02, 1], [-.98, -1.18, .75], [-1.42, -1.24, .6]]) {
    const x = cx + bx * R + Math.sin(t * .3) * 8, y = hz + by * R, w = R * .06 * s, fl = Math.sin(t * 4 + s * 9) * w * .4;
    line("#d9c9ad", 1.8, `M${x - w} ${y - fl} Q${x - w * .4} ${y - w * .5} ${x} ${y} Q${x + w * .4} ${y - w * .5} ${x + w} ${y - fl}`);
  }
  // mountains in front of the sun's foot
  const peak = (x: number, at: number, width: number, height: number) => Math.max(0, 1 - Math.abs(x - at) / width) * height;
  ridge("#2e211c", x => hz - Math.max(peak(x, cx - R * 1.35, R * 1.5, R * .62), peak(x, cx + R * 1.5, R * 1.7, R * .5), peak(x, cx + R * 3.8, R * 2, R * .4), peak(x, cx - R * 3.4, R * 1.8, R * .34), R * .06), hz + 2);
  ridge("#231a16", x => hz - Math.max(peak(x, cx - R * 2.1, R * 1.4, R * .34), peak(x, cx + R * 2.4, R * 1.3, R * .26), peak(x, cx - R * .7, R * .8, R * .1), 3), hz + 2);

  // river, with the sun broken into strokes
  g.fillStyle = "#130f0e"; g.fillRect(-O, hz, W + 2 * O, H - hz);
  const r = rand(23);
  for (let i = 0; i < 16; i++) {
    const k = (i + 1) / 16, y = hz + 4 + k * k * deep * .8;
    const w = R * (1.7 - k * .7) * (.55 + r() * .45);
    const x = cx + Math.sin(t * 1.1 + i * 1.9) * R * .08 + (r() - .5) * R * .5;
    g.fillStyle = i % 3 ? "#9c2a23" : "#c9302b";
    g.fillRect(x - w, y, w * 2, 1.5 + k * 3.5);
  }
  for (let i = 0; i < 26; i++) {
    const k = r(), y = hz + 8 + k * deep * .9, x = -O + r() * (W + 2 * O) + Math.sin(t * .8 + i) * 8;
    if (narrow || x < room - 80) { g.fillStyle = "#2b211d"; g.fillRect(x, y, 20 + k * 60, 1.5 + k * 1.5); }
  }

  /* the bridge, in one-point perspective toward the sun */
  const near = Math.min(room * .43, H * .5);               // half width at the bottom edge
  const X = (side: number, y: number, spread = 1) => cx + side * near * spread * (y - hz) / deep;
  const Y = (z: number) => hz + deep / z;                            // z = 1 at the bottom edge
  const far = 6.5;
  type Pt = [number, number];
  const quad = (color: string, a: Pt, b2: Pt, c: Pt, d: Pt) => { g.fillStyle = color; g.beginPath(); g.moveTo(...a); g.lineTo(...b2); g.lineTo(...c); g.lineTo(...d); g.fill(); };

  let z = .86, i = 0;
  while (z < far) {
    const z2 = Math.min(far, z * 1.14), y1 = Y(z), y2 = Y(z2);
    quad(["#7a5540", "#6c4a38", "#74503c"][i++ % 3], [X(-1, y1), y1], [X(1, y1), y1], [X(1, y2), y2], [X(-1, y2), y2]);
    line("#2a1b14", Math.max(1, 3 / z), `M${X(-1, y1)} ${y1} L${X(1, y1)} ${y1}`);
    for (const side of [-.62, .62]) disc("#2a1b14", X(side, (y1 + y2) / 2), (y1 + y2) / 2, Math.max(.7, 2.6 / z));
    z = z2;
  }
  for (const side of [-1, 1]) {
    // side beam
    quad("#3d281d", [X(side, H + 40), H + 40], [X(side, Y(far)), Y(far)], [X(side, Y(far), 1.07), Y(far)], [X(side, H + 40, 1.07), H + 40]);
    // two rails
    const tall = (y: number) => (y - hz) * .46;
    const rail = (color: string, a: number, th: number) => {
      const yn = H, yf = Y(far);
      quad(color, [X(side, yn, 1.04), yn - tall(yn) * a], [X(side, yf, 1.04), yf - tall(yf) * a], [X(side, yf, 1.04), yf - tall(yf) * (a - th)], [X(side, yn, 1.04), yn - tall(yn) * (a - th)]);
    };
    rail("#55372a", .52, .09);
    rail("#8a5c42", 1, .13);
    rail("#c07a52", 1, .035);                              // the lit top edge
    // posts with onion caps
    for (const pz of [6.5, 4.4, 3, 2.05, 1.42, 1.04]) {
      const y = Y(pz), x = X(side, y, 1.04), ph = tall(y) * 1.14, pw = Math.max(2.5, 26 / pz);
      g.fillStyle = "#6e4835"; g.fillRect(x - pw / 2, y - ph, pw, ph + 2);
      g.fillStyle = "#3d281d"; g.fillRect(x + (side < 0 ? -pw / 2 : pw * .08), y - ph, pw * .42, ph + 2);
      g.fillStyle = "#22160f"; g.fillRect(x - pw * .68, y - ph, pw * 1.36, pw * .36);
      fill("#8f7440", `M${x - pw * .55} ${y - ph} C${x - pw} ${y - ph - pw * .7} ${x - pw * .15} ${y - ph - pw * .8} ${x} ${y - ph - pw * 1.35} C${x + pw * .15} ${y - ph - pw * .8} ${x + pw} ${y - ph - pw * .7} ${x + pw * .55} ${y - ph} Z`);
    }
  }

  const fh = narrow ? 165 : Math.min(H * .5, near * 1.3);
  const fy = narrow ? H - 22 : H * .885;
  walkingRonin(cx - fh * .02, fy, fh, wind);

  // reeds at the water's edge, clear of the deck
  const rr = rand(41);
  for (let k = 0; k < 14; k++) {
    const side = k % 2 ? 1 : -1, x = cx + side * (near * 1.2 + rr() * near * .9);
    if (!narrow && x > room - 20) continue;
    tuft(x, H + 6, H * (.08 + rr() * .1), 8, k % 3 ? "#3d3027" : "#5c4a39", wind, rr);
  }
}

export type Mode = "login" | "signup";

export function createAuthScene(stage: HTMLElement, cvIn: HTMLCanvasElement, cvUp: HTMLCanvasElement, formColumn: HTMLElement, first: Mode) {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let mode = first, last = 0, gust = 0, slidingUntil = 0, frameId = 0;
  form = formColumn;

  function layout() {
    const box = stage.getBoundingClientRect();
    const d = Math.min(devicePixelRatio || 1, 1.5);
    W = box.width; H = box.height; narrow = innerWidth < 900;
    O = narrow ? 0 : Math.round(W * .32); // painted past both edges so a slide never shows a seam
    for (const cv of [cvIn, cvUp]) {
      cv.style.left = -O + "px";
      cv.style.width = W + 2 * O + "px";
      cv.width = (W + 2 * O) * d; cv.height = H * d;
      cv.getContext("2d")?.setTransform(d, 0, 0, d, O * d, 0);
    }
  }

  function paint(cv: HTMLCanvasElement, scene: (wind: number) => void, wind: number) {
    const context = cv.getContext("2d");
    if (!context) return;
    g = context;
    g.fillStyle = "#1a1512"; g.fillRect(-O, 0, W + 2 * O, H);
    scene(wind);
  }

  function drawAll(onlyActive = false) {
    const wind = gust + Math.max(0, Math.sin(t * .45)) * .2;
    if (!onlyActive || mode === "login") paint(cvIn, sceneIn, wind);
    if (!onlyActive || mode === "signup") paint(cvUp, sceneUp, wind);
  }

  // 30 frames a second is plenty for cloth and grass.
  function frame(now: number) {
    frameId = requestAnimationFrame(frame);
    if (now - last < 32) return;
    const dt = Math.min(.05, (now - last) / 1000 || 0);
    last = now; t += dt;
    gust *= Math.pow(.25, dt);
    drawAll(now > slidingUntil); // both pictures only while they cross
  }

  function run() {
    cancelAnimationFrame(frameId);
    drawAll();
    if (!still.matches) frameId = requestAnimationFrame(frame);
  }

  const resized = () => { layout(); drawAll(); };
  const observer = new ResizeObserver(resized);
  observer.observe(stage);
  still.addEventListener("change", run);
  layout();
  const stopPixelWatch = watchPixelRatio(resized);
  run();

  return {
    setMode(next: Mode) {
      if (next === mode) return;
      mode = next;
      slidingUntil = performance.now() + 900;
      drawAll();
    },
    gust(amount: number) {
      gust = Math.min(1, gust + amount);
    },
    dispose() {
      stopPixelWatch();
      cancelAnimationFrame(frameId);
      observer.disconnect();
      still.removeEventListener("change", run);
    },
  };
}
