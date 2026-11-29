



// PICLab Studio — independent automated firmware test lab (v1).
// Load after pic18.js, demo-hex.js and board.js. No packages/server required.
(function (root) {
  'use strict';
  const PRESETS = ['Empty roads','All sensors active','Main road only','Side road only',
    'Pedestrian request','Repeated pedestrian requests','Sensor stuck high','Button stuck pressed'];
  const LIMIT = 1000;
  function rng(seed) {
    let n = seed >>> 0;
    return () => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296; };
  }
  // The existing emulator calls Math.random directly. Seed only synchronous
  // emulator work, restoring the original function before yielding to the UI.
  function withRandom(random, fn) {
    const old = Math.random;
    Math.random = random;
    try { return fn(); } finally { Math.random = old; }
  }
  function scenario(index, seed, seconds, onV, offV) {
    const caseSeed = (seed + Math.imul(index + 1, 0x9e3779b1)) >>> 0;
    const random = rng(caseSeed), events = [];
    const name = PRESETS[index] || `Random traffic ${index - PRESETS.length + 1}`;
    // Inputs change every half-second. Presets model fixed demand rather than
    // vehicle departure dynamics; random cases independently change each sensor.
    let previous;
    for (let k = 0; k < seconds * 2; k++) {
      let present = [false,false,false,false], pressed = false;
      switch (index) {
        case 0: break;
        case 1: present.fill(true); break;
        case 2: present = [true,false,true,false]; break;
        case 3: present = [false,true,false,true]; break;
        case 4: present.fill(true); pressed = k === 4; break;
        case 5: present.fill(true); pressed = k >= 4 && k % 8 === 4; break;
        case 6: present[1] = true; break;
        case 7: present.fill(true); pressed = k >= 4; break;
        default:
          present = present.map(() => random() < 0.5);
          pressed = random() < 0.15;
      }
      const volts = present.map(p => p ? onV : offV);
      if (index === 6) volts[1] = 5;
      const signature = JSON.stringify([volts,pressed]);
      if (signature !== previous) events.push({t:k/2,volts,pressed});
      previous = signature;
    }
    return {index, name, seed:caseSeed, events};
  }
  function snapshot(cpu) {
    const R = cpu.constructor.REG;
    return {pc:cpu.pc, cycles:cpu.cycles, latb:cpu.ram[R.LATB], latd:cpu.ram[R.LATD],
      late:cpu.ram[R.LATE], trisa:cpu.ram[R.TRISA], trisb:cpu.ram[R.TRISB],
      trisd:cpu.ram[R.TRISD], trise:cpu.ram[R.TRISE], adcon1:cpu.ram[R.ADCON1],
      volts:cpu.env.volts.slice(0,4), pressed:cpu.env.pedPressed};
  }
  function lamps(cpu) {
    const pin = (p,b) => cpu.outHigh(p,b);
    return {main:pin(3,5), side:pin(3,2), ped:[pin(3,0),pin(4,0),pin(1,2)],
      mainRed:pin(3,7), sideRed:pin(3,4)};
  }
  function createCase(CPU, hex, cfg, spec) {
    const random = rng(spec.seed ^ 0xa5a5a5a5);
    const cpu = withRandom(random, () => {
      const c = new CPU();
      c.crystalHz = cfg.crystalMHz * 1e6;
      c.ramInit = cfg.ramInit;
      // Set initial inputs before reset so RB0 starts at the right level.
      c.env.volts.splice(0,4,...spec.events[0].volts);
      c.env.pedPressed = spec.events[0].pressed;
      c.loadHex(hex);
      return c;
    });
    const result = {index:spec.index,name:spec.name,seed:spec.seed,status:'running',
      simulatedSeconds:0,oscillatorHz:cpu.foscHz,observed:{main:false,side:false,ped:[false,false,false]},
      warnings:[],warningCount:0,firstFailure:null,inputs:spec.events};
    let eventIndex = 0;
    const end = Math.ceil(cfg.seconds * cpu.fcy);
    function fail(code, detail) {
      if (!result.firstFailure) result.firstFailure = {code,detail,t:cpu.time,...snapshot(cpu)};
    }
    function observe() {
      const l = lamps(cpu), p = l.ped.some(Boolean);
      result.observed.main ||= l.main; result.observed.side ||= l.side;
      l.ped.forEach((v,i) => { result.observed.ped[i] ||= v; });
      if (l.main && l.side) fail('SAFE-001','Main and side green simultaneously');
      else if ((l.main || l.side) && p) fail('SAFE-002','Vehicle and pedestrian green simultaneously');
      else if (p && !(l.mainRed && l.sideRed)) fail('SAFE-003','Pedestrian green without both vehicle red outputs');
    }
    cpu.onOutput = observe;
    cpu.onEvent = e => {
      if (e.kind === 'warning') {
        result.warningCount++;
        if (result.warnings.length < 30) result.warnings.push(e);
      }
      if (e.kind === 'reset') fail('CPU-RESET',e.detail);
      if (e.kind === 'error') fail('CPU-ERROR',e.detail);
    };
    observe();
    function advance(maxCycles = 20000) {
      if (result.status !== 'running') return result;
      withRandom(random, () => {
        const stop = Math.min(end,cpu.cycles + maxCycles);
        while (cpu.cycles < stop && !result.firstFailure) {
          while (eventIndex < spec.events.length && cpu.cycles >= Math.ceil(spec.events[eventIndex].t * cpu.fcy)) {
            const ev = spec.events[eventIndex++];
            cpu.env.volts.splice(0,4,...ev.volts); cpu.env.pedPressed = ev.pressed;
            cpu.inputsChanged();
          }
          const before = cpu.cycles;
          cpu.step();
          if (cpu.halted || cpu.cycles <= before) fail('CPU-HALT',cpu.haltReason || 'CPU made no progress');
        }
      });
      result.simulatedSeconds = cpu.time;
      if (result.firstFailure) result.status = 'failure';
      else if (cpu.cycles >= end) result.status = 'no-conflict-observed';
      return result;
    }
    return {result,advance};
  }
  function validate(cfg) {
    const between = (n,min,max) => Number.isFinite(n) && n >= min && n <= max;
    if (!Number.isInteger(cfg.count) || !between(cfg.count,1,LIMIT)) throw Error('Choose 1–1000 scenarios.');
    if (!Number.isInteger(cfg.seconds) || !between(cfg.seconds,3,120)) throw Error('Choose 3–120 whole seconds per scenario.');
    if (!Number.isInteger(cfg.seed) || !between(cfg.seed,0,4294967295)) throw Error('Enter a 32-bit unsigned seed.');
    if (!between(cfg.crystalMHz,0.032,40)) throw Error('Crystal must be between 0.032 and 40 MHz.');
    if (!between(cfg.onV,0,5) || !between(cfg.offV,0,5) || cfg.onV <= 1.4 || cfg.offV >= 0.5) throw Error('Use present voltage >1.4 V and empty voltage <0.5 V, both within 0–5 V.');
    if (!['zero','random'].includes(cfg.ramInit)) throw Error('Invalid RAM setting.');
  }
  const api = {scenario,createCase,validate};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;
  root.PICLabTestEngine = api;
  const $ = id => document.getElementById(id);
  const panel = document.createElement('section');
  panel.className = 'card wide';
  panel.id = 'batchLab';
  panel.innerHTML = `<h2>Automated firmware test lab</h2>
    <p class="note">Independent CPU instances. Tests the uploaded HEX (or built-in demo), without modifying the live board. This checks selected safety properties, not complete coursework compliance.</p>
    <div class="row"><label>Test firmware <input id="batchHex" type="file" accept=".hex,.txt"></label><button id="batchDemo">Use demo</button><span id="batchName" class="mono">Built-in demo</span></div>
    <div class="row" style="margin-top:10px">
      <label>Scenarios <input id="batchCount" type="number" min="1" max="1000" value="8" style="width:75px"></label>
      <label>Seconds each <input id="batchSeconds" type="number" min="3" max="120" value="30" style="width:75px"></label>
      <label>Seed <input id="batchSeed" type="number" min="0" max="4294967295" value="12345" style="width:110px"></label>
      <label>Power-on RAM <select id="batchRam"><option value="random">Seeded random</option><option value="zero">Zero</option></select></label>
    </div>
    <p class="note">Uses the crystal and sensor voltages from Board settings when you press Run. First eight cases are fixed scenarios; additional cases use random traffic. Start small; high clock frequencies and long runs can be expensive.</p>
    <div class="row"><button id="batchRun" class="primary">Run tests</button><button id="batchStop" disabled>Stop</button><button id="batchExport" disabled>Export JSON</button></div>
    <progress id="batchProgress" value="0" max="1" style="width:100%;margin-top:12px"></progress>
    <p id="batchStatus" role="status" aria-live="polite">Not tested.</p>
    <div style="overflow:auto;max-height:420px"><table class="pins mono" style="width:100%"><thead><tr><th>Scenario</th><th>Result</th><th>Simulated s</th><th>Greens seen M/S/P*</th><th>Details</th></tr></thead><tbody id="batchResults"></tbody></table></div>
    <p class="note">* P means any pedestrian green. No conflict observed is not a pass certification; missing phases may mean insufficient test duration or demand. Failures stop that scenario at the first detected violation. Warnings are included in the report.</p>`;
  document.querySelector('main').appendChild(panel);
  let hex = root.DEMO_HEX, name = 'Built-in demo', busy = false, cancel = false, report = null;
  function status(s) { $('batchStatus').textContent = s; }
  function setBusy(v) {
    busy = v;
    for (const id of ['batchHex','batchDemo','batchCount','batchSeconds','batchSeed','batchRam','batchRun']) $(id).disabled = v;
    $('batchStop').disabled = !v; $('batchExport').disabled = v || !report;
  }
  $('batchHex').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f || busy) return;
    setBusy(true); $('batchStop').disabled = true;
    try {
      const text = await f.text();
      const c = new root.PIC18(); c.loadHex(text);
      hex = text; name = f.name; $('batchName').textContent = name;
      status('Firmware selected. Ready to test.');
    } catch (err) { status(`Upload rejected: ${err.message}. Previous selection retained.`); }
    finally { e.target.value = ''; setBusy(false); }
  });
  $('batchDemo').addEventListener('click',() => { hex = root.DEMO_HEX; name = 'Built-in demo'; $('batchName').textContent = name; status('Demo selected.'); });
  $('batchStop').addEventListener('click',() => { cancel = true; status('Stopping…'); });
  const yieldUI = () => new Promise(resolve => setTimeout(resolve,0));
  function addRow(r) {
    const tr = document.createElement('tr');
    const values = [r.name, r.status === 'failure' ? 'FAILURE' : r.status === 'cancelled' ? 'Stopped' : 'No conflict observed',
      r.simulatedSeconds.toFixed(3), [r.observed.main,r.observed.side,r.observed.ped.some(Boolean)].map(v=>v?'Y':'—').join(' / '),
      r.firstFailure ? `${r.firstFailure.code} at ${r.firstFailure.t.toFixed(6)} s: ${r.firstFailure.detail}` : `${r.warningCount} warnings`];
    for (const value of values) { const td = document.createElement('td'); td.textContent = value; tr.appendChild(td); }
    $('batchResults').appendChild(tr);
  }
  $('batchRun').addEventListener('click',async () => {
    if (busy) return;
    const cfg = {count:Number($('batchCount').value),seconds:Number($('batchSeconds').value),seed:Number($('batchSeed').value),
      ramInit:$('batchRam').value,crystalMHz:Number($('xtal').value),onV:Number($('vOn').value),offV:Number($('vOff').value)};
    try { validate(cfg); if (typeof hex !== 'string') throw Error('Select HEX firmware first.'); }
    catch(err) { status(err.message); return; }
    cancel = false;
    report = {schema:'piclab-batch-v1',firmware:name,settings:cfg,results:[],status:'running',
      limitations:'Instruction-boundary emulator, ideal voltages, finite input scenarios. No electrical or hardware certification. Same firmware, emulator version, settings and seed required to reproduce.'};
    setBusy(true); $('batchResults').textContent = ''; $('batchProgress').max = cfg.count; $('batchProgress').value = 0;
    try {
      // Non-cryptographic fallback identifies firmware when file:// disallows subtle crypto.
      let hash = 2166136261; for (let i=0;i<hex.length;i++) hash = Math.imul(hash ^ hex.charCodeAt(i),16777619);
      report.firmwareFingerprint = `fnv1a32-${(hash>>>0).toString(16).padStart(8,'0')}`;
      let failures = 0;
      for (let i=0;i<cfg.count && !cancel;i++) {
        const spec = scenario(i,cfg.seed,cfg.seconds,cfg.onV,cfg.offV);
        const test = createCase(root.PIC18,hex,cfg,spec);
        while (test.result.status === 'running' && !cancel) {
          const start = performance.now();
          do { test.advance(); } while (test.result.status === 'running' && performance.now()-start < 12);
          $('batchProgress').value = i + Math.min(1,test.result.simulatedSeconds/cfg.seconds);
          status(`Scenario ${i+1}/${cfg.count}: ${spec.name} — ${test.result.simulatedSeconds.toFixed(1)}/${cfg.seconds} s; ${failures} failures so far`);
          await yieldUI();
        }
        if (test.result.status === 'running') test.result.status = 'cancelled';
        if (test.result.status === 'failure') failures++;
        report.results.push(test.result); addRow(test.result);
        if (test.result.status !== 'cancelled') $('batchProgress').value = i+1;
      }
      report.status = cancel ? 'cancelled' : 'completed';
      const finished = report.results.filter(r=>r.status !== 'cancelled');
      status(`${cancel?'Stopped':'Finished'}: ${finished.length}/${cfg.count} scenarios completed, ${failures} with detected failures. Results are observations, not a safety certificate.`);
    } catch(err) { report.status = 'engine-error'; report.error = String(err.message || err); status(`Test engine error: ${report.error}`); }
    finally { setBusy(false); }
  });
  $('batchExport').addEventListener('click',() => {
    if (!report || busy) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a = document.createElement('a'); a.href=url; a.download='piclab-batch-report.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
})(typeof window !== 'undefined' ? window : globalThis);