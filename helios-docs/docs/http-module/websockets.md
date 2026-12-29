---
sidebar_position: 8
---

# WebSocket

HeliosJS provides decorator-driven WebSocket support with topic pub/sub, broadcasting, and client management.

## Purpose

Reach for WebSocket when the client needs to send messages too, not just
receive them — chat, multiplayer, collaborative editing. For server-to-
client-only push (notifications, live feeds, dashboards), [Server-Sent
Events](./server-sent-events) is plain HTTP, auto-reconnects in the
browser for free, and works through infrastructure that doesn't know about
the WS protocol.

## Enable WebSockets

```typescript
import { Server } from "@heliosjs/http";

@Server({
  controllers: [ChatController],
  websocket: { path: "/ws", controllers: [ChatController] },
})
export class App {}
```

:::note
`websocket.controllers` is **required** and separate from the top-level
`controllers` — it's the list the WebSocket server scans for `@OnWS` /
`@OnMessage` / `@Subscribe` handlers. A controller left out of it will never
receive WebSocket events, even if it's already in `controllers` for regular
HTTP routes.
:::

## Secure WebSocket Configuration

The WebSocket upgrade path is matched exactly. Configure the transport limits
and authorization hooks explicitly for production:

```typescript
@Server({
  controllers: [ChatController],
  websocket: {
    path: "/ws",
    controllers: [ChatController],
    maxPayload: 1024 * 1024,          // 1 MiB per inbound frame
    maxConnections: 1000,
    maxMessagesPerMinute: 120,        // per connection
    maxBufferedAmount: 8 * 1024 * 1024,
    allowedOrigins: ["https://app.example.com"],
    authenticate: async (request) => Boolean(request.headers.authorization),
    authorizeTopic: async (client, topic, action) => {
      // Read the authenticated principal from client.data when appropriate.
      return action === "subscribe" && topic.startsWith("public:");
    },
    allowClientSubscriptions: false,
    allowClientPublish: false,
  },
})
export class App {}
```

Defaults are defensive: client `subscribe` and `topic_message` frames are
disabled unless explicitly enabled or authorized by `authorizeTopic`. Frames
over the payload limit, clients over the connection limit, and connections
that exceed the message budget are rejected or ignored. Slow consumers are
closed when their outbound buffer exceeds `maxBufferedAmount`.

When a browser sends an `Origin`, it must match `allowedOrigins` (or its
predicate). If `allowedOrigins` is omitted, the global `cors.origin` policy is
reused; with neither configured, only same-origin handshakes are accepted.
Requests without an `Origin` are allowed unless `authenticate` rejects them,
which supports non-browser clients but means authentication should be enabled
for private endpoints.

## Decorators

| Decorator | Description |
|-----------|-------------|
| `@OnWS(type, topic?)` | Base decorator for any WebSocket lifecycle event (`connection`, `message`, `close`, `error`) |
| `@OnConnection()` | Handle new client connections |
| `@OnMessage(topic?)` | Handle inbound messages; optional `topic` filters to `topic_message` frames with that topic |
| `@OnClose()` | Handle client disconnections |
| `@OnError()` | Handle WebSocket errors |
| `@Subscribe(topic)` | Register a server-side handler for a topic; does **not** auto-subscribe the connecting client |
| `@InjectWS()` | Inject the WebSocket service (HTTP handlers only) |

## Basic WebSocket Controller

```typescript
import { Controller } from "@heliosjs/core";
import type { WebSocketEvent } from "@heliosjs/core";
import { OnConnection, OnMessage, OnClose, OnError } from "@heliosjs/http";

@Controller("chat")
export class ChatController {
  @OnConnection()
  onConnect(event: WebSocketEvent) {
    event.client.socket.send(
      JSON.stringify({ type: "welcome", data: { clientId: event.client.id } }),
    );
  }

  @OnMessage("chat")
  onChat(event: WebSocketEvent) {
    // Echo back to sender
    event.client.socket.send(
      JSON.stringify({ type: "chat", data: { time: Date.now() } }),
    );
  }

  @OnMessage("ping")
  onPing(event: WebSocketEvent) {
    event.client.socket.send(
      JSON.stringify({ type: "pong", data: { time: Date.now() } }),
    );
  }

  @OnClose()
  onClose(event: WebSocketEvent) {
    console.log(`Client ${event.client.id} disconnected`);
  }

  @OnError()
  onError(event: WebSocketEvent) {
    console.error("WebSocket error:", event.data);
  }
}
```

## Topic Pub/Sub

Subscribe to topics and broadcast messages:

:::note
`@OnWS`/`@OnMessage`/`@Subscribe` handlers are lifecycle callbacks, not HTTP
routes — they're always called with a single `event` argument, so parameter
decorators like `@InjectWS()` don't apply inside them. To reach the WebSocket
service from one of these handlers, call `WebSocketService.getInstance()`
directly instead.
:::

## Topic Pub/Sub protocol

HeliosJS uses an application-level pub/sub convention over WebSocket frames.
The client and server exchange JSON envelopes:

**Client → server (subscribe):**
```json
{ "type": "subscribe", "topic": "chat" }
```
Server replies `{ "type": "subscribed", "topic": "chat", data: { success: true } }`.

**Client → server (publish):**
```json
{ "type": "topic_message", "topic": "chat", data: "hello" }
```
Requires `allowClientPublish: true` (or an `authorizeTopic` hook returning `true`
for the `publish` action). The server runs matching `@OnMessage("chat")` /
`@Subscribe("chat")` handlers, then broadcasts to all subscribers of `chat`
(except the sender).

**Server → subscribers:**
```json
{ "type": "message", "topic": "chat", "data": "hello", "timestamp": "2026-..." }
```

By default both client `subscribe` and `topic_message` frames are disabled;
enable them explicitly in the WebSocket config.

```typescript
import { Controller } from "@heliosjs/core";
import type { WebSocketEvent } from "@heliosjs/core";
import { WebSocketService } from "@heliosjs/core/utils";
import { Subscribe, OnMessage } from "@heliosjs/http";

@Controller("notifications")
export class NotificationController {
  @Subscribe("announcements")
  onAnnouncement(event: WebSocketEvent) {
    // Runs when a topic_message with topic "announcements" arrives
    console.log("New announcement:", event.message?.data);
  }

  @Subscribe("user-updates")
  onUserUpdate(event: WebSocketEvent) {
    console.log("User update:", event.message?.data);
  }

  @OnMessage("broadcast")
  handleBroadcast(event: WebSocketEvent) {
    // Publish to a topic - all subscribers receive it
    WebSocketService.getInstance().publishToTopic("announcements", {
      type: "announcement",
      data: { message: event.message?.data },
    });
  }
}
```

## InjectWS - Service Injection

`@InjectWS()` works on regular HTTP route handlers (unlike the lifecycle
handlers above, these go through normal parameter resolution) — use it to
push WebSocket messages as a side effect of a REST call:

```typescript
import { Controller, Post, Body, Params } from "@heliosjs/core";
import type { IWebSocketService } from "@heliosjs/core";
import { InjectWS } from "@heliosjs/http";

@Controller("admin")
export class AdminController {
  @Post("/announce")
  announce(
    @Body() data: { message: string },
    @InjectWS() ws: IWebSocketService,
  ) {
    // Broadcast to all connected clients
    ws.broadcast({
      type: "announcement",
      data: data.message,
    });
    return { sent: true };
  }

  @Post("/notify/:clientId")
  notify(
    @Params("clientId") clientId: string,
    @Body() data: { message: string },
    @InjectWS() ws: IWebSocketService,
  ) {
    // Send to specific client
    ws.sendToClient(clientId, {
      type: "notification",
      data: data.message,
    });
    return { sent: true };
  }

  @Post("/topic/:topic")
  publishToTopic(
    @Params("topic") topic: string,
    @Body() data: any,
    @InjectWS() ws: IWebSocketService,
  ) {
    // Publish to a topic
    ws.publishToTopic(topic, {
      type: topic,
      data,
    });
    return { sent: true };
  }

  @Post("/stats")
  stats(@InjectWS() ws: IWebSocketService) {
    return ws.getStats();
  }
}
```

## Chat Room Example

A complete chat room with rooms and broadcasting:

```typescript
import { Controller } from "@heliosjs/core";
import type { WebSocketEvent } from "@heliosjs/core";
import { OnConnection, OnMessage, OnClose, Subscribe } from "@heliosjs/http";

@Controller("chatroom")
export class ChatRoomController {
  @OnConnection()
  onConnect(event: WebSocketEvent) {
    event.client.socket.send(
      JSON.stringify({
        type: "welcome",
        data: {
          clientId: event.client.id,
          message: "Connected to chat room",
        },
      }),
    );
  }

  @Subscribe("room-general")
  onGeneralRoom(event: WebSocketEvent) {
    // Handle messages in "room-general" topic
    console.log(`[${event.client.id}] general:`, event.message?.data);
  }

  @Subscribe("room-random")
  onRandomRoom(event: WebSocketEvent) {
    // Handle messages in "room-random" topic
    console.log(`[${event.client.id}] random:`, event.message?.data);
  }

  @OnMessage("join-room")
  joinRoom(event: WebSocketEvent) {
    const roomName = event.message?.data?.room;
    if (roomName) {
      // Client auto-subscribes via @Subscribe decorators
      event.client.socket.send(
        JSON.stringify({
          type: "room-joined",
          data: { room: roomName },
        }),
      );
    }
  }

  @OnMessage("leave-room")
  leaveRoom(event: WebSocketEvent) {
    const roomName = event.message?.data?.room;
    event.client.socket.send(
      JSON.stringify({
        type: "room-left",
        data: { room: roomName },
      }),
    );
  }

  @OnClose()
  onClose(event: WebSocketEvent) {
    console.log(`Client ${event.client.id} left chat`);
  }
}
```

## Client-Side Usage

```javascript
const ws = new WebSocket("ws://localhost:3000/ws");

// Subscribe to a topic (requires allowClientSubscriptions: true)
ws.onopen = () => {
  ws.send(JSON.stringify({
    type: "subscribe",
    topic: "chat",
  }));
};

// Publish to a topic (requires allowClientPublish: true)
ws.send(JSON.stringify({
  type: "topic_message",
  topic: "chat",
  data: { text: "Hello everyone!" },
}));

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  // { type: "message", topic: "chat", data: {...}, timestamp: "..." }
  console.log(msg.type, msg.topic, msg.data);
};
```

## Message Format

Inbound client frames use this structure:

```typescript
interface WebSocketMessage {
  type: string;    // e.g. "subscribe", "unsubscribe", "topic_message", or custom
  topic?: string;  // Required for subscribe / unsubscribe / topic_message
  data: any;       // Payload
  clientId?: string; // Echoed from client; not overwritten by the server
}
```

Outbound frames sent by the server to subscribers add a `timestamp`:

```typescript
interface OutboundWebSocketMessage {
  type: string;    // "message" for topic deliveries
  topic: string;
  data: any;
  timestamp: string; // ISO-8601, set by the server
}
```

Client `subscribe` and `topic_message` frames are disabled by default; enable
them with `allowClientSubscriptions` / `allowClientPublish` (or `authorizeTopic`)
in the WebSocket config.

## Remarks

- WebSocket controllers use the same `@Controller` decorator as HTTP
- `@Subscribe` registers handlers for specific topics
- `@InjectWS()` gives access to the WebSocket service for programmatic control
- Messages are JSON-serialized automatically
- `getStats()` returns connected client count and topic subscriptions

## Related

- [Server-Sent Events](./server-sent-events) — unidirectional alternative;
  see its [SSE vs WebSocket](./server-sent-events#sse-vs-websocket) table
- [HTTP Server](./server) — the `websocket` option on `@Server`
