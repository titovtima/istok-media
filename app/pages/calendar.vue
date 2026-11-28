<script setup lang="ts">
useHead({ title: 'Календарь залов и студии' })
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type {
  AttendanceStatus, BookingResource, BookingWithAttendance,
  Group, OrganizerType, WsServerMessage,
} from '~~/shared/types'
import { useActor } from '~/composables/useActor'
import { usePush } from '~/composables/usePush'
import { useAuthStore } from '~/stores/auth'

const NAME_KEY = 'mc_name'
const CHURCH_NAME = 'Источник Жизни'

const RESOURCE_LABEL: Record<BookingResource, string> = {
  small: 'малый зал',
  big: 'большой зал',
  studio: 'студия',
}
const ORGANIZER_LABEL: Record<OrganizerType, string> = {
  person: 'человек',
  ministry: 'служение',
  church: 'церковь',
}
const WEEKDAYS_RU = ['воскресенье','понедельник','вторник','среда','четверг','пятница','суббота']

const clientId = ref('')
const push = usePush()
const mounted = ref(false)
const { actor, displayName: viewerName } = useActor()
const auth = useAuthStore()

// Группы служений — фильтруем по тем, где пользователь участник.
// Админ видит все группы.
const groupsAll = ref<Group[]>([])
const attendanceFilter = ref<string>('all')
async function loadGroups() {
  try { groupsAll.value = await $fetch<Group[]>('/api/groups') } catch {}
}
const myGroups = computed(() => {
  if (!auth.user) return [] as Group[]
  if (auth.user.isAdmin) return groupsAll.value
  return groupsAll.value.filter(g => g.members.some(m => m.userId === auth.user!.id))
})
const availableMinistries = computed(() =>
  myGroups.value.map(g => ({ id: g.id, label: g.label }))
)
onMounted(() => {
  clientId.value = useClientId()
})

// ---------------- Неделя с понедельника ----------------
function mondayOf(d: Date): string {
  const x = new Date(d)
  const dow = x.getDay()
  const diff = (dow === 0 ? -6 : 1 - dow)
  x.setDate(x.getDate() + diff)
  return isoDate(x)
}
function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`
}
function addDaysISO(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dd = new Date(y, m-1, d); dd.setDate(dd.getDate()+n)
  return isoDate(dd)
}
function weekdayOfISO(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m-1, d).getDay()
}

// ---------------- Форма новой брони ----------------
const form = reactive({
  mode: 'single' as 'single' | 'weekly' | 'biweekly',
  date: isoDate(new Date()),
  start: '10:00',
  end: '12:00',
  resource: null as BookingResource | null,
  title: '',
  organizerType: 'person' as OrganizerType,
  organizerName: '',
  organizerId: null as string | null,
  note: '',
  outfit: '',
  notifyDefault: true,
})
const formMsg = ref('')
const formMsgKind = ref<'' | 'ok' | 'error'>('')
const conflictList = ref<BookingWithAttendance[]>([])
const pendingConfirm = ref(false)

watch(() => form.organizerType, (t) => {
  if (t === 'person') {
    form.organizerName = viewerName.value || form.organizerName
    form.organizerId = null
  } else if (t === 'ministry') {
    form.organizerId = form.organizerId || availableMinistries.value[0]?.id || null
    form.organizerName = availableMinistries.value.find(m => m.id === form.organizerId)?.label || availableMinistries.value[0]?.label || ''
  } else if (t === 'church') {
    form.organizerId = null
    form.organizerName = CHURCH_NAME
  }
})
watch([() => form.date, () => form.start, () => form.end, () => form.resource], () => {
  conflictList.value = []
  pendingConfirm.value = false
})

// ---------------- Диапазон ----------------
const rangeStart = ref(mondayOf(new Date()))
const rangeEnd = computed(() => addDaysISO(rangeStart.value, 6))
const rangeLabel = computed(() => formatRange(rangeStart.value, rangeEnd.value))
const filter = ref<'all' | BookingResource>('all')
const days = ref<BookingWithAttendance[]>([])

const visibleDays = computed(() => {
  if (filter.value === 'all') return days.value
  return days.value.filter(d => d.resource === filter.value)
})


  // Какие мероприятия сейчас развёрнуты. По умолчанию все свёрнуты.
  const expandedEvents = ref<Set<string>>(new Set())


  function toggleExpanded(id: string) {
    const s = new Set(expandedEvents.value)
    if (s.has(id)) s.delete(id); else s.add(id)
    expandedEvents.value = s
  }
  function isExpanded(id: string): boolean {
    return expandedEvents.value.has(id)
  }


// ---------------- Редактирование ----------------
// editId — id той брони, которая сейчас редактируется (или null).
// editDraft — локальная копия полей.
// editScope — 'single' | 'series' | 'date':
//   • 'single' — разовая бронь
//   • 'series' — правка всей серии
//   • 'date'   — правка только этой даты (создаст разовую поверх серии)
// Для виртуальной серии пользователь выбирает scope; для разовой scope='single'.
const editId = ref<string | null>(null)
const editScope = ref<'single' | 'series' | 'date'>('single')
const editMsg = ref('')
const editMsgKind = ref<'' | 'ok' | 'error'>('')
const editDraft = reactive({
  date: '',
  start: '',
  end: '',
  resource: 'small' as BookingResource,
  title: '',
  organizerType: 'person' as OrganizerType,
  organizerName: '',
  organizerId: null as string | null,
  note: '',
  outfit: '',
  weekday: 0,
  repeat: 'weekly' as 'weekly' | 'biweekly',
  notifyDefault: true,
})

function startEdit(b: BookingWithAttendance) {
    // Автоматически разворачиваем, чтобы редактор был виден.
    if (!expandedEvents.value.has(b.id)) {
      const _s = new Set(expandedEvents.value)
      _s.add(b.id)
      expandedEvents.value = _s
    }
  editId.value = b.id
  editMsg.value = ''
  editMsgKind.value = ''
  if (b.seriesId) {
    // правка серии или только этой даты
    editScope.value = 'series'
    editDraft.weekday = weekdayOfISO(b.date)
    editDraft.repeat = 'weekly' // подтянем настоящий при первом сохранении
    // Для полей, которые совпадают с шаблоном, значения возьмём из b:
    editDraft.date = b.date
    editDraft.start = b.start
    editDraft.end = b.end
    editDraft.resource = b.resource
    editDraft.title = b.title
    editDraft.organizerType = b.organizerType
    editDraft.organizerName = b.organizerName
    editDraft.organizerId = b.organizerId
    editDraft.note = b.note
    editDraft.outfit = b.outfit || ''
    editDraft.notifyDefault = b.notifyDefault !== false
    // Прочитаем настоящий repeat серии с сервера
    $fetch<{ repeat: 'weekly' | 'biweekly' }>(`/api/series/${b.seriesId}`)
      .then(s => { editDraft.repeat = s.repeat })
      .catch(() => {})
  } else {
    editScope.value = 'single'
    editDraft.date = b.date
    editDraft.start = b.start
    editDraft.end = b.end
    editDraft.resource = b.resource
    editDraft.title = b.title
    editDraft.organizerType = b.organizerType
    editDraft.organizerName = b.organizerName
    editDraft.organizerId = b.organizerId
    editDraft.note = b.note
    editDraft.outfit = b.outfit || ''
    editDraft.notifyDefault = b.notifyDefault !== false
  }
}

function cancelEdit() {
  editId.value = null
  editMsg.value = ''
  editMsgKind.value = ''
}

async function saveEdit(b: BookingWithAttendance) {
  editMsg.value = ''
  editMsgKind.value = ''
  // простая валидация
  if (editDraft.start >= editDraft.end) { editMsg.value = 'Конец должен быть позже начала.'; editMsgKind.value = 'error'; return }
  if (!editDraft.title.trim()) { editMsg.value = 'Заполните «Что происходит».'; editMsgKind.value = 'error'; return }

  const organizerName = editDraft.organizerType === 'church'
    ? CHURCH_NAME
    : editDraft.organizerName.trim()
  if (!organizerName) { editMsg.value = 'Укажите, кто организует.'; editMsgKind.value = 'error'; return }

  try {
    if (!b.seriesId) {
      // разовая
      const id = b.id.slice('booking:'.length)
      await $fetch(`/api/bookings/${id}`, {
        method: 'PATCH',
        body: {
          date: editDraft.date,
          start: editDraft.start,
          end: editDraft.end,
          resource: editDraft.resource,
          title: editDraft.title.trim(),
          organizerType: editDraft.organizerType,
          organizerName,
          organizerId: editDraft.organizerType === 'person' ? null : editDraft.organizerId,
          note: editDraft.note.trim(),
          notifyDefault: editDraft.notifyDefault,
        },
      })
    } else if (editScope.value === 'series') {
      await $fetch(`/api/series/${b.seriesId}`, {
        method: 'PATCH',
        body: {
          weekday: editDraft.weekday,
          start: editDraft.start,
          end: editDraft.end,
          resource: editDraft.resource,
          title: editDraft.title.trim(),
          organizerType: editDraft.organizerType,
          organizerName,
          organizerId: editDraft.organizerType === 'person' ? null : editDraft.organizerId,
          note: editDraft.note.trim(),
          repeat: editDraft.repeat,
          notifyDefault: editDraft.notifyDefault,
        },
      })
    } else {
      // 'date' — разовая поверх серии + exception
      await $fetch(`/api/series/${b.seriesId}/override`, {
        method: 'POST',
        body: {
          date: editDraft.date,
          start: editDraft.start,
          end: editDraft.end,
          resource: editDraft.resource,
          title: editDraft.title.trim(),
          organizerType: editDraft.organizerType,
          organizerName,
          organizerId: editDraft.organizerType === 'person' ? null : editDraft.organizerId,
          note: editDraft.note.trim(),
          createdBy: clientId.value,
          notifyDefault: editDraft.notifyDefault,
        },
      })
    }
    // Цвет прославления сохраняется отдельно — на конкретную дату.
    const outfitVal = (editDraft.outfit || '').trim()
    if (outfitVal !== (b.outfit || '')) {
      try {
        await $fetch('/api/bookings/outfit', {
          method: 'PUT',
          body: { eventKey: b.id, outfit: outfitVal },
        })
        b.outfit = outfitVal
      } catch { /* не блокируем сохранение остального */ }
    }
    cancelEdit()
    await loadRange()
  } catch (e: any) {
    editMsg.value = e?.data?.statusMessage || 'Не удалось сохранить изменения.'
    editMsgKind.value = 'error'
  }
}

// ---------------- Загрузка ----------------
async function loadRange() {
  const data = await $fetch<BookingWithAttendance[]>('/api/bookings', {
    query: {
      from: rangeStart.value,
      to: rangeEnd.value,
      viewerActor: actor.value,
      viewerName: viewerName.value,
    },
  })
  days.value = data
}

async function changeRange(deltaWeeks: number) {
  rangeStart.value = addDaysISO(rangeStart.value, deltaWeeks * 7)
  await loadRange()
}
async function goToday() {
  rangeStart.value = mondayOf(new Date())
  await loadRange()
}

async function persistViewerName() {
  const n = viewerName.value.trim()
  try {
    if (n) localStorage.setItem(NAME_KEY, n)
    else localStorage.removeItem(NAME_KEY)
  } catch {}
  await loadRange()
}

onMounted(async () => {
  await loadGroups()
  mounted.value = true
  await loadRange()
  const socket = useChecklistSocket()
  socket.subscribe('calendar')
  socket.onMessage(handleWs)
  // Начальный фильтр по группе: первая группа пользователя или 'all'.
  if (auth.isLoggedIn && myGroups.value.length) {
    attendanceFilter.value = myGroups.value[0].id
  } else {
    attendanceFilter.value = 'all'
  }
  await push.refreshStatus()
})

function handleWs(msg: WsServerMessage) {
  if (msg.type === 'booking-changed') {
    if (!msg.date || (msg.date >= rangeStart.value && msg.date <= rangeEnd.value)) {
      loadRange()
    }
    return
  }
  if (msg.type === 'attendance-changed') {
    applyAttendance(msg)
  }
}

function applyAttendance(msg: { eventKey: string; actor: string; displayName: string; groupIds?: string[]; status: AttendanceStatus | null }) {
  const d = days.value.find(x => x.id === msg.eventKey)
  if (!d) return
  const strip = (list: any[]) => list.filter(r => r.actor !== msg.actor)
  d.attendance.yes = strip(d.attendance.yes)
  d.attendance.no = strip(d.attendance.no)
  d.attendance.maybe = strip(d.attendance.maybe)
  if (msg.status) {
    const rec = {
      actor: msg.actor,
      displayName: msg.displayName,
      status: msg.status,
      groupIds: Array.isArray(msg.groupIds) ? msg.groupIds : [],
      roleIds: Array.isArray(msg.roleIds) ? msg.roleIds : [],
    }
    if (msg.status === 'yes') d.attendance.yes.push(rec)
    else if (msg.status === 'no') d.attendance.no.push(rec)
    else d.attendance.maybe.push(rec)
  }
  if (msg.actor === actor.value) {
    d.attendance.mine = msg.status
  }
}

// ---------------- Отправка новой брони ----------------
async function submit() {
  formMsg.value = ''
  formMsgKind.value = ''
  if (!form.date) { setErr('Укажите дату.'); return }
  if (!form.start || !form.end) { setErr('Укажите время.'); return }
  if (form.start >= form.end) { setErr('Конец должен быть позже начала.'); return }
  if (!form.resource) { setErr('Выберите помещение.'); return }
  if (!form.title.trim()) { setErr('Опишите, что происходит.'); return }

  const organizerName = form.organizerType === 'church'
    ? CHURCH_NAME
    : form.organizerName.trim()
  if (!organizerName) { setErr('Укажите, кто организует.'); return }

  if (form.mode === 'single' && !pendingConfirm.value) {
    const conflicts = days.value.filter(d =>
      d.date === form.date &&
      d.resource === form.resource &&
      !d.cancelled &&
      timesOverlap(form.start, form.end, d.start, d.end)
    )
    if (conflicts.length) {
      conflictList.value = conflicts
      pendingConfirm.value = true
      return
    }
  }

  if (form.organizerType === 'person' && viewerName.value !== organizerName) {
    viewerName.value = organizerName
    try { localStorage.setItem(NAME_KEY, viewerName.value) } catch {}
  }

  try {
    await $fetch('/api/bookings', {
      method: 'POST',
      body: {
        mode: form.mode,
        date: form.date,
        start: form.start,
        end: form.end,
        resource: form.resource,
        title: form.title.trim(),
        organizerType: form.organizerType,
        organizerName,
        organizerId: form.organizerType === 'person'
          ? clientId.value
          : form.organizerType === 'ministry'
            ? form.organizerId
            : null,
        note: form.note.trim(),
        outfit: form.outfit.trim(),
        notifyDefault: form.notifyDefault,
        createdBy: clientId.value,
      },
    })
    formMsg.value = form.mode === 'single' ? 'Мероприятие добавлено.' : 'Регулярное мероприятие добавлено.'
    formMsgKind.value = 'ok'
    form.title = ''
    form.note = ''
    form.outfit = ''
    conflictList.value = []
    pendingConfirm.value = false
    await loadRange()
  } catch (e: any) {
    setErr(e?.data?.statusMessage || 'Не удалось сохранить мероприятие.')
  }
}

function setErr(t: string) { formMsg.value = t; formMsgKind.value = 'error' }
function timesOverlap(a1: string, a2: string, b1: string, b2: string) { return a1 < b2 && b1 < a2 }

// ---------------- Удаление и отмена ----------------
async function cancelBooking(b: BookingWithAttendance) {
  if (b.seriesId) {
    if (!confirm('Отменить это собрание только на выбранную дату? Его можно будет вернуть.')) return
    await $fetch(`/api/series/${b.seriesId}/skip`, { method: 'POST', body: { date: b.date } })
  } else {
    if (!confirm('Удалить это мероприятие? Оно исчезнет совсем.')) return
    const id = b.id.slice('booking:'.length)
    await $fetch(`/api/bookings/${id}`, { method: 'DELETE' })
  }
  if (editId.value === b.id) cancelEdit()
  await loadRange()
}
async function unskipSeries(b: BookingWithAttendance) {
  if (!b.seriesId) return
  await $fetch(`/api/series/${b.seriesId}/unskip`, { method: 'POST', body: { date: b.date } })
  await loadRange()
}
async function cancelSeries(b: BookingWithAttendance) {
  if (!b.seriesId) return
  if (!confirm('Отменить серию целиком, начиная с этой даты и дальше?')) return
  await $fetch(`/api/series/${b.seriesId}`, { method: 'DELETE' })
  await loadRange()
}

// ---------------- Присутствие ----------------
async function setAttendance(b: BookingWithAttendance, status: AttendanceStatus) {
  const name = viewerName.value.trim()
  if (!name) {
    alert('Сначала введите имя в поле «Кто отмечается».')
    return
  }
  const next = b.attendance.mine === status ? null : status
  const myActor = actor.value

  const prevMine = b.attendance.mine
  const prevYes = b.attendance.yes.slice()
  const prevNo = b.attendance.no.slice()
  const prevMaybe = b.attendance.maybe.slice()

  const strip = (list: any[]) => list.filter(r => r.actor !== myActor)
  b.attendance.yes = strip(b.attendance.yes)
  b.attendance.no = strip(b.attendance.no)
  b.attendance.maybe = strip(b.attendance.maybe)
  if (next) {
    const rec = {
      actor: myActor,
      displayName: name,
      status: next,
      groupIds: myGroups.value.map(g => g.id),
      roleIds: b.attendance.mineRoleIds || [],
    }
    if (next === 'yes') b.attendance.yes.push(rec)
    else if (next === 'no') b.attendance.no.push(rec)
    else b.attendance.maybe.push(rec)
  }
  b.attendance.mine = next

  try {
    await $fetch('/api/attendance', {
      method: 'PUT',
      body: {
        eventKey: b.id,
        actor: myActor,
        displayName: name,
        status: next,
        roleIds: b.attendance.mineRoleIds || [],
      },
    })
  } catch {
    b.attendance.mine = prevMine
    b.attendance.yes = prevYes
    b.attendance.no = prevNo
    b.attendance.maybe = prevMaybe
  }
}

// ---------------- Хелперы ----------------
function formatRange(a: string, b: string): string {
  const [ya, ma, da] = a.split('-').map(Number)
  const [yb, mb, db] = b.split('-').map(Number)
  const A = new Date(ya, ma-1, da), B = new Date(yb, mb-1, db)
  const sameMonth = A.getMonth() === B.getMonth()
  const fa = sameMonth ? String(A.getDate()) : A.toLocaleDateString('ru-RU',{day:'numeric',month:'short'})
  const fb = B.toLocaleDateString('ru-RU',{day:'numeric',month:'short'})
  return `${fa} – ${fb}`
}
function dayHeading(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y, m-1, d)
  return `${WEEKDAYS_RU[dt.getDay()]}, ${dt.toLocaleDateString('ru-RU',{day:'numeric',month:'long'})}`
}
function groupByDate(list: BookingWithAttendance[]): { date: string; items: BookingWithAttendance[] }[] {
  const out: { date: string; items: BookingWithAttendance[] }[] = []
  for (const b of list) {
    const last = out[out.length-1]
    if (last && last.date === b.date) last.items.push(b)
    else out.push({ date: b.date, items: [b] })
  }
  return out
}
const grouped = computed(() => groupByDate(visibleDays.value))

// Права на действия в UI. Совпадают с серверными проверками:
//   • залогиненный пользователь может редактировать/удалять всё, кроме
//     брони и серии от имени церкви;
//   · админ — может всё;
//   · аноним — не может ничего редактировать/удалять.
// --- цвет прославления: локальные драфты и сохранение (на конкретную дату) ---
const outfitDraft = ref<Record<string, string>>({})
const outfitMsg = ref<Record<string, string>>({})
const outfitMsgKind = ref<Record<string, '' | 'ok' | 'error'>>({})

async function saveOutfit(b: BookingWithAttendance, rawValue: string) {
  const value = (rawValue || '').trim()
  const prev = b.outfit || ''
  if (value === prev) return
  outfitMsg.value[b.id] = ''
  outfitMsgKind.value[b.id] = ''
  b.outfit = value
  try {
    await $fetch('/api/bookings/outfit', {
      method: 'PUT',
      body: { eventKey: b.id, outfit: value },
    })
    outfitMsg.value[b.id] = 'сохранено'
    outfitMsgKind.value[b.id] = 'ok'
    setTimeout(() => {
      if (outfitMsgKind.value[b.id] === 'ok') outfitMsg.value[b.id] = ''
    }, 1500)
  } catch (e: any) {
    b.outfit = prev
    outfitMsg.value[b.id] = e?.data?.statusMessage || 'не удалось сохранить'
    outfitMsgKind.value[b.id] = 'error'
  }
}

function canModify(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  if (!auth.isLoggedIn) return false
  if (b.organizerType === 'church') return !!auth.user?.isAdmin
  return true
}
function canDeleteBooking(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  return canModify(b)
}
function canEditBooking(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  return canModify(b)
}
function canSkipSeries(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  return canModify(b)
}
function canRestoreSeries(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  return canModify(b)
}
function canCancelSeries(b: BookingWithAttendance): boolean {
  if (!mounted.value) return false
  if (!auth.loaded) return false
  return canModify(b)
}
const todayStr = isoDate(new Date())

// Роли, доступные текущему пользователю: все роли из его групп
// (для админа — все роли всех групп). Используется только в блоке
// присутствия, чтобы предложить отметить роли на мероприятии.
const availableRolesForMe = computed(() => {
  if (!auth.user) return [] as { id: string; label: string; groupLabel: string }[]
  const groups = auth.user.isAdmin ? groupsAll.value : myGroups.value
  const out: { id: string; label: string; groupLabel: string }[] = []
  for (const g of groups) {
    for (const r of (g.roles || [])) {
      out.push({ id: r.id, label: r.label, groupLabel: g.label })
    }
  }
  return out
})

// Резолвит roleIds в { id, label } с учётом всех известных групп.
function roleLabel(roleId: string): string {
  for (const g of groupsAll.value) {
    const r = (g.roles || []).find(x => x.id === roleId)
    if (r) return r.label
  }
  return '?'
}

async function setNotifyPref(b: BookingWithAttendance, want: boolean) {
  if (!auth.isLoggedIn) return
  // Ключ: серия целиком ('series:<id>') или одна бронь ('booking:<id>').
  const prefKey = b.seriesId ? `series:${b.seriesId}` : b.id
  // Если значение совпадает с default — удаляем персональную настройку
  // (значит пользователь «не против дефолта»). Иначе — сохраняем явно.
  const shouldReset = want === (b.notifyDefault !== false)
  try {
    const res = await $fetch<{ ok: true; enabled: boolean | null }>('/api/notify-prefs', {
      method: 'PUT',
      body: { eventKey: prefKey, enabled: shouldReset ? null : want },
    })
    b.notifyEnabled = res.enabled
  } catch {
    // откат визуально
  }
}

async function toggleMyRole(b: BookingWithAttendance, roleId: string) {
  if (!auth.isLoggedIn) return
  // Своя отметка должна быть уже поставлена (status != null).
  if (!b.attendance.mine) return
  const current = Array.isArray(b.attendance.mineRoleIds) ? b.attendance.mineRoleIds : []
  const has = current.includes(roleId)
  const next = has ? current.filter(id => id !== roleId) : [...current, roleId]
  await updateMyRoles(b, next)
}

async function updateMyRoles(b: BookingWithAttendance, roleIds: string[]) {
  const name = viewerName.value.trim()
  const myActor = actor.value
  // Оптимистично
  const prev = b.attendance.mineRoleIds || []
  b.attendance.mineRoleIds = roleIds

  // Обновим соответствующий rec в своём списке (yes/no/maybe)
  const status = b.attendance.mine
  if (status) {
    const listKey = status === 'yes' ? 'yes' : status === 'no' ? 'no' : 'maybe'
    const arr = (b.attendance as any)[listKey] as any[]
    const rec = arr.find(r => r.actor === myActor)
    if (rec) rec.roleIds = roleIds
  }

  try {
    await $fetch('/api/attendance', {
      method: 'PUT',
      body: {
        eventKey: b.id,
        actor: myActor,
        displayName: name,
        status,
        roleIds,
      },
    })
  } catch {
    b.attendance.mineRoleIds = prev
  }
}

function displayWithRoles(r: any): string {
  const name = r.displayName || ''
  const roles = Array.isArray(r.roleIds)
    ? r.roleIds.map((id: string) => roleLabel(id)).filter((x: string) => x && x !== '?')
    : []
  return roles.length ? `${name} (${roles.join(', ')})` : name
}

function filterByGroup(list: any[]): any[] {
  const f = attendanceFilter.value
  if (!f || f === 'all') return list
  return list.filter((r: any) => Array.isArray(r.groupIds) && r.groupIds.includes(f))
}

function attendanceSummaryLine(b: BookingWithAttendance): string {
  const y = b.attendance.yes.length
  const n = b.attendance.no.length
  const m = b.attendance.maybe.length
  if (!y && !n && !m) return 'пока никто не отметился'
  const parts: string[] = []
  if (y) parts.push(`будут ${y}`)
  if (m) parts.push(`под вопросом ${m}`)
  if (n) parts.push(`не будут ${n}`)
  return parts.join(' · ')
}

// Названия для weekday-селекта в режиме правки серии
const WEEKDAY_OPTIONS = [
  { value: 1, label: 'понедельник' },
  { value: 2, label: 'вторник' },
  { value: 3, label: 'среда' },
  { value: 4, label: 'четверг' },
  { value: 5, label: 'пятница' },
  { value: 6, label: 'суббота' },
  { value: 0, label: 'воскресенье' },
]
</script>

<template>
<div class="wrap">
    <div>
      <BrandBar />
      <h1>Календарь мероприятий</h1>
      <p class="subtitle">
        Бронирование малого зала, большого зала и студии. Разово или регулярно.
        Можно отметить своё присутствие — или присутствие другого человека,
        введя его имя в поле «Кто отмечается».
      </p>
    </div>

    <!-- ---------- Список (сверху) ---------- -->
    <div class="card">
      <div class="list-head">
        <h2 style="margin:0;">Календарь</h2>
        <div class="range-nav">
          <button type="button" @click="changeRange(-1)">◀ неделя</button>
          <span class="range-label">{{ rangeLabel }}</span>
          <button type="button" @click="changeRange(1)">неделя ▶</button>
          <button type="button" @click="goToday">сегодня</button>
        </div>
      </div>

            <div class="push-row" v-if="mounted && auth.loaded && auth.isLoggedIn && push.supported.value">
        <label class="push-toggle">
          <input
            type="checkbox"
            :checked="push.subscribed.value"
            @change="async (e) => {
              const checked = (e.target as HTMLInputElement).checked
              if (checked) await push.enable()
              else await push.disable()
            }"
          >
          <span>уведомления о мероприятиях</span>
        </label>
        <span v-if="push.permission.value === 'denied'" class="hint">уведомления заблокированы в браузере</span>
      </div>

      <div class="viewer-row">
        <div class="field">
          <label for="viewer-name">Кто отмечается</label>
          <input
            id="viewer-name"
            type="text"
            v-model="viewerName"
            placeholder="ваше имя или имя того, за кого отмечаете"
            @blur="persistViewerName"
            @keyup.enter="persistViewerName"
          >
        </div>
      </div>

      <div class="pill-group" style="margin-bottom:6px;">
        <button type="button" :aria-pressed="filter==='all'" @click="filter='all'">все</button>
        <button type="button" class="res-small"  :aria-pressed="filter==='small'"  @click="filter='small'">малый зал</button>
        <button type="button" class="res-big"    :aria-pressed="filter==='big'"    @click="filter='big'">большой зал</button>
        <button type="button" class="res-studio" :aria-pressed="filter==='studio'" @click="filter='studio'">студия</button>
      </div>

      <div v-if="!grouped.length" class="day-empty">На эту неделю мероприятий нет.</div>

      <div v-for="g in grouped" :key="g.date" class="day-group">
        <div class="day-heading">
          {{ dayHeading(g.date) }}
          <span v-if="g.date === todayStr" class="today-tag">сегодня</span>
        </div>

        <div
          v-for="b in g.items"
          :key="b.id"
          class="booking-row"
          :class="{ cancelled: b.cancelled, expanded: isExpanded(b.id) }"
        >
          <button
            type="button"
            class="booking-head"
            :aria-expanded="isExpanded(b.id) ? 'true' : 'false'"
            :aria-controls="`ev-details-${b.id}`"
            @click="toggleExpanded(b.id)"
          >
            <span class="booking-chevron" aria-hidden="true">{{ isExpanded(b.id) ? '▾' : '▸' }}</span>
            <span class="booking-time">{{ b.start }}–{{ b.end }}</span>
            <span class="booking-head-main">
              <span class="res-tag" :class="'res-' + b.resource">{{ RESOURCE_LABEL[b.resource] }}</span>
              <span class="booking-title" :class="{ 'strike': b.cancelled }">{{ b.title }}</span>
              <span v-if="b.seriesId && !b.cancelled" class="series-tag">регулярно</span>
              <span v-if="b.cancelled && b.seriesId" class="cancelled-tag">отменено на эту дату</span>
              <span v-if="b.outfit" class="outfit-tag" :title="`Цвет прославления: ${b.outfit}`">{{ b.outfit }}</span>
            </span>
            <span class="booking-org">
              {{ b.organizerName }}
              <span class="muted">· {{ ORGANIZER_LABEL[b.organizerType] }}</span>
            </span>
          </button>

          <div class="booking-body">
            <div class="attendance" v-if="!b.cancelled">
              <button
                type="button" class="att-btn att-yes"
                :aria-pressed="b.attendance.mine === 'yes' ? 'true' : 'false'"
                @click="setAttendance(b, 'yes')" title="будет"
              >+</button>
              <button
                type="button" class="att-btn att-maybe"
                :aria-pressed="b.attendance.mine === 'maybe' ? 'true' : 'false'"
                @click="setAttendance(b, 'maybe')" title="под вопросом"
              >?</button>
              <button
                type="button" class="att-btn att-no"
                :aria-pressed="b.attendance.mine === 'no' ? 'true' : 'false'"
                @click="setAttendance(b, 'no')" title="не будет"
              >−</button>

              <span class="att-summary-static">
                {{ attendanceSummaryLine(b) }}
              </span>
            </div>

            <div
              v-if="isExpanded(b.id)"
              :id="`ev-details-${b.id}`"
              class="ev-details"
            >
              <div v-if="b.note" class="ev-note">
                <span class="muted">комментарий:</span> {{ b.note }}
              </div>

              <div
                v-if="auth.isLoggedIn && (b.attendance.mine === 'yes' || b.attendance.mine === 'maybe') && availableRolesForMe.length"
                class="ev-roles"
              >
                <span class="att-role-label">роли:</span>
                <button
                  v-for="r in availableRolesForMe"
                  :key="r.id"
                  type="button"
                  class="att-role-btn"
                  :aria-pressed="(b.attendance.mineRoleIds || []).includes(r.id) ? 'true' : 'false'"
                  :title="`${r.groupLabel} · ${r.label}`"
                  @click="toggleMyRole(b, r.id)"
                >{{ r.label }}</button>
              </div>

              <label
                v-if="auth.isLoggedIn && push.subscribed.value"
                class="notify-check"
                :title="(b.notifyEnabled ?? b.notifyDefault) ? 'уведомление включено' : 'уведомление выключено'"
              >
                <input
                  type="checkbox"
                  :checked="(b.notifyEnabled ?? b.notifyDefault)"
                  @change="async (e) => {
                    const want = (e.target as HTMLInputElement).checked
                    await setNotifyPref(b, want)
                  }"
                >
                <span>уведомлять</span>
              </label>

              <div class="att-detail">
                <div class="att-filter">
                  <button
                    type="button"
                    class="att-filter-btn"
                    :aria-pressed="attendanceFilter === 'all' ? 'true' : 'false'"
                    @click="attendanceFilter = 'all'"
                  >все</button>
                  <button
                    v-for="g2 in groupsAll"
                    :key="g2.id"
                    type="button"
                    class="att-filter-btn"
                    :aria-pressed="attendanceFilter === g2.id ? 'true' : 'false'"
                    @click="attendanceFilter = g2.id"
                  >{{ g2.label }}</button>
                </div>
                <div v-if="filterByGroup(b.attendance.yes).length" class="att-group">
                  <span class="att-group-title att-yes-title">будут</span>
                  <span class="att-names">{{ filterByGroup(b.attendance.yes).map(displayWithRoles).join(', ') }}</span>
                </div>
                <div v-if="filterByGroup(b.attendance.maybe).length" class="att-group">
                  <span class="att-group-title att-maybe-title">под вопросом</span>
                  <span class="att-names">{{ filterByGroup(b.attendance.maybe).map(displayWithRoles).join(', ') }}</span>
                </div>
                <div v-if="filterByGroup(b.attendance.no).length" class="att-group">
                  <span class="att-group-title att-no-title">не будут</span>
                  <span class="att-names">{{ filterByGroup(b.attendance.no).map(displayWithRoles).join(', ') }}</span>
                </div>
                <div v-if="!filterByGroup(b.attendance.yes).length && !filterByGroup(b.attendance.maybe).length && !filterByGroup(b.attendance.no).length" class="day-empty">
                  пока никто не отметился
                </div>
              </div>

              <div v-if="!b.cancelled && auth.isLoggedIn && canEditBooking(b)" class="ev-outfit">
                <label class="ev-outfit-label">цвет прославления:</label>
                <input
                  type="text"
                  class="ev-outfit-input"
                  :value="outfitDraft[b.id] ?? b.outfit"
                  placeholder="напр. розовый, серый, белый"
                  @input="outfitDraft[b.id] = ($event.target as HTMLInputElement).value"
                  @blur="saveOutfit(b, ($event.target as HTMLInputElement).value)"
                  @keyup.enter="saveOutfit(b, ($event.target as HTMLInputElement).value)"
                >
                <span v-if="outfitMsg[b.id]" class="form-msg" :class="outfitMsgKind[b.id]">{{ outfitMsg[b.id] }}</span>
              </div>

              <div class="ev-actions" v-if="!b.cancelled && canEditBooking(b)">
                <button
                  type="button"
                  class="icon-btn"
                  title="Редактировать"
                  @click="startEdit(b)"
                >✎ редактировать</button>
              </div>
            </div>

            <div v-if="editId === b.id" class="edit-panel">
              <div v-if="b.seriesId" class="field">
                <label>Что редактируем</label>
                <div class="pill-group">
                  <button type="button"
                    :aria-pressed="editScope==='series'"
                    @click="editScope='series'"
                  >всю серию</button>
                  <button type="button"
                    :aria-pressed="editScope==='date'"
                    @click="editScope='date'"
                  >только эту дату</button>
                </div>
              </div>

              <div class="edit-grid">
                <div v-if="!b.seriesId || editScope==='date'" class="field">
                  <label>Дата</label>
                  <input type="date" v-model="editDraft.date">
                </div>
                <div v-else class="field">
                  <label>День недели</label>
                  <select v-model.number="editDraft.weekday">
                    <option v-for="w in WEEKDAY_OPTIONS" :key="w.value" :value="w.value">{{ w.label }}</option>
                  </select>
                </div>

                <div class="field" style="display:flex; gap:8px;">
                  <div style="flex:1;">
                    <label>Начало</label>
                    <input type="time" v-model="editDraft.start">
                  </div>
                  <div style="flex:1;">
                    <label>Конец</label>
                    <input type="time" v-model="editDraft.end">
                  </div>
                </div>

                <div class="field span-2">
                  <label>Помещение</label>
                  <div class="pill-group">
                    <button
                      v-for="r in (['small','big','studio'] as BookingResource[])"
                      :key="r"
                      type="button"
                      :class="['res-' + r]"
                      :aria-pressed="editDraft.resource === r ? 'true' : 'false'"
                      @click="editDraft.resource = r"
                    >{{ RESOURCE_LABEL[r] }}</button>
                  </div>
                </div>

                <div class="field span-2">
                  <label>От чьего имени</label>
                  <div class="pill-group">
                    <button
                      v-for="t in (['person','ministry','church'] as OrganizerType[])"
                      :key="t"
                      type="button"
                      :aria-pressed="editDraft.organizerType === t ? 'true' : 'false'"
                      @click="editDraft.organizerType = t; editDraft.organizerName = t === 'church' ? CHURCH_NAME : editDraft.organizerName"
                    >{{ ORGANIZER_LABEL[t] }}</button>
                  </div>
                </div>

                <div v-if="editDraft.organizerType === 'ministry'" class="field span-2">
                  <label>Служение</label>
                  <div class="pill-group">
                    <button
                      v-for="m in availableMinistries"
                      :key="m.id"
                      type="button"
                      :aria-pressed="editDraft.organizerId === m.id ? 'true' : 'false'"
                      @click="editDraft.organizerId = m.id; editDraft.organizerName = m.label"
                    >{{ m.label }}</button>
                  </div>
                </div>

                <div v-if="editDraft.organizerType === 'church'" class="field span-2">
                  <label>Церковь</label>
                  <div class="church-name">{{ CHURCH_NAME }}</div>
                </div>
                <div v-else-if="editDraft.organizerType === 'ministry'" class="field span-2">
                  <label>Название служения</label>
                  <div class="church-name">
                    {{ editDraft.organizerName || 'служение не выбрано' }}
                  </div>
                </div>
                <div v-else class="field span-2">
                  <label>ФИО</label>
                  <input type="text" v-model="editDraft.organizerName" placeholder="ФИО">
                </div>

                <div class="field span-2">
                  <label>Что происходит</label>
                  <input type="text" v-model="editDraft.title" placeholder="напр. саундчек, молитва">
                </div>

                <div class="field span-2">
                  <label>Комментарий</label>
                  <input type="text" v-model="editDraft.note" placeholder="детали, если нужно">
                </div>

                <div class="field span-2">
                  <label>Цвет прославления</label>
                  <input type="text" v-model="editDraft.outfit" placeholder="напр. розовый, серый, белый">
                </div>

                <div class="field span-2">
                  <label class="push-toggle">
                    <input type="checkbox" v-model="editDraft.notifyDefault">
                    <span>уведомлять новых пользователей по умолчанию</span>
                  </label>
                </div>

                <div v-if="b.seriesId && editScope==='series'" class="field span-2">
                  <label>Периодичность</label>
                  <div class="pill-group">
                    <button type="button" :aria-pressed="editDraft.repeat==='weekly'" @click="editDraft.repeat='weekly'">каждую неделю</button>
                    <button type="button" :aria-pressed="editDraft.repeat==='biweekly'" @click="editDraft.repeat='biweekly'">через неделю</button>
                  </div>
                </div>
              </div>

              <div class="submit-row">
                <button type="button" class="submit-btn" @click="saveEdit(b)">сохранить</button>
                <button type="button" class="icon-btn" @click="cancelEdit">отмена</button>
                <span class="form-msg" :class="editMsgKind">{{ editMsg }}</span>
              </div>

              <div class="edit-danger-row">
                <button
                  v-if="!b.seriesId && canDeleteBooking(b)"
                  type="button"
                  class="icon-btn"
                  title="Удалить мероприятие"
                  @click="cancelBooking(b)"
                >✕ удалить</button>

                <template v-else-if="b.seriesId">
                  <button
                    v-if="!b.cancelled && canSkipSeries(b)"
                    type="button"
                    class="icon-btn"
                    title="Отменить только на эту дату"
                    @click="cancelBooking(b)"
                  >✕ удалить на дату</button>

                  <button
                    v-else-if="canRestoreSeries(b)"
                    type="button"
                    class="icon-btn icon-restore"
                    title="Вернуть эту дату — отметки присутствия сохранятся"
                    @click="unskipSeries(b)"
                  >↺ вернуть</button>

                  <button
                    v-if="!b.cancelled && canCancelSeries(b)"
                    type="button"
                    class="icon-btn"
                    title="Отменить серию целиком"
                    @click="cancelSeries(b)"
                  >✕ удалить серию</button>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ---------- Форма (снизу) ---------- -->
    <div v-if="mounted && auth.loaded && auth.isLoggedIn" class="card">
      <h2>Новое мероприятие</h2>
      <div class="form-grid">
        <div class="field span-2">
          <label>Тип мероприятия</label>
          <div class="pill-group">
            <button type="button" :aria-pressed="form.mode==='single'" @click="form.mode='single'">разово</button>
            <button type="button" :aria-pressed="form.mode==='weekly'" @click="form.mode='weekly'">каждую неделю</button>
            <button type="button" :aria-pressed="form.mode==='biweekly'" @click="form.mode='biweekly'">через неделю</button>
          </div>
        </div>

        <div class="field">
          <label for="bk-date">{{ form.mode === 'single' ? 'Дата' : 'Первая дата' }}</label>
          <input id="bk-date" type="date" v-model="form.date">
        </div>
        <div class="field" style="display:flex; gap:10px;">
          <div style="flex:1;">
            <label for="bk-start">Начало</label>
            <input id="bk-start" type="time" v-model="form.start">
          </div>
          <div style="flex:1;">
            <label for="bk-end">Конец</label>
            <input id="bk-end" type="time" v-model="form.end">
          </div>
        </div>

        <div class="field span-2">
          <label>Помещение</label>
          <div class="pill-group">
            <button
              v-for="r in (['small','big','studio'] as BookingResource[])"
              :key="r"
              type="button"
              :class="['res-' + r]"
              :aria-pressed="form.resource === r ? 'true' : 'false'"
              @click="form.resource = r"
            >{{ RESOURCE_LABEL[r] }}</button>
          </div>
        </div>

        <div class="field span-2">
          <label>От чьего имени</label>
          <div class="pill-group">
            <button
              v-for="t in (['person','ministry','church'] as OrganizerType[])"
              :key="t"
              type="button"
              :aria-pressed="form.organizerType === t ? 'true' : 'false'"
              :disabled="t === 'church' && !(mounted && auth.loaded && auth.user?.isAdmin)"
              :title="t === 'church' && !(mounted && auth.loaded && auth.user?.isAdmin) ? 'только администратор может создавать мероприятия от имени церкви' : ''"
              @click="form.organizerType = t"
            >{{ ORGANIZER_LABEL[t] }}</button>
          </div>
        </div>

        <div v-if="form.organizerType === 'ministry'" class="field span-2">
          <label>Служение</label>
          <div v-if="availableMinistries.length" class="pill-group">
            <button
              v-for="m in availableMinistries"
              :key="m.id"
              type="button"
              :aria-pressed="form.organizerId === m.id ? 'true' : 'false'"
              @click="form.organizerId = m.id; form.organizerName = m.label"
            >{{ m.label }}</button>
          </div>
          <div v-else class="hint">
            Вы не входите ни в одну группу служений.
            <NuxtLink to="/groups" class="auth-link">Вступить</NuxtLink>
          </div>
        </div>

        <!-- Церковь — фиксированное название, поле ввода не нужно -->
        <div v-if="form.organizerType === 'church'" class="field span-2">
          <label>Церковь</label>
          <div class="church-name">{{ CHURCH_NAME }}</div>
        </div>
        <!-- Служение — название берётся из выбранной группы, вручную не редактируется -->
        <div v-else-if="form.organizerType === 'ministry'" class="field span-2">
          <label>Название служения</label>
          <div class="church-name">
            {{ form.organizerName || 'служение не выбрано' }}
          </div>
        </div>
        <!-- Человек — обычное поле ФИО -->
        <div v-else class="field span-2">
          <label for="bk-orgname">ФИО</label>
          <input id="bk-orgname" type="text" v-model="form.organizerName"
                 placeholder="ФИО">
        </div>

        <div class="field span-2">
          <label for="bk-title">Что происходит</label>
          <input id="bk-title" type="text" v-model="form.title"
                 placeholder="напр. саундчек, утренняя молитва, конференция">
        </div>

        <div class="field span-2">
          <label for="bk-note">Комментарий (необязательно)</label>
          <input id="bk-note" type="text" v-model="form.note" placeholder="детали, если нужно">
        </div>

        <div class="field span-2">
          <label for="bk-outfit">Цвет прославления (необязательно)</label>
          <input id="bk-outfit" type="text" v-model="form.outfit"
                 placeholder="напр. розовый, серый, белый">
          <div class="hint">Видеть сможет любой, менять — только зарегистрированные.</div>
        </div>

        <div class="field span-2">
          <label class="push-toggle">
            <input type="checkbox" v-model="form.notifyDefault">
            <span>уведомлять новых пользователей по умолчанию</span>
          </label>
          <div class="hint">Влияет на новых пользователей. Каждый может потом выключить у себя.</div>
        </div>
      </div>

      <div v-if="conflictList.length" class="conflict-box">
        <b>Пересечение по времени в этом же помещении:</b>
        <ul style="margin:6px 0 0; padding-left:18px;">
          <li v-for="c in conflictList" :key="c.id">
            {{ c.start }}–{{ c.end }} — {{ c.title }} ({{ c.organizerName }})
          </li>
        </ul>
        <div style="margin-top:8px;">Нажмите ещё раз, чтобы всё равно добавить.</div>
      </div>

      <div class="submit-row">
        <button
          type="button"
          class="submit-btn"
          :class="{ 'warn-btn': pendingConfirm }"
          @click="submit"
        >
          {{ pendingConfirm ? 'всё равно добавить' : 'добавить мероприятие' }}
        </button>
        <span class="form-msg" :class="formMsgKind">{{ formMsg }}</span>
      </div>
    </div>

    <footer>мероприятия синхронизируются между всеми устройствами команды</footer>
  </div>
</template>
