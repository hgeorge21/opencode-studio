import crypto from 'node:crypto';
import fs from 'node:fs';

export class SecretVault {
  private readonly key: Buffer;

  constructor(secretKeyFile: string) {
    const envSecret = process.env.STUDIO_SECRET_KEY;
    if (envSecret && envSecret.length >= 16) {
      this.key = crypto.createHash('sha256').update(envSecret).digest();
      return;
    }

    if (fs.existsSync(secretKeyFile)) {
      const hex = fs.readFileSync(secretKeyFile, 'utf8').trim();
      this.key = Buffer.from(hex, 'hex');
    } else {
      this.key = crypto.randomBytes(32);
      fs.writeFileSync(secretKeyFile, this.key.toString('hex'), { mode: 0o600 });
    }
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('hex')}.${tag.toString('hex')}.${encrypted.toString('hex')}`;
  }

  decrypt(ciphertext: string | null | undefined): string | null {
    if (!ciphertext) return null;
    const parts = ciphertext.split('.');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    if (!ivHex || !tagHex || !dataHex) return null;
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(ivHex, 'hex')
      );
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, 'hex')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch {
      return null;
    }
  }
}
