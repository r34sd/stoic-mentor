import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import Anthropic from "@anthropic-ai/sdk";
import { ElevenLabsClient, ElevenLabsError } from "@elevenlabs/elevenlabs-js";
import { SYSTEM_PROMPT } from "./persona.js";

// Env files are loaded by `npm start` (node --env-file-if-exists=...).
// ElevenLabs settings changed on the website are saved to .env.local,
// the file the ElevenLabs CLI created for the key.
const ENV_PATH = join(import.meta.dirname, ".env.local");

const PORT = Number(process.env.PORT) || 3000;
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

// ElevenLabs settings can be changed from the website, so they live here
// rather than in constants. "Sarah" - a mature, reassuring female premade voice.
const eleven = {
  key: process.env.ELEVENLABS_API_KEY || "",
  voiceId: process.env.ELEVENLABS_VOICE_ID || "EXAVITQu4vr4xnSDxMaL",
  voiceName: process.env.ELEVENLABS_VOICE_NAME || "Sarah",
  model: process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2",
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

// The Anthropic key can also be set from the website. With no key the SDK
// falls back to its other credential sources (e.g. an `ant auth login` profile).
let anthropicKey = process.env.ANTHROPIC_API_KEY || "";
let client = anthropicKey ? new Anthropic({ apiKey: anthropicKey }) : new Anthropic();

// Checks a key with a free request before saving it.
async function checkAnthropicKey(key) {
  try {
    await new Anthropic({ apiKey: key }).models.retrieve(MODEL);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new Error("Anthropic rejected this key.");
    if (err instanceof Anthropic.PermissionDeniedError) throw new Error("This key isn't allowed to use the API.");
    if (err instanceof Anthropic.NotFoundError) throw new Error(`This key can't use ${MODEL}.`);
    if (err instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Anthropic. Check your internet connection.");
    if (err instanceof Anthropic.APIError) throw new Error(`Anthropic error ${err.status ?? ""}`.trim());
    throw err;
  }
}
const PUBLIC_DIR = join(import.meta.dirname, "public");
// Browser build of @elevenlabs/client (exposes window.ElevenLabsClient), used for live transcription.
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

// Writes (or removes, when value is "") KEY=value lines in .env so settings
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
    anthropic: Boolean(anthropicKey),
    anthropicHint: anthropicKey ? anthropicKey.slice(-4) : null,
    elevenlabs: Boolean(eleven.key),
    keyHint: eleven.key ? eleven.key.slice(-4) : null,
    voiceId: eleven.voiceId,
    voiceName: eleven.voiceName,
  };
}

async function fetchVoices(key) {
  let voices;
  try {
    ({ voices } = await getEleven(key).voices.getAll());
  } catch (err) {
    if (err instanceof ElevenLabsError) {
      const detail = err.body?.detail?.message || err.body?.detail?.status || "";
      throw new Error(
        err.statusCode === 401
          ? "ElevenLabs rejected this key." + (detail ? ` (${detail})` : "")
          : `ElevenLabs error ${err.statusCode ?? ""}`.trim(),
      );
    }
    throw err;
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

function describeClaudeError(err) {
  if (/credit balance/i.test(err.message)) {
    return "Your Anthropic account is out of credit. Add credit at console.anthropic.com → Plans & Billing, then try again.";
  }
  if (err instanceof Anthropic.AuthenticationError || /authentication method/i.test(err.message)) {
    return "No working Anthropic key. Open Settings and connect one.";
  }
  if (err instanceof Anthropic.RateLimitError) return "Anthropic is rate limiting requests. Wait a moment and try again.";
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach Anthropic. Check your internet connection.";
  return "The mentor couldn't reply (" + (err.status ?? "error") + "). Try again.";
}

// Streams the mentor's reply back as plain text chunks so the browser can
// start speaking the first sentence before the rest is written.
async function handleChat(req, res) {
  const { messages } = await readJson(req);
  if (!Array.isArray(messages) || messages.length === 0) {
    res.writeHead(400).end("messages required");
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
    "Transfer-Encoding": "chunked",
  });

  let wroteText = false;
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM_PROMPT,
      // Low effort keeps voice replies fast; this is conversation, not hard reasoning.
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: messages.slice(-30),
    });

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        res.write(event.delta.text);
        wroteText = true;
      }
    }

    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      res.write("Let's take that in a different direction... What is weighing on you most right now?");
    }
  } catch (err) {
    console.error("Claude error:", err.status ?? "", err.message);
    if (wroteText) {
      res.write("... I lost my train of thought. Say that again.");
    } else {
      // A leading NUL tells the browser this is an error to show, not words to speak.
      res.write("\u0000" + describeClaudeError(err));
    }
  }
  res.end();
}

async function handleTts(req, res) {
  if (!eleven.key) {
    res.writeHead(501).end("ElevenLabs not configured");
    return;
  }
  const { text } = await readJson(req);
  if (!text || typeof text !== "string") {
    res.writeHead(400).end("text required");
    return;
  }

  let audio;
  try {
    audio = await getEleven().textToSpeech.convert(eleven.voiceId, {
      text,
      modelId: eleven.model,
      outputFormat: "mp3_44100_128",
      voiceSettings: {
        stability: 0.6, // steady, grounded delivery
        similarityBoost: 0.85,
        style: 0.25,
        useSpeakerBoost: true,
        speed: 0.88, // slow and deliberate
      },
    });
  } catch (err) {
    console.error("ElevenLabs error:", err.statusCode ?? "", err.message);
    res.writeHead(502).end("TTS failed");
    return;
  }

  res.writeHead(200, { "Content-Type": "audio/mpeg" });
  Readable.fromWeb(audio).pipe(res);
}

// Connect, change voice, or disconnect ElevenLabs from the website.
async function handleSettings(req, res) {
  const body = await readJson(req);

  if (body.disconnectAnthropic) {
    anthropicKey = "";
    client = new Anthropic();
    await saveEnv({ ANTHROPIC_API_KEY: "" });
    return sendJson(res, 200, publicConfig());
  }

  if (typeof body.anthropicKey === "string") {
    const key = body.anthropicKey.trim();
    if (!/^[\w-]{20,300}$/.test(key)) return sendJson(res, 400, { error: "That doesn't look like an Anthropic API key." });
    try {
      await checkAnthropicKey(key);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
    anthropicKey = key;
    client = new Anthropic({ apiKey: key });
    await saveEnv({ ANTHROPIC_API_KEY: key });
    return sendJson(res, 200, publicConfig());
  }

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
    eleven.voiceId = body.voiceId;
    eleven.voiceName = name || "Custom voice";
    await saveEnv({ ELEVENLABS_VOICE_ID: eleven.voiceId, ELEVENLABS_VOICE_NAME: eleven.voiceName });
    return sendJson(res, 200, publicConfig());
  }

  sendJson(res, 400, { error: "Nothing to update." });
}

// Single-use token so the browser can stream the mic straight to ElevenLabs
// Scribe without ever seeing the API key. Each token works for one connection.
async function handleScribeToken(res) {
  if (!eleven.key) return sendJson(res, 400, { error: "Connect ElevenLabs first." });
  try {
    const { token } = await getEleven().tokens.singleUse.create("realtime_scribe");
    sendJson(res, 200, { token });
  } catch (err) {
    console.error("Scribe token error:", err.statusCode ?? "", err.message);
    sendJson(res, 502, { error: "Couldn't start ElevenLabs transcription." });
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
      if (req.method === "POST" && req.url === "/api/chat") return await handleChat(req, res);
      if (req.method === "POST" && req.url === "/api/tts") return await handleTts(req, res);
      if (req.method === "POST" && req.url === "/api/settings") return await handleSettings(req, res);
      if (req.method === "GET" && req.url === "/api/voices") return await handleVoices(res);
      if (req.method === "GET" && req.url === "/api/scribe-token") return await handleScribeToken(res);
      if (req.method === "GET" && req.url === "/vendor/elevenlabs-client.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        return res.end(await readFile(CLIENT_BUNDLE));
      }
      if (req.method === "GET" && req.url === "/api/config") return sendJson(res, 200, publicConfig());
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
    console.log(`Mentor running at http://localhost:${PORT}`);
    console.log(`Voice: ${eleven.key ? `ElevenLabs (${eleven.voiceName})` : "browser fallback - connect ElevenLabs in the app"}`);
  });
