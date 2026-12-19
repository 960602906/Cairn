/**
 * JSON Schema and runtime parsing for schedule tool `spec` arguments.
 */
import { ToolError, ToolErrorCode } from './tools.js'
import type { ScheduleSpec } from '@cairn/protocol'

export const SCHEDULE_SPEC_CRON_SCHEMA = {
  type: 'object',
  properties: {
    kind: {
      type: 'string',
      enum: ['cron'],
      description: 'Must be "cron" for recurring schedules.',
    },
    expression: {
      type: 'string',
      description:
        '5-field cron: minute hour day-of-month month day-of-week (local time). Example weekdays 09:00 → "0 9 * * 1-5".',
      minLength: 1,
      maxLength: 200,
    },
  },
  required: ['kind', 'expression'],
  additionalProperties: true,
} as const

export const SCHEDULE_SPEC_ONCE_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['once'], description: 'Must be "once" for a one-time run.' },
    at: {
      type: 'integer',
      description: 'Trigger time as epoch milliseconds in the local timezone.',
      minimum: 1,
    },
  },
  required: ['kind', 'at'],
  additionalProperties: true,
} as const

export const SCHEDULE_SPEC_JSON_SCHEMA = {
  oneOf: [SCHEDULE_SPEC_CRON_SCHEMA, SCHEDULE_SPEC_ONCE_SCHEMA],
  description:
    'Cron example weekdays 09:00: {"kind":"cron","expression":"0 9 * * 1-5"}. One-time: {"kind":"once","at":1735689600000}.',
} as const

const SPEC_INVALID_MESSAGE =
  'spec must be an object with kind and expression (cron) or kind and at (once). Example: {"kind":"cron","expression":"0 9 * * 1-5"} for weekdays 09:00. Do not use a bare "cron" field without kind.'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

export function parseScheduleToolSpec(raw: unknown, toolName: string): ScheduleSpec {
  const record = asRecord(raw)
  if (record === undefined) {
    throw new ToolError(ToolErrorCode.InvalidInput, SPEC_INVALID_MESSAGE, { name: toolName })
  }
  if (record.kind === undefined) {
    if ('cron' in record || 'expression' in record) {
      throw new ToolError(ToolErrorCode.InvalidInput, SPEC_INVALID_MESSAGE, { name: toolName })
    }
    throw new ToolError(ToolErrorCode.InvalidInput, SPEC_INVALID_MESSAGE, { name: toolName })
  }
  if (record.kind === 'cron') {
    const expression = typeof record.expression === 'string' ? record.expression.trim() : ''
    if (expression === '') {
      throw new ToolError(
        ToolErrorCode.InvalidInput,
        'cron spec requires a non-empty expression string (5-field cron).',
        { name: toolName },
      )
    }
    return { kind: 'cron', expression }
  }
  if (record.kind === 'once') {
    const at = record.at
    if (typeof at !== 'number' || !Number.isInteger(at) || at < 1) {
      throw new ToolError(
        ToolErrorCode.InvalidInput,
        'once spec requires integer at (epoch milliseconds).',
        { name: toolName },
      )
    }
    return { kind: 'once', at }
  }
  throw new ToolError(ToolErrorCode.InvalidInput, SPEC_INVALID_MESSAGE, { name: toolName })
}
