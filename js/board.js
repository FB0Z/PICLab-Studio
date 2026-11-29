




// PICLab Studio — virtual crossroads board: drawing, inputs, checks, timeline, file loading.
{
const DEMO_HEX = window.DEMO_HEX;   // from js/demo-hex.js
const cpu = new PIC18();
const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const S = {
  seed: 12345, rng: 12345, faults: ['normal','normal','normal','normal'], buttonFault: 'normal',
  noiseTick: -1, noise: [0,0,0,0], pauseUnsafe: true, loading: false,
  diagnostics: {}, errorCount: 0, traceDropped: 0, eventDropped: 0, firmwareText: '',

  running: true, speed: 1, mainHoriz: true, vOn: 2.0, vOff: 0.2,
  autoDrive: true, arrivals: true, holdBtn: false, mouseBtn: false,
  fileName: 'demo', tl: [], tlWin: 60, events: [], lastWord: -1,
  conflicts: { n: 0, mainSide: 0, mainPed: 0, sidePed: 0, active: false, start: 0, longest: 0, pairs: {} },
  seq: {}, pedMismatch: { active: false, since: 0, reported: false }, resets: 0, warnings: 0, achieved: 1,
};
// Approaches: W = from the left (eastbound), N = from the top, E = from the right, S = from the bottom
const AP = {
  W: { x: 275, y: 460, rot: 0,   dx: 1,  dy: 0,  zone: [230, 428, 92, 64] },
  N: { x: 540, y: 275, rot: 90,  dx: 0,  dy: 1,  zone: [508, 230, 64, 92] },
  E: { x: 725, y: 540, rot: 180, dx: -1, dy: 0,  zone: [678, 508, 92, 64] },
  S: { x: 460, y: 725, rot: 270, dx: 0,  dy: -1, zone: [428, 678, 64, 92] },
};
for (const k in AP) Object.assign(AP[k], { v: 0.2, depart: null, nextArrival: 0 });
const roadOf = k => ((k === 'W' || k === 'E') === S.mainHoriz) ? 'main' : 'side';
const anOf = k => { const first = k === 'W' || k === 'N'; return roadOf(k) === 'main' ? (first ? 0 : 2) : (first ? 1 : 3); };
const apName = { W: 'Left approach', N: 'Top approach', E: 'Right approach', S: 'Bottom approach' };

// ---------- board drawing ----------
const svg = $('board');
function el(tag, attrs, parent) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); (parent || svg).appendChild(e); return e; }
function drawBoard() {
  svg.innerHTML = `<defs>
    <linearGradient id="mdf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ddbb93"/><stop offset="1" stop-color="#cfa77b"/></linearGradient>
    <filter id="glow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <g id="car"><rect x="-42" y="-21" width="84" height="42" rx="12" fill="#151515"/><rect x="-14" y="-16" width="30" height="32" rx="6" fill="#2b2b2b"/><rect x="16" y="-15" width="12" height="30" rx="4" fill="#3a3f46"/><rect x="-34" y="-14" width="10" height="28" rx="3" fill="#33373c"/><rect x="34" y="-17" width="6" height="6" rx="2" fill="#f2f2d8"/><rect x="34" y="11" width="6" height="6" rx="2" fill="#f2f2d8"/></g>
  </defs>`;
  el('rect', { x: 8, y: 8, width: 984, height: 984, rx: 10, fill: 'url(#mdf)' });
  const etch = { stroke: 'var(--etch)', 'stroke-width': 2.5, fill: 'none' };
  // road edges with rounded kerbs
  el('path', { ...etch, d: 'M30 420 H400 Q420 420 420 400 V30 M580 30 V400 Q580 420 600 420 H970 M970 580 H600 Q580 580 580 600 V970 M420 970 V600 Q420 580 400 580 H30' });
  const dash = { ...etch, 'stroke-dasharray': '22 16' };
  el('path', { ...dash, d: 'M30 500 H325 M675 500 H970 M500 30 V325 M500 675 V970' });
  // pedestrian crossings and stop lines
  el('path', { ...etch, d: 'M345 420 V580 M395 420 V580 M605 420 V580 M655 420 V580 M420 345 H580 M420 395 H580 M420 605 H580 M420 655 H580' });
  el('path', { ...etch, 'stroke-width': 5, d: 'M330 422 V498 M670 502 V578 M502 330 H578 M422 670 H498' });
  // board screws and red PLA corner brackets
  [[60, 60], [940, 60], [60, 940], [940, 940], [500, 22], [500, 978], [22, 500], [978, 500]].forEach(([x, y]) => {
    el('circle', { cx: x, cy: y, r: 9, fill: '#c9cdd2', stroke: '#8d939a' }); el('path', { d: `M${x - 5} ${y}H${x + 5}M${x} ${y - 5}V${y + 5}`, stroke: '#7a8087', 'stroke-width': 2 });
  });
  [[0, 0, 0], [1000, 0, 90], [1000, 1000, 180], [0, 1000, 270]].forEach(([x, y, r]) =>
    el('path', { d: 'M8 8 H84 L8 84 Z M24 24 H54 L24 54 Z', 'fill-rule': 'evenodd', fill: 'var(--pla)', transform: `translate(${x} ${y}) rotate(${r})` }));
  // sensor patches
  for (const k in AP) {
    const a = AP[k], [x, y, w, h] = a.zone;
    a.patch = el('rect', { x, y, width: w, height: h, rx: 6, fill: 'transparent', stroke: 'var(--etch)', 'stroke-dasharray': '4 5', 'stroke-width': 1.5, cursor: 'pointer', tabindex: 0, role: 'button' });
    a.patch.addEventListener('click', () => toggleCar(k));
    a.patch.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCar(k); } });
    a.label = el('text', { x: x + w / 2, y: (k === 'N' ? y - 10 : k === 'S' ? y + h + 22 : y + (k === 'W' ? h + 22 : -10)), 'text-anchor': 'middle', 'font-size': 17, fill: '#6b4524', 'font-family': 'IBM Plex Mono' });
    a.car = el('use', { href: '#car', cursor: 'pointer' });
    a.car.addEventListener('click', () => toggleCar(k));
  }
  // corners: NW serves the left approach, NE the top, SE the right, SW the bottom (UK: signal on the near-side kerb)
  const corners = [['W', 420, 420, 0, 4], ['N', 580, 420, 90, 5], ['E', 580, 580, 180, 6], ['S', 420, 580, 270, 7]];
  S.heads = [];
  for (const [k, cx, cy, rot, waitBit] of corners) {
    const g = el('g', { transform: `translate(${cx} ${cy}) rotate(${rot})` });
    const post = (x, y, w, h) => { el('rect', { x: x + 3, y: y + 4, width: w, height: h, rx: 5, fill: 'rgba(60,30,10,.25)' }, g); el('rect', { x, y, width: w, height: h, rx: 5, fill: 'var(--pla)' }, g); };
    post(-54, -118, 30, 92);                       // vehicle signal
    el('rect', { x: -50, y: -114, width: 22, height: 84, rx: 4, fill: '#1c1c1e' }, g);
    const vR = el('circle', { cx: -39, cy: -100, r: 10 }, g), vA = el('circle', { cx: -39, cy: -72, r: 10 }, g), vG = el('circle', { cx: -39, cy: -44, r: 10 }, g);
    post(-100, -82, 28, 62);                       // pedestrian signal
    el('rect', { x: -96, y: -78, width: 20, height: 54, rx: 4, fill: '#1c1c1e' }, g);
    const pR = el('circle', { cx: -86, cy: -64, r: 9 }, g), pG = el('circle', { cx: -86, cy: -38, r: 9 }, g);
    el('text', { x: -128, y: -118, 'font-size': 24, 'font-weight': 700, fill: 'var(--etch)', 'font-family': 'IBM Plex Sans', 'text-anchor': 'middle' }, g).textContent = 'WAIT';
    const wLed = el('circle', { cx: -146, cy: -88, r: 8 }, g);
    const btn = el('circle', { cx: -112, cy: -88, r: 13, fill: 'var(--blue)', stroke: '#0d2a8a', 'stroke-width': 3, cursor: 'pointer', tabindex: 0, role: 'button', 'aria-label': 'Pedestrian button' }, g);
    const press = e => { e.preventDefault(); S.mouseBtn = true; btnChanged(); }, release = () => { if (S.mouseBtn) { S.mouseBtn = false; btnChanged(); } };
    btn.addEventListener('pointerdown', press); btn.addEventListener('pointerup', release); btn.addEventListener('pointerleave', release); btn.addEventListener('pointercancel', release);
    btn.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) press(e); });
    btn.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') release(); });
    const pinTxt = el('text', { x: -39, y: -128, 'font-size': 14, 'text-anchor': 'middle', fill: '#6b4524', 'font-family': 'IBM Plex Mono' }, g);
    el('text', { x: -146, y: -64, 'font-size': 13, 'text-anchor': 'middle', fill: '#6b4524', 'font-family': 'IBM Plex Mono' }, g).textContent = 'RB' + waitBit;
    S.heads.push({ k, vR, vA, vG, pR, pG, wLed, waitBit, btn, pinTxt });
  }
  relabel();
}
function relabel() {
  for (const h of S.heads) h.pinTxt.textContent = roadOf(h.k) === 'main' ? 'RD7–5' : 'RD4–2';
  for (const k in AP) AP[k].label.textContent = 'RA' + anOf(k) + (roadOf(k) === 'main' ? ' main' : ' side');
  buildSensors();
}

// ---------- inputs ----------
function clampV(v) { return Math.max(0, Math.min(5, Number.isFinite(v) ? v : 0)); }
function randomTraffic() {
  S.rng = (Math.imul(1664525, S.rng) + 1013904223) >>> 0;
  return S.rng / 4294967296;
}
function setV(k, v) { AP[k].v = clampV(v); syncAllVolts(); recordInputs(); }
function syncAllVolts() {
  const bucket = Math.floor(cpu.time * 20);
  if (bucket !== S.noiseTick) {
    S.noiseTick = bucket;
    // Deterministic noise for the selected seed and simulated 50 ms interval.
    S.noise = S.noise.map((_, i) => {
      let h = (S.seed ^ Math.imul(bucket + 1, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b)) >>> 0;
      h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
      return ((h >>> 0) / 4294967296 - 0.5) * 0.6;
    });
  }
  for (const k in AP) {
    const ch = anOf(k), fault = S.faults[ch];
    cpu.env.volts[ch] = fault === 'low' ? 0 : fault === 'high' ? 5 : clampV(AP[k].v + (fault === 'noise' ? S.noise[ch] : 0));
    syncSensorUI(k);
  }
}
function toggleCar(k) { const a = AP[k]; if (a.depart !== null) return; setV(k, a.v >= 1.4 ? S.vOff : S.vOn); }
function btnChanged() {
  cpu.env.pedPressed = S.buttonFault === 'pressed' || (S.buttonFault !== 'released' && (S.mouseBtn || S.holdBtn));
  cpu.inputsChanged(); recordInputs();
}
function buildSensors() {
  const order = S.mainHoriz ? ['W', 'E', 'N', 'S'] : ['N', 'S', 'W', 'E'];
  $('sensors').innerHTML = order.map(k => `<div class="sens"><div class="lab">RA${anOf(k)} ${roadOf(k)}<small>${apName[k]}</small></div>
    <input type="range" min="0" max="5" step="0.05" id="sl${k}" aria-label="RA${anOf(k)} sensor voltage"><span class="v mono" id="sv${k}"></span></div>`).join('');
  for (const k of order) { const s = $('sl' + k); s.addEventListener('input', () => setV(k, +s.value)); syncSensorUI(k); }
}
function syncSensorUI(k) {
  const s = $('sl' + k), t = $('sv' + k); if (!s) return;
  s.value = AP[k].v;
  const v = cpu.env.volts[anOf(k)], fault = S.faults[anOf(k)];
  t.textContent = v.toFixed(2) + ' V';
  t.title = fault === 'normal' ? 'Sensor voltage' : `Requested ${AP[k].v.toFixed(2)} V; fault: ${fault}`;
  t.style.color = fault !== 'normal' ? 'var(--warn)' : v > 1.4 ? 'var(--ok)' : v >= 0.5 ? 'var(--warn)' : 'var(--mute)';
}

// ---------- outputs, timeline and checks ----------
const o = (p, b) => cpu.outHigh(p, b) ? 1 : 0;
function lampState() {
  const pG = [o(3, 0), o(4, 0), o(1, 2)], pR = [o(3, 1), o(4, 1), o(1, 3)];
  return { mR: o(3, 7), mA: o(3, 6), mG: o(3, 5), sR: o(3, 4), sA: o(3, 3), sG: o(3, 2), pG, pR,
    pGall: pG.every(x => x), pRall: pR.every(x => x), pGany: pG.some(x => x), pRany: pR.some(x => x),
    wait: [4, 5, 6, 7].map(b => o(1, b)) };
}
function word(L) {
  let w = L.mR | L.mA << 1 | L.mG << 2 | L.sR << 3 | L.sA << 4 | L.sG << 5 | (L.pRall ? 64 : 0) | (L.pGall ? 128 : 0) |
    (L.pRany ? 256 : 0) | (L.pGany ? 512 : 0);
  L.wait.forEach((x, i) => { w |= x << (10 + i); });
  if (cpu.env.pedPressed) w |= 1 << 14;
  const mainOn = Object.keys(AP).some(k => roadOf(k) === 'main' && cpu.env.volts[anOf(k)] > 1.4), sideOn = Object.keys(AP).some(k => roadOf(k) === 'side' && cpu.env.volts[anOf(k)] > 1.4);
  if (mainOn) w |= 1 << 15; if (sideOn) w |= 1 << 16;
  L.pG.forEach((x,i) => { w |= x << (17+i); });
  L.pR.forEach((x,i) => { w |= x << (20+i); });
  for (let ch=0; ch<4; ch++) if (cpu.env.volts[ch] > 1.4) w |= 1 << (23+ch);
  return w;
}
// Instrument taps: record logical outputs and external inputs without reading PORT.
const scopeListeners = new Set();
let scopeEpoch = 0;
function scopeSample() {
  const outputs = [[3,7],[3,6],[3,5],[3,4],[3,3],[3,2],
    [3,0],[4,0],[1,2],[3,1],[4,1],[1,3],[1,4],[1,5],[1,6],[1,7]];
  return {epoch:scopeEpoch, t:cpu.time, cycles:cpu.cycles, firmware:S.fileName, fosc:cpu.foscHz,
    values:[...outputs.map(([port,bit])=>cpu.isOutput(port,bit)?o(port,bit):null),
      cpu.env.pedPressed?0:1, ...cpu.env.volts.slice(0,4)]};
}
function emitScope() {
  if (!scopeListeners.size) return;
  const sample=scopeSample();
  for (const listener of scopeListeners) {
    try { listener(sample); } catch (err) { console.error('Instrument capture error',err); }
  }
}
function record() {
  if (S.loading) return;
  emitScope();
  const t = cpu.time, L = lampState(), w = word(L);
  if (w === S.lastWord) return;
  S.lastWord = w;
  S.tl.push({ t, w }); if (S.tl.length > 30000) { S.tl.splice(0, 10000); S.traceDropped += 10000; }
  checkConflict(L, t); trackSeq('main', L.mR, L.mA, L.mG, t); trackSeq('side', L.sR, L.sA, L.sG, t); trackPed(L, t);
}
function recordInputs() { record(); }
cpu.onOutput = record;

function addEvent(level, msg, t) {
  S.events.unshift({ t: t ?? cpu.time, level, msg, pc: cpu.pc }); if (S.events.length > 300) { S.events.pop(); S.eventDropped++; }
  if (level === 'bad') S.errorCount++;
  if (level === 'warn') S.warnings++;
  S.logDirty = true;
}
cpu.onEvent = e => {
  if (S.loading) return;
  if (e.kind === 'reset') { S.resets++; addEvent('bad', e.detail, e.t); S.seq = {}; S.lastWord = -1; }
  else addEvent(e.kind === 'error' ? 'bad' : e.kind === 'warning' ? 'warn' : 'info', e.detail, e.t);
};

function pauseLab() { S.running = false; $('run').textContent = 'Run'; }
function checkConflict(L, t) {
  const ms = !!(L.mG && L.sG), mp = !!(L.mG && L.pGany), sp = !!(L.sG && L.pGany), any = ms || mp || sp, c = S.conflicts;
  const pairs = { mainSide: ms, mainPed: mp, sidePed: sp };
  const fresh = Object.keys(pairs).filter(k => pairs[k] && !c.pairs[k]);
  for (const k of fresh) c[k]++;
  c.pairs = pairs;
  if (any && !c.active) { c.active = true; c.start = t; c.n++; }
  else if (!any && c.active) { c.active = false; c.longest = Math.max(c.longest, t - c.start); }
  if (fresh.length) {
    const names = {mainSide:'main green + side green',mainPed:'main green + pedestrian green',sidePed:'side green + pedestrian green'};
    addEvent('bad', `CONFLICT: ${fresh.map(k=>names[k]).join(', ')} (PC 0x${cpu.pc.toString(16).toUpperCase()}, LATD 0x${cpu.ram[PIC18.REG.LATD].toString(16).toUpperCase()})`, t);
    if (S.pauseUnsafe) pauseLab();
  }
}
function trackDiagnostic(key, bad, message, grace=0.05) {
  const t = cpu.time;
  let d = S.diagnostics[key];
  if (!bad) { if (d) d.active = false; return; }
  if (!d || !d.active) d = S.diagnostics[key] = {active:true, since:t, reported:false};
  if (!d.reported && t-d.since >= grace) { d.reported=true; addEvent('bad', message, t); }
}
function inspectHardware() {
  const L = lampState();
  trackDiagnostic('crossing-red', L.pGany && !(L.mR && L.sR && !L.mA && !L.sA && !L.mG && !L.sG), 'Pedestrian green without both roads showing red only.');
  trackDiagnostic('ped-both', L.pG.some((v,i)=>v && L.pR[i]), 'A pedestrian output pair has red and green simultaneously.');
  if (cpu.time >= 0.5) {
    trackDiagnostic('sensor-dir', [0,1,2,3].some(b=>cpu.isOutput(0,b)), 'One or more RA0–RA3 sensor pins configured as outputs; possible electrical contention on real board.');
    trackDiagnostic('button-dir', cpu.isOutput(1,0), 'RB0 button configured as output; pressing the physical button could cause contention.');
    trackDiagnostic('lamp-dir', [0,1,2,3,4,5,6,7].some(b=>!cpu.isOutput(3,b)) || [0,1].some(b=>!cpu.isOutput(4,b)) || [2,3,4,5,6,7].some(b=>!cpu.isOutput(1,b)), 'One or more required lamp pins are not configured as outputs. Check TRISB, TRISD and TRISE.');
    trackDiagnostic('button-pull', !cpu.isOutput(1,0) && !cpu.pullupsOn(), 'RB0 has no external pull-up on the demonstrator; enable PORTB pull-ups.');
  }
}
const NEXT = { R: 'RA', RA: 'G', G: 'A', A: 'R' };
const PNAME = { R: 'red', RA: 'red+amber', G: 'green', A: 'amber', '': 'all lamps off' };
function trackSeq(road, r, a, g, t) {
  const p = (r ? 'R' : '') + (a ? 'A' : '') + (g ? 'G' : '');
  const s = S.seq[road] || (S.seq[road] = { cur: p, since: t, stable: null, errors: 0, last: '', transitions: 0, seen: [] });
  if (p === s.cur) return;
  if (t - s.since >= 0.05) acceptSeq(road, s.cur, s.since);
  s.cur = p; s.since = t;
}
function acceptSeq(road, p, t) {
  const s = S.seq[road]; if (s.stable === p) return;
  const prev = s.stable; s.stable = p;
  if (prev && prev !== p) s.transitions++;
  if (p && !s.seen.includes(p)) s.seen.push(p);
  let err = '';
  if (p === '' && !prev) return;   // lamps not yet initialised after reset
  if (!(p in NEXT)) err = `${road} road shows an invalid lamp pattern: ${PNAME[p] || p.split('').map(c => ({ R: 'red', A: 'amber', G: 'green' })[c]).join(' + ')}`;
  else if (prev && prev in NEXT && NEXT[prev] !== p) err = `${road} road went ${PNAME[prev]} → ${PNAME[p]}; the UK order is red → red+amber → green → amber → red`;
  if (err) { s.errors++; s.last = err; addEvent('bad', err, t); }
}
function trackPed(L, t) {
  const m = S.pedMismatch, bad = (L.pGany && !L.pGall) || (L.pRany && !L.pRall);
  if (bad && !m.active) { m.active = true; m.since = t; m.reported = false; m.detail = L; }
  else if (!bad && m.active) { if (!m.reported && t - m.since >= 0.05) reportPed(m.detail, m.since); m.active = false; }
}
function reportPed(L, t) {
  const names = ['RD', 'RE', 'RB'], show = (arr, bits) => arr.map((x, i) => `${names[i]}${bits[i]}=${x}`).join(' ');
  addEvent('bad', `Pedestrian pins disagree (${show(L.pG, [0, 0, 2])}; ${show(L.pR, [1, 1, 3])}). On the real board some pedestrian heads would stay dark: drive all three pins together.`, t);
  S.pedMismatch.reported = true; S.pedMismatch.count = (S.pedMismatch.count || 0) + 1;
}
function settleChecks() {
  inspectHardware();
  const t = cpu.time;
  for (const road of ['main', 'side']) { const s = S.seq[road]; if (s && s.cur !== s.stable && t - s.since >= 0.05) acceptSeq(road, s.cur, s.since); }
  const m = S.pedMismatch; if (m.active && !m.reported && t - m.since >= 0.05) reportPed(m.detail, m.since);
}

// ---------- traffic ----------
function traffic() {
  const t = cpu.time, L = lampState();
  for (const k in AP) {
    const a = AP[k], green = roadOf(k) === 'main' ? L.mG : L.sG;
    if (a.depart !== null) {
      const dt = t - a.depart;
      if (dt > 0.6 && a.v >= 1.4) setV(k, S.vOff);
      if (dt > 3) a.depart = null;
    } else if (S.autoDrive && green && a.v >= 1.4) a.depart = t;
    if (S.arrivals && a.depart === null && a.v < 0.5) {
      if (!a.nextArrival) a.nextArrival = t + 3 + randomTraffic() * 14;
      if (t >= a.nextArrival) { a.nextArrival = 0; setV(k, S.vOn); }
    }
  }
}

// ---------- rendering ----------
const COL = { R: ['#ff2b2b', '#4b1c1c'], A: ['#ffae00', '#4b3812'], G: ['#22d36b', '#123d24'], W: ['#ff7a1a', '#5d3a25'] };
function lamp(e, on, c) { e.setAttribute('fill', COL[c][on ? 0 : 1]); if (on) e.setAttribute('filter', 'url(#glow)'); else e.removeAttribute('filter'); }
function render() {
  const L = lampState(), t = cpu.time;
  for (const h of S.heads) {
    const m = roadOf(h.k) === 'main';
    lamp(h.vR, m ? L.mR : L.sR, 'R'); lamp(h.vA, m ? L.mA : L.sA, 'A'); lamp(h.vG, m ? L.mG : L.sG, 'G');
    lamp(h.pR, L.pRall, 'R'); lamp(h.pG, L.pGall, 'G');
    h.pR.setAttribute('stroke', L.pRany && !L.pRall ? '#ffd400' : 'none'); h.pG.setAttribute('stroke', L.pGany && !L.pGall ? '#ffd400' : 'none');
    h.pR.setAttribute('stroke-width', 4); h.pG.setAttribute('stroke-width', 4);
    lamp(h.wLed, L.wait[h.waitBit - 4], 'W');
    h.btn.setAttribute('fill', cpu.env.pedPressed ? '#5c84ff' : 'var(--blue)');
  }
  for (const k in AP) {
    const a = AP[k];
    let x = a.x, y = a.y, show = a.v > 0.5 || a.depart !== null;
    if (a.depart !== null) { const dt = t - a.depart, d = 130 * dt * dt + 40 * dt; x += a.dx * d; y += a.dy * d; }
    a.car.setAttribute('transform', `translate(${x} ${y}) rotate(${a.rot})`);
    a.car.style.display = show ? '' : 'none';
    a.car.setAttribute('opacity', a.depart === null && a.v < 1.4 ? 0.45 : 1);
  }
}

function renderChecks() {
  const c = S.conflicts, sf = $('safety');
  const observed = ['main','side'].every(k => S.seq[k]?.seen?.includes('G'));
  sf.className = 'big' + (c.n ? ' bad' : '');
  sf.style.borderColor = c.n ? '' : observed ? 'var(--ok)' : 'var(--mute)';
  sf.style.color = c.n ? '' : observed ? 'var(--ok)' : 'var(--mute)';
  sf.textContent = c.n ? `${c.n} conflicting-green event${c.n > 1 ? 's' : ''}` : observed ? 'No conflicting greens observed' : 'Monitoring — coverage incomplete';
  const seqItem = road => {
    const s = S.seq[road];
    return s?.errors ? ['bad', `${road} road sequence`, s.last] : s?.transitions >= 4 && s.seen.length >= 4 ? ['ok', `${road} road sequence`, `${s.transitions} observed transitions; no sequence errors`] : ['idle', `${road} road sequence`, `${s?.transitions || 0} transitions; full sequence not yet observed`];
  };
  const L = lampState();
  const items = [
    [c.n ? 'bad' : 'idle', 'Safety monitor', c.n ? `main+side ${c.mainSide}, main+ped ${c.mainPed}, side+ped ${c.sidePed}; longest ${(Math.max(c.longest, c.active ? cpu.time-c.start : 0)*1000).toFixed(1)} ms` : 'No conflicts observed so far; not a safety certification'],
    seqItem('main'), seqItem('side'),
    [S.pedMismatch.count ? 'bad' : 'idle', 'Pedestrian pins', `G RD0/RE0/RB2: ${L.pG.join('/')} · R RD1/RE1/RB3: ${L.pR.join('/')} · mismatches: ${S.pedMismatch.count || 0}`],
    [S.errorCount ? 'bad' : 'idle', 'Diagnostics', `${S.errorCount} error events; ${S.warnings} warnings`],
    [S.resets ? 'bad' : 'idle', 'Resets', `${S.resets} unexpected resets observed`],
    ['idle','Runtime', `${cpu.time.toFixed(2)} s · ${cpu.halted ? 'halted: '+cpu.haltReason : S.running ? 'running' : 'paused'}`],
  ];
  $('checks').innerHTML = items.map(([lv,h,d]) => `<li><span class="dot ${lv}"></span><span><b>${esc(h)}</b> · ${esc(d)}</span></li>`).join('');
}
function renderLog() {
  if (!S.logDirty) return; S.logDirty = false;
  $('log').innerHTML = S.events.length ? S.events.map(e => `<li><span class="t mono">${e.t.toFixed(3)} s</span><span class="${e.level}">${esc(e.msg)}</span></li>`).join('') : '<li><span></span><span>No events yet.</span></li>';
}
const PORT_NAMES = [
  ['', '', '', '', 'RA3 side 2', 'RA2 main 2', 'RA1 side 1', 'RA0 main 1'],
  ['RB7 wait', 'RB6 wait', 'RB5 wait', 'RB4 wait', 'RB3 ped R', 'RB2 ped G', 'RB1', 'RB0 button'],
  ['RC7', 'RC6', 'RC5', 'RC4', 'RC3', 'RC2', 'RC1', 'RC0'],
  ['RD7 main R', 'RD6 main A', 'RD5 main G', 'RD4 side R', 'RD3 side A', 'RD2 side G', 'RD1 ped R', 'RD0 ped G'],
  ['', '', '', '', '', 'RE2', 'RE1 ped R', 'RE0 ped G'],
];
function renderPins() {
  let h = '<tr><th>Port</th>' + [7, 6, 5, 4, 3, 2, 1, 0].map(b => `<th>${b}</th>`).join('') + '</tr>';
  for (let p = 0; p < 5; p++) {
    const nb = p === 4 ? 3 : p === 0 ? 7 : 8;
    h += `<tr><td>${'ABCDE'[p]}</td>`;
    for (let b = 7; b >= 0; b--) {
      if (b >= nb) { h += '<td></td>'; continue; }
      const name = PORT_NAMES[p][7 - b] || `R${'ABCDE'[p]}${b}`;
      let cls, txt;
      if (cpu.isOutput(p, b)) { const v = o(p, b); cls = 'o' + v; txt = v; }
      else if (cpu.isAnalogPin(p, b)) { cls = 'an'; txt = 'an'; }
      else { cls = 'i'; txt = 'in'; }
      h += `<td title="${esc(name)}"><span class="pin ${cls}">${txt}</span></td>`;
    }
    h += '</tr>';
  }
  $('pins').innerHTML = h;
  const r = cpu.ram, hx = (v, n = 2) => v.toString(16).toUpperCase().padStart(n, '0');
  $('cpu').innerHTML = [['PC', '0x' + hx(cpu.pc, 4)], ['W', '0x' + hx(r[0xFE8])], ['STATUS', '0x' + hx(r[0xFD8])], ['Stack', cpu.sp + '/31'],
    ['ADCON1', '0x' + hx(r[0xFC1])], ['INTCON2', '0x' + hx(r[0xFF1])], ['Cycles', cpu.cycles.toLocaleString()],
    ['Speed', S.achieved.toFixed(2) + '×'], cpu.sleeping ? ['State', 'SLEEP'] : null].filter(Boolean).map(([k, v]) => `<span>${k} <b>${v}</b></span>`).join('');
}
const ROWS = [
  ['Main red', 0, COL.R[0]], ['Main amber', 1, COL.A[0]], ['Main green', 2, COL.G[0]],
  ['Side red', 3, COL.R[0]], ['Side amber', 4, COL.A[0]], ['Side green', 5, COL.G[0]],
  ['Ped red', 8, COL.R[0], 6], ['Ped green', 9, COL.G[0], 7],
  ['WAIT RB4', 10, COL.W[0]], ['WAIT RB5', 11, COL.W[0]], ['WAIT RB6', 12, COL.W[0]], ['WAIT RB7', 13, COL.W[0]],
  ['Button RB0', 14, '#5c84ff'], ['Main car', 15, '#8a8f96'], ['Side car', 16, '#8a8f96'],
];
function drawTimeline() {
  const cv = $('tl'), W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.body), ink = css.getPropertyValue('color'), mute = getComputedStyle($('clock')).color;
  const lw = W < 520 ? 78 : 96, rh = (H - 22) / ROWS.length, t1 = cpu.time, t0 = Math.max(0, t1 - S.tlWin), span = S.tlWin;
  const X = t => lw + (t - t0) / span * (W - lw - 6);
  g.font = '12px "IBM Plex Sans", sans-serif'; g.textBaseline = 'middle';
  ROWS.forEach(([name], i) => { g.fillStyle = ink; g.globalAlpha = .8; g.fillText(name, 0, i * rh + rh / 2); g.globalAlpha = .08; g.fillRect(lw, i * rh + 1, W - lw, rh - 2); });
  g.globalAlpha = 1;
  const tl = S.tl;
  let start = tl.length - 1; while (start > 0 && tl[start].t > t0) start--;
  for (let i = Math.max(0, start); i < tl.length; i++) {
    const a = tl[i], b = i + 1 < tl.length ? tl[i + 1].t : t1;
    if (b < t0) continue;
    const xa = X(Math.max(a.t, t0)), xb = Math.max(X(b), xa + 1);
    ROWS.forEach(([, bit, col, allBit], r) => {
      if (!((a.w >> bit) & 1)) return;
      const full = allBit === undefined || ((a.w >> allBit) & 1);
      g.fillStyle = col; g.globalAlpha = full ? 1 : .45;
      g.fillRect(xa, r * rh + 3, xb - xa, rh - 6);
    });
  }
  g.globalAlpha = 1; g.fillStyle = mute; g.textBaseline = 'alphabetic';
  const step = span <= 30 ? 5 : span <= 60 ? 10 : 20;
  for (let s = Math.ceil(t0 / step) * step; s <= t1; s += step) { const x = X(s); g.fillRect(x, H - 20, 1, 5); g.fillText(s + ' s', Math.min(x + 3, W - 36), H - 4); }
}

// ---------- main loop ----------
let last = performance.now(), lastSlow = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (S.running && cpu.programLoaded && dt > 0) {
    const want = dt * S.speed, startT = cpu.time, target = cpu.cycles + want * cpu.fcy, t0 = performance.now();
    while (S.running && !cpu.halted && cpu.cycles < target && performance.now() - t0 < 14) {
      // With pause-on-conflict enabled, finish the current instruction, not a whole batch.
      if (S.pauseUnsafe) cpu.step(); else cpu.run(Math.min(4000, target - cpu.cycles));
    }
    if (cpu.halted) pauseLab();
    S.achieved = S.achieved * 0.9 + 0.1 * ((cpu.time - startT) / dt);
    settleChecks(); if (S.running) { traffic(); if (S.faults.includes('noise')) { syncAllVolts(); recordInputs(); } }
  }
  render();
  $('clock').textContent = cpu.time.toFixed(2) + ' s';
  if (now - lastSlow > 150) { lastSlow = now; renderChecks(); renderLog(); renderPins(); drawTimeline(); }
  requestAnimationFrame(frame);
}

// ---------- loading ----------
function resetTrackers() {
  scopeEpoch++;
  S.tl = []; S.events = []; S.lastWord = -1; S.seq = {}; S.resets = 0; S.warnings = 0; S.logDirty = true;
  S.errorCount = 0; S.diagnostics = {}; S.traceDropped = 0; S.eventDropped = 0; S.rng = S.seed; S.noiseTick = -1;
  S.conflicts = { n: 0, mainSide: 0, mainPed: 0, sidePed: 0, active: false, start: 0, longest: 0, pairs: {} };
  S.pedMismatch = { active: false, since: 0, reported: false, count: 0 };
  for (const k in AP) { AP[k].depart = null; AP[k].nextArrival = 0; }
}
function powerOn() { resetTrackers(); cpu.reset('por'); syncAllVolts(); btnChanged(); record(); }
function showChips(info) {
  const c = info.config, mhz = cpu.foscHz / 1e6, chips = [];
  const rc = c.fosc === 'RC' || c.fosc === 'RC-IO';
  chips.push([`${c.fosc}${c.pll ? ' ×4' : ''} · ${+mhz.toFixed(3)} MHz`, rc ? 'warn' : 'ok']);
  chips.push([c.wdt ? `Watchdog on (${c.wdtPeriodMs} ms)` : 'Watchdog off', c.wdt ? 'warn' : 'ok']);
  if (!c.programmed) chips.push(['No #pragma config bits in .hex', 'warn']);
  chips.push([`${info.words} program words`, '']);
  $('chips').innerHTML = chips.map(([t, cl]) => `<span class="chip ${cl}">${esc(t)}</span>`).join('');
  const b = $('banner');
  if (rc) { b.textContent = `The configuration bits select the ${c.fosc} oscillator, so the clock comes from a resistor and capacitor, not the crystal. ` + (c.programmed ? 'Check FOSC in your #pragma config.' : 'Your .hex has no #pragma config lines, so the PIC uses its erased defaults (RC oscillator, watchdog on). Add #pragma config OSC = XT (or HS), WDT = OFF, LVP = OFF.') + ' Timing here uses the crystal value you set.'; b.classList.add('on'); }
  else b.classList.remove('on');
}
function loadHexText(text, name) {
  try {
    S.loading = true;
    let info;
    try { info = cpu.loadHex(text); } finally { S.loading = false; }
    S.firmwareText = text;
    S.fileName = name; S.info = info;
    powerOn();
    $('fileName').textContent = name === 'demo' ? 'Demo program running · upload your own .hex to test it' : `Running ${name}`;
    showChips(info);
    if (name !== 'demo') addEvent('info', `Loaded ${name}: ${info.words} program words${info.ignored ? `, ${info.ignored} bytes outside program memory ignored` : ''}`, 0);
    else addEvent('info', 'Demo program (assembly written for this page) loaded. Upload your MPLAB X .hex to replace it.', 0);
    S.running = true; $('run').textContent = 'Pause';
  } catch (err) { addEvent('bad', `Could not load ${name}: ${err.message}`); S.logDirty = true; }
}
function handleFiles(files) {
  for (const f of files) {
    const rd = new FileReader();
    rd.onload = () => {
      const n = f.name.toLowerCase();
      if (n.endsWith('.hex')) loadHexText(rd.result, f.name);
      else if (n.endsWith('.c') || n.endsWith('.h') || n.endsWith('.txt')) {
        $('src').innerHTML = rd.result.split('\n').map((l, i) => `<span>${i + 1}</span>${esc(l)}`).join('\n');
        $('srcBox').open = true; $('srcBox').querySelector('summary').textContent = `Source code · ${f.name}`;
        { const b = $('banner'); b.textContent = `${f.name} is shown below for reference. To run it, Build in MPLAB X and upload the .hex too (YourProject.X/dist/default/production/YourProject.X.production.hex).`; b.classList.add('on'); }
      } else addEvent('warn', `${f.name}: only .hex files run here (.c/.h are shown as source)`);
    };
    rd.onerror = () => addEvent('bad', `Could not read ${f.name}`);
    rd.readAsText(f);
  }
}

// ---------- controls ----------
$('file').addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });
let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('drop').classList.add('on'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('drop').classList.remove('on'); handleFiles(e.dataTransfer.files); });
$('run').addEventListener('click', () => { S.running = !S.running; $('run').textContent = S.running ? 'Pause' : 'Run'; last = performance.now(); });
$('step').addEventListener('click', () => { S.running = false; $('run').textContent = 'Run'; cpu.step(); settleChecks(); });
$('reset').addEventListener('click', () => { powerOn(); addEvent('info', 'Power-on reset', 0); });
$('speed').addEventListener('change', e => { S.speed = +e.target.value; });
$('tlWin').addEventListener('change', e => { S.tlWin = +e.target.value; });
$('autoDrive').addEventListener('change', e => { S.autoDrive = e.target.checked; });
$('arrivals').addEventListener('change', e => { S.arrivals = e.target.checked; for (const k in AP) AP[k].nextArrival = 0; });
$('hold').addEventListener('change', e => { S.holdBtn = e.target.checked; btnChanged(); });
$('xtal').addEventListener('change', e => {
  const v = +e.target.value; if (!Number.isFinite(v) || v < 0.032 || v > 40) { e.target.value = cpu.crystalHz / 1e6; return; }
  cpu.crystalHz = v * 1e6; powerOn(); showChips(S.info); addEvent('info', `Crystal set to ${v} MHz: power-on reset`, 0);
});
document.querySelectorAll('input[name=orient]').forEach(r => r.addEventListener('change', () => { S.mainHoriz = $('board').ownerDocument.querySelector('input[name=orient]:checked').value === 'h'; syncAllVolts(); relabel(); record(); }));
$('vOn').addEventListener('change', e => { S.vOn = clampV(+e.target.value); e.target.value = S.vOn; });
$('vOff').addEventListener('change', e => { S.vOff = clampV(+e.target.value); e.target.value = S.vOff; });

// ---------- student lab controls (no HTML or CSS replacement needed) ----------
function buildLabTools() {
  const section = document.createElement('section');
  section.className = 'card';
  section.innerHTML = `<h2>Fault injection and testing</h2>
    <p class="note">Faults change the simulated inputs, not your firmware. Voltage faults are idealised, not electrical damage models.</p>
    <div id="faultRows" class="row" style="margin-top:10px;display:grid;gap:6px"></div>
    <div class="row" style="margin-top:10px"><label>RB0 button <select id="buttonFault"><option value="normal">Normal</option><option value="pressed">Stuck pressed</option><option value="released">Stuck released</option></select></label></div>
    <div class="row"><label><input type="checkbox" id="pauseUnsafe" checked> Pause on conflicting greens</label></div>
    <div class="row"><label>Traffic seed <input id="trafficSeed" type="number" min="0" max="4294967295" step="1" value="12345"></label><button id="applySeed">Apply and reset</button></div>
    <p class="note">Seed controls arrival randomness and sensor noise only. Manual actions, frame scheduling and random CPU RAM can still change results.</p>
    <div class="row" style="margin-top:8px"><button id="clearFaults">Clear faults</button><button id="exportLab">Export JSON report</button><button id="loadDemo">Load demo</button></div>`;
  document.querySelector('.side').appendChild(section);
  $('faultRows').innerHTML = [0,1,2,3].map(ch => `<label style="justify-content:space-between">AN${ch} (${ch%2?'side':'main'}) <select id="fault${ch}"><option value="normal">Normal</option><option value="low">Stuck 0 V</option><option value="high">Stuck 5 V</option><option value="noise">Noise ±0.3 V</option></select></label>`).join('');
  for (let ch=0;ch<4;ch++) $('fault'+ch).addEventListener('change', e=>{ S.faults[ch]=e.target.value; syncAllVolts(); recordInputs(); addEvent('info',`AN${ch} fault: ${e.target.value}`); });
  $('buttonFault').addEventListener('change',e=>{ S.buttonFault=e.target.value; btnChanged(); addEvent('info',`RB0 fault: ${e.target.value}`); });
  $('pauseUnsafe').addEventListener('change',e=>{ S.pauseUnsafe=e.target.checked; });
  $('clearFaults').addEventListener('click',()=>{
    S.faults.fill('normal'); S.buttonFault='normal';
    for(let ch=0;ch<4;ch++) $('fault'+ch).value='normal';
    $('buttonFault').value='normal'; syncAllVolts(); btnChanged(); addEvent('info','All injected faults cleared');
  });
  $('applySeed').addEventListener('click',()=>{
    const n=Number($('trafficSeed').value); if (!Number.isInteger(n)||n<0||n>4294967295) { $('trafficSeed').value=S.seed; return; }
    S.seed=n; powerOn(); addEvent('info',`Traffic seed ${n} applied`,0);
  });
  $('loadDemo').addEventListener('click',()=>loadHexText(DEMO_HEX,'demo'));
  $('exportLab').addEventListener('click',()=>{
    const report={schema:'piclab-report-v1',firmware:S.fileName,simulatedSeconds:cpu.time,cycles:cpu.cycles,oscillatorHz:cpu.foscHz,seed:S.seed,
      settings:{mainHorizontal:S.mainHoriz,autoDrive:S.autoDrive,arrivals:S.arrivals,faults:S.faults.slice(),buttonFault:S.buttonFault,vOn:S.vOn,vOff:S.vOff},
      conflicts:S.conflicts,sequences:S.seq,errorCount:S.errorCount,warnings:S.warnings,resets:S.resets,events:S.events.slice().reverse(),eventDropped:S.eventDropped,
      timeline:S.tl,traceDropped:S.traceDropped,timelineRows:ROWS.map(([name,bit])=>({name,bit})),
      additionalBits:{pedGreen:[17,18,19],pedRed:[20,21,22],vehicleDetectedAN0to3:[23,24,25,26]},
      finalInputs:cpu.env.volts.slice(),finalRegisters:{pc:cpu.pc,latd:cpu.ram[PIC18.REG.LATD]},
      limitations:'Observations only; not exhaustive, not electrical validation; bounded logs; seed does not guarantee identical runs.'};
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a=document.createElement('a'); a.href=url; a.download='piclab-test-report.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  // Correct the existing overbroad validation claim without editing index.html.
  const details=[...document.querySelectorAll('details')].find(d=>d.querySelector('summary')?.textContent.includes('How faithful'));
  if(details) { const items=details.querySelectorAll('li'); if(items[1]) items[1].textContent='Emulator validation is ongoing. Existing comparison scripts cover selected instruction and timer cases; this build has not been certified against hardware.'; if(items[5]) items[5].textContent='Not modelled: electrical loading, short circuits, physical damage, EEPROM writes and serial/CCP peripherals. Input faults are idealised.'; }
}
window.addEventListener('blur',()=>{S.mouseBtn=false;btnChanged();});
// Read-only hardware snapshots and board-input controls for hardware-lab.js.
// No PORT reads here: they may consume random input samples or affect registers.
window.PICLabHardware = Object.freeze({
  scopeSample,
  subscribeScope(listener) {
    if (typeof listener !== 'function') throw new TypeError('Expected capture listener');
    scopeListeners.add(listener);
    return () => scopeListeners.delete(listener);
  },
  snapshot() {
    const r = cpu.ram, R = PIC18.REG;
    return {
      time: cpu.time, running: S.running, halted: cpu.halted,
      firmware: S.fileName, fosc: cpu.foscHz, fcy: cpu.fcy,
      oscillator: cpu.configSummary().fosc, lvp: cpu.configSummary().lvp,
      tris: Array.from(r.slice(R.TRISA, R.TRISE + 1)),
      lat: Array.from(r.slice(R.LATA, R.LATE + 1)),
      analogMask: cpu.analogMask(), adcon0: r[R.ADCON0], adcon1: r[R.ADCON1],
      adresh: r[R.ADRESH], adresl: r[R.ADRESL],
      pullups: cpu.pullupsOn(), pedPressed: cpu.env.pedPressed,
      buttonHeld: S.holdBtn, buttonFault: S.buttonFault,
      sensors: [0,1,2,3].map(ch => {
        const k = Object.keys(AP).find(k => anOf(k) === ch);
        return { requested: AP[k].v, effective: cpu.env.volts[ch], fault: S.faults[ch], approach: apName[k] };
      })
    };
  },
  setSensor(ch, voltage) {
    if (!Number.isInteger(ch) || ch < 0 || ch > 3 || !Number.isFinite(voltage)) return;
    const k = Object.keys(AP).find(k => anOf(k) === ch);
    if (k) setV(k, voltage);
  },
  holdButton(pressed) {
    S.holdBtn = !!pressed; $('hold').checked = S.holdBtn; btnChanged();
  }
});

drawBoard();
buildLabTools();
setV('W', 2.0); setV('N', 2.0); setV('E', 0.2); setV('S', 2.0);
loadHexText(DEMO_HEX, 'demo');
requestAnimationFrame(frame);
}




