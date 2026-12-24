# 0090. Microapps turn speech into text, and text into speech, on this Mac

- **Status:** Accepted; amended by [ADR 0091](0091-components-are-downloads-apps-need-kept-in-settings.md): the library, the model and the voice are components the person agrees to in Lobby's own sheet and deletes in Settings, and the program links Moonshine's shared library from PyPI
- **Date:** 2026-12-17
- **Decided by:** the product owner, 2026-12-23, by asking for it to be fixed and merged after a review of the pull request. How it is built is a writer's proposal. The choice of model was made by the person who asked for the feature, after trying four models with their own voice.

## Context

A standup held in a shared session wants a note taker: the words each person says, written down as they say them, so an agent task can sum them up and answer a question said aloud. A microapp cannot do this itself. Its page may not run WebAssembly, so no model runs in the page; the browser engine's own speech recognition does not work in Electron; and a hosted service would send every participant's voice off the Mac, which the person asking refused.

Models were measured on an Apple M2 Pro with twelve standup sentences in seven accents (279 words), each given a short list of names:

| Model | Download | Memory | Word errors | Words while speaking |
|---|---|---|---|---|
| Whisper large-v3-turbo, q5_0, whisper.cpp | 574 MB | 851 MB | 1.1% | no |
| Parakeet TDT 0.6B v2, int8 | 661 MB | 1,206 MB | 1.8% | every 0.9 s, by decoding again |
| Moonshine Voice medium streaming | 269 MB | about 800 MB | 2.5% | yes, built in |
| Parakeet TDT 110M, int8 | 136 MB | 430 MB | 4.3% | every 0.9 s, by decoding again |

## Decision

- **A `speech` permission and `window.lobby.speech`.** A microapp that declares `speech` gives Lobby audio it already has and gets lines of text back: `status`, `prepare`, `open`, `send`, `terms`, `close`, `onLine`, `onClosed`. The switch is normal weight and is read at each call. It gives no microphone: that stays the `microphone` switch's, in the page.
- **The model is Moonshine Voice's English medium streaming model** (MIT, 269 MB), run by Moonshine's own C library. It was the one the person preferred by voice: words appear as they are said and a line is final 0.3 to 0.5 s after the speaker stops.
- **A program of its own, not a library in main.** `apps/lobby/native/speech/speech.cpp` is linked against Moonshine's published static library into `lobby-speech`. Main starts one when the first stream opens, writes audio to its pipe, reads lines from its pipe, and stops it a minute after the last stream closed. It is started with an empty environment and opens no socket, no microphone and no file but the model's. A crash in it closes the open streams and nothing else.
- **The library is fetched at build time, pinned.** `pnpm --filter lobby build:speech` fetches Moonshine Voice v0.1.6's macOS arm64 archive from its GitHub release and refuses it unless its SHA-256 is the one in `scripts/speech.mjs`. Nothing is added to `dependencies` (ADR 0020 holds).
- **The model is fetched on the person's click, pinned.** `prepare()` works only right after a click or key press in the frame. Main fetches the eight files from `https://download.moonshine.ai/` over https and keeps each only when its size and SHA-256 are the ones in `src/main/host/speech.ts`. They are kept under Lobby's own data folder, one copy for every microapp.
- **Speaking, under the same switch.** `voiceStatus`, `prepareVoice`, `say`, `hush`, `onSound` and `onSaid`. The voice is Gradium's Phonon (31M parameters, English, Apache 2.0), which Moonshine's library already runs: nothing more is linked. The same program is started a second time in a speaking mode (`native/speech/speak.cpp`); main writes it one say at a time and it writes back 16-bit samples, which go only to the frame that asked. **Lobby plays nothing**: the page plays the samples, so it can also send them into a call. The voice's files (166 MB, four voices) are fetched and pinned the same way as the model, from `https://download.moonshine.ai/tts/`. A say is 1 to 2,000 characters, 8 may wait for a microapp, and `hush()` stops only the caller's own.
- **Limits.** 8 streams to a microapp and 12 in all; a second of audio a call; audio no more than two seconds ahead of the clock; 100 terms of at most 40 characters; a stream given no audio for 10 seconds is closed, and so is one the program cannot go on with. A stream's lines go only to the frame that opened it, and none once the switch is off, the line being said included.

## Alternatives considered

- **Whisper large-v3-turbo.** The fewest errors, but it reads a whole stretch at once: nothing shows while a person speaks, and text lands about 1.7 s after a pause.
- **Parakeet 0.6B.** Close in accuracy with a names list, but 661 MB to fetch and 1.2 GB of memory, which the person asking found too heavy.
- **A hosted service.** About 8 to 13 dollars a month at this size and no memory cost, refused because the audio leaves the Mac.
- **Apple's SpeechAnalyzer.** Nothing to fetch and little memory, but it took no names list in testing and heard the note taker's name wrong.
- **Other voices.** Kokoro, in the same library, was tried by ear and found flat: it runs sentences together. Kitten TTS 2 nano (17 MB) was liked, but its English text front end is Python (misaki and spaCy), so it cannot run in this program without a port. Phonon makes its first sound in about 60 ms and speech about twelve times faster than it plays.
- **An add-on loaded into main.** Simpler to call, but a model's fault would take Lobby down, and a pass of 100 ms or more would hold main's one thread.

## Consequences

- Speech to text works only on Apple silicon with macOS 26 or later, because Moonshine's published library is built for macOS 26. Elsewhere `status()` says `"unavailable"` and a microapp has to do without.
- The packaged app grows by about 40 MB. A Mac that uses speech holds 269 MB more on disk and about 800 MB more memory while a stream is open; one that speaks holds 166 MB more on disk and about 500 MB more memory while it speaks and for a minute after.
- Lobby's main process makes a request to `download.moonshine.ai` when a person asks for the model. It is the first address main fetches a large file from.
- Every microapp with a stream open shares one model, so the names favoured are all of theirs together.
- The permission's words cover both: "Transcribe and speak".
- Tests: `apps/lobby/src/main/host/speech.test.ts` and `speak.test.ts` (the rules, with a stand-in program), `test/e2e/speech.spec.ts` (the real app; the real program where the model and the voice are at hand) and `speech-node.test.ts` (the checked download; and the real program on the real model where `LOBBY_SPEECH_MODEL` and `LOBBY_SPEECH_WAV` are set). Not run inside a packaged Lobby yet.

## Revisit when

- Moonshine publishes a library for an older macOS or for Intel, or a smaller model that is as accurate.
- A microapp needs a language other than English, or speech out as well as in.
- Two microapps are found to need different names lists at once.
