import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';

interface SocketState {
  socket: Socket | null;
  connected: boolean;
  /** user ids currently online in any server I share with them */
  online: Set<string>;
  markOnline: (ids: string[]) => void;
}

const Ctx = createContext<SocketState>({ socket: null, connected: false, online: new Set(), markOnline: () => {} });

/** One WebSocket per signed-in tab. Authenticated by the same HttpOnly session cookie as the REST API. */
export function SocketProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState<Set<string>>(new Set());

  useEffect(() => {
    // WebSocket first; if a network or proxy blocks it, the same connection runs over ordinary requests instead
    const s = io({ path: '/socket.io', transports: ['websocket', 'polling'], tryAllTransports: true, withCredentials: true, reconnectionDelay: 500, reconnectionDelayMax: 4000 });
    setSocket(s);
    const reportVisibility = () => s.emit('visibility', { visible: document.visibilityState === 'visible' });
    s.on('connect', () => {
      setConnected(true);
      reportVisibility();
    });
    document.addEventListener('visibilitychange', reportVisibility);
    s.on('disconnect', () => setConnected(false));
    s.on('presence', (p: { userId: string; online: boolean }) =>
      setOnline((prev) => {
        if (prev.has(p.userId) === p.online) return prev; // nothing changed: keep the same Set (no re-render)
        const next = new Set(prev);
        if (p.online) next.add(p.userId);
        else next.delete(p.userId);
        return next;
      }),
    );
    // membership changed for me (joined, kicked, server created/deleted/suspended): refresh the rail
    s.on('servers.changed', () => void qc.invalidateQueries({ queryKey: ['servers'] }));
    // someone mentioned me: refresh the rail badges
    s.on('mention', () => void qc.invalidateQueries({ queryKey: ['servers'] }));
    // a conversation got a message, was created, or its people changed: refresh the list (and the open one)
    const dmRefresh = (p?: { channelId?: string }) => {
      void qc.invalidateQueries({ queryKey: ['dms'] });
      if (p?.channelId) void qc.invalidateQueries({ queryKey: ['dm', p.channelId] });
    };
    s.on('dm.activity', dmRefresh);
    s.on('dm.changed', dmRefresh);
    // a friend request was made, answered or withdrawn, or a friendship ended
    s.on('friend.changed', () => void qc.invalidateQueries({ queryKey: ['friends'] }));
    // the administrators published or removed an announcement
    s.on('announcement.changed', () => void qc.invalidateQueries({ queryKey: ['announcement'] }));
    // admins: a new report arrived
    s.on('report.new', () => void qc.invalidateQueries({ queryKey: ['admin'] }));
    s.on('report.resolved', () => void qc.invalidateQueries({ queryKey: ['admin'] }));
    // something changed inside a server I am in: refresh its structure and member list
    s.on('server.changed', (p: { serverId: string }) => {
      void qc.invalidateQueries({ queryKey: ['server', p.serverId] });
      void qc.invalidateQueries({ queryKey: ['members', p.serverId] });
    });
    return () => {
      document.removeEventListener('visibilitychange', reportVisibility);
      s.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, [qc]);

  // Must be referentially stable: components put it in effect dependency lists.
  const markOnline = useCallback(
    (ids: string[]) =>
      setOnline((prev) => {
        if (ids.every((id) => prev.has(id))) return prev;
        return new Set([...prev, ...ids]);
      }),
    [],
  );

  const value = useMemo<SocketState>(() => ({ socket, connected, online, markOnline }), [socket, connected, online, markOnline]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSocket = () => useContext(Ctx);
