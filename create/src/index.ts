#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { type DatabaseProvider, isDatabaseProvider } from "@aikirun/lib/db/provider";
import { cac } from "cac";

import packageJson from "../package.json" with { type: "json" };

const QUICK_START_URL = "https://aiki.run/docs/getting-started/quick-start";
const DEFAULT_FOLDER_NAME = "aiki-quickstart";

const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
type PackageManager = (typeof PACKAGE_MANAGERS)[number];

function isPackageManager(value: string): value is PackageManager {
	return PACKAGE_MANAGERS.some((packageManager) => packageManager === value);
}

// npm, pnpm, yarn and bun all start the user agent with their own name, as in "bun/1.4.2 npm/? node/v26.3.0".
function packageManagerFromUserAgent(userAgent: string | undefined): PackageManager {
	const name = userAgent?.split("/")[0] ?? "";
	return isPackageManager(name) ? name : "npm";
}

async function isMissingOrEmpty(folder: string): Promise<boolean> {
	try {
		const entries = await readdir(folder);
		return entries.length === 0;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return true;
		}
		throw error;
	}
}

// The template marks what the quick start shows with `// #region` and `// [!docs hide-binding]` comments
// (see app/website/lib/remark-hide-bindings.ts); the reader's copy has none.
function withoutDocsMarkers(code: string): string {
	return code
		.split("\n")
		.filter((line) => !/^\s*\/\/\s*#(?:end)?region\b/.test(line))
		.map((line) => line.replace(/\s*\/\/ \[!docs hide-binding\]\s*$/, ""))
		.join("\n");
}

async function copyTemplate(targetFolder: string, database: DatabaseProvider): Promise<void> {
	const templateFolder = fileURLToPath(new URL("../template", import.meta.url));
	const appFileName = `app.${database}.ts`;
	const relativePaths = await readdir(templateFolder, { recursive: true });
	for (const relativePath of relativePaths) {
		if (!relativePath.endsWith(".ts")) {
			continue;
		}
		const fileName = path.basename(relativePath);
		if (fileName.startsWith("app.") && fileName !== appFileName) {
			continue;
		}
		const targetPath = path.join(
			targetFolder,
			fileName === appFileName ? path.join(path.dirname(relativePath), "app.ts") : relativePath
		);
		const code = await readFile(path.join(templateFolder, relativePath), "utf-8");
		await mkdir(path.dirname(targetPath), { recursive: true });
		await writeFile(targetPath, withoutDocsMarkers(code));
	}
}

function envFile(database: DatabaseProvider): string {
	switch (database) {
		case "sqlite":
			return "DATABASE_PROVIDER=sqlite\nDATABASE_PATH=./aiki.db\n";
		case "pg":
			return "DATABASE_PROVIDER=pg\n# Replace with your Postgres server's address\nDATABASE_URL=postgresql://user:password@localhost:5432/aiki\n";
		default:
			return database satisfies never;
	}
}

// pnpm 11 and later fail the install while a dependency's build script is unapproved, and tsx depends on esbuild,
// which has one. This is the file `pnpm approve-builds esbuild` writes.
const PNPM_WORKSPACE_FILE = "allowBuilds:\n  esbuild: true\n";

// npm package names are lowercase and URL-safe, so a folder named "My App" becomes "my-app".
function packageNameFromFolderName(folderName: string): string {
	const packageName = folderName
		.toLowerCase()
		.replace(/[^a-z0-9._~-]+/g, "-")
		.replace(/^[._-]+|-+$/g, "");
	if (packageName === "") {
		return DEFAULT_FOLDER_NAME;
	}
	return packageName;
}

function projectPackageJson(projectName: string, database: DatabaseProvider, packageManager: PackageManager): string {
	const aikiVersion = packageJson.version;
	const versions = packageJson.devDependencies;

	const dependencies: Record<string, string> = {
		"@aikirun/client": aikiVersion,
		"@aikirun/memory": aikiVersion,
		"@aikirun/server": aikiVersion,
		"@aikirun/worker": aikiVersion,
		"@aikirun/workflow": aikiVersion,
	};
	if (database === "pg") {
		dependencies.postgres = versions.postgres;
	}
	dependencies.srvx = versions.srvx;

	const project =
		packageManager === "bun"
			? {
					scripts: {
						migrate: "aiki-server migrate apply --env-file .env",
						app: "bun src/app.ts",
						"start-trial": "bun src/scripts/start-trial.ts",
						"send-payment": "bun src/scripts/send-payment.ts",
					},
					devDependencies: { "@types/bun": versions["@types/bun"] },
				}
			: {
					scripts: {
						migrate: "aiki-server migrate apply --env-file .env",
						app: "tsx --env-file=.env src/app.ts",
						"start-trial": "tsx src/scripts/start-trial.ts",
						"send-payment": "tsx src/scripts/send-payment.ts",
					},
					devDependencies: { "@types/node": versions["@types/node"], tsx: versions.tsx },
				};

	const manifest = {
		name: packageNameFromFolderName(projectName),
		private: true,
		type: "module",
		scripts: project.scripts,
		dependencies,
		devDependencies: project.devDependencies,
	};
	return `${JSON.stringify(manifest, null, 2)}\n`;
}

// Lines up the comments after the commands, as in "npm run app      # start the app".
function commandsWithComments(commands: [command: string, comment: string][]): string {
	let width = 0;
	for (const [command] of commands) {
		width = Math.max(width, command.length);
	}
	const lines: string[] = [];
	for (const [command, comment] of commands) {
		lines.push(`${command.padEnd(width)}  # ${comment}`);
	}
	return lines.join("\n");
}

function projectReadme(projectName: string, database: DatabaseProvider, packageManager: PackageManager): string {
	const run = `${packageManager} run`;
	const sections = [
		`# ${projectName}`,
		"A small subscription app built with [Aiki](https://aiki.run). When someone signs up, a workflow activates their 14-day free trial, then waits for their payment.",
		`The [Quick Start](${QUICK_START_URL}) explains the code and walks through these steps.`,
		"## Run it",
	];
	if (database === "pg") {
		sections.push("First put your Postgres server's address in `.env`.");
	}
	sections.push(
		`\`\`\`bash\n${commandsWithComments([
			[`${run} migrate`, "create Aiki's tables in your database"],
			[`${run} app`, "start the app and leave it running"],
		])}\n\`\`\``,
		"Then, in another terminal:",
		`\`\`\`bash\n${commandsWithComments([
			[`${run} start-trial`, "start a trial; prints the run's id"],
			[`${run} send-payment <run id>`, "send the payment to that run"],
		])}\n\`\`\``,
		"Stop the app while the workflow waits and start it again before you send the payment: the workflow resumes where it left off.",
		"## Files",
		[
			"- `src/workflows/subscription-trial.ts`: the workflow and its tasks",
			"- `src/app.ts`: the Aiki server and a worker, in one process",
			"- `src/cors.ts`: CORS headers that let the Aiki dashboard call the server from your browser",
			"- `src/scripts/start-trial.ts` and `src/scripts/send-payment.ts`: start a trial and send its payment",
			"- `.env`: the database settings, read by the `migrate` script and the app",
		].join("\n")
	);
	return `${sections.join("\n\n")}\n`;
}

async function createProject(folderName: string, database: DatabaseProvider): Promise<void> {
	const targetFolder = path.resolve(folderName);
	if (!(await isMissingOrEmpty(targetFolder))) {
		throw new Error(`The folder ${folderName} already exists and isn't empty. Pick another name.`);
	}

	const packageManager = packageManagerFromUserAgent(process.env.npm_config_user_agent);
	const runtime = packageManager === "bun" ? "Bun" : "Node";

	await copyTemplate(targetFolder, database);
	await writeFile(path.join(targetFolder, ".env"), envFile(database));
	const projectName = path.basename(targetFolder);
	await writeFile(path.join(targetFolder, "package.json"), projectPackageJson(projectName, database, packageManager));
	await writeFile(path.join(targetFolder, "README.md"), projectReadme(projectName, database, packageManager));
	if (packageManager === "pnpm") {
		await writeFile(path.join(targetFolder, "pnpm-workspace.yaml"), PNPM_WORKSPACE_FILE);
	}

	console.log(`Installing packages with ${packageManager}...\n`);
	const install = spawnSync(packageManager, ["install"], {
		cwd: targetFolder,
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	if (install.status !== 0) {
		throw new Error(
			`\nInstalling packages failed. Run "${packageManager} install" in ${folderName}, then continue with the quick start.`
		);
	}

	console.log(`\nCreated ${folderName} (${database === "sqlite" ? "SQLite" : "Postgres"}, ${runtime}).`);
	if (database === "pg") {
		console.log(`Put your Postgres server's address in ${path.join(folderName, ".env")}.`);
	}
	console.log(`\nContinue with the quick start: ${QUICK_START_URL}#2-the-workflow`);
}

const cli = cac("create-aiki");

cli
	.command("[folder]", `Create the Aiki quick start project in a new folder (default: ${DEFAULT_FOLDER_NAME})`)
	.option("--db <provider>", "Database: sqlite or pg", { default: "sqlite" })
	.example(() => "  $ npx @aikirun/create@latest                 SQLite, set up for Node")
	.example(() => "  $ npx @aikirun/create@latest my-app --db pg  Postgres, set up for Node")
	.example(() => "  $ bunx @aikirun/create@latest                SQLite, set up for Bun")
	.action(async (folder: string | undefined, options: { db: unknown }) => {
		if (cli.args.length > 1) {
			throw new Error(`Expected one folder name, got ${cli.args.length}: ${cli.args.join(" ")}`);
		}
		const database = String(options.db);
		if (!isDatabaseProvider(database)) {
			throw new Error(`Unknown database "${database}". Use --db sqlite or --db pg.`);
		}
		await createProject(folder ?? DEFAULT_FOLDER_NAME, database);
	});

cli.help();
cli.version(packageJson.version);

try {
	cli.parse(process.argv, { run: false });
	await cli.runMatchedCommand();
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
}
