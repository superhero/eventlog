// A user never chooses a password. The portal generates a long one (RFC 0054).
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// 64 characters from 64 symbols: 384 random bits. Each byte gives one symbol with its low six
// bits, so each symbol has the same chance.
export function generatePassword(length = 64): string
{
  const values = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(values, value => alphabet[value & 63]).join('');
}

export function downloadText(name: string, text: string): void
{
  const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
