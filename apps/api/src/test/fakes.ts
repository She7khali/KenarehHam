import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { PublishSource, VoiceAdmin } from '../livekit';
import type { PushResult, PushSender, PushTarget, Vapid } from '../push';

/** Builds a multipart/form-data body with one file field (what browsers send for FormData). */
export function multipartFile(filename: string, data: Buffer, contentType = 'application/octet-stream', field = 'file') {
  const boundary = `----kn${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { payload: Buffer.concat([head, data, tail]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

export interface FakeClamd {
  port: number;
  /** number of files scanned so far */
  scans: () => number;
  /** make the next connections fail/hang */
  setBroken: (v: boolean) => void;
  close: () => Promise<void>;
}

/**
 * A tiny clamd: understands PING and INSTREAM. Any stream containing the text "EICAR" is "infected".
 * Same wire protocol as the real daemon (length-prefixed chunks, zero-length chunk ends the stream).
 */
export async function startFakeClamd(): Promise<FakeClamd> {
  let scans = 0;
  let broken = false;
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    if (broken) {
      socket.destroy();
      return;
    }
    let buf = Buffer.alloc(0);
    let mode: 'cmd' | 'stream' = 'cmd';
    const data: Buffer[] = [];
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (mode === 'cmd') {
          const i = buf.indexOf(0);
          if (i < 0) return;
          const cmd = buf.subarray(0, i).toString();
          buf = buf.subarray(i + 1);
          if (cmd === 'zPING') {
            socket.end('PONG\0');
            return;
          }
          if (cmd === 'zINSTREAM') mode = 'stream';
        } else {
          if (buf.length < 4) return;
          const len = buf.readUInt32BE(0);
          if (len === 0) {
            scans++;
            const infected = Buffer.concat(data).includes('EICAR');
            socket.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
            return;
          }
          if (buf.length < 4 + len) return;
          data.push(buf.subarray(4, 4 + len));
          buf = buf.subarray(4 + len);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    scans: () => scans,
    setBroken: (v) => {
      broken = v;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Records what the API asks LiveKit to do; can be made to fail like an unreachable server. */
export class FakeVoiceAdmin implements VoiceAdmin {
  calls: Array<{ op: 'sources' | 'disconnect'; room: string; identity: string; sources?: PublishSource[] }> = [];
  broken = false;

  async setPublishSources(room: string, identity: string, sources: PublishSource[]): Promise<void> {
    if (this.broken) throw new Error('livekit unreachable');
    this.calls.push({ op: 'sources', room, identity, sources });
  }
  async disconnect(room: string, identity: string): Promise<void> {
    if (this.broken) throw new Error('livekit unreachable');
    this.calls.push({ op: 'disconnect', room, identity });
  }
  reset() {
    this.calls = [];
    this.broken = false;
  }
}

/** Records what would be pushed instead of calling the browser vendors. */
export class FakePushSender implements PushSender {
  sent: Array<{ target: PushTarget; payload: string; ttlSec: number; urgency: string }> = [];
  /** answer every send with this result */
  result: PushResult = 'ok';
  async send(target: PushTarget, payload: string, _vapid: Vapid, opts: { ttlSec: number; urgency: 'normal' | 'high' }): Promise<PushResult> {
    this.sent.push({ target, payload, ttlSec: opts.ttlSec, urgency: opts.urgency });
    return this.result;
  }
  reset() {
    this.sent = [];
    this.result = 'ok';
  }
  /** decoded payloads, newest last */
  get payloads(): Array<{ kind: string; title: string; body: string; url: string; tag: string }> {
    return this.sent.map((s) => JSON.parse(s.payload));
  }
}
