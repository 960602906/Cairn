/** 委派记账（M11-06 从 delegation.ts 拆出）：每轮子运行数、并发数与重复任务。 */
import type {
  DelegateInput,
  DelegationPolicy,
  DelegationValidation,
  RunLimits,
} from '@cairn/protocol'
import type { AgentRunHandle } from './run-supervisor.js'
import type { DelegationChain } from './delegation.js'
import { validateDelegation } from './delegation.js'

/** 委派记账：每个父运行一份，跟踪深度链、每轮子运行数、并发数与重复任务。 */
export class DelegationSession {
  readonly policy: DelegationPolicy
  readonly chain: DelegationChain
  readonly #parent: AgentRunHandle
  #childrenThisTurn = 0
  #running = 0
  readonly #dispatched = new Map<string, number>()

  constructor(options: {
    readonly policy: DelegationPolicy
    readonly parent: AgentRunHandle
    readonly chain: DelegationChain
  }) {
    this.policy = options.policy
    this.#parent = options.parent
    this.chain = options.chain
    // 父运行进入新一轮时清空每轮计数与重复记录。
    this.#parent.onEvent((event) => {
      if (event.type === 'turn.started') this.beginTurn()
    })
  }

  /** 清空每轮计数与重复记录。 */
  beginTurn(): void {
    this.#childrenThisTurn = 0
    this.#dispatched.clear()
  }

  /** 当前并行的子运行数。 */
  get runningChildren(): number {
    return this.#running
  }

  /** 当前轮已派出的子运行数。 */
  get childrenThisTurn(): number {
    return this.#childrenThisTurn
  }

  /** 校验一次委派；`parentRemaining` 用于预算检查。 */
  validate(
    input: DelegateInput,
    options: {
      readonly targetPublished?: boolean
      readonly parentRemaining?: Partial<RunLimits>
    } = {},
  ): DelegationValidation {
    return validateDelegation({
      policy: this.policy,
      input,
      chain: this.chain,
      childrenThisTurn: this.#childrenThisTurn,
      runningChildren: this.#running,
      duplicateCount: this.#dispatched.get(dispatchKey(input)) ?? 0,
      ...(options.targetPublished !== undefined
        ? { targetPublished: options.targetPublished }
        : {}),
      ...(options.parentRemaining ? { parentRemaining: options.parentRemaining } : {}),
    })
  }

  /** 离开并行计数（子运行结束时调用，与 `reserve` 的并行占位配对）。 */
  leave(): void {
    this.#running = Math.max(0, this.#running - 1)
  }

  /**
   * 校验并同步占位（P1-8）：把「检查名额」与「占用名额」合成一步，调用方必须在第一次 `await` 之前
   * 调用，这样同一模型步里并行执行的多个委派不会都以「计数为 0」通过校验。
   * 校验不通过时不占用；占用后若子运行没有真正创建，调用方必须 `cancelReservation` 回滚。
   */
  reserve(
    input: DelegateInput,
    options: {
      readonly targetPublished?: boolean
      readonly parentRemaining?: Partial<RunLimits>
    } = {},
  ): DelegationValidation {
    const result = this.validate(input, options)
    if (result.ok) {
      const key = dispatchKey(input)
      this.#dispatched.set(key, (this.#dispatched.get(key) ?? 0) + 1)
      this.#childrenThisTurn += 1
      this.#running += 1
    }
    return result
  }

  /** 回滚一次占位（P1-8）：子运行创建失败、或占位后没有走到创建时撤销计数。 */
  cancelReservation(input: DelegateInput): void {
    this.#childrenThisTurn = Math.max(0, this.#childrenThisTurn - 1)
    this.#running = Math.max(0, this.#running - 1)
    const key = dispatchKey(input)
    const count = this.#dispatched.get(key)
    if (count !== undefined) {
      if (count <= 1) this.#dispatched.delete(key)
      else this.#dispatched.set(key, count - 1)
    }
  }
}

const dispatchKey = (input: DelegateInput): string => `${input.agent}\u0000${input.task}`
