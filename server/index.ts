import type { ServerWebSocket } from 'bun';
import * as Y from 'yjs';

type PresencePayload = {
  clientId: number;
  name: string;
  color: string;
  selection: unknown;
};

const encode = (update: Uint8Array): number[] => Array.from(update);
const decode = (update: number[]): Uint8Array => Uint8Array.from(update);

type WireMessage =
  | { type: 'sync'; update: number[] }
  | { type: 'sync-init'; update: number[] }
  | { type: 'presence'; payload: PresencePayload }
  | { type: 'presence-sync'; payloads: PresencePayload[] }
  | { type: 'presence-remove'; clientId: number };

type PresenceEntry = {
  connectionId: number;
  payload: PresencePayload;
};

type RoomSocket = ServerWebSocket<{
  roomId: string;
  connectionId: number;
  presenceClientId: number | null;
}>;

type RoomState = {
  sockets: Set<RoomSocket>;
  presences: Map<number, PresenceEntry>;
  ydoc: Y.Doc;
};

const rooms = new Map<string, RoomState>();
let nextConnectionId = 1;

const getRoomBlocks = (ydoc: Y.Doc): Y.Array<Y.Map<unknown>> => ydoc.getArray<Y.Map<unknown>>('blocks');

const isBlankRoomDocument = (ydoc: Y.Doc): boolean => {
  const blocks = getRoomBlocks(ydoc);
  if (blocks.length === 0) {
    return true;
  }

  if (blocks.length !== 1) {
    return false;
  }

  const block = blocks.get(0);
  if (!block || String(block.get('type')) !== 'paragraph') {
    return false;
  }

  const text = block.get('text');
  return text instanceof Y.Text && text.length === 0;
};

const getRoom = (roomId: string): RoomState => {
  const existing = rooms.get(roomId);
  if (existing) {
    return existing;
  }

  const room: RoomState = {
    sockets: new Set(),
    presences: new Map(),
    ydoc: new Y.Doc(),
  };
  rooms.set(roomId, room);
  return room;
};

const broadcast = (
  roomId: string,
  message: WireMessage,
  except?: RoomSocket,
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

  const hasDocumentState = !isBlankRoomDocument(room.ydoc);
  if (room.sockets.size === 0 && room.presences.size === 0 && !hasDocumentState) {
    rooms.delete(roomId);
  }
};

Bun.serve<{ roomId: string; connectionId: number; presenceClientId: number | null }>({
  port: 8787,
  fetch(req, server) {
    const url = new URL(req.url);
    const roomId = url.searchParams.get('room')?.trim() || 'demo-room';
    const connectionId = nextConnectionId;
    nextConnectionId += 1;

    if (server.upgrade(req, { data: { roomId, connectionId, presenceClientId: null } })) {
      return undefined;
    }

    return new Response('WebSocket upgrade failed', { status: 400 });
  },
  websocket: {
    open(socket) {
      const { roomId, connectionId } = socket.data;
      const room = getRoom(roomId);
      room.sockets.add(socket);

      socket.send(
        JSON.stringify({
          type: 'sync-init',
          update: encode(Y.encodeStateAsUpdate(room.ydoc)),
        } satisfies WireMessage),
      );
      socket.send(
        JSON.stringify({
          type: 'presence-sync',
          payloads: [...room.presences.values()].map((entry) => entry.payload),
        } satisfies WireMessage),
      );

      console.log(`[ws] connection ${connectionId} connected to ${roomId}`);
    },
    message(socket, rawMessage) {
      const { roomId } = socket.data;
      const room = getRoom(roomId);
      const message = JSON.parse(String(rawMessage)) as WireMessage;

      if (message.type === 'sync') {
        Y.applyUpdate(room.ydoc, decode(message.update));
        broadcast(roomId, message, socket);
        return;
      }

      if (message.type === 'presence') {
        const previousClientId = socket.data.presenceClientId;
        if (previousClientId !== null && previousClientId !== message.payload.clientId) {
          room.presences.delete(previousClientId);
          broadcast(roomId, { type: 'presence-remove', clientId: previousClientId }, socket);
        }

        socket.data.presenceClientId = message.payload.clientId;
        room.presences.set(message.payload.clientId, {
          connectionId: socket.data.connectionId,
          payload: message.payload,
        });
        broadcast(roomId, message, socket);
      }
    },
    close(socket) {
      const { roomId, connectionId, presenceClientId } = socket.data;
      const room = rooms.get(roomId);
      if (!room) {
        return;
      }

      room.sockets.delete(socket);
      if (presenceClientId !== null) {
        room.presences.delete(presenceClientId);
        broadcast(roomId, { type: 'presence-remove', clientId: presenceClientId });
      }
      cleanupRoom(roomId);
      console.log(`[ws] connection ${connectionId} disconnected from ${roomId}`);
    },
  },
});

console.log('TM Docs collaboration server listening on ws://localhost:8787');
