<p align="center">
  <img src="assets/icon.png" alt="KrackLoop logo" width="128" height="128" />
</p>

<h1 align="center">KrackLoop</h1>

<p align="center">
  Free, open-source interview practice for any field.<br />
  Talk to an AI interviewer, get honest feedback, and walk into the real one ready.
</p>

<p align="center">
  <a href="https://venkatmanavarthi.github.io/kloop/"><strong>Download</strong></a> ·
  <a href="https://github.com/venkatmanavarthi/kloop/releases">Releases</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-f5f5f5?style=flat-square&labelColor=0a0a0a" /></a>
  <img alt="Platforms: macOS, Windows, Linux" src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-f5f5f5?style=flat-square&labelColor=0a0a0a" />
  <a href="../../actions/workflows/build.yml"><img alt="Build app" src="https://img.shields.io/badge/build-run%20workflow-f5f5f5?style=flat-square&labelColor=0a0a0a&logo=githubactions&logoColor=f5f5f5" /></a>
</p>

---

Whether you're a nurse, teacher, accountant, salesperson or software engineer, KrackLoop runs a
realistic, spoken mock interview for the job you're going for. You just talk: it listens, asks
follow-ups, keeps to time, and tells you what went well and what to work on.

<p align="center">
  <img src="website/screenshots/interview.png" alt="A system design interview in KrackLoop" width="820" />
</p>

## Features

- **Three kinds of interview**
  - **Job description:** paste a posting and get the interview that role would really have.
  - **Technology:** a deep technical round on one stack, language or tool, pitched at your level.
  - **System design:** design a system out loud on a shared whiteboard the interviewer can draw on too.
- **Hands-free and real-length.** Up to 45 minutes, voice in and voice out, paced against a clock
  like a real interviewer. Prefer typing? Turn speech off.
- **Honest feedback.** A readiness verdict, your top strengths and improvements, and a stronger
  answer for each main question, plus the full transcript.
- **Pick your providers.** The interviewer can be Anthropic (Claude), OpenAI, Google Gemini,
  OpenRouter, Groq, or a local model through Ollama. Voice and transcription work with OpenAI,
  ElevenLabs, Cartesia, Deepgram or Groq, or use your system voice for free.
- **Private by design.** API keys are encrypted with your system keychain and sent only to their
  own provider. Interviews are saved on your machine, and you can pick up an unfinished one later.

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

## Website

The download page in `website/` is published to GitHub Pages by the **Deploy website** workflow
whenever it changes on `main`. Its screenshots come from the real app with sample data:
run `bun run screenshots` after changing the UI.

## Contributing

Everyone is welcome, and you don't need to be a programmer. You can:

- Share ideas or suggest features by opening an issue.
- Tell us what interviews are like in your field.
- Help write and review practice questions.
- Fix bugs or build features: open an issue first for anything large.

## License

KrackLoop is released under the [MIT License](LICENSE).
