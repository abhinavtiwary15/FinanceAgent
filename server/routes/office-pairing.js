const express = require('express');
const { createRateLimiter } = require('../middleware/rate-limit');
const { createOfficeDevices, COOKIE, DEVICE_MS } = require('../auth/office-devices');

function pairingPage(res, status, message = '') {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.status(status).type('html').send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pair this device | FinAgent</title>
<style>body{background:#181d19;color:#f7f3e8;font:1rem system-ui;margin:0;padding:10vh 1.25rem}
main{max-width:32rem;margin:auto}p{line-height:1.55}label,input,button{display:block}
input,button{font:inherit;padding:.7rem;margin:.6rem 0 1.2rem;border-radius:.25rem}
input{box-sizing:border-box;width:100%}button{background:#dec78f;color:#181d19;border:0;font-weight:700}
[role=alert]{color:#ffc2b0}</style>
<main><p>FinAgent Office</p><h1>Pair this device</h1>
<p>Enter the one-time code from your office administrator. Codes expire after 10 minutes.</p>
${message ? '<p role="alert">' + message + '</p>' : ''}
<form method="post" action="/office/pair">
<label for="pairing-code">Pairing code</label>
<input id="pairing-code" name="code" type="password" autocomplete="off" maxlength="24" required>
<button>Pair device</button>
</form><p>After pairing, sign in with your own office access key.</p></main></html>`);
}

function mountOfficePairing(app, config) {
  const devices = createOfficeDevices(config.officeDatabase);
  const throttle = createRateLimiter(10);
  const address = config.officeTransport.address;
  const trusted = req => devices.trusted(req.get('cookie'));
  app.get('/office/pair', (req, res) => {
    if (trusted(req)) return res.set('Cache-Control', 'no-store').redirect(303, '/sign-in');
    return pairingPage(res, 200);
  });
  app.post('/office/pair', express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 1 }), (req, res) => {
    if (req.get('origin') !== address.origin) return res.sendStatus(403);
    if (throttle(req.socket.remoteAddress, res)) return;
    if (trusted(req)) return res.set('Cache-Control', 'no-store').redirect(303, '/sign-in');
    const credential = devices.redeem(req.body?.code?.trim?.());
    if (!credential) return pairingPage(res, 400, 'This code is invalid, expired or already used. Ask your administrator for a new code.');
    res.set('Cache-Control', 'no-store');
    res.cookie(COOKIE, credential, { path: '/', secure: true, httpOnly: true, sameSite: 'strict', maxAge: DEVICE_MS });
    return res.redirect(303, '/sign-in');
  }, (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 413) return pairingPage(res, 413, 'The code submission was too large. Enter only the pairing code.');
    if (error.status === 400) return pairingPage(res, 400, 'The code submission could not be read. Enter it again.');
    return pairingPage(res, 503, 'Pairing is temporarily unavailable. Ask your office administrator to check the host.');
  });
  app.use((req, res, next) => {
    if (trusted(req) || (req.method === 'GET' && /^\/api(?:\/v1)?\/health\/?$/i.test(req.path))) return next();
    res.set('Cache-Control', 'no-store');
    if (/^\/api(?:\/|$)/i.test(req.path)) {
      return res.status(403).json({ code: 'DEVICE_PAIRING_REQUIRED', error: 'Pair this device with the office before signing in.' });
    }
    if (['GET', 'HEAD'].includes(req.method)) return res.redirect(303, '/office/pair');
    return res.sendStatus(403);
  });
  return devices;
}

module.exports = { mountOfficePairing };
