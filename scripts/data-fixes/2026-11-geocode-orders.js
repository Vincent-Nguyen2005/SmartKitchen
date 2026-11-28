// Data fix 2026-11 "geocode orders": delivery orders placed with a typed address and no map pin have no latitude /
// longitude, so they are missing from the shipper's "Bản đồ". New orders are now looked up at checkout; this fills the
// existing ones with the same lookup (shopping-list-service geocode.service: OpenStreetMap Nominatim, Vietnam only,
// one request per ~1.1 s, generic User-Agent). Orders whose address cannot be found keep no position (the map then
// shows "Đơn đang giao chưa có vị trí trên bản đồ" with the address and "Gọi").
//
// Run in the shopping-list-service container (rebuilt with geocode.service):
//   docker compose -p smartkitchen exec -T shopping-list-service node - < scripts/data-fixes/2026-11-geocode-orders.js
// DRY RUN by default (counts only, no lookups); APPLY=1 looks the addresses up and writes. Idempotent: only orders that
// still have no position are touched, and only when both coordinates are still empty. Prints counts only (never
// addresses, names or phones).
const APPLY = process.env.APPLY === "1" || process.argv.includes("--apply");
const label = APPLY ? "" : "[dry run] ";
const { PrismaClient } = require("/app/node_modules/.prisma/client-shopping-list");
const { geocodeAddress } = require("/app/dist/services/geocode.service.js");
const prisma = new PrismaClient();

(async () => {
  const rows = await prisma.purchase.findMany({
    where: { deliveryAddress: { not: null }, OR: [{ latitude: null }, { longitude: null }] },
    select: { id: true, status: true, deliveryAddress: true },
    orderBy: { purchasedAt: "asc" },
  });
  const byStatus = rows.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }), {});
  console.log(`${label}orders without a position: ${rows.length} ${JSON.stringify(byStatus)}`);
  if (!APPLY || rows.length === 0) { await prisma.$disconnect(); return; }
  let found = 0;
  let notFound = 0;
  for (const row of rows) {
    const point = await geocodeAddress(row.deliveryAddress ?? "");
    if (!point) { notFound += 1; continue; }
    const changed = await prisma.purchase.updateMany({ where: { id: row.id, latitude: null, longitude: null }, data: { latitude: point.latitude, longitude: point.longitude } });
    found += changed.count;
  }
  console.log(`geocoded ${found}, not found ${notFound}`);
  await prisma.$disconnect();
})().catch(async (error) => { console.log(`error: ${error.message.split("\n").filter(Boolean).pop()}`); await prisma.$disconnect(); process.exit(1); });
