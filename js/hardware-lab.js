



// PICLab Studio — live hardware inspector for the 40-pin PIC18F452 DIP package.
// Pin numbers: Microchip PIC18FXX2 datasheet DS39564C, DIP pin diagram.
// Board assignments: M21403 coursework 2026–27, page 4.
// Load after board.js. Reads snapshots only; inputs use existing board controls.
(() => {
  'use strict';
  const bridge = window.PICLabHardware;
  if (!bridge || !document.querySelector('main')) {
    console.warn('Hardware lab needs the updated board.js.');
    return;
  }
  const names = ['MCLR/VPP','RA0/AN0','RA1/AN1','RA2/AN2/VREF−','RA3/AN3/VREF+',
    'RA4/T0CKI','RA5/AN4/SS/LVDIN','RE0/RD/AN5','RE1/WR/AN6','RE2/CS/AN7',
    'VDD','VSS','OSC1/CLKI','OSC2/CLKO/RA6','RC0/T1OSO/T1CKI','RC1/T1OSI/CCP2',
    'RC2/CCP1','RC3/SCK/SCL','RD0/PSP0','RD1/PSP1','RD2/PSP2','RD3/PSP3',
    'RC4/SDI/SDA','RC5/SDO','RC6/TX/CK','RC7/RX/DT','RD4/PSP4','RD5/PSP5',
    'RD6/PSP6','RD7/PSP7','VSS','VDD','RB0/INT0','RB1/INT1','RB2/INT2',
    'RB3/CCP2','RB4','RB5/PGM','RB6/PGC','RB7/PGD'];
  const assigned = {
    RA0:'Main road sensor 1', RA1:'Side road sensor 1', RA2:'Main road sensor 2', RA3:'Side road sensor 2',
    RB0:'Shared pedestrian buttons', RB2:'Pedestrian green', RB3:'Pedestrian red',
    RB4:'WAIT light RB4',RB5:'WAIT light RB5',RB6:'WAIT light RB6',RB7:'WAIT light RB7',
    RD0:'Pedestrian green',RD1:'Pedestrian red',RD2:'Side road green',RD3:'Side road amber',
    RD4:'Side road red',RD5:'Main road green',RD6:'Main road amber',RD7:'Main road red',
    RE0:'Pedestrian green',RE1:'Pedestrian red'
  };
  const channels = {RA0:0,RA1:1,RA2:2,RA3:3,RA5:4,RE0:5,RE1:6,RE2:7};
  const vPlus = new Set([1,3,5,8,10,11,12,13,15]);
  const vMinus = new Set([8,11,12,13,15]);
  const pins = names.map((name,i) => {
    const gpio = name === 'OSC2/CLKO/RA6' ? 'RA6' : name.match(/^R[A-E][0-7]/)?.[0];
    const ch = channels[gpio];
    return {number:i+1,name,gpio,ch,port:gpio?'ABCDE'.indexOf(gpio[1]):null,
      bit:gpio?Number(gpio[2]):null,role:assigned[gpio]||'',
      expected:ch>=0&&ch<4?'analog':gpio==='RB0'?'input':assigned[gpio]?'output':null};
  });
  const hex = n => '0x'+n.toString(16).toUpperCase().padStart(2,'0');
  function inspect(pin,s) {
    const warnings=[];
    let mode='Special',state='—',tone='special',note='Not electrically simulated.';
    if(pin.name==='VDD') {mode='Supply';state='5 V nominal';note='Ideal supply assumption; no current or supply faults modelled.';}
    else if(pin.name==='VSS') {mode='Ground';state='0 V nominal';note='Ideal ground reference.';}
    else if(pin.number===1){mode='Reset / programming';note='Use the main Reset control. MCLR voltage and programming circuitry are not modelled.';}
    else if(pin.number===13 || (pin.number===14&&!['EC-IO','RC-IO'].includes(s.oscillator))){
      mode='Clock';state=(s.fosc/1e6).toFixed(3)+' MHz FOSC';note='Configured oscillator frequency, not a measured waveform.';
    } else if(pin.gpio) {
      const mask=1<<pin.bit, input=!!(s.tris[pin.port]&mask), latch=!!(s.lat[pin.port]&mask);
      const analog=pin.ch!==undefined&&!!(s.analogMask&(1<<pin.ch));
      const pcfg=s.adcon1&15;
      const ref=(pin.ch===3&&vPlus.has(pcfg))?'VREF+':(pin.ch===2&&vMinus.has(pcfg))?'VREF−':null;
      mode=input?(ref|| (analog?'Analogue input':'Digital input')):'Digital output';
      if(!input){
        state=latch?'HIGH':'LOW';tone=latch?'high':'low';
        note='Driven logic level in the emulator; not a measured pin voltage.';
        if(pin.gpio==='RA4'&&latch){state='Latch HIGH';tone='unknown';note='RA4 has an open-drain output; the emulator does not model the external pull-up.';}
        if(analog) warnings.push('Analogue configuration remains active; digital PORT reads can be disabled.');
      } else if(analog){
        state=pin.ch<4?s.sensors[pin.ch].effective.toFixed(2)+' V':'Not wired';tone='analog';
        note='External sensor voltage in the idealised model; not an ADC conversion result.';
      } else if(pin.gpio==='RB0'){
        state=s.pedPressed?'LOW':s.pullups?'HIGH':'Floating';tone=s.pedPressed?'low':s.pullups?'high':'unknown';
        note='Active-low switch; released level depends on the internal PORTB pull-up.';
      } else if(pin.ch<4){
        state=s.sensors[pin.ch].effective.toFixed(2)+' V external';tone='unknown';
        note='Digital input reading is not sampled here; avoid consuming the emulator’s random input state.';
      } else {state='Not sampled';tone='unknown';note='No live PORT read performed; actual input logic is not measured.';}
      if(pin.expected==='analog'){
        if(!input) warnings.push('Sensor pin is an OUTPUT: possible contention with the external sensor.');
        else if(ref) warnings.push('Sensor pin is configured as an ADC voltage reference.');
        else if(!analog) warnings.push('Sensor pin is not configured as an analogue input. Check ADCON1.');
      }
      if(pin.expected==='input'){
        if(!input) warnings.push('Button pin is an OUTPUT: pressing a real switch may short a driven HIGH to ground.');
        else if(!s.pullups) warnings.push('Internal PORTB pull-ups disabled; the board has no external button pull-up.');
      }
      if(pin.expected==='output'&&input) warnings.push('Required lamp pin is configured as an input.');
      if(pin.gpio==='RB5'&&s.lvp) warnings.push('LVP is enabled; RB5/PGM may be unavailable as ordinary GPIO on hardware.');
      return {mode,state,tone,note,warnings,input,latch,analog};
    }
    return {mode,state,tone,note,warnings};
  }
  const style=document.createElement('style');
  style.textContent=`
    #hwLab .hw-layout{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:20px;align-items:start}
    #hwLab .hw-chip{display:grid;grid-template-columns:minmax(0,1fr) 72px minmax(0,1fr);gap:4px;align-items:stretch}
    #hwLab .hw-side{display:grid;gap:3px}
    #hwLab .hw-body{border-radius:13px;background:#282d33;color:#e0e4e8;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:12px 4px;overflow:hidden;border:2px solid #48505a}
    #hwLab .hw-notch{height:18px;width:32px;border-radius:0 0 50% 50%;background:#68717b}
    #hwLab .hw-mark{writing-mode:vertical-rl;transform:rotate(180deg);font-weight:700;letter-spacing:2px;white-space:nowrap}
    #hwLab .hw-pin{min-height:33px;display:grid;grid-template-columns:2ch minmax(0,1fr);align-items:center;gap:5px;text-align:left;padding:4px 6px;font:12px/1.2 ui-monospace,monospace;border-left:4px solid var(--line)}
    #hwLab .hw-pin[data-tone=high]{border-left-color:#23a55a} #hwLab .hw-pin[data-tone=low]{border-left-color:#858e9a}
    #hwLab .hw-pin[data-tone=analog]{border-left-color:#4285f4} #hwLab .hw-pin[data-tone=unknown]{border-left-color:#d9a033}
    #hwLab .hw-pin[data-warning=true]{color:var(--warn)} #hwLab .hw-pin[aria-pressed=true]{outline:2px solid var(--blue);outline-offset:-2px}
    #hwLab .hw-pin span:last-child{overflow-wrap:anywhere} #hwLab .hw-num{color:var(--mute)}
    #hwLab .hw-detail{border:1px solid var(--line);border-radius:10px;padding:14px;background:var(--bg);position:sticky;top:100px}
    #hwLab .hw-grid{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 12px;margin:12px 0;font-size:14px} #hwLab .hw-grid dt{color:var(--mute)} #hwLab .hw-grid dd{margin:0;overflow-wrap:anywhere}
    #hwLab .hw-warn{color:var(--warn);margin:6px 0;padding-left:20px;font-size:14px}
    #hwLab .hw-readout{font-size:22px;font-weight:600;overflow-wrap:anywhere} #hwLab .hw-registers{font:13px/1.7 ui-monospace,monospace;overflow-wrap:anywhere}
    #hwLab .hw-control{border-top:1px solid var(--line);padding-top:12px;margin-top:12px} #hwLab input[type=range]{width:100%}
    @media(max-width:760px){#hwLab .hw-layout{grid-template-columns:1fr}#hwLab .hw-detail{position:static}#hwLab .hw-chip{grid-template-columns:minmax(0,1fr) 48px minmax(0,1fr)}}
  `;
  document.head.appendChild(style);
  const panel=document.createElement('section');panel.id='hwLab';panel.className='card wide';
  panel.innerHTML=`<h2>Interactive hardware lab · PIC18F452</h2>
    <p class="note">40-pin DIP, top view. Select any pin to inspect its configuration. Green edge = driven HIGH, grey = LOW, blue = analogue, amber = uncertain; amber text = configuration warning. This is a logical pinout, not a circuit or damage simulator.</p>
    <div class="hw-layout" style="margin-top:14px">
      <div class="hw-chip"><div class="hw-side" id="hwLeft"></div><div class="hw-body"><div class="hw-notch"></div><div class="hw-mark">PIC18F452</div><small>DIP-40</small></div><div class="hw-side" id="hwRight"></div></div>
      <div class="hw-detail"><h3 id="hwTitle" style="margin:0"></h3><div class="note" id="hwRole"></div><div class="hw-readout" id="hwState"></div>
        <dl class="hw-grid" id="hwFields"></dl><p class="note" id="hwNote"></p><ul class="hw-warn" id="hwWarnings"></ul>
        <div class="hw-control" id="hwSensorControl" hidden><label for="hwVoltage">Requested sensor voltage</label><input id="hwVoltage" type="range" min="0" max="5" step="0.05"><div class="row"><button id="hwAbsent">No vehicle</button><button id="hwPresent">Vehicle present</button></div><p class="note" id="hwSensorHint"></p></div>
        <div class="hw-control" id="hwButtonControl" hidden><label><input id="hwHold" type="checkbox"> Hold pedestrian button</label><p class="note" id="hwButtonHint"></p></div>
        <div class="hw-control"><strong>Live ADC registers</strong><div class="hw-registers" id="hwAdc"></div><p class="note">Result registers are shared across all channels; they may contain a previous conversion.</p></div>
      </div>
    </div><p class="note" id="hwSummary"></p>`;
  const timeline=document.getElementById('tl')?.closest('section');
  document.querySelector('main').insertBefore(panel,timeline?.parentElement===document.querySelector('main')?timeline:null);
  const $=id=>document.getElementById(id), buttons=[];
  let selected=1;
  function select(index){selected=index;refresh(true);}
  for(const pin of pins){
    const btn=document.createElement('button');btn.type='button';btn.className='hw-pin';btn.dataset.pin=pin.number;
    btn.innerHTML=`<span class="hw-num">${pin.number}</span><span></span>`;
    btn.addEventListener('click',()=>select(pin.number-1));buttons[pin.number-1]=btn;
  }
  buttons.slice(0,20).forEach(b=>$('hwLeft').appendChild(b));
  buttons.slice(20).reverse().forEach(b=>$('hwRight').appendChild(b));
  const voltage=$('hwVoltage');let sliding=false;
  voltage.addEventListener('pointerdown',()=>sliding=true);
  window.addEventListener('pointerup',()=>sliding=false);window.addEventListener('pointercancel',()=>sliding=false);
  voltage.addEventListener('input',()=>{const ch=pins[selected].ch;if(ch<4)bridge.setSensor(ch,Number(voltage.value));refresh(false);});
  $('hwAbsent').addEventListener('click',()=>{bridge.setSensor(pins[selected].ch,Number($('vOff')?.value||0.2));refresh(true);});
  $('hwPresent').addEventListener('click',()=>{bridge.setSensor(pins[selected].ch,Number($('vOn')?.value||2));refresh(true);});
  $('hwHold').addEventListener('change',e=>{bridge.holdButton(e.target.checked);refresh(true);});
  function refresh(force){
    const s=bridge.snapshot(); const states=pins.map(pin=>inspect(pin,s));
    for(let i=0;i<pins.length;i++){
      const p=pins[i],v=states[i],b=buttons[i];
      const label=p.gpio||p.name;
      const suffix=v.state==='HIGH'?' H':v.state==='LOW'?' L':v.tone==='analog'&&p.ch<4?' '+s.sensors[p.ch].effective.toFixed(2)+'V':'';
      const text=label+suffix;
      if(b.lastLabel!==text){b.lastElementChild.textContent=text;b.lastLabel=text;}
      b.dataset.tone=v.tone;b.dataset.warning=String(v.warnings.length>0);b.setAttribute('aria-pressed',String(i===selected));
      b.title=`Pin ${p.number}: ${p.name} · ${p.role||v.mode} · ${v.state}`;
    }
    const p=pins[selected],v=states[selected];
    $('hwTitle').textContent=`Pin ${p.number} · ${p.name}`;
    $('hwRole').textContent=p.role||'No coursework signal assigned';
    $('hwState').textContent=v.state;
    const fields=[['Mode',v.mode]];
    if(v.input!==undefined) fields.push(['TRIS'+p.gpio[1]+'.'+p.bit,v.input?'1 · input':'0 · output'],['LAT'+p.gpio[1]+'.'+p.bit,v.latch?'1':'0']);
    if(p.ch!==undefined)fields.push(['ADC channel','AN'+p.ch],['PCFG',String(s.adcon1&15).padStart(2,'0')+' (decimal)']);
    if(p.expected)fields.push(['Expected',p.expected==='analog'?'Analogue input':p.expected==='input'?'Digital input':'Active-high output']);
    const fieldKey=JSON.stringify(fields);
    if($('hwFields').dataset.key!==fieldKey){$('hwFields').dataset.key=fieldKey;$('hwFields').replaceChildren(...fields.flatMap(([k,val])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=val;return[dt,dd];}));}
    $('hwNote').textContent=v.note;
    const warnKey=JSON.stringify(v.warnings);
    if($('hwWarnings').dataset.key!==warnKey){$('hwWarnings').dataset.key=warnKey;$('hwWarnings').replaceChildren(...v.warnings.map(w=>{const li=document.createElement('li');li.textContent=w;return li;}));}
    $('hwSensorControl').hidden=!(p.ch<4);$('hwButtonControl').hidden=p.gpio!=='RB0';
    if(p.ch<4){const sensor=s.sensors[p.ch];if(force||!sliding)voltage.value=sensor.requested;
      $('hwSensorHint').textContent=`${sensor.approach} · requested ${sensor.requested.toFixed(2)} V · effective ${sensor.effective.toFixed(2)} V · fault: ${sensor.fault}. Automatic traffic can change the sensor.`;}
    if(p.gpio==='RB0'){$('hwHold').checked=s.buttonHeld;$('hwButtonHint').textContent=`Effective switch: ${s.pedPressed?'pressed':'released'} · fault: ${s.buttonFault}.`;}
    const adcResult=s.adcon1&0x80?((s.adresh&3)<<8)|s.adresl:(s.adresh<<2)|(s.adresl>>6);
    $('hwAdc').textContent=`ADCON0 ${hex(s.adcon0)} · ADCON1 ${hex(s.adcon1)} · selected AN${(s.adcon0>>3)&7} · ADC ${s.adcon0&1?'ON':'OFF'} · ${s.adcon0&4?'converting':'idle'} · ADRESH ${hex(s.adresh)} · ADRESL ${hex(s.adresl)} · decoded ${adcResult}/1023`;
    $('hwSummary').textContent=`${s.firmware} · ${s.time.toFixed(3)} simulated s · ${s.halted?'halted':s.running?'running':'paused'} · ${states.filter(v=>v.warnings.length).length} pins with configuration warnings. Snapshots are sampled, not exhaustive monitoring.`;
  }
  refresh(true);
  setInterval(()=>{if(!document.hidden)refresh(false);},200);
})();




