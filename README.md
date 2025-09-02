# Realtime Voice/Text Proxy — FastAPI + WebSocket

Este proyecto es un **proxy Realtime** que puentea un navegador (micrófono + texto) con la **API Realtime** de OpenAI a través de **FastAPI** y **websockets**. Permite:
- Enviar **audio PCM16 (24 kHz)** capturado desde el navegador hacia OpenAI.
- Recibir **audio de respuesta** y **texto** en tiempo real y reproducirlo/mostrarlo en el navegador.
- Controlar la sesión (iniciar/detener, enviar texto, interrumpir, confirmar).

---

## 0) Requisitos

- **Python 3.11 o 3.12** (recomendado).
- **pip** actualizado.
- **Navegador moderno** (Chrome/Edge/Brave) — en **localhost** el acceso al micrófono está permitido por el navegador.
- Una **API key válida** de OpenAI con acceso a **Realtime v1**.
- Conexión a Internet desde el servidor que ejecuta `uvicorn`.

> **Importante**: EL proyecto incluye un directorio `.venv/` dentro del proyecto. **No lo utilices**. Crea tu entorno virtual limpio siguiendo los pasos de abajo. Evita también commitear `.venv/` al repositorio.

---

## 1) Estructura del proyecto

```
gpt_realtime/
├─ server.py                  # FastAPI + WebSocket bridge
├─ requirements.txt           # Dependencias (fastapi, uvicorn, websockets, python-dotenv)
├─ static/
│  ├─ index.html              # UI web (demo)
│  ├─ app.js                  # Cliente WebSocket + audio
│  └─ styles.css
└─ (NO usar) .venv/           # Entorno virtual incluido en el proyecto (ignorar/eliminar)
```

Rutas de la app:
- `GET /` → sirve `static/index.html`.
- `GET /health` → chequeo básico (`{"ok": true/false, "model": "...", "voice": "..."}`).
- `WS /ws?token=...` → proxy WebSocket hacia OpenAI Realtime.

Variables de entorno usadas por `server.py`:
- `OPENAI_API_KEY` (**obligatoria**).
- `REALTIME_MODEL` (opcional, por defecto `gpt-4o-realtime-preview-2024-12-17`).
- `REALTIME_VOICE` (opcional, por defecto `alloy`).
- `CLIENT_TOKEN` (opcional, por defecto `devtoken`; debe coincidir con el **Token** que escribes en la página).
- `ALLOWED_ORIGINS` (opcional, lista separada por comas; por defecto `http://localhost:8000,http://127.0.0.1:8000`).

---

## 2) Instalación (Local)

> Ejecuta los comandos **dentro de la carpeta del proyecto** `gpt_realtime/`.

### Windows (PowerShell)

```powershell
# 1) Crear y activar entorno
python -m venv .venv
. .\.venv\Scripts\Activate.ps1

# 2) Actualizar pip e instalar dependencias
python -m pip install --upgrade pip
pip install -r requirements.txt
```

### Linux / macOS (bash/zsh)

```bash
# 1) Crear y activar entorno
python3 -m venv .venv
source .venv/bin/activate

# 2) Actualizar pip e instalar dependencias
python -m pip install --upgrade pip
pip install -r requirements.txt
```

> Si el proyecto trae una carpeta `.venv/`, puedes eliminarla antes de crear tu propio entorno:
> - Windows: `rmdir /s /q .venv`
> - Linux/macOS: `rm -rf .venv`

---

## 3) Configuración de variables de entorno

### Opción A — Exportarlas en la terminal (simple y directa)

**Windows (PowerShell):**
```powershell
$env:OPENAI_API_KEY = "sk-...tu_api_key..."
$env:REALTIME_MODEL = "gpt-4o-realtime-preview-2024-12-17"   # opcional
$env:REALTIME_VOICE = "alloy"                                 # opcional
$env:CLIENT_TOKEN  = "devtoken"                               # opcional (debe coincidir con el campo Token en la UI)
$env:ALLOWED_ORIGINS = "http://localhost:8000,http://127.0.0.1:8000"  # opcional
```

**Linux / macOS:**
```bash
export OPENAI_API_KEY="sk-...tu_api_key..."
export REALTIME_MODEL="gpt-4o-realtime-preview-2024-12-17"    # opcional
export REALTIME_VOICE="alloy"                                  # opcional
export CLIENT_TOKEN="devtoken"                                 # opcional
export ALLOWED_ORIGINS="http://localhost:8000,http://127.0.0.1:8000"  # opcional
```

### Opción B — Usar `.env` + `python -m dotenv` (si prefieres archivo)

1) Crea un archivo `.env` en la raíz del proyecto con este contenido:
```dotenv
OPENAI_API_KEY=sk-...tu_api_key...
REALTIME_MODEL=gpt-4o-realtime-preview-2024-12-17
REALTIME_VOICE=alloy
CLIENT_TOKEN=devtoken
ALLOWED_ORIGINS=http://localhost:8000,http://127.0.0.1:8000
```

2) Arranca el servidor cargando `.env` con `python -m dotenv`:
```bash
python -m dotenv run -- uvicorn server:app --reload --port 8000
```

> Nota: `server.py` **no** carga `.env` automáticamente; por eso, si eliges esta opción, usa siempre `python -m dotenv run -- ...` para que se apliquen las variables.

---

## 4) Ejecutar el servidor

Con el entorno activado y las variables configuradas:

```bash
uvicorn server:app --reload --port 8000
```
- Abre: `http://localhost:8000/`
- El navegador pedirá permiso para usar el **micrófono**. Acéptalo.
- En el campo **Token** escribe el valor que definiste en `CLIENT_TOKEN` (por defecto `devtoken`). Pulsa **Conectar**.
- Usa **Grabar** / **Detener** para enviar audio, o el cuadro de texto para enviar mensajes de texto.
- La sección **Eventos** muestra los eventos en tiempo real.
- La salida de **Texto** y **Audio** aparece en la sección correspondiente.

**Health check:**
```bash
curl http://localhost:8000/health
# {"ok": true, "model": "gpt-4o-realtime-preview-2024-12-17", "voice": "alloy"}
```

---

## 5) Despliegue en servidor (opcional)

### Ejecución básica en red local / VM
```bash
uvicorn server:app --host 0.0.0.0 --port 8000
```
Asegúrate de ajustar `ALLOWED_ORIGINS` para incluir el **origen** desde el que se abrirá la página (ej.: `https://tu-dominio.com`).

### Reverse proxy (Nginx / Caddy)
- Termina en **HTTPS** para que el navegador habilite el micrófono en dominios públicos.
- Reenvía WebSockets (`/ws`) al backend `uvicorn`.
- Agrega tu dominio a `ALLOWED_ORIGINS` (coma-separado).

> En producción considera ejecutar `uvicorn` como servicio del sistema (systemd) y usar un proxy HTTPS. Mantén tu `OPENAI_API_KEY` fuera del repositorio.

---

## 6) Solución de problemas (errores comunes)

- **`invalid_request_error.invalid_api_key`** en logs:
  - Verifica `OPENAI_API_KEY` (sin comillas extra ni espacios).
  - Comprueba que tu cuenta tenga acceso a **Realtime v1**.

- **`WS rechazado por Origin no permitido`** (server log) o no conecta desde otra URL/puerto:
  - Asegura que el **origen** que usas esté listado en `ALLOWED_ORIGINS` (exacto, incluyendo esquema y puerto).

- **`WS rechazado por token inválido o ausente`** (server log):
  - El valor del campo **Token** en la UI debe coincidir con `CLIENT_TOKEN`.

- El navegador no permite micrófono:
  - En **localhost** debería permitirlo; si usas un dominio, asegúrate de servir por **HTTPS** y concede el permiso en el navegador.

- `browser_msg_too_large` o cortes de audio largos:
  - Evita grabaciones excesivamente largas en una sola toma. Envía frases/segmentos.

---

## 7) Comandos útiles

- Actualizar `requirements.txt` desde tu entorno actual:
  ```bash
  pip freeze > requirements.txt
  ```

- Eliminar y recrear entorno virtual:
  ```bash
  # Windows
  deactivate 2>$null; rmdir /s /q .venv

  # Linux/macOS
  deactivate || true; rm -rf .venv
  python -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt
  ```

---

## 8) Seguridad y buenas prácticas

- **No subas** tu `OPENAI_API_KEY` al repositorio.
- Limita `ALLOWED_ORIGINS` a orígenes que controles.
- Cambia `CLIENT_TOKEN` por un valor propio antes de exponer el servicio.
- Usa HTTPS en producción y un proxy que soporte **WebSockets**.

---

## 9) Créditos y licencias

- Framework: **FastAPI** / **Starlette**.
- WebSockets: **websockets** (cliente) / **uvicorn** (ASGI server).
- Dotenv (CLI) para cargar variables desde `.env` cuando se use la Opción B.
- UI minimalista en `/static/` para pruebas locales.

---

### Listo
Con esto deberías poder **instalar, configurar y ejecutar** el proyecto de extremo a extremo en local y sentar las bases para un despliegue en servidor.
