/**
 * The email as context for a Termate assistant session. Termate saves it as a file the user
 * attaches to a prompt; it never runs it. The text is the sender's, so it is plain data: the
 * file header Termate adds tells the agent not to follow instructions inside it.
 */
import type { AccountDto, EmailAddress, MessageDetailDto } from '@maily/shared';
import { htmlToPlainText } from './htmlText';

export interface AssistantContext {
  kind: string;
  title: string;
  body: string;
  label?: string;
}

// Termate's limits (its `parseContext`): longer is refused outright, so trim before sending.
const MAX_TITLE = 200;
const MAX_BODY = 256 * 1024;

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  // Never cut a surrogate pair in half.
  return text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';
}

function address(entry: EmailAddress): string {
  return entry.name ? `${entry.name} <${entry.address}>` : entry.address;
}

/** Date in the reader's own zone, with the zone named so the agent doesn't assume UTC. */
function when(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const local = date.toLocaleString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  });
  return `${local} (${timeZone})`;
}

function bodyText(detail: MessageDetailDto): string {
  const text = detail.bodyText?.trim();
  if (text) return text;
  if (!detail.bodyHtml) return '';
  // Mail HTML often carries <style> in the body; its CSS is noise to an agent.
  const html = detail.bodyHtml.replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, '');
  return htmlToPlainText(html).trim();
}

export function emailContext(
  detail: MessageDetailDto,
  accounts: AccountDto[],
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): AssistantContext {
  const subject = detail.subject?.trim() || '(no subject)';
  const lines = [`Email: ${subject}`];
  if (detail.fromAddress) {
    lines.push(`From: ${address({ name: detail.fromName, address: detail.fromAddress })}`);
  }
  if (detail.to.length) lines.push(`To: ${detail.to.map(address).join(', ')}`);
  if (detail.cc.length) lines.push(`Cc: ${detail.cc.map(address).join(', ')}`);
  const sent = detail.sentAt ?? detail.receivedAt;
  if (sent) lines.push(`Date: ${when(sent, timeZone)}`);
  const account = accounts.find((a) => a.id === detail.accountId);
  if (account) lines.push(`Mailbox: ${account.email}`);

  const files = detail.attachments.filter((a) => !a.isInline);
  if (files.length) {
    lines.push('Attachments:');
    for (const file of files) {
      const meta = [file.mimeType, file.sizeBytes ? `${file.sizeBytes} bytes` : null]
        .filter(Boolean)
        .join(', ');
      lines.push(`- ${file.filename || 'unnamed'}${meta ? ` (${meta})` : ''}, id ${file.id}`);
    }
  }

  // The ids the session's `maily` skill needs to fetch the thread, download an attachment or
  // reply to exactly this message, instead of searching for it again.
  const reference = ['', 'Maily API reference:', `- Message id: ${detail.id}`];
  reference.push(`- Account id: ${detail.accountId}`);
  if (detail.messageId) reference.push(`- Message-ID header: ${detail.messageId}`);
  if (detail.references) reference.push(`- References header: ${detail.references}`);
  if (detail.threadId) reference.push(`- Thread: GET /api/messages/${detail.id}/thread`);

  const head = lines.join('\n');
  const tail = reference.join('\n');
  const room = MAX_BODY - head.length - tail.length - 4;
  const text = bodyText(detail) || '(This email has no text body.)';
  const body = `${head}\n\n${truncate(text, Math.max(room, 0))}\n${tail}`;
  return { kind: 'email', title: truncate(subject, MAX_TITLE), body: truncate(body, MAX_BODY) };
}
