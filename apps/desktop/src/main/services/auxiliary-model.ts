/**
 * 主进程内辅助模型调用（自动标题、会话要点、上下文压缩、目标判定）的公共逻辑。
 *
 * 四类服务都按同一方式解析会话主模型：取提供方配置与凭据，再交给 `resolveModel`。
 * 补全默认按需加载 `runtime-pi`，避免把模型运行时打进主进程的首屏依赖。
 */
import { resolveModel, type CredentialProvider, type ResolvedModel } from '@cairn/core'
import type { HostModelConfig, ModelRef } from '@cairn/protocol'
import type { CompleteRequest, CompleteResult } from '@cairn/runtime-pi'

export type CompleteFn = (request: CompleteRequest) => Promise<CompleteResult>

/** 解析辅助模型所需的最小设置接口。 */
export interface AuxiliaryModelSettings {
  hostModelConfig(model: ModelRef): HostModelConfig | undefined
  credentialRef(model: ModelRef): string | undefined
}

export const defaultComplete: CompleteFn = async (request) => {
  const { complete } = await import('@cairn/runtime-pi')
  return complete(request)
}

/** 解析会话主模型；没有提供方配置时返回 undefined（开发用的 FakeRuntime）。 */
export async function resolveAuxiliaryModel(
  settings: AuxiliaryModelSettings,
  credentials: Pick<CredentialProvider, 'resolve'>,
  model: ModelRef,
): Promise<ResolvedModel | undefined> {
  const config = settings.hostModelConfig(model)
  if (!config) return undefined
  const ref = settings.credentialRef(model)
  const credential = ref ? await credentials.resolve(ref) : undefined
  return resolveModel(model, config, credential?.apiKey)
}
