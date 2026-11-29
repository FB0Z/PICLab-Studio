

// PICLab Studio — virtual mixed-signal oscilloscope / logic analyser.
// Load after board-instruments.js (saved as board.js). No dependencies.
// Trace timestamps are emulator instruction-boundary times, not physical Q-cycle timing.
// Digital channels represent driven GPIO outputs (null = input/high impedance).
// RB0 contact is the ideal switch state, not a measured floating pin voltage.
(() => {
  'use strict';
  const bridge=window.PICLabHardware;
  const main=document.querySelector('main');
  if (!main || !bridge?.subscribeScope || !bridge?.scopeSample) {
    console.warn('Virtual instruments require the updated board.js.'); return;
  }
  const channels=[
    ['RD7','Main red'],['RD6','Main amber'],['RD5','Main green'],
    ['RD4','Side red'],['RD3','Side amber'],['RD2','Side green'],
    ['RD0','Pedestrian green'],['RE0','Pedestrian green'],['RB2','Pedestrian green'],
    ['RD1','Pedestrian red'],['RE1','Pedestrian red'],['RB3','Pedestrian red'],
    ['RB4','WAIT 1'],['RB5','WAIT 2'],['RB6','WAIT 3'],['RB7','WAIT 4'],
    ['RB0 switch','Contact (0 = pressed)'],
    ['AN0','Main sensor 1'],['AN1','Side sensor 1'],['AN2','Main sensor 2'],['AN3','Side sensor 2']
  ];
  const analog=i=>i>=17;
  const LIMIT=30000, MAX_CHANNELS=8;
  let points=[], dropped=0, epoch=null, frozen=null, selected=new Set([2,5,6,16,17,18]);
  let range=60, cursorA=0.25, cursorB=0.75, measurement=2;
  const colors=['#67e8a5','#fbbf65','#7dd3fc','#c4b5fd','#fb8198','#6ee7dc','#e8de79','#94a3ff'];
  const same=(a,b)=>a.length===b.length && a.every((v,i)=>Object.is(v,b[i]));
  function capture(s) {
    if (s.epoch!==epoch || (points.length&&s.t<points.at(-1).t)) {
      epoch=s.epoch; points=[]; dropped=0;
    }
    if (points.length&&same(points.at(-1).values,s.values)) return;
    points.push(s);
    if(points.length>LIMIT){points.splice(0,5000);dropped+=5000;}
  }
  capture(bridge.scopeSample());
  bridge.subscribeScope(capture);
  const style=document.createElement('style');
  style.textContent=`#scopeLab .scope-controls{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:12px 0}
  #scopeLab .scope-controls label{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  #scopeLab .scope-channel-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:5px 12px;margin:10px 0}
  #scopeLab .scope-channel-grid label{display:flex;align-items:center;gap:7px;font-size:13px;min-height:28px}
  #scopeLab .scope-screen{background:#111820;border:1px solid #354352;border-radius:10px;padding:8px;overflow:hidden}
  #scopeCanvas{display:block;width:100%;height:440px;touch-action:pan-y}
  #scopeLab .scope-cursors{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin:12px 0}
  #scopeLab .scope-cursors label{display:grid;gap:4px;font-size:13px}
  #scopeLab .scope-cursors input{width:100%;accent-color:var(--blue)}
  #scopeLab .scope-readings{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-top:10px}
  #scopeLab .scope-reading{border:1px solid var(--line);padding:9px;border-radius:8px;overflow-wrap:anywhere}
  #scopeLab .scope-reading small{display:block;color:var(--mute)}
  #scopeLab .scope-reading b{font-family:ui-monospace,monospace;font-size:14px}
  #scopeLab .scope-state{color:var(--mute);font-size:13px}
  #scopeLab button:disabled{opacity:.5;cursor:not-allowed}
  @media(max-width:560px){#scopeCanvas{height:390px}}`;
  document.head.appendChild(style);
  const panel=document.createElement('section');panel.id='scopeLab';panel.className='card wide';
  panel.innerHTML=`<h2>Virtual oscilloscope &amp; logic analyser</h2>
  <p class="note">Probe individual lamp outputs, pedestrian switch contact and four external sensor voltages. Digital inputs / high-impedance outputs appear as dashed X traces. No physical electrical waveform is measured.</p>
  <div class="scope-controls"><label>Time window <select id="scopeRange">
  <option value="0.0001">100 µs</option><option value="0.001">1 ms</option><option value="0.01">10 ms</option><option value="0.1">100 ms</option><option value="1">1 s</option><option value="5">5 s</option><option value="10">10 s</option><option value="30">30 s</option><option value="60" selected>60 s</option><option value="120">120 s</option></select></label>
  <button type="button" id="scopeFreeze">Freeze capture</button><button type="button" id="scopeClear">Clear capture</button><button type="button" id="scopeExport">Export CSV</button><span id="scopeState" class="scope-state" aria-live="polite"></span></div>
  <details open><summary>Select up to 8 channels (all channels are recorded)</summary><div class="scope-channel-grid" id="scopeChannels"></div></details>
  <div class="scope-screen"><canvas id="scopeCanvas" role="img" aria-label="Waveform display showing simulated voltage and logic level against time"></canvas></div>
  <div class="scope-cursors"><label>Cursor A <input id="scopeA" type="range" min="0" max="1000" value="250" aria-label="Cursor A position"><span id="scopeATime"></span></label><label>Cursor B <input id="scopeB" type="range" min="0" max="1000" value="750" aria-label="Cursor B position"><span id="scopeBTime"></span></label></div>
  <div class="scope-controls"><label>Measure digital channel <select id="scopeMeasure"></select></label><span class="note">Latest complete pulse or period within the visible capture.</span></div>
  <div class="scope-readings" id="scopeReadings"></div><p class="note" id="scopeCursorValues"></p>
  <p class="note">Freeze holds the instrument view, not the CPU. Use the main Pause control to stop firmware. A reset starts a new live capture; frozen captures remain available until resumed. No data are invented before the first retained sample. Waveform timestamps are instruction-boundary approximations; sensor noise is updated by the board model, not continuously. CCP/PWM hardware is not yet emulated.</p>`;
  const timeline=document.getElementById('tl')?.closest('section');
  main.insertBefore(panel,timeline?.parentElement===main?timeline:null);
  const $=id=>document.getElementById(id), canvas=$('scopeCanvas'), ctx=canvas.getContext('2d');
  const choices=[];
  channels.forEach(([pin,role],i)=>{
    const label=document.createElement('label'), input=document.createElement('input');
    input.type='checkbox';input.checked=selected.has(i);input.dataset.channel=i;
    label.append(input,document.createTextNode(`${pin} · ${role}`));$('scopeChannels').append(label);choices.push(input);
    input.addEventListener('change',()=>{
      if(input.checked&&selected.size<MAX_CHANNELS)selected.add(i);else selected.delete(i);
      refreshChoices();draw();
    });
    if(!analog(i)){const op=document.createElement('option');op.value=i;op.textContent=`${pin} · ${role}`;$('scopeMeasure').append(op);}
  });
  function refreshChoices(){choices.forEach((input,i)=>{input.checked=selected.has(i);input.disabled=!input.checked&&selected.size>=MAX_CHANNELS;});}
  $('scopeMeasure').value=measurement;refreshChoices();
  $('scopeMeasure').addEventListener('change',e=>{measurement=+e.target.value;draw();});
  $('scopeRange').addEventListener('change',e=>{range=+e.target.value;draw();});
  $('scopeA').addEventListener('input',e=>{cursorA=+e.target.value/1000;draw();});
  $('scopeB').addEventListener('input',e=>{cursorB=+e.target.value/1000;draw();});
  const view=()=>frozen||{points, dropped, ...bridge.scopeSample()};
  $('scopeFreeze').addEventListener('click',()=>{
    if(frozen)frozen=null;else frozen={...view(),points:points.slice()};
    $('scopeFreeze').textContent=frozen?'Resume live capture':'Freeze capture';
    draw();
  });
  $('scopeClear').addEventListener('click',()=>{
    frozen=null;points=[];dropped=0;capture(bridge.scopeSample());$('scopeFreeze').textContent='Freeze capture';draw();
  });
  function bounds(v){const end=Math.max(0,v.t);return {start:Math.max(0,end-range),end,span:Math.min(range,end)||range};}
  function firstAfter(list,t){let lo=0,hi=list.length;while(lo<hi){const mid=(lo+hi)>>1;if(list[mid].t<=t)lo=mid+1;else hi=mid;}return lo;}
  function stateAt(list,t){return list[firstAfter(list,t)-1]?.values||null;}
  function formatTime(t){if(!Number.isFinite(t))return '—';const a=Math.abs(t);return a===0?'0 s':a<.001?(t*1e6).toFixed(3)+' µs':a<1?(t*1e3).toFixed(3)+' ms':t.toFixed(6)+' s';}
  function pulses(list,i,start,end){
    let prev=stateAt(list,start)?.[i]??null, edge=null, lastRise=null, high=null,low=null,period=null;
    for(let k=firstAfter(list,start);k<list.length&&list[k].t<=end;k++){
      const {t,values}=list[k],v=values[i];if(v===prev)continue;
      if(v===null||prev===null){edge=null;lastRise=null;}
      else{
        if(edge!==null&&t>edge){if(prev===1)high=t-edge;else low=t-edge;}
        edge=t;
        if(v===1){if(lastRise!==null&&t>lastRise)period=t-lastRise;lastRise=t;}
      }
      prev=v;
    }
    return {high,low,period};
  }
  const readings=['Cursor Δt','1 / Δt (cursor interval)','HIGH pulse','LOW pulse','Period (rising edges)','Frequency (measured)'];
  const output=readings.map(label=>{const box=document.createElement('div');box.className='scope-reading';const s=document.createElement('small'),b=document.createElement('b');s.textContent=label;box.append(s,b);$('scopeReadings').append(box);return b;});
  const hz=t=>t>0?(1/t).toLocaleString('en-GB',{maximumFractionDigits:3})+' Hz':'—';
  function draw(){
    if(!ctx)return;
    const v=view(), list=v.points, {start,end,span}=bounds(v), ids=[...selected].sort((a,b)=>a-b);
    const W=canvas.clientWidth,H=canvas.clientHeight;if(!W||!H)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    if(canvas.width!==Math.round(W*dpr)||canvas.height!==Math.round(H*dpr)){canvas.width=Math.round(W*dpr);canvas.height=Math.round(H*dpr);}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);ctx.fillStyle='#111820';ctx.fillRect(0,0,W,H);
    const left=W<450?82:128,right=12,top=26,bottom=24,plotW=Math.max(1,W-left-right),plotH=H-top-bottom;
    const rowH=plotH/Math.max(1,ids.length),x=t=>left+(t-start)/span*plotW;
    ctx.font='11px ui-monospace,monospace';ctx.lineWidth=1;ctx.textBaseline='middle';
    for(let j=0;j<=10;j++){
      const xx=left+j/10*plotW;ctx.strokeStyle='#2e3a46';ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,H-bottom);ctx.stroke();
      if(j%2===0){ctx.fillStyle='#b8c4d1';ctx.textAlign=j===10?'right':j===0?'left':'center';ctx.fillText(formatTime(start+j/10*span),xx,H-10);}
    }
    ctx.textAlign='left';
    if(!ids.length){ctx.fillStyle='#b8c4d1';ctx.fillText('Select a channel to display.',left,top+18);}
    ids.forEach((id,row)=>{
      const y0=top+row*rowH,y1=y0+rowH,margin=Math.min(9,rowH*.18),height=rowH-margin*2;
      const y=value=>value===null?y0+rowH/2:y1-margin-(analog(id)?value/5:value)*height;
      const color=colors[row];ctx.fillStyle=color;ctx.fillText(channels[id][0],4,y0+rowH*.28);
      ctx.fillStyle='#a5b1bf';if(W>=450)ctx.fillText(analog(id)?'0–5 V':'0 / 1 / X',4,y0+rowH*.65);
      ctx.strokeStyle='#354352';ctx.beginPath();ctx.moveTo(0,y1);ctx.lineTo(W,y1);ctx.stroke();
      if(analog(id)){ctx.setLineDash([3,4]);ctx.strokeStyle='#536070';for(const threshold of [.5,1.4]){ctx.beginPath();ctx.moveTo(left,y(threshold));ctx.lineTo(W-right,y(threshold));ctx.stroke();}ctx.setLineDash([]);}
      let i=firstAfter(list,start)-1;
      if(i<0)i=0;
      ctx.save();ctx.beginPath();ctx.rect(left,y0,plotW,rowH);ctx.clip();
      for(;i<list.length&&list[i].t<=end;i++){
        const value=list[i].values[id], t0=Math.max(start,list[i].t),t1=Math.min(end,list[i+1]?.t??end);
        if(t1<t0)continue;
        ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.setLineDash(value===null?[4,4]:[]);
        ctx.beginPath();ctx.moveTo(x(t0),y(value));ctx.lineTo(x(t1),y(value));ctx.stroke();
        if(list[i+1]&&list[i+1].t<=end&&list[i+1].values[id]!==value){const next=list[i+1].values[id];ctx.setLineDash(value===null||next===null?[3,3]:[]);ctx.beginPath();ctx.moveTo(x(t1),y(value));ctx.lineTo(x(t1),y(next));ctx.stroke();}
      }
      ctx.restore();ctx.setLineDash([]);
    });
    const ta=start+cursorA*(end-start),tb=start+cursorB*(end-start);
    for(const [t,color,name] of [[ta,'#f0abfc','A'],[tb,'#fcd34d','B']]){const xx=x(t);ctx.strokeStyle=color;ctx.setLineDash([5,3]);ctx.beginPath();ctx.moveTo(xx,top-4);ctx.lineTo(xx,H-bottom);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle=color;ctx.fillText(name,Math.min(W-10,xx+3),12);}
    $('scopeATime').textContent=formatTime(ta);$('scopeBTime').textContent=formatTime(tb);
    const delta=Math.abs(tb-ta),p=pulses(list,measurement,start,end);
    [formatTime(delta),hz(delta),formatTime(p.high),formatTime(p.low),formatTime(p.period),hz(p.period)].forEach((s,i)=>output[i].textContent=s);
    const av=stateAt(list,ta),bv=stateAt(list,tb),repr=(values,id)=>!values?'—':values[id]===null?'X':analog(id)?values[id].toFixed(3)+' V':String(values[id]);
    $('scopeCursorValues').textContent=ids.map(id=>`${channels[id][0]}: A ${repr(av,id)} / B ${repr(bv,id)}`).join(' · ');
    $('scopeState').textContent=`${frozen?'FROZEN':'LIVE'} · ${v.firmware} · ${list.length.toLocaleString()} changes · ${v.dropped.toLocaleString()} discarded · t=${formatTime(v.t)}`;
  }
  const csvCell=x=>{let s=String(x??'X');if(/^[=+@\-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  $('scopeExport').addEventListener('click',()=>{
    const v=view();const header=['epoch','firmware','oscillator_hz','time_s','cycles',...channels.map(c=>c.join(' '))];
    const rows=[header,...v.points.map(p=>[p.epoch,p.firmware,p.fosc,p.t,p.cycles,...p.values])];
    // Mark capture end even if the signal never changed again.
    if(v.points.length&&v.t>v.points.at(-1).t)rows.push([v.epoch,v.firmware,v.fosc,v.t,v.cycles,...v.points.at(-1).values]);
    const blob=new Blob([rows.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='piclab-waveforms.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  // Read-only helpers useful for integration tests, never modify CPU state.
  window.PICLabInstruments=Object.freeze({getCapture:()=>{const v=view();return {...v,points:v.points.map(p=>({...p,values:p.values.slice()}))};},measure:(i)=>{const v=view(),b=bounds(v);return pulses(v.points,i,b.start,b.end);}});
  draw();setInterval(()=>{if(!document.hidden)draw();},200);window.addEventListener('resize',draw);
})();




