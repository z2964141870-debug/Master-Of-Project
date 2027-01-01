const TURN_SEND_TIMEOUT_ZH = '发送超时或连接中断：草稿已保留，未自动重发。请先核对聊天记录确认是否已送达，再手动重试。'
const TURN_SEND_TIMEOUT_EN = 'Send timed out or connection dropped. Your draft is preserved and was not auto-resent; check the chat history before retrying manually.'

/** IPC preserves error text, not custom Error prototypes. Match only known
 * transport/validation failures, never provider login or arbitrary run errors. */
export function isServerConnectionError(message: string | null | undefined): boolean {
  const detail = (message ?? '').replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(?:Error|TypeError):\s*/, '').trim()
  return detail === TURN_SEND_TIMEOUT_ZH
    || detail === TURN_SEND_TIMEOUT_EN
    || /^(?:fetch failed|Failed to fetch|Network request failed)(?:\.|$)/i.test(detail)
    || /^(?:TimeoutError: )?The operation was aborted due to timeout\.?$/.test(detail)
    || detail === 'The server profile has not passed its identity check.'
}

export function isTurnSendTimeoutOrConnectionError(message: string | null | undefined): boolean {
  const detail = (message ?? '').replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(?:Error|TypeError):\s*/, '').trim()
  if (!detail) return false
  return isServerConnectionError(detail)
    || /\b(?:UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH)\b/i.test(detail)
    || /still accepting this message/i.test(detail)
    || /\btimed out\b/i.test(detail)
}

export function formatTurnSendError(message: string, locale: string): string {
  if (!isTurnSendTimeoutOrConnectionError(message)) return message
  return locale.startsWith('zh') ? TURN_SEND_TIMEOUT_ZH : TURN_SEND_TIMEOUT_EN
}
