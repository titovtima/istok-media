import { query } from '~~/server/utils/db'
import { broadcastToService } from '~~/server/utils/ws-hub'
import { requireUser } from '~~/server/utils/auth'
import { userInGroup } from '~~/server/utils/groups'
import { parseEventKey } from '~~/server/utils/events'

interface Body {
  eventKey: string           // 'booking:<id>' или 'series:<seriesId>:<date>'
  outfit: string
}

// Права: для booking:<id> — как bookings/[id].patch (church → только админ;
// ministry → только участник группы). Для series:<id>:<date> — как
// series/[id].patch (church → только админ; ministry → только участник группы).
export default defineEventHandler(async (event) => {
  const me = await requireUser(event)

  const body = await readBody<Body>(event)
  const eventKey = (body?.eventKey || '').trim()
  const outfit = (body?.outfit ?? '').toString().trim()

  if (!eventKey) {
    throw createError({ statusCode: 400, statusMessage: 'eventKey required' })
  }
  if (outfit.length > 120) {
    throw createError({ statusCode: 400, statusMessage: 'слишком длинное значение' })
  }

  const parsed = parseEventKey(eventKey)
  if (!parsed) {
    throw createError({ statusCode: 400, statusMessage: 'invalid eventKey' })
  }

  if (parsed.kind === 'booking') {
    const cur = await query<{ organizer_type: string; organizer_id: string | null }>(
      `SELECT organizer_type, organizer_id FROM bookings WHERE id = $1`,
      [parsed.id],
    )
    if (!cur.length) throw createError({ statusCode: 404, statusMessage: 'бронь не найдена' })
    const org = cur[0]
    if (!me.isAdmin) {
      if (org.organizer_type === 'church') {
        throw createError({ statusCode: 403, statusMessage: 'бронь от имени церкви может менять только администратор' })
      }
      if (org.organizer_type === 'ministry') {
        if (!org.organizer_id || !(await userInGroup(me.id, org.organizer_id))) {
          throw createError({ statusCode: 403, statusMessage: 'эта бронь принадлежит служению, в котором вы не состоите' })
        }
      }
    }
  } else {
    // series
    const cur = await query<{ organizer_type: string; organizer_id: string | null }>(
      `SELECT organizer_type, organizer_id FROM booking_series WHERE id = $1 AND deleted_at IS NULL`,
      [parsed.seriesId],
    )
    if (!cur.length) throw createError({ statusCode: 404, statusMessage: 'серия не найдена' })
    const org = cur[0]
    if (!me.isAdmin) {
      if (org.organizer_type === 'church') {
        throw createError({ statusCode: 403, statusMessage: 'серию от имени церкви может менять только администратор' })
      }
      if (org.organizer_type === 'ministry') {
        if (!org.organizer_id || !(await userInGroup(me.id, org.organizer_id))) {
          throw createError({ statusCode: 403, statusMessage: 'эта серия принадлежит служению, в котором вы не состоите' })
        }
      }
    }
  }

  await query(
    `INSERT INTO booking_outfits (event_key, outfit)
     VALUES ($1, $2)
     ON CONFLICT (event_key) DO UPDATE
       SET outfit = EXCLUDED.outfit,
           updated_at = now()`,
    [eventKey, outfit],
  )

  // Дата для broadcast.
  let date = ''
  if (parsed.kind === 'booking') {
    const r = await query<{ date: string | Date }>(
      `SELECT date FROM bookings WHERE id = $1`,
      [parsed.id],
    )
    if (r.length) {
      const d = r[0].date
      date = typeof d === 'string' ? d.slice(0, 10) : isoDate(d)
    }
  } else {
    date = parsed.date
  }
  broadcastToService('calendar', { type: 'booking-changed', date })
  return { ok: true, eventKey, outfit }
})

function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
