import { query } from '~~/server/utils/db'
import { requireUser } from '~~/server/utils/auth'

interface Body {
  eventKey: string          // 'series:<id>' или 'booking:<id>'
  enabled: boolean | null   // null = удалить (вернуть к default)
}

export default defineEventHandler(async (event) => {
  const me = await requireUser(event)
  const body = await readBody<Body>(event)
  if (!body?.eventKey) throw createError({ statusCode: 400, statusMessage: 'eventKey required' })
  if (!/^(series:.+|booking:.+)$/.test(body.eventKey)) {
    throw createError({ statusCode: 400, statusMessage: 'invalid eventKey' })
  }

  if (body.enabled === null || body.enabled === undefined) {
    await query(
      `DELETE FROM notify_prefs WHERE user_id = $1 AND event_key = $2`,
      [me.id, body.eventKey],
    )
    return { ok: true, enabled: null }
  }

  await query(
    `INSERT INTO notify_prefs (user_id, event_key, enabled, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id, event_key) DO UPDATE
       SET enabled = EXCLUDED.enabled,
           updated_at = now()`,
    [me.id, body.eventKey, body.enabled],
  )
  return { ok: true, enabled: body.enabled }
})
