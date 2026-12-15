const { address } = require('./case-outreach');
const { getMailboxEnv } = require('../config/env');

function createCaseMailbox(env = process.env, request = fetch, now = Date.now) {
  const {
    accessToken: temporaryToken,
    refreshToken,
    clientId,
    clientSecret,
    sender,
    tenant,
    recipients: rawRecipients,
  } = getMailboxEnv(env);
  if (!temporaryToken && !refreshToken) return null;
  if (refreshToken && (!clientId || !clientSecret)) throw new Error('Case Gmail refresh requires an OAuth client ID and secret.');
  const recipients = new Set((rawRecipients || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
  if (!sender || !address.test(sender) || !tenant || !recipients.size || [...recipients].some(value => !address.test(value))) {
    throw new Error('Case Gmail requires a sender, firm, and approved test recipients.');
  }

  let cached;
  let refresh;
  let verified;

  async function refreshAccess() {
    const response = await request('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken,
        client_id: clientId, client_secret: clientSecret }),
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Gmail OAuth refresh failed.');
    const result = await response.json();
    if (typeof result.access_token !== 'string' || !/^[!-~]{10,4096}$/.test(result.access_token) ||
        !Number.isFinite(result.expires_in) || result.expires_in < 1 || result.expires_in > 86400) {
      throw new Error('Gmail OAuth returned an invalid token.');
    }
    verified = null;
    cached = { token: result.access_token, renewAt: now() + result.expires_in * 1000 - Math.min(60000, result.expires_in * 500) };
    return cached.token;
  }

  async function accessToken() {
    if (!refreshToken) return temporaryToken;
    if (cached?.renewAt > now()) return cached.token;
    refresh ??= refreshAccess().finally(() => { refresh = null; });
    return refresh;
  }

  async function gmail(endpoint, body, authorization) {
    const token = authorization ?? await accessToken();
    const response = await request('https://gmail.googleapis.com/gmail/v1/users/me/' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (response.status === 401 && cached?.token === token) cached = null;
      throw new Error('Gmail request failed.');
    }
    return response.json();
  }

  async function verifySender() {
    const token = await accessToken();
    if (verified && verified.token === token && verified.expiresAt > now()) return token;
    const profile = await gmail('profile', undefined, token);
    if (profile.emailAddress?.toLowerCase() !== sender.toLowerCase()) {
      throw new Error('Gmail credentials do not belong to the configured sender.');
    }
    verified = { token, expiresAt: now() + 300_000 };
    return token;
  }

  const header = (message, name) => message.payload?.headers?.find(item => item.name?.toLowerCase() === name)?.value;
  const senderAddress = message => {
    const raw = header(message, 'from')?.trim().toLowerCase() || '';
    return raw.match(/<([^<>]+)>$/)?.[1] || raw;
  };
  const isAutoResponder = message => {
    const autoSubmitted = header(message, 'auto-submitted')?.trim().toLowerCase();
    if (autoSubmitted && autoSubmitted !== 'no') return true;
    const xAutoreply = header(message, 'x-autoreply')?.trim().toLowerCase();
    if (xAutoreply && ['yes', 'true', '1'].includes(xAutoreply)) return true;
    const precedence = header(message, 'precedence')?.trim().toLowerCase();
    return ['bulk', 'auto_reply', 'junk', 'list'].includes(precedence);
  };
  const isBounce = message => {
    const from = senderAddress(message);
    if (/^(?:mailer-daemon|postmaster)@/.test(from)) return true;
    const contentType = header(message, 'content-type')?.toLowerCase() || '';
    if (contentType.includes('multipart/report') && contentType.includes('delivery-status')) return true;
    const subject = header(message, 'subject')?.trim().toLowerCase() || '';
    return subject.startsWith('delivery status notification (failure)') ||
      subject.startsWith('undelivered mail returned to sender');
  };
  const allows = (firm, recipient) => firm === tenant && recipients.has(recipient);

  async function checkThread(job) {
    if (!allows(job.tenant, job.recipient)) throw new Error('Mailbox scope changed.');
    const token = await verifySender();
    const query = [
      'From', 'Auto-Submitted', 'X-Autoreply', 'Precedence', 'Content-Type', 'Subject',
    ].map(h => 'metadataHeaders=' + encodeURIComponent(h)).join('&');
    const thread = await gmail('threads/' + encodeURIComponent(job.first_thread) + '?format=metadata&' + query, undefined, token);
    if (!Array.isArray(thread.messages)) throw new Error('Gmail did not return thread metadata.');
    const inbound = thread.messages.filter(m => !m.labelIds?.includes('SENT') && !m.labelIds?.includes('DRAFT'));
    const reply = inbound.find(m => senderAddress(m) === job.recipient && !isBounce(m) && !isAutoResponder(m));
    const bounce = inbound.find(isBounce);
    return { reply: reply?.id || null, bounce: Boolean(!reply && bounce) };
  }

  return {
    allows,
    async check() { await verifySender(); },
    async prepare(job) {
      if (!allows(job.tenant, job.recipient)) throw new Error('Mailbox scope changed.');
      const token = await verifySender();
      let references = [];
      if (job.kind === 'reminder') {
        const initial = await gmail('messages/' + encodeURIComponent(job.first_message) + '?format=metadata&metadataHeaders=Message-ID', undefined, token);
        const replyTo = header(initial, 'message-id');
        if (!/^<[^<>\s]+>$/.test(replyTo || '')) throw new Error('Original message ID is unavailable.');
        references = ['In-Reply-To: ' + replyTo, 'References: ' + replyTo];
      }
      const encodeRfc2047 = value => {
        if (/^[\x20-\x7e]+$/.test(value)) return value;
        const words = [];
        let current = '';
        for (const ch of value) {
          if (Buffer.byteLength(current + ch, 'utf8') > 45 && current) {
            words.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
            current = ch;
          } else {
            current += ch;
          }
        }
        if (current) words.push(`=?UTF-8?B?${Buffer.from(current, 'utf8').toString('base64')}?=`);
        return words.join('\r\n ');
      };
      const message = [
        'From: ' + sender, 'To: ' + job.recipient, 'Subject: ' + encodeRfc2047(job.subject),
        'Message-ID: <' + job.id + '@decisionforge.local>', ...references,
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64', '',
        Buffer.from(job.body).toString('base64').match(/.{1,76}/g).join('\r\n'),
      ].join('\r\n');
      const body = {
        raw: Buffer.from(message).toString('base64url'),
        ...(job.first_thread && { threadId: job.first_thread }),
      };
      return async () => {
        const receipt = await gmail('messages/send', body, token);
        if (!receipt.id || !receipt.threadId) throw new Error('Gmail did not return a delivery receipt.');
        return receipt;
      };
    },
    async send(job) {
      const deliver = await this.prepare(job);
      return deliver();
    },
    checkThread,
    async findReply(job) {
      const { reply } = await checkThread(job);
      return reply;
    },
  };
}

module.exports = { createCaseMailbox };
