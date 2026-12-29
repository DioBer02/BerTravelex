'use strict';
// Zufallsabläufe für den Abgleich Urlaub/Bereitschaft → Google-Kalender (lib/gkal.js, ab v2.56): node test/gkal-zufall.js [Startwert]
// Echter Skript-Code (nachgebaute Fassungen 1 und 2), nachgebauter Kalender, zufällige Eingaben, Monatswechsel und Google-Fehler.
// Regeln: nichts doppelt, nichts fehlt, älterer Urlaub geht nicht verloren, fremde Termine unverändert, zweiter Lauf ändert nichts.
process.env.GKAL_TEST='1'; process.env.NODE_ENV='test'; process.env.TZ='UTC';
const vm = require('vm');
const gk = require('../lib/gkal.js');
const c2 = gk.skriptCode('k'.repeat(32), 'Familie').replace('var FASSUNG = 3;', 'var FASSUNG = 2;').replace(', hand: hand', '');
const c1 = c2.replace('var FASSUNG = 2;', 'var FASSUNG = 1;').replace(', fremd: fremd', '').replace(/if \(!t\.isAllDayEvent\(\)\) \{[\s\S]*?continue;\n\s*\}/, 'if (!t.isAllDayEvent()) continue;');
if (/fremd: fremd|bisT/.test(c1)) throw new Error('Fassung 1 nicht nachgebaut');
const iso=d=>d.toISOString().slice(0,10), plus=(d,n)=>iso(new Date(Date.parse(d+'T00:00:00Z')+n*864e5));
let s=+process.argv[2]||1; const rnd=()=>{s=(s*1103515245+12345)&0x7fffffff;return s/0x7fffffff};
let E=[],n=0,pf=0; const K={getName:()=>'Familie',getId:()=>'k',isOwnedByMe:()=>true};
const T=e=>({getId:()=>e.id,getTag:()=>e.app?'urlaub':null,setTag:()=>{e.app=1},isAllDayEvent:()=>!e.zeit,isRecurringEvent:()=>false,getAllDayStartDate:()=>new Date(e.start),getAllDayEndDate:()=>new Date(e.ende),getStartTime:()=>new Date(e.start+'T07:15:00Z'),getEndTime:()=>new Date(plus(e.ende,-1)+'T12:15:00Z'),getTitle:()=>e.titel,setTitle:t=>{e.titel=t},removeAllReminders(){},deleteEvent:()=>{if(rnd()<pf)throw Error('x');E=E.filter(x=>x!==e)}});
K.getEvents=(a,b)=>E.filter(e=>e.start<iso(b)&&e.ende>iso(a)).map(T);K.getEventById=id=>{const e=E.find(x=>x.id===id);return e?T(e):null};
K.createAllDayEvent=(t,a,b)=>{if(rnd()<pf)throw Error('x');const e={id:'e'+(++n),titel:t,start:iso(a),ende:iso(b)};E.push(e);return T(e)};
const ctx=code=>{const c=vm.createContext({CalendarApp:{getCalendarsByName:()=>[K],getAllCalendars:()=>[K]},Utilities:{sleep(){},parseDate:x=>new Date(x+'T00:00:00Z'),formatDate:iso},Session:{getScriptTimeZone:()=>'x'},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},ContentService:{MimeType:{},createTextOutput:t=>({t,setMimeType(){return this}})}});vm.runInContext(code,c);return c};
const S=[ctx(c1),ctx(c2)]; let skript;
global.fetch=async(u,o)=>{const t=skript.doPost({postData:{contents:o.body}}).t;return{status:200,headers:{get:()=>null},text:async()=>t}};
const conf={url:'http://127.0.0.1:99/macros/s/'+'a'.repeat(30)+'/exec',token:'k'.repeat(32)};
(async()=>{let fehl=0,laeufe=0;
for(let r=0;r<150&&!fehl;r++){E=[];const U=new Set(),B=new Set();let abI=0;const abs=['2027-01-21','2027-02-21','2027-03-21','2027-04-21'],bis='2027-07-20';const hand=[];
 for(let i=0;i<4;i++){const d=plus('2027-01-23',7*Math.floor(rnd()*18));const e={id:'h'+(++n),titel:rnd()<.7?'Bereitschaft':'Zahnarzt',start:d,ende:plus(d,1)};if(!E.some(x=>x.start===d)){E.push(e);hand.push(JSON.stringify(e))}}
 let stand=new Set();
 for(let k=0;k<14;k++){const ab=abs[abI];
  for(let i=0;i<1+rnd()*3;i++){const d=plus(ab,-12+Math.floor(rnd()*60)),l=1+Math.floor(rnd()*9),w=rnd()<.6;for(let q=0;q<l;q++){const x=plus(d,q);if(x<'2027-01-21'&&abI===0&&x<ab)continue;w?U.add(x):U.delete(x)}}
  for(let i=0;i<2;i++){const d=plus('2027-01-23',7*Math.floor(rnd()*18));if(d>=ab){if(rnd()<.6){B.add(d);U.delete(d)}else B.delete(d)}}
  if(rnd()<.15){const e=E.filter(x=>x.app&&x.titel==='Bereitschaft')[0];if(e&&skript===S[1])e.zeit=1}
  const f=rnd()<.5?1:0;skript=S[(r+0)%2];
  const a={ab,bis,tage:[...U].filter(d=>d>=plus(ab,-60)).sort(),titel:'Urlaub',bereitschaft:[...B].filter(d=>d>=ab).sort(),fremdeTage:async ids=>new Set(E.filter(e=>/bereitschaft/i.test(e.titel)&&!ids.has(e.id)&&!e.app).map(e=>e.start))};
  const vor=new Set();for(const e of E)if(e.app&&e.titel==='Urlaub')for(let d=e.start;d<e.ende;d=plus(d,1))vor.add(d);
  if(f){pf=.4;for(let i=0;i<2;i++)await gk.abgleich(conf,a).catch(()=>{});pf=0}
  let x=await gk.abgleich(conf,a);laeufe++;if(x.bsFehler)throw Error(x.bsFehler);
  const y=await gk.abgleich(conf,a);
  const fehler=t=>{fehl++;console.log('✗',t,{r,k,ab,tage:a.tage.join(' '),bs:a.bereitschaft.join(' ')},E.map(e=>(e.app?'':'H')+e.titel[0]+e.start+'…'+e.ende).sort())};
  if(y.neu||y.weg||y.bs.neu||y.bs.weg)fehler('pendelt '+JSON.stringify(y));
  const ue=E.filter(e=>e.app&&e.titel==='Urlaub'),cnt={};for(const e of ue)for(let d=e.start;d<e.ende;d=plus(d,1))cnt[d]=(cnt[d]||0)+1;
  if(Object.values(cnt).some(c=>c>1))fehler('Urlaub doppelt');
  for(const d of U)if(d>=ab&&!cnt[d])fehler('Urlaub fehlt '+d);
  for(const d in cnt)if(d>=ab&&!U.has(d))fehler('Urlaub zu viel '+d);
  for(const d of vor)if(d<ab&&U.has(d)&&d>=plus(ab,-60)&&!cnt[d])fehler('älterer Urlaub verloren '+d);
  for(const d of a.bereitschaft){const c=E.filter(e=>/Bereitschaft/.test(e.titel)&&e.start===d).length;if(c!==1)fehler('Bereitschaft '+d+' '+c+'x')}
  for(const e of E)if(e.app&&e.titel==='Bereitschaft'&&e.start>=ab&&!B.has(e.start))fehler('Bereitschaft zu viel '+e.start);
  if(hand.some(h=>!E.some(e=>JSON.stringify(e)===h)))fehler('fremder Termin verändert');
  if(fehl)break;if(rnd()<.25&&abI<3)abI++;
 }}
console.log(fehl?'  ✗ Zufallsabläufe':'  ✓ Zufallsabläufe',laeufe,'Abgleiche, Startwert',process.argv[2]||1);process.exit(fehl?1:0)})().catch(e=>{console.log('Ausnahme',e.stack);process.exit(1)});
