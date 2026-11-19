# STOIC — stoic voice agent

A live voice conversation with STOIC, a calm, grounded mentor that helps you grow.
STOIC runs as an **ElevenLabs Agent**: ElevenLabs listens to you, runs the AI model
(Claude Haiku 5.5, billed to your ElevenLabs plan — no Anthropic account needed) and
speaks with the voice you pick. This app is the website around it.

## Setup

1. Run `npm install`.
2. Link ElevenLabs: run `npx -y @elevenlabs/cli@latest onboard init`, or paste an API key
   in the app's **Settings** (gear, top right). Keys are saved to `.env.local` on this computer.
3. Run `npm start` and open http://localhost:3000 in **Chrome or Edge**.
4. Click **Start conversation** and allow the microphone. The STOIC agent is created on your
   ElevenLabs account the first time, if it doesn't exist yet.

## Using it

- Just talk. Speak over STOIC to interrupt it.
- Mute, type instead (or press **T**), end the call, or open the transcript from the bottom bar.
- Pick a different voice in Settings; the agent switches to it.

## Customizing

- Personality and first message: `persona.js`, then run `npm run agent:sync` to update the agent.
- Model, voice settings, turn-taking: `agent.js` (then `npm run agent:sync`).
- Edit the agent directly: https://elevenlabs.io/app/agents
