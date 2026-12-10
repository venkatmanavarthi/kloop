<p align="center">
  <img src="assets/icon.png" alt="KrackLoop logo" width="128" height="128" />
</p>

<h1 align="center">KrackLoop</h1>

<p align="center">
  An open-source, voice-based AI mock interviewer for software engineers.<br />
  Rehearse system design, technical and behavioral rounds out loud, then get feedback you can act on.
</p>

<p align="center">
  <a href="https://venkatmanavarthi.github.io/kloop/"><strong>Download</strong></a> ·
  <a href="https://github.com/venkatmanavarthi/kloop/releases">Releases</a> ·
  <a href="https://testflight.apple.com/join/Tb3CHZpR">iOS beta</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-f5f5f5?style=flat-square&labelColor=0a0a0a" /></a>
  <img alt="Platforms: macOS, Windows, Linux, iOS" src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20iOS-f5f5f5?style=flat-square&labelColor=0a0a0a" />
  <a href="../../actions/workflows/build.yml"><img alt="Build app" src="https://img.shields.io/badge/build-run%20workflow-f5f5f5?style=flat-square&labelColor=0a0a0a&logo=githubactions&logoColor=f5f5f5" /></a>
</p>

---

KrackLoop runs a realistic, spoken mock interview for the engineering role you're going for. You
talk through your answer the way you would with a real interviewer: it listens, pushes back with
follow-ups, keeps the round to time, and finishes with a written review of what went well and what
to work on.

<p align="center">
  <img src="website/screenshots/interview.png" alt="A system design interview in KrackLoop" width="820" />
</p>

## Features

- **Four kinds of round**
  - **System design:** design a URL shortener, a feed or a payments service out loud on a shared
    whiteboard. Sketch boxes and arrows; the interviewer adds constraints, highlights weak spots and
    draws on the board too.
  - **Coding:** solve a problem live in a shared editor while you talk it through. The interviewer
    reads your code as you write it, pins comments to lines it wants to ask about, and adds
    constraints and test cases beside the problem. JavaScript runs right in the app.
  - **Technical deep-dive:** a round on one technology (Postgres, Kubernetes, React, Go…), pitched
    at your level from junior to staff, that keeps digging until it finds the edge of what you know.
  - **From a job posting:** paste the description and get the mix of technical and behavioral
    questions that team would actually ask.
- **Hands-free and real-length.** 15 to 45 minutes, voice in and voice out, paced against a clock
  like a real loop. Prefer typing? Turn speech off.
- **Feedback you can act on.** A readiness verdict, your top strengths and gaps, and a
  stronger model answer for each main question, plus the full transcript.
- **Pick your providers.** The interviewer can be Anthropic (Claude), OpenAI, Google Gemini,
  OpenRouter, Groq, or a local model through Ollama. On desktop you can also **sign in with
  ChatGPT** and run the interviewer on your ChatGPT Plus or Pro plan, with no API key. Voice and transcription work with OpenAI,
  ElevenLabs, Cartesia, Deepgram or Groq, or use your system voice for free.
- **Private by design.** API keys are encrypted with your system keychain and sent only to their
  own provider. Interviews are saved on your machine, and you can pick up an unfinished one later.
- **Desktop and iPhone.** An Electron app for macOS, Windows and Linux, and a native SwiftUI app
  for iPhone and iPad, in [TestFlight beta](https://testflight.apple.com/join/Tb3CHZpR). The coding
  round is desktop only for now. The desktop app keeps itself up to date (on macOS it tells you when
  a new version is out).

## How it works

| Piece | Where | What it does |
| --- | --- | --- |
| Planner | `src/core/interviewer.ts` | Turns your setup into a timed plan: interviewer persona, sections and goals |
| Interviewer | `src/core/interviewer.ts` | Streams the model's next line against the plan and the clock |
| Voice | `src/core/speech.ts`, `src/renderer/practice.ts` | Text-to-speech out; microphone in, with silence detection to end each answer, then transcription |
| Whiteboard | `src/core/board.ts` | Shared board state; the interviewer edits it through JSON tags in its replies |
| Code editor | `src/core/code.ts`, `src/renderer/code.ts` | The coding round's shared editor; the interviewer reads it with every answer and comments on lines |
| Updates | `src/main/updater.ts` | Checks GitHub releases; installs updates on Windows and Linux, links to the download on macOS |
| Reviewer | `src/core/interviewer.ts` | Grades the transcript (and the board) into a verdict, strengths, gaps and stronger answers |
| Providers | `src/core/models.ts`, `src/core/providers.ts` | One streaming and structured-output interface over Claude, OpenAI-compatible APIs and Ollama |
| Desktop app | `src/main`, `src/renderer` | Electron + TypeScript, built with Bun |
| iOS app | `ios/` | Native SwiftUI port of the same core (iOS 16+) |

## Getting started

You'll need [Bun](https://bun.sh) and an API key for at least one provider (or
[Ollama](https://ollama.com) running locally).

```bash
bun install
```

```bash
bun run start
```

Open **Settings** in the app to choose providers and add your keys. Keys can also come from
environment variables such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.

## Building the app

To build installers on your own machine (unsigned, written to `release/`):

```bash
bun run dist
```

Or let GitHub build them for macOS, Windows and Linux: open **Actions → Build app → Run
workflow**, choose the platforms, and download the installers from the finished run's artifacts.
Tick **Publish a release** to also publish them as the GitHub release for the version in
`package.json`; the website's download buttons always point at the latest release.

| Platform | Output |
| --- | --- |
| macOS | `.dmg` and `.zip` (Apple silicon and Intel) |
| Windows | `.exe` installer |
| Linux | `.AppImage` and `.deb` |

The builds aren't code-signed yet, so macOS and Windows will warn the first time you open them.

## Useful scripts

| Command | What it does |
| --- | --- |
| `bun run start` | Build and launch the app |
| `bun run dist` | Build installers for this platform |
| `bun run typecheck` | Type-check everything |
| `bun run onboarding` | Replay first-run onboarding |
| `bun run icon` | Regenerate the app icon in `assets/` |
| `bun run screenshots` | Recapture the website's app screenshots |
| `bun run web:dev` | Preview the website |
| `bun run labs:verify` | Prove every lab: broken fails its check, solved passes (needs Docker) |

## Labs

**Labs** (`labs.html`, linked from the home screen) teaches the skills behind the interview hands-on.
Each step breaks something in a real container on your machine. You fix it in a terminal and the
Monaco editor, and the next step unlocks once **Check** passes. Labs need Docker and touch only
containers named `krackloop-lab-*`.

Labs aren't built into the app. They're written in their own repo,
[kloop-practice](https://github.com/venkatmanavarthi/kloop-practice), which publishes a catalog
and one bundle per lab. The app downloads new and updated labs, checks each bundle's sha256 and
validates it before using it, and keeps a copy so labs work offline (`src/core/labs/remote.ts`).

To write labs, check out kloop-practice next to this repo, then:

- `KRACKLOOP_LABS_DIR=../kloop-practice/labs bun run dev` runs the app on your local labs.
- `bun run labs:verify [lab-id…]` proves every step: broken must fail its check, solved must pass.

## Website

The download page in `website/` is published to GitHub Pages by the **Deploy website** workflow
whenever it changes on `main`. Its screenshots come from the real app with sample data:
run `bun run screenshots` after changing the UI.

## Contributing

Contributions are welcome. You can:

- Report bugs or suggest features by opening an issue.
- Share what real loops look like at your company: question styles, rubrics, pacing.
- Help write and review system design problems and technical topics.
- Fix bugs or build features: open an issue first for anything large.

## License

KrackLoop is released under the [MIT License](LICENSE).
