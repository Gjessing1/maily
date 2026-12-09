import { describe, expect, it } from 'vitest';
import type { AccountDto, MessageDetailDto } from '@maily/shared';
import { emailContext } from './assistantContext';

const accounts: AccountDto[] = [
  { id: 'acc-1', email: 'me@example.com', displayName: null, provider: 'gmail' },
];

function message(overrides: Partial<MessageDetailDto> = {}): MessageDetailDto {
  return {
    id: 'msg-1',
    accountId: 'acc-1',
    threadId: 'thr-1',
    subject: 'Lunch on Friday?',
    fromName: 'Ana',
    fromAddress: 'ana@example.org',
    to: [{ name: null, address: 'me@example.com' }],
    cc: [],
    snippet: null,
    sentAt: '2026-12-09T11:30:00.000Z',
    receivedAt: '2026-12-09T11:30:05.000Z',
    seen: true,
    flagged: false,
    localOnly: false,
    folderIds: [],
    attachments: [],
    messageId: '<abc@example.org>',
    bodyText: 'Are you free at noon?',
    bodyHtml: null,
    inReplyTo: null,
    references: null,
    ...overrides,
  };
}

describe('emailContext', () => {
  it('describes the email and the ids the maily skill needs', () => {
    const context = emailContext(message(), accounts, 'Europe/Oslo');
    expect(context.kind).toBe('email');
    expect(context.title).toBe('Lunch on Friday?');
    expect(context.body).toContain('From: Ana <ana@example.org>');
    expect(context.body).toContain('To: me@example.com');
    expect(context.body).toContain('12:30 (Europe/Oslo)');
    expect(context.body).toContain('Mailbox: me@example.com');
    expect(context.body).toContain('Are you free at noon?');
    expect(context.body).toContain('- Message id: msg-1');
    expect(context.body).toContain('- Account id: acc-1');
    expect(context.body).toContain('- Message-ID header: <abc@example.org>');
    expect(context.body).toContain('GET /api/messages/msg-1/thread');
  });

  it('lists real attachments with their ids and skips inline images', () => {
    const context = emailContext(
      message({
        attachments: [
          {
            id: 'att-1',
            filename: 'invoice.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            isInline: false,
            downloaded: false,
          },
          {
            id: 'att-2',
            filename: 'logo.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            isInline: true,
            downloaded: true,
          },
        ],
      }),
      accounts,
      'UTC',
    );
    expect(context.body).toContain('- invoice.pdf (application/pdf, 2048 bytes), id att-1');
    expect(context.body).not.toContain('logo.png');
  });

  it('falls back to the HTML body without its stylesheet', () => {
    const context = emailContext(
      message({
        bodyText: null,
        bodyHtml: '<style>p { color: red }</style><p>Hello <b>there</b></p>',
      }),
      accounts,
      'UTC',
    );
    expect(context.body).toContain('Hello there');
    expect(context.body).not.toContain('color: red');
  });

  it('stays within Termate’s size limits', () => {
    const context = emailContext(
      message({ subject: 'x'.repeat(500), bodyText: 'y'.repeat(400 * 1024) }),
      accounts,
      'UTC',
    );
    expect(context.title.length).toBeLessThanOrEqual(200);
    expect(context.body.length).toBeLessThanOrEqual(256 * 1024);
    // The API reference survives the cut.
    expect(context.body).toContain('- Message id: msg-1');
  });

  it('names a message without a subject', () => {
    expect(emailContext(message({ subject: '  ' }), accounts, 'UTC').title).toBe('(no subject)');
  });
});
