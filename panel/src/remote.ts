/**
 * Host half of the Capabilities panel: one read-only Remote.
 *
 * `dshControl.overview()` runs the CLI's `check`, maps the report through
 * `view.ts` and answers `{ok:true, value}`. A bridge failure is answered as a
 * failure with its code and message: the page then shows a diagnostic block
 * instead of an empty table, because "no presets" and "the CLI broke" must not
 * look the same to the reader.
 *
 * Nothing here writes anything: no file, no settings call, no CLI write command.
 */

import process from 'node:process';

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { Context } from '@deepseek-ai/cordis';

import { runCheckQuery, type BridgeDeps } from './cli-bridge.ts';
import { buildOverview, type ScreenModel } from './view.ts';

/** One overview request: both fields are optional pass-throughs to `check`. */
export type OverviewRequest = {
  preset?: string | null;
  ledger?: string | null;
  profile?: string | null;
};

/** The Remote answer shape (`{ok:true,value}` / `{ok:false,error}`). */
export type OverviewAnswer =
  | { ok: true; value: ScreenModel }
  | { ok: false; error: { code: string; message: string; command?: string; stderr?: string } };

/**
 * Read-only Host service of the panel.
 *
 * `@Remote('overview')` marks `overview` as the endpoint. The marker is applied
 * by {@link markRemoteEndpoint} below instead of by decorator syntax: this
 * package has no build step, and Node's TypeScript support strips types but does
 * not implement decorators, so `@Remote` would be a parse error at load time.
 * The call is the same decorator the shipped packages use, invoked with the
 * method and a standard method-decorator context.
 */
export class DshControlService extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'dshControl');
  }

  /**
   * Read the current capability overview.
   * @param request - optional preset / ledger / profile pass-through to `check`.
   * @returns the screen model, or the bridge failure verbatim.
   */
  overview(request: OverviewRequest = {}): Promise<OverviewAnswer> {
    const deps: BridgeDeps = { env: process.env };
    return runCheckQuery(
      { preset: request.preset ?? null, ledger: request.ledger ?? null, profile: request.profile ?? null },
      deps,
    ).then((result) => {
      if (!result.ok) {
        return {
          ok: false as const,
          error: {
            code: result.error.code,
            message: result.error.message,
            ...(result.error.command === undefined ? {} : { command: result.error.command }),
            ...(result.error.stderr === undefined ? {} : { stderr: result.error.stderr }),
          },
        };
      }
      try {
        return { ok: true as const, value: buildOverview(result.report as never) };
      } catch (error) {
        return {
          ok: false as const,
          error: {
            code: 'invalid-report',
            message: `отчёт check не похож на отчёт панели: ${(error as Error).message}`,
            command: result.invocation.command,
          },
        };
      }
    });
  }
}

/** Context fields the protocol's method decorator reads. */
type RemoteInitializer = (this: unknown) => void;

/**
 * Apply the protocol's own `Remote` decorator to one prototype method.
 *
 * The decorator stores its marker by running an initializer on the decorated
 * class's prototype; calling that initializer with an object whose prototype is
 * the class prototype puts the marker exactly where it would land during
 * construction.
 * @param prototype - class prototype that owns the method.
 * @param method - method name, also the endpoint name.
 */
export function markRemoteEndpoint(prototype: object, method: string): void {
  const initializers: RemoteInitializer[] = [];
  const context = {
    kind: 'method',
    name: method,
    static: false,
    private: false,
    access: { has: () => true, get: (target: Record<string, unknown>) => target[method] },
    addInitializer(initializer: RemoteInitializer) {
      initializers.push(initializer);
    },
  } as unknown as ClassMethodDecoratorContext;
  Remote(method)((prototype as Record<string, unknown>)[method] as never, context);
  const carrier = Object.create(prototype) as object;
  for (const initializer of initializers) initializer.call(carrier);
}

markRemoteEndpoint(DshControlService.prototype, 'overview');

/**
 * Mount the read-only service on the host.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(DshControlService);
}
