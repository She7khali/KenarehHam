import { RoomServiceClient, TrackSource, TwirpError } from 'livekit-server-sdk';

/** What the API needs from the LiveKit server besides minting tokens (tokens are signed locally, no network). */
export interface VoiceAdmin {
  /** Change what a connected participant may publish. An empty list means listen only. */
  setPublishSources(room: string, identity: string, sources: PublishSource[]): Promise<void>;
  /** Throw a participant out of a room. Succeeds when they are not connected. */
  disconnect(room: string, identity: string): Promise<void>;
}

export type PublishSource = 'microphone' | 'camera' | 'screen_share' | 'screen_share_audio';

const SOURCE_ENUM: Record<PublishSource, TrackSource> = {
  camera: TrackSource.CAMERA,
  microphone: TrackSource.MICROPHONE,
  screen_share: TrackSource.SCREEN_SHARE,
  screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO,
};
export const sourceEnum = (s: PublishSource): TrackSource => SOURCE_ENUM[s];

/** Talks to LiveKit's RoomService (Twirp over HTTP), authenticated with the API key and secret. */
export class LiveKitAdmin implements VoiceAdmin {
  private client: RoomServiceClient;

  constructor(apiUrl: string, apiKey: string, apiSecret: string) {
    this.client = new RoomServiceClient(apiUrl, apiKey, apiSecret);
  }

  async setPublishSources(room: string, identity: string, sources: PublishSource[]): Promise<void> {
    try {
      await this.client.updateParticipant(room, identity, undefined, {
        canPublish: sources.length > 0,
        canSubscribe: true,
        canPublishData: false,
        canPublishSources: sources.map(sourceEnum),
      });
    } catch (e) {
      if (isNotFound(e)) return; // not connected (yet): the token they get next time carries the right grants
      throw e;
    }
  }

  async disconnect(room: string, identity: string): Promise<void> {
    try {
      await this.client.removeParticipant(room, identity);
    } catch (e) {
      if (isNotFound(e)) return;
      throw e;
    }
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof TwirpError && (e.code === 'not_found' || e.status === 404);
}
