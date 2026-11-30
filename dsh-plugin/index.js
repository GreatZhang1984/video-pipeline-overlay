/**
 * Host half of the overlay-pipeline bundle: registers the pipeline tools
 * (check/engine/new_episode/lint/export/tts/remap/compose) plus one compact
 * workflow prompt section. Rendering reuses the local overlay-studio checkout
 * configured via engineRoot; voiceover goes through the MiniMax T2A API.
 */
import { resolveConfig } from './lib/config.js'
import { PIPELINE_SECTION } from './lib/prompt.js'
import { createTools } from './lib/tools.js'

export const inject = ['tools', 'systemPrompt']

export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config, (message) => ctx.logger.warn(message))
  const disposers = createTools(resolved).map((tool) => ctx.tools.register(tool))
  if (resolved.promptSection) {
    disposers.push(ctx.systemPrompt.section({
      name: 'overlay-pipeline',
      order: 86,
      text: PIPELINE_SECTION,
    }))
  }
  ctx.effect(() => {
    for (const dispose of disposers.splice(0)) dispose()
  })
  ctx.logger.info(`overlay-pipeline: registered ${disposers.length - (resolved.promptSection ? 1 : 0)} tools (engine: ${resolved.engineRoot})`)
}
