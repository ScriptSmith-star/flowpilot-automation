import { seedDemoData } from "@/lib/seed/demo";
import { client } from "./index";

// `npm run seed` — idempotent: wipes and re-creates the demo data.
async function main() {
  const result = await seedDemoData();
  console.log(`Seeded ${result.workflows} workflows and ${result.runs} historical runs.`);
  client.close();
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
