import type { AppointmentErrorCode, AppointmentFailure } from './types'

const messages: Record<AppointmentErrorCode, string> = {
  APPOINTMENT_NOT_FOUND: 'Запись не найдена.',
  APPOINTMENT_ALREADY_CANCELLED: 'Запись уже отменена.',
  APPOINTMENT_ALREADY_STARTED: 'Запись уже началась.',
  APPOINTMENT_VERSION_CONFLICT: 'Запись была изменена. Обновите данные и повторите операцию.',
  SLOT_NOT_AVAILABLE: 'Выбранное время недоступно.',
  STAFF_UNAVAILABLE: 'Сотрудник недоступен в выбранное время.',
  SERVICE_UNAVAILABLE: 'Услуга недоступна.',
  BRANCH_UNAVAILABLE: 'Филиал недоступен.',
  INVALID_DATE: 'Некорректная дата записи.',
  INVALID_TIME: 'Некорректное время записи.',
  INVALID_APPOINTMENT: 'Некорректные данные записи.',
  PLAN_RESTRICTION: 'Операция недоступна по текущему тарифу.',
  ORGANIZATION_UNAVAILABLE: 'Организация временно недоступна.',
  VERIFICATION_REQUIRED: 'Требуется подтверждение контактных данных.',
  OPERATION_NOT_ALLOWED: 'Операция недоступна для текущего пользователя.',
  IDEMPOTENCY_CONFLICT: 'Ключ операции уже использован с другими данными.',
  INTERNAL_ERROR: 'Не удалось выполнить операцию с записью.',
}

export function appointmentFailure(code: AppointmentErrorCode, message = messages[code]): AppointmentFailure {
  return { ok: false, error: { code, message } }
}
