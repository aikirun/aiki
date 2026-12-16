import process from "node:process";
import { loadAppServerConfig, startAppServer } from "@aikirun/app-server";
import { loadDatabaseConfig, loadDatabaseProvider } from "@aikirun/lib/db";
import { migrateApply, migrateList, migrationSource } from "@aikirun/lib/db/migrate";
import { isMigrateSubcommand, MIGRATE_SUBCOMMAND_HELP, MIGRATE_SUBCOMMANDS } from "@aikirun/lib/db/migrate/cli";
import { describeErrorCauses } from "@aikirun/lib/error";
import { consoleLogger } from "@aikirun/lib/logger";
import { cac } from "cac";
import { config as loadEnv } from "dotenv";

import { loadDashboardConfig } from "./dashboard/config";
import { startDashboard } from "./dashboard/serve";
import type { EmbeddedDashboardData } from "./embedded/dashboard";
import { createEmbeddedDataLoader } from "./embedded/loader";
import {
	type EmbeddedMigrationData,
	isMigrationPackage,
	MIGRATION_PACKAGES,
	type MigrationPackage,
} from "./embedded/migration";
import packageJson from "../package.json" with { type: "json" };

function parseMigrationPackageList(value: unknown): MigrationPackage[] {
	const raw = value ?? "server";
	if (typeof raw !== "string") {
		throw new Error(`Invalid --package value. Expected a comma-separated list of: ${MIGRATION_PACKAGES.join(", ")}.`);
	}
	const names = raw
		.split(",")
		.map((name) => name.trim())
		.filter((name) => name.length > 0);
	if (names.length === 0) {
		throw new Error(`No packages specified. Expected one or more of: ${MIGRATION_PACKAGES.join(", ")}.`);
	}

	const packages: MigrationPackage[] = [];
	for (const name of names) {
		if (!isMigrationPackage(name)) {
			throw new Error(`Unknown package "${name}". Expected one of: ${MIGRATION_PACKAGES.join(", ")}.`);
		}
		packages.push(name);
	}

	return packages;
}

const cli = cac("aiki");

cli
	.command("migrate [subcommand]", "Database migration commands (apply | list)")
	.option("--package <names>", `Comma-separated packages: ${MIGRATION_PACKAGES.join(", ")} (default: server)`)
	.option("--env-file <path>", "Path to env file")
	.example((name) => `  $ ${name} migrate apply                        apply the server's pending migrations`)
	.example((name) => `  $ ${name} migrate apply --package server,iam   apply server and iam migrations, in order`)
	.example((name) => `  $ ${name} migrate list                         list the migrations the binary ships`)
	.action(async (subcommand: string | undefined, options: { package?: unknown; envFile?: string }) => {
		if (subcommand === undefined) {
			cli.outputHelp();
			return;
		}
		if (!isMigrateSubcommand(subcommand)) {
			throw new Error(
				`Unknown migrate subcommand "${subcommand}". Expected one of: ${MIGRATE_SUBCOMMANDS.join(", ")}.`
			);
		}

		const packages = parseMigrationPackageList(options.package);
		if (options.envFile) {
			loadEnv({ path: options.envFile });
		}

		const { default: embeddedMigrationDataPath } = await import("./embedded-migration.data", {
			with: { type: "file" },
		});

		const embeddedMigrationDataLoader = createEmbeddedDataLoader<EmbeddedMigrationData>(embeddedMigrationDataPath);
		const embeddedMigrationData = (await embeddedMigrationDataLoader.load()).data;

		switch (subcommand) {
			case "apply": {
				const dbConfig = loadDatabaseConfig();
				const logger = consoleLogger({ pretty: true });
				for (const pkg of packages) {
					const packageData = embeddedMigrationData[pkg];
					if (!packageData) {
						throw new Error(`the binary ships no migrations for ${pkg}`);
					}
					const migrations = packageData.migrationsByProvider[dbConfig.provider];
					if (!migrations) {
						throw new Error(`${pkg} ships no ${dbConfig.provider} migrations`);
					}
					await migrateApply({
						source: migrationSource(migrations),
						migrationsTable: packageData.migrationsTable,
						db: dbConfig,
						logger,
					});
				}
				return;
			}
			case "list": {
				const dbProvider = loadDatabaseProvider();
				for (const pkg of packages) {
					const packageData = embeddedMigrationData[pkg];
					if (!packageData) {
						throw new Error(`the binary ships no migrations for ${pkg}`);
					}
					const migrations = packageData.migrationsByProvider[dbProvider];
					if (!migrations) {
						throw new Error(`${pkg} ships no ${dbProvider} migrations`);
					}
					console.log(`\n${pkg}:`);
					migrateList({ source: migrationSource(migrations), dbProvider });
				}
				console.log("");
				return;
			}
			default:
				subcommand satisfies never;
		}
	});

cli
	.command("server [subcommand]", "Run the Aiki server (start)")
	.option("--env-file <path>", "Path to env file")
	.example((name) => `  $ ${name} server start   run the server`)
	.action(async (subcommand: string | undefined, options: { envFile?: string }) => {
		if (subcommand === undefined) {
			cli.outputHelp();
			return;
		}
		if (subcommand !== "start") {
			throw new Error(`Unknown server subcommand "${subcommand}". Expected: start.`);
		}
		const config = await loadAppServerConfig({ path: options.envFile });
		await startAppServer({ config });
	});

cli
	.command("dashboard [subcommand]", "Serve the Aiki dashboard (start)")
	.option("--env-file <path>", "Path to env file")
	.example((name) => `  $ ${name} dashboard start   run the dashboard`)
	.action(async (subcommand: string | undefined, options: { envFile?: string }) => {
		if (subcommand === undefined) {
			cli.outputHelp();
			return;
		}
		if (subcommand !== "start") {
			throw new Error(`Unknown dashboard subcommand "${subcommand}". Expected: start.`);
		}
		if (options.envFile) {
			loadEnv({ path: options.envFile });
		}
		const config = loadDashboardConfig(process.env);

		const { default: embeddedDashboardDataPath } = await import("./embedded-dashboard.data", {
			with: { type: "file" },
		});

		const embeddedDashboardDataLoader = createEmbeddedDataLoader<EmbeddedDashboardData>(embeddedDashboardDataPath);
		const embeddedDashboardData = (await embeddedDashboardDataLoader.load()).data;

		startDashboard({ config, assetsByPath: embeddedDashboardData, logger: consoleLogger({ pretty: true }) });
	});

const SUBCOMMAND_HELP: Record<string, Record<string, string>> = {
	migrate: MIGRATE_SUBCOMMAND_HELP,
	server: {
		start: "Run the server",
	},
	dashboard: {
		start: "Run the dashboard",
	},
};

cli.help((sections) => {
	const subcommands = cli.matchedCommand ? SUBCOMMAND_HELP[cli.matchedCommand.name] : undefined;
	if (!subcommands) {
		return sections;
	}
	const longestName = Object.keys(subcommands).reduce((longest, subcommand) => Math.max(longest, subcommand.length), 0);
	const body = Object.entries(subcommands)
		.map(([subcommand, description]) => `  ${subcommand.padEnd(longestName)}  ${description}`)
		.join("\n");
	const usageIndex = sections.findIndex((section) => section.title === "Usage");
	sections.splice(usageIndex + 1, 0, { title: "Commands", body });
	return sections;
});

cli.version(packageJson.version);

try {
	cli.parse(process.argv, { run: false });
	if (cli.matchedCommand) {
		await cli.runMatchedCommand();
	} else if (!cli.options.help && !cli.options.version) {
		if (cli.args.length > 0) {
			const commandNames = cli.commands.map((command) => command.name);
			throw new Error(`Unknown command "${cli.args[0]}". Expected one of: ${commandNames.join(", ")}.`);
		}
		cli.outputHelp();
	}
} catch (err) {
	console.error(
		err instanceof Error
			? [err.message, ...describeErrorCauses(err).map((cause) => `  Caused by: ${cause}`)].join("\n")
			: String(err)
	);
	process.exit(1);
}
