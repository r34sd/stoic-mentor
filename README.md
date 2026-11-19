# STOIC — stoic voice agent

A live voice conversation with a calm, grounded stoic mentor (female ElevenLabs voice) that helps you grow.
Claude does the thinking; ElevenLabs does the voice and transcribes what you say live (Scribe).

## Setup

1. Copy `.env.example` to `.env`.
2. Put your Anthropic key in `ANTHROPIC_API_KEY`.
3. Run `npm start` and open http://localhost:3000 in **Chrome or Edge** (they support voice input).
4. Open **Settings** (gear, top right). Paste your Anthropic API key under **Mind**, and your
   ElevenLabs key under **Voice**, then pick a voice. Each key is checked, then saved to
   `.env.local` on this computer. Without ElevenLabs, your browser's built-in voice is used.

## Using it

- **Begin** — the mentor greets you, then listens.
- Just talk. When you stop, it replies, then listens again.
- **Tap the orb** while it speaks to interrupt it.
- Press **T** to type instead of speaking.

## Customizing

- Personality and speaking style: `persona.js`
- Voice: change `ELEVENLABS_VOICE_ID` in `.env` (default is Sarah; `.env.example` lists other female voices).
- Pace and tone of the voice: `voice_settings` in `server.js` (`speed`, `stability`, `style`).
