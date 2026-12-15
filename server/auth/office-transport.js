const { X509Certificate, createPrivateKey } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { isIPv4 } = require('node:net');
const path = require('node:path');

function privateOfficeOrigin(value) {
  const url = new URL(value);
  const [a, b] = url.hostname.split('.').map(Number);
  const privateIP = url.hostname === '127.0.0.1' || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168);
  if (url.protocol !== 'https:' || !isIPv4(url.hostname) || !privateIP ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('The office address must be an HTTPS origin with a private IPv4 address.');
  }
  return url;
}

function inspectOfficeCertificate(pem, hostname, now = Date.now()) {
  const cert = new X509Certificate(pem);
  if (!cert.checkIP(hostname)) throw new Error('The office certificate must name the exact office IP address.');
  if (!(Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))) {
    throw new Error('The office certificate is outside its validity period.');
  }
  return cert;
}

function validateCertificatePin(value) {
  if (typeof value !== 'string' || !/^(?:[a-f\d]{2}:){31}[a-f\d]{2}$/i.test(value)) {
    throw new Error('Supply the office host’s full SHA-256 certificate fingerprint.');
  }
  return value.toUpperCase();
}

function matchesOfficeCertificate(request, address, expectedPin) {
  if (request.hostname !== address.hostname) return false;
  try {
    return inspectOfficeCertificate(request.certificate.data, address.hostname).fingerprint256 === expectedPin;
  } catch {
    return false;
  }
}

function readOfficeTls(config) {
  const cert = readFileSync(config.certFile);
  const key = readFileSync(config.keyFile);
  const certificate = inspectOfficeCertificate(cert, config.address.hostname);
  if (!certificate.checkPrivateKey(createPrivateKey(key))) throw new Error('The office TLS key does not match its certificate.');
  return { cert, key, minVersion: 'TLSv1.2', fingerprint: certificate.fingerprint256,
    expiresAt: new Date(certificate.validTo).toISOString() };
}

function officeTransportConfig(env) {
  const origin = env.DECISIONFORGE_OFFICE_ORIGIN;
  const certFile = env.DECISIONFORGE_OFFICE_CERT;
  const keyFile = env.DECISIONFORGE_OFFICE_KEY;
  if (!origin && !certFile && !keyFile) return null;
  if (!origin || !path.isAbsolute(certFile || '') || !path.isAbsolute(keyFile || '') ||
      env.DECISIONFORGE_BIND_HOST || env.PORT) {
    throw new Error('Configure an office HTTPS origin and absolute certificate/key paths. Remove the separate host and port overrides.');
  }
  return { address: privateOfficeOrigin(origin), certFile, keyFile };
}

module.exports = {
  privateOfficeOrigin, inspectOfficeCertificate, validateCertificatePin, matchesOfficeCertificate,
  readOfficeTls, officeTransportConfig,
};
