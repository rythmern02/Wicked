# Wicked product demo

The deliverable is `out/demo/wicked-demo.mp4`: a 1920×1080 landscape walkthrough, approximately 2 minutes 48 seconds, with burned captions, natural-rate Ava Multilingual Neural female narration and an original procedural ambient score.

It records actual localhost interactions using Chrome and Playwright. It demonstrates order construction, signature creation, a rejected limit, synthetic onboarding/deposits, compiled-contract settlement, five output commitments, exact-scope encrypted audit export, omission detection, authorized simulator withdrawal, blind quote discovery, a sell preview and SDK/deployment documentation. It does not claim a funded wallet, a newly submitted chain transaction, funded RFQ execution or live external routing.

## Files

- `prepare.py`: original timing/score preparation (legacy macOS narration; replace it before the final render).
- `replace_voice.py`: current conversational neural narration, natural rate, shorter phrasing and speech-derived word timings.
- `narration.md`: complete narration for review or replacement.
- `record.cjs`: real browser actions, branded title animation, chapter transitions, cursor movement and panel emphasis.
- `render.py`: caption burn-in, restrained grading, voice EQ/normalization, music ducking and H.264/AAC export.
- `out/demo/timeline.json`: exact timing and voice/music provenance.
- `out/demo/captions.srt`: editable sidecar captions.
- `out/demo/wicked-thumbnail.png`: branded thumbnail.
- `out/demo/video-info.json`: output codec, dimensions and duration.

## Reproduce on this macOS machine

Start `npm run dev` first. This local pipeline uses the installed Chrome, macOS `say`, Python with NumPy, and Homebrew `ffmpeg-full` (with libass for subtitles).

```bash
npm install --prefix /private/tmp/wicked-video-tools playwright --ignore-scripts --no-fund --no-audit
PLAYWRIGHT_BROWSERS_PATH=/private/tmp/wicked-video-tools/browsers \
  /private/tmp/wicked-video-tools/node_modules/.bin/playwright install ffmpeg

python3 scripts/demo/prepare.py
PLAYWRIGHT_BROWSERS_PATH=/private/tmp/wicked-video-tools/browsers \
  node scripts/demo/record.cjs
/private/tmp/wicked-voice-tools/bin/python scripts/demo/replace_voice.py
python3 scripts/demo/render.py
```

The recording reuses the existing Chrome executable; it does not need a Chromium download. Override `WICKED_CHROME` and `WICKED_PLAYWRIGHT_MODULE` for different local paths. The preparation/render scripts use the selected machine's FFmpeg path; adjust it for another installation. Other operating systems need an alternative to macOS speech synthesis.

The current voice revision uses Ava Multilingual Neural through `edge-tts`. Install its client into a temporary environment with `python3 -m venv /private/tmp/wicked-voice-tools` and `/private/tmp/wicked-voice-tools/bin/pip install edge-tts`. It sends the narration text to Microsoft's online speech service. Each replacement clip plays at natural rate, with no tempo acceleration or pitch shifting. Shorter conversational alternatives must fit the original scene window; speech word-boundary events generate synchronized captions. Keep the narration, timing and capture in sync when editing. A missing or failing browser action aborts the capture; successful responses are not fabricated.

The browser capture, score and final rendering are local; current narration uses an online neural speech service. No stock music or cloned person's voice is used. The voice is synthetic Ava, not a recorded human or a claim about a speaker's age. The score is generated locally from oscillator/noise synthesis in `prepare.py`.

## Corrected voice export

The corrected cut is also saved as `out/demo/wicked-demo-v2.mp4` to avoid player caches replaying the old narration. The original screen recording and 2:48 timeline are preserved. The first macOS-voice version is retained only as an original backup.
