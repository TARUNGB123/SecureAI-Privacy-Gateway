import crypto from "node:crypto";
import type express from "express";
import { initDatabase } from "./database.ts";
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "./crypto.ts";
import { logAuditEvent } from "./auditLogger.ts";

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface AuthenticatedRequest extends express.Request {
  user?: AuthenticatedUser;
  sessionTokenHash?: string;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export function hasRegisteredUsers(): boolean {
  const db = initDatabase();
  const row = db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number };
  return Number(row?.count || 0) > 0;
}

export function registerUser(input: {
  email: string;
  name: string;
  password: string;
}): { user: AuthenticatedUser; token: string } {
  const db = initDatabase();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error("Valid email address is required"), { statusCode: 400 });
  }
  if (!name || name.length < 2) {
    throw Object.assign(new Error("Name must be at least 2 characters"), { statusCode: 400 });
  }
  if (!input.password || input.password.length < 8) {
    throw Object.assign(new Error("Password must be at least 8 characters"), { statusCode: 400 });
  }

  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    throw Object.assign(new Error("An account with this email already exists"), {
      statusCode: 409,
    });
  }

  const isFirstUser = !hasRegisteredUsers();
  const userId = `usr_${crypto.randomUUID().slice(0, 12)}`;
  const role = isFirstUser ? "admin" : "analyst";
  const passwordHash = hashPassword(input.password);
  const createdAt = new Date().toISOString();

  db.prepare(
    "INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(userId, email, name, role, passwordHash, createdAt);

  const token = createSessionForUser(userId);
  logAuditEvent({
    userId,
    operationType: "auth_access",
    status: "success",
  });

  return {
    user: { id: userId, email, name, role },
    token,
  };
}

export function loginUser(input: {
  email: string;
  password: string;
}): { user: AuthenticatedUser; token: string } {
  const db = initDatabase();
  const email = input.email.trim().toLowerCase();
  const row = db
    .prepare("SELECT id, email, name, role, password_hash FROM users WHERE email = ?")
    .get(email) as
    | {
        id: string;
        email: string;
        name: string;
        role: string;
        password_hash: string;
      }
    | undefined;

  if (!row || !verifyPassword(input.password, row.password_hash)) {
    logAuditEvent({
      userId: email || "unknown",
      operationType: "auth_access",
      status: "blocked",
      errorCategory: "InvalidCredentials",
    });
    throw Object.assign(new Error("Invalid email or password"), { statusCode: 401 });
  }

  const token = createSessionForUser(row.id);
  logAuditEvent({
    userId: row.id,
    operationType: "auth_access",
    status: "success",
  });

  return {
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    },
    token,
  };
}

function createSessionForUser(userId: string): string {
  const db = initDatabase();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = Date.now();

  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(tokenHash, userId, now + SESSION_TTL_MS, new Date(now).toISOString());

  return token;
}

export function resolveBearerUser(req: express.Request): {
  user: AuthenticatedUser | null;
  tokenHash: string | null;
} {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { user: null, tokenHash: null };
  }
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) return { user: null, tokenHash: null };

  const tokenHash = hashSessionToken(rawToken);
  const db = initDatabase();
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        id: string;
        email: string;
        name: string;
        role: string;
        expires_at: number;
      }
    | undefined;

  if (!row) return { user: null, tokenHash: null };
  if (row.expires_at <= Date.now()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    return { user: null, tokenHash: null };
  }

  return {
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
    },
    tokenHash,
  };
}

export function revokeSession(tokenHash: string): void {
  const db = initDatabase();
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
}

export function optionalAuthMiddleware(
  req: AuthenticatedRequest,
  _res: express.Response,
  next: express.NextFunction
) {
  const { user, tokenHash } = resolveBearerUser(req);
  if (user) {
    req.user = user;
    req.sessionTokenHash = tokenHash || undefined;
  }
  next();
}

export function requireAuthMiddleware(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  const { user, tokenHash } = resolveBearerUser(req);
  if (!user) {
    logAuditEvent({
      userId: "unauthenticated",
      operationType: "blocked_request",
      status: "blocked",
      errorCategory: "AuthenticationRequired",
    });
    return res.status(401).json({
      error: "UnauthorizedError",
      message: "Authentication required. Please sign in to access this operation.",
    });
  }
  req.user = user;
  req.sessionTokenHash = tokenHash || undefined;
  next();
}
