# @aikirun/create

Creates the Aiki quick start project: a small subscription app whose workflow waits for a payment, survives a crash of the app, and finishes.

## Usage

```bash
npx @aikirun/create@latest aiki-quickstart
```

The command creates the folder, writes the project's files and installs its packages with the package manager that ran it. Run it through `bunx` and the project is set up for Bun; otherwise it runs on Node.

| Argument          | Default           | Description                                                                             |
| ----------------- | ----------------- | --------------------------------------------------------------------------------------- |
| `[folder]`        | `aiki-quickstart` | The folder to create. It must not exist yet, or be empty.                               |
| `--db <provider>` | `sqlite`          | `sqlite` or `pg`. With `pg`, put your Postgres server's address in the folder's `.env`. |

## Documentation

The [Quick Start](https://aiki.run/docs/getting-started/quick-start) walks through the project's code and runs it. To add Aiki to an app you already have, see [Installation](https://aiki.run/docs/getting-started/installation).

## License

Apache-2.0
