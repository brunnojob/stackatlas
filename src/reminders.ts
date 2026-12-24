import { makeTranslator, renewalTiming, type Language } from './i18n'
import { daysUntil, isRenewal, renewalDate, type Resource } from './model'
import { claimReminder, db } from './storage'

export async function checkReminders(resources: Resource[], today: string, language: Language, isEnabled: () => boolean) {
  const canNotify = () => isEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted'
  if (!canNotify()) return

  const upcoming = resources.filter(isRenewal).filter((resource) => {
    const days = daysUntil(renewalDate(resource), today)
    return days >= 0 && days <= 7
  })

  if (!upcoming.length) return

  const t = makeTranslator(language)
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  for (const resource of upcoming) {
    if (!canNotify()) return
    const key = `${today}:${resource.id}:${renewalDate(resource)}`
    if (!await claimReminder(key, today)) continue
    if (!canNotify()) {
      // Pausing while IndexedDB was busy should not consume this reminder.
      await db.reminders.delete(key)
      return
    }

    const title = `StackAtlas · ${resource.name}`
    const options = { body: renewalTiming(daysUntil(renewalDate(resource), today), t), tag: key, icon: `${import.meta.env.BASE_URL}mark.svg` }
    try {
      if (registration?.active) await registration.showNotification(title, options)
      else new Notification(title, options)
    } catch (error) {
      await db.reminders.delete(key)
      throw error
    }
  }
}
