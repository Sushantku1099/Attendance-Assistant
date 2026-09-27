import type { Bindings, PushSubscription } from './types';

async function base64UrlToBytes(value: string): Promise<Uint8Array<ArrayBuffer>> {
  const base64 = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');

  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export async function createVapidJwt(
  endpoint: string,
  subject: string,
  publicKeyBase64Url: string,
  privateKeyBase64Url: string
): Promise<string> {
  const url = new URL(endpoint);

  const audience = `${url.protocol}//${url.host}`;

  const header = {
    alg: "ES256",
    typ: "JWT"
  };

  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: subject
  };

  const encode = (obj: unknown) =>
    bytesToBase64Url(
      new TextEncoder().encode(JSON.stringify(obj))
    );

  const encodedHeader = encode(header);
  const encodedPayload = encode(payload);

  const signingInput =
    `${encodedHeader}.${encodedPayload}`;

  /*
   * web-push stores:
   *
   * private key = 32-byte P-256 scalar
   * public key  = 65-byte uncompressed P-256 point
   *
   * Web Crypto cannot import the private scalar as:
   * importKey("raw", ..., ECDSA, ["sign"])
   *
   * So construct a JWK containing:
   *   kty = EC
   *   crv = P-256
   *   x   = public key X coordinate
   *   y   = public key Y coordinate
   *   d   = private scalar
   */

  const privateKeyBytes =
    await base64UrlToBytes(privateKeyBase64Url);

  const publicKeyBytes =
    await base64UrlToBytes(publicKeyBase64Url);

  if (privateKeyBytes.length !== 32) {
    throw new Error(
      `Invalid VAPID private key length: ${privateKeyBytes.length} bytes`
    );
  }

  if (
    publicKeyBytes.length !== 65 ||
    publicKeyBytes[0] !== 0x04
  ) {
    throw new Error(
      `Invalid VAPID public key format: ${publicKeyBytes.length} bytes`
    );
  }

  // Uncompressed EC point:
  //
  // 0x04 | 32-byte X | 32-byte Y
  //
  const x = bytesToBase64Url(
    publicKeyBytes.slice(1, 33)
  );

  const y = bytesToBase64Url(
    publicKeyBytes.slice(33, 65)
  );

  const d = bytesToBase64Url(privateKeyBytes);

  const jwk = {
    kty: "EC",
    crv: "P-256",
    x,
    y,
    d,
    ext: true
  };

  const privateKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    {
      name: "ECDSA",
      namedCurve: "P-256"
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    {
      name: "ECDSA",
      hash: "SHA-256"
    },
    privateKey,
    new TextEncoder().encode(signingInput)
  );

  /*
   * Web Crypto returns ES256 as:
   *
   *   r || s
   *
   * which is exactly the 64-byte signature format
   * required by JWT ES256.
   */

  const encodedSignature =
    bytesToBase64Url(
      new Uint8Array(signature)
    );

  return `${signingInput}.${encodedSignature}`;
}

export async function hkdf(
  keyMaterial: ArrayBuffer,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyMaterial,
    'HKDF',
    false,
    ['deriveBits']
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info,
    },
    key,
    length * 8
  );

  return new Uint8Array(bits);
}

export async function encryptPayload(
  subscription: PushSubscription,
  payload: string
): Promise<{
  body: ArrayBuffer;
  salt: Uint8Array<ArrayBuffer>;
}> {
  const encoder = new TextEncoder();

  const clientPublicKey = await base64UrlToBytes(
    subscription.keys.p256dh
  );

  const authSecret = await base64UrlToBytes(
    subscription.keys.auth
  );

  const ephemeralKeyPair = await crypto.subtle.generateKey(
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    true,
    ['deriveBits']
  );

  const ephemeralPublicKey = new Uint8Array(
    await crypto.subtle.exportKey(
      'raw',
      ephemeralKeyPair.publicKey
    )
  );

  const clientKey = await crypto.subtle.importKey(
    'raw',
    clientPublicKey,
    {
      name: 'ECDH',
      namedCurve: 'P-256',
    },
    false,
    []
  );

  const sharedSecret = await crypto.subtle.deriveBits(
    {
      name: 'ECDH',
      public: clientKey,
    },
    ephemeralKeyPair.privateKey,
    256
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));

  const webPushInfo = new Uint8Array(
    14 + clientPublicKey.length + ephemeralPublicKey.length
  );
  webPushInfo.set(encoder.encode('WebPush: info\0'), 0);
  webPushInfo.set(clientPublicKey, 14);
  webPushInfo.set(ephemeralPublicKey, 14 + clientPublicKey.length);

  const prk = await hkdf(
    sharedSecret,
    authSecret,
    webPushInfo,
    32
  );

  const cekInfo = encoder.encode(
    'Content-Encoding: aes128gcm\0'
  );

  const nonceInfo = encoder.encode(
    'Content-Encoding: nonce\0'
  );

  const cek = await hkdf(
    prk.buffer,
    salt,
    cekInfo,
    16
  );

  const nonce = await hkdf(
    prk.buffer,
    salt,
    nonceInfo,
    12
  );

  const aesKey = await crypto.subtle.importKey(
    'raw',
    cek,
    {
      name: 'AES-GCM',
    },
    false,
    ['encrypt']
  );

  const plaintext = encoder.encode(payload);

  const paddedPayload = new Uint8Array(
    plaintext.length + 1
  );

  paddedPayload.set(plaintext);
  paddedPayload[plaintext.length] = 2;

  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
    },
    aesKey,
    paddedPayload
  );

  const recordSize = 4096;

  const header = new Uint8Array(21 + 65);

  header.set(salt, 0);

  const view = new DataView(
    header.buffer,
    16,
    4
  );

  view.setUint32(0, recordSize);

  header[20] = 65;

  header.set(ephemeralPublicKey, 21);

  const body = new Uint8Array(
    header.length + encrypted.byteLength
  );

  body.set(header);
  body.set(
    new Uint8Array(encrypted),
    header.length
  );

  return {
    body: body.buffer,
    salt,
  };
}

export async function sendWebPush(
  subscription: PushSubscription,
  payload: unknown,
  env: Bindings
): Promise<Response> {
  const jwt = await createVapidJwt(
    subscription.endpoint,
    env.VAPID_SUBJECT,
    env.VAPID_PUBLIC_KEY,
    env.VAPID_PRIVATE_KEY
  );

  const { body } = await encryptPayload(
    subscription,
    JSON.stringify(payload)
  );

  return fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
    },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(6000),
  });
}

