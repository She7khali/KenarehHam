import { connect } from 'node:net';

export interface ScanResult {
  clean: boolean;
  /** malware signature name when infected */
  signature?: string;
}

export interface Scanner {
  /** Throws when the scanner cannot be reached (callers must treat that as "not scanned"). */
  scan(data: Buffer): Promise<ScanResult>;
  ping(): Promise<boolean>;
}

/** Minimal clamd client (INSTREAM protocol over TCP). https://docs.clamav.net/manual/Usage/Scanning.html */
export class ClamdScanner implements Scanner {
  constructor(
    private host: string,
    private port: number,
    private timeoutMs = 30_000,
  ) {}

  private exchange(write: (s: import('node:net').Socket) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      const fail = (e: Error) => {
        socket.destroy();
        reject(e);
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error('clamd timeout')));
      socket.on('error', fail);
      socket.on('data', (d) => chunks.push(d));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim()));
      socket.on('connect', () => write(socket));
    });
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.exchange((s) => s.write('zPING\0'))) === 'PONG';
    } catch {
      return false;
    }
  }

  async scan(data: Buffer): Promise<ScanResult> {
    const reply = await this.exchange((s) => {
      s.write('zINSTREAM\0');
      const CHUNK = 64 * 1024;
      for (let i = 0; i < data.length; i += CHUNK) {
        const part = data.subarray(i, i + CHUNK);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.length);
        s.write(Buffer.concat([len, part]));
      }
      s.write(Buffer.alloc(4)); // zero-length chunk ends the stream
    });
    // "stream: OK" | "stream: Eicar-Test-Signature FOUND" | "INSTREAM size limit exceeded. ERROR"
    if (/ OK$/.test(reply)) return { clean: true };
    const found = /^stream: (.+) FOUND$/.exec(reply);
    if (found) return { clean: false, signature: found[1] };
    throw new Error(`Unexpected clamd reply: ${reply.slice(0, 120)}`);
  }
}
