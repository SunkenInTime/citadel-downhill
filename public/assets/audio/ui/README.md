# UI sound slots

This folder is empty in the public repository. The live build's UI pack is commercially licensed and can't be redistributed, so audio files here are git-ignored. Without them the game plays normally; the UI sounds are simply silent.

To add your own, drop audio files (`.ogg`, `.mp3`, `.wav`, `.m4a`, `.opus`, `.flac`, `.webm`, `.aac`) in here whose names start with a slot name. They're picked up at dev/build time with no code or manifest change.

| Slot | Plays on |
|---|---|
| `hover` | Menu item hover / focus |
| `click` | Menu button press |
| `confirm` | Start, accept |
| `callout` | Trick and line callouts |
| `tierUp` | Combo tier up |
| `driftBoost` | Drift boost release |
| `lineBank` | Banking at least 200 points. Use a single soft hit, up to 0.22 s. |
| `finish` | Run finished |
| `transition` | Run start / restart |
| `thread` | Threading a tight gap |

Variants round-robin: `click_01.ogg`, `click_02.ogg`, or a subfolder like `click/soft.ogg`. Names match case-insensitively, and each slot also accepts a few aliases (for example `select` → `confirm`); see `UI_SLOTS` in [`src/audio/SampleBank.ts`](../../../../src/audio/SampleBank.ts).
