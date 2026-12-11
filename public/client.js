const socket = io();
const $ = id => document.getElementById(id);
const store = {
  get k(){ try{return JSON.parse(localStorage.getItem('sketch')||'{}')}catch{return{}} },
  set(o){ localStorage.setItem('sketch', JSON.stringify({...this.k, ...o})); }
};
let soundOn = store.k.soundOn !== false;
let muted = new Set(store.k.muted || []);
const AV = ['🦊','🐼','🐸','🦁','🐯','🐨','🐰','🐵','👻','🤖','👽','🎃','😺','🐶'];
let selAv = store.k.avatar || AV[0];
let myId = null, room = null, isOwner = false, iDraw = false;
let tool = 'pen', color = '#1c2333', brush = 6;
let drawing = false, curStroke = null, strokes = [];
let timerInt = null;

// ---------- helpers ----------
function toast(t){ const e=$('toast'); e.textContent=t; e.classList.remove('hidden'); clearTimeout(e._t); e._t=setTimeout(()=>e.classList.add('hidden'),2000); }
function tone(f=880,dur=.12,when=0,type='sine'){ if(!soundOn) return; try{ const C=new (window.AudioContext||window.webkitAudioContext)(); const o=C.createOscillator(),g=C.createGain(); o.type=type; o.frequency.value=f; g.gain.value=.1; o.connect(g); g.connect(C.destination); const t=C.currentTime+when; o.start(t); o.stop(t+dur);}catch{} }
function ding(f=880){ tone(f,.15); }
function clickSfx(){ tone(620,.06,0,'triangle'); }
function joinSfx(){ tone(523,.12); tone(784,.16,.1); }
function leaveSfx(){ tone(784,.12); tone(392,.18,.1); }
// click sound on every button / avatar / swatch tap
document.addEventListener('click',e=>{ if(e.target.closest('button,.swatch,.avatars span')) clickSfx(); });
function setSound(){ $('btnSound').textContent = soundOn ? '🔔' : '🔕'; store.set({soundOn}); }
setSound();
$('btnSound').onclick = ()=>{ soundOn=!soundOn; setSound(); toast(soundOn?'Sound on':'Sound off'); };
$('btnLeave').onclick = ()=>{ socket.emit('room:leave'); location.hash=''; location.reload(); };

// ---------- landing ----------
function renderAvatars(){ $('avatarRow').innerHTML=''; AV.forEach(a=>{ const s=document.createElement('span'); s.textContent=a; if(a===selAv)s.classList.add('sel'); s.onclick=()=>{selAv=a; store.set({avatar:a}); renderAvatars();}; $('avatarRow').appendChild(s); }); }
renderAvatars();
$('inName').value = store.k.name || '';
function playerName(){ const n=$('inName').value.trim().slice(0,16)||'Player'+Math.floor(Math.random()*999); store.set({name:n}); return n; }
$('btnPlay').onclick = ()=>{ const roomId=(location.hash||'').replace('#','')||undefined; socket.emit('room:join',{roomId, name:playerName(), avatar:selAv}); };
$('btnPrivate').onclick = ()=>socket.emit('room:create',{name:playerName(), avatar:selAv, isPrivate:true, settings:{}});
$('btnInvite').onclick = ()=>{ if(!room)return; const link=location.origin+'/#'+room.roomId; try{navigator.clipboard.writeText(link); toast('Invite link copied — send it to friends');}catch{ prompt('Copy invite link:', link); } };

// ---------- toolbar ----------
const COLORS = ['#1c2333','#ffffff','#9aa1b2','#ef4444','#f97316','#facc15','#22c55e','#14b8a6','#3b82f6','#8b5cf6','#ec4899','#a16207'];
function renderColors(){ const c=$('colors'); c.innerHTML=''; COLORS.forEach(cl=>{ const d=document.createElement('div'); d.className='swatch'+(cl===color?' sel':''); d.style.background=cl; d.title=cl; d.onclick=()=>{color=cl; renderColors();}; c.appendChild(d); }); }
renderColors();
document.querySelectorAll('.tbtn[data-tool]').forEach(b=>b.onclick=()=>{ tool=b.dataset.tool; document.querySelectorAll('.tbtn[data-tool]').forEach(x=>x.classList.toggle('sel',x===b)); });
$('brush').oninput = e=>brush=+e.target.value;
$('btnUndo').onclick = ()=>{ if(iDraw) socket.emit('draw:undo'); };
$('btnClear').onclick = ()=>{ if(iDraw && confirm('Clear the whole drawing?')) socket.emit('draw:clear'); };
document.onkeydown = e=>{ if(document.activeElement===$('inChat'))return; const k=e.key.toLowerCase(); if(k==='p'||k==='f'||k==='e'){ tool=k==='p'?'pen':k==='f'?'fill':'eraser'; document.querySelectorAll('.tbtn[data-tool]').forEach(x=>x.classList.toggle('sel',x.dataset.tool===tool)); } };

// ---------- settings ----------
['sMax','sLang','sTime','sRounds','sMode','sWC','sHints','sCustom','sCustomOnly'].forEach(id=>$(id).onchange=pushSettings);
function pushSettings(){ if(!isOwner) return; socket.emit('settings:update',{ maxPlayers:+$('sMax').value, language:$('sLang').value, drawTimeSeconds:+$('sTime').value, rounds:+$('sRounds').value, gameMode:$('sMode').value, wordCount:+$('sWC').value, hintsCount:+$('sHints').value, customWords:$('sCustom').value.split(',').map(s=>s.trim()).filter(Boolean), useCustomWordsOnly:$('sCustomOnly').checked }); }
$('btnStart').onclick = ()=>socket.emit('game:start');
$('btnRestart').onclick = ()=>socket.emit('game:restart');

// ---------- chat ----------
function sendChat(){ const v=$('inChat').value.trim(); if(!v)return; socket.emit('chat:message',{text:v}); $('inChat').value=''; }
$('btnSend').onclick = sendChat;
$('inChat').onkeydown = e=>{ if(e.key==='Enter') sendChat(); };

// ---------- canvas ----------
const cv=$('cv'), ctx=cv.getContext('2d');
ctx.fillStyle='#fff'; ctx.fillRect(0,0,cv.width,cv.height);
function pos(e){ const r=cv.getBoundingClientRect(); return {x:(e.clientX-r.left)*cv.width/r.width, y:(e.clientY-r.top)*cv.height/r.height}; }
cv.oncontextmenu = e=>e.preventDefault();
cv.addEventListener('pointerdown',e=>{ if(!iDraw)return; drawing=true; try{cv.setPointerCapture(e.pointerId);}catch{} const p=pos(e); curStroke={points:[p],color,size:brush*(tool==='eraser'?2.5:1),tool}; });
cv.addEventListener('pointermove',e=>{ if(!drawing||!curStroke)return; curStroke.points.push(pos(e)); seg(curStroke); });
addEventListener('pointerup',()=>{ if(!drawing)return; drawing=false; if(!curStroke)return; if(tool==='fill'){ flood(curStroke.points[0],curStroke.color); socket.emit('draw:stroke',{...curStroke,fill:true}); } else socket.emit('draw:stroke',curStroke); strokes.push(curStroke); curStroke=null; });
function dot(s){ ctx.fillStyle=s.tool==='eraser'?'#ffffff':s.color; ctx.beginPath(); ctx.arc(s.points[0].x,s.points[0].y,Math.max(1,s.size/2),0,Math.PI*2); ctx.fill(); }
function seg(s){ if(s.points.length<2){ dot(s); return; } ctx.strokeStyle=s.tool==='eraser'?'#ffffff':s.color; ctx.lineWidth=s.size; ctx.lineCap='round'; ctx.lineJoin='round'; const p=s.points; ctx.beginPath(); ctx.moveTo(p[p.length-2].x,p[p.length-2].y); ctx.lineTo(p[p.length-1].x,p[p.length-1].y); ctx.stroke(); }
function full(s){ if(!s||!Array.isArray(s.points)||!s.points.length)return; if(s.fill){flood(s.points[0],s.color);return;} if(s.points.length<2){ dot(s); return; } ctx.strokeStyle=s.tool==='eraser'?'#ffffff':s.color; ctx.lineWidth=s.size; ctx.lineCap='round'; ctx.lineJoin='round'; ctx.beginPath(); s.points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y)); ctx.stroke(); }
function repaint(){ ctx.fillStyle='#fff'; ctx.fillRect(0,0,cv.width,cv.height); strokes.forEach(full); }
function flood(start,hex){ const x=Math.floor(start.x),y=Math.floor(start.y); if(x<0||y<0||x>=cv.width||y>=cv.height)return; const img=ctx.getImageData(0,0,cv.width,cv.height),d=img.data,i=(y*cv.width+x)*4; const tr=d[i],tg=d[i+1],tb=d[i+2]; const c=parseInt(hex.slice(1),16),fr=(c>>16)&255,fg=(c>>8)&255,fb=c&255; if(tr===fr&&tg===fg&&tb===fb)return; const st=[[x,y]]; let n=0; while(st.length&&n++<400000){ const [cx,cy]=st.pop(); if(cx<0||cy<0||cx>=cv.width||cy>=cv.height)continue; const k=(cy*cv.width+cx)*4; if(d[k]!==tr||d[k+1]!==tg||d[k+2]!==tb)continue; d[k]=fr;d[k+1]=fg;d[k+2]=fb;d[k+3]=255; st.push([cx+1,cy],[cx-1,cy],[cx,cy+1],[cx,cy-1]); } ctx.putImageData(img,0,0); }

// ---------- socket ----------
socket.on('room:joined',({roomId,playerId})=>{ myId=playerId; history.replaceState(null,'',`#${roomId}`); $('view-landing').classList.add('hidden'); $('view-game').classList.remove('hidden'); $('btnInvite').classList.remove('hidden'); $('btnLeave').classList.remove('hidden'); });
socket.on('room:state',s=>{ room=s; isOwner=s.players.find(p=>p.id===myId)?.isOwner; iDraw=s.drawerId===myId&&s.state==='drawing'; if(s.state==='drawing'&&s.endsAt) startTimer(s.endsAt); else if(s.state!=='drawing') stopTimer(); renderAll(); });
socket.on('settings:updated',st=>{ if(room)room.settings=st; syncSettings(); });
socket.on('draw:stroke',s=>{ strokes.push(s); full(s); });
socket.on('draw:replay',arr=>{ strokes=arr||[]; repaint(); });
socket.on('draw:clear',()=>{ strokes=[]; repaint(); });
socket.on('game:wordChoices',({choices})=>{ const w=$('wordChoices'); w.classList.remove('hidden'); w.innerHTML='<div class="pick-title">Your turn — pick a word</div>'; choices.forEach(c=>{ const b=document.createElement('button'); b.textContent=c; b.onclick=()=>{socket.emit('word:choose',{word:c}); w.classList.add('hidden');}; w.appendChild(b); }); ding(660); });
socket.on('game:youDraw',({word})=>{ iDraw=true; banner(`DRAW THIS: ${word.toUpperCase()}`,'You are drawing — others are guessing'); ding(990); renderAll(); });
socket.on('game:turnStart',t=>{ strokes=[]; repaint(); $('wordChoices').classList.add('hidden');
  $('roundPill').classList.remove('hidden'); $('roundPill').textContent=`Round ${t.round}/${t.totalRounds}`;
  if(t.choosing){ banner(`${t.drawerName} is picking a word…`, `Round ${t.round} of ${t.totalRounds}`); }
  else { if(t.drawerId!==myId) banner(t.hiddenMode?'Guess the drawing!':(t.blanks||'').split('').join(' '), `${t.drawerName} is drawing`); startTimer(t.endsAt); ding(740); }
  renderAll(); });
socket.on('hint:reveal',h=>{ if(room)room.blanks=h.blanks; if(!iDraw) banner(h.blanks.split('').join(' '), 'A letter was revealed'); });
socket.on('game:turnEnd',({word})=>{ stopTimer(); banner(`The word was: ${word}`,'Nice round!'); ding(520); });
socket.on('game:end',({players})=>{ stopTimer(); banner(`🏆 ${players[0]?players[0].name+' wins!':'Game over!'}`, players.slice(0,3).map((p,i)=>`${['🥇','🥈','🥉'][i]} ${p.name} · ${p.score}`).join('   ')); addSys('Final scores — '+players.map((p,i)=>`${i+1}. ${p.avatar} ${p.name} (${p.score})`).join(' · ')); ding(1200); });
socket.on('chat:message',m=>{ if(m.pid&&muted.has(m.pid))return; addMsg(m); const t=m.text||''; if(m.sys&&/joined/i.test(t))joinSfx(); else if(m.sys&&/left|disconnected|kicked|banned/i.test(t))leaveSfx(); else if(m.sys&&/guessed|Close/i.test(t))ding(880); if(!m.sys&&m.text) bubble(m); });
socket.on('chat:correctGuess',({name,pts})=>addMsg({sys:true,good:true,text:`${name} guessed it! +${pts}`}));
socket.on('error',({msg})=>toast(msg));
socket.on('kicked',()=>{toast('You were removed');location.hash='';location.reload();});
socket.on('banned',()=>{toast('You were banned');location.hash='';location.reload();});

function banner(main,sub){ const b=$('banner'); b.textContent=''; const m=document.createElement('div'); m.textContent=main; b.appendChild(m); if(sub){ const s=document.createElement('span'); s.className='sub'; s.textContent=sub; b.appendChild(s); } }
function addMsg(m){ const d=document.createElement('div'); d.className='msg'+(m.sys?' sys':'')+(m.good?' good':''); d.textContent=m.sys?m.text:`${m.avatar||'💬'} ${m.name}: ${m.text}`; $('chatLog').appendChild(d); $('chatLog').scrollTop=$('chatLog').scrollHeight; }
function addSys(t){ addMsg({sys:true,text:t}); }
function bubble(m){ const b=document.createElement('div'); b.className='bubble'; b.textContent=`${m.name}: ${m.text}`.slice(0,60); b.style.left=(10+Math.random()*45)+'%'; b.style.top=(8+Math.random()*60)+'%'; $('bubbles').appendChild(b); setTimeout(()=>b.remove(),3000); }

const MODE_LABEL = {normal:'Normal',hidden:'Hidden',combination:'Combo'};
const LANG_LABEL = {en:'English',de:'Deutsch',fr:'Français',es:'Español'};
function renderAll(){
  const ul=$('playerList'); ul.innerHTML='';
  $('pcount').textContent=`· ${room.players.length}`;
  [...room.players].sort((a,b)=>b.score-a.score).forEach(p=>{
    const li=document.createElement('li'); if(p.id===myId)li.classList.add('me');
    const av=document.createElement('span'); av.className='av'; av.textContent=p.avatar; li.appendChild(av);
    const nm=document.createElement('span'); nm.className='nm'; nm.textContent=`${p.name}${p.isOwner?' 👑':''}${p.id===room.drawerId?' ✏️':''}${p.guessed?' ✅':''}${p.connected?'':' · away'}`; li.appendChild(nm);
    const sc=document.createElement('span'); sc.className='sc'; sc.textContent=p.score; li.appendChild(sc);
    if(p.id!==myId){
      const w=document.createElement('span'); w.className='acts';
      const dot=document.createElement('button'); dot.className='dotbtn'; dot.textContent='···';
      const menu=document.createElement('div'); menu.className='menu hidden';
      const item=(t,f)=>{const b=document.createElement('button');b.textContent=t;b.onclick=e=>{e.stopPropagation();menu.classList.add('hidden');f();};menu.appendChild(b);};
      if(isOwner){ item('Kick',()=>socket.emit('player:kick',{playerId:p.id})); item('Ban',()=>socket.emit('player:ban',{playerId:p.id})); }
      item('Votekick',()=>socket.emit('player:votekick',{playerId:p.id}));
      item(muted.has(p.id)?'Unmute':'Mute',()=>{ muted.has(p.id)?muted.delete(p.id):muted.add(p.id); store.set({muted:[...muted]}); renderAll(); });
      item('Report',()=>socket.emit('player:report',{playerId:p.id,reason:'reported via menu'}));
      dot.onclick=e=>{e.stopPropagation(); document.querySelectorAll('#playerList .menu').forEach(m=>m.classList.add('hidden')); menu.classList.toggle('hidden');};
      w.appendChild(dot); w.appendChild(menu); li.appendChild(w);
    }
    ul.appendChild(li);
  });
  document.onclick=()=>document.querySelectorAll('#playerList .menu').forEach(m=>m.classList.add('hidden'));
  // settings: owner edits, others see chips
  $('settingsEdit').classList.toggle('hidden',!isOwner);
  const s=room.settings;
  $('settingsView').innerHTML = isOwner?'':`<span class="chip">${s.rounds} rounds</span><span class="chip">${s.drawTimeSeconds}s draw</span><span class="chip">${MODE_LABEL[s.gameMode]||s.gameMode}</span><span class="chip">${LANG_LABEL[s.language]||s.language}</span>`;
  $('btnStart').style.display = isOwner&&room.state==='lobby'?'':'none';
  $('btnRestart').classList.toggle('hidden',!(isOwner&&room.state==='game_end'));
  if(room.state==='lobby') banner(`Waiting to start…`,`${room.players.length} player${room.players.length>1?'s':''} in the room${isOwner?' — press Start game':''}`);
  else if(room.state==='drawing'&&!iDraw&&room.blanks&&room.settings.gameMode!=='hidden') banner(room.blanks.split('').join(' '),'Guess in the chat 👇');
  else if(room.state==='drawing'&&!iDraw) banner('Guess the drawing!','Hidden mode — no letter count');
  syncSettings();
  const lock = room.state==='drawing'&&!iDraw;
  $('toolbar').classList.toggle('disabled',!iDraw);
  $('drawLock').classList.toggle('hidden',!lock);
  cv.classList.toggle('locked',!iDraw);
  $('inChat').placeholder = iDraw?'Chat with players…':'Type your guess…';
}
function syncSettings(){ if(!room)return; const s=room.settings; $('sMax').value=s.maxPlayers;$('sLang').value=s.language;$('sTime').value=s.drawTimeSeconds;$('sRounds').value=s.rounds;$('sMode').value=s.gameMode;$('sWC').value=s.wordCount;$('sHints').value=s.hintsCount;$('sCustom').value=(s.customWords||[]).join(', ');$('sCustomOnly').checked=!!s.useCustomWordsOnly; }
function startTimer(endsAt){ stopTimer(); timerInt=setInterval(()=>{ const total=room?.settings.drawTimeSeconds*1000||60000; const left=Math.max(0,endsAt-Date.now()); $('timerFill').style.width=(100*left/total)+'%'; $('timerFill').style.background=left<10000?'var(--red)':left<20000?'var(--amber)':'var(--green)'; if(left<=0)stopTimer(); },250); }
function stopTimer(){ if(timerInt)clearInterval(timerInt); timerInt=null; }
addEventListener('beforeunload',()=>socket.emit('room:leave'));