import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { generateIdentity, importPrivate, lockBackup, openBackup, publicKeyOf, type Backup } from '@kenareham/shared/src/e2ee';
import { api } from '../api';
import { useAuth } from '../auth';
import { ConversationCrypto, type ConversationInfo } from './conversation';
import { deleteDeviceKey, loadDeviceKey, saveDeviceKey, type DeviceKey } from './keystore';

export interface MyIdentity {
  publicKey: string;
  keyVersion: number;
  backup: Backup;
  createdAt: string;
}

/**
 *  - off: never set up on this account
 *  - locked: set up, but this browser does not hold the private key (new device, or signed out since)
 *  - ready: this browser can read and write encrypted conversations
 */
export type E2eeStatus = 'loading' | 'off' | 'locked' | 'ready';

interface E2eeState {
  status: E2eeStatus;
  identity: MyIdentity | null;
  /** false when the browser could not store the key (it is then forgotten on reload) */
  remembered: boolean;
  /** first setup: returns nothing, the caller already showed the recovery key or knows the passphrase */
  setup: (kind: Backup['kind'], secret: string) => Promise<void>;
  /** throws Error('wrong_secret') when the recovery key or passphrase does not open the backup */
  unlock: (secret: string) => Promise<void>;
  /** lost recovery key: new keys (older encrypted messages can no longer be read by me) */
  reset: (password: string, kind: Backup['kind'], secret: string) => Promise<void>;
  /** remove the key from this browser only */
  lock: () => Promise<void>;
  /** the conversation's crypto, while this browser is ready */
  conversation: (channelId: string) => ConversationCrypto | null;
}

const Ctx = createContext<E2eeState | null>(null);

const transport = {
  info: (id: string) => api.get<ConversationInfo>(`/api/dms/${id}/e2ee`),
  rotate: (id: string, body: unknown) => api.post(`/api/dms/${id}/e2ee/rotate`, body),
};

export function E2eeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const userId = user?.id ?? null;
  const mineQ = useQuery({
    queryKey: ['e2ee', 'me', userId],
    queryFn: () => api.get<{ identity: MyIdentity | null }>('/api/me/e2ee'),
    enabled: !!userId,
    staleTime: 60_000,
  });
  const [device, setDevice] = useState<DeviceKey | null | undefined>(undefined);
  const [remembered, setRemembered] = useState(true);
  const conversations = useRef(new Map<string, ConversationCrypto>());
  const identity = mineQ.data?.identity ?? null;

  // what this browser holds; a key that no longer matches the account (reset elsewhere) is dropped
  useEffect(() => {
    let cancelled = false;
    setDevice(undefined);
    if (!userId) return;
    void loadDeviceKey(userId).then((k) => !cancelled && setDevice(k));
    return () => {
      cancelled = true;
    };
  }, [userId]);
  useEffect(() => {
    if (!userId || !device || !mineQ.isSuccess) return;
    if (!identity || identity.publicKey !== device.publicKey || identity.keyVersion !== device.keyVersion) {
      void deleteDeviceKey(userId);
      setDevice(null);
    }
  }, [userId, device, identity, mineQ.isSuccess]);

  // a different key (or none) means different conversation objects
  useEffect(() => conversations.current.clear(), [device]);

  const status: E2eeStatus = !userId || mineQ.isLoading || device === undefined ? 'loading' : !identity ? 'off' : device && device.publicKey === identity.publicKey ? 'ready' : 'locked';

  const keep = useCallback(
    async (k: DeviceKey, mine?: MyIdentity) => {
      // the account's key first, so the check above never sees the new device key next to the old account key
      if (mine) qc.setQueryData(['e2ee', 'me', k.userId], { identity: mine });
      setRemembered(await saveDeviceKey(k));
      setDevice(k);
    },
    [qc],
  );

  const setup = useCallback(
    async (kind: Backup['kind'], secret: string) => {
      if (!userId) return;
      const ident = await generateIdentity();
      const backup = await lockBackup(ident.pkcs8, secret, kind, userId);
      const res = await api.post<{ identity: MyIdentity }>('/api/me/e2ee', { publicKey: ident.publicKey, backup });
      await keep({ userId, publicKey: ident.publicKey, keyVersion: res.identity.keyVersion, privateKey: ident.privateKey }, res.identity);
    },
    [userId, keep],
  );

  const unlock = useCallback(
    async (secret: string) => {
      if (!userId || !identity) return;
      let pkcs8: Uint8Array;
      try {
        pkcs8 = await openBackup(identity.backup, secret, userId);
      } catch {
        throw new Error('wrong_secret');
      }
      if ((await publicKeyOf(pkcs8)) !== identity.publicKey) throw new Error('wrong_secret'); // a backup that does not match the published key
      await keep({ userId, publicKey: identity.publicKey, keyVersion: identity.keyVersion, privateKey: await importPrivate(pkcs8) });
    },
    [userId, identity, keep],
  );

  const reset = useCallback(
    async (password: string, kind: Backup['kind'], secret: string) => {
      if (!userId) return;
      const ident = await generateIdentity();
      const backup = await lockBackup(ident.pkcs8, secret, kind, userId);
      const res = await api.post<{ identity: MyIdentity }>('/api/me/e2ee/reset', { password, publicKey: ident.publicKey, backup });
      await keep({ userId, publicKey: ident.publicKey, keyVersion: res.identity.keyVersion, privateKey: ident.privateKey }, res.identity);
    },
    [userId, keep],
  );

  const lock = useCallback(async () => {
    if (!userId) return;
    await deleteDeviceKey(userId);
    setDevice(null);
  }, [userId]);

  const conversation = useCallback(
    (channelId: string) => {
      if (status !== 'ready' || !device) return null;
      let c = conversations.current.get(channelId);
      if (!c) {
        c = new ConversationCrypto(channelId, device, transport);
        conversations.current.set(channelId, c);
      }
      return c;
    },
    [status, device],
  );

  const value = useMemo<E2eeState>(() => ({ status, identity, remembered, setup, unlock, reset, lock, conversation }), [status, identity, remembered, setup, unlock, reset, lock, conversation]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useE2ee(): E2eeState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useE2ee outside E2eeProvider');
  return v;
}
