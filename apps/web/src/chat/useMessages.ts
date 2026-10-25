import { useCallback, useEffect, useReducer, useRef } from 'react';
import { api, type Msg } from '../api';
import { useSocket } from '../socket';

export interface State {
  items: Msg[]; // ascending: oldest first, pending/failed local messages last
  hasMore: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error: string | null;
}

export type Action =
  | { type: 'reset' }
  | { type: 'merge'; items: Msg[]; hasMore?: boolean }
  /** the latest page from the server replaces what was shown from memory (keeps only my unsent messages) */
  | { type: 'refresh'; items: Msg[]; hasMore: boolean }
  | { type: 'older'; items: Msg[]; hasMore: boolean }
  | { type: 'add'; msg: Msg }
  /** `own`: the answer to my own action (personalised: my reactions and votes); otherwise a broadcast */
  | { type: 'update'; msg: Msg; own?: boolean }
  | { type: 'remove'; id: string }
  | { type: 'replace'; tmpId: string; msg: Msg }
  | { type: 'fail'; tmpId: string }
  | { type: 'olderStart' }
  | { type: 'reaction'; messageId: string; emoji: string; userId: string; added: boolean; me: string }
  | { type: 'threadReply'; threadId: string; at: string }
  | { type: 'error'; error: string };

export const initial: State = { items: [], hasMore: false, loading: true, loadingOlder: false, error: null };
const isLocal = (m: Msg) => m.pending || m.failed;

/** Real messages sorted by id (ULIDs sort by time); local pending/failed ones stay at the end. */
export function normalize(list: Msg[]): Msg[] {
  const byId = new Map<string, Msg>();
  for (const m of list) if (!byId.has(m.id)) byId.set(m.id, m);
  const all = [...byId.values()];
  const real = all.filter((m) => !isLocal(m)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...real, ...all.filter(isLocal)];
}

/** Apply a reaction delta: counts are kept in sync live, `me` only changes for my own reactions. */
export function applyReaction(m: Msg, emoji: string, userId: string, added: boolean, me: string): Msg {
  const list = m.reactions.map((r) => ({ ...r }));
  const i = list.findIndex((r) => r.emoji === emoji);
  if (added) {
    if (i >= 0) {
      if (userId === me && list[i].me) return m; // already counted by the optimistic update
      list[i].count += 1;
      if (userId === me) list[i].me = true;
    } else list.push({ emoji, count: 1, me: userId === me });
  } else if (i >= 0) {
    if (userId === me && !list[i].me) return m;
    list[i].count -= 1;
    if (userId === me) list[i].me = false;
    if (list[i].count <= 0) list.splice(i, 1);
  }
  return { ...m, reactions: list };
}

export function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'reset':
      return initial;
    case 'merge':
      return { ...s, items: normalize([...s.items, ...a.items]), hasMore: a.hasMore ?? s.hasMore, loading: false, error: null };
    case 'refresh':
      return { ...s, items: normalize([...a.items, ...s.items.filter(isLocal)]), hasMore: a.hasMore, loading: false, error: null };
    case 'olderStart':
      return { ...s, loadingOlder: true };
    case 'older':
      return { ...s, items: normalize([...a.items, ...s.items]), hasMore: a.hasMore, loadingOlder: false };
    case 'add':
      return { ...s, items: normalize([...s.items, a.msg]) };
    case 'update':
      // broadcasts carry no per-viewer reactions or poll answers: keep ours and take everything else from the update
      return {
        ...s,
        items: s.items.map((m) =>
          m.id !== a.msg.id ? m : a.own ? a.msg : { ...a.msg, reactions: m.reactions, poll: a.msg.poll && m.poll ? { ...a.msg.poll, myVotes: m.poll.myVotes } : a.msg.poll },
        ),
      };
    case 'remove':
      return { ...s, items: s.items.filter((m) => m.id !== a.id) };
    case 'replace':
      return { ...s, items: normalize([...s.items.filter((m) => m.id !== a.tmpId), a.msg]) };
    case 'fail':
      return { ...s, items: s.items.map((m) => (m.id === a.tmpId ? { ...m, pending: false, failed: true } : m)) };
    case 'reaction':
      return { ...s, items: s.items.map((m) => (m.id === a.messageId ? applyReaction(m, a.emoji, a.userId, a.added, a.me) : m)) };
    case 'threadReply':
      return { ...s, items: s.items.map((m) => (m.thread?.id === a.threadId ? { ...m, thread: { ...m.thread, replyCount: m.thread.replyCount + 1, lastReplyAt: a.at } } : m)) };
    case 'error':
      return { ...s, loading: false, loadingOlder: false, error: a.error };
  }
}

// ---- recently opened feeds, kept in memory so switching back shows them at once ----------------------------------------
// (memory only, never stored; emptied on sign-out; the server's answer replaces it a moment later)

const CACHE_FEEDS = 30;
const CACHE_MESSAGES = 100;
const cache = new Map<string, { items: Msg[]; hasMore: boolean }>();

function remember(path: string, items: Msg[], hasMore: boolean) {
  const real = items.filter((m) => !isLocal(m));
  cache.delete(path); // most recent last
  cache.set(path, { items: real.slice(-CACHE_MESSAGES), hasMore: hasMore || real.length > CACHE_MESSAGES });
  while (cache.size > CACHE_FEEDS) cache.delete(cache.keys().next().value!);
}

export function cachedFeed(path: string) {
  return cache.get(path);
}

/** Sign-out: nothing of the previous person stays in memory. */
export function clearMessageCache(): void {
  cache.clear();
}

interface Page {
  items: Msg[]; // newest first
  hasMore: boolean;
}

interface FeedOptions {
  /** REST path of the feed (without query) */
  path: string;
  /** does a live message belong to this feed? */
  accepts: (m: Msg) => boolean;
  /** my user id (to personalise reaction deltas) */
  me: string;
  /** channel-level feeds track thread reply counters on their parent messages */
  trackThreads?: boolean;
  channelId: string;
}

/** History + live updates for one feed: a channel's main timeline, or one thread. */
function useFeed({ path, accepts, me, trackThreads, channelId }: FeedOptions) {
  const [state, dispatch] = useReducer(reducer, initial);
  const { socket, connected } = useSocket();
  const wasConnected = useRef(connected);
  const acceptsRef = useRef(accepts);
  acceptsRef.current = accepts;

  const fetchPage = useCallback(
    async (before?: string): Promise<{ items: Msg[]; hasMore: boolean; thread?: unknown }> => {
      const res = await api.get<Page & { thread?: unknown }>(`${path}?limit=50${before ? `&before=${before}` : ''}`);
      return { items: [...res.items].reverse(), hasMore: res.hasMore, thread: res.thread };
    },
    [path],
  );

  useEffect(() => {
    let cancelled = false;
    dispatch({ type: 'reset' });
    const seen = cache.get(path);
    if (seen) dispatch({ type: 'merge', items: seen.items, hasMore: seen.hasMore }); // shown at once, refreshed below
    fetchPage()
      .then((p) => !cancelled && dispatch({ type: 'refresh', items: p.items, hasMore: p.hasMore }))
      .catch((e) => !cancelled && dispatch({ type: 'error', error: String(e?.message ?? e) }));
    return () => {
      cancelled = true;
    };
  }, [fetchPage, path]);

  // keep the latest state for the next visit
  useEffect(() => {
    if (!state.loading && !state.error) remember(path, state.items, state.hasMore);
  }, [path, state.items, state.hasMore, state.loading, state.error]);

  // After a dropped connection, catch up on whatever we missed.
  useEffect(() => {
    if (connected && !wasConnected.current) void fetchPage().then((p) => dispatch({ type: 'merge', items: p.items }));
    wasConnected.current = connected;
  }, [connected, fetchPage]);

  useEffect(() => {
    if (!socket) return;
    const onNew = (m: Msg) => {
      if (m.channelId !== channelId) return;
      if (acceptsRef.current(m)) dispatch({ type: 'add', msg: m });
      else if (trackThreads && m.threadId) dispatch({ type: 'threadReply', threadId: m.threadId, at: m.createdAt });
    };
    const onUpd = (m: Msg) => acceptsRef.current(m) && dispatch({ type: 'update', msg: m });
    const onDel = (p: { id: string; channelId: string }) => p.channelId === channelId && dispatch({ type: 'remove', id: p.id });
    const onReact = (p: { messageId: string; channelId: string; emoji: string; userId: string; added: boolean }) =>
      p.channelId === channelId && dispatch({ type: 'reaction', messageId: p.messageId, emoji: p.emoji, userId: p.userId, added: p.added, me });
    socket.on('message.new', onNew);
    socket.on('message.update', onUpd);
    socket.on('message.delete', onDel);
    socket.on('reaction.update', onReact);
    return () => {
      socket.off('message.new', onNew);
      socket.off('message.update', onUpd);
      socket.off('message.delete', onDel);
      socket.off('reaction.update', onReact);
    };
  }, [socket, channelId, me, trackThreads]);

  const loadOlder = useCallback(async () => {
    const oldest = state.items.find((m) => !isLocal(m));
    if (!oldest || state.loadingOlder || !state.hasMore) return false;
    dispatch({ type: 'olderStart' });
    try {
      const p = await fetchPage(oldest.id);
      dispatch({ type: 'older', items: p.items, hasMore: p.hasMore });
      return true;
    } catch (e) {
      dispatch({ type: 'error', error: String((e as Error).message) });
      return false;
    }
  }, [fetchPage, state.items, state.loadingOlder, state.hasMore]);

  return { ...state, dispatch, loadOlder };
}

/** A channel's main timeline (thread replies are not part of it). */
export function useChannelMessages(channelId: string, me: string) {
  return useFeed({ path: `/api/channels/${channelId}/messages`, accepts: (m) => m.channelId === channelId && !m.threadId, me, trackThreads: true, channelId });
}

/** The replies inside one thread. */
export function useThreadMessages(threadId: string, channelId: string, me: string) {
  return useFeed({ path: `/api/threads/${threadId}/messages`, accepts: (m) => m.threadId === threadId, me, channelId });
}
