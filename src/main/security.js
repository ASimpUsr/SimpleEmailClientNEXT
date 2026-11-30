const { safeStorage } = require('electron');

// 存储前缀，用于区分加密数据与明文回退数据
const ENC_PREFIX = 'enc:';
const PLAIN_PREFIX = 'plain:';

async function encrypt(plainText) {
  if (plainText == null) return '';
  const text = String(plainText);

  const isAvailable = await safeStorage.isAsyncEncryptionAvailable();
  if (!isAvailable) {
    // 加密不可用时回退为明文 base64，并加前缀标记
    return PLAIN_PREFIX + Buffer.from(text, 'utf8').toString('base64');
  }

  const buf = await safeStorage.encryptStringAsync(text);
  return ENC_PREFIX + buf.toString('base64');
}

async function decrypt(stored) {
  if (!stored) return '';

  const isAvailable = await safeStorage.isAsyncEncryptionAvailable();

  // 新格式：明文回退
  if (stored.startsWith(PLAIN_PREFIX)) {
    try {
      return Buffer.from(stored.slice(PLAIN_PREFIX.length), 'base64').toString('utf8');
    } catch (e) {
      console.error('Decrypt failed:', e.message);
      return '';
    }
  }

  // 新格式：加密数据
  if (stored.startsWith(ENC_PREFIX)) {
    if (!isAvailable) {
      console.error('Decrypt failed: encryption is not available');
      return '';
    }
    try {
      const buf = Buffer.from(stored.slice(ENC_PREFIX.length), 'base64');
      const { result } = await safeStorage.decryptStringAsync(buf);
      return result;
    } catch (e) {
      console.error('Decrypt failed:', e.message);
      return '';
    }
  }

  // 兼容旧数据（无前缀）
  if (isAvailable) {
    try {
      const buf = Buffer.from(stored, 'base64');
      const { result } = await safeStorage.decryptStringAsync(buf);
      return result;
    } catch (e) {
      console.error('Decrypt failed:', e.message);
      // 解密失败必须返回空串，让上层 detectBrokenAccounts 识别凭据损坏并弹窗
      return '';
    }
  }

  // 兜底：仅当加密不可用时才会走到这里，视为旧版本保存的 base64 明文
  try {
    return Buffer.from(stored, 'base64').toString('utf8');
  } catch (e) {
    console.error('Decrypt failed:', e.message);
    return '';
  }
}

module.exports = { encrypt, decrypt };