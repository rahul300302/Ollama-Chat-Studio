# Ollama Chatbot (Node.js + Express + local Llama)

A chatbot backend that runs entirely on your own machine. Express handles HTTP and
Ollama runs the Llama model locally. No paid or external LLM API is used.

---

## 1. Architecture

```text
 Frontend / Postman
        │  HTTP (JSON or SSE)
        ▼
┌──────────────────────── Express (server.js) ────────────────────────┐
│ cors → express.json → /api/chat routes → notFound → errorHandler    │
│                                                                     │
│ routes/chat.routes.js       URL → [validation middleware] → controller
│ middleware/validate.*.js    checks body/params, writes req.chat     │
│ controllers/chat.*.js       HTTP in/out only (JSON + SSE)           │
│   ├─ utils/prompt.js        system prompt + message builder         │
│   ├─ services/session.*.js  per-session history (in-memory, locked) │
│   └─ services/ollama.*.js   axios → Ollama /api/chat, /api/tags     │
│ middleware/error.*.js       AppError + client-safe error responses  │
│ config/ollama.js            all env-driven settings                 │
└─────────────────────────────────────────────────────────────────────┘
        │  HTTP on 127.0.0.1:11434 (never exposed to clients)
        ▼
   Ollama ──► llama3.2:1b (local model)
```

### Folder structure

```text
ollama-chatbot/
├── config/ollama.js                  # Ollama + chat limits from env
├── controllers/chat.controller.js    # request/response handling (JSON + SSE)
├── routes/chat.routes.js             # route definitions
├── services/ollama.service.js        # all Ollama API communication
├── services/session.service.js       # conversation history store (added)
├── middleware/error.middleware.js    # AppError + centralized error handler
├── middleware/validate.middleware.js # request validation (added)
├── utils/prompt.js                   # system prompt + message builder
├── .env  .gitignore  package.json  server.js  README.md
```

Two files were added inside the existing folders. `session.service.js` keeps history
storage separate, so it can be swapped for MongoDB. `validate.middleware.js` keeps
validation out of the controllers.

---

## 2. Installation

Requirements: Node.js 16.14+ and Ollama with at least one model installed.

```bash
ollama list                 # confirm your model name, e.g. llama3.2:1b
cd ollama-chatbot
npm install                 # installs express, axios, dotenv, cors (+ nodemon for dev)
```

If you start from an empty folder, these commands create the same setup:

```bash
npm init -y
npm install express@4 axios@1 dotenv@16 cors@2
npm install -D nodemon@3
```

Set `"type": "module"` in `package.json` so ES Modules work.

### Node 16 compatibility

| Package | Version | Node requirement |
|---|---|---|
| express | 4.x | any. **Express 5 needs Node 18+**, so stay on 4.x for Node 16 |
| axios | 1.x | no engine restriction |
| dotenv | 16.x | >= 12 (dotenv 17 is also fine, but 16 is the safe pin) |
| cors | 2.8.x | any |
| nodemon (dev) | 3.x | >= 10 |

The code only uses built-ins that exist in Node 16: global `AbortController`,
`crypto.randomUUID`, `?.`, `??`, and `for await` over streams. Node 16 reached end of life
in 2023, so upgrade to Node 20 or 22 LTS when you can. The code runs unchanged on them.

---

## 3. Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `5000` / `127.0.0.1` | where the API listens |
| `CORS_ORIGINS` | `http://localhost:3000` | comma-separated allowed browser origins |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Ollama API (keep it on localhost) |
| `OLLAMA_MODEL` | `llama3.2:1b` | must match `ollama list` |
| `OLLAMA_TIMEOUT_MS` | `120000` | max time for a full reply / first stream chunk |
| `OLLAMA_STREAM_IDLE_TIMEOUT_MS` | `60000` | max gap between stream chunks |
| `OLLAMA_TEMPERATURE` / `OLLAMA_NUM_CTX` | `0.7` / `4096` | model options |
| `MAX_MESSAGE_LENGTH` | `4000` | max chars per user message |
| `MAX_HISTORY_MESSAGES` | `20` | messages remembered per session |
| `SESSION_TTL_MINUTES` | `60` | idle sessions expire after this |
| `MAX_SESSIONS` | `1000` | LRU cap on in-memory sessions |

---

## 4. Run locally

```bash
ollama serve        # only if Ollama isn't already running (it usually runs as a service)
npm start           # or: npm run dev  (auto-restart on file changes)
```

Open **http://127.0.0.1:5000/** in your browser to use the single-page chat interface. The UI
and API are served by the same Express server, so no separate frontend server is required.

Expected output:

```text
Chatbot API listening on http://127.0.0.1:5000
Model: llama3.2:1b | Ollama: http://127.0.0.1:11434
Ollama connected and model available.
```

---

## 5. API reference

Base URL: `http://localhost:5000/api/chat`

Every error uses the same response shape:

```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "Invalid request.", "details": [ ... ] } }
```

### GET `/health`

Returns `200` when Ollama is reachable and the model is installed, and `503` otherwise.

```json
{
  "success": true,
  "data": {
    "status": "ok",
    "server": { "status": "up", "uptimeSeconds": 20 },
    "ollama": { "status": "connected" },
    "model": { "name": "llama3.2:1b", "available": true },
    "activeSessions": 0,
    "timestamp": "2026-11-30T06:51:35.732Z"
  }
}
```

When something is wrong, `status` is `ollama_unreachable` or `model_not_found`.

### POST `/message`

Request body:

| Field | Type | Required | Notes |
|---|---|---|---|
| `message` | string | yes | 1–4000 chars (trimmed) |
| `sessionId` | UUID | no | omit to start a new conversation |
| `history` | array | no | only when **starting** a session. It must be complete `user`/`assistant` pairs, and `system` messages are rejected |

Request 1, which starts a new session:

```json
{ "message": "My name is Rahul." }
```

Response:

```json
{
  "success": true,
  "data": {
    "sessionId": "250f47f8-4f81-4e9a-9a02-897a8c1b84bf",
    "isNewSession": true,
    "reply": "Hello Rahul, I'm happy to assist you. What's on your mind today?",
    "model": "llama3.2:1b",
    "usage": { "promptTokens": 119, "completionTokens": 18, "totalDurationMs": 7284, "loadDurationMs": 5336 }
  }
}
```

Request 2 reuses the `sessionId`:

```json
{ "message": "What is my name?", "sessionId": "250f47f8-4f81-4e9a-9a02-897a8c1b84bf" }
```

The reply mentions **Rahul**. The same question without a `sessionId` gets
"I don't have any information about your name.", because sessions never mix.

Restoring a conversation the frontend saved earlier:

```json
{
  "message": "What is my favourite colour?",
  "history": [
    { "role": "user", "content": "My favourite colour is green." },
    { "role": "assistant", "content": "Got it, green!" }
  ]
}
```

### POST `/stream` (Server-Sent Events)

The body is the same as `/message`. The response is `text/event-stream`:

```text
event: start
data: {"sessionId":"250f47f8-...","isNewSession":false,"model":"llama3.2:1b"}

event: token
data: {"content":"Hello"}

event: token
data: {"content":" Rahul"}

event: done
data: {"sessionId":"250f47f8-...","reply":"Hello Rahul, how are you?","model":"llama3.2:1b","usage":{...}}
```

If generation fails after the stream started, you get
`event: error` / `data: {"code":"OLLAMA_UNAVAILABLE","message":"..."}`.
Errors before the stream starts, such as validation failures or a busy session, come back as
normal JSON errors with a 4xx status. The server sends `: ping` comment lines every 15 s to
keep the connection open.

### GET `/session/:sessionId` and DELETE `/session/:sessionId`

These return the stored history, or delete a conversation. Both return `404 SESSION_NOT_FOUND` if the session does not exist or has expired.

### Error codes

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `INVALID_JSON`, `HISTORY_NOT_ALLOWED` | bad input |
| 403 | `CORS_NOT_ALLOWED` | browser origin not in `CORS_ORIGINS` |
| 404 | `NOT_FOUND`, `SESSION_NOT_FOUND` | unknown route / session |
| 409 | `SESSION_BUSY` | another request is still running on the same session |
| 413 | `PAYLOAD_TOO_LARGE` | body > `JSON_BODY_LIMIT` |
| 502 | `OLLAMA_ERROR` | Ollama returned something unexpected |
| 503 | `OLLAMA_UNAVAILABLE`, `MODEL_UNAVAILABLE` | Ollama down / model not installed |
| 504 | `OLLAMA_TIMEOUT` | model took too long |
| 500 | `INTERNAL_ERROR` | anything else (details only in server logs) |

---

## 6. Testing with Postman

1. **Health:** `GET http://localhost:5000/api/chat/health` and press Send.
2. **Message:** `POST http://localhost:5000/api/chat/message`. Under Body, choose **raw** and **JSON**, enter
   `{ "message": "My name is Rahul." }`, then Send.
   Copy `data.sessionId` from the response.
   - Optional automation: in the request's **Scripts → Post-response** tab, add
     `pm.collectionVariables.set("sessionId", pm.response.json().data.sessionId);`
     Then use `"sessionId": "{{sessionId}}"` in later requests.
3. **Context:** send `{ "message": "What is my name?", "sessionId": "<copied id>" }`.
   The reply should mention Rahul.
4. **Isolation:** send `{ "message": "What is my name?" }` with no sessionId. The model should not know.
5. **Streaming:** `POST http://localhost:5000/api/chat/stream` with the same JSON body.
   Recent Postman versions detect `text/event-stream` and list each `start`, `token` and `done`
   event live in the response pane. Older versions show the full event text once the stream ends.
6. **History:** `GET http://localhost:5000/api/chat/session/<id>`.
7. **Validation:** try `{ "message": "" }`, `{ "message": "hi", "sessionId": "abc" }`, or
   a history that starts with `"role": "system"`. Each returns `400` with `details`.
8. **Ollama down:** stop Ollama, or set `OLLAMA_BASE_URL=http://127.0.0.1:11999`, and restart.
   `/health` returns `503 ollama_unreachable` and `/message` returns `503 OLLAMA_UNAVAILABLE`.

### Streaming with curl (word-by-word in the terminal)

```bash
curl -N -X POST http://localhost:5000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d "{\"message\":\"Tell me a short joke\"}"
```

`-N` turns off buffering. Press Ctrl+C mid-stream to test disconnect handling. The server logs
`client disconnected, generation cancelled` and doesn't save the partial reply.

### Consuming the stream from a browser frontend

`EventSource` only supports GET, so use `fetch` and read the body stream:

```js
async function streamChat(message, sessionId, onToken) {
  const res = await fetch('http://localhost:5000/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, sessionId }),
  });
  if (!res.ok) throw (await res.json()).error; // validation / busy errors are plain JSON

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const events = buffer.split('\n\n');
    buffer = events.pop(); // keep the incomplete event
    for (const raw of events) {
      const event = raw.match(/^event: (.*)$/m)?.[1];
      const data = raw.match(/^data: (.*)$/m)?.[1];
      if (!event || !data) continue; // heartbeat comments
      const payload = JSON.parse(data);
      if (event === 'token') onToken(payload.content);
      if (event === 'done') return payload; // contains sessionId + full reply
      if (event === 'error') throw payload;
    }
  }
}
```

---

## 7. How Node.js communicates with Ollama

Ollama runs a local HTTP server on `127.0.0.1:11434`. `services/ollama.service.js` uses
axios to call it:

- **`POST /api/chat`** with `{ model, messages, stream, options, keep_alive }`.
  - When `stream: false`, Ollama replies with one JSON object containing `message.content` and token stats.
  - When `stream: true`, Ollama replies with **NDJSON**: one JSON object per line. Each line has
    `message.content` (the next few characters), and the last line has `done: true` plus stats. The
    service reads the axios response as a Node stream, splits it on newlines, parses each line,
    and calls `onToken()` for each chunk. The controller writes each chunk out as an SSE `token` event.
- **`GET /api/tags`** lists installed models. `/health` uses it to report the connection status and whether the model is installed.

Errors are translated in one place, `toOllamaError`:

| Cause | Error |
|---|---|
| `ECONNREFUSED` and other network failures | 503 `OLLAMA_UNAVAILABLE` |
| Model not found (Ollama 404) | 503 `MODEL_UNAVAILABLE` |
| Request timed out | 504 `OLLAMA_TIMEOUT` |
| Anything else | 502 `OLLAMA_ERROR` |

Clients get only the safe message. The original error goes to the server log.

Timeouts work differently for the two endpoints:

- **`/message`** uses the axios `timeout`.
- **`/stream`** uses the service's own timer. It allows `OLLAMA_TIMEOUT_MS` for the first chunk,
  because the model may need to load. After that it allows `OLLAMA_STREAM_IDLE_TIMEOUT_MS` between chunks.

Cancellation works through an `AbortController`. If the client disconnects (`res.on('close')`),
the upstream request to Ollama is aborted, so the model stops generating instead of wasting CPU or GPU.

Ollama itself is never reachable by clients. It stays on localhost, and the backend fixes the
model and options server-side, so clients cannot pick other models or change parameters.

---

## 8. How conversation context works

LLMs are stateless: they only "remember" what you send in each request. So on every call:

1. `session.service.openSession(sessionId)` loads that session's previous messages, or creates
   a new session with a fresh UUID. It also **locks** the session, so two simultaneous requests
   cannot interleave. A second request gets `409 SESSION_BUSY`.
2. `utils/prompt.buildChatMessages()` builds the message list:
   `[system prompt, ...previous user/assistant messages, new user message]`.
3. This full list goes to Ollama, so the model sees "My name is Rahul." before "What is my name?".
4. After a **successful** reply, `appendExchange()` saves the user message and the reply as a pair.
   Failed or cancelled replies save nothing, so history always alternates cleanly.
5. History is trimmed to the last `MAX_HISTORY_MESSAGES`, which keeps it within the model's context window.
6. Sessions live in a `Map` keyed by `sessionId`, so conversations never mix. Idle sessions
   expire after `SESSION_TTL_MINUTES`, and the oldest are evicted beyond `MAX_SESSIONS`.

> Small models like `llama3.2:1b` sometimes phrase recalled facts awkwardly. Larger models
> such as `llama3.2:3b` or `llama3.1:8b` follow context more reliably. Change only `OLLAMA_MODEL`.

In-memory sessions are lost when the server restarts. A client that sends an old
`sessionId` simply starts a new, empty conversation under the same id. It can also re-send its
saved `history`.

---

## 9. Moving sessions to MongoDB later

Only `services/session.service.js` has to change. The controllers already `await` every
session function, so their interface stays the same.

```bash
npm install mongoose@8        # mongoose 8 needs Node 16.20.1+
```

Add `MONGODB_URI=mongodb://127.0.0.1:27017/ollama_chatbot` to `.env`, then connect in `server.js`
before `app.listen`:

```js
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI);
```

Then replace the Map logic in `session.service.js` with a model like this:

```js
import mongoose from 'mongoose';
import { randomUUID } from 'crypto';
import { chatConfig } from '../config/ollama.js';
import { AppError } from '../middleware/error.middleware.js';

const messageSchema = new mongoose.Schema(
  { role: { type: String, enum: ['user', 'assistant'], required: true }, content: String, createdAt: Date },
  { _id: false }
);

const sessionSchema = new mongoose.Schema(
  {
    _id: { type: String, default: randomUUID },
    messages: [messageSchema],
    busy: { type: Boolean, default: false },
    // TTL index: MongoDB deletes idle sessions automatically.
    expiresAt: { type: Date, index: { expires: 0 } },
  },
  { timestamps: true }
);

const Session = mongoose.model('Session', sessionSchema);
const nextExpiry = () => new Date(Date.now() + chatConfig.sessionTtlMs);

export const openSession = async (sessionId, seedHistory) => {
  const existing = sessionId ? await Session.exists({ _id: sessionId }) : null;
  if (existing && seedHistory) {
    throw new AppError(400, 'HISTORY_NOT_ALLOWED', 'history can only be provided when starting a new session.');
  }

  if (!existing) {
    const created = await Session.create({
      _id: sessionId || randomUUID(),
      messages: (seedHistory || []).map((m) => ({ ...m, createdAt: new Date() })),
      busy: true,
      expiresAt: nextExpiry(),
    });
    return { id: created._id, isNew: true, messages: created.toObject().messages };
  }

  // Atomic lock: only succeeds if nobody else holds it.
  const locked = await Session.findOneAndUpdate(
    { _id: sessionId, busy: false },
    { busy: true, expiresAt: nextExpiry() },
    { new: true, lean: true }
  );
  if (!locked) throw new AppError(409, 'SESSION_BUSY', 'This session is already processing a message.');
  return { id: locked._id, isNew: false, messages: locked.messages };
};

export const appendExchange = async (sessionId, user, assistant) => {
  const now = new Date();
  await Session.updateOne(
    { _id: sessionId },
    {
      $push: {
        messages: {
          $each: [
            { role: 'user', content: user, createdAt: now },
            { role: 'assistant', content: assistant, createdAt: now },
          ],
          $slice: -chatConfig.maxHistoryMessages, // keep only the latest N
        },
      },
      expiresAt: nextExpiry(),
    }
  );
};

export const releaseSession = async (sessionId) => Session.updateOne({ _id: sessionId }, { busy: false });

export const getSessionHistory = async (sessionId) => {
  const s = await Session.findById(sessionId).lean();
  return s && {
    sessionId: s._id,
    messageCount: s.messages.length,
    messages: s.messages,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
};

export const deleteSession = async (sessionId) =>
  (await Session.deleteOne({ _id: sessionId, busy: false })).deletedCount > 0;

export const getActiveSessionCount = async () => Session.estimatedDocumentCount();
```

If you want to keep the full chat log permanently, store every message in a separate
`messages` collection, and keep only the last N in the session document as model context.
Once you add user accounts, tie each `sessionId` to an authenticated user, so a session id
alone isn't enough to read someone's conversation.

---

## 10. Production hardening (next steps)

- Add rate limiting, for example `express-rate-limit@7`, which needs Node 16+.
- Add authentication (JWT or session cookie) and link sessions to users.
- Put a reverse proxy (nginx) in front with TLS. Disable proxy buffering for `/api/chat/stream`.
  The app already sends `X-Accel-Buffering: no`.
