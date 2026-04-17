import type { RemotePresence, SelectionRange } from '../types';
import { createLocalPresence, toRemotePresence, type PresencePayload } from './presence';
import { YDocBinding } from './yjs-binding';

const encode = (update: Uint8Array): number[] => Array.from(update);
const decode = (update: number[]): Uint8Array => Uint8Array.from(update);

type WireMessage =
  | { type: 'sync'; update: number[] }
  | { type: 'presence'; payload: PresencePayload }
  | { type: 'presence-sync'; payloads: PresencePayload[] }
  | { type: 'presence-remove'; clientId: number };

type Status = 'connecting' | 'connected' | 'disconnected';

type PresenceListener = (presences: RemotePresence[]) => void;
type StatusListener = (status: Status) => void;

export class CollaborationClient {
  readonly localPresence: RemotePresence;

  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private readonly remotes = new Map<number, RemotePresence>();
  private readonly presenceListeners = new Set<PresenceListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private status: Status = 'connecting';

  constructor(
    private readonly binding: YDocBinding,
    private readonly roomId: string,
    private readonly endpoint: string,
  ) {
    this.localPresence = createLocalPresence(binding.ydoc.clientID);

    this.binding.ydoc.on('update', (update, origin) => {
      if (!this.binding.isLocalOrigin(origin)) {
        return;
      }

      this.send({ type: 'sync', update: encode(update) });
    });

    this.connect();
  }

  destroy(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.socket?.close();
    this.socket = null;
    this.remotes.clear();
    this.emitPresence();
  }

  onPresenceChange(listener: PresenceListener): () => void {
    this.presenceListeners.add(listener);
    listener([...this.remotes.values()]);
    return () => this.presenceListeners.delete(listener);
  }

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  updateSelection(selection: SelectionRange | null): void {
    this.localPresence.selection = selection;
    this.send({
      type: 'presence',
      payload: {
        clientId: this.localPresence.clientId,
        name: this.localPresence.name,
        color: this.localPresence.color,
        selection,
      },
    });
  }

  private connect(): void {
    this.setStatus('connecting');
    this.socket = new WebSocket(`${this.endpoint}?room=${encodeURIComponent(this.roomId)}`);

    this.socket.addEventListener('open', () => {
      this.setStatus('connected');
      this.send({ type: 'sync', update: encode(this.binding.encodeStateAsUpdate()) });
      this.updateSelection(this.localPresence.selection);
    });

    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as WireMessage;

      if (message.type === 'sync') {
        this.binding.applyRemoteUpdate(decode(message.update));
        return;
      }

      if (message.type === 'presence') {
        if (message.payload.clientId !== this.localPresence.clientId) {
          this.remotes.set(message.payload.clientId, toRemotePresence(message.payload));
          this.emitPresence();
        }
        return;
      }

      if (message.type === 'presence-sync') {
        this.remotes.clear();
        message.payloads.forEach((payload) => {
          if (payload.clientId !== this.localPresence.clientId) {
            this.remotes.set(payload.clientId, toRemotePresence(payload));
          }
        });
        this.emitPresence();
        return;
      }

      this.remotes.delete(message.clientId);
      this.emitPresence();
    });

    this.socket.addEventListener('close', () => {
      this.socket = null;
      this.setStatus('disconnected');
      this.scheduleReconnect();
    });

    this.socket.addEventListener('error', () => {
      this.socket?.close();
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) {
      return;
    }

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 1500);
  }

  private send(message: WireMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.socket.send(JSON.stringify(message));
  }

  private emitPresence(): void {
    const values = [...this.remotes.values()];
    this.presenceListeners.forEach((listener) => listener(values));
  }

  private setStatus(status: Status): void {
    this.status = status;
    this.statusListeners.forEach((listener) => listener(status));
  }
}
