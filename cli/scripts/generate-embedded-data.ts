// Packs every migration-bearing package's migrations into cli/src/embedded-migration.data,
// and the dashboard's build output into cli/src/embedded-dashboard.data.
// The aiki binary embeds both at compile time and reads them at startup.
// Runs as part of the cli build, after the dashboard build and before the binary is compiled.
import fs from "node:fs";
import path from "node:path";
import { MIGRATIONS_TABLE as IAM_MIGRATIONS_TABLE } from "@aikirun/iam/migrate";
import { readMigrationsDirectory } from "@aikirun/lib/db/migrate";
import { DATABASE_PROVIDERS } from "@aikirun/lib/db/provider";
import { MIGRATIONS_TABLE as SERVER_MIGRATIONS_TABLE } from "@aikirun/server/migrate";
import { type EmbeddedDashboardData, packDashboardAsset } from "cli/src/embedded/dashboard";
import {
	type EmbeddedMigrationData,
	type EmbeddedPackageMigrationData,
	MIGRATION_PACKAGES,
	type MigrationPackage,
} from "cli/src/embedded/migration";

const repoDir = path.resolve(import.meta.dirname, "../..");

const migrationsTables: Record<MigrationPackage, string> = {
	server: SERVER_MIGRATIONS_TABLE,
	iam: IAM_MIGRATIONS_TABLE,
};

const embeddedMigrationData: EmbeddedMigrationData = {
	version: "1",
	data: {},
};

for (const pkg of MIGRATION_PACKAGES) {
	const dbDir = path.join(repoDir, "sdk", pkg, "src", "infra", "db");
	const migrationsByProvider: EmbeddedPackageMigrationData["migrationsByProvider"] = {};
	for (const provider of DATABASE_PROVIDERS) {
		const migrationsDir = path.join(dbDir, provider, "migration");
		if (!fs.existsSync(migrationsDir)) {
			continue;
		}
		migrationsByProvider[provider] = readMigrationsDirectory(migrationsDir);
	}
	embeddedMigrationData.data[pkg] = { migrationsTable: migrationsTables[pkg], migrationsByProvider };
	console.log(`  ${pkg}: db providers [${Object.keys(migrationsByProvider).join(", ")}]`);
}

const migrationOutputPath = path.join(import.meta.dirname, "..", "src", "embedded-migration.data");
fs.writeFileSync(migrationOutputPath, JSON.stringify(embeddedMigrationData));
console.log(`  wrote ${migrationOutputPath}`);

const dashboardDistDir = path.join(repoDir, "app", "dashboard", "dist");
const embeddedDashboardData: EmbeddedDashboardData = {
	version: "1",
	data: {},
};

for (const relativePath of new Bun.Glob("**/*").scanSync({ cwd: dashboardDistDir })) {
	const filePath = path.join(dashboardDistDir, relativePath);
	const urlPath = `/${relativePath.split(path.sep).join("/")}`;
	embeddedDashboardData.data[urlPath] = packDashboardAsset(fs.readFileSync(filePath), Bun.file(filePath).type);
}
if (!embeddedDashboardData.data["/index.html"]) {
	throw new Error(`No dashboard build at ${dashboardDistDir}. Build app/dashboard first.`);
}
console.log(`  dashboard: ${Object.keys(embeddedDashboardData.data).length} files`);

const dashboardOutputPath = path.join(import.meta.dirname, "..", "src", "embedded-dashboard.data");
fs.writeFileSync(dashboardOutputPath, JSON.stringify(embeddedDashboardData));
console.log(`  wrote ${dashboardOutputPath}`);
