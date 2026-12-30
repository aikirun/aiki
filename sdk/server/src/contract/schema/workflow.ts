import { type } from "arktype";

export const workflowSourceSchema = type("'user' | 'system'");

export const workflowListCursorSchema = type({ name: "string > 0" });

export const workflowVersionListCursorSchema = type({ id: "string > 0" });
