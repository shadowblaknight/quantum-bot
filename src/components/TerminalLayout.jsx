/* eslint-disable */
import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import './QuantumCommand.css';

// ── Seeded RNG ────────────────────────────────────────────────────────────────
function rng32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Color palette ─────────────────────────────────────────────────────────────
const C = {
  bg:'#020408', s1:'#060C12', s2:'#0A1520', b:'#152030', b2:'#1C2E42',
  t:'#C8D8E8', t2:'#7A9AB5', t3:'#3A5570',
  gold:'#C89820', gold2:'#F0BC28',
  green:'#22A060', green2:'#2ECC80', red:'#C03040', red2:'#E04050',
  blue3:'#3AA0D8', ml2:'#9070E0', teal2:'#22A090', warn2:'#D0A030',
};

// ── Specialists config ────────────────────────────────────────────────────────
const SPECS = [
  { key:'gold-specialist',     label:'GS1', sym:'XAUUSD', tf:'H+M · Frankfurt+NY ORB',  color:C.gold,  seed:101, wr:61.3, pf:1.19, trades:346, sessions:['FRANKFURT 07:00','NY 13:30'], day:true },
  { key:'nas100-specialist',   label:'NAS', sym:'NAS100', tf:'AMD · TJR BOS FVG',         color:C.blue3, seed:303, wr:59.7, pf:2.51, trades:72,  sessions:['ASIAN 02:00','LONDON 07:00','NY 13:30'], day:false },
  { key:'ger40-bg-specialist', label:'GER', sym:'GER40',  tf:'15m FVG · Tue+Thu only',   color:C.teal2, seed:404, wr:64.1, pf:1.73, trades:52,  sessions:['FRANKFURT 08:00'],              day:false, dayOnly:true },
];

// ── Helpers ───────────────────────────────────────────────────────────────────
const fmt     = (n, d=2) => n == null || isNaN(n) ? '—' : Number(n).toFixed(d);
const fmtMony = n => n == null ? '—' : (n >= 0 ? '+$' : '-$') + Math.abs(n).toFixed(2);
const fmtTime = ts => !ts ? '—' : new Date(ts).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hour12:false});
const fmtDate = ts => {
  if (!ts) return '—';
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return fmtTime(ts);
  return d.toLocaleDateString('en-GB',{day:'2-digit',month:'short'});
};

function activePosFor(positions, key) {
  return (positions || []).find(p => {
    const c = (p.comment || '').toLowerCase();
    if (!c.includes('qb-v20-')) return false;
    if (key === 'gold-specialist-2')   return c.includes('gs2');
    if (key === 'gold-specialist')     return !c.includes('gs2') && /xau|gold/.test((p.symbol||'').toLowerCase());
    if (key === 'nas100-specialist')   return /nas|us100|ustec/.test((p.symbol||'').toLowerCase());
    if (key === 'ger40-bg-specialist') return /ger|dax|de40/.test((p.symbol||'').toLowerCase());
    return false;
  });
}

function todayPnLFor(ledger, key) {
  const today = new Date().toISOString().slice(0,10);
  return (ledger||[])
    .filter(t => t.template===key && t.closedAt && new Date(t.closedAt).toISOString().slice(0,10)===today)
    .reduce((s,t) => s+(t.finalPnL||0), 0);
}

// ── Canvas drawing (module-level, no React deps) ──────────────────────────────
function sizeCv(canvas, wrap) {
  const dpr = window.devicePixelRatio || 1;
  const W = wrap?.clientWidth || 300;
  const H = wrap?.clientHeight || 100;
  const pw = Math.round(W * dpr);
  const ph = Math.round(H * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [ctx, W, H];
}

function drawFTMO(canvas, daily, total) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.offsetWidth || 240;
  const cssH = canvas.offsetHeight || 110;
  const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw; canvas.height = ph;
    canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = cssW, H = cssH;
  ctx.clearRect(0,0,W,H);
  const pi = Math.PI;

  function arc(cx, cy, r, pct, color, label, val, sub) {
    const s = 2.3, span = (0.84+2*pi-s);
    ctx.beginPath(); ctx.arc(cx, cy, r, s, s+span);
    ctx.strokeStyle = C.b2; ctx.lineWidth = 7; ctx.lineCap = 'round'; ctx.stroke();
    if (pct > 0) {
      ctx.beginPath(); ctx.arc(cx, cy, r, s, s + span * Math.min(pct, 1));
      ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 10; ctx.stroke();
      ctx.shadowBlur = 0;
    }
    // Warn dot (75% of arc = 3% of 4%)
    const wA = s + span * 0.75;
    ctx.beginPath(); ctx.arc(cx+Math.cos(wA)*r, cy+Math.sin(wA)*r, 3, 0, 2*pi);
    ctx.fillStyle = C.warn2; ctx.fill();
    // Block dot (100% of arc = 4%)
    const bA = s + span * 0.99;
    ctx.beginPath(); ctx.arc(cx+Math.cos(bA)*r, cy+Math.sin(bA)*r, 3, 0, 2*pi);
    ctx.fillStyle = C.red2; ctx.fill();
    ctx.fillStyle = C.t3; ctx.font = 'bold 7px JetBrains Mono'; ctx.textAlign = 'center';
    ctx.fillText(label, cx, cy-9);
    ctx.fillStyle = color; ctx.font = 'bold 12px JetBrains Mono';
    ctx.fillText(val, cx, cy+4);
    ctx.fillStyle = C.t3; ctx.font = '6px Inter';
    ctx.fillText(sub, cx, cy+15);
  }
  arc(65,  55, 40, daily/4,  C.green2, 'DAILY', daily.toFixed(2)+'%', 'of 4%');
  arc(175, 55, 40, total/8.5, C.blue3,  'TOTAL', total.toFixed(2)+'%', 'of 8.5%');
  ctx.fillStyle = C.warn2; ctx.font = '6px Inter'; ctx.textAlign = 'left';
  ctx.fillText('● WARN', 10, H-5);
  ctx.fillStyle = C.red2;
  ctx.fillText('● BLOCK', 60, H-5);
}

function drawEquityCurve(canvas, wrap, ledger) {
  const [ctx, W, H] = sizeCv(canvas, wrap);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  ctx.fillStyle=C.t3; ctx.font='7px Inter'; ctx.textAlign='center';
  ctx.fillText('CUMULATIVE P&L', W/2, 10);

  const SPEC_COL={'gold-specialist':C.gold,'nas100-specialist':C.blue3,'ger40-bg-specialist':C.teal2};
  const closed=(ledger||[]).filter(t=>t.closedAt&&t.finalPnL!=null).sort((a,b)=>(a.closedAt||0)-(b.closedAt||0));

  if(closed.length===0){
    ctx.fillStyle=C.t2; ctx.font='9px JetBrains Mono'; ctx.textAlign='center';
    ctx.fillText('NO TRADES YET', W/2, H/2);
    return;
  }

  const PAD={l:48,r:12,t:20,b:18};
  let cum=0;
  const pts=closed.map(t=>{cum+=t.finalPnL;return{v:cum,color:SPEC_COL[t.template]||C.t2};});
  const allVals=[0,...pts.map(p=>p.v)];
  const rawMn=Math.min(...allVals),rawMx=Math.max(...allVals);
  const pad=(rawMx-rawMn)*0.08+5;
  const mn=rawMn-pad,mx=rawMx+pad;
  const n=pts.length;
  const toX=i=>PAD.l+i*(W-PAD.l-PAD.r)/(n||1);
  const toY=v=>H-PAD.b-(v-mn)/(mx-mn||1)*(H-PAD.t-PAD.b);

  for(let g=0;g<=4;g++){
    const v=mn+(mx-mn)*g/4,y=toY(v);
    ctx.beginPath();ctx.moveTo(PAD.l,y);ctx.lineTo(W-PAD.r,y);
    ctx.strokeStyle=C.b;ctx.lineWidth=.5;ctx.stroke();
    ctx.fillStyle=C.t3;ctx.font='7px JetBrains Mono';ctx.textAlign='right';
    ctx.fillText((v>=0?'+':'')+v.toFixed(0),PAD.l-4,y+3);
  }

  const zeroY=toY(0);
  if(zeroY>PAD.t&&zeroY<H-PAD.b){
    ctx.beginPath();ctx.moveTo(PAD.l,zeroY);ctx.lineTo(W-PAD.r,zeroY);
    ctx.strokeStyle=C.t3;ctx.lineWidth=.5;ctx.setLineDash([3,3]);ctx.stroke();ctx.setLineDash([]);
  }

  let px=toX(0),py=toY(0);
  pts.forEach((pt,i)=>{
    const x=toX(i+1),y=toY(pt.v);
    ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(x,y);
    ctx.strokeStyle=pt.color;ctx.lineWidth=1.8;ctx.stroke();
    px=x;py=y;
  });

  ctx.beginPath();
  ctx.moveTo(toX(0),toY(0));
  pts.forEach((pt,i)=>ctx.lineTo(toX(i+1),toY(pt.v)));
  ctx.lineTo(px,H-PAD.b);ctx.lineTo(toX(0),H-PAD.b);ctx.closePath();
  const lastV=pts[pts.length-1]?.v||0;
  const gr=ctx.createLinearGradient(0,PAD.t,0,H-PAD.b);
  gr.addColorStop(0,lastV>=0?'rgba(34,160,96,.14)':'rgba(192,48,64,.14)');
  gr.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=gr;ctx.fill();

  ctx.fillStyle=C.t3;ctx.font='7px Inter';ctx.textAlign='right';
  ctx.fillText(`${n} trades`,W-PAD.r,PAD.t+8);

  ctx.beginPath();ctx.arc(px,py,3,0,Math.PI*2);
  ctx.fillStyle=lastV>=0?C.green2:C.red2;
  ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=6;ctx.fill();ctx.shadowBlur=0;

  [{color:C.gold,name:'GS1'},{color:C.blue3,name:'NAS'},{color:C.teal2,name:'GER'}].forEach((l,i)=>{
    ctx.fillStyle=l.color;ctx.fillRect(PAD.l+8+i*32,PAD.t,14,2);
    ctx.fillStyle=C.t3;ctx.font='7px Inter';ctx.textAlign='left';ctx.fillText(l.name,PAD.l+8+i*32,PAD.t+10);
  });
}

function drawAtomFrame(canvas, wrap, angle) {
  const W = wrap?.clientWidth||400, H = wrap?.clientHeight||300;
  if (canvas.width!==W || canvas.height!==H) { canvas.width=W; canvas.height=H; }
  const ctx = canvas.getContext('2d');
  const cx=W/2, cy=H/2-8, sz=Math.min(W,H);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  const rings=[
    {rx:sz*.38,ry:sz*.14,rot:0,          col:C.blue3, sp:1,   dot:C.gold2},
    {rx:sz*.33,ry:sz*.13,rot:Math.PI/3,  col:C.ml2,   sp:-.7, dot:C.green2},
    {rx:sz*.27,ry:sz*.11,rot:2*Math.PI/3,col:C.teal2, sp:1.3, dot:C.blue3},
    {rx:sz*.20,ry:sz*.08,rot:Math.PI,    col:C.t3,    sp:-.5, dot:C.warn2},
  ];
  rings.forEach(ring => {
    ctx.save(); ctx.translate(cx,cy); ctx.rotate(ring.rot);
    ctx.beginPath(); ctx.ellipse(0,0,ring.rx,ring.ry,0,0,Math.PI*2);
    ctx.strokeStyle=ring.col; ctx.lineWidth=.8; ctx.globalAlpha=.4; ctx.stroke(); ctx.globalAlpha=1;
    const a=angle*ring.sp, dx=Math.cos(a)*ring.rx, dy=Math.sin(a)*ring.ry;
    ctx.beginPath(); ctx.arc(dx,dy,3,0,Math.PI*2);
    ctx.fillStyle=ring.dot; ctx.shadowColor=ring.dot; ctx.shadowBlur=12; ctx.fill(); ctx.shadowBlur=0;
    ctx.restore();
  });
  const cg=ctx.createRadialGradient(cx,cy,0,cx,cy,24);
  cg.addColorStop(0,'rgba(58,160,216,.9)'); cg.addColorStop(.5,'rgba(42,128,184,.3)'); cg.addColorStop(1,'rgba(42,128,184,0)');
  ctx.beginPath(); ctx.arc(cx,cy,24,0,Math.PI*2); ctx.fillStyle=cg; ctx.fill();
  ctx.beginPath(); ctx.arc(cx,cy,9,0,Math.PI*2);
  ctx.fillStyle=C.blue3; ctx.shadowColor=C.blue3; ctx.shadowBlur=22; ctx.fill(); ctx.shadowBlur=0;
  ctx.fillStyle=C.t2; ctx.font='700 10px JetBrains Mono'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText('JARVIS',cx,cy); ctx.textBaseline='alphabetic';
  const p=.5+.5*Math.sin(angle*2);
  ctx.beginPath(); ctx.arc(cx,cy,36+p*5,0,Math.PI*2);
  ctx.strokeStyle=`rgba(58,160,216,${.08+.08*p})`; ctx.lineWidth=1; ctx.stroke();
}

function drawRadar(canvas, wrap, perf) {
  const [ctx, W, H] = sizeCv(canvas, wrap);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  const cx=W/2, cy=H/2+5, R=Math.min(W,H)/2-28, n=5;
  const axes=['WIN RATE','PROF FACTOR','VOLUME','R-MULTIPLE','CONSISTENCY'];
  const specs=[
    {name:'GS1',col:C.gold,  vals:[.613,.595,1.0,.71,.72]},
    {name:'NAS',col:C.blue3, vals:[.597,1.0, .21,.95,.80]},
    {name:'GER',col:C.teal2, vals:[.641,.865,.15,.75,.88]},
  ];
  // Update WR and PF axes from live perf where available
  specs.forEach(sp => {
    const k = sp.name==='GS1'?'gold-specialist':sp.name==='NAS'?'nas100-specialist':'ger40-bg-specialist';
    const wr = perf?.[k]?.winRate;
    const pf = perf?.[k]?.profitFactor;
    if (wr != null) sp.vals[0] = Math.min(wr/100, 1);
    if (pf != null) sp.vals[1] = Math.min(pf/3, 1); // normalise 0–3 → 0–1
  });
  for (let r=1;r<=4;r++) {
    ctx.beginPath();
    for (let i=0;i<n;i++) {
      const a=i*2*Math.PI/n-Math.PI/2;
      i===0?ctx.moveTo(cx+Math.cos(a)*R*r/4,cy+Math.sin(a)*R*r/4):ctx.lineTo(cx+Math.cos(a)*R*r/4,cy+Math.sin(a)*R*r/4);
    }
    ctx.closePath(); ctx.strokeStyle=C.b2; ctx.lineWidth=.5; ctx.stroke();
  }
  for (let i=0;i<n;i++) {
    const a=i*2*Math.PI/n-Math.PI/2;
    ctx.beginPath(); ctx.moveTo(cx,cy); ctx.lineTo(cx+Math.cos(a)*R,cy+Math.sin(a)*R);
    ctx.strokeStyle=C.b2; ctx.lineWidth=.5; ctx.stroke();
    ctx.fillStyle=C.t3; ctx.font='6px Inter'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText(axes[i],cx+Math.cos(a)*(R+14),cy+Math.sin(a)*(R+14));
  }
  specs.forEach(sp => {
    ctx.beginPath();
    sp.vals.forEach((v,i)=>{const a=i*2*Math.PI/n-Math.PI/2;i===0?ctx.moveTo(cx+Math.cos(a)*R*v,cy+Math.sin(a)*R*v):ctx.lineTo(cx+Math.cos(a)*R*v,cy+Math.sin(a)*R*v);});
    ctx.closePath(); ctx.strokeStyle=sp.col; ctx.lineWidth=1.5; ctx.stroke();
    ctx.fillStyle=sp.col+'40'; ctx.fill();
  });
  specs.forEach((sp,i)=>{
    ctx.fillStyle=sp.col; ctx.fillRect(8,H-46+i*11,14,2);
    ctx.fillStyle=C.t3; ctx.font='7px Inter'; ctx.textAlign='left'; ctx.textBaseline='alphabetic';
    ctx.fillText(sp.name,26,H-40+i*11);
  });
}

function drawCalendar(canvas, wrap, ledger) {
  const [ctx, W, H] = sizeCv(canvas, wrap);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  ctx.fillStyle=C.t3; ctx.font='8px JetBrains Mono'; ctx.textAlign='center';
  const now = new Date();
  const monthStr = now.toLocaleString('en-US',{month:'long',year:'numeric'}).toUpperCase();
  ctx.fillText('P&L CALENDAR — '+monthStr, W/2, 13);
  const days=['M','T','W','T','F','S','S'];
  const cW=(W-30)/7, rH=(H-28)/5;
  // Build day → P&L from real ledger
  const dayPnl = {};
  (ledger||[]).forEach(t => {
    if (!t.closedAt || t.finalPnL == null) return;
    const d = new Date(t.closedAt);
    if (d.getMonth()!==now.getMonth() || d.getFullYear()!==now.getFullYear()) return;
    const k = d.getDate();
    dayPnl[k] = (dayPnl[k]||0) + t.finalPnL;
  });
  days.forEach((d,i)=>{ctx.fillStyle=C.t3;ctx.font='7px Inter';ctx.textAlign='center';ctx.fillText(d,18+i*cW+cW/2,26);});
  const daysInMonth = new Date(now.getFullYear(),now.getMonth()+1,0).getDate();
  // First day of month
  const firstDay = new Date(now.getFullYear(),now.getMonth(),1).getDay();
  const startCol = firstDay===0?6:firstDay-1; // Mon-based
  let d=1;
  for (let row=0;row<5;row++) for (let col=0;col<7;col++) {
    const cellIdx=row*7+col;
    if (cellIdx<startCol||d>daysInMonth) continue;
    const x=18+col*cW, y=28+row*rH;
    const p = dayPnl[d] ?? null;
    ctx.fillStyle = p==null ? C.b : (p===0 ? C.b : (p>0 ? `rgba(34,160,96,${.15+Math.min(Math.abs(p)/200,.8)*.55})` : `rgba(192,48,64,${.15+Math.min(Math.abs(p)/200,.8)*.55})`));
    ctx.fillRect(x+1,y+1,cW-2,rH-2);
    ctx.fillStyle=C.t3; ctx.font='6px Inter'; ctx.textAlign='left'; ctx.fillText(d,x+3,y+9);
    if (p!=null && p!==0){ctx.fillStyle=p>0?C.green2:C.red2;ctx.font='6px JetBrains Mono';ctx.textAlign='center';ctx.fillText((p>0?'+':'')+p.toFixed(0),x+cW/2,y+rH-3);}
    d++;
  }
}

function drawCompound(canvas, wrap, month, startVal) {
  if (!canvas || !wrap) return;
  const dpr = window.devicePixelRatio || 1;
  const W = wrap?.clientWidth || 300;
  const H = canvas.offsetHeight || 56;
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw; canvas.height = ph;
    canvas.style.width = W + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  const sv = startVal||100000;
  let val=sv; const pts=[val];
  for (let i=1;i<=12;i++) { val*=1.025; pts.push(val); }
  const mn=pts[0], mx=pts[12];
  ctx.beginPath();
  pts.forEach((p,i)=>{const x=8+i*(W-16)/12,y=H-14-(p-mn)/(mx-mn)*(H-22);i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);});
  ctx.strokeStyle=C.gold; ctx.lineWidth=1.5; ctx.stroke();
  const curX=8+month*(W-16)/12, curY=H-14-(pts[month]-mn)/(mx-mn)*(H-22);
  ctx.beginPath(); ctx.arc(curX,curY,4,0,Math.PI*2);
  ctx.fillStyle=C.gold2; ctx.shadowColor=C.gold2; ctx.shadowBlur=8; ctx.fill(); ctx.shadowBlur=0;
  ctx.beginPath();
  pts.slice(0,month+1).forEach((p,i)=>{const x=8+i*(W-16)/12,y=H-14-(p-mn)/(mx-mn)*(H-22);i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);});
  ctx.lineTo(curX,H-14); ctx.lineTo(8,H-14); ctx.closePath();
  ctx.fillStyle='rgba(200,152,32,.12)'; ctx.fill();
  for (let i=0;i<=12;i+=2){ctx.fillStyle=C.t3;ctx.font='6px JetBrains Mono';ctx.textAlign='center';ctx.fillText('M'+i,8+i*(W-16)/12,H-2);}
}

function drawHeatmap(canvas, wrap, ledger) {
  const [ctx, W, H] = sizeCv(canvas, wrap);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  const cols=['GS1','NAS','GER'], rows=['06','07','08','09','10','11','12','13','14','15','16','17'];
  const SPEC_MAP={'GS1':'gold-specialist','NAS':'nas100-specialist','GER':'ger40-bg-specialist'};
  // Build real hourly win-rate from ledger
  const cells={};
  (ledger||[]).forEach(t=>{
    if(!t.closedAt||t.finalPnL==null||!t.template) return;
    const lbl=t.template==='gold-specialist'?'GS1':t.template==='nas100-specialist'?'NAS':t.template==='ger40-bg-specialist'?'GER':null;
    if(!lbl) return;
    const h=new Date(t.closedAt).getUTCHours();
    const k=`${lbl}:${h}`; if(!cells[k]) cells[k]={w:0,n:0};
    cells[k].n++; if(t.finalPnL>0) cells[k].w++;
  });
  const hasData=Object.keys(cells).length>0;
  ctx.fillStyle=C.t3; ctx.font='8px JetBrains Mono'; ctx.textAlign='center';
  ctx.fillText('WIN RATE HEATMAP — HOUR × SPECIALIST'+(hasData?'':' (NO DATA YET)'), W/2, 12);
  const cW=(W-52)/3, rH=(H-24)/12;
  cols.forEach((col,ci)=>{
    ctx.fillStyle=C.t3; ctx.font='7px Inter'; ctx.textAlign='center'; ctx.fillText(col,52+ci*cW+cW/2,23);
    rows.forEach((row,ri)=>{
      const h=parseInt(row), k=`${col}:${h}`, d=cells[k];
      const x=52+ci*cW, y=24+ri*rH;
      if(d&&d.n>=2){
        const v=d.w/d.n;
        ctx.fillStyle=v<.4?`rgba(192,48,64,${.3+v*.8})`:v<.55?`rgba(176,128,32,${.3+v*.5})`:`rgba(34,160,96,${.2+v*.6})`;
        ctx.fillRect(x+1,y+1,cW-2,rH-2);
        ctx.fillStyle=C.t; ctx.font='6px JetBrains Mono'; ctx.textAlign='center';
        ctx.fillText(Math.round(v*100)+'%',x+cW/2,y+rH/2+2);
      } else if(d&&d.n===1){
        ctx.fillStyle=C.b2; ctx.fillRect(x+1,y+1,cW-2,rH-2);
        ctx.fillStyle=C.t3; ctx.font='6px JetBrains Mono'; ctx.textAlign='center';
        ctx.fillText('1t',x+cW/2,y+rH/2+2);
      } else {
        ctx.fillStyle=C.b; ctx.fillRect(x+1,y+1,cW-2,rH-2);
      }
    });
  });
  rows.forEach((row,ri)=>{ctx.fillStyle=C.t3;ctx.font='7px JetBrains Mono';ctx.textAlign='right';ctx.fillText(row+':00',48,24+(ri+.65)*rH);});
  if(!hasData){
    ctx.fillStyle=C.t3; ctx.font='9px JetBrains Mono'; ctx.textAlign='center'; ctx.textBaseline='middle';
    ctx.fillText('ACCUMULATING TRADE DATA…',W/2,H/2+8); ctx.textBaseline='alphabetic';
  }
}

function drawMiniCurve(canvas, pts, color) {
  if (!canvas||!canvas.parentElement) return;
  const dpr=window.devicePixelRatio||1;
  const W=canvas.parentElement.clientWidth||240, H=canvas.offsetHeight||28;
  const pw=Math.round(W*dpr), ph=Math.round(H*dpr);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;canvas.style.width=W+'px';canvas.style.height=H+'px';}
  const ctx=canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle=C.s2; ctx.fillRect(0,0,W,H);
  if (!pts||pts.length<2) {
    ctx.beginPath(); ctx.moveTo(0,H/2); ctx.lineTo(W,H/2);
    ctx.strokeStyle=color+'50'; ctx.lineWidth=.8; ctx.stroke();
    return;
  }
  const mx=Math.max(...pts),mn=Math.min(...pts),range=mx-mn||1;
  ctx.beginPath();
  pts.forEach((p,i)=>{const x=i*(W/(pts.length-1)),y=H-2-(p-mn)/range*(H-4);i===0?ctx.moveTo(x,y):ctx.lineTo(x,y);});
  ctx.strokeStyle=color; ctx.lineWidth=1.2; ctx.stroke();
  ctx.lineTo(W,H); ctx.lineTo(0,H); ctx.closePath(); ctx.fillStyle=color+'28'; ctx.fill();
}

function drawMiniPerf(canvas, wrap, perf) {
  const [ctx, W, H] = sizeCv(canvas, wrap);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  ctx.fillStyle=C.t3; ctx.font='7px JetBrains Mono'; ctx.textAlign='center';
  ctx.fillText('SPECIALIST P&L OVERVIEW', W/2, 10);
  const specs=[
    {key:'gold-specialist',     label:'GS1', col:C.gold},
    {key:'nas100-specialist',   label:'NAS', col:C.blue3},
    {key:'ger40-bg-specialist', label:'GER', col:C.teal2},
  ];
  const bW=(W-24)/3, bH=H-28;
  specs.forEach((sp,i)=>{
    const p=perf?.[sp.key];
    const wr=p?.winRate??null;
    const trades=p?.trades??0;
    const ox=12+i*bW;
    ctx.fillStyle=C.t3;ctx.font='7px Inter';ctx.textAlign='center';
    ctx.fillText(sp.label,ox+bW/2,22);
    if(wr!=null){
      const barH=bH*(wr/100);
      ctx.fillStyle=sp.col+'40';ctx.fillRect(ox+4,H-8-bH,bW-8,bH);
      ctx.fillStyle=sp.col;ctx.fillRect(ox+4,H-8-barH,bW-8,barH);
      ctx.fillStyle=sp.col;ctx.font='bold 9px JetBrains Mono';ctx.textAlign='center';
      ctx.fillText(wr.toFixed(0)+'%',ox+bW/2,H-10-barH-2);
      ctx.fillStyle=C.t3;ctx.font='6px Inter';
      ctx.fillText(trades+'t',ox+bW/2,H-5);
    } else {
      ctx.fillStyle=C.b;ctx.fillRect(ox+4,H-8-bH,bW-8,bH);
      ctx.fillStyle=C.t3;ctx.font='8px JetBrains Mono';ctx.textAlign='center';
      ctx.fillText('—',ox+bW/2,H/2+4);
    }
  });
}

function drawCorrGauge(canvas) {
  if (!canvas||!canvas.parentElement) return;
  const dpr=window.devicePixelRatio||1;
  const W=canvas.parentElement.clientWidth-20||240, H=canvas.offsetHeight||38;
  const pw=Math.round(W*dpr), ph=Math.round(H*dpr);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;canvas.style.width=W+'px';canvas.style.height=H+'px';}
  const ctx=canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle=C.s1; ctx.fillRect(0,0,W,H);
  const exp=.34;
  ctx.fillStyle=C.b; ctx.fillRect(0,H/2-5,W,10);
  const g=ctx.createLinearGradient(0,0,W,0);
  g.addColorStop(0,C.green2); g.addColorStop(.5,C.warn2); g.addColorStop(1,C.red2);
  ctx.fillStyle=g; ctx.fillRect(0,H/2-5,W*exp,10);
  const px=W*exp;
  ctx.beginPath();ctx.moveTo(px,H/2-10);ctx.lineTo(px+5,H/2-18);ctx.lineTo(px-5,H/2-18);ctx.closePath();
  ctx.fillStyle=C.t; ctx.fill();
  ['LOW','MED','HIGH'].forEach((l,i)=>{ctx.fillStyle=C.t3;ctx.font='6px Inter';ctx.textAlign='left';ctx.fillText(l,W*i/3,H-2);});
}

// ── QB Logo SVG ───────────────────────────────────────────────────────────────
function QBLogo() {
  return (
    <svg width="110" height="28" viewBox="0 0 110 28" fill="none" xmlns="http://www.w3.org/2000/svg" style={{flexShrink:0,marginRight:2}}>
      <ellipse cx="14" cy="14" rx="12" ry="12" stroke="#C89820" strokeWidth="1.2" opacity="0.35"/>
      <ellipse cx="14" cy="14" rx="12" ry="5.5" stroke="#C89820" strokeWidth="0.8" opacity="0.5" transform="rotate(-30 14 14)"/>
      <ellipse cx="14" cy="14" rx="12" ry="5.5" stroke="#3AA0D8" strokeWidth="0.8" opacity="0.4" transform="rotate(60 14 14)"/>
      <circle cx="14" cy="14" r="3.2" fill="#C89820"/>
      <circle cx="25.5" cy="10.5" r="1.6" fill="#F0BC28"/>
      <text x="32" y="19" fontFamily="JetBrains Mono,monospace" fontWeight="700" fontSize="13" letterSpacing="2" fill="#C89820">QUANTUM</text>
      <text x="32" y="27" fontFamily="JetBrains Mono,monospace" fontWeight="400" fontSize="7.5" letterSpacing="3.5" fill="#3A5570">BOT  v20</text>
    </svg>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function TerminalLayout({
  positions, quotes, capital, jarvis, ledger, perf, totalPerf, ftmoStatus, gatingRules, onPositionAction,
  accounts, accountStatus, upcomingNews = [], newsStatus = 'clear',
}) {
  const [activeView, setActiveView] = useState('telemetry');
  const [specOn,  setSpecOn]  = useState({gs1:true,nas:true,ger:true});
  const [compound, setCompound] = useState(3);
  const [utc, setUtc] = useState('--:--:-- UTC');
  const [sessions, setSessions] = useState({asian:false,london:false,ny:false});
  const [lotSize,  setLotSize]  = useState(() => parseFloat(localStorage.getItem('qb_lot_size') || '0.01'));
  const [lotInput, setLotInput] = useState(() => parseFloat(localStorage.getItem('qb_lot_size') || '0.01').toFixed(2));
  const [lotSaved, setLotSaved] = useState(false);
  const [lotSizeSP, setLotSizeSP] = useState(() => parseFloat(localStorage.getItem('qb_lot_size_sp') || '6.67'));
  const [lotInputSP, setLotInputSP] = useState(() => parseFloat(localStorage.getItem('qb_lot_size_sp') || '6.67').toFixed(2));
  const [lotSavedSP, setLotSavedSP] = useState(false);

  // ── Live trade settings (backend: settings-store) ───────────────────────────
  // risk% used to be hardcoded in THREE places — this display, the save call
  // (which POSTed to /api/manage, a route that does not exist), and
  // webhook.js. Setting 2% therefore changed nothing anywhere. This is now the
  // single source: read on mount, written through dashboard-feed.
  const [settings, setSettings] = useState(null);
  const [riskInput, setRiskInput] = useState('4.00');
  const [riskSaving, setRiskSaving] = useState(false);
  const [riskSaved, setRiskSaved] = useState(false);
  const [riskErr, setRiskErr] = useState(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/dashboard-feed?action=settings')
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive || !d || !d.settings) return;
        setSettings(d.settings);
        setRiskInput((d.settings.riskPct * 100).toFixed(2));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Every setting goes through here. The store clamps on write, so we always
  // re-render from the RESPONSE — what the bot actually stored, not what was typed.
  const saveSettings = useCallback(async (patch) => {
    setRiskSaving(true); setRiskErr(null);
    try {
      const res = await fetch('/api/dashboard-feed?action=set-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const d = await res.json();
      if (!res.ok || !d.ok || !d.settings) throw new Error(d.error || `HTTP ${res.status}`);
      setSettings(d.settings);
      setRiskInput((d.settings.riskPct * 100).toFixed(2));
      setRiskSaved(true);
      setTimeout(() => setRiskSaved(false), 2500);
    } catch (e) {
      setRiskErr(e.message || 'save failed');
    } finally {
      setRiskSaving(false);
    }
  }, []);

  const saveRisk = useCallback((pctNum) => {
    if (!Number.isFinite(pctNum) || pctNum <= 0) { setRiskErr('invalid risk %'); return; }
    saveSettings({ riskPct: pctNum / 100 });
  }, [saveSettings]);

  // Trail geometry, in ORB-range units measured from the ORB level.
  const trailArm  = settings?.trailArm  ?? 0.75;
  const trailKeep = settings?.trailKeep ?? 0.75;

  // ── HIS STAIRCASE ─────────────────────────────────────────────────────────
  // Clearing rung n parks the stop at rung (n - stairGive); rung stairFinal
  // closes. Rungs are 0.75 x ORB range apart, so rung n sits at 0.75n from
  // the ORB level and the stop lands half a rung behind the last one cleared.
  const isStair    = settings?.exitMode === 'staircase';
  const stairGive  = settings?.stairGive ?? 0.5;
  const stairFinal = settings?.stairFinal ?? 4;
  // FIX 2 / FIX 1, 2026-11-17. stairArm is the profit FROM THE FILL, in ORB
  // ranges, required before any stop move; stairQ is the rung grid the stop
  // steps on. See [[staircase-arm-leak]] and [[staircase-quantisation]].
  const stairArm   = settings?.stairArm ?? 1.25;
  const stairQ     = settings?.stairQ ?? 0.10;
  // * PER-SIGNAL ARM, 2026-11-27. The global stairArm above is the fallback;
  // this map overrides it per GOLD signal. FRB wants to arm LATER (2.00
  // ranges) and NYORB EARLIER (0.50) - the only configuration found that
  // raised big wins AND cut big losses instead of trading one for the other
  // (+20.53 R at R/DD 3.05 -> +31.04 R at R/DD 6.01 over 4.4 yr). LORB and
  // SYD picked opposite ends in the two walk-forward folds, so they are left
  // on the global. An ABSENT key means "use the global", which is why the
  // writer deletes rather than writing a sentinel.
  const stairArmZone = settings?.stairArmZone ?? {};
  const setZoneArm = (z, v) => {
    const next = { ...stairArmZone };
    if (v === null) delete next[z]; else next[z] = v;
    saveSettings({stairArmZone: next});
  };
  const RUNG       = 0.75;                      // the Pine's own TP spacing
  const stairSince = settings?.staircaseSince ?? null;
  // The day he switched is DAY 1, not day 0.
  const stairDays  = stairSince
    ? Math.max(1, Math.floor(
        (Date.now() - new Date(stairSince + 'T00:00:00Z').getTime()) / 86400000) + 1)
    : null;
  // ── THE ONE-SHOT ──────────────────────────────────────────────────────────
  // Stage 1 cuts the risk, the lock fires ONCE and is then frozen, a third is
  // banked at tp1, and no take-profit is ever placed. Distances are in SIGMA
  // (the hour-of-day unit), not ORB range.
  const isOneShot  = settings?.exitMode === 'oneshot';
  const osArm      = settings?.osArm ?? 3.0;
  const osGive     = settings?.osGive ?? 2.0;
  const osS1Arm    = settings?.osS1Arm ?? 1.0;
  const osS1Keep   = settings?.osS1Keep ?? 0.25;
  const osPartPct  = settings?.osPartPct ?? 0.33;

  const MODE_SEQ   = ['ratchet', 'oneshot', 'staircase', 'dladder', 'tp1',
                      'final-tp'];
  const modeLabel  = m => m === 'ratchet' ? 'RATCHET' : m === 'oneshot' ? 'ONE-SHOT'
    : m === 'staircase' ? 'STAIRCASE' : m === 'dladder' ? '$ LADDER'
    : m === 'tp1' ? 'TP1' : 'FINAL TP';
  const modeColor  = m => m === 'ratchet' ? C.green2 : m === 'oneshot' ? C.teal2
    : m === 'staircase' ? C.ml2 : m === 'dladder' ? C.gold
    : m === 'tp1' ? C.gold : C.t3;
  // ★ THE DOLLAR LADDER, 2026-11-28. HIS DESIGN, and the only exit in this
  // panel that is denominated in MONEY rather than in a volatility unit:
  // a rung every dladStep dollars of floating profit, the stop parked at
  // dladLock, the position closed at dladFinal. Measured over 4.4 years his
  // five candidate locks scored $700 +$98,074 / $750 +$97,272 /
  // $800 +$99,297 / $850 +$102,801 / $900 +$107,598 against the staircase's
  // +$87,115 - monotone in the tightness of the giveback - and BOTH
  // walk-forward halves picked $900.
  const isLadder   = settings?.exitMode === 'dladder';
  const dladStep   = settings?.dladStep  ?? 1000;
  const dladLock   = settings?.dladLock  ?? 900;
  const dladFinal  = settings?.dladFinal ?? 3000;
  const tgMode     = settings?.tgMode    ?? 'card';

  // ★★ FIXED LOT UNDER A RISK CEILING, 2026-12-18. HIS CALL: trade a fixed
  // 1.00 lot instead of a risk-derived one, and never lose more than
  // maxRiskUsd on a single trade. The backend resolves it as
  //     lot = min(fixedLot, maxRiskUsd / (stopDistance x $/pt))
  // rounded DOWN to the lot step, so the ceiling can only ever SHRINK the
  // position - it can never size one up. That asymmetry is the whole point:
  // pinning the lot alone would have RAISED his loss, because gold is $100/pt
  // and the live 52pt stop puts 1.00 lot at $5,200 against today's $4,000.
  // ⚠ WHEN lotMode IS 'fixed', riskPct IS INERT. The panel above must say so
  // or he will set 4% and believe it is doing something.
  const lotMode    = settings?.lotMode    ?? 'risk';
  const fixedLot   = settings?.fixedLot   ?? 1.00;
  const maxRiskUsd = settings?.maxRiskUsd ?? 2500;
  const isFixedLot = lotMode === 'fixed';
  // Gold: contractSize 100 -> $100 per point at 1.00 lot. The entry sits
  // max(c2RetestDepth, c2MinBreakStr) x range inside the level, so the real
  // entry-to-stop distance is the Pine c2SLBuf PLUS ~0.26 x range, not c2SLBuf
  // itself. That is why a "25 point stop" bills as ~27-28.
  const GOLD_PER_PT = 100;
  const ceilLot = (stopPts) => {
    const perLot = stopPts * GOLD_PER_PT;
    if (!(perLot > 0)) return 0;
    return Math.floor(Math.min(fixedLot, maxRiskUsd / perLot) / 0.01) * 0.01;
  };

  // Everything downstream sizes off this. Falls back to the store default (4%)
  // until the fetch lands, so the panel does not flash a stale 1%.
  const acctRiskPct = settings?.riskPct ?? 0.04;

  // If RISK_PCT is set in the environment it beats the stored value on every
  // read, so a save here writes Redis, echoes the new number back, and changes
  // NOTHING about live sizing. Showing 'SAVED TO BOT' in that state would be a
  // lie, so the control locks instead and says who is actually in charge.
  const riskLockedByEnv = settings?.riskPctSource === 'env';

  // Canvas refs
  const ftmoRef   = useRef(null);
  const equityRef = useRef(null); const equityWrap = useRef(null);
  const atomRef   = useRef(null); const atomWrap   = useRef(null);
  const radarRef  = useRef(null); const radarWrap  = useRef(null);
  const calRef    = useRef(null); const calWrap    = useRef(null);
  const compRef   = useRef(null); const compWrap   = useRef(null);
  const hmRef     = useRef(null); const hmWrap     = useRef(null);
  const miniPRef  = useRef(null); const miniPWrap  = useRef(null);
  const corrRef   = useRef(null);
  const mcGs1     = useRef(null);
  const mcNas     = useRef(null); const mcGer = useRef(null);
  const rafRef    = useRef(null); const angleRef = useRef(0);

  // ── Derived values ──────────────────────────────────────────────────────────
  const dailyDD  = ftmoStatus?.dailyLossPct ?? 0;
  const totalDD  = ftmoStatus?.totalDDPct   ?? 0;
  const canTrade = ftmoStatus?.canTrade !== false;
  const balance  = ftmoStatus?.debug?.balance ?? capital ?? 0;
  const equity   = ftmoStatus?.debug?.equity  ?? ftmoStatus?.debug?.balance ?? capital ?? 0;
  const ftmoBadge = !canTrade ? 'BLOCK' : dailyDD>=3||totalDD>=7 ? 'WARN' : 'CLEAR';
  const ftmoColor = !canTrade ? C.red2 : dailyDD>=3||totalDD>=7 ? C.warn2 : C.green2;
  const openPos  = (positions||[]).filter(p => /QB-V20-/i.test(p.comment||''));
  const today    = new Date().toISOString().slice(0,10);
  const todayPnl = (ledger||[]).filter(t => t.closedAt && new Date(t.closedAt).toISOString().slice(0,10)===today).reduce((s,t)=>s+(t.finalPnL||0),0);
  const jarvisText = jarvis?.speech ?? jarvis?.text ?? jarvis?.directive ?? 'Monitoring market conditions. Watching for high-probability setups across GS1, NAS and GER specialists.';
  const jarvisScore = jarvis?.score ?? null;
  const jarvisUrgency = (jarvis?.urgency ?? 'nominal').toUpperCase();
  const lastTrade = (ledger||[]).filter(t=>t.closedAt).sort((a,b)=>(b.closedAt||0)-(a.closedAt||0))[0] ?? null;
  const lastSpec = lastTrade ? (lastTrade.template||'').replace('ger40-bg-specialist','GER').replace('nas100-specialist','NAS').replace('gold-specialist','GS1') : null;

  // ── Risk Station calculations ─────────────────────────────────────────────────
  // XAUUSD: 1 standard lot = 100 oz. $1 price move × 100 oz = $100 per lot.
  // GS1 entry->SL = c2SLBuf (76) + the retest depth the entry sits at
  // (c2RetestDepth 0.25 x avg ORB range ~15) = ~80 points. UPDATED 2026-09-22:
  // was 150, the old stop. That number is what the lot is solved from, so a
  // stale one here recommends HALF the real position at the same risk %.
  // GS1 entry->TP1 = 0.75 x range measured from the ORB level, minus the 0.25 x
  // range the entry already sits inside it = 0.5 x range ~= 7.5 points. The old
  // 15 forgot to subtract the retest depth.
  const GS1_SL = 80, GS1_TP = 7.5, POINT_VAL = 100;
  const accEq = equity || capital || 100000;
  const riskAmt = lotSize * GS1_SL * POINT_VAL;
  const rewardAmt = lotSize * GS1_TP * POINT_VAL;
  const rrRatio = rewardAmt / riskAmt;
  const riskPct = (riskAmt / accEq) * 100;
  const ftmoInitBal = balance || capital || 100000;
  const dailyLimit = ftmoInitBal * 0.05;
  const dailyLoss = (ledger||[]).filter(t=>t.closedAt&&new Date(t.closedAt).toISOString().slice(0,10)===today&&(t.finalPnL||0)<0).reduce((s,t)=>s+Math.abs(t.finalPnL||0),0);
  const dailyRemain = Math.max(0, dailyLimit - dailyLoss);
  const budgetPct = (riskAmt / dailyLimit) * 100;
  const recLot = Math.max(0.01, Math.floor((accEq * acctRiskPct) / (GS1_SL * POINT_VAL) * 100) / 100);
  // Trailing stop EV model: 97.5% reach TP1 (BE trigger)
  // Of those: 35% close BE($0), 40% close at TP1-trail (+$15), 15% at TP2-trail (+$30), 10% runner (+$50 avg)
  const trailEV_price = 0.025*(-GS1_SL) + 0.975*(0.35*0 + 0.40*GS1_TP + 0.15*GS1_TP*2 + 0.10*GS1_TP*3.33);
  const trailEVperTrade = trailEV_price * lotSize * POINT_VAL;
  const annualPnL_71  = trailEVperTrade * 71;
  const annualPnL_96  = trailEVperTrade * 96;
  const phase1Months_71 = accEq > 0 ? (accEq * 0.10) / (annualPnL_71 / 12) : 0;
  const phase1Months_96 = accEq > 0 ? (accEq * 0.10) / (annualPnL_96 / 12) : 0;
  const phase2Months_71 = phase1Months_71 / 2;
  const phase2Months_96 = phase1Months_96 / 2;
  const expectedWeekly = trailEVperTrade * (71/52);
  const riskBlock = riskAmt >= dailyRemain || riskPct >= 4.5;
  const riskWarn = !riskBlock && (riskPct >= 2 || budgetPct >= 40);
  const riskColor = riskBlock ? C.red2 : riskWarn ? C.warn2 : C.green2;

  // SP500 risk: US500 pipSize=0.1, dollarPerPipPerLot=0.1 → 0.1/0.1 × 10pip/pt = $1/pt/lot
  const SP500_SL = 150, SP500_TP = 22, SP500_POINT_VAL = 1;
  const riskAmtSP    = lotSizeSP * SP500_SL * SP500_POINT_VAL;
  const rewardAmtSP  = lotSizeSP * SP500_TP * SP500_POINT_VAL;
  const riskPctSP    = (riskAmtSP / accEq) * 100;
  const recLotSP     = Math.max(0.01, Math.floor((accEq * acctRiskPct) / (SP500_SL * SP500_POINT_VAL) * 100) / 100);
  const budgetPctSP  = (riskAmtSP / dailyLimit) * 100;
  const riskBlockSP  = riskAmtSP >= dailyRemain || riskPctSP >= 4.5;
  const riskWarnSP   = !riskBlockSP && (riskPctSP >= 2 || budgetPctSP >= 40);
  const riskColorSP  = riskBlockSP ? C.red2 : riskWarnSP ? C.warn2 : C.blue3;

  // ── Clock ────────────────────────────────────────────────────────────────────
  useEffect(() => {
    const tick = () => {
      const n = new Date();
      const h=String(n.getUTCHours()).padStart(2,'0'), m=String(n.getUTCMinutes()).padStart(2,'0'), s=String(n.getUTCSeconds()).padStart(2,'0');
      setUtc(`${h}:${m}:${s} UTC`);
      const utcH = n.getUTCHours()+n.getUTCMinutes()/60;
      setSessions({ asian:utcH<9||utcH>=21, london:utcH>=7&&utcH<16, ny:utcH>=13.5&&utcH<22 });
    };
    tick(); const id=setInterval(tick,1000); return ()=>clearInterval(id);
  },[]);

  // ── Canvas draw ──────────────────────────────────────────────────────────────
  const drawAll = useCallback(() => {
    if (ftmoRef.current) drawFTMO(ftmoRef.current, dailyDD, totalDD);
    const specPts = key => {
      let c=0; const p=[0];
      (ledger||[]).filter(t=>t.template===key&&t.closedAt&&t.finalPnL!=null)
        .sort((a,b)=>(a.closedAt||0)-(b.closedAt||0)).forEach(t=>{c+=t.finalPnL;p.push(c);});
      return p.length>1?p:null;
    };
    drawMiniCurve(mcGs1.current,specPts('gold-specialist'),C.gold);
    drawMiniCurve(mcNas.current,specPts('nas100-specialist'),C.blue3);
    drawMiniCurve(mcGer.current,specPts('ger40-bg-specialist'),C.teal2);
    drawCorrGauge(corrRef.current);
    if (activeView==='telemetry') drawEquityCurve(equityRef.current, equityWrap.current, ledger);
    if (activeView==='performance') { drawCalendar(calRef.current,calWrap.current,ledger); drawMiniPerf(miniPRef.current,miniPWrap.current,perf); }
    // risk station is pure HTML — no canvas draws needed
    if (activeView==='nexus') drawHeatmap(hmRef.current,hmWrap.current,ledger);
  }, [activeView, dailyDD, totalDD, ledger, perf, compound, equity, newsStatus, ftmoStatus, accountStatus]);

  useLayoutEffect(() => { drawAll(); }, [drawAll]);

  // ── Atom animation loop ──────────────────────────────────────────────────────
  useEffect(() => {
    const loop = () => {
      if (activeView==='jarvis' && atomRef.current && atomWrap.current) {
        drawAtomFrame(atomRef.current, atomWrap.current, angleRef.current);
        angleRef.current += .018;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [activeView]);

  useEffect(() => { window.addEventListener('resize',drawAll); return ()=>window.removeEventListener('resize',drawAll); },[drawAll]);

  // ── Handlers ─────────────────────────────────────────────────────────────────
  const switchView = v => setActiveView(v);
  const togSpec = k => setSpecOn(prev=>({...prev,[k]:!prev[k]}));

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div id="qc-root">

      {/* TOP BAR */}
      <div id="qc-topbar">
        <QBLogo />
        <div className="qc-sep"/>
        <div className="qc-tb-blk">
          <span className={`qc-dot ${accountStatus==='live'?'qc-dot-live':accountStatus==='standby'?'qc-dot-warn':'qc-dot-dead'}`}/>
          <span className="qc-tb-lbl">META</span>
          <span className="qc-tb-val" style={{color:accountStatus==='live'?C.green2:accountStatus==='standby'?C.warn2:C.t3}}>
            {accountStatus==='live'?'LIVE':accountStatus==='standby'?'STANDBY':accountStatus==='loading'?'…':'NO ACCT'}
          </span>
        </div>
        <div className="qc-tb-blk"><span className={`qc-dot ${ftmoStatus!=null?'qc-dot-live':'qc-dot-dead'}`}/><span className="qc-tb-lbl">REDIS</span><span className="qc-tb-val" style={{color:ftmoStatus!=null?C.green2:C.t3}}>{ftmoStatus!=null?'OK':'—'}</span></div>
        <div className="qc-sep"/>
        <div className="qc-tb-blk"><span className="qc-tb-lbl">BAL</span><span className="qc-tb-val qc-mono">{balance>0?`$${Number(balance).toLocaleString('en-US',{minimumFractionDigits:0})}`:'—'}</span></div>
        <div className="qc-tb-blk"><span className="qc-tb-lbl">EQUITY</span><span className="qc-tb-val qc-mono" style={{color:C.green2}}>{equity>0?`$${Number(equity).toLocaleString('en-US',{minimumFractionDigits:0})}`:'—'}</span></div>
        <div className="qc-tb-blk"><span className="qc-tb-lbl">DAILY P&L</span><span className="qc-tb-val qc-mono" style={{color:todayPnl>=0?C.green2:C.red2}}>{fmtMony(todayPnl)}</span></div>
        <div className="qc-sep"/>
        {(accounts||[]).map((a,i)=>(
          <div key={i} className="qc-tb-blk" style={{gap:3}}>
            <span className={`qc-dot ${a.connected?'qc-dot-live':'qc-dot-dead'}`}/>
            <span className="qc-tb-lbl" style={{maxWidth:60,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{(a.name||'ACCT').toUpperCase()}</span>
            {a.connected&&a.balance!=null&&<span className="qc-tb-val qc-mono" style={{color:C.gold}}>{a.currency||'$'}{Number(a.balance).toLocaleString('en-US',{maximumFractionDigits:0})}</span>}
            {!a.connected&&<span className="qc-tb-val" style={{color:C.t3,fontSize:8}}>OFFLINE</span>}
          </div>
        ))}
        <div className="qc-tb-blk"><span className="qc-tb-lbl">FTMO</span><span className="qc-tb-val qc-mono" style={{color:ftmoColor}}>{ftmoBadge}</span></div>
        <div className="qc-tb-blk"><span className="qc-tb-lbl">NEWS</span><span className="qc-tb-val qc-mono" style={{color:newsStatus==='block'?C.red2:newsStatus==='warn'?C.warn2:C.green2}}>{newsStatus==='block'?'BLOCK':newsStatus==='warn'?'WARN':'CLEAR'}</span></div>
        <div className="qc-spacer"/>
        <div className="qc-sessions">
          {[['asian','ASIAN'],['london','LONDON'],['ny','NEW YORK']].map(([k,lbl])=>(
            <div key={k} className={`qc-si${sessions[k]?' active':''}`}>
              <div className={`qc-sess-bar${sessions[k]?' active':''}`}/>
              <span>{lbl}</span>
            </div>
          ))}
        </div>
        <div className="qc-sep"/>
        <span id="qc-time" className="qc-mono">{utc}</span>
      </div>

      {/* MAIN */}
      <div id="qc-main">

        {/* ═══ LEFT PANEL ═══ */}
        <div id="qc-left" className="qc-scroll">

          {/* FTMO */}
          <div className="qc-psec">
            <div className="qc-phdr">
              <span className="qc-phdr-t">FTMO INTELLIGENCE</span>
              <span className={`qc-badge ${!canTrade?'qc-b-block':dailyDD>=3||totalDD>=7?'qc-b-warn':'qc-b-ok'}`}>{ftmoBadge}</span>
            </div>
            <div className="qc-pbody">
              <canvas ref={ftmoRef} width={240} height={108} style={{display:'block',margin:'4px auto'}}/>
              <div className="qc-ftmo-grid">
                <div className="qc-fstat"><div className="qc-fs-l">DAILY DD</div><div className="qc-fs-v" style={{color:dailyDD>=4?C.red2:dailyDD>=3?C.warn2:C.green2}}>{dailyDD.toFixed(2)}%</div><div className="qc-fs-s">block @4.00%</div></div>
                <div className="qc-fstat"><div className="qc-fs-l">TOTAL DD</div><div className="qc-fs-v" style={{color:totalDD>=8.5?C.red2:totalDD>=7?C.warn2:C.green2}}>{totalDD.toFixed(2)}%</div><div className="qc-fs-s">block @8.50%</div></div>
                <div className="qc-fstat"><div className="qc-fs-l">SAFE BUDGET</div><div className="qc-fs-v qc-mono">{balance>0?`$${((0.04-dailyDD/100)*balance).toFixed(0)}`:'—'}</div><div className="qc-fs-s">today remaining</div></div>
                <div className="qc-fstat"><div className="qc-fs-l">PROFIT PACE</div><div className="qc-fs-v qc-mono" style={{color:C.green2}}>{equity>0&&balance>0?((equity/balance-1)*100).toFixed(2)+'%':'—'}</div><div className="qc-fs-s">target 10%/30d</div></div>
                <div className="qc-fstat"><div className="qc-fs-l">MIN DAYS</div><div className="qc-fs-v qc-mono">4 req</div><div className="qc-fs-s">FTMO minimum</div></div>
                <div className="qc-fstat"><div className="qc-fs-l">DAYS REM</div><div className="qc-fs-v qc-mono">30d</div><div className="qc-fs-s">challenge window</div></div>
              </div>
              <div className="qc-worst"><span style={{color:C.t2}}>WORST-CASE:</span> 3 losses @1R = <span className="qc-mono" style={{color:C.warn2}}>~-$450 · 0.45% daily</span></div>
            </div>
          </div>

          {/* JARVIS */}
          <div className="qc-psec">
            <div className="qc-phdr">
              <span className="qc-phdr-t">JARVIS DIRECTIVE</span>
              <span className="qc-badge qc-b-ok">{canTrade?'NOMINAL':'BLOCKED'}</span>
            </div>
            <div className="qc-pbody">
              <div className="qc-jdir">
                <div className="qc-jdir-l">ACTIVE DIRECTIVE</div>
                <div className="qc-jdir-t">{String(jarvisText).slice(0,200)}</div>
                <div className="qc-jdir-m">
                  <span className="qc-jscore">SCORE: {jarvisScore!=null?`${jarvisScore}/100`:'—'}</span>
                  <span className="qc-jurg">{jarvisUrgency}</span>
                </div>
              </div>
              <div className="qc-stitle" style={{marginBottom:5}}>SIZING ENGINE</div>
              <div className="qc-row"><span className="qc-rl">Risk per trade</span><span className="qc-rv" style={{color:C.gold}}>{equity>0?`$${(equity*acctRiskPct).toFixed(0)}`:'—'}</span></div>
              <div className="qc-row"><span className="qc-rl">Account risk</span><span className="qc-rv" style={{color:settings?C.green2:C.t3}}>{(acctRiskPct*100).toFixed(2)}%{settings?'':' ·'}</span></div>
              <div className="qc-row"><span className="qc-rl">Lot size</span><span className="qc-rv" style={{color:C.t3}}>—</span></div>
              <div className="qc-row"><span className="qc-rl">Compound mode</span><span className="qc-rv" style={{color:C.ml2}}>ADAPTIVE</span></div>
              <div className="qc-stitle" style={{margin:'8px 0 5px'}}>LAST CLOSED TRADE</div>
              <div className="qc-verdict">{lastTrade?`${lastSpec} · ${(lastTrade.direction||'').toUpperCase()||'—'} · ${fmtMony(lastTrade.finalPnL??0)}`:<span style={{color:C.t3}}>No trades closed yet</span>}</div>
            </div>
          </div>

          {/* SYS OPS */}
          <div className="qc-psec">
            <div className="qc-phdr"><span className="qc-phdr-t">SYS OPS</span><span className={`qc-badge ${accountStatus==='live'?'qc-b-ok':accountStatus==='standby'?'qc-b-warn':'qc-b-block'}`}>{accountStatus==='live'?'ONLINE':accountStatus==='standby'?'STANDBY':'OFFLINE'}</span></div>
            <div className="qc-pbody">
              <div className="qc-so-row"><span className="qc-so-l">MetaAPI</span><span className="qc-so-v" style={{color:accountStatus==='live'?C.green2:accountStatus==='standby'?C.warn2:C.t3}}>{accountStatus==='live'?'LIVE':accountStatus==='standby'?'STANDBY':accountStatus==='loading'?'CONNECTING…':'OFFLINE'}</span></div>
              <div className="qc-so-row" style={{marginTop:4}}><span className="qc-so-l">Redis</span><span className="qc-so-v" style={{color:ftmoStatus!=null?C.green2:C.t3}}>{ftmoStatus!=null?'OK':'—'}</span></div>
              <div className="qc-so-row"><span className="qc-so-l">FTMO Guard</span><span className="qc-so-v" style={{color:ftmoColor}}>{ftmoBadge}</span></div>
              <div className="qc-so-row"><span className="qc-so-l">News Filter</span><span className="qc-so-v" style={{color:newsStatus==='block'?C.red2:newsStatus==='warn'?C.warn2:C.green2}}>{newsStatus==='block'?'BLOCK':newsStatus==='warn'?'WARN':'CLEAR'}</span></div>
              <div className="qc-so-row"><span className="qc-so-l">Webhook hits</span><span className="qc-so-v" style={{color:C.green2}}>{openPos.length} open · today</span></div>
              <div className="qc-wh-log">
                {(ledger||[]).filter(t=>t.closedAt).sort((a,b)=>(b.closedAt||0)-(a.closedAt||0)).slice(0,5).map((t,i)=>{
                  const spec=(t.template||'').replace('ger40-bg-specialist','GER').replace('nas100-specialist','NAS').replace('gold-specialist-2','GS2').replace('gold-specialist','GS1');
                  return <div key={i} className={`qc-wle ${(t.finalPnL||0)>=0?'ok':'err'}`}>{fmtDate(t.closedAt)} {spec} ▸ {(t.finalPnL||0)>=0?'+':'−'}${Math.abs(t.finalPnL||0).toFixed(0)}</div>;
                })}
                {!(ledger||[]).filter(t=>t.closedAt).length&&<div className="qc-wle" style={{color:C.t3}}>No closed trades yet</div>}
              </div>
              <div className="qc-exp-wrap">
                <div className="qc-exp-lbl">CORRELATION EXPOSURE</div>
                <div className="qc-exp-bar"><div className="qc-exp-fill" style={{width:`${Math.min(openPos.length*17,100)}%`}}/></div>
                <div className="qc-exp-val">{openPos.length} positions · {openPos.length<=1?'LOW':openPos.length<=2?'MODERATE':'HIGH'} RISK</div>
              </div>
            </div>
          </div>
        </div>

        {/* ═══ CENTER PANEL ═══ */}
        <div id="qc-center">
          <div className="qc-tabs">
            {[['telemetry','TELEMETRY'],['performance','PERFORMANCE'],['jarvis','JARVIS'],['risk','RISK STATION'],['nexus','SIGNAL NEXUS']].map(([k,lbl])=>(
              <button key={k} className={`qc-tab${activeView===k?' active':''}`} onClick={()=>switchView(k)}>{lbl}</button>
            ))}
          </div>

          {/* STANDBY OVERLAY — shown when no funded account is connected */}
          {accountStatus!=='live'&&(
            <div style={{position:'absolute',inset:0,top:32,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',background:C.bg,zIndex:10,gap:16}}>
              <QBLogo/>
              <div style={{fontFamily:'JetBrains Mono,monospace',fontSize:11,letterSpacing:3,color:C.t3,marginTop:8}}>
                {accountStatus==='loading'?'CONNECTING…':accountStatus==='standby'?'AWAITING FUNDED ACCOUNT':'NO ACCOUNT CONFIGURED'}
              </div>
              {accountStatus==='none'&&(
                <div style={{fontSize:8,color:C.t3,fontFamily:'Inter,sans-serif',textAlign:'center',maxWidth:280,lineHeight:1.7}}>
                  Set <span style={{color:C.gold,fontFamily:'JetBrains Mono,monospace'}}>METAAPI_ACCOUNTS</span> env var as a JSON array
                  <br/>e.g. <span style={{color:C.blue3,fontFamily:'JetBrains Mono,monospace'}}>{'[{"id":"...","name":"FTMO 100K","type":"challenge"}]'}</span>
                </div>
              )}
              {(accounts||[]).length>0&&(
                <div style={{display:'flex',flexDirection:'column',gap:6,marginTop:4}}>
                  {(accounts||[]).map((a,i)=>(
                    <div key={i} style={{display:'flex',alignItems:'center',gap:8,padding:'4px 14px',background:C.s1,border:`1px solid ${a.connected?C.green2:C.b}`,fontSize:9,fontFamily:'JetBrains Mono,monospace',letterSpacing:1}}>
                      <span className={`qc-dot ${a.connected?'qc-dot-live':'qc-dot-dead'}`}/>
                      <span style={{color:C.t}}>{(a.name||'ACCOUNT').toUpperCase()}</span>
                      <span style={{color:C.t3}}>{(a.type||'').toUpperCase()}</span>
                      <span style={{color:a.connected?C.green2:C.t3,marginLeft:4}}>{a.connected?'CONNECTED':'OFFLINE'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TELEMETRY */}
          <div className={`qc-view${activeView==='telemetry'?' active':''}`} id="qc-view-telemetry">
            <div className="qc-tel">
              <div className="qc-stat-row">
                {[
                  {lbl:'EQUITY',val:equity>0?`$${Number(equity).toLocaleString('en-US',{minimumFractionDigits:0})}`:'—',sub:fmtMony(todayPnl)+' today',color:C.green2,fill:equity>0?100:0},
                  {lbl:'WIN RATE',val:totalPerf?.winRate!=null?totalPerf.winRate.toFixed(1)+'%':'—',sub:totalPerf?.trades?`${totalPerf.trades} trades`:'no data',color:C.blue3,fill:totalPerf?.winRate??0},
                  {lbl:'PROF FACTOR',val:totalPerf?.profitFactor!=null?totalPerf.profitFactor.toFixed(2):'—',sub:'gross P/L ratio',color:C.gold,fill:totalPerf?.profitFactor!=null?Math.min(totalPerf.profitFactor/3*100,100):0},
                  {lbl:'CLOSED TRADES',val:totalPerf?.trades??'—',sub:'all specialists',color:C.ml2,fill:Math.min((totalPerf?.trades||0)*2,100)},
                ].map(({lbl,val,sub,color,fill})=>(
                  <div key={lbl} className="qc-sbc">
                    <div className="qc-sbc-l">{lbl}</div>
                    <div className="qc-sbc-v" style={{color}}>{val}</div>
                    <div className="qc-sbc-s" style={{color}}>{sub}</div>
                    <div className="qc-sbc-bar"><div className="qc-sbc-fill" style={{width:`${fill}%`,background:color}}/></div>
                  </div>
                ))}
              </div>
              <div className="qc-eq-wrap" ref={equityWrap}>
                <canvas ref={equityRef} style={{display:'block'}}/>
              </div>
              <div className="qc-pos-table">
                <div className="qc-pt-hdr"><span>SYMBOL</span><span>DIR</span><span>LOTS</span><span>ENTRY</span><span>SL</span><span>TP</span><span>P&L / ACT</span></div>
                {openPos.length===0
                  ? <div style={{padding:'8px 10px',fontSize:9,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>No active positions · monitoring</div>
                  : openPos.slice(0,4).map(p=>{
                    const long=p.type==='POSITION_TYPE_BUY';
                    const pnl=p.unrealizedProfit??0;
                    return (
                      <div key={p.id} className="qc-pt-row">
                        <span style={{color:C.gold,fontWeight:600}}>{p.symbol}</span>
                        <span style={{color:long?C.green2:C.red2}}>{long?'BUY':'SELL'}</span>
                        <span>{fmt(p.volume,2)}</span>
                        <span className="qc-mono">{fmt(p.openPrice,2)}</span>
                        <span className="qc-mono" style={{color:C.red2}}>{p.stopLoss?fmt(p.stopLoss,2):'—'}</span>
                        <span className="qc-mono" style={{color:C.green2}}>{p.takeProfit?fmt(p.takeProfit,2):'—'}</span>
                        <div className="qc-pt-btns">
                          <button className="qc-pt-btn" onClick={()=>onPositionAction?.('be',p.id)}>BE</button>
                          <button className="qc-pt-btn" onClick={()=>onPositionAction?.('partial',p.id)}>50%</button>
                          <button className="qc-pt-btn danger" onClick={()=>onPositionAction?.('close',p.id)}>✕</button>
                          <span style={{fontFamily:'JetBrains Mono,monospace',fontSize:9,color:pnl>=0?C.green2:C.red2,marginLeft:4}}>{fmtMony(pnl)}</span>
                        </div>
                      </div>
                    );
                  })
                }
              </div>
            </div>
          </div>

          {/* PERFORMANCE */}
          <div className={`qc-view${activeView==='performance'?' active':''}`} id="qc-view-performance">
            <div className="qc-perf">
              <div className="qc-cal-wrap" ref={calWrap}><canvas ref={calRef}/></div>
              <div className="qc-eq-quality">
                <div className="qc-eq-t">SPECIALIST PERFORMANCE</div>
                {[
                  {key:'gold-specialist',   label:'GS1 · GOLD',  col:C.gold},
                  {key:'nas100-specialist', label:'NAS · NAS100', col:C.blue3},
                  {key:'ger40-bg-specialist',label:'GER · GER40', col:C.teal2},
                ].map(m=>{
                  const p=perf?.[m.key];
                  const wr=p?.winRate; const pf=p?.profitFactor; const n=p?.trades??0;
                  return (
                    <div key={m.key} className="qc-eq-m">
                      <div className="qc-eq-lbl">{m.label}</div>
                      <div className="qc-eq-bw"><div className="qc-eq-bf" style={{width:wr!=null?`${Math.min(wr,100)}%`:'0%',background:m.col}}/></div>
                      <div className="qc-eq-nums">
                        <span style={{color:m.col}}>{wr!=null?wr.toFixed(1)+'% WR':'—'}</span>
                        <span>{pf!=null?'PF '+pf.toFixed(2):n>0?n+'t':'no data'}</span>
                      </div>
                    </div>
                  );
                })}
                <div style={{marginTop:10,padding:6,background:C.bg,border:`1px solid ${C.b}`}}>
                  <div className="qc-stitle" style={{marginBottom:4}}>RECOVERY EST.</div>
                  <div className="qc-mono" style={{fontSize:10}}>{equity>0&&balance>0&&equity<balance?`$${(balance-equity).toFixed(0)} needed`:'On track'}</div>
                  <div style={{fontSize:8,color:C.t2,marginTop:2}}>{balance>0&&equity>0?`$${(equity-balance>=0?'+':'')}${(equity-balance).toFixed(0)} vs start`:'—'}</div>
                </div>
              </div>
              <div className="qc-mini-c" ref={miniPWrap}><canvas ref={miniPRef} height={72}/></div>
            </div>
          </div>

          {/* JARVIS VIEW */}
          <div className={`qc-view${activeView==='jarvis'?' active':''}`} id="qc-view-jarvis">
            <div className="qc-jv">
              <div className="qc-atom-wrap" ref={atomWrap}>
                <canvas ref={atomRef} style={{display:'block'}}/>
                <div className="qc-atom-lbl">QUANTUM INTELLIGENCE LAYER · v20</div>
              </div>
              <div className="qc-j-sidebar">
                <div className="qc-j-health">
                  <div className="qc-jf-t">SYSTEM HEALTH</div>
                  {[
                    ['Decision score',`${jarvisScore}/100`,C.gold],
                    ['Intent parsed', jarvis?.intent?.toUpperCase()||'NOMINAL', C.green2],
                    ['Anomalies',     '0 active',  C.green2],
                    ['FTMO guard',    ftmoBadge,   ftmoColor],
                    ['News filter',   newsStatus.toUpperCase(), newsStatus==='block'?C.red2:newsStatus==='warn'?C.warn2:C.green2],
                    ['Last cycle',    fmtTime(Date.now()), null],
                  ].map(([l,v,col])=>(
                    <div key={l} className="qc-row">
                      <span className="qc-rl">{l}</span>
                      <span className="qc-rv" style={col?{color:col}:{}}>{v}</span>
                    </div>
                  ))}
                </div>
                <div className="qc-j-feed">
                  <div className="qc-jf-t">DECISION FEED</div>
                  {(ledger||[]).filter(t=>t.closedAt).sort((a,b)=>(b.closedAt||0)-(a.closedAt||0)).slice(0,6).map((t,i)=>{
                    const spec=(t.template||'').replace('ger40-bg-specialist','GER').replace('nas100-specialist','NAS').replace('gold-specialist-2','GS2').replace('gold-specialist','GS1');
                    const pnl=t.finalPnL??0;
                    return (
                      <div key={i} className="qc-jfe">
                        <div className="qc-jfe-time">{fmtDate(t.closedAt)}</div>
                        <div className="qc-jfe-txt" style={{color:pnl>0?C.green2:pnl<0?C.red2:C.t2}}>{spec} · {(t.direction||'').toUpperCase()||'—'} · {fmtMony(pnl)}</div>
                      </div>
                    );
                  })}
                  {!(ledger||[]).filter(t=>t.closedAt).length&&<div className="qc-jfe"><div className="qc-jfe-time">--:--</div><div className="qc-jfe-txt" style={{color:C.t3}}>Awaiting first closed trade</div></div>}
                </div>
                <div className="qc-ticker">
                  <div className="qc-ticker-l">ANOMALY DETECTOR</div>
                  <div className="qc-ticker-w">
                    <span className="qc-ticker-s">◆ FTMO {dailyDD.toFixed(2)}% DAILY WITHIN LIMITS &nbsp;·&nbsp; TOTAL DD {totalDD.toFixed(2)}% &nbsp;·&nbsp; ALL 3 SPECIALISTS ACTIVE &nbsp;·&nbsp; NEWS {newsStatus.toUpperCase()} &nbsp;·&nbsp;</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RISK MANAGEMENT STATION */}
          <div className={`qc-view${activeView==='risk'?' active':''}`} id="qc-view-risk">
            <div style={{padding:'12px 14px',display:'flex',flexDirection:'column',gap:10,height:'100%',overflowY:'auto',boxSizing:'border-box'}}>

              {/* ── ACCOUNT RISK — the value the bot actually sizes with ───── */}
              <div style={{background:C.s1,border:`1px solid ${settings?C.green2:C.warn2}55`,padding:'10px 14px'}}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
                  <div style={{fontSize:8,color:C.t3,letterSpacing:1,fontFamily:'JetBrains Mono,monospace'}}>
                    ACCOUNT RISK PER TRADE · {isFixedLot ? 'INERT \u2014 LOT IS FIXED' : 'LIVE'}
                  </div>
                  <span style={{fontSize:7,fontFamily:'JetBrains Mono,monospace',
                                color:!settings?C.warn2:riskLockedByEnv?C.warn2:riskErr?C.red2:riskSaved?C.green2:C.t3}}>
                    {!settings?'LOADING…':riskLockedByEnv?'LOCKED BY RISK_PCT ENV':riskErr?`ERR: ${riskErr}`:riskSaving?'SAVING…':riskSaved?'✓ SAVED TO BOT':'synced'}
                  </span>
                </div>
                <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <input type="number" value={riskInput} min="0.1" max="5" step="0.1" disabled={!settings||riskSaving||riskLockedByEnv}
                    onChange={e=>setRiskInput(e.target.value)}
                    onKeyDown={e=>{if(e.key==='Enter')saveRisk(parseFloat(riskInput));}}
                    style={{width:78,background:C.bg,border:`1px solid ${C.b2}`,color:C.gold,
                            fontFamily:'JetBrains Mono,monospace',fontSize:16,textAlign:'center',
                            padding:'4px 8px',outline:'none',fontWeight:700}}/>
                  <span style={{fontSize:10,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>% EQUITY</span>
                  <div style={{display:'flex',gap:4}}>
                    {[1,2,3,4].map(p=>(
                      <button key={p} disabled={!settings||riskSaving||riskLockedByEnv}
                        onClick={()=>{setRiskInput(p.toFixed(2));saveRisk(p);}}
                        style={{padding:'4px 10px',background:Math.abs(acctRiskPct*100-p)<0.001?C.b2:'transparent',
                                border:`1px solid ${Math.abs(acctRiskPct*100-p)<0.001?C.gold:C.b2}`,
                                color:Math.abs(acctRiskPct*100-p)<0.001?C.gold:C.t2,fontSize:9,
                                fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>{p}%</button>
                    ))}
                  </div>
                  <button disabled={!settings||riskSaving||riskLockedByEnv} onClick={()=>saveRisk(parseFloat(riskInput))}
                    style={{marginLeft:'auto',padding:'5px 16px',background:C.b2,border:`1px solid ${C.green2}`,
                            color:C.green2,fontSize:9,letterSpacing:1,fontWeight:700,
                            fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>APPLY</button>
                </div>
                <div style={{fontSize:7,color:C.t3,marginTop:6,fontFamily:'Inter,sans-serif',lineHeight:1.6}}>
                  {riskLockedByEnv
                    ? <>Risk is pinned by the <span style={{color:C.warn2,fontFamily:'JetBrains Mono,monospace'}}>RISK_PCT</span> environment variable,
                      which wins over anything saved here. Unset it in the Vercel dashboard to control risk from this panel.</>
                    : <>Writes to the bot's settings store — <span style={{color:C.t2}}>webhook.js reads this at order placement</span>.
                      Clamped to 0.1–5%; the box shows what was actually stored.</>}
                  {isFixedLot&&<> <span style={{color:C.warn2,fontFamily:'JetBrains Mono,monospace'}}>
                    This number is doing nothing right now</span> — the bot is on FIXED LOT, so the
                    size comes from the panel below, not from this percentage.</>}
                  {equity>0&&<> Current: <span style={{color:C.gold,fontFamily:'JetBrains Mono,monospace'}}>${(equity*acctRiskPct).toFixed(0)}</span> per trade.</>}
                </div>
              </div>

              {/* ── ORDER SIZE — fixed lot under a hard risk ceiling ────────── */}
              <div style={{background:C.s1,border:`1px solid ${settings?(isFixedLot?C.gold:C.b2):C.warn2}55`,padding:'10px 14px'}}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
                  <div style={{fontSize:8,color:C.t3,letterSpacing:1,fontFamily:'JetBrains Mono,monospace'}}>
                    ORDER SIZE · LIVE
                  </div>
                  <span style={{fontSize:7,fontFamily:'JetBrains Mono,monospace',
                                color:!settings?C.warn2:isFixedLot?C.gold:C.t3}}>
                    {!settings?'LOADING\u2026':isFixedLot?`CAPPED AT $${maxRiskUsd.toLocaleString()}`:'SIZED FROM RISK %'}
                  </span>
                </div>

                <div style={{display:'flex',gap:4,marginBottom:9}}>
                  {[['risk','RISK % \u2014 LOT FLOATS'],['fixed','FIXED LOT \u2014 CAPPED']].map(([v,lbl])=>(
                    <button key={v} disabled={!settings||riskSaving}
                      title={v==='risk'
                        ?'The historical behaviour: lot = (equity x risk%) / stop distance. The DOLLAR risk is held constant and the lot floats with the stop.'
                        :'The lot is held at FIXED LOT, but never above the ceiling: lot = min(fixedLot, maxRiskUsd / stop distance), rounded DOWN. The ceiling can only ever shrink the position.'}
                      onClick={()=>saveSettings({lotMode:v})}
                      style={{padding:'5px 12px',background:lotMode===v?C.b2:'transparent',
                              border:`1px solid ${lotMode===v?C.gold:C.b2}`,
                              color:lotMode===v?C.gold:C.t2,fontSize:9,letterSpacing:.5,
                              fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                      {lbl}</button>
                  ))}
                </div>

                <div style={{display:'flex',gap:14,flexWrap:'wrap',opacity:isFixedLot?1:.35,
                             pointerEvents:isFixedLot?'auto':'none'}}>
                  <div>
                    <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>FIXED LOT</div>
                    <div style={{display:'flex',gap:4}}>
                      {[0.50,0.75,1.00,1.50,2.00].map(v=>(
                        <button key={v} disabled={!settings||riskSaving}
                          title={v===1.00?'HIS CALL 2026-12-18. Note the ceiling still applies \u2014 at the 52pt stop live today this resolves to ~0.48 lot, not 1.00.':`Hold the lot at ${v.toFixed(2)}, subject to the ceiling.`}
                          onClick={()=>saveSettings({fixedLot:v})}
                          style={{padding:'4px 9px',background:Math.abs(fixedLot-v)<0.001?C.b2:'transparent',
                                  border:`1px solid ${Math.abs(fixedLot-v)<0.001?(v===1.00?C.gold:C.green2):C.b2}`,
                                  color:Math.abs(fixedLot-v)<0.001?(v===1.00?C.gold:C.green2):C.t2,fontSize:9,
                                  fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                          {v.toFixed(2)}</button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>NEVER LOSE MORE THAN ($)</div>
                    <div style={{display:'flex',gap:4}}>
                      {[2000,2500,3000,4000].map(v=>(
                        <button key={v} disabled={!settings||riskSaving}
                          title={v===2500?'HIS NUMBER: "i want to risk between 2K - 2.5k". At a true 25pt stop this is exactly 1.00 lot; at the ~27.5pt the entry offset actually produces, ~0.90.':v===4000?'What 4% of a $100k account already risks \u2014 i.e. no change from the old behaviour.':`Hard dollar ceiling of $${v.toLocaleString()} per trade.`}
                          onClick={()=>saveSettings({maxRiskUsd:v})}
                          style={{padding:'4px 9px',background:maxRiskUsd===v?C.b2:'transparent',
                                  border:`1px solid ${maxRiskUsd===v?(v===2500?C.gold:C.green2):C.b2}`,
                                  color:maxRiskUsd===v?(v===2500?C.gold:C.green2):C.t2,fontSize:9,
                                  fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                          ${(v/1000)}k</button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* What the two numbers above actually resolve to. The Pine
                    stop is NOT visible from here, so both candidates are
                    shown rather than guessing which one is on the chart. */}
                {isFixedLot&&<div style={{fontSize:8,color:C.t3,fontFamily:'JetBrains Mono,monospace',
                             lineHeight:1.7,paddingTop:8}}>
                  {[[27.5,'c2SLBuf 25 \u2014 after the TradingView change'],
                    [52.1,'c2SLBuf 50 \u2014 the stop live today']].map(([pts,lbl])=>{
                    const lot=ceilLot(pts), risk=lot*pts*GOLD_PER_PT;
                    return <div key={pts}>
                      <span style={{color:C.t2}}>{pts}pt</span> stop {'\u2192'}{' '}
                      <span style={{color:C.gold}}>{lot.toFixed(2)} lot</span>{' '}
                      <span style={{color:risk>maxRiskUsd+1?C.red2:C.green2}}>${Math.round(risk).toLocaleString()}</span>
                      <span style={{color:C.t3}}> {'\u00b7'} {lbl}</span>
                    </div>;
                  })}
                  <div style={{paddingTop:4}}>
                    lot = min(<span style={{color:C.t2}}>{fixedLot.toFixed(2)}</span>,{' '}
                    <span style={{color:C.t2}}>${maxRiskUsd.toLocaleString()}</span> / stop){' '}
                    rounded DOWN {'\u2014'} the cap can only ever SHRINK the lot, never raise it.
                  </div>
                </div>}
              </div>

              {/* ── BREAKEVEN / TRAIL — what manage-trades does to a live stop ── */}
              <div style={{background:C.s1,border:`1px solid ${settings?C.blue3:C.warn2}55`,padding:'10px 14px'}}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
                  <div style={{fontSize:8,color:C.t3,letterSpacing:1,fontFamily:'JetBrains Mono,monospace'}}>
                    BREAKEVEN / TRAIL · LIVE
                  </div>
                  <span style={{fontSize:7,fontFamily:'JetBrains Mono,monospace',
                                color:modeColor(settings?.exitMode)}}>
                    {!settings?'LOADING…'
                      :isOneShot?`ONE-SHOT · FROZEN LOCK · NO TP`
                      :isLadder?`$ LADDER · RUNG EVERY $${dladStep} · LOCKS $${dladLock}`
                        + (dladFinal>0?` · CLOSES AT $${dladFinal}`:' · NO TARGET')
                      :isStair?`STAIRCASE · CLOSES AT RUNG ${stairFinal}`
                      :settings.exitMode==='ratchet'?'RATCHET · NO TP'
                      :settings.exitMode==='tp1'?'TP1 · CLOSES AT TP1'
                      :'FINAL TP · CLOSES AT TP3'}
                  </span>
                </div>

                {/* ── DAY COUNTER — the engine's own age, from the day he switched ── */}
                {isStair && stairSince && (
                  <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:8,
                               background:C.bg,border:`1px solid ${C.ml2}44`,padding:'6px 10px'}}>
                    <div style={{width:6,height:6,borderRadius:3,background:C.ml2,
                                 boxShadow:`0 0 8px ${C.ml2}`}} />
                    <div style={{fontSize:7,color:C.t3,letterSpacing:1,
                                 fontFamily:'JetBrains Mono,monospace'}}>HIS ENGINE · DAY</div>
                    <div style={{fontSize:18,fontWeight:700,color:C.ml2,lineHeight:1,
                                 fontFamily:'JetBrains Mono,monospace'}}>{stairDays}</div>
                    <div style={{fontSize:7,color:C.t2,fontFamily:'JetBrains Mono,monospace',
                                 marginLeft:'auto'}}>since {stairSince}</div>
                  </div>
                )}

                <div style={{display:'flex',alignItems:'center',gap:14,flexWrap:'wrap',marginBottom:8}}>
                  {isOneShot ? (
                    <>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>ARM THE LOCK (× σ)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[2.0,2.5,3.0,4.0].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({osArm:v})}
                              style={{padding:'4px 10px',background:Math.abs(osArm-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(osArm-v)<0.001?C.teal2:C.b2}`,
                                      color:Math.abs(osArm-v)<0.001?C.teal2:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>{v.toFixed(1)}</button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>GIVE BACK (× σ)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[1.0,1.5,2.0,3.0].map(v=>(
                            <button key={v} disabled={!settings||riskSaving||v>=osArm}
                              onClick={()=>saveSettings({osGive:v})}
                              style={{padding:'4px 10px',background:Math.abs(osGive-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(osGive-v)<0.001?C.gold:C.b2}`,
                                      color:v>=osArm?C.t3:Math.abs(osGive-v)<0.001?C.gold:C.t2,fontSize:9,
                                      opacity:v>=osArm?0.4:1,
                                      fontFamily:'JetBrains Mono,monospace',
                                      cursor:v>=osArm?'not-allowed':'pointer'}}>{v.toFixed(1)}</button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>BANK AT TP1</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0,0.25,0.33,0.5].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({osPartPct:v})}
                              style={{padding:'4px 10px',background:Math.abs(osPartPct-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(osPartPct-v)<0.001?C.blue3:C.b2}`,
                                      color:Math.abs(osPartPct-v)<0.001?C.blue3:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                              {(v*100).toFixed(0)}%</button>
                          ))}
                        </div>
                      </div>
                      {/* STAGE 1 — the half of the engine that cuts losses.
                          Without these two controls the panel exposed only
                          the lock, so "full control" was not true. */}
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>STAGE 1 ARM (× σ)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0,0.5,1.0,1.5].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({osS1Arm:v})}
                              style={{padding:'4px 10px',background:Math.abs(osS1Arm-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(osS1Arm-v)<0.001?C.blue3:C.b2}`,
                                      color:Math.abs(osS1Arm-v)<0.001?C.blue3:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                              {v===0?'off':v.toFixed(1)}</button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>STAGE 1 KEEPS (× R)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0,0.25,0.5,0.75].map(v=>(
                            <button key={v} disabled={!settings||riskSaving||osS1Arm<=0}
                              onClick={()=>saveSettings({osS1Keep:v})}
                              style={{padding:'4px 10px',background:Math.abs(osS1Keep-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(osS1Keep-v)<0.001?C.blue3:C.b2}`,
                                      color:osS1Arm<=0?C.t3:Math.abs(osS1Keep-v)<0.001?C.blue3:C.t2,
                                      fontSize:9,opacity:osS1Arm<=0?0.4:1,
                                      fontFamily:'JetBrains Mono,monospace',
                                      cursor:osS1Arm<=0?'not-allowed':'pointer'}}>
                              {v===0?'BE':`−${v.toFixed(2)}`}</button>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : isStair ? (
                    <>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>GIVEBACK (× ONE RUNG)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0.25,0.4,0.5,0.6].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({stairGive:v})}
                              style={{padding:'4px 10px',background:Math.abs(stairGive-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(stairGive-v)<0.001?C.ml2:C.b2}`,
                                      color:Math.abs(stairGive-v)<0.001?C.ml2:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>{v.toFixed(2)}</button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>FINAL RUNG (CLOSES)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[3,4,5,6].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({stairFinal:v})}
                              style={{padding:'4px 10px',background:stairFinal===v?C.b2:'transparent',
                                      border:`1px solid ${stairFinal===v?C.gold:C.b2}`,
                                      color:stairFinal===v?C.gold:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>TP{v}</button>
                          ))}
                        </div>
                      </div>
                      {/* FIX 2 — nothing touches the stop until the trade is
                          this far in profit FROM THE FILL. 0.00 is the old
                          behaviour and is worse than no staircase at all. */}
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>ARM AFTER (× ORB RANGE)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0,0.75,1.25,2.0].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              title={v===0?'OFF — the stop arms on the first bar. Measured WORSE than having no staircase at all ($13/trade vs $246 over 4.4yr).':`No stop move until the trade is ${v.toFixed(2)}× the ORB range in profit from the fill.`}
                              onClick={()=>saveSettings({stairArm:v})}
                              style={{padding:'4px 10px',background:Math.abs(stairArm-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(stairArm-v)<0.001?(v===0?C.red2:C.green2):C.b2}`,
                                      color:Math.abs(stairArm-v)<0.001?(v===0?C.red2:C.green2):C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                              {v===0?'OFF':v.toFixed(2)}</button>
                          ))}
                        </div>
                      </div>
                      {/* ★ PER-SIGNAL ARM — the global above is the
                          fallback. GOLD ONLY: sp500-specialist uses the same
                          zone names and was never measured for this.
                          ⚠ FRB arming LATER accepts MORE full stops (17 vs
                          14) to collect bigger wins — it is not a loss
                          filter. All the loss-cutting is NYORB at 0.50. */}
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>PER-SIGNAL ARM · GOLD ONLY (× ORB RANGE)</div>
                        {[['FRB','M · FRANKFURT',2.0],['NYORB','H · NY ORB',0.5],['LORB','G · LONDON',null],['SYD','U · SYDNEY',null]].map(([z,lbl,rec])=>(
                          <div key={z} style={{display:'flex',alignItems:'center',gap:4,marginBottom:3}}>
                            <div style={{width:96,fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>{lbl}</div>
                            {[null,0.5,1.25,2.0].map(v=>{
                              const cur   = typeof stairArmZone[z]==='number' ? stairArmZone[z] : null;
                              const on    = v===null ? cur===null : (cur!==null && Math.abs(cur-v)<0.001);
                              const isRec = rec!==null && v!==null && Math.abs(rec-v)<0.001;
                              return (
                                <button key={String(v)} disabled={!settings||riskSaving}
                                  title={v===null?`${z} follows the global arm above.`:`${z} makes no stop move until the trade is ${v.toFixed(2)}× the ORB range in profit from the fill.${isRec?'  ← measured best for this signal (both walk-forward halves agreed)':''}`}
                                  onClick={()=>setZoneArm(z,v)}
                                  style={{padding:'3px 7px',background:on?C.b2:'transparent',
                                          border:`1px solid ${on?(isRec?C.gold:C.green2):C.b2}`,
                                          color:on?(isRec?C.gold:C.green2):(isRec?C.t2:C.t3),fontSize:8,
                                          fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                                  {v===null?'GLOBAL':v.toFixed(2)}</button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                      {/* FIX 1 — the grid the stop steps on. 1.00 = whole
                          rungs, which throws the fractional reach away. */}
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>STOP GRID (RUNGS)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[1.0,0.5,0.25,0.1].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              title={v>=1?'WHOLE rungs. Reach 3.83 is paid as 3.00 — the 0.83 is discarded (mean 0.482 rungs/trade).':`The stop steps every ${v.toFixed(2)} of a rung, so less of the reach is rounded away.`}
                              onClick={()=>saveSettings({stairQ:v})}
                              style={{padding:'4px 10px',background:Math.abs(stairQ-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(stairQ-v)<0.001?C.ml2:C.b2}`,
                                      color:Math.abs(stairQ-v)<0.001?C.ml2:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                              {v>=1?'WHOLE':v.toFixed(2)}</button>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>ARM AFTER (× ORB RANGE)</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0.5,0.75,1.0].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({trailArm:v})}
                              style={{padding:'4px 10px',background:Math.abs(trailArm-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(trailArm-v)<0.001?C.blue3:C.b2}`,
                                      color:Math.abs(trailArm-v)<0.001?C.blue3:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>{v.toFixed(2)}</button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>LOCK FRACTION OF REACH</div>
                        <div style={{display:'flex',gap:4}}>
                          {[0.5,0.65,0.75,0.85].map(v=>(
                            <button key={v} disabled={!settings||riskSaving}
                              onClick={()=>saveSettings({trailKeep:v})}
                              style={{padding:'4px 10px',background:Math.abs(trailKeep-v)<0.001?C.b2:'transparent',
                                      border:`1px solid ${Math.abs(trailKeep-v)<0.001?C.gold:C.b2}`,
                                      color:Math.abs(trailKeep-v)<0.001?C.gold:C.t2,fontSize:9,
                                      fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>{v.toFixed(2)}</button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                  {/* ENTRY ROUTING. Measured 2026-11-16 on the 4.4yr blend with
                      the SAME exit in both arms, market calibrated to this
                      account's three real entry-routing fills (mean 8.4 pts of
                      chase): limit +$126/trade at 89.05% WR, market -$136 at
                      72.09%. Breakeven is a 1.7-pt chase, because each point is
                      paid in RUNGS and also widens the stop. Red when set to the
                      arm that loses money. */}
                  <button disabled={!settings||riskSaving}
                    title={settings?.entryMode === 'market'
                      ? 'MARKET: fills instantly, pays the chase (~8 pts on 16 Nov). Paired: +$96/trade. HIS CHOICE, 2026-11-17.'
                      : 'LIMIT: rests at the signal entry, fills on a pullback or not at all. Paired: +$126/trade.'}
                    onClick={()=>saveSettings({entryMode: settings?.entryMode === 'market' ? 'limit' : 'market'})}
                    style={{marginLeft:'auto',padding:'5px 14px',background:'transparent',
                            border:`1px solid ${settings?.entryMode==='market'?C.red2:C.green2}`,
                            color:settings?.entryMode==='market'?C.red2:C.green2,
                            fontSize:8,letterSpacing:.5,
                            fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                    ENTRY · {settings?.entryMode==='market'?'MARKET':'LIMIT'} ▸
                  </button>
                  <button disabled={!settings||riskSaving}
                    onClick={()=>{
                      const i = MODE_SEQ.indexOf(settings?.exitMode);
                      saveSettings({exitMode: MODE_SEQ[(i < 0 ? 0 : i + 1) % MODE_SEQ.length]});
                    }}
                    style={{marginLeft:6,padding:'5px 14px',background:'transparent',
                            border:`1px solid ${modeColor(settings?.exitMode)}`,
                            color:modeColor(settings?.exitMode),fontSize:8,letterSpacing:.5,
                            fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                    {modeLabel(settings?.exitMode)} ▸
                  </button>
                </div>

                {/* * TELEGRAM, 2026-11-28. "telegram has too much
                    notification i want somthing new and clean" - and the
                    count was the problem: a trade climbing three rungs
                    produced ELEVEN messages. CARD is ONE message per trade,
                    edited in place as it moves; Telegram does not re-notify
                    on an edit, so there is one ping on open and one on close.
                    Errors are never suppressed. */}
                <div>
                  <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>TELEGRAM</div>
                  <div style={{display:'flex',gap:4}}>
                    {[['card','ONE LIVE CARD'],['verbose','EVERY EVENT']].map(([v,lbl])=>(
                      <button key={v} disabled={!settings||riskSaving}
                        title={v==='card'?'One message per trade, edited in place. Replaces the TP-confirmed, rung and SL-locked messages \u2014 with a 0.10-rung stop grid that last one alone could fire dozens of times in a single trade.':'The old behaviour: a separate message for every event.'}
                        onClick={()=>saveSettings({tgMode:v})}
                        style={{padding:'4px 10px',background:tgMode===v?C.b2:'transparent',
                                border:`1px solid ${tgMode===v?(v==='card'?C.gold:C.t3):C.b2}`,
                                color:tgMode===v?(v==='card'?C.gold:C.t2):C.t2,fontSize:9,
                                fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                        {lbl}</button>
                    ))}
                  </div>
                </div>
                {isLadder ? (
                  <>
                    {/* HIS SPEC: "if price reaches 1000$ move sl to 800$ then
                        when it reaches 2000$ move sl to 1800$ ... until
                        reaching final tp 5K take the hole profit". The
                        giveback is a FIXED number of dollars at every rung,
                        which is what separates it from RATCHET - there the
                        giveback GROWS with the win. */}
                    <div>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>A RUNG EVERY ($ OF PROFIT)</div>
                      <div style={{display:'flex',gap:4}}>
                        {[500,750,1000,1200,1500,2000].map(v=>(
                          <button key={v} disabled={!settings||riskSaving}
                            title={v===1000?'MEASURED BEST over 4.4yr: $500 made +$91k, $750 +$75k, $1,500 +$59k, against $1,000\u2019s +$108k.':v===1200?'HIS CALL 2026-12-18, to go with a $1,000 bank: "bank min 1K $ per trade lader starts from 1000$ instead of 900$ once it hits between 1150$ and 1300$". NOT measured \u2014 the 4.4yr sweep never tested it.':`A rung every $${v} of floating profit.`}
                            onClick={()=>saveSettings({dladStep:v})}
                            style={{padding:'4px 9px',background:dladStep===v?C.b2:'transparent',
                                    border:`1px solid ${dladStep===v?(v===1000?C.gold:C.green2):C.b2}`,
                                    color:dladStep===v?(v===1000?C.gold:C.green2):C.t2,fontSize:9,
                                    fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                            {v>=1000?'$'+(v/1000)+'k':'$'+v}</button>
                        ))}
                      </div>
                    </div>
                    {/* The five HE asked to have tested. $900 won on total
                        made AND on both walk-forward halves. */}
                    <div>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>STOP LOCKS AT ($ ON RUNG 1)</div>
                      <div style={{display:'flex',gap:4}}>
                        {[700,800,900,1000].map(v=>(
                          <button key={v} disabled={!settings||riskSaving}
                            title={`Rung 1 parks the stop at +$${v}, rung 2 at +$${dladStep+v}, and so on \u2014 a fixed $${dladStep-v} giveback at every rung.${v>dladStep*0.95?` \u26a0 ABOVE 95% OF THE $${dladStep} RUNG \u2014 the store will clamp it DOWN to $${Math.round(dladStep*0.95)} and silently cut the bank.`:''} ${({700:'Over 4.4yr +$98,074.',800:'Over 4.4yr +$99,297.',900:'Over 4.4yr +$107,598 \u2014 BEST of the five measured, and both walk-forward halves chose it.',1000:'HIS CALL 2026-12-18: bank a minimum $1,000 per trade. NOT measured \u2014 needs a $1,053+ rung to survive the 95% clamp, so it is only safe with the $1,200 step.'})[v]||''}`}
                            onClick={()=>saveSettings({dladLock:v})}
                            style={{padding:'4px 9px',background:dladLock===v?C.b2:'transparent',
                                    border:`1px solid ${dladLock===v?(v>dladStep*0.95?C.red2:v===1000?C.gold:C.green2):C.b2}`,
                                    color:dladLock===v?(v>dladStep*0.95?C.red2:v===1000?C.gold:C.green2):C.t2,fontSize:9,
                                    fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                            ${v}</button>
                        ))}
                      </div>
                    </div>
                    {/* His spec said $5,000. NOTHING in 4.4 years ever
                        climbed past rung 4, so it never fired once. */}
                    <div>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>CLOSE EVERYTHING AT ($)</div>
                      <div style={{display:'flex',gap:4}}>
                        {[0,3000,4000,5000].map(v=>(
                          <button key={v} disabled={!settings||riskSaving}
                            title={v===0?'No target \u2014 exit on the ladder stop only. +$110k over 4.4yr.':v===3000?'MEASURED BEST: +$114k over 4.4yr.':v===5000?'His original figure. NOTHING reached it in 4.4 years \u2014 no trade ever climbed past rung 4. +$108k.':`Close the full position at +$${v}. +$112k.`}
                            onClick={()=>saveSettings({dladFinal:v})}
                            style={{padding:'4px 9px',background:dladFinal===v?C.b2:'transparent',
                                    border:`1px solid ${dladFinal===v?(v===3000?C.gold:C.green2):C.b2}`,
                                    color:dladFinal===v?(v===3000?C.gold:C.green2):C.t2,fontSize:9,
                                    fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                            {v===0?'NONE':'$'+(v/1000)+'k'}</button>
                        ))}
                      </div>
                    </div>
                    {/* "If price reaches 1000$" literally means an
                        intrabar TOUCH, but a wick arms a rung the bar then
                        gives back - the same lesson as the arm-on-bar-1 bug.
                        Measured: close +$108k against touch +$78k. */}
                    <div>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace',marginBottom:3}}>A RUNG FIRES ON</div>
                      <div style={{display:'flex',gap:4}}>
                        {[[false,'15m BAR CLOSE'],[true,'INTRABAR TOUCH']].map(([v,lbl])=>(
                          <button key={String(v)} disabled={!settings||riskSaving}
                            title={v?'A wick through the rung arms it. Literally what "if price reaches" says, and MEASURABLY WORSE: +$78k against +$108k over 4.4yr, because a wick arms a rung the bar then gives back.':'MEASURED BEST: the rung arms only once a 15m bar CLOSES beyond it. +$108k over 4.4yr.'}
                            onClick={()=>saveSettings({dladTouch:v})}
                            style={{padding:'4px 10px',background:(!!settings?.dladTouch)===v?C.b2:'transparent',
                                    border:`1px solid ${(!!settings?.dladTouch)===v?(v?C.red2:C.gold):C.b2}`,
                                    color:(!!settings?.dladTouch)===v?(v?C.red2:C.gold):C.t2,fontSize:9,
                                    fontFamily:'JetBrains Mono,monospace',cursor:'pointer'}}>
                            {lbl}</button>
                        ))}
                      </div>
                    </div>
                    {/* The ladder as it will actually run, so the three rows
                        of numbers above are not abstract. */}
                    <div style={{fontSize:8,color:C.t3,fontFamily:'JetBrains Mono,monospace',
                                 lineHeight:1.7,paddingTop:2}}>
                      {[1,2,3,4].map(k=>{
                        const hit=k*dladStep, lk=(k-1)*dladStep+dladLock;
                        if(dladFinal>0&&hit>=dladFinal) return null;
                        return <div key={k}>reaches <span style={{color:C.t2}}>+${hit.toLocaleString()}</span> {'\u2192'} stop to <span style={{color:C.gold}}>+${lk.toLocaleString()}</span></div>;
                      })}
                      {dladFinal>0&&<div>reaches <span style={{color:C.t2}}>+${dladFinal.toLocaleString()}</span> {'\u2192'} <span style={{color:C.green2}}>close it all</span></div>}
                    </div>
                  </>
                ) : isOneShot ? (
                  <>
                    {/* THE ONE-SHOT, ON A SIGMA AXIS. Three events and then
                        nothing: the stop is frozen and price runs free, which
                        is the whole reason a runner can reach +7.79R here
                        against +2.14R on the staircase. */}
                    <div style={{background:C.bg,border:`1px solid ${C.b}`,padding:'10px 10px 8px'}}>
                      <div style={{position:'relative',height:40}}>
                        {/* the axis */}
                        <div style={{position:'absolute',left:0,right:0,top:20,height:1,background:C.b2}} />
                        {[['entry',0,C.t3],
                          [`stage 1 · ${osS1Arm.toFixed(1)}σ`,osS1Arm,C.blue3],
                          [`arm · ${osArm.toFixed(1)}σ`,osArm,C.teal2]].map(([lab,at,col])=>{
                          const span = Math.max(osArm,1)*1.25;
                          return (
                            <div key={lab} style={{position:'absolute',left:`${(at/span)*100}%`,top:0}}>
                              <div style={{width:1,height:40,background:col,opacity:.6}} />
                              <div style={{position:'absolute',top:-2,left:4,fontSize:7,color:col,
                                           whiteSpace:'nowrap',fontFamily:'JetBrains Mono,monospace'}}>{lab}</div>
                            </div>
                          );
                        })}
                        {/* where the stop ends up, frozen */}
                        <div style={{position:'absolute',left:`${((osArm-osGive)/(Math.max(osArm,1)*1.25))*100}%`,top:22}}>
                          <div style={{width:1,height:18,background:C.gold}} />
                          <div style={{position:'absolute',top:12,left:4,fontSize:7,color:C.gold,
                                       whiteSpace:'nowrap',fontFamily:'JetBrains Mono,monospace'}}>
                            🧊 frozen at {(osArm-osGive).toFixed(1)}σ
                          </div>
                        </div>
                        <div style={{position:'absolute',right:0,top:-2,fontSize:7,color:C.green2,
                                     fontFamily:'JetBrains Mono,monospace'}}>runs ∞ →</div>
                      </div>
                    </div>
                    <div style={{fontSize:7,color:C.t3,marginTop:6,fontFamily:'Inter,sans-serif',lineHeight:1.6}}>
                      At <span style={{color:C.blue3}}>{osS1Arm.toFixed(1)}σ</span> of best CLOSE the stop cuts to{' '}
                      <span style={{color:C.blue3}}>−{osS1Keep.toFixed(2)}R</span>. At{' '}
                      <span style={{color:C.teal2}}>{osArm.toFixed(1)}σ</span> it moves <b>once</b> to{' '}
                      <span style={{color:C.gold}}>+{(osArm-osGive).toFixed(1)}σ</span> and is then{' '}
                      <span style={{color:C.gold}}>never moved again</span> — no take-profit is placed, so the runner is uncapped.
                      {osPartPct>0 && <> <span style={{color:C.blue3}}>{(osPartPct*100).toFixed(0)}%</span> is banked at tp1.</>}
                      <br/><span style={{color:C.t2}}>σ is this hour's average range over the last 14 days — not the ORB range.</span>
                    </div>
                  </>
                ) : isStair ? (
                  <>
                    {/* THE STAIRCASE, DRAWN. Each step is a rung: the step's
                        height is where price has to reach, the filled band
                        inside it is where the stop lands once that rung is
                        cleared, and the gap between them is the giveback. */}
                    <div style={{display:'flex',alignItems:'flex-end',gap:4,height:104,
                                 background:C.bg,border:`1px solid ${C.b}`,padding:'8px 8px 0'}}>
                      {Array.from({length:stairFinal},(_,i)=>i+1).map(n=>{
                        const top   = n / stairFinal;                 // rung height, 0..1
                        const lockR = Math.max(0, n - stairGive);
                        const lock  = lockR / stairFinal;             // stop height, 0..1
                        const last  = n === stairFinal;
                        const col   = last ? C.gold : C.ml2;
                        return (
                          <div key={n} style={{flex:1,height:`${top*100}%`,position:'relative',
                                               border:`1px solid ${col}66`,
                                               borderBottom:'none',
                                               background:`linear-gradient(to top, ${col}22, transparent)`}}>
                            {/* the locked stop, as a solid band inside the step */}
                            {!last && (
                              <div style={{position:'absolute',left:0,right:0,bottom:0,
                                           height:`${(lock/top)*100}%`,
                                           background:`${col}33`,
                                           borderTop:`2px solid ${col}`}} />
                            )}
                            <div style={{position:'absolute',top:-11,left:0,right:0,textAlign:'center',
                                         fontSize:7,color:col,fontWeight:700,
                                         fontFamily:'JetBrains Mono,monospace'}}>
                              {(n*RUNG).toFixed(2)}
                            </div>
                            <div style={{position:'absolute',bottom:2,left:0,right:0,textAlign:'center',
                                         fontSize:7,color:last?C.gold:C.t2,
                                         fontFamily:'JetBrains Mono,monospace'}}>
                              {last?'EXIT':`SL ${(lockR*RUNG).toFixed(2)}`}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div style={{fontSize:7,color:C.t3,marginTop:6,fontFamily:'Inter,sans-serif',lineHeight:1.6}}>
                      {stairArm>0
                        ? <>Nothing touches the stop until the trade is{' '}
                            <span style={{color:C.green2}}>{stairArm.toFixed(2)}× the ORB range</span> in profit{' '}
                            <span style={{color:C.t2}}>from the fill</span>. Then: </>
                        : <><span style={{color:C.red2}}>⚠ ARM OFF — the stop moves on the first bar.</span>{' '}
                            A market fill lands past the ORB level, so rung 1 is already cleared at open and the
                            full stop collapses immediately. Measured worse than having no staircase at all. </>}
                      clear rung <span style={{color:C.ml2}}>n</span> and the stop climbs to rung{' '}
                      <span style={{color:C.ml2}}>n − {stairGive.toFixed(2)}</span> — a fixed giveback of{' '}
                      <span style={{color:C.t2}}>{(stairGive*RUNG).toFixed(3)}× the ORB range</span> that never grows with the win.
                      {stairQ<1 && <> The stop steps every{' '}
                        <span style={{color:C.ml2}}>{stairQ.toFixed(2)}</span> of a rung, so reach 3.83 locks rung{' '}
                        <span style={{color:C.ml2}}>{(Math.floor(3.827/stairQ)*stairQ - stairGive).toFixed(2)}</span>{' '}
                        instead of {(3-stairGive).toFixed(2)}.</>}
                      {' '}Rung <span style={{color:C.gold}}>{stairFinal}</span> ({(stairFinal*RUNG).toFixed(2)}× range) closes the position.
                      {stairGive>0.6 && <span style={{color:C.red2}}> ⚠ above 0.60 the first stop lands at entry, not in profit.</span>}
                    </div>
                  </>
                ) : (
                  <>
                    {/* Live preview — what the stop actually locks at each excursion */}
                    <div style={{display:'grid',gridTemplateColumns:'repeat(5,1fr)',gap:4}}>
                      {[0.5,0.75,1.5,3,10].map(r=>{
                        const armed = r>=trailArm;
                        const lock  = r*trailKeep;
                        return (
                          <div key={r} style={{background:C.bg,border:`1px solid ${armed?C.b2:C.b}`,padding:'5px 6px',textAlign:'center'}}>
                            <div style={{fontSize:7,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>reach {r}×</div>
                            <div style={{fontSize:11,fontWeight:700,fontFamily:'JetBrains Mono,monospace',
                                         color:armed?C.green2:C.t3}}>
                              {armed?`${lock.toFixed(2)}×`:'—'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div style={{fontSize:7,color:C.t3,marginTop:6,fontFamily:'Inter,sans-serif',lineHeight:1.6}}>
                      Stop trails at <span style={{color:C.gold}}>{(trailKeep*100).toFixed(0)}%</span> of the furthest move once price clears{' '}
                      <span style={{color:C.blue3}}>{trailArm.toFixed(2)}×</span> the ORB range — it locks profit, never returns to entry.
                      Giveback is capped at <span style={{color:C.t2}}>{((1-trailKeep)*100).toFixed(0)}%</span>. No take-profit is placed, so a runner is uncapped.
                    </div>
                  </>
                )}
              </div>

              {/* Header */}
              <div style={{display:'flex',alignItems:'flex-start',justifyContent:'space-between'}}>
                <div>
                  <div style={{fontFamily:'JetBrains Mono,monospace',fontSize:10,letterSpacing:2,color:C.t,fontWeight:700}}>RISK MANAGEMENT STATION</div>
                  <div style={{fontSize:8,color:C.t3,marginTop:2,fontFamily:'Inter,sans-serif'}}>GS1 · XAUUSD · SL $150 structural · TP ~$15 (0.75×ORB) · $100/lot per $1 move</div>
                </div>
                <span className={`qc-badge ${riskBlock?'qc-b-block':riskWarn?'qc-b-warn':'qc-b-ok'}`}>{riskBlock?'BLOCKED':riskWarn?'WARN':'CLEAR'}</span>
              </div>

              {/* Lot size input */}
              <div style={{background:C.s1,border:`1px solid ${riskBlock?C.red2:riskWarn?C.warn2:C.b2}`,padding:'10px 14px',transition:'border-color .2s'}}>
                <div style={{fontSize:8,color:C.t3,letterSpacing:1,marginBottom:8,fontFamily:'JetBrains Mono,monospace'}}>SET LOT SIZE</div>
                <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                  <button onClick={()=>{const v=Math.max(0.01,+(lotSize-0.01).toFixed(2));setLotSize(v);setLotInput(v.toFixed(2));setLotSaved(false);}}
                    style={{width:28,height:28,background:C.b2,border:'none',color:C.t,fontFamily:'JetBrains Mono,monospace',fontSize:15,cursor:'pointer',flexShrink:0}}>−</button>
                  <input type="number" value={lotInput} min="0.01" step="0.01"
                    onChange={e=>{setLotInput(e.target.value);const v=parseFloat(e.target.value);if(!isNaN(v)&&v>0){setLotSize(v);setLotSaved(false);}}}
                    style={{width:80,background:C.bg,border:`1px solid ${riskBlock?C.red2:riskWarn?C.warn2:C.b2}`,color:riskColor,fontFamily:'JetBrains Mono,monospace',fontSize:16,textAlign:'center',padding:'4px 8px',outline:'none',fontWeight:700}}/>
                  <button onClick={()=>{const v=+(lotSize+0.01).toFixed(2);setLotSize(v);setLotInput(v.toFixed(2));setLotSaved(false);}}
                    style={{width:28,height:28,background:C.b2,border:'none',color:C.t,fontFamily:'JetBrains Mono,monospace',fontSize:15,cursor:'pointer',flexShrink:0}}>+</button>
                  <span style={{fontSize:9,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>LOTS</span>
                  <div style={{marginLeft:'auto',display:'flex',gap:4}}>
                    {[{v:recLot,lbl:'1%',col:C.green2},{v:+(recLot*1.5).toFixed(2),lbl:'1.5%',col:C.warn2},{v:+(recLot*2).toFixed(2),lbl:'2%',col:C.red2}].map(p=>(
                      <button key={p.lbl} onClick={()=>{setLotSize(p.v);setLotInput(p.v.toFixed(2));setLotSaved(false);}}
                        style={{padding:'3px 8px',background:'transparent',border:`1px solid ${p.col}`,color:p.col,fontSize:7,fontFamily:'JetBrains Mono,monospace',cursor:'pointer',letterSpacing:.5,lineHeight:1.4}}>
                        {p.v.toFixed(2)}<br/>{p.lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Warning / Block banner */}
              {(riskBlock||riskWarn)&&(
                <div style={{border:`1px solid ${riskBlock?C.red2:C.warn2}`,background:riskBlock?'rgba(192,48,64,.14)':'rgba(208,160,48,.10)',padding:'8px 12px'}}>
                  <div style={{fontSize:9,fontFamily:'JetBrains Mono,monospace',fontWeight:700,color:riskBlock?C.red2:C.warn2,letterSpacing:1}}>
                    {riskBlock?'⛔  EXECUTION BLOCKED — EXCEEDS FTMO DAILY LIMIT':'⚠  RISK WARNING — APPROACHING SAFE THRESHOLD'}
                  </div>
                  <div style={{fontSize:8,color:C.t2,marginTop:5,lineHeight:1.7,fontFamily:'Inter,sans-serif'}}>
                    {riskBlock
                      ?`$${riskAmt.toFixed(0)} risk (${riskPct.toFixed(2)}% equity) would breach the FTMO $${dailyLimit.toFixed(0)} daily loss cap. Reduce to ${recLot.toFixed(2)} lots or less.`
                      :`${riskPct.toFixed(2)}% equity exposed. Daily budget used: ${budgetPct.toFixed(1)}%. Recommended max: ${recLot.toFixed(2)} lots at 1% risk.`
                    }
                  </div>
                </div>
              )}

              {/* Metrics grid */}
              <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:6}}>
                {[
                  {lbl:'RISK / TRADE',   val:`$${riskAmt.toFixed(0)}`,    sub:`${riskPct.toFixed(2)}% equity`,             col:riskColor},
                  {lbl:'REWARD / TRADE', val:`$${rewardAmt.toFixed(0)}`,  sub:`${((rewardAmt/accEq)*100).toFixed(2)}% gain`,col:C.green2},
                  {lbl:'TP / SL',         val:`1 : ${(GS1_SL/GS1_TP).toFixed(1)}`, sub:'97.5% WR overcomes R:R',                col:C.blue3},
                  {lbl:'DAILY BUDGET',   val:`$${dailyRemain.toFixed(0)}`,sub:'remaining today',                            col:dailyRemain>riskAmt*2?C.green2:dailyRemain>riskAmt?C.warn2:C.red2},
                  {lbl:'BUDGET USED',    val:`${budgetPct.toFixed(1)}%`,  sub:`of $${dailyLimit.toFixed(0)} limit`,         col:budgetPct>=75?C.red2:budgetPct>=40?C.warn2:C.green2},
                  {lbl:'RECOMMENDED',    val:`${recLot.toFixed(2)} lots`, sub:'at 1% equity risk',                          col:C.gold},
                ].map(m=>(
                  <div key={m.lbl} className="qc-fstat">
                    <div className="qc-fs-l">{m.lbl}</div>
                    <div className="qc-fs-v" style={{color:m.col}}>{m.val}</div>
                    <div className="qc-fs-s">{m.sub}</div>
                  </div>
                ))}
              </div>

              {/* FTMO Challenge Pace */}
              <div>
                <div className="qc-stitle" style={{marginBottom:6}}>FTMO CHALLENGE PACE · TRAILING STOP MODEL</div>
                <div style={{fontSize:7,color:C.t3,fontFamily:'Inter,sans-serif',marginBottom:8,lineHeight:1.6}}>
                  Trail plan: BE at TP1 ($15) · lock +$15 at TP2 · lock +$30 at TP3 · let runners go<br/>
                  97.5% reach TP1 → 35% scratch to BE · 40% exit +$15 · 15% exit +$30 · 10% runners
                </div>
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6,marginBottom:8}}>
                  {[
                    {lbl:'EV / TRADE',     val:`+$${trailEVperTrade.toFixed(0)}`,  col:trailEVperTrade>0?C.green2:C.red2},
                    {lbl:'EV / WEEK',      val:`+$${(expectedWeekly).toFixed(0)}`, col:C.gold},
                    {lbl:'ANNUAL (71 tr)', val:`+$${annualPnL_71.toFixed(0)} · ${(annualPnL_71/accEq*100).toFixed(1)}%`, col:C.blue3},
                    {lbl:'ANNUAL (96 tr)', val:`+$${annualPnL_96.toFixed(0)} · ${(annualPnL_96/accEq*100).toFixed(1)}%`, col:C.teal2},
                  ].map(m=>(
                    <div key={m.lbl} className="qc-fstat">
                      <div className="qc-fs-l">{m.lbl}</div>
                      <div className="qc-fs-v" style={{color:m.col,fontSize:10}}>{m.val}</div>
                    </div>
                  ))}
                </div>
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6}}>
                  {[
                    {lbl:'PHASE 1 (10%) · 71 tr/yr', val:phase1Months_71, col:C.gold,  bg:'rgba(200,152,32,.08)'},
                    {lbl:'PHASE 1 (10%) · 96 tr/yr', val:phase1Months_96, col:C.green2,bg:'rgba(34,160,96,.08)'},
                    {lbl:'PHASE 2 (5%)  · 71 tr/yr', val:phase2Months_71, col:C.gold,  bg:'rgba(200,152,32,.06)'},
                    {lbl:'PHASE 2 (5%)  · 96 tr/yr', val:phase2Months_96, col:C.green2,bg:'rgba(34,160,96,.06)'},
                  ].map(m=>(
                    <div key={m.lbl} style={{background:m.bg,border:`1px solid ${m.col}33`,padding:'8px 10px',textAlign:'center'}}>
                      <div style={{fontSize:6,color:C.t3,letterSpacing:1,fontFamily:'Inter,sans-serif',marginBottom:4}}>{m.lbl}</div>
                      <div style={{fontSize:16,fontFamily:'JetBrains Mono,monospace',fontWeight:700,color:m.col}}>
                        {m.val>0?m.val.toFixed(1):'—'}
                        <span style={{fontSize:9,fontWeight:400,marginLeft:2}}>mo</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{marginTop:6,fontSize:7,color:C.t3,fontFamily:'Inter,sans-serif',lineHeight:1.6}}>
                  Total per challenge: <span style={{color:C.gold,fontFamily:'JetBrains Mono,monospace'}}>{(phase1Months_71+phase2Months_71).toFixed(0)}–{(phase1Months_96+phase2Months_96).toFixed(0)} months</span> ·
                  To cut Phase 1 to &lt;9 mo → use 2% risk or add London setups (130+ trades/yr)
                </div>
              </div>

              {/* Apply button */}
              <button
                disabled={riskBlock}
                onClick={()=>{
                  localStorage.setItem('qb_lot_size', lotSize.toString());
                  setLotSaved(true);
                  setTimeout(()=>setLotSaved(false), 2500);
                  // No backend call: live lot is computed by webhook.js as
                  // riskPct / SL-distance. This input is a local preview only.
                }}
                style={{
                  marginTop:4,padding:'10px 0',
                  background:riskBlock?'transparent':lotSaved?'rgba(34,160,96,.12)':C.b2,
                  border:`1px solid ${riskBlock?C.red2:lotSaved?C.green2:C.b}`,
                  color:riskBlock?C.red2:lotSaved?C.green2:C.t,
                  fontFamily:'JetBrains Mono,monospace',fontSize:10,letterSpacing:2,
                  cursor:riskBlock?'not-allowed':'pointer',fontWeight:700,transition:'all .25s',
                }}
              >
                {riskBlock?`BLOCKED — MAX SAFE LOT: ${recLot.toFixed(2)}`:lotSaved?`✓ LOT SIZE ${lotSize.toFixed(2)} APPLIED`:'APPLY LOT SIZE'}
              </button>

              {/* ── SP500 Risk Station ────────────────────────────────── */}
              <div style={{marginTop:10,borderTop:`1px solid ${C.b}`,paddingTop:10}}>

                {/* SP500 Header */}
                <div style={{display:'flex',alignItems:'flex-start',justifyContent:'space-between',marginBottom:10}}>
                  <div>
                    <div style={{fontFamily:'JetBrains Mono,monospace',fontSize:10,letterSpacing:2,color:C.blue3,fontWeight:700}}>S&P500 RISK STATION</div>
                    <div style={{fontSize:8,color:C.t3,marginTop:2,fontFamily:'Inter,sans-serif'}}>SP500 · US500.cash · SL 150pt structural · TP ~22pt (0.75×ORB) · $1/lot per 1pt move</div>
                  </div>
                  <span className={`qc-badge ${riskBlockSP?'qc-b-block':riskWarnSP?'qc-b-warn':'qc-b-ok'}`}>{riskBlockSP?'BLOCKED':riskWarnSP?'WARN':'CLEAR'}</span>
                </div>

                {/* SP500 Lot input */}
                <div style={{background:C.s1,border:`1px solid ${riskBlockSP?C.red2:riskWarnSP?C.warn2:C.blue3}33`,padding:'10px 14px',transition:'border-color .2s',marginBottom:8}}>
                  <div style={{fontSize:8,color:C.t3,letterSpacing:1,marginBottom:8,fontFamily:'JetBrains Mono,monospace'}}>SET LOT SIZE · SP500</div>
                  <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
                    <button onClick={()=>{const v=Math.max(0.01,+(lotSizeSP-0.01).toFixed(2));setLotSizeSP(v);setLotInputSP(v.toFixed(2));setLotSavedSP(false);}}
                      style={{width:28,height:28,background:C.b2,border:'none',color:C.t,fontFamily:'JetBrains Mono,monospace',fontSize:15,cursor:'pointer',flexShrink:0}}>−</button>
                    <input type="number" value={lotInputSP} min="0.01" step="0.01"
                      onChange={e=>{setLotInputSP(e.target.value);const v=parseFloat(e.target.value);if(!isNaN(v)&&v>0){setLotSizeSP(v);setLotSavedSP(false);}}}
                      style={{width:80,background:C.bg,border:`1px solid ${riskBlockSP?C.red2:riskWarnSP?C.warn2:C.blue3}`,color:riskColorSP,fontFamily:'JetBrains Mono,monospace',fontSize:16,textAlign:'center',padding:'4px 8px',outline:'none',fontWeight:700}}/>
                    <button onClick={()=>{const v=+(lotSizeSP+0.01).toFixed(2);setLotSizeSP(v);setLotInputSP(v.toFixed(2));setLotSavedSP(false);}}
                      style={{width:28,height:28,background:C.b2,border:'none',color:C.t,fontFamily:'JetBrains Mono,monospace',fontSize:15,cursor:'pointer',flexShrink:0}}>+</button>
                    <span style={{fontSize:9,color:C.t3,fontFamily:'JetBrains Mono,monospace'}}>LOTS</span>
                    <div style={{marginLeft:'auto',display:'flex',gap:4}}>
                      {[{v:recLotSP,lbl:'1%',col:C.green2},{v:+(recLotSP*1.5).toFixed(2),lbl:'1.5%',col:C.warn2},{v:+(recLotSP*2).toFixed(2),lbl:'2%',col:C.red2}].map(p=>(
                        <button key={p.lbl} onClick={()=>{setLotSizeSP(p.v);setLotInputSP(p.v.toFixed(2));setLotSavedSP(false);}}
                          style={{padding:'3px 8px',background:'transparent',border:`1px solid ${p.col}`,color:p.col,fontSize:7,fontFamily:'JetBrains Mono,monospace',cursor:'pointer',letterSpacing:.5,lineHeight:1.4}}>
                          {p.v.toFixed(2)}<br/>{p.lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* SP500 Metrics grid */}
                <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:6,marginBottom:8}}>
                  {[
                    {lbl:'RISK / TRADE',   val:`$${riskAmtSP.toFixed(0)}`,   sub:`${riskPctSP.toFixed(2)}% equity`,              col:riskColorSP},
                    {lbl:'REWARD / TRADE', val:`$${rewardAmtSP.toFixed(0)}`, sub:`${((rewardAmtSP/accEq)*100).toFixed(2)}% gain`, col:C.green2},
                    {lbl:'TP / SL',        val:`1 : ${(SP500_SL/SP500_TP).toFixed(1)}`, sub:'98% WR overcomes R:R',              col:C.blue3},
                    {lbl:'DAILY BUDGET',   val:`$${dailyRemain.toFixed(0)}`, sub:'remaining today',                               col:dailyRemain>riskAmtSP*2?C.green2:dailyRemain>riskAmtSP?C.warn2:C.red2},
                    {lbl:'BUDGET USED',    val:`${budgetPctSP.toFixed(1)}%`, sub:`of $${dailyLimit.toFixed(0)} limit`,            col:budgetPctSP>=75?C.red2:budgetPctSP>=40?C.warn2:C.green2},
                    {lbl:'RECOMMENDED',    val:`${recLotSP.toFixed(2)} lots`,sub:'at 1% equity risk',                             col:C.blue3},
                  ].map(m=>(
                    <div key={m.lbl} className="qc-fstat">
                      <div className="qc-fs-l">{m.lbl}</div>
                      <div className="qc-fs-v" style={{color:m.col}}>{m.val}</div>
                      <div className="qc-fs-s">{m.sub}</div>
                    </div>
                  ))}
                </div>

                {/* vs Gold comparison callout */}
                <div style={{background:'rgba(41,98,255,.06)',border:`1px solid ${C.blue3}22`,padding:'8px 12px',marginBottom:8}}>
                  <div style={{fontSize:8,color:C.t3,fontFamily:'JetBrains Mono,monospace',letterSpacing:1,marginBottom:4}}>SCALE COMPARISON · 1% RISK ON ${(accEq/1000).toFixed(0)}K</div>
                  <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:6}}>
                    <div style={{textAlign:'center'}}>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'Inter,sans-serif'}}>GOLD · XAUUSD</div>
                      <div style={{fontSize:14,fontFamily:'JetBrains Mono,monospace',fontWeight:700,color:C.gold}}>{recLot.toFixed(2)}</div>
                      <div style={{fontSize:6,color:C.t3}}>lots · $150/lot SL</div>
                    </div>
                    <div style={{textAlign:'center'}}>
                      <div style={{fontSize:7,color:C.t3,fontFamily:'Inter,sans-serif'}}>S&P500 · US500</div>
                      <div style={{fontSize:14,fontFamily:'JetBrains Mono,monospace',fontWeight:700,color:C.blue3}}>{recLotSP.toFixed(2)}</div>
                      <div style={{fontSize:6,color:C.t3}}>lots · $150/lot SL</div>
                    </div>
                  </div>
                  <div style={{marginTop:4,fontSize:7,color:C.t3,fontFamily:'Inter,sans-serif',textAlign:'center'}}>
                    SP500 is <span style={{color:C.blue3,fontFamily:'JetBrains Mono,monospace',fontWeight:700}}>{recLot>0?(recLotSP/recLot).toFixed(0)+'×':'—'}</span> more lots — same dollar risk, same 1% rule
                  </div>
                </div>

                {/* SP500 Apply button */}
                <button
                  disabled={riskBlockSP}
                  onClick={()=>{
                    localStorage.setItem('qb_lot_size_sp', lotSizeSP.toString());
                    setLotSavedSP(true);
                    setTimeout(()=>setLotSavedSP(false), 2500);
                    // Local preview only — see the gold button above.
                  }}
                  style={{
                    width:'100%',padding:'10px 0',
                    background:riskBlockSP?'transparent':lotSavedSP?'rgba(34,160,96,.12)':C.b2,
                    border:`1px solid ${riskBlockSP?C.red2:lotSavedSP?C.green2:C.blue3}`,
                    color:riskBlockSP?C.red2:lotSavedSP?C.green2:C.blue3,
                    fontFamily:'JetBrains Mono,monospace',fontSize:10,letterSpacing:2,
                    cursor:riskBlockSP?'not-allowed':'pointer',fontWeight:700,transition:'all .25s',
                  }}
                >
                  {riskBlockSP?`BLOCKED — MAX SAFE LOT: ${recLotSP.toFixed(2)}`:lotSavedSP?`✓ SP500 LOT ${lotSizeSP.toFixed(2)} APPLIED`:'APPLY SP500 LOT SIZE'}
                </button>

              </div>

            </div>
          </div>

          {/* SIGNAL NEXUS */}
          <div className={`qc-view${activeView==='nexus'?' active':''}`} id="qc-view-nexus">
            <div className="qc-nx">
              <div className="qc-hm-wrap" ref={hmWrap}><canvas ref={hmRef}/></div>
              <div className="qc-sess-edges">
                <div className="qc-se-t">SESSION EDGE BY SPECIALIST</div>
                {[
                  {lbl:'GOLD S1 · Frankfurt ORB', key:'gold-specialist',     bkWr:61, col:C.gold},
                  {lbl:'NAS100 · AMD FVG',         key:'nas100-specialist',   bkWr:60, col:C.blue3},
                  {lbl:'GER40 · B+G Tue/Thu',      key:'ger40-bg-specialist', bkWr:64, col:C.teal2},
                ].map(s=>{
                  const wr=perf?.[s.key]?.winRate;
                  return (
                    <div key={s.lbl} className="qc-se-r">
                      <div className="qc-se-lbl"><span>{s.lbl}</span><span style={{color:wr!=null?C.green2:C.t3}}>{wr!=null?wr.toFixed(0)+'%':s.bkWr+'%*'}</span></div>
                      <div className="qc-se-bar"><div className="qc-se-fill" style={{width:wr!=null?`${Math.min(wr,100)}%`:'0%',background:s.col}}/></div>
                    </div>
                  );
                })}
                <div style={{marginTop:10,borderTop:`1px solid ${C.b}`,paddingTop:8}}>
                  <div className="qc-stitle" style={{marginBottom:6}}>BEST ENTRY WINDOWS</div>
                  <div style={{fontSize:9,color:C.t2,display:'flex',flexDirection:'column',gap:3}}>
                    <span><span className="qc-mono" style={{color:C.gold}}>07:00</span> Frankfurt ORB — GS1</span>
                    <span><span className="qc-mono" style={{color:C.teal2}}>08:00</span> GER40 B+G window</span>
                    <span><span className="qc-mono" style={{color:C.blue3}}>13:30</span> NY open + NAS AMD</span>
                    <span><span className="qc-mono" style={{color:C.gold}}>13:30</span> GS1 NY ORB</span>
                  </div>
                </div>
              </div>
              <div className="qc-sigs">
                <div className="qc-sigs-t">RECENT SIGNALS</div>
                <div className="qc-sig-row" style={{fontSize:8,color:C.t3}}><span>TIME</span><span>SPEC</span><span>DIR</span><span>REASON</span><span>RESULT</span></div>
                {(ledger||[]).filter(t=>t.closedAt).sort((a,b)=>(b.closedAt||0)-(a.closedAt||0)).slice(0,6).map((t,i)=>{
                  const spec=(t.template||'').replace('ger40-bg-specialist','GER').replace('nas100-specialist','NAS').replace('gold-specialist-2','GS2').replace('gold-specialist','GS1');
                  const dir=(t.direction||'BUY').toUpperCase();
                  const pnl=t.finalPnL??0;
                  return (
                    <div key={i} className="qc-sig-row">
                      <span style={{color:C.t2}}>{fmtDate(t.closedAt)}</span>
                      <span style={{color:C.gold}}>{spec}</span>
                      <span style={{color:dir==='BUY'||dir==='LONG'?C.green2:C.red2}}>{dir}</span>
                      <span style={{color:C.t2}}>{t.symbol||'—'} entry</span>
                      <span style={{color:pnl>=0?C.green2:C.red2}}>{fmtMony(pnl)}</span>
                    </div>
                  );
                })}
                {!(ledger||[]).filter(t=>t.closedAt).length&&<div className="qc-sig-row" style={{color:C.t3,gridColumn:'1/-1',padding:'4px 0'}}>No signals closed yet — monitoring</div>}
              </div>
            </div>
          </div>
        </div>

        {/* ═══ RIGHT PANEL ═══ */}
        <div id="qc-right" className="qc-scroll">
          {SPECS.map(sp=>{
            const pos = activePosFor(positions, sp.key);
            const wr  = perf?.[sp.key]?.winRate ?? sp.wr;
            const pnlDay = todayPnLFor(ledger, sp.key);
            const mc  = sp.label==='GS1'?mcGs1:sp.label==='NAS'?mcNas:mcGer;
            return (
              <div key={sp.key} className="qc-spec-card">
                <div className="qc-sc-hdr">
                  <div>
                    <div className="qc-sc-name">{sp.label==='GS1'?'GOLD SPECIALIST 1':sp.label==='GS2'?'GOLD SPECIALIST 2':sp.label==='NAS'?'NAS100 SPECIALIST':'GER40 SPECIALIST'}</div>
                    <div className="qc-sc-sym">{sp.sym} · {sp.tf}</div>
                  </div>
                  <div className={`qc-sc-tog${specOn[sp.label.toLowerCase()]?' on':''}`} onClick={()=>togSpec(sp.label.toLowerCase())}/>
                </div>
                {(()=>{
                  const lv=perf?.[sp.key]; const hasLive=lv?.trades>0;
                  const dispWr=lv?.winRate!=null?lv.winRate.toFixed(1)+'%':sp.wr+'%*';
                  const dispPf=lv?.profitFactor!=null?lv.profitFactor.toFixed(2):sp.pf+'*';
                  const dispTr=hasLive?lv.trades:sp.trades+(hasLive?'':'/yr*');
                  const wrCol=lv?.winRate!=null?C.green2:C.t2;
                  const pfCol=lv?.profitFactor!=null?C.blue3:C.t2;
                  const trCol=hasLive?C.gold:C.t2;
                  return (
                    <div className="qc-sc-metrics">
                      <div className="qc-sc-m"><div className="qc-sc-mv" style={{color:wrCol}}>{dispWr}</div><div className="qc-sc-ml">WIN RATE</div></div>
                      <div className="qc-sc-m"><div className="qc-sc-mv" style={{color:pfCol}}>{dispPf}</div><div className="qc-sc-ml">PROF FAC</div></div>
                      <div className="qc-sc-m"><div className="qc-sc-mv" style={{color:trCol}}>{dispTr}</div><div className="qc-sc-ml">{hasLive?'TRADES':'TRADES/YR'}</div></div>
                    </div>
                  );
                })()}
                <div className="qc-sc-sess">
                  {sp.sessions.map(s=><span key={s} className={`qc-sc-s${(s.includes('LONDON')&&sessions.london)||(s.includes('NY')&&sessions.ny)||(s.includes('FRANKFURT')&&sessions.london)||(s.includes('ASIAN')&&sessions.asian)?' active':''}`}>{s}</span>)}
                  {sp.dayOnly&&<span className="qc-sc-s day">TUE+THU ONLY</span>}
                </div>
                {pos&&<div style={{fontSize:8,fontFamily:'JetBrains Mono,monospace',color:(pos.unrealizedProfit||0)>=0?C.green2:C.red2,marginBottom:3}}>↕ OPEN {fmtMony(pos.unrealizedProfit)}</div>}
                {pnlDay!==0&&<div style={{fontSize:8,fontFamily:'JetBrains Mono,monospace',color:pnlDay>0?C.green2:C.red2,marginBottom:3}}>Today {fmtMony(pnlDay)}</div>}
                <canvas ref={mc} height={28} style={{width:'100%',display:'block'}}/>
              </div>
            );
          })}

          {/* Correlation guard */}
          <div className="qc-corr-blk">
            <div style={{fontFamily:'JetBrains Mono,monospace',fontSize:8,color:C.t3,letterSpacing:1,marginBottom:6,display:'flex',justifyContent:'space-between'}}>
              <span>CORRELATION GUARD</span>
              <span style={{color:openPos.length<=1?C.green2:openPos.length<=2?C.warn2:C.red2}}>{openPos.length<=1?'LOW':openPos.length<=2?'MODERATE':'HIGH'} RISK</span>
            </div>
            <canvas ref={corrRef} height={38} style={{width:'100%',display:'block'}}/>
            <div style={{marginTop:5,display:'grid',gridTemplateColumns:'1fr 1fr',gap:4,fontSize:8,color:C.t3}}>
              <span>XAU/NAS: <span className="qc-mono" style={{color:C.t2}}>—</span></span>
              <span>XAU/GER: <span className="qc-mono" style={{color:C.t2}}>—</span></span>
            </div>
          </div>

          {/* News */}
          <div className="qc-news-sec">
            <div className="qc-news-hdr">UPCOMING NEWS</div>
            {(upcomingNews||[]).filter(n=>['USD','EUR'].includes(n.currency)&&n.impact!=='low').slice(0,5).map((n,i)=>{
              const mAbs=Math.abs(n.minutesAway);
              const when=n.minutesAway<=0?`${mAbs}m ago`:mAbs<60?`in ${mAbs}m`:mAbs<1440?`in ${Math.round(mAbs/60)}h`:`in ${Math.round(mAbs/1440)}d`;
              return (
                <div key={i} className="qc-ne">
                  <div className={`qc-ne-impact ${n.impact}`}>{n.impact.toUpperCase()} · {n.currency}</div>
                  <div className="qc-ne-title">{n.event}</div>
                  <div className="qc-ne-meta"><span className="qc-mono">{new Date(n.time).toUTCString().slice(17,22)} UTC</span><span className="qc-ne-cd">{when}</span></div>
                </div>
              );
            })}
            {!(upcomingNews||[]).filter(n=>['USD','EUR'].includes(n.currency)&&n.impact!=='low').length&&(
              <div style={{fontSize:9,color:C.t3,fontFamily:'Inter,sans-serif',padding:'4px 0'}}>No high-impact news next 24h</div>
            )}
          </div>
        </div>
      </div>

      {/* CONTROLS */}
      <div id="qc-controls">
        <div className="qc-ctl-grp">
          <span className="qc-ctl-lbl">SPECIALISTS</span>
          {['GS1','NAS','GER'].map(k=>(
            <button key={k} className={`qc-btn${specOn[k.toLowerCase()]?' on-g':''}`} onClick={()=>togSpec(k.toLowerCase())}>{k}</button>
          ))}
        </div>
        <div className="qc-sep"/>
        <div className="qc-ctl-grp">
          <span className="qc-ctl-lbl">PANELS</span>
          <button className="qc-btn on" onClick={()=>{const e=document.getElementById('qc-left');e.style.display=e.style.display==='none'?'':'none';}}>LEFT</button>
          <button className="qc-btn on" onClick={()=>{const e=document.getElementById('qc-right');e.style.display=e.style.display==='none'?'':'none';}}>RIGHT</button>
        </div>
        <div className="qc-sep"/>
        <div className="qc-ctl-grp">
          <span className="qc-ctl-lbl">VIEW</span>
          {[['telemetry','TELEMETRY'],['performance','PERF'],['jarvis','JARVIS'],['risk','RISK'],['nexus','NEXUS']].map(([k,lbl])=>(
            <button key={k} className={`qc-btn${activeView===k?' on':''}`} onClick={()=>switchView(k)}>{lbl}</button>
          ))}
        </div>
        <div className="qc-sep"/>
        <div className="qc-ctl-grp">
          <span className="qc-ctl-lbl">FILTERS</span>
          <button className="qc-btn on">NEWS FILTER</button>
          <button className="qc-btn on">FTMO GUARD</button>
          <button className="qc-btn on">CORR GUARD</button>
        </div>
        <div className="qc-sep"/>
        <div className="qc-ctl-grp">
          <button className="qc-btn danger" onClick={()=>confirm('Reset JARVIS session state?')}>RESET JARVIS</button>
        </div>
      </div>
    </div>
  );
}
