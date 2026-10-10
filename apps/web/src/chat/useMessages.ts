import { useCallback, useEffect, useReducer, useRef } from 'react';
import { api, type Msg } from '../api';
import { useSocket } from '../socket';

interface State {
  items: Msg[]; // ascending: oldest first, pending/failed local messages last
  hasMore: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error: string | null;
}

type Action =
  | { type: 'reset' }
  | { type: 'merge'; items: Msg[]; hasMore?: boolean }
  | { type: 'older'; items: Msg[]; hasMore: boolean }
  | { type: 'add'; msg: Msg }
  | { type: 'update'; msg: Msg }
  | { type: 'remove'; id: string }
  | { type: 'replace'; tmpId: string; msg: Msg }
  | { type: 'fail'; tmpId: string }
  | { type: 'olderStart' }
  | { type: 'error'; error: string };

const initial: State = { items: [], hasMore: false, loading: true, loadingOlder: false, error: null };
const isLocal = (m: Msg) => m.pending || m.failed;

/** Real messages sorted by id (ULIDs sort by time); local pending/failed ones stay at the end. */
function normalize(list: Msg[]): Msg[] {
  const byId = new Map<string, Msg>();
  for (const m of list) if (!byId.has(m.id)) byId.set(m.id, m);
  const all = [...byId.values()];
  const real = all.filter((m) => !isLocal(m)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...real, ...all.filter(isLocal)];
}

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'reset':
      return initial;
    case 'merge':
      return { ...s, items: normalize([...s.items, ...a.items]), hasMore: a.hasMore ?? s.hasMore, loading: false, error: null };
    case 'olderStart':
      return { ...s, loadingOlder: true };
    case 'older':
      return { ...s, items: normalize([...a.items, ...s.items]), hasMore: a.hasMore, loadingOlder: false };
    case 'add':
      return { ...s, items: normalize([...s.items, a.msg]) };
    case 'update':
      return { ...s, items: s.items.map((m) => (m.id === a.msg.id ? { ...a.msg } : m)) };
    case 'remove':
      return { ...s, items: s.items.filter((m) => m.id !== a.id) };
    case 'replace':
      return { ...s, items: normalize([...s.items.filter((m) => m.id !== a.tmpId), a.msg]) };
    case 'fail':
      return { ...s, items: s.items.map((m) => (m.id === a.tmpId ? { ...m, pending: false, failed: true } : m)) };
    case 'error':
      return { ...s, loading: false, loadingOlder: false, error: a.error };
  }
}

interface Page {
  items: Msg[]; // newest first
  hasMore: boolean;
}

/** History + live updates for one text channel. */
export function useChannelMessages(channelId: string) {
  const [state, dispatch] = useReducer(reducer, initial);
  const { socket, connected } = useSocket();
  const wasConnected = useRef(connected);

  useEffect(() => {
    let cancelled = false;
    dispatch({ type: 'reset' });
    api
      .get<Page>(`/api/channels/${channelId}/messages?limit=50`)
      .then((p) => !cancelled && dispatch({ type: 'merge', items: [...p.items].reverse(), hasMore: p.hasMore }))
      .catch((e) => !cancelled && dispatch({ type: 'error', error: String(e?.message ?? e) }));
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  // After a dropped connection, catch up on whatever we missed.
  useEffect(() => {
    if (connected && !wasConnected.current) {
      void api.get<Page>(`/api/channels/${channelId}/messages?limit=50`).then((p) => dispatch({ type: 'merge', items: [...p.items].reverse() }));
    }
    wasConnected.current = connected;
  }, [connected, channelId]);

  useEffect(() => {
    if (!socket) return;
    const onNew = (m: Msg) => m.channelId === channelId && dispatch({ type: 'add', msg: m });
    const onUpd = (m: Msg) => m.channelId === channelId && dispatch({ type: 'update', msg: m });
    const onDel = (p: { id: string; channelId: string }) => p.channelId === channelId && dispatch({ type: 'remove', id: p.id });
    socket.on('message.new', onNew);
    socket.on('message.update', onUpd);
    socket.on('message.delete', onDel);
    return () => {
      socket.off('message.new', onNew);
      socket.off('message.update', onUpd);
      socket.off('message.delete', onDel);
    };
  }, [socket, channelId]);

  const loadOlder = useCallback(async () => {
    const oldest = state.items.find((m) => !isLocal(m));
    if (!oldest || state.loadingOlder || !state.hasMore) return;
    dispatch({ type: 'olderStart' });
    try {
      const p = await api.get<Page>(`/api/channels/${channelId}/messages?limit=50&before=${oldest.id}`);
      dispatch({ type: 'older', items: [...p.items].reverse(), hasMore: p.hasMore });
    } catch (e) {
      dispatch({ type: 'error', error: String((e as Error).message) });
    }
  }, [channelId, state.items, state.loadingOlder, state.hasMore]);

  return { ...state, dispatch, loadOlder };
}
