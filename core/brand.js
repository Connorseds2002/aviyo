// Which virtual airline this copy runs as. VA_NAME unset = vQFA. The website, the API, the emails and the ACARS build all read it here.
import { existsSync } from 'node:fs';

const name = (process.env.VA_NAME || '').trim();
// Used in file names, a C# string and mail headers, so plain letters, numbers, spaces and hyphens only.
if (name && !/^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,28}[A-Za-z0-9])?$/.test(name)) throw new Error(`VA_NAME must be 1 to 30 letters, numbers, spaces or hyphens, not "${name}"`);
export const VA_NAME = name || 'vQFA';
export const VA_SLUG = VA_NAME.toLowerCase().replace(/[^a-z0-9]+/g, '-');
export const IS_VQFA = VA_SLUG === 'vqfa';

// Another airline's pictures go in web/assets/<slug>/ under these names. A missing one is null: its name shows as text, never vQFA's logo.
const art = (file, ours) => {
  const url = new URL(IS_VQFA ? ours : `../web/assets/${VA_SLUG}/${file}`, import.meta.url);
  return existsSync(url) ? url : null;
};
export const ART = {
  banner: art('email-logo.png', '../web/assets/email-logo.png'), // emails, 550x105
  share: art('og.png', '../web/assets/og.png'),                  // link previews, 1200x630
  square: art('logo-tail.png', '../acars/logo-tail.png'),        // website header, app and Discord status, 256x256
  wordmark: art('logo-wordmark.png', '../acars/logo-wordmark.png'), // the app's welcome screen
  icon: art('icon.ico', '../acars/icon.ico'),                    // the Windows app and its installer
};
