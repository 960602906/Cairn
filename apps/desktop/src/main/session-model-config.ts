import type { HostModelConfig, ReasoningEffort } from '@cairn/protocol'

/**
 * 把会话的思考强度合并进宿主模型配置：会话已存的档位优先；未设置时固定为 `high`，
 * 不再沿用模型档案里的 `thinkingLevel`。不支持思考的模型原样返回。
 */
export function applySessionThinkingLevel(
  config: HostModelConfig,
  sessionThinkingLevel: ReasoningEffort | undefined,
): HostModelConfig {
  if (!config.profile.supportsReasoning) return config
  const thinkingLevel = sessionThinkingLevel ?? 'high'
  return { ...config, profile: { ...config.profile, thinkingLevel } }
}
