import * as Y from 'yjs';
import type { CollaborationStatus, RemotePresence, SelectionRange } from '../types';
import { createLocalPresence, toRemotePresence, type PresencePayload } from './presence';
import { YDocBinding } from './yjs-binding';

const encode = (update: Uint8Array): number[] => Array.from(update);
const decode = (update: number[]): Uint8Array => Uint8Array.from(update);

type WireMessage =
  | { type: 'sync'; update: number[] }
  | { type: 'sync-init'; update: number[] }
  | { type: 'presence'; payload: PresencePayload }
  | { type: 'presence-sync'; payloads: PresencePayload[] }
  | { type: 'presence-remove'; clientId: number };

type PresenceListener = (presences: RemotePresence[]) => void;
type StatusListener = (status: CollaborationStatus) => void;

type CollaborationClientOptions = {
  autoConnect?: boolean;
  onFirstSync?: () => void;
};

export class CollaborationClient {
  readonly localPresence: RemotePresence;

  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private readonly remotes = new Map<number, RemotePresence>();
  private readonly presenceListeners = new Set<PresenceListener>();
  private readonly statusListeners = new Set<StatusListener>();
  private readonly docUpdateHandler: (update: Uint8Array, origin: unknown) => void;
  private status: CollaborationStatus;
  private initialized = false;
  private destroyed = false;

  constructor(
    private readonly binding: YDocBinding,
    private readonly roomId: string,
    private readonly endpoint: string,
    private readonly options: CollaborationClientOptions = {},
  ) {
    this.status = 'connecting';
    this.localPresence = createLocalPresence(binding.ydoc.clientID);
    this.docUpdateHandler = (update, origin) => {
      if (!this.binding.isLocalOrigin(origin) || !this.initialized) {
        return;
      }

      this.send({ type: 'sync', update: encode(update) });
    };

    this.binding.ydoc.on('update', this.docUpdateHandler);
    if (this.options.autoConnect !== false) {
      this.connect();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.initialized = false;

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.binding.ydoc.off('update', this.docUpdateHandler);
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
    if (!this.initialized) {
      return;
    }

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

  connect(): void {
    if (this.destroyed) {
      return;
    }

    if (this.socket && this.socket.readyState !== WebSocket.CLOSED) {
      return;
    }

    this.initialized = false;
    this.setStatus('connecting');
    this.socket = new WebSocket(`${this.endpoint}?room=${encodeURIComponent(this.roomId)}`);

    this.socket.addEventListener('open', () => {
      this.setStatus('connected');
    });

    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as WireMessage;

      if (message.type === 'sync-init') {
        const remoteUpdate = decode(message.update);
        const remoteStateVector = Y.encodeStateVectorFromUpdate(remoteUpdate);
        this.binding.applyRemoteUpdate(remoteUpdate);

        const missing = Y.encodeStateAsUpdate(this.binding.ydoc, remoteStateVector);
        if (missing.length > 0) {
          this.send({ type: 'sync', update: encode(missing) });
        }

        this.initialized = true;
        this.updateSelection(this.localPresence.selection);
        this.options.onFirstSync?.();
        return;
      }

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
    if (this.destroyed || this.reconnectTimer !== null) {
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

  private setStatus(status: CollaborationStatus): void {
    this.status = status;
    this.statusListeners.forEach((listener) => listener(status));
  }
}
