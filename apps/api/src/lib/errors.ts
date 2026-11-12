import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import type { ApiError, ApiErrorCode } from "@glint/shared";
import type { z } from "zod";

export class AppError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (code: ApiErrorCode, message: string, details?: unknown) => new AppError(400, code, message, details);
export const unauthorized = (message = "Missing or invalid bearer token") => new AppError(401, "unauthorized", message);
export const forbidden = (code: ApiErrorCode, message: string) => new AppError(403, code, message);
export const notFound = (code: ApiErrorCode, message: string, details?: unknown) => new AppError(404, code, message, details);
export const conflict = (code: ApiErrorCode, message: string, details?: unknown) => new AppError(409, code, message, details);

export function errorBody(code: ApiErrorCode, message: string, details?: unknown): ApiError {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export function handleError(err: Error, c: Context) {
  if (err instanceof AppError) return c.json(errorBody(err.code, err.message, err.details), err.status);
  if (err instanceof HTTPException) {
    const status = err.status as ContentfulStatusCode;
    const code: ApiErrorCode = status === 400 ? "validation_failed" : status === 401 ? "unauthorized" : "http_error";
    return c.json(errorBody(code, err.message || "Request failed"), status);
  }
  console.error(err);
  return c.json(errorBody("internal_error", "Something went wrong"), 500);
}

/** zValidator that reports failures as 400 `validation_failed` in the ApiError shape. */
export const validate = <T extends z.ZodType, Target extends "json" | "query" | "param">(target: Target, schema: T) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        errorBody(
          "validation_failed",
          "Request validation failed",
          result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        ),
        400,
      );
    }
  });
