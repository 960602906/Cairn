/**
 * 本地优先消息通道 SQLite 仓储（ADR-0073，M16-02）。
 */
import type { ChannelEventType, ChannelType } from '@cairn/protocol'
import type { NotificationChannelRecord, Storage } from '../../types.js'
import type { SqliteContext } from './context.js'

interface ChannelRow {
  readonly channel_id: string
  readonly type: ChannelType
  readonly name: string
  readonly enabled: number
  readonly events_json: string
  readonly project_ids_json: string | null
  readonly endpoint_url: string | null
  readonly secret_ref: string | null
  readonly allowed_sender_ids_json: string | null
  readonly created_at: number
  readonly updated_at: number
}

const toRecord = (row: ChannelRow): NotificationChannelRecord => ({
  channelId: row.channel_id,
  type: row.type,
  name: row.name,
  enabled: row.enabled !== 0,
  events: JSON.parse(row.events_json) as ChannelEventType[],
  ...(row.project_ids_json === null
    ? {}
    : { projectIds: JSON.parse(row.project_ids_json) as string[] }),
  ...(row.endpoint_url === null ? {} : { endpointUrl: row.endpoint_url }),
  ...(row.secret_ref === null ? {} : { secretRef: row.secret_ref }),
  ...(row.allowed_sender_ids_json === null
    ? {}
    : { allowedSenderIds: JSON.parse(row.allowed_sender_ids_json) as string[] }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export function createNotificationChannelsStore({
  db,
  now,
}: SqliteContext): Pick<Storage, 'notificationChannels'> {
  const q = {
    get: db.prepare<[string], ChannelRow>(
      'SELECT * FROM notification_channels WHERE channel_id = ?',
    ),
    list: db.prepare<[], ChannelRow>('SELECT * FROM notification_channels ORDER BY created_at ASC'),
    upsert: db.prepare(
      `INSERT INTO notification_channels (
         channel_id, type, name, enabled, events_json, project_ids_json,
         endpoint_url, secret_ref, allowed_sender_ids_json, created_at, updated_at
       ) VALUES (
         @channelId, @type, @name, @enabled, @eventsJson, @projectIdsJson,
         @endpointUrl, @secretRef, @allowedSenderIdsJson, @createdAt, @updatedAt
       )
       ON CONFLICT(channel_id) DO UPDATE SET
         type = excluded.type,
         name = excluded.name,
         enabled = excluded.enabled,
         events_json = excluded.events_json,
         project_ids_json = excluded.project_ids_json,
         endpoint_url = excluded.endpoint_url,
         secret_ref = excluded.secret_ref,
         allowed_sender_ids_json = excluded.allowed_sender_ids_json,
         updated_at = excluded.updated_at`,
    ),
    del: db.prepare('DELETE FROM notification_channels WHERE channel_id = ?'),
  }

  return {
    notificationChannels: {
      get(channelId) {
        const row = q.get.get(channelId)
        return row === undefined ? undefined : toRecord(row)
      },
      list() {
        return q.list.all().map(toRecord)
      },
      upsert(input) {
        const existing = q.get.get(input.channelId)
        const at = now()
        q.upsert.run({
          channelId: input.channelId,
          type: input.type,
          name: input.name,
          enabled: input.enabled ? 1 : 0,
          eventsJson: JSON.stringify([...input.events]),
          projectIdsJson:
            input.projectIds === undefined ? null : JSON.stringify([...input.projectIds]),
          endpointUrl: input.endpointUrl ?? null,
          secretRef: input.secretRef ?? null,
          allowedSenderIdsJson:
            input.allowedSenderIds === undefined
              ? null
              : JSON.stringify([...input.allowedSenderIds]),
          createdAt: existing?.created_at ?? at,
          updatedAt: at,
        })
        return toRecord(q.get.get(input.channelId)!)
      },
      remove(channelId) {
        q.del.run(channelId)
      },
    },
  }
}
