import { toast } from '@/components/ui';
import { reportSettingsSaveState } from '@/lib/persistence';
import type { AppExtensionWriteResult } from './store';

const codeOf = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
};

export const appExtensionWriteFailureText = (code: string | undefined, subject: string): string => {
  switch (code) {
    case 'APP_NOT_FOUND':
      return `${subject} is no longer there.`;
    case 'APP_ALREADY_INSTALLED':
      return `${subject} is already installed.`;
    case 'INVALID_APP_MANIFEST':
      return `${subject} could not be installed: its pichamber-app.json is missing or invalid.`;
    case 'INVALID_APP_REQUEST':
      return `Enter an absolute folder path on the server, or ~.`;
    case 'APP_BUILTIN_IMMUTABLE':
      return 'Built-in app extensions cannot be removed.';
    case 'APPS_UNREADABLE':
      return 'The app extension registry could not be read or written.';
    case 'APP_EXTENSION_DISABLED':
      return `${subject} is disabled. Turn it on first.`;
    case 'APP_REQUEST_PENDING':
      return `${subject} is still saving.`;
    case 'RUNTIME_CHANGED':
      return 'The server changed while saving. Try again.';
    default:
      return `${subject} could not be saved.`;
  }
};

/** Report a finished app extension write: quiet success, or a toast naming the failure. */
export const reportAppExtensionWrite = (
  result: AppExtensionWriteResult,
  subject: string,
  options: { successMessage?: string } = {},
): boolean => {
  if (result.ok) {
    reportSettingsSaveState('saved');
    if (options.successMessage) toast.success(options.successMessage);
    return true;
  }
  reportSettingsSaveState('error');
  toast.error(appExtensionWriteFailureText(codeOf(result.error), subject));
  return false;
};
