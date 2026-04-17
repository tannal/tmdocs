import type { ServerWebSocket } from 'bun';

type PresencePayload = {
  clientId: number;
  name: string;
  color: string;
  selection: unknown;
};

type WireMessage =
  | { type: 'sync'; update: number[] }
  | { type: 'presence'; payload: PresencePayload }
  | { type: 'presence-sync'; payloads: PresencePayload[] }
  | { type: 'presence-remove'; clientId: number };

type RoomState = {
  sockets: Set<ServerWebSocket<{ roomId: string; clientId: number }>>;
  presences: Map<number, PresencePayload>;
};

const rooms = new Map<string, RoomState>();
let nextClientId = 1;

const getRoom = (roomId: string): RoomState => {
  const existing = rooms.get(roomId);
  if (existing) {
    return existing;
  }

  const room: RoomState = {
    sockets: new Set(),
    presences: new Map(),
  };
  rooms.set(roomId, room);
  return room;
};

const broadcast = (
  roomId: string,
  message: WireMessage,
  except?: ServerWebSocket<{ roomId: string; clientId: number }>,
): void => {
  const room = rooms.get(roomId);
  if (!room) {
    return;
  }

  const data = JSON.stringify(message);
  room.sockets.forEach((socket) => {
    if (socket !== except) {
      socket.send(data);
    }
  });
};

const cleanupRoom = (roomId: string): void => {
  const room = rooms.get(roomId);
  if (!room) {
    return;
  }

  if (room.sockets.size === 0) {
    rooms.delete(roomId);
  }
};

Bun.serve<{ roomId: string; clientId: number }>({
  port: 8787,
  fetch(req, server) {
    const url = new URL(req.url);
    const roomId = url.searchParams.get('room')?.trim() || 'demo-room';
    const clientId = nextClientId += 1;

    if (server.upgrade(req, { data: { roomId, clientId } })) {
      return undefined;
    }

    return new Response('WebSocket upgrade failed', { status: 400 });
  },
  websocket: {
    open(socket) {
      const { roomId, clientId } = socket.data;
      const room = getRoom(roomId);
      room.sockets.add(socket);

      socket.send(
        JSON.stringify({
          type: 'presence-sync',
          payloads: [...room.presences.values()],
        } satisfies WireMessage),
      );

      console.log(`[ws] client ${clientId} connected to ${roomId}`);
    },
    message(socket, rawMessage) {
      const { roomId } = socket.data;
      const room = getRoom(roomId);
      const message = JSON.parse(String(rawMessage)) as WireMessage;

      if (message.type === 'sync') {
        broadcast(roomId, message, socket);
        return;
      }

      if (message.type === 'presence') {
        room.presences.set(message.payload.clientId, message.payload);
        broadcast(roomId, message, socket);
      }
    },
    close(socket) {
      const { roomId, clientId } = socket.data;
      const room = rooms.get(roomId);
      if (!room) {
        return;
      }

      room.sockets.delete(socket);
      room.presences.delete(clientId);
      broadcast(roomId, { type: 'presence-remove', clientId });
      cleanupRoom(roomId);
      console.log(`[ws] client ${clientId} disconnected from ${roomId}`);
    },
  },
});

console.log('TM Docs collaboration server listening on ws://localhost:8787');
