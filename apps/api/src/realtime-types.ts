/** What services need from the realtime layer (implemented with Socket.IO in realtime.ts). */
export interface Realtime {
  toChannel(channelId: string, event: string, payload: unknown): void;
  toServer(serverId: string, event: string, payload: unknown): void;
  toUser(userId: string, event: string, payload: unknown): void;
  /** Every connected platform admin (owner or admin). */
  toAdmins(event: string, payload: unknown): void;
  /** Every connected person. */
  toEveryone(event: string, payload: unknown): void;
  /** How many different people are connected right now. */
  onlineUserCount(): number;
  /** Re-check every socket's channel subscriptions in this server (after role/overwrite changes). */
  revalidateServer(serverId: string): Promise<void>;
  /** Re-check who may still listen to one channel (a person left a group conversation, it was deleted). */
  revalidateChannel(channelId: string): Promise<void>;
  addUserToServer(userId: string, serverId: string): Promise<void>;
  removeUserFromServer(userId: string, serverId: string): Promise<void>;
  /** Server deleted/suspended: remove every socket from it. */
  dropServer(serverId: string): Promise<void>;
  disconnectSession(sid: string): void;
  onlineUserIds(serverId: string): Promise<string[]>;
  /** Does this person have the app open and visible right now? (then a push notification would only be noise) */
  isUserActive(userId: string): Promise<boolean>;
  close(): Promise<void>;
}

export const noopRealtime: Realtime = {
  toChannel() {},
  toServer() {},
  toUser() {},
  toAdmins() {},
  toEveryone() {},
  onlineUserCount() {
    return 0;
  },
  async revalidateServer() {},
  async revalidateChannel() {},
  async addUserToServer() {},
  async removeUserFromServer() {},
  async dropServer() {},
  disconnectSession() {},
  async onlineUserIds() {
    return [];
  },
  async isUserActive() {
    return false;
  },
  async close() {},
};
