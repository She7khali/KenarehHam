import { hash, verify } from '@node-rs/argon2';
import { badRequest } from '../lib/errors';

export interface ArgonParams {
  memoryCost: number;
  timeCost: number;
}

/** Argon2id (the library default algorithm), random salt per hash. */
export class PasswordHasher {
  private dummy?: Promise<string>;

  constructor(private params: ArgonParams) {}

  hash(password: string): Promise<string> {
    return hash(password, { memoryCost: this.params.memoryCost, timeCost: this.params.timeCost, parallelism: 1 });
  }

  async verify(hashed: string, password: string): Promise<boolean> {
    try {
      return await verify(hashed, password);
    } catch {
      return false;
    }
  }

  /** Burn the same CPU as a real check so unknown usernames are not distinguishable by timing. */
  async verifyDummy(password: string): Promise<void> {
    this.dummy ??= this.hash('dummy-password-for-timing-equalization');
    await this.verify(await this.dummy, password);
  }
}

const MIN_LEN = 10;
const MAX_LEN = 128;

export function validatePasswordStrength(password: string, username?: string): void {
  if (password.length < MIN_LEN) throw badRequest('password_too_short', `Password must be at least ${MIN_LEN} characters.`);
  if (password.length > MAX_LEN) throw badRequest('password_too_long', `Password must be at most ${MAX_LEN} characters.`);
  if (/^(.)\1+$/.test(password)) throw badRequest('password_weak', 'Password is too repetitive.');
  if (username && password.toLowerCase().includes(username.toLowerCase()))
    throw badRequest('password_weak', 'Password must not contain your username.');
}
