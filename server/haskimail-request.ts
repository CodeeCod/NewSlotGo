export type HaskimailRequestPayload = {
  From: string;
  To: string;
  Subject: string;
  TextBody: string;
  MessageStream?: string;
};

export function buildHaskimailRequestDiagnostic(body: HaskimailRequestPayload) {
  return {
    method: 'POST',
    url: 'https://api.haskimail.ru/email',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Haskimail-Server-Token': '[СКРЫТ — Server API Token]',
    },
    body,
  };
}
