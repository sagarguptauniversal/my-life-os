/* Password-protected (AES-256-GCM + PBKDF2-SHA-256) full JSON backup export & restore. */
import { S, STORES } from './state.js';
import { clone, nowMs } from './core/utils.js';
import { Vault, VAULT_ITER } from './vault.js';

const BACKUP_AAD = new TextEncoder().encode('my-life-os-backup|v1');

export function buildBackupPayload() {
  const data = {};
  STORES.filter(s => s !== 'meta').forEach(s => { data[s] = S.data[s]; });
  const settings = clone(S.settings);
  delete settings.notified;
  return {
    app: 'my-life-os',
    version: 1,
    exportedAt: new Date(nowMs()).toISOString(),
    settings,
    data,
  };
}

export function isEncryptedBackup(obj) {
  return !!(obj && obj.app === 'my-life-os-encrypted' && obj.salt && obj.iv && obj.ct);
}

export async function encryptBackup(payload, password) {
  if (!Vault.supported()) {
    throw new Error('Encrypted backups require a secure context (https or localhost).');
  }
  const pw = String(password || '');
  if (pw.length < 8) {
    throw new Error('Use at least 8 characters for the backup password.');
  }
  const salt = Vault.rand(16);
  const iv = Vault.rand(12);
  const key = await Vault.derive(pw, salt, VAULT_ITER);
  const pt = new TextEncoder().encode(JSON.stringify(payload));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: BACKUP_AAD },
    key,
    pt,
  );
  return JSON.stringify({
    app: 'my-life-os-encrypted',
    version: 1,
    exportedAt: payload.exportedAt || new Date().toISOString(),
    kdf: 'PBKDF2-SHA-256',
    iter: VAULT_ITER,
    cipher: 'AES-GCM-256',
    salt: Vault.b64(salt),
    iv: Vault.b64(iv),
    ct: Vault.b64(ct),
  }, null, 1);
}

export async function decryptBackup(envelope, password) {
  if (!Vault.supported()) {
    throw new Error('Encrypted backups require a secure context (https or localhost).');
  }
  if (!isEncryptedBackup(envelope)) {
    throw new Error('This does not look like an encrypted My Life OS backup.');
  }
  const pw = String(password || '');
  if (!pw) {
    throw Object.assign(new Error('Enter the backup password.'), { needPassword: true });
  }
  const iter = Math.min(2000000, Math.max(100000, Number(envelope.iter) || VAULT_ITER));
  let plain;
  try {
    const key = await Vault.derive(pw, Vault.unb64(envelope.salt), iter);
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: Vault.unb64(envelope.iv), additionalData: BACKUP_AAD },
      key,
      Vault.unb64(envelope.ct),
    );
    plain = JSON.parse(new TextDecoder().decode(pt));
  } catch {
    throw new Error('Wrong backup password, or the backup file is corrupted.');
  }
  if (!plain || plain.app !== 'my-life-os' || !plain.data) {
    throw new Error('The decrypted file does not look like a My Life OS backup.');
  }
  return plain;
}
