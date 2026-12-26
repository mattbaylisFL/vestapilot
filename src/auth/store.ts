/**
 * Owner sessions, OAuth clients, authorization codes and access tokens.
 *
 * All of it lives in the Durable Object's own SQLite database, which is what
 * lets a deployment be a single resource. Every method here is synchronous:
 * the SQL API does not yield, so a read followed by a write cannot interleave
 * with another request, and "claim this code exactly once" needs no locking.
 * Callers hash tokens before they get here; nothing in these tables is usable
 * as a credential if the storage were ever read.
 */

export const AGENT_SCOPE = 'board:post';

const CODE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** Client registration is open by design, so it is bounded instead. */
const MAX_CLIENTS = 200;
const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60_000;
const MAX_TOKENS = 100;

export interface RegisteredClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

export interface TokenInfo {
  id: string;
  kind: 'oauth' | 'manual';
  label: string;
  clientId: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface CodeGrant {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
}

export class AuthStore {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tokens (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        client_id TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
    `);
  }

  // --- owner sessions -------------------------------------------------------

  createSession(sessionHash: string, now: number): void {
    this.sql.exec(`DELETE FROM sessions WHERE expires_at <= ?`, now);
    this.sql.exec(
      `INSERT INTO sessions (session_hash, expires_at) VALUES (?, ?)`,
      sessionHash,
      now + SESSION_TTL_MS,
    );
  }

  sessionValid(sessionHash: string, now: number): boolean {
    return (
      this.sql
        .exec(`SELECT 1 FROM sessions WHERE session_hash = ? AND expires_at > ?`, sessionHash, now)
        .toArray().length === 1
    );
  }

  deleteSession(sessionHash: string): void {
    this.sql.exec(`DELETE FROM sessions WHERE session_hash = ?`, sessionHash);
  }

  deleteAllSessions(): void {
    this.sql.exec(`DELETE FROM sessions`);
  }

  // --- OAuth clients --------------------------------------------------------

  registerClient(client: RegisteredClient, now: number): boolean {
    // Drop registrations that never led to a token. A client that registered
    // and was approved keeps its row for as long as its token lives.
    this.sql.exec(
      `DELETE FROM oauth_clients
        WHERE created_at < ?
          AND client_id NOT IN (SELECT client_id FROM tokens WHERE client_id IS NOT NULL)`,
      now - UNUSED_CLIENT_TTL_MS,
    );
    const count = this.sql.exec(`SELECT COUNT(*) AS n FROM oauth_clients`).one().n as number;
    if (count >= MAX_CLIENTS) return false;

    this.sql.exec(
      `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)`,
      client.clientId,
      client.clientName,
      JSON.stringify(client.redirectUris),
      now,
    );
    return true;
  }

  getClient(clientId: string): RegisteredClient | null {
    const row = this.sql
      .exec(`SELECT client_id, client_name, redirect_uris FROM oauth_clients WHERE client_id = ?`, clientId)
      .toArray()[0];
    if (!row) return null;
    return {
      clientId: row.client_id as string,
      clientName: row.client_name as string,
      redirectUris: JSON.parse(row.redirect_uris as string) as string[],
    };
  }

  // --- authorization codes --------------------------------------------------

  issueCode(codeHash: string, grant: CodeGrant, now: number): void {
    this.sql.exec(`DELETE FROM oauth_codes WHERE expires_at <= ?`, now);
    this.sql.exec(
      `INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
      codeHash,
      grant.clientId,
      grant.redirectUri,
      grant.codeChallenge,
      now + CODE_TTL_MS,
    );
  }

  /**
   * Take a code out of the table, whatever happens next.
   *
   * A code is single use: one that fails any later check (wrong client, wrong
   * redirect, bad verifier) is spent all the same, so a stolen code cannot be
   * retried with guesses.
   */
  claimCode(codeHash: string, now: number): CodeGrant | null {
    const row = this.sql
      .exec(
        `DELETE FROM oauth_codes WHERE code_hash = ? AND expires_at > ?
         RETURNING client_id, redirect_uri, code_challenge`,
        codeHash,
        now,
      )
      .toArray()[0];
    if (!row) return null;
    return {
      clientId: row.client_id as string,
      redirectUri: row.redirect_uri as string,
      codeChallenge: row.code_challenge as string,
    };
  }

  // --- access tokens --------------------------------------------------------

  addToken(
    tokenHash: string,
    kind: TokenInfo['kind'],
    label: string,
    clientId: string | null,
    now: number,
  ): boolean {
    const count = this.sql.exec(`SELECT COUNT(*) AS n FROM tokens`).one().n as number;
    if (count >= MAX_TOKENS) return false;
    this.sql.exec(
      `INSERT INTO tokens (id, token_hash, kind, label, client_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      tokenHash,
      kind,
      label,
      clientId,
      now,
    );
    return true;
  }

  /** True when the hash belongs to a live token. Records the use. */
  resolveToken(tokenHash: string, now: number): boolean {
    const row = this.sql
      .exec(`UPDATE tokens SET last_used_at = ? WHERE token_hash = ? RETURNING id`, now, tokenHash)
      .toArray()[0];
    return row !== undefined;
  }

  listTokens(): TokenInfo[] {
    return this.sql
      .exec(
        `SELECT id, kind, label, client_id, created_at, last_used_at FROM tokens ORDER BY created_at DESC`,
      )
      .toArray()
      .map((row) => ({
        id: row.id as string,
        kind: row.kind as TokenInfo['kind'],
        label: row.label as string,
        clientId: (row.client_id as string | null) ?? null,
        createdAt: row.created_at as number,
        lastUsedAt: (row.last_used_at as number | null) ?? null,
      }));
  }

  revokeTokenById(id: string): boolean {
    return this.sql.exec(`DELETE FROM tokens WHERE id = ? RETURNING id`, id).toArray().length > 0;
  }

  revokeTokenByHash(tokenHash: string): boolean {
    return (
      this.sql.exec(`DELETE FROM tokens WHERE token_hash = ? RETURNING id`, tokenHash).toArray().length > 0
    );
  }
}
