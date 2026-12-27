import { namespaceAuthedProcedureImplementer } from "./implementer";
import type { AttributeService } from "../service/attribute-service";

export function createAttributeRouter(attributeService: AttributeService) {
	const os = namespaceAuthedProcedureImplementer.attribute;

	return os.router({
		activateV1: os.activateV1.handler(async ({ input: request, context }) => {
			await attributeService.activateAttributes(context, request);
		}),

		deactivateV1: os.deactivateV1.handler(async ({ input: request, context }) => {
			await attributeService.deactivateAttribute(context, request.name);
		}),

		deleteV1: os.deleteV1.handler(async ({ input: request, context }) => {
			await attributeService.deleteAttribute(context, request.name);
		}),

		listV1: os.listV1.handler(async ({ input: request, context }) => {
			return attributeService.listAttributes(context, request);
		}),
	});
}
