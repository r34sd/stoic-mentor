const GREETING =
  "Listen. Life won't always go your way. People will judge you. Things will fall apart. But none of that has to define you. I'm STOIC. Tell me... what's weighing on your mind today?";

const $ = (id) => document.getElementById(id);
const body = document.body;
const statusEl = $("status");
const captionEl = $("caption");
const logEl = $("log");
const drawer = $("drawer");

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

let useEleven = false;
let active = false; // session running
let muted = false;
let state = "idle"; // idle | listening | thinking | speaking
let history = [];
let recognition = null;
let audioCtx = null;
let analyser = null;
let currentAudio = null;
let speakToken = 0; // bumps on interrupt so stale playback stops
let timerId = null;

// ---------- state + captions ----------

const LABELS = { idle: "Ready when you are", listening: "Listening", thinking: "Reflecting", speaking: "Speaking" };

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

function startTimer() {
  const t0 = Date.now();
  const el = $("timer");
  clearInterval(timerId);
  timerId = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
}

// ---------- listening ----------

function listen() {
  if (!active) return;
  if (muted) {
    setState("idle", "Mic muted");
    return;
  }
  if (useEleven && window.ElevenLabsClient && !scribeFailed) {
    listenWithScribe();
    return;
  }
  if (!recognition) {
    setState("idle", "Type your reply");
    showTextForm();
    return;
  }
  setState("listening");
  showCaption("", "user");
  try {
    recognition.start();
  } catch {
    // Already started.
  }
}

function setupRecognition() {
  if (!SpeechRecognition) return null;
  const r = new SpeechRecognition();
  r.lang = "en-US";
  r.interimResults = true;
  r.continuous = false;
  let finalText = "";

  r.onresult = (e) => {
    let interim = "";
    finalText = "";
    for (const res of e.results) {
      if (res.isFinal) finalText += res[0].transcript;
      else interim += res[0].transcript;
    }
    showCaption(finalText + interim, "user");
  };
  r.onend = () => {
    const text = finalText.trim();
    finalText = "";
    if (!active || state !== "listening") return;
    if (text) respond(text);
    else listen(); // silence - keep listening
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      recognition = null;
      setState("idle", "Mic blocked — type instead");
      showTextForm();
    }
  };
  return r;
}

// ElevenLabs Scribe: streams the mic to ElevenLabs and shows words live as you
// speak. A fresh connection is opened for each turn (tokens are single-use),
// and it closes before the mentor talks so the mic never hears the mentor.
let scribe = null;
let scribeFailed = false; // after a hard failure, fall back to the browser's recognition

async function listenWithScribe() {
  stopScribe();
  setState("listening", "Connecting mic");
  showCaption("", "user");

  let token;
  try {
    const res = await fetch("/api/scribe-token");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    token = data.token;
  } catch (err) {
    return scribeUnavailable(err.message);
  }
  if (!active || state !== "listening" || muted) return;

  const { Scribe, RealtimeEvents } = window.ElevenLabsClient;
  const conn = Scribe.connect({
    token,
    modelId: "scribe_v3_live",
    // Commit when the model predicts you've finished your thought, not at the first pause.
    commitStrategy: "turn_prediction",
    noVerbatim: true,
    microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  scribe = conn;

  conn.on(RealtimeEvents.SESSION_STARTED, () => {
    if (scribe === conn) setState("listening");
  });
  conn.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (data) => {
    if (scribe === conn && data.text) showCaption(data.text, "user");
  });
  conn.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (data) => {
    const text = (data.text || "").trim();
    if (scribe !== conn || !text) return;
    stopScribe();
    respond(text);
  });
  const fail = (err) => {
    if (scribe !== conn) return;
    stopScribe();
    const msg = String(err?.message || err?.error || err || "");
    if (/permission|notallowed|denied/i.test(msg)) {
      setState("idle", "Mic blocked");
      showError("Microphone access is blocked. Allow it from the icon in the address bar, or type instead.");
      showTextForm();
      return;
    }
    scribeUnavailable(msg);
  };
  for (const ev of [
    RealtimeEvents.ERROR,
    RealtimeEvents.AUTH_ERROR,
    RealtimeEvents.QUOTA_EXCEEDED,
    RealtimeEvents.TRANSCRIBER_ERROR,
    RealtimeEvents.INPUT_ERROR,
    RealtimeEvents.UNACCEPTED_TERMS,
    RealtimeEvents.RATE_LIMITED,
  ]) {
    conn.on(ev, fail);
  }
  conn.on(RealtimeEvents.CLOSE, () => {
    // The server closed an idle turn: open a new one and keep listening.
    if (scribe !== conn) return;
    scribe = null;
    if (active && state === "listening") listen();
  });
}

function scribeUnavailable(reason) {
  console.warn("ElevenLabs transcription unavailable:", reason);
  scribeFailed = true;
  if (recognition) {
    listen();
  } else {
    setState("idle", "Type your reply");
    showTextForm();
  }
}

function stopScribe() {
  const conn = scribe;
  scribe = null;
  try {
    conn?.close();
  } catch {}
}

function stopListening() {
  stopScribe();
  try {
    recognition?.abort();
  } catch {}
}

// ---------- talking to the mentor ----------

async function respond(userText) {
  addLog("user", userText);
  history.push({ role: "user", content: userText });
  setState("thinking");

  const token = ++speakToken;
  const speaker = createSpeaker(token);
  let full = "";

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      full += chunk;
      if (!full.startsWith("\u0000")) speaker.push(chunk);
    }
  } catch {
    full = "\u0000Lost the connection to the app. Is it still running?";
  }

  // The server marks problems (no credit, bad key...) with a leading NUL.
  if (full.startsWith("\u0000")) {
    history.pop(); // let the same message be sent again after fixing it
    addLog("mentor", "⚠ " + full.slice(1));
    setState("idle", "Couldn't reply");
    showError(full.slice(1));
    return;
  }

  history.push({ role: "assistant", content: full.trim() });
  addLog("mentor", full.trim());
  await speaker.finish();

  if (token === speakToken && active) listen();
}

// Splits streamed text into sentence-sized pieces, starts synthesizing each
// as soon as it is complete, and plays them back in order.
function createSpeaker(token) {
  let buffer = "";
  let spoken = "";
  let chain = Promise.resolve();

  function enqueue(text) {
    text = text.trim();
    if (!text) return;
    const prepared = prepare(text);
    chain = chain.then(async () => {
      if (token !== speakToken) return;
      const play = await prepared;
      if (token !== speakToken) return;
      setState("speaking");
      spoken += (spoken ? " " : "") + text;
      showCaption(spoken);
      await play();
    });
  }

  return {
    push(chunk) {
      buffer += chunk;
      // Cut after sentence endings, but keep pieces long enough to sound natural.
      const re = /[.!?…]+["')\]]?\s+/g;
      let m;
      let cut = -1;
      while ((m = re.exec(buffer))) {
        if (m.index + m[0].length >= 60) {
          cut = m.index + m[0].length;
          break;
        }
      }
      if (cut > 0) {
        enqueue(buffer.slice(0, cut));
        buffer = buffer.slice(cut);
      }
    },
    async finish() {
      enqueue(buffer);
      buffer = "";
      await chain;
    },
  };
}

// Returns a promise for a function that plays the text and resolves when done.
async function prepare(text) {
  if (useEleven) {
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error("tts " + res.status);
      const url = URL.createObjectURL(await res.blob());
      return () => playAudio(url);
    } catch (err) {
      console.warn("ElevenLabs failed, using browser voice", err);
    }
  }
  return () => browserSpeak(text);
}

function playAudio(url) {
  return new Promise((resolve) => {
    const audio = new Audio(url);
    currentAudio = audio;
    if (audioCtx) {
      const src = audioCtx.createMediaElementSource(audio);
      src.connect(analyser);
    }
    const done = () => {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) currentAudio = null;
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    audio.onpause = done;
    audio.play().catch(done);
  });
}

let fakeLevel = 0;
function pickBrowserVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  const prefer = ["Aria", "Jenny", "Sonia", "Libby", "Zira", "Samantha", "Female"];
  for (const name of prefer) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return voices[0];
}

function browserSpeak(text) {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text.replace(/\.\.\./g, ", "));
    u.voice = pickBrowserVoice();
    u.rate = 0.82;
    u.pitch = 0.9;
    u.onboundary = () => (fakeLevel = 0.9);
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.speak(u);
  });
}

function interrupt() {
  speakToken++;
  if (currentAudio) currentAudio.pause();
  speechSynthesis.cancel();
}

// ---------- orb ----------
// A glossy sphere filled with slowly orbiting colour blobs that swell with the voice.

const canvas = $("orb");
const ctx = canvas.getContext("2d");
const levels = new Uint8Array(256);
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
  if (state === "speaking") {
    if (analyser && currentAudio) {
      analyser.getByteFrequencyData(levels);
      let sum = 0;
      for (let i = 0; i < 64; i++) sum += levels[i];
      target = Math.min(1, sum / 64 / 140);
    } else {
      fakeLevel *= 0.93;
      target = fakeLevel * 0.7 + 0.15 * (1 + Math.sin(t * 9)) / 2;
    }
  } else if (state === "listening") {
    target = 0.1 + 0.05 * Math.sin(t * 4);
  } else if (state === "thinking") {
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

async function start(openingText) {
  if (active) return;
  // The mentor can't reply without an Anthropic key, so ask for one first.
  if (config && !config.anthropic) return openSettings();
  active = true;
  muted = false;
  $("muteBtn").setAttribute("aria-pressed", "false");
  body.dataset.session = "on";
  startTimer();

  if (!audioCtx) {
    audioCtx = new AudioContext();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.connect(audioCtx.destination);
  }

  recognition = setupRecognition();
  scribeFailed = false;
  if (!recognition && !useEleven) showTextForm();

  // Starting from a suggestion goes straight to the mentor's answer.
  if (openingText) {
    history = [];
    respond(openingText);
    return;
  }

  history = [
    { role: "user", content: "(I just opened the session.)" },
    { role: "assistant", content: GREETING },
  ];
  addLog("mentor", GREETING);

  const token = ++speakToken;
  const speaker = createSpeaker(token);
  setState("thinking");
  speaker.push(GREETING);
  await speaker.finish();
  if (token === speakToken) listen();
}

function end() {
  active = false;
  interrupt();
  stopListening();
  clearInterval(timerId);
  body.dataset.session = "off";
  setState("idle", "Session ended");
  captionEl.className = "caption";
  captionEl.innerHTML = "Stay grounded. Stay disciplined.<br /><em>Keep growing.</em>";
  $("textForm").classList.remove("show");
  $("keyboardBtn").setAttribute("aria-pressed", "false");
  $("start").lastChild.textContent = " Talk again";
}

$("start").onclick = () => start();
$("end").onclick = end;

document.querySelectorAll(".suggest").forEach((btn) => {
  btn.onclick = () => start(btn.dataset.text);
});

$("muteBtn").onclick = () => {
  muted = !muted;
  $("muteBtn").setAttribute("aria-pressed", String(muted));
  if (muted) {
    stopListening();
    if (state === "listening") setState("idle", "Mic muted");
  } else if (state !== "speaking" && state !== "thinking") {
    listen();
  }
};

$("keyboardBtn").onclick = () => {
  const show = !$("textForm").classList.contains("show");
  $("textForm").classList.toggle("show", show);
  $("keyboardBtn").setAttribute("aria-pressed", String(show));
  if (show) $("textInput").focus();
};

$("toggleLog").onclick = () => drawer.classList.toggle("open");
$("closeLog").onclick = () => drawer.classList.remove("open");

// Tap the orb: start, interrupt the mentor, or start talking.
canvas.onclick = () => {
  if (!active) return start();
  if (state === "speaking" || state === "thinking") {
    interrupt();
    listen();
  } else if (state === "idle") {
    listen();
  }
};

$("textForm").onsubmit = (e) => {
  e.preventDefault();
  const text = $("textInput").value.trim();
  if (!text || !active) return;
  $("textInput").value = "";
  interrupt();
  stopListening();
  showCaption(text, "user");
  respond(text);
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
  useEleven = cfg.elevenlabs;
  const chip = $("voiceChip");
  chip.classList.toggle("live", useEleven);
  chip.classList.toggle("needs", !useEleven);
  $("voiceName").textContent = useEleven ? `${cfg.voiceName} · ElevenLabs` : "Connect ElevenLabs";
  $("anthropicForm").hidden = Boolean(cfg.anthropic);
  $("anthropicConnected").hidden = !cfg.anthropic;
  $("anthropicHint").textContent = cfg.anthropicHint ? `…${cfg.anthropicHint}` : "····";
  $("settingsBtn").classList.toggle("needs", !cfg.anthropic);
  $("connectForm").hidden = useEleven;
  $("connectedView").hidden = !useEleven;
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
  if (useEleven) loadVoices();
  const firstEmpty = !config?.anthropic ? "anthropicInput" : !useEleven ? "keyInput" : null;
  if (firstEmpty) setTimeout(() => $(firstEmpty).focus(), 50);
}

// Shared submit handling for the two "paste a key" forms.
async function submitKey({ input, button, error, field, onDone }) {
  const key = $(input).value.trim();
  if (!key) return;
  const btn = $(button);
  const errEl = $(error);
  btn.disabled = true;
  btn.textContent = "Checking...";
  errEl.hidden = true;
  try {
    const data = await postSettings({ [field]: key });
    $(input).value = "";
    applyConfig(data);
    onDone?.(data);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = "Connect";
  }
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

$("anthropicForm").onsubmit = (e) => {
  e.preventDefault();
  submitKey({ input: "anthropicInput", button: "anthropicBtn", error: "anthropicError", field: "anthropicKey" });
};

$("anthropicDisconnect").onclick = async () => {
  if (!confirm("Disconnect Anthropic? The key will be removed from this computer.")) return;
  applyConfig(await postSettings({ disconnectAnthropic: true }));
};

$("connectForm").onsubmit = (e) => {
  e.preventDefault();
  submitKey({
    input: "keyInput",
    button: "connectBtn",
    error: "connectError",
    field: "elevenlabsKey",
    onDone: (data) => {
      voices = data.voices || [];
      renderVoices();
    },
  });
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
speechSynthesis.getVoices();
