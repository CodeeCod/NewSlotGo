export type ApiErrorPayload = {
  error?: string | { code?: string; message?: string; details?: unknown };
  message?: string;
  code?: string;
  details?: unknown;
};

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Проверьте корректность введённых данных.',
  401: 'Сессия истекла или недействительна. Войдите в SlotGo заново.',
  403: 'Недостаточно прав для выполнения этого действия.',
  404: 'Запрашиваемые данные или раздел не найдены.',
  405: 'Это действие недоступно для данного запроса.',
  409: 'Данные изменились или действие конфликтует с текущим состоянием. Обновите страницу и повторите попытку.',
  410: 'Срок действия ссылки или операции истёк. Запросите новую ссылку.',
  413: 'Размер отправляемых данных превышает допустимый лимит.',
  415: 'Формат отправляемых данных не поддерживается.',
  422: 'Проверьте поля формы: часть данных заполнена некорректно.',
  429: 'Слишком много запросов. Подождите немного и повторите попытку.',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const message = value.trim();
  if (!message || message.length > 1200 || /<\/?(html|body|script|!doctype)/i.test(message)) return undefined;
  return message;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;
  readonly retryAfterMs?: number;

  constructor(options: {
    status: number;
    message?: string;
    code?: string;
    details?: unknown;
    retryAfterMs?: number;
  }) {
    super(options.message || STATUS_MESSAGES[options.status] || `Не удалось выполнить запрос (HTTP ${options.status}).`);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const raw = await response.text().catch(() => '');
  let payload: unknown;
  if (raw) {
    try { payload = JSON.parse(raw); } catch { payload = undefined; }
  }

  const root = isRecord(payload) ? payload : undefined;
  const nestedError = root && isRecord(root.error) ? root.error : undefined;
  const message =
    safeMessage(nestedError?.message) ||
    safeMessage(root?.message) ||
    safeMessage(root?.error) ||
    (!root ? safeMessage(raw) : undefined);

  const retryAfter = response.headers.get('Retry-After');
  const retryAfterMs = retryAfter
    ? /^\d+(?:\.\d+)?$/.test(retryAfter)
      ? Math.max(0, Number(retryAfter) * 1000)
      : Math.max(0, Date.parse(retryAfter) - Date.now())
    : undefined;

  return new ApiError({
    status: response.status,
    message,
    code: safeMessage(nestedError?.code) || safeMessage(root?.code),
    details: nestedError?.details ?? root?.details,
    retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
  });
}

export function getApiErrorMessage(error: unknown, fallback = 'Не удалось выполнить запрос. Повторите попытку.') {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError || (error instanceof Error && /failed to fetch|networkerror|load failed/i.test(error.message))) {
    return 'Не удалось связаться с сервером. Проверьте подключение к интернету и повторите попытку.';
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}
