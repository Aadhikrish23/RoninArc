import type { ErrorRequestHandler, RequestHandler } from "express";
import AppError from "../shared/errors/AppError";
import { ProblemError } from "./contract";

const TITLES: Record<number, string> = { 400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found", 409: "Conflict", 429: "Too many requests", 502: "Bad gateway", 503: "Service unavailable" };
const codeFor = (status: number) => (TITLES[status] ?? "Error").toLowerCase().replace(/ /g, "_");

/** A message that is really a driver or library error must not reach the person. */
const looksInternal = (text: string) => text.includes("\n") || text.length > 300 || /prisma|invocation|ECONN|ENOTFOUND|SELECT |violates/i.test(text);

/**
 * Many controllers answer errors themselves (`res.status(404).json({ Status, error })`). Those answers become
 * `application/problem+json` here, keeping their own members, so the screens read the same fields as before.
 */
export const problemResponses: RequestHandler = (_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const status = res.statusCode;
    if (status < 400 || String(res.getHeader("content-type") ?? "").includes("problem+json")) return json(body);
    // A 500 is always generic.
    const own = status === 500 || !body || typeof body !== "object" ? {} : (body as Record<string, unknown>);
    const said = [own.error, own.Message, own.message].find((v): v is string => typeof v === "string");
    const internal = said !== undefined && looksInternal(said);
    res.type("application/problem+json");
    return json({
      ...(internal ? {} : own),
      type: `about:blank#${codeFor(status)}`,
      title: TITLES[status] ?? (status >= 500 ? "Internal error" : "Error"),
      status,
      code: codeFor(status),
      detail: said === undefined || internal ? "Something went wrong." : said,
      requestId: String(res.getHeader("x-request-id") ?? ""),
    });
  };
  next();
};

/** The services' own `AppError` as the host understands it: a 4xx keeps its message. */
export const asProblem = (error: unknown): unknown =>
  error instanceof AppError && error.statusCode >= 400 && error.statusCode < 500
    ? new ProblemError(error.statusCode, codeFor(error.statusCode), error.message, TITLES[error.statusCode])
    : error;

export const problemErrors: ErrorRequestHandler = (error, _req, res, next) => {
  // "The game database isn't responding" is written for the person; the host would turn it into a bare 500.
  if (error instanceof AppError && (error.statusCode === 502 || error.statusCode === 503)) {
    res.status(error.statusCode).json({ Status: error.status, error: error.message });
    return;
  }
  next(asProblem(error));
};
