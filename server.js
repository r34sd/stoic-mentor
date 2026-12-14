import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { ElevenLabsClient, ElevenLabsError } from "@elevenlabs/elevenlabs-js";
import { syncAgent } from "./agent.js";

// Env files are loaded by `npm start` (node --env-file...).
// Settings changed on the website are saved to .env.local,
// the file the ElevenLabs CLI created for the key.
const ENV_PATH = join(import.meta.dirname, ".env.local");

const PORT = Number(process.env.PORT) || 3000;

// ElevenLabs settings can be changed from the website, so they live here
// rather than in constants. "Sarah" - a mature, reassuring female premade voice.
const eleven = {
  key: process.env.ELEVENLABS_API_KEY || "",
  voiceId: process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL",
  voiceName: process.env.ELEVENLABS_VOICE_NAME || "Sarah",
  agentId: process.env.ELEVENLABS_AGENT_ID || "",
};

// One ElevenLabs client per key, rebuilt when the key is changed in the app.
let elevenClient = null;
let elevenClientKey = "";
function getEleven(key = eleven.key) {
  if (!elevenClient || key !== elevenClientKey) {
    elevenClient = new ElevenLabsClient({ apiKey: key });
    elevenClientKey = key;
  }
  return elevenClient;
}

const PUBLIC_DIR = join(import.meta.dirname, "public");
// Browser build of @elevenlabs/client (exposes window.ElevenLabsClient), used to talk to the agent.
const CLIENT_BUNDLE = join(import.meta.dirname, "node_modules/@elevenlabs/client/dist/lib.iife.js");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

// Writes (or removes, when value is "") KEY=value lines in .env.local so settings
// made on the website survive a restart.
async function saveEnv(values) {
  let text = "";
  try {
    text = await readFile(ENV_PATH, "utf8");
  } catch {}
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*$`, "m");
    const next = value ? `${key}=${value}` : "";
    if (line.test(text)) text = text.replace(line, next);
    else if (next) text += (text && !text.endsWith("\n") ? "\n" : "") + next + "\n";
  }
  await writeFile(ENV_PATH, text.replace(/\n{3,}/g, "\n\n"));
}

function publicConfig() {
  return {
    elevenlabs: Boolean(eleven.key),
    keyHint: eleven.key ? eleven.key.slice(-4) : null,
    voiceId: eleven.voiceId,
    voiceName: eleven.voiceName,
  };
}

function describeElevenError(err) {
  if (!(err instanceof ElevenLabsError)) return err.message || "Something went wrong.";
  const detail = err.body?.detail?.message || err.body?.detail?.status || "";
  if (err.statusCode === 401) return "ElevenLabs rejected this key." + (detail ? ` (${detail})` : "");
  if (/quota|credit|limit/i.test(detail)) return `ElevenLabs: ${detail}`;
  return `ElevenLabs error ${err.statusCode ?? ""}${detail ? `: ${detail}` : ""}`.trim();
}

async function fetchVoices(key) {
  let voices;
  try {
    ({ voices } = await getEleven(key).voices.getAll());
  } catch (err) {
    throw new Error(describeElevenError(err));
  }
  return voices.map((v) => ({
    id: v.voiceId,
    // Premade names look like "Sarah - Mature, Reassuring, Confident"; keep the short name.
    name: v.name.split(" - ")[0],
    gender: v.labels?.gender || "",
    accent: v.labels?.accent || "",
    description: v.name.split(" - ")[1] || v.labels?.description || v.labels?.descriptive || "",
    preview: v.previewUrl || "",
    category: v.category || "",
  }));
}

// Makes sure the STOIC agent exists on the connected account, creating it if needed.
async function ensureAgent() {
  if (eleven.agentId) return eleven.agentId;
  eleven.agentId = await syncAgent(getEleven(), { voiceId: eleven.voiceId });
  await saveEnv({ ELEVENLABS_AGENT_ID: eleven.agentId });
  console.log(`Created STOIC agent ${eleven.agentId}`);
  return eleven.agentId;
}

// A short-lived token that lets the browser start one conversation with the
// agent, without ever seeing the API key.
async function handleAgentToken(res) {
  if (!eleven.key) return sendJson(res, 400, { error: "Connect ElevenLabs first." });
  try {
    let agentId = await ensureAgent();
    let token;
    try {
      ({ token } = await getEleven().conversationalAi.conversations.getWebrtcToken({ agentId }));
    } catch (err) {
      // The saved agent may belong to a different account than the connected key.
      if (!(err instanceof ElevenLabsError && err.statusCode === 404)) throw err;
      eleven.agentId = "";
      agentId = await ensureAgent();
      ({ token } = await getEleven().conversationalAi.conversations.getWebrtcToken({ agentId }));
    }
    sendJson(res, 200, { token });
  } catch (err) {
    console.error("Agent token error:", err.statusCode ?? "", err.message);
    sendJson(res, 502, { error: describeElevenError(err) });
  }
}

// Connect, change voice, or disconnect ElevenLabs from the website.
async function handleSettings(req, res) {
  const body = await readJson(req);

  if (body.disconnect) {
    eleven.key = "";
    await saveEnv({ ELEVENLABS_API_KEY: "" });
    return sendJson(res, 200, publicConfig());
  }

  if (typeof body.elevenlabsKey === "string") {
    const key = body.elevenlabsKey.trim();
    if (!/^[\w-]{10,200}$/.test(key)) return sendJson(res, 400, { error: "That doesn't look like an ElevenLabs API key." });
    let voices;
    try {
      voices = await fetchVoices(key);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
    eleven.key = key;
    await saveEnv({ ELEVENLABS_API_KEY: key });
    return sendJson(res, 200, { ...publicConfig(), voices });
  }

  if (typeof body.voiceId === "string") {
    if (!/^[A-Za-z0-9]{10,40}$/.test(body.voiceId)) return sendJson(res, 400, { error: "Invalid voice ID." });
    const name = String(body.voiceName || "").replace(/[\r\n]/g, "").slice(0, 60);
    // The agent speaks, so the new voice has to be set on the agent itself.
    if (eleven.agentId) {
      try {
        await getEleven().conversationalAi.agents.update(eleven.agentId, {
          conversationConfig: { tts: { voiceId: body.voiceId } },
        });
      } catch (err) {
        console.error("Agent voice update error:", err.statusCode ?? "", err.message, JSON.stringify(err.body ?? "").slice(0, 300));
        return sendJson(res, 502, { error: describeElevenError(err) });
      }
    }
    eleven.voiceId = body.voiceId;
    eleven.voiceName = name || "Custom voice";
    await saveEnv({ ELEVENLABS_VOICE_ID: eleven.voiceId, ELEVENLABS_VOICE_NAME: eleven.voiceName });
    return sendJson(res, 200, publicConfig());
  }

  sendJson(res, 400, { error: "Nothing to update." });
}

// Single-use token so the browser can stream the mic to ElevenLabs Scribe and
// show your words live as you speak, without ever seeing the API key.
async function handleScribeToken(res) {
  if (!eleven.key) return sendJson(res, 400, { error: "Connect ElevenLabs first." });
  try {
    const { token } = await getEleven().tokens.singleUse.create("realtime_scribe");
    sendJson(res, 200, { token });
  } catch (err) {
    console.error("Scribe token error:", err.statusCode ?? "", err.message);
    sendJson(res, 502, { error: describeElevenError(err) });
  }
}

async function handleVoices(res) {
  if (!eleven.key) return sendJson(res, 400, { error: "Connect ElevenLabs first." });
  try {
    sendJson(res, 200, { voices: await fetchVoices(eleven.key) });
  } catch (err) {
    sendJson(res, 502, { error: err.message });
  }
}

async function serveStatic(req, res) {
  const path = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  if (path.includes("..")) {
    res.writeHead(400).end();
    return;
  }
  try {
    const data = await readFile(join(PUBLIC_DIR, path));
    res.writeHead(200, { "Content-Type": MIME[extname(path)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

http
  .createServer(async (req, res) => {
    try {
      if (req.method === "POST" && req.url === "/api/settings") return await handleSettings(req, res);
      if (req.method === "GET" && req.url === "/api/agent-token") return await handleAgentToken(res);
      if (req.method === "GET" && req.url === "/api/voices") return await handleVoices(res);
      if (req.method === "GET" && req.url === "/api/scribe-token") return await handleScribeToken(res);
      if (req.method === "GET" && req.url === "/api/config") return sendJson(res, 200, publicConfig());
      if (req.method === "GET" && req.url === "/vendor/elevenlabs-client.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        return res.end(await readFile(CLIENT_BUNDLE));
      }
      if (req.method === "GET") return await serveStatic(req, res);
      res.writeHead(405).end();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  })
  // Only reachable from this computer, since the settings endpoint holds your API key.
  .listen(PORT, "127.0.0.1", () => {
    console.log(`STOIC running at http://localhost:${PORT}`);
    console.log(eleven.key ? `Agent voice: ${eleven.voiceName}` : "Connect ElevenLabs in the app's settings to start.");
  });
