import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectionString } from './client';

const URL_NO_PASSWORD = 'postgres://kenareham@postgres:5432/kenareham';

describe('connectionString', () => {
  it('shows why the password must be inside the URL: node-postgres drops a separate one', () => {
    const lost = new pg.Client({ connectionString: URL_NO_PASSWORD, password: 'secret' });
    expect(lost.password).not.toBe('secret'); // this is the bug that broke the first real-server start
    const kept = new pg.Client({ connectionString: connectionString(URL_NO_PASSWORD, 'secret') });
    expect(kept.password).toBe('secret');
    expect(kept.user).toBe('kenareham');
    expect(kept.host).toBe('postgres');
    expect(kept.database).toBe('kenareham');
  });

  it('encodes special characters and leaves an explicit URL password alone', () => {
    const c = new pg.Client({ connectionString: connectionString(URL_NO_PASSWORD, 'p@ss:w/rd#1') });
    expect(c.password).toBe('p@ss:w/rd#1');
    expect(c.host).toBe('postgres');
    const given = new pg.Client({ connectionString: connectionString('postgres://u:fromurl@h:5432/d', 'other') });
    expect(given.password).toBe('fromurl');
  });

  it('returns the URL unchanged without a password', () => {
    expect(connectionString(URL_NO_PASSWORD, undefined)).toBe(URL_NO_PASSWORD);
  });
});
