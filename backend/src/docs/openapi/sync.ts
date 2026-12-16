import { isCloud } from "../../shared/runtimeMode";
import { appError, bearerAuth, dateTime, jsonBody, okMessage, ref, responses, type Schema } from "./common";

const anyDoc: Schema = { type: "object", additionalProperties: true, description: "A document in MongoDB Extended JSON (ids as `{ \"$oid\": ... }`, dates as `{ \"$date\": ... }`)." };
const docsByCollection: Schema = {
  type: "object",
  description: "Documents keyed by collection: games, collections, reviews, notes, playSessions, activities, feedback.",
  additionalProperties: { type: "array", items: anyDoc },
};

export const syncSchemas: Record<string, Schema> = {
  SyncStatus: {
    type: "object",
    required: ["available", "linked", "pending"],
    properties: {
      available: { type: "boolean", description: "This build can reach RoninArc Cloud." },
      linked: { type: "boolean", description: "This account syncs with a RoninArc Cloud account." },
      cloudUsername: { type: ["string", "null"], description: "The cloud account's internal handle." },
      cloudEmail: { type: ["string", "null"], description: "The email this PC signs in to the cloud with (\"Syncing as ...\")." },
      lastSyncAt: { oneOf: [dateTime, { type: "null" }] },
      lastError: { type: ["string", "null"], description: "Why the last sync didn't finish, in plain words (e.g. offline)." },
      needsSignIn: { type: "boolean", description: "The cloud refused this PC's session (password changed elsewhere): sign in again." },
      pending: {
        type: "object",
        required: ["changes", "deletes"],
        properties: { changes: { type: "integer", minimum: 0 }, deletes: { type: "integer", minimum: 0 } },
      },
    },
  },
  SyncPushRequest: {
    type: "object",
    properties: {
      clientNow: {
        ...dateTime,
        description:
          "The sender's clock when it sent this push (optional; PCs before 3.0.0 don't send it). The cloud shifts the times in this push by the difference to its own clock (ignored beyond 24 hours), so a device whose clock is off still compares fairly with the phone.",
      },
      changes: docsByCollection,
      deletes: {
        type: "array",
        items: {
          type: "object",
          required: ["coll", "id", "deletedAt"],
          properties: { coll: { type: "string" }, id: { type: "string" }, deletedAt: { type: "string" } },
        },
      },
    },
  },
  SyncPushResult: {
    type: "object",
    required: ["accepted", "rejected", "remapped", "deletesAccepted"],
    properties: {
      accepted: { type: "object", additionalProperties: { type: "array", items: { type: "object", properties: { id: { type: "string" }, updatedAt: { type: "string" } } } } },
      rejected: { ...docsByCollection, description: "The cloud's newer version of changes it didn't take; the device should apply them." },
      remapped: {
        type: "array",
        description: "Ids merged into an existing document (the same game added on two devices).",
        items: { type: "object", required: ["coll", "from", "to"], properties: { coll: { type: "string" }, from: { type: "string" }, to: { type: "string" } } },
      },
      deletesAccepted: { type: "array", items: { type: "string" } },
    },
  },
  SyncPullResult: {
    type: "object",
    required: ["serverTime", "cursor", "hasMore", "changes", "deletes", "user"],
    properties: {
      serverTime: dateTime,
      cursor: { ...dateTime, description: "Pass back as `since` on the next pull." },
      hasMore: { type: "boolean" },
      changes: docsByCollection,
      deletes: { type: "array", items: { type: "object", properties: { coll: { type: "string" }, id: { type: "string" }, deletedAt: { type: "string" } } } },
      user: {
        type: "object",
        description: "The account's name, email and password hash, so a linked PC can sign in offline.",
        properties: {
          id: { type: "string" },
          username: { type: "string" },
          displayName: { type: ["string", "null"] },
          email: { type: ["string", "null"] },
          passwordHash: { type: "string" },
        },
      },
    },
  },
  ForgotPasswordRequest: {
    type: "object",
    required: ["identifier"],
    properties: { identifier: { type: "string", description: "The account's email address.", example: "ronin@example.com" } },
  },
  ResetPasswordRequest: {
    type: "object",
    required: ["token", "password"],
    properties: { token: { type: "string", description: "From the emailed link." }, password: { type: "string", minLength: 8, format: "password" } },
  },
};

const tags = ["Sync"];
const rateLimited = appError("Too many attempts from this network; try again later.", "Too many reset requests. Try again in a few minutes.");
const statusResponse = (description: string) => ({ description, content: { "application/json": { schema: ref("SyncStatus") } } });

const forgotPassword = {
  "/auth/forgot-password": {
    post: {
      tags: ["Auth"],
      summary: "Email a password reset link",
      description:
        "Emails a single-use link (valid 30 minutes) to the account with this email. Always answers the same way, so it can't reveal who has an account. On a PC, accounts that sync with RoninArc Cloud reset through the cloud.",
      requestBody: jsonBody(ref("ForgotPasswordRequest"), { identifier: "ronin@example.com" }),
      responses: {
        200: okMessage("Sent if an account matches.", "If an account matches, we've emailed a link to reset its password. Check your inbox (and spam)."),
        400: appError("No email given.", "Enter your email address."),
        429: rateLimited,
        502: appError("RoninArc Cloud failed (on a PC).", "Couldn't ask RoninArc Cloud for a reset link."),
        503: appError("RoninArc Cloud isn't reachable or set up (on a PC).", "Couldn't reach RoninArc Cloud. Check your internet connection and try again."),
      },
    },
  },
};

const cloudPaths = {
  ...forgotPassword,
  "/auth/reset-password": {
    get: {
      tags: ["Auth"],
      summary: "The page a reset link opens",
      description: "A small HTML form that sets the new password through `POST /auth/reset-password`.",
      responses: { 200: { description: "The reset form.", content: { "text/html": { schema: { type: "string" } } } } },
    },
    post: {
      tags: ["Auth"],
      summary: "Set a new password from a reset link",
      description: "Single use. Signs every device out (their refresh tokens stop working).",
      requestBody: jsonBody(ref("ResetPasswordRequest"), { token: "Vq3…", password: "N3wSecret!" }),
      responses: {
        200: okMessage("Password changed.", "Your password is changed. Sign in with it."),
        400: appError("Expired, used or unknown link; or a password under 8 characters.", "This reset link has expired or was already used. Ask for a new one.", "Use at least 8 characters."),
        429: rateLimited,
      },
    },
  },
  "/sync/register": {
    post: {
      tags,
      summary: "Create a cloud account for a PC's sign-up",
      description:
        "A PC calls this when someone signs up there: the cloud account is made first, with the PC account's id, so the library syncs without renumbering and the email is unique everywhere. Like `POST /auth/register`, but keeps that id. Send `passwordHash` instead of `password` to keep the PC account's password. `username` is the PC account's internal handle, kept when it's free here (PCs before 1.0.3 send only this, as the name too).",
      requestBody: jsonBody(
        {
          type: "object",
          required: ["email"],
          properties: {
            email: { type: "string" },
            displayName: { type: "string" },
            username: { type: "string", description: "The PC account's handle." },
            password: { type: "string", format: "password" },
            passwordHash: { type: "string", description: "The PC account's bcrypt hash (cost 10 to 12). Needs `userId`." },
            userId: { type: "string", description: "The PC account's id." },
          },
        },
        { email: "ronin@example.com", displayName: "Ronin", username: "ronin", password: "Sup3rSecret!", userId: "6a8f00c2b1d3e4f5a6b7c8d9" },
      ),
      responses: {
        201: { description: "Account created and signed in.", content: { "application/json": { schema: { type: "object", properties: { Status: { const: "Success" }, Data: ref("AuthSession") } } } } },
        400: appError("Missing or invalid fields.", "Email and password are required", "Enter a valid email address. You sign in with it, and it's how you reset a forgotten password."),
        409: appError("The email already has an account, or the id is in use.", "An account with this email already exists. Sign in, or reset its password."),
        429: rateLimited,
      },
    },
  },
  "/sync/push": {
    post: {
      tags,
      summary: "Send a device's changes",
      description:
        "Newer change wins (by when it was made, in the cloud's clock: see `clientNow`); the same thing created on two devices is merged and reported in `remapped`. The answer carries the cloud's clock in the `X-RoninArc-Server-Time` header.",
      security: bearerAuth,
      requestBody: jsonBody(ref("SyncPushRequest"), { changes: {}, deletes: [] }),
      responses: {
        200: { description: "What the cloud took.", content: { "application/json": { schema: ref("SyncPushResult") } } },
        401: responses.unauthorized,
        413: appError("Too many changes in one push.", "Too many changes in one push (max 5000)."),
      },
    },
  },
  "/sync/pull": {
    get: {
      tags,
      summary: "Get changes since a cursor",
      security: bearerAuth,
      parameters: [{ name: "since", in: "query", required: false, description: "`cursor` from the previous pull.", schema: { type: "string" } }],
      responses: {
        200: { description: "Changes and deletions since `since`.", content: { "application/json": { schema: ref("SyncPullResult") } } },
        401: responses.unauthorized,
      },
    },
  },
};

const localPaths = {
  ...forgotPassword,
  "/sync/now": {
    post: { tags, summary: "Run one sync cycle now", description: "The app syncs by itself, a minute apart and shortly after a change; this runs a cycle right away (diagnostics and tests). Failures show in `lastError`.", security: bearerAuth, responses: { 200: statusResponse("Synced (or why not)."), 401: responses.unauthorized } },
  },
  "/sync/changes": {
    get: {
      tags,
      summary: "Has a sync brought changes in?",
      description:
        "What the open app window asks every few seconds: `seq` goes up each time a sync round wrote something that came from the cloud (a game changed on the phone, a delete, a merge). A new number means the window should load its lists again. It is kept in memory (a restart starts at 0), answers without a database query of the data, and `linked` is false (or `available` false) when this PC does not sync, so the window can stop asking.",
      security: bearerAuth,
      responses: {
        200: {
          description: "The counter.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["available", "linked", "seq", "at"],
                properties: {
                  available: { type: "boolean", description: "This build has a cloud to sync with." },
                  linked: { type: "boolean", description: "This account syncs with it (and does not need to sign in again)." },
                  seq: { type: "integer", minimum: 0, description: "How many times a sync wrote what came from the cloud since this app started." },
                  at: { type: ["string", "null"], format: "date-time", description: "When it last did, or null if it has not." },
                },
              },
              example: { available: true, linked: true, seq: 3, at: "2026-12-16T10:15:00.000Z" },
            },
          },
        },
        401: responses.unauthorized,
      },
    },
  },
  "/sync/soon": {
    post: {
      tags,
      summary: "Sync now because the window was brought back",
      description:
        "The app window gained focus: start a sync round at once so what was changed on the phone is on screen. Answers right away; the round runs on in the background (see `GET /sync/changes`). Never starts one while a round runs or when any round started in the last 15 seconds, and never for an account that does not sync (`started: false`).",
      security: bearerAuth,
      responses: {
        202: {
          description: "Whether a round was started.",
          content: {
            "application/json": {
              schema: { type: "object", required: ["started"], properties: { started: { type: "boolean" } } },
              example: { started: true },
            },
          },
        },
        401: responses.unauthorized,
      },
    },
  },
  "/sync/status": {
    get: { tags, summary: "This PC's sync state", security: bearerAuth, responses: { 200: statusResponse("Whether this account syncs (every account made on a PC does), the last sync, what's waiting to go up."), 401: responses.unauthorized } },
  },
};

/** The routes this server mode actually serves (the cloud and a PC expose different ones). */
export const syncPaths = () => (isCloud() ? cloudPaths : localPaths);
