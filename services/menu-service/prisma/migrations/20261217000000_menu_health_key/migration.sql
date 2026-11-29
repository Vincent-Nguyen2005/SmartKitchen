-- Saved menus follow family changes (QA report 2026-11): each menu remembers the health context it was planned for.
-- Existing menus start with NULL (checked once for allergens, then stamped; see services/menu-sync.ts).
ALTER TABLE "Menu" ADD COLUMN "healthKey" TEXT;
