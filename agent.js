// The STOIC agent's settings on ElevenLabs, built from persona.js.
// ElevenLabs runs the whole conversation: listening, the AI model, and the voice.
import { SYSTEM_PROMPT, FIRST_MESSAGE } from "./persona.js";

export function agentConfig({ voiceId }) {
  return {
    name: "STOIC",
    conversationConfig: {
      agent: {
        firstMessage: FIRST_MESSAGE,
        language: "en",
        prompt: {
          prompt: SYSTEM_PROMPT,
          // Claude through ElevenLabs: billed to the ElevenLabs plan, not Anthropic.
          llm: process.env.ELEVENLABS_AGENT_LLM || "claude-haiku-5-5",
        },
      },
      tts: {
        voiceId,
        stability: 0.6,
        similarityBoost: 0.85,
        speed: 0.9, // slow and deliberate
      },
      // A mentor conversation needs room to think: wait a little longer before replying.
      turn: { turnEagerness: "patient", turnTimeout: 12 },
      conversation: { maxDurationSeconds: 1800 },
    },
    // Only this app's server (with your key) can start conversations, so nobody
    // else can use the agent and spend your credits.
    platformSettings: { auth: { enableAuth: true } },
  };
}

// Updates the agent if it exists, otherwise creates it. Returns the agent ID.
export async function syncAgent(client, { agentId, voiceId }) {
  const config = agentConfig({ voiceId });
  if (agentId) {
    await client.conversationalAi.agents.update(agentId, config);
    return agentId;
  }
  return (await client.conversationalAi.agents.create(config)).agentId;
}
