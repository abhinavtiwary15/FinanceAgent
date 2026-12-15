const assert = require('node:assert/strict');
const test = require('node:test');
const { createCaseMailbox } = require('../../server/services/case-gmail');

test('Gmail transport threads the approved reminder and recognizes only a matching inbound reply', async () => {
  const calls = [];
  const config = {
    CASE_GMAIL_ACCESS_TOKEN: 'fixture-token', CASE_GMAIL_SENDER: 'firm@example.test',
    CASE_GMAIL_TENANT: 'firm', CASE_GMAIL_RECIPIENTS: 'supplier@example.test',
  };
  const mailbox = createCaseMailbox(config, async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/profile')) return Response.json({ emailAddress: 'firm@example.test' });
    if (url.includes('/threads/')) return Response.json({ messages: [
      { id: 'sent-copy', labelIds: ['SENT'], payload: { headers: [{ name: 'From', value: 'supplier@example.test' }] } },
      { id: 'unrelated', payload: { headers: [{ name: 'From', value: 'other@example.test' }] } },
      { id: 'expected-reply', payload: { headers: [{ name: 'From', value: 'Vendor <supplier@example.test>' }] } },
    ] });
    if (options.method === 'GET') return Response.json({ payload: { headers: [{ name: 'Message-ID', value: '<original@example.test>' }] } });
    return Response.json({ id: 'reminder-receipt', threadId: 'thread-1' });
  });
  const approved = {
    id: 'fixture-action', tenant: 'firm', recipient: 'supplier@example.test', subject: 'Invoice query',
    body: 'कृपया उत्तर दें।', kind: 'reminder', first_message: 'original', first_thread: 'thread-1',
  };
  await assert.rejects(mailbox.send({ ...approved, tenant: 'other' }), /scope/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await mailbox.send(approved), { id: 'reminder-receipt', threadId: 'thread-1' });
  const posted = JSON.parse(calls[2].options.body);
  const [headers, body] = Buffer.from(posted.raw, 'base64url').toString().split('\r\n\r\n');
  assert.equal(posted.threadId, 'thread-1');
  assert.match(headers, /In-Reply-To: <original@example.test>/);
  assert.equal(Buffer.from(body, 'base64').toString(), approved.body);
  assert.equal(await mailbox.findReply(approved), 'expected-reply');
  console.log('Gmail fixture:', posted.threadId, '| matching inbound reply correlated');
});

test('Gmail refreshes expired tokens and rejects credentials for a different mailbox before sending', async () => {
  let clock = 1000000;
  let tokens = 0;
  let sends = 0;
  let profile = 'firm@example.test';
  const config = {
    CASE_GMAIL_REFRESH_TOKEN: 'fixture-refresh', CASE_GMAIL_OAUTH_CLIENT_ID: 'fixture-client',
    CASE_GMAIL_OAUTH_CLIENT_SECRET: 'fixture-secret', CASE_GMAIL_SENDER: profile,
    CASE_GMAIL_TENANT: 'firm', CASE_GMAIL_RECIPIENTS: 'supplier@example.test',
  };
  const mailbox = createCaseMailbox(config, async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      assert.equal(options.body.get('grant_type'), 'refresh_token');
      assert.equal(options.body.get('refresh_token'), 'fixture-refresh');
      return Response.json({ access_token: 'fixture-token-' + ++tokens, expires_in: 120 });
    }
    assert.equal(options.headers.Authorization, 'Bearer fixture-token-' + tokens);
    if (url.endsWith('/profile')) return Response.json({ emailAddress: profile });
    if (url.endsWith('/messages/send')) {
      sends++;
      return Response.json({ id: 'mail-fixture', threadId: 'thread-fixture' });
    }
    throw new Error('Unexpected provider request');
  }, () => clock);
  await mailbox.check();
  await mailbox.check();
  assert.equal(tokens, 1);
  clock += 61000;
  const message = { id: 'fixture-id', tenant: 'firm', recipient: 'supplier@example.test',
    kind: 'first', subject: 'Synthetic fixture', body: 'Approved body' };
  await mailbox.send(message);
  assert.equal(tokens, 2);
  assert.equal(sends, 1);
  clock += 61000;
  profile = 'different@example.test';
  await assert.rejects(mailbox.send(message), /configured sender/);
  assert.equal(tokens, 3);
  assert.equal(sends, 1);
});
