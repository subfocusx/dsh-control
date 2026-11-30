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

import { runCheckQuery, runPlanQuery, type BridgeDeps } from './cli-bridge.ts';
import type { PlanReport } from '../../src/lib/plan-report.ts';
import { buildOverview, type ScreenModel } from './view.ts';

/**
 * Wire arguments of {@link DshControlService.overview}, by parameter name.
 *
 * Every field is optional: the page calls `overview()` with none of them, and the
 * CLI then uses its own defaults.
 */
export type OverviewRequest = {
  preset?: string | null;
  ledger?: string | null;
  profile?: string | null;
};

/** The plan answer: the CLI's plan document, or the bridge failure verbatim. */
export type PlanAnswer =
  | { ok: true; value: PlanReport }
  | { ok: false; error: { code: string; message: string; command?: string; stderr?: string } };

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
   *
   * The parameters are positional on purpose: the typert gateway discovers a
   * source-mode method by reading its JavaScript signature, and refuses an object
   * parameter, a default or a rest argument ("must use unique identifier
   * parameters"). `overview(request = {})` would therefore mount and then fail
   * every call with `gateway/signature-invalid`.
   * @param preset - report only this preset (`check --preset`).
   * @param ledger - measured journal (`check --ledger`); absent uses the default.
   * @param profile - profile name (`check --profile`); absent uses the CLI default.
   * @returns the screen model, or the bridge failure verbatim.
   */
  overview(preset?: string | null, ledger?: string | null, profile?: string | null): Promise<OverviewAnswer> {
    const deps: BridgeDeps = { env: process.env };
    return runCheckQuery(
      { preset: preset ?? null, ledger: ledger ?? null, profile: profile ?? null },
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

  /**
   * Plan one control action. **Plan only**: the bridge builds a whitelisted argv
   * that never contains `--apply`, and any write flag in the arguments is refused
   * with `write-forbidden` before a process is started.
   *
   * The parameters are positional for the same reason as in {@link overview}: the
   * gateway reads the runtime signature and refuses an object parameter, a
   * default or a rest argument.
   * @param preset - preset id as `check` reports it.
   * @param action - `mcp-hidden` | `mcp-available` | `skill-grant` | `skill-revoke` | `skill-catalog`.
   * @param value - skill name, catalogue directory, or an empty string.
   * @returns the plan document, or the refusal/failure verbatim.
   */
  plan(preset: string, action: string, value: string): Promise<PlanAnswer> {
    const deps: BridgeDeps = { env: process.env };
    return runPlanQuery({ preset, action, value }, deps).then((result) => {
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
      const report = result.report as PlanReport | null;
      if (report === null || typeof report !== 'object' || Array.isArray(report)) {
        return {
          ok: false as const,
          error: {
            code: 'invalid-plan',
            message: 'CLI вернул не план: ожидался объект с полями readOnly, diff и wouldWrite',
            command: result.invocation.command,
          },
        };
      }
      return { ok: true as const, value: report };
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
markRemoteEndpoint(DshControlService.prototype, 'plan');

/**
 * Mount the read-only service on the host.
 * @param ctx - Host context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(DshControlService);
}
