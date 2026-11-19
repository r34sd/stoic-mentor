// Creates the STOIC agent on ElevenLabs, or updates it if it already exists,
// from persona.js. Run with `npm run agent:sync` after changing the prompt.
// The agent ID is saved to .env.local as ELEVENLABS_AGENT_ID.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { syncAgent } from "../agent.js";

const ENV_PATH = join(import.meta.dirname, "..", ".env.local");

const existing = process.env.ELEVENLABS_AGENT_ID;
const agentId = await syncAgent(new ElevenLabsClient(), {
  agentId: existing,
  voiceId: process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL", // Sarah
});

if (existing) {
  console.log(`Updated STOIC agent ${agentId}`);
} else {
  let env = "";
  try {
    env = await readFile(ENV_PATH, "utf8");
  } catch {}
  await writeFile(ENV_PATH, env + (env && !env.endsWith("\n") ? "\n" : "") + `ELEVENLABS_AGENT_ID=${agentId}\n`);
  console.log(`Created STOIC agent ${agentId} and saved its ID to .env.local`);
}
console.log(`Edit it at https://elevenlabs.io/app/agents/agents/${agentId}`);
