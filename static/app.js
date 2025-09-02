// app.js — Cliente Web para Realtime v1 (audio pcm16 24k + texto)

let ws = null;
let audioCtx = null;
let mediaStream = null;
let processor = null;
let source = null;
let isRecording = false;

// Buffers de salida de audio recibidos (PCM16 base64) → se reproducen al final (audio.done)
const rxAudioChunks = [];
let rxTextBuffer = "";

// UI
const q = (sel) => document.querySelector(sel);
const btnConnect = q("#btnConnect");
const btnDisconnect = q("#btnDisconnect");
const btnRec = q("#btnRec");
const btnStop = q("#btnStop");
const btnCommit = q("#btnCommit");
const btnInterrupt = q("#btnInterrupt");
const btnSend = q("#btnSend");
const inpToken = q("#token");
const inpPrompt = q("#prompt");
const logEl = q("#log");
const textOut = q("#textOut");
const player = q("#player");
const vu = q("#vu");
const statusEl = q("#status");

// ——— Utils ———
function log(...args) {
  const line = args.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ");
  logEl.textContent = `${line}\n` + logEl.textContent;
}
function setStatus(s) { statusEl.textContent = s; }

function floatTo16BitPCM(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF; // little-endian
  }
  return out;
}

function int16ToBase64(int16) {
  // chunked to avoid call stack / memory issues
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < int16.length; i += CHUNK) {
    const sub = int16.subarray(i, i + CHUNK);
    const bytes = new Uint8Array(sub.buffer, sub.byteOffset, sub.byteLength);
    binary += String.fromCharCode.apply(null, bytes);
  }
  return btoa(binary);
}

function base64ToInt16(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

function downsampleTo24k(input, fromRate) {
  const toRate = 24000;
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const n = Math.floor(input.length / ratio);
  const out = new Float32Array(n);

  // Filtro muy simple (ventana) para atenuar aliasing
  const win = Math.max(1, Math.floor(ratio));
  let acc = 0, cnt = 0, j = 0;
  for (let i = 0; i < input.length; i++) {
    acc += input[i];
    cnt++;
    if (cnt === win) {
      out[j++] = acc / cnt;
      acc = 0; cnt = 0;
    }
  }
  return out.subarray(0, j);
}

// ——— Audio ———
async function startRecording() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)({sampleRate: 48000});
  mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
  source = audioCtx.createMediaStreamSource(mediaStream);

  // ScriptProcessorNode (deprecated, pero ampliamente soportado)
  processor = audioCtx.createScriptProcessor(4096, 1, 1);
  source.connect(processor);
  processor.connect(audioCtx.destination);

  isRecording = true;
  btnRec.disabled = true;
  btnStop.disabled = false;
  btnCommit.disabled = false;
  btnInterrupt.disabled = false;

  processor.onaudioprocess = (e) => {
    if (!isRecording || !ws || ws.readyState !== WebSocket.OPEN) return;
    const inBuf = e.inputBuffer.getChannelData(0);
    const ds = downsampleTo24k(inBuf, audioCtx.sampleRate);
    // VU
    let peak = 0;
    for (let i = 0; i < ds.length; i++) peak = Math.max(peak, Math.abs(ds[i]));
    vu.value = peak;

    const pcm16 = floatTo16BitPCM(ds);
    const b64 = int16ToBase64(pcm16);
    ws.send(JSON.stringify({ type: "audio", data: b64 }));
  };
}

function stopRecording() {
  isRecording = false;
  btnRec.disabled = false;
  btnStop.disabled = true;
  if (processor) { processor.disconnect(); processor.onaudioprocess = null; processor = null; }
  if (source) { source.disconnect(); source = null; }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
}

function commitAudio() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "commit" }));
    log("commit → response.create");
  }
}

function interruptResponse() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: "interrupt" }));
    log("interrupt → response.cancel");
  }
}

async function playPcm16Stream(chunks, sampleRate = 24000) {
  if (!chunks.length) return;
  // Concat Int16
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const all = new Int16Array(totalLen);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }

  // Int16 → Float32
  const f32 = new Float32Array(all.length);
  for (let i = 0; i < all.length; i++) {
    const s = all[i] / 0x8000;
    f32[i] = Math.max(-1, Math.min(1, s));
  }

  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)({sampleRate});
  const buf = audioCtx.createBuffer(1, f32.length, sampleRate);
  buf.copyToChannel(f32, 0, 0);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);
  src.start();
  // Export a blob for <audio> tag as referencia (opcional)
  const wav = pcm16ToWav(all, sampleRate);
  const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
  player.src = url;
}

function pcm16ToWav(int16, sampleRate) {
  // WAV PCM16 mono
  const blockAlign = 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = int16.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  let p = 0;
  function wstr(s) { for (let i = 0; i < s.length; i++) view.setUint8(p++, s.charCodeAt(i)); }
  function w16(v) { view.setUint16(p, v, true); p += 2; }
  function w32(v) { view.setUint32(p, v, true); p += 4; }

  wstr("RIFF"); w32(36 + dataSize); wstr("WAVE");
  wstr("fmt "); w32(16); w16(1); w16(1); w32(sampleRate); w32(byteRate); w16(blockAlign); w16(16);
  wstr("data"); w32(dataSize);
  const bytes = new Uint8Array(buffer, 44);
  for (let i = 0; i < int16.length; i++) {
    bytes[i*2] = int16[i] & 0xFF;
    bytes[i*2+1] = (int16[i] >> 8) & 0xFF;
  }
  return buffer;
}

// ——— Texto ———
function sendText() {
  const t = inpPrompt.value.trim();
  if (!t || !ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: "text", text: t }));
  inpPrompt.value = "";
}

// ——— WS ———
function connectWs() {
  const token = (inpToken.value || "").trim();
  if (!token) { alert("Ingresa token"); return; }
  const wsUrl = `${location.origin.replace("http", "ws")}/ws?token=${encodeURIComponent(token)}`;
  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    setStatus("conectado");
    btnConnect.disabled = true;
    btnDisconnect.disabled = false;
    btnRec.disabled = false;
    btnSend.disabled = false;
    log("WS abierto");
    rxAudioChunks.length = 0;
    rxTextBuffer = "";
    textOut.textContent = "";
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      const t = msg.type || "";
      // Texto (acepta tanto *.output_text.* como *.text.*)
      if (t.endsWith(".output_text.delta") || t.endsWith(".text.delta")) {
        rxTextBuffer += (msg.delta || msg.text || "");
        textOut.textContent = rxTextBuffer;
      } else if (t.endsWith(".output_text.done") || t.endsWith(".text.done")) {
        // no-op; ya está en rxTextBuffer
      }
      // Audio (acepta *.output_audio.delta/done)
      else if (t.endsWith(".output_audio.delta") || t.endsWith(".audio.delta")) {
        const b64 = msg.delta || msg.audio || "";
        if (b64) rxAudioChunks.push(base64ToInt16(b64));
      } else if (t.endsWith(".output_audio.done") || t.endsWith(".audio.done")) {
        // Reproducir y limpiar
        const chunks = rxAudioChunks.splice(0, rxAudioChunks.length);
        playPcm16Stream(chunks, 24000);
      }
      // Errores proxy
      else if (t === "proxy.error") {
        log("proxy.error:", msg.error);
      }
      // Compleción de respuesta
      else if (t.endsWith(".completed") || t === "response.completed") {
        log("response.completed");
      }
      // Log otros eventos
      else {
        // Comenta la siguiente línea si no quieres spam de eventos
        log("evt:", t);
      }
    } catch (e) {
      log("onmessage parse error:", e);
    }
  };

  ws.onclose = () => {
    setStatus("desconectado");
    btnConnect.disabled = false;
    btnDisconnect.disabled = true;
    btnRec.disabled = true;
    btnStop.disabled = true;
    btnCommit.disabled = true;
    btnSend.disabled = true;
    btnInterrupt.disabled = true;
    stopRecording();
    log("WS cerrado");
  };

  ws.onerror = (e) => {
    log("WS error", e);
  };
}

function disconnectWs() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.close(1000, "bye");
  }
}

// ——— Bindings ———
btnConnect.onclick = connectWs;
btnDisconnect.onclick = disconnectWs;
btnRec.onclick = startRecording;
btnStop.onclick = stopRecording;
btnCommit.onclick = commitAudio;
btnInterrupt.onclick = interruptResponse;
btnSend.onclick = sendText;

inpPrompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); sendText(); }
});
