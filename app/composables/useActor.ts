import { computed, ref, watch } from 'vue'
import { useAuthStore } from '~/stores/auth'

// ---------------------------------------------------------------------------
// Единственный источник правды об имени пользователя во всём приложении.
//
//   displayName:
//     • залогинен + override пуст  → full_name из аккаунта
//     • залогинен + override есть   → override (на текущую вкладку)
//     • не залогинен                → localStorage.mc_name (реактивно)
//
//   actor:
//     • залогинен и displayName == full_name → login
//     • залогинен, но override другое имя    → anon:<override>
//     • не залогинен                          → anon:<displayName>
//
// override сбрасывается при смене auth.isLoggedIn, чтобы при разлогине
// и последующем входе имя снова бралось из аккаунта.
// ---------------------------------------------------------------------------

const NAME_KEY = 'mc_name'

// override — только на текущую сессию вкладки. Перезагрузка страницы сбрасывает.
const override = ref<string | null>(null)

export function useActor() {
  const auth = useAuthStore()

  // Локальное имя из localStorage, реактивно.
  // На сервере — пустая строка (SSR не должен зависеть от localStorage).
  const fromStorage = ref('')

  if (import.meta.client && !auth.isLoggedIn) {
    try { fromStorage.value = localStorage.getItem(NAME_KEY) || '' } catch { /* приватный режим */ }
  }

  const displayName = computed<string>({
    get() {
      if (auth.isLoggedIn) {
        return override.value ?? (auth.user?.fullName || '')
      }
      return fromStorage.value
    },
    set(v: string) {
      const n = (v || '').trim()
      if (auth.isLoggedIn) {
        // override — только на вкладку. Пустое значение = «как в аккаунте».
        override.value = n || (auth.user?.fullName || '')
      } else {
        fromStorage.value = n
        if (import.meta.client) {
          try {
            if (n) localStorage.setItem(NAME_KEY, n)
            else localStorage.removeItem(NAME_KEY)
          } catch { /* приватный режим */ }
        }
      }
    },
  })

  const actor = computed<string>(() => {
    const dn = displayName.value.trim()
    if (auth.isLoggedIn && auth.user) {
      if (!dn || dn === auth.user.fullName) return auth.user.login
      return 'anon:' + dn
    }
    return 'anon:' + (dn || 'unknown')
  })

  // При смене auth.isLoggedIn — сбрасываем override и перечитываем localStorage.
  watch(
    () => auth.isLoggedIn,
    (loggedIn) => {
      override.value = null
      if (import.meta.client && !loggedIn) {
        try { fromStorage.value = localStorage.getItem(NAME_KEY) || '' } catch {}
      }
    },
  )

  return { actor, displayName, resetOverride }
}

function resetOverride() {
  override.value = null
}

// Используется, например, в BrandBar.vue при логауте.
export function resetActorOverride() {
  override.value = null
}
