export const MAX_ATTRIBUTES_PER_RUN = 10;
export const MAX_ATTRIBUTES_PER_REQUEST = MAX_ATTRIBUTES_PER_RUN;

export const ATTRIBUTE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

export function isValidAttributeName(name: string): boolean {
	return ATTRIBUTE_NAME_PATTERN.test(name);
}
