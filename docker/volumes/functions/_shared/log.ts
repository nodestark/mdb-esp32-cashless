// One JSON line per request: {"fn","status","ms",...ctx,"err"?}. Handlers add
// fields to ctx (subdomain, user, seq...) as they learn them, so a failure logs
// how far the request got. Never put secrets (passkey, JWT, payload) in ctx.

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type LogCtx = Record<string, unknown>;

export function serveLogged(fn: string, handler: (req: Request, ctx: LogCtx) => Promise<Response>) {
  Deno.serve(async (req) => {
    const t0 = performance.now();
    const ctx: LogCtx = {};
    let res: Response;
    let err: string | undefined;
    try {
      res = await handler(req, ctx);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      // 5xx = our bug: keep the stack; 4xx = client error: message is enough.
      err = status >= 500 && e instanceof Error && e.stack ? e.stack : message;
      res = new Response(JSON.stringify({ message }), {
        headers: { "Content-Type": "application/json" },
        status,
      });
    }
    const line = JSON.stringify({ fn, method: req.method, status: res.status, ms: Math.round(performance.now() - t0), ...ctx, ...(err ? { err } : {}) });
    if (res.status >= 500) console.error(line); else console.log(line);
    return res;
  });
}
