import type { RemotePresence, SelectionRange } from '../types';

const COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#f59f00', '#845ef7', '#15aabf'];
const NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Sigma', 'Omega'];

export const createLocalPresence = (clientId: number): RemotePresence => ({
  clientId,
  name: `${NAMES[clientId % NAMES.length]}-${clientId.toString(36).slice(-2)}`,
  color: COLORS[clientId % COLORS.length],
  selection: null,
  connected: true,
});

export type PresencePayload = {
  clientId: number;
  name: string;
  color: string;
  selection: SelectionRange | null;
};

export const toRemotePresence = (payload: PresencePayload): RemotePresence => ({
  ...payload,
  connected: true,
});
