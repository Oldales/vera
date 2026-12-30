// Default LumiSpiralHop.swift, every 20 ms from 150 to 1250.
// Columns: width, height, clearance, drop, face offset, bend, wick offset, flick.
const hop = [
  [1, 1, 0, 0, 0, 0, 0, 0],
  [1.0003, 0.9994, 0, 0, -0.0201, -0.0189, -0.0169, 0],
  [1.0064, 0.9869, 0, 0, -0.3327, -0.1029, -0.2946, 0],
  [1.0167, 0.9657, 0, 0, -0.5912, 0.2335, -0.5788, 0],
  [1.0264, 0.9455, 0, 0, -0.4528, 0.8598, -0.5599, 0],
  [1.031, 0.9359, 0, 0, 0.1147, 1.4788, -0.1261, 0],
  [1.0219, 0.9527, 0, 0, 1.1282, 2.5115, 0.8313, 0],
  [0.9933, 0.9987, 0, 1.0299, 2.2759, 3.1491, 2.0617, 0.0124],
  [0.9492, 1.0465, 0, 5.0579, 2.9678, 2.7498, 2.7537, 0.0955],
  [0.9291, 1.0347, 3.5295, 10.4421, 2.3368, 1.3292, 2.1257, 0.2217],
  [0.9129, 1.0177, 6.7588, 16.0251, 0.5607, -1.4278, 0.2013, 0.3488],
  [0.912, 1.0033, 11.724, 17.9201, -1.115, -4.2747, -1.9766, 0.4351],
  [0.9169, 0.9959, 16.8914, 17.6607, -1.9543, -6.0974, -3.542, 0.45],
  [0.921, 0.9952, 21.1858, 16.8298, -1.8813, -7, -4.3535, 0.4488],
  [0.9236, 0.9993, 24.533, 15.8028, -1.269, -6.7125, -4.2599, 0.4102],
  [0.9248, 1.0055, 26.9641, 14.9256, -0.6007, -5.4376, -3.4529, 0.3318],
  [0.9248, 1.011, 28.5464, 14.4199, -0.2056, -3.7156, -2.3341, 0.2327],
  [0.924, 1.0141, 29.3495, 14.3473, -0.1643, -2.0549, -1.276, 0.1322],
  [0.9228, 1.0146, 29.4333, 14.6286, -0.3643, -0.8381, -0.5393, 0.0495],
  [0.9215, 1.013, 28.8417, 15.0994, -0.6234, -0.3001, -0.2523, 0.0037],
  [0.9203, 1.0106, 27.6026, 15.5781, -0.8002, -0.4192, -0.3745, 0],
  [0.9195, 1.0083, 25.7329, 15.9229, -0.8436, -0.6857, -0.6126, 0],
  [0.9192, 1.007, 23.2231, 16.064, -0.7833, -0.94, -0.8397, 0],
  [0.9193, 1.0069, 20.0448, 16.0075, -0.6857, -1.1027, -0.9851, 0],
  [0.9187, 1.0087, 16.1058, 15.8157, -0.6097, -1.1497, -1.0271, 0],
  [0.9182, 1.0115, 11.4183, 15.5761, -0.5824, -1.1026, -0.985, 0],
  [0.918, 1.0141, 6.0316, 15.3698, -0.5982, -1.0066, -0.8993, 0],
  [0.9181, 1.0154, 0, 15.2495, -0.6338, -0.9089, -0.8119, 0],
  [0.96, 1.0084, 0, 6.3758, -0.5628, -0.7438, -0.6645, 0],
  [1.0068, 0.9823, 0, 0, 0.0742, -0.0645, -0.0576, 0],
  [1.0377, 0.9221, 0, 0, 1.3547, 1.3176, 1.177, 0],
  [1.0473, 0.9054, 0, 0, 2.6713, 2.9496, 2.635, 0],
  [1.0391, 0.9213, 0, 0, 3.1162, 3.9375, 3.5175, 0],
  [1.0242, 0.9509, 0, 0, 2.3258, 3.687, 3.2938, 0],
  [1.01, 0.9804, 0, 0, 0.7711, 2.3254, 2.0773, 0],
  [0.9987, 1.0006, 0, 0.2983, -0.7142, 0.4857, 0.4339, 0],
  [0.99, 1.0013, 0, 1.7565, -1.5228, -1.1293, -1.0088, 0],
  [0.985, 1.0019, 0, 2.5536, -1.5312, -2.0603, -1.8406, 0],
  [0.9832, 1.0023, 0, 2.7789, -1.0077, -2.1954, -1.9612, 0],
  [0.984, 1.0024, 0, 2.5548, -0.3545, -1.7073, -1.5252, 0],
  [0.9869, 1.0022, 0, 2.0207, 0.123, -0.9108, -0.8136, 0],
  [0.9911, 1.0018, 0, 1.3245, 0.3172, -0.1183, -0.1057, 0],
  [0.9957, 1.0012, 0, 0.61, 0.2895, 0.4568, 0.4081, 0],
  [0.9999, 1.0005, 0, 0, 0.1722, 0.7321, 0.654, 0],
  [1.0024, 0.9954, 0, 0, 0.0755, 0.7318, 0.6538, 0],
  [1.0036, 0.9929, 0, 0, 0.0425, 0.5346, 0.4775, 0],
  [1.0035, 0.9929, 0, 0, 0.0544, 0.2763, 0.2468, 0],
  [1.0027, 0.9945, 0, 0, 0.0671, 0.0664, 0.0593, 0],
  [1.0016, 0.9966, 0, 0, 0.0564, -0.0498, -0.0445, 0],
  [1.0007, 0.9985, 0, 0, 0.0278, -0.0817, -0.073, 0],
  [1.0001, 0.9997, 0, 0, 0.0005, -0.0653, -0.0583, 0],
  [0.9999, 1, 0, 0.0222, -0.0125, -0.0358, -0.032, 0],
  [0.9998, 1, 0, 0.0274, -0.0118, -0.0135, -0.012, 0],
  [0.9999, 1, 0, 0.0156, -0.0056, -0.0029, -0.0026, 0],
  [1, 1, 0, 0.0039, -0.0011, -0.0002, -0.0001, 0],
  [1, 1, 0, 0, 0, 0, 0, 0],
];
// The underdamped springs from LumiMarkLife.swift, evaluated at elapsed seconds.
function spring(t, stiffness, damping, x, v) {
  const decay = damping * Math.sqrt(stiffness);
  const w = Math.sqrt(stiffness - decay * decay);
  return Math.exp(-decay * t) * (x * Math.cos(w * t) + (v + decay * x) / w * Math.sin(w * t));
}

function ease(ms, start, end) {
  const u = Math.min(1, Math.max(0, (ms - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

const button = document.getElementById("little-lumi").content.firstElementChild.cloneNode(true);
const parts = Object.fromEntries(Array.from(button.querySelectorAll("[id]"), part => [part.id, part]));
const transform = (node, pose) => node.setAttribute("transform", pose);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let lastTap = -Infinity;
let hopStart = -Infinity;
let taps = 0;
let cheerStart = -Infinity;
let frame;
const rest = { sx: 1, sy: 1, angle: 0, faceY: 0, drop: 0, height: 0, joy: 0, flex: 0, bend: 0, wickDy: 0 };
let drawn = rest;
let previous = rest;

function draw(now) {
  const cheer = now - cheerStart < 1250;
  const age = now - (cheer ? cheerStart : hopStart);
  const active = cheer || age < 950;
  const ms = cheer ? age : age + 62 * ease(age, 0, 90);
  // A new hop or cheer blends from the pose captured at its start for 115 ms.
  const blend = ease(age, 0, 115);
  const carry = (from, to) => from + (to - from) * blend;
  const delight = ease(ms, 108, 240) * (1 - (cheer ? ease(ms, 955, 1190) : ease(ms, 615, 875)));
  const joy = carry(previous.joy, delight);
  parts.rest.setAttribute("opacity", cheer ? 0 : 1 - joy);
  parts.joy.setAttribute("opacity", cheer ? 0 : joy);
  parts.cheer.setAttribute("opacity", cheer ? 1 : 0);
  const tilt = cheer ? Math.sin(ms * .012) * 14 : 0;
  transform(parts.left, `translate(-25 0) rotate(${tilt})`);
  transform(parts.right, `translate(25 0) rotate(${-tilt})`);

  const position = Math.min(hop.length - 1, ms * (cheer ? 1.1 : 1.27) / 20);
  const i = Math.min(Math.floor(position), hop.length - 2);
  const [wide, tall, clearance, drop, face, bendSample, wickSample, flick] = hop[i].map((v, k) => v + (hop[i + 1][k] - v) * (position - i));
  const lift = active ? (cheer ? 1 : .71) : 0;
  const sx = carry(previous.sx, 1 + (wide - 1) * lift * .88);
  const sy = carry(previous.sy, 1 + (tall - 1) * lift);
  const angle = carry(previous.angle, 1.4 * flick * lift);
  const faceY = carry(previous.faceY, face * lift);
  const bodyDrop = carry(previous.drop, drop * .52 * lift);
  const height = carry(previous.height, clearance * .38 * lift + bodyDrop * sy);
  const flex = carry(previous.flex, ease(ms, 87, 240) * (1 - ease(ms, 360, 530)));
  const bend = carry(previous.bend, bendSample * .52 * lift);
  const wickDy = carry(previous.wickDy, wickSample * .47 * lift);
  drawn = { sx, sy, angle, faceY, drop: bodyDrop, height, joy, flex, bend, wickDy };

  // LumiArtwork.addCrown uses the same tip as the star, before body scaling.
  const tipX = 13 + bend;
  const tipY = -81 + wickDy;
  const tuftFlick = angle / 1.4 * .43;
  parts.shell.setAttribute("d", `M-68 -9 C-66 -37 -49 -59 -23 -64
    C-10 -66 ${tipX - 9} ${tipY + 8} ${tipX - 3} ${tipY + 1}
    Q${tipX + 1} ${tipY - 3} ${tipX + 1} ${tipY + 2}
    Q${tipX + 1} ${tipY + 11} ${tipX - 6 + 8 * tuftFlick} -66
    C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z`);
  parts["wick-tint"].setAttribute("cx", tipX);
  parts["wick-tint"].setAttribute("cy", tipY);
  transform(parts.body, `translate(0 ${-height}) rotate(${angle}) scale(${sx} ${sy})`);
  transform(parts.face, `translate(0 ${-33 + faceY - 1.4 * joy})`);

  const t = ms / 1000;
  const turn = cheer ? 174 + spring(t, 155, .64, -180, 0) : -6 + 15 * flex;
  const gap = cheer ? Math.max(1, 4.2 - 7.5 * spring(t, 190, .54, 0, -26)) : 4.2 + 2.6 * flex;
  const size = .86 * (cheer ? 1 + .16 * spring(t, 210, .58, 0, 4.2) : 1 - .18 * flex);
  // Default 180-unit Little Lumi slot, with two units above the star.
  const radius = Math.min(37 * size, (155.5 - height + tipY * sy - gap) / 2);
  const x = tipX * sx + (cheer ? -3.326096 : radius * Math.sin(turn * Math.PI / 180) + 1.5 * flex);
  const y = tipY * sy - gap - radius;
  transform(parts.star, `translate(0 ${-height}) rotate(${angle}) translate(${x} ${y}) rotate(${turn}) scale(${radius / 37})`);

  const p = cheer ? Math.min(ms / 580, 1) : 1;
  parts.burst.setAttribute("opacity", 1 - p * p);
  if (p < 1) {
    const travel = p * (2 - p);
    const dx = 55 + 24 * travel;
    const dy = -104 - 22 * travel;
    const r = 1 - .55 * p;
    const [left, right, top] = parts.burst.children;
    transform(left, `translate(${-dx} ${dy}) rotate(${25 * p}) scale(${r})`);
    transform(right, `translate(${dx} ${dy}) rotate(${-25 * p}) scale(${r * .85})`);
    transform(top, `translate(-12 ${-151 - 14 * travel}) rotate(${45 * p}) scale(${r * .9})`);
  }
  if (active) frame = requestAnimationFrame(() => draw(performance.now()));
}

button.addEventListener("click", () => {
  if (reduced.matches) return;
  const now = performance.now();
  taps = now - lastTap <= 1400 ? taps + 1 : 1;
  lastTap = now;
  if (taps === 3) {
    taps = 0;
    cheerStart = now;
    hopStart = -Infinity;
  } else if (now - cheerStart < 1250) {
    // Count toward another cheer, but do not queue a hop behind this one.
    return;
  } else {
    hopStart = now;
  }
  previous = drawn;
  cancelAnimationFrame(frame);
  draw(now);
});
const scene = document.querySelector(".scene");
const still = scene.querySelector("img");

// Measure the resting silhouette, independent of animated squash and stretch.
const shadowStops = parts["base-shadow"].querySelectorAll("stop");
const resize = new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width * 136 / 148;
  const alpha = width < 96 ? 37 : width < 200 ? 63 : 76;
  shadowStops[1].setAttribute("stop-opacity", Math.round(alpha * .38947) / 255);
  shadowStops[2].setAttribute("stop-opacity", alpha / 255);
});

function syncMotion() {
  cancelAnimationFrame(frame);
  lastTap = hopStart = cheerStart = -Infinity;
  taps = 0;
  previous = drawn = rest;
  if (!reduced.matches) draw(performance.now());
  scene.replaceChildren(reduced.matches ? still : button);
  if (reduced.matches) resize.disconnect();
  else resize.observe(button);
}

reduced.addEventListener("change", syncMotion);
syncMotion();
