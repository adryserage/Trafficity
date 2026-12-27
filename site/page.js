// Les volumes de journee.json sortent du moteur ; voir l'issue 37 pour le calcul.
const T={
 fr:{shut:'Fermer la rue',open:'Rouvrir la rue',closed:', fermé',time:(h,m)=>`${h} h ${m}`,effect:'<strong>+16\u00a0% de temps perdu</strong> par les voitures entre 8\u00a0h et 9\u00a0h. Regardez les petites rues voisines.',value:(h,a,b)=>`${h} h, ${a} véhicules-heures perdues${b===null?'':`, ${b} rue fermée`}`},
 en:{shut:'Close the street',open:'Reopen the street',closed:', closed',time:(h,m)=>`${h}:${m}`,effect:'<strong>16% more time lost</strong> by cars between 8 and 9 a.m. Watch the small streets nearby.',value:(h,a,b)=>`${h}:00, ${a} vehicle-hours lost${b===null?'':`, ${b} with the street closed`}`},
}[document.documentElement.lang.slice(0,2)]
const $=s=>document.querySelector(s),still=matchMedia('(prefers-reduced-motion:reduce)').matches
// Sans les volumes, la page redevient un texte simple (html:not(.js) dans page.css).
const D=await fetch(new URL('journee.json',import.meta.url)).then(r=>r.json()).catch(e=>{document.documentElement.classList.remove('js');throw e})
const steps=[...document.querySelectorAll('.step')],stage=$('#stage'),cv=$('#map'),g=cv.getContext('2d'),label=$('#label')
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v)),mix=(a,b,t)=>a+(b-a)*t
let hour=5,closed=false,touched=false,t=0,day=0,W=0,H=0,dpr=1,K=1,ox=0,oy=0,back
// Un « slot » = un tronçon dans un sens, comme dans le moteur.
const slots=[]
for(const [id,s] of D.segs.entries()){if(!s.k)continue
 const pts=[];for(let i=0;i<s.c.length;i+=2)pts.push([s.c[i],s.c[i+1]])
 for(const d of [0,1]){if(!s.p[d])continue
  const c=d?[...pts].reverse():pts,cum=[0];for(let i=1;i<c.length;i++)cum.push(cum[i-1]+Math.hypot(c[i][0]-c[i-1][0],c[i][1]-c[i-1][1]))
  slots.push({id,c,cum,len:cum.at(-1)||1,from:d?s.t:s.f,to:d?s.f:s.t,a:s.a.map(v=>v[d]),b:s.b.map(v=>v[d]),cap:s.p[d],two:s.p[0]&&s.p[1]})}}
const out=new Map;for(const s of slots){if(!out.has(s.from))out.set(s.from,[]);out.get(s.from).push(s)}
const vol=(s,k=t)=>{const h=Math.floor(hour)%24,f=hour-Math.floor(hour),n=(h+1)%24;return mix(mix(s.a[h],s.a[n],f),mix(s.b[h],s.b[n],f),k)}
const max=Math.max(...D.db),bars=$('#bars')
for(let h=5;h<24;h++){const i=document.createElement('i');i.style.setProperty('--a',D.da[h]/max);i.style.setProperty('--b',0);i.innerHTML=`<span>${h}</span>`;bars.append(i)}
function setClosed(v){closed=v;[...bars.children].forEach((i,k)=>i.style.setProperty('--b',v?D.db[k+5]/max:0))
 $('#close').textContent=v?T.open:T.shut;$('#again').textContent=v?T.open:T.shut
 $('#now').innerHTML=v?T.effect:''
 if(still){t=v?1:0;draw(0)}}
for(const b of ['#close','#again'])$(b).onclick=()=>{touched=true;setClosed(!closed)}
function size(){dpr=Math.min(2,devicePixelRatio||1);W=stage.clientWidth;H=stage.clientHeight;cv.width=W*dpr;cv.height=H*dpr
 const small=innerWidth<=800
 // Grand écran : la carte déborde à droite, le texte garde la gauche. Téléphone : centrée sur la rue.
 const [mx,my]=D.segs[D.closed].c
 if(small){K=W*1.55/1000;ox=W*.52-mx*K;oy=H*.52-my*K}else{K=Math.max(H*1.3,W*.7)/1000;ox=W*.68-mx*K;oy=H*.52-my*K}
 back=document.createElement('canvas');back.width=cv.width;back.height=cv.height;const b=back.getContext('2d');b.scale(dpr,dpr);b.fillStyle='#7d8d94'
 b.beginPath();for(const r of D.bld){for(let i=0;i<r.length;i+=2)b[i?'lineTo':'moveTo'](r[i]*K+ox,r[i+1]*K+oy);b.closePath()}b.fill()
 scroll();if(still)draw(0)}
function centre(s){const r=s.getBoundingClientRect();return r.top+r.height/2}
function scroll(){const mid=innerWidth<=800?innerHeight*.7:innerHeight/2;let h=+steps[0].dataset.h
 for(let i=0;i<steps.length-1;i++){const a=centre(steps[i]),b=centre(steps[i+1]);if(a<=mid){const f=clamp(((mid-a)/(b-a)-.25)/.5,0,1);h=mix(+steps[i].dataset.h,+steps[i+1].dataset.h,f)}}
 hour=h
 if(!touched){const want=steps.some(s=>'closed'in s.dataset&&s.getBoundingClientRect().top<innerHeight*.8);if(want!==closed)setClosed(want)}
 document.documentElement.classList.toggle('day',h>=6.8&&h<19.5)
 const H0=Math.floor(h);$('#clock').textContent=T.time(H0,String(Math.floor((h-H0)*60)).padStart(2,'0'))
 ;[...bars.children].forEach((b,k)=>b.classList.toggle('on',k+5===H0));if(document.activeElement!==$('#hour'))$('#hour').value=H0
 $('#hour').setAttribute('aria-valuetext',T.value(H0,D.da[H0],closed?D.db[H0]:null))
 const end=$('#journey').getBoundingClientRect().bottom;$('#day').classList.toggle('off',end<innerHeight*.9);$('header').classList.toggle('off',end<60)
 if(still)draw(0)}
addEventListener('scroll',scroll,{passive:true});addEventListener('resize',size)
// La frise de l'application sert de barre de défilement.
$('#hour').oninput=e=>{const v=+e.target.value+.03;for(let i=0;i<steps.length-1;i++){const a=+steps[i].dataset.h,b=+steps[i+1].dataset.h
 if(v<=b||i===steps.length-2){const f=.25+.5*clamp((v-a)/(b-a),0,1),mid=innerWidth<=800?innerHeight*.7:innerHeight/2;scrollTo({top:scrollY+mix(centre(steps[i]),centre(steps[i+1]),f)-mid,behavior:'instant'});break}}}
function at(s,d){let i=1;while(i<s.cum.length-1&&s.cum[i]<d)i++;const l=s.cum[i]-s.cum[i-1]||1,f=clamp((d-s.cum[i-1])/l,0,1),a=s.c[i-1],b=s.c[i],dx=(b[0]-a[0])/l,dy=(b[1]-a[1])/l,o=s.two?2.6:0;return[(mix(a[0],b[0],f)-dy*o)*K+ox,(mix(a[1],b[1],f)+dx*o)*K+oy]}
function pick(list,w){let sum=0;for(const s of list)sum+=w(s);if(sum<=0)return null;let r=Math.random()*sum;for(const s of list){r-=w(s);if(r<=0)return s}return list.at(-1)}
const spawn=p=>{const s=pick(slots,s=>vol(s)*s.len);p.s=s;p.d=Math.random()*(s?.len??0);p.life=.0}
const N=innerWidth<=800?520:1100,P=Array.from({length:N},()=>({v:.75+Math.random()*.5}));P.forEach(spawn)
const peak=Math.max(...D.trips.map(x=>x.car))
let last=0
function draw(now){const dt=Math.min(.05,(now-last)/1000)||0;last=now
 const isDay=document.documentElement.classList.contains('day')?1:0
 if(still){day=isDay;t=closed?1:0}else{day+=(isDay-day)*Math.min(1,dt*4);t+=((closed?1:0)-t)*Math.min(1,dt*3)}
 g.setTransform(dpr,0,0,dpr,0,0);const c=(a,b)=>`rgb(${a.map((v,i)=>Math.round(mix(v,b[i],day)))})`
 g.fillStyle=c([17,24,28],[245,247,246]);g.fillRect(0,0,W,H)
 g.globalAlpha=mix(.13,.2,day);g.drawImage(back,0,0,W,H);g.globalAlpha=1;g.lineCap='round'
 const path=s=>{g.beginPath();for(let i=0;i<s.c.length;i++){const p=at(s,s.cum[i]);g[i?'lineTo':'moveTo'](...p)}}
 for(const s of slots){path(s);g.lineWidth=1+Math.sqrt(vol(s))/11;g.strokeStyle=c([55,70,78],[196,206,208]);g.stroke()
  const diff=vol(s,1)-vol(s,0);if(t>.02&&Math.abs(diff)>30&&s.id!==D.closed){g.globalAlpha=t*clamp(Math.abs(diff)/260,.3,1);g.lineWidth=2+clamp(Math.abs(diff)/90,0,5);g.strokeStyle=diff>0?c([255,98,80],[196,46,47]):c([98,160,255],[27,100,190]);g.stroke();g.globalAlpha=1}}
 const shut=slots.find(s=>s.id===D.closed),active=N*clamp(Math.sqrt(D.trips[Math.floor(hour)].car/peak),.12,1)
 for(let i=0;i<active;i++){const p=P[i];if(!p.s||(closed&&p.s.id===D.closed&&t>.5)){spawn(p);if(!p.s)continue}
  const vc=vol(p.s)/p.s.cap;p.life=Math.min(1,p.life+dt*2);p.d+=dt*p.v*mix(46,12,clamp(vc-.3,0,1))
  if(p.d>=p.s.len){const n=pick((out.get(p.s.to)||[]).filter(o=>o.to!==p.s.from),o=>vol(o));if(n){p.d=0;p.s=n}else{spawn(p);continue}}
  const q=at(p.s,p.d);if(q[0]<-5||q[0]>W+5||q[1]<-5||q[1]>H+5)continue
  // À gauche, les points s'effacent sous le texte.
  g.globalAlpha=p.life;g.fillStyle=vc>.85?c([255,120,88],[205,50,38]):c([255,226,140],[30,42,48]);g.beginPath();g.arc(q[0],q[1],mix(1.7,1.9,day),0,7);g.fill()}
 g.globalAlpha=1
 path(shut);g.lineWidth=7;g.strokeStyle=t>.5?c([238,242,241],[30,42,48]):'#f2b705';g.globalAlpha=t>.5?1:clamp((hour-7.7)*3,0,1);g.setLineDash(t>.5?[2,11]:[]);g.stroke();g.setLineDash([]);g.globalAlpha=1
 if(innerWidth>800){const f=g.createLinearGradient(W*.3,0,W*.56,0),k=mix(17,245,day)|0,k2=mix(24,247,day)|0,k3=mix(28,246,day)|0;f.addColorStop(0,`rgba(${k},${k2},${k3},1)`);f.addColorStop(1,`rgba(${k},${k2},${k3},0)`);g.fillStyle=f;g.fillRect(0,0,W*.56,H)}
 const m=at(shut,shut.len/2);label.hidden=hour<7.8&&t<.1;label.textContent='Boulevard Saint-Laurent'+(t>.5?T.closed:'');label.style.transform=`translate(${clamp(m[0]+12,8,W-label.offsetWidth-8)}px,${m[1]-36}px)`
 if(!still&&stageOn)requestAnimationFrame(draw);else running=false}
let stageOn=true,running=true
new IntersectionObserver(([e])=>{stageOn=e.isIntersecting;if(stageOn&&!running&&!still){running=true;last=performance.now();requestAnimationFrame(draw)}}).observe(stage)
size();if(!still)requestAnimationFrame(draw)
