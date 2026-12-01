// Runs the account service as a normal Node process. The live socket stays
// open in this process, so a VPS has no Cloudflare CPU cap.

import http from "node:http";
import { WebSocketServer } from "ws";

const SOCKET = Symbol("yataiSocket");
const NativeResponse = globalThis.Response;

class End {
  constructor() {
    this.attachment = null;
    this.peer = null;
    this.sink = null;
    this.buffer = [];
  }

  send(data) {
    const text = typeof data === "string" ? data : Buffer.from(data).toString();
    if (this.sink) this.sink(text);
    else this.buffer.push(text);
  }

  attach(sink) {
    this.sink = sink;
    for (const item of this.buffer) sink(item);
    this.buffer = [];
  }

  serializeAttachment(value) {
    this.attachment = value;
  }

  deserializeAttachment() {
    return this.attachment;
  }
}

globalThis.WebSocketPair = class WebSocketPair {
  constructor() {
    const client = new End();
    const server = new End();
    client.peer = server;
    server.peer = client;
    this[0] = client;
    this[1] = server;
  }
};

globalThis.Response = class extends NativeResponse {
  constructor(body, init = {}) {
    if (init.status === 101) {
      super(null, { status: 200 });
      this[SOCKET] = init.webSocket;
      return;
    }
    super(body, init);
  }
};

const { default: worker, ChatSocket } = await import("./src/index.js");

const objects = new Map();
const env = {
  MONGODB_URI: process.env.MONGODB_URI,
  LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY,
  LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET,
  LIVEKIT_URL: process.env.LIVEKIT_URL,
  INVITE_REQUIRED: process.env.INVITE_REQUIRED,
  INVITES: process.env.INVITES,
};
env.CHAT = {
  idFromName(name) {
    return String(name).toLowerCase();
  },
  get(name) {
    const key = String(name).toLowerCase();
    let object = objects.get(key);
    if (!object) {
      const sockets = new Set();
      const ctx = {
        acceptWebSocket(socket) {
          sockets.add(socket);
        },
        getWebSockets() {
          return [...sockets];
        },
        drop(socket) {
          sockets.delete(socket);
        },
      };
      object = new ChatSocket(ctx, env);
      object.ctx = ctx;
      objects.set(key, object);
    }
    return object;
  },
};

const runtime = {
  waitUntil(promise) {
    Promise.resolve(promise).catch(() => {});
  },
};

function headersFrom(nodeHeaders) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  return headers;
}

async function toRequest(req) {
  const host = req.headers.host || "localhost";
  const url = `https://${host}${req.url}`;
  const headers = headersFrom(req.headers);
  if (req.method === "GET" || req.method === "HEAD" || headers.get("upgrade") === "websocket") {
    return new Request(url, { method: req.method, headers });
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  return new Request(url, { method: req.method, headers, body: body.length ? body : undefined });
}

const sockets = new WebSocketServer({ noServer: true });
const server = http.createServer(async (req, res) => {
  try {
    const request = await toRequest(req);
    const response = await worker.fetch(request, env, runtime);
    const headers = Object.fromEntries(response.headers);
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "The account service is unavailable." }));
    console.error("request failed", err instanceof Error ? err.message : "error");
  }
});

server.on("upgrade", async (req, socket, head) => {
  try {
    const request = await toRequest(req);
    const response = await worker.fetch(request, env, runtime);
    const client = response[SOCKET];
    if (!client) {
      const text = await response.text();
      socket.write(`HTTP/1.1 ${response.status} ${response.statusText || "Error"}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (real) => {
      const held = client.peer;
      held.attach((text) => {
        if (real.readyState === 1) real.send(text);
      });
      const name = (held.deserializeAttachment()?.username || "").toLowerCase();
      const object = objects.get(name);
      real.on("message", (data) => {
        object?.webSocketMessage(held, data.toString()).catch(() => {});
      });
      real.on("close", () => object?.ctx.drop(held));
    });
  } catch (err) {
    console.error("socket failed", err instanceof Error ? err.message : "error");
    socket.destroy();
  }
});

const port = Number(process.env.PORT) || 8787;
server.listen(port, "127.0.0.1", () => {
  console.log(`Yatai account service listening on 127.0.0.1:${port}`);
});
