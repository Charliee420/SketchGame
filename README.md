# SketchGame — Draw & Guess (skribbl clone)

## Run
```
npm install
npm start
```
Open http://localhost:3000 — share `/#roomId` links for private rooms.

## Features
Landing (Play! matchmaking + private rooms, avatars, how-to), room settings (players, language, draw time, rounds, normal/hidden/combination modes, word count, hints, custom words), turn rotation, private word choices with auto-pick, server-synced timer, hints, exact + close-guess detection, word-leak filter, speed scoring + drawer points, early round end, reveal screen, podium end screen + play again, canvas (pen/fill/eraser, colors + right-click secondary, brush sizes, undo/clear, touch, live streaming, replay for late joiners), chat with system messages + rate limit, player list with kick/ban/votekick/mute/report + ownership transfer, invite copy, prefs (volume, hotkeys, chat position/bubbles, persisted), EN/DE/FR/ES word lists (engine is language-agnostic: drop JSON into `words/`).
