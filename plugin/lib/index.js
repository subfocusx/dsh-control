/**
 * `dsh-tool-visibility` — per-preset tool masks for DeepSeek Harness.
 *
 * The plugin mounts one `agent/created` listener. For every new agent it reads
 * the composed preset id, expands that preset's glob policy against the tools
 * the agent can see, and narrows them with `agent.ctx.tools.restrict()`. The
 * restriction lives on the agent scope, so it disappears with the agent; this
 * plugin only has to lift its own restrictions when it unloads.
 *
 * The listener runs inside the serial, awaited `agent/created` dispatch: it
 * must never throw, or agent creation fails. Every failure is logged.
 *
 * @module dsh-tool-visibility
 */

                                                  
import {
  createToolVisibility,
  normalizeConfig,
  partitionPolicies,
} from './policy.js'
import { createPromptStripper } from './prompt.js'
             
         
            
         
                   
                    

export const name = 'tool-visibility'
export const inject = ['tools']

                                                            
                                                 

/**
 * Schemastery schema when the harness supplies the package, and an equivalent
 * Standard-Schema fallback otherwise. `@deepseek-ai/schemastery` is not a
 * declared dependency (the plugin ships only the required peer packages), so
 * the fallback keeps a bare `node` checkout loadable while a real deployment
 * always takes the Schemastery path.
 */
const schema   
                
              
                  
                                                                                        
   
  = await (async () => {
  try {
    const module = await import('@deepseek-ai/schemastery')
    const z = (module                         ).default   
                                                                                                                                                                                                                                                                      
                 
    if (z === undefined) throw new Error('no default export')
    return z.object({
      policies: z.dict(z.object({
        allow: z.array(z.string()),
        deny: z.array(z.string()),
        stripMcpPromptSection: z.boolean(),
      })).default({}),
      onUnknown: z.union(['ignore', 'error', 'match']).default('match'),
    })                 
  } catch {
    return {
      '~standard': {
        version: 1         ,
        vendor: 'dsh-tool-visibility-fallback',
        validate(value         ) {
          return { value: normalizeConfig(value) }
        },
      },
    }
  }
})()

/** Loader config schema: `{ policies, onUnknown }`; each policy may also set `stripMcpPromptSection`. */
export const Config = schema

/**
 * Read the preset an agent was composed from.
 *
 * The registry's `composedPreset(agent.ctx)` is authoritative for a live
 * composition; the durable session header is the fallback when the registry
 * is absent or has no binding.
 * @param ctx - plugin context (for service lookup).
 * @param agent - live agent.
 * @returns preset id, or undefined when the agent is preset-free.
 */
function presetIdOf(ctx         , agent        )                     {
  const candidate = agent     
                 
                                                    
   
  try {
    const registry = ctx.get('agentPresets')   
                                                                    
                 
    const composed = registry?.composedPreset(candidate.ctx           )
    if (composed !== undefined) return composed
  } catch {
    // Fall through to the durable header.
  }
  const header = candidate.session?.header?.agentPreset
  return typeof header === 'string' ? header : undefined
}

/**
 * Mount the plugin.
 * @param ctx - host context with the tool registry.
 * @param raw - loader config from `cordis.patch.yml`.
 */
export function apply(ctx         , raw                  )       {
  const config = normalizeConfig(raw)
  const { valid, problems } = partitionPolicies(config.policies)
  for (const problem of problems) {
    ctx.logger.error(`tool-visibility: policy "${problem.preset}" ignored: ${problem.message}`)
  }
  const count = Object.keys(valid).length
  const presets = Object.keys(valid)
  ctx.logger.info(count === 0
    ? 'tool-visibility: mounted with no policies; no tool is masked'
    : `tool-visibility: mounted with ${count} polic${count === 1 ? 'y' : 'ies'} (${presets.join(', ')})`)

  const service = createToolVisibility({
    registryOf(agent        )                   {
      // `restrict()` takes its scope from the context the service was reached
      // through, so this must be the agent's own context, never the host one.
      const scoped = (agent                                          ).ctx?.tools
      if (scoped === undefined) throw new Error('agent has no scoped tool registry (agent.ctx.tools)')
      return scoped
    },
    logger: ctx.logger,
    policies: valid,
    onUnknown: config.onUnknown,
    presetIdOf: agent => presetIdOf(ctx, agent),
  })

  const promptStripper = createPromptStripper({
    logger: ctx.logger,
    policies: valid,
    presetIdOf: agent => presetIdOf(ctx, agent),
  })
  const promptPresets = promptStripper.presets()
  if (promptPresets.length > 0) {
    ctx.logger.info(`tool-visibility: MCP prompt sections stripped for: ${promptPresets.join(', ')}`)
  }

  ctx.on('agent/created', payload => {
    service.onAgentCreated(payload)
    promptStripper.onAgentCreated(payload)
  })
  ctx.on('tools/change', () => {
    service.onToolsChange()
  })
  ctx.effect(() => () => {
    promptStripper.dispose()
    service.dispose()
  }, 'tool-visibility: lift restrictions')
}
