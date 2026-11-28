/**
 * What an admin list row passes to the shared UserAvatar (pure; covered by userAvatar.test.ts): the user's Hồ sơ photo
 * from admin-service /users (`avatarUrl`, loaded by AuthImage with the admin's token), else null so UserAvatar shows
 * initials. Shipper accounts have no photo, so they always get initials. The initials come from the name, else the email.
 */
export type AvatarSource = { name: string | null; email: string | null; avatarUrl?: string | null };

export function userAvatarProps(user: AvatarSource): { name: string; avatarUrl: string | null } {
  const avatarUrl = typeof user.avatarUrl === "string" && user.avatarUrl.trim() ? user.avatarUrl : null;
  return { name: user.name?.trim() || user.email || "", avatarUrl };
}
