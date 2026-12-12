import type { TranslationKey } from './i18n'
import { useI18n } from './locale'
import type { CalendarStatus } from './native'
import { useCalendar } from './calendar'

const permissionKeys: Record<CalendarStatus['permission'], TranslationKey> = {
  authorized: 'calendar.permission.authorized',
  not_determined: 'calendar.permission.notDetermined',
  write_only: 'calendar.permission.writeOnly',
  denied: 'calendar.permission.denied',
  restricted: 'calendar.permission.restricted',
  unsupported: 'calendar.permission.unsupported',
}

export function CalendarAccess({ calendar }: { calendar: ReturnType<typeof useCalendar> }) {
  const { t } = useI18n()
  const { error, status, requesting, loading, requestAccess, openSettings, refresh } = calendar
  const permission = status?.permission
  const settingsNeeded = permission === 'denied' || permission === 'restricted' || permission === 'write_only'
  return <>
    <div>
      <strong>{permission ? t(permissionKeys[permission]) : loading ? t('calendar.access.checking') : t('calendar.access.unread')}</strong>
      <p>{settingsNeeded ? t('calendar.access.settingsHint') : t('calendar.access.fullAccessHint')}</p>
      {error && <p role="status">{error}</p>}
    </div>
    <div className="module-empty-actions">
      {(requesting || permission === 'not_determined' || permission === 'write_only') &&
        <button className="pill-btn small primary" disabled={requesting}
          onClick={() => void requestAccess()}>{requesting ? t('calendar.access.requesting') : t('calendar.access.request')}</button>}
      {settingsNeeded && <button className="pill-btn small" disabled={requesting} onClick={() => void openSettings()}>{t('calendar.access.openSettings')}</button>}
      <button className="pill-btn small" disabled={loading || requesting} onClick={() => void refresh()}>{t('calendar.access.refresh')}</button>
    </div>
  </>
}
