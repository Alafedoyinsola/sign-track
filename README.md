# Sign Track

**Add a signing ASL interpreter to any video, in sync, in about a minute.**

Upload a video with English speech. Sign Track transcribes it with Sign-Speak, lets you check and fix every line, then has Sign-Speak's signing avatar sign each line at the moment it is spoken. Watch it with the interpreter picture-in-picture or side by side, share a link, or download an MP4 with the interpreter built in.

Built for the Sign-Speak IRIS 5 Hackathon.

**Try it:** https://sign-track-production.up.railway.app · **Sample with interpreter:** https://sign-track-production.up.railway.app/watch/sample-handwash

## Why

ASL is a language of its own, with its own grammar, and for many Deaf people English is a second language. Captions assume fast reading in that second language. Most videos (lessons, health information, public notices) never get a human interpreter, because it costs more than most makers can pay. Sign Track gives any video maker a way to add one, and keeps a person in charge of the words before anything is signed.

## How it works

1. **Upload.** The video goes to Sign-Speak speech-to-text (`asr.1`), which returns phrases with start and end times.
2. **Check the words.** Short pieces are joined into whole phrases. You play each line against the video and fix misheard words, names and numbers, or join, split, add or delete lines. Edits save as you go. Times are checked against Sign-Speak's rules before you can sign, and you see the cost first.
3. **Sign.** The checked lines go to Sign-Speak sign generation (`slg.3.md`) as **timed segments**, so the avatar signs each line in the same window it is spoken. You choose the signer and a plain background colour.
4. **Watch and share.** The player keeps the interpreter video locked to the main video (play, pause, seek, speed; drift is corrected every 120 ms). Viewers pick corner or side-by-side layout, interpreter size and corner, captions on or off, and speed. Their choice is remembered. Full screen covers the whole player, so the interpreter and captions stay on screen (the video's own full-screen button, which would hide them, is turned off).
5. **Download.** ffmpeg burns the interpreter (and, if wanted, captions placed clear of the interpreter) into a 1280-wide MP4.

In testing, checking the words mattered: on the mosquito-net sample, speech-to-text heard "insecticide" as "insect aside" and "so mosquitoes cannot get in" as "some mosquitoes cannot get in". Both were fixed on the review screen before signing.

## How the Sign-Speak API is used

| Step | Endpoint | Notes |
|---|---|---|
| Upload large media | `POST /v1/files` | Used for files over 70 MB; waits until the file is `ready`. Smaller files are sent inline as base64. |
| Speech to text | `POST /v1/audio/transcriptions`, then `GET /v1/audio/transcriptions/{id}` | Model `asr.1`, language `en`. The timed `segments` drive the whole app. |
| Sign the transcript | `POST /v1/sign/generations`, then `GET /v1/sign/generations/{id}` | Model `slg.3.md`, `input.segments` with `start`/`end`, avatar `v2-subject-1/2/3` (solid background colour) or `default-female/male`. The output keeps the input timeline, which is what makes the sync work. |

Every job is created with an `Idempotency-Key`, so a retry or a server restart never pays twice. Unfinished jobs resume when the server starts. Errors such as `402 insufficient_credits` are turned into plain messages.

The API key is used only on the server and read from the environment. It is never sent to the browser.

## What is new (built during the hackathon)

Everything in this repository was written for IRIS 5:

- the upload → check the words → sign → watch/share/download flow;
- phrase merging and the validation that mirrors Sign-Speak's segment rules (`lib/segments.mjs`, with unit tests);
- the transcript review editor (play a line, join, split, add, delete, edit times, cost estimate);
- the synced two-video player with layout, size, corner, caption and speed controls;
- MP4 export with ffmpeg, including captions placed clear of the interpreter;
- the spending guard (a daily total, plus per-visitor limits on uploads and signing runs), job resume, and 7-day clean-up.

It uses Sign-Speak's models; it does not train or change them.

## Run it

Needs Node 20+ and ffmpeg/ffprobe on the PATH (export is turned off without them). No npm packages.

```
cp .env.example .env      # then put your Sign-Speak secret key in .env
npm start                 # http://localhost:8080
npm test
```

| Variable | Default | Meaning |
|---|---|---|
| `SIGN_SPEAK_API_KEY` | (required) | Sign-Speak secret key, server only |
| `PORT` | `8080` | |
| `DATA_DIR` | `./data` | Where projects are stored |
| `MAX_VIDEO_SECONDS` | `300` | Longest video accepted |
| `MAX_UPLOAD_MB` | `200` | Largest upload accepted |
| `DAILY_SECONDS` | `1800` | Most seconds sent to Sign-Speak per day, across everyone |
| `PER_IP_PER_DAY` | `6` | Most new videos per visitor per day |
| `SIGNS_PER_IP_PER_DAY` | `10` | Most signing runs per visitor per day |

A read-only sample project (`/watch/sample-handwash`) is built from `samples/` on start, so the app can be tried without spending credit.

## Samples and consent

The sample lessons in `samples/` are synthetic: a script read by a Windows computer voice over a title card. No real person appears in them. The signer in the outputs is Sign-Speak's avatar.

## Limits

- The avatar's signing is machine-made. For legal, medical or emergency content, work with a qualified Deaf interpreter.
- English speech in, ASL out. Sign-Speak is trained on ASL; Sign Track does not claim to produce other sign languages.
- Sign-Speak outputs 720p; videos up to 5 minutes on the demo server.

## License

MIT
