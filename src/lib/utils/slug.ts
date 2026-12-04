/**
 * Shared slug builder.
 *
 * The supplier sync and the admin product form each carried their own copy; the
 * internal stock module needs the same rules, so it lives here instead of a
 * fourth copy.
 */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}
