import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import type { RequestWithId } from './request-id.js';

const CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'unprocessable',
  426: 'app_update_required',
  429: 'too_many_requests',
  503: 'unavailable',
};

export const codeFor = (status: number) => CODES[status] ?? (status >= 500 ? 'internal_error' : `http_${status}`);

// One error shape for every client: { statusCode, error, message, code, requestId } plus whatever the route added
// (a bulk import's per-row `errors`). `message` stays what it always was (text, or a list for validation errors),
// so the web app keeps working; the app reads `code` and `requestId`.
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<RequestWithId>();
    const requestId = req.id;

    let status = 500;
    let body: Record<string, unknown>;
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      body = typeof response === 'string' ? { statusCode: status, message: response, error: exception.name } : { ...(response as Record<string, unknown>) };
    } else if (isClientError(exception)) {
      // a malformed body, a body that is too large … raised by the HTTP layer itself
      status = exception.status ?? exception.statusCode ?? 400;
      body = { statusCode: status, message: status === 413 ? 'That request is too large.' : 'The request could not be read.', error: 'Bad Request' };
    } else {
      // never show what went wrong inside
      this.logger.error(`[${requestId ?? '-'}] ${exception instanceof Error ? (exception.stack ?? exception.message) : String(exception)}`);
      body = { statusCode: 500, message: 'Something went wrong. Please try again.', error: 'Internal Server Error' };
    }
    if (typeof body.statusCode !== 'number') body.statusCode = status;
    if (typeof body.code !== 'string') body.code = codeFor(status);
    if (requestId) body.requestId = requestId;
    res.status(status).json(body);
  }
}

function isClientError(e: unknown): e is { status?: number; statusCode?: number } {
  const x = e as { status?: unknown; statusCode?: unknown } | null;
  const s = typeof x?.status === 'number' ? x.status : typeof x?.statusCode === 'number' ? x.statusCode : 0;
  return s >= 400 && s < 500;
}
