import { lstat, readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../fs/atomic-write.js';
import { withCrossProcessLock } from '../server/cross-process-lock.js';
import { validAppId } from './registry.js';

const MAX_FILE_BYTES = 64 * 1024;

export const createAppEnablement = (file) => {
  const read = async () => {
    const text = await lstat(file).then((info) => {
      if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Invalid app enablement file');
      return readFile(file, 'utf8');
    }).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (text === null) return new Set();
    const value = JSON.parse(text);
    if (value?.version !== 1 || !Array.isArray(value.enabled) || value.enabled.some((id) => !validAppId(id))) {
      throw new Error('Invalid app enablement file');
    }
    return new Set(value.enabled);
  };
  const set = (id, enabled) => withCrossProcessLock(`${file}.lock`, async () => {
    const ids = await read();
    if (enabled === ids.has(id)) return;
    if (enabled) ids.add(id);
    else ids.delete(id);
    const updated = `${JSON.stringify({ version: 1, enabled: [...ids].sort() }, null, 2)}\n`;
    if (Buffer.byteLength(updated) > MAX_FILE_BYTES) throw new Error('App enablement exceeds the file limit');
    await writeFileAtomic(file, updated);
  });
  return { read, set };
};
