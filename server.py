# server.py — Realtime proxy (FastAPI + websockets) [extra_headers fix]
from __future__ import annotations
import os, json, asyncio, logging, base64, time, sys
from collections import deque
from typing import Any, Optional
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.websockets import WebSocketState
import websockets  # asyncio client

# ——— Logging ———
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("realtime-proxy")

# ——— Config ———
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
REALTIME_MODEL = os.getenv("REALTIME_MODEL", "gpt-4o-realtime-preview-2024-12-17")
REALTIME_VOICE = os.getenv("REALTIME_VOICE", "alloy")
CLIENT_TOKEN = os.getenv("CLIENT_TOKEN", "devtoken")

ALLOWED_ORIGINS = {
    o.strip()
    for o in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:8000,http://127.0.0.1:8000"
    ).split(",")
    if o.strip()
}

if not OPENAI_API_KEY:
    log.warning("OPENAI_API_KEY no está definido. El backend no podrá conectar con OpenAI.")

# Límites defensivos
MAX_BROWSER_BYTES = 128 * 1024      # por mensaje desde el navegador
MAX_OPENAI_BYTES = 512 * 1024       # por mensaje desde OpenAI
MAX_AUDIO_CHUNKS_PER_SEC = 30       # chunks de audio/seg permitidos
AUDIO_WINDOW_SEC = 1.0
PING_INTERVAL = 20
PING_TIMEOUT = 20

# ——— Helpers JSON ———
def json_dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))

def get_env_origin(headers: dict[str, str]) -> str:
    # Headers pueden llegar con distinto casing
    return headers.get("origin") or headers.get("Origin") or ""

def get_auth_token(ws: WebSocket) -> Optional[str]:
    # En navegador, los WS no pueden enviar headers arbitrarios → query param
    return ws.query_params.get("token")

# ——— FastAPI app ———
app = FastAPI()
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# Log de versiones en import
log.info(f"websockets={getattr(websockets, '__version__', 'unknown')} python={sys.version.split()[0]}")

@app.get("/")
async def index() -> HTMLResponse:
    return HTMLResponse((STATIC_DIR / "index.html").read_text(encoding="utf-8"))

@app.get("/health")
async def health():
    ok = bool(OPENAI_API_KEY)
    return JSONResponse({"ok": ok, "model": REALTIME_MODEL, "voice": REALTIME_VOICE})

# ——— WS Bridge ———
@app.websocket("/ws")
async def ws_proxy(ws: WebSocket):
    # 1) Verificación previa a accept
    origin = get_env_origin(dict(ws.headers))
    if ALLOWED_ORIGINS and origin not in ALLOWED_ORIGINS:
        await ws.close(code=1008)
        log.warning(f"WS rechazado por Origin no permitido: {origin}")
        return

    token = get_auth_token(ws)
    if not token or token != CLIENT_TOKEN:
        await ws.close(code=1008)
        log.warning("WS rechazado por token inválido o ausente.")
        return

    await ws.accept()
    log.info("WS navegador aceptado.")

    # 2) Conexión a OpenAI Realtime
    url = f"wss://api.openai.com/v1/realtime?model={REALTIME_MODEL}"
    headers = {
        "Authorization": f"Bearer {OPENAI_API_KEY}",
        "OpenAI-Beta": "realtime=v1",
    }

    try:
        async with websockets.connect(
            url,
            extra_headers=headers,            # ✅ corrección para websockets 12.x
            subprotocols=["realtime"],
            ping_interval=PING_INTERVAL,
            ping_timeout=PING_TIMEOUT,
            max_size=MAX_OPENAI_BYTES
        ) as rt:
            log.info("Conexión Realtime abierta.")

            # Iniciar sesión: modalidades y formatos de audio
            session_update = {
                "type": "session.update",
                "session": {
                    "modalities": ["text", "audio"],
                    "voice": REALTIME_VOICE,
                    "input_audio_format": {"type": "pcm16", "sample_rate_hz": 24000},
                    "output_audio_format": {"type": "pcm16", "sample_rate_hz": 24000},
                },
            }
            await rt.send(json_dumps(session_update))

            # Estado local
            audio_window = deque()  # timestamps de chunks enviados desde browser
            closing = asyncio.Event()

            async def from_browser():
                nonlocal audio_window
                try:
                    while ws.application_state == WebSocketState.CONNECTED and not closing.is_set():
                        msg = await ws.receive_text()
                        if not msg:
                            continue
                        if len(msg.encode("utf-8")) > MAX_BROWSER_BYTES:
                            await ws.send_text(json_dumps({"type": "proxy.error", "error": "browser_msg_too_large"}))
                            await ws.close(code=1011)
                            return

                        try:
                            data = json.loads(msg)
                        except Exception:
                            await ws.send_text(json_dumps({"type": "proxy.error", "error": "invalid_json"}))
                            continue

                        mtype = data.get("type")
                        if mtype == "audio":
                            # Rate-limit por segundo
                            now = time.time()
                            audio_window.append(now)
                            while audio_window and now - audio_window[0] > AUDIO_WINDOW_SEC:
                                audio_window.popleft()
                            if len(audio_window) > MAX_AUDIO_CHUNKS_PER_SEC:
                                await ws.send_text(json_dumps({"type": "proxy.error", "error": "audio_rate_limit"}))
                                await ws.close(code=1011)
                                return

                            b64 = data.get("data")
                            if not isinstance(b64, str):
                                continue
                            payload = {"type": "input_audio_buffer.append", "audio": b64}
                            await rt.send(json_dumps(payload))

                        elif mtype == "commit":
                            await rt.send(json_dumps({"type": "input_audio_buffer.commit"}))
                            # Crear respuesta con modalidades ya definidas en session.update
                            await rt.send(json_dumps({"type": "response.create"}))

                        elif mtype == "text":
                            text = data.get("text", "")
                            if not isinstance(text, str) or not text.strip():
                                continue
                            await rt.send(json_dumps({
                                "type": "conversation.item.create",
                                "item": {
                                    "type": "message",
                                    "role": "user",
                                    "content": [{"type": "input_text", "text": text}]
                                }
                            }))
                            await rt.send(json_dumps({"type": "response.create"}))

                        elif mtype == "config":
                            # Reenvía patch de sesión (p. ej., cambiar voice)
                            patch = data.get("session") or data.get("patch") or {}
                            await rt.send(json_dumps({"type": "session.update", "session": patch}))

                        elif mtype == "interrupt":
                            # Cancelar respuesta en curso
                            await rt.send(json_dumps({"type": "response.cancel"}))

                        else:
                            # Pasa mensajes “crudos” si el usuario los manda así
                            await rt.send(msg)

                except WebSocketDisconnect:
                    log.info("WS navegador desconectado.")
                except Exception as e:
                    log.exception(f"Error leyendo del navegador: {e}")
                finally:
                    closing.set()

            async def from_openai():
                try:
                    async for event in rt:
                        # event ya es str (JSON). Pasamos directo al browser.
                        if isinstance(event, (bytes, bytearray)):
                            # No esperamos binario; cerramos por seguridad.
                            await ws.send_text(json_dumps({"type": "proxy.error", "error": "binary_from_openai"}))
                            await ws.close(code=1011)
                            return
                        await ws.send_text(event)
                except Exception as e:
                    log.exception(f"Error desde OpenAI: {e}")
                finally:
                    closing.set()

            t1 = asyncio.create_task(from_browser())
            t2 = asyncio.create_task(from_openai())
            await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_EXCEPTION)
            closing.set()
            for t in (t1, t2):
                if not t.done():
                    t.cancel()

    except Exception as e:
        log.exception(f"No se pudo conectar con Realtime: {e}")
        try:
            await ws.send_text(json_dumps({"type": "proxy.error", "error": "upstream_connect_failed"}))
        except Exception:
            pass
        if ws.application_state == WebSocketState.CONNECTED:
            await ws.close(code=1011)
    finally:
        log.info("WS proxy cerrado.")
