import { query } from '~~/server/utils/db'
import { requireUser } from '~~/server/utils/auth'

export interface NotifyPref {
  eventKey: string
  enabled: boolean
}

export default defineEventHandler(async (event): Promise<NotifyPref[]> => {
  const me = await requireUser(event)
  const rows = await query<{ event_key: string; enabled: boolean }>(
    `SELECT event_key, enabled FROM notify_prefs WHERE user_id = $1 ORDER BY event_key`,
    [me.id]
  )
  return rows.map(r => ({ eventKey: r.event_key, enabled: r.enabled }))
})
