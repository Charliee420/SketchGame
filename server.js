const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;

// ---------- Word lists ----------
const FALLBACK_EN = ["apple","banana","car","house","dog","cat","tree","sun","moon","star","fish","bird","boat","train","plane","pizza","cake","chair","table","phone","computer","book","pencil","bridge","castle","dragon","guitar","piano","beach","mountain","river","forest","flower","butterfly","spider","lion","tiger","elephant","giraffe","monkey","robot","pirate","astronaut","vampire","zombie","bicycle","motorcycle","helicopter","balloon","kite","umbrella","glasses","hat","shoes","shirt","pants","ghost","witch","wizard","snowman","campfire","tent","compass","map","key","lock","door","window","mirror","candle","lamp","cloud","rain","snow","thunder","volcano","island","desert","cactus","palm","penguin","whale","shark","octopus","crab","turtle","frog","snake","guitar solo","sand castle","ice cream","hamburger","hot dog","donut","coffee","soccer","basketball","tennis","golf","swimming","running","dancing","singing","sleeping","eating","drinking","laughing","crying","climbing","flying","jumping","spider web","treasure chest","lighthouse","windmill","ferris wheel","roller coaster","circus","clown","magic trick","superhero","fire truck","ambulance","police car","school bus","traffic light","stop sign","bridge troll","mermaid","unicorn","dinosaur","alien","time machine","spaceship","satellite","telescope","microscope","volleyball","skateboard","surfboard"];
const wordsByLang = {};
try {
  const dir = path.join(__dirname, 'words');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.json')) wordsByLang[f.replace('.json','')] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    }
  }
} catch {}
if (!wordsByLang.en) wordsByLang.en = FALLBACK_EN;

function pickWords(lang, n, custom, onlyCustom, mode) {
  let pool = wordsByLang[lang] || wordsByLang.en;
  if (custom && custom.length && onlyCustom) pool = custom;
  else if (custom && custom.length) pool = pool.concat(custom);
  if (!pool || !pool.length) pool = FALLBACK_EN;
  const out = new Set();
  let guard = 0;
  while (out.size < n && guard++ < 200) {
    let w = pool[Math.floor(Math.random() * pool.length)];
    if (!w) continue;
    w = String(w).trim().toLowerCase();
    if (mode === 'combination' && !w.includes(' ')) {
      const w2 = String(pool[Math.floor(Math.random() * pool.length)]).trim().toLowerCase();
      if (w2 && w2 !== w) w = w + ' ' + w2;
    }
    if (w.length > 1) out.add(w);
  }
  return [...out];
}

// ---------- Helpers ----------
const rooms = new Map();
const AVATARS = ['🦊','🐼','🐸','🦁','🐯','🐨','🐰','🐵','🐷','🐔','👻','🤖','👽','🎃','😺','🐶'];
function rid(n = 6) {
  const c = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = ''; for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  const d = Array.from({length: m+1}, (_,i)=>[i,...Array(n).fill(0)]);
  for (let j=1;j<=n;j++) d[0][j]=j;
  for (let i=1;i<=m;i++) for (let j=1;j<=n;j++)
    d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  return d[m][n];
}
function isClose(guess, word) {
  guess = guess.toLowerCase().trim(); word = word.toLowerCase().trim();
  if (!guess || guess === word) return false;
  const dist = levenshtein(guess, word);
  return dist === 1 || (word.length >= 7 && dist === 2);
}
function blanks(word, revealed, mode) {
  if (mode === 'hidden') return null;
  return word.split('').map((ch,i)=> ch===' ' ? ' ' : (revealed[i] ? word[i] : '_')).join('');
}
function publicPlayer(p) {
  return { id:p.id, name:p.name, avatar:p.avatar, score:p.score, isOwner:p.isOwner, isDrawing:p.isDrawing, guessed:p.guessed, connected:p.connected };
}
function snapshotFor(room, playerId) {
  const me = room.players.find(p=>p.id===playerId);
  const isDrawer = me && room.drawerId === me.id && room.state === 'drawing';
  const drawer = room.players.find(p=>p.id===room.drawerId);
  return {
    roomId: room.id, isPrivate: room.isPrivate, settings: room.settings,
    state: room.state, players: room.players.filter(p=>!p.banned).map(publicPlayer),
    currentRound: room.currentRound, drawerId: room.drawerId,
    drawerName: drawer ? drawer.name : null,
    wordLength: room.currentWord ? room.currentWord.length : 0,
    blanks: room.currentWord ? (isDrawer ? room.currentWord : blanks(room.currentWord, room.revealed, room.settings.gameMode)) : null,
    word: isDrawer ? room.currentWord : null,
    hiddenMode: room.settings.gameMode === 'hidden',
    endsAt: room.endsAt, strokes: room.strokes, myId: playerId,
    inviteLink: `/#${room.id}`
  };
}
function broadcastState(room) {
  for (const p of room.players) {
    if (!p.connected || p.banned) continue;
    const sock = io.sockets.sockets.get(p.socketId);
    if (sock) sock.emit('room:state', snapshotFor(room, p.id));
  }
}
function sysMsg(room, text) {
  const m = { sys:true, text, ts: Date.now() };
  room.chatLog.push(m);
  io.to(room.id).emit('chat:message', m);
}

// ---------- Game engine ----------
function clearRoomTimers(room) {
  if (room.turnTimer) clearTimeout(room.turnTimer);
  if (room.chooseTimer) clearTimeout(room.chooseTimer);
  if (room.endTimer) clearTimeout(room.endTimer);
  (room.hintTimers||[]).forEach(clearTimeout);
  room.hintTimers = [];
}
function activePlayers(room) { return room.players.filter(p=>p.connected && !p.banned); }

function startGame(room) {
  room.scores0 = {};
  room.players.forEach(p=>{ p.score=0; p.guessed=false; });
  room.currentRound = 1;
  room.turnOrder = activePlayers(room).map(p=>p.id);
  room.drawerIdx = 0;
  room.state = 'choosing_word';
  startTurn(room);
}

function startTurn(room) {
  clearRoomTimers(room);
  const order = activePlayers(room).map(p=>p.id);
  if (order.length < 2) { room.state='lobby'; broadcastState(room); return; }
  room.turnOrder = order;
  if (room.drawerIdx >= order.length) { room.drawerIdx = 0; room.currentRound++; }
  if (room.currentRound > room.settings.rounds) return endGame(room);
  room.drawerId = order[room.drawerIdx];
  room.players.forEach(p=>{ p.isDrawing = p.id===room.drawerId; p.guessed=false; });
  room.strokes = [];
  room.currentWord = null;
  room.revealed = [];
  room.state = 'choosing_word';
  const n = room.settings.wordCount;
  room.wordChoices = pickWords(room.settings.language, n, room.settings.customWords, room.settings.useCustomWordsOnly, room.settings.gameMode);
  const drawer = room.players.find(p=>p.id===room.drawerId);
  const dsock = drawer ? io.sockets.sockets.get(drawer.socketId) : null;
  if (dsock) dsock.emit('game:wordChoices', { choices: room.wordChoices, timeoutSec: 15 });
  io.to(room.id).emit('game:turnStart', { drawerId: room.drawerId, drawerName: drawer?drawer.name:'', round: room.currentRound, totalRounds: room.settings.rounds, choosing: true });
  broadcastState(room);
  room.chooseTimer = setTimeout(() => {
    if (room.state === 'choosing_word' && !room.currentWord) beginDrawing(room, room.wordChoices[0]);
  }, 15000);
}

function beginDrawing(room, word) {
  clearRoomTimers(room);
  if (room.state !== 'choosing_word') return;
  room.currentWord = String(word).toLowerCase().trim();
  room.revealed = room.currentWord.split('').map(()=>false);
  room.state = 'drawing';
  const totalMs = room.settings.drawTimeSeconds * 1000;
  room.endsAt = Date.now() + totalMs;
  room.turnStartAt = Date.now();
  const drawer = room.players.find(p=>p.id===room.drawerId);
  io.to(room.id).emit('game:turnStart', {
    drawerId: room.drawerId, drawerName: drawer?drawer.name:'',
    round: room.currentRound, totalRounds: room.settings.rounds,
    endsAt: room.endsAt, blanks: blanks(room.currentWord, room.revealed, room.settings.gameMode),
    wordLength: room.currentWord.length, hiddenMode: room.settings.gameMode==='hidden', choosing:false
  });
  const dsock = drawer ? io.sockets.sockets.get(drawer.socketId) : null;
  if (dsock) dsock.emit('game:youDraw', { word: room.currentWord, endsAt: room.endsAt });
  // hints
  const hc = room.settings.hintsCount;
  if (hc > 0 && room.settings.gameMode !== 'hidden') {
    for (let i=1;i<=hc;i++) {
      const t = (totalMs / (hc+1)) * i;
      room.hintTimers.push(setTimeout(()=>revealHint(room), t));
    }
  }
  room.turnTimer = setTimeout(()=>endTurn(room, false), totalMs);
  broadcastState(room);
}

function revealHint(room) {
  if (room.state!=='drawing' || !room.currentWord) return;
  const idx = [];
  room.currentWord.split('').forEach((ch,i)=>{ if(ch!==' '&&!room.revealed[i]) idx.push(i); });
  if (!idx.length) return;
  const pick = idx[Math.floor(Math.random()*idx.length)];
  room.revealed[pick] = true;
  io.to(room.id).emit('hint:reveal', { pos: pick, letter: room.currentWord[pick], blanks: blanks(room.currentWord, room.revealed, room.settings.gameMode) });
  broadcastState(room);
}

function scoreGuess(room, player) {
  const remaining = Math.max(0, room.endsAt - Date.now());
  const total = room.settings.drawTimeSeconds * 1000;
  const pts = Math.round(100 + 400 * (remaining/total)) + 50;
  player.score += pts;
  const drawer = room.players.find(p=>p.id===room.drawerId);
  if (drawer) drawer.score += 100;
  return pts;
}

function endTurn(room, early) {
  if (room.state!=='drawing') return;
  clearRoomTimers(room);
  room.state = 'round_end';
  const word = room.currentWord;
  io.to(room.id).emit('game:turnEnd', { word, players: room.players.map(publicPlayer) });
  broadcastState(room);
  room.endTimer = setTimeout(()=>{
    room.drawerIdx++;
    if (room.drawerIdx >= activePlayers(room).length) { room.drawerIdx = 0; room.currentRound++; }
    if (room.currentRound > room.settings.rounds) endGame(room);
    else startTurn(room);
  }, 4000);
}

function endGame(room) {
  clearRoomTimers(room);
  room.state = 'game_end';
  room.currentWord = null;
  const sorted = [...room.players].filter(p=>!p.banned).sort((a,b)=>b.score-a.score).map(publicPlayer);
  io.to(room.id).emit('game:end', { players: sorted });
  broadcastState(room);
}

// ---------- Socket handling ----------
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req,res)=>res.json({ok:true, rooms: rooms.size}));
app.get('/rooms', (req,res)=>res.json([...rooms.values()].filter(r=>!r.isPrivate).map(r=>({id:r.id, players: activePlayers(r).length, max: r.settings.maxPlayers, state: r.state}))));

const DEFAULT_SETTINGS = { maxPlayers: 10, language: 'en', drawTimeSeconds: 60, rounds: 3, gameMode: 'normal', wordCount: 3, hintsCount: 2, customWords: [], useCustomWordsOnly: false };
function makeRoom(isPrivate, settings, owner) {
  const id = rid();
  const room = { id, isPrivate: !!isPrivate, settings: {...DEFAULT_SETTINGS, ...(settings||{})}, players: [], state: 'lobby', currentRound: 0, drawerIdx: 0, turnOrder: [], drawerId: null, currentWord: null, wordChoices: [], revealed: [], endsAt: null, strokes: [], chatLog: [], votekicks: new Map(), reports: [], bannedNames: new Set() };
  rooms.set(id, room);
  return room;
}
function findPublicRoom() {
  for (const r of rooms.values()) {
    if (!r.isPrivate && r.state==='lobby' && activePlayers(r).length < r.settings.maxPlayers) return r;
  }
  return null;
}
// spam buckets
const chatBucket = new Map();
function chatAllowed(sockId) {
  const now = Date.now();
  const arr = (chatBucket.get(sockId)||[]).filter(t=>now-t<5000);
  arr.push(now);
  chatBucket.set(sockId, arr);
  return arr.length <= 6;
}

io.on('connection', (socket) => {
  let curRoom = null, curPlayer = null;

  function joinRoom(room, name, avatar) {
    name = String(name||'Player').slice(0,16).trim().replace(/[<>"'&]/g,'') || 'Player';
    // reclaim disconnected slot with same name
    let p = room.players.find(x=>!x.connected && !x.banned && x.name.toLowerCase()===name.toLowerCase());
    if (room.bannedNames.has(name.toLowerCase()) && !p) { socket.emit('error', {msg:'You are banned from this room.'}); return; }
    if (!p) {
      if (activePlayers(room).length >= room.settings.maxPlayers) { socket.emit('error',{msg:'Room is full.'}); return; }
      p = { id: rid(8), socketId: socket.id, name, avatar: avatar||AVATARS[Math.floor(Math.random()*AVATARS.length)], score:0, isOwner: room.players.length===0, isDrawing:false, guessed:false, connected:true, banned:false };
      room.players.push(p);
    } else { p.connected = true; p.socketId = socket.id; if (avatar) p.avatar = avatar; }
    curRoom = room; curPlayer = p;
    socket.join(room.id);
    sysMsg(room, `👋 ${p.name} joined`);
    socket.emit('room:joined', { roomId: room.id, playerId: p.id });
    // replay strokes + chat
    socket.emit('draw:replay', room.strokes);
    room.chatLog.slice(-50).forEach(m=>socket.emit('chat:message', m));
    broadcastState(room);
    io.to(room.id).emit('player:joined', publicPlayer(p));
  }

  socket.on('room:create', ({name, avatar, settings, isPrivate} = {}) => {
    const room = makeRoom(isPrivate, settings);
    joinRoom(room, name, avatar);
  });

  socket.on('room:join', ({roomId, name, avatar} = {}) => {
    let room = null;
    if (roomId) room = rooms.get(String(roomId).toLowerCase().replace('#',''));
    else room = findPublicRoom() || makeRoom(false, {});
    if (!room) { socket.emit('error',{msg:'Room not found.'}); return; }
    joinRoom(room, name, avatar);
  });

  socket.on('room:leave', () => {
    if (curRoom && curPlayer) {
      curPlayer.connected = false;
      sysMsg(curRoom, `🚪 ${curPlayer.name} left`);
      const r = curRoom;
      socket.leave(r.id);
      // ownership transfer
      if (curPlayer.isOwner) {
        curPlayer.isOwner = false;
        const nxt = r.players.find(p=>p.connected && !p.banned);
        if (nxt) nxt.isOwner = true;
      }
      // drawer left mid-turn -> end turn
      if (r.drawerId === curPlayer.id && (r.state==='drawing'||r.state==='choosing_word')) {
        clearRoomTimers(r);
        if (r.state==='drawing') endTurn(r,false);
        else startTurn(r);
      }
      if (!activePlayers(r).length) { setTimeout(()=>{ if(!activePlayers(r).length) rooms.delete(r.id); }, 60000); }
      broadcastState(r);
      curRoom = null; curPlayer = null;
    }
  });

  socket.on('settings:update', (s = {}) => {
    if (!curRoom || !curPlayer?.isOwner || curRoom.state!=='lobby') return;
    curRoom.settings = {...curRoom.settings, ...s};
    curRoom.settings.maxPlayers = Math.min(20, Math.max(2, +curRoom.settings.maxPlayers||10));
    io.to(curRoom.id).emit('settings:updated', curRoom.settings);
    broadcastState(curRoom);
  });

  socket.on('game:start', () => {
    if (!curRoom || !curPlayer?.isOwner) return;
    if (activePlayers(curRoom).length < 2) { socket.emit('error',{msg:'Need at least 2 players.'}); return; }
    startGame(curRoom);
  });

  socket.on('game:restart', () => {
    if (!curRoom || !curPlayer?.isOwner) return;
    startGame(curRoom);
  });

  socket.on('word:choose', ({word} = {}) => {
    if (!curRoom || !curPlayer || curRoom.drawerId!==curPlayer.id || curRoom.state!=='choosing_word') return;
    if (!word || !curRoom.wordChoices.includes(word)) word = curRoom.wordChoices[0] || FALLBACK_EN[Math.floor(Math.random()*FALLBACK_EN.length)];
    beginDrawing(curRoom, word);
  });

  socket.on('draw:stroke', (stroke = {}) => {
    if (!curRoom || !curPlayer || curRoom.drawerId!==curPlayer.id || curRoom.state!=='drawing') return;
    if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) return;
    stroke.points = stroke.points.slice(0, 500).map(p=>({x:+p.x||0, y:+p.y||0}));
    stroke.color = String(stroke.color||'#000000').slice(0,32);
    stroke.size = Math.min(100, Math.max(1, +stroke.size||5));
    curRoom.strokes.push(stroke);
    if (curRoom.strokes.length > 2000) curRoom.strokes.shift();
    socket.to(curRoom.id).emit('draw:stroke', stroke);
  });
  socket.on('draw:clear', () => {
    if (!curRoom || !curPlayer || curRoom.drawerId!==curPlayer.id) return;
    curRoom.strokes = [];
    io.to(curRoom.id).emit('draw:clear');
  });
  socket.on('draw:undo', () => {
    if (!curRoom || !curPlayer || curRoom.drawerId!==curPlayer.id) return;
    // remove last stroke group from this drawer (simple: pop until count)
    curRoom.strokes.pop();
    io.to(curRoom.id).emit('draw:undo');
    // resync viewers: send replay
    io.to(curRoom.id).emit('draw:replay', curRoom.strokes);
  });

  socket.on('chat:message', ({text} = {}) => {
    if (!curRoom || !curPlayer || !curPlayer.connected) return;
    text = String(text||'').slice(0,200).trim();
    if (!text) return;
    if (!chatAllowed(socket.id)) { socket.emit('error',{msg:'Slow down!'}); return; }
    const room = curRoom, me = curPlayer;
    // guessing
    if (room.state==='drawing' && room.currentWord && room.drawerId!==me.id && !me.guessed) {
      const g = text.toLowerCase(), w = room.currentWord.toLowerCase();
      if (g === w) {
        me.guessed = true;
        const pts = scoreGuess(room, me);
        io.to(room.id).emit('chat:correctGuess', { name: me.name, pts });
        socket.emit('chat:message', { sys:true, text:`✅ Correct! +${pts}` });
        broadcastState(room);
        const need = activePlayers(room).filter(p=>p.id!==room.drawerId);
        if (need.every(p=>p.guessed)) endTurn(room, true);
        return;
      }
      if (isClose(g, w)) { socket.emit('chat:message', { sys:true, text:'🟡 Close!' }); return; }
      // leak filter: block messages containing the word
      if (g.includes(w) || w.includes(g) && g.length >= w.length - 1) {
        socket.emit('error',{msg:'That message looks like the word — blocked.'});
        return;
      }
    }
    // drawer chatting the word -> block leak too
    if (room.state==='drawing' && room.currentWord && room.drawerId===me.id && text.toLowerCase().includes(room.currentWord.toLowerCase())) {
      socket.emit('error',{msg:'Do not type the word!'});
      return;
    }
    // already-guessed players must not leak the word to others
    if (room.state==='drawing' && room.currentWord && me.guessed && text.toLowerCase().includes(room.currentWord.toLowerCase())) {
      socket.emit('error',{msg:'You already guessed it — no hints!'});
      return;
    }
    const m = { name: me.name, avatar: me.avatar, text: text.replace(/</g,'&lt;'), ts: Date.now(), pid: me.id };
    room.chatLog.push(m);
    if (room.chatLog.length > 300) room.chatLog.shift();
    io.to(room.id).emit('chat:message', m);
  });

  socket.on('player:kick', ({playerId} = {}) => {
    if (!curRoom || !curPlayer?.isOwner) return;
    const t = curRoom.players.find(p=>p.id===playerId);
    if (!t || t.isOwner) return;
    t.connected = false;
    const s = io.sockets.sockets.get(t.socketId);
    if (s) { s.emit('kicked',{}); s.leave(curRoom.id); }
    sysMsg(curRoom, `🥾 ${t.name} was kicked`);
    broadcastState(curRoom);
  });
  socket.on('player:ban', ({playerId} = {}) => {
    if (!curRoom || !curPlayer?.isOwner) return;
    const t = curRoom.players.find(p=>p.id===playerId);
    if (!t || t.isOwner) return;
    t.banned = true; t.connected = false;
    curRoom.bannedNames.add(t.name.toLowerCase());
    const s = io.sockets.sockets.get(t.socketId);
    if (s) { s.emit('banned',{}); s.leave(curRoom.id); }
    sysMsg(curRoom, `🔨 ${t.name} was banned`);
    broadcastState(curRoom);
  });
  socket.on('player:votekick', ({playerId} = {}) => {
    if (!curRoom || !curPlayer) return;
    const t = curRoom.players.find(p=>p.id===playerId);
    if (!t || t.id===curPlayer.id) return;
    if (!curRoom.votekicks.has(playerId)) curRoom.votekicks.set(playerId, new Set());
    curRoom.votekicks.get(playerId).add(curPlayer.id);
    const votes = curRoom.votekicks.get(playerId).size;
    const need = Math.ceil(activePlayers(curRoom).length / 2);
    io.to(curRoom.id).emit('chat:message', { sys:true, text:`🗳️ Votekick ${t.name}: ${votes}/${need}` });
    if (votes >= need) {
      t.connected = false;
      const s = io.sockets.sockets.get(t.socketId);
      if (s) { s.emit('kicked',{}); s.leave(curRoom.id); }
      sysMsg(curRoom, `🥾 ${t.name} votekicked`);
      broadcastState(curRoom);
    }
  });
  socket.on('player:report', ({playerId, reason} = {}) => {
    if (!curRoom || !curPlayer) return;
    curRoom.reports.push({ by: curPlayer.name, target: playerId, reason, ts: Date.now() });
    console.log(`[report room=${curRoom.id}] ${curPlayer.name} -> ${playerId}: ${reason}`);
    socket.emit('chat:message', { sys:true, text:'🚩 Report sent. Thanks!' });
  });

  socket.on('disconnect', () => {
    if (curRoom && curPlayer) {
      curPlayer.connected = false;
      const r = curRoom;
      sysMsg(r, `🔌 ${curPlayer.name} disconnected`);
      if (curPlayer.isOwner) { curPlayer.isOwner = false; const nxt = r.players.find(p=>p.connected&&!p.banned); if (nxt) nxt.isOwner = true; }
      if (r.drawerId===curPlayer.id && r.state==='drawing') endTurn(r,false);
      else if (r.drawerId===curPlayer.id && r.state==='choosing_word') { clearRoomTimers(r); startTurn(r); }
      if (!activePlayers(r).length) setTimeout(()=>{ if(!activePlayers(r).length) rooms.delete(r.id); }, 60000);
      broadcastState(r);
    }
  });
});

server.listen(PORT, () => console.log(`SketchGame on http://localhost:${PORT}`));
