import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Permission, has } from '@kenareham/shared';
import type { Channel } from '../api';
import { PeopleInRoom, JoinButton, VoiceStage, useRoom } from './VoiceUI';
import { preloadVoice, useVoice } from './VoiceProvider';

/** Main area for a voice channel: who is there and a join button, or the live stage once you joined. */
export function VoiceChannelView({ serverId, channel, onMenu, onMembers }: { serverId: string; channel: Channel; onMenu?: () => void; onMembers?: () => void }) {
  const { t } = useTranslation();
  const v = useVoice();
  const room = useRoom(channel.id);
  const perms = BigInt(channel.permissions);
  const canConnect = has(perms, Permission.Connect);
  const canModerate = has(perms, Permission.MuteMembers);
  const here = v.current?.channelId === channel.id;
  const people = room.data?.participants ?? [];
  const max = room.data?.maxParticipants;
  const target = { channelId: channel.id, title: channel.name, serverId, kind: 'voice' as const };
  // someone who opens a voice channel usually joins it: load the call library meanwhile
  useEffect(() => {
    if (v.enabled && canConnect) void preloadVoice().catch(() => {});
  }, [v.enabled, canConnect]);

  return (
    <>
      <div className="chat-head">
        {onMenu && (
          <button className="small mobile-bar" onClick={onMenu} aria-label={t('chat.channels')}>
            ☰
          </button>
        )}
        <h1 className="gold-text chat-title">🔊 {channel.name}</h1>
        {channel.topic && <span className="topic grow">{channel.topic}</span>}
        <span style={{ marginInlineStart: 'auto' }} className="row">
          {onMembers && (
            <button className="small ghost" onClick={onMembers} aria-label={t('chat.members')} title={t('chat.members')}>
              👥
            </button>
          )}
        </span>
      </div>
      {here ? (
        <VoiceStage channelId={channel.id} canModerate={canModerate} />
      ) : (
        <div className="empty">
          <div>
            <div className="big gold-text">🔊 {channel.name}</div>
            {people.length > 0 ? (
              <>
                <p className="muted">{t('voice.inRoom', { count: people.length })}</p>
                <PeopleInRoom people={people} />
              </>
            ) : (
              <p className="muted">{t('voice.emptyRoom')}</p>
            )}
            {v.error && v.current === null && <p className="alert error">{v.error}</p>}
            {!canConnect ? <p className="muted">{t('voice.noConnect')}</p> : <JoinButton target={target} />}
            {max ? <p className="muted small">{t('voice.limit', { count: max })}</p> : null}
          </div>
        </div>
      )}
    </>
  );
}
