const MAX_PATH_LENGTH = 4096;

/**
 * Client-side guard for the install folder field. The server accepts an
 * absolute path or exactly `~`; this matches that contract so invalid input
 * is explained before a request is sent.
 */
export const validateAppExtensionInstallPath = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter the folder path on the server.';
  if (trimmed.length > MAX_PATH_LENGTH || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    return 'Enter a valid folder path.';
  }
  if (trimmed === '~') return null;
  if (trimmed.startsWith('/')) return null;
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) return null;
  return "Enter an absolute path on the server, or ~ for the server's home folder.";
};
