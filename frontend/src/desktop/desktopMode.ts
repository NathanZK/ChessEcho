/**
 * True in the desktop build (`NEXT_PUBLIC_DESKTOP_MODE=true`): the backend serves this app and its API from one
 * origin and signs the single local user in itself, so there is no registration, sign-in or sign-out.
 */
export const DESKTOP_MODE = process.env.NEXT_PUBLIC_DESKTOP_MODE === 'true';
