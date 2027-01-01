// Shared between the account menu, HTTP routes, forms and city picker.
export const profilePages = {
  details: '/profile',
  addresses: '/profile/addresses',
  notifications: '/profile/notifications'
} as const;
export const profileTitle = (owner: boolean, name?: string) =>
  owner ? 'Мой питомец' : name?.includes(';') ? 'Мои питомники' : 'Мой питомник';
export type ProfileSection = keyof typeof profilePages;
export const isProfilePath = (path: string) =>
  path === profilePages.details || path === profilePages.addresses || path === profilePages.notifications;

// Existing open forms (and the inline checkout editor) still POST to /profile.
// A dedicated section only accepts its own actions.
export function profileSection(path: string, action?: string): ProfileSection | undefined {
  const section = action === 'notification-email' ? 'notifications' :
    action?.startsWith('address-') ? 'addresses' : 'details';
  if (path === profilePages.details) return section;
  if (path === profilePages.addresses && (action === undefined || section === 'addresses')) return 'addresses';
  if (path === profilePages.notifications && (action === undefined || section === 'notifications')) return 'notifications';
  return undefined;
}
