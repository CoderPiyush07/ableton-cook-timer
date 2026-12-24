'use strict';
const engine = require(process.argv[2] || '../src/keybpm-engine.js');
const SR=44100, mf=m=>440*Math.pow(2,(m-69)/12);
function synth(c){
 const beat=60/c.bpm, bars=16, out=new Float32Array(Math.ceil((bars*4*beat+0.5)*SR));
 let seed=c.seed||12345; const rand=()=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed/0x7fffffff;};
 const det=Math.pow(2,(c.detune||0)/1200);
 function tone(t0,midi,dur,amp,harm,decay,type){
  const s=Math.floor(t0*SR),len=Math.floor(dur*SR),f=mf(midi)*det;
  for(let i=0;i<len&&s+i<out.length;i++){const t=i/SR;let env=Math.min(1,t*150);
   env*= type==='pad'?Math.min(1,(dur-t)*3)*(0.7+0.3*Math.sin(2*Math.PI*0.7*t)) : Math.exp(-t*decay);
   let v=0;harm.forEach((h,k)=>{v+=h*Math.sin(2*Math.PI*f*(k+1)*t+(k?0.3:0));});
   if(type==='saw')v=0.6*v+0.25*Math.sin(2*Math.PI*f*t*1.003);
   out[s+i]+=amp*env*v;}}
 function kick(t0,amp=0.9){const s=Math.floor(t0*SR),len=0.3*SR;let ph=0;
  for(let i=0;i<len&&s+i<out.length;i++){const t=i/SR;ph+=2*Math.PI*(42+95*Math.exp(-t*28))/SR;out[s+i]+=amp*Math.exp(-t*10)*Math.sin(ph);}}
 function noise(t0,dur,amp,decay,hp){const s=Math.floor(t0*SR),len=Math.floor(dur*SR);let prev=0,lp=0;
  for(let i=0;i<len&&s+i<out.length;i++){const t=i/SR,w=rand()*2-1;lp+=0.25*(w-lp);const v=hp?w-prev:lp*2;prev=w;out[s+i]+=amp*Math.exp(-t*decay)*v;}}
 const progs={
  popMaj:[[0,'maj'],[7,'maj'],[9,'min'],[5,'maj']],
  viMaj:[[9,'min'],[5,'maj'],[0,'maj'],[7,'maj']],
  popMin:[[0,'min'],[8,'maj'],[3,'maj'],[10,'maj']],
  trapMin:[[0,'min'],[0,'min'],[8,'maj'],[10,'maj']],
  dorianMin:[[0,'min'],[5,'maj'],[0,'min'],[7,'min']],
 };
 const prog=progs[c.prog], scale=c.mode==='major'?[0,2,4,5,7,9,11]:[0,2,3,5,7,8,10];
 const tonic=57+((c.pc-9+12)%12);
 const swing=c.swing||0;
 for(let bar=0;bar<bars;bar++){
  const [off,q]=prog[bar%4], root=tonic-24+off, third=q==='maj'?4:3, bs=bar*4*beat;
  const chord=[root+24,root+24+third,root+31,root+36];
  // drums by style
  for(let b=0;b<4;b++){const t=bs+b*beat;
   if(c.style==='four'){kick(t); if(b%2)noise(t,0.15,0.3,20,false); noise(t+beat/2,0.05,0.18,80,true); noise(t,0.03,0.06,110,true);}
   else if(c.style==='trap'){ if(b===0||b===2.5)kick(t); if(b===0)kick(t); if(b===2)noise(t,0.2,0.38,16,false);
     for(let s16=0;s16<4;s16++)noise(t+s16*beat/4+(s16%2?swing*beat:0),0.03,s16%2?0.09:0.14,100,true);}
   else if(c.style==='hiphop'){ if(b===0||b===2)kick(t); if(b===2)kick(t+beat*0.75,0.6); if(b%2)noise(t,0.16,0.34,18,false);
     for(let e=0;e<2;e++)noise(t+e*beat/2+(e?swing*beat:0),0.04,0.13,90,true);}
   else if(c.style==='ballad'){ if(b===0||b===2)kick(t,0.55); if(b%2)noise(t,0.18,0.16,14,false); noise(t+beat/2,0.06,0.05,60,true);}
   else if(c.style==='rock'){kick(t,0.8); if(b%2)noise(t,0.15,0.36,20,false); for(let e=0;e<2;e++)noise(t+e*beat/2,0.04,0.15,90,true);}
   else if(c.style==='dnb'){ if(b===0||b===2.5)kick(t,0.85); if(b===1||b===3)noise(t,0.14,0.34,22,false);
     for(let s16=0;s16<4;s16++)noise(t+s16*beat/4,0.025,0.08,120,true);}
  }
  if(c.style==='trap'&&bar%2===1)kick(bs+2.5*beat,0.8);
  // bass
  if(c.style==='trap'||c.style==='ballad'){tone(bs,root+12,beat*3.6,0.42,[1,0.18,0.05],0.7);}
  else if(c.style==='hiphop'){[0,0.75,1.5,2.5,3.25].forEach(p=>tone(bs+p*beat,root+12,beat*0.7,0.36,[1,0.3,0.08],3));}
  else for(let e=0;e<8;e++)tone(bs+e*beat/2,root+12+(e%4===3?7:0),beat/2,0.3,[1,0.35,0.12],6);
  // chords pad/pluck
  chord.forEach(n=>tone(bs,n,beat*3.9,c.style==='ballad'?0.11:0.075,[1,0.45,0.2,0.07],1,'pad'));
  if(c.style!=='ballad')[0,1.5,2,3.5].forEach(p=>chord.slice(0,3).forEach(n=>tone(bs+p*beat,n+12,beat*0.45,0.05,[1,0.5,0.25],7)));
  // melody scale random walk
  let idx=4;
  for(let m=0;m<8;m++){ if(rand()<0.18)continue; idx=Math.max(0,Math.min(6,idx+Math.floor(rand()*5)-2));
   tone(bs+m*beat/2+(m%2?swing*beat:0),tonic+12+scale[idx],beat*0.48,0.14,[1,0.42,0.15,0.05],4.5);}
 }
 let peak=0;for(let i=0;i<out.length;i++)peak=Math.max(peak,Math.abs(out[i]));
 const g=0.92/peak;for(let i=0;i<out.length;i++)out[i]*=g;
 return out;
}
const NAMES_MAJ=['C','Db','D','Eb','E','F','F#','G','Ab','A','Bb','B'],NAMES_MIN=['C','C#','D','D#','E','F','F#','G','G#','A','Bb','B'];
const cases=[];
const styles=[['four',124,'popMaj','major'],['four',128,'viMaj','major'],['trap',70,'trapMin','minor'],['trap',75,'trapMin','minor'],
 ['hiphop',85,'popMin','minor'],['hiphop',92,'viMaj','major'],['ballad',72,'popMaj','major'],['ballad',68,'popMin','minor'],
 ['rock',140,'popMaj','major'],['rock',152,'popMin','minor'],['dnb',174,'popMin','minor'],['four',100,'dorianMin','minor']];
styles.forEach(([style,bpm,prog,mode],si)=>{
 [0,2,4,5,7,9,11].forEach((pc,i)=>{
  cases.push({style,bpm:bpm+((i%3)-1)*2,prog,mode,pc,seed:1000+si*97+i*13,swing:style==='hiphop'?0.09:0,
   label:`${style} ${(mode==='major'?NAMES_MAJ:NAMES_MIN)[pc]} ${mode} @${bpm+((i%3)-1)*2}`});
 });});
let bpmOk=0,oct=0,keyOk=0,rel=0,par=0;const fails=[];
const shard=process.env.SHARD?cases.filter((_,i)=>i%4==+process.env.SHARD):cases;
for(const c of shard){
 const r=engine.analyze(synth(c),SR);
 const expKey=(c.mode==='major'?NAMES_MAJ[c.pc]:NAMES_MIN[c.pc])+' '+c.mode;
 const gotKey=r.key.name.replace(/♭/g,'b').replace(/♯/g,'#');
 const ratio=r.bpm/c.bpm;
 const isOct=Math.abs(ratio-2)<0.03||Math.abs(ratio-0.5)<0.03;
 if(Math.abs(r.bpm-c.bpm)<=1)bpmOk++; else if(isOct)oct++;
 if(gotKey===expKey)keyOk++;
 else{
  const relPc=c.mode==='major'?(c.pc+9)%12:(c.pc+3)%12, relMode=c.mode==='major'?'minor':'major';
  const relName=(relMode==='major'?NAMES_MAJ[relPc]:NAMES_MIN[relPc])+' '+relMode;
  if(gotKey===relName)rel++;
  const parName=(c.mode==='major'?NAMES_MIN[c.pc]:NAMES_MAJ[c.pc])+' '+(c.mode==='major'?'minor':'major');
  if(gotKey===parName)par++;
 }
 if(Math.abs(r.bpm-c.bpm)>1||gotKey!==expKey)
  fails.push(`${c.label}: bpm ${r.bpm} (conf${r.bpmConfidence}) key ${gotKey} (conf${r.key.confidence}) cand ${r.keyCandidates.slice(0,3).map(k=>k.name).join('/')}`);
}
console.log(`n=${shard.length} BPM exact(±1) ${bpmOk} (${(100*bpmOk/shard.length).toFixed(0)}%) octave-err ${oct} other-bpm ${shard.length-bpmOk-oct}`);
console.log(`KEY exact ${keyOk} (${(100*keyOk/shard.length).toFixed(0)}%) relative-confusion ${rel} parallel ${par} other ${shard.length-keyOk-rel-par}`);
console.log(fails.join('\n'));
