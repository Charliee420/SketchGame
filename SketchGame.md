# Skribblio-Clone — Build Plan

A full feature-parity plan for recreating skribbl.io ("your way"), broken into
tech stack, data model, feature specs (every feature the live site exposes),
architecture, and a phased build order.

---

## 1. Tech Stack (suggested)

| Layer | Choice | Why |
|---|---|---|
| Frontend | React + TypeScript, Vite | Fast iteration, component state for UI panels (settings, chat, canvas) |
| Realtime transport | Socket.IO (or raw `ws`) over Node.js | Rooms, broadcast, reconnect handling built-in with Socket.IO |
| Backend | Node.js + Express (or Fastify) | Same language as frontend, easy websocket integration |
| Game/session state | In-memory per-room object graph + Redis (if scaling beyond 1 server) | Rooms are short-lived; Redis needed once you run >1 backend instance (pub/sub for cross-instance broadcast) |
| Persistence (optional, for accounts/stats later) | PostgreSQL | Only needed if you add accounts, leaderboards, or custom word packs saved server-side |
| Drawing surface | HTML5 `<canvas>` with a custom vector stroke protocol (not raw pixel blobs) | Sending vector strokes (points + color + size) is far cheaper than pixel diffs and replays cleanly for late-joiners |
| Deployment | Docker Compose (backend + Redis) behind a reverse proxy (nginx/Caddy) with WSS | HTTPS is required for WebSocket reliability behind most networks |

---

## 2. Core Domain Model

```
Room
 ├─ id (short shareable code, e.g. 6-char base36)
 ├─ isPrivate: boolean
 ├─ settings: RoomSettings
 ├─ players: Player[]
 ├─ state: 'lobby' | 'choosing_word' | 'drawing' | 'round_end' | 'game_end'
 ├─ currentRound: number
 ├─ currentDrawerIndex: number
 ├─ currentWord: string | null
 ├─ revealedHints: string (underscores + revealed letters)
 ├─ turnTimer: countdown
 ├─ strokes: Stroke[]  (current canvas, replayed to new joiners)
 └─ chatLog: ChatMessage[]

RoomSettings
 ├─ maxPlayers: 2–20
 ├─ language: enum (28 languages, see §4.2)
 ├─ drawTimeSeconds: 15–240
 ├─ rounds: 2–10
 ├─ gameMode: 'normal' | 'hidden' | 'combination'
 ├─ wordCount: 1–5 (choices offered to drawer)
 ├─ hintsCount: 0–5
 └─ customWords: string[] | null, useCustomWordsOnly: boolean

Player
 ├─ id, socketId
 ├─ name, avatar
 ├─ score (this game)
 ├─ isOwner: boolean
 ├─ isDrawing: boolean
 ├─ hasGuessedCorrectly: boolean (per round)
 ├─ isMuted: boolean, isBanned: boolean
 └─ connectionState: 'connected' | 'disconnected' | 'reconnecting'

Stroke
 ├─ points: {x,y}[]
 ├─ color, size
 └─ tool: 'pen' | 'fill' | 'eraser'
```

---

## 3. Feature Inventory (from the live site — every item to replicate)

### 3.1 Landing page
- [ ] Logo, tagline, "Play!" button → auto-matches into a public room
- [ ] "Create Private Room" button → generates a room + shareable invite link
- [ ] Language switcher for the **site UI itself** (i18n), separate from in-game word language
- [ ] "About" section (static copy)
- [ ] "How to play" tutorial strip (4–5 illustrated steps)
- [ ] Footer: Contact, Terms of Service, Credits, disclaimer about user-generated content

### 3.2 Room settings panel (owner-configurable, shown pre-game)
- [ ] Players: 2–20 (slider/dropdown)
- [ ] Language: word-list language, 28 languages minimum for parity
- [ ] Draw time: 15/20/30/40/50/60/70/80/90/100/120/150/180/210/240 seconds
- [ ] Rounds: 2–10
- [ ] Game Mode:
  - **Normal** — guess the exact word
  - **Hidden** — word length not shown until guessed/revealed via hints
  - **Combination** — word is 2+ combined words drawn together
- [ ] Word Count: 1–5 choices offered to the drawer each turn
- [ ] Hints: 0–5 letters auto-revealed over the turn duration
- [ ] Custom words: textarea, comma-separated; toggle "use custom words only" vs. mixed with default list
- [ ] "Start!" button (owner only, requires min. 2 players)
- [ ] Room settings are live-editable by the owner between rounds/games, broadcast to all players instantly

### 3.3 Core gameplay loop
- [ ] Turn order rotates through all connected players
- [ ] Drawer is privately offered N word choices (per Word Count setting), must pick one within a short countdown or one is auto-selected
- [ ] "DRAW THIS" banner shown to drawer with their word; other players see blanks (`_ _ _ _`) sized to word length (word length hidden entirely in Hidden mode)
- [ ] Countdown timer visible to all, synced from server (never trust client clock)
- [ ] Hints: at configured intervals, one random letter position is revealed to non-drawers
- [ ] Guessing via chat input: exact-match (case-insensitive, trimmed) triggers correct-guess flow
- [ ] "Close" guess detection: near-miss spelling shown differently (e.g., yellow "close!" hint) to the guesser only
- [ ] Correct guessers: message hidden from public chat (shown as "✅ PlayerName guessed the word!"), can still chat but not leak the word
- [ ] Scoring:
  - Guessers earn points based on **how fast** they guessed relative to remaining time (earlier = more points)
  - Drawer earns points based on **how many players** guessed correctly
  - Nobody scores if no one guesses (word is revealed at timeout)
- [ ] Round ends early once all non-drawer players have guessed correctly
- [ ] Word reveal screen between turns ("The word was: ___") for a few seconds
- [ ] Game end screen: final leaderboard, podium for top 3, "Play again" flow (owner restarts with same settings/players)

### 3.4 Drawing canvas & toolbar
- [ ] Full-size responsive canvas, mobile-support (touch drawing)
- [ ] Color palette (expanded set, not just 8 colors)
- [ ] Left-click = primary color, right-click = secondary color (quick swap while drawing)
- [ ] Brush size selector (thin → thick)
- [ ] Tools: pen, fill/bucket, eraser
- [ ] Undo button (and Redo optional)
- [ ] Clear canvas button (drawer only)
- [ ] Pressure-sensitive input support (stylus/touch pressure → variable stroke width) — experimental/optional
- [ ] Canvas is read-only for everyone except the current drawer, but streams live to all viewers stroke-by-stroke (not just on completion) for real-time feel
- [ ] Late joiners / reconnecting players receive full stroke history replay to reconstruct the current drawing

### 3.5 Chat & guessing panel
- [ ] Live chat feed, distinguishes: normal chat, correct-guess system messages, join/leave system messages
- [ ] Profanity/word-leak filter (block messages that contain the secret word or close variants while round is active, for non-drawers who haven't guessed yet)
- [ ] Rate limiting / spam guard on chat

### 3.6 Player list & moderation
- [ ] Sidebar list of all players: avatar, name, current score, drawing indicator, connection state
- [ ] Owner crown icon on room owner
- [ ] Room owner powers: **Kick**, **Ban**
- [ ] Any player powers: **Votekick** (majority vote required), **Mute** (personal, client-side — hides that player's messages for you only)
- [ ] **Report** flow: reasons = Inappropriate Messages/Drawings, Spam, Botting/Cheating → sent to a moderation queue/log
- [ ] Ownership transfer if the owner disconnects (passes to next-longest-connected player)

### 3.7 Avatars & identity
- [ ] Avatar picker (a set of pre-made character avatars, randomized on join, changeable pre-game)
- [ ] Player name entry (persisted client-side, e.g. localStorage) with basic validation/length limit

### 3.8 Invite / sharing
- [ ] "Invite" button generates a copyable direct-join link (`/#room-id` or `?room=...`)
- [ ] "Click to copy" UX with confirmation toast
- [ ] Public rooms also become inviteable (friends can jump into your public match)

### 3.9 Settings / preferences panel
- [ ] Volume slider (SFX: correct guess ding, turn start, tick-tock near timeout)
- [ ] Configurable hotkeys (tool shortcuts, color shortcuts), with a "Reset to default" button
- [ ] Mobile keyboard toggle + language layout option (experimental virtual keyboard for guessing on mobile)
- [ ] Mobile chat input position: bottom vs top
- [ ] Mobile chat bubbles over the drawing: Enabled / Disabled while drawing / Disabled entirely
- [ ] Settings persisted locally (localStorage), not server-side

### 3.10 Matchmaking
- [ ] "Play!" → joins an existing public room with open slots, or creates a new public room if none available
- [ ] Public room browser is implicit (no visible list on skribbl — matchmaking is automatic), but you can choose to expose a room list as an enhancement

---

## 4. Data/content requirements

### 4.1 Word lists
- Default word list per language (a curated few hundred to a few thousand common nouns/concepts suitable for drawing)
- Store as JSON per language: `words/en.json`, `words/de.json`, etc.
- Combination mode needs word lists tagged by category so combos make sense (or just concatenate two random words)

### 4.2 Languages (parity target — 28)
English, German, Bulgarian, Czech, Danish, Dutch, Finnish, French, Estonian, Greek, Hebrew, Hungarian, Italian, Japanese, Korean, Latvian, Macedonian, Norwegian, Portuguese, Polish, Romanian, Russian, Serbian, Slovakian, Spanish, Swedish, Tagalog, Turkish.
→ **Recommendation**: build the engine language-agnostic from day one (word list = just a JSON array), then start with English + 2–3 languages and expand later. Don't block MVP on all 28.

### 4.3 Avatars
- A set of simple SVG/PNG character avatars (design your own to avoid IP issues — don't reuse skribbl's art assets)

---

## 5. Realtime protocol (event contract)

**Client → Server**
- `room:create` (settings) / `room:join` (roomId, name, avatar) / `room:leave`
- `settings:update` (owner only)
- `game:start` (owner only)
- `word:choose` (chosen word, drawer only)
- `draw:stroke` (points, color, size, tool) — high frequency, drawer only
- `draw:clear` / `draw:undo`
- `chat:message` (text)
- `player:kick` / `player:ban` / `player:votekick` / `player:mute` (client-local) / `player:report` (reason)

**Server → Client**
- `room:state` (full snapshot, sent on join/reconnect)
- `player:joined` / `player:left` / `player:updated`
- `game:turnStart` (drawerId, wordLength or word-if-you're-the-drawer, timer)
- `game:wordChoices` (drawer only — the N options)
- `hint:reveal` (position, letter)
- `draw:stroke` (broadcast), `draw:clear`, `draw:undo`
- `chat:message` (broadcast, filtered), `chat:correctGuess` (system message)
- `game:turnEnd` (revealedWord, scoreDelta per player)
- `game:end` (final scores)
- `error` (rejected action + reason)

All timers are server-authoritative; clients only render a countdown derived from a server-sent `endsAt` timestamp to avoid drift.

---

## 6. Anti-cheat / integrity notes
- Never send the current word to non-drawer sockets — not even obfuscated. Compute blanks server-side.
- Validate all guesses server-side against the real word (don't trust client-side "I guessed right" claims).
- Rate-limit `draw:stroke` and `chat:message` per socket to prevent flooding.
- Sanitize all chat/drawing-adjacent text (XSS) before broadcast and before render.

---

## 7. Phased build order

1. **Skeleton**: Express + Socket.IO server, React client, room create/join, player list sync.
2. **Canvas MVP**: drawer-only stroke broadcasting, basic pen tool, viewers see live drawing.
3. **Game loop MVP**: turn rotation, word choice, timer, exact-match guessing, basic scoring, round/game end screens.
4. **Toolbar parity**: colors, brush sizes, fill, eraser, undo, clear.
5. **Settings panel**: all room settings wired to actual gameplay (drawtime, rounds, hints, word count, game modes, custom words).
6. **Chat polish**: word-leak filtering, close-guess detection, system messages.
7. **Moderation**: kick/ban/votekick/mute/report.
8. **Identity & sharing**: avatars, invite links, public matchmaking.
9. **Preferences**: volume, hotkeys, mobile-specific settings, persisted locally.
10. **Mobile pass**: touch drawing, responsive layout, mobile keyboard/chat placement options.
11. **i18n**: site UI translations + additional word-list languages.
12. **Hardening**: rate limiting, reconnect/resume flow, load test with Redis pub/sub if scaling to multiple server instances.

---

## 8. Suggested repo structure

```
/server
  /src
    rooms/         # Room, Player, matchmaking logic
    game/          # turn engine, scoring, word selection, hint scheduler
    words/         # per-language JSON word lists
    sockets/       # event handlers (thin — delegate to game/rooms modules)
    moderation/    # kick/ban/report handling
    index.ts
/client
  /src
    components/    # Canvas, Toolbar, Chat, PlayerList, SettingsPanel, Lobby
    hooks/         # useSocket, useRoomState, useTimer
    state/         # client-side store (Zustand/Redux) mirroring server room:state
    i18n/
  vite.config.ts
/shared
  types.ts         # event payload types shared by client & server (if using TS monorepo)
docker-compose.yml
```

---

## 9. Notes on scope for "every single feature"
Two items above are genuinely optional/low-value to clone exactly:
- **Pressure-sensitive brush** — real hardware support is inconsistent even on the original; treat as a stretch goal.
- **Configurable hotkeys with reset** — nice UX polish, low gameplay impact; do it last.

Everything else in §3 is core to the actual play experience and should be treated as required for true feature parity.
