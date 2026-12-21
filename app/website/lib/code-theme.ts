/**
 * Code colours for the docs, taken from the homepage's code panel (public/index.html): keywords
 * violet, function and method calls blue, strings and numbers amber, comments grey, everything
 * else plain. The panel is dark in both site themes, so one theme serves both.
 */
export const codeTheme = {
	name: "aiki",
	type: "dark" as const,
	colors: {
		"editor.background": "#16161b",
		"editor.foreground": "#d7d6de",
	},
	tokenColors: [
		{
			scope: ["comment"],
			settings: { foreground: "#8b8794" },
		},
		{
			scope: [
				"keyword",
				"storage",
				"constant.language",
				"variable.language",
				"support.type.primitive",
				"keyword.operator.new",
				"keyword.operator.expression",
			],
			settings: { foreground: "#b78ce0" },
		},
		{
			scope: ["keyword.operator", "meta.template.expression"],
			settings: { foreground: "#d7d6de" },
		},
		{
			scope: ["entity.name.function", "support.function", "entity.name.command"],
			settings: { foreground: "#8ab4e8" },
		},
		{
			scope: ["string", "constant.numeric"],
			settings: { foreground: "#d9b48a" },
		},
	],
};
