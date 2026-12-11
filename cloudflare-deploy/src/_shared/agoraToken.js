const encoder = new TextEncoder();
const hmac = { name: 'HMAC', hash: 'SHA-256' };
const RTC_SERVICE = 1;
const JOIN_CHANNEL = 1;
const PUBLISH_AUDIO = 2;
const PUBLISH_VIDEO = 3;
const PUBLISH_DATA = 4;

async function sign(key, message) {
  const imported = await crypto.subtle.importKey('raw', key, hmac, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, message));
}

function uint32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

export async function buildRtcTokenWithUid({
  appId, appCertificate, channelName, uid, role, tokenExpireSeconds, privilegeExpireSeconds,
  issueTs = Math.floor(Date.now() / 1000),
  salt = (crypto.getRandomValues(new Uint32Array(1))[0] % 99_999_999) + 1,
}) {
  const app = encoder.encode(appId);
  const channel = encoder.encode(channelName);
  const account = encoder.encode(uid === 0 ? '' : String(uid));
  if (!/^[a-f\d]{32}$/i.test(appId) || !/^[a-f\d]{32}$/i.test(appCertificate) ||
      !channel.length || channel.length > 64 || !Number.isInteger(uid) || uid < 0 || uid > 0xffffffff ||
      (role !== 'publisher' && role !== 'subscriber')) throw new TypeError('无效的语音签发参数');

  const privileges = role === 'publisher' ? [JOIN_CHANNEL, PUBLISH_AUDIO, PUBLISH_VIDEO, PUBLISH_DATA] : [JOIN_CHANNEL];
  const signatureSize = 32;
  const signatureEnd = 2 + signatureSize;
  const content = new Uint8Array(signatureEnd + 24 + app.length + channel.length + account.length + 6 * privileges.length);
  const view = new DataView(content.buffer);
  let offset = signatureEnd;
  function put16(value) { view.setUint16(offset, value, true); offset += 2; }
  function put32(value) { view.setUint32(offset, value, true); offset += 4; }
  function putBytes(bytes) { put16(bytes.length); content.set(bytes, offset); offset += bytes.length; }

  putBytes(app);
  put32(issueTs);
  put32(tokenExpireSeconds);
  put32(salt);
  put16(1);
  put16(RTC_SERVICE);
  put16(privileges.length);
  for (const privilege of privileges) {
    put16(privilege);
    put32(privilegeExpireSeconds);
  }
  putBytes(channel);
  putBytes(account);

  // AccessToken2 uses the little-endian timestamp and salt as HMAC keys.
  const first = await sign(uint32(issueTs), encoder.encode(appCertificate));
  const signingKey = await sign(uint32(salt), first);
  const signature = await sign(signingKey, content.subarray(signatureEnd));
  view.setUint16(0, signatureSize, true);
  content.set(signature, 2);

  const stream = new Blob([content]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  return '007' + btoa(String.fromCharCode(...compressed));
}

export async function issueRoomVoiceToken({ appId, appCertificate, roomId, userId, memberRole }) {
  const channel = 'xk-' + roomId;
  const uid = Number(userId);
  const canSpeak = memberRole === 'player';
  const role = canSpeak ? 'publisher' : 'subscriber';
  const issueTs = Math.floor(Date.now() / 1000);
  const expiresIn = 7200;
  const token = await buildRtcTokenWithUid({
    appId, appCertificate, channelName: channel, uid, role, issueTs,
    tokenExpireSeconds: expiresIn, privilegeExpireSeconds: expiresIn,
  });
  return { appId, channel, uid, role, canSpeak, token, expiresAt: (issueTs + expiresIn) * 1000 };
}
