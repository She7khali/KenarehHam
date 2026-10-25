import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import type { Msg } from '../api';
import { useAuth } from '../auth';
import { useSocket } from '../socket';
import { chime, readSounds, shouldChime, viewingChannel } from '../sounds';

/** Plays the message chime for direct messages, mentions and (if chosen) channel messages; see sounds.ts. */
export function SoundEvents() {
  const { socket } = useSocket();
  const { user } = useAuth();
  const loc = useLocation();
  const where = useRef<string | null>(null);
  where.current = viewingChannel(loc.pathname);

  useEffect(() => {
    if (!socket || !user) return;
    const play = (e: { kind: 'dm' | 'mention' | 'channel'; channelId: string; authorId?: string }) => {
      if (shouldChime(readSounds(), e, { me: user.id, viewingChannelId: where.current, visible: document.visibilityState === 'visible' })) chime();
    };
    const onDm = (p: { channelId: string; authorId: string }) => play({ kind: 'dm', channelId: p.channelId, authorId: p.authorId });
    const onMention = (p: { channelId: string; serverId: string | null }) => p.serverId && play({ kind: 'mention', channelId: p.channelId }); // in conversations the dm event already counts
    const onNew = (m: Msg) => play({ kind: 'channel', channelId: m.channelId, authorId: m.author.id });
    socket.on('dm.activity', onDm);
    socket.on('mention', onMention);
    socket.on('message.new', onNew);
    return () => {
      socket.off('dm.activity', onDm);
      socket.off('mention', onMention);
      socket.off('message.new', onNew);
    };
  }, [socket, user]);
  return null;
}
