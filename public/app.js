// STOIC talks through an ElevenLabs Agent: ElevenLabs listens, thinks and
// speaks. This page starts the conversation, shows captions and animates the orb.
const $ = (id) => document.getElementById(id);
const body = document.body;
const statusEl = $("status");
const captionEl = $("caption");
const logEl = $("log");
const drawer = $("drawer");

let conversation = null;
let active = false; // session running
let muted = false;
let state = "idle"; // idle | connecting | listening | thinking | speaking
let timerId = null;

// ---------- state + captions ----------

const LABELS = {
  idle: "Ready when you are",
  connecting: "Connecting",
  listening: "Listening",
  thinking: "Reflecting",
  speaking: "Speaking",
};

function setState(s, label) {
  state = s;
  body.dataset.state = s;
  statusEl.textContent = label ?? LABELS[s];
}

function showCaption(text, who = "mentor") {
  captionEl.className = who === "user" ? "caption user" : "caption";
  captionEl.textContent = text;
}

function showError(text) {
  captionEl.className = "caption error";
  captionEl.textContent = text;
}

function addLog(who, text) {
  logEl.querySelector(".empty")?.remove();
  const b = document.createElement("div");
  b.className = `bubble ${who}`;
  b.textContent = text;
  logEl.append(b);
  logEl.scrollTop = logEl.scrollHeight;
}

// ---------- live words ----------
// The agent only reports your words once you've finished speaking, so a second,
// listen-only stream to ElevenLabs Scribe writes them out live as you talk.
// When the agent's own transcript of your turn arrives, it replaces the live text.
let scribe = null;
let scribeOff = false; // after a hard failure, stop retrying for this conversation
let heard = ""; // words Scribe has finalised in the current turn
let liveBubble = null;

function showLive(text) {
  text = text.trim();
  if (!text) return;
  showCaption(text, "user");
  logEl.querySelector(".empty")?.remove();
  if (!liveBubble) {
    liveBubble = document.createElement("div");
    liveBubble.className = "bubble user live";
    logEl.append(liveBubble);
  }
  liveBubble.textContent = text;
  logEl.scrollTop = logEl.scrollHeight;
}

function clearLive() {
  liveBubble?.remove();
  liveBubble = null;
  heard = "";
}

async function startScribe() {
  if (scribe || scribeOff || muted || !active) return;
  const pending = {};
  scribe = pending;

  let token;
  try {
    const res = await fetch("/api/scribe-token");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    token = data.token;
  } catch (err) {
    return scribeFailed(err);
  }
  if (scribe !== pending) return; // stopped while waiting

  const { Scribe, RealtimeEvents, CommitStrategy } = window.ElevenLabsClient;
  const conn = Scribe.connect({
    token,
    modelId: "scribe_v3_live",
    commitStrategy: CommitStrategy.VAD,
    languageCode: "en",
    microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  scribe = conn;

  // Only while it's your turn: this keeps STOIC's own voice and late results out.
  conn.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (d) => {
    if (scribe === conn && state === "listening") showLive(`${heard} ${d.text || ""}`);
  });
  conn.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (d) => {
    if (scribe !== conn || state !== "listening") return;
    heard = `${heard} ${d.text || ""}`.trim();
    showLive(heard);
  });
  for (const ev of [
    RealtimeEvents.ERROR,
    RealtimeEvents.AUTH_ERROR,
    RealtimeEvents.QUOTA_EXCEEDED,
    RealtimeEvents.TRANSCRIBER_ERROR,
    RealtimeEvents.INPUT_ERROR,
    RealtimeEvents.UNACCEPTED_TERMS,
    RealtimeEvents.RATE_LIMITED,
  ]) {
    conn.on(ev, (err) => {
      if (scribe === conn) scribeFailed(err);
    });
  }
  conn.on(RealtimeEvents.CLOSE, () => {
    // The server closes idle streams: reconnect while the conversation goes on.
    if (scribe !== conn) return;
    scribe = null;
    setTimeout(startScribe, 1000);
  });
}

// Live words are a nice-to-have: the conversation carries on without them, and
// your words still appear once you finish speaking.
function scribeFailed(err) {
  console.warn("Live transcription unavailable:", err?.message || err?.error || err);
  scribeOff = true;
  stopScribe();
}

function stopScribe() {
  const conn = scribe;
  scribe = null;
  try {
    conn?.close?.();
  } catch {}
}

function startTimer() {
  const t0 = Date.now();
  const el = $("timer");
  clearInterval(timerId);
  timerId = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
}

// ---------- conversation ----------

async function start(openingText) {
  if (active) return;
  if (!config?.elevenlabs) return openSettings();

  active = true;
  muted = false;
  $("muteBtn").setAttribute("aria-pressed", "false");
  body.dataset.session = "on";
  setState("connecting");
  showCaption("");
  startTimer();

  try {
    const res = await fetch("/api/agent-token");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    conversation = await window.ElevenLabsClient.Conversation.startSession({
      conversationToken: data.token,
      connectionType: "webrtc",
      onModeChange: ({ mode }) => {
        if (!active) return;
        if (mode === "speaking") setState("speaking");
        else setState(muted ? "idle" : "listening", muted ? "Mic muted" : undefined);
      },
      onMessage: ({ message, role, source }) => {
        const fromUser = (role ?? source) === "user";
        // Replies carry voice cues like "[calm]" that shape the voice; keep them off screen.
        message = window.ElevenLabsClient.stripAudioTags(message || "").trim();
        if (!message) return;
        if (fromUser) clearLive();
        addLog(fromUser ? "user" : "mentor", message);
        showCaption(message, fromUser ? "user" : "mentor");
        // Between your words and STOIC's voice the agent is thinking.
        if (fromUser && state !== "speaking") setState("thinking");
      },
      onDisconnect: () => {
        if (active) end("Conversation ended");
      },
      onError: (message) => {
        console.error("Agent error:", message);
        showError(String(message || "Something went wrong with the conversation."));
      },
    });

    scribeOff = false;
    startScribe();
    drawer.classList.add("open");

    if (openingText) {
      addLog("user", openingText);
      conversation.sendUserMessage(openingText);
    }
  } catch (err) {
    const msg = String(err?.message || err || "");
    active = false;
    conversation = null;
    clearInterval(timerId);
    body.dataset.session = "off";
    setState("idle", "Couldn't start");
    showError(
      /permission|notallowed|denied/i.test(msg)
        ? "Microphone access is blocked. Allow it from the icon in the address bar, then try again."
        : msg || "Couldn't connect to STOIC.",
    );
  }
}

async function end(label = "Session ended") {
  active = false;
  stopScribe();
  clearLive();
  const c = conversation;
  conversation = null;
  try {
    await c?.endSession();
  } catch {}
  clearInterval(timerId);
  body.dataset.session = "off";
  setState("idle", label);
  captionEl.className = "caption";
  captionEl.innerHTML = "Stay grounded. Stay disciplined.<br /><em>Keep growing.</em>";
  $("textForm").classList.remove("show");
  $("keyboardBtn").setAttribute("aria-pressed", "false");
  $("start").lastChild.textContent = " Talk again";
}

// ---------- orb ----------
// A glossy sphere filled with slowly orbiting colour blobs that swell with the voice.

const canvas = $("orb");
const ctx = canvas.getContext("2d");
const BLOBS = [
  { color: [240, 178, 122], speed: 0.7, orbit: 0.32, size: 0.75, phase: 0 },
  { color: [224, 114, 143], speed: -0.5, orbit: 0.38, size: 0.7, phase: 2.1 },
  { color: [109, 75, 209], speed: 0.4, orbit: 0.42, size: 0.65, phase: 4.2 },
  { color: [255, 226, 190], speed: -0.9, orbit: 0.22, size: 0.45, phase: 1.3 },
];
let level = 0;
let t = 0;

function draw() {
  let target = 0;
  if (state === "speaking" && conversation) {
    target = Math.min(1, conversation.getOutputVolume() * 2.2);
  } else if (state === "listening" && conversation) {
    // Swell gently with your own voice while STOIC listens.
    target = 0.1 + Math.min(0.5, conversation.getInputVolume() * 1.5) + 0.04 * Math.sin(t * 4);
  } else if (state === "thinking" || state === "connecting") {
    target = 0.06 + 0.06 * Math.sin(t * 8);
  }
  level += (target - level) * 0.14;
  // Additive blending saturates to white, so blobs get fainter as they grow louder.
  const energy = (active ? 0.62 : 0.5) * (1 - level * 0.35);
  t += 0.008 + level * 0.03 + (state === "thinking" ? 0.02 : 0);

  const w = canvas.width;
  const c = w / 2;
  const r = w * 0.34 * (1 + level * 0.12);
  ctx.clearRect(0, 0, w, w);

  // outer glow
  const glow = ctx.createRadialGradient(c, c, r * 0.8, c, c, r * 1.45);
  glow.addColorStop(0, `rgba(240,160,130,${0.12 + level * 0.35})`);
  glow.addColorStop(1, "rgba(240,160,130,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, w);

  // sphere
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = "#16101c";
  ctx.fillRect(0, 0, w, w);

  ctx.globalCompositeOperation = "lighter";
  for (const b of BLOBS) {
    const a = t * b.speed + b.phase;
    const x = c + Math.cos(a) * r * b.orbit * (1 + level * 0.4);
    const y = c + Math.sin(a * 1.3) * r * b.orbit * (1 + level * 0.4);
    const br = r * b.size * (1 + level * 0.15);
    const g = ctx.createRadialGradient(x, y, 0, x, y, br);
    const [R, G, B] = b.color;
    g.addColorStop(0, `rgba(${R},${G},${B},${0.85 * energy})`);
    g.addColorStop(1, `rgba(${R},${G},${B},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, w);
  }
  ctx.globalCompositeOperation = "source-over";

  // depth: darker rim
  const rim = ctx.createRadialGradient(c, c, r * 0.55, c, c, r);
  rim.addColorStop(0, "rgba(0,0,0,0)");
  rim.addColorStop(1, "rgba(8,6,12,0.55)");
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, w, w);

  // glossy highlight
  const hl = ctx.createRadialGradient(c - r * 0.35, c - r * 0.45, 0, c - r * 0.35, c - r * 0.45, r * 0.6);
  hl.addColorStop(0, "rgba(255,255,255,0.35)");
  hl.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = hl;
  ctx.fillRect(0, 0, w, w);
  ctx.restore();

  // fine edge
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(255,255,255,${0.1 + level * 0.2})`;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  requestAnimationFrame(draw);
}
draw();

// ---------- wiring ----------

function showTextForm() {
  $("textForm").classList.add("show");
  $("keyboardBtn").setAttribute("aria-pressed", "true");
}

$("start").onclick = () => start();
$("end").onclick = () => end();

document.querySelectorAll(".suggest").forEach((btn) => {
  btn.onclick = () => start(btn.dataset.text);
});

$("muteBtn").onclick = () => {
  if (!conversation) return;
  muted = !muted;
  conversation.setMicMuted(muted);
  if (muted) {
    stopScribe();
    clearLive();
  } else {
    startScribe();
  }
  $("muteBtn").setAttribute("aria-pressed", String(muted));
  if (state !== "speaking") setState(muted ? "idle" : "listening", muted ? "Mic muted" : undefined);
};

$("keyboardBtn").onclick = () => {
  const show = !$("textForm").classList.contains("show");
  $("textForm").classList.toggle("show", show);
  $("keyboardBtn").setAttribute("aria-pressed", String(show));
  if (show) $("textInput").focus();
};

$("toggleLog").onclick = () => drawer.classList.toggle("open");
$("closeLog").onclick = () => drawer.classList.remove("open");

// Tap the orb to start. During a conversation, just speak to interrupt STOIC.
canvas.onclick = () => {
  if (!active) start();
};

$("textForm").onsubmit = (e) => {
  e.preventDefault();
  const text = $("textInput").value.trim();
  if (!text || !conversation) return;
  $("textInput").value = "";
  addLog("user", text);
  showCaption(text, "user");
  setState("thinking");
  conversation.sendUserMessage(text);
};

document.addEventListener("keydown", (e) => {
  if (document.activeElement.tagName === "INPUT") return;
  if (e.key === "t" && active) {
    showTextForm();
    $("textInput").focus();
    e.preventDefault();
  }
  if (e.key === "Escape") {
    drawer.classList.remove("open");
    closeSettings();
  }
});

// ---------- ElevenLabs settings ----------

const modal = $("settingsModal");
let config = null;
let voices = [];
let genderFilter = "female";
let previewAudio = null;

function applyConfig(cfg) {
  config = cfg;
  const connected = Boolean(cfg.elevenlabs);
  const chip = $("voiceChip");
  chip.classList.toggle("live", connected);
  chip.classList.toggle("needs", !connected);
  $("voiceName").textContent = connected ? `${cfg.voiceName} · ElevenLabs` : "Connect ElevenLabs";
  $("connectForm").hidden = connected;
  $("connectedView").hidden = !connected;
  $("keyHint").textContent = cfg.keyHint ? `…${cfg.keyHint}` : "····";
}

async function loadConfig() {
  try {
    applyConfig(await (await fetch("/api/config")).json());
  } catch {
    applyConfig({ elevenlabs: false });
  }
}

async function postSettings(payload) {
  const res = await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function openSettings() {
  modal.hidden = false;
  if (config?.elevenlabs) loadVoices();
  else setTimeout(() => $("keyInput").focus(), 50);
}

function closeSettings() {
  modal.hidden = true;
  previewAudio?.pause();
}

async function loadVoices() {
  if (voices.length) return renderVoices();
  $("voiceList").innerHTML = '<p class="hint">Loading voices...</p>';
  try {
    const res = await fetch("/api/voices");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    voices = data.voices;
    renderVoices();
  } catch (err) {
    $("voiceList").innerHTML = "";
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = err.message || "Couldn't load voices.";
    $("voiceList").append(p);
  }
}

function renderVoices() {
  const q = $("voiceSearch").value.trim().toLowerCase();
  const list = $("voiceList");
  list.innerHTML = "";
  const shown = voices.filter(
    (v) =>
      (!genderFilter || v.gender.toLowerCase() === genderFilter) &&
      (!q || `${v.name} ${v.accent} ${v.description}`.toLowerCase().includes(q)),
  );
  if (!shown.length) {
    list.innerHTML = '<p class="hint">No voices match.</p>';
    return;
  }
  for (const v of shown) {
    const row = document.createElement("div");
    row.className = "voice" + (v.id === config.voiceId ? " selected" : "");
    row.style.setProperty("--hue", `${[...v.id].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 360}deg`);
    row.innerHTML = `
      <span class="avatar"></span>
      <div class="info"><div class="name"></div><div class="tags"></div></div>
      <span class="check">${v.id === config.voiceId ? "Selected" : ""}</span>
      <button class="play" aria-label="Preview voice"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></button>`;
    row.querySelector(".name").textContent = v.name;
    row.querySelector(".tags").textContent = [v.gender, v.accent, v.description].filter(Boolean).join(" · ");
    const play = row.querySelector(".play");
    if (!v.preview) play.hidden = true;
    play.onclick = (e) => {
      e.stopPropagation();
      previewAudio?.pause();
      previewAudio = new Audio(v.preview);
      previewAudio.play();
    };
    row.onclick = async () => {
      try {
        applyConfig(await postSettings({ voiceId: v.id, voiceName: v.name }));
        renderVoices();
      } catch (err) {
        alert(err.message);
      }
    };
    list.append(row);
  }
}

$("voiceChip").onclick = openSettings;
$("settingsBtn").onclick = openSettings;
$("closeSettings").onclick = closeSettings;
modal.onclick = (e) => {
  if (e.target === modal) closeSettings();
};

$("connectForm").onsubmit = async (e) => {
  e.preventDefault();
  const key = $("keyInput").value.trim();
  if (!key) return;
  const btn = $("connectBtn");
  const errEl = $("connectError");
  btn.disabled = true;
  btn.textContent = "Checking...";
  errEl.hidden = true;
  try {
    const data = await postSettings({ elevenlabsKey: key });
    $("keyInput").value = "";
    voices = data.voices || [];
    applyConfig(data);
    renderVoices();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = "Connect";
  }
};

$("disconnectBtn").onclick = async () => {
  if (!confirm("Disconnect ElevenLabs? The key will be removed from this computer.")) return;
  voices = [];
  applyConfig(await postSettings({ disconnect: true }));
};

$("voiceSearch").oninput = renderVoices;
document.querySelectorAll(".seg button").forEach((b) => {
  b.onclick = () => {
    genderFilter = b.dataset.gender;
    document.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    renderVoices();
  };
});

loadConfig();
