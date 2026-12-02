import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMime, uploadAttachmentOptions } from './compose.js';

test('Bcc survives in draft MIME and is stripped from outgoing MIME', async () => {
  const account = { email: 'sender@example.com' };
  const request = {
    to: [],
    bcc: ['private@example.com'],
    subject: 'Test',
    text: 'Hello',
  };

  const draft = await buildMime(account, request, { keepBcc: true });
  assert.match(draft.raw.toString(), /^Bcc: private@example\.com\r?$/m);
  const outgoing = await buildMime(account, request);
  assert.doesNotMatch(outgoing.raw.toString(), /private@example\.com/);
});

test('a dropped composer image becomes an inline CID MIME part', () => {
  const options = uploadAttachmentOptions(
    {
      uploadId: 'ignored-here',
      filename: 'photo.png',
      mimeType: 'image/png',
      isInline: true,
      contentId: 'photo@inline',
    },
    '/staged/photo',
  );
  assert.equal(options.path, '/staged/photo');
  assert.equal(options.cid, 'photo@inline');
  assert.equal(options.contentDisposition, 'inline');
});

test('a paperclip upload remains a regular attachment', () => {
  const options = uploadAttachmentOptions(
    { uploadId: 'ignored-here', filename: 'notes.txt', mimeType: 'text/plain' },
    '/staged/notes',
  );
  assert.equal(options.cid, undefined);
  assert.equal(options.contentDisposition, undefined);
});
